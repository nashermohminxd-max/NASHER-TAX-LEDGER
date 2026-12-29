import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from 'firebase/firestore';
import { upgradePurchasesRows, upgradeSalesRows, upgradeTinRecords } from '@/data/seedData';
import {
  decryptSecretWithPassword,
  decryptWithAdminPrivateKey,
  encryptSecretWithPassword,
  encryptWithAdminPublicKey,
  generateAdminKeyPair,
  hashPassword,
  randomHex,
  sha256Hex,
  verifyPassword,
} from '@/lib/crypto';
import { db, handleFirestoreError, OperationType } from '@/lib/firebase';
import {
  AUTH_RATE_LIMIT,
  assertWithinRateLimit,
  clearRateLimit,
  recordRateLimitFailure,
} from '@/lib/rateLimit';
import { readLocalVaultBlob } from '@/lib/vaultService';
import { stripControlChars, TERMS_VERSION } from '@/lib/validation';
import type {
  BusinessRegistrationInput,
  ClientDirectory,
  PasswordResetRequest,
  RegistrationRequest,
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
  isLegacySampleClient,
  loadClientWorkspace,
  safeLoadJson,
  slugifyClientName,
  stripLegacyDefaultAccountTitles,
} from '@/utils/clientStorage';
import { FILING_MONTHS, extractYearFromDate, formatTin, normalizeTinDigits } from '@/utils/taxEngine';

export const BOOTSTRAPPED_ADMIN_USERNAME = 'staff.npbservices';
export const BOOTSTRAPPED_ADMIN_EMAIL_ALIAS = 'staff.npbservices@gmail.com';
const BOOTSTRAPPED_ADMIN_SALT = 'h2GHtYMLJSuMEWZqGdhdUw==';
const BOOTSTRAPPED_ADMIN_HASH = 'PJ99zkiGT4SNGM4EYX9JcqBTYccCkhv0oYyKZpEiW7w=';
export const BOOTSTRAPPED_ADMIN_ACCOUNT_ID =
  'acct_24d3c9ce562b7e1ceeafcc8d5d8010f5eab05abb9c76b3642fd35c487083c701';

const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024;
const DEFAULT_MONTH_COVER = FILING_MONTHS[new Date().getMonth()];
const DEFAULT_YEAR_COVER = String(Math.max(2026, new Date().getFullYear()));

interface WrappedAccountSecrets {
  spaceId?: string;
  clientDirectoryId: string | null;
  editSecret: string;
  adminPrivateKeyB64?: string;
}

export interface CloudSession {
  accountId: string;
  user: UserProfile;
  spaceId: string;
  editSecret: string;
  adminPublicKeyB64: string;
  adminPrivateKeyB64?: string;
}

const CLOUD_SESSION_STORAGE_KEY = 'npb_central_cloud_session_v1';

// In-memory cache backed by localStorage so refreshes and mobile background reloads do not auto-log out
let activeCloudSession: CloudSession | null = null;

function isValidStoredCloudSession(raw: unknown): raw is CloudSession {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Partial<CloudSession>;
  return Boolean(
    typeof obj.accountId === 'string' &&
      obj.accountId.startsWith('acct_') &&
      typeof obj.spaceId === 'string' &&
      obj.spaceId.startsWith('cs_') &&
      typeof obj.editSecret === 'string' &&
      obj.editSecret.length > 0 &&
      typeof obj.adminPublicKeyB64 === 'string' &&
      obj.adminPublicKeyB64.length > 0 &&
      obj.user &&
      typeof obj.user.id === 'string' &&
      typeof obj.user.email === 'string' &&
      (obj.user.role === 'admin' || obj.user.role === 'staff' || obj.user.role === 'client')
  );
}

function readPersistedCloudSession(): CloudSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CLOUD_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidStoredCloudSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writePersistedCloudSession(session: CloudSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (session) {
      localStorage.setItem(CLOUD_SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(CLOUD_SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage quota or privacy mode errors
  }
}

export function getActiveCloudSession(): CloudSession | null {
  if (!activeCloudSession) {
    const restored = readPersistedCloudSession();
    if (restored) {
      activeCloudSession = restored;
    }
  }
  return activeCloudSession;
}

export function setActiveCloudSession(session: CloudSession | null): void {
  activeCloudSession = session;
  writePersistedCloudSession(session);
}

export function isCentralCloudSessionActive(): boolean {
  const session = getActiveCloudSession();
  return Boolean(session && session.spaceId);
}

function requireActiveCloudSession(): CloudSession {
  if (!activeCloudSession || !activeCloudSession.spaceId) {
    throw new Error('Central Cloud Sync session expired or inactive. Please sign in.');
  }
  return activeCloudSession;
}

function reportSnapshotError(
  err: unknown,
  operationType: OperationType,
  path: string,
  onError?: (error: Error) => void
): void {
  try {
    handleFirestoreError(err, operationType, path);
  } catch (wrapped) {
    const errorObj = wrapped instanceof Error ? wrapped : new Error(String(wrapped));
    if (onError) {
      onError(errorObj);
    } else {
      console.error(errorObj.message);
    }
  }
}

export function normalizeAccountUsername(identifier: string): string {
  const clean = stripControlChars(identifier).toLowerCase();
  if (clean === BOOTSTRAPPED_ADMIN_EMAIL_ALIAS) {
    return BOOTSTRAPPED_ADMIN_USERNAME;
  }
  return clean;
}

export async function computePortalAccountId(username: string): Promise<string> {
  const normalized = normalizeAccountUsername(username);
  const digest = await sha256Hex(`npb-acct:${normalized}`);
  return `acct_${digest}`;
}

export function sanitizeDocId(raw: string, prefix = 'id'): string {
  const cleaned = (raw || '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  if (cleaned) return cleaned;
  return `${prefix}_${Date.now().toString(36)}`;
}

export function generateFirestoreDocId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return sanitizeDocId(crypto.randomUUID(), prefix);
  }
  return sanitizeDocId(`${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, prefix);
}

function toIsoString(val: unknown): string {
  if (
    val &&
    typeof val === 'object' &&
    'toDate' in val &&
    typeof (val as { toDate: () => Date }).toDate === 'function'
  ) {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val.trim()) return val;
  return new Date().toISOString();
}

function clampStr(val: unknown, maxLen: number): string {
  return stripControlChars(String(val ?? '')).slice(0, maxLen);
}

function clampNumOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(-1e12, Math.min(1e12, n));
}

function mapUserRole(raw: unknown): UserRole {
  if (raw === 'admin') return 'admin';
  if (raw === 'staff') return 'staff';
  return 'client';
}

function mapStaffAccountDoc(id: string, data: DocumentData): StaffDirectoryAccount {
  return {
    id,
    staffAccountId: String(data.staffAccountId ?? id),
    username: String(data.username ?? ''),
    fullName: String(data.fullName ?? ''),
    staffSpaceId: String(data.staffSpaceId ?? ''),
    status: data.status === 'revoked' ? 'revoked' : 'active',
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapDirectoryDoc(id: string, data: DocumentData): ClientDirectory {
  return {
    id,
    slug: String(data.slug ?? id),
    companyName: String(data.companyName ?? ''),
    tradeName: String(data.tradeName ?? ''),
    tin: String(data.tin ?? ''),
    rdoCode: String(data.rdoCode ?? ''),
    taxClassification: data.taxClassification === 'NON_VAT' ? 'NON_VAT' : 'VAT',
    storageQuotaBytes: Number(data.storageQuotaBytes ?? DEFAULT_QUOTA_BYTES),
    assignedEmail: data.assignedEmail ? String(data.assignedEmail) : undefined,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapLedgerDoc(id: string, data: DocumentData): LedgerRow {
  return {
    id,
    splitGroupId: data.splitGroupId ? String(data.splitGroupId) : undefined,
    entryKind: (data.entryKind as LedgerEntryKind) || 'SALES',
    auditStatus: (data.auditStatus as AuditStatus) || 'PENDING',
    auditNote: data.auditNote ? String(data.auditNote) : '',
    date: String(data.date ?? ''),
    month: String(data.month ?? ''),
    branchTradeName: String(data.branchTradeName ?? ''),
    payor: String(data.payor ?? ''),
    tin: String(data.tin ?? ''),
    address: String(data.address ?? ''),
    address2: String(data.address2 ?? ''),
    category: (data.category as LedgerRow['category']) || 'GOODS',
    privateOrGovt: data.privateOrGovt === 'GOVT' ? 'GOVT' : 'PRIVATE',
    payeeClassification: (data.payeeClassification as LedgerRow['payeeClassification']) || 'N/A',
    supportingDocs: String(data.supportingDocs ?? ''),
    referenceNo: String(data.referenceNo ?? ''),
    particular: String(data.particular ?? ''),
    accountTitle: String(data.accountTitle ?? ''),
    withholdingAgent: data.withholdingAgent === 'NO' ? 'NO' : 'YES',
    nonVatExempt: clampNumOrNull(data.nonVatExempt),
    grossOfVat: clampNumOrNull(data.grossOfVat),
    netOfVat: clampNumOrNull(data.netOfVat),
    vat: clampNumOrNull(data.vat),
    total: clampNumOrNull(data.total),
    wtGoods1: clampNumOrNull(data.wtGoods1),
    wtServices2: clampNumOrNull(data.wtServices2),
    wtRental5: clampNumOrNull(data.wtRental5),
    wtVat5: clampNumOrNull(data.wtVat5),
    actual: clampNumOrNull(data.actual),
    remarks: String(data.remarks ?? ''),
    applyGovtVat5: Boolean(data.applyGovtVat5),
    manualOverride: Boolean(data.manualOverride),
    createdAt: String(data.clientCreatedAt || toIsoString(data.createdAt)),
    updatedAt: String(data.clientUpdatedAt || toIsoString(data.updatedAt)),
  };
}

function mapTinDoc(id: string, data: DocumentData): TinRecord {
  return {
    id,
    tin: String(data.tin ?? ''),
    digits: String(data.digits ?? ''),
    payor: String(data.payor ?? ''),
    branchTradeName: String(data.branchTradeName ?? ''),
    address: String(data.address ?? ''),
    address2: String(data.address2 ?? ''),
    defaultPrivateOrGovt: data.defaultPrivateOrGovt === 'GOVT' ? 'GOVT' : 'PRIVATE',
    defaultCategory: (data.defaultCategory as TinRecord['defaultCategory']) || 'GOODS',
    defaultTaxStatus: data.defaultTaxStatus === 'NON_VAT' ? 'NON_VAT' : 'VATABLE',
    defaultPayeeClassification:
      data.defaultPayeeClassification === 'INDIVIDUAL' ||
      data.defaultPayeeClassification === 'CORP' ||
      data.defaultPayeeClassification === 'N/A'
        ? data.defaultPayeeClassification
        : 'N/A',
    defaultAccountTitle: String(data.defaultAccountTitle ?? ''),
    defaultWithholdingAgent: data.defaultWithholdingAgent === 'NO' ? 'NO' : 'YES',
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapVaultDoc(id: string, data: DocumentData): VaultXlsxFile {
  const rowMaps = Array.isArray(data.previewRowMaps) ? data.previewRowMaps : [];
  const previewRows: string[][] = rowMaps.map((m) =>
    m && typeof m === 'object' && Array.isArray((m as { cells?: unknown }).cells)
      ? (m as { cells: unknown[] }).cells.map((c) => String(c ?? ''))
      : []
  );
  return {
    id,
    clientDirectoryId: String(data.clientDirectoryId ?? ''),
    fileName: String(data.fileName ?? 'workbook.xlsx'),
    storagePath: String(data.storagePath ?? ''),
    bucketName: String(data.bucketName ?? 'ledger-vault'),
    sizeBytes: Number(data.sizeBytes ?? 0),
    taxYear: String(data.taxYear ?? DEFAULT_YEAR_COVER),
    taxPeriod: String(data.taxPeriod ?? `${DEFAULT_MONTH_COVER}-${DEFAULT_YEAR_COVER}`),
    entryScope: (data.entryScope as VaultEntryScope) || 'SLP',
    sheetName: data.sheetName ? String(data.sheetName) : undefined,
    previewHeaders: Array.isArray(data.previewHeaders)
      ? data.previewHeaders.map((h) => String(h ?? ''))
      : [],
    previewRows,
    uploadedBy: String(data.uploadedBy ?? ''),
    uploadedByEmail: String(data.uploadedByEmail ?? ''),
    notes: data.notes ? String(data.notes) : '',
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function safeCategory(val: unknown): LedgerRow['category'] {
  return val === 'N/A' || val === 'GOODS' || val === 'SERVICES' || val === 'RENTAL' ? val : 'GOODS';
}

function safePayeeClass(val: unknown): LedgerRow['payeeClassification'] {
  return val === 'N/A' || val === 'INDIVIDUAL' || val === 'CORP' ? val : 'N/A';
}

function safeAuditStatus(val: unknown): AuditStatus {
  return val === 'PENDING' || val === 'APPROVED' || val === 'FLAGGED' ? val : 'PENDING';
}

function safeVaultScope(val: unknown): VaultEntryScope {
  return val === 'GENERAL' || val === 'SALES' || val === 'PURCHASES' || val === 'EXPENSE' || val === 'SLP'
    ? val
    : 'SLP';
}

function buildLedgerEntryCreatePayload(
  spaceId: string,
  row: LedgerRow,
  clientId: string,
  assignedEmail: string,
  entryKind: LedgerEntryKind,
  actorUid: string,
  isAdmin: boolean
): Record<string, unknown> {
  const safeAuditStatusVal: AuditStatus = isAdmin
    ? safeAuditStatus(row.auditStatus)
    : 'PENDING';
  const safeAuditNote = isAdmin ? clampStr(row.auditNote ?? '', 500) : '';
  const payload: Record<string, unknown> = {
    spaceId,
    clientDirectoryId: clientId,
    assignedEmail: clampStr(assignedEmail.toLowerCase(), 160),
    entryKind,
    auditStatus: safeAuditStatusVal,
    auditNote: safeAuditNote,
    date: clampStr(row.date, 32),
    month: clampStr(row.month, 24),
    filingYear: clampStr(extractYearFromDate(row.date), 16),
    branchTradeName: clampStr(row.branchTradeName, 200),
    payor: clampStr(row.payor, 250),
    tin: clampStr(row.tin, 32),
    address: clampStr(row.address, 300),
    address2: clampStr(row.address2 ?? '', 300),
    category: safeCategory(row.category),
    privateOrGovt: row.privateOrGovt === 'GOVT' ? 'GOVT' : 'PRIVATE',
    payeeClassification: safePayeeClass(row.payeeClassification),
    supportingDocs: clampStr(row.supportingDocs ?? '', 120),
    referenceNo: clampStr(row.referenceNo ?? '', 120),
    particular: clampStr(row.particular ?? '', 300),
    accountTitle: clampStr(row.accountTitle ?? '', 150),
    withholdingAgent: row.withholdingAgent === 'NO' ? 'NO' : 'YES',
    nonVatExempt: clampNumOrNull(row.nonVatExempt),
    grossOfVat: clampNumOrNull(row.grossOfVat),
    netOfVat: clampNumOrNull(row.netOfVat),
    vat: clampNumOrNull(row.vat),
    total: clampNumOrNull(row.total),
    wtGoods1: clampNumOrNull(row.wtGoods1),
    wtServices2: clampNumOrNull(row.wtServices2),
    wtRental5: clampNumOrNull(row.wtRental5),
    wtVat5: clampNumOrNull(row.wtVat5),
    actual: clampNumOrNull(row.actual),
    remarks: clampStr(row.remarks ?? '', 500),
    applyGovtVat5: Boolean(row.applyGovtVat5),
    manualOverride: Boolean(row.manualOverride),
    clientCreatedAt: clampStr(row.createdAt || new Date().toISOString(), 64),
    clientUpdatedAt: clampStr(row.updatedAt || new Date().toISOString(), 64),
    createdBy: actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (row.splitGroupId) {
    payload.splitGroupId = clampStr(row.splitGroupId, 128);
  }
  return payload;
}

function buildLedgerEntryUpdatePayload(
  row: LedgerRow,
  entryKind: LedgerEntryKind,
  isAdmin: boolean
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    entryKind,
    date: clampStr(row.date, 32),
    month: clampStr(row.month, 24),
    filingYear: clampStr(extractYearFromDate(row.date), 16),
    branchTradeName: clampStr(row.branchTradeName, 200),
    payor: clampStr(row.payor, 250),
    tin: clampStr(row.tin, 32),
    address: clampStr(row.address, 300),
    address2: clampStr(row.address2 ?? '', 300),
    category: safeCategory(row.category),
    privateOrGovt: row.privateOrGovt === 'GOVT' ? 'GOVT' : 'PRIVATE',
    payeeClassification: safePayeeClass(row.payeeClassification),
    supportingDocs: clampStr(row.supportingDocs ?? '', 120),
    referenceNo: clampStr(row.referenceNo ?? '', 120),
    particular: clampStr(row.particular ?? '', 300),
    accountTitle: clampStr(row.accountTitle ?? '', 150),
    withholdingAgent: row.withholdingAgent === 'NO' ? 'NO' : 'YES',
    nonVatExempt: clampNumOrNull(row.nonVatExempt),
    grossOfVat: clampNumOrNull(row.grossOfVat),
    netOfVat: clampNumOrNull(row.netOfVat),
    vat: clampNumOrNull(row.vat),
    total: clampNumOrNull(row.total),
    wtGoods1: clampNumOrNull(row.wtGoods1),
    wtServices2: clampNumOrNull(row.wtServices2),
    wtRental5: clampNumOrNull(row.wtRental5),
    wtVat5: clampNumOrNull(row.wtVat5),
    actual: clampNumOrNull(row.actual),
    remarks: clampStr(row.remarks ?? '', 500),
    applyGovtVat5: Boolean(row.applyGovtVat5),
    manualOverride: Boolean(row.manualOverride),
    clientUpdatedAt: clampStr(row.updatedAt || new Date().toISOString(), 64),
    updatedAt: serverTimestamp(),
  };
  if (row.splitGroupId) {
    payload.splitGroupId = clampStr(row.splitGroupId, 128);
  }
  if (isAdmin) {
    payload.auditStatus = safeAuditStatus(row.auditStatus);
    payload.auditNote = clampStr(row.auditNote ?? '', 500);
  }
  return payload;
}

// ----------------------------------------------------------------------------
// Central Cloud Authentication, Bootstrap & Password Management
// ----------------------------------------------------------------------------

interface LocalStoredUser {
  id: string;
  email: string;
  fullName: string;
  role: 'admin' | 'client';
  clientDirectoryId: string | null;
  passwordHash: string;
  passwordSalt: string;
}

export async function signInCentralCloud(
  identifier: string,
  password: string
): Promise<UserProfile> {
  const normalized = normalizeAccountUsername(identifier);
  if (!normalized) {
    throw new Error('Username is required.');
  }
  const rateKey = `central_login:${normalized}`;
  assertWithinRateLimit(rateKey, AUTH_RATE_LIMIT);

  const accountId = await computePortalAccountId(normalized);
  const accountPath = `portalAccounts/${accountId}`;

  let snap;
  try {
    snap = await getDoc(doc(db, 'portalAccounts', accountId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, accountPath);
  }

  // First-time Admin bootstrap or pending/rejected registration check
  if (!snap.exists()) {
    if (accountId !== BOOTSTRAPPED_ADMIN_ACCOUNT_ID) {
      // Check if user has a pending or rejected self-registration request
      try {
        const [credSnap, reqSnap] = await Promise.all([
          getDoc(doc(db, 'pendingCredentials', accountId)),
          getDoc(doc(db, 'registrationRequests', accountId)),
        ]);
        if (credSnap.exists() && reqSnap.exists()) {
          const cred = credSnap.data();
          const reqData = reqSnap.data();
          const ok = await verifyPassword(
            password,
            String(cred.passwordHash ?? ''),
            String(cred.passwordSalt ?? '')
          );
          if (ok && reqData.status !== 'approved') {
            clearRateLimit(rateKey);
            return {
              id: accountId,
              email: String(reqData.username ?? normalized),
              fullName: String(reqData.companyName ?? normalized),
              role: 'client',
              status: reqData.status === 'rejected' ? 'rejected' : 'pending',
              clientDirectoryId: null,
              companyName: String(reqData.companyName ?? ''),
              tradeName: String(reqData.tradeName ?? ''),
              tin: String(reqData.tin ?? ''),
              rdoCode: String(reqData.rdoCode ?? ''),
              taxClassification: reqData.taxClassification === 'NON_VAT' ? 'NON_VAT' : 'VAT',
              contactInfo: String(reqData.contactInfo ?? ''),
              rejectionReason: String(reqData.rejectionReason ?? ''),
              acceptedTermsAt: String(reqData.acceptedTermsAt ?? ''),
              acceptedTermsVersion: String(reqData.acceptedTermsVersion ?? TERMS_VERSION),
              createdAt: toIsoString(reqData.createdAt),
              updatedAt: toIsoString(reqData.updatedAt),
            };
          }
        }
      } catch {
        // Fall through to generic invalid credentials message
      }
      recordRateLimitFailure(rateKey, AUTH_RATE_LIMIT);
      throw new Error('Invalid username or password.');
    }

    const localUsers = safeLoadJson<LocalStoredUser[]>('nasher_portal_users_v1', []);
    const localAdmin = localUsers.find((u) => u.role === 'admin');
    const hashToCheck = localAdmin?.passwordHash || BOOTSTRAPPED_ADMIN_HASH;
    const saltToCheck = localAdmin?.passwordSalt || BOOTSTRAPPED_ADMIN_SALT;

    const valid = await verifyPassword(password, hashToCheck, saltToCheck);
    if (!valid) {
      recordRateLimitFailure(rateKey, AUTH_RATE_LIMIT);
      throw new Error('Invalid username or password.');
    }
    clearRateLimit(rateKey);

    const spaceId = `cs_${randomHex(32)}`;
    const { publicKeyB64, privateKeyB64 } = await generateAdminKeyPair();
    const editSecret = randomHex(32);
    const editCommitHash = await sha256Hex(editSecret);
    const adminEncryptedSecret = await encryptWithAdminPublicKey(publicKeyB64, editSecret);
    const { hash: passwordHash, salt: passwordSalt } = await hashPassword(password);

    const secretPayload: WrappedAccountSecrets = {
      spaceId,
      clientDirectoryId: null,
      editSecret,
      adminPrivateKeyB64: privateKeyB64,
    };
    const wrapped = await encryptSecretWithPassword(JSON.stringify(secretPayload), password);

    const fullName = localAdmin?.fullName || 'Noverben P. Bachiller, CPA';

    try {
      await setDoc(doc(db, 'cloudSpaces', spaceId), {
        spaceId,
        name: 'NPB CPA Central Ledger Cloud',
        adminPublicKeyB64: publicKeyB64,
        adminAccountId: accountId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `cloudSpaces/${spaceId}`);
    }

    try {
      await setDoc(doc(db, 'portalAccounts', accountId), {
        accountId,
        username: BOOTSTRAPPED_ADMIN_USERNAME,
        fullName,
        role: 'admin',
        status: 'active',
        clientDirectoryId: null,
        spaceId,
        passwordHash,
        passwordSalt,
        wrapSalt: wrapped.wrapSalt,
        wrappedIv: wrapped.wrappedIv,
        wrappedVaultKey: wrapped.wrappedVaultKey,
        editCommitHash,
        adminEncryptedSecret,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, accountPath);
    }

    const nowIso = new Date().toISOString();
    const profile: UserProfile = {
      id: accountId,
      email: BOOTSTRAPPED_ADMIN_USERNAME,
      fullName,
      role: 'admin',
      clientDirectoryId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    setActiveCloudSession({
      accountId,
      user: profile,
      spaceId,
      editSecret,
      adminPublicKeyB64: publicKeyB64,
      adminPrivateKeyB64: privateKeyB64,
    });

    try {
      await migrateLocalPreviewDataToCloudIfEmpty(accountId, spaceId);
    } catch {
      // Non-fatal if migration was already completed or no local clients exist
    }

    return profile;
  }

  // Existing Central Cloud account sign-in
  const data = snap.data();
  if (data.status !== 'active') {
    recordRateLimitFailure(rateKey, AUTH_RATE_LIMIT);
    throw new Error('This account has been revoked by the administrator.');
  }

  const valid = await verifyPassword(
    password,
    String(data.passwordHash ?? ''),
    String(data.passwordSalt ?? '')
  );
  if (!valid) {
    recordRateLimitFailure(rateKey, AUTH_RATE_LIMIT);
    throw new Error('Invalid username or password.');
  }

  let decryptedSecrets: WrappedAccountSecrets;
  try {
    const plain = await decryptSecretWithPassword(
      String(data.wrappedVaultKey ?? ''),
      String(data.wrappedIv ?? ''),
      String(data.wrapSalt ?? ''),
      password
    );
    decryptedSecrets = JSON.parse(plain) as WrappedAccountSecrets;
  } catch {
    throw new Error('Unable to unlock encrypted cloud sync keys for this account.');
  }

  const spaceId = decryptedSecrets.spaceId || String(data.spaceId ?? '');
  if (!spaceId.startsWith('cs_')) {
    throw new Error('Invalid Central Cloud Space reference.');
  }

  let adminPublicKeyB64 = '';
  try {
    const spaceSnap = await getDoc(doc(db, 'cloudSpaces', spaceId));
    if (!spaceSnap.exists()) {
      throw new Error('Central Cloud Space was not found.');
    }
    adminPublicKeyB64 = String(spaceSnap.data().adminPublicKeyB64 ?? '');
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `cloudSpaces/${spaceId}`);
  }

  // First login after approval using the applicant's own official password:
  // seal spaceId/clientDirectoryId and hand admin an encrypted editSecret copy.
  let activeEditSecret = decryptedSecrets.editSecret;
  const resolvedClientDirId =
    decryptedSecrets.clientDirectoryId ??
    (data.clientDirectoryId ? String(data.clientDirectoryId) : null);

  if (!decryptedSecrets.spaceId || String(data.adminEncryptedSecret ?? '') === 'PENDING_FIRST_LOGIN') {
    const nextEditSecret = randomHex(32);
    const nextCommitHash = await sha256Hex(nextEditSecret);
    const nextAdminEncrypted = await encryptWithAdminPublicKey(adminPublicKeyB64, nextEditSecret);
    const sealed = await encryptSecretWithPassword(
      JSON.stringify({
        spaceId,
        clientDirectoryId: resolvedClientDirId,
        editSecret: nextEditSecret,
        ...(decryptedSecrets.adminPrivateKeyB64
          ? { adminPrivateKeyB64: decryptedSecrets.adminPrivateKeyB64 }
          : {}),
      } satisfies WrappedAccountSecrets),
      password
    );
    try {
      await updateDoc(doc(db, 'portalAccounts', accountId), {
        wrapSalt: sealed.wrapSalt,
        wrappedIv: sealed.wrappedIv,
        wrappedVaultKey: sealed.wrappedVaultKey,
        lastProofReveal: decryptedSecrets.editSecret,
        editCommitHash: nextCommitHash,
        adminEncryptedSecret: nextAdminEncrypted,
        updatedAt: serverTimestamp(),
      });
      activeEditSecret = nextEditSecret;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, accountPath);
    }
  }

  clearRateLimit(rateKey);

  const profile: UserProfile = {
    id: accountId,
    email: String(data.username ?? normalized),
    fullName: String(data.fullName ?? normalized),
    role: mapUserRole(data.role),
    clientDirectoryId: resolvedClientDirId,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };

  setActiveCloudSession({
    accountId,
    user: profile,
    spaceId,
    editSecret: activeEditSecret,
    adminPublicKeyB64,
    adminPrivateKeyB64: decryptedSecrets.adminPrivateKeyB64,
  });

  if (profile.role === 'admin') {
    try {
      await migrateLocalPreviewDataToCloudIfEmpty(accountId, spaceId);
    } catch {
      // Non-fatal
    }
  }

  return profile;
}

export async function restoreCentralCloudSession(): Promise<UserProfile | null> {
  const stored = getActiveCloudSession();
  if (!stored) return null;

  setActiveCloudSession(stored);

  try {
    const snap = await Promise.race([
      getDoc(doc(db, 'portalAccounts', stored.accountId)),
      new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), 2500);
      }),
    ]);
    if (!snap) {
      return stored.user;
    }
    if (!snap.exists()) {
      setActiveCloudSession(null);
      return null;
    }

    const data = snap.data();
    if (data.status === 'revoked') {
      setActiveCloudSession(null);
      return null;
    }

    if (typeof data.editCommitHash === 'string' && data.editCommitHash.length > 0) {
      const currentCommit = await sha256Hex(stored.editSecret);
      if (currentCommit !== data.editCommitHash) {
        setActiveCloudSession(null);
        return null;
      }
    }

    const refreshedUser: UserProfile = {
      ...stored.user,
      email: String(data.username ?? stored.user.email),
      fullName: String(data.fullName ?? stored.user.fullName),
      role: mapUserRole(data.role),
      clientDirectoryId: data.clientDirectoryId
        ? String(data.clientDirectoryId)
        : stored.user.clientDirectoryId,
      updatedAt: toIsoString(data.updatedAt),
    };

    setActiveCloudSession({
      ...stored,
      user: refreshedUser,
    });

    return refreshedUser;
  } catch {
    // Keep persisted session active on transient offline / network hiccups so users are not auto-logged out
    return stored.user;
  }
}

export function subscribePortalAccountCloud(
  accountId: string,
  onRevokedOrChanged: (status: 'active' | 'revoked', clientDirectoryId: string | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const path = `portalAccounts/${accountId}`;
  return onSnapshot(
    doc(db, 'portalAccounts', accountId),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      const status = d.status === 'revoked' ? 'revoked' : 'active';
      const dirId = d.clientDirectoryId ? String(d.clientDirectoryId) : null;
      onRevokedOrChanged(status, dirId);
    },
    (err) => {
      reportSnapshotError(err, OperationType.GET, path, onError);
    }
  );
}

export async function changeOwnPasswordCentralCloud(params: {
  userId: string;
  currentPassword: string;
  newPassword: string;
}): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.accountId !== params.userId) {
    throw new Error('Unauthorized: you can only change your own password.');
  }

  const accountPath = `portalAccounts/${session.accountId}`;
  let snap;
  try {
    snap = await getDoc(doc(db, 'portalAccounts', session.accountId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, accountPath);
  }

  if (!snap.exists()) {
    throw new Error('Cloud account record not found.');
  }
  const existing = snap.data();
  const valid = await verifyPassword(
    params.currentPassword,
    String(existing.passwordHash ?? ''),
    String(existing.passwordSalt ?? '')
  );
  if (!valid) {
    throw new Error('Current password is incorrect.');
  }

  let decrypted: WrappedAccountSecrets;
  try {
    const plain = await decryptSecretWithPassword(
      String(existing.wrappedVaultKey ?? ''),
      String(existing.wrappedIv ?? ''),
      String(existing.wrapSalt ?? ''),
      params.currentPassword
    );
    decrypted = JSON.parse(plain) as WrappedAccountSecrets;
  } catch {
    throw new Error('Unable to decrypt current account keys.');
  }

  const oldEditSecret = decrypted.editSecret || session.editSecret;
  const nextEditSecret = randomHex(32);
  const nextCommitHash = await sha256Hex(nextEditSecret);
  const nextAdminEncrypted = await encryptWithAdminPublicKey(
    session.adminPublicKeyB64,
    nextEditSecret
  );
  const { hash: passwordHash, salt: passwordSalt } = await hashPassword(params.newPassword);

  const nextSecretPayload: WrappedAccountSecrets = {
    spaceId: session.spaceId,
    clientDirectoryId: session.user.clientDirectoryId,
    editSecret: nextEditSecret,
    ...(decrypted.adminPrivateKeyB64
      ? { adminPrivateKeyB64: decrypted.adminPrivateKeyB64 }
      : {}),
  };
  const wrapped = await encryptSecretWithPassword(
    JSON.stringify(nextSecretPayload),
    params.newPassword
  );

  try {
    await updateDoc(doc(db, 'portalAccounts', session.accountId), {
      passwordHash,
      passwordSalt,
      wrapSalt: wrapped.wrapSalt,
      wrappedIv: wrapped.wrappedIv,
      wrappedVaultKey: wrapped.wrappedVaultKey,
      lastProofReveal: oldEditSecret,
      editCommitHash: nextCommitHash,
      adminEncryptedSecret: nextAdminEncrypted,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, accountPath);
  }

  setActiveCloudSession({
    ...session,
    editSecret: nextEditSecret,
  });
}

async function revokeClientPortalAccountIfExists(
  username: string,
  expectedClientDirectoryId: string
): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin' || !session.adminPrivateKeyB64) return;
  const cleanUsername = normalizeAccountUsername(username);
  if (!cleanUsername) return;
  const accountId = await computePortalAccountId(cleanUsername);
  if (accountId === BOOTSTRAPPED_ADMIN_ACCOUNT_ID) return;

  const accountRef = doc(db, 'portalAccounts', accountId);
  try {
    const snap = await getDoc(accountRef);
    if (!snap.exists()) return;
    const data = snap.data();
    if (
      data.role !== 'client' ||
      data.spaceId !== session.spaceId ||
      data.clientDirectoryId !== expectedClientDirectoryId ||
      data.status === 'revoked'
    ) {
      return;
    }
    const canUseAdminProof =
      Boolean(data.adminCommitHash && data.adminResetEncrypted) &&
      String(data.adminEncryptedSecret ?? '') === 'PENDING_FIRST_LOGIN';
    const nextSecret = randomHex(32);
    const nextCommitHash = await sha256Hex(nextSecret);
    const nextAdminEnc = await encryptWithAdminPublicKey(session.adminPublicKeyB64, nextSecret);

    if (canUseAdminProof) {
      const prevAdminSecret = await decryptWithAdminPrivateKey(
        session.adminPrivateKeyB64,
        String(data.adminResetEncrypted ?? '')
      );
      const nextAdminReset = randomHex(32);
      const nextAdminCommitHash = await sha256Hex(nextAdminReset);
      const nextAdminResetEnc = await encryptWithAdminPublicKey(
        session.adminPublicKeyB64,
        nextAdminReset
      );
      await updateDoc(accountRef, {
        status: 'revoked',
        clientDirectoryId: null,
        wrapSalt: 'REVOKED',
        wrappedIv: 'REVOKED',
        wrappedVaultKey: 'REVOKED',
        lastAdminProofReveal: prevAdminSecret,
        adminCommitHash: nextAdminCommitHash,
        adminResetEncrypted: nextAdminResetEnc,
        editCommitHash: nextCommitHash,
        adminEncryptedSecret: nextAdminEnc,
        updatedAt: serverTimestamp(),
      });
    } else {
      const prevSecret = await decryptWithAdminPrivateKey(
        session.adminPrivateKeyB64,
        String(data.adminEncryptedSecret ?? '')
      );
      await updateDoc(accountRef, {
        status: 'revoked',
        clientDirectoryId: null,
        wrapSalt: 'REVOKED',
        wrappedIv: 'REVOKED',
        wrappedVaultKey: 'REVOKED',
        lastProofReveal: prevSecret,
        editCommitHash: nextCommitHash,
        adminEncryptedSecret: nextAdminEnc,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-fatal if already revoked or key mismatch
  }
}

async function upsertClientPortalAccountCloud(params: {
  username: string;
  password: string;
  companyName: string;
  clientDirectoryId: string;
}): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin' || !session.adminPrivateKeyB64) {
    throw new Error('Administrator authorization required.');
  }

  const cleanUsername = normalizeAccountUsername(params.username);
  if (!cleanUsername || cleanUsername.length < 2) {
    throw new Error('Enter a valid client username (at least 2 characters).');
  }
  const accountId = await computePortalAccountId(cleanUsername);
  if (accountId === BOOTSTRAPPED_ADMIN_ACCOUNT_ID) {
    throw new Error('That username is reserved for the firm administrator.');
  }

  const accountRef = doc(db, 'portalAccounts', accountId);
  const accountPath = `portalAccounts/${accountId}`;

  let existingSnap;
  try {
    existingSnap = await getDoc(accountRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, accountPath);
  }

  if (existingSnap.exists()) {
    const existing = existingSnap.data();
    if (
      existing.status === 'active' &&
      existing.clientDirectoryId &&
      existing.clientDirectoryId !== params.clientDirectoryId
    ) {
      throw new Error(`Username "${cleanUsername}" is already assigned to another client directory.`);
    }

    // If password is blank and account already points to this directory & is active, keep existing password
    if (!params.password && existing.status === 'active' && existing.clientDirectoryId === params.clientDirectoryId) {
      return;
    }
    if (params.password.length < 8) {
      throw new Error('Client login password must be at least 8 characters.');
    }

    const useAdminResetProof =
      Boolean(existing.adminCommitHash && existing.adminResetEncrypted) &&
      String(existing.adminEncryptedSecret ?? '') === 'PENDING_FIRST_LOGIN';

    const nextEditSecret = randomHex(32);
    const nextCommitHash = await sha256Hex(nextEditSecret);
    const nextAdminEnc = await encryptWithAdminPublicKey(session.adminPublicKeyB64, nextEditSecret);
    const { hash: passwordHash, salt: passwordSalt } = await hashPassword(params.password);
    const wrapped = await encryptSecretWithPassword(
      JSON.stringify({
        spaceId: session.spaceId,
        clientDirectoryId: params.clientDirectoryId,
        editSecret: nextEditSecret,
      } satisfies WrappedAccountSecrets),
      params.password
    );

    const updatePayload: Record<string, unknown> = {
      fullName: clampStr(params.companyName, 200),
      status: 'active',
      clientDirectoryId: params.clientDirectoryId,
      passwordHash,
      passwordSalt,
      wrapSalt: wrapped.wrapSalt,
      wrappedIv: wrapped.wrappedIv,
      wrappedVaultKey: wrapped.wrappedVaultKey,
      editCommitHash: nextCommitHash,
      adminEncryptedSecret: nextAdminEnc,
      updatedAt: serverTimestamp(),
    };

    if (useAdminResetProof) {
      const prevAdminSecret = await decryptWithAdminPrivateKey(
        session.adminPrivateKeyB64,
        String(existing.adminResetEncrypted ?? '')
      );
      const nextAdminReset = randomHex(32);
      updatePayload.lastAdminProofReveal = prevAdminSecret;
      updatePayload.adminCommitHash = await sha256Hex(nextAdminReset);
      updatePayload.adminResetEncrypted = await encryptWithAdminPublicKey(
        session.adminPublicKeyB64,
        nextAdminReset
      );
    } else {
      const prevEditSecret = await decryptWithAdminPrivateKey(
        session.adminPrivateKeyB64,
        String(existing.adminEncryptedSecret ?? '')
      );
      updatePayload.lastProofReveal = prevEditSecret;
    }

    try {
      await updateDoc(accountRef, updatePayload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, accountPath);
    }
    return;
  }

  if (params.password.length < 8) {
    throw new Error('Client login password must be at least 8 characters.');
  }

  const editSecret = randomHex(32);
  const editCommitHash = await sha256Hex(editSecret);
  const adminEncryptedSecret = await encryptWithAdminPublicKey(
    session.adminPublicKeyB64,
    editSecret
  );
  const { hash: passwordHash, salt: passwordSalt } = await hashPassword(params.password);
  const wrapped = await encryptSecretWithPassword(
    JSON.stringify({
      spaceId: session.spaceId,
      clientDirectoryId: params.clientDirectoryId,
      editSecret,
    } satisfies WrappedAccountSecrets),
    params.password
  );

  try {
    await setDoc(accountRef, {
      accountId,
      username: clampStr(cleanUsername, 160),
      fullName: clampStr(params.companyName, 200),
      role: 'client',
      status: 'active',
      clientDirectoryId: params.clientDirectoryId,
      spaceId: session.spaceId,
      passwordHash,
      passwordSalt,
      wrapSalt: wrapped.wrapSalt,
      wrappedIv: wrapped.wrappedIv,
      wrappedVaultKey: wrapped.wrappedVaultKey,
      editCommitHash,
      adminEncryptedSecret,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, accountPath);
  }
}

// ----------------------------------------------------------------------------
// Isolated Staff Master Directory Accounts (Admin-only management)
// ----------------------------------------------------------------------------

export function subscribeStaffAccountsCloud(
  ownerUser: UserProfile,
  onData: (accounts: StaffDirectoryAccount[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const session = requireActiveCloudSession();
  if (ownerUser.role !== 'admin' || session.user.role !== 'admin') {
    onData([]);
    return () => undefined;
  }
  const path = `cloudSpaces/${session.spaceId}/staffAccounts`;
  const q = query(collection(db, path), where('spaceId', '==', session.spaceId), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const sorted = snap.docs
        .map((d) => mapStaffAccountDoc(d.id, d.data()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onData(sorted);
    },
    (err) => {
      reportSnapshotError(err, OperationType.LIST, path, onError);
    }
  );
}

export async function listStaffAccountsCloud(): Promise<StaffDirectoryAccount[]> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    throw new Error('Firm administrator authorization required.');
  }
  const path = `cloudSpaces/${session.spaceId}/staffAccounts`;
  try {
    const snap = await getDocs(
      query(collection(db, path), where('spaceId', '==', session.spaceId), limit(200))
    );
    return snap.docs
      .map((d) => mapStaffAccountDoc(d.id, d.data()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createStaffMasterDirectoryCloud(params: {
  username: string;
  fullName: string;
  password: string;
}): Promise<StaffDirectoryAccount> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin' || !session.adminPrivateKeyB64) {
    throw new Error('Firm administrator authorization required.');
  }

  const cleanUsername = clampStr(normalizeAccountUsername(params.username), 160);
  const cleanFullName = clampStr(params.fullName, 200);
  if (!cleanUsername || cleanUsername.length < 2) {
    throw new Error('Enter a valid staff username (at least 2 characters).');
  }
  if (!cleanFullName) {
    throw new Error('Staff full name or label is required.');
  }
  if (!params.password || params.password.length < 8) {
    throw new Error('Staff password must be at least 8 characters.');
  }

  const staffAccountId = await computePortalAccountId(cleanUsername);
  if (staffAccountId === BOOTSTRAPPED_ADMIN_ACCOUNT_ID) {
    throw new Error('That username is reserved for the firm owner account.');
  }

  const portalRef = doc(db, 'portalAccounts', staffAccountId);
  const portalPath = `portalAccounts/${staffAccountId}`;
  let existingSnap;
  try {
    existingSnap = await getDoc(portalRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, portalPath);
  }
  if (existingSnap.exists()) {
    throw new Error(`Username "${cleanUsername}" is already registered.`);
  }

  let staffSpaceId = `cs_${randomHex(32)}`;
  while (staffSpaceId === session.spaceId) {
    staffSpaceId = `cs_${randomHex(32)}`;
  }

  const editSecret = randomHex(32);
  const editCommitHash = await sha256Hex(editSecret);
  const adminEncryptedSecret = await encryptWithAdminPublicKey(
    session.adminPublicKeyB64,
    editSecret
  );
  const { hash: passwordHash, salt: passwordSalt } = await hashPassword(params.password);
  const wrapped = await encryptSecretWithPassword(
    JSON.stringify({
      spaceId: staffSpaceId,
      clientDirectoryId: null,
      editSecret,
    } satisfies WrappedAccountSecrets),
    params.password
  );

  // 1. Provision an isolated cloudSpace exclusively for this staff member's Master Directory
  const staffSpacePath = `cloudSpaces/${staffSpaceId}`;
  try {
    await setDoc(doc(db, 'cloudSpaces', staffSpaceId), {
      spaceId: staffSpaceId,
      name: clampStr(`${cleanFullName} Staff Master Directory`, 200),
      adminPublicKeyB64: session.adminPublicKeyB64,
      adminAccountId: staffAccountId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, staffSpacePath);
  }

  // 2. Create the staff login account pointing strictly to their isolated staffSpaceId
  try {
    await setDoc(portalRef, {
      accountId: staffAccountId,
      username: cleanUsername,
      fullName: cleanFullName,
      role: 'staff',
      status: 'active',
      clientDirectoryId: null,
      spaceId: staffSpaceId,
      passwordHash,
      passwordSalt,
      wrapSalt: wrapped.wrapSalt,
      wrappedIv: wrapped.wrappedIv,
      wrappedVaultKey: wrapped.wrappedVaultKey,
      editCommitHash,
      adminEncryptedSecret,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, portalPath);
  }

  // 3. Record staff account metadata inside the Firm Owner's private staffAccounts index
  const indexPath = `cloudSpaces/${session.spaceId}/staffAccounts/${staffAccountId}`;
  try {
    await setDoc(doc(db, 'cloudSpaces', session.spaceId, 'staffAccounts', staffAccountId), {
      spaceId: session.spaceId,
      staffAccountId,
      username: cleanUsername,
      fullName: cleanFullName,
      staffSpaceId,
      status: 'active',
      createdBy: session.accountId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, indexPath);
  }

  const nowIso = new Date().toISOString();
  return {
    id: staffAccountId,
    staffAccountId,
    username: cleanUsername,
    fullName: cleanFullName,
    staffSpaceId,
    status: 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function updateStaffMasterDirectoryCloud(params: {
  staffAccountId: string;
  fullName?: string;
  status?: 'active' | 'revoked';
  newPassword?: string;
}): Promise<StaffDirectoryAccount> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin' || !session.adminPrivateKeyB64) {
    throw new Error('Firm administrator authorization required.');
  }

  const cleanStaffId = clampStr(params.staffAccountId, 128);
  const indexRef = doc(db, 'cloudSpaces', session.spaceId, 'staffAccounts', cleanStaffId);
  const indexPath = `cloudSpaces/${session.spaceId}/staffAccounts/${cleanStaffId}`;
  const portalRef = doc(db, 'portalAccounts', cleanStaffId);
  const portalPath = `portalAccounts/${cleanStaffId}`;

  let indexSnap;
  let portalSnap;
  try {
    [indexSnap, portalSnap] = await Promise.all([getDoc(indexRef), getDoc(portalRef)]);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, indexPath);
  }

  if (!indexSnap.exists() || !portalSnap.exists()) {
    throw new Error('Staff directory account was not found.');
  }

  const indexData = indexSnap.data();
  const portalData = portalSnap.data();
  if (portalData.role !== 'staff') {
    throw new Error('Target account is not a staff directory account.');
  }

  const staffSpaceId = String(indexData.staffSpaceId ?? portalData.spaceId ?? '');
  const nextStatus: 'active' | 'revoked' =
    params.status ?? (indexData.status === 'revoked' ? 'revoked' : 'active');
  const nextFullName =
    params.fullName !== undefined
      ? clampStr(params.fullName, 200) || String(indexData.fullName ?? '')
      : String(indexData.fullName ?? '');

  if (nextStatus === 'active' && params.newPassword !== undefined && params.newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters.');
  }
  if (nextStatus === 'active' && indexData.status === 'revoked' && !params.newPassword) {
    throw new Error('Enter a new password (at least 8 characters) to reactivate this staff login.');
  }

  const needsPortalUpdate =
    nextStatus === 'revoked' || Boolean(params.newPassword && params.newPassword.length >= 8);

  if (needsPortalUpdate) {
    const prevSecret = await decryptWithAdminPrivateKey(
      session.adminPrivateKeyB64,
      String(portalData.adminEncryptedSecret ?? '')
    );
    const nextSecret = randomHex(32);
    const nextCommitHash = await sha256Hex(nextSecret);
    const nextAdminEnc = await encryptWithAdminPublicKey(session.adminPublicKeyB64, nextSecret);

    if (nextStatus === 'revoked') {
      try {
        await updateDoc(portalRef, {
          fullName: nextFullName,
          status: 'revoked',
          wrapSalt: 'REVOKED',
          wrappedIv: 'REVOKED',
          wrappedVaultKey: 'REVOKED',
          lastProofReveal: prevSecret,
          editCommitHash: nextCommitHash,
          adminEncryptedSecret: nextAdminEnc,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, portalPath);
      }
    } else if (params.newPassword) {
      const { hash: passwordHash, salt: passwordSalt } = await hashPassword(params.newPassword);
      const wrapped = await encryptSecretWithPassword(
        JSON.stringify({
          spaceId: staffSpaceId,
          clientDirectoryId: null,
          editSecret: nextSecret,
        } satisfies WrappedAccountSecrets),
        params.newPassword
      );
      try {
        await updateDoc(portalRef, {
          fullName: nextFullName,
          status: 'active',
          passwordHash,
          passwordSalt,
          wrapSalt: wrapped.wrapSalt,
          wrappedIv: wrapped.wrappedIv,
          wrappedVaultKey: wrapped.wrappedVaultKey,
          lastProofReveal: prevSecret,
          editCommitHash: nextCommitHash,
          adminEncryptedSecret: nextAdminEnc,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, portalPath);
      }
    }
  }

  try {
    await updateDoc(indexRef, {
      fullName: nextFullName,
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, indexPath);
  }

  return {
    id: cleanStaffId,
    staffAccountId: cleanStaffId,
    username: String(indexData.username ?? ''),
    fullName: nextFullName,
    staffSpaceId,
    status: nextStatus,
    createdAt: toIsoString(indexData.createdAt),
    updatedAt: new Date().toISOString(),
  };
}

export async function deleteStaffMasterDirectoryCloud(staffAccountId: string): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin' || !session.adminPrivateKeyB64) {
    throw new Error('Firm administrator authorization required.');
  }
  const cleanStaffId = clampStr(staffAccountId, 128);
  const indexRef = doc(db, 'cloudSpaces', session.spaceId, 'staffAccounts', cleanStaffId);
  const portalRef = doc(db, 'portalAccounts', cleanStaffId);

  try {
    const indexSnap = await getDoc(indexRef);
    if (indexSnap.exists()) {
      const staffSpaceId = String(indexSnap.data().staffSpaceId ?? '');
      if (staffSpaceId) {
        try {
          await deleteDoc(doc(db, 'cloudSpaces', staffSpaceId));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }

  try {
    await deleteDoc(indexRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `cloudSpaces/${session.spaceId}/staffAccounts/${cleanStaffId}`);
  }

  try {
    await deleteDoc(portalRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `portalAccounts/${cleanStaffId}`);
  }
}

// ----------------------------------------------------------------------------
// Local-to-Cloud One-Time & Manual Sync Migration
// ----------------------------------------------------------------------------

export interface PendingLocalPreviewSummary {
  clientCount: number;
  entryCount: number;
  vaultFileCount: number;
  clientIds: string[];
}

async function migrateLocalClientRecordsToCloud(
  c: ClientProfile,
  adminUid: string,
  spaceId: string,
  metaMap: Record<string, { tradeName?: string; taxClassification?: TaxClassification; storageQuotaBytes?: number }>,
  localVaultFiles: VaultXlsxFile[]
): Promise<boolean> {
  const clientId = sanitizeDocId(c.id, 'client');
  const meta = metaMap[c.id] ?? {};
  const ws = loadClientWorkspace(c.id);
  const localExpenses = upgradePurchasesRows(
    safeLoadJson<LedgerRow[]>(`nasher_portal_expenses_v1_${c.id}`, [])
  );
  const customYears = safeLoadJson<string[]>(`${c.id}_custom_years_v1`, [])
    .filter((y) => y !== '2045' && y !== '5556')
    .slice(0, 30);

  const normalizedYearCover =
    /^\d{4}$/.test(ws.yearCover) &&
    Number(ws.yearCover) >= 2026 &&
    ws.yearCover !== '2045' &&
    ws.yearCover !== '5556'
      ? ws.yearCover
      : DEFAULT_YEAR_COVER;

  const dirPayload = {
    spaceId,
    slug: sanitizeDocId(c.slug || slugifyClientName(c.name), 'client').slice(0, 80),
    companyName: clampStr(c.name || 'CLIENT', 200) || 'CLIENT',
    tradeName: clampStr(meta.tradeName ?? '', 200),
    tin: clampStr(c.tin ?? '', 32),
    rdoCode: clampStr(c.rdo ?? '', 24),
    taxClassification: meta.taxClassification === 'NON_VAT' ? 'NON_VAT' : 'VAT',
    storageQuotaBytes: Math.max(0, Math.round(Number(meta.storageQuotaBytes ?? DEFAULT_QUOTA_BYTES))),
    assignedEmail: '',
    accountTitles: stripLegacyDefaultAccountTitles(ws.accountTitles)
      .slice(0, 200)
      .map((t) => clampStr(t, 150))
      .filter(Boolean),
    monthCover: clampStr(ws.monthCover || DEFAULT_MONTH_COVER, 24),
    yearCover: clampStr(normalizedYearCover, 16),
    customYears: customYears.map((y) => clampStr(y, 16)).filter(Boolean),
    createdBy: adminUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const dirPath = `cloudSpaces/${spaceId}/clientDirectories/${clientId}`;
  try {
    await setDoc(doc(db, 'cloudSpaces', spaceId, 'clientDirectories', clientId), dirPayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, dirPath);
  }

  const allRows: Array<{ kind: LedgerEntryKind; row: LedgerRow }> = [
    ...upgradeSalesRows(ws.salesRows).map((r) => ({ kind: 'SALES' as const, row: r })),
    ...upgradePurchasesRows(ws.purchasesRows).map((r) => ({ kind: 'EXPENSE' as const, row: r })),
    ...localExpenses.map((r) => ({ kind: 'EXPENSE' as const, row: r })),
  ];

  const seenRowIds = new Set<string>();
  const dedupedRows = allRows.filter((item) => {
    const id = sanitizeDocId(item.row.id, 'row');
    if (seenRowIds.has(id)) return false;
    seenRowIds.add(id);
    return true;
  });

  for (let i = 0; i < dedupedRows.length; i += 400) {
    const chunk = dedupedRows.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const item of chunk) {
      const entryId = sanitizeDocId(item.row.id, 'row');
      const ref = doc(db, 'cloudSpaces', spaceId, 'clientDirectories', clientId, 'ledgerEntries', entryId);
      batch.set(
        ref,
        buildLedgerEntryCreatePayload(spaceId, item.row, clientId, '', item.kind, adminUid, true)
      );
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${dirPath}/ledgerEntries`);
    }
  }

  const tins = upgradeTinRecords(ws.tinDirectory);
  for (let i = 0; i < tins.length; i += 400) {
    const chunk = tins.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const t of chunk) {
      const digits = normalizeTinDigits(t.digits || t.tin);
      if (!digits) continue;
      const tinRef = doc(
        db,
        'cloudSpaces',
        spaceId,
        'clientDirectories',
        clientId,
        'tinDirectory',
        sanitizeDocId(digits, 'tin')
      );
      batch.set(tinRef, {
        spaceId,
        clientDirectoryId: clientId,
        assignedEmail: '',
        tin: clampStr(t.tin, 32),
        digits: clampStr(digits, 24),
        payor: clampStr(t.payor, 250),
        branchTradeName: clampStr(t.branchTradeName ?? '', 200),
        address: clampStr(t.address ?? '', 300),
        address2: clampStr(t.address2 ?? '', 300),
        defaultPrivateOrGovt: t.defaultPrivateOrGovt === 'GOVT' ? 'GOVT' : 'PRIVATE',
        defaultCategory: safeCategory(t.defaultCategory),
        defaultTaxStatus: t.defaultTaxStatus === 'NON_VAT' ? 'NON_VAT' : 'VATABLE',
        defaultPayeeClassification: safePayeeClass(t.defaultPayeeClassification),
        defaultAccountTitle: clampStr(t.defaultAccountTitle ?? '', 150),
        defaultWithholdingAgent: t.defaultWithholdingAgent === 'NO' ? 'NO' : 'YES',
        createdBy: adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${dirPath}/tinDirectory`);
    }
  }

  const matchingVault = localVaultFiles.filter((f) => f.clientDirectoryId === c.id);
  for (const vf of matchingVault) {
    const vfId = sanitizeDocId(vf.id, 'vault');
    try {
      await setDoc(
        doc(db, 'cloudSpaces', spaceId, 'clientDirectories', clientId, 'vaultFiles', vfId),
        {
          spaceId,
          clientDirectoryId: clientId,
          assignedEmail: '',
          fileName: clampStr((vf.fileName || '').replace(/\.\./g, ''), 255) || 'workbook.xlsx',
          storagePath:
            clampStr((vf.storagePath || '').replace(/\.\./g, '').replace(/^\/+/, ''), 512) ||
            `${clientId}/workbook.xlsx`,
          bucketName: 'ledger-vault',
          sizeBytes: Math.max(0, Math.round(Number(vf.sizeBytes || 0))),
          taxYear: clampStr(vf.taxYear, 16),
          taxPeriod: clampStr(vf.taxPeriod, 64),
          entryScope: safeVaultScope(vf.entryScope),
          sheetName: clampStr(vf.sheetName ?? '', 128),
          previewHeaders: (vf.previewHeaders ?? []).slice(0, 100).map((h) => clampStr(h, 200)),
          previewRowMaps: (vf.previewRows ?? []).slice(0, 25).map((r) => ({
            cells: (Array.isArray(r) ? r : []).slice(0, 100).map((cell) => clampStr(cell, 500)),
          })),
          uploadedBy: clampStr(adminUid, 128) || 'admin',
          uploadedByEmail: clampStr(vf.uploadedByEmail ?? '', 160),
          notes: clampStr(vf.notes ?? '', 500),
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }
      );
      const localBlob = await readLocalVaultBlob(vf.storagePath);
      if (localBlob && localBlob.size > 0) {
        await uploadVaultFileChunksCloud({
          clientId,
          fileId: vfId,
          assignedEmail: '',
          actorUid: adminUid,
          fileOrBlob: localBlob,
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `${dirPath}/vaultFiles/${vfId}`);
    }
  }

  return true;
}

function getUnsyncedLocalClients(
  cloudDirs: Pick<ClientDirectory, 'id' | 'companyName' | 'tin'>[]
): ClientProfile[] {
  const rawLocalClients = safeLoadJson<ClientProfile[]>(REGISTRY_KEYS.CLIENTS, []);
  const localClients = Array.isArray(rawLocalClients)
    ? rawLocalClients.filter((c) => !isLegacySampleClient(c))
    : [];
  const cloudIdSet = new Set(cloudDirs.map((d) => sanitizeDocId(d.id, 'client')));
  const cloudNameTinSet = new Set(
    cloudDirs.map((d) => `${d.companyName.trim().toUpperCase()}::${normalizeTinDigits(d.tin)}`)
  );
  return localClients.filter((c) => {
    const cleanId = sanitizeDocId(c.id, 'client');
    const nameTin = `${(c.name || '').trim().toUpperCase()}::${normalizeTinDigits(c.tin ?? '')}`;
    return !cloudIdSet.has(cleanId) && !cloudNameTinSet.has(nameTin);
  });
}

export function getPendingLocalPreviewSummary(
  cloudDirs: Pick<ClientDirectory, 'id' | 'companyName' | 'tin'>[]
): PendingLocalPreviewSummary {
  const pendingClients = getUnsyncedLocalClients(cloudDirs);
  if (pendingClients.length === 0) {
    return { clientCount: 0, entryCount: 0, vaultFileCount: 0, clientIds: [] };
  }
  const localVaultFiles = safeLoadJson<VaultXlsxFile[]>('nasher_portal_vault_files_v1', []).filter(
    (vf) => vf.id !== 'vault-demo-2026-q1'
  );
  let entryCount = 0;
  let vaultFileCount = 0;
  for (const c of pendingClients) {
    const ws = loadClientWorkspace(c.id);
    const localExpenses = safeLoadJson<LedgerRow[]>(`nasher_portal_expenses_v1_${c.id}`, []);
    entryCount += ws.salesRows.length + ws.purchasesRows.length + localExpenses.length;
    vaultFileCount += localVaultFiles.filter((vf) => vf.clientDirectoryId === c.id).length;
  }
  return {
    clientCount: pendingClients.length,
    entryCount,
    vaultFileCount,
    clientIds: pendingClients.map((c) => c.id),
  };
}

export async function syncLocalPreviewClientsToCloud(
  adminUid: string,
  cloudDirs: Pick<ClientDirectory, 'id' | 'companyName' | 'tin'>[]
): Promise<number> {
  const session = requireActiveCloudSession();
  const pendingClients = getUnsyncedLocalClients(cloudDirs);
  if (pendingClients.length === 0) return 0;
  const metaMap = safeLoadJson<
    Record<string, { tradeName?: string; taxClassification?: TaxClassification; storageQuotaBytes?: number }>
  >('nasher_portal_dir_meta_v1', {});
  const localVaultFiles = safeLoadJson<VaultXlsxFile[]>('nasher_portal_vault_files_v1', []).filter(
    (vf) => vf.id !== 'vault-demo-2026-q1'
  );
  let migratedCount = 0;
  for (const c of pendingClients) {
    const ok = await migrateLocalClientRecordsToCloud(
      c,
      adminUid,
      session.spaceId,
      metaMap,
      localVaultFiles
    );
    if (ok) migratedCount++;
  }
  return migratedCount;
}

export async function migrateLocalPreviewDataToCloudIfEmpty(
  adminUid: string,
  spaceIdOverride?: string
): Promise<number> {
  const spaceId = spaceIdOverride || requireActiveCloudSession().spaceId;
  const dirsPath = `cloudSpaces/${spaceId}/clientDirectories`;
  let existingDirsSnap;
  try {
    existingDirsSnap = await getDocs(
      query(collection(db, dirsPath), where('spaceId', '==', spaceId), limit(1))
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, dirsPath);
  }
  if (!existingDirsSnap.empty) return 0;

  return syncLocalPreviewClientsToCloud(adminUid, []);
}

// ----------------------------------------------------------------------------
// Client Directories CRUD + Realtime Listeners
// ----------------------------------------------------------------------------

export async function listClientDirectoriesCloud(
  sessionUser: UserProfile
): Promise<ClientDirectory[]> {
  const session = requireActiveCloudSession();
  const path = `cloudSpaces/${session.spaceId}/clientDirectories`;
  try {
    if (sessionUser.role !== 'admin' && sessionUser.role !== 'staff') {
      if (!sessionUser.clientDirectoryId) return [];
      const single = await getClientDirectoryByIdCloud(sessionUser.clientDirectoryId);
      return single ? [single] : [];
    }
    const q = query(collection(db, path), where('spaceId', '==', session.spaceId), limit(500));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => mapDirectoryDoc(d.id, d.data()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export function subscribeClientDirectoriesCloud(
  sessionUser: UserProfile,
  onData: (dirs: ClientDirectory[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const session = requireActiveCloudSession();
  if (sessionUser.role !== 'admin' && sessionUser.role !== 'staff') {
    if (!sessionUser.clientDirectoryId) {
      onData([]);
      return () => undefined;
    }
    return subscribeClientDirectoryCloud(
      sessionUser.clientDirectoryId,
      (dir) => {
        onData(dir ? [dir] : []);
      },
      onError
    );
  }
  const path = `cloudSpaces/${session.spaceId}/clientDirectories`;
  const q = query(collection(db, path), where('spaceId', '==', session.spaceId), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const sorted = snap.docs
        .map((d) => mapDirectoryDoc(d.id, d.data()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onData(sorted);
    },
    (err) => {
      reportSnapshotError(err, OperationType.LIST, path, onError);
    }
  );
}

export async function getClientDirectoryByIdCloud(
  clientId: string
): Promise<ClientDirectory | null> {
  const session = requireActiveCloudSession();
  const cleanId = sanitizeDocId(clientId);
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId));
    if (!snap.exists()) return null;
    return mapDirectoryDoc(snap.id, snap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export function subscribeClientDirectoryCloud(
  clientId: string,
  onUpdate: (dir: ClientDirectory | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const session = requireActiveCloudSession();
  const cleanId = sanitizeDocId(clientId);
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}`;
  return onSnapshot(
    doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId),
    (snap) => {
      onUpdate(snap.exists() ? mapDirectoryDoc(snap.id, snap.data()) : null);
    },
    (err) => {
      reportSnapshotError(err, OperationType.GET, path, onError);
    }
  );
}

export async function createClientDirectoryCloud(params: {
  companyName: string;
  tradeName: string;
  tin: string;
  rdoCode: string;
  taxClassification: TaxClassification;
  assignLogin: boolean;
  email?: string;
  password?: string;
  adminUid: string;
}): Promise<{ directory: ClientDirectory; credentialNotice?: string }> {
  const session = requireActiveCloudSession();
  const cleanCompany = clampStr(params.companyName, 200).toUpperCase();
  const cleanTrade = clampStr(params.tradeName, 200).toUpperCase();
  const formattedTin = clampStr(formatTin(normalizeTinDigits(params.tin)) || params.tin, 32);
  const cleanRdo = clampStr(params.rdoCode, 24).toUpperCase();
  const slug = sanitizeDocId(
    `${slugifyClientName(cleanCompany)}-${Date.now().toString(36).slice(-4)}`,
    'client'
  ).slice(0, 80);
  const clientId = generateFirestoreDocId('client');
  const assignedUsername =
    params.assignLogin && params.email
      ? clampStr(normalizeAccountUsername(params.email), 160)
      : '';
  const clientPassword = params.password ?? '';

  if (assignedUsername) {
    if (assignedUsername.length < 2) {
      throw new Error('Enter a valid client username (at least 2 characters).');
    }
    if (assignedUsername === BOOTSTRAPPED_ADMIN_USERNAME) {
      throw new Error('That username is reserved for the firm administrator.');
    }
    if (clientPassword.length < 8) {
      throw new Error('Client login password must be at least 8 characters.');
    }
    const existingAcctId = await computePortalAccountId(assignedUsername);
    const existingSnap = await getDoc(doc(db, 'portalAccounts', existingAcctId));
    if (existingSnap.exists() && existingSnap.data().status === 'active') {
      throw new Error(`Username "${assignedUsername}" is already assigned to another account.`);
    }
  }

  const dirPath = `cloudSpaces/${session.spaceId}/clientDirectories/${clientId}`;
  try {
    await setDoc(doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', clientId), {
      spaceId: session.spaceId,
      slug,
      companyName: cleanCompany,
      tradeName: cleanTrade,
      tin: formattedTin,
      rdoCode: cleanRdo,
      taxClassification: params.taxClassification,
      storageQuotaBytes: DEFAULT_QUOTA_BYTES,
      assignedEmail: assignedUsername,
      accountTitles: DEFAULT_ACCOUNT_TITLES,
      monthCover: DEFAULT_MONTH_COVER,
      yearCover: DEFAULT_YEAR_COVER,
      customYears: [],
      createdBy: params.adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, dirPath);
  }

  if (assignedUsername) {
    try {
      await upsertClientPortalAccountCloud({
        username: assignedUsername,
        password: clientPassword,
        companyName: cleanCompany,
        clientDirectoryId: clientId,
      });
    } catch (err) {
      // Rollback empty directory if credential creation fails
      await deleteDoc(doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', clientId)).catch(
        () => undefined
      );
      throw err;
    }
  }

  const nowIso = new Date().toISOString();
  return {
    directory: {
      id: clientId,
      slug,
      companyName: cleanCompany,
      tradeName: cleanTrade,
      tin: formattedTin,
      rdoCode: cleanRdo,
      taxClassification: params.taxClassification,
      storageQuotaBytes: DEFAULT_QUOTA_BYTES,
      assignedEmail: assignedUsername || undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    credentialNotice: assignedUsername
      ? `Cloud Sync account "${assignedUsername}" created. Client can sign in from any device.`
      : undefined,
  };
}

export async function updateClientDirectoryCloud(params: {
  clientDirectoryId: string;
  companyName: string;
  tradeName: string;
  tin: string;
  rdoCode: string;
  taxClassification: TaxClassification;
}): Promise<ClientDirectory> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin' && session.user.role !== 'staff') {
    throw new Error('Directory manager authorization required.');
  }
  const cleanId = sanitizeDocId(params.clientDirectoryId);
  const cleanCompany = clampStr(params.companyName, 200).toUpperCase();
  if (!cleanCompany) {
    throw new Error('Company name is required.');
  }
  const cleanTrade = clampStr(params.tradeName, 200).toUpperCase();
  const formattedTin = clampStr(formatTin(normalizeTinDigits(params.tin)) || params.tin, 32);
  const cleanRdo = clampStr(params.rdoCode, 24).toUpperCase();
  const dirRef = doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId);
  const dirPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}`;

  try {
    await updateDoc(dirRef, {
      companyName: cleanCompany,
      tradeName: cleanTrade,
      tin: formattedTin,
      rdoCode: cleanRdo,
      taxClassification: params.taxClassification,
      updatedAt: serverTimestamp(),
    });
    const updatedSnap = await getDoc(dirRef);
    if (!updatedSnap.exists()) {
      throw new Error('Client directory no longer exists.');
    }
    return mapDirectoryDoc(updatedSnap.id, updatedSnap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, dirPath);
  }
}

export async function assignClientCredentialsCloud(params: {
  clientDirectoryId: string;
  companyName: string;
  email: string;
  password?: string;
}): Promise<string> {
  const session = requireActiveCloudSession();
  const clientId = sanitizeDocId(params.clientDirectoryId);
  const cleanUsername = clampStr(normalizeAccountUsername(params.email), 160);
  if (!cleanUsername || cleanUsername.length < 2) {
    throw new Error('Enter a valid client username (at least 2 characters).');
  }

  const dirRef = doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', clientId);
  const dirPath = `cloudSpaces/${session.spaceId}/clientDirectories/${clientId}`;
  let previousAssignedUsername = '';
  try {
    const existingDirSnap = await getDoc(dirRef);
    if (existingDirSnap.exists()) {
      previousAssignedUsername = normalizeAccountUsername(
        String(existingDirSnap.data().assignedEmail ?? '')
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, dirPath);
  }

  if (previousAssignedUsername && previousAssignedUsername !== cleanUsername) {
    await revokeClientPortalAccountIfExists(previousAssignedUsername, clientId);
  }

  await upsertClientPortalAccountCloud({
    username: cleanUsername,
    password: params.password ?? '',
    companyName: params.companyName,
    clientDirectoryId: clientId,
  });

  try {
    await updateDoc(dirRef, {
      assignedEmail: cleanUsername,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, dirPath);
  }

  const subcollections = ['ledgerEntries', 'tinDirectory', 'vaultFiles'] as const;
  for (const sub of subcollections) {
    const subPath = `cloudSpaces/${session.spaceId}/clientDirectories/${clientId}/${sub}`;
    try {
      const snap = await getDocs(
        query(collection(db, subPath), where('spaceId', '==', session.spaceId))
      );
      for (let i = 0; i < snap.docs.length; i += 400) {
        const chunk = snap.docs.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((d) => {
          batch.update(d.ref, {
            assignedEmail: cleanUsername,
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();
      }
      if (sub === 'vaultFiles') {
        for (const vfDoc of snap.docs) {
          const chunksPath = `${subPath}/${vfDoc.id}/chunks`;
          const chunksSnap = await getDocs(
            query(collection(db, chunksPath), where('spaceId', '==', session.spaceId))
          );
          for (let i = 0; i < chunksSnap.docs.length; i += 400) {
            const batch = writeBatch(db);
            chunksSnap.docs.slice(i, i + 400).forEach((cd) => {
              batch.update(cd.ref, {
                assignedEmail: cleanUsername,
                updatedAt: serverTimestamp(),
              });
            });
            await batch.commit();
          }
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, subPath);
    }
  }

  return `Cloud Sync credentials updated for "${cleanUsername}". Client can sign in across any device.`;
}

export async function deleteClientDirectoryCloud(clientId: string): Promise<void> {
  const session = requireActiveCloudSession();
  const cleanId = sanitizeDocId(clientId);
  const dirPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}`;

  try {
    const dirSnap = await getDoc(doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId));
    if (dirSnap.exists()) {
      const assigned = String(dirSnap.data().assignedEmail ?? '');
      if (assigned) {
        await revokeClientPortalAccountIfExists(assigned, cleanId);
      }
    }
  } catch {
    // non-fatal before directory cleanup
  }

  try {
    const regSnap = await getDocs(
      query(collection(db, 'registrationRequests'), where('assignedClientDirectoryId', '==', cleanId))
    );
    for (const regDoc of regSnap.docs) {
      await deleteDoc(regDoc.ref);
    }
  } catch {
    // non-fatal
  }

  const vaultPath = `${dirPath}/vaultFiles`;
  try {
    const vaultSnap = await getDocs(
      query(collection(db, vaultPath), where('spaceId', '==', session.spaceId))
    );
    for (const vfDoc of vaultSnap.docs) {
      const chunksPath = `${vaultPath}/${vfDoc.id}/chunks`;
      const chunksSnap = await getDocs(
        query(collection(db, chunksPath), where('spaceId', '==', session.spaceId))
      );
      for (let i = 0; i < chunksSnap.docs.length; i += 400) {
        const batch = writeBatch(db);
        chunksSnap.docs.slice(i, i + 400).forEach((cd) => batch.delete(cd.ref));
        await batch.commit();
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, vaultPath);
  }

  const subcollections = ['ledgerEntries', 'tinDirectory', 'vaultFiles'] as const;
  for (const sub of subcollections) {
    const subPath = `${dirPath}/${sub}`;
    try {
      const snap = await getDocs(
        query(collection(db, subPath), where('spaceId', '==', session.spaceId))
      );
      for (let i = 0; i < snap.docs.length; i += 400) {
        const chunk = snap.docs.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, subPath);
    }
  }

  try {
    await deleteDoc(doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, dirPath);
  }
}

// ----------------------------------------------------------------------------
// Ledger, TIN Directory & Workspace Prefs (Cloud + Realtime Subscriptions)
// ----------------------------------------------------------------------------

export interface CloudWorkspaceBundle {
  salesRows: LedgerRow[];
  purchasesRows: LedgerRow[];
  expenseRows: LedgerRow[];
  tinDirectory: TinRecord[];
  accountTitles: string[];
  monthCover: string;
  yearCover: string;
  customYears: string[];
}

export async function loadClientLedgerBundleCloud(
  clientId: string,
  _sessionUser?: Pick<UserProfile, 'role' | 'email'>
): Promise<CloudWorkspaceBundle> {
  const session = requireActiveCloudSession();
  const cleanId = sanitizeDocId(clientId);
  const dirPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}`;
  const entriesPath = `${dirPath}/ledgerEntries`;
  const tinsPath = `${dirPath}/tinDirectory`;

  try {
    const [dirSnap, entriesSnap, tinsSnap] = await Promise.all([
      getDoc(doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId)),
      getDocs(query(collection(db, entriesPath), where('spaceId', '==', session.spaceId), limit(2000))),
      getDocs(query(collection(db, tinsPath), where('spaceId', '==', session.spaceId), limit(1000))),
    ]);

    const dirData = dirSnap.exists() ? dirSnap.data() : {};
    const allEntries = entriesSnap.docs
      .map((d) => mapLedgerDoc(d.id, d.data()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const tins = tinsSnap.docs.map((d) => mapTinDoc(d.id, d.data()));

    return {
      salesRows: allEntries.filter((r) => r.entryKind === 'SALES'),
      purchasesRows: allEntries.filter((r) => r.entryKind === 'PURCHASES'),
      expenseRows: allEntries.filter((r) => r.entryKind === 'EXPENSE' || r.entryKind === 'PURCHASES'),
      tinDirectory: tins,
      accountTitles: Array.isArray(dirData.accountTitles)
        ? stripLegacyDefaultAccountTitles(dirData.accountTitles.map((s: unknown) => String(s)))
        : DEFAULT_ACCOUNT_TITLES,
      monthCover: String(dirData.monthCover || DEFAULT_MONTH_COVER),
      yearCover: String(dirData.yearCover || DEFAULT_YEAR_COVER),
      customYears: Array.isArray(dirData.customYears)
        ? dirData.customYears
            .map((s: unknown) => String(s))
            .filter((y) => y !== '2045' && y !== '5556')
        : [],
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, dirPath);
  }
}

export function subscribeClientLedgerBundleCloud(
  params: {
    clientId: string;
    assignedEmail?: string;
    isAdmin: boolean;
    yearCover?: string;
  },
  onUpdate: (bundle: CloudWorkspaceBundle) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const session = requireActiveCloudSession();
  const cleanId = sanitizeDocId(params.clientId);
  const dirPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}`;
  const entriesPath = `${dirPath}/ledgerEntries`;
  const tinsPath = `${dirPath}/tinDirectory`;
  const targetYear =
    params.yearCover && /^\d{4}$/.test(params.yearCover.trim())
      ? params.yearCover.trim()
      : '';

  let dirReady = false;
  let entriesReady = false;
  let tinsReady = false;
  let usingFallback = false;
  let unsubFallback: Unsubscribe | null = null;

  let dirData: DocumentData = {};
  let allEntries: LedgerRow[] = [];
  let tins: TinRecord[] = [];

  const emitIfReady = () => {
    if (!dirReady || !entriesReady || !tinsReady) return;
    onUpdate({
      salesRows: allEntries.filter((r) => r.entryKind === 'SALES'),
      purchasesRows: allEntries.filter((r) => r.entryKind === 'PURCHASES'),
      expenseRows: allEntries.filter((r) => r.entryKind === 'EXPENSE' || r.entryKind === 'PURCHASES'),
      tinDirectory: tins,
      accountTitles: Array.isArray(dirData.accountTitles)
        ? stripLegacyDefaultAccountTitles(dirData.accountTitles.map((s: unknown) => String(s)))
        : DEFAULT_ACCOUNT_TITLES,
      monthCover: String(dirData.monthCover || DEFAULT_MONTH_COVER),
      yearCover: String(dirData.yearCover || DEFAULT_YEAR_COVER),
      customYears: Array.isArray(dirData.customYears)
        ? dirData.customYears
            .map((s: unknown) => String(s))
            .filter((y) => y !== '2045' && y !== '5556')
        : [],
    });
  };

  const attachLegacyEntriesListener = () => {
    if (usingFallback) return;
    usingFallback = true;
    unsubFallback = onSnapshot(
      query(collection(db, entriesPath), where('spaceId', '==', session.spaceId), limit(2000)),
      (snap) => {
        allEntries = snap.docs
          .map((d) => mapLedgerDoc(d.id, d.data()))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        entriesReady = true;
        emitIfReady();
      },
      (err) => reportSnapshotError(err, OperationType.LIST, entriesPath, onError)
    );
  };

  const unsubDir = onSnapshot(
    doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId),
    (snap) => {
      dirData = snap.exists() ? snap.data() : {};
      dirReady = true;
      emitIfReady();
    },
    (err) => reportSnapshotError(err, OperationType.GET, dirPath, onError)
  );

  const entriesQuery = targetYear
    ? query(
        collection(db, entriesPath),
        where('spaceId', '==', session.spaceId),
        where('filingYear', '==', targetYear),
        limit(2000)
      )
    : query(collection(db, entriesPath), where('spaceId', '==', session.spaceId), limit(2000));

  const unsubEntries = onSnapshot(
    entriesQuery,
    (snap) => {
      if (targetYear && snap.empty && !usingFallback) {
        // Legacy docs created before filingYear existed won't match the year filter
        attachLegacyEntriesListener();
        return;
      }
      if (!usingFallback) {
        allEntries = snap.docs
          .map((d) => mapLedgerDoc(d.id, d.data()))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        entriesReady = true;
        emitIfReady();
      }
    },
    () => {
      // Missing composite index or legacy query failure: fall back safely
      if (targetYear && !usingFallback) {
        attachLegacyEntriesListener();
      }
    }
  );

  const unsubTins = onSnapshot(
    query(collection(db, tinsPath), where('spaceId', '==', session.spaceId), limit(1000)),
    (snap) => {
      tins = snap.docs.map((d) => mapTinDoc(d.id, d.data()));
      tinsReady = true;
      emitIfReady();
    },
    (err) => reportSnapshotError(err, OperationType.LIST, tinsPath, onError)
  );

  return () => {
    unsubDir();
    unsubEntries();
    unsubFallback?.();
    unsubTins();
  };
}

export async function updateClientWorkspacePrefsCloud(
  clientId: string,
  patch: {
    accountTitles?: string[];
    monthCover?: string;
    yearCover?: string;
    customYears?: string[];
  }
): Promise<void> {
  const session = requireActiveCloudSession();
  const cleanId = sanitizeDocId(clientId);
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.accountTitles) {
    payload.accountTitles = patch.accountTitles
      .slice(0, 200)
      .map((s) => clampStr(s, 150))
      .filter(Boolean);
  }
  if (patch.monthCover !== undefined) {
    payload.monthCover = clampStr(patch.monthCover, 24);
  }
  if (patch.yearCover !== undefined) {
    payload.yearCover = clampStr(patch.yearCover, 16);
  }
  if (patch.customYears) {
    payload.customYears = patch.customYears
      .slice(0, 30)
      .map((s) => clampStr(s, 16))
      .filter(Boolean);
  }
  try {
    await updateDoc(doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function upsertLedgerRowsCloud(params: {
  clientId: string;
  assignedEmail: string;
  entryKind: LedgerEntryKind;
  rows: LedgerRow[];
  actorUid: string;
  isAdmin: boolean;
}): Promise<LedgerRow[]> {
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(params.clientId);
  const entriesPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/ledgerEntries`;
  const normalizedRows: LedgerRow[] = [];

  for (const r of params.rows) {
    const id =
      !r.id || r.id.startsWith('row-') || r.id.startsWith('imp-')
        ? generateFirestoreDocId('row')
        : sanitizeDocId(r.id, 'row');
    normalizedRows.push({
      ...r,
      id,
      entryKind: params.entryKind,
      auditStatus: params.isAdmin
        ? r.auditStatus ?? 'PENDING'
        : r.auditStatus === 'APPROVED'
        ? 'PENDING'
        : r.auditStatus ?? 'PENDING',
    });
  }

  let resolvedEmail = params.assignedEmail.trim().toLowerCase();
  if (!resolvedEmail) {
    try {
      const parentSnap = await getDoc(
        doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanClientId)
      );
      if (parentSnap.exists()) {
        resolvedEmail = String(parentSnap.data().assignedEmail ?? '').toLowerCase();
      }
    } catch {
      resolvedEmail = '';
    }
  }

  if (normalizedRows.length <= 15) {
    for (const r of normalizedRows) {
      const ref = doc(db, entriesPath, r.id);
      const rowPath = `${entriesPath}/${r.id}`;
      try {
        const snap = await getDoc(ref);
        if (snap.exists()) {
          await updateDoc(ref, buildLedgerEntryUpdatePayload(r, params.entryKind, params.isAdmin));
        } else {
          await setDoc(
            ref,
            buildLedgerEntryCreatePayload(
              session.spaceId,
              r,
              cleanClientId,
              resolvedEmail,
              params.entryKind,
              params.actorUid,
              params.isAdmin
            )
          );
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, rowPath);
      }
    }
  } else {
    for (let i = 0; i < normalizedRows.length; i += 450) {
      const chunk = normalizedRows.slice(i, i + 450);
      const batch = writeBatch(db);
      for (const r of chunk) {
        const ref = doc(db, entriesPath, r.id);
        batch.set(
          ref,
          buildLedgerEntryCreatePayload(
            session.spaceId,
            r,
            cleanClientId,
            resolvedEmail,
            params.entryKind,
            params.actorUid,
            params.isAdmin
          )
        );
      }
      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, entriesPath);
      }
    }
  }

  const tinAggByDigits = new Map<
    string,
    {
      tin: string;
      digits: string;
      payor: string;
      branchTradeName: string;
      address: string;
      address2: string;
      privateOrGovt?: LedgerRow['privateOrGovt'];
      category: LedgerRow['category'];
      grossOfVat: number | null;
      payeeClassification?: LedgerRow['payeeClassification'];
      accountTitle: string;
      withholdingAgent?: LedgerRow['withholdingAgent'];
    }
  >();

  for (const r of normalizedRows) {
    const digits = normalizeTinDigits(r.tin);
    if (!digits || digits.length < 9 || !r.payor.trim()) continue;
    const prev = tinAggByDigits.get(digits);
    const nextClass =
      r.payeeClassification === 'INDIVIDUAL' || r.payeeClassification === 'CORP'
        ? r.payeeClassification
        : prev?.payeeClassification ?? r.payeeClassification;
    tinAggByDigits.set(digits, {
      tin: clampStr(formatTin(digits) || r.tin, 32),
      digits: clampStr(digits, 24),
      payor: clampStr(r.payor, 250) || prev?.payor || '',
      branchTradeName: clampStr(r.branchTradeName ?? '', 200) || prev?.branchTradeName || '',
      address: clampStr(r.address ?? '', 300) || prev?.address || '',
      address2: clampStr(r.address2 ?? '', 300) || prev?.address2 || '',
      privateOrGovt: r.privateOrGovt ?? prev?.privateOrGovt,
      category: r.category || prev?.category || 'GOODS',
      grossOfVat: (r.grossOfVat ?? 0) > 0 ? r.grossOfVat : prev?.grossOfVat ?? r.grossOfVat,
      payeeClassification: nextClass,
      accountTitle: clampStr(r.accountTitle ?? '', 150) || prev?.accountTitle || '',
      withholdingAgent: r.withholdingAgent ?? prev?.withholdingAgent,
    });
  }

  const tinPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/tinDirectory`;
  const tinEntries = Array.from(tinAggByDigits.entries());
  for (let i = 0; i < tinEntries.length; i += 400) {
    const chunk = tinEntries.slice(i, i + 400);
    const refs = chunk.map(([digits]) => {
      const tinId = sanitizeDocId(digits, 'tin');
      return { tinId, ref: doc(db, tinPath, tinId) };
    });
    let snaps;
    try {
      snaps = await Promise.all(refs.map((item) => getDoc(item.ref)));
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, tinPath);
      continue;
    }

    const batch = writeBatch(db);
    for (let idx = 0; idx < chunk.length; idx++) {
      const [, merged] = chunk[idx];
      const { ref } = refs[idx];
      const snap = snaps[idx];
      const existingData = snap.exists() ? snap.data() : undefined;

      const resolvedClassification =
        merged.payeeClassification === 'INDIVIDUAL' || merged.payeeClassification === 'CORP'
          ? merged.payeeClassification
          : params.entryKind === 'EXPENSE'
          ? safePayeeClass(merged.payeeClassification ?? existingData?.defaultPayeeClassification)
          : existingData
          ? safePayeeClass(existingData.defaultPayeeClassification)
          : 'N/A';

      const fields = {
        tin: merged.tin,
        digits: merged.digits,
        payor: merged.payor || clampStr(String(existingData?.payor ?? ''), 250),
        branchTradeName:
          merged.branchTradeName || clampStr(String(existingData?.branchTradeName ?? ''), 200),
        address: merged.address || clampStr(String(existingData?.address ?? ''), 300),
        address2: merged.address2 || clampStr(String(existingData?.address2 ?? ''), 300),
        defaultPrivateOrGovt:
          params.entryKind === 'SALES' || !existingData
            ? merged.privateOrGovt === 'GOVT'
              ? 'GOVT'
              : 'PRIVATE'
            : existingData.defaultPrivateOrGovt === 'GOVT'
            ? 'GOVT'
            : 'PRIVATE',
        defaultCategory: safeCategory(merged.category || existingData?.defaultCategory),
        defaultTaxStatus: (merged.grossOfVat ?? 0) > 0 ? 'VATABLE' : 'NON_VAT',
        defaultPayeeClassification: resolvedClassification,
        defaultAccountTitle:
          merged.accountTitle || clampStr(String(existingData?.defaultAccountTitle ?? ''), 150),
        defaultWithholdingAgent:
          params.entryKind === 'EXPENSE' || !existingData
            ? merged.withholdingAgent === 'NO'
              ? 'NO'
              : 'YES'
            : existingData.defaultWithholdingAgent === 'NO'
            ? 'NO'
            : 'YES',
        updatedAt: serverTimestamp(),
      };

      if (snap.exists()) {
        batch.update(ref, fields);
      } else {
        batch.set(ref, {
          spaceId: session.spaceId,
          clientDirectoryId: cleanClientId,
          assignedEmail: clampStr(resolvedEmail, 160),
          ...fields,
          createdBy: params.actorUid,
          createdAt: serverTimestamp(),
        });
      }
    }

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, tinPath);
    }
  }

  return normalizedRows;
}

export async function deleteLedgerRowCloud(clientId: string, rowId: string): Promise<void> {
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(clientId);
  const cleanRowId = sanitizeDocId(rowId);
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/ledgerEntries/${cleanRowId}`;
  try {
    await deleteDoc(
      doc(
        db,
        'cloudSpaces',
        session.spaceId,
        'clientDirectories',
        cleanClientId,
        'ledgerEntries',
        cleanRowId
      )
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function clearLedgerRowsPeriodCloud(
  clientId: string,
  idsToDelete: string[]
): Promise<void> {
  if (idsToDelete.length === 0) return;
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(clientId);
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/ledgerEntries`;
  for (let i = 0; i < idsToDelete.length; i += 400) {
    const chunk = idsToDelete.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const id of chunk) {
      batch.delete(doc(db, path, sanitizeDocId(id)));
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }
}

export async function updateLedgerAuditStatusCloud(
  clientId: string,
  rowId: string,
  auditStatus: AuditStatus,
  auditNote = ''
): Promise<void> {
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(clientId);
  const cleanRowId = sanitizeDocId(rowId);
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/ledgerEntries/${cleanRowId}`;
  try {
    await updateDoc(
      doc(
        db,
        'cloudSpaces',
        session.spaceId,
        'clientDirectories',
        cleanClientId,
        'ledgerEntries',
        cleanRowId
      ),
      {
        auditStatus,
        auditNote: clampStr(auditNote, 500),
        updatedAt: serverTimestamp(),
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ----------------------------------------------------------------------------
// Vault Files Metadata & Binary Chunk Sync
// ----------------------------------------------------------------------------

export async function listVaultFilesCloud(
  sessionUser: UserProfile,
  clientDirectoryId?: string
): Promise<VaultXlsxFile[]> {
  const session = requireActiveCloudSession();
  if (clientDirectoryId) {
    const cleanId = sanitizeDocId(clientDirectoryId);
    const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}/vaultFiles`;
    try {
      const snap = await getDocs(
        query(collection(db, path), where('spaceId', '==', session.spaceId), limit(500))
      );
      return snap.docs
        .map((d) => mapVaultDoc(d.id, d.data()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }

  const dirs = await listClientDirectoriesCloud(sessionUser);
  const perDir = await Promise.all(dirs.map((d) => listVaultFilesCloud(sessionUser, d.id)));
  return perDir.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function subscribeVaultFilesCloud(
  _sessionUser: UserProfile,
  directories: ClientDirectory[],
  onUpdate: (files: VaultXlsxFile[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const session = requireActiveCloudSession();
  if (directories.length === 0) {
    onUpdate([]);
    return () => undefined;
  }

  const filesByClient = new Map<string, VaultXlsxFile[]>();
  const emitAll = () => {
    const merged = Array.from(filesByClient.values())
      .flat()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    onUpdate(merged);
  };

  const unsubs = directories.map((dir) => {
    const cleanId = sanitizeDocId(dir.id);
    const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanId}/vaultFiles`;
    const q = query(collection(db, path), where('spaceId', '==', session.spaceId), limit(500));
    return onSnapshot(
      q,
      (snap) => {
        filesByClient.set(
          cleanId,
          snap.docs.map((d) => mapVaultDoc(d.id, d.data()))
        );
        emitAll();
      },
      (err) => {
        reportSnapshotError(err, OperationType.LIST, path, onError);
      }
    );
  });

  return () => {
    unsubs.forEach((u) => u());
  };
}

const RAW_CHUNK_BYTES = 360 * 1024;
const MAX_CLOUD_CHUNKS = 200;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step));
    let part = '';
    for (let j = 0; j < slice.length; j++) {
      part += String.fromCharCode(slice[j]);
    }
    binary += part;
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function uploadVaultFileChunksCloud(params: {
  clientId: string;
  fileId: string;
  assignedEmail: string;
  actorUid: string;
  fileOrBlob: Blob;
  onProgress?: (percent: number, loadedBytes: number) => void;
}): Promise<void> {
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(params.clientId);
  const cleanFileId = sanitizeDocId(params.fileId, 'vault');
  const chunksPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}/chunks`;
  const contentType = clampStr(
    params.fileOrBlob.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    128
  );
  const buffer = await params.fileOrBlob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return;

  const totalChunks = Math.ceil(bytes.length / RAW_CHUNK_BYTES);
  if (totalChunks > MAX_CLOUD_CHUNKS) {
    throw new Error('File exceeds the 70 MB direct cloud sync limit.');
  }

  let resolvedEmail = clampStr(params.assignedEmail.toLowerCase(), 160);
  if (!resolvedEmail) {
    try {
      const parentSnap = await getDoc(
        doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanClientId)
      );
      if (parentSnap.exists()) {
        resolvedEmail = clampStr(String(parentSnap.data().assignedEmail ?? '').toLowerCase(), 160);
      }
    } catch {
      resolvedEmail = '';
    }
  }

  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * RAW_CHUNK_BYTES;
    const end = Math.min(bytes.length, start + RAW_CHUNK_BYTES);
    const slice = bytes.subarray(start, end);
    const dataBase64 = uint8ToBase64(slice);
    const chunkId = `chunk_${String(idx).padStart(4, '0')}`;
    const chunkRef = doc(db, chunksPath, chunkId);
    const chunkDocPath = `${chunksPath}/${chunkId}`;

    try {
      const snap = await getDoc(chunkRef);
      if (snap.exists()) {
        await updateDoc(chunkRef, {
          chunkIndex: idx,
          totalChunks,
          contentType,
          dataBase64,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(chunkRef, {
          spaceId: session.spaceId,
          clientDirectoryId: cleanClientId,
          fileId: cleanFileId,
          assignedEmail: resolvedEmail,
          chunkIndex: idx,
          totalChunks,
          contentType,
          dataBase64,
          createdBy: params.actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      params.onProgress?.(Math.min(99, Math.round(((idx + 1) / totalChunks) * 95)), end);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, chunkDocPath);
    }
  }

  try {
    const existingSnap = await getDocs(
      query(collection(db, chunksPath), where('spaceId', '==', session.spaceId))
    );
    const stale = existingSnap.docs.filter((d) => Number(d.data().chunkIndex ?? -1) >= totalChunks);
    if (stale.length > 0) {
      const batch = writeBatch(db);
      stale.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch {
    // Non-fatal
  }

  params.onProgress?.(100, bytes.length);
}

export async function downloadVaultFileBlobCloud(
  clientId: string,
  fileId: string,
  _sessionUser?: UserProfile
): Promise<Blob | null> {
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(clientId);
  const cleanFileId = sanitizeDocId(fileId);
  const chunksPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}/chunks`;

  try {
    const snap = await getDocs(
      query(collection(db, chunksPath), where('spaceId', '==', session.spaceId))
    );
    if (snap.empty) return null;

    const sortedDocs = snap.docs
      .map((d) => d.data())
      .sort((a, b) => Number(a.chunkIndex ?? 0) - Number(b.chunkIndex ?? 0));

    const expectedTotal = Number(sortedDocs[0]?.totalChunks ?? sortedDocs.length);
    if (sortedDocs.length < expectedTotal) {
      return null;
    }

    const parts = sortedDocs
      .slice(0, expectedTotal)
      .map((d) => base64ToUint8(String(d.dataBase64 ?? '')));
    const totalBytes = parts.reduce((sum, p) => sum + p.length, 0);
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }

    const contentType = String(
      sortedDocs[0]?.contentType ||
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    return new Blob([merged], { type: contentType });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, chunksPath);
  }
}

export async function upsertVaultFileCloud(params: {
  clientId: string;
  assignedEmail: string;
  fileId: string;
  data: Omit<VaultXlsxFile, 'id' | 'createdAt' | 'updatedAt'>;
  actorUid: string;
}): Promise<VaultXlsxFile> {
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(params.clientId);
  const cleanFileId = sanitizeDocId(params.fileId, 'vault');
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}`;
  const ref = doc(
    db,
    'cloudSpaces',
    session.spaceId,
    'clientDirectories',
    cleanClientId,
    'vaultFiles',
    cleanFileId
  );

  let resolvedEmail = clampStr(params.assignedEmail.toLowerCase(), 160);
  if (!resolvedEmail) {
    try {
      const parentSnap = await getDoc(
        doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', cleanClientId)
      );
      if (parentSnap.exists()) {
        resolvedEmail = clampStr(String(parentSnap.data().assignedEmail ?? '').toLowerCase(), 160);
      }
    } catch {
      resolvedEmail = '';
    }
  }

  const previewRowMaps = (params.data.previewRows ?? []).slice(0, 25).map((r) => ({
    cells: (Array.isArray(r) ? r : []).slice(0, 100).map((cell) => clampStr(cell, 500)),
  }));

  const common = {
    assignedEmail: resolvedEmail,
    fileName: clampStr((params.data.fileName || '').replace(/\.\./g, ''), 255) || 'workbook.xlsx',
    storagePath:
      clampStr((params.data.storagePath || '').replace(/\.\./g, '').replace(/^\/+/, ''), 512) ||
      `${cleanClientId}/workbook.xlsx`,
    bucketName: 'ledger-vault',
    sizeBytes: Math.max(0, Math.round(Number(params.data.sizeBytes || 0))),
    taxYear: clampStr(params.data.taxYear, 16),
    taxPeriod: clampStr(params.data.taxPeriod, 64),
    entryScope: safeVaultScope(params.data.entryScope),
    sheetName: clampStr(params.data.sheetName ?? '', 128),
    previewHeaders: (params.data.previewHeaders ?? []).slice(0, 100).map((h) => clampStr(h, 200)),
    previewRowMaps,
    uploadedBy: clampStr(params.data.uploadedBy, 128),
    uploadedByEmail: clampStr(params.data.uploadedByEmail, 160),
    notes: clampStr(params.data.notes ?? '', 500),
    updatedAt: serverTimestamp(),
  };

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, common);
    } else {
      await setDoc(ref, {
        spaceId: session.spaceId,
        clientDirectoryId: cleanClientId,
        ...common,
        createdBy: params.actorUid,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }

  const nowIso = new Date().toISOString();
  return {
    id: cleanFileId,
    ...params.data,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function deleteVaultFileCloud(clientId: string, fileId: string): Promise<void> {
  const session = requireActiveCloudSession();
  const cleanClientId = sanitizeDocId(clientId);
  const cleanFileId = sanitizeDocId(fileId);
  const chunksPath = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}/chunks`;
  const path = `cloudSpaces/${session.spaceId}/clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}`;
  try {
    const chunksSnap = await getDocs(
      query(collection(db, chunksPath), where('spaceId', '==', session.spaceId))
    );
    for (let i = 0; i < chunksSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      chunksSnap.docs.slice(i, i + 400).forEach((cd) => batch.delete(cd.ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, chunksPath);
  }
  try {
    await deleteDoc(
      doc(
        db,
        'cloudSpaces',
        session.spaceId,
        'clientDirectories',
        cleanClientId,
        'vaultFiles',
        cleanFileId
      )
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ----------------------------------------------------------------------------
// Self-Registration Intake & Firm Admin Approval Queue
// ----------------------------------------------------------------------------

function mapRegistrationRequestDoc(id: string, data: DocumentData): RegistrationRequest {
  const statusRaw = String(data.status ?? 'pending');
  const status: RegistrationRequest['status'] =
    statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending';
  return {
    id,
    accountId: String(data.accountId ?? id),
    username: String(data.username ?? ''),
    companyName: String(data.companyName ?? ''),
    tradeName: String(data.tradeName ?? ''),
    tin: String(data.tin ?? ''),
    rdoCode: String(data.rdoCode ?? ''),
    taxClassification: data.taxClassification === 'NON_VAT' ? 'NON_VAT' : 'VAT',
    contactInfo: String(data.contactInfo ?? ''),
    status,
    rejectionReason: String(data.rejectionReason ?? ''),
    assignedClientDirectoryId: data.assignedClientDirectoryId
      ? String(data.assignedClientDirectoryId)
      : null,
    acceptedTermsAt: String(data.acceptedTermsAt ?? ''),
    acceptedTermsVersion: String(data.acceptedTermsVersion ?? TERMS_VERSION),
    reviewedBy: data.reviewedBy ? String(data.reviewedBy) : null,
    reviewedAt: data.reviewedAt ? String(data.reviewedAt) : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function registerBusinessAccountCloud(
  input: BusinessRegistrationInput
): Promise<UserProfile> {
  const cleanUsername = clampStr(normalizeAccountUsername(input.email), 160);
  if (!cleanUsername || cleanUsername.length < 3) {
    throw new Error('Enter a valid email or username.');
  }
  const accountId = await computePortalAccountId(cleanUsername);
  const existingAcct = await getDoc(doc(db, 'portalAccounts', accountId));
  if (existingAcct.exists()) {
    throw new Error('An account with that email or username already exists.');
  }
  const existingReq = await getDoc(doc(db, 'registrationRequests', accountId));
  if (existingReq.exists()) {
    throw new Error('A registration request for that email or username is already submitted.');
  }

  const { hash: passwordHash, salt: passwordSalt } = await hashPassword(input.password);
  const editSecret = randomHex(32);
  const editCommitHash = await sha256Hex(editSecret);
  const wrapped = await encryptSecretWithPassword(
    JSON.stringify({
      clientDirectoryId: null,
      editSecret,
    } satisfies WrappedAccountSecrets),
    input.password
  );
  const acceptedTermsAt = new Date().toISOString();
  const formattedTin = input.tin ? formatTin(input.tin) : '';

  try {
    await setDoc(doc(db, 'pendingCredentials', accountId), {
      accountId,
      username: cleanUsername,
      passwordHash,
      passwordSalt,
      wrapSalt: wrapped.wrapSalt,
      wrappedIv: wrapped.wrappedIv,
      wrappedVaultKey: wrapped.wrappedVaultKey,
      editCommitHash,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `pendingCredentials/${accountId}`);
  }

  try {
    await setDoc(doc(db, 'registrationRequests', accountId), {
      accountId,
      queueScope: 'npb_firm_intake',
      username: cleanUsername,
      companyName: clampStr(input.companyName, 200),
      tradeName: clampStr(input.tradeName, 200),
      tin: clampStr(formattedTin, 32),
      rdoCode: clampStr(input.rdoCode, 24),
      taxClassification: input.taxClassification === 'NON_VAT' ? 'NON_VAT' : 'VAT',
      contactInfo: clampStr(input.contactInfo, 120),
      status: 'pending',
      rejectionReason: '',
      assignedClientDirectoryId: null,
      acceptedTermsAt,
      acceptedTermsVersion: TERMS_VERSION,
      reviewedBy: null,
      reviewedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `registrationRequests/${accountId}`);
  }

  return {
    id: accountId,
    email: cleanUsername,
    fullName: input.companyName,
    role: 'client',
    status: 'pending',
    clientDirectoryId: null,
    companyName: input.companyName,
    tradeName: input.tradeName,
    tin: formattedTin,
    rdoCode: input.rdoCode,
    taxClassification: input.taxClassification,
    contactInfo: input.contactInfo,
    rejectionReason: '',
    acceptedTermsAt,
    acceptedTermsVersion: TERMS_VERSION,
    createdAt: acceptedTermsAt,
    updatedAt: acceptedTermsAt,
  };
}

export function subscribeRegistrationRequestsCloud(
  onData: (requests: RegistrationRequest[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    onData([]);
    return () => undefined;
  }
  const path = 'registrationRequests';
  const q = query(
    collection(db, path),
    where('queueScope', '==', 'npb_firm_intake'),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) => {
      const sorted = snap.docs
        .map((d) => mapRegistrationRequestDoc(d.id, d.data()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onData(sorted);
    },
    (err) => reportSnapshotError(err, OperationType.LIST, path, onError)
  );
}

export async function approveRegistrationRequestCloud(params: {
  request: RegistrationRequest;
  clientDirectoryId?: string;
  initialPassword?: string;
}): Promise<{ clientDirectoryId: string; createdDirectory: boolean }> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    throw new Error('Only the firm administrator can approve registrations.');
  }
  const cleanUsername = clampStr(normalizeAccountUsername(params.request.username), 160);
  const overridePassword = params.initialPassword?.trim() ?? '';
  const adminUid = sanitizeDocId(session.user.id, 'admin');
  const nowIso = new Date().toISOString();
  const providedDirId = params.clientDirectoryId?.trim() ?? '';

  let targetClientId = providedDirId ? sanitizeDocId(providedDirId) : '';
  let createdDirectory = false;

  if (overridePassword) {
    if (!targetClientId) {
      const created = await createClientDirectoryCloud({
        companyName: params.request.companyName,
        tradeName: params.request.tradeName,
        tin: params.request.tin,
        rdoCode: params.request.rdoCode,
        taxClassification: params.request.taxClassification,
        assignLogin: true,
        email: cleanUsername,
        password: overridePassword,
        adminUid,
      });
      targetClientId = created.directory.id;
      createdDirectory = true;
    } else {
      await assignClientCredentialsCloud({
        clientDirectoryId: targetClientId,
        companyName: params.request.companyName,
        email: cleanUsername,
        password: overridePassword,
      });
    }
  } else {
    const accountId = params.request.accountId;
    const credSnap = await getDoc(doc(db, 'pendingCredentials', accountId));
    if (!credSnap.exists()) {
      throw new Error(
        'Registered password credentials were not found. Choose "Set / Reset Password" to complete approval.'
      );
    }
    const cred = credSnap.data();
    const hasWrappedKey =
      Boolean(cred.wrapSalt) &&
      Boolean(cred.wrappedIv) &&
      Boolean(cred.wrappedVaultKey) &&
      Boolean(cred.editCommitHash);
    if (!hasWrappedKey) {
      throw new Error(
        'This earlier registration predates automatic password activation. Choose "Set / Reset Password" to approve it.'
      );
    }

    const accountRef = doc(db, 'portalAccounts', accountId);
    const existingAcctSnap = await getDoc(accountRef);
    if (existingAcctSnap.exists()) {
      const existingData = existingAcctSnap.data();
      if (
        existingData.status === 'active' &&
        existingData.clientDirectoryId &&
        (!targetClientId || existingData.clientDirectoryId !== targetClientId)
      ) {
        throw new Error(
          `Username "${cleanUsername}" is already assigned to another client directory.`
        );
      }
      throw new Error(
        'An account record already exists for this username. Choose "Set / Reset Password" to reassign it.'
      );
    }

    if (!targetClientId) {
      const created = await createClientDirectoryCloud({
        companyName: params.request.companyName,
        tradeName: params.request.tradeName,
        tin: params.request.tin,
        rdoCode: params.request.rdoCode,
        taxClassification: params.request.taxClassification,
        assignLogin: false,
        adminUid,
      });
      targetClientId = created.directory.id;
      createdDirectory = true;
    }

    const adminResetSecret = randomHex(32);
    const adminCommitHash = await sha256Hex(adminResetSecret);
    const adminResetEncrypted = await encryptWithAdminPublicKey(
      session.adminPublicKeyB64,
      adminResetSecret
    );

    const accountPath = `portalAccounts/${accountId}`;
    try {
      await setDoc(accountRef, {
        accountId,
        username: cleanUsername,
        fullName: clampStr(params.request.companyName, 200),
        role: 'client',
        status: 'active',
        clientDirectoryId: targetClientId,
        spaceId: session.spaceId,
        passwordHash: String(cred.passwordHash ?? ''),
        passwordSalt: String(cred.passwordSalt ?? ''),
        wrapSalt: String(cred.wrapSalt ?? ''),
        wrappedIv: String(cred.wrappedIv ?? ''),
        wrappedVaultKey: String(cred.wrappedVaultKey ?? ''),
        editCommitHash: String(cred.editCommitHash ?? ''),
        adminEncryptedSecret: 'PENDING_FIRST_LOGIN',
        adminCommitHash,
        adminResetEncrypted,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (createdDirectory) {
        await deleteDoc(
          doc(db, 'cloudSpaces', session.spaceId, 'clientDirectories', targetClientId)
        ).catch(() => undefined);
      }
      handleFirestoreError(err, OperationType.CREATE, accountPath);
    }

    const dirPath = `cloudSpaces/${session.spaceId}/clientDirectories/${targetClientId}`;
    try {
      await updateDoc(doc(db, dirPath), {
        assignedEmail: cleanUsername,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, dirPath);
    }

    if (!createdDirectory) {
      const subcollections = ['ledgerEntries', 'tinDirectory', 'vaultFiles'] as const;
      for (const sub of subcollections) {
        const subPath = `${dirPath}/${sub}`;
        try {
          const snap = await getDocs(
            query(collection(db, subPath), where('spaceId', '==', session.spaceId))
          );
          for (let i = 0; i < snap.docs.length; i += 400) {
            const batch = writeBatch(db);
            snap.docs.slice(i, i + 400).forEach((d) => {
              batch.update(d.ref, {
                assignedEmail: cleanUsername,
                updatedAt: serverTimestamp(),
              });
            });
            await batch.commit();
          }
          if (sub === 'vaultFiles') {
            for (const vfDoc of snap.docs) {
              const chunksPath = `${subPath}/${vfDoc.id}/chunks`;
              const chunksSnap = await getDocs(
                query(collection(db, chunksPath), where('spaceId', '==', session.spaceId))
              );
              for (let i = 0; i < chunksSnap.docs.length; i += 400) {
                const batch = writeBatch(db);
                chunksSnap.docs.slice(i, i + 400).forEach((cd) => {
                  batch.update(cd.ref, {
                    assignedEmail: cleanUsername,
                    updatedAt: serverTimestamp(),
                  });
                });
                await batch.commit();
              }
            }
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, subPath);
        }
      }
    }
  }

  const path = `registrationRequests/${params.request.accountId}`;
  try {
    await updateDoc(doc(db, 'registrationRequests', params.request.accountId), {
      status: 'approved',
      rejectionReason: '',
      assignedClientDirectoryId: targetClientId,
      reviewedBy: adminUid,
      reviewedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }

  return { clientDirectoryId: targetClientId, createdDirectory };
}

export async function rejectRegistrationRequestCloud(params: {
  request: RegistrationRequest;
  reason: string;
}): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    throw new Error('Only the firm administrator can reject registrations.');
  }
  const nowIso = new Date().toISOString();
  const path = `registrationRequests/${params.request.accountId}`;
  try {
    await updateDoc(doc(db, 'registrationRequests', params.request.accountId), {
      status: 'rejected',
      rejectionReason: clampStr(params.reason, 400),
      assignedClientDirectoryId: null,
      reviewedBy: sanitizeDocId(session.user.id, 'admin'),
      reviewedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// Password Reset Request Queue (Admin-Approved)
// ---------------------------------------------------------------------------

function mapPasswordResetRequestDoc(id: string, data: DocumentData): PasswordResetRequest {
  const rawStatus = String(data.status ?? 'pending');
  const status: PasswordResetRequest['status'] =
    rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : 'pending';
  return {
    id,
    requestId: String(data.requestId ?? id),
    accountId: String(data.accountId ?? ''),
    username: String(data.username ?? ''),
    note: String(data.note ?? ''),
    status,
    rejectionReason: String(data.rejectionReason ?? ''),
    reviewedBy: data.reviewedBy ? String(data.reviewedBy) : null,
    reviewedAt: data.reviewedAt ? String(data.reviewedAt) : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function submitPasswordResetRequestCloud(params: {
  username: string;
  newPassword: string;
  note?: string;
}): Promise<PasswordResetRequest> {
  const cleanUsername = clampStr(normalizeAccountUsername(params.username), 160);
  if (!cleanUsername || cleanUsername.length < 2) {
    throw new Error('Enter your registered username or email.');
  }
  const accountId = await computePortalAccountId(cleanUsername);
  if (accountId === BOOTSTRAPPED_ADMIN_ACCOUNT_ID) {
    throw new Error(
      'Password reset requests for the firm administrator account are not allowed here.'
    );
  }
  if (!params.newPassword || params.newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters.');
  }

  const requestId = `rst_${randomHex(32)}`;
  const { hash: passwordHash, salt: passwordSalt } = await hashPassword(params.newPassword);
  const editSecret = randomHex(32);
  const editCommitHash = await sha256Hex(editSecret);
  const wrapped = await encryptSecretWithPassword(
    JSON.stringify({
      clientDirectoryId: null,
      editSecret,
    } satisfies WrappedAccountSecrets),
    params.newPassword
  );
  const cleanNote = clampStr(params.note ?? '', 300);
  const nowIso = new Date().toISOString();
  const path = `passwordResetRequests/${requestId}`;

  try {
    await setDoc(doc(db, 'passwordResetRequests', requestId), {
      requestId,
      queueScope: 'npb_firm_intake',
      accountId,
      username: cleanUsername,
      note: cleanNote,
      passwordHash,
      passwordSalt,
      wrapSalt: wrapped.wrapSalt,
      wrappedIv: wrapped.wrappedIv,
      wrappedVaultKey: wrapped.wrappedVaultKey,
      editCommitHash,
      status: 'pending',
      rejectionReason: '',
      reviewedBy: null,
      reviewedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  return {
    id: requestId,
    requestId,
    accountId,
    username: cleanUsername,
    note: cleanNote,
    status: 'pending',
    rejectionReason: '',
    reviewedBy: null,
    reviewedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function subscribePasswordResetRequestsCloud(
  onData: (requests: PasswordResetRequest[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    onData([]);
    return () => undefined;
  }
  const path = 'passwordResetRequests';
  const q = query(
    collection(db, path),
    where('queueScope', '==', 'npb_firm_intake'),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) => {
      const sorted = snap.docs
        .map((d) => mapPasswordResetRequestDoc(d.id, d.data()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onData(sorted);
    },
    (err) => reportSnapshotError(err, OperationType.LIST, path, onError)
  );
}

export async function approvePasswordResetRequestCloud(params: {
  request: PasswordResetRequest;
  overridePassword?: string;
}): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin' || !session.adminPrivateKeyB64) {
    throw new Error('Only the firm administrator can approve password reset requests.');
  }
  if (params.request.accountId === BOOTSTRAPPED_ADMIN_ACCOUNT_ID) {
    throw new Error('Cannot reset the firm administrator account through this queue.');
  }

  const reqPath = `passwordResetRequests/${params.request.requestId}`;
  const reqSnap = await getDoc(doc(db, 'passwordResetRequests', params.request.requestId));
  if (!reqSnap.exists()) {
    throw new Error('Password reset request was not found.');
  }
  const reqData = reqSnap.data();

  const accountId = String(reqData.accountId ?? params.request.accountId);
  const accountPath = `portalAccounts/${accountId}`;
  const accountRef = doc(db, 'portalAccounts', accountId);
  const accountSnap = await getDoc(accountRef);
  if (!accountSnap.exists()) {
    throw new Error(
      `No active account found for "${params.request.username}". Check the username or reject this request.`
    );
  }
  const acct = accountSnap.data();
  const role = String(acct.role ?? '');
  if (role === 'admin') {
    throw new Error('Cannot reset an administrator account through this queue.');
  }

  // Verify account belongs to this firm's space (clients share session.spaceId; staff are indexed under staffAccounts)
  if (role === 'client') {
    if (String(acct.spaceId ?? '') !== session.spaceId) {
      throw new Error('This client account does not belong to your workspace.');
    }
    if (!acct.clientDirectoryId) {
      throw new Error(
        'This client account has no assigned directory (it may be revoked). Reassign it from the client directory first.'
      );
    }
  } else if (role === 'staff') {
    const staffIdxSnap = await getDoc(
      doc(db, 'cloudSpaces', session.spaceId, 'staffAccounts', accountId)
    );
    if (!staffIdxSnap.exists()) {
      throw new Error('This staff account is not registered in your firm directory.');
    }
  } else {
    throw new Error('Unsupported account role for password reset.');
  }

  const cleanOverride = params.overridePassword?.trim() ?? '';
  if (cleanOverride && cleanOverride.length < 8) {
    throw new Error('Replacement password must be at least 8 characters.');
  }

  const canUseAdminProof =
    Boolean(acct.adminCommitHash && acct.adminResetEncrypted) &&
    String(acct.adminEncryptedSecret ?? '') === 'PENDING_FIRST_LOGIN';

  if (cleanOverride) {
    if (role === 'client') {
      await assignClientCredentialsCloud({
        clientDirectoryId: String(acct.clientDirectoryId),
        companyName: String(acct.fullName ?? params.request.username),
        email: String(acct.username ?? params.request.username),
        password: cleanOverride,
      });
    } else {
      const nextEditSecret = randomHex(32);
      const nextCommitHash = await sha256Hex(nextEditSecret);
      const nextAdminEnc = await encryptWithAdminPublicKey(
        session.adminPublicKeyB64,
        nextEditSecret
      );
      const { hash: passwordHash, salt: passwordSalt } = await hashPassword(cleanOverride);
      const wrapped = await encryptSecretWithPassword(
        JSON.stringify({
          spaceId: String(acct.spaceId),
          clientDirectoryId: null,
          editSecret: nextEditSecret,
        } satisfies WrappedAccountSecrets),
        cleanOverride
      );

      if (canUseAdminProof) {
        const prevAdminSecret = await decryptWithAdminPrivateKey(
          session.adminPrivateKeyB64,
          String(acct.adminResetEncrypted ?? '')
        );
        const nextAdminReset = randomHex(32);
        const nextAdminCommitHash = await sha256Hex(nextAdminReset);
        const nextAdminResetEnc = await encryptWithAdminPublicKey(
          session.adminPublicKeyB64,
          nextAdminReset
        );
        await updateDoc(accountRef, {
          status: 'active',
          passwordHash,
          passwordSalt,
          wrapSalt: wrapped.wrapSalt,
          wrappedIv: wrapped.wrappedIv,
          wrappedVaultKey: wrapped.wrappedVaultKey,
          lastAdminProofReveal: prevAdminSecret,
          adminCommitHash: nextAdminCommitHash,
          adminResetEncrypted: nextAdminResetEnc,
          editCommitHash: nextCommitHash,
          adminEncryptedSecret: nextAdminEnc,
          updatedAt: serverTimestamp(),
        });
      } else {
        const prevSecret = await decryptWithAdminPrivateKey(
          session.adminPrivateKeyB64,
          String(acct.adminEncryptedSecret ?? '')
        );
        await updateDoc(accountRef, {
          status: 'active',
          passwordHash,
          passwordSalt,
          wrapSalt: wrapped.wrapSalt,
          wrappedIv: wrapped.wrappedIv,
          wrappedVaultKey: wrapped.wrappedVaultKey,
          lastProofReveal: prevSecret,
          editCommitHash: nextCommitHash,
          adminEncryptedSecret: nextAdminEnc,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } else {
    // Keep the user's submitted requested password: seal their spaceId automatically on next sign-in.
    const nextAdminReset = randomHex(32);
    const nextAdminCommitHash = await sha256Hex(nextAdminReset);
    const nextAdminResetEnc = await encryptWithAdminPublicKey(
      session.adminPublicKeyB64,
      nextAdminReset
    );
    const sharedUpdate = {
      status: 'active',
      passwordHash: String(reqData.passwordHash ?? ''),
      passwordSalt: String(reqData.passwordSalt ?? ''),
      wrapSalt: String(reqData.wrapSalt ?? ''),
      wrappedIv: String(reqData.wrappedIv ?? ''),
      wrappedVaultKey: String(reqData.wrappedVaultKey ?? ''),
      editCommitHash: String(reqData.editCommitHash ?? ''),
      adminEncryptedSecret: 'PENDING_FIRST_LOGIN',
      adminCommitHash: nextAdminCommitHash,
      adminResetEncrypted: nextAdminResetEnc,
      updatedAt: serverTimestamp(),
    };

    try {
      if (canUseAdminProof) {
        const prevAdminSecret = await decryptWithAdminPrivateKey(
          session.adminPrivateKeyB64,
          String(acct.adminResetEncrypted ?? '')
        );
        await updateDoc(accountRef, {
          ...sharedUpdate,
          lastAdminProofReveal: prevAdminSecret,
        });
      } else {
        const prevSecret = await decryptWithAdminPrivateKey(
          session.adminPrivateKeyB64,
          String(acct.adminEncryptedSecret ?? '')
        );
        await updateDoc(accountRef, {
          ...sharedUpdate,
          lastProofReveal: prevSecret,
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, accountPath);
    }
  }

  const nowIso = new Date().toISOString();
  try {
    await updateDoc(doc(db, 'passwordResetRequests', params.request.requestId), {
      status: 'approved',
      rejectionReason: '',
      reviewedBy: sanitizeDocId(session.user.id, 'admin'),
      reviewedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, reqPath);
  }
}

export async function rejectPasswordResetRequestCloud(params: {
  request: PasswordResetRequest;
  reason: string;
}): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    throw new Error('Only the firm administrator can reject password reset requests.');
  }
  const nowIso = new Date().toISOString();
  const path = `passwordResetRequests/${params.request.requestId}`;
  try {
    await updateDoc(doc(db, 'passwordResetRequests', params.request.requestId), {
      status: 'rejected',
      rejectionReason: clampStr(params.reason, 400),
      reviewedBy: sanitizeDocId(session.user.id, 'admin'),
      reviewedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteRegistrationRequestCloud(accountId: string): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    throw new Error('Only the firm administrator can delete registration records.');
  }
  const path = `registrationRequests/${accountId}`;
  try {
    await deleteDoc(doc(db, 'registrationRequests', accountId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function deletePasswordResetRequestCloud(requestId: string): Promise<void> {
  const session = requireActiveCloudSession();
  if (session.user.role !== 'admin') {
    throw new Error('Only the firm administrator can delete password reset requests.');
  }
  const path = `passwordResetRequests/${requestId}`;
  try {
    await deleteDoc(doc(db, 'passwordResetRequests', requestId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}


