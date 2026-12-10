import type {
  EntityType,
  LedgerMode,
  LedgerRow,
  PayeeClassification,
  TaxStatus,
  TinRecord,
  TransactionCategory,
  YesNo,
} from '../types/tax';
import { stripControlChars } from '../lib/validation';
import {
  deriveMonthFromDate,
  formatAccounting,
  formatTin,
  isValidTinDigits,
  normalizeTinDigits,
  parseAmount,
  round2,
} from './taxEngine';

const MAX_CSV_CHARS = 10 * 1024 * 1024;
const MAX_CSV_ROWS = 25_000;

export function neutralizeSpreadsheetFormula(val: string): string {
  const s = val ?? '';
  if (!s) return s;
  // Preserve literal dash placeholder and plain negative numeric values
  if (s === '-' || /^-\d[\d,]*(\.\d+)?$/.test(s)) {
    return s;
  }
  const first = s[0];
  if (
    first === '=' ||
    first === '+' ||
    first === '-' ||
    first === '@' ||
    first === '\t' ||
    first === '\r'
  ) {
    return `'${s}`;
  }
  return s;
}

function parseCsvMatrix(csvText: string): string[][] {
  if (csvText.length > MAX_CSV_CHARS) {
    throw new Error('CSV file exceeds the maximum 10 MB size limit.');
  }
  const clean = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field.trim());
        if (rows.length >= MAX_CSV_ROWS) {
          throw new Error(`CSV exceeds maximum limit of ${MAX_CSV_ROWS.toLocaleString()} rows.`);
        }
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field.trim());
        if (rows.length >= MAX_CSV_ROWS) {
          throw new Error(`CSV exceeds maximum limit of ${MAX_CSV_ROWS.toLocaleString()} rows.`);
        }
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (rows.length >= MAX_CSV_ROWS) {
      throw new Error(`CSV exceeds maximum limit of ${MAX_CSV_ROWS.toLocaleString()} rows.`);
    }
    rows.push(row);
  }

  return rows;
}

function escapeCsvCell(val: string): string {
  const safe = neutralizeSpreadsheetFormula(val);
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function normalizeHeader(s: string): string {
  return (s || '').replace(/\s+/g, ' ').trim().toUpperCase();
}

function normalizeImportedDateCell(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (/^\d{5}(?:\.\d+)?$/.test(trimmed)) {
    const serial = Math.floor(Number(trimmed));
    if (serial >= 20000 && serial <= 90000) {
      const utcMs = Date.UTC(1899, 11, 30) + serial * 86400000;
      const d = new Date(utcMs);
      if (!Number.isNaN(d.getTime())) {
        return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
      }
    }
  }
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (isoMatch) {
    return `${parseInt(isoMatch[2], 10)}/${parseInt(isoMatch[3], 10)}/${isoMatch[1]}`;
  }
  return trimmed;
}

export interface ImportedLedgerResult {
  detectedMode: LedgerMode | null;
  rows: LedgerRow[];
  extractedTins: TinRecord[];
  autoFixedCount: number;
}

function isSummaryRowLabel(s: string): boolean {
  if (!s) return false;
  return (
    s === 'TOTAL' ||
    s === 'TOTALS' ||
    s === 'GRAND TOTAL' ||
    s === 'SUBTOTAL' ||
    s === 'SUB-TOTAL' ||
    s === 'SUB TOTAL' ||
    /^TOTAL\b[:\s-]*(?:PURCHASES?|EXPENSES?|SALES?|AMOUNT|FOR\b|$)/.test(s) ||
    /\bGRAND\s*TOTAL\b/.test(s) ||
    /\bSUB[\s-]*TOTAL\b/.test(s)
  );
}

function isTinHeaderLabel(s: string): boolean {
  if (!s) return false;
  const clean = s.replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
  return (
    clean === 'TIN' ||
    clean === 'T I N' ||
    clean === 'TIN NO' ||
    clean === 'TIN #' ||
    clean === 'TIN NUMBER' ||
    clean === 'TAX ID' ||
    clean.startsWith('TAX IDENTIFICATION') ||
    ((clean.includes('PAYOR') ||
      clean.includes('PAYEE') ||
      clean.includes('SUPPLIER') ||
      clean.includes('VENDOR') ||
      clean.includes('CUSTOMER') ||
      clean.includes('TAXPAYER')) &&
      /\bTIN\b/.test(clean)) ||
    /^TIN\b/.test(clean)
  );
}

function importTinDigitsMatch(
  candidateDigits: string,
  queryDigits: string
): 'EXACT' | 'BRANCH' | null {
  if (!candidateDigits || !queryDigits) return null;
  if (candidateDigits === queryDigits) return 'EXACT';
  if (
    queryDigits.length === 9 &&
    candidateDigits.length === 12 &&
    candidateDigits.endsWith('000') &&
    candidateDigits.slice(0, 9) === queryDigits
  ) {
    return 'BRANCH';
  }
  if (
    queryDigits.length === 12 &&
    queryDigits.endsWith('000') &&
    candidateDigits.length === 9 &&
    queryDigits.slice(0, 9) === candidateDigits
  ) {
    return 'BRANCH';
  }
  return null;
}

export function importFilingMatrix(
  matrix: string[][],
  fallbackMode: LedgerMode,
  sheetNameHint?: string,
  existingTins?: TinRecord[]
): ImportedLedgerResult {
  if (matrix.length === 0) {
    return { detectedMode: null, rows: [], extractedTins: [], autoFixedCount: 0 };
  }

  const sheetHintUpper = normalizeHeader(sheetNameHint || '');
  let detectedMode: LedgerMode | null =
    sheetHintUpper.includes('PURCHASE') || sheetHintUpper.includes('EXPENSE')
      ? 'PURCHASES'
      : sheetHintUpper.includes('SALE')
      ? 'SALES'
      : null;
  let headerRowIdx = -1;

  for (let r = 0; r < Math.min(30, matrix.length); r++) {
    const rowNorm = matrix[r].map(normalizeHeader);
    if (
      rowNorm.includes('PURCHASES') ||
      rowNorm.includes('EXPENSES') ||
      rowNorm.some(
        (c) =>
          c.includes('PAYEE/SUPPLIER') ||
          c.includes('PAYEE') ||
          c.includes('SUPPLIER') ||
          c.includes('WITHHOLDING AGENT') ||
          c.includes('ACCOUNT TITLE')
      )
    ) {
      detectedMode = 'PURCHASES';
    } else if (
      rowNorm[0] === 'SALES' ||
      rowNorm.some((c) => c.includes('PRIVATE OR GOVT')) ||
      (rowNorm.includes('PAYOR') && !rowNorm.some((c) => c.includes('PAYEE') || c.includes('SUPPLIER')))
    ) {
      if (detectedMode === null) detectedMode = 'SALES';
    }

    const hasDateCol = rowNorm.some(
      (c) =>
        c === 'DATE' ||
        c === 'TXN DATE' ||
        c === 'TRANSACTION DATE' ||
        c === 'OR DATE' ||
        c === 'INVOICE DATE'
    );
    const hasPartyOrTaxCol = rowNorm.some(
      (c) =>
        c === 'PAYOR' ||
        c.includes('PAYEE') ||
        c.includes('SUPPLIER') ||
        isTinHeaderLabel(c) ||
        c.includes('PARTICULAR')
    );

    if (hasDateCol && hasPartyOrTaxCol) {
      headerRowIdx = r;
      break;
    }
  }

  if (headerRowIdx < 0 && sheetNameHint) {
    // Sheet has no recognizable ledger columns (e.g. blank or notes sheet)
    return { detectedMode: null, rows: [], extractedTins: [], autoFixedCount: 0 };
  }

  const mode = detectedMode ?? fallbackMode;
  const mainHdr = headerRowIdx >= 0 ? matrix[headerRowIdx].map(normalizeHeader) : [];
  const prevHdr1 = headerRowIdx > 0 ? matrix[headerRowIdx - 1].map(normalizeHeader) : [];
  const prevHdr2 = headerRowIdx > 1 ? matrix[headerRowIdx - 2].map(normalizeHeader) : [];
  const nextHdr1 =
    headerRowIdx >= 0 && headerRowIdx + 1 < matrix.length
      ? matrix[headerRowIdx + 1].map(normalizeHeader)
      : [];
  const nextIsSubheader = nextHdr1.some((h) => h === '1%' || h === '2%' || h === '5%');

  type ColPredicate = (h: string, p1: string, p2: string, idx: number) => boolean;

  const findCol = (pred: ColPredicate, positionalFallback: number): number => {
    const colCount = Math.max(mainHdr.length, prevHdr1.length, prevHdr2.length, nextHdr1.length);
    for (let c = 0; c < colCount; c++) {
      const subOrMain = nextIsSubheader ? nextHdr1[c] || mainHdr[c] || '' : mainHdr[c] || '';
      const parentOrPrev = nextIsSubheader ? mainHdr[c] || prevHdr1[c] || '' : prevHdr1[c] || '';
      if (pred(subOrMain, parentOrPrev, prevHdr2[c] || '', c)) return c;
    }
    return headerRowIdx >= 0 ? -1 : positionalFallback;
  };

  const findColInOrder = (preds: ColPredicate[], positionalFallback: number): number => {
    const colCount = Math.max(mainHdr.length, prevHdr1.length, prevHdr2.length, nextHdr1.length);
    for (const pred of preds) {
      for (let c = 0; c < colCount; c++) {
        const subOrMain = nextIsSubheader ? nextHdr1[c] || mainHdr[c] || '' : mainHdr[c] || '';
        const parentOrPrev = nextIsSubheader ? mainHdr[c] || prevHdr1[c] || '' : prevHdr1[c] || '';
        if (pred(subOrMain, parentOrPrev, prevHdr2[c] || '', c)) return c;
      }
    }
    return headerRowIdx >= 0 ? -1 : positionalFallback;
  };

  const isPurchasesLayout =
    mode === 'PURCHASES' ||
    mainHdr.some(
      (h) =>
        h.includes('PAYEE/SUPPLIER') ||
        h.includes('WITHHOLDING AGENT') ||
        h.includes('ACCOUNT TITLE') ||
        h.includes('SUPPORTING DOCS')
    );

  const findAddress2Col = (addrIdx: number, fallbackIdx: number): number => {
    const explicit = findCol(
      (h, p1) =>
        h.includes('CITY') ||
        h.includes('DISTRICT') ||
        h.includes('ADDRESS 2') ||
        p1.includes('CITY') ||
        p1.includes('DISTRICT') ||
        p1.includes('ADDRESS 2'),
      -1
    );
    if (explicit >= 0 && explicit !== addrIdx) return explicit;
    if (
      addrIdx >= 0 &&
      addrIdx + 1 < Math.max(mainHdr.length, prevHdr1.length) &&
      (mainHdr[addrIdx + 1] ?? '') === '' &&
      (prevHdr1[addrIdx + 1] ?? '') === '' &&
      (nextHdr1[addrIdx + 1] ?? '') === ''
    ) {
      return addrIdx + 1;
    }
    return headerRowIdx >= 0 ? -1 : fallbackIdx;
  };

  const pAddr1 = findCol(
    (h, p1) =>
      h.startsWith('ADDRESS') ||
      h.includes('BRGY') ||
      h.includes('BARANGAY') ||
      h.includes('MUNICIPALITY') ||
      p1.startsWith('ADDRESS') ||
      p1.includes('BRGY'),
    6
  );
  const pAddr2 = findAddress2Col(pAddr1, -1);

  const sAddr1 = findCol(
    (h, p1) =>
      h.startsWith('ADDRESS') ||
      h.includes('BRGY') ||
      h.includes('BARANGAY') ||
      h.includes('MUNICIPALITY') ||
      p1.startsWith('ADDRESS') ||
      p1.includes('BRGY'),
    5
  );
  const sAddr2 = findAddress2Col(sAddr1, 6);

  const isNonVatHeader = (s: string) =>
    s.includes('NON-VAT') ||
    s.includes('NON VAT') ||
    s.includes('NONVAT') ||
    s.includes('VAT EXEMPT') ||
    s === 'EXEMPT' ||
    s.includes('ZERO RATED') ||
    s.includes('ZERO-RATED');

  const isGrossHeader = (s: string) =>
    s.includes('GROSS OF VAT') ||
    s.includes('GROSS VAT') ||
    s === 'GROSS' ||
    s === 'GROSS AMOUNT' ||
    s === 'GROSS PURCHASES' ||
    s === 'GROSS SALES' ||
    s === 'VATABLE' ||
    s === 'VATABLE AMOUNT' ||
    s === 'VATABLE PURCHASES' ||
    s === 'VATABLE SALES';

  const isNetHeader = (s: string) =>
    s.includes('NET OF VAT') ||
    s.includes('NET VAT') ||
    s === 'NET' ||
    s === 'NET AMOUNT' ||
    s === 'NET PURCHASES' ||
    s === 'NET SALES' ||
    s === 'VATABLE NET';

  const isVatHeader = (h: string, p1: string) =>
    (h === 'VAT' ||
      h === 'INPUT VAT' ||
      h === 'OUTPUT VAT' ||
      h === 'VAT AMOUNT' ||
      h === 'VAT (12%)' ||
      h === 'VAT 12%' ||
      h === '12% VAT' ||
      (h === '' && (p1 === 'VAT' || p1 === 'INPUT VAT' || p1 === 'OUTPUT VAT'))) &&
    !p1.includes('WITHHOLDING');

  const isExactTotalHeader = (h: string, p1: string) => h === 'TOTAL' || (h === '' && p1 === 'TOTAL');

  const isTotalAliasHeader = (s: string) =>
    s !== '' &&
    !s.includes('WITHHOLDING') &&
    !s.includes('WHT') &&
    !s.includes('SUBTOTAL') &&
    !s.includes('SUB-TOTAL') &&
    (s === 'TOTAL AMOUNT' ||
      s === 'TOTAL PURCHASES' ||
      s === 'TOTAL PURCHASE' ||
      s === 'TOTAL EXPENSES' ||
      s === 'TOTAL EXPENSE' ||
      s === 'TOTAL SALES' ||
      s === 'TOTAL COST' ||
      s === 'INVOICE TOTAL' ||
      s === 'GROSS TOTAL' ||
      s === 'NET TOTAL' ||
      s === 'TOTAL (PHP)' ||
      s === 'TOTAL AMOUNT (PHP)' ||
      (s.startsWith('TOTAL ') && !s.includes('TAX') && !s.includes('VAT')));

  const datePred: ColPredicate = (h, p1) =>
    h === 'DATE' ||
    p1 === 'DATE' ||
    h === 'TXN DATE' ||
    h === 'TRANSACTION DATE' ||
    h === 'OR DATE' ||
    h === 'INVOICE DATE';

  const colMap = isPurchasesLayout
    ? {
        date: findCol(datePred, 0),
        month: findCol((h, p1) => h === 'MONTH' || p1 === 'MONTH', 1),
        branch: findCol((h, p1) => h.includes('BRANCH') || h.includes('TRADE NAME') || p1.includes('BRANCH'), 2),
        payor: findCol((h, p1) => h.includes('PAYEE') || h.includes('SUPPLIER') || h === 'PAYOR' || p1.includes('PAYEE'), 3),
        classification: findCol((h, p1) => h.includes('CLASSIFICATION') || p1.includes('CLASSIFICATION'), 4),
        tin: findCol((h, p1) => isTinHeaderLabel(h) || isTinHeaderLabel(p1), 5),
        address: pAddr1,
        address2: pAddr2,
        supportingDocs: findCol((h, p1) => h.includes('SUPPORTING') || p1.includes('SUPPORTING'), 8),
        referenceNo: findCol((h, p1) => h.includes('REFERENCE') || p1.includes('REFERENCE') || h === 'INV NO' || h === 'INVOICE NO', 9),
        particular: findCol((h, p1) => h.includes('PARTICULAR') || p1.includes('PARTICULAR'), 10),
        accountTitle: findCol((h, p1) => h.includes('ACCOUNT TITLE') || p1.includes('ACCOUNT TITLE'), 11),
        category: findCol((h, p1) => h.includes('GOODS, SERVICES') || h.includes('GOODS/SERVICES') || p1.includes('GOODS, SERVICES'), 12),
        withholdingAgent: findCol((h, p1) => h.includes('WITHHOLDING AGENT') || p1.includes('WITHHOLDING AGENT'), 13),
        privateOrGovt: -1,
        nonVatExempt: findCol((h, p1, p2) => isNonVatHeader(h) || isNonVatHeader(p1) || isNonVatHeader(p2), 14),
        grossOfVat: findColInOrder(
          [
            (h, p1) => h.includes('GROSS OF VAT') || p1.includes('GROSS OF VAT'),
            (h, p1, p2) => isGrossHeader(h) || isGrossHeader(p1) || isGrossHeader(p2),
          ],
          15
        ),
        netOfVat: findColInOrder(
          [
            (h, p1) => h.includes('NET OF VAT') || p1.includes('NET OF VAT'),
            (h, p1, p2) => isNetHeader(h) || isNetHeader(p1) || isNetHeader(p2),
          ],
          16
        ),
        vat: findCol((h, p1) => isVatHeader(h, p1), 17),
        total: findColInOrder(
          [
            isExactTotalHeader,
            (h, p1, p2) => isTotalAliasHeader(h) || isTotalAliasHeader(p1) || isTotalAliasHeader(p2),
          ],
          18
        ),
        wtGoods1: findCol((h, p1) => h === '1%' || p1 === 'GOODS', 19),
        wtServices2: findCol((h, p1) => h === '2%' || p1 === 'SERVICES', 20),
        wtRental5: findCol((h, p1) => (h === '5%' && p1 === 'RENTAL') || p1 === 'RENTAL' || h === '5%', 21),
        wtVat5: -1,
        actual: -1,
        remarks: -1,
      }
    : {
        date: findCol(datePred, 0),
        month: findCol((h, p1) => h === 'MONTH' || p1 === 'MONTH', 1),
        branch: findCol((h, p1) => h.includes('BRANCH') || h.includes('TRADE NAME') || p1.includes('BRANCH'), 2),
        payor: findCol((h, p1) => h === 'PAYOR' || p1 === 'PAYOR' || h.includes('SUPPLIER') || h.includes('PAYEE'), 3),
        classification: -1,
        tin: findCol((h, p1) => isTinHeaderLabel(h) || isTinHeaderLabel(p1), 4),
        address: sAddr1,
        address2: sAddr2,
        supportingDocs: -1,
        referenceNo: -1,
        particular: -1,
        accountTitle: -1,
        category: findCol((h, p1) => h.includes('GOODS, SERVICES') || h.includes('GOODS/SERVICES') || p1.includes('GOODS, SERVICES'), 7),
        withholdingAgent: -1,
        privateOrGovt: findCol((h, p1) => h.includes('PRIVATE') || p1.includes('PRIVATE'), 8),
        nonVatExempt: findCol((h, p1, p2) => isNonVatHeader(h) || isNonVatHeader(p1) || isNonVatHeader(p2), 9),
        grossOfVat: findColInOrder(
          [
            (h, p1) => h.includes('GROSS OF VAT') || p1.includes('GROSS OF VAT'),
            (h, p1, p2) => isGrossHeader(h) || isGrossHeader(p1) || isGrossHeader(p2),
          ],
          10
        ),
        netOfVat: findColInOrder(
          [
            (h, p1) => h.includes('NET OF VAT') || p1.includes('NET OF VAT'),
            (h, p1, p2) => isNetHeader(h) || isNetHeader(p1) || isNetHeader(p2),
          ],
          11
        ),
        vat: findCol((h, p1) => isVatHeader(h, p1), 12),
        total: findColInOrder(
          [
            isExactTotalHeader,
            (h, p1, p2) => isTotalAliasHeader(h) || isTotalAliasHeader(p1) || isTotalAliasHeader(p2),
          ],
          13
        ),
        wtGoods1: findCol((h, p1) => h === '1%' || p1 === 'GOODS', 14),
        wtServices2: findCol((h, p1) => h === '2%' || p1 === 'SERVICES', 15),
        wtRental5: findCol((h, p1) => (h === '5%' && p1 === 'RENTAL') || p1 === 'RENTAL', 16),
        wtVat5: findCol((h, p1) => (h === '5%' && p1 === 'VAT') || p1 === 'VAT', 17),
        actual: findCol((h, p1, p2) => h === 'ACTUAL' || p1 === 'ACTUAL' || p2 === 'ACTUAL', 18),
        remarks: findCol((h, p1, p2) => h === 'REMARKS' || p1 === 'REMARKS' || p2 === 'REMARKS', 19),
      };

  const startRow = headerRowIdx >= 0 ? headerRowIdx + (nextIsSubheader ? 2 : 1) : 0;
  const importedRows: LedgerRow[] = [];
  const tinMap = new Map<string, TinRecord>();
  const explicitClassByDigits = new Map<string, PayeeClassification>();
  const now = new Date().toISOString();
  let autoFixedCount = 0;

  const existingTinList = (existingTins ?? []).filter((t) =>
    Boolean((t.digits || normalizeTinDigits(t.tin)) && t.payor?.trim())
  );

  const findTinMatchForImport = (
    digits: string
  ): { record?: TinRecord; classification?: PayeeClassification } => {
    if (!isValidTinDigits(digits)) return {};
    const inFileValues = Array.from(tinMap.values());
    const inFileMatch =
      inFileValues.find((t) => importTinDigitsMatch(t.digits, digits) === 'EXACT') ??
      inFileValues.find((t) => importTinDigitsMatch(t.digits, digits) === 'BRANCH');

    const existingMatch =
      existingTinList.find(
        (t) => importTinDigitsMatch(t.digits || normalizeTinDigits(t.tin), digits) === 'EXACT'
      ) ??
      existingTinList.find(
        (t) => importTinDigitsMatch(t.digits || normalizeTinDigits(t.tin), digits) === 'BRANCH'
      );

    let matchedClass: PayeeClassification | undefined;
    for (const [k, cls] of explicitClassByDigits.entries()) {
      if (importTinDigitsMatch(k, digits) === 'EXACT') {
        matchedClass = cls;
        break;
      }
    }
    if (!matchedClass) {
      for (const [k, cls] of explicitClassByDigits.entries()) {
        if (importTinDigitsMatch(k, digits) === 'BRANCH') {
          matchedClass = cls;
          break;
        }
      }
    }
    if (
      !matchedClass &&
      (existingMatch?.defaultPayeeClassification === 'INDIVIDUAL' ||
        existingMatch?.defaultPayeeClassification === 'CORP')
    ) {
      matchedClass = existingMatch.defaultPayeeClassification;
    }

    if (!inFileMatch && !existingMatch) {
      return { classification: matchedClass };
    }

    const pickStr = (primary?: string, fallback?: string): string =>
      primary && primary.trim() ? primary : fallback || '';

    return {
      record: {
        id: inFileMatch?.id ?? existingMatch?.id ?? `tin-${digits}`,
        tin: formatTin(digits),
        digits,
        payor: pickStr(inFileMatch?.payor, existingMatch?.payor),
        branchTradeName: pickStr(inFileMatch?.branchTradeName, existingMatch?.branchTradeName),
        address: pickStr(inFileMatch?.address, existingMatch?.address),
        address2: pickStr(inFileMatch?.address2, existingMatch?.address2),
        defaultPrivateOrGovt:
          inFileMatch?.defaultPrivateOrGovt ?? existingMatch?.defaultPrivateOrGovt ?? 'PRIVATE',
        defaultCategory:
          inFileMatch?.defaultCategory ?? existingMatch?.defaultCategory ?? 'GOODS',
        defaultTaxStatus:
          inFileMatch?.defaultTaxStatus ?? existingMatch?.defaultTaxStatus ?? 'VATABLE',
        defaultPayeeClassification: matchedClass,
        defaultAccountTitle: pickStr(
          inFileMatch?.defaultAccountTitle,
          existingMatch?.defaultAccountTitle
        ),
        defaultWithholdingAgent:
          inFileMatch?.defaultWithholdingAgent ?? existingMatch?.defaultWithholdingAgent,
        createdAt: inFileMatch?.createdAt ?? existingMatch?.createdAt ?? now,
        updatedAt: now,
      },
      classification: matchedClass,
    };
  };

  let lastHeader = {
    date: '',
    month: '',
    branchTradeName: '',
    payor: '',
    tin: '',
    address: '',
    address2: '',
  };

  for (let r = startRow; r < matrix.length; r++) {
    const cells = matrix[r];
    if (!cells || cells.every((c) => !c || c === '-')) continue;

    const getCell = (idx: number) => (idx >= 0 ? stripControlChars(cells[idx] || '') : '');

    const rawDate = normalizeImportedDateCell(getCell(colMap.date));
    const rawMonth = getCell(colMap.month);
    const rawBranch = getCell(colMap.branch);
    const rawPayor = getCell(colMap.payor);
    const rawTin = getCell(colMap.tin);
    const rawAddress = getCell(colMap.address);
    const rawAddress2 = getCell(colMap.address2);
    const rawSupportingDocs = getCell(colMap.supportingDocs).trim();
    const rawReferenceNo = getCell(colMap.referenceNo).trim();
    const rawParticular = getCell(colMap.particular).trim();
    const rawAccountTitle = getCell(colMap.accountTitle).trim();
    const rawCategory = normalizeHeader(getCell(colMap.category));
    const rawPrivGovt = normalizeHeader(getCell(colMap.privateOrGovt));
    const rawClass = normalizeHeader(getCell(colMap.classification));
    const rawAgent = normalizeHeader(getCell(colMap.withholdingAgent));

    const rawDateUpper = normalizeHeader(rawDate);
    const rawPayorUpper = normalizeHeader(rawPayor);
    const rawParticularUpper = normalizeHeader(rawParticular);
    const rawAccountUpper = normalizeHeader(rawAccountTitle);
    const firstNonEmpty = normalizeHeader(cells.find((c) => Boolean(c && c.trim())) ?? '');
    const hasAnyIdentifier = Boolean(
      rawDate ||
        rawPayor ||
        rawBranch ||
        rawTin ||
        rawSupportingDocs ||
        rawReferenceNo ||
        rawParticular ||
        rawAccountTitle
    );

    if (
      isSummaryRowLabel(rawDateUpper) ||
      (!rawDate &&
        !rawTin &&
        (isSummaryRowLabel(rawPayorUpper) ||
          isSummaryRowLabel(firstNonEmpty) ||
          isSummaryRowLabel(rawParticularUpper) ||
          isSummaryRowLabel(rawAccountUpper))) ||
      !hasAnyIdentifier
    ) {
      continue;
    }

    let nonVatExempt = parseAmount(getCell(colMap.nonVatExempt));
    let grossOfVat = parseAmount(getCell(colMap.grossOfVat));
    let netOfVat = parseAmount(getCell(colMap.netOfVat));
    let vat = parseAmount(getCell(colMap.vat));
    const rawTotal = parseAmount(getCell(colMap.total));
    const wtGoods1 = parseAmount(getCell(colMap.wtGoods1));
    const wtServices2 = parseAmount(getCell(colMap.wtServices2));
    const wtRental5 = parseAmount(getCell(colMap.wtRental5));
    const wtVat5 = parseAmount(getCell(colMap.wtVat5));
    const actual = parseAmount(getCell(colMap.actual));
    const remarks = stripControlChars(getCell(colMap.remarks)).slice(0, 500);

    const hasTransactionData =
      rawDate !== '' ||
      rawPayor !== '' ||
      rawCategory !== '' ||
      nonVatExempt !== null ||
      grossOfVat !== null ||
      netOfVat !== null ||
      vat !== null ||
      rawTotal !== null ||
      actual !== null;

    if (!hasTransactionData) continue;

    let repairedRowMath = false;

    if (grossOfVat !== null && grossOfVat > 0) {
      const calcNet = round2(grossOfVat / 1.12);
      const calcVat = round2(grossOfVat - calcNet);
      const currentNetPlusVat = round2((netOfVat ?? 0) + (vat ?? 0));
      if (
        netOfVat === null ||
        netOfVat <= 0 ||
        vat === null ||
        vat <= 0 ||
        Math.abs(currentNetPlusVat - grossOfVat) > 0.05
      ) {
        if (
          vat !== null &&
          vat > 0 &&
          (netOfVat === null || netOfVat <= 0) &&
          vat < grossOfVat &&
          Math.abs(vat - calcVat) <= 0.15
        ) {
          netOfVat = round2(grossOfVat - vat);
        } else if (
          netOfVat !== null &&
          netOfVat > 0 &&
          (vat === null || vat <= 0) &&
          netOfVat < grossOfVat &&
          Math.abs(netOfVat - calcNet) <= 0.15
        ) {
          vat = round2(grossOfVat - netOfVat);
        } else {
          netOfVat = calcNet;
          vat = calcVat;
        }
        repairedRowMath = true;
      }
    } else if (grossOfVat !== null && grossOfVat < 0) {
      const calcNet = round2(grossOfVat / 1.12);
      const calcVat = round2(grossOfVat - calcNet);
      const currentNetPlusVat = round2((netOfVat ?? 0) + (vat ?? 0));
      if (
        netOfVat === null ||
        vat === null ||
        Math.abs(currentNetPlusVat - grossOfVat) > 0.05
      ) {
        netOfVat = calcNet;
        vat = calcVat;
        repairedRowMath = true;
      }
    } else if ((grossOfVat === null || grossOfVat === 0) && ((netOfVat ?? 0) > 0 || (vat ?? 0) > 0)) {
      if ((netOfVat ?? 0) > 0 && (vat === null || vat <= 0)) {
        vat = round2((netOfVat ?? 0) * 0.12);
      } else if ((vat ?? 0) > 0 && (netOfVat === null || netOfVat <= 0)) {
        netOfVat = round2((vat ?? 0) / 0.12);
      }
      grossOfVat = round2((netOfVat ?? 0) + (vat ?? 0));
      repairedRowMath = true;
    } else if (
      nonVatExempt === null &&
      grossOfVat === null &&
      netOfVat === null &&
      vat === null &&
      rawTotal !== null &&
      rawTotal !== 0
    ) {
      nonVatExempt = round2(rawTotal);
    }

    const hasOwnHeader = Boolean(rawDate || rawPayor || rawBranch || rawTin);
    const date = (rawDate || (hasOwnHeader ? '' : lastHeader.date)).slice(0, 32);
    const month = (rawMonth || deriveMonthFromDate(date) || (hasOwnHeader ? '' : lastHeader.month))
      .toUpperCase()
      .slice(0, 24);
    const rawBranchResolved = (rawBranch || (hasOwnHeader ? '' : lastHeader.branchTradeName))
      .toUpperCase()
      .slice(0, 200);
    const rawPayorResolved = (rawPayor || (hasOwnHeader ? '' : lastHeader.payor))
      .toUpperCase()
      .slice(0, 250);
    const tin = formatTin(rawTin || (hasOwnHeader ? '' : lastHeader.tin)).slice(0, 32);
    const rawAddressResolved = (rawAddress || (hasOwnHeader ? '' : lastHeader.address))
      .toUpperCase()
      .slice(0, 300);
    const rawAddress2Resolved = (rawAddress2 || (hasOwnHeader ? '' : lastHeader.address2))
      .toUpperCase()
      .slice(0, 300);

    const rowTinDigits = normalizeTinDigits(tin);
    const matchedFromTin = rowTinDigits ? findTinMatchForImport(rowTinDigits) : {};
    const matchedTinRec = matchedFromTin.record;

    const payor = (rawPayorResolved || matchedTinRec?.payor || '').toUpperCase().slice(0, 250);
    const branchTradeName = (rawBranchResolved || matchedTinRec?.branchTradeName || '')
      .toUpperCase()
      .slice(0, 200);
    const address = (rawAddressResolved || matchedTinRec?.address || '').toUpperCase().slice(0, 300);
    const address2 = (rawAddress2Resolved || matchedTinRec?.address2 || '').toUpperCase().slice(0, 300);

    if (rawDate || payor) {
      lastHeader = { date, month, branchTradeName, payor, tin, address, address2 };
    }

    const category: TransactionCategory =
      rawCategory === 'N/A'
        ? 'N/A'
        : rawCategory === 'SERVICES'
        ? 'SERVICES'
        : rawCategory === 'RENTAL'
        ? 'RENTAL'
        : 'GOODS';

    const privateOrGovt: EntityType =
      rawPrivGovt === 'GOVT'
        ? 'GOVT'
        : rawPrivGovt === 'PRIVATE'
        ? 'PRIVATE'
        : matchedTinRec?.defaultPrivateOrGovt ?? 'PRIVATE';
    const applyGovtVat5 = privateOrGovt === 'GOVT' && (wtVat5 ?? 0) > 0;

    const explicitClassFromCell: PayeeClassification | undefined = isPurchasesLayout
      ? rawClass.includes('IND')
        ? 'INDIVIDUAL'
        : rawClass.includes('CORP')
        ? 'CORP'
        : rawClass === 'N/A' || rawClass === 'NA'
        ? 'N/A'
        : undefined
      : undefined;

    const payeeClassification: PayeeClassification | undefined = isPurchasesLayout
      ? explicitClassFromCell ?? matchedFromTin.classification
      : undefined;

    const withholdingAgent: YesNo | undefined = isPurchasesLayout
      ? rawAgent === 'NO'
        ? 'NO'
        : rawAgent === 'YES'
        ? 'YES'
        : (wtGoods1 ?? 0) + (wtServices2 ?? 0) + (wtRental5 ?? 0) > 0
        ? 'YES'
        : 'NO'
      : undefined;

    const row: LedgerRow = {
      id: `imp-${Date.now()}-${r}-${Math.random().toString(36).slice(2, 7)}`,
      date,
      month,
      branchTradeName,
      payor,
      tin,
      address,
      address2,
      category,
      privateOrGovt,
      payeeClassification,
      supportingDocs: isPurchasesLayout
        ? rawSupportingDocs.toUpperCase().slice(0, 120)
        : undefined,
      referenceNo: isPurchasesLayout ? rawReferenceNo.slice(0, 120) : undefined,
      particular: isPurchasesLayout ? rawParticular.toUpperCase().slice(0, 300) : undefined,
      accountTitle: isPurchasesLayout
        ? rawAccountTitle.toUpperCase().slice(0, 150)
        : undefined,
      withholdingAgent,
      nonVatExempt,
      grossOfVat,
      netOfVat,
      vat,
      total: rawTotal,
      wtGoods1,
      wtServices2,
      wtRental5,
      wtVat5,
      actual,
      remarks,
      applyGovtVat5,
      manualOverride: repairedRowMath,
      createdAt: now,
      updatedAt: now,
    };

    if (rowTinDigits && rowTinDigits.length >= 9) {
      const effectiveClass = explicitClassFromCell ?? matchedFromTin.classification;
      if (effectiveClass) {
        explicitClassByDigits.set(rowTinDigits, effectiveClass);
      }
      if (payor) {
        const prevTin = tinMap.get(rowTinDigits);
        const taxStatus: TaxStatus = (grossOfVat ?? 0) > 0 ? 'VATABLE' : 'NON_VAT';
        tinMap.set(rowTinDigits, {
          id: prevTin?.id ?? `tin-${rowTinDigits}`,
          tin: formatTin(rowTinDigits),
          digits: rowTinDigits,
          payor: payor || prevTin?.payor || '',
          branchTradeName: branchTradeName || prevTin?.branchTradeName || '',
          address: address || prevTin?.address || '',
          address2: address2 || prevTin?.address2 || '',
          defaultPrivateOrGovt:
            !isPurchasesLayout
              ? privateOrGovt
              : prevTin?.defaultPrivateOrGovt ?? matchedTinRec?.defaultPrivateOrGovt ?? 'PRIVATE',
          defaultCategory: category || prevTin?.defaultCategory || 'GOODS',
          defaultTaxStatus: taxStatus,
          defaultPayeeClassification:
            effectiveClass ?? prevTin?.defaultPayeeClassification ?? 'N/A',
          defaultAccountTitle:
            (row.accountTitle && row.accountTitle.trim()) ||
            prevTin?.defaultAccountTitle ||
            matchedTinRec?.defaultAccountTitle ||
            '',
          defaultWithholdingAgent:
            withholdingAgent ??
            prevTin?.defaultWithholdingAgent ??
            matchedTinRec?.defaultWithholdingAgent ??
            'YES',
          createdAt: prevTin?.createdAt ?? now,
          updatedAt: now,
        });
      }
    }

    importedRows.push(row);
  }

  // Detect sheet TOTAL convention (Ex-VAT vs Gross) for PURCHASES so broken/missing totals repair consistently
  let exVatMatches = 0;
  let grossMatches = 0;
  if (isPurchasesLayout) {
    for (const row of importedRows) {
      if ((row.grossOfVat ?? 0) <= 0 || row.total === null) continue;
      const grossTotal = round2((row.nonVatExempt ?? 0) + (row.grossOfVat ?? 0));
      const exVatTotal = round2((row.nonVatExempt ?? 0) + (row.netOfVat ?? 0));
      const matchesGross = Math.abs(row.total - grossTotal) <= 0.05;
      const matchesExVat = Math.abs(row.total - exVatTotal) <= 0.05;
      if (matchesExVat && !matchesGross) exVatMatches += 1;
      else if (matchesGross && !matchesExVat) grossMatches += 1;
    }
  }
  const preferExVatTotal = isPurchasesLayout && exVatMatches > grossMatches;

  for (const row of importedRows) {
    const wasMathRepaired = row.manualOverride;
    const grossTotal = round2((row.nonVatExempt ?? 0) + (row.grossOfVat ?? 0));
    const exVatTotal = round2((row.nonVatExempt ?? 0) + (row.netOfVat ?? 0));
    let fixedTotalThisRow = false;

    if (grossTotal !== 0 || exVatTotal !== 0) {
      const matchesGross = row.total !== null && Math.abs(row.total - grossTotal) <= 0.05;
      const matchesExVat =
        isPurchasesLayout &&
        row.total !== null &&
        exVatTotal !== 0 &&
        Math.abs(row.total - exVatTotal) <= 0.05;

      if (matchesGross) {
        row.total = grossTotal;
        row.manualOverride = false;
      } else if (matchesExVat) {
        row.total = exVatTotal;
        row.manualOverride = (row.grossOfVat ?? 0) !== 0;
      } else {
        row.total = preferExVatTotal ? exVatTotal : grossTotal;
        row.manualOverride = preferExVatTotal && (row.grossOfVat ?? 0) !== 0;
        fixedTotalThisRow = true;
      }
    } else {
      row.manualOverride = false;
    }

    if (fixedTotalThisRow || wasMathRepaired) {
      autoFixedCount += 1;
    }
  }

  return {
    detectedMode: isPurchasesLayout ? 'PURCHASES' : detectedMode ?? fallbackMode,
    rows: importedRows,
    extractedTins: Array.from(tinMap.values()),
    autoFixedCount,
  };
}

export function importFilingCsv(
  csvText: string,
  fallbackMode: LedgerMode,
  existingTins?: TinRecord[]
): ImportedLedgerResult {
  const matrix = parseCsvMatrix(csvText);
  return importFilingMatrix(matrix, fallbackMode, undefined, existingTins);
}

/**
 * Exports either the 20-column SALES layout or the exact 22-column PURCHASES layout.
 */
export function exportFilingCsv(mode: LedgerMode, rows: LedgerRow[]): string {
  if (mode === 'PURCHASES') {
    const header1 = [
      'PURCHASES',
      '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
      'WITHHOLDING TAX',
      '',
      '',
    ];
    const header2 = [
      '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
      'GOODS',
      'SERVICES',
      'RENTAL',
    ];
    const header3 = [
      'DATE',
      'MONTH',
      'BRANCH/ TRADE NAME',
      'PAYEE/SUPPLIER',
      'CLASSIFICATION OF PAYEE/SUPPLIER (N/A, INDIVIDUAL OR CORP)',
      'TIN',
      'ADDRESS (BARANGAY / MUNICIPALITY)',
      'ADDRESS (CITY / DISTRICT)',
      'SUPPORTING DOCS',
      'REFERENCE NO.',
      'PARTICULAR',
      'ACCOUNT TITLE',
      'N/A, GOODS, SERVICES OR RENTAL',
      'WITHHOLDING AGENT (YES OR NO)',
      'NON-VAT/VAT EXEMPT',
      'GROSS OF VAT',
      'NET OF VAT',
      'VAT',
      'TOTAL',
      '1%',
      '2%',
      '5%',
    ];

    const dataLines = rows.map((r) => [
      r.date,
      r.month,
      r.branchTradeName,
      r.payor,
      r.payeeClassification ?? 'N/A',
      r.tin,
      r.address,
      r.address2 ?? '',
      r.supportingDocs ?? '',
      r.referenceNo ?? '',
      r.particular ?? '',
      r.accountTitle ?? '',
      r.category,
      r.withholdingAgent ?? 'NO',
      formatAccounting(r.nonVatExempt),
      formatAccounting(r.grossOfVat),
      formatAccounting(r.netOfVat),
      formatAccounting(r.vat),
      formatAccounting(r.total),
      formatAccounting(r.wtGoods1),
      formatAccounting(r.wtServices2),
      formatAccounting(r.wtRental5),
    ]);

    return '\uFEFF' + [header1, header2, header3, ...dataLines].map((line) => line.map(escapeCsvCell).join(',')).join('\r\n');
  }

  const header1 = [
    'SALES',
    '', '', '', '', '', '', '', '', '', '', '', '', '',
    'WITHHOLDING TAX',
    '', '', '',
    'ACTUAL',
    'REMARKS',
  ];
  const header2 = [
    '', '', '', '', '', '', '', '', '', '', '', '', '', '',
    'GOODS',
    'SERVICES',
    'RENTAL',
    'VAT',
    '', '',
  ];
  const header3 = [
    'DATE',
    'MONTH',
    'BRANCH/ TRADE NAME',
    'PAYOR',
    'TIN',
    'ADDRESS (BARANGAY / MUNICIPALITY)',
    'ADDRESS (CITY / DISTRICT)',
    'GOODS, SERVICES OR RENTAL',
    'PRIVATE OR GOVT',
    'NON-VAT/VAT EXEMPT',
    'GROSS OF VAT',
    'NET OF VAT',
    'VAT',
    'TOTAL',
    '1%',
    '2%',
    '5%',
    '5%',
    '',
    '',
  ];

  const dataLines = rows.map((r) => [
    r.date,
    r.month,
    r.branchTradeName,
    r.payor,
    r.tin,
    r.address,
    r.address2 ?? '',
    r.category,
    r.privateOrGovt,
    formatAccounting(r.nonVatExempt),
    formatAccounting(r.grossOfVat),
    formatAccounting(r.netOfVat),
    formatAccounting(r.vat),
    formatAccounting(r.total),
    formatAccounting(r.wtGoods1),
    formatAccounting(r.wtServices2),
    formatAccounting(r.wtRental5),
    formatAccounting(r.wtVat5),
    formatAccounting(r.actual),
    r.remarks,
  ]);

  return '\uFEFF' + [header1, header2, header3, ...dataLines].map((line) => line.map(escapeCsvCell).join(',')).join('\r\n');
}

export function triggerFileDownload(filename: string, content: string, mimeType = 'text/csv;charset=utf-8;') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
