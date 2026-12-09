export type UserRole = 'admin' | 'staff' | 'client';

export type TaxClassification = 'VAT' | 'NON_VAT';

export type VaultEntryScope = 'GENERAL' | 'SALES' | 'PURCHASES' | 'EXPENSE' | 'SLP';

export interface ClientWorkspacePrefs {
  monthCover?: string;
  yearCover?: string;
  customYears?: string[];
  accountTitles?: string[];
  autoCalcEnabled?: boolean;
}

export interface ClientDirectory {
  id: string;
  slug: string;
  companyName: string;
  tradeName: string;
  tin: string;
  rdoCode: string;
  address?: string;
  taxClassification: TaxClassification;
  storageQuotaBytes: number;
  assignedEmail?: string;
  workspacePrefs?: ClientWorkspacePrefs;
  createdAt: string;
  updatedAt: string;
}

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  clientDirectoryId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StaffDirectoryAccount {
  id: string;
  staffAccountId: string;
  username: string;
  fullName: string;
  staffSpaceId: string;
  status: 'active' | 'revoked';
  createdAt: string;
  updatedAt: string;
}

export interface VaultXlsxFile {
  id: string;
  clientDirectoryId: string;
  fileName: string;
  storagePath: string;
  bucketName: string;
  sizeBytes: number;
  taxYear: string;
  taxPeriod: string;
  entryScope: VaultEntryScope;
  sheetName?: string;
  previewHeaders: string[];
  previewRows: string[][];
  uploadedBy: string;
  uploadedByEmail: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface XlsxPreviewData {
  sheetName: string;
  sheetNames: string[];
  headers: string[];
  rows: string[][];
  totalEstimatedRows: number;
}
