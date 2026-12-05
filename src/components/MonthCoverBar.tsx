import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type { LedgerMode, LedgerRow } from '../types/tax';
import {
  FILING_MONTHS,
  MONTH_SHORT_LABELS,
  getRowFilingMonth,
  getRowFilingYear,
  type FilingMonth,
} from '../utils/taxEngine';

const QUARTERS: ReadonlyArray<{
  q: 1 | 2 | 3 | 4;
  label: string;
  range: string;
  months: readonly FilingMonth[];
}> = [
  { q: 1, label: 'Q1', range: 'JAN–MAR', months: ['JANUARY', 'FEBRUARY', 'MARCH'] },
  { q: 2, label: 'Q2', range: 'APR–JUN', months: ['APRIL', 'MAY', 'JUNE'] },
  { q: 3, label: 'Q3', range: 'JUL–SEP', months: ['JULY', 'AUGUST', 'SEPTEMBER'] },
  { q: 4, label: 'Q4', range: 'OCT–DEC', months: ['OCTOBER', 'NOVEMBER', 'DECEMBER'] },
];

function getQuarterForMonth(month: string): 1 | 2 | 3 | 4 | null {
  const upper = month.trim().toUpperCase();
  const found = QUARTERS.find((item) => item.months.includes(upper as FilingMonth));
  return found ? found.q : null;
}

interface MonthCoverBarProps {
  mode: LedgerMode;
  monthCover: string;
  yearCover: string;
  availableYears: string[];
  modeRows: LedgerRow[];
  otherModeRows: LedgerRow[];
  onChangeMonthCover: (month: string) => void;
  onChangeYearCover: (year: string) => void;
  onAddYear?: (year: string) => void;
}

export const MonthCoverBar: React.FC<MonthCoverBarProps> = ({
  mode,
  monthCover,
  yearCover,
  availableYears,
  modeRows,
  otherModeRows,
  onChangeMonthCover,
  onChangeYearCover,
  onAddYear,
}) => {
  const [addingYear, setAddingYear] = useState(false);
  const [newYearInput, setNewYearInput] = useState('');
  const [selectedQuarter, setSelectedQuarter] = useState<1 | 2 | 3 | 4>(
    () => getQuarterForMonth(monthCover) ?? 1
  );

  useEffect(() => {
    const q = getQuarterForMonth(monthCover);
    if (q) setSelectedQuarter(q);
  }, [monthCover]);

  const activeQuarterDef = QUARTERS.find((q) => q.q === selectedQuarter) ?? QUARTERS[0];
  const yearOptions = useMemo(() => {
    const filtered = availableYears.filter(
      (y) => /^\d{4}$/.test(y) && Number(y) >= 2026 && y !== '2045' && y !== '5556'
    );
    return filtered.length > 0 ? filtered : ['2026'];
  }, [availableYears]);
  const selectedYearValue = yearOptions.includes(yearCover)
    ? yearCover
    : yearOptions[0];

  const handleConfirmAddYear = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newYearInput.replace(/\D/g, '').slice(0, 4);
    if (!/^\d{4}$/.test(cleaned) || Number(cleaned) < 2026) return;
    onAddYear?.(cleaned);
    onChangeYearCover(cleaned);
    setNewYearInput('');
    setAddingYear(false);
  };
  const monthCounts = useMemo(() => {
    const counts = new Map<string, { active: number; other: number }>();
    FILING_MONTHS.forEach((m) => counts.set(m, { active: 0, other: 0 }));

    const matchesYear = (r: LedgerRow) => {
      if (yearCover === 'ALL') return true;
      const ry = getRowFilingYear(r);
      return !ry || ry === yearCover;
    };

    modeRows.forEach((r) => {
      if (!matchesYear(r)) return;
      const m = getRowFilingMonth(r);
      const entry = counts.get(m);
      if (entry) entry.active += 1;
    });

    otherModeRows.forEach((r) => {
      if (!matchesYear(r)) return;
      const m = getRowFilingMonth(r);
      const entry = counts.get(m);
      if (entry) entry.other += 1;
    });

    return counts;
  }, [modeRows, otherModeRows, yearCover]);

  const yearTotalActive = useMemo(() => {
    let sum = 0;
    monthCounts.forEach((v) => {
      sum += v.active;
    });
    return sum;
  }, [monthCounts]);

  const stepMonth = (delta: -1 | 1) => {
    if (monthCover === 'ALL') {
      onChangeMonthCover(delta > 0 ? FILING_MONTHS[0] : FILING_MONTHS[11]);
      return;
    }
    const idx = FILING_MONTHS.indexOf(monthCover as FilingMonth);
    if (idx < 0) {
      onChangeMonthCover(FILING_MONTHS[0]);
      return;
    }
    const nextIdx = (idx + delta + 12) % 12;
    onChangeMonthCover(FILING_MONTHS[nextIdx]);
  };

  const coverLabel =
    monthCover === 'ALL'
      ? yearCover === 'ALL'
        ? 'ALL MONTHS & YEARS'
        : `ALL MONTHS · ${yearCover}`
      : yearCover === 'ALL'
      ? `${monthCover} · ALL YEARS`
      : `${monthCover} ${yearCover}`;

  return (
    <div className="rounded-2xl border border-white/90 bg-white/80 backdrop-blur-xl px-4 py-3 shadow-[0_6px_22px_-12px_rgba(11,77,162,0.1)]">
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between lg:gap-3">
        {/* Top / Left: Month Cover Label, Year Selector, Arrows & Add Year */}
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold leading-normal text-slate-800 whitespace-nowrap">
              <Calendar className="h-3.5 w-3.5 text-[#0B4DA2] shrink-0" />
              <span>Month Cover</span>
            </div>

            <select
              value={selectedYearValue}
              onChange={(e) => {
                if (e.target.value === '__ADD_YEAR__') {
                  setAddingYear(true);
                  return;
                }
                onChangeYearCover(e.target.value);
              }}
              aria-label="Select filing year"
              className="h-9 sm:h-8 rounded-xl border border-slate-300/80 bg-white/90 px-2.5 text-xs font-semibold leading-normal tabular-nums-mono text-slate-800 focus:border-[#0B4DA2] focus:outline-none cursor-pointer"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
              {onAddYear && <option value="__ADD_YEAR__">+ Add Year...</option>}
            </select>

            <div className="inline-flex h-9 sm:h-8 items-center rounded-xl border border-slate-200/90 bg-[#F4F8FD] p-0.5">
              <button
                type="button"
                onClick={() => stepMonth(-1)}
                title="Previous month"
                aria-label="Previous month"
                className="inline-flex h-full w-8 sm:w-7 items-center justify-center rounded-lg text-slate-600 hover:bg-white hover:text-[#0B4DA2] cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => stepMonth(1)}
                title="Next month"
                aria-label="Next month"
                className="inline-flex h-full w-8 sm:w-7 items-center justify-center rounded-lg text-slate-600 hover:bg-white hover:text-[#0B4DA2] cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {onAddYear && (
              addingYear ? (
                <form onSubmit={handleConfirmAddYear} className="flex items-center gap-1">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    autoFocus
                    value={newYearInput}
                    onChange={(e) => setNewYearInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="2027"
                    aria-label="New filing year"
                    className="h-9 sm:h-8 w-16 rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold leading-normal tabular-nums-mono text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!/^\d{4}$/.test(newYearInput) || Number(newYearInput) < 2026}
                    className="inline-flex h-9 sm:h-8 items-center justify-center rounded-lg bg-[#0B4DA2] px-2.5 text-xs font-semibold leading-normal text-white hover:bg-[#093D82] disabled:opacity-40 cursor-pointer"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingYear(false);
                      setNewYearInput('');
                    }}
                    className="inline-flex h-9 sm:h-8 items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium leading-normal text-slate-600 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingYear(true)}
                  className="inline-flex h-9 sm:h-8 items-center justify-center gap-1 rounded-xl border border-slate-200/90 bg-white/90 px-2.5 text-xs font-semibold leading-normal text-[#0B4DA2] hover:bg-[#E7F0FC] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span>Year</span>
                </button>
              )
            )}
          </div>

          <span className="lg:hidden text-[11px] font-semibold leading-normal text-[#0B4DA2] whitespace-nowrap">
            {coverLabel}
          </span>
        </div>

        {/* Center: All + Q1–Q4 + Active Quarter Months */}
        <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-1.5 w-full lg:flex-1 min-w-0">
          <div className="grid grid-cols-4 gap-1.5 sm:flex sm:flex-wrap sm:items-center sm:gap-1">
            <button
              type="button"
              onClick={() => onChangeMonthCover('ALL')}
              className={`col-span-4 sm:col-span-1 inline-flex h-9 sm:h-8 items-center justify-center rounded-lg px-2.5 text-xs sm:text-[11px] font-semibold leading-normal transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                monthCover === 'ALL'
                  ? 'bg-[#18181B] text-white'
                  : 'bg-[#F4F8FD] text-slate-700 hover:bg-[#E7F0FC] hover:text-[#0B4DA2]'
              }`}
            >
              ALL ({yearTotalActive})
            </button>

            {QUARTERS.map((qtr) => {
              const qtrActiveCount = qtr.months.reduce(
                (sum, m) => sum + (monthCounts.get(m)?.active ?? 0),
                0
              );
              const qtrHasOther = qtr.months.some((m) => (monthCounts.get(m)?.other ?? 0) > 0);
              const isQuarterActive =
                monthCover !== 'ALL' && getQuarterForMonth(monthCover) === qtr.q;
              const isQuarterExpanded = selectedQuarter === qtr.q;

              return (
                <button
                  key={qtr.q}
                  type="button"
                  onClick={() => {
                    setSelectedQuarter(qtr.q);
                    if (!qtr.months.includes(monthCover as FilingMonth)) {
                      onChangeMonthCover(qtr.months[0]);
                    }
                  }}
                  title={`${qtr.label} (${qtr.range})${yearCover !== 'ALL' ? ` ${yearCover}` : ''}: ${qtrActiveCount} ${mode === 'SALES' ? 'SALES' : 'EXPENSES'} rows`}
                  className={`inline-flex h-9 sm:h-8 items-center justify-center gap-1 rounded-lg border px-2.5 text-xs sm:text-[11px] font-semibold leading-normal transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isQuarterActive
                      ? 'border-[#0B4DA2] bg-[#0B4DA2] text-white shadow-xs'
                      : isQuarterExpanded
                      ? 'border-[#0B4DA2]/50 bg-[#E7F0FC] text-[#0B4DA2]'
                      : qtrActiveCount > 0
                      ? 'border-[#C5DAF5] bg-[#E7F0FC]/80 text-[#0B4DA2] hover:bg-[#D7E7FA]'
                      : qtrHasOther
                      ? 'border-slate-200 bg-slate-100/90 text-slate-700 hover:border-[#0B4DA2]/35 hover:bg-[#E7F0FC] hover:text-[#0B4DA2]'
                      : 'border-slate-200/80 bg-white/90 text-slate-700 hover:border-[#0B4DA2]/40 hover:bg-[#E7F0FC] hover:text-[#0B4DA2]'
                  }`}
                >
                  <span>{qtr.label}</span>
                  {qtrActiveCount > 0 && (
                    <span
                      className={`inline-flex items-center justify-center rounded px-1 text-[10px] leading-tight tabular-nums-mono ${
                        isQuarterActive ? 'bg-white/20 text-white' : 'bg-white/90 text-[#0B4DA2]'
                      }`}
                    >
                      {qtrActiveCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <span className="hidden sm:inline-block h-4 w-px bg-slate-200/90 mx-0.5" aria-hidden="true" />

          <div className="grid grid-cols-3 gap-1.5 sm:inline-flex sm:items-center sm:gap-1 rounded-xl border border-slate-200/80 bg-[#F4F8FD]/70 p-0.5">
            {activeQuarterDef.months.map((m) => {
              const count = monthCounts.get(m) ?? { active: 0, other: 0 };
              const isSelected = monthCover === m;
              const hasRows = count.active > 0;
              const hasOther = count.other > 0;

              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => onChangeMonthCover(m)}
                  title={`${m}${yearCover !== 'ALL' ? ` ${yearCover}` : ''}: ${count.active} ${mode === 'SALES' ? 'SALES' : 'EXPENSES'} rows, ${count.other} ${mode === 'SALES' ? 'EXPENSES' : 'SALES'} rows`}
                  className={`inline-flex h-8 sm:h-7 items-center justify-center gap-1 rounded-lg px-2.5 text-xs sm:text-[11px] font-semibold leading-normal transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isSelected
                      ? 'bg-[#18181B] text-white shadow-xs'
                      : hasRows
                      ? 'bg-white text-[#0B4DA2] hover:bg-[#E7F0FC]'
                      : hasOther
                      ? 'bg-white/60 text-slate-700 hover:bg-white hover:text-[#0B4DA2]'
                      : 'text-slate-600 hover:bg-white hover:text-[#0B4DA2]'
                  }`}
                >
                  <span>{MONTH_SHORT_LABELS[m]}</span>
                  {hasRows && (
                    <span
                      className={`inline-flex items-center justify-center rounded px-1 text-[10px] leading-tight tabular-nums-mono ${
                        isSelected ? 'bg-white/20 text-white' : 'bg-[#E7F0FC] text-[#0B4DA2]'
                      }`}
                    >
                      {count.active}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Active Cover Readout (Desktop) */}
        <div className="hidden lg:flex items-center shrink-0 text-[11px] font-semibold text-[#0B4DA2] whitespace-nowrap">
          Covering: {coverLabel}
        </div>
      </div>
    </div>
  );
};
