import { emitBrowserSync } from '@/lib/browserSync';
import { hashPassword, randomHex, sha256Hex, verifyPassword } from '@/lib/crypto';
import { TERMS_VERSION } from '@/lib/validation';
import type {
  BusinessRegistrationInput,
  PasswordResetRequest,
  RegistrationRequest,
  UserProfile,
} from '@/types/portal';
import { safeLoadJson, safeSaveJson } from '@/utils/clientStorage';
import { formatTin } from '@/utils/taxEngine';

const LOCAL_REG_KEY = 'npb_local_registration_requests_v1';
const LOCAL_RESET_KEY = 'npb_local_password_reset_requests_v1';
const LOCAL_USERS_KEY = 'nasher_portal_users_v1';
const ADMIN_BLOCKED_USERNAMES = new Set(['staff.npbservices', 'staff.npbservices@gmail.com']);

interface StoredLocalResetRequest extends PasswordResetRequest {
  passwordHash: string;
  passwordSalt: string;
}

interface StoredLocalRegistration extends RegistrationRequest {
  passwordHash: string;
  passwordSalt: string;
}

interface StoredLocalPortalUser {
  id: string;
  email: string;
  fullName: string;
  role: 'admin' | 'staff' | 'client';
  status?: 'active' | 'revoked';
  clientDirectoryId: string | null;
  passwordHash: string;
  passwordSalt: string;
  createdAt: string;
  updatedAt: string;
}

function loadAll(): StoredLocalRegistration[] {
  return safeLoadJson<StoredLocalRegistration[]>(LOCAL_REG_KEY, []);
}

function saveAll(items: StoredLocalRegistration[]): void {
  safeSaveJson(LOCAL_REG_KEY, items);
  emitBrowserSync('ALL');
}

function stripSecrets(item: StoredLocalRegistration): RegistrationRequest {
  return {
    id: item.id,
    accountId: item.accountId,
    username: item.username,
    companyName: item.companyName,
    tradeName: item.tradeName,
    tin: item.tin,
    rdoCode: item.rdoCode,
    taxClassification: item.taxClassification,
    contactInfo: item.contactInfo,
    status: item.status,
    rejectionReason: item.rejectionReason,
    assignedClientDirectoryId: item.assignedClientDirectoryId,
    acceptedTermsAt: item.acceptedTermsAt,
    acceptedTermsVersion: item.acceptedTermsVersion,
    reviewedBy: item.reviewedBy,
    reviewedAt: item.reviewedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function listLocalRegistrationRequests(): RegistrationRequest[] {
  return loadAll()
    .map(stripSecrets)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function registerBusinessAccountLocal(
  input: BusinessRegistrationInput
): Promise<UserProfile> {
  const cleanEmail = input.email.trim().toLowerCase();
  const list = loadAll();
  if (list.some((r) => r.username === cleanEmail)) {
    throw new Error('A registration request with that email or username already exists.');
  }
  const digest = await sha256Hex(`npb-acct:${cleanEmail}`);
  const accountId = `acct_${digest}`;
  const { hash: passwordHash, salt: passwordSalt } = await hashPassword(input.password);
  const now = new Date().toISOString();
  const formattedTin = input.tin ? formatTin(input.tin) : '';

  const entry: StoredLocalRegistration = {
    id: accountId,
    accountId,
    username: cleanEmail,
    companyName: input.companyName.trim(),
    tradeName: input.tradeName.trim(),
    tin: formattedTin,
    rdoCode: input.rdoCode.trim(),
    taxClassification: input.taxClassification,
    contactInfo: input.contactInfo.trim(),
    status: 'pending',
    rejectionReason: '',
    assignedClientDirectoryId: null,
    acceptedTermsAt: now,
    acceptedTermsVersion: TERMS_VERSION,
    reviewedBy: null,
    reviewedAt: null,
    createdAt: now,
    updatedAt: now,
    passwordHash,
    passwordSalt,
  };

  saveAll([entry, ...list]);

  return {
    id: accountId,
    email: cleanEmail,
    fullName: entry.companyName,
    role: 'client',
    status: 'pending',
    clientDirectoryId: null,
    companyName: entry.companyName,
    tradeName: entry.tradeName,
    tin: entry.tin,
    rdoCode: entry.rdoCode,
    taxClassification: entry.taxClassification,
    contactInfo: entry.contactInfo,
    rejectionReason: '',
    acceptedTermsAt: now,
    acceptedTermsVersion: TERMS_VERSION,
    createdAt: now,
    updatedAt: now,
  };
}

export async function findLocalRegistrationStatus(
  identifier: string,
  password: string
): Promise<UserProfile | null> {
  const cleanEmail = identifier.trim().toLowerCase();
  const found = loadAll().find((r) => r.username === cleanEmail);
  if (!found || found.status === 'approved') return null;
  const ok = await verifyPassword(password, found.passwordHash, found.passwordSalt);
  if (!ok) return null;
  return {
    id: found.accountId,
    email: found.username,
    fullName: found.companyName,
    role: 'client',
    status: found.status === 'rejected' ? 'rejected' : 'pending',
    clientDirectoryId: null,
    companyName: found.companyName,
    tradeName: found.tradeName,
    tin: found.tin,
    rdoCode: found.rdoCode,
    taxClassification: found.taxClassification,
    contactInfo: found.contactInfo,
    rejectionReason: found.rejectionReason,
    acceptedTermsAt: found.acceptedTermsAt,
    acceptedTermsVersion: found.acceptedTermsVersion,
    createdAt: found.createdAt,
    updatedAt: found.updatedAt,
  };
}

export function updateLocalRegistrationDecision(params: {
  accountId: string;
  status: 'approved' | 'rejected';
  assignedClientDirectoryId: string | null;
  rejectionReason: string;
  reviewedBy: string;
}): void {
  const now = new Date().toISOString();
  const updated = loadAll().map((r) =>
    r.accountId === params.accountId
      ? {
          ...r,
          status: params.status,
          assignedClientDirectoryId: params.assignedClientDirectoryId,
          rejectionReason: params.rejectionReason,
          reviewedBy: params.reviewedBy,
          reviewedAt: now,
          updatedAt: now,
        }
      : r
  );
  saveAll(updated);
}

/**
 * Approves a local business registration while keeping the client's registered
 * password as their official login password unless overridePassword is provided.
 */
export async function activateLocalRegistrationUser(params: {
  accountId: string;
  clientDirectoryId: string;
  reviewedBy: string;
  overridePassword?: string;
}): Promise<void> {
  const list = loadAll();
  const found = list.find((r) => r.accountId === params.accountId);
  if (!found) {
    throw new Error('Registration request was not found.');
  }
  const cleanOverride = params.overridePassword?.trim() ?? '';
  if (cleanOverride && cleanOverride.length < 8) {
    throw new Error('Reset password must be at least 8 characters.');
  }
  const creds = cleanOverride
    ? await hashPassword(cleanOverride)
    : { hash: found.passwordHash, salt: found.passwordSalt };
  const now = new Date().toISOString();

  const users = safeLoadJson<StoredLocalPortalUser[]>(LOCAL_USERS_KEY, []);
  const existingIdx = users.findIndex(
    (u) => u.email.trim().toLowerCase() === found.username.trim().toLowerCase()
  );
  const nextUser: StoredLocalPortalUser = {
    id: found.accountId,
    email: found.username,
    fullName: found.companyName,
    role: 'client',
    status: 'active',
    clientDirectoryId: params.clientDirectoryId,
    passwordHash: creds.hash,
    passwordSalt: creds.salt,
    createdAt: existingIdx >= 0 ? users[existingIdx].createdAt : now,
    updatedAt: now,
  };
  if (existingIdx >= 0) {
    users[existingIdx] = nextUser;
  } else {
    users.push(nextUser);
  }
  safeSaveJson(LOCAL_USERS_KEY, users);

  updateLocalRegistrationDecision({
    accountId: params.accountId,
    status: 'approved',
    assignedClientDirectoryId: params.clientDirectoryId,
    rejectionReason: '',
    reviewedBy: params.reviewedBy,
  });
}

export async function resetLocalApprovedUserPassword(params: {
  username: string;
  newPassword: string;
}): Promise<void> {
  if (params.newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters.');
  }
  const cleanUsername = params.username.trim().toLowerCase();
  const users = safeLoadJson<StoredLocalPortalUser[]>(LOCAL_USERS_KEY, []);
  const idx = users.findIndex((u) => u.email.trim().toLowerCase() === cleanUsername);
  if (idx < 0) {
    throw new Error('Approved local user record was not found.');
  }
  const { hash, salt } = await hashPassword(params.newPassword);
  users[idx] = {
    ...users[idx],
    passwordHash: hash,
    passwordSalt: salt,
    updatedAt: new Date().toISOString(),
  };
  safeSaveJson(LOCAL_USERS_KEY, users);
  emitBrowserSync('ALL');
}

function loadResetRequests(): StoredLocalResetRequest[] {
  return safeLoadJson<StoredLocalResetRequest[]>(LOCAL_RESET_KEY, []);
}

function saveResetRequests(items: StoredLocalResetRequest[]): void {
  safeSaveJson(LOCAL_RESET_KEY, items);
  emitBrowserSync('ALL');
}

function stripResetSecrets(item: StoredLocalResetRequest): PasswordResetRequest {
  return {
    id: item.id,
    requestId: item.requestId,
    accountId: item.accountId,
    username: item.username,
    note: item.note,
    status: item.status,
    rejectionReason: item.rejectionReason,
    reviewedBy: item.reviewedBy,
    reviewedAt: item.reviewedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function listLocalPasswordResetRequests(): PasswordResetRequest[] {
  return loadResetRequests()
    .map(stripResetSecrets)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function submitLocalPasswordResetRequest(params: {
  username: string;
  newPassword: string;
  note?: string;
}): Promise<PasswordResetRequest> {
  const cleanUsername = params.username.trim().toLowerCase();
  if (!cleanUsername || cleanUsername.length < 2) {
    throw new Error('Enter your registered username or email.');
  }
  if (ADMIN_BLOCKED_USERNAMES.has(cleanUsername)) {
    throw new Error('Password reset requests for the firm administrator account are not allowed here.');
  }
  const digest = await sha256Hex(`npb-acct:${cleanUsername}`);
  const accountId = `acct_${digest}`;
  const requestId = `rst_${randomHex(32)}`;
  const { hash: passwordHash, salt: passwordSalt } = await hashPassword(params.newPassword);
  const now = new Date().toISOString();

  const entry: StoredLocalResetRequest = {
    id: requestId,
    requestId,
    accountId,
    username: cleanUsername,
    note: (params.note ?? '').trim().slice(0, 300),
    status: 'pending',
    rejectionReason: '',
    reviewedBy: null,
    reviewedAt: null,
    createdAt: now,
    updatedAt: now,
    passwordHash,
    passwordSalt,
  };

  saveResetRequests([entry, ...loadResetRequests()]);
  return stripResetSecrets(entry);
}

export async function approveLocalPasswordResetRequest(params: {
  requestId: string;
  reviewedBy: string;
  overridePassword?: string;
}): Promise<void> {
  const list = loadResetRequests();
  const req = list.find((item) => item.requestId === params.requestId);
  if (!req) {
    throw new Error('Password reset request was not found.');
  }
  const cleanOverride = params.overridePassword?.trim() ?? '';
  if (cleanOverride && cleanOverride.length < 8) {
    throw new Error('New password must be at least 8 characters.');
  }
  const users = safeLoadJson<StoredLocalPortalUser[]>(LOCAL_USERS_KEY, []);
  const idx = users.findIndex((u) => u.email.trim().toLowerCase() === req.username.toLowerCase());
  if (idx < 0) {
    throw new Error(`No local approved account found for "${req.username}".`);
  }
  const creds = cleanOverride
    ? await hashPassword(cleanOverride)
    : { hash: req.passwordHash, salt: req.passwordSalt };
  const now = new Date().toISOString();
  users[idx] = {
    ...users[idx],
    passwordHash: creds.hash,
    passwordSalt: creds.salt,
    updatedAt: now,
  };
  safeSaveJson(LOCAL_USERS_KEY, users);

  const updated = list.map((item) =>
    item.requestId === params.requestId
      ? {
          ...item,
          status: 'approved' as const,
          rejectionReason: '',
          reviewedBy: params.reviewedBy,
          reviewedAt: now,
          updatedAt: now,
        }
      : item
  );
  saveResetRequests(updated);
}

export function rejectLocalPasswordResetRequest(params: {
  requestId: string;
  reason: string;
  reviewedBy: string;
}): void {
  const now = new Date().toISOString();
  const updated = loadResetRequests().map((item) =>
    item.requestId === params.requestId
      ? {
          ...item,
          status: 'rejected' as const,
          rejectionReason: params.reason.trim().slice(0, 400),
          reviewedBy: params.reviewedBy,
          reviewedAt: now,
          updatedAt: now,
        }
      : item
  );
  saveResetRequests(updated);
}

export function deleteLocalRegistrationRequest(accountId: string): void {
  saveAll(loadAll().filter((item) => item.accountId !== accountId));
}

export function deleteLocalPasswordResetRequest(requestId: string): void {
  saveResetRequests(loadResetRequests().filter((item) => item.requestId !== requestId));
}

