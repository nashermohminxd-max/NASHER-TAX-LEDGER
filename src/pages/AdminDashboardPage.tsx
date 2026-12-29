import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  FolderPlus,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserCircle2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import npbLogo from '@/assets/npb-logo.png';
import { ChangePasswordModal } from '@/components/ChangePasswordModal';
import { ClientWorkspaceView } from '@/components/ClientWorkspaceView';
import { SyncStatusBadge } from '@/components/SyncStatusBadge';
import { useAuth } from '@/lib/authContext';
import { subscribeBrowserSync } from '@/lib/browserSync';
import { formatFirestoreErrorMessage } from '@/lib/firebase';
import { PendingApprovalsPanel } from '@/components/PendingApprovalsPanel';
import {
  approvePasswordResetRequestCloud,
  approveRegistrationRequestCloud,
  assignClientCredentialsCloud,
  deletePasswordResetRequestCloud,
  deleteRegistrationRequestCloud,
  getPendingLocalPreviewSummary,
  rejectPasswordResetRequestCloud,
  rejectRegistrationRequestCloud,
  subscribeClientDirectoriesCloud,
  subscribePasswordResetRequestsCloud,
  subscribeRegistrationRequestsCloud,
  subscribeStaffAccountsCloud,
  subscribeVaultFilesCloud,
  syncLocalPreviewClientsToCloud,
} from '@/lib/firebaseStore';
import {
  activateLocalRegistrationUser,
  approveLocalPasswordResetRequest,
  deleteLocalPasswordResetRequest,
  deleteLocalRegistrationRequest,
  listLocalPasswordResetRequests,
  listLocalRegistrationRequests,
  rejectLocalPasswordResetRequest,
  resetLocalApprovedUserPassword,
  updateLocalRegistrationDecision,
} from '@/lib/registrationStore';
import {
  createClientDirectoryWithCredentials,
  createStaffMasterDirectory,
  deleteClientDirectory,
  deleteStaffMasterDirectory,
  getClientDirectoryById,
  listClientDirectories,
  listStaffMasterDirectories,
  listVaultFiles,
  subscribeAdminDashboardSupabase,
  updateClientDirectoryDetails,
  updateStaffMasterDirectoryStatus,
} from '@/lib/portalStore';
import type { SyncStatus } from '@/lib/supabase';
import { formatFileSize } from '@/lib/vaultService';
import type {
  ClientDirectory,
  PasswordResetRequest,
  RegistrationRequest,
  StaffDirectoryAccount,
  TaxClassification,
  VaultXlsxFile,
} from '@/types/portal';
import { formatTin } from '@/utils/taxEngine';

export const AdminDashboardPage: React.FC = () => {
  const { user, signOut, isSupabaseMode, isCloudSyncMode } = useAuth();
  const navigate = useNavigate();
  const { clientId } = useParams<{ clientId?: string }>();

  const isOwnerAdmin = user?.role === 'admin';
  const isStaffUser = user?.role === 'staff';

  const [activeSection, setActiveSection] = useState<'CLIENTS' | 'STAFF' | 'APPROVALS'>('CLIENTS');
  const [directories, setDirectories] = useState<ClientDirectory[]>([]);
  const [vaultFiles, setVaultFiles] = useState<VaultXlsxFile[]>([]);
  const [staffAccounts, setStaffAccounts] = useState<StaffDirectoryAccount[]>([]);
  const [registrationRequests, setRegistrationRequests] = useState<RegistrationRequest[]>([]);
  const [passwordResetRequests, setPasswordResetRequests] = useState<PasswordResetRequest[]>([]);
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
  const [creating, setCreating] = useState(false);
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);

  const [showChangePassword, setShowChangePassword] = useState(false);

  // Create Staff Master Directory modal state (Firm Owner only)
  const [showCreateStaffModal, setShowCreateStaffModal] = useState(false);
  const [staffUsername, setStaffUsername] = useState('');
  const [staffFullName, setStaffFullName] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [showStaffPassword, setShowStaffPassword] = useState(false);
  const [creatingStaff, setCreatingStaff] = useState(false);

  // Manage Staff Master Directory modal state (Firm Owner only)
  const [staffEditTarget, setStaffEditTarget] = useState<StaffDirectoryAccount | null>(null);
  const [staffEditName, setStaffEditName] = useState('');
  const [staffEditPassword, setStaffEditPassword] = useState('');
  const [showStaffEditPassword, setShowStaffEditPassword] = useState(false);
  const [savingStaffEdit, setSavingStaffEdit] = useState(false);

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

  // Local-to-cloud migration state
  const [pendingLocal, setPendingLocal] = useState<{
    clientCount: number;
    entryCount: number;
    vaultFileCount: number;
  }>({ clientCount: 0, entryCount: 0, vaultFileCount: 0 });
  const [pushingLocal, setPushingLocal] = useState(false);

  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    isSupabaseMode || isCloudSyncMode ? 'syncing' : 'local'
  );
  const [syncError, setSyncError] = useState<string | undefined>(undefined);

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const loadMasterData = useCallback(async () => {
    setLoading(true);
    if (isSupabaseMode || isCloudSyncMode) {
      setSyncStatus('syncing');
      setSyncError(undefined);
    } else {
      setSyncStatus('local');
    }
    try {
      const [dirs, files, staffList] = await Promise.all([
        listClientDirectories(),
        listVaultFiles(),
        isOwnerAdmin ? listStaffMasterDirectories() : Promise.resolve([] as StaffDirectoryAccount[]),
      ]);
      setDirectories(dirs);
      setVaultFiles(files);
      if (isOwnerAdmin) {
        setStaffAccounts(staffList);
      }
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load directory data.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [isCloudSyncMode, isOwnerAdmin, isSupabaseMode, showToast]);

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
    if (!isCloudSyncMode || !user || !isOwnerAdmin || clientId) {
      if (!isOwnerAdmin) setStaffAccounts([]);
      return undefined;
    }
    const unsubStaff = subscribeStaffAccountsCloud(
      user,
      (accounts) => {
        setStaffAccounts(accounts);
      },
      (err) => {
        const msg = formatFirestoreErrorMessage(err);
        showToast(msg, 'error');
      }
    );
    return () => unsubStaff();
  }, [clientId, isCloudSyncMode, isOwnerAdmin, showToast, user]);

  useEffect(() => {
    if (!isOwnerAdmin) {
      setRegistrationRequests([]);
      setPasswordResetRequests([]);
      return undefined;
    }
    if (isCloudSyncMode) {
      const unsubReq = subscribeRegistrationRequestsCloud(
        (items) => setRegistrationRequests(items),
        (err) => showToast(formatFirestoreErrorMessage(err), 'error')
      );
      const unsubReset = subscribePasswordResetRequestsCloud(
        (items) => setPasswordResetRequests(items),
        (err) => showToast(formatFirestoreErrorMessage(err), 'error')
      );
      return () => {
        unsubReq();
        unsubReset();
      };
    }
    setRegistrationRequests(listLocalRegistrationRequests());
    setPasswordResetRequests(listLocalPasswordResetRequests());
    const unsubLocal = subscribeBrowserSync(() => {
      setRegistrationRequests(listLocalRegistrationRequests());
      setPasswordResetRequests(listLocalPasswordResetRequests());
    });
    return () => unsubLocal();
  }, [isCloudSyncMode, isOwnerAdmin, showToast]);

  const pendingApprovalsCount = useMemo(
    () =>
      registrationRequests.filter((r) => r.status === 'pending').length +
      passwordResetRequests.filter((r) => r.status === 'pending').length,
    [passwordResetRequests, registrationRequests]
  );

  const handleApproveRegistration = useCallback(
    async (params: {
      request: RegistrationRequest;
      clientDirectoryId?: string;
      initialPassword?: string;
    }) => {
      if (isCloudSyncMode) {
        await approveRegistrationRequestCloud(params);
      } else {
        let targetDirId = params.clientDirectoryId?.trim() ?? '';
        if (!targetDirId) {
          const created = await createClientDirectoryWithCredentials({
            companyName: params.request.companyName,
            tradeName: params.request.tradeName,
            tin: params.request.tin,
            rdoCode: params.request.rdoCode,
            taxClassification: params.request.taxClassification,
            assignLogin: false,
          });
          targetDirId = created.directory.id;
        }
        await activateLocalRegistrationUser({
          accountId: params.request.accountId,
          clientDirectoryId: targetDirId,
          reviewedBy: user?.id ?? 'admin',
          overridePassword: params.initialPassword,
        });
        setRegistrationRequests(listLocalRegistrationRequests());
        setDirectories(await listClientDirectories());
      }
      showToast(
        params.initialPassword
          ? `Approved ${params.request.companyName}, created its client directory, and set a new password.`
          : `Approved ${params.request.companyName} and created its client directory automatically.`,
        'success'
      );
    },
    [isCloudSyncMode, showToast, user?.id]
  );

  const handleResetApprovedRegistrationPassword = useCallback(
    async (params: { request: RegistrationRequest; newPassword: string }) => {
      if (!params.request.assignedClientDirectoryId) {
        throw new Error('No client directory is assigned to this account.');
      }
      if (isCloudSyncMode) {
        await assignClientCredentialsCloud({
          clientDirectoryId: params.request.assignedClientDirectoryId,
          companyName: params.request.companyName,
          email: params.request.username,
          password: params.newPassword,
        });
      } else {
        await resetLocalApprovedUserPassword({
          username: params.request.username,
          newPassword: params.newPassword,
        });
      }
      showToast(`Password reset for ${params.request.username}.`, 'success');
    },
    [isCloudSyncMode, showToast]
  );

  const handleRejectRegistration = useCallback(
    async (params: { request: RegistrationRequest; reason: string }) => {
      if (isCloudSyncMode) {
        await rejectRegistrationRequestCloud(params);
      } else {
        updateLocalRegistrationDecision({
          accountId: params.request.accountId,
          status: 'rejected',
          assignedClientDirectoryId: null,
          rejectionReason: params.reason,
          reviewedBy: user?.id ?? 'admin',
        });
        setRegistrationRequests(listLocalRegistrationRequests());
      }
      showToast(`Rejected ${params.request.companyName}.`, 'success');
    },
    [isCloudSyncMode, showToast, user?.id]
  );

  const handleApproveResetRequest = useCallback(
    async (params: { request: PasswordResetRequest; overridePassword?: string }) => {
      if (isCloudSyncMode) {
        await approvePasswordResetRequestCloud(params);
      } else {
        await approveLocalPasswordResetRequest({
          requestId: params.request.requestId,
          reviewedBy: user?.id ?? 'admin',
          overridePassword: params.overridePassword,
        });
        setPasswordResetRequests(listLocalPasswordResetRequests());
      }
      showToast(
        params.overridePassword
          ? `Approved reset for ${params.request.username} with a different password.`
          : `Approved requested password for ${params.request.username}.`,
        'success'
      );
    },
    [isCloudSyncMode, showToast, user?.id]
  );

  const handleRejectResetRequest = useCallback(
    async (params: { request: PasswordResetRequest; reason: string }) => {
      if (isCloudSyncMode) {
        await rejectPasswordResetRequestCloud(params);
      } else {
        rejectLocalPasswordResetRequest({
          requestId: params.request.requestId,
          reason: params.reason,
          reviewedBy: user?.id ?? 'admin',
        });
        setPasswordResetRequests(listLocalPasswordResetRequests());
      }
      showToast(`Rejected password reset request for ${params.request.username}.`, 'success');
    },
    [isCloudSyncMode, showToast, user?.id]
  );

  const handleDeleteRegistration = useCallback(
    async (request: RegistrationRequest) => {
      if (isCloudSyncMode) {
        await deleteRegistrationRequestCloud(request.accountId);
      } else {
        deleteLocalRegistrationRequest(request.accountId);
        setRegistrationRequests(listLocalRegistrationRequests());
      }
      showToast(`Deleted decision record for ${request.companyName}.`, 'success');
    },
    [isCloudSyncMode, showToast]
  );

  const handleDeleteResetRequest = useCallback(
    async (request: PasswordResetRequest) => {
      if (isCloudSyncMode) {
        await deletePasswordResetRequestCloud(request.requestId);
      } else {
        deleteLocalPasswordResetRequest(request.requestId);
        setPasswordResetRequests(listLocalPasswordResetRequests());
      }
      showToast(`Deleted password reset request for ${request.username}.`, 'success');
    },
    [isCloudSyncMode, showToast]
  );

  useEffect(() => {
    if (!isOwnerAdmin && (activeSection === 'STAFF' || activeSection === 'APPROVALS')) {
      setActiveSection('CLIENTS');
    }
  }, [activeSection, isOwnerAdmin]);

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
        assignLogin: false,
        email: '',
        password: '',
      });
      setDirectories((prev) =>
        prev.some((d) => d.id === directory.id) ? prev : [directory, ...prev]
      );
      setShowCreateModal(false);
      setNewCompany('');
      setNewTradeName('');
      setNewTin('');
      setNewRdo('');
      showToast(credentialNotice || `Created ${directory.companyName} directory.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create client.', 'error');
    } finally {
      setCreating(false);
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

  const handleCreateStaffDirectory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffUsername.trim() || !staffFullName.trim()) return;
    setCreatingStaff(true);
    try {
      const created = await createStaffMasterDirectory({
        username: staffUsername,
        fullName: staffFullName,
        password: staffPassword,
      });
      setStaffAccounts((prev) =>
        prev.some((s) => s.staffAccountId === created.staffAccountId) ? prev : [created, ...prev]
      );
      setShowCreateStaffModal(false);
      setStaffUsername('');
      setStaffFullName('');
      setStaffPassword('');
      setShowStaffPassword(false);
      showToast(
        `Created isolated Staff Master Directory for "${created.username}". They can sign in now.`
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to create staff master directory.',
        'error'
      );
    } finally {
      setCreatingStaff(false);
    }
  };

  const openManageStaffModal = (staff: StaffDirectoryAccount) => {
    setStaffEditTarget(staff);
    setStaffEditName(staff.fullName);
    setStaffEditPassword('');
    setShowStaffEditPassword(false);
  };

  const handleUpdateStaffAccount = async (mode: 'save' | 'revoke' | 'reactivate') => {
    if (!staffEditTarget) return;
    setSavingStaffEdit(true);
    try {
      const updated = await updateStaffMasterDirectoryStatus({
        staffAccountId: staffEditTarget.staffAccountId,
        fullName: staffEditName.trim() || staffEditTarget.fullName,
        status: mode === 'revoke' ? 'revoked' : mode === 'reactivate' ? 'active' : staffEditTarget.status,
        newPassword: staffEditPassword.trim() ? staffEditPassword : undefined,
      });
      setStaffAccounts((prev) =>
        prev.map((s) => (s.staffAccountId === updated.staffAccountId ? updated : s))
      );
      setStaffEditTarget(null);
      setStaffEditPassword('');
      if (mode === 'revoke') {
        showToast(`Revoked access for "${updated.username}".`);
      } else if (mode === 'reactivate') {
        showToast(`Reactivated "${updated.username}" with new password.`);
      } else if (staffEditPassword.trim()) {
        showToast(`Updated details & reset password for "${updated.username}".`);
      } else {
        showToast(`Updated staff details for "${updated.username}".`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update staff account.', 'error');
    } finally {
      setSavingStaffEdit(false);
    }
  };

  const handleDeleteStaffAccount = async () => {
    if (!staffEditTarget) return;
    if (!window.confirm(`Are you sure you want to delete staff directory "${staffEditTarget.fullName || staffEditTarget.username}"? This action cannot be undone.`)) {
      return;
    }
    setSavingStaffEdit(true);
    try {
      await deleteStaffMasterDirectory(staffEditTarget.staffAccountId);
      setStaffAccounts((prev) => prev.filter((s) => s.staffAccountId !== staffEditTarget.staffAccountId));
      setStaffEditTarget(null);
      showToast(`Deleted staff directory ${staffEditTarget.username}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete staff directory.', 'error');
    } finally {
      setSavingStaffEdit(false);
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
                {isStaffUser ? 'Staff Console' : 'Admin Console'}
              </span>
            </div>
          </div>
        </div>

        <nav className="flex flex-col gap-1 p-3 flex-1">
          <button
            type="button"
            onClick={() => setActiveSection('CLIENTS')}
            className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              activeSection === 'CLIENTS'
                ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'
            }`}
          >
            <span className="inline-flex items-center gap-2.5">
              <Users className="h-4 w-4 shrink-0" />
              <span>{isStaffUser ? 'Staff Client Directory' : 'Client Directories'}</span>
            </span>
            <span
              className={`rounded-md px-1.5 py-0.5 tabular-nums-mono text-[10px] font-bold ${
                activeSection === 'CLIENTS'
                  ? 'bg-white text-[#0B4DA2]'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {directories.length}
            </span>
          </button>

          {isOwnerAdmin && (
            <button
              type="button"
              onClick={() => setActiveSection('STAFF')}
              className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                activeSection === 'STAFF'
                  ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                  : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'
              }`}
            >
              <span className="inline-flex items-center gap-2.5">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>Staff Directories</span>
              </span>
              <span
                className={`rounded-md px-1.5 py-0.5 tabular-nums-mono text-[10px] font-bold ${
                  activeSection === 'STAFF'
                    ? 'bg-white text-[#0B4DA2]'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {staffAccounts.length}
              </span>
            </button>
          )}

          {isOwnerAdmin && (
            <button
              type="button"
              onClick={() => setActiveSection('APPROVALS')}
              className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                activeSection === 'APPROVALS'
                  ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                  : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'
              }`}
            >
              <span className="inline-flex items-center gap-2.5">
                <UserPlus className="h-4 w-4 shrink-0" />
                <span>Pending Approvals</span>
              </span>
              <span
                className={`rounded-md px-1.5 py-0.5 tabular-nums-mono text-[10px] font-bold ${
                  pendingApprovalsCount > 0
                    ? 'bg-amber-100 text-amber-800'
                    : activeSection === 'APPROVALS'
                    ? 'bg-white text-[#0B4DA2]'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {pendingApprovalsCount}
              </span>
            </button>
          )}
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
                  {activeSection === 'STAFF' && isOwnerAdmin
                    ? 'Staff Master Directories'
                    : isStaffUser
                    ? 'Staff Master Directory'
                    : 'Master Client Directory'}
                </h1>
                <p className="hidden sm:block text-xs leading-normal text-slate-500 truncate">
                  {activeSection === 'STAFF' && isOwnerAdmin
                    ? 'Provision separate, isolated master client directories for your staff (not synced with Admin).'
                    : isStaffUser
                    ? 'Isolated staff workspace · clients and ledgers here sync across your devices only, separate from Admin.'
                    : 'Manage isolated taxpayer directories, ledgers, and workbook vaults.'}
                </p>
                <p className="sm:hidden text-[11px] font-medium leading-normal text-[#0B4DA2] truncate">
                  {isStaffUser
                    ? isCloudSyncMode
                      ? 'NPB Staff · Cloud Sync'
                      : 'NPB Staff Console'
                    : isCloudSyncMode || isSupabaseMode
                    ? 'NPB Admin · Cloud Sync'
                    : 'NPB Admin Console'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <SyncStatusBadge
                status={syncStatus}
                errorMessage={syncError}
                onRetry={isSupabaseMode || isCloudSyncMode ? () => void loadMasterData() : undefined}
              />
              {activeSection === 'STAFF' && isOwnerAdmin ? (
                <button
                  type="button"
                  onClick={() => setShowCreateStaffModal(true)}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-[#18181B] px-3 sm:px-4 text-xs font-semibold leading-normal text-white shadow-2xs hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <UserPlus className="h-3.5 w-3.5 shrink-0" />
                  <span className="sm:hidden">New Staff</span>
                  <span className="hidden sm:inline">New Staff Directory</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-[#18181B] px-3 sm:px-4 text-xs font-semibold leading-normal text-white shadow-2xs hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FolderPlus className="h-3.5 w-3.5 shrink-0" />
                  <span className="sm:hidden">New Client</span>
                  <span className="hidden sm:inline">New Client Directory</span>
                </button>
              )}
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

          {isStaffUser && (
            <div className="flex items-start sm:items-center gap-2.5 rounded-2xl border border-[#BBD6F2] bg-[#EBF3FC]/90 backdrop-blur-md px-4 py-2.5 text-xs leading-normal text-slate-800">
              <Lock className="h-4 w-4 text-[#0B4DA2] shrink-0 mt-0.5 sm:mt-0" />
              <span className="break-words">
                <strong>Separate Staff Master Directory:</strong> Your clients, ledgers, TIN records,
                and .xlsx storage live in your own isolated space and do <strong>not</strong> sync
                with or appear in the Firm Owner&apos;s Admin directory.
              </span>
            </div>
          )}

          {isCloudSyncMode && isOwnerAdmin && pendingLocal.clientCount > 0 && activeSection === 'CLIENTS' && (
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

          {activeSection === 'APPROVALS' && isOwnerAdmin ? (
            <PendingApprovalsPanel
              requests={registrationRequests}
              directories={directories}
              onApprove={handleApproveRegistration}
              onResetPassword={handleResetApprovedRegistrationPassword}
              onReject={handleRejectRegistration}
              onDeleteRegistration={handleDeleteRegistration}
              resetRequests={passwordResetRequests}
              onApproveReset={handleApproveResetRequest}
              onRejectReset={handleRejectResetRequest}
              onDeleteResetRequest={handleDeleteResetRequest}
            />
          ) : activeSection === 'STAFF' && isOwnerAdmin ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#BBD6F2] bg-[#EBF3FC]/85 backdrop-blur-md px-4 py-3 text-xs leading-normal text-slate-800">
                <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
                  <ShieldCheck className="h-4 w-4 text-[#0B4DA2] shrink-0 mt-0.5 sm:mt-0" />
                  <span className="break-words">
                    Each Staff account below has its own{' '}
                    <strong>completely separate Master Client Directory &amp; Cloud Storage</strong>.
                    Clients created by staff stay inside their workspace and are never synced into
                    your Admin Master Directory.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateStaffModal(true)}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[#18181B] px-3.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                >
                  <UserPlus className="h-3.5 w-3.5 shrink-0" />
                  <span>Create Staff Directory</span>
                </button>
              </div>

              <div className="overflow-hidden rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
                {staffAccounts.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                    <ShieldCheck className="h-10 w-10 text-slate-300" />
                    <h3 className="mt-3 font-display text-sm font-semibold leading-snug text-slate-900">
                      No staff master directories yet
                    </h3>
                    <p className="mt-1 max-w-md text-xs leading-normal text-slate-500">
                      Create a staff username and password so your staff can sign in and manage
                      their own separate Master Client Directory across devices.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowCreateStaffModal(true)}
                      className="mt-4 inline-flex h-10 sm:h-9 items-center justify-center gap-1.5 rounded-xl bg-[#18181B] px-4 text-xs font-semibold leading-normal text-white hover:bg-slate-800 cursor-pointer"
                    >
                      <UserPlus className="h-3.5 w-3.5 shrink-0" />
                      <span>New Staff Directory</span>
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Mobile Staff Cards */}
                    <div className="divide-y divide-slate-200/70 md:hidden">
                      {staffAccounts.map((staff) => (
                        <div key={staff.staffAccountId} className="p-4 space-y-2.5">
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="min-w-0 flex-1">
                              <div className="font-display text-sm font-bold leading-snug text-slate-900 break-words">
                                {staff.fullName}
                              </div>
                              <div className="mt-0.5 font-mono text-xs text-[#0B4DA2] break-all">
                                {staff.username}
                              </div>
                            </div>
                            <span
                              className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold shrink-0 ${
                                staff.status === 'active'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {staff.status === 'active' ? 'Active' : 'Revoked'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Separate Master Directory · Not synced with Admin
                          </div>
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => openManageStaffModal(staff)}
                              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              <KeyRound className="h-3.5 w-3.5 shrink-0" />
                              <span>Manage Access</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setStaffEditTarget(staff);
                                void handleDeleteStaffAccount();
                              }}
                              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5 shrink-0" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop Staff Table */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200/80 bg-[#F4F8FD]/90 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                            <th className="px-4 py-3">Staff Name</th>
                            <th className="px-3 py-3">Login Username</th>
                            <th className="px-3 py-3">Workspace Isolation</th>
                            <th className="px-3 py-3">Status</th>
                            <th className="px-4 py-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70">
                          {staffAccounts.map((staff) => (
                            <tr key={staff.staffAccountId} className="hover:bg-[#F5F9FE]/80 transition-colors">
                              <td className="px-4 py-3.5 font-display font-bold text-slate-900">
                                {staff.fullName}
                              </td>
                              <td className="px-3 py-3.5 font-mono text-xs font-medium text-[#0B4DA2]">
                                {staff.username}
                              </td>
                              <td className="px-3 py-3.5 text-xs text-slate-600">
                                Separate Master Directory · Not synced with Admin
                              </td>
                              <td className="px-3 py-3.5 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                    staff.status === 'active'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-rose-50 text-rose-700'
                                  }`}
                                >
                                  {staff.status === 'active' ? 'Active' : 'Revoked'}
                                </span>
                              </td>
                              <td className="px-4 py-3.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => openManageStaffModal(staff)}
                                    className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                                  >
                                    <KeyRound className="h-3 w-3 shrink-0" />
                                    <span>Manage / Reset</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setStaffEditTarget(staff);
                                      void handleDeleteStaffAccount();
                                    }}
                                    className="inline-flex h-8 items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                                    title="Delete staff directory"
                                  >
                                    <Trash2 className="h-3 w-3 shrink-0" />
                                    <span>Delete</span>
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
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
                    {isStaffUser ? 'Isolated staff directory' : 'Active taxpayer directories'}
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
          <div className="overflow-hidden rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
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
            </>
          )}

        </main>
      </div>

      {/* Fixed Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Directory mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-200/90 bg-white/95 backdrop-blur-xl px-2 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]"
      >
        <div className={`grid gap-1 ${isOwnerAdmin ? 'grid-cols-4' : 'grid-cols-3'}`}>
          <button
            type="button"
            onClick={() => setActiveSection('CLIENTS')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight cursor-pointer ${
              activeSection === 'CLIENTS'
                ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Users className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">Clients ({directories.length})</span>
          </button>

          {isOwnerAdmin && (
            <button
              type="button"
              onClick={() => setActiveSection('APPROVALS')}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight cursor-pointer ${
                activeSection === 'APPROVALS'
                  ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <UserPlus className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">Approvals ({pendingApprovalsCount})</span>
            </button>
          )}

          {isOwnerAdmin && (
            <button
              type="button"
              onClick={() => setActiveSection('STAFF')}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight cursor-pointer ${
                activeSection === 'STAFF'
                  ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">Staff ({staffAccounts.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              activeSection === 'STAFF' && isOwnerAdmin
                ? setShowCreateStaffModal(true)
                : setShowCreateModal(true)
            }
            className="flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {activeSection === 'STAFF' && isOwnerAdmin ? (
              <UserPlus className="h-4 w-4 shrink-0 text-[#0B4DA2]" />
            ) : (
              <FolderPlus className="h-4 w-4 shrink-0 text-[#0B4DA2]" />
            )}
            <span className="whitespace-nowrap">
              {activeSection === 'STAFF' && isOwnerAdmin ? 'New Staff' : 'New Client'}
            </span>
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
                  {isStaffUser ? 'Staff Account & Sync' : 'Admin Account & Sync'}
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

      {/* Create Staff Master Directory Modal (Owner only) */}
      {showCreateStaffModal && isOwnerAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-[24px] border-2 border-white bg-white/95 backdrop-blur-xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Create Staff Master Directory
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateStaffModal(false)}
                aria-label="Close create staff modal"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateStaffDirectory} className="mt-4 space-y-3.5">
              <div className="rounded-xl border border-[#BBD6F2] bg-[#EBF3FC]/75 px-3 py-2 text-[11px] leading-snug text-slate-700">
                This creates an <strong>isolated Staff Master Directory</strong> with its own
                separate cloud storage. Data encoded by this staff login will{' '}
                <strong>not</strong> sync into your Admin Master Directory.
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Staff Name / Label *
                </label>
                <input
                  type="text"
                  required
                  value={staffFullName}
                  onChange={(e) => setStaffFullName(e.target.value)}
                  placeholder="e.g. Maria Santos · Tax Staff"
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Login Username *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={staffUsername}
                  onChange={(e) => setStaffUsername(e.target.value)}
                  placeholder="e.g. maria.npbstaff"
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Password (min 8 characters) *
                </label>
                <div className="relative mt-1">
                  <input
                    type={showStaffPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={staffPassword}
                    onChange={(e) => setStaffPassword(e.target.value)}
                    placeholder="Enter staff password..."
                    className="w-full rounded-xl border border-slate-300 pl-3 pr-9 py-2 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffPassword((v) => !v)}
                    aria-label={showStaffPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showStaffPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateStaffModal(false)}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingStaff}
                  className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl bg-[#18181B] px-4 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                >
                  {creatingStaff ? 'Creating...' : 'Create Staff Directory'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manage Staff Master Directory Modal (Owner only) */}
      {staffEditTarget && isOwnerAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-[24px] border-2 border-white bg-white/95 backdrop-blur-xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold text-slate-900">
                  Manage Staff Directory
                </h3>
                <p className="text-[11px] font-mono text-[#0B4DA2] truncate">
                  {staffEditTarget.username}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStaffEditTarget(null)}
                aria-label="Close manage staff dialog"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Staff Name / Label
                </label>
                <input
                  type="text"
                  value={staffEditName}
                  onChange={(e) => setStaffEditName(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  {staffEditTarget.status === 'revoked'
                    ? 'New Password to Reactivate (min 8 chars)'
                    : 'Reset Password (optional, min 8 chars)'}
                </label>
                <div className="relative mt-1">
                  <input
                    type={showStaffEditPassword ? 'text' : 'password'}
                    value={staffEditPassword}
                    onChange={(e) => setStaffEditPassword(e.target.value)}
                    placeholder={
                      staffEditTarget.status === 'revoked'
                        ? 'Enter new password to reactivate...'
                        : 'Leave blank to keep current password'
                    }
                    className="w-full rounded-xl border border-slate-300 pl-3 pr-9 py-2 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffEditPassword((v) => !v)}
                    aria-label={showStaffEditPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showStaffEditPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                <div className="flex flex-wrap items-center gap-2">
                  {staffEditTarget.status === 'active' ? (
                    <button
                      type="button"
                      disabled={savingStaffEdit}
                      onClick={() => void handleUpdateStaffAccount('revoke')}
                      className="inline-flex h-9 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-60"
                    >
                      Revoke Access
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={savingStaffEdit}
                      onClick={() => void handleUpdateStaffAccount('reactivate')}
                      className="inline-flex h-9 items-center justify-center rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-60"
                    >
                      {savingStaffEdit ? 'Saving...' : 'Reactivate Staff Login'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={savingStaffEdit}
                    onClick={() => void handleDeleteStaffAccount()}
                    className="inline-flex h-9 items-center justify-center rounded-xl border border-rose-300 bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700 cursor-pointer disabled:opacity-60"
                  >
                    Delete
                  </button>
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={() => setStaffEditTarget(null)}
                    className="inline-flex h-9 items-center justify-center rounded-xl border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                  {staffEditTarget.status === 'active' && (
                    <button
                      type="button"
                      disabled={savingStaffEdit}
                      onClick={() => void handleUpdateStaffAccount('save')}
                      className="inline-flex h-9 items-center justify-center rounded-xl bg-[#18181B] px-4 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                    >
                      {savingStaffEdit ? 'Saving...' : 'Save Changes'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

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
