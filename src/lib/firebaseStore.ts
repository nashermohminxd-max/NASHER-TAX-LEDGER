import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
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
import { auth, db, handleFirestoreError, OperationType } from '@/lib/firebase';
import { readLocalVaultBlob } from '@/lib/vaultService';
import { stripControlChars } from '@/lib/validation';
import type {
  ClientDirectory,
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
} from '@/utils/clientStorage';
import { FILING_MONTHS, formatTin, normalizeTinDigits } from '@/utils/taxEngine';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'staff.npbservices@gmail.com';
const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024;
const DEFAULT_MONTH_COVER = FILING_MONTHS[new Date().getMonth()];
const DEFAULT_YEAR_COVER = String(Math.max(2026, new Date().getFullYear()));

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

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toIsoString(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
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
      (data.defaultPayeeClassification as TinRecord['defaultPayeeClassification']) || 'CORP',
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
      ? ((m as { cells: unknown[] }).cells).map((c) => String(c ?? ''))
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
    clientDirectoryId: clientId,
    assignedEmail: clampStr(assignedEmail.toLowerCase(), 160),
    entryKind,
    auditStatus: safeAuditStatusVal,
    auditNote: safeAuditNote,
    date: clampStr(row.date, 32),
    month: clampStr(row.month, 24),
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
// Auth Profile Resolution & Local-to-Cloud One-Time Bootstrap Migration
// ----------------------------------------------------------------------------

export async function resolveFirebaseUserProfile(fbUser: FirebaseUser): Promise<UserProfile> {
  try {
    await fbUser.getIdToken();
  } catch {
    throw new Error('CLOUD_AUTH_EXPIRED');
  }
  if (!auth.currentUser || auth.currentUser.uid !== fbUser.uid) {
    throw new Error('CLOUD_AUTH_EXPIRED');
  }

  const uid = sanitizeDocId(fbUser.uid, 'user');
  const rawEmail =
    fbUser.email ||
    fbUser.providerData?.find((p) => typeof p?.email === 'string' && p.email.trim())?.email ||
    '';
  const email = clampStr(rawEmail.trim().toLowerCase(), 160);
  const fullName = clampStr(fbUser.displayName || email || 'User', 200);
  const isBootstrappedAdmin = email === BOOTSTRAPPED_ADMIN_EMAIL && fbUser.emailVerified;

  let isAdminGrant = isBootstrappedAdmin;
  if (!isAdminGrant && fbUser.emailVerified) {
    try {
      const adminSnap = await getDoc(doc(db, 'admins', uid));
      isAdminGrant = adminSnap.exists();
    } catch {
      isAdminGrant = false;
    }
  }

  let matchedInvite: { inviteId: string; clientDirectoryId: string } | null = null;
  if (!isAdminGrant && email && fbUser.emailVerified) {
    const invitesPath = 'clientInvites';
    try {
      const inviteQ = query(collection(db, invitesPath), where('email', '==', email), limit(1));
      const inviteSnap = await getDocs(inviteQ);
      if (!inviteSnap.empty) {
        const d = inviteSnap.docs[0];
        matchedInvite = {
          inviteId: d.id,
          clientDirectoryId: String(d.data().clientDirectoryId ?? ''),
        };
      }
    } catch (err) {
      if (!auth.currentUser) {
        throw new Error('CLOUD_AUTH_EXPIRED');
      }
      handleFirestoreError(err, OperationType.LIST, invitesPath);
    }
  }

  const userPath = `users/${uid}`;
  let existingData: DocumentData | null = null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) existingData = snap.data();
  } catch (err) {
    if (!auth.currentUser) {
      throw new Error('CLOUD_AUTH_EXPIRED');
    }
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  const desiredRole: UserRole = isAdminGrant ? 'admin' : 'client';
  let existingDirId = existingData?.clientDirectoryId ? String(existingData.clientDirectoryId) : null;

  // Verify any pre-existing non-admin directory still exists & belongs to this user
  if (!isAdminGrant && existingDirId && !matchedInvite) {
    try {
      const dirSnap = await getDoc(doc(db, 'clientDirectories', existingDirId));
      const dirEmail = dirSnap.exists()
        ? String(dirSnap.data().assignedEmail ?? '').trim().toLowerCase()
        : '';
      if (!dirSnap.exists() || dirEmail !== email) {
        existingDirId = null;
      }
    } catch {
      existingDirId = null;
    }
  }

  let resolvedDirId = isAdminGrant
    ? existingDirId
    : matchedInvite?.clientDirectoryId || existingDirId || null;

  if (!existingData) {
    const createPayload: Record<string, unknown> = {
      uid,
      email,
      fullName,
      role: desiredRole,
      clientDirectoryId: resolvedDirId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (matchedInvite?.inviteId && resolvedDirId) {
      createPayload.inviteId = matchedInvite.inviteId;
    }
    try {
      await setDoc(doc(db, 'users', uid), createPayload);
      return {
        id: uid,
        email,
        fullName,
        role: desiredRole,
        clientDirectoryId: resolvedDirId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    } catch (err) {
      if (!auth.currentUser) {
        throw new Error('CLOUD_AUTH_EXPIRED');
      }
      // Recover cleanly if a concurrent tab/listener created users/{uid} milliseconds earlier
      try {
        const raceSnap = await getDoc(doc(db, 'users', uid));
        if (raceSnap.exists()) {
          existingData = raceSnap.data();
          const racedDirId = existingData.clientDirectoryId
            ? String(existingData.clientDirectoryId)
            : null;
          resolvedDirId = isAdminGrant
            ? racedDirId
            : matchedInvite?.clientDirectoryId || racedDirId || null;
        } else {
          handleFirestoreError(err, OperationType.CREATE, userPath);
        }
      } catch {
        if (!auth.currentUser) {
          throw new Error('CLOUD_AUTH_EXPIRED');
        }
        handleFirestoreError(err, OperationType.CREATE, userPath);
      }
    }
  }

  const storedDirId = existingData.clientDirectoryId ? String(existingData.clientDirectoryId) : null;
  if (
    !isAdminGrant &&
    matchedInvite?.clientDirectoryId &&
    matchedInvite?.inviteId &&
    storedDirId !== matchedInvite.clientDirectoryId
  ) {
    try {
      await updateDoc(doc(db, 'users', uid), {
        fullName,
        clientDirectoryId: matchedInvite.clientDirectoryId,
        inviteId: matchedInvite.inviteId,
        updatedAt: serverTimestamp(),
      });
      resolvedDirId = matchedInvite.clientDirectoryId;
    } catch (err) {
      if (!auth.currentUser) {
        throw new Error('CLOUD_AUTH_EXPIRED');
      }
      handleFirestoreError(err, OperationType.UPDATE, userPath);
    }
  } else if (!isAdminGrant && storedDirId && resolvedDirId === null) {
    try {
      await updateDoc(doc(db, 'users', uid), {
        fullName,
        clientDirectoryId: null,
        inviteId: null,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (!auth.currentUser) {
        throw new Error('CLOUD_AUTH_EXPIRED');
      }
      handleFirestoreError(err, OperationType.UPDATE, userPath);
    }
  } else if (isAdminGrant && existingData.role !== 'admin') {
    try {
      await updateDoc(doc(db, 'users', uid), {
        role: 'admin',
        fullName,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (!auth.currentUser) {
        throw new Error('CLOUD_AUTH_EXPIRED');
      }
      handleFirestoreError(err, OperationType.UPDATE, userPath);
    }
  }

  return {
    id: uid,
    email: String(existingData.email ?? email),
    fullName: String(existingData.fullName ?? fullName),
    role: isAdminGrant ? 'admin' : existingData.role === 'admin' ? 'admin' : 'client',
    clientDirectoryId: resolvedDirId,
    createdAt: toIsoString(existingData.createdAt),
    updatedAt: new Date().toISOString(),
  };
}

export async function fetchFirebaseUserProfileById(userId: string): Promise<UserProfile | null> {
  const currentUser = auth.currentUser;
  if (!currentUser) return null;
  try {
    await currentUser.getIdToken();
  } catch {
    return null;
  }
  if (!auth.currentUser) return null;

  const cleanId = sanitizeDocId(userId);
  const path = `users/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, 'users', cleanId));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      id: snap.id,
      email: String(d.email ?? ''),
      fullName: String(d.fullName ?? ''),
      role: d.role === 'admin' ? 'admin' : 'client',
      clientDirectoryId: d.clientDirectoryId ? String(d.clientDirectoryId) : null,
      createdAt: toIsoString(d.createdAt),
      updatedAt: toIsoString(d.updatedAt),
    };
  } catch (err) {
    if (!auth.currentUser) return null;
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export interface PendingLocalPreviewSummary {
  clientCount: number;
  entryCount: number;
  vaultFileCount: number;
  clientIds: string[];
}

async function migrateLocalClientRecordsToCloud(
  c: ClientProfile,
  adminUid: string,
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
    slug: sanitizeDocId(c.slug || slugifyClientName(c.name), 'client').slice(0, 80),
    companyName: clampStr(c.name || 'CLIENT', 200) || 'CLIENT',
    tradeName: clampStr(meta.tradeName ?? '', 200),
    tin: clampStr(c.tin ?? '', 32),
    rdoCode: clampStr(c.rdo ?? '', 24),
    taxClassification: meta.taxClassification === 'NON_VAT' ? 'NON_VAT' : 'VAT',
    storageQuotaBytes: Math.max(0, Math.round(Number(meta.storageQuotaBytes ?? DEFAULT_QUOTA_BYTES))),
    assignedEmail: '',
    accountTitles: (ws.accountTitles.length ? ws.accountTitles : DEFAULT_ACCOUNT_TITLES)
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

  try {
    await setDoc(doc(db, 'clientDirectories', clientId), dirPayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `clientDirectories/${clientId}`);
  }

  const allRows: Array<{ kind: LedgerEntryKind; row: LedgerRow }> = [
    ...upgradeSalesRows(ws.salesRows).map((r) => ({ kind: 'SALES' as const, row: r })),
    ...upgradePurchasesRows(ws.purchasesRows).map((r) => ({ kind: 'EXPENSE' as const, row: r })),
    ...localExpenses.map((r) => ({ kind: 'EXPENSE' as const, row: r })),
  ];

  // Deduplicate rows by id if both purchasesRows and localExpenses held identical ids
  const seenRowIds = new Set<string>();
  const dedupedRows = allRows.filter((item) => {
    const id = sanitizeDocId(item.row.id, 'row');
    if (seenRowIds.has(id)) return false;
    seenRowIds.add(id);
    return true;
  });

  // Write rows in batches of 400
  for (let i = 0; i < dedupedRows.length; i += 400) {
    const chunk = dedupedRows.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const item of chunk) {
      const entryId = sanitizeDocId(item.row.id, 'row');
      const ref = doc(db, 'clientDirectories', clientId, 'ledgerEntries', entryId);
      batch.set(
        ref,
        buildLedgerEntryCreatePayload(item.row, clientId, '', item.kind, adminUid, true)
      );
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `clientDirectories/${clientId}/ledgerEntries`);
    }
  }

  const tins = upgradeTinRecords(ws.tinDirectory);
  for (let i = 0; i < tins.length; i += 400) {
    const chunk = tins.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const t of chunk) {
      const digits = normalizeTinDigits(t.digits || t.tin);
      if (!digits) continue;
      const tinRef = doc(db, 'clientDirectories', clientId, 'tinDirectory', sanitizeDocId(digits, 'tin'));
      batch.set(tinRef, {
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
      handleFirestoreError(err, OperationType.WRITE, `clientDirectories/${clientId}/tinDirectory`);
    }
  }

  const matchingVault = localVaultFiles.filter((f) => f.clientDirectoryId === c.id);
  for (const vf of matchingVault) {
    const vfId = sanitizeDocId(vf.id, 'vault');
    try {
      await setDoc(doc(db, 'clientDirectories', clientId, 'vaultFiles', vfId), {
        clientDirectoryId: clientId,
        assignedEmail: '',
        fileName: clampStr((vf.fileName || '').replace(/\.\./g, ''), 255) || 'workbook.xlsx',
        storagePath: clampStr((vf.storagePath || '').replace(/\.\./g, '').replace(/^\/+/, ''), 512) || `${clientId}/workbook.xlsx`,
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
      });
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
      handleFirestoreError(err, OperationType.CREATE, `clientDirectories/${clientId}/vaultFiles/${vfId}`);
    }
  }

  return true;
}

function getUnsyncedLocalClients(cloudDirs: Pick<ClientDirectory, 'id' | 'companyName' | 'tin'>[]): ClientProfile[] {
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
    const ok = await migrateLocalClientRecordsToCloud(c, adminUid, metaMap, localVaultFiles);
    if (ok) migratedCount++;
  }
  return migratedCount;
}

export async function migrateLocalPreviewDataToCloudIfEmpty(adminUid: string): Promise<number> {
  const dirsPath = 'clientDirectories';
  let existingDirsSnap;
  try {
    existingDirsSnap = await getDocs(query(collection(db, dirsPath), limit(1)));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, dirsPath);
  }
  if (!existingDirsSnap.empty) return 0;

  return syncLocalPreviewClientsToCloud(adminUid, []);
}

// ----------------------------------------------------------------------------
// Client Directories CRUD + Realtime Listeners
// ----------------------------------------------------------------------------

export async function listClientDirectoriesCloud(sessionUser: UserProfile): Promise<ClientDirectory[]> {
  const path = 'clientDirectories';
  try {
    const q =
      sessionUser.role === 'admin'
        ? query(collection(db, path), orderBy('createdAt', 'desc'))
        : query(
            collection(db, path),
            where('assignedEmail', '==', sessionUser.email.toLowerCase())
          );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapDirectoryDoc(d.id, d.data()));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export function subscribeClientDirectoriesCloud(
  sessionUser: UserProfile,
  onData: (dirs: ClientDirectory[]) => void
): Unsubscribe {
  const path = 'clientDirectories';
  const q =
    sessionUser.role === 'admin'
      ? query(collection(db, path), orderBy('createdAt', 'desc'))
      : query(
          collection(db, path),
          where('assignedEmail', '==', sessionUser.email.toLowerCase())
        );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => mapDirectoryDoc(d.id, d.data())));
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function getClientDirectoryByIdCloud(clientId: string): Promise<ClientDirectory | null> {
  const cleanId = sanitizeDocId(clientId);
  const path = `clientDirectories/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, 'clientDirectories', cleanId));
    if (!snap.exists()) return null;
    return mapDirectoryDoc(snap.id, snap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export function subscribeClientDirectoryCloud(
  clientId: string,
  onUpdate: (dir: ClientDirectory | null) => void
): Unsubscribe {
  const cleanId = sanitizeDocId(clientId);
  const path = `clientDirectories/${cleanId}`;
  return onSnapshot(
    doc(db, 'clientDirectories', cleanId),
    (snap) => {
      onUpdate(snap.exists() ? mapDirectoryDoc(snap.id, snap.data()) : null);
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, path);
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
  adminUid: string;
}): Promise<{ directory: ClientDirectory; credentialNotice?: string }> {
  const cleanCompany = clampStr(params.companyName, 200).toUpperCase();
  const cleanTrade = clampStr(params.tradeName, 200).toUpperCase();
  const formattedTin = clampStr(formatTin(normalizeTinDigits(params.tin)) || params.tin, 32);
  const cleanRdo = clampStr(params.rdoCode, 24).toUpperCase();
  const slug = sanitizeDocId(`${slugifyClientName(cleanCompany)}-${Date.now().toString(36).slice(-4)}`, 'client').slice(0, 80);
  const clientId = generateFirestoreDocId('client');
  const assignedEmail =
    params.assignLogin && params.email
      ? clampStr(params.email.trim().toLowerCase(), 160)
      : '';

  if (assignedEmail && !assignedEmail.includes('@')) {
    throw new Error('In Cloud Sync mode, enter the client’s Google email address (e.g. name@gmail.com).');
  }

  const dirPath = `clientDirectories/${clientId}`;
  try {
    await setDoc(doc(db, 'clientDirectories', clientId), {
      slug,
      companyName: cleanCompany,
      tradeName: cleanTrade,
      tin: formattedTin,
      rdoCode: cleanRdo,
      taxClassification: params.taxClassification,
      storageQuotaBytes: DEFAULT_QUOTA_BYTES,
      assignedEmail,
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

  if (assignedEmail) {
    const inviteId = await sha256Hex(assignedEmail);
    const invitePath = `clientInvites/${inviteId}`;
    try {
      await setDoc(doc(db, 'clientInvites', inviteId), {
        email: assignedEmail,
        clientDirectoryId: clientId,
        companyName: cleanCompany,
        createdBy: params.adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, invitePath);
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
      assignedEmail: assignedEmail || undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    credentialNotice: assignedEmail
      ? `Cloud Sync linked to ${assignedEmail}. The client can now sign in with Google using that email.`
      : undefined,
  };
}

export async function assignClientEmailCloud(params: {
  clientDirectoryId: string;
  companyName: string;
  email: string;
  adminUid: string;
}): Promise<string> {
  const clientId = sanitizeDocId(params.clientDirectoryId);
  const cleanEmail = clampStr(params.email.trim().toLowerCase(), 160);
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('In Cloud Sync mode, enter a valid Google email address for the client.');
  }

  const dirPath = `clientDirectories/${clientId}`;
  try {
    await updateDoc(doc(db, 'clientDirectories', clientId), {
      assignedEmail: cleanEmail,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, dirPath);
  }

  // Upsert invite mapping
  const inviteId = await sha256Hex(cleanEmail);
  const inviteRef = doc(db, 'clientInvites', inviteId);
  const invitePath = `clientInvites/${inviteId}`;
  try {
    const existingInvite = await getDoc(inviteRef);
    if (existingInvite.exists()) {
      await updateDoc(inviteRef, {
        email: cleanEmail,
        clientDirectoryId: clientId,
        companyName: clampStr(params.companyName, 200),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(inviteRef, {
        email: cleanEmail,
        clientDirectoryId: clientId,
        companyName: clampStr(params.companyName, 200),
        createdBy: params.adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, invitePath);
  }

  // Sync assignedEmail onto subcollection documents (and vault file chunks) so client queries/rules work seamlessly
  const subcollections = ['ledgerEntries', 'tinDirectory', 'vaultFiles'] as const;
  for (const sub of subcollections) {
    const subPath = `clientDirectories/${clientId}/${sub}`;
    try {
      const snap = await getDocs(collection(db, subPath));
      for (let i = 0; i < snap.docs.length; i += 400) {
        const chunk = snap.docs.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((d) => {
          batch.update(d.ref, {
            assignedEmail: cleanEmail,
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();
      }
      if (sub === 'vaultFiles') {
        for (const vfDoc of snap.docs) {
          const chunksPath = `clientDirectories/${clientId}/vaultFiles/${vfDoc.id}/chunks`;
          const chunksSnap = await getDocs(collection(db, chunksPath));
          for (let i = 0; i < chunksSnap.docs.length; i += 400) {
            const batch = writeBatch(db);
            chunksSnap.docs.slice(i, i + 400).forEach((cd) => {
              batch.update(cd.ref, {
                assignedEmail: cleanEmail,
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

  return `Cloud Sync linked to ${cleanEmail}. Client can sign in with Google using that email.`;
}

export async function deleteClientDirectoryCloud(clientId: string): Promise<void> {
  const cleanId = sanitizeDocId(clientId);

  // First delete vaultFiles chunks subcollections before deleting vaultFiles
  const vaultPath = `clientDirectories/${cleanId}/vaultFiles`;
  try {
    const vaultSnap = await getDocs(collection(db, vaultPath));
    for (const vfDoc of vaultSnap.docs) {
      const chunksPath = `${vaultPath}/${vfDoc.id}/chunks`;
      const chunksSnap = await getDocs(collection(db, chunksPath));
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
    const subPath = `clientDirectories/${cleanId}/${sub}`;
    try {
      const snap = await getDocs(collection(db, subPath));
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
    const invSnap = await getDocs(
      query(collection(db, 'clientInvites'), where('clientDirectoryId', '==', cleanId))
    );
    if (!invSnap.empty) {
      const batch = writeBatch(db);
      invSnap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'clientInvites');
  }

  const dirPath = `clientDirectories/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'clientDirectories', cleanId));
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
  sessionUser?: Pick<UserProfile, 'role' | 'email'>
): Promise<CloudWorkspaceBundle> {
  const cleanId = sanitizeDocId(clientId);
  const dirPath = `clientDirectories/${cleanId}`;
  const entriesPath = `clientDirectories/${cleanId}/ledgerEntries`;
  const tinsPath = `clientDirectories/${cleanId}/tinDirectory`;
  const isAdmin = sessionUser ? sessionUser.role === 'admin' : true;
  const userEmail = (sessionUser?.email ?? '').trim().toLowerCase();

  try {
    const entriesQ = isAdmin
      ? collection(db, entriesPath)
      : query(collection(db, entriesPath), where('assignedEmail', '==', userEmail));
    const tinsQ = isAdmin
      ? collection(db, tinsPath)
      : query(collection(db, tinsPath), where('assignedEmail', '==', userEmail));

    const [dirSnap, entriesSnap, tinsSnap] = await Promise.all([
      getDoc(doc(db, 'clientDirectories', cleanId)),
      getDocs(entriesQ),
      getDocs(tinsQ),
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
      accountTitles:
        Array.isArray(dirData.accountTitles) && dirData.accountTitles.length > 0
          ? dirData.accountTitles.map((s: unknown) => String(s))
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
    assignedEmail: string;
    isAdmin: boolean;
  },
  onUpdate: (bundle: CloudWorkspaceBundle) => void
): Unsubscribe {
  const cleanId = sanitizeDocId(params.clientId);
  const dirPath = `clientDirectories/${cleanId}`;
  const entriesPath = `clientDirectories/${cleanId}/ledgerEntries`;
  const tinsPath = `clientDirectories/${cleanId}/tinDirectory`;

  let dirReady = false;
  let entriesReady = false;
  let tinsReady = false;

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
      accountTitles:
        Array.isArray(dirData.accountTitles) && dirData.accountTitles.length > 0
          ? dirData.accountTitles.map((s: unknown) => String(s))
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

  const unsubDir = onSnapshot(
    doc(db, 'clientDirectories', cleanId),
    (snap) => {
      dirData = snap.exists() ? snap.data() : {};
      dirReady = true;
      emitIfReady();
    },
    (err) => handleFirestoreError(err, OperationType.GET, dirPath)
  );

  const entriesQ = params.isAdmin
    ? collection(db, entriesPath)
    : query(
        collection(db, entriesPath),
        where('assignedEmail', '==', params.assignedEmail.toLowerCase())
      );

  const unsubEntries = onSnapshot(
    entriesQ,
    (snap) => {
      allEntries = snap.docs
        .map((d) => mapLedgerDoc(d.id, d.data()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      entriesReady = true;
      emitIfReady();
    },
    (err) => handleFirestoreError(err, OperationType.LIST, entriesPath)
  );

  const tinsQ = params.isAdmin
    ? collection(db, tinsPath)
    : query(
        collection(db, tinsPath),
        where('assignedEmail', '==', params.assignedEmail.toLowerCase())
      );

  const unsubTins = onSnapshot(
    tinsQ,
    (snap) => {
      tins = snap.docs.map((d) => mapTinDoc(d.id, d.data()));
      tinsReady = true;
      emitIfReady();
    },
    (err) => handleFirestoreError(err, OperationType.LIST, tinsPath)
  );

  return () => {
    unsubDir();
    unsubEntries();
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
  const cleanId = sanitizeDocId(clientId);
  const path = `clientDirectories/${cleanId}`;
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
    await updateDoc(doc(db, 'clientDirectories', cleanId), payload);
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
  const cleanClientId = sanitizeDocId(params.clientId);
  const entriesPath = `clientDirectories/${cleanClientId}/ledgerEntries`;
  const normalizedRows: LedgerRow[] = [];

  // Normalize IDs so every ID matches ^[a-zA-Z0-9_-]+$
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

  // Resolve parent directory assignedEmail if not already known
  let resolvedEmail = params.assignedEmail.trim().toLowerCase();
  if (!resolvedEmail) {
    try {
      const parentSnap = await getDoc(doc(db, 'clientDirectories', cleanClientId));
      if (parentSnap.exists()) {
        resolvedEmail = String(parentSnap.data().assignedEmail ?? '').toLowerCase();
      }
    } catch {
      resolvedEmail = '';
    }
  }

  // Upsert rows cleanly (create vs update depending on existence)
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
    // Bulk CSV import: write in batches of 400
    for (let i = 0; i < normalizedRows.length; i += 400) {
      const chunk = normalizedRows.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const r of chunk) {
        const ref = doc(db, entriesPath, r.id);
        batch.set(
          ref,
          buildLedgerEntryCreatePayload(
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

  // Also sync any valid TINs into the client's cloud tinDirectory
  const seenDigits = new Set<string>();
  const tinPath = `clientDirectories/${cleanClientId}/tinDirectory`;
  for (const r of normalizedRows) {
    const digits = normalizeTinDigits(r.tin);
    if (!digits || digits.length < 9 || seenDigits.has(digits) || !r.payor.trim()) continue;
    seenDigits.add(digits);
    const tinId = sanitizeDocId(digits, 'tin');
    const tinRef = doc(db, tinPath, tinId);
    try {
      const snap = await getDoc(tinRef);
      const fields = {
        tin: clampStr(r.tin, 32),
        digits: clampStr(digits, 24),
        payor: clampStr(r.payor, 250),
        branchTradeName: clampStr(r.branchTradeName ?? '', 200),
        address: clampStr(r.address ?? '', 300),
        address2: clampStr(r.address2 ?? '', 300),
        defaultPrivateOrGovt: r.privateOrGovt === 'GOVT' ? 'GOVT' : 'PRIVATE',
        defaultCategory: r.category || 'GOODS',
        defaultTaxStatus: (r.grossOfVat ?? 0) > 0 ? 'VATABLE' : 'NON_VAT',
        defaultPayeeClassification: r.payeeClassification || 'CORP',
        defaultAccountTitle: clampStr(r.accountTitle ?? '', 150),
        defaultWithholdingAgent: r.withholdingAgent === 'NO' ? 'NO' : 'YES',
        updatedAt: serverTimestamp(),
      };
      if (snap.exists()) {
        await updateDoc(tinRef, fields);
      } else {
        await setDoc(tinRef, {
          clientDirectoryId: cleanClientId,
          assignedEmail: clampStr(resolvedEmail, 160),
          ...fields,
          createdBy: params.actorUid,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${tinPath}/${tinId}`);
    }
  }

  return normalizedRows;
}

export async function deleteLedgerRowCloud(clientId: string, rowId: string): Promise<void> {
  const cleanClientId = sanitizeDocId(clientId);
  const cleanRowId = sanitizeDocId(rowId);
  const path = `clientDirectories/${cleanClientId}/ledgerEntries/${cleanRowId}`;
  try {
    await deleteDoc(doc(db, 'clientDirectories', cleanClientId, 'ledgerEntries', cleanRowId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function clearLedgerRowsPeriodCloud(clientId: string, idsToDelete: string[]): Promise<void> {
  if (idsToDelete.length === 0) return;
  const cleanClientId = sanitizeDocId(clientId);
  const path = `clientDirectories/${cleanClientId}/ledgerEntries`;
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
  const cleanClientId = sanitizeDocId(clientId);
  const cleanRowId = sanitizeDocId(rowId);
  const path = `clientDirectories/${cleanClientId}/ledgerEntries/${cleanRowId}`;
  try {
    await updateDoc(doc(db, 'clientDirectories', cleanClientId, 'ledgerEntries', cleanRowId), {
      auditStatus,
      auditNote: clampStr(auditNote, 500),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ----------------------------------------------------------------------------
// Vault Files Metadata (Cloud Sync)
// ----------------------------------------------------------------------------

export async function listVaultFilesCloud(
  sessionUser: UserProfile,
  clientDirectoryId?: string
): Promise<VaultXlsxFile[]> {
  if (clientDirectoryId) {
    const cleanId = sanitizeDocId(clientDirectoryId);
    const path = `clientDirectories/${cleanId}/vaultFiles`;
    try {
      const q =
        sessionUser.role === 'admin'
          ? query(collection(db, path), orderBy('createdAt', 'desc'))
          : query(
              collection(db, path),
              where('assignedEmail', '==', sessionUser.email.toLowerCase())
            );
      const snap = await getDocs(q);
      return snap.docs.map((d) => mapVaultDoc(d.id, d.data()));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }

  const dirs = await listClientDirectoriesCloud(sessionUser);
  const perDir = await Promise.all(
    dirs.map((d) => listVaultFilesCloud(sessionUser, d.id))
  );
  return perDir.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function subscribeVaultFilesCloud(
  sessionUser: UserProfile,
  directories: ClientDirectory[],
  onUpdate: (files: VaultXlsxFile[]) => void
): Unsubscribe {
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
    const path = `clientDirectories/${cleanId}/vaultFiles`;
    const q =
      sessionUser.role === 'admin'
        ? query(collection(db, path), orderBy('createdAt', 'desc'))
        : query(
            collection(db, path),
            where('assignedEmail', '==', sessionUser.email.toLowerCase())
          );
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
        handleFirestoreError(err, OperationType.LIST, path);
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
  const cleanClientId = sanitizeDocId(params.clientId);
  const cleanFileId = sanitizeDocId(params.fileId, 'vault');
  const chunksPath = `clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}/chunks`;
  const contentType = clampStr(
    params.fileOrBlob.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    128
  );
  const buffer = await params.fileOrBlob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return;

  const totalChunks = Math.ceil(bytes.length / RAW_CHUNK_BYTES);
  if (totalChunks > MAX_CLOUD_CHUNKS) {
    throw new Error('File exceeds the 70 MB direct Firestore sync limit.');
  }

  let resolvedEmail = clampStr(params.assignedEmail.toLowerCase(), 160);
  if (!resolvedEmail) {
    try {
      const parentSnap = await getDoc(doc(db, 'clientDirectories', cleanClientId));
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

  // Delete any stale trailing chunks if an updated file is smaller
  try {
    const existingSnap = await getDocs(collection(db, chunksPath));
    const stale = existingSnap.docs.filter((d) => Number(d.data().chunkIndex ?? -1) >= totalChunks);
    if (stale.length > 0) {
      const batch = writeBatch(db);
      stale.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch {
    // Non-fatal if cleanup skipped
  }

  params.onProgress?.(100, bytes.length);
}

export async function downloadVaultFileBlobCloud(
  clientId: string,
  fileId: string,
  sessionUser: UserProfile
): Promise<Blob | null> {
  const cleanClientId = sanitizeDocId(clientId);
  const cleanFileId = sanitizeDocId(fileId);
  const chunksPath = `clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}/chunks`;

  try {
    const q =
      sessionUser.role === 'admin'
        ? collection(db, chunksPath)
        : query(
            collection(db, chunksPath),
            where('assignedEmail', '==', sessionUser.email.toLowerCase()),
            where('clientDirectoryId', '==', cleanClientId),
            where('fileId', '==', cleanFileId)
          );
    const snap = await getDocs(q);
    if (snap.empty) return null;

    const sortedDocs = snap.docs
      .map((d) => d.data())
      .sort((a, b) => Number(a.chunkIndex ?? 0) - Number(b.chunkIndex ?? 0));

    const expectedTotal = Number(sortedDocs[0]?.totalChunks ?? sortedDocs.length);
    if (sortedDocs.length < expectedTotal) {
      return null;
    }

    const parts = sortedDocs.slice(0, expectedTotal).map((d) => base64ToUint8(String(d.dataBase64 ?? '')));
    const totalBytes = parts.reduce((sum, p) => sum + p.length, 0);
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }

    const contentType = String(
      sortedDocs[0]?.contentType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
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
  const cleanClientId = sanitizeDocId(params.clientId);
  const cleanFileId = sanitizeDocId(params.fileId, 'vault');
  const path = `clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}`;
  const ref = doc(db, 'clientDirectories', cleanClientId, 'vaultFiles', cleanFileId);

  let resolvedEmail = clampStr(params.assignedEmail.toLowerCase(), 160);
  if (!resolvedEmail) {
    try {
      const parentSnap = await getDoc(doc(db, 'clientDirectories', cleanClientId));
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
    storagePath: clampStr((params.data.storagePath || '').replace(/\.\./g, '').replace(/^\/+/, ''), 512) || `${cleanClientId}/workbook.xlsx`,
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
  const cleanClientId = sanitizeDocId(clientId);
  const cleanFileId = sanitizeDocId(fileId);
  const chunksPath = `clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}/chunks`;
  const path = `clientDirectories/${cleanClientId}/vaultFiles/${cleanFileId}`;
  try {
    const chunksSnap = await getDocs(collection(db, chunksPath));
    for (let i = 0; i < chunksSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      chunksSnap.docs.slice(i, i + 400).forEach((cd) => batch.delete(cd.ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, chunksPath);
  }
  try {
    await deleteDoc(doc(db, 'clientDirectories', cleanClientId, 'vaultFiles', cleanFileId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
