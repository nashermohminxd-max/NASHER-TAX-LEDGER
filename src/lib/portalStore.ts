import { upgradePurchasesRows } from '@/data/seedData';
import { hashPassword, verifyPassword } from '@/lib/crypto';
import {
  AUTH_RATE_LIMIT,
  PASSWORD_CHANGE_RATE_LIMIT,
  assertWithinRateLimit,
  clearRateLimit,
  recordRateLimitFailure,
} from '@/lib/rateLimit';
import { createEphemeralSignUpClient, isSupabaseConfigured, supabase, type SyncStatus } from '@/lib/supabase';
import { emitBrowserSync } from '@/lib/browserSync';
import { isFirebaseConfigured } from '@/lib/firebase';
import {
  assignClientCredentialsCloud,
  changeOwnPasswordCentralCloud,
  clearLedgerRowsPeriodCloud,
  createClientDirectoryCloud,
  createStaffMasterDirectoryCloud,
  deleteClientDirectoryCloud,
  deleteStaffMasterDirectoryCloud,
  deleteLedgerRowCloud,
  deleteVaultFileCloud,
  downloadVaultFileBlobCloud,
  generateFirestoreDocId,
  getActiveCloudSession,
  getClientDirectoryByIdCloud,
  isCentralCloudSessionActive,
  listClientDirectoriesCloud,
  listStaffAccountsCloud,
  listVaultFilesCloud,
  loadClientLedgerBundleCloud,
  sanitizeDocId,
  updateClientDirectoryCloud,
  updateLedgerAuditStatusCloud,
  updateStaffMasterDirectoryCloud,
  uploadVaultFileChunksCloud,
  upsertLedgerRowsCloud,
  upsertVaultFileCloud,
} from '@/lib/firebaseStore';
import {
  assignCredentialsSchema,
  changePasswordSchema,
  clientDirectoryInputSchema,
  clientDirectoryUpdateSchema,
  ledgerRowSchema,
  staffDirectoryCreateSchema,
  stripControlChars,
  vaultMetadataInputSchema,
} from '@/lib/validation';
import {
  VAULT_BUCKET,
  previewXlsxFirst20Rows,
  readLocalVaultBlob,
  removeVaultStorageObject,
  sanitizeFilename,
  sanitizeSegment,
  uploadXlsxDirectToVault,
} from '@/lib/vaultService';
import type {
  ClientDirectory,
  ClientWorkspacePrefs,
  StaffDirectoryAccount,
  TaxClassification,
  UserProfile,
  UserRole,
  VaultEntryScope,
  VaultXlsxFile,
} from '@/types/portal';
import type {
  AuditStatus,
  ClientProfile,
  LedgerEntryKind,
  LedgerRow,
  TinRecord,
} from '@/types/tax';
import {
  DEFAULT_ACCOUNT_TITLES,
  REGISTRY_KEYS,
  deleteClientWorkspaceStorage,
  getClientStorageKeys,
  initializeClientRegistry,
  loadClientWorkspace,
  safeLoadJson,
  safeSaveJson,
  seedEmptyClientWorkspace,
  slugifyClientName,
  stripLegacyDefaultAccountTitles,
} from '@/utils/clientStorage';
import { extractYearFromDate, formatTin, isValidTinDigits, normalizeTinDigits } from '@/utils/taxEngine';
import { buildConsolidatedFilingXlsxBlob } from '@/utils/xlsxExport';

const PORTAL_KEYS = {
  DIRECTORIES_META: 'nasher_portal_dir_meta_v1',
  USERS: 'nasher_portal_users_v1',
  VAULT_FILES: 'nasher_portal_vault_files_v1',
  EXPENSE_ROWS_PREFIX: 'nasher_portal_expenses_v1_',
} as const;

interface StoredPreviewUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  status?: 'active' | 'revoked';
  clientDirectoryId: string | null;
  passwordHash: string;
  passwordSalt: string;
  createdAt: string;
  updatedAt: string;
}

interface DirectoryMetaExtension {
  tradeName: string;
  taxClassification: TaxClassification;
  storageQuotaBytes: number;
  ownerAccountId?: string;
}

const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB

function toUuidLikeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isUuidString(val: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    val
  );
}

// ----------------------------------------------------------------------------
// DB Row Mappers (Supabase <-> Frontend Types)
// ----------------------------------------------------------------------------

function parseWorkspacePrefs(raw: unknown): ClientWorkspacePrefs | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const prefs: ClientWorkspacePrefs = {};
  if (typeof obj.monthCover === 'string' && obj.monthCover.trim()) {
    prefs.monthCover = obj.monthCover.trim().toUpperCase();
  }
  if (typeof obj.yearCover === 'string' && obj.yearCover.trim()) {
    prefs.yearCover = obj.yearCover.trim();
  }
  if (Array.isArray(obj.customYears)) {
    prefs.customYears = obj.customYears
      .map((y) => String(y).trim())
      .filter((y) => /^\d{4}$/.test(y) && Number(y) >= 2026 && y !== '2045' && y !== '5556');
  }
  if (Array.isArray(obj.accountTitles)) {
    const titles = obj.accountTitles
      .map((t) => stripControlChars(String(t)).toUpperCase())
      .filter(Boolean);
    prefs.accountTitles = stripLegacyDefaultAccountTitles(Array.from(new Set(titles)));
  }
  if (typeof obj.autoCalcEnabled === 'boolean') {
    prefs.autoCalcEnabled = obj.autoCalcEnabled;
  }
  return prefs;
}

function mapDirectoryFromDb(row: Record<string, unknown>, assignedEmail?: string): ClientDirectory {
  return {
    id: String(row.id),
    slug: String(row.slug ?? ''),
    companyName: String(row.company_name ?? ''),
    tradeName: String(row.trade_name ?? ''),
    tin: String(row.tin ?? ''),
    rdoCode: String(row.rdo_code ?? ''),
    address: row.address ? String(row.address) : '',
    taxClassification: row.tax_classification === 'NON_VAT' ? 'NON_VAT' : 'VAT',
    storageQuotaBytes: Number(row.storage_quota_bytes ?? DEFAULT_QUOTA_BYTES),
    assignedEmail,
    workspacePrefs: parseWorkspacePrefs(row.workspace_prefs),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function mapUserProfileFromDb(row: Record<string, unknown>): UserProfile {
  return {
    id: String(row.id),
    email: String(row.email ?? ''),
    fullName: String(row.full_name ?? ''),
    role: row.role === 'admin' ? 'admin' : row.role === 'staff' ? 'staff' : 'client',
    clientDirectoryId: row.client_directory_id ? String(row.client_directory_id) : null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function mapVaultFileFromDb(row: Record<string, unknown>): VaultXlsxFile {
  return {
    id: String(row.id),
    clientDirectoryId: String(row.client_directory_id),
    fileName: String(row.file_name ?? 'workbook.xlsx'),
    storagePath: String(row.storage_path ?? ''),
    bucketName: String(row.bucket_name ?? 'ledger-vault'),
    sizeBytes: Number(row.size_bytes ?? 0),
    taxYear: String(row.tax_year ?? '2026'),
    taxPeriod: String(row.tax_period ?? '2026-Q1'),
    entryScope: (row.entry_scope as VaultEntryScope) || 'GENERAL',
    sheetName: row.sheet_name ? String(row.sheet_name) : undefined,
    previewHeaders: Array.isArray(row.preview_headers)
      ? row.preview_headers.map((v) => String(v))
      : [],
    previewRows: Array.isArray(row.preview_rows)
      ? row.preview_rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c)) : []))
      : [],
    uploadedBy: String(row.uploaded_by ?? ''),
    uploadedByEmail: String(row.uploaded_by_email ?? ''),
    notes: String(row.notes ?? ''),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function mapLedgerRowFromDb(row: Record<string, unknown>): LedgerRow {
  const numOrNull = (val: unknown): number | null => {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  };
  const rawType = String(row.entry_type ?? 'SALES').toUpperCase();
  const normalizedKind: LedgerEntryKind =
    rawType === 'EXPENSE' || rawType === 'EXPENSES'
      ? 'EXPENSE'
      : rawType === 'PURCHASES'
      ? 'PURCHASES'
      : 'SALES';
  return {
    id: String(row.id),
    splitGroupId: row.split_group_id ? String(row.split_group_id) : undefined,
    entryKind: normalizedKind,
    auditStatus: (row.audit_status as AuditStatus) || 'PENDING',
    auditNote: row.audit_note ? String(row.audit_note) : '',
    date: String(row.tx_date ?? ''),
    month: String(row.filing_month ?? ''),
    branchTradeName: String(row.branch_trade_name ?? ''),
    payor: String(row.payor ?? ''),
    tin: String(row.tin ?? ''),
    address: String(row.address ?? ''),
    address2: String(row.address2 ?? ''),
    category: (row.category as LedgerRow['category']) || 'GOODS',
    privateOrGovt: row.private_or_govt === 'GOVT' ? 'GOVT' : 'PRIVATE',
    payeeClassification: (row.payee_classification as LedgerRow['payeeClassification']) || 'N/A',
    supportingDocs: String(row.supporting_docs ?? ''),
    referenceNo: String(row.reference_no ?? ''),
    particular: String(row.particular ?? ''),
    accountTitle: String(row.account_title ?? ''),
    withholdingAgent: row.withholding_agent === 'NO' ? 'NO' : 'YES',
    nonVatExempt: numOrNull(row.non_vat_exempt),
    grossOfVat: numOrNull(row.gross_of_vat),
    netOfVat: numOrNull(row.net_of_vat),
    vat: numOrNull(row.vat),
    total: numOrNull(row.total),
    wtGoods1: numOrNull(row.wt_goods_1),
    wtServices2: numOrNull(row.wt_services_2),
    wtRental5: numOrNull(row.wt_rental_5),
    wtVat5: numOrNull(row.wt_vat_5),
    actual: numOrNull(row.actual),
    remarks: String(row.remarks ?? ''),
    applyGovtVat5: Boolean(row.apply_govt_vat_5),
    manualOverride: Boolean(row.manual_override),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function mapLedgerRowToDb(
  row: LedgerRow,
  clientDirectoryId: string,
  entryType: LedgerEntryKind,
  createdBy?: string
): Record<string, unknown> {
  return {
    id: isUuidString(row.id) ? row.id : toUuidLikeId(),
    client_directory_id: clientDirectoryId,
    entry_type: entryType,
    audit_status: row.auditStatus ?? 'PENDING',
    audit_note: row.auditNote ?? '',
    split_group_id: row.splitGroupId ?? null,
    tx_date: row.date ?? '',
    filing_month: row.month ?? '',
    filing_year: extractYearFromDate(row.date) || String(Math.max(2026, new Date().getFullYear())),
    branch_trade_name: row.branchTradeName ?? '',
    payor: row.payor ?? '',
    tin: row.tin ?? '',
    address: row.address ?? '',
    address2: row.address2 ?? '',
    category: row.category ?? 'GOODS',
    private_or_govt: row.privateOrGovt ?? 'PRIVATE',
    payee_classification: row.payeeClassification ?? 'N/A',
    supporting_docs: row.supportingDocs ?? '',
    reference_no: row.referenceNo ?? '',
    particular: row.particular ?? '',
    account_title: row.accountTitle ?? '',
    withholding_agent: row.withholdingAgent ?? 'YES',
    non_vat_exempt: row.nonVatExempt,
    gross_of_vat: row.grossOfVat,
    net_of_vat: row.netOfVat,
    vat: row.vat,
    total: row.total,
    wt_goods_1: row.wtGoods1,
    wt_services_2: row.wtServices2,
    wt_rental_5: row.wtRental5,
    wt_vat_5: row.wtVat5,
    actual: row.actual,
    remarks: row.remarks ?? '',
    apply_govt_vat_5: row.applyGovtVat5,
    manual_override: row.manualOverride,
    ...(createdBy && isUuidString(createdBy) ? { created_by: createdBy } : {}),
  };
}

function mapTinFromDb(row: Record<string, unknown>): TinRecord {
  return {
    id: String(row.id),
    tin: String(row.tin ?? ''),
    digits: String(row.digits ?? ''),
    payor: String(row.payor ?? ''),
    branchTradeName: String(row.branch_trade_name ?? ''),
    address: String(row.address ?? ''),
    address2: String(row.address2 ?? ''),
    defaultPrivateOrGovt: row.default_private_or_govt === 'GOVT' ? 'GOVT' : 'PRIVATE',
    defaultCategory: (row.default_category as TinRecord['defaultCategory']) || 'GOODS',
    defaultTaxStatus: row.default_tax_status === 'NON_VAT' ? 'NON_VAT' : 'VATABLE',
    defaultPayeeClassification:
      row.default_payee_classification === 'INDIVIDUAL' ||
      row.default_payee_classification === 'CORP' ||
      row.default_payee_classification === 'N/A'
        ? row.default_payee_classification
        : 'N/A',
    defaultSupportingDocs: row.default_supporting_docs ? String(row.default_supporting_docs) : '',
    defaultAccountTitle: String(row.default_account_title ?? ''),
    defaultWithholdingAgent: row.default_withholding_agent === 'NO' ? 'NO' : 'YES',
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

// ----------------------------------------------------------------------------
// Preview Mode Seed & Helpers (Zero hardcoded credentials)
// ----------------------------------------------------------------------------

function ensurePreviewDirectoriesBootstrapped(): {
  clients: ClientProfile[];
  metaMap: Record<string, DirectoryMetaExtension>;
} {
  const registry = initializeClientRegistry();
  const metaMap = safeLoadJson<Record<string, DirectoryMetaExtension>>(
    PORTAL_KEYS.DIRECTORIES_META,
    {}
  );

  return { clients: [...registry.clients], metaMap };
}

const DEFAULT_PREVIEW_ADMIN_USERNAME = 'staff.npbservices';
const DEFAULT_PREVIEW_ADMIN_SALT = 'h2GHtYMLJSuMEWZqGdhdUw==';
const DEFAULT_PREVIEW_ADMIN_HASH = 'PJ99zkiGT4SNGM4EYX9JcqBTYccCkhv0oYyKZpEiW7w=';

function loadPreviewUsers(): StoredPreviewUser[] {
  const users = safeLoadJson<StoredPreviewUser[]>(PORTAL_KEYS.USERS, []);
  if (!users.some((u) => u.role === 'admin')) {
    const now = new Date().toISOString();
    const defaultAdmin: StoredPreviewUser = {
      id: 'admin-staff-npbservices',
      email: DEFAULT_PREVIEW_ADMIN_USERNAME,
      fullName: 'Noverben P. Bachiller, CPA',
      role: 'admin',
      clientDirectoryId: null,
      passwordHash: DEFAULT_PREVIEW_ADMIN_HASH,
      passwordSalt: DEFAULT_PREVIEW_ADMIN_SALT,
      createdAt: now,
      updatedAt: now,
    };
    const next = [defaultAdmin, ...users];
    safeSaveJson(PORTAL_KEYS.USERS, next);
    return next;
  }
  return users;
}

function savePreviewUsers(users: StoredPreviewUser[]): void {
  safeSaveJson(PORTAL_KEYS.USERS, users);
}

// ----------------------------------------------------------------------------
// Active Session & Authorization Context (RBAC + Tenant IDOR Guards)
// ----------------------------------------------------------------------------

export function isCloudSyncActive(): boolean {
  return Boolean(isFirebaseConfigured && isCentralCloudSessionActive());
}

let activeSessionUser: UserProfile | null = null;

export function setActiveSessionUser(user: UserProfile | null): void {
  activeSessionUser = user;
}

async function resolveCurrentSessionUser(): Promise<UserProfile | null> {
  if (isCloudSyncActive()) {
    const cloudSession = getActiveCloudSession();
    if (cloudSession) {
      activeSessionUser = cloudSession.user;
      return cloudSession.user;
    }
    return activeSessionUser;
  }
  if (isSupabaseConfigured && supabase) {
    const { data } = await supabase.auth.getUser();
    if (!data.user) return null;
    if (activeSessionUser && activeSessionUser.id === data.user.id) {
      return activeSessionUser;
    }
    const { data: profileRow } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('id', data.user.id)
      .maybeSingle();
    if (!profileRow) return null;
    const mapped = mapUserProfileFromDb(profileRow as Record<string, unknown>);
    activeSessionUser = mapped;
    return mapped;
  }
  return activeSessionUser;
}

async function requireAuthenticatedUser(): Promise<UserProfile> {
  const user = await resolveCurrentSessionUser();
  if (!user) {
    throw new Error('Authentication required. Please sign in.');
  }
  return user;
}

function isManagerRole(role: UserRole): boolean {
  return role === 'admin' || role === 'staff';
}

async function requireAdminUser(): Promise<UserProfile> {
  const user = await requireAuthenticatedUser();
  if (user.role !== 'admin') {
    throw new Error('Administrator authorization required.');
  }
  return user;
}

async function requireDirectoryManagerUser(): Promise<UserProfile> {
  const user = await requireAuthenticatedUser();
  if (!isManagerRole(user.role)) {
    throw new Error('Directory manager authorization required.');
  }
  return user;
}

async function requireDirectoryAccess(clientDirectoryId: string): Promise<UserProfile> {
  const user = await requireAuthenticatedUser();
  if (isManagerRole(user.role)) {
    if (!isCloudSyncActive() && (!isSupabaseConfigured || !supabase)) {
      const metaMap = safeLoadJson<Record<string, DirectoryMetaExtension>>(
        PORTAL_KEYS.DIRECTORIES_META,
        {}
      );
      const ownerId = metaMap[clientDirectoryId]?.ownerAccountId;
      if (user.role === 'staff' && ownerId !== user.id) {
        throw new Error('Unauthorized: access restricted to your staff master directory.');
      }
      if (user.role === 'admin' && ownerId && ownerId !== user.id) {
        throw new Error('Unauthorized: that client belongs to a separate staff directory.');
      }
    }
    return user;
  }
  if (!user.clientDirectoryId || user.clientDirectoryId !== clientDirectoryId) {
    throw new Error('Unauthorized: access restricted to your assigned client directory.');
  }
  return user;
}

// ----------------------------------------------------------------------------
// Auth & User Profile Operations
// ----------------------------------------------------------------------------

export async function authenticatePreviewUser(
  identifier: string,
  password: string
): Promise<UserProfile> {
  const cleanId = stripControlChars(identifier).toLowerCase();
  const rateKey = `preview_login:${cleanId || 'anonymous'}`;
  assertWithinRateLimit(rateKey, AUTH_RATE_LIMIT);

  const users = loadPreviewUsers();
  const match = users.find(
    (u) =>
      u.email.toLowerCase() === cleanId ||
      u.email.toLowerCase().split('@')[0] === cleanId ||
      u.fullName.trim().toLowerCase() === cleanId
  );
  if (!match) {
    recordRateLimitFailure(rateKey, AUTH_RATE_LIMIT);
    throw new Error('Invalid username or password.');
  }
  if (match.status === 'revoked') {
    recordRateLimitFailure(rateKey, AUTH_RATE_LIMIT);
    throw new Error('This account has been revoked by the administrator.');
  }
  const valid = await verifyPassword(password, match.passwordHash, match.passwordSalt);
  if (!valid) {
    recordRateLimitFailure(rateKey, AUTH_RATE_LIMIT);
    throw new Error('Invalid username or password.');
  }
  clearRateLimit(rateKey);
  const profile: UserProfile = {
    id: match.id,
    email: match.email,
    fullName: match.fullName,
    role: match.role,
    clientDirectoryId: match.clientDirectoryId,
    createdAt: match.createdAt,
    updatedAt: match.updatedAt,
  };
  activeSessionUser = profile;
  return profile;
}

export async function changeOwnPassword(params: {
  userId: string;
  currentPassword: string;
  newPassword: string;
}): Promise<void> {
  const parsed = changePasswordSchema.safeParse(params);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || 'Invalid password payload.');
  }
  const sessionUser = await requireAuthenticatedUser();
  if (sessionUser.id !== parsed.data.userId) {
    throw new Error('Unauthorized: you can only change your own password.');
  }
  const rateKey = `pw_change:${sessionUser.id}`;
  assertWithinRateLimit(rateKey, PASSWORD_CHANGE_RATE_LIMIT);

  if (isCloudSyncActive()) {
    try {
      await changeOwnPasswordCentralCloud({
        userId: sessionUser.id,
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
      });
      clearRateLimit(rateKey);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('current password')) {
        recordRateLimitFailure(rateKey, PASSWORD_CHANGE_RATE_LIMIT);
      }
      throw err;
    }
  }

  if (!isSupabaseConfigured || !supabase) {
    const users = loadPreviewUsers();
    const idx = users.findIndex((u) => u.id === sessionUser.id);
    if (idx < 0) {
      throw new Error('User account not found.');
    }
    const valid = await verifyPassword(
      parsed.data.currentPassword,
      users[idx].passwordHash,
      users[idx].passwordSalt
    );
    if (!valid) {
      recordRateLimitFailure(rateKey, PASSWORD_CHANGE_RATE_LIMIT);
      throw new Error('Current password is incorrect.');
    }
    clearRateLimit(rateKey);
    const { hash, salt } = await hashPassword(parsed.data.newPassword);
    users[idx] = {
      ...users[idx],
      passwordHash: hash,
      passwordSalt: salt,
      updatedAt: new Date().toISOString(),
    };
    savePreviewUsers(users);
    emitBrowserSync('SESSION');
    return;
  }

  const { data: userData } = await supabase.auth.getUser();
  const authEmail = userData.user?.email;
  if (!authEmail || userData.user?.id !== sessionUser.id) {
    throw new Error('Unable to verify active session.');
  }
  const { error: verifyErr } = await supabase.auth.signInWithPassword({
    email: authEmail,
    password: parsed.data.currentPassword,
  });
  if (verifyErr) {
    recordRateLimitFailure(rateKey, PASSWORD_CHANGE_RATE_LIMIT);
    throw new Error('Current password is incorrect.');
  }
  clearRateLimit(rateKey);
  const { error: updateErr } = await supabase.auth.updateUser({
    password: parsed.data.newPassword,
  });
  if (updateErr) {
    throw new Error(updateErr.message || 'Unable to update password.');
  }
}

export async function fetchUserProfileById(userId: string): Promise<UserProfile | null> {
  if (isCloudSyncActive()) {
    const session = getActiveCloudSession();
    return session && session.accountId === userId ? session.user : null;
  }
  if (!isSupabaseConfigured || !supabase) {
    const users = loadPreviewUsers();
    const u = users.find((item) => item.id === userId);
    if (!u) return null;
    return {
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      clientDirectoryId: u.clientDirectoryId,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    };
  }

  const { data, error } = await supabase
    .from('user_profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  if (error || !data) return null;
  return mapUserProfileFromDb(data as Record<string, unknown>);
}

// ----------------------------------------------------------------------------
// Client Directories CRUD
// ----------------------------------------------------------------------------

export async function listClientDirectories(): Promise<ClientDirectory[]> {
  const sessionUser = await requireAuthenticatedUser();

  if (isCloudSyncActive()) {
    return listClientDirectoriesCloud(sessionUser);
  }

  if (!isSupabaseConfigured || !supabase) {
    const { clients, metaMap } = ensurePreviewDirectoriesBootstrapped();
    const users = loadPreviewUsers();
    const visibleClients =
      sessionUser.role === 'admin'
        ? clients.filter((c) => {
            const ownerId = metaMap[c.id]?.ownerAccountId;
            return !ownerId || ownerId === sessionUser.id;
          })
        : sessionUser.role === 'staff'
        ? clients.filter((c) => metaMap[c.id]?.ownerAccountId === sessionUser.id)
        : clients.filter((c) => c.id === sessionUser.clientDirectoryId);
    return visibleClients.map((c) => {
      const meta = metaMap[c.id];
      const assigned = users.find((u) => u.clientDirectoryId === c.id && u.role === 'client');
      return {
        id: c.id,
        slug: c.slug,
        companyName: c.name,
        tradeName: meta?.tradeName ?? '',
        tin: c.tin ?? '',
        rdoCode: c.rdo ?? '',
        taxClassification: meta?.taxClassification ?? 'VAT',
        storageQuotaBytes: meta?.storageQuotaBytes ?? DEFAULT_QUOTA_BYTES,
        assignedEmail: assigned?.email,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      };
    });
  }

  const [{ data: dirs, error }, { data: profiles }] = await Promise.all([
    supabase.from('client_directories').select('*').order('created_at', { ascending: false }),
    isManagerRole(sessionUser.role)
      ? supabase.from('user_profiles').select('email, client_directory_id, role').eq('role', 'client')
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ]);

  if (error) {
    throw new Error(error.message);
  }

  const emailByDir = new Map<string, string>();
  (profiles ?? []).forEach((p) => {
    const rec = p as Record<string, unknown>;
    if (rec.client_directory_id && rec.email) {
      emailByDir.set(String(rec.client_directory_id), String(rec.email));
    }
  });

  return (dirs ?? []).map((d) => {
    const rec = d as Record<string, unknown>;
    return mapDirectoryFromDb(rec, emailByDir.get(String(rec.id)));
  });
}

export async function getClientDirectoryById(clientId: string): Promise<ClientDirectory | null> {
  await requireDirectoryAccess(clientId);
  if (isCloudSyncActive()) {
    return getClientDirectoryByIdCloud(clientId);
  }
  if (!isSupabaseConfigured || !supabase) {
    const all = await listClientDirectories();
    return all.find((c) => c.id === clientId) ?? null;
  }

  const { data, error } = await supabase
    .from('client_directories')
    .select('*')
    .eq('id', clientId)
    .maybeSingle();

  if (error || !data) return null;
  return mapDirectoryFromDb(data as Record<string, unknown>);
}

export async function createClientDirectoryWithCredentials(params: {
  companyName: string;
  tradeName: string;
  tin: string;
  rdoCode: string;
  taxClassification: TaxClassification;
  assignLogin: boolean;
  email?: string;
  password?: string;
}): Promise<{ directory: ClientDirectory; credentialNotice?: string }> {
  const managerUser = await requireDirectoryManagerUser();
  const parsed = clientDirectoryInputSchema.safeParse(params);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || 'Invalid client directory data.');
  }

  if (parsed.data.assignLogin) {
    const username = (parsed.data.email ?? '').trim().toLowerCase();
    const pw = parsed.data.password ?? '';
    if (!username || username.length < 2) {
      throw new Error('Provide a valid username for the client account (at least 2 characters).');
    }
    if (pw.length < 8) {
      throw new Error('Client login password must be at least 8 characters.');
    }
  }

  if (isCloudSyncActive()) {
    return createClientDirectoryCloud({
      companyName: parsed.data.companyName,
      tradeName: parsed.data.tradeName,
      tin: parsed.data.tin,
      rdoCode: parsed.data.rdoCode,
      taxClassification: parsed.data.taxClassification,
      assignLogin: parsed.data.assignLogin,
      email: parsed.data.email,
      password: parsed.data.password,
      adminUid: managerUser.id,
    });
  }

  const cleanCompany = parsed.data.companyName.toUpperCase();
  const cleanTrade = parsed.data.tradeName.toUpperCase();
  const formattedTin = formatTin(normalizeTinDigits(parsed.data.tin)) || parsed.data.tin;
  const cleanRdo = parsed.data.rdoCode.toUpperCase();
  const baseSlug = slugifyClientName(cleanCompany);

  if (!isSupabaseConfigured || !supabase) {
    const { clients, metaMap } = ensurePreviewDirectoriesBootstrapped();
    const existingSlugs = new Set(clients.map((c) => c.slug));
    let uniqueSlug = baseSlug;
    let i = 2;
    while (existingSlugs.has(uniqueSlug)) {
      uniqueSlug = `${baseSlug}-${i++}`;
    }

    const now = new Date().toISOString();
    const newId = `client-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const profile: ClientProfile = {
      id: newId,
      slug: uniqueSlug,
      name: cleanCompany,
      tin: formattedTin,
      rdo: cleanRdo,
      createdAt: now,
      updatedAt: now,
    };

    seedEmptyClientWorkspace(newId);
    safeSaveJson(REGISTRY_KEYS.CLIENTS, [profile, ...clients]);
    metaMap[newId] = {
      tradeName: cleanTrade,
      taxClassification: params.taxClassification,
      storageQuotaBytes: DEFAULT_QUOTA_BYTES,
      ...(managerUser.role === 'staff' ? { ownerAccountId: managerUser.id } : {}),
    };
    safeSaveJson(PORTAL_KEYS.DIRECTORIES_META, metaMap);

    let assignedEmail: string | undefined;
    if (params.assignLogin && params.email && params.password) {
      const cleanEmail = params.email.trim().toLowerCase();
      const users = loadPreviewUsers();
      if (users.some((u) => u.email.toLowerCase() === cleanEmail)) {
        throw new Error(`A user with email ${cleanEmail} already exists.`);
      }
      const { hash, salt } = await hashPassword(params.password);
      users.unshift({
        id: toUuidLikeId(),
        email: cleanEmail,
        fullName: cleanCompany,
        role: 'client',
        clientDirectoryId: newId,
        passwordHash: hash,
        passwordSalt: salt,
        createdAt: now,
        updatedAt: now,
      });
      savePreviewUsers(users);
      assignedEmail = cleanEmail;
    }

    emitBrowserSync('DIRECTORIES', newId);
    return {
      directory: {
        id: newId,
        slug: uniqueSlug,
        companyName: cleanCompany,
        tradeName: cleanTrade,
        tin: formattedTin,
        rdoCode: cleanRdo,
        taxClassification: params.taxClassification,
        storageQuotaBytes: DEFAULT_QUOTA_BYTES,
        assignedEmail,
        createdAt: now,
        updatedAt: now,
      },
    };
  }

  // Supabase mode
  const uniqueSlug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;
  const { data: createdDir, error: dirError } = await supabase
    .from('client_directories')
    .insert({
      slug: uniqueSlug,
      company_name: cleanCompany,
      trade_name: cleanTrade,
      tin: formattedTin,
      rdo_code: cleanRdo,
      tax_classification: params.taxClassification,
    })
    .select('*')
    .single();

  if (dirError || !createdDir) {
    throw new Error(dirError?.message || 'Failed to create client directory in Supabase.');
  }

  const directory = mapDirectoryFromDb(createdDir as Record<string, unknown>);
  let credentialNotice: string | undefined;

  if (params.assignLogin && params.email && params.password) {
    const ephemeral = createEphemeralSignUpClient();
    if (!ephemeral) {
      throw new Error('Supabase client unavailable for user provisioning.');
    }
    const cleanInput = params.email.trim().toLowerCase();
    const authEmail = cleanInput.includes('@')
      ? cleanInput
      : `${cleanInput.replace(/[^a-z0-9._-]/g, '')}@npb-portal.local`;
    const { data: signUpData, error: signUpError } = await ephemeral.auth.signUp({
      email: authEmail,
      password: params.password,
      options: {
        data: {
          role: 'client',
          client_directory_id: directory.id,
          full_name: cleanCompany,
        },
      },
    });

    if (signUpError) {
      throw new Error(`Directory created, but client login setup failed: ${signUpError.message}`);
    }

    if (signUpData.user?.id) {
      const { error: upsertErr } = await supabase.from('user_profiles').upsert({
        id: signUpData.user.id,
        email: cleanInput,
        full_name: cleanCompany,
        role: 'client',
        client_directory_id: directory.id,
      });
      if (upsertErr) {
        throw new Error(`Directory created, but profile link failed: ${upsertErr.message}`);
      }
      directory.assignedEmail = cleanInput;
      if (!signUpData.session) {
        credentialNotice =
          'Client login created. If Supabase email confirmation is enabled, verify the email before first client login.';
      }
    }
  }

  return { directory, credentialNotice };
}

export async function updateClientDirectoryDetails(params: {
  clientDirectoryId: string;
  companyName: string;
  tradeName: string;
  tin: string;
  rdoCode: string;
  taxClassification: TaxClassification;
}): Promise<ClientDirectory> {
  await requireDirectoryManagerUser();
  await requireDirectoryAccess(params.clientDirectoryId);
  const parsed = clientDirectoryUpdateSchema.safeParse(params);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || 'Invalid client directory data.');
  }

  if (isCloudSyncActive()) {
    return updateClientDirectoryCloud({
      clientDirectoryId: parsed.data.clientDirectoryId,
      companyName: parsed.data.companyName,
      tradeName: parsed.data.tradeName,
      tin: parsed.data.tin,
      rdoCode: parsed.data.rdoCode,
      taxClassification: parsed.data.taxClassification,
    });
  }

  const cleanCompany = parsed.data.companyName.toUpperCase();
  const cleanTrade = parsed.data.tradeName.toUpperCase();
  const formattedTin = formatTin(normalizeTinDigits(parsed.data.tin)) || parsed.data.tin;
  const cleanRdo = parsed.data.rdoCode.toUpperCase();
  const now = new Date().toISOString();

  if (!isSupabaseConfigured || !supabase) {
    const { clients, metaMap } = ensurePreviewDirectoriesBootstrapped();
    const target = clients.find((c) => c.id === parsed.data.clientDirectoryId);
    if (!target) {
      throw new Error('Client directory not found.');
    }
    const updatedClients = clients.map((c) =>
      c.id === parsed.data.clientDirectoryId
        ? {
            ...c,
            name: cleanCompany,
            tin: formattedTin,
            rdo: cleanRdo,
            updatedAt: now,
          }
        : c
    );
    safeSaveJson(REGISTRY_KEYS.CLIENTS, updatedClients);
    const prevMeta = metaMap[parsed.data.clientDirectoryId];
    metaMap[parsed.data.clientDirectoryId] = {
      tradeName: cleanTrade,
      taxClassification: parsed.data.taxClassification,
      storageQuotaBytes: prevMeta?.storageQuotaBytes ?? DEFAULT_QUOTA_BYTES,
      ...(prevMeta?.ownerAccountId ? { ownerAccountId: prevMeta.ownerAccountId } : {}),
    };
    safeSaveJson(PORTAL_KEYS.DIRECTORIES_META, metaMap);

    const users = loadPreviewUsers();
    let assignedEmail: string | undefined;
    const nextUsers = users.map((u) => {
      if (u.role === 'client' && u.clientDirectoryId === parsed.data.clientDirectoryId) {
        assignedEmail = u.email;
        return { ...u, fullName: cleanCompany, updatedAt: now };
      }
      return u;
    });
    savePreviewUsers(nextUsers);
    emitBrowserSync('DIRECTORIES', parsed.data.clientDirectoryId);

    return {
      id: target.id,
      slug: target.slug,
      companyName: cleanCompany,
      tradeName: cleanTrade,
      tin: formattedTin,
      rdoCode: cleanRdo,
      taxClassification: parsed.data.taxClassification,
      storageQuotaBytes: prevMeta?.storageQuotaBytes ?? DEFAULT_QUOTA_BYTES,
      assignedEmail,
      createdAt: target.createdAt,
      updatedAt: now,
    };
  }

  const { data, error } = await supabase
    .from('client_directories')
    .update({
      company_name: cleanCompany,
      trade_name: cleanTrade,
      tin: formattedTin,
      rdo_code: cleanRdo,
      tax_classification: parsed.data.taxClassification,
      updated_at: now,
    })
    .eq('id', parsed.data.clientDirectoryId)
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Unable to update client directory.');
  }

  const { data: profileRow } = await supabase
    .from('user_profiles')
    .select('email')
    .eq('client_directory_id', parsed.data.clientDirectoryId)
    .eq('role', 'client')
    .maybeSingle();

  return mapDirectoryFromDb(
    data as Record<string, unknown>,
    profileRow && typeof (profileRow as Record<string, unknown>).email === 'string'
      ? String((profileRow as Record<string, unknown>).email)
      : undefined
  );
}

export async function assignClientLoginCredentials(params: {
  clientDirectoryId: string;
  companyName: string;
  email: string;
  password?: string;
}): Promise<string | undefined> {
  const _adminUser = await requireAdminUser();
  void _adminUser;
  const parsed = assignCredentialsSchema.safeParse(params);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || 'Enter a valid client username.');
  }
  const cleanUsername = parsed.data.email.toLowerCase();
  const nextPassword = parsed.data.password ?? '';

  if (isCloudSyncActive()) {
    return assignClientCredentialsCloud({
      clientDirectoryId: parsed.data.clientDirectoryId,
      companyName: parsed.data.companyName,
      email: cleanUsername,
      password: nextPassword || undefined,
    });
  }

  if (!isSupabaseConfigured || !supabase) {
    const users = loadPreviewUsers();
    const now = new Date().toISOString();
    const existingIdx = users.findIndex(
      (u) => u.role === 'client' && u.clientDirectoryId === params.clientDirectoryId
    );
    const conflict = users.find(
      (u, idx) => idx !== existingIdx && u.email.toLowerCase() === cleanUsername
    );
    if (conflict) {
      throw new Error(`Username "${cleanUsername}" is already assigned to another account.`);
    }

    if (existingIdx >= 0) {
      if (nextPassword && nextPassword.length < 8) {
        throw new Error('Password must be at least 8 characters.');
      }
      let passwordHash = users[existingIdx].passwordHash;
      let passwordSalt = users[existingIdx].passwordSalt;
      if (nextPassword) {
        const hashed = await hashPassword(nextPassword);
        passwordHash = hashed.hash;
        passwordSalt = hashed.salt;
      }
      users[existingIdx] = {
        ...users[existingIdx],
        email: cleanUsername,
        role: 'client',
        clientDirectoryId: params.clientDirectoryId,
        fullName: params.companyName,
        passwordHash,
        passwordSalt,
        updatedAt: now,
      };
    } else {
      if (nextPassword.length < 8) {
        throw new Error('Password must be at least 8 characters.');
      }
      const { hash, salt } = await hashPassword(nextPassword);
      users.unshift({
        id: toUuidLikeId(),
        email: cleanUsername,
        fullName: params.companyName,
        role: 'client',
        clientDirectoryId: params.clientDirectoryId,
        passwordHash: hash,
        passwordSalt: salt,
        createdAt: now,
        updatedAt: now,
      });
    }
    savePreviewUsers(users);
    emitBrowserSync('DIRECTORIES', params.clientDirectoryId);
    return undefined;
  }

  if (nextPassword.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }
  const ephemeral = createEphemeralSignUpClient();
  if (!ephemeral) throw new Error('Supabase client unavailable.');
  const authEmail = cleanUsername.includes('@')
    ? cleanUsername
    : `${cleanUsername.replace(/[^a-z0-9._-]/g, '')}@npb-portal.local`;
  const { data: signUpData, error: signUpError } = await ephemeral.auth.signUp({
    email: authEmail,
    password: nextPassword,
    options: {
      data: {
        role: 'client',
        client_directory_id: params.clientDirectoryId,
        full_name: params.companyName,
      },
    },
  });
  if (signUpError) throw new Error(signUpError.message);

  if (signUpData.user?.id) {
    const { error: upsertErr } = await supabase.from('user_profiles').upsert({
      id: signUpData.user.id,
      email: cleanUsername,
      full_name: params.companyName,
      role: 'client',
      client_directory_id: params.clientDirectoryId,
    });
    if (upsertErr) {
      throw new Error(`User created, but profile assignment failed: ${upsertErr.message}`);
    }
    if (!signUpData.session) {
      return 'Client user provisioned. Confirm email in Supabase if email verification is active.';
    }
  }
  return undefined;
}

export async function deleteClientDirectory(clientId: string): Promise<void> {
  await requireDirectoryManagerUser();
  await requireDirectoryAccess(clientId);
  if (isCloudSyncActive()) {
    await deleteClientDirectoryCloud(clientId);
    return;
  }
  if (!isSupabaseConfigured || !supabase) {
    const { clients, metaMap } = ensurePreviewDirectoriesBootstrapped();
    const remaining = clients.filter((c) => c.id !== clientId);
    safeSaveJson(REGISTRY_KEYS.CLIENTS, remaining);
    delete metaMap[clientId];
    safeSaveJson(PORTAL_KEYS.DIRECTORIES_META, metaMap);
    deleteClientWorkspaceStorage(clientId);
    try {
      localStorage.removeItem(`${PORTAL_KEYS.EXPENSE_ROWS_PREFIX}${clientId}`);
    } catch {
      // ignore
    }
    const vaultFiles = safeLoadJson<VaultXlsxFile[]>(PORTAL_KEYS.VAULT_FILES, []);
    const toRemove = vaultFiles.filter((f) => f.clientDirectoryId === clientId);
    for (const f of toRemove) {
      await removeVaultStorageObject(f.storagePath);
    }
    safeSaveJson(
      PORTAL_KEYS.VAULT_FILES,
      vaultFiles.filter((f) => f.clientDirectoryId !== clientId)
    );
    try {
      const regs = safeLoadJson<any[]>('npb_local_registration_requests_v1', []);
      const filteredRegs = regs.filter((r) => r.assignedClientDirectoryId !== clientId);
      safeSaveJson('npb_local_registration_requests_v1', filteredRegs);
    } catch {
      // ignore
    }
    emitBrowserSync('DIRECTORIES', clientId);
    emitBrowserSync('VAULT', clientId);
    return;
  }

  const { error } = await supabase.from('client_directories').delete().eq('id', clientId);
  if (error) throw new Error(error.message);
}

// ----------------------------------------------------------------------------
// Staff Master Directory Accounts (Firm Owner-Only Management)
// ----------------------------------------------------------------------------

export async function listStaffMasterDirectories(): Promise<StaffDirectoryAccount[]> {
  await requireAdminUser();
  if (isCloudSyncActive()) {
    return listStaffAccountsCloud();
  }
  if (!isSupabaseConfigured || !supabase) {
    const users = loadPreviewUsers();
    return users
      .filter((u) => u.role === 'staff')
      .map((u) => ({
        id: u.id,
        staffAccountId: u.id,
        username: u.email,
        fullName: u.fullName,
        staffSpaceId: `local_staff_${u.id}`,
        status: u.status === 'revoked' ? 'revoked' : 'active',
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
      }));
  }
  return [];
}

export async function createStaffMasterDirectory(params: {
  username: string;
  fullName: string;
  password: string;
}): Promise<StaffDirectoryAccount> {
  await requireAdminUser();
  const parsed = staffDirectoryCreateSchema.safeParse(params);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || 'Invalid staff directory account details.');
  }

  if (isCloudSyncActive()) {
    return createStaffMasterDirectoryCloud({
      username: parsed.data.username,
      fullName: parsed.data.fullName,
      password: parsed.data.password,
    });
  }

  if (!isSupabaseConfigured || !supabase) {
    const cleanUsername = parsed.data.username.trim().toLowerCase();
    const users = loadPreviewUsers();
    if (users.some((u) => u.email.toLowerCase() === cleanUsername)) {
      throw new Error(`Username "${cleanUsername}" is already registered.`);
    }
    const now = new Date().toISOString();
    const id = `staff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const { hash, salt } = await hashPassword(parsed.data.password);
    const createdUser: StoredPreviewUser = {
      id,
      email: cleanUsername,
      fullName: parsed.data.fullName,
      role: 'staff',
      status: 'active',
      clientDirectoryId: null,
      passwordHash: hash,
      passwordSalt: salt,
      createdAt: now,
      updatedAt: now,
    };
    savePreviewUsers([createdUser, ...users]);
    emitBrowserSync('SESSION');
    return {
      id,
      staffAccountId: id,
      username: cleanUsername,
      fullName: parsed.data.fullName,
      staffSpaceId: `local_staff_${id}`,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
  }

  throw new Error('Staff directory provisioning requires Central Cloud Sync.');
}

export async function updateStaffMasterDirectoryStatus(params: {
  staffAccountId: string;
  status?: 'active' | 'revoked';
  newPassword?: string;
  fullName?: string;
}): Promise<StaffDirectoryAccount> {
  await requireAdminUser();
  if (isCloudSyncActive()) {
    return updateStaffMasterDirectoryCloud(params);
  }
  if (!isSupabaseConfigured || !supabase) {
    const users = loadPreviewUsers();
    const idx = users.findIndex((u) => u.id === params.staffAccountId && u.role === 'staff');
    if (idx < 0) {
      throw new Error('Staff directory account not found.');
    }
    const prev = users[idx];
    const nextStatus = params.status ?? (prev.status === 'revoked' ? 'revoked' : 'active');
    if (nextStatus === 'active' && params.newPassword !== undefined && params.newPassword.length < 8) {
      throw new Error('New password must be at least 8 characters.');
    }
    let passwordHash = prev.passwordHash;
    let passwordSalt = prev.passwordSalt;
    if (params.newPassword && params.newPassword.length >= 8) {
      const hashed = await hashPassword(params.newPassword);
      passwordHash = hashed.hash;
      passwordSalt = hashed.salt;
    }
    const now = new Date().toISOString();
    const nextFullName = params.fullName !== undefined ? stripControlChars(params.fullName) : prev.fullName;
    users[idx] = {
      ...prev,
      fullName: nextFullName || prev.fullName,
      status: nextStatus,
      passwordHash,
      passwordSalt,
      updatedAt: now,
    };
    savePreviewUsers(users);
    emitBrowserSync('SESSION');
    return {
      id: prev.id,
      staffAccountId: prev.id,
      username: prev.email,
      fullName: nextFullName || prev.fullName,
      staffSpaceId: `local_staff_${prev.id}`,
      status: nextStatus,
      createdAt: prev.createdAt,
      updatedAt: now,
    };
  }
  throw new Error('Staff directory updates require Central Cloud Sync.');
}

export async function deleteStaffMasterDirectory(staffAccountId: string): Promise<void> {
  await requireAdminUser();
  if (isCloudSyncActive()) {
    await deleteStaffMasterDirectoryCloud(staffAccountId);
    return;
  }
  if (!isSupabaseConfigured || !supabase) {
    const users = loadPreviewUsers();
    const remaining = users.filter((u) => u.id !== staffAccountId || u.role !== 'staff');
    savePreviewUsers(remaining);
    emitBrowserSync('SESSION');
    return;
  }
  throw new Error('Staff directory deletion requires Central Cloud Sync.');
}

// ----------------------------------------------------------------------------
// Client Ledger, TIN Directory & Expenses Workspace Load / Save
// ----------------------------------------------------------------------------

export interface ClientLedgerBundle {
  salesRows: LedgerRow[];
  purchasesRows: LedgerRow[];
  expenseRows: LedgerRow[];
  tinDirectory: TinRecord[];
  accountTitles: string[];
  monthCover: string;
  yearCover: string;
  customYears?: string[];
}

export async function loadClientLedgerBundle(clientId: string): Promise<ClientLedgerBundle> {
  const sessionUser = await requireDirectoryAccess(clientId);
  if (isCloudSyncActive()) {
    return loadClientLedgerBundleCloud(clientId, sessionUser);
  }
  if (!isSupabaseConfigured || !supabase) {
    const ws = loadClientWorkspace(clientId);
    const expenseRows = upgradePurchasesRows(
      safeLoadJson<LedgerRow[]>(`${PORTAL_KEYS.EXPENSE_ROWS_PREFIX}${clientId}`, [])
    ).map((r) => ({ ...r, entryKind: 'EXPENSE' as const }));

    return {
      salesRows: ws.salesRows.map((r) => ({ ...r, entryKind: 'SALES' as const })),
      purchasesRows: ws.purchasesRows.map((r) => ({ ...r, entryKind: 'PURCHASES' as const })),
      expenseRows,
      tinDirectory: ws.tinDirectory,
      accountTitles: ws.accountTitles,
      monthCover: ws.monthCover,
      yearCover: ws.yearCover,
      customYears: safeLoadJson<string[]>(`${clientId}_custom_years_v1`, []).filter(
        (y) => y !== '2045' && y !== '5556'
      ),
    };
  }

  const [
    { data: entryData, error: entryError },
    { data: tinData, error: tinError },
    { data: dirData },
  ] = await Promise.all([
    supabase
      .from('ledger_entries')
      .select('*')
      .eq('client_directory_id', clientId)
      .order('created_at', { ascending: false }),
    supabase
      .from('tin_directory')
      .select('*')
      .eq('client_directory_id', clientId)
      .order('updated_at', { ascending: false }),
    supabase
      .from('client_directories')
      .select('workspace_prefs')
      .eq('id', clientId)
      .maybeSingle(),
  ]);

  if (entryError) throw new Error(entryError.message);
  if (tinError) throw new Error(tinError.message);

  const allEntries = (entryData ?? []).map((r) =>
    mapLedgerRowFromDb(r as Record<string, unknown>)
  );

  const prefs = parseWorkspacePrefs((dirData as Record<string, unknown> | null)?.workspace_prefs);
  const keys = getClientStorageKeys(clientId);
  const savedMonth = prefs?.monthCover || safeLoadJson<string>(keys.MONTH_COVER, '');
  const savedYearRaw = prefs?.yearCover || safeLoadJson<string>(keys.YEAR_COVER, '');
  const savedYear =
    /^\d{4}$/.test(savedYearRaw) && Number(savedYearRaw) >= 2026
      ? savedYearRaw
      : String(Math.max(2026, new Date().getFullYear()));
  const accountTitles =
    prefs?.accountTitles !== undefined
      ? prefs.accountTitles
      : stripLegacyDefaultAccountTitles(
          safeLoadJson<string[]>(keys.ACCOUNT_TITLES, DEFAULT_ACCOUNT_TITLES)
        );
  const customYears = (
    prefs?.customYears ?? safeLoadJson<string[]>(`${clientId}_custom_years_v1`, [])
  ).filter((y) => y !== '2045' && y !== '5556');
  const now = new Date();
  const monthNames = [
    'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
    'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
  ];

  return {
    salesRows: allEntries.filter((r) => r.entryKind === 'SALES'),
    purchasesRows: allEntries.filter((r) => r.entryKind === 'PURCHASES'),
    expenseRows: allEntries.filter((r) => r.entryKind === 'EXPENSE' || r.entryKind === 'PURCHASES'),
    tinDirectory: (tinData ?? []).map((t) => mapTinFromDb(t as Record<string, unknown>)),
    accountTitles,
    monthCover: savedMonth || monthNames[now.getMonth()],
    yearCover: savedYear,
    customYears,
  };
}

export async function updateClientWorkspacePrefsSupabase(
  clientId: string,
  patch: Partial<ClientWorkspacePrefs>
): Promise<void> {
  await requireDirectoryAccess(clientId);
  if (!isSupabaseConfigured || !supabase) return;
  try {
    const { data: currentRow, error: readErr } = await supabase
      .from('client_directories')
      .select('workspace_prefs')
      .eq('id', clientId)
      .maybeSingle();
    if (readErr) return;
    const current = parseWorkspacePrefs(
      (currentRow as Record<string, unknown> | null)?.workspace_prefs
    ) ?? {};
    const merged: ClientWorkspacePrefs = { ...current, ...patch };
    await supabase
      .from('client_directories')
      .update({ workspace_prefs: merged })
      .eq('id', clientId);
  } catch {
    // non-fatal if workspace_prefs column is not yet present
  }
}

export async function upsertTinRecordsFromRows(params: {
  clientId: string;
  rows: LedgerRow[];
}): Promise<void> {
  const { clientId, rows } = params;
  await requireDirectoryAccess(clientId);

  const byDigits = new Map<string, LedgerRow>();
  rows.forEach((r) => {
    const digits = normalizeTinDigits(r.tin);
    if (!isValidTinDigits(digits) || !r.payor?.trim()) return;
    const prev = byDigits.get(digits);
    if (!prev) {
      byDigits.set(digits, r);
      return;
    }
    const nextClass =
      r.payeeClassification === 'INDIVIDUAL' || r.payeeClassification === 'CORP'
        ? r.payeeClassification
        : prev.payeeClassification ?? r.payeeClassification;
    byDigits.set(digits, {
      ...prev,
      ...r,
      payor: r.payor?.trim() ? r.payor : prev.payor,
      branchTradeName: r.branchTradeName?.trim() ? r.branchTradeName : prev.branchTradeName,
      address: r.address?.trim() ? r.address : prev.address,
      address2: r.address2?.trim() ? r.address2 : prev.address2,
      supportingDocs: r.supportingDocs?.trim() ? r.supportingDocs : prev.supportingDocs,
      accountTitle: r.accountTitle?.trim() ? r.accountTitle : prev.accountTitle,
      payeeClassification: nextClass,
      withholdingAgent: r.withholdingAgent ?? prev.withholdingAgent,
      privateOrGovt: r.privateOrGovt ?? prev.privateOrGovt,
      grossOfVat: (r.grossOfVat ?? 0) > 0 ? r.grossOfVat : prev.grossOfVat,
    });
  });
  if (byDigits.size === 0) return;

  if (isCloudSyncActive()) {
    return;
  }

  const now = new Date().toISOString();
  if (!isSupabaseConfigured || !supabase) {
    const keys = getClientStorageKeys(clientId);
    const existing = safeLoadJson<TinRecord[]>(keys.TINS, []);
    const map = new Map(existing.map((rec) => [rec.digits, rec]));
    byDigits.forEach((row, digits) => {
      const prev = map.get(digits);
      const nextClass =
        row.payeeClassification === 'INDIVIDUAL' || row.payeeClassification === 'CORP'
          ? row.payeeClassification
          : row.entryKind === 'EXPENSE'
          ? row.payeeClassification ?? prev?.defaultPayeeClassification ?? 'N/A'
          : prev?.defaultPayeeClassification ?? 'N/A';

      map.set(digits, {
        id: prev?.id ?? toUuidLikeId(),
        tin: formatTin(digits) || row.tin,
        digits,
        payor: row.payor.trim().toUpperCase() || prev?.payor || '',
        branchTradeName:
          (row.branchTradeName ?? '').trim().toUpperCase() || prev?.branchTradeName || '',
        address: (row.address ?? '').trim().toUpperCase() || prev?.address || '',
        address2: (row.address2 ?? '').trim().toUpperCase() || prev?.address2 || '',
        defaultPrivateOrGovt:
          row.entryKind === 'SALES' || !prev
            ? row.privateOrGovt ?? 'PRIVATE'
            : prev.defaultPrivateOrGovt ?? 'PRIVATE',
        defaultCategory: row.category ?? prev?.defaultCategory ?? 'GOODS',
        defaultTaxStatus: (row.grossOfVat ?? 0) > 0 ? 'VATABLE' : 'NON_VAT',
        defaultPayeeClassification: nextClass,
        defaultSupportingDocs:
          (row.supportingDocs ?? '').trim().toUpperCase() || prev?.defaultSupportingDocs || '',
        defaultAccountTitle:
          (row.accountTitle ?? '').trim().toUpperCase() || prev?.defaultAccountTitle || '',
        defaultWithholdingAgent:
          row.entryKind === 'EXPENSE' || !prev
            ? row.withholdingAgent ?? prev?.defaultWithholdingAgent ?? 'YES'
            : prev.defaultWithholdingAgent ?? 'YES',
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    });
    safeSaveJson(keys.TINS, Array.from(map.values()));
    return;
  }

  let existingByDigits = new Map<string, TinRecord>();
  try {
    const { data: existingRows } = await supabase
      .from('tin_directory')
      .select('*')
      .eq('client_directory_id', clientId)
      .in('digits', Array.from(byDigits.keys()));
    if (Array.isArray(existingRows)) {
      existingByDigits = new Map(
        existingRows.map((raw) => {
          const rec = mapTinFromDb(raw as Record<string, unknown>);
          return [rec.digits, rec];
        })
      );
    }
  } catch {
    // non-fatal
  }

  const payload = Array.from(byDigits.entries()).map(([digits, row]) => {
    const prev = existingByDigits.get(digits);
    const nextClass =
      row.payeeClassification === 'INDIVIDUAL' || row.payeeClassification === 'CORP'
        ? row.payeeClassification
        : row.entryKind === 'EXPENSE'
        ? row.payeeClassification ?? prev?.defaultPayeeClassification ?? 'N/A'
        : prev?.defaultPayeeClassification ?? 'N/A';

    return {
      client_directory_id: clientId,
      tin: formatTin(digits) || row.tin,
      digits,
      payor:
        stripControlChars(row.payor).toUpperCase().slice(0, 250) || prev?.payor || '',
      branch_trade_name:
        stripControlChars(row.branchTradeName ?? '').toUpperCase().slice(0, 200) ||
        prev?.branchTradeName ||
        '',
      address:
        stripControlChars(row.address ?? '').toUpperCase().slice(0, 300) || prev?.address || '',
      address2:
        stripControlChars(row.address2 ?? '').toUpperCase().slice(0, 300) || prev?.address2 || '',
      default_private_or_govt:
        row.entryKind === 'SALES' || !prev
          ? row.privateOrGovt === 'GOVT'
            ? 'GOVT'
            : 'PRIVATE'
          : prev.defaultPrivateOrGovt === 'GOVT'
          ? 'GOVT'
          : 'PRIVATE',
      default_category: row.category ?? prev?.defaultCategory ?? 'GOODS',
      default_tax_status: (row.grossOfVat ?? 0) > 0 ? 'VATABLE' : 'NON_VAT',
      default_payee_classification: nextClass,
      default_supporting_docs:
        stripControlChars(row.supportingDocs ?? '').toUpperCase().slice(0, 120) ||
        prev?.defaultSupportingDocs ||
        '',
      default_account_title:
        stripControlChars(row.accountTitle ?? '').toUpperCase().slice(0, 150) ||
        prev?.defaultAccountTitle ||
        '',
      default_withholding_agent:
        row.entryKind === 'EXPENSE' || !prev
          ? (row.withholdingAgent ?? prev?.defaultWithholdingAgent) === 'NO'
            ? 'NO'
            : 'YES'
          : prev.defaultWithholdingAgent === 'NO'
          ? 'NO'
          : 'YES',
    };
  });

  const { error } = await supabase
    .from('tin_directory')
    .upsert(payload, { onConflict: 'client_directory_id,digits' });
  if (error) {
    // Fallback if older Supabase schema doesn't yet include default_supporting_docs
    if (error.message?.includes('default_supporting_docs')) {
      const stripped = payload.map(({ default_supporting_docs: _ignored, ...rest }) => rest);
      await supabase
        .from('tin_directory')
        .upsert(stripped, { onConflict: 'client_directory_id,digits' });
    } else {
      throw new Error(error.message);
    }
  }
}

export function subscribeClientLedgerSupabase(
  clientId: string,
  handlers: {
    onBundleChange: () => void;
    onStatusChange?: (status: SyncStatus, message?: string) => void;
  }
): () => void {
  if (!isSupabaseConfigured || !supabase) {
    return () => undefined;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const triggerRefresh = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      handlers.onBundleChange();
    }, 120);
  };

  handlers.onStatusChange?.('syncing');
  const channelName = `npb-ledger-${clientId}-${Math.random().toString(36).slice(2, 8)}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'ledger_entries',
        filter: `client_directory_id=eq.${clientId}`,
      },
      triggerRefresh
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'tin_directory',
        filter: `client_directory_id=eq.${clientId}`,
      },
      triggerRefresh
    )
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'client_directories',
        filter: `id=eq.${clientId}`,
      },
      triggerRefresh
    )
    .subscribe((status, err) => {
      if (status === 'SUBSCRIBED') {
        handlers.onStatusChange?.('synced');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        handlers.onStatusChange?.('error', err?.message || 'Realtime connection interrupted.');
      }
    });

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    void supabase?.removeChannel(channel);
  };
}

export function subscribeAdminDashboardSupabase(handlers: {
  onDataChange: () => void;
  onStatusChange?: (status: SyncStatus, message?: string) => void;
}): () => void {
  if (!isSupabaseConfigured || !supabase) {
    return () => undefined;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const triggerRefresh = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      handlers.onDataChange();
    }, 150);
  };

  handlers.onStatusChange?.('syncing');
  const channelName = `npb-admin-${Math.random().toString(36).slice(2, 8)}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'client_directories' },
      triggerRefresh
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'xlsx_files' },
      triggerRefresh
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'user_profiles' },
      triggerRefresh
    )
    .subscribe((status, err) => {
      if (status === 'SUBSCRIBED') {
        handlers.onStatusChange?.('synced');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        handlers.onStatusChange?.('error', err?.message || 'Realtime connection interrupted.');
      }
    });

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    void supabase?.removeChannel(channel);
  };
}

export function subscribeClientDirectorySupabase(
  clientId: string,
  onDirectoryChange: () => void
): () => void {
  if (!isSupabaseConfigured || !supabase) {
    return () => undefined;
  }
  const channelName = `npb-client-dir-${clientId}-${Math.random().toString(36).slice(2, 8)}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'client_directories',
        filter: `id=eq.${clientId}`,
      },
      () => onDirectoryChange()
    )
    .subscribe();

  return () => {
    void supabase?.removeChannel(channel);
  };
}

export async function saveClientLedgerRows(params: {
  clientId: string;
  entryKind: LedgerEntryKind;
  rows: LedgerRow[];
  userId?: string;
  assignedEmail?: string;
}): Promise<LedgerRow[]> {
  const { clientId, entryKind, rows, userId } = params;
  const sessionUser = await requireDirectoryAccess(clientId);
  const validated = rows.map((r) => {
    const res = ledgerRowSchema.safeParse(r);
    if (!res.success) {
      throw new Error(res.error.issues[0]?.message || 'Invalid ledger row data.');
    }
    return {
      ...res.data,
      entryKind,
      auditStatus:
        isManagerRole(sessionUser.role)
          ? (res.data.auditStatus ?? 'PENDING')
          : res.data.auditStatus === 'APPROVED'
          ? 'PENDING'
          : (res.data.auditStatus ?? 'PENDING'),
    } as LedgerRow;
  });

  if (isCloudSyncActive()) {
    return upsertLedgerRowsCloud({
      clientId,
      assignedEmail: params.assignedEmail ?? (sessionUser.role === 'client' ? sessionUser.email : ''),
      entryKind,
      rows: validated,
      actorUid: sessionUser.id,
      isAdmin: isManagerRole(sessionUser.role),
    });
  }

  if (!isSupabaseConfigured || !supabase) {
    const keys = getClientStorageKeys(clientId);
    if (entryKind === 'SALES') safeSaveJson(keys.SALES, validated);
    else if (entryKind === 'PURCHASES') safeSaveJson(keys.PURCHASES, validated);
    else safeSaveJson(`${PORTAL_KEYS.EXPENSE_ROWS_PREFIX}${clientId}`, validated);
    emitBrowserSync('LEDGER', clientId);
    return validated;
  }

  // Upsert rows for this entryKind and client directory
  if (validated.length > 0) {
    const payload = validated.map((r) => mapLedgerRowToDb(r, clientId, entryKind, userId ?? sessionUser.id));
    const { error } = await supabase.from('ledger_entries').upsert(payload, { onConflict: 'id' });
    if (error) throw new Error(error.message);
  }
  return validated;
}

export async function upsertSingleLedgerRows(params: {
  clientId: string;
  entryKind: LedgerEntryKind;
  rows: LedgerRow[];
  userId?: string;
  assignedEmail?: string;
}): Promise<LedgerRow[]> {
  const sessionUser = await requireDirectoryAccess(params.clientId);
  const withIds = params.rows.map((r) => {
    const res = ledgerRowSchema.safeParse(r);
    if (!res.success) {
      throw new Error(res.error.issues[0]?.message || 'Invalid ledger entry.');
    }
    return {
      ...res.data,
      id: isUuidString(res.data.id) ? res.data.id : toUuidLikeId(),
      entryKind: params.entryKind,
      auditStatus:
        isManagerRole(sessionUser.role)
          ? (res.data.auditStatus ?? 'PENDING')
          : res.data.auditStatus === 'APPROVED'
          ? 'PENDING'
          : (res.data.auditStatus ?? 'PENDING'),
    } as LedgerRow;
  });

  if (isCloudSyncActive()) {
    return upsertLedgerRowsCloud({
      clientId: params.clientId,
      assignedEmail: params.assignedEmail ?? (sessionUser.role === 'client' ? sessionUser.email : ''),
      entryKind: params.entryKind,
      rows: withIds,
      actorUid: sessionUser.id,
      isAdmin: isManagerRole(sessionUser.role),
    });
  }

  if (!isSupabaseConfigured || !supabase) {
    await upsertTinRecordsFromRows({ clientId: params.clientId, rows: withIds }).catch(() => undefined);
    return withIds;
  }

  const payload = withIds.map((r) =>
    mapLedgerRowToDb(r, params.clientId, params.entryKind, params.userId ?? sessionUser.id)
  );
  const { data, error } = await supabase
    .from('ledger_entries')
    .upsert(payload, { onConflict: 'id' })
    .select('*');

  if (error) throw new Error(error.message);
  await upsertTinRecordsFromRows({ clientId: params.clientId, rows: withIds }).catch(() => undefined);
  return (data ?? []).map((d) => mapLedgerRowFromDb(d as Record<string, unknown>));
}

export async function deleteLedgerRowRemote(rowId: string, clientId?: string): Promise<void> {
  const sessionUser = await requireAuthenticatedUser();
  if (isCloudSyncActive()) {
    const targetClientId = clientId || sessionUser.clientDirectoryId;
    if (!targetClientId) {
      throw new Error('Client directory ID required to delete cloud ledger entry.');
    }
    await requireDirectoryAccess(targetClientId);
    await deleteLedgerRowCloud(targetClientId, rowId);
    return;
  }
  if (!isSupabaseConfigured || !supabase) return;
  let query = supabase.from('ledger_entries').delete().eq('id', rowId);
  if (!isManagerRole(sessionUser.role)) {
    if (!sessionUser.clientDirectoryId) {
      throw new Error('Unauthorized: no client directory assigned.');
    }
    query = query.eq('client_directory_id', sessionUser.clientDirectoryId);
  }
  const { error } = await query;
  if (error) throw new Error(error.message);
}

export async function clearLedgerRowsPeriodRemote(
  clientId: string,
  entryKind: LedgerEntryKind,
  idsToDelete: string[]
): Promise<void> {
  await requireDirectoryAccess(clientId);
  if (isCloudSyncActive()) {
    await clearLedgerRowsPeriodCloud(clientId, idsToDelete);
    return;
  }
  if (!isSupabaseConfigured || !supabase || idsToDelete.length === 0) return;
  const { error } = await supabase
    .from('ledger_entries')
    .delete()
    .eq('client_directory_id', clientId)
    .eq('entry_type', entryKind)
    .in('id', idsToDelete);
  if (error) throw new Error(error.message);
}

export async function updateLedgerAuditStatus(
  rowId: string,
  auditStatus: AuditStatus,
  auditNote = '',
  clientId?: string
): Promise<void> {
  await requireDirectoryManagerUser();
  if (isCloudSyncActive()) {
    if (!clientId) {
      throw new Error('Client directory ID required for cloud audit update.');
    }
    await updateLedgerAuditStatusCloud(clientId, rowId, auditStatus, auditNote);
    return;
  }
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase
    .from('ledger_entries')
    .update({ audit_status: auditStatus, audit_note: stripControlChars(auditNote).slice(0, 500) })
    .eq('id', rowId);
  if (error) throw new Error(error.message);
}

// ----------------------------------------------------------------------------
// Large .XLSX Storage Vault Metadata Operations
// ----------------------------------------------------------------------------

export async function listVaultFiles(clientDirectoryId?: string): Promise<VaultXlsxFile[]> {
  const sessionUser = await requireAuthenticatedUser();
  const scopedClientId =
    isManagerRole(sessionUser.role) ? clientDirectoryId : sessionUser.clientDirectoryId ?? '__none__';

  if (clientDirectoryId && !isManagerRole(sessionUser.role) && clientDirectoryId !== sessionUser.clientDirectoryId) {
    throw new Error('Unauthorized: cannot list vault files for another client directory.');
  }

  if (isCloudSyncActive()) {
    return listVaultFilesCloud(sessionUser, clientDirectoryId);
  }

  if (!isSupabaseConfigured || !supabase) {
    ensurePreviewDirectoriesBootstrapped();
    const all = safeLoadJson<VaultXlsxFile[]>(PORTAL_KEYS.VAULT_FILES, []);
    if (scopedClientId) {
      return all.filter((f) => f.clientDirectoryId === scopedClientId);
    }
    const visibleIds = new Set((await listClientDirectories()).map((d) => d.id));
    return all.filter((f) => visibleIds.has(f.clientDirectoryId));
  }

  let query = supabase
    .from('xlsx_files')
    .select('*')
    .order('created_at', { ascending: false });

  if (scopedClientId) {
    query = query.eq('client_directory_id', scopedClientId);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => mapVaultFileFromDb(row as Record<string, unknown>));
}

async function createVaultFileMetadata(
  input: Omit<VaultXlsxFile, 'id' | 'createdAt' | 'updatedAt'>,
  assignedEmail = ''
): Promise<VaultXlsxFile> {
  const sessionUser = await requireDirectoryAccess(input.clientDirectoryId);
  const parsed = vaultMetadataInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || 'Invalid vault file metadata.');
  }
  const clean = parsed.data;
  if (!clean.storagePath.startsWith(`${sanitizeSegment(clean.clientDirectoryId, 'unassigned')}/`)) {
    throw new Error('Storage path does not match target client directory.');
  }

  if (isCloudSyncActive()) {
    const fileId = sanitizeDocId(`auto_${clean.taxPeriod}`, 'vault');
    return upsertVaultFileCloud({
      clientId: clean.clientDirectoryId,
      assignedEmail,
      fileId,
      data: clean,
      actorUid: sessionUser.id,
    });
  }

  const now = new Date().toISOString();
  if (!isSupabaseConfigured || !supabase) {
    const all = safeLoadJson<VaultXlsxFile[]>(PORTAL_KEYS.VAULT_FILES, []);
    const created: VaultXlsxFile = {
      ...clean,
      id: toUuidLikeId(),
      createdAt: now,
      updatedAt: now,
    };
    safeSaveJson(PORTAL_KEYS.VAULT_FILES, [created, ...all]);
    emitBrowserSync('VAULT', clean.clientDirectoryId);
    return created;
  }

  const { data, error } = await supabase
    .from('xlsx_files')
    .insert({
      client_directory_id: clean.clientDirectoryId,
      file_name: clean.fileName,
      storage_path: clean.storagePath,
      bucket_name: clean.bucketName,
      size_bytes: clean.sizeBytes,
      tax_year: clean.taxYear,
      tax_period: clean.taxPeriod,
      entry_scope: clean.entryScope,
      sheet_name: clean.sheetName ?? '',
      preview_headers: clean.previewHeaders,
      preview_rows: clean.previewRows,
      uploaded_by: clean.uploadedBy || null,
      uploaded_by_email: clean.uploadedByEmail,
      notes: clean.notes ?? '',
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Failed to record .xlsx file metadata.');
  }

  return mapVaultFileFromDb(data as Record<string, unknown>);
}

export async function deleteVaultFileRecord(file: VaultXlsxFile): Promise<void> {
  const sessionUser = await requireDirectoryAccess(file.clientDirectoryId);
  const isAutoManaged = file.storagePath.includes('/auto_');
  if (!isManagerRole(sessionUser.role) && !isAutoManaged) {
    throw new Error('Only administrators may permanently delete archived vault workbooks.');
  }
  await removeVaultStorageObject(file.storagePath, file.bucketName);

  if (isCloudSyncActive()) {
    await deleteVaultFileCloud(file.clientDirectoryId, file.id);
    return;
  }

  if (!isSupabaseConfigured || !supabase) {
    const all = safeLoadJson<VaultXlsxFile[]>(PORTAL_KEYS.VAULT_FILES, []);
    safeSaveJson(
      PORTAL_KEYS.VAULT_FILES,
      all.filter((f) => f.id !== file.id)
    );
    emitBrowserSync('VAULT', file.clientDirectoryId);
    return;
  }

  const { error } = await supabase.from('xlsx_files').delete().eq('id', file.id);
  if (error) throw new Error(error.message);
}

export async function downloadVaultXlsxBlob(file: VaultXlsxFile): Promise<Blob | null> {
  const sessionUser = await requireDirectoryAccess(file.clientDirectoryId);

  if (isCloudSyncActive()) {
    const cloudBlob = await downloadVaultFileBlobCloud(
      file.clientDirectoryId,
      file.id,
      sessionUser
    );
    if (cloudBlob) {
      return cloudBlob;
    }
    return readLocalVaultBlob(file.storagePath);
  }

  if (!isSupabaseConfigured || !supabase) {
    return readLocalVaultBlob(file.storagePath);
  }

  const { data, error } = await supabase.storage
    .from(file.bucketName || VAULT_BUCKET)
    .download(file.storagePath);
  if (error || !data) {
    return readLocalVaultBlob(file.storagePath);
  }
  return data;
}

export async function uploadCustomXlsxToVault(params: {
  client: ClientDirectory;
  file: File;
  taxYear?: string;
  taxPeriod?: string;
  entryScope?: VaultEntryScope;
  notes?: string;
  onProgress?: (percent: number, loadedBytes: number) => void;
}): Promise<VaultXlsxFile> {
  const { client, file, onProgress } = params;
  const sessionUser = await requireDirectoryAccess(client.id);
  const cleanYear = sanitizeSegment(
    (params.taxYear || '').trim() || String(Math.max(2026, new Date().getFullYear())),
    '2026'
  );
  const cleanPeriod = sanitizeSegment((params.taxPeriod || '').trim() || cleanYear, cleanYear);
  const cleanName = sanitizeFilename(file.name);
  const fileId = generateFirestoreDocId('vault');
  const storagePath = `${sanitizeSegment(client.id, 'unassigned')}/${cleanYear}/${cleanPeriod}/${fileId}_${cleanName}`;
  const preview = await previewXlsxFirst20Rows(file);
  const entryScope: VaultEntryScope = params.entryScope ?? 'SLP';
  const notes = stripControlChars(params.notes ?? 'Uploaded workbook').slice(0, 500);

  await uploadXlsxDirectToVault({
    file,
    storagePath,
    onProgress: (pct, bytes) => onProgress?.(Math.min(50, Math.round(pct / 2)), bytes),
  });

  if (isCloudSyncActive()) {
    const saved = await upsertVaultFileCloud({
      clientId: client.id,
      assignedEmail: client.assignedEmail ?? '',
      fileId,
      data: {
        clientDirectoryId: client.id,
        fileName: cleanName,
        storagePath,
        bucketName: VAULT_BUCKET,
        sizeBytes: file.size,
        taxYear: cleanYear,
        taxPeriod: cleanPeriod,
        entryScope,
        sheetName: preview.sheetNames.join(' & ') || preview.sheetName || 'Sheet1',
        previewHeaders: preview.headers,
        previewRows: preview.rows.slice(0, 20),
        uploadedBy: sessionUser.id,
        uploadedByEmail: sessionUser.email,
        notes,
      },
      actorUid: sessionUser.id,
    });
    await uploadVaultFileChunksCloud({
      clientId: client.id,
      fileId: saved.id,
      assignedEmail: client.assignedEmail ?? '',
      actorUid: sessionUser.id,
      fileOrBlob: file,
      onProgress: (pct, bytes) => onProgress?.(50 + Math.round(pct / 2), bytes),
    });
    return saved;
  }

  onProgress?.(100, file.size);
  return createVaultFileMetadata(
    {
      clientDirectoryId: client.id,
      fileName: cleanName,
      storagePath,
      bucketName: VAULT_BUCKET,
      sizeBytes: file.size,
      taxYear: cleanYear,
      taxPeriod: cleanPeriod,
      entryScope,
      sheetName: preview.sheetNames.join(' & ') || preview.sheetName || 'Sheet1',
      previewHeaders: preview.headers,
      previewRows: preview.rows.slice(0, 20),
      uploadedBy: sessionUser.id,
      uploadedByEmail: sessionUser.email,
      notes,
    },
    client.assignedEmail ?? ''
  );
}

/**
 * Automatically generates and upserts (or removes if empty) a client's consolidated
 * Sales & Purchases .xlsx workbook (2 sheets: SALES and PURCHASES) into Admin Storage.
 */
export async function syncConsolidatedPeriodToAdminVault(params: {
  client: ClientDirectory;
  month: string;
  year: string;
  salesRowsForPeriod: LedgerRow[];
  purchasesRowsForPeriod: LedgerRow[];
  userId?: string;
  userEmail?: string;
}): Promise<VaultXlsxFile | null> {
  const {
    client,
    month,
    year,
    salesRowsForPeriod,
    purchasesRowsForPeriod,
    userId,
    userEmail,
  } = params;
  const sessionUser = await requireDirectoryAccess(client.id);
  const entryScope: VaultEntryScope = 'SLP';
  const fallbackYear = String(new Date().getFullYear());
  const cleanYear = sanitizeSegment((year || '').trim() || fallbackYear, fallbackYear);
  const cleanMonth = (month || 'GENERAL').trim().toUpperCase() || 'GENERAL';
  const taxPeriod = cleanMonth !== 'GENERAL' ? `${cleanMonth}-${cleanYear}` : cleanYear;
  const fileName = sanitizeFilename(
    `${client.slug}_SALES_AND_PURCHASES_${cleanMonth}_${cleanYear}.xlsx`
  );
  const storagePath = `${sanitizeSegment(client.id, 'unassigned')}/${cleanYear}/${sanitizeSegment(
    taxPeriod,
    'GENERAL'
  )}/auto_${fileName}`;

  let existing: VaultXlsxFile | undefined;
  let legacySplitFiles: VaultXlsxFile[] = [];

  if (isCloudSyncActive()) {
    const mapped = await listVaultFilesCloud(sessionUser, client.id);
    existing = mapped.find((f) => f.storagePath === storagePath || f.taxPeriod === taxPeriod);
    legacySplitFiles = mapped.filter(
      (f) =>
        f.taxPeriod === taxPeriod &&
        f.storagePath !== storagePath &&
        f.storagePath.includes('/auto_') &&
        (f.entryScope === 'SALES' || f.entryScope === 'EXPENSE')
    );
  } else if (!isSupabaseConfigured || !supabase) {
    ensurePreviewDirectoriesBootstrapped();
    const all = safeLoadJson<VaultXlsxFile[]>(PORTAL_KEYS.VAULT_FILES, []);
    existing = all.find(
      (f) => f.clientDirectoryId === client.id && f.storagePath === storagePath
    );
    legacySplitFiles = all.filter(
      (f) =>
        f.clientDirectoryId === client.id &&
        f.taxPeriod === taxPeriod &&
        f.storagePath !== storagePath &&
        f.storagePath.includes('/auto_') &&
        (f.entryScope === 'SALES' || f.entryScope === 'EXPENSE')
    );
  } else {
    const { data: periodRows } = await supabase
      .from('xlsx_files')
      .select('*')
      .eq('client_directory_id', client.id)
      .eq('tax_period', taxPeriod);
    const mapped = (periodRows ?? []).map((r) => mapVaultFileFromDb(r as Record<string, unknown>));
    existing = mapped.find((f) => f.storagePath === storagePath);
    legacySplitFiles = mapped.filter(
      (f) =>
        f.storagePath !== storagePath &&
        f.storagePath.includes('/auto_') &&
        (f.entryScope === 'SALES' || f.entryScope === 'EXPENSE')
    );
  }

  for (const legacyFile of legacySplitFiles) {
    try {
      await deleteVaultFileRecord(legacyFile);
    } catch {
      // ignore cleanup if storage/db delete policy restricts non-admin deletion
    }
  }

  const totalRows = salesRowsForPeriod.length + purchasesRowsForPeriod.length;
  if (totalRows === 0) {
    if (!existing) return null;
    try {
      await deleteVaultFileRecord(existing);
      return null;
    } catch {
      // fall through and overwrite workbook with 0 rows
    }
  }

  const blob = buildConsolidatedFilingXlsxBlob(salesRowsForPeriod, purchasesRowsForPeriod);
  const file = new File([blob], fileName, {
    type:
      blob.type ||
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const preview = await previewXlsxFirst20Rows(file);

  await uploadXlsxDirectToVault({
    file,
    storagePath,
    onProgress: () => {},
  });

  const notes = `Consolidated (SALES: ${salesRowsForPeriod.length}, PURCHASES: ${purchasesRowsForPeriod.length})`;

  if (isCloudSyncActive()) {
    const fileId = existing?.id || sanitizeDocId(`auto_${taxPeriod}`, 'vault');
    const saved = await upsertVaultFileCloud({
      clientId: client.id,
      assignedEmail: client.assignedEmail ?? '',
      fileId,
      data: {
        clientDirectoryId: client.id,
        fileName,
        storagePath,
        bucketName: VAULT_BUCKET,
        sizeBytes: file.size,
        taxYear: cleanYear,
        taxPeriod,
        entryScope,
        sheetName: preview.sheetNames.join(' & ') || preview.sheetName || 'SALES & PURCHASES',
        previewHeaders: preview.headers,
        previewRows: preview.rows.slice(0, 20),
        uploadedBy: userId ?? sessionUser.id,
        uploadedByEmail: userEmail ?? sessionUser.email,
        notes,
      },
      actorUid: sessionUser.id,
    });
    await uploadVaultFileChunksCloud({
      clientId: client.id,
      fileId: saved.id,
      assignedEmail: client.assignedEmail ?? '',
      actorUid: sessionUser.id,
      fileOrBlob: file,
    });
    return saved;
  }

  if (existing) {
    const now = new Date().toISOString();
    if (!isSupabaseConfigured || !supabase) {
      const all = safeLoadJson<VaultXlsxFile[]>(PORTAL_KEYS.VAULT_FILES, []);
      const updated: VaultXlsxFile = {
        ...existing,
        fileName,
        entryScope,
        sizeBytes: file.size,
        taxYear: cleanYear,
        taxPeriod,
        sheetName: preview.sheetNames.join(' & ') || preview.sheetName,
        previewHeaders: preview.headers,
        previewRows: preview.rows.slice(0, 20),
        uploadedBy: userId ?? existing.uploadedBy,
        uploadedByEmail: userEmail ?? existing.uploadedByEmail,
        notes,
        updatedAt: now,
      };
      safeSaveJson(
        PORTAL_KEYS.VAULT_FILES,
        all.map((f) => (f.id === existing.id ? updated : f))
      );
      return updated;
    }

    const { data, error } = await supabase
      .from('xlsx_files')
      .update({
        file_name: fileName,
        entry_scope: entryScope,
        size_bytes: file.size,
        tax_year: cleanYear,
        tax_period: taxPeriod,
        sheet_name: preview.sheetNames.join(' & ') || preview.sheetName || 'SALES & PURCHASES',
        preview_headers: preview.headers,
        preview_rows: preview.rows.slice(0, 20),
        uploaded_by: userId || null,
        uploaded_by_email: userEmail ?? '',
        notes,
      })
      .eq('id', existing.id)
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(error?.message || 'Failed to update consolidated .xlsx metadata.');
    }
    return mapVaultFileFromDb(data as Record<string, unknown>);
  }

  return createVaultFileMetadata(
    {
      clientDirectoryId: client.id,
      fileName,
      storagePath,
      bucketName: VAULT_BUCKET,
      sizeBytes: file.size,
      taxYear: cleanYear,
      taxPeriod,
      entryScope,
      sheetName: preview.sheetNames.join(' & ') || preview.sheetName || 'SALES & PURCHASES',
      previewHeaders: preview.headers,
      previewRows: preview.rows.slice(0, 20),
      uploadedBy: userId ?? '',
      uploadedByEmail: userEmail ?? '',
      notes,
    },
    client.assignedEmail ?? ''
  );
}
