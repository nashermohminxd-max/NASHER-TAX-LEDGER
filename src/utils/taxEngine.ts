import type {
  AuditIssue,
  EntityType,
  LedgerMode,
  LedgerRow,
  LedgerTotals,
  TaxStatus,
  TransactionCategory,
  YesNo,
} from '../types/tax';

export const FILING_MONTHS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
] as const;

export type FilingMonth = (typeof FILING_MONTHS)[number];

export const MONTH_SHORT_LABELS: Record<FilingMonth, string> = {
  JANUARY: 'JAN',
  FEBRUARY: 'FEB',
  MARCH: 'MAR',
  APRIL: 'APR',
  MAY: 'MAY',
  JUNE: 'JUN',
  JULY: 'JUL',
  AUGUST: 'AUG',
  SEPTEMBER: 'SEP',
  OCTOBER: 'OCT',
  NOVEMBER: 'NOV',
  DECEMBER: 'DEC',
};

const MONTHS = FILING_MONTHS;

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function normalizeTinDigits(raw: string): string {
  return (raw || '').replace(/\D/g, '').slice(0, 12);
}

export function formatTin(raw: string): string {
  const digits = normalizeTinDigits(raw);
  if (!digits) return '';
  const groups: string[] = [];
  for (let i = 0; i < digits.length; i += 3) {
    groups.push(digits.slice(i, i + 3));
  }
  return groups.join('-');
}

export function isValidTinDigits(digits: string): boolean {
  return digits.length === 9 || digits.length === 12;
}

export function isPlaceholderTin(tin: string): boolean {
  const digits = normalizeTinDigits(tin);
  return digits.length > 0 && /^0+$/.test(digits);
}

export function findDuplicateCompositeKeys(
  rows: Pick<LedgerRow, 'id' | 'tin' | 'referenceNo' | 'date'>[]
): Set<string> {
  const seen = new Map<string, string[]>();
  for (const r of rows) {
    const tinDigits = normalizeTinDigits(r.tin);
    const ref = (r.referenceNo ?? '').trim().toUpperCase();
    const dt = (r.date ?? '').trim();
    if (!tinDigits || !ref || ref === '-' || ref === 'N/A' || !dt) continue;
    const key = `${tinDigits}|${ref}|${dt}`;
    const list = seen.get(key) ?? [];
    list.push(r.id);
    seen.set(key, list);
  }
  const dupIds = new Set<string>();
  seen.forEach((ids) => {
    if (ids.length > 1) ids.forEach((id) => dupIds.add(id));
  });
  return dupIds;
}

export function deriveMonthFromDate(dateStr: string): string {
  const trimmed = (dateStr || '').trim();
  if (!trimmed) return '';

  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (isoMatch) {
    const monthIdx = parseInt(isoMatch[2], 10) - 1;
    if (monthIdx >= 0 && monthIdx < 12) return MONTHS[monthIdx];
  }

  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(trimmed);
  if (slashMatch) {
    const monthIdx = parseInt(slashMatch[1], 10) - 1;
    if (monthIdx >= 0 && monthIdx < 12) return MONTHS[monthIdx];
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return MONTHS[parsed.getMonth()];
  }

  return '';
}

export function extractYearFromDate(dateStr: string): string {
  const trimmed = (dateStr || '').trim();
  if (!trimmed) return '';

  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (isoMatch) return isoMatch[1];

  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(trimmed);
  if (slashMatch) {
    return slashMatch[3].length === 2 ? `20${slashMatch[3]}` : slashMatch[3];
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return String(parsed.getFullYear());
  }

  return '';
}

export function getRowFilingMonth(row: Pick<LedgerRow, 'month' | 'date'>): string {
  return (row.month || deriveMonthFromDate(row.date)).trim().toUpperCase();
}

export function getRowFilingYear(row: Pick<LedgerRow, 'date'>): string {
  return extractYearFromDate(row.date);
}

export function rowMatchesPeriod(
  row: Pick<LedgerRow, 'month' | 'date'>,
  monthCover: string,
  yearCover: string
): boolean {
  const mCover = (monthCover || 'ALL').trim().toUpperCase();
  const yCover = (yearCover || 'ALL').trim().toUpperCase();

  if (mCover !== 'ALL') {
    const rowMonth = getRowFilingMonth(row);
    if (rowMonth !== mCover) return false;
  }

  if (yCover !== 'ALL') {
    const rowYear = getRowFilingYear(row);
    if (rowYear && rowYear !== yCover) return false;
  }

  return true;
}

export function getDefaultDateForCover(
  monthCover: string,
  yearCover: string,
  mode: LedgerMode = 'PURCHASES'
): string {
  const now = new Date();
  const targetYear =
    yearCover && yearCover !== 'ALL' && /^\d{4}$/.test(yearCover)
      ? parseInt(yearCover, 10)
      : now.getFullYear();

  const mIdx = FILING_MONTHS.indexOf(monthCover.trim().toUpperCase() as FilingMonth);
  if (mode === 'SALES') {
    const resolvedMonthIdx = mIdx >= 0 ? mIdx : now.getMonth();
    const endDay = new Date(targetYear, resolvedMonthIdx + 1, 0).getDate();
    return `${resolvedMonthIdx + 1}/${endDay}/${targetYear}`;
  }

  if (mIdx < 0) {
    if (targetYear === now.getFullYear()) {
      return `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
    }
    return `${now.getMonth() + 1}/1/${targetYear}`;
  }

  if (mIdx === now.getMonth() && targetYear === now.getFullYear()) {
    return `${mIdx + 1}/${now.getDate()}/${targetYear}`;
  }
  return `${mIdx + 1}/1/${targetYear}`;
}

export function collectAvailableYears(
  rows: Pick<LedgerRow, 'date'>[],
  customYears: string[] = []
): string[] {
  const excluded = new Set<string>(['2045', '5556']);
  const set = new Set<string>(['2026']);
  const currentYear = String(new Date().getFullYear());
  if (/^\d{4}$/.test(currentYear) && Number(currentYear) >= 2026 && !excluded.has(currentYear)) {
    set.add(currentYear);
  }
  customYears.forEach((y) => {
    const clean = y.trim();
    if (/^\d{4}$/.test(clean) && Number(clean) >= 2026 && !excluded.has(clean)) set.add(clean);
  });
  rows.forEach((r) => {
    const y = extractYearFromDate(r.date);
    if (/^\d{4}$/.test(y) && Number(y) >= 2026 && !excluded.has(y)) set.add(y);
  });
  return Array.from(set).sort((a, b) => Number(a) - Number(b));
}

export function sortMonthsChronologically(months: string[]): string[] {
  return [...months].sort((a, b) => {
    const ia = FILING_MONTHS.indexOf(a.toUpperCase() as FilingMonth);
    const ib = FILING_MONTHS.indexOf(b.toUpperCase() as FilingMonth);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

export function getLatestPeriodFromRows(rows: Pick<LedgerRow, 'month' | 'date'>[]): {
  month: string;
  year: string;
} {
  const now = new Date();
  const fallback: { month: string; year: string } = {
    month: FILING_MONTHS[now.getMonth()],
    year: String(Math.max(2026, now.getFullYear())),
  };
  if (rows.length === 0) return fallback;

  let bestScore = -1;
  let best: { month: string; year: string } = fallback;

  for (const r of rows) {
    const m = getRowFilingMonth(r);
    const yStr = getRowFilingYear(r);
    const mIdx = FILING_MONTHS.indexOf(m as FilingMonth);
    const yNum = yStr ? parseInt(yStr, 10) : now.getFullYear();
    if (mIdx >= 0 && Number.isFinite(yNum)) {
      const score = yNum * 12 + mIdx;
      if (score > bestScore) {
        bestScore = score;
        best = { month: m, year: String(yNum) };
      }
    }
  }

  return bestScore >= 0 ? best : fallback;
}

export function formatDateSlash(dateStr: string): string {
  const trimmed = (dateStr || '').trim();
  if (!trimmed) return '';
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (isoMatch) {
    return `${parseInt(isoMatch[2], 10)}/${parseInt(isoMatch[3], 10)}/${isoMatch[1]}`;
  }
  return trimmed;
}

export function toIsoDateInput(dateStr: string): string {
  const trimmed = (dateStr || '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(trimmed);
  if (slashMatch) {
    const m = slashMatch[1].padStart(2, '0');
    const d = slashMatch[2].padStart(2, '0');
    const y = slashMatch[3].length === 2 ? `20${slashMatch[3]}` : slashMatch[3];
    return `${y}-${m}-${d}`;
  }
  return '';
}

function stripCurrencyMarkers(raw: string): string {
  return (raw || '')
    .replace(/\bphp\b/gi, '')
    .replace(/₱/g, '')
    .trim();
}

export function isFormulaExpression(raw: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('=')) return true;
  const noCurr = stripCurrencyMarkers(trimmed);
  if (/^\(\s*[0-9,]+(?:\.\d+)?\s*\)$/.test(noCurr)) return false;
  const cleaned = noCurr.replace(/,/g, '').replace(/\s+/g, '');
  if (/[+*/()]/.test(cleaned)) return true;
  return /.+-.+/.test(cleaned);
}

export function evaluateFormulaExpression(raw: string): number | null {
  let expr = (raw || '').trim();
  if (!expr) return null;
  if (expr.startsWith('=')) expr = expr.slice(1);
  expr = stripCurrencyMarkers(expr).replace(/,/g, '').replace(/\s+/g, '');
  if (!expr) return null;

  type Token = { type: 'num'; value: number } | { type: 'op'; value: string };
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let numStr = '';
      let dotCount = 0;
      while (i < expr.length && ((expr[i] >= '0' && expr[i] <= '9') || expr[i] === '.')) {
        if (expr[i] === '.') dotCount += 1;
        if (dotCount > 1) return null;
        numStr += expr[i];
        i += 1;
      }
      if (numStr === '.') return null;
      const numVal = Number(numStr);
      if (!Number.isFinite(numVal)) return null;
      tokens.push({ type: 'num', value: numVal });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    return null;
  }

  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token => tokens[pos++];

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek()?.value === '+' || peek()?.value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number | null => {
    let left = parseFactor();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek()?.value === '*' || peek()?.value === '/')) {
      const op = consume().value;
      const right = parseFactor();
      if (right === null) return null;
      if (op === '/') {
        if (right === 0) return null;
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  };

  const parseFactor = (): number | null => {
    const tok = peek();
    if (!tok) return null;
    if (tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const inner = parseFactor();
      if (inner === null) return null;
      return tok.value === '-' ? -inner : inner;
    }
    if (tok.type === 'op' && tok.value === '(') {
      consume();
      const inner = parseExpr();
      if (inner === null) return null;
      const close = peek();
      if (!close || close.type !== 'op' || close.value !== ')') return null;
      consume();
      return inner;
    }
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    return null;
  };

  const result = parseExpr();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) {
    return null;
  }
  return round2(result);
}

export function parseAmount(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || round2(raw) === 0) return null;
    return round2(raw);
  }
  const trimmed = stripCurrencyMarkers(raw);
  if (!trimmed || trimmed === '-' || trimmed === '--' || /^n\/a$/i.test(trimmed) || trimmed.startsWith('#')) {
    return null;
  }

  const acctNegMatch = /^\(\s*([0-9,]+(?:\.\d+)?)\s*\)$/.exec(trimmed);
  if (acctNegMatch) {
    const n = Number(acctNegMatch[1].replace(/,/g, ''));
    if (!Number.isFinite(n) || round2(n) === 0) return null;
    return round2(-n);
  }

  const trailingNegMatch = /^([0-9,]+(?:\.\d+)?)\s*-$/.exec(trimmed);
  if (trailingNegMatch) {
    const n = Number(trailingNegMatch[1].replace(/,/g, ''));
    if (!Number.isFinite(n) || round2(n) === 0) return null;
    return round2(-n);
  }

  if (isFormulaExpression(trimmed)) {
    const evaluated = evaluateFormulaExpression(trimmed);
    if (evaluated === null || evaluated === 0) return null;
    return evaluated;
  }

  const cleaned = trimmed.replace(/,/g, '').replace(/\s+/g, '');
  if (!cleaned || cleaned === '-') return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || round2(num) === 0) return null;
  return round2(num);
}

export function formatAccounting(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || round2(val) === 0) {
    return '-';
  }
  return round2(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatPlainInput(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || round2(val) === 0) {
    return '';
  }
  return round2(val).toFixed(2);
}

export interface TaxCalculationInput {
  mode?: LedgerMode;
  category: TransactionCategory;
  privateOrGovt: EntityType;
  taxStatus?: TaxStatus;
  amount?: number | null;
  nonVatAmount?: number | null;
  grossAmount?: number | null;
  applyGovtVat5: boolean;
  withholdingAgent?: YesNo; // Used in PURCHASES mode
}

export interface TaxCalculationResult {
  nonVatExempt: number | null;
  grossOfVat: number | null;
  netOfVat: number | null;
  vat: number | null;
  total: number | null;
  wtGoods1: number | null;
  wtServices2: number | null;
  wtRental5: number | null;
  wtVat5: number | null;
  expectedActual: number | null;
}

export function calculateRowTaxes(input: TaxCalculationInput): TaxCalculationResult {
  const {
    mode = 'SALES',
    category,
    privateOrGovt,
    taxStatus = 'VATABLE',
    amount = null,
    nonVatAmount,
    grossAmount,
    applyGovtVat5,
    withholdingAgent = 'YES',
  } = input;

  let cleanNonVat: number | null = null;
  let cleanGross: number | null = null;

  if (nonVatAmount !== undefined || grossAmount !== undefined) {
    cleanNonVat =
      nonVatAmount !== null && nonVatAmount !== undefined && Number.isFinite(nonVatAmount) && nonVatAmount > 0
        ? round2(nonVatAmount)
        : null;
    cleanGross =
      grossAmount !== null && grossAmount !== undefined && Number.isFinite(grossAmount) && grossAmount > 0
        ? round2(grossAmount)
        : null;
  } else {
    const cleanAmount =
      amount !== null && amount !== undefined && Number.isFinite(amount) && amount > 0
        ? round2(amount)
        : null;
    if (taxStatus === 'VATABLE') {
      cleanGross = cleanAmount;
    } else {
      cleanNonVat = cleanAmount;
    }
  }

  const nonVatExempt: number | null = cleanNonVat;
  let grossOfVat: number | null = null;
  let netOfVat: number | null = null;
  let vat: number | null = null;
  let total: number | null = null;
  let taxBase = 0;

  if (cleanGross !== null) {
    grossOfVat = cleanGross;
    netOfVat = round2(cleanGross / 1.12);
    vat = round2(cleanGross - netOfVat);
    taxBase = round2(taxBase + netOfVat);
  }
  if (cleanNonVat !== null) {
    taxBase = round2(taxBase + cleanNonVat);
  }
  if (cleanNonVat !== null || cleanGross !== null) {
    total = round2((cleanNonVat ?? 0) + (cleanGross ?? 0));
  }

  let wtGoods1: number | null = null;
  let wtServices2: number | null = null;
  let wtRental5: number | null = null;
  let wtVat5: number | null = null;

  const shouldApplyEwt =
    taxBase > 0 &&
    category !== 'N/A' &&
    (mode === 'SALES' || withholdingAgent === 'YES');

  if (shouldApplyEwt) {
    if (category === 'GOODS') wtGoods1 = round2(taxBase * 0.01);
    if (category === 'SERVICES') wtServices2 = round2(taxBase * 0.02);
    if (category === 'RENTAL') wtRental5 = round2(taxBase * 0.05);

    if (mode === 'SALES' && privateOrGovt === 'GOVT' && applyGovtVat5) {
      wtVat5 = round2(taxBase * 0.05);
    }
  }

  const totalWht =
    (wtGoods1 ?? 0) + (wtServices2 ?? 0) + (wtRental5 ?? 0) + (wtVat5 ?? 0);
  const expectedActual = total !== null ? round2(total - totalWht) : null;

  return {
    nonVatExempt,
    grossOfVat,
    netOfVat,
    vat,
    total,
    wtGoods1,
    wtServices2,
    wtRental5,
    wtVat5,
    expectedActual,
  };
}

export function getRowTotalWithholding(
  row: Pick<LedgerRow, 'wtGoods1' | 'wtServices2' | 'wtRental5' | 'wtVat5'>,
  mode: LedgerMode = 'SALES'
): number {
  return round2(
    (row.wtGoods1 ?? 0) +
      (row.wtServices2 ?? 0) +
      (row.wtRental5 ?? 0) +
      (mode === 'SALES' ? (row.wtVat5 ?? 0) : 0)
  );
}

export function getRowExpectedActual(row: LedgerRow, mode: LedgerMode = 'SALES'): number | null {
  if (row.total === null) return null;
  const baseTotal =
    mode === 'PURCHASES' && row.manualOverride && (row.nonVatExempt !== null || row.grossOfVat !== null)
      ? round2((row.nonVatExempt ?? 0) + (row.grossOfVat ?? 0))
      : row.total;
  return round2(baseTotal - getRowTotalWithholding(row, mode));
}

export function recalculateExistingRow(row: LedgerRow, mode: LedgerMode = 'SALES'): LedgerRow {
  const calc = calculateRowTaxes({
    mode,
    category: row.category,
    privateOrGovt: row.privateOrGovt,
    nonVatAmount: row.nonVatExempt,
    grossAmount: row.grossOfVat,
    applyGovtVat5: mode === 'SALES' && row.privateOrGovt === 'GOVT' ? row.applyGovtVat5 : false,
    withholdingAgent: row.withholdingAgent ?? 'YES',
  });

  return {
    ...row,
    nonVatExempt: calc.nonVatExempt,
    grossOfVat: calc.grossOfVat,
    netOfVat: calc.netOfVat,
    vat: calc.vat,
    total: calc.total,
    wtGoods1: calc.wtGoods1,
    wtServices2: calc.wtServices2,
    wtRental5: calc.wtRental5,
    wtVat5: calc.wtVat5,
    manualOverride: false,
    updatedAt: new Date().toISOString(),
  };
}

export function auditRow(row: LedgerRow, mode: LedgerMode = 'SALES'): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const digits = normalizeTinDigits(row.tin);

  if (!row.date.trim()) {
    issues.push({
      code: 'MISSING_DATE',
      severity: 'error',
      field: 'date',
      message: 'Missing transaction date',
    });
  }

  if (!row.month.trim()) {
    issues.push({
      code: 'MISSING_MONTH',
      severity: 'warning',
      field: 'month',
      message: 'Missing filing month',
    });
  }

  if (!row.payor.trim()) {
    issues.push({
      code: 'MISSING_PAYOR',
      severity: 'error',
      field: 'payor',
      message: mode === 'SALES' ? 'Missing payor name' : 'Missing payee/supplier name',
    });
  }

  if (!digits) {
    issues.push({
      code: 'MISSING_TIN',
      severity: 'error',
      field: 'tin',
      message: 'Missing TIN (required for BIR RELIEF)',
    });
  } else if (!isValidTinDigits(digits)) {
    issues.push({
      code: 'INVALID_TIN_LENGTH',
      severity: 'error',
      field: 'tin',
      message: `TIN has ${digits.length} digits (must be 9 or 12 digits)`,
    });
  } else if (isPlaceholderTin(row.tin)) {
    issues.push({
      code: 'PLACEHOLDER_TIN',
      severity: 'warning',
      field: 'tin',
      message: 'Placeholder TIN (all zeros) — verify actual BIR TIN before filing',
    });
  }

  if (!row.address.trim() && !(row.address2 ?? '').trim()) {
    issues.push({
      code: 'MISSING_ADDRESS',
      severity: 'warning',
      field: 'address',
      message: 'Missing registered address',
    });
  }

  if (mode === 'PURCHASES' && row.withholdingAgent === 'YES' && row.category === 'N/A') {
    issues.push({
      code: 'WHT_CATEGORY_NA',
      severity: 'warning',
      field: 'category',
      message: 'Withholding Agent is YES, but category is set to N/A',
    });
  }

  const hasGross = (row.grossOfVat ?? 0) > 0;
  const expected = calculateRowTaxes({
    mode,
    category: row.category,
    privateOrGovt: row.privateOrGovt,
    nonVatAmount: row.nonVatExempt,
    grossAmount: row.grossOfVat,
    applyGovtVat5: mode === 'SALES' && row.privateOrGovt === 'GOVT' ? row.applyGovtVat5 : false,
    withholdingAgent: row.withholdingAgent ?? 'YES',
  });

  if (hasGross && row.grossOfVat !== null) {
    const netPlusVat = round2((row.netOfVat ?? 0) + (row.vat ?? 0));
    if (Math.abs(netPlusVat - row.grossOfVat) > 0.05) {
      issues.push({
        code: 'MATH_VAT_MISMATCH',
        severity: 'error',
        field: 'vat',
        message: `Net + VAT (${formatAccounting(netPlusVat)}) does not equal Gross (${formatAccounting(row.grossOfVat)})`,
        canAutoFix: true,
      });
    }
  }
  const expectedTotalAmount = round2((row.nonVatExempt ?? 0) + (row.grossOfVat ?? 0));
  const expectedExVatTotal = round2((row.nonVatExempt ?? 0) + (row.netOfVat ?? 0));
  const matchesTotal =
    row.total !== null &&
    (Math.abs(row.total - expectedTotalAmount) <= 0.05 ||
      (mode === 'PURCHASES' && row.manualOverride && Math.abs(row.total - expectedExVatTotal) <= 0.05));
  if (expectedTotalAmount > 0 && row.total !== null && !matchesTotal) {
    issues.push({
      code: 'MATH_TOTAL_MISMATCH',
      severity: 'warning',
      field: 'total',
      message: `Total (${formatAccounting(row.total)}) differs from Non-VAT + Gross (${formatAccounting(expectedTotalAmount)})`,
      canAutoFix: true,
    });
  }

  const expectedTotalWht =
    (expected.wtGoods1 ?? 0) +
    (expected.wtServices2 ?? 0) +
    (expected.wtRental5 ?? 0) +
    (mode === 'SALES' ? (expected.wtVat5 ?? 0) : 0);
  const actualTotalWht = getRowTotalWithholding(row, mode);
  if ((row.total ?? 0) > 0 && Math.abs(expectedTotalWht - actualTotalWht) > 0.05) {
    issues.push({
      code: 'MATH_WHT_MISMATCH',
      severity: 'warning',
      field: 'withholding',
      message: `Withholding tax (${formatAccounting(actualTotalWht)}) differs from BIR rule (${formatAccounting(expectedTotalWht)})`,
      canAutoFix: true,
    });
  }

  return issues;
}

export function computeLedgerTotals(rows: LedgerRow[], mode: LedgerMode = 'SALES'): LedgerTotals {
  let nonVatExempt = 0;
  let grossOfVat = 0;
  let netOfVat = 0;
  let vat = 0;
  let total = 0;
  let wtGoods1 = 0;
  let wtServices2 = 0;
  let wtRental5 = 0;
  let wtVat5 = 0;
  let expectedNet = 0;
  let actual = 0;
  let flaggedCount = 0;

  for (const row of rows) {
    const rowNonVat = row.nonVatExempt ?? 0;
    const rowGross = row.grossOfVat ?? 0;
    const rowNet = row.netOfVat ?? (rowGross > 0 ? round2(rowGross / 1.12) : 0);
    const rowVat = row.vat ?? (rowGross > 0 ? round2(rowGross - rowNet) : 0);
    const derivedTotal = round2(rowNonVat + (rowGross > 0 ? rowGross : rowNet + rowVat));
    const rowTotal = row.total ?? (derivedTotal > 0 ? derivedTotal : 0);

    nonVatExempt += rowNonVat;
    grossOfVat += rowGross;
    netOfVat += rowNet;
    vat += rowVat;
    total += rowTotal;
    wtGoods1 += row.wtGoods1 ?? 0;
    wtServices2 += row.wtServices2 ?? 0;
    wtRental5 += row.wtRental5 ?? 0;
    if (mode === 'SALES') {
      wtVat5 += row.wtVat5 ?? 0;
    }
    expectedNet += getRowExpectedActual(row, mode) ?? 0;
    actual += row.actual ?? 0;
    if (auditRow(row, mode).length > 0) {
      flaggedCount += 1;
    }
  }

  const totalWithholding = round2(wtGoods1 + wtServices2 + wtRental5 + wtVat5);
  const roundedExpected = round2(expectedNet);
  const roundedActual = round2(actual);

  return {
    rowCount: rows.length,
    flaggedCount,
    nonVatExempt: round2(nonVatExempt),
    grossOfVat: round2(grossOfVat),
    netOfVat: round2(netOfVat),
    vat: round2(vat),
    total: round2(total),
    wtGoods1: round2(wtGoods1),
    wtServices2: round2(wtServices2),
    wtRental5: round2(wtRental5),
    wtVat5: round2(wtVat5),
    totalWithholding,
    expectedNet: roundedExpected,
    actual: roundedActual,
    variance: round2(roundedExpected - roundedActual),
  };
}

export function nextCategoryCycle(
  current: TransactionCategory,
  mode: LedgerMode = 'SALES'
): TransactionCategory {
  if (mode === 'PURCHASES' && current === 'N/A') return 'GOODS';
  if (current === 'GOODS') return 'SERVICES';
  if (current === 'SERVICES') return 'RENTAL';
  return 'GOODS';
}
