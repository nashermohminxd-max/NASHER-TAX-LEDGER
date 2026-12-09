import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  Building2,
  Calendar,
  CheckCircle2,
  Cloud,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FolderPlus,
  HardDrive,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  UserCircle2,
  Users,
  X,
} from 'lucide-react';
import npbLogo from '@/assets/npb-logo.png';
import { ChangePasswordModal } from '@/components/ChangePasswordModal';
import { ClientWorkspaceView } from '@/components/ClientWorkspaceView';
import {
  ExportMonthModal,
  type ExportFormat,
  type ExportLedgerScope,
} from '@/components/ExportMonthModal';
import { SyncStatusBadge } from '@/components/SyncStatusBadge';
import { useAuth } from '@/lib/authContext';
import { subscribeBrowserSync } from '@/lib/browserSync';
import { formatFirestoreErrorMessage } from '@/lib/firebase';
import {
  getPendingLocalPreviewSummary,
  subscribeClientDirectoriesCloud,
  subscribeVaultFilesCloud,
  syncLocalPreviewClientsToCloud,
} from '@/lib/firebaseStore';
import {
  assignClientLoginCredentials,
  createClientDirectoryWithCredentials,
  deleteClientDirectory,
  deleteVaultFileRecord,
  downloadVaultXlsxBlob,
  getClientDirectoryById,
  listClientDirectories,
  listVaultFiles,
  loadClientLedgerBundle,
  subscribeAdminDashboardSupabase,
  updateClientDirectoryDetails,
  uploadCustomXlsxToVault,
} from '@/lib/portalStore';
import type { SyncStatus } from '@/lib/supabase';
import { formatFileSize } from '@/lib/vaultService';
import type { ClientDirectory, TaxClassification, VaultXlsxFile } from '@/types/portal';
import type { LedgerMode, LedgerRow } from '@/types/tax';
import { exportFilingCsv, triggerFileDownload } from '@/utils/csvCodec';
import { collectAvailableYears, formatTin, getRowFilingMonth, getRowFilingYear } from '@/utils/taxEngine';
import {
  buildConsolidatedFilingXlsxBlob,
  buildFilingXlsxBlob,
  copyFilingTableForGoogleSheets,
  downloadXlsxBlob,
} from '@/utils/xlsxExport';

export const AdminDashboardPage: React.FC = () => {
  const { user, signOut, isSupabaseMode, isCloudSyncMode } = useAuth();
  const navigate = useNavigate();
  const { clientId } = useParams<{ clientId?: string }>();

  const [directories, setDirectories] = useState<ClientDirectory[]>([]);
  const [vaultFiles, setVaultFiles] = useState<VaultXlsxFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [taxFilter, setTaxFilter] = useState<'ALL' | TaxClassification>('ALL');

  // Drill-down client state when route is /admin/client/:clientId
  const [drillDownClient, setDrillDownClient] = useState<ClientDirectory | null>(null);
  const [drillDownLoading, setDrillDownLoading] = useState(false);

  // Create Client Directory modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newCompany, setNewCompany] = useState('');
  const [newTradeName, setNewTradeName] = useState('');
  const [newTin, setNewTin] = useState('');
  const [newRdo, setNewRdo] = useState('');
  const [newTaxClass, setNewTaxClass] = useState<TaxClassification>('VAT');
  const [assignLogin, setAssignLogin] = useState(true);
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [creating, setCreating] = useState(false);
  const [mobileSection, setMobileSection] = useState<'DIRECTORIES' | 'VAULT'>('DIRECTORIES');
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);

  // Assign Login modal for existing client
  const [credTarget, setCredTarget] = useState<ClientDirectory | null>(null);
  const [credEmail, setCredEmail] = useState('');
  const [credPassword, setCredPassword] = useState('');
  const [showCredPassword, setShowCredPassword] = useState(false);
  const [savingCred, setSavingCred] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);

  // Edit Client Directory modal state
  const [editTarget, setEditTarget] = useState<ClientDirectory | null>(null);
  const [editCompany, setEditCompany] = useState('');
  const [editTradeName, setEditTradeName] = useState('');
  const [editTin, setEditTin] = useState('');
  const [editRdo, setEditRdo] = useState('');
  const [editTaxClass, setEditTaxClass] = useState<TaxClassification>('VAT');
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<ClientDirectory | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Consolidated Sales & Purchases Month/Quarter Export Modal
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportClientId, setExportClientId] = useState<string>('');
  const [exportInitialMonth, setExportInitialMonth] = useState<string>('ALL');
  const [exportInitialYear, setExportInitialYear] = useState<string>(String(new Date().getFullYear()));
  const [exportSalesRows, setExportSalesRows] = useState<LedgerRow[]>([]);
  const [exportPurchasesRows, setExportPurchasesRows] = useState<LedgerRow[]>([]);
  const [exportLoading, setExportLoading] = useState(false);

  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    isSupabaseMode || isCloudSyncMode ? 'syncing' : 'local'
  );
  const [syncError, setSyncError] = useState<string | undefined>(undefined);

  // Cloud vault upload/download & local-to-cloud migration state
  const [pendingLocal, setPendingLocal] = useState<{
    clientCount: number;
    entryCount: number;
    vaultFileCount: number;
  }>({ clientCount: 0, entryCount: 0, vaultFileCount: 0 });
  const [pushingLocal, setPushingLocal] = useState(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [uploadingClientId, setUploadingClientId] = useState<string | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const uploadTargetClientRef = useRef<ClientDirectory | null>(null);
  const vaultUploadInputRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const loadExportBundleForClient = useCallback(
    async (targetClientId: string, monthOverride?: string, yearOverride?: string) => {
      setExportClientId(targetClientId);
      setExportLoading(true);
      try {
        const bundle = await loadClientLedgerBundle(targetClientId);
        setExportSalesRows(bundle.salesRows);
        setExportPurchasesRows(bundle.expenseRows);
        setExportInitialMonth(monthOverride ?? 'ALL');
        setExportInitialYear(yearOverride ?? bundle.yearCover ?? String(new Date().getFullYear()));
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to load client ledger data.', 'error');
      } finally {
        setExportLoading(false);
      }
    },
    [showToast]
  );

  const openConsolidatedExportModal = useCallback(
    (targetClientId: string, options?: { month?: string; year?: string }) => {
      if (!targetClientId) return;
      if (options?.month) setExportInitialMonth(options.month);
      if (options?.year) setExportInitialYear(options.year);
      setExportModalOpen(true);
      void loadExportBundleForClient(targetClientId, options?.month, options?.year);
    },
    [loadExportBundleForClient]
  );

  const exportTargetClient = useMemo(
    () => directories.find((d) => d.id === exportClientId) ?? directories[0] ?? null,
    [directories, exportClientId]
  );

  const exportAvailableYears = useMemo(
    () => collectAvailableYears([...exportSalesRows, ...exportPurchasesRows]),
    [exportSalesRows, exportPurchasesRows]
  );

  const handleExecuteVaultExport = async (params: {
    format: ExportFormat;
    scope: ExportLedgerScope;
    salesRows: LedgerRow[];
    purchasesRows: LedgerRow[];
    periodLabel: string;
    filenameTag: string;
  }) => {
    const slug = exportTargetClient?.slug ? `${exportTargetClient.slug}_` : '';
    if (params.scope === 'CONSOLIDATED') {
      const blob = buildConsolidatedFilingXlsxBlob(params.salesRows, params.purchasesRows);
      downloadXlsxBlob(
        `${slug}FORMAT_FOR_FILING_SALES_AND_PURCHASES_${params.filenameTag}.xlsx`,
        blob
      );
      showToast(
        `Exported consolidated .xlsx (${params.salesRows.length} Sales, ${params.purchasesRows.length} Purchases · ${params.periodLabel}).`
      );
      return;
    }

    const mode: LedgerMode = params.scope;
    const rows = mode === 'SALES' ? params.salesRows : params.purchasesRows;
    if (params.format === 'CSV') {
      const csv = exportFilingCsv(mode, rows);
      triggerFileDownload(`${slug}FORMAT_FOR_FILING_${mode}_${params.filenameTag}.csv`, csv);
      showToast(`Exported ${rows.length} ${mode} rows (${params.periodLabel}).`);
      return;
    }
    if (params.format === 'XLSX') {
      const blob = buildFilingXlsxBlob(mode, rows);
      downloadXlsxBlob(`${slug}FORMAT_FOR_FILING_${mode}_${params.filenameTag}.xlsx`, blob);
      showToast(`Exported ${rows.length} ${mode} rows (${params.periodLabel}).`);
      return;
    }
    try {
      await copyFilingTableForGoogleSheets(mode, rows);
      showToast(`Copied ${rows.length} rows (${params.periodLabel}) for Google Sheets.`);
    } catch {
      showToast('Clipboard copy failed. Use Export .xlsx instead.', 'error');
    }
  };

  const loadMasterData = useCallback(async () => {
    setLoading(true);
    if (isSupabaseMode || isCloudSyncMode) {
      setSyncStatus('syncing');
      setSyncError(undefined);
    } else {
      setSyncStatus('local');
    }
    try {
      const [dirs, files] = await Promise.all([listClientDirectories(), listVaultFiles()]);
      setDirectories(dirs);
      setVaultFiles(files);
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load admin data.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [isCloudSyncMode, isSupabaseMode, showToast]);

  useEffect(() => {
    if (isCloudSyncMode && user && !clientId) {
      setLoading(true);
      setSyncStatus('syncing');
      const unsub = subscribeClientDirectoriesCloud(
        user,
        (dirs) => {
          setDirectories(dirs);
          setLoading(false);
          setSyncStatus('synced');
          setSyncError(undefined);
        },
        (err) => {
          const msg = formatFirestoreErrorMessage(err);
          setLoading(false);
          setSyncStatus('error');
          setSyncError(msg);
          showToast(msg, 'error');
        }
      );
      return () => unsub();
    }
    void loadMasterData();
    if (isSupabaseMode && !clientId) {
      const refreshSilent = () => {
        setSyncStatus('syncing');
        void Promise.all([listClientDirectories(), listVaultFiles()])
          .then(([dirs, files]) => {
            setDirectories(dirs);
            setVaultFiles(files);
            setSyncStatus('synced');
            setSyncError(undefined);
          })
          .catch((err) => {
            setSyncStatus('error');
            setSyncError(err instanceof Error ? err.message : 'Sync failed.');
          });
      };

      const unsubRealtime = subscribeAdminDashboardSupabase({
        onDataChange: refreshSilent,
        onStatusChange: (status, msg) => {
          setSyncStatus(status);
          setSyncError(msg);
        },
      });
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          refreshSilent();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        unsubRealtime();
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
    if (!isSupabaseMode && !clientId) {
      const refreshSilent = () => {
        void Promise.all([listClientDirectories(), listVaultFiles()])
          .then(([dirs, files]) => {
            setDirectories(dirs);
            setVaultFiles(files);
          })
          .catch(() => undefined);
      };
      const unsubBrowser = subscribeBrowserSync((evt) => {
        if (
          evt.scope === 'DIRECTORIES' ||
          evt.scope === 'VAULT' ||
          evt.scope === 'LEDGER' ||
          evt.scope === 'ALL'
        ) {
          refreshSilent();
        }
      });
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          refreshSilent();
        }
      };
      window.addEventListener('focus', refreshSilent);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        unsubBrowser();
        window.removeEventListener('focus', refreshSilent);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
    return undefined;
  }, [clientId, isCloudSyncMode, isSupabaseMode, loadMasterData, showToast, user]);

  useEffect(() => {
    if (!isCloudSyncMode || !user || clientId) return undefined;
    const unsubVault = subscribeVaultFilesCloud(
      user,
      directories,
      (files) => {
        setVaultFiles(files);
      },
      (err) => {
        const msg = formatFirestoreErrorMessage(err);
        setSyncStatus('error');
        setSyncError(msg);
        showToast(msg, 'error');
      }
    );
    return () => unsubVault();
  }, [clientId, directories, isCloudSyncMode, showToast, user]);

  useEffect(() => {
    if (!isCloudSyncMode || user?.role !== 'admin') {
      setPendingLocal({ clientCount: 0, entryCount: 0, vaultFileCount: 0 });
      return;
    }
    setPendingLocal(getPendingLocalPreviewSummary(directories));
  }, [directories, isCloudSyncMode, user?.role]);

  useEffect(() => {
    if (!clientId) {
      setDrillDownClient(null);
      return;
    }
    const existing = directories.find((d) => d.id === clientId);
    if (existing) {
      setDrillDownClient(existing);
      return;
    }
    setDrillDownLoading(true);
    getClientDirectoryById(clientId)
      .then((found) => setDrillDownClient(found))
      .finally(() => setDrillDownLoading(false));
  }, [clientId, directories]);

  const storageByClient = useMemo(() => {
    const map = new Map<string, { bytes: number; count: number }>();
    vaultFiles.forEach((f) => {
      const cur = map.get(f.clientDirectoryId) ?? { bytes: 0, count: 0 };
      cur.bytes += f.sizeBytes || 0;
      cur.count += 1;
      map.set(f.clientDirectoryId, cur);
    });
    return map;
  }, [vaultFiles]);

  const totalStorageBytes = useMemo(
    () => vaultFiles.reduce((sum, f) => sum + (f.sizeBytes || 0), 0),
    [vaultFiles]
  );

  const filteredDirectories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return directories.filter((d) => {
      if (taxFilter !== 'ALL' && d.taxClassification !== taxFilter) return false;
      if (q) {
        const hay = `${d.companyName} ${d.tradeName} ${d.tin} ${d.rdoCode} ${d.assignedEmail ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [directories, searchQuery, taxFilter]);

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompany.trim()) return;
    setCreating(true);
    try {
      const { directory, credentialNotice } = await createClientDirectoryWithCredentials({
        companyName: newCompany,
        tradeName: newTradeName,
        tin: newTin,
        rdoCode: newRdo,
        taxClassification: newTaxClass,
        assignLogin,
        email: newEmail,
        password: newPassword,
      });
      setDirectories((prev) =>
        prev.some((d) => d.id === directory.id) ? prev : [directory, ...prev]
      );
      setShowCreateModal(false);
      setNewCompany('');
      setNewTradeName('');
      setNewTin('');
      setNewRdo('');
      setNewEmail('');
      setNewPassword('');
      setShowNewPassword(false);
      showToast(credentialNotice || `Created ${directory.companyName} directory.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create client.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleAssignCredsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credTarget) return;
    setSavingCred(true);
    try {
      const notice = await assignClientLoginCredentials({
        clientDirectoryId: credTarget.id,
        companyName: credTarget.companyName,
        email: credEmail,
        password: credPassword || undefined,
      });
      setDirectories((prev) =>
        prev.map((d) =>
          d.id === credTarget.id ? { ...d, assignedEmail: credEmail.trim().toLowerCase() } : d
        )
      );
      setCredTarget(null);
      showToast(notice || `Updated login credentials for ${credTarget.companyName}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to assign credentials.', 'error');
    } finally {
      setSavingCred(false);
    }
  };

  const openEditClientModal = (dir: ClientDirectory) => {
    setEditTarget(dir);
    setEditCompany(dir.companyName);
    setEditTradeName(dir.tradeName ?? '');
    setEditTin(dir.tin ?? '');
    setEditRdo(dir.rdoCode ?? '');
    setEditTaxClass(dir.taxClassification);
  };

  const handleUpdateClientSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || !editCompany.trim()) return;
    setSavingEdit(true);
    try {
      const updated = await updateClientDirectoryDetails({
        clientDirectoryId: editTarget.id,
        companyName: editCompany,
        tradeName: editTradeName,
        tin: editTin,
        rdoCode: editRdo,
        taxClassification: editTaxClass,
      });
      setDirectories((prev) =>
        prev.map((d) =>
          d.id === updated.id
            ? { ...updated, assignedEmail: updated.assignedEmail ?? d.assignedEmail }
            : d
        )
      );
      setEditTarget(null);
      showToast(`Updated ${updated.companyName} directory details.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update client directory.', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteDirectory = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteClientDirectory(deleteTarget.id);
      setDirectories((prev) => prev.filter((d) => d.id !== deleteTarget.id));
      setVaultFiles((prev) => prev.filter((f) => f.clientDirectoryId !== deleteTarget.id));
      showToast(`Deleted directory ${deleteTarget.companyName}.`);
      setDeleteTarget(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete directory.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handlePushLocalToCloud = async () => {
    if (!user) return;
    setPushingLocal(true);
    setSyncStatus('syncing');
    try {
      const pushed = await syncLocalPreviewClientsToCloud(user.id, directories);
      setPendingLocal({ clientCount: 0, entryCount: 0, vaultFileCount: 0 });
      setSyncStatus('synced');
      showToast(
        pushed > 0
          ? `Synced ${pushed} local client director${pushed === 1 ? 'y' : 'ies'} & .xlsx files to Cloud Sync.`
          : 'All local device data is already synced to Cloud.'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to push local data to Cloud Sync.';
      setSyncStatus('error');
      setSyncError(msg);
      showToast(msg, 'error');
    } finally {
      setPushingLocal(false);
    }
  };

  const handleDownloadVaultFile = async (vf: VaultXlsxFile) => {
    setDownloadingFileId(vf.id);
    try {
      const blob = await downloadVaultXlsxBlob(vf);
      if (blob) {
        downloadXlsxBlob(vf.fileName, blob);
        showToast(`Downloaded ${vf.fileName}`);
        return;
      }
      if (vf.storagePath.includes('/auto_')) {
        const bundle = await loadClientLedgerBundle(vf.clientDirectoryId);
        const [monthPart, yearPart] = vf.taxPeriod.split('-');
        const sales = bundle.salesRows.filter((r) => {
          const m = getRowFilingMonth(r) || bundle.monthCover;
          const y = getRowFilingYear(r) || bundle.yearCover;
          return !yearPart ? y === vf.taxYear : m === monthPart && y === yearPart;
        });
        const purchases = bundle.expenseRows.filter((r) => {
          const m = getRowFilingMonth(r) || bundle.monthCover;
          const y = getRowFilingYear(r) || bundle.yearCover;
          return !yearPart ? y === vf.taxYear : m === monthPart && y === yearPart;
        });
        const rebuilt = buildConsolidatedFilingXlsxBlob(sales, purchases);
        downloadXlsxBlob(vf.fileName, rebuilt);
        showToast(`Downloaded ${vf.fileName}`);
        return;
      }
      showToast('This file has not finished syncing binary chunks from its original device yet.', 'error');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to download workbook.', 'error');
    } finally {
      setDownloadingFileId(null);
    }
  };

  const handleTriggerVaultUpload = (dir: ClientDirectory) => {
    uploadTargetClientRef.current = dir;
    vaultUploadInputRef.current?.click();
  };

  const handleVaultFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetDir = uploadTargetClientRef.current;
    e.target.value = '';
    if (!file || !targetDir) return;
    setUploadingClientId(targetDir.id);
    setSyncStatus(isCloudSyncMode || isSupabaseMode ? 'syncing' : 'local');
    try {
      const yearStr = String(Math.max(2026, new Date().getFullYear()));
      const saved = await uploadCustomXlsxToVault({
        client: targetDir,
        file,
        taxYear: yearStr,
        taxPeriod: yearStr,
        entryScope: 'SLP',
        notes: 'Uploaded to Global .XLSX Vault',
      });
      setVaultFiles((prev) => [saved, ...prev.filter((f) => f.id !== saved.id)]);
      if (isCloudSyncMode || isSupabaseMode) setSyncStatus('synced');
      showToast(`Uploaded & synced ${saved.fileName} to Cloud Vault.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to upload .xlsx file.';
      if (isCloudSyncMode || isSupabaseMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    } finally {
      setUploadingClientId(null);
    }
  };

  const handleDeleteVaultFile = async (vf: VaultXlsxFile) => {
    setDeletingFileId(vf.id);
    try {
      await deleteVaultFileRecord(vf);
      setVaultFiles((prev) => prev.filter((f) => f.id !== vf.id));
      showToast(`Removed ${vf.fileName} from vault.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove file.', 'error');
    } finally {
      setDeletingFileId(null);
    }
  };

  // Drill-down Admin Inspection View
  if (clientId) {
    if (drillDownLoading) {
      return (
        <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] flex items-center justify-center p-4">
          <div className="flex items-center gap-2.5 rounded-2xl border border-white/90 bg-white/80 px-5 py-3.5 text-sm font-medium text-slate-700 shadow-sm backdrop-blur-xl">
            <Loader2 className="h-4 w-4 animate-spin text-[#0B4DA2]" />
            Opening client directory...
          </div>
        </div>
      );
    }
    if (!drillDownClient) {
      return (
        <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] flex flex-col items-center justify-center p-6 text-center">
          <div className="max-w-sm rounded-2xl border border-white/90 bg-white/85 p-8 shadow-sm backdrop-blur-xl">
            <Building2 className="mx-auto h-10 w-10 text-[#0B4DA2]/40" />
            <h2 className="mt-3 font-display text-lg font-bold text-slate-900">
              Client Directory Not Found
            </h2>
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="mt-4 rounded-xl bg-[#18181B] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              Return to Admin Dashboard
            </button>
          </div>
        </div>
      );
    }
    return (
      <ClientWorkspaceView
        client={drillDownClient}
        isAdminMode
        onBackToAdmin={() => {
          void loadMasterData();
          navigate('/admin');
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop Frosted Admin Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 bg-white/75 backdrop-blur-2xl text-slate-800 border-r border-white/90 flex-col">
        <div className="px-5 py-4 border-b border-slate-200/70">
          <div className="flex items-center gap-3">
            <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200/80 bg-white shadow-2xs">
              <img
                src={npbLogo}
                alt="NPB CPA"
                className="absolute left-1/2 top-1/2 h-auto w-[113%] max-w-none -translate-x-[51.7%] -translate-y-[53%]"
              />
            </div>
            <div className="min-w-0 flex-1 text-left">
              <span className="block font-display text-sm font-extrabold tracking-tight leading-snug text-slate-900 truncate">
                NPB LEDGER
              </span>
              <span className="block text-[11px] font-medium leading-normal text-[#0B4DA2]">
                Admin Console
              </span>
            </div>
          </div>
        </div>

        <nav className="flex flex-col gap-1 p-3 flex-1">
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[#E7F0FC] px-3 py-2.5 text-xs font-semibold text-[#0B4DA2] whitespace-nowrap">
            <span className="inline-flex items-center gap-2.5">
              <Users className="h-4 w-4 shrink-0" />
              <span>Client Directories</span>
            </span>
            <span className="rounded-md bg-white px-1.5 py-0.5 tabular-nums-mono text-[10px] font-bold text-[#0B4DA2]">
              {directories.length}
            </span>
          </div>
        </nav>

        <div className="border-t border-slate-200/70 p-4 space-y-2.5">
          <div className="min-w-0 text-[11px] leading-normal text-slate-500">
            <div className="font-semibold text-slate-800 truncate leading-normal" title={user?.email}>
              {user?.email}
            </div>
            <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-medium leading-normal text-[#0B4DA2]">
              {isCloudSyncMode || isSupabaseMode ? (
                <>
                  <Cloud className="h-3 w-3 shrink-0" />
                  <span>{isSupabaseMode ? 'Supabase Sync Active' : 'Cloud Sync Active'}</span>
                </>
              ) : (
                'Browser Sync Active'
              )}
            </div>
          </div>
          {user && (
            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/80 px-3 text-xs font-medium leading-normal text-slate-700 hover:bg-white hover:text-[#0B4DA2] transition-colors cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">Change Password</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void signOut()}
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/80 px-3 text-xs font-medium leading-normal text-slate-700 hover:bg-white hover:text-slate-900 transition-colors cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0" />
            <span className="whitespace-nowrap">Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 border-b border-white/90 bg-white/80 backdrop-blur-2xl px-4 py-3 sm:px-6 sm:py-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200/80 bg-white shadow-2xs lg:hidden">
                <img
                  src={npbLogo}
                  alt="NPB CPA"
                  className="absolute left-1/2 top-1/2 h-auto w-[113%] max-w-none -translate-x-[51.7%] -translate-y-[53%]"
                />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-sm sm:text-base font-bold leading-snug text-slate-900 truncate">
                  Master Client Directory
                </h1>
                <p className="hidden sm:block text-xs leading-normal text-slate-500 truncate">
                  Manage isolated taxpayer directories, client credentials, and workbook vaults.
                </p>
                <p className="sm:hidden text-[11px] font-medium leading-normal text-[#0B4DA2] truncate">
                  {isCloudSyncMode || isSupabaseMode ? 'NPB Admin · Cloud Sync' : 'NPB Admin Console'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <SyncStatusBadge
                status={syncStatus}
                errorMessage={syncError}
                onRetry={isSupabaseMode || isCloudSyncMode ? () => void loadMasterData() : undefined}
              />
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-[#18181B] px-3 sm:px-4 text-xs font-semibold leading-normal text-white shadow-2xs hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderPlus className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">New Client</span>
                <span className="hidden sm:inline">New Client Directory</span>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 pb-24 sm:p-6 lg:pb-6 space-y-4 sm:space-y-5 max-w-[1440px] w-full mx-auto min-w-0">
          {!isCloudSyncMode && !isSupabaseMode && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200/90 bg-amber-50/90 backdrop-blur-md px-4 py-2.5 text-xs leading-normal text-amber-900">
              <div className="flex items-start sm:items-center gap-2 font-medium min-w-0">
                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
                <span className="break-words">
                  <strong>Local Device Mode:</strong> Clients, ledgers, and .xlsx files saved here
                  stay only on this browser and will <strong>not</strong> sync to your phone. Sign
                  out and sign in with your Central Cloud Sync credentials for live cross-device
                  sync.
                </span>
              </div>
              <button
                type="button"
                onClick={() => void signOut()}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" />
                <span>Switch to Cloud Sync</span>
              </button>
            </div>
          )}

          {isCloudSyncMode && pendingLocal.clientCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#BBD6F2] bg-[#EBF3FC]/90 backdrop-blur-md px-4 py-3 text-xs leading-normal text-slate-800">
              <div className="flex items-start sm:items-center gap-2 font-medium min-w-0">
                <Cloud className="h-4 w-4 text-[#0B4DA2] shrink-0 mt-0.5 sm:mt-0" />
                <span className="break-words">
                  <strong>Unsynced Local Data Found:</strong> {pendingLocal.clientCount} client
                  {pendingLocal.clientCount === 1 ? '' : 's'}, {pendingLocal.entryCount} ledger{' '}
                  {pendingLocal.entryCount === 1 ? 'entry' : 'entries'}, and{' '}
                  {pendingLocal.vaultFileCount} .xlsx file
                  {pendingLocal.vaultFileCount === 1 ? '' : 's'} saved locally on this browser can
                  be pushed to Cloud Sync now.
                </span>
              </div>
              <button
                type="button"
                disabled={pushingLocal}
                onClick={() => void handlePushLocalToCloud()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[#0B4DA2] px-3.5 text-xs font-semibold text-white hover:bg-[#093D82] disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${pushingLocal ? 'animate-spin' : ''}`} />
                <span>{pushingLocal ? 'Syncing to Cloud...' : 'Sync Local Data to Cloud'}</span>
              </button>
            </div>
          )}

          {/* Minimalist KPI Cards */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 sm:gap-3.5">
            <div className="flex flex-col justify-between rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
              <div className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-slate-500">
                Registered Clients
              </div>
              <div className="mt-1.5 tabular-nums-mono text-xl sm:text-2xl font-bold leading-tight text-slate-900">
                {directories.length}
              </div>
              <div className="mt-1.5 text-[11px] leading-snug text-slate-500">
                {directories.filter((d) => d.assignedEmail).length} with active login
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
              <div className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-slate-500">
                Tax Classification
              </div>
              <div className="mt-1.5 tabular-nums-mono text-lg sm:text-2xl font-bold leading-tight text-slate-900">
                {directories.filter((d) => d.taxClassification === 'VAT').length} VAT /{' '}
                {directories.filter((d) => d.taxClassification === 'NON_VAT').length} Non-VAT
              </div>
              <div className="mt-1.5 text-[11px] leading-snug text-slate-500">
                BIR 12% VAT &amp; Percentage Tax
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
              <div className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-slate-500">
                Vault Workbooks
              </div>
              <div className="mt-1.5 tabular-nums-mono text-xl sm:text-2xl font-bold leading-tight text-slate-900">
                {vaultFiles.length}
              </div>
              <div className="mt-1.5 text-[11px] leading-snug text-slate-500">
                Consolidated .xlsx stored
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-2xl border border-[#BBD6F2] bg-[#EBF3FC]/85 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.12)]">
              <div className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-[#0B4DA2]">
                Vault Storage
              </div>
              <div className="mt-1.5 tabular-nums-mono text-xl sm:text-2xl font-bold leading-tight text-[#0B4DA2]">
                {formatFileSize(totalStorageBytes)}
              </div>
              <div className="mt-1.5 text-[11px] leading-snug text-slate-600">
                Bucket: ledger-vault
              </div>
            </div>
          </div>

          {/* Client Directories Section */}
          <div
            className={`${
              mobileSection === 'DIRECTORIES' ? 'block' : 'hidden lg:block'
            } overflow-hidden rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-200/70 px-4 py-3.5 sm:px-5">
              <div className="grid grid-cols-1 sm:flex sm:items-center gap-2.5 w-full sm:w-auto">
                <div className="relative w-full sm:w-64 min-w-0">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search company, TIN, RDO, email..."
                    className="h-10 sm:h-9 w-full rounded-xl border border-slate-300/80 bg-white/85 pl-8 pr-3 text-xs leading-normal text-slate-900 focus:border-[#0B4DA2] focus:bg-white focus:outline-none"
                  />
                </div>
                <select
                  value={taxFilter}
                  onChange={(e) => setTaxFilter(e.target.value as 'ALL' | TaxClassification)}
                  aria-label="Filter by tax classification"
                  className="h-10 sm:h-9 w-full sm:w-auto rounded-xl border border-slate-300/80 bg-white/85 px-3 text-xs font-medium leading-normal text-slate-800 focus:border-[#0B4DA2] focus:outline-none cursor-pointer"
                >
                  <option value="ALL">All Classifications</option>
                  <option value="VAT">VAT Registered</option>
                  <option value="NON_VAT">Non-VAT</option>
                </select>
              </div>
            </div>

            {loading ? (
              <div className="flex items-center justify-center gap-2 py-14 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-[#0B4DA2]" />
                <span>Loading client directories...</span>
              </div>
            ) : filteredDirectories.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <Building2 className="h-10 w-10 text-slate-300" />
                <h3 className="mt-3 font-display text-sm font-semibold leading-snug text-slate-900">
                  {directories.length === 0
                    ? 'No client directories yet'
                    : 'No matching client directories'}
                </h3>
                <p className="mt-1 max-w-sm text-xs leading-normal text-slate-500">
                  {directories.length === 0
                    ? 'Create your first client directory to start encoding BIR Sales and Expenses ledgers.'
                    : 'Adjust your search query or classification filter to view registered clients.'}
                </p>
                {directories.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="mt-4 inline-flex h-10 sm:h-9 items-center justify-center gap-1.5 rounded-xl bg-[#18181B] px-4 text-xs font-semibold leading-normal text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <FolderPlus className="h-3.5 w-3.5 shrink-0" />
                    <span>New Client Directory</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setTaxFilter('ALL');
                    }}
                    className="mt-4 inline-flex h-10 sm:h-9 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-xs font-medium leading-normal text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Reset Filters
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Mobile Client Cards View */}
                <div className="divide-y divide-slate-200/70 md:hidden">
                  {filteredDirectories.map((dir) => {
                    const usage = storageByClient.get(dir.id) ?? { bytes: 0, count: 0 };
                    const pct = Math.min(
                      100,
                      dir.storageQuotaBytes > 0 ? (usage.bytes / dir.storageQuotaBytes) * 100 : 0
                    );
                    return (
                      <div key={dir.id} className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="font-display text-sm font-bold leading-snug text-slate-900 break-words">
                              {dir.companyName}
                            </div>
                            {dir.tradeName && (
                              <div className="mt-0.5 text-xs leading-normal text-slate-500 break-words">
                                {dir.tradeName}
                              </div>
                            )}
                          </div>
                          <span
                            className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold leading-normal shrink-0 whitespace-nowrap ${
                              dir.taxClassification === 'VAT'
                                ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {dir.taxClassification === 'VAT' ? 'VAT (12%)' : 'NON-VAT'}
                          </span>
                        </div>

                        <div className="space-y-1.5 text-xs leading-normal text-slate-600">
                          <div className="tabular-nums-mono">
                            TIN: <span className="font-medium text-slate-800">{dir.tin || 'Unset'}</span>
                            <span aria-hidden="true"> · </span>
                            RDO: <span className="font-medium text-slate-800">{dir.rdoCode || '—'}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            {dir.assignedEmail ? (
                              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-700 break-all">
                                <ShieldCheck className="h-3.5 w-3.5 text-[#0B4DA2] shrink-0" />
                                <span>{dir.assignedEmail}</span>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setCredTarget(dir);
                                  setCredEmail('');
                                  setCredPassword('');
                                  setShowCredPassword(false);
                                }}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-semibold leading-normal text-amber-900 hover:bg-amber-100 cursor-pointer"
                              >
                                <KeyRound className="h-3 w-3 shrink-0" />
                                <span>Assign Login</span>
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="rounded-xl bg-[#F4F8FD]/90 px-3 py-2">
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px] leading-normal text-slate-700">
                            <span>Vault: {formatFileSize(usage.bytes)}</span>
                            <span className="text-slate-500">
                              {usage.count} file{usage.count === 1 ? '' : 's'}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                            <div
                              className="h-full rounded-full bg-[#0B4DA2]"
                              style={{ width: `${Math.max(usage.bytes > 0 ? 4 : 0, pct)}%` }}
                            />
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => navigate(`/admin/client/${dir.id}`)}
                            className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#18181B] px-3 text-xs font-semibold leading-normal text-white hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5 shrink-0" />
                            <span>Inspect &amp; Audit</span>
                            <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditClientModal(dir)}
                            aria-label="Edit client directory details"
                            title="Edit client directory details"
                            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCredTarget(dir);
                              setCredEmail(dir.assignedEmail ?? '');
                              setCredPassword('');
                              setShowCredPassword(false);
                            }}
                            aria-label="Update client login credentials"
                            title="Update client login credentials"
                            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            <KeyRound className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(dir)}
                            aria-label="Delete client directory"
                            title="Delete client directory"
                            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Client Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200/80 bg-[#F4F8FD]/90 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                        <th className="px-4 py-3">Company / Trade Name</th>
                        <th className="px-3 py-3">TIN &amp; RDO</th>
                        <th className="px-3 py-3">Classification</th>
                        <th className="px-3 py-3">Assigned Client Login</th>
                        <th className="px-3 py-3">Vault Storage</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70">
                      {filteredDirectories.map((dir) => {
                        const usage = storageByClient.get(dir.id) ?? { bytes: 0, count: 0 };
                        const pct = Math.min(
                          100,
                          dir.storageQuotaBytes > 0 ? (usage.bytes / dir.storageQuotaBytes) * 100 : 0
                        );
                        return (
                          <tr key={dir.id} className="hover:bg-[#F5F9FE]/80 transition-colors">
                            <td className="px-4 py-3.5 max-w-[260px]">
                              <div className="font-display font-bold leading-normal text-slate-900 break-words">
                                {dir.companyName}
                              </div>
                              {dir.tradeName && (
                                <div className="text-[11px] leading-normal text-slate-500 break-words">
                                  {dir.tradeName}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3.5 whitespace-nowrap tabular-nums-mono text-slate-700">
                              <div className="leading-normal">{dir.tin || 'No TIN'}</div>
                              <div className="text-[10px] leading-normal text-slate-400">
                                RDO: {dir.rdoCode || '—'}
                              </div>
                            </td>
                            <td className="px-3 py-3.5 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold leading-normal ${
                                  dir.taxClassification === 'VAT'
                                    ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                                    : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {dir.taxClassification === 'VAT' ? 'VAT (12%)' : 'NON-VAT'}
                              </span>
                            </td>
                            <td className="px-3 py-3.5 max-w-[240px]">
                              {dir.assignedEmail ? (
                                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] leading-normal text-slate-700 break-all">
                                  <ShieldCheck className="h-3.5 w-3.5 text-[#0B4DA2] shrink-0" />
                                  <span>{dir.assignedEmail}</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCredTarget(dir);
                                    setCredEmail('');
                                    setCredPassword('');
                                    setShowCredPassword(false);
                                  }}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-semibold leading-normal text-amber-900 hover:bg-amber-100 whitespace-nowrap cursor-pointer"
                                >
                                  <KeyRound className="h-3 w-3 shrink-0" />
                                  <span>Assign Login</span>
                                </button>
                              )}
                            </td>
                            <td className="px-3 py-3.5 min-w-[160px]">
                              <div className="flex justify-between gap-2 font-mono text-[11px] leading-normal text-slate-700">
                                <span>{formatFileSize(usage.bytes)}</span>
                                <span className="text-slate-400 whitespace-nowrap">
                                  {usage.count} file(s)
                                </span>
                              </div>
                              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                                <div
                                  className="h-full rounded-full bg-[#0B4DA2]"
                                  style={{ width: `${Math.max(usage.bytes > 0 ? 4 : 0, pct)}%` }}
                                />
                              </div>
                            </td>
                            <td className="px-4 py-3.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => navigate(`/admin/client/${dir.id}`)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[#18181B] px-3 text-[11px] font-semibold leading-normal text-white hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                                >
                                  <Eye className="h-3 w-3 shrink-0" />
                                  <span>Inspect &amp; Audit</span>
                                  <ArrowUpRight className="h-3 w-3 shrink-0" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditClientModal(dir)}
                                  title="Edit client company name, TIN, RDO, or VAT status"
                                  aria-label="Edit client directory"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCredTarget(dir);
                                    setCredEmail(dir.assignedEmail ?? '');
                                    setCredPassword('');
                                    setShowCredPassword(false);
                                  }}
                                  title="Update client username or change password"
                                  aria-label="Update client credentials"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                                >
                                  <KeyRound className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(dir)}
                                  title="Delete client directory"
                                  aria-label="Delete client directory"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 cursor-pointer"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          {/* Global .XLSX Vault Section */}
          <div
            className={`${
              mobileSection === 'VAULT' ? 'block' : 'hidden lg:block'
            } overflow-hidden rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]`}
          >
            <input
              ref={vaultUploadInputRef}
              type="file"
              accept=".xlsx,.xlsm"
              onChange={(e) => void handleVaultFileSelected(e)}
              className="hidden"
            />
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-200/70 px-4 py-3.5 sm:px-5">
              <h2 className="inline-flex items-center gap-2 font-display text-sm font-bold leading-snug text-slate-900">
                <HardDrive className="h-4 w-4 text-[#0B4DA2] shrink-0" />
                <span>Global .XLSX Vault — Client Consolidated Ledgers ({directories.length})</span>
              </h2>
              {directories.length > 0 && (
                <button
                  type="button"
                  onClick={() => openConsolidatedExportModal(directories[0].id, { month: 'ALL' })}
                  className="inline-flex h-10 sm:h-8 w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-[#BBD6F2] bg-[#EBF3FC] px-3 text-xs font-semibold leading-normal text-[#0B4DA2] hover:bg-[#DCEBFB] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Layers className="h-3.5 w-3.5 shrink-0" />
                  <span>Choose Client &amp; Month / Quarter</span>
                </button>
              )}
            </div>
            {directories.length === 0 ? (
              <div className="px-6 py-14 text-center text-xs leading-normal text-slate-500">
                No client directories registered yet. Create a client directory to store consolidated .xlsx ledgers.
              </div>
            ) : (
              <>
                {/* Mobile Vault Cards View */}
                <div className="divide-y divide-slate-200/70 md:hidden">
                  {directories.map((dir) => {
                    const usage = storageByClient.get(dir.id) ?? { bytes: 0, count: 0 };
                    const isUploading = uploadingClientId === dir.id;
                    return (
                      <div key={dir.id} className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="font-display text-sm font-bold leading-snug text-slate-900 break-words">
                              {dir.companyName}
                            </div>
                            <div className="mt-0.5 text-[11px] leading-normal text-slate-500">
                              All Sales &amp; Purchases · {dir.tin || 'No TIN'}
                            </div>
                          </div>
                          <span className="tabular-nums-mono text-xs font-semibold text-slate-800 whitespace-nowrap shrink-0">
                            {formatFileSize(usage.bytes)}
                          </span>
                        </div>

                        <div className="rounded-xl bg-[#F4F8FD]/90 px-3 py-2 space-y-1">
                          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800 min-w-0">
                            <FileSpreadsheet className="h-3.5 w-3.5 text-[#0B4DA2] shrink-0" />
                            <span className="truncate">{dir.slug}_SALES_AND_PURCHASES.xlsx</span>
                          </div>
                          <div className="font-mono text-[10px] leading-normal text-slate-500">
                            2 Sheets: SALES &amp; PURCHASES ({usage.count} synced file
                            {usage.count === 1 ? '' : 's'})
                          </div>
                        </div>

                        <div className="space-y-2">
                          <button
                            type="button"
                            onClick={() => openConsolidatedExportModal(dir.id, { month: 'ALL' })}
                            className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#BBD6F2] bg-[#E7F0FC] px-3 font-mono text-xs font-semibold leading-normal text-[#0B4DA2] hover:border-[#0B4DA2] hover:bg-[#DCEBFB] transition-colors cursor-pointer"
                          >
                            <Calendar className="h-3.5 w-3.5 shrink-0" />
                            <span>Choose Month / Quarter</span>
                          </button>
                          <div className="grid grid-cols-3 gap-2">
                            <button
                              type="button"
                              onClick={() => navigate(`/admin/client/${dir.id}`)}
                              className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 bg-white px-2 text-xs font-medium leading-normal text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              disabled={isUploading}
                              onClick={() => handleTriggerVaultUpload(dir)}
                              className="inline-flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2 text-xs font-medium leading-normal text-[#0B4DA2] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                            >
                              <Upload className="h-3.5 w-3.5 shrink-0" />
                              <span>{isUploading ? '...' : 'Upload'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openConsolidatedExportModal(dir.id, { month: 'ALL' })}
                              className="inline-flex h-10 items-center justify-center rounded-xl bg-[#18181B] px-2 text-xs font-semibold leading-normal text-white hover:bg-slate-800 cursor-pointer"
                            >
                              Export
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Vault Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200/80 bg-[#F4F8FD]/90 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                        <th className="px-4 py-3 whitespace-nowrap">Client Directory</th>
                        <th className="px-3 py-3 whitespace-nowrap">Consolidated Workbook</th>
                        <th className="px-3 py-3 whitespace-nowrap">Period Cover</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">Vault Size</th>
                        <th className="px-4 py-3 text-right whitespace-nowrap">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70">
                      {directories.map((dir) => {
                        const usage = storageByClient.get(dir.id) ?? { bytes: 0, count: 0 };
                        const isUploading = uploadingClientId === dir.id;
                        return (
                          <tr key={dir.id} className="hover:bg-[#F5F9FE]/80 transition-colors">
                            <td className="px-4 py-3.5 max-w-[240px] font-semibold leading-normal text-slate-900 break-words">
                              <button
                                type="button"
                                onClick={() => openConsolidatedExportModal(dir.id, { month: 'ALL' })}
                                className="text-left group cursor-pointer"
                              >
                                <div className="font-display font-bold text-slate-900 group-hover:text-[#0B4DA2] transition-colors">
                                  {dir.companyName}
                                </div>
                                <div className="text-[10px] font-medium text-slate-500">
                                  All Sales &amp; Purchases · {dir.tin || 'No TIN'}
                                </div>
                              </button>
                            </td>
                            <td className="px-3 py-3.5 max-w-[320px]">
                              <div className="flex items-center gap-1.5 font-medium leading-normal text-slate-800 min-w-0">
                                <FileSpreadsheet className="h-3.5 w-3.5 text-[#0B4DA2] shrink-0" />
                                <span className="truncate leading-normal">
                                  {dir.slug}_SALES_AND_PURCHASES.xlsx
                                </span>
                              </div>
                              <div className="font-mono text-[10px] leading-normal text-slate-500">
                                2 Sheets: SALES &amp; PURCHASES ({usage.count} synced file
                                {usage.count === 1 ? '' : 's'})
                              </div>
                            </td>
                            <td className="px-3 py-3.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openConsolidatedExportModal(dir.id, { month: 'ALL' })}
                                title="Choose Month or Quarter to download Consolidated Sales & Purchases .xlsx"
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#BBD6F2] bg-[#E7F0FC] px-2.5 font-mono text-[11px] font-semibold leading-normal text-[#0B4DA2] hover:border-[#0B4DA2] hover:bg-[#DCEBFB] transition-colors cursor-pointer"
                              >
                                <Calendar className="h-3 w-3 shrink-0" />
                                <span>Choose Month / Qtr</span>
                              </button>
                            </td>
                            <td className="px-3 py-3.5 text-right tabular-nums-mono whitespace-nowrap text-slate-800">
                              {formatFileSize(usage.bytes)}
                            </td>
                            <td className="px-4 py-3.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => navigate(`/admin/client/${dir.id}`)}
                                  className="inline-flex h-8 items-center justify-center rounded-xl border border-slate-200 bg-white px-2.5 text-[11px] font-medium leading-normal text-slate-700 hover:bg-slate-50 cursor-pointer"
                                >
                                  Open Client
                                </button>
                                <button
                                  type="button"
                                  disabled={isUploading}
                                  onClick={() => handleTriggerVaultUpload(dir)}
                                  title="Upload .xlsx file to synced Cloud Vault"
                                  className="inline-flex h-8 items-center justify-center gap-1 rounded-xl border border-[#BBD6F2] bg-white px-2.5 text-[11px] font-semibold leading-normal text-[#0B4DA2] hover:bg-[#EBF3FC] disabled:opacity-50 cursor-pointer"
                                >
                                  <Upload className="h-3 w-3 shrink-0" />
                                  <span>{isUploading ? 'Uploading...' : 'Upload .xlsx'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openConsolidatedExportModal(dir.id, { month: 'ALL' })}
                                  className="inline-flex h-8 items-center justify-center rounded-xl bg-[#18181B] px-3 text-[11px] font-semibold leading-normal text-white hover:bg-slate-800 cursor-pointer"
                                >
                                  Download
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Live Synced .XLSX Workbooks List */}
                <div className="border-t border-slate-200/80 bg-[#F8FBFF]/75 px-4 py-3.5 sm:px-5">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                      Synced .XLSX Files ({vaultFiles.length})
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      Live synced across all signed-in devices
                    </span>
                  </div>
                  {vaultFiles.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300/80 bg-white/60 px-4 py-4 text-center text-xs text-slate-500">
                      No .xlsx workbooks stored yet. Save ledger entries or upload an .xlsx file to
                      sync across devices.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200/70 rounded-xl border border-slate-200/80 bg-white/90 overflow-hidden">
                      {vaultFiles.map((vf) => {
                        const ownerDir = directories.find((d) => d.id === vf.clientDirectoryId);
                        const isDownloading = downloadingFileId === vf.id;
                        const isDeletingFile = deletingFileId === vf.id;
                        return (
                          <div
                            key={vf.id}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3.5 py-2.5 hover:bg-[#F5F9FE]/70 transition-colors"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 min-w-0">
                                <FileSpreadsheet className="h-3.5 w-3.5 text-[#0B4DA2] shrink-0" />
                                <span className="truncate">{vf.fileName}</span>
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500 break-words">
                                <span className="font-medium text-slate-700">
                                  {ownerDir?.companyName ?? vf.clientDirectoryId}
                                </span>
                                {' · '}
                                <span>{vf.taxPeriod}</span>
                                {' · '}
                                <span className="tabular-nums-mono">
                                  {formatFileSize(vf.sizeBytes)}
                                </span>
                                {vf.notes ? ` · ${vf.notes}` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={isDownloading}
                                onClick={() => void handleDownloadVaultFile(vf)}
                                className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[#BBD6F2] bg-[#EBF3FC] px-2.5 text-[11px] font-semibold text-[#0B4DA2] hover:bg-[#DCEBFB] disabled:opacity-50 cursor-pointer"
                              >
                                {isDownloading ? (
                                  <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                                ) : (
                                  <Download className="h-3 w-3 shrink-0" />
                                )}
                                <span>{isDownloading ? 'Loading...' : 'Download'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={isDeletingFile}
                                onClick={() => void handleDeleteVaultFile(vf)}
                                aria-label={`Delete ${vf.fileName}`}
                                title="Delete workbook from vault"
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </main>
      </div>

      {/* Fixed Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Admin mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-200/90 bg-white/95 backdrop-blur-xl px-2 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            onClick={() => setMobileSection('DIRECTORIES')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight transition-colors cursor-pointer ${
              mobileSection === 'DIRECTORIES'
                ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Users className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">Clients ({directories.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileSection('VAULT')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight transition-colors cursor-pointer ${
              mobileSection === 'VAULT'
                ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <HardDrive className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">.XLSX Vault</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <FolderPlus className="h-4 w-4 shrink-0 text-[#0B4DA2]" />
            <span className="whitespace-nowrap">New Client</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileAccountOpen(true)}
            className="flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            {isCloudSyncMode ? (
              <Cloud className="h-4 w-4 shrink-0 text-[#0B4DA2]" />
            ) : (
              <UserCircle2 className="h-4 w-4 shrink-0" />
            )}
            <span className="whitespace-nowrap">Account</span>
          </button>
        </div>
      </nav>

      {/* Mobile Account & Cloud Sync Sheet */}
      {mobileAccountOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 p-3 sm:items-center backdrop-blur-xs lg:hidden"
          onClick={() => setMobileAccountOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-[24px] border-2 border-white bg-white p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 pb-3">
              <div className="min-w-0 flex-1">
                <div className="font-display text-sm font-bold leading-snug text-slate-900">
                  Admin Account &amp; Sync
                </div>
                <div className="mt-0.5 text-xs leading-normal text-slate-600 break-all">
                  {user?.email}
                </div>
                <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-[#0B4DA2]">
                  {isCloudSyncMode ? (
                    <>
                      <Cloud className="h-3.5 w-3.5 shrink-0" />
                      <span>Cloud Sync Active</span>
                    </>
                  ) : isSupabaseMode ? (
                    <span>Cloud Session</span>
                  ) : (
                    <span>Browser Sync Active</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileAccountOpen(false)}
                aria-label="Close account menu"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2">
              {user && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileAccountOpen(false);
                    setShowChangePassword(true);
                  }}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <KeyRound className="h-4 w-4 shrink-0" />
                  <span>Change Password</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setMobileAccountOpen(false);
                  void signOut();
                }}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50/70 px-4 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Client Directory + Credentials Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-[24px] border-2 border-white bg-white/95 backdrop-blur-xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Create New Client Directory
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateClient} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Company / Registered Taxpayer Name *
                </label>
                <input
                  type="text"
                  required
                  value={newCompany}
                  onChange={(e) => setNewCompany(e.target.value)}
                  placeholder="e.g. MANILA PRIME BUILDERS INC."
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold uppercase text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Trade Name</label>
                  <input
                    type="text"
                    value={newTradeName}
                    onChange={(e) => setNewTradeName(e.target.value)}
                    placeholder="e.g. PRIME BUILDERS"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs uppercase text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Tax Classification
                  </label>
                  <select
                    value={newTaxClass}
                    onChange={(e) => setNewTaxClass(e.target.value as TaxClassification)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  >
                    <option value="VAT">VAT Registered (12%)</option>
                    <option value="NON_VAT">Non-VAT Taxpayer</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">TIN</label>
                  <input
                    type="text"
                    value={newTin}
                    onChange={(e) => setNewTin(formatTin(e.target.value))}
                    placeholder="000-123-456-000"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">RDO Code</label>
                  <input
                    type="text"
                    value={newRdo}
                    onChange={(e) => setNewRdo(e.target.value)}
                    placeholder="044"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-[#BBD6F2] bg-[#EBF3FC]/70 p-3.5 space-y-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={assignLogin}
                    onChange={(e) => setAssignLogin(e.target.checked)}
                    className="rounded border-slate-300 text-[#0B4DA2] focus:ring-[#0B4DA2]"
                  />
                  Assign Client Portal Login Credentials Now
                </label>

                {assignLogin && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold leading-normal text-slate-700">
                        Username *
                      </label>
                      <input
                        type="text"
                        required={assignLogin}
                        autoComplete="username"
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder="client_username"
                        className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs leading-normal text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold leading-normal text-slate-700">
                        Initial Password *
                      </label>
                      <div className="relative mt-1">
                        <input
                          type={showNewPassword ? 'text' : 'password'}
                          required={assignLogin}
                          minLength={8}
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Min 8 characters"
                          className="w-full rounded-xl border border-slate-300 bg-white py-1.5 pl-2.5 pr-8 text-xs leading-normal text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((v) => !v)}
                          aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center rounded-md p-0.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
                        >
                          {showNewPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl bg-[#18181B] px-4 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                >
                  {creating ? 'Creating...' : 'Create Client Directory'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign / Update Login Credentials Modal */}
      {credTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-[24px] border-2 border-white bg-white p-6 shadow-2xl">
            <h3 className="font-display text-base font-bold leading-snug text-slate-900">
              Client Portal Credentials
            </h3>
            <p className="mt-1 text-xs leading-normal text-slate-500 break-words">
              Assign or update Central Cloud Sync login access strictly scoped to{' '}
              <strong>{credTarget.companyName}</strong>.
            </p>
            <form onSubmit={handleAssignCredsSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold leading-normal text-slate-700">
                  Username
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={credEmail}
                  onChange={(e) => setCredEmail(e.target.value)}
                  placeholder="Enter client username..."
                  className="mt-1 h-10 sm:h-9 w-full rounded-xl border border-slate-300 px-3 text-xs leading-normal text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold leading-normal text-slate-700">
                  {credTarget.assignedEmail ? 'Change Password' : 'Password'}
                </label>
                <div className="relative mt-1">
                  <input
                    type={showCredPassword ? 'text' : 'password'}
                    required={
                      !credTarget.assignedEmail ||
                      credEmail.trim().toLowerCase() !== credTarget.assignedEmail.toLowerCase()
                    }
                    minLength={credPassword ? 8 : undefined}
                    autoComplete="new-password"
                    value={credPassword}
                    onChange={(e) => setCredPassword(e.target.value)}
                    placeholder={
                      credTarget.assignedEmail &&
                      credEmail.trim().toLowerCase() === credTarget.assignedEmail.toLowerCase()
                        ? 'Enter new password (leave blank to keep)...'
                        : 'Minimum 8 characters...'
                    }
                    className="h-10 sm:h-9 w-full rounded-xl border border-slate-300 pl-3 pr-9 text-xs leading-normal text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCredPassword((v) => !v)}
                    aria-label={showCredPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center rounded-md p-1 text-slate-500 hover:bg-slate-100 cursor-pointer"
                  >
                    {showCredPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCredTarget(null)}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl border border-slate-300 px-3.5 text-xs font-medium leading-normal text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCred}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl bg-[#18181B] px-4 text-xs font-semibold leading-normal text-white hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                >
                  {savingCred ? 'Saving...' : 'Save Credentials'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Client Directory Modal */}
      {editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-[24px] border-2 border-white bg-white/95 backdrop-blur-xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Edit Client Directory
              </h3>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                aria-label="Close edit dialog"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateClientSubmit} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Company / Registered Taxpayer Name *
                </label>
                <input
                  type="text"
                  required
                  value={editCompany}
                  onChange={(e) => setEditCompany(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold uppercase text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Trade Name</label>
                  <input
                    type="text"
                    value={editTradeName}
                    onChange={(e) => setEditTradeName(e.target.value)}
                    placeholder="e.g. PRIME BUILDERS"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs uppercase text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Tax Classification
                  </label>
                  <select
                    value={editTaxClass}
                    onChange={(e) => setEditTaxClass(e.target.value as TaxClassification)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  >
                    <option value="VAT">VAT Registered (12%)</option>
                    <option value="NON_VAT">Non-VAT Taxpayer</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">TIN</label>
                  <input
                    type="text"
                    value={editTin}
                    onChange={(e) => setEditTin(formatTin(e.target.value))}
                    placeholder="000-123-456-000"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">RDO Code</label>
                  <input
                    type="text"
                    value={editRdo}
                    onChange={(e) => setEditRdo(e.target.value)}
                    placeholder="044"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl bg-[#18181B] px-4 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Directory Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-2xl border-2 border-white bg-white p-5 shadow-2xl">
            <h3 className="font-display text-sm font-bold leading-snug text-slate-900 break-words">
              Delete {deleteTarget.companyName}?
            </h3>
            <p className="mt-1.5 text-xs leading-normal text-slate-600">
              This removes the client directory, all ledger entries, TIN profiles, and stored .xlsx vault workbooks.
            </p>
            <div className="mt-4 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl border border-slate-300 px-3.5 text-xs font-medium leading-normal text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDeleteDirectory()}
                className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl bg-rose-600 px-3.5 text-xs font-semibold leading-normal text-white hover:bg-rose-700 cursor-pointer disabled:opacity-60"
              >
                {deleting ? 'Deleting...' : 'Delete Directory'}
              </button>
            </div>
          </div>
        </div>
      )}

      {user && (
        <ChangePasswordModal
          isOpen={showChangePassword}
          userId={user.id}
          usernameLabel={user.email}
          onClose={() => setShowChangePassword(false)}
          onSuccess={(msg) => showToast(msg)}
        />
      )}

      <ExportMonthModal
        isOpen={exportModalOpen}
        initialFormat="XLSX"
        initialMode="SALES"
        initialScope="CONSOLIDATED"
        activeMonthCover={exportInitialMonth}
        activeYearCover={exportInitialYear}
        availableYears={exportAvailableYears}
        clientSlug={exportTargetClient?.slug ?? ''}
        clientName={exportTargetClient?.companyName ?? 'Client Directory'}
        clientOptions={directories.map((d) => ({ id: d.id, companyName: d.companyName }))}
        selectedClientId={exportTargetClient?.id ?? ''}
        onChangeClient={(nextId) => void loadExportBundleForClient(nextId)}
        loadingClientData={exportLoading}
        salesRows={exportSalesRows}
        purchasesRows={exportPurchasesRows}
        onClose={() => setExportModalOpen(false)}
        onExecuteExport={handleExecuteVaultExport}
      />

      {toast && (
        <div className="fixed bottom-20 lg:bottom-4 right-4 z-50 flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-xl border border-slate-800 bg-[#18181B] px-4 py-2.5 text-xs font-medium leading-normal text-white shadow-xl">
          {toast.type === 'error' ? (
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-sky-400 shrink-0" />
          )}
          <span className="break-words">{toast.message}</span>
        </div>
      )}
    </div>
  );
};
