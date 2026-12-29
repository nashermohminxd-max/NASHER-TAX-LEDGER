import React, { useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  CopyPlus,
  Edit3,
  FileSpreadsheet,
  Filter,
  Flag,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import type {
  AuditStatus,
  EntityType,
  LedgerMode,
  LedgerRow,
  PayeeClassification,
  TransactionCategory,
  YesNo,
} from '../types/tax';
import {
  auditRow,
  computeLedgerTotals,
  findDuplicateCompositeKeys,
  formatAccounting,
  getRowExpectedActual,
  sortMonthsChronologically,
} from '../utils/taxEngine';

interface LedgerTableProps {
  mode: LedgerMode;
  entryKindLabel?: string;
  rows: LedgerRow[];
  monthCover: string;
  yearCover: string;
  totalModeRowCount: number;
  isAdminMode?: boolean;
  onSetAuditStatus?: (rowId: string, status: AuditStatus) => void;
  onShowAllMonths: () => void;
  onEditRow: (row: LedgerRow) => void;
  onDuplicateNextCategory: (row: LedgerRow) => void;
  onDeleteRow: (id: string) => void;
  onFixMathRow: (row: LedgerRow) => void;
  onComputeActualRow: (row: LedgerRow) => void;
  onStartNewEntry: () => void;
  onImportCsvClick: () => void;
  needsReviewOnly: boolean;
  onToggleNeedsReviewOnly: (val: boolean) => void;
}

export const LedgerTable: React.FC<LedgerTableProps> = ({
  mode,
  entryKindLabel,
  rows,
  monthCover,
  yearCover,
  isAdminMode = false,
  onSetAuditStatus,
  onEditRow,
  onDuplicateNextCategory,
  onDeleteRow,
  onFixMathRow,
  onComputeActualRow,
  onImportCsvClick,
  needsReviewOnly,
  onToggleNeedsReviewOnly,
}) => {
  const displayModeName = entryKindLabel ?? mode;
  const [searchQuery, setSearchQuery] = useState('');
  const [monthFilter, setMonthFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TransactionCategory>('ALL');
  const [entityFilter, setEntityFilter] = useState<'ALL' | EntityType>('ALL');
  const [classFilter, setClassFilter] = useState<'ALL' | PayeeClassification>('ALL');
  const [agentFilter, setAgentFilter] = useState<'ALL' | YesNo>('ALL');
  const [mobileView, setMobileView] = useState<'CARDS' | 'GRID'>('CARDS');

  const entityHeader = mode === 'SALES' ? 'PAYOR' : 'PAYEE/SUPPLIER';

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    rows.forEach((r) => {
      if (r.month.trim()) set.add(r.month.trim().toUpperCase());
    });
    return sortMonthsChronologically(Array.from(set));
  }, [rows]);

  const effectiveMonthFilter = monthCover === 'ALL' ? monthFilter : 'ALL';

  const duplicateIds = useMemo(() => findDuplicateCompositeKeys(rows), [rows]);

  const rowAudits = useMemo(() => {
    const map = new Map<string, ReturnType<typeof auditRow>>();
    rows.forEach((r) => {
      const issues = [...auditRow(r, mode)];
      if (duplicateIds.has(r.id)) {
        issues.push({
          code: 'DUPLICATE_REF',
          severity: 'warning',
          field: 'referenceNo',
          message: 'Possible duplicate (same TIN + Ref No. + Date).',
          canAutoFix: false,
        });
      }
      map.set(r.id, issues);
    });
    return map;
  }, [rows, mode, duplicateIds]);

  const totalFlagged = useMemo(() => {
    let count = 0;
    rowAudits.forEach((issues) => {
      if (issues.length > 0) count++;
    });
    return count;
  }, [rowAudits]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (effectiveMonthFilter !== 'ALL' && r.month.toUpperCase() !== effectiveMonthFilter) return false;
      if (categoryFilter !== 'ALL' && r.category !== categoryFilter) return false;
      if (mode === 'SALES' && entityFilter !== 'ALL' && r.privateOrGovt !== entityFilter) return false;
      if (mode === 'PURCHASES' && classFilter !== 'ALL' && (r.payeeClassification ?? 'N/A') !== classFilter) return false;
      if (mode === 'PURCHASES' && agentFilter !== 'ALL' && (r.withholdingAgent ?? 'NO') !== agentFilter) return false;
      if (needsReviewOnly && (rowAudits.get(r.id)?.length ?? 0) === 0) return false;
      if (q) {
        const hay = `${r.date} ${r.month} ${r.branchTradeName} ${r.payor} ${r.tin} ${r.address} ${r.address2 ?? ''} ${r.remarks} ${r.particular ?? ''} ${r.accountTitle ?? ''} ${r.referenceNo ?? ''} ${r.supportingDocs ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    rows,
    mode,
    searchQuery,
    effectiveMonthFilter,
    categoryFilter,
    entityFilter,
    classFilter,
    agentFilter,
    needsReviewOnly,
    rowAudits,
  ]);

  const filteredTotals = useMemo(() => computeLedgerTotals(filteredRows, mode), [filteredRows, mode]);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const shouldVirtualize = filteredRows.length > 50;
  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? filteredRows.length : 0,
    getScrollElement: () => tableScrollRef.current,
    estimateSize: () => 44,
    overscan: 12,
  });
  const virtualItems = shouldVirtualize ? rowVirtualizer.getVirtualItems() : [];
  const paddingTop =
    shouldVirtualize && virtualItems.length > 0 ? virtualItems[0].start : 0;
  const paddingBottom =
    shouldVirtualize && virtualItems.length > 0
      ? rowVirtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end
      : 0;
  const visibleRows = useMemo(
    () =>
      shouldVirtualize
        ? virtualItems.map((vi) => filteredRows[vi.index]).filter(Boolean)
        : filteredRows,
    [filteredRows, shouldVirtualize, virtualItems]
  );

  const clearFilters = () => {
    setSearchQuery('');
    setMonthFilter('ALL');
    setCategoryFilter('ALL');
    setEntityFilter('ALL');
    setClassFilter('ALL');
    setAgentFilter('ALL');
    onToggleNeedsReviewOnly(false);
  };

  const hasActiveFilters =
    searchQuery !== '' ||
    effectiveMonthFilter !== 'ALL' ||
    categoryFilter !== 'ALL' ||
    (mode === 'SALES' && entityFilter !== 'ALL') ||
    (mode === 'PURCHASES' && (classFilter !== 'ALL' || agentFilter !== 'ALL')) ||
    needsReviewOnly;

  const categoryFilterOptions: ('ALL' | TransactionCategory)[] =
    mode === 'PURCHASES'
      ? ['ALL', 'N/A', 'GOODS', 'SERVICES', 'RENTAL']
      : ['ALL', 'GOODS', 'SERVICES', 'RENTAL'];

  return (
    <section className="rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl overflow-hidden shadow-[0_8px_28px_-12px_rgba(11,77,162,0.1)]">
      {/* Filter Toolbar */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between border-b border-slate-200/70 px-4 sm:px-5 py-3.5">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 flex-1 min-w-0">
          <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[200px] sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                mode === 'PURCHASES'
                  ? 'Search payee, TIN, ref no., particular, account...'
                  : 'Search payor, TIN, branch, remarks...'
              }
              className="h-10 sm:h-9 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs leading-normal text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
            />
          </div>

          {monthCover === 'ALL' && (
            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Filter by month"
              className="h-10 sm:h-9 w-full sm:w-auto rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium leading-normal text-slate-700 focus:border-blue-600 focus:outline-none"
            >
              <option value="ALL">All Months</option>
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}

          <div
            className={`grid w-full sm:w-auto sm:inline-flex rounded-lg bg-slate-100 p-0.5 h-10 sm:h-9 ${
              categoryFilterOptions.length === 5 ? 'grid-cols-5' : 'grid-cols-4'
            }`}
          >
            {categoryFilterOptions.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`inline-flex h-full items-center justify-center rounded-md px-1.5 sm:px-2.5 text-[11px] sm:text-xs font-medium leading-none transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  categoryFilter === cat
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat === 'ALL' ? 'All' : cat}
              </button>
            ))}
          </div>

          {mode === 'SALES' ? (
            <div className="grid w-full sm:w-auto sm:inline-flex grid-cols-3 rounded-lg bg-slate-100 p-0.5 h-10 sm:h-9">
              {(['ALL', 'PRIVATE', 'GOVT'] as const).map((ent) => (
                <button
                  key={ent}
                  type="button"
                  onClick={() => setEntityFilter(ent)}
                  className={`inline-flex h-full items-center justify-center rounded-md px-2 sm:px-2.5 text-[11px] sm:text-xs font-medium leading-none transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    entityFilter === ent
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {ent === 'ALL' ? 'All Entities' : ent}
                </button>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value as 'ALL' | PayeeClassification)}
                aria-label="Filter by classification"
                className="h-10 sm:h-9 w-full sm:w-auto rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium leading-normal text-slate-700 focus:border-blue-600 focus:outline-none"
              >
                <option value="ALL">All Classifications</option>
                <option value="N/A">N/A</option>
                <option value="INDIVIDUAL">INDIVIDUAL</option>
                <option value="CORP">CORP</option>
              </select>

              <select
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value as 'ALL' | YesNo)}
                aria-label="Filter by withholding agent"
                className="h-10 sm:h-9 w-full sm:w-auto rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium leading-normal text-slate-700 focus:border-blue-600 focus:outline-none"
              >
                <option value="ALL">WHT Agent: All</option>
                <option value="YES">WHT Agent: YES</option>
                <option value="NO">WHT Agent: NO</option>
              </select>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onToggleNeedsReviewOnly(!needsReviewOnly)}
              className={`inline-flex h-10 sm:h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold leading-normal transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                needsReviewOnly
                  ? 'border-amber-400 bg-amber-50 text-amber-900'
                  : totalFlagged > 0
                  ? 'border-amber-200 bg-amber-50/60 text-amber-800 hover:bg-amber-100'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Filter className="h-3.5 w-3.5 shrink-0" />
              <span>Needs Review ({totalFlagged})</span>
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex h-10 sm:h-9 items-center rounded-lg px-2.5 text-xs font-medium leading-normal text-blue-700 hover:bg-blue-50 whitespace-nowrap cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>

          {/* Mobile View Switcher */}
          <div className="inline-flex md:hidden h-10 rounded-lg bg-slate-100 p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setMobileView('CARDS')}
              className={`inline-flex h-full items-center justify-center rounded-md px-3 text-xs font-medium whitespace-nowrap ${
                mobileView === 'CARDS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Cards
            </button>
            <button
              type="button"
              onClick={() => setMobileView('GRID')}
              className={`inline-flex h-full items-center justify-center rounded-md px-3 text-xs font-medium whitespace-nowrap ${
                mobileView === 'GRID' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Full Grid
            </button>
          </div>
        </div>
      </div>

      {/* Empty States */}
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <FileSpreadsheet className="h-10 w-10 text-slate-300" />
          <h3 className="mt-3 font-display text-base font-semibold text-slate-900">
            {monthCover !== 'ALL'
              ? `No ${displayModeName.toLowerCase()} transactions for ${monthCover}${yearCover !== 'ALL' ? ` ${yearCover}` : ''}`
              : `No ${displayModeName.toLowerCase()} transactions recorded yet`}
          </h3>
          <button
            type="button"
            onClick={onImportCsvClick}
            className="mt-4 inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-[#BBD6F2] bg-[#F4F8FD] px-3.5 text-xs font-semibold leading-normal text-[#0B4DA2] hover:bg-[#E7F0FC] transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5 shrink-0" />
            <span>Import Sales / Purchases (.xlsx / .csv)</span>
          </button>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
          <Search className="h-8 w-8 text-slate-300" />
          <h3 className="mt-3 font-display text-sm font-semibold text-slate-900">
            No matching rows found
          </h3>
          <p className="mt-1 text-xs text-slate-500">
            Adjust your search query, month, or audit filter to view ledger entries.
          </p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-4 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Clear All Filters
          </button>
        </div>
      ) : (
        <>
          {/* Mobile Cards View */}
          {mobileView === 'CARDS' && (
            <div className="divide-y divide-slate-200 md:hidden">
              {filteredRows.map((row) => {
                const issues = rowAudits.get(row.id) ?? [];
                const hasMathFix = issues.some((i) => i.canAutoFix);
                const expectedActual = getRowExpectedActual(row, mode);
                return (
                  <div key={row.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-xs leading-normal text-slate-500 break-words">
                          <span className="tabular-nums-mono font-medium text-slate-700">{row.date || '-'}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{row.month || '-'}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="font-semibold text-slate-700">{row.category}</span>
                          <span aria-hidden="true"> · </span>
                          <span>
                            {mode === 'SALES'
                              ? row.privateOrGovt
                              : `${row.payeeClassification ?? 'N/A'} · WHT ${row.withholdingAgent ?? 'NO'}`}
                          </span>
                        </div>
                        <div className="mt-0.5 font-display text-sm font-semibold leading-snug text-slate-900 break-words">
                          {row.payor || '(Missing Name)'}
                        </div>
                        <div className="text-xs leading-normal text-slate-500 break-words">
                          {row.branchTradeName && <span>{row.branchTradeName} · </span>}
                          <span className="tabular-nums-mono">{row.tin || 'No TIN'}</span>
                        </div>
                        {(row.address || row.address2) && (
                          <div className="mt-0.5 text-[11px] leading-normal text-slate-500 break-words">
                            {[row.address, row.address2].filter(Boolean).join(', ')}
                          </div>
                        )}
                        {mode === 'PURCHASES' && (row.accountTitle || row.particular) && (
                          <div className="mt-1 text-xs leading-normal text-slate-700 break-words">
                            <span className="font-semibold">{row.accountTitle || '-'}</span>
                            {row.particular && <span> · {row.particular}</span>}
                          </div>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[11px] leading-normal text-slate-500">TOTAL</div>
                        <div className="tabular-nums-mono text-sm font-bold leading-normal text-slate-900">
                          {formatAccounting(row.total)}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2.5 text-xs">
                      <div>
                        <div className="text-[10px] text-slate-500">NET OF VAT</div>
                        <div className="tabular-nums-mono font-medium text-slate-800">{formatAccounting(row.netOfVat)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">VAT</div>
                        <div className="tabular-nums-mono font-medium text-slate-800">{formatAccounting(row.vat)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">
                          {mode === 'SALES' ? 'ACTUAL' : 'NET PAYABLE'}
                        </div>
                        <div className="tabular-nums-mono font-semibold text-slate-900">
                          {formatAccounting(mode === 'SALES' ? row.actual : expectedActual)}
                        </div>
                      </div>
                    </div>

                    {issues.length > 0 && (
                      <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                        {issues.map((iss) => iss.message).join(' · ')}
                      </div>
                    )}

                    {row.auditStatus && row.auditStatus !== 'PENDING' && (
                      <div className="text-[11px] font-semibold">
                        <span
                          className={
                            row.auditStatus === 'APPROVED' ? 'text-emerald-700' : 'text-rose-700'
                          }
                        >
                          CPA Review: {row.auditStatus}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      {hasMathFix && (
                        <button
                          type="button"
                          onClick={() => onFixMathRow(row)}
                          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-medium leading-normal text-amber-900 whitespace-nowrap"
                        >
                          <Wrench className="h-3.5 w-3.5 shrink-0" />
                          <span>Fix Math</span>
                        </button>
                      )}
                      {mode === 'SALES' && row.actual === null && expectedActual !== null && (
                        <button
                          type="button"
                          onClick={() => onComputeActualRow(row)}
                          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-medium leading-normal text-blue-700 whitespace-nowrap"
                        >
                          <Calculator className="h-3.5 w-3.5 shrink-0" />
                          <span>Set Actual</span>
                        </button>
                      )}
                      {isAdminMode && onSetAuditStatus && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              onSetAuditStatus(
                                row.id,
                                row.auditStatus === 'APPROVED' ? 'PENDING' : 'APPROVED'
                              )
                            }
                            className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-medium leading-normal whitespace-nowrap ${
                              row.auditStatus === 'APPROVED'
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                : 'border-slate-200 bg-white text-slate-700'
                            }`}
                          >
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                            <span>{row.auditStatus === 'APPROVED' ? 'Approved' : 'Approve'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onSetAuditStatus(
                                row.id,
                                row.auditStatus === 'FLAGGED' ? 'PENDING' : 'FLAGGED'
                              )
                            }
                            className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-medium leading-normal whitespace-nowrap ${
                              row.auditStatus === 'FLAGGED'
                                ? 'border-rose-300 bg-rose-50 text-rose-800'
                                : 'border-slate-200 bg-white text-slate-700'
                            }`}
                          >
                            <Flag className="h-3.5 w-3.5 shrink-0" />
                            <span>{row.auditStatus === 'FLAGGED' ? 'Flagged' : 'Flag'}</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => onDuplicateNextCategory(row)}
                        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium leading-normal text-slate-700 whitespace-nowrap"
                      >
                        <CopyPlus className="h-3.5 w-3.5 shrink-0" />
                        <span>Next Cat</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditRow(row)}
                        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium leading-normal text-slate-700 whitespace-nowrap"
                      >
                        <Edit3 className="h-3.5 w-3.5 shrink-0" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteRow(row.id)}
                        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-xs font-medium leading-normal text-red-700 whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Desktop & Grid View */}
          <div
            ref={tableScrollRef}
            className={`${mobileView === 'CARDS' ? 'hidden md:block' : 'block'} overflow-auto max-h-[68vh] ledger-scroll`}
          >
            {mode === 'PURCHASES' ? (
              /* EXACT 22-COLUMN PURCHASES SCHEMA (WITH TWO ADDRESS COLUMNS) */
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  {/* Row 1: PURCHASES (19 cols) | WITHHOLDING TAX (3 cols) */}
                  <tr className="bg-white text-slate-950">
                    <th
                      colSpan={19}
                      className="border border-slate-400 px-3 py-2 text-center text-sm font-bold tracking-wide"
                    >
                      {displayModeName}
                    </th>
                    <th
                      colSpan={3}
                      className="border border-slate-400 px-3 py-1.5 text-center text-xs font-bold tracking-wide"
                    >
                      WITHHOLDING TAX
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-slate-400 bg-slate-50 px-3 py-2 text-center text-[11px] font-bold tracking-wide align-middle"
                    >
                      ACTIONS
                    </th>
                  </tr>

                  {/* Row 2: Cols 1-19 vertically merged (rowSpan=2), Cols 20-22 GOODS / SERVICES / RENTAL */}
                  <tr className="bg-white text-slate-950">
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      DATE
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      MONTH
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      BRANCH/ TRADE NAME
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      PAYEE/SUPPLIER
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom min-w-[170px] leading-normal">
                      CLASSIFICATION OF PAYEE/SUPPLIER (N/A, INDIVIDUAL OR CORP)
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      TIN
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap leading-normal">
                      ADDRESS<br />(BRGY / MUN.)
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap leading-normal">
                      ADDRESS<br />(CITY / DIST.)
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      SUPPORTING DOCS
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      REFERENCE NO.
                    </th>
                    <th
                      rowSpan={2}
                      style={{ backgroundColor: '#FFFF00' }}
                      className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold text-black align-bottom whitespace-nowrap"
                    >
                      PARTICULAR
                    </th>
                    <th
                      rowSpan={2}
                      style={{ backgroundColor: '#FFFF00' }}
                      className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold text-black align-bottom whitespace-nowrap"
                    >
                      ACCOUNT TITLE
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      N/A, GOODS, SERVICES OR RENTAL
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom min-w-[130px] leading-normal">
                      WITHHOLDING AGENT (YES OR NO)
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      NON-VAT/VAT EXEMPT
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      GROSS OF VAT
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      NET OF VAT
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      VAT
                    </th>
                    <th rowSpan={2} className="border border-slate-400 px-2.5 py-2 text-center text-[11px] font-bold align-bottom whitespace-nowrap">
                      TOTAL
                    </th>
                    <th className="border border-slate-400 px-2.5 py-1.5 text-center text-[11px] font-bold whitespace-nowrap">
                      GOODS
                    </th>
                    <th className="border border-slate-400 px-2.5 py-1.5 text-center text-[11px] font-bold whitespace-nowrap">
                      SERVICES
                    </th>
                    <th className="border border-slate-400 px-2.5 py-1.5 text-center text-[11px] font-bold whitespace-nowrap">
                      RENTAL
                    </th>
                  </tr>

                  {/* Row 3: 1% | 2% | 5% */}
                  <tr className="bg-white text-slate-950">
                    <th className="border border-slate-400 px-2.5 py-1.5 text-center text-[11px] font-bold whitespace-nowrap">
                      1%
                    </th>
                    <th className="border border-slate-400 px-2.5 py-1.5 text-center text-[11px] font-bold whitespace-nowrap">
                      2%
                    </th>
                    <th className="border border-slate-400 px-2.5 py-1.5 text-center text-[11px] font-bold whitespace-nowrap">
                      5%
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-200">
                  {paddingTop > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={23} style={{ height: paddingTop, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {visibleRows.map((row) => {
                    const issues = rowAudits.get(row.id) ?? [];
                    const hasError = issues.some((i) => i.severity === 'error');
                    const hasMathFix = issues.some((i) => i.canAutoFix);

                    return (
                      <tr
                        key={row.id}
                        className={`transition-colors hover:bg-blue-50/40 ${
                          issues.length > 0 ? 'bg-amber-50/35' : 'bg-white'
                        }`}
                      >
                        <td className="px-2.5 py-2.5 tabular-nums-mono whitespace-nowrap leading-normal text-slate-800">
                          {row.date || '-'}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap leading-normal font-medium text-slate-700">
                          {row.month || '-'}
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-700" title={row.branchTradeName}>
                          <div className="max-w-[140px] truncate leading-normal">
                            {row.branchTradeName || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 font-medium text-slate-900" title={row.payor}>
                          <div className="max-w-[190px] truncate leading-normal">
                            {row.payor || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap leading-normal text-slate-700">
                          <div className="flex items-center justify-between gap-2">
                            <span>{row.payeeClassification ?? 'N/A'}</span>
                            <button
                              type="button"
                              onClick={() => onDeleteRow(row.id)}
                              title="Delete entry"
                              className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {row.tin || '-'}
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-600" title={row.address}>
                          <div className="max-w-[170px] truncate leading-normal">
                            {row.address || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-600" title={row.address2 ?? ''}>
                          <div className="max-w-[150px] truncate leading-normal">
                            {row.address2 || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap leading-normal text-slate-700">
                          {row.supportingDocs || '-'}
                        </td>
                        <td className="px-2.5 py-2.5 tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {row.referenceNo || '-'}
                        </td>
                        <td className="bg-amber-50/30 px-2.5 py-2.5 text-slate-800" title={row.particular}>
                          <div className="max-w-[190px] truncate leading-normal">
                            {row.particular || '-'}
                          </div>
                        </td>
                        <td className="bg-amber-50/30 px-2.5 py-2.5 font-medium text-slate-900" title={row.accountTitle}>
                          <div className="max-w-[150px] truncate leading-normal">
                            {row.accountTitle || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap leading-normal font-medium text-slate-800">
                          {row.category}
                        </td>
                        <td className="border-r border-slate-200 px-2.5 py-2.5 whitespace-nowrap leading-normal font-semibold text-slate-700">
                          {row.withholdingAgent ?? 'NO'}
                        </td>

                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-800">
                          {formatAccounting(row.nonVatExempt)}
                        </td>
                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-800">
                          {formatAccounting(row.grossOfVat)}
                        </td>
                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.netOfVat)}
                        </td>
                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.vat)}
                        </td>
                        <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal font-semibold text-slate-900">
                          {formatAccounting(row.total)}
                        </td>

                        <td className="bg-slate-50/50 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.wtGoods1)}
                        </td>
                        <td className="bg-slate-50/50 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.wtServices2)}
                        </td>
                        <td className="border-r border-slate-200 bg-slate-50/50 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.wtRental5)}
                        </td>

                        {/* Actions & Audit */}
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1">
                            {issues.length > 0 ? (
                              <span
                                title={issues.map((i) => i.message).join('\n')}
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium leading-normal ${
                                  hasError ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>{issues.length}</span>
                              </span>
                            ) : (
                              <span title="Audit passed" className="inline-flex items-center justify-center text-emerald-600 px-1">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              </span>
                            )}

                            {hasMathFix && (
                              <button
                                type="button"
                                onClick={() => onFixMathRow(row)}
                                title="Auto-fix VAT & Withholding Tax math"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-amber-700 hover:bg-amber-100 cursor-pointer"
                              >
                                <Wrench className="h-3.5 w-3.5" />
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => onDuplicateNextCategory(row)}
                              title="Duplicate Row (Next Category)"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-blue-700 cursor-pointer"
                            >
                              <CopyPlus className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onEditRow(row)}
                              title="Edit row"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>

                            {isAdminMode && onSetAuditStatus && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onSetAuditStatus(row.id, row.auditStatus === 'APPROVED' ? 'PENDING' : 'APPROVED')}
                                  title={row.auditStatus === 'APPROVED' ? 'Approved (click to revert)' : 'Approve entry'}
                                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer ${
                                    row.auditStatus === 'APPROVED'
                                      ? 'bg-emerald-100 text-emerald-700'
                                      : 'text-slate-400 hover:bg-emerald-50 hover:text-emerald-700'
                                  }`}
                                >
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onSetAuditStatus(row.id, row.auditStatus === 'FLAGGED' ? 'PENDING' : 'FLAGGED')}
                                  title={row.auditStatus === 'FLAGGED' ? 'Flagged (click to unflag)' : 'Flag entry for client'}
                                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer ${
                                    row.auditStatus === 'FLAGGED'
                                      ? 'bg-rose-100 text-rose-700'
                                      : 'text-slate-400 hover:bg-rose-50 hover:text-rose-700'
                                  }`}
                                >
                                  <Flag className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}

                            {!isAdminMode && row.auditStatus && row.auditStatus !== 'PENDING' && (
                              <span
                                className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold leading-normal ${
                                  row.auditStatus === 'APPROVED'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {row.auditStatus}
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={() => onDeleteRow(row.id)}
                              title="Delete row"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {paddingBottom > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={23} style={{ height: paddingBottom, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>

                <tfoot>
                  <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold text-slate-900">
                    <td colSpan={14} className="border-r border-slate-200 px-3 py-2.5 text-xs">
                      TOTAL ({filteredTotals.rowCount} {filteredTotals.rowCount === 1 ? 'row' : 'rows'})
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.nonVatExempt)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.grossOfVat)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.netOfVat)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.vat)}
                    </td>
                    <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.total)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.wtGoods1)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.wtServices2)}
                    </td>
                    <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.wtRental5)}
                    </td>
                    <td className="px-2.5 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      Net Payable: <span className="tabular-nums-mono font-semibold text-slate-900">{formatAccounting(filteredTotals.expectedNet)}</span>
                    </td>
                  </tr>
                </tfoot>
              </table>
            ) : (
              /* EXACT 20-COLUMN SALES SCHEMA (WITH TWO ADDRESS COLUMNS) */
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-[#0B4DA2] text-white">
                    <th colSpan={9} className="border-r border-white/20 px-3 py-2 text-[11px] font-semibold tracking-wide">
                      SALES LEDGER RECORD
                    </th>
                    <th colSpan={5} className="border-r border-white/20 px-3 py-2 text-center text-[11px] font-semibold tracking-wide">
                      VAT &amp; EXEMPT BREAKDOWN
                    </th>
                    <th colSpan={4} className="border-r border-white/20 bg-[#093D82] px-3 py-2 text-center text-[11px] font-semibold tracking-wide">
                      WITHHOLDING TAX
                    </th>
                    <th className="border-r border-white/20 px-3 py-2 text-right text-[11px] font-semibold tracking-wide">
                      ACTUAL
                    </th>
                    <th className="border-r border-white/20 px-3 py-2 text-[11px] font-semibold tracking-wide">
                      REMARKS
                    </th>
                    <th className="px-3 py-2 text-center text-[11px] font-semibold tracking-wide">
                      ACTIONS
                    </th>
                  </tr>

                  <tr className="bg-[#F4F8FD] text-slate-700 border-b border-slate-200">
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">DATE</th>
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">MONTH</th>
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">BRANCH/ TRADE NAME</th>
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">{entityHeader}</th>
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">TIN</th>
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">BRGY / MUNICIPALITY</th>
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">CITY / DISTRICT</th>
                    <th className="px-2.5 py-2 font-semibold whitespace-nowrap">GOODS, SERVICES OR RENTAL</th>
                    <th className="border-r border-slate-200 px-2.5 py-2 font-semibold whitespace-nowrap">PRIVATE OR GOVT</th>
                    <th className="px-2.5 py-2 text-right font-semibold whitespace-nowrap">NON-VAT/VAT EXEMPT</th>
                    <th className="px-2.5 py-2 text-right font-semibold whitespace-nowrap">GROSS OF VAT</th>
                    <th className="px-2.5 py-2 text-right font-semibold whitespace-nowrap">NET OF VAT</th>
                    <th className="px-2.5 py-2 text-right font-semibold whitespace-nowrap">VAT</th>
                    <th className="border-r border-slate-200 px-2.5 py-2 text-right font-semibold whitespace-nowrap">TOTAL</th>
                    <th className="bg-slate-50 px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                      GOODS <span className="text-slate-500">(1%)</span>
                    </th>
                    <th className="bg-slate-50 px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                      SERVICES <span className="text-slate-500">(2%)</span>
                    </th>
                    <th className="bg-slate-50 px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                      RENTAL <span className="text-slate-500">(5%)</span>
                    </th>
                    <th className="border-r border-slate-200 bg-slate-50 px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                      VAT <span className="text-slate-500">(5%)</span>
                    </th>
                    <th className="border-r border-slate-200 px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                      COLLECTED
                    </th>
                    <th className="border-r border-slate-200 px-2.5 py-2 font-semibold whitespace-nowrap">NOTES</th>
                    <th className="px-2.5 py-2 text-center font-semibold whitespace-nowrap">AUDIT &amp; TOOLS</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-200">
                  {paddingTop > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={21} style={{ height: paddingTop, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {visibleRows.map((row) => {
                    const issues = rowAudits.get(row.id) ?? [];
                    const hasError = issues.some((i) => i.severity === 'error');
                    const hasMathFix = issues.some((i) => i.canAutoFix);
                    const expectedActual = getRowExpectedActual(row, 'SALES');

                    return (
                      <tr
                        key={row.id}
                        className={`transition-colors hover:bg-blue-50/40 ${
                          issues.length > 0 ? 'bg-amber-50/35' : 'bg-white'
                        }`}
                      >
                        <td className="px-2.5 py-2.5 tabular-nums-mono whitespace-nowrap leading-normal text-slate-800">
                          {row.date || '-'}
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap leading-normal font-medium text-slate-700">
                          {row.month || '-'}
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-700" title={row.branchTradeName}>
                          <div className="max-w-[140px] truncate leading-normal">
                            {row.branchTradeName || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 font-medium text-slate-900" title={row.payor}>
                          <div className="max-w-[200px] truncate leading-normal">
                            {row.payor || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {row.tin || '-'}
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-600" title={row.address}>
                          <div className="max-w-[170px] truncate leading-normal">
                            {row.address || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 text-slate-600" title={row.address2 ?? ''}>
                          <div className="max-w-[150px] truncate leading-normal">
                            {row.address2 || '-'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap leading-normal font-medium text-slate-800">
                          {row.category}
                        </td>
                        <td className="border-r border-slate-200 px-2.5 py-2.5 whitespace-nowrap leading-normal font-medium text-slate-700">
                          {row.privateOrGovt}
                        </td>

                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-800">
                          {formatAccounting(row.nonVatExempt)}
                        </td>
                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-800">
                          {formatAccounting(row.grossOfVat)}
                        </td>
                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.netOfVat)}
                        </td>
                        <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.vat)}
                        </td>
                        <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal font-semibold text-slate-900">
                          {formatAccounting(row.total)}
                        </td>

                        <td className="bg-slate-50/50 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.wtGoods1)}
                        </td>
                        <td className="bg-slate-50/50 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.wtServices2)}
                        </td>
                        <td className="bg-slate-50/50 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.wtRental5)}
                        </td>
                        <td className="border-r border-slate-200 bg-slate-50/50 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal text-slate-700">
                          {formatAccounting(row.wtVat5)}
                        </td>

                        <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap leading-normal font-semibold text-slate-900">
                          <div className="flex items-center justify-end gap-1.5">
                            <span>{formatAccounting(row.actual)}</span>
                            {row.actual === null && expectedActual !== null && (
                              <button
                                type="button"
                                onClick={() => onComputeActualRow(row)}
                                title={`Compute Expected Actual (${formatAccounting(expectedActual)})`}
                                className="inline-flex items-center justify-center rounded p-0.5 text-blue-600 hover:bg-blue-50 cursor-pointer"
                              >
                                <Calculator className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>

                        <td className="border-r border-slate-200 px-2.5 py-2.5 text-slate-600" title={row.remarks}>
                          <div className="max-w-[180px] truncate leading-normal">
                            {row.remarks || '-'}
                          </div>
                        </td>

                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1">
                            {issues.length > 0 ? (
                              <span
                                title={issues.map((i) => i.message).join('\n')}
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium leading-normal ${
                                  hasError ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>{issues.length}</span>
                              </span>
                            ) : (
                              <span title="Audit passed" className="inline-flex items-center justify-center text-emerald-600 px-1">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              </span>
                            )}

                            {hasMathFix && (
                              <button
                                type="button"
                                onClick={() => onFixMathRow(row)}
                                title="Auto-fix VAT & Withholding Tax math"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-amber-700 hover:bg-amber-100 cursor-pointer"
                              >
                                <Wrench className="h-3.5 w-3.5" />
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => onDuplicateNextCategory(row)}
                              title="Duplicate Row (Next Category)"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-blue-700 cursor-pointer"
                            >
                              <CopyPlus className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onEditRow(row)}
                              title="Edit row"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>

                            {isAdminMode && onSetAuditStatus && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onSetAuditStatus(row.id, row.auditStatus === 'APPROVED' ? 'PENDING' : 'APPROVED')}
                                  title={row.auditStatus === 'APPROVED' ? 'Approved (click to revert)' : 'Approve entry'}
                                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer ${
                                    row.auditStatus === 'APPROVED'
                                      ? 'bg-emerald-100 text-emerald-700'
                                      : 'text-slate-400 hover:bg-emerald-50 hover:text-emerald-700'
                                  }`}
                                >
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onSetAuditStatus(row.id, row.auditStatus === 'FLAGGED' ? 'PENDING' : 'FLAGGED')}
                                  title={row.auditStatus === 'FLAGGED' ? 'Flagged (click to unflag)' : 'Flag entry for client'}
                                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer ${
                                    row.auditStatus === 'FLAGGED'
                                      ? 'bg-rose-100 text-rose-700'
                                      : 'text-slate-400 hover:bg-rose-50 hover:text-rose-700'
                                  }`}
                                >
                                  <Flag className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}

                            {!isAdminMode && row.auditStatus && row.auditStatus !== 'PENDING' && (
                              <span
                                className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold leading-normal ${
                                  row.auditStatus === 'APPROVED'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {row.auditStatus}
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={() => onDeleteRow(row.id)}
                              title="Delete row"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {paddingBottom > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={21} style={{ height: paddingBottom, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>

                <tfoot>
                  <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold text-slate-900">
                    <td colSpan={9} className="border-r border-slate-200 px-3 py-2.5 text-xs">
                      TOTAL ({filteredTotals.rowCount} {filteredTotals.rowCount === 1 ? 'row' : 'rows'})
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.nonVatExempt)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.grossOfVat)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.netOfVat)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.vat)}
                    </td>
                    <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.total)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.wtGoods1)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.wtServices2)}
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.wtRental5)}
                    </td>
                    <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.wtVat5)}
                    </td>
                    <td className="border-r border-slate-200 px-2.5 py-2.5 text-right tabular-nums-mono whitespace-nowrap">
                      {formatAccounting(filteredTotals.actual)}
                    </td>
                    <td colSpan={2} className="px-3 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      Expected Net: <span className="tabular-nums-mono font-semibold text-slate-900">{formatAccounting(filteredTotals.expectedNet)}</span>
                      <span aria-hidden="true"> · </span>
                      Variance: <span className={`tabular-nums-mono font-semibold ${Math.abs(filteredTotals.variance) > 0.01 ? 'text-amber-700' : 'text-emerald-700'}`}>{formatAccounting(filteredTotals.variance)}</span>
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );
};
