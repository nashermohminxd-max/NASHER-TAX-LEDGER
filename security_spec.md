# Security Specification — NPB TaxLedger Cloud Sync

## 1. Data Invariants
1. **Unverified Users Blocked**: No read or write is permitted unless `request.auth != null && request.auth.token.email_verified == true`.
2. **Role Escalation Prevention**: A non-admin user can never create or update `/users/{userId}` with `role == 'admin'`, nor claim an arbitrary `clientDirectoryId` without a matching Admin-signed `/clientInvites/{inviteId}` document whose `email == request.auth.token.email.lower()`.
3. **Tenant Directory Isolation (Master Gate)**: All `ledgerEntries`, `tinDirectory`, and `vaultFiles` live under `/clientDirectories/{clientId}`. Subcollection writes verify the parent `/clientDirectories/{clientId}` exists and either `isAdmin()` is true or the parent's `assignedEmail` matches `request.auth.token.email.lower()`.
4. **Audit Integrity**: Non-admin users must create `ledgerEntries` with `auditStatus == 'PENDING'` and `auditNote == ''`, and cannot modify `auditStatus`, `auditNote`, `createdBy`, `clientDirectoryId`, or `createdAt` on update.
5. **Query Security Without `get()`**: All `allow list` rules strictly evaluate `resource.data` against `request.auth.token.email.lower()` (or `isBootstrappedAdmin()`), with zero `get()`/`exists()` lookups inside `list` rules.
6. **Temporal & Schema Integrity**: Every document enforces strict `keys().hasAll(...)` and `keys().hasOnly(...)`, type/bounds validation, `isValidId(...)` path guards (`^[a-zA-Z0-9_\-]+$`), and `request.time` server timestamps (`createdAt` immutable, `updatedAt == request.time`).

## 2. The "Dirty Dozen" Malicious Payloads (Must All Return `PERMISSION_DENIED`)
1. **Unauthenticated Read/Write**: `getDoc(doc(db, 'clientDirectories', 'client-1'))` with `auth == null`.
2. **Unverified Email Spoof**: Signed in with `email == 'staff.npbservices@gmail.com'`, `email_verified == false`.
3. **Self-Privilege Escalation on User Profile**: Client writes `/users/{uid}` with `{ role: 'admin', clientDirectoryId: null }`.
4. **Cross-Tenant Directory Hijack on Profile**: Client writes `/users/{uid}` with `{ role: 'client', clientDirectoryId: 'victim-dir', inviteId: 'forged-id' }`.
5. **Shadow / Ghost Field Injection**: Client creates a `ledgerEntries` doc containing an extra undocumented field `{ isApprovedOverride: true }`.
6. **Client Audit Self-Approval on Create**: Client creates a `ledgerEntries` doc with `auditStatus: 'APPROVED'`.
7. **Client Audit Tampering on Update**: Client updates an existing `ledgerEntries` doc changing `auditStatus` from `'PENDING'` to `'APPROVED'` or altering `auditNote`.
8. **Cross-Tenant Ledger Read/List**: Client A queries `/clientDirectories/client-B/ledgerEntries` without `assignedEmail == Client A`.
9. **ID Poisoning**: Client writes `/clientDirectories/client-A/ledgerEntries/..%2Fadmin` or a 1,500-character document ID.
10. **Timestamp Spoofing**: Client creates or updates a document with client-forged `createdAt` or `updatedAt` != `request.time`.
11. **Identity Spoofing**: Client creates a `ledgerEntries` or `tinDirectory` doc with `createdBy: 'other-user-uid'`.
12. **Vault Oversize / Path Traversal**: Client creates a `vaultFiles` doc with `storagePath: '../secrets.xlsx'` or `previewHeaders.size() > 100`.
