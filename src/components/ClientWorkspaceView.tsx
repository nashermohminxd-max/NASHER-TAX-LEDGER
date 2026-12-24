import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BookOpen,
  Building2,
  CheckCircle2,
  Cloud,
  FileSpreadsheet,
  KeyRound,
  LogOut,
  ShieldAlert,
  Trash2,
  Upload,
  UserCircle2,
  X,
} from 'lucide-react';
import npbLogo from '@/assets/npb-logo.png';
import { ChangePasswordModal } from '@/components/ChangePasswordModal';
import { EntryComposer } from '@/components/EntryComposer';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import type { ExportFormat, ExportLedgerScope } from '@/components/ExportMonthModal';
import { LedgerTable } from '@/components/LedgerTable';
import { LegalFooter } from '@/components/LegalFooter';
import { MonthCoverBar } from '@/components/MonthCoverBar';
import { PWAInstallButton } from '@/components/PWAInstallButton';
import { SyncStatusBadge } from '@/components/SyncStatusBadge';
import { useAuth } from '@/lib/authContext';
import { emitBrowserSync, subscribeBrowserSync } from '@/lib/browserSync';
import { formatFirestoreErrorMessage } from '@/lib/firebase';

const AnalyticsDashboard = React.lazy(() =>
  import('@/components/AnalyticsDashboard').then((m) => ({ default: m.AnalyticsDashboard }))
);
const ExportMonthModal = React.lazy(() =>
  import('@/components/ExportMonthModal').then((m) => ({ default: m.ExportMonthModal }))
);
import {
  subscribeClientLedgerBundleCloud,
  updateClientWorkspacePrefsCloud,
} from '@/lib/firebaseStore';
import {
  clearLedgerRowsPeriodRemote,
  deleteLedgerRowRemote,
  listVaultFiles,
  loadClientLedgerBundle,
  saveClientLedgerRows,
  subscribeClientLedgerSupabase,
  syncConsolidatedPeriodToAdminVault,
  updateClientWorkspacePrefsSupabase,
  updateLedgerAuditStatus,
  upsertSingleLedgerRows,
} from '@/lib/portalStore';
import type { SyncStatus } from '@/lib/supabase';
import type { ClientDirectory } from '@/types/portal';
import type {
  AuditStatus,
  LedgerEntryKind,
  LedgerMode,
  LedgerRow,
  TinRecord,
} from '@/types/tax';
import {
  REGISTRY_KEYS,
  getClientStorageKeys,
  safeLoadJson,
  safeSaveJson,
} from '@/utils/clientStorage';
import { importFilingCsv } from '@/utils/csvCodec';
import {
  FILING_MONTHS,
  collectAvailableYears,
  computeLedgerTotals,
  formatAccounting,
  formatTin,
  getLatestPeriodFromRows,
  getRowExpectedActual,
  getRowFilingMonth,
  getRowFilingYear,
  isPlaceholderTin,
  isValidTinDigits,
  nextCategoryCycle,
  normalizeTinDigits,
  recalculateExistingRow,
  round2,
  rowMatchesPeriod,
} from '@/utils/taxEngine';
import {
  buildConsolidatedFilingXlsxBlob,
  buildFilingXlsxBlob,
  downloadXlsxBlob,
} from '@/utils/xlsxExport';
import { importFilingXlsxWorkbook } from '@/utils/xlsxImport';

type WorkspaceSection = 'LEDGER' | 'ANALYTICS';

interface ClientWorkspaceViewProps {
  client: ClientDirectory;
  isAdminMode?: boolean;
  onBackToAdmin?: () => void;
}

export const ClientWorkspaceView: React.FC<ClientWorkspaceViewProps> = ({
  client,
  isAdminMode = false,
  onBackToAdmin,
}) => {
  const { user, signOut, isSupabaseMode, isCloudSyncMode } = useAuth();

  const [section, setSection] = useState<WorkspaceSection>('LEDGER');
  const [ledgerTab, setLedgerTab] = useState<LedgerEntryKind>('SALES');
  const [loading, setLoading] = useState(true);

  const [salesRows, setSalesRows] = useState<LedgerRow[]>([]);
  const [expenseRows, setExpenseRows] = useState<LedgerRow[]>([]);
  const [tinDirectory, setTinDirectory] = useState<TinRecord[]>([]);
  const [accountTitles, setAccountTitles] = useState<string[]>([]);
  const [monthCover, setMonthCover] = useState<string>('JANUARY');
  const [yearCover, setYearCover] = useState<string>('2026');
  const [customYears, setCustomYears] = useState<string[]>([]);
  const [autoCalcEnabled, setAutoCalcEnabled] = useState<boolean>(() =>
    safeLoadJson<boolean>(REGISTRY_KEYS.AUTOCALC, true)
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    isSupabaseMode || isCloudSyncMode ? 'syncing' : 'local'
  );
  const [syncError, setSyncError] = useState<string | undefined>(undefined);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [pendingOpsCount, setPendingOpsCount] = useState<number>(0);

  const [showComposer, setShowComposer] = useState<boolean>(true);
  const [editingRow, setEditingRow] = useState<LedgerRow | null>(null);
  const [needsReviewOnly, setNeedsReviewOnly] = useState<boolean>(false);
  const [exportModalFormat, setExportModalFormat] = useState<ExportFormat | null>(null);
  const [confirmAction, setConfirmAction] = useState<'CLEAR_LEDGER' | null>(null);
  const [importingFile, setImportingFile] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const csvInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const salesRowsRef = useRef<LedgerRow[]>([]);
  const expenseRowsRef = useRef<LedgerRow[]>([]);
  const monthCoverRef = useRef<string>(monthCover);
  const yearCoverRef = useRef<string>(yearCover);
  const vaultSyncChainRef = useRef<Promise<void>>(Promise.resolve());
  const reconciledClientRef = useRef<string | null>(null);
  const initialClientLoadedRef = useRef<string | null>(null);
  const userToggledTabRef = useRef<boolean>(false);
  const autoSwitchedPeriodRef = useRef<string>('');
  const lastCloudPrefsRef = useRef<{
    monthCover: string;
    yearCover: string;
    accountTitlesJson: string;
    customYearsJson: string;
    autoCalcEnabled?: boolean;
  } | null>(null);

  monthCoverRef.current = monthCover;
  yearCoverRef.current = yearCover;

  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3400);
  }, []);

  const resolveRowPeriod = useCallback(
    (
      row: Pick<LedgerRow, 'month' | 'date'>,
      fallbackMonthOverride?: string,
      fallbackYearOverride?: string
    ): { month: string; year: string } => {
      const activeYear = fallbackYearOverride ?? yearCoverRef.current;
      const activeMonth = fallbackMonthOverride ?? monthCoverRef.current;
      const fallbackYear =
        activeYear && activeYear !== 'ALL' ? activeYear : String(new Date().getFullYear());
      const fallbackMonth =
        activeMonth && activeMonth !== 'ALL'
          ? activeMonth
          : FILING_MONTHS[new Date().getMonth()];
      const month = getRowFilingMonth(row) || fallbackMonth;
      const year = getRowFilingYear(row) || fallbackYear;
      return { month, year };
    },
    []
  );

  const syncPeriodsToAdminVault = useCallback(
    (
      targetKind: LedgerEntryKind,
      nextAllRowsForKind: LedgerRow[],
      touchedRows: LedgerRow[],
      fallbackMonthOverride?: string,
      fallbackYearOverride?: string
    ): Promise<void> => {
      const periodMap = new Map<string, { month: string; year: string }>();
      touchedRows.forEach((row) => {
        const p = resolveRowPeriod(row, fallbackMonthOverride, fallbackYearOverride);
        periodMap.set(`${p.month}::${p.year}`, p);
      });
      if (periodMap.size === 0) return Promise.resolve();

      const periods = Array.from(periodMap.values());
      const task = vaultSyncChainRef.current
        .catch(() => undefined)
        .then(async () => {
          const allSales =
            targetKind === 'SALES' ? nextAllRowsForKind : salesRowsRef.current;
          const allPurchases =
            targetKind === 'EXPENSE' ? nextAllRowsForKind : expenseRowsRef.current;

          for (const { month, year } of periods) {
            const salesForPeriod = allSales.filter((r) => {
              const p = resolveRowPeriod(r, fallbackMonthOverride, fallbackYearOverride);
              return p.month === month && p.year === year;
            });
            const purchasesForPeriod = allPurchases.filter((r) => {
              const p = resolveRowPeriod(r, fallbackMonthOverride, fallbackYearOverride);
              return p.month === month && p.year === year;
            });
            await syncConsolidatedPeriodToAdminVault({
              client,
              month,
              year,
              salesRowsForPeriod: salesForPeriod,
              purchasesRowsForPeriod: purchasesForPeriod,
              userId: user?.id,
              userEmail: user?.email,
            });
          }
        });

      vaultSyncChainRef.current = task;
      return task;
    },
    [client, resolveRowPeriod, user?.id, user?.email]
  );

  const syncPeriodsRef = useRef(syncPeriodsToAdminVault);
  syncPeriodsRef.current = syncPeriodsToAdminVault;

  const reconcileVaultForBundle = useCallback(
    (
      targetClientId: string,
      bundle: {
        salesRows: LedgerRow[];
        expenseRows: LedgerRow[];
        monthCover: string;
        yearCover: string;
      },
      isActive: () => boolean
    ) => {
      if (bundle.salesRows.length === 0 && bundle.expenseRows.length === 0) return;
      void listVaultFiles(targetClientId)
        .then(async (existingFiles) => {
          if (!isActive()) return;
          const hasConsolidatedAutoFile = (month: string, year: string) => {
            const taxPeriod = `${month}-${year}`;
            return existingFiles.some(
              (f) =>
                f.storagePath.includes('/auto_') &&
                f.entryScope === 'SLP' &&
                f.taxPeriod === taxPeriod
            );
          };

          const missingSales = bundle.salesRows.filter((r) => {
            const p = resolveRowPeriod(r, bundle.monthCover, bundle.yearCover);
            return !hasConsolidatedAutoFile(p.month, p.year);
          });
          const missingExpenses = bundle.expenseRows.filter((r) => {
            const p = resolveRowPeriod(r, bundle.monthCover, bundle.yearCover);
            return !hasConsolidatedAutoFile(p.month, p.year);
          });

          if (missingSales.length > 0) {
            await syncPeriodsRef.current(
              'SALES',
              bundle.salesRows,
              missingSales,
              bundle.monthCover,
              bundle.yearCover
            );
          }
          if (missingExpenses.length > 0) {
            await syncPeriodsRef.current(
              'EXPENSE',
              bundle.expenseRows,
              missingExpenses,
              bundle.monthCover,
              bundle.yearCover
            );
          }
        })
        .catch(() => {
          // ignore background reconciliation errors
        });
    },
    [resolveRowPeriod]
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const isInitialForClient = initialClientLoadedRef.current !== client.id;
    if (isInitialForClient) {
      setLoading(true);
      reconciledClientRef.current = null;
      userToggledTabRef.current = false;
      autoSwitchedPeriodRef.current = '';
    }

    if (isCloudSyncMode) {
      setSyncStatus('syncing');
      const scopedYear =
        !isInitialForClient && /^\d{4}$/.test(yearCover) ? yearCover : undefined;
      const unsub = subscribeClientLedgerBundleCloud(
        {
          clientId: client.id,
          assignedEmail: client.assignedEmail ?? user?.email ?? '',
          isAdmin: isAdminMode || user?.role === 'admin' || user?.role === 'staff',
          yearCover: scopedYear,
        },
        (bundle) => {
          if (!active) return;
          const isFirstSnapshot = initialClientLoadedRef.current !== client.id;
          initialClientLoadedRef.current = client.id;
          const normalizedYearCover =
            /^\d{4}$/.test(bundle.yearCover) &&
            Number(bundle.yearCover) >= 2026 &&
            bundle.yearCover !== '2045' &&
            bundle.yearCover !== '5556'
              ? bundle.yearCover
              : '2026';
          const cleanedCustomYears = bundle.customYears.filter(
            (y) => y !== '2045' && y !== '5556'
          );
          const accountClearedKey = `ph_taxledger_c_${client.id}_accounts_cleared_v1`;
          let shouldClearExistingAccountList = false;
          try {
            if (localStorage.getItem(accountClearedKey) !== 'true') {
              localStorage.setItem(accountClearedKey, 'true');
              shouldClearExistingAccountList = bundle.accountTitles.length > 0;
            }
          } catch {
            // ignore storage errors
          }
          const resolvedAccountTitles = shouldClearExistingAccountList ? [] : bundle.accountTitles;

          salesRowsRef.current = bundle.salesRows;
          expenseRowsRef.current = bundle.expenseRows;
          if (isFirstSnapshot) {
            monthCoverRef.current = bundle.monthCover;
            yearCoverRef.current = normalizedYearCover;
            setMonthCover(bundle.monthCover);
            setYearCover(normalizedYearCover);
          }
          lastCloudPrefsRef.current = {
            monthCover: isFirstSnapshot ? bundle.monthCover : monthCoverRef.current,
            yearCover: isFirstSnapshot ? normalizedYearCover : yearCoverRef.current,
            accountTitlesJson: JSON.stringify(bundle.accountTitles),
            customYearsJson: JSON.stringify(cleanedCustomYears),
          };
          setSalesRows(bundle.salesRows);
          setExpenseRows(bundle.expenseRows);
          setTinDirectory(bundle.tinDirectory ?? []);
          setAccountTitles(resolvedAccountTitles);
          setCustomYears(cleanedCustomYears);
          setSyncStatus('synced');
          setSyncError(undefined);
          setPendingOpsCount(0);
          setLoading(false);

          if (reconciledClientRef.current !== client.id) {
            reconciledClientRef.current = client.id;
            reconcileVaultForBundle(client.id, bundle, () => active);
          }
        },
        (err) => {
          if (!active) return;
          const msg = formatFirestoreErrorMessage(err);
          setSyncStatus('error');
          setSyncError(msg);
          setLoading(false);
          showToast(msg, 'error');
        }
      );
      return () => {
        active = false;
        unsub();
      };
    }

    const applyLoadedBundle = (
      bundle: {
        salesRows: LedgerRow[];
        expenseRows: LedgerRow[];
        tinDirectory?: TinRecord[];
        accountTitles: string[];
        monthCover: string;
        yearCover: string;
        customYears?: string[];
      },
      isInitialLoad: boolean
    ) => {
      const rawCustomYears =
        bundle.customYears ?? safeLoadJson<string[]>(`${client.id}_custom_years_v1`, []);
      const nextCustomYears = rawCustomYears.filter((y) => y !== '2045' && y !== '5556');
      const nextAutoCalc = safeLoadJson<boolean>(REGISTRY_KEYS.AUTOCALC, true);
      const normalizedYearCover =
        /^\d{4}$/.test(bundle.yearCover) &&
        Number(bundle.yearCover) >= 2026 &&
        bundle.yearCover !== '2045' &&
        bundle.yearCover !== '5556'
          ? bundle.yearCover
          : '2026';

      const accountClearedKey = `ph_taxledger_c_${client.id}_accounts_cleared_v1`;
      let shouldClearExistingAccountList = false;
      try {
        if (localStorage.getItem(accountClearedKey) !== 'true') {
          localStorage.setItem(accountClearedKey, 'true');
          shouldClearExistingAccountList = bundle.accountTitles.length > 0;
        }
      } catch {
        // ignore storage errors
      }
      const resolvedAccountTitles = shouldClearExistingAccountList ? [] : bundle.accountTitles;

      salesRowsRef.current = bundle.salesRows;
      expenseRowsRef.current = bundle.expenseRows;
      monthCoverRef.current = bundle.monthCover;
      yearCoverRef.current = normalizedYearCover;
      lastCloudPrefsRef.current = {
        monthCover: bundle.monthCover,
        yearCover: bundle.yearCover,
        accountTitlesJson: JSON.stringify(bundle.accountTitles),
        customYearsJson: JSON.stringify(rawCustomYears),
        autoCalcEnabled: nextAutoCalc,
      };
      setSalesRows(bundle.salesRows);
      setExpenseRows(bundle.expenseRows);
      setTinDirectory(bundle.tinDirectory ?? []);
      setAccountTitles(resolvedAccountTitles);
      setMonthCover(bundle.monthCover);
      setYearCover(normalizedYearCover);
      setCustomYears(nextCustomYears);
      setAutoCalcEnabled(nextAutoCalc);
      if (isInitialLoad) {
        setEditingRow(null);
        setNeedsReviewOnly(false);
        reconcileVaultForBundle(client.id, bundle, () => active);
      }
    };

    if (isSupabaseMode) {
      setSyncStatus('syncing');
    } else {
      setSyncStatus('local');
    }

    loadClientLedgerBundle(client.id)
      .then((bundle) => {
        if (!active) return;
        applyLoadedBundle(bundle, true);
        if (isSupabaseMode) {
          setSyncStatus('synced');
          setSyncError(undefined);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : 'Failed loading workspace.';
        if (active) {
          if (isSupabaseMode) {
            setSyncStatus('error');
            setSyncError(msg);
          }
          showToast(msg, 'error');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    if (isSupabaseMode) {
      const refreshFromSupabase = () => {
        if (!active) return;
        setSyncStatus('syncing');
        void loadClientLedgerBundle(client.id)
          .then((bundle) => {
            if (!active) return;
            applyLoadedBundle(bundle, false);
            setSyncStatus('synced');
            setSyncError(undefined);
          })
          .catch((err) => {
            if (!active) return;
            setSyncStatus('error');
            setSyncError(err instanceof Error ? err.message : 'Sync failed.');
          });
      };

      const unsubRealtime = subscribeClientLedgerSupabase(client.id, {
        onBundleChange: refreshFromSupabase,
        onStatusChange: (status, msg) => {
          if (!active) return;
          setSyncStatus(status);
          setSyncError(msg);
        },
      });

      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          refreshFromSupabase();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        active = false;
        unsubRealtime();
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }

    const refreshFromBrowser = () => {
      if (!active) return;
      void loadClientLedgerBundle(client.id)
        .then((bundle) => {
          if (!active) return;
          applyLoadedBundle(bundle, false);
        })
        .catch(() => undefined);
    };

    const unsubBrowser = subscribeBrowserSync((evt) => {
      if (!active) return;
      if (evt.clientId && evt.clientId !== client.id) return;
      if (
        evt.scope === 'LEDGER' ||
        evt.scope === 'PREFS' ||
        evt.scope === 'ALL'
      ) {
        refreshFromBrowser();
      }
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshFromBrowser();
      }
    };
    window.addEventListener('focus', refreshFromBrowser);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      unsubBrowser();
      window.removeEventListener('focus', refreshFromBrowser);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    client.assignedEmail,
    client.id,
    isAdminMode,
    isCloudSyncMode,
    isSupabaseMode,
    reconcileVaultForBundle,
    showToast,
    user?.email,
    user?.role,
    yearCover,
  ]);

  useEffect(() => {
    if (loading) return;
    if (lastCloudPrefsRef.current?.monthCover === monthCover) return;
    const keys = getClientStorageKeys(client.id);
    safeSaveJson(keys.MONTH_COVER, monthCover);
    if (lastCloudPrefsRef.current) {
      lastCloudPrefsRef.current.monthCover = monthCover;
    }
    if (isCloudSyncMode) {
      void updateClientWorkspacePrefsCloud(client.id, { monthCover }).catch(() => undefined);
    } else if (isSupabaseMode) {
      void updateClientWorkspacePrefsSupabase(client.id, { monthCover }).catch(() => undefined);
    } else {
      emitBrowserSync('PREFS', client.id);
    }
  }, [client.id, isCloudSyncMode, isSupabaseMode, monthCover, loading]);

  useEffect(() => {
    if (loading) return;
    if (lastCloudPrefsRef.current?.yearCover === yearCover) return;
    const keys = getClientStorageKeys(client.id);
    safeSaveJson(keys.YEAR_COVER, yearCover);
    if (lastCloudPrefsRef.current) {
      lastCloudPrefsRef.current.yearCover = yearCover;
    }
    if (isCloudSyncMode) {
      void updateClientWorkspacePrefsCloud(client.id, { yearCover }).catch(() => undefined);
    } else if (isSupabaseMode) {
      void updateClientWorkspacePrefsSupabase(client.id, { yearCover }).catch(() => undefined);
    } else {
      emitBrowserSync('PREFS', client.id);
    }
  }, [client.id, isCloudSyncMode, isSupabaseMode, yearCover, loading]);

  useEffect(() => {
    if (loading) return;
    const json = JSON.stringify(accountTitles);
    if (lastCloudPrefsRef.current?.accountTitlesJson === json) return;
    const keys = getClientStorageKeys(client.id);
    safeSaveJson(keys.ACCOUNT_TITLES, accountTitles);
    if (lastCloudPrefsRef.current) {
      lastCloudPrefsRef.current.accountTitlesJson = json;
    }
    if (isCloudSyncMode) {
      void updateClientWorkspacePrefsCloud(client.id, { accountTitles }).catch(() => undefined);
    } else if (isSupabaseMode) {
      void updateClientWorkspacePrefsSupabase(client.id, { accountTitles }).catch(() => undefined);
    } else {
      emitBrowserSync('PREFS', client.id);
    }
  }, [client.id, isCloudSyncMode, isSupabaseMode, accountTitles, loading]);

  useEffect(() => {
    if (loading) return;
    const json = JSON.stringify(customYears);
    if (lastCloudPrefsRef.current?.customYearsJson === json) return;
    safeSaveJson(`${client.id}_custom_years_v1`, customYears);
    if (lastCloudPrefsRef.current) {
      lastCloudPrefsRef.current.customYearsJson = json;
    }
    if (isCloudSyncMode) {
      void updateClientWorkspacePrefsCloud(client.id, { customYears }).catch(() => undefined);
    } else if (isSupabaseMode) {
      void updateClientWorkspacePrefsSupabase(client.id, { customYears }).catch(() => undefined);
    } else {
      emitBrowserSync('PREFS', client.id);
    }
  }, [client.id, isCloudSyncMode, isSupabaseMode, customYears, loading]);

  useEffect(() => {
    if (loading) return;
    if (lastCloudPrefsRef.current?.autoCalcEnabled === autoCalcEnabled) return;
    safeSaveJson(REGISTRY_KEYS.AUTOCALC, autoCalcEnabled);
    if (lastCloudPrefsRef.current) {
      lastCloudPrefsRef.current.autoCalcEnabled = autoCalcEnabled;
    }
    if (!isCloudSyncMode && !isSupabaseMode) {
      emitBrowserSync('PREFS', client.id);
    }
  }, [autoCalcEnabled, client.id, isCloudSyncMode, isSupabaseMode, loading]);

  const taxMode: LedgerMode = ledgerTab === 'SALES' ? 'SALES' : 'PURCHASES';

  const allModeRows = useMemo(() => {
    if (ledgerTab === 'SALES') return salesRows;
    return expenseRows;
  }, [ledgerTab, salesRows, expenseRows]);

  const applyModeRowsUpdate = useCallback(
    (targetKind: LedgerEntryKind, updater: (prev: LedgerRow[]) => LedgerRow[]): LedgerRow[] => {
      const prev = targetKind === 'SALES' ? salesRowsRef.current : expenseRowsRef.current;
      const next = updater(prev);
      if (targetKind === 'SALES') {
        salesRowsRef.current = next;
        setSalesRows(next);
      } else {
        expenseRowsRef.current = next;
        setExpenseRows(next);
      }
      if (!isSupabaseMode && !isCloudSyncMode) {
        void saveClientLedgerRows({ clientId: client.id, entryKind: targetKind, rows: next });
      }
      return next;
    },
    [client.id, isCloudSyncMode, isSupabaseMode]
  );

  const setActiveTabRows = useCallback(
    (updater: (prev: LedgerRow[]) => LedgerRow[]) => applyModeRowsUpdate(ledgerTab, updater),
    [applyModeRowsUpdate, ledgerTab]
  );

  const availableYears = useMemo(
    () => collectAvailableYears([...salesRows, ...expenseRows], customYears),
    [salesRows, expenseRows, customYears]
  );

  const handleAddYear = useCallback((year: string) => {
    const clean = year.trim();
    if (!/^\d{4}$/.test(clean)) return;
    setCustomYears((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
  }, []);

  const monthlySalesRows = useMemo(
    () => salesRows.filter((r) => rowMatchesPeriod(r, monthCover, yearCover)),
    [salesRows, monthCover, yearCover]
  );

  const monthlyExpenseRows = useMemo(
    () => expenseRows.filter((r) => rowMatchesPeriod(r, monthCover, yearCover)),
    [expenseRows, monthCover, yearCover]
  );

  const currentRows = useMemo(() => {
    if (ledgerTab === 'SALES') return monthlySalesRows;
    return monthlyExpenseRows;
  }, [ledgerTab, monthlySalesRows, monthlyExpenseRows]);

  const showZeroSalesPurchasesBanner =
    ledgerTab === 'SALES' && monthlySalesRows.length === 0 && monthlyExpenseRows.length > 0;

  useEffect(() => {
    if (loading || userToggledTabRef.current) return;
    const periodKey = `${client.id}::${monthCover}::${yearCover}`;
    if (autoSwitchedPeriodRef.current === periodKey) return;
    if (
      ledgerTab === 'SALES' &&
      monthlySalesRows.length === 0 &&
      monthlyExpenseRows.length > 0
    ) {
      autoSwitchedPeriodRef.current = periodKey;
      setLedgerTab('EXPENSE');
    }
  }, [client.id, ledgerTab, loading, monthCover, monthlyExpenseRows.length, monthlySalesRows.length, yearCover]);

  const missingClientRdo = !client.rdoCode || !client.rdoCode.trim();
  const placeholderClientTin = isPlaceholderTin(client.tin ?? '');

  const salesSummary = useMemo(() => computeLedgerTotals(monthlySalesRows, 'SALES'), [monthlySalesRows]);
  const expensesSummary = useMemo(
    () => computeLedgerTotals(monthlyExpenseRows, 'PURCHASES'),
    [monthlyExpenseRows]
  );
  const salesExclVatTotal = useMemo(
    () => round2(salesSummary.netOfVat + salesSummary.nonVatExempt),
    [salesSummary.netOfVat, salesSummary.nonVatExempt]
  );
  const expensesExclVatTotal = useMemo(
    () => round2(expensesSummary.netOfVat + expensesSummary.nonVatExempt),
    [expensesSummary.netOfVat, expensesSummary.nonVatExempt]
  );
  const netVatPayable = useMemo(
    () => round2(salesSummary.vat - expensesSummary.vat - salesSummary.wtVat5),
    [salesSummary.vat, expensesSummary.vat, salesSummary.wtVat5]
  );
  const salesCwtOnly = useMemo(
    () => round2(salesSummary.wtGoods1 + salesSummary.wtServices2 + salesSummary.wtRental5),
    [salesSummary.wtGoods1, salesSummary.wtServices2, salesSummary.wtRental5]
  );
  const expensesEwtTotal = expensesSummary.totalWithholding;

  const retryManualSync = useCallback(async () => {
    if (!isSupabaseMode && !isCloudSyncMode) return;
    setSyncStatus('syncing');
    setSyncError(undefined);
    try {
      const bundle = await loadClientLedgerBundle(client.id);
      salesRowsRef.current = bundle.salesRows;
      expenseRowsRef.current = bundle.expenseRows;
      setSalesRows(bundle.salesRows);
      setExpenseRows(bundle.expenseRows);
      setTinDirectory(bundle.tinDirectory ?? []);
      setAccountTitles(bundle.accountTitles);
      setSyncStatus('synced');
    } catch (err) {
      const msg = formatFirestoreErrorMessage(err);
      setSyncStatus('error');
      setSyncError(msg);
      showToast(msg, 'error');
    }
  }, [client.id, isCloudSyncMode, isSupabaseMode, showToast]);

  const handleSaveRows = async (
    newRows: LedgerRow[],
    replaceRowId?: string
  ) => {
    if (isSupabaseMode || isCloudSyncMode) {
      setSyncStatus('syncing');
      if (!isOnline) setPendingOpsCount((n) => n + 1);
    }
    try {
      const tagged = newRows.map((r) => ({
        ...r,
        entryKind: ledgerTab,
        auditStatus: r.auditStatus ?? 'PENDING',
      }));
      const persisted = await upsertSingleLedgerRows({
        clientId: client.id,
        entryKind: ledgerTab,
        rows: tagged,
        userId: user?.id,
        assignedEmail: client.assignedEmail,
      });

      if (replaceRowId) {
        const previousRow = (
          ledgerTab === 'SALES' ? salesRowsRef.current : expenseRowsRef.current
        ).find((r) => r.id === replaceRowId);
        const nextRows = setActiveTabRows((prev) =>
          prev.map((r) => (r.id === replaceRowId ? persisted[0] : r))
        );
        const touched = previousRow ? [previousRow, persisted[0]] : [persisted[0]];
        await syncPeriodsToAdminVault(ledgerTab, nextRows, touched);
        showToast('Updated entry & auto-saved to Admin Storage.');
      } else {
        const nextRows = setActiveTabRows((prev) => [...persisted, ...prev]);
        const firstSaved = persisted[0];
        const savedMonth = firstSaved ? getRowFilingMonth(firstSaved) : '';
        const savedYear = firstSaved ? getRowFilingYear(firstSaved) : '';
        if (monthCover !== 'ALL' && savedMonth && savedMonth !== monthCover) {
          setMonthCover(savedMonth);
        }
        if (yearCover !== 'ALL' && savedYear && savedYear !== yearCover) {
          setYearCover(savedYear);
        }
        await syncPeriodsToAdminVault(ledgerTab, nextRows, persisted);
        showToast(
          persisted.length > 1
            ? `Saved ${persisted.length} split entries (${ledgerTab === 'EXPENSE' ? 'EXPENSES' : 'SALES'}) & synced to Admin Storage.`
            : `Saved entry (${ledgerTab === 'EXPENSE' ? 'EXPENSES' : 'SALES'}) & synced to Admin Storage.`
        );
      }
      if (!isCloudSyncMode && !isSupabaseMode) {
        const nowIso = new Date().toISOString();
        setTinDirectory((prev) => {
          const map = new Map(prev.map((t) => [t.digits, t]));
          persisted.forEach((r) => {
            const digits = normalizeTinDigits(r.tin);
            if (!isValidTinDigits(digits) || !r.payor?.trim()) return;
            const prevTin = map.get(digits);
            const nextClass =
              r.payeeClassification === 'INDIVIDUAL' || r.payeeClassification === 'CORP'
                ? r.payeeClassification
                : r.entryKind === 'EXPENSE'
                ? r.payeeClassification ?? prevTin?.defaultPayeeClassification ?? 'N/A'
                : prevTin?.defaultPayeeClassification ?? 'N/A';
            map.set(digits, {
              id: prevTin?.id ?? `tin-${digits}`,
              tin: formatTin(digits) || r.tin,
              digits,
              payor: r.payor.trim().toUpperCase() || prevTin?.payor || '',
              branchTradeName:
                (r.branchTradeName ?? '').trim().toUpperCase() || prevTin?.branchTradeName || '',
              address: (r.address ?? '').trim().toUpperCase() || prevTin?.address || '',
              address2: (r.address2 ?? '').trim().toUpperCase() || prevTin?.address2 || '',
              defaultPrivateOrGovt:
                r.entryKind === 'SALES' || !prevTin
                  ? r.privateOrGovt ?? 'PRIVATE'
                  : prevTin.defaultPrivateOrGovt ?? 'PRIVATE',
              defaultCategory: r.category ?? prevTin?.defaultCategory ?? 'GOODS',
              defaultTaxStatus: (r.grossOfVat ?? 0) > 0 ? 'VATABLE' : 'NON_VAT',
              defaultPayeeClassification: nextClass,
              defaultAccountTitle:
                (r.accountTitle ?? '').trim().toUpperCase() || prevTin?.defaultAccountTitle || '',
              defaultWithholdingAgent:
                r.entryKind === 'EXPENSE' || !prevTin
                  ? r.withholdingAgent ?? prevTin?.defaultWithholdingAgent ?? 'YES'
                  : prevTin.defaultWithholdingAgent ?? 'YES',
              createdAt: prevTin?.createdAt ?? nowIso,
              updatedAt: nowIso,
            });
          });
          return Array.from(map.values());
        });
      }

      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
        setSyncError(undefined);
        if (isOnline) setPendingOpsCount(0);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save entry.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
        if (!isOnline) setPendingOpsCount((n) => n + 1);
      }
      showToast(msg, 'error');
    }
  };

  const handleDuplicateNextCategory = async (row: LedgerRow) => {
    const nextCat = nextCategoryCycle(row.category, taxMode);
    const now = new Date().toISOString();
    const duplicated: LedgerRow = {
      ...row,
      id: `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      entryKind: ledgerTab,
      auditStatus: 'PENDING',
      category: nextCat,
      nonVatExempt: null,
      grossOfVat: null,
      netOfVat: null,
      vat: null,
      total: null,
      wtGoods1: null,
      wtServices2: null,
      wtRental5: null,
      wtVat5: null,
      actual: null,
      createdAt: now,
      updatedAt: now,
    };
    setActiveTabRows((prev) => {
      const idx = prev.findIndex((r) => r.id === row.id);
      if (idx < 0) return [duplicated, ...prev];
      const next = [...prev];
      next.splice(idx + 1, 0, duplicated);
      return next;
    });
    setEditingRow(duplicated);
    setShowComposer(true);
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showToast(`Duplicated row as ${nextCat} — enter amount to save.`);
  };

  const handleDeleteRow = async (id: string) => {
    if (isSupabaseMode || isCloudSyncMode) setSyncStatus('syncing');
    try {
      const targetRow = (
        ledgerTab === 'SALES' ? salesRowsRef.current : expenseRowsRef.current
      ).find((r) => r.id === id);
      await deleteLedgerRowRemote(id, client.id);
      const nextRows = setActiveTabRows((prev) => prev.filter((r) => r.id !== id));
      if (editingRow?.id === id) setEditingRow(null);
      if (targetRow) {
        await syncPeriodsToAdminVault(ledgerTab, nextRows, [targetRow]);
      }
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
        setSyncError(undefined);
      }
      showToast('Deleted entry & updated Admin Storage.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete entry.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    }
  };

  const handleFixMathRow = async (row: LedgerRow) => {
    if (isSupabaseMode || isCloudSyncMode) setSyncStatus('syncing');
    try {
      const fixed = recalculateExistingRow(row, taxMode);
      await upsertSingleLedgerRows({
        clientId: client.id,
        entryKind: ledgerTab,
        rows: [fixed],
        userId: user?.id,
        assignedEmail: client.assignedEmail,
      });
      const nextRows = setActiveTabRows((prev) => prev.map((r) => (r.id === row.id ? fixed : r)));
      await syncPeriodsToAdminVault(ledgerTab, nextRows, [fixed]);
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
        setSyncError(undefined);
      }
      showToast('Recalculated VAT & Withholding Taxes and updated Admin Storage.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to recalculate entry.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    }
  };

  const handleComputeActualRow = async (row: LedgerRow) => {
    const expected = getRowExpectedActual(row, taxMode);
    if (expected === null) return;
    if (isSupabaseMode || isCloudSyncMode) setSyncStatus('syncing');
    try {
      const updated: LedgerRow = { ...row, actual: expected, updatedAt: new Date().toISOString() };
      await upsertSingleLedgerRows({
        clientId: client.id,
        entryKind: ledgerTab,
        rows: [updated],
        userId: user?.id,
        assignedEmail: client.assignedEmail,
      });
      const nextRows = setActiveTabRows((prev) => prev.map((r) => (r.id === row.id ? updated : r)));
      await syncPeriodsToAdminVault(ledgerTab, nextRows, [updated]);
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
        setSyncError(undefined);
      }
      showToast(`Set ACTUAL to ₱${formatAccounting(expected)} & updated Admin Storage.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update ACTUAL amount.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    }
  };

  const handleSetAuditStatus = async (rowId: string, status: AuditStatus) => {
    if (isSupabaseMode || isCloudSyncMode) setSyncStatus('syncing');
    try {
      const targetRow = (
        ledgerTab === 'SALES' ? salesRowsRef.current : expenseRowsRef.current
      ).find((r) => r.id === rowId);
      await updateLedgerAuditStatus(rowId, status, '', client.id);
      const nextRows = setActiveTabRows((prev) =>
        prev.map((r) =>
          r.id === rowId ? { ...r, auditStatus: status, updatedAt: new Date().toISOString() } : r
        )
      );
      if (targetRow) {
        await syncPeriodsToAdminVault(ledgerTab, nextRows, [targetRow]);
      }
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
        setSyncError(undefined);
      }
      showToast(`Marked entry as ${status}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed updating audit status.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    }
  };

  const handleLedgerFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    const isCsv = lowerName.endsWith('.csv');
    const maxBytes = isCsv ? 10 * 1024 * 1024 : 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      showToast(
        isCsv ? 'CSV file exceeds the 10 MB size limit.' : 'Excel file exceeds the 25 MB size limit.',
        'error'
      );
      e.target.value = '';
      return;
    }

    setImportingFile(true);
    try {
      let salesToImport: LedgerRow[] = [];
      let purchasesToImport: LedgerRow[] = [];
      let extractedTins: TinRecord[] = [];
      let autoFixedCount = 0;

      const knownTinsMap = new Map<string, TinRecord>();
      tinDirectory.forEach((t) => {
        const digits = t.digits || normalizeTinDigits(t.tin);
        if (digits && t.payor?.trim()) {
          knownTinsMap.set(digits, { ...t, digits });
        }
      });
      const mergeRowIntoKnownMap = (r: LedgerRow, isExpense: boolean) => {
        const digits = normalizeTinDigits(r.tin);
        if (!isValidTinDigits(digits) || !r.payor?.trim()) return;
        const prev = knownTinsMap.get(digits);
        const rowClass =
          isExpense &&
          (r.payeeClassification === 'INDIVIDUAL' || r.payeeClassification === 'CORP')
            ? r.payeeClassification
            : undefined;
        const nextClass =
          rowClass ??
          (prev?.defaultPayeeClassification === 'INDIVIDUAL' ||
          prev?.defaultPayeeClassification === 'CORP'
            ? prev.defaultPayeeClassification
            : 'N/A');
        knownTinsMap.set(digits, {
          id: prev?.id ?? `tin-${digits}`,
          tin: formatTin(digits) || r.tin,
          digits,
          payor: prev?.payor?.trim() ? prev.payor : r.payor,
          branchTradeName: prev?.branchTradeName?.trim()
            ? prev.branchTradeName
            : r.branchTradeName || '',
          address: prev?.address?.trim() ? prev.address : r.address || '',
          address2: prev?.address2?.trim() ? prev.address2 : r.address2 || '',
          defaultPrivateOrGovt: !isExpense
            ? r.privateOrGovt ?? prev?.defaultPrivateOrGovt
            : prev?.defaultPrivateOrGovt ?? r.privateOrGovt,
          defaultCategory: prev?.defaultCategory ?? r.category,
          defaultTaxStatus:
            prev?.defaultTaxStatus ?? ((r.grossOfVat ?? 0) > 0 ? 'VATABLE' : 'NON_VAT'),
          defaultPayeeClassification: nextClass,
          defaultAccountTitle: prev?.defaultAccountTitle?.trim()
            ? prev.defaultAccountTitle
            : r.accountTitle || '',
          defaultWithholdingAgent: isExpense
            ? r.withholdingAgent ?? prev?.defaultWithholdingAgent
            : prev?.defaultWithholdingAgent,
          createdAt: prev?.createdAt ?? r.createdAt,
          updatedAt: r.updatedAt || prev?.updatedAt || new Date().toISOString(),
        });
      };
      expenseRowsRef.current.forEach((r) => mergeRowIntoKnownMap(r, true));
      salesRowsRef.current.forEach((r) => mergeRowIntoKnownMap(r, false));
      const knownTinsForImport = Array.from(knownTinsMap.values());

      if (isCsv) {
        const text = await file.text();
        const result = importFilingCsv(text, taxMode, knownTinsForImport);
        extractedTins = result.extractedTins;
        autoFixedCount = result.autoFixedCount;
        if (result.detectedMode === 'SALES') {
          salesToImport = result.rows;
        } else {
          purchasesToImport = result.rows;
        }
      } else {
        const result = await importFilingXlsxWorkbook(file, taxMode, knownTinsForImport);
        salesToImport = result.salesRows;
        purchasesToImport = result.purchasesRows;
        extractedTins = result.extractedTins;
        autoFixedCount = result.autoFixedCount;
      }

      if (salesToImport.length === 0 && purchasesToImport.length === 0) {
        showToast('No Sales or Purchases transaction rows detected in file.', 'error');
        e.target.value = '';
        return;
      }

      if (isSupabaseMode || isCloudSyncMode) setSyncStatus('syncing');

      let persistedSales: LedgerRow[] = [];
      let persistedExpenses: LedgerRow[] = [];

      if (salesToImport.length > 0) {
        persistedSales = await upsertSingleLedgerRows({
          clientId: client.id,
          entryKind: 'SALES',
          rows: salesToImport.map((r) => ({ ...r, entryKind: 'SALES' })),
          userId: user?.id,
          assignedEmail: client.assignedEmail,
        });
        const nextSalesRows = applyModeRowsUpdate('SALES', (prev) => [...persistedSales, ...prev]);
        const salesPeriod = getLatestPeriodFromRows(persistedSales);
        await syncPeriodsToAdminVault(
          'SALES',
          nextSalesRows,
          persistedSales,
          salesPeriod.month,
          salesPeriod.year
        );
      }

      if (purchasesToImport.length > 0) {
        persistedExpenses = await upsertSingleLedgerRows({
          clientId: client.id,
          entryKind: 'EXPENSE',
          rows: purchasesToImport.map((r) => ({ ...r, entryKind: 'EXPENSE' })),
          userId: user?.id,
          assignedEmail: client.assignedEmail,
        });
        const nextExpenseRows = applyModeRowsUpdate('EXPENSE', (prev) => [
          ...persistedExpenses,
          ...prev,
        ]);
        const expensePeriod = getLatestPeriodFromRows(persistedExpenses);
        await syncPeriodsToAdminVault(
          'EXPENSE',
          nextExpenseRows,
          persistedExpenses,
          expensePeriod.month,
          expensePeriod.year
        );
      }

      if (extractedTins.length > 0) {
        setTinDirectory((prev) => {
          const map = new Map(prev.map((t) => [t.digits, t]));
          extractedTins.forEach((t) => {
            if (!t.digits) return;
            const prevTin = map.get(t.digits);
            if (!prevTin) {
              map.set(t.digits, t);
              return;
            }
            const nextClass =
              t.defaultPayeeClassification === 'INDIVIDUAL' ||
              t.defaultPayeeClassification === 'CORP'
                ? t.defaultPayeeClassification
                : prevTin.defaultPayeeClassification === 'INDIVIDUAL' ||
                  prevTin.defaultPayeeClassification === 'CORP'
                ? prevTin.defaultPayeeClassification
                : t.defaultPayeeClassification ?? prevTin.defaultPayeeClassification;
            map.set(t.digits, {
              ...prevTin,
              ...t,
              payor: t.payor?.trim() ? t.payor : prevTin.payor,
              branchTradeName: t.branchTradeName?.trim()
                ? t.branchTradeName
                : prevTin.branchTradeName,
              address: t.address?.trim() ? t.address : prevTin.address,
              address2: t.address2?.trim() ? t.address2 : prevTin.address2,
              defaultAccountTitle: t.defaultAccountTitle?.trim()
                ? t.defaultAccountTitle
                : prevTin.defaultAccountTitle,
              defaultPayeeClassification: nextClass,
            });
          });
          return Array.from(map.values());
        });
      }

      const allImported = [...persistedSales, ...persistedExpenses];
      const latest = getLatestPeriodFromRows(allImported);
      if (latest.year && /^\d{4}$/.test(latest.year) && Number(latest.year) >= 2026) {
        handleAddYear(latest.year);
        setYearCover(latest.year);
      }
      if (latest.month) {
        setMonthCover(latest.month);
      }
      if (persistedSales.length > 0 && persistedExpenses.length === 0) {
        setLedgerTab('SALES');
      } else if (persistedExpenses.length > 0 && persistedSales.length === 0) {
        setLedgerTab('EXPENSE');
      }
      setSection('LEDGER');

      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('synced');
        setSyncError(undefined);
      }

      const fixedSuffix =
        autoFixedCount > 0
          ? ` (auto-fixed ${autoFixedCount} row total${autoFixedCount === 1 ? '' : 's'})`
          : '';

      if (persistedSales.length > 0 && persistedExpenses.length > 0) {
        showToast(
          `Imported ${persistedSales.length} SALES & ${persistedExpenses.length} EXPENSES rows${fixedSuffix} & synced to Admin Storage.`
        );
      } else if (persistedSales.length > 0) {
        showToast(`Imported ${persistedSales.length} SALES rows${fixedSuffix} & saved to Admin Storage.`);
      } else {
        showToast(`Imported ${persistedExpenses.length} EXPENSES rows${fixedSuffix} & saved to Admin Storage.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to parse spreadsheet file.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    } finally {
      setImportingFile(false);
    }
    e.target.value = '';
  };

  const handleExecuteExport = async (params: {
    format: ExportFormat;
    scope: ExportLedgerScope;
    salesRows: LedgerRow[];
    purchasesRows: LedgerRow[];
    periodLabel: string;
    filenameTag: string;
  }) => {
    const prefix = `${client.slug}_`;
    if (params.scope === 'CONSOLIDATED') {
      const blob = buildConsolidatedFilingXlsxBlob(params.salesRows, params.purchasesRows);
      downloadXlsxBlob(
        `${prefix}FORMAT_FOR_FILING_SALES_AND_PURCHASES_${params.filenameTag}.xlsx`,
        blob
      );
      showToast(
        `Exported consolidated .xlsx (${params.salesRows.length} Sales, ${params.purchasesRows.length} Purchases · ${params.periodLabel}).`
      );
      return;
    }

    const mode: LedgerMode = params.scope;
    const rows = mode === 'SALES' ? params.salesRows : params.purchasesRows;
    const label = mode === 'PURCHASES' ? 'EXPENSES' : 'SALES';
    const blob = buildFilingXlsxBlob(mode, rows);
    downloadXlsxBlob(
      `${prefix}FORMAT_FOR_FILING_${mode}_${params.filenameTag}.xlsx`,
      blob
    );
    showToast(`Exported ${rows.length} ${label} rows (${params.periodLabel}).`);
  };

  const handleConfirmModalAction = async () => {
    try {
      if (confirmAction === 'CLEAR_LEDGER') {
        if (isSupabaseMode || isCloudSyncMode) setSyncStatus('syncing');
        const toRemove = allModeRows.filter((r) => rowMatchesPeriod(r, monthCover, yearCover));
        await clearLedgerRowsPeriodRemote(
          client.id,
          ledgerTab,
          toRemove.map((r) => r.id)
        );
        const nextRows = setActiveTabRows((prev) =>
          prev.filter((r) => !rowMatchesPeriod(r, monthCover, yearCover))
        );
        setEditingRow(null);
        await syncPeriodsToAdminVault(ledgerTab, nextRows, toRemove);
        if (isSupabaseMode || isCloudSyncMode) {
          setSyncStatus('synced');
          setSyncError(undefined);
        }
        showToast(
          `Cleared ${toRemove.length} ${
            ledgerTab === 'EXPENSE' ? 'EXPENSES' : 'SALES'
          } rows for ${monthCover} & updated Admin Storage.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to clear period rows.';
      if (isSupabaseMode || isCloudSyncMode) {
        setSyncStatus('error');
        setSyncError(msg);
      }
      showToast(msg, 'error');
    } finally {
      setConfirmAction(null);
    }
  };

  const navItems: { id: WorkspaceSection; label: string; icon: React.ReactNode; badge?: string | number }[] = [
    {
      id: 'LEDGER',
      label: 'Ledger Entries',
      icon: <BookOpen className="h-4 w-4" />,
      badge: salesRows.length + expenseRows.length,
    },
    {
      id: 'ANALYTICS',
      label: 'Monthly Analytics',
      icon: <BarChart3 className="h-4 w-4" />,
    },
  ];

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop Frosted Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 border-r border-white/90 bg-white/75 backdrop-blur-2xl text-slate-800 flex-col">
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
                NPB TAX LEDGER
              </span>
              <span className="block text-[11px] font-medium leading-normal text-[#0B4DA2]">
                {client.taxClassification === 'VAT' ? 'VAT (12%) · ' : 'Non-VAT · '}
                {isAdminMode ? 'Audit' : 'Client'}
              </span>
            </div>
          </div>

          <div className="mt-3.5 rounded-xl bg-[#F4F8FD]/90 p-3 border border-[#D4E4F7]">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider leading-normal text-[#0B4DA2]">
              <Building2 className="h-3 w-3 shrink-0" />
              <span>
                {isAdminMode
                  ? user?.role === 'staff'
                    ? 'Staff Directory View'
                    : 'Admin Audit View'
                  : 'Assigned Directory'}
              </span>
            </div>
            <div className="mt-1 font-display text-xs font-bold leading-snug text-slate-900 break-words">
              {client.companyName}
            </div>
            <div className="mt-0.5 font-mono text-[11px] leading-normal text-slate-500 break-words">
              TIN: {client.tin || 'Unset'} {client.rdoCode ? `· RDO ${client.rdoCode}` : ''}
            </div>
          </div>

          {isAdminMode && onBackToAdmin && (
            <button
              type="button"
              onClick={onBackToAdmin}
              className="mt-3 flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/85 px-3 text-xs font-semibold leading-normal text-slate-700 hover:bg-white hover:text-[#0B4DA2] transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">
                {user?.role === 'staff' ? 'Back to Staff Directory' : 'Back to Admin Directory'}
              </span>
            </button>
          )}
        </div>

        <nav className="flex flex-col gap-1 p-3 flex-1">
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-xs font-semibold leading-normal transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                    : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`inline-flex items-center justify-center rounded-md px-1.5 py-0.5 tabular-nums-mono text-[10px] font-bold leading-normal ${
                      active ? 'bg-white text-[#0B4DA2]' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200/70 p-4 space-y-2.5">
          <div className="min-w-0 text-[11px] leading-normal text-slate-500">
            <div className="font-semibold text-slate-800 truncate leading-normal" title={user?.email}>
              {user?.email}
            </div>
            <div className="mt-0.5 inline-flex items-center gap-1 uppercase tracking-wider text-[10px] font-medium leading-normal text-[#0B4DA2]">
              {isCloudSyncMode || isSupabaseMode ? (
                <>
                  <Cloud className="h-3 w-3 shrink-0" />
                  <span>{user?.role} · {isSupabaseMode ? 'Supabase Sync' : 'Cloud Sync'}</span>
                </>
              ) : (
                <span>Role: {user?.role} · Browser Sync</span>
              )}
            </div>
          </div>
          {!isAdminMode && user && (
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
        {/* Compact Sticky Frosted Top Bar */}
        <header className="sticky top-0 z-30 border-b border-white/90 bg-white/80 backdrop-blur-2xl px-4 py-3 sm:px-6 sm:py-3.5">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              {isAdminMode && onBackToAdmin ? (
                <button
                  type="button"
                  onClick={onBackToAdmin}
                  aria-label="Back to Admin Directory"
                  title="Back to Admin Directory"
                  className="lg:hidden inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:text-[#0B4DA2] cursor-pointer"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
              ) : (
                <div className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200/80 bg-white shadow-2xs lg:hidden">
                  <img
                    src={npbLogo}
                    alt="NPB CPA"
                    className="absolute left-1/2 top-1/2 h-auto w-[113%] max-w-none -translate-x-[51.7%] -translate-y-[53%]"
                  />
                </div>
              )}

              <div className="min-w-0 flex-1">
                <h1 className="hidden lg:block font-display text-base font-bold leading-snug text-slate-900 truncate">
                  {section === 'LEDGER' && 'BIR Sales & Expenses Ledger'}
                  {section === 'ANALYTICS' && 'Monthly Tax & Cashflow Analytics'}
                </h1>
                <div className="lg:hidden min-w-0">
                  <div className="font-display text-sm font-bold leading-snug text-slate-900 truncate">
                    {client.companyName}
                  </div>
                  <div className="text-[11px] font-medium leading-normal text-[#0B4DA2] truncate">
                    {client.taxClassification === 'VAT' ? 'VAT (12%)' : 'Non-VAT'}
                    {client.tin ? ` · ${client.tin}` : ''}
                    {' · '}
                    {section === 'LEDGER' ? 'Ledger' : 'Analytics'}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <SyncStatusBadge
                status={!isOnline && (isSupabaseMode || isCloudSyncMode) ? 'offline' : syncStatus}
                pendingCount={pendingOpsCount}
                errorMessage={syncError}
                onRetry={isSupabaseMode || isCloudSyncMode ? () => void retryManualSync() : undefined}
              />
              <PWAInstallButton />
              <button
                type="button"
                onClick={() => setExportModalFormat('XLSX')}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-[#18181B] px-3 sm:px-4 text-xs font-semibold leading-normal text-white shadow-2xs hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Export</span>
                <span className="hidden sm:inline">Export Month (.xlsx)</span>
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
                  <strong>Local Device Mode:</strong> Data saved here stays only on this browser
                  and does not sync to your phone. Sign out and sign in with your Central Cloud Sync
                  credentials to sync across devices.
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

          {isAdminMode && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#BBD6F2] bg-[#EBF3FC]/85 backdrop-blur-md px-4 py-2.5 text-xs leading-normal text-slate-800">
              <div className="flex items-start sm:items-center gap-2 font-medium min-w-0">
                <ShieldAlert className="h-4 w-4 text-[#0B4DA2] shrink-0 mt-0.5 sm:mt-0" />
                <span className="break-words">
                  <strong>{user?.role === 'staff' ? 'Staff Directory Mode:' : 'Admin Audit Mode:'}</strong> Inspecting{' '}
                  <strong>{client.companyName}</strong>. You can approve/flag entries, edit rows,
                  or manage their .xlsx vault.
                </span>
              </div>
            </div>
          )}

          {syncStatus === 'error' && syncError && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200/90 bg-rose-50/90 backdrop-blur-md px-4 py-2.5 text-xs leading-normal text-rose-900">
              <div className="flex items-start sm:items-center gap-2 font-medium min-w-0">
                <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5 sm:mt-0" />
                <span className="break-words">{syncError}</span>
              </div>
              <button
                type="button"
                onClick={() => void retryManualSync()}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-rose-300 bg-white px-3 text-xs font-semibold text-rose-800 hover:bg-rose-100 cursor-pointer"
              >
                Retry Sync
              </button>
            </div>
          )}

          {(missingClientRdo || placeholderClientTin) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200/90 bg-amber-50/85 px-4 py-2 text-xs text-amber-900">
              <div className="flex items-start sm:items-center gap-2 min-w-0">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
                <span className="break-words">
                  <strong>Tax Profile Check:</strong>{' '}
                  {[
                    placeholderClientTin ? 'Client TIN is using placeholder 000-000-000-000' : '',
                    missingClientRdo ? 'RDO code is not yet set' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  . Non-blocking — please verify before BIR filing.
                </span>
              </div>
            </div>
          )}

          {loading ? (
            <div className="rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl py-20 text-center text-sm text-slate-500">
              Loading {client.companyName} ledger workspace...
            </div>
          ) : (
            <>
              {section === 'LEDGER' && (
                <div className="space-y-4 sm:space-y-5">
                  {/* Live BIR Summary Cards (Sales, Expenses, Net VAT Payable, EWT) */}
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 sm:gap-3.5">
                    <div className="flex flex-col justify-between min-w-0 rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-slate-500 truncate">
                          Sales ({monthCover})
                        </span>
                        <span className="text-[11px] tabular-nums-mono leading-snug text-[#0B4DA2] whitespace-nowrap shrink-0">
                          {monthlySalesRows.length} rows
                        </span>
                      </div>
                      <div className="mt-1.5 tabular-nums-mono text-lg sm:text-xl font-bold leading-tight text-slate-900 break-words">
                        ₱{formatAccounting(salesExclVatTotal) === '-' ? '0.00' : formatAccounting(salesExclVatTotal)}
                      </div>
                      <div className="mt-2 space-y-1 border-t border-slate-200/70 pt-1.5 text-[11px] leading-snug tabular-nums-mono">
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>VATable (Net of VAT)</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(salesSummary.netOfVat) === '-' ? '0.00' : formatAccounting(salesSummary.netOfVat)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>Non-VAT</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(salesSummary.nonVatExempt) === '-' ? '0.00' : formatAccounting(salesSummary.nonVatExempt)}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          Excl. Output VAT (12%)
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col justify-between min-w-0 rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-slate-500 truncate">
                          Expenses ({monthCover})
                        </span>
                        <span className="text-[11px] tabular-nums-mono leading-snug text-slate-500 whitespace-nowrap shrink-0">
                          {monthlyExpenseRows.length} rows
                        </span>
                      </div>
                      <div className="mt-1.5 tabular-nums-mono text-lg sm:text-xl font-bold leading-tight text-slate-900 break-words">
                        ₱{formatAccounting(expensesExclVatTotal) === '-' ? '0.00' : formatAccounting(expensesExclVatTotal)}
                      </div>
                      <div className="mt-2 space-y-1 border-t border-slate-200/70 pt-1.5 text-[11px] leading-snug tabular-nums-mono">
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>VATable (Net of VAT)</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(expensesSummary.netOfVat) === '-' ? '0.00' : formatAccounting(expensesSummary.netOfVat)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>Non-VAT</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(expensesSummary.nonVatExempt) === '-' ? '0.00' : formatAccounting(expensesSummary.nonVatExempt)}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          Excl. Input VAT (12%)
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col justify-between min-w-0 rounded-2xl border border-[#BBD6F2] bg-[#EBF3FC]/85 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.12)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-[#0B4DA2]">
                          Net VAT (Out - In)
                        </span>
                        <span className="text-[10px] font-semibold leading-snug text-slate-600 whitespace-nowrap">
                          {client.taxClassification === 'NON_VAT'
                            ? 'Non-VAT'
                            : netVatPayable < 0
                            ? 'Credit'
                            : 'Payable'}
                        </span>
                      </div>
                      <div
                        className={`mt-1.5 tabular-nums-mono text-lg sm:text-xl font-bold leading-tight break-words ${
                          netVatPayable < 0 ? 'text-emerald-700' : 'text-[#0B4DA2]'
                        }`}
                      >
                        {netVatPayable < 0 ? '(Credit) ' : ''}₱
                        {formatAccounting(Math.abs(netVatPayable)) === '-'
                          ? '0.00'
                          : formatAccounting(Math.abs(netVatPayable))}
                      </div>
                      <div className="mt-2 space-y-1 border-t border-[#BBD6F2]/70 pt-1.5 text-[11px] leading-snug tabular-nums-mono">
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>Output VAT</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(salesSummary.vat) === '-' ? '0.00' : formatAccounting(salesSummary.vat)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>Less: Input VAT</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(expensesSummary.vat) === '-' ? '0.00' : formatAccounting(expensesSummary.vat)}
                          </span>
                        </div>
                        {salesSummary.wtVat5 > 0 ? (
                          <div className="flex items-center justify-between gap-2 text-slate-600">
                            <span>Less: 5% Govt VAT</span>
                            <span className="font-semibold text-slate-800">
                              ₱{formatAccounting(salesSummary.wtVat5)}
                            </span>
                          </div>
                        ) : (
                          <div className="text-[10px] text-slate-500">
                            {client.taxClassification === 'NON_VAT'
                              ? 'Non-VAT Taxpayer'
                              : netVatPayable < 0
                              ? 'Excess Input VAT Credit'
                              : 'BIR Form 2550M / 2550Q'}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col justify-between min-w-0 rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl p-3.5 sm:p-4 shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide leading-snug text-slate-500 truncate">
                          Withholding (EWT)
                        </span>
                        <span className="text-[10px] font-semibold leading-snug text-[#0B4DA2] whitespace-nowrap">
                          0619-E / 1601-EQ
                        </span>
                      </div>
                      <div className="mt-1.5 tabular-nums-mono text-lg sm:text-xl font-bold leading-tight text-slate-900 break-words">
                        ₱{formatAccounting(expensesEwtTotal) === '-' ? '0.00' : formatAccounting(expensesEwtTotal)}
                      </div>
                      <div className="mt-2 space-y-1 border-t border-slate-200/70 pt-1.5 text-[11px] leading-snug tabular-nums-mono">
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>Expenses EWT (1/2/5%)</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(expensesEwtTotal) === '-' ? '0.00' : formatAccounting(expensesEwtTotal)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-slate-600">
                          <span>Sales CWT (2307)</span>
                          <span className="font-semibold text-slate-800">
                            ₱{formatAccounting(salesCwtOnly) === '-' ? '0.00' : formatAccounting(salesCwtOnly)}
                          </span>
                        </div>
                        {salesSummary.wtVat5 > 0 && (
                          <div className="flex items-center justify-between gap-2 text-slate-600">
                            <span>Sales 5% Govt VAT</span>
                            <span className="font-semibold text-slate-800">
                              ₱{formatAccounting(salesSummary.wtVat5)}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Toolbar: Sales / Expenses Toggle */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="grid grid-cols-2 w-full sm:w-auto sm:inline-flex rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl p-1 shadow-2xs">
                      {(
                        [
                          { id: 'SALES', label: `SALES (${monthlySalesRows.length})` },
                          { id: 'EXPENSE', label: `EXPENSES (${monthlyExpenseRows.length})` },
                        ] as { id: LedgerEntryKind; label: string }[]
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            userToggledTabRef.current = true;
                            setLedgerTab(tab.id);
                            setEditingRow(null);
                            setNeedsReviewOnly(false);
                          }}
                          className={`inline-flex h-10 sm:h-8 items-center justify-center rounded-xl px-4 text-xs font-semibold leading-normal transition-colors whitespace-nowrap cursor-pointer ${
                            ledgerTab === tab.id
                              ? 'bg-[#0B4DA2] text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-end gap-2">
                      <input
                        ref={csvInputRef}
                        type="file"
                        accept=".xlsx,.xlsm,.csv"
                        onChange={handleLedgerFileImport}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => csvInputRef.current?.click()}
                        disabled={importingFile}
                        title="Import Sales and/or Purchases workbook (.xlsx or .csv)"
                        className="inline-flex h-10 sm:h-9 w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-[#BBD6F2] bg-white/90 px-3.5 text-xs font-semibold leading-normal text-[#0B4DA2] hover:bg-[#E7F0FC] disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
                      >
                        <Upload className="h-3.5 w-3.5 shrink-0" />
                        <span>{importingFile ? 'Importing...' : 'Import Sales / Purchases'}</span>
                      </button>
                      {currentRows.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setConfirmAction('CLEAR_LEDGER')}
                          className="inline-flex h-10 sm:h-9 w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-white/85 px-3.5 text-xs font-semibold leading-normal text-rose-700 hover:bg-rose-50 whitespace-nowrap cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5 shrink-0" />
                          <span>Clear Period</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Month Cover Bar */}
                  <MonthCoverBar
                    mode={taxMode}
                    monthCover={monthCover}
                    yearCover={yearCover}
                    availableYears={availableYears}
                    modeRows={allModeRows}
                    otherModeRows={ledgerTab === 'SALES' ? expenseRows : salesRows}
                    onChangeMonthCover={(m) => {
                      setMonthCover(m);
                      setEditingRow(null);
                      setNeedsReviewOnly(false);
                      setShowComposer(true);
                    }}
                    onChangeYearCover={(y) => {
                      setYearCover(y);
                      setEditingRow(null);
                      setNeedsReviewOnly(false);
                      setShowComposer(true);
                    }}
                    onAddYear={handleAddYear}
                  />

                  {showZeroSalesPurchasesBanner && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#BBD6F2] bg-[#F4F8FD] px-4 py-2.5 text-xs text-slate-800">
                      <span className="font-medium">
                        No Sales entries recorded for <strong>{monthCover}</strong>, but{' '}
                        <strong>{monthlyExpenseRows.length}</strong> Purchases / Expenses{' '}
                        {monthlyExpenseRows.length === 1 ? 'entry exists' : 'entries exist'}.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          userToggledTabRef.current = true;
                          setLedgerTab('EXPENSE');
                          setEditingRow(null);
                          setNeedsReviewOnly(false);
                        }}
                        className="inline-flex h-8 shrink-0 items-center rounded-lg bg-[#0B4DA2] px-3 text-xs font-semibold text-white hover:bg-[#093E85] whitespace-nowrap cursor-pointer"
                      >
                        Switch to Expenses ({monthlyExpenseRows.length})
                      </button>
                    </div>
                  )}

                  {/* Fast BIR Encoder */}
                  {showComposer && (
                    <div ref={composerRef}>
                      <EntryComposer
                        clientKey={`${client.id}-${ledgerTab}`}
                        mode={taxMode}
                        modeLabel={ledgerTab === 'EXPENSE' ? 'EXPENSES' : 'SALES'}
                        coveredMonth={monthCover}
                        coveredYear={yearCover}
                        clientRdoCode={client.rdoCode}
                        onSwitchMode={(nextMode) => {
                          userToggledTabRef.current = true;
                          setLedgerTab(nextMode === 'SALES' ? 'SALES' : 'EXPENSE');
                          setEditingRow(null);
                          setNeedsReviewOnly(false);
                        }}
                        onChangeCoveredMonth={setMonthCover}
                        onChangeCoveredYear={(yr) => {
                          if (!availableYears.includes(yr)) {
                            handleAddYear(yr);
                          }
                          setYearCover(yr);
                        }}
                        accountTitles={accountTitles}
                        knownRows={taxMode === 'SALES' ? salesRows : expenseRows}
                        tinDirectory={tinDirectory}
                        onUpdateAccountTitles={setAccountTitles}
                        autoCalcEnabled={autoCalcEnabled}
                        onToggleAutoCalc={setAutoCalcEnabled}
                        editingRow={editingRow}
                        onCancelEdit={() => setEditingRow(null)}
                        onSaveRows={handleSaveRows}
                      />
                    </div>
                  )}

                  {/* High-Contrast Searchable & Auditable Ledger Table */}
                  <LedgerTable
                    mode={taxMode}
                    entryKindLabel={ledgerTab === 'EXPENSE' ? 'EXPENSES' : ledgerTab}
                    rows={currentRows}
                    monthCover={monthCover}
                    yearCover={yearCover}
                    totalModeRowCount={allModeRows.length}
                    isAdminMode={isAdminMode}
                    onSetAuditStatus={handleSetAuditStatus}
                    onShowAllMonths={() => setMonthCover('ALL')}
                    onEditRow={(row) => {
                      setEditingRow(row);
                      setShowComposer(true);
                      composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }}
                    onDuplicateNextCategory={handleDuplicateNextCategory}
                    onDeleteRow={handleDeleteRow}
                    onFixMathRow={handleFixMathRow}
                    onComputeActualRow={handleComputeActualRow}
                    onStartNewEntry={() => {
                      setEditingRow(null);
                      setShowComposer(true);
                      composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }}
                    onImportCsvClick={() => csvInputRef.current?.click()}
                    needsReviewOnly={needsReviewOnly}
                    onToggleNeedsReviewOnly={setNeedsReviewOnly}
                  />
                </div>
              )}

              {section === 'ANALYTICS' && (
                <div className="space-y-4">
                  <MonthCoverBar
                    mode={taxMode}
                    monthCover={monthCover}
                    yearCover={yearCover}
                    availableYears={availableYears}
                    modeRows={allModeRows}
                    otherModeRows={ledgerTab === 'SALES' ? expenseRows : salesRows}
                    onChangeMonthCover={setMonthCover}
                    onChangeYearCover={setYearCover}
                    onAddYear={handleAddYear}
                  />
                  <ErrorBoundary variant="inline" label="Monthly Analytics">
                    <Suspense
                      fallback={
                        <div className="rounded-2xl border border-white/90 bg-white/80 p-10 text-center text-xs text-slate-500">
                          Loading analytics dashboard...
                        </div>
                      }
                    >
                      <AnalyticsDashboard
                        activeMode={taxMode}
                        salesRows={salesRows}
                        purchasesRows={expenseRows}
                        monthCover={monthCover}
                        yearCover={yearCover}
                        onSelectMonthCover={setMonthCover}
                        onInspectFlaggedRows={(targetMode) => {
                          userToggledTabRef.current = true;
                          setLedgerTab(targetMode === 'SALES' ? 'SALES' : 'EXPENSE');
                          setNeedsReviewOnly(true);
                          setSection('LEDGER');
                        }}
                      />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              )}
            </>
          )}
          <LegalFooter compact />
        </main>
      </div>

      {/* Fixed Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Workspace mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-200/90 bg-white/95 backdrop-blur-xl px-2 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            onClick={() => setSection('LEDGER')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight transition-colors cursor-pointer ${
              section === 'LEDGER'
                ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <BookOpen className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">Ledger</span>
          </button>

          <button
            type="button"
            onClick={() => setSection('ANALYTICS')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight transition-colors cursor-pointer ${
              section === 'ANALYTICS'
                ? 'bg-[#E7F0FC] text-[#0B4DA2]'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <BarChart3 className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">Analytics</span>
          </button>

          <button
            type="button"
            onClick={() => setExportModalFormat('XLSX')}
            className="flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold leading-tight text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-[#0B4DA2]" />
            <span className="whitespace-nowrap">Export</span>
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

      {/* Mobile Account, Cloud Sync & Directory Sheet */}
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
                <div className="font-display text-sm font-bold leading-snug text-slate-900 break-words">
                  {client.companyName}
                </div>
                <div className="mt-0.5 font-mono text-[11px] leading-normal text-slate-500">
                  TIN: {client.tin || 'Unset'} {client.rdoCode ? `· RDO ${client.rdoCode}` : ''}
                </div>
                <div className="mt-1.5 text-xs leading-normal text-slate-600 break-all">
                  {user?.email}
                </div>
                <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[#0B4DA2]">
                  {isCloudSyncMode || isSupabaseMode ? (
                    <>
                      <Cloud className="h-3.5 w-3.5 shrink-0" />
                      <span>{user?.role} · {isSupabaseMode ? 'Supabase Sync' : 'Cloud Sync'}</span>
                    </>
                  ) : (
                    <span>Role: {user?.role} · Browser Sync</span>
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
              {isAdminMode && onBackToAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileAccountOpen(false);
                    onBackToAdmin();
                  }}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  <ArrowLeft className="h-4 w-4 shrink-0" />
                  <span>
                    {user?.role === 'staff' ? 'Back to Staff Directory' : 'Back to Admin Directory'}
                  </span>
                </button>
              )}

              {!isAdminMode && user && (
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

      {/* Export Month Modal */}
      {exportModalFormat !== null && (
        <ErrorBoundary variant="inline" label="Export Modal">
          <Suspense fallback={null}>
            <ExportMonthModal
              isOpen={true}
              initialFormat={exportModalFormat}
              initialMode={taxMode}
              activeMonthCover={monthCover}
              activeYearCover={yearCover}
              availableYears={availableYears}
              clientSlug={client.slug}
              clientName={client.companyName}
              salesRows={salesRows}
              purchasesRows={expenseRows}
              onClose={() => setExportModalFormat(null)}
              onExecuteExport={handleExecuteExport}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Confirmation Dialog */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-2xl border-2 border-white bg-white p-5 shadow-2xl">
            <h3 className="font-display text-sm font-bold leading-snug text-slate-900">
              Clear {ledgerTab === 'EXPENSE' ? 'EXPENSES' : 'SALES'} rows for {monthCover}?
            </h3>
            <p className="mt-1.5 text-xs leading-normal text-slate-600">
              Removes {currentRows.length} entries from {monthCover}. Other periods remain untouched.
            </p>
            <div className="mt-4 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmModalAction()}
                className="inline-flex h-10 sm:h-9 items-center justify-center rounded-xl px-3.5 text-xs font-semibold text-white cursor-pointer bg-rose-600 hover:bg-rose-700"
              >
                Clear Rows
              </button>
            </div>
          </div>
        </div>
      )}

      {!isAdminMode && user && showChangePassword && (
        <ErrorBoundary variant="inline" label="Change Password">
          <ChangePasswordModal
            isOpen={true}
            userId={user.id}
            usernameLabel={user.email}
            onClose={() => setShowChangePassword(false)}
            onSuccess={(msg) => showToast(msg)}
          />
        </ErrorBoundary>
      )}

      {/* Toast */}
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
