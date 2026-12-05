import { strFromU8, unzipSync } from 'fflate';
import type { LedgerMode, LedgerRow, TinRecord } from '../types/tax';
import { importFilingMatrix } from './csvCodec';

const MAX_XLSX_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_XLSX_IMPORT_ROWS_PER_SHEET = 25_000;

export interface ImportedWorkbookResult {
  salesRows: LedgerRow[];
  purchasesRows: LedgerRow[];
  extractedTins: TinRecord[];
  sheetSummaries: { sheetName: string; mode: LedgerMode; rowCount: number }[];
}

function parseColIndexFromRef(ref: string): number {
  const match = /^([A-Z]+)/i.exec(ref);
  if (!match) return -1;
  const letters = match[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function parseXmlDoc(xmlText: string): Document {
  return new DOMParser().parseFromString(xmlText, 'application/xml');
}

function extractSharedStringsList(xmlText: string): string[] {
  const doc = parseXmlDoc(xmlText);
  const items = doc.getElementsByTagName('si');
  const out: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const tNodes = items[i].getElementsByTagName('t');
    let text = '';
    for (let j = 0; j < tNodes.length; j++) {
      text += tNodes[j].textContent ?? '';
    }
    out.push(text);
  }
  return out;
}

function isExcelDateFormatCode(formatCode: string): boolean {
  const cleaned = (formatCode || '')
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .toLowerCase();
  return /[ymd]/.test(cleaned) && !/[#0]/.test(cleaned);
}

function extractDateStyleIndices(stylesXml: string | null): Set<number> {
  const dateStyles = new Set<number>();
  if (!stylesXml) return dateStyles;
  const doc = parseXmlDoc(stylesXml);
  const customDateNumFmtIds = new Set<number>();
  const numFmts = doc.getElementsByTagName('numFmt');
  for (let i = 0; i < numFmts.length; i++) {
    const id = parseInt(numFmts[i].getAttribute('numFmtId') ?? '', 10);
    const code = numFmts[i].getAttribute('formatCode') ?? '';
    if (Number.isFinite(id) && isExcelDateFormatCode(code)) {
      customDateNumFmtIds.add(id);
    }
  }

  const cellXfsNode = doc.getElementsByTagName('cellXfs')[0];
  if (!cellXfsNode) return dateStyles;
  const xfs = cellXfsNode.getElementsByTagName('xf');
  for (let i = 0; i < xfs.length; i++) {
    const numFmtId = parseInt(xfs[i].getAttribute('numFmtId') ?? '', 10);
    if (!Number.isFinite(numFmtId)) continue;
    const isBuiltInDate =
      (numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47);
    if (isBuiltInDate || customDateNumFmtIds.has(numFmtId)) {
      dateStyles.add(i);
    }
  }
  return dateStyles;
}

function formatExcelSerialDate(serialRaw: string): string | null {
  const num = Number(serialRaw);
  if (!Number.isFinite(num)) return null;
  const serial = Math.floor(num);
  if (serial < 20000 || serial > 90000) return null;
  const utcMs = Date.UTC(1899, 11, 30) + serial * 86400000;
  const d = new Date(utcMs);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
}

function parseWorksheetFullMatrix(
  xmlText: string,
  sharedStrings: string[],
  dateStyleIndices: Set<number>
): string[][] {
  const doc = parseXmlDoc(xmlText);
  const rowNodes = doc.getElementsByTagName('row');
  const rows: string[][] = [];

  for (let r = 0; r < rowNodes.length && rows.length < MAX_XLSX_IMPORT_ROWS_PER_SHEET; r++) {
    const rowEl = rowNodes[r];
    const cellNodes = rowEl.getElementsByTagName('c');
    const rowArr: string[] = [];

    for (let c = 0; c < cellNodes.length; c++) {
      const cell = cellNodes[c];
      const ref = cell.getAttribute('r') ?? '';
      const colIdx = parseColIndexFromRef(ref);
      const targetIdx = colIdx >= 0 ? colIdx : rowArr.length;
      if (targetIdx > 150) continue;

      const cellType = cell.getAttribute('t') ?? '';
      const styleIdx = parseInt(cell.getAttribute('s') ?? '', 10);
      let val = '';

      if (cellType === 'inlineStr') {
        const tNodes = cell.getElementsByTagName('t');
        for (let k = 0; k < tNodes.length; k++) {
          val += tNodes[k].textContent ?? '';
        }
      } else {
        const vNode = cell.getElementsByTagName('v')[0];
        const rawVal = vNode?.textContent ?? '';
        if (cellType === 's') {
          const idx = parseInt(rawVal, 10);
          val =
            Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
              ? sharedStrings[idx]
              : '';
        } else if (cellType === 'b') {
          val = rawVal === '1' ? 'TRUE' : 'FALSE';
        } else if (cellType === 'str') {
          val = rawVal;
        } else if (rawVal && Number.isFinite(styleIdx) && dateStyleIndices.has(styleIdx)) {
          val = formatExcelSerialDate(rawVal) ?? rawVal;
        } else {
          val = rawVal;
        }
      }

      while (rowArr.length <= targetIdx) rowArr.push('');
      rowArr[targetIdx] = val.trim();
    }

    rows.push(rowArr);
  }

  return rows;
}

export async function importFilingXlsxWorkbook(
  file: File,
  fallbackMode: LedgerMode
): Promise<ImportedWorkbookResult> {
  if (file.size > MAX_XLSX_IMPORT_BYTES) {
    throw new Error('Excel file exceeds the 25 MB import limit.');
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(
      'Legacy binary .xls or invalid workbook detected. Please save as .xlsx or .csv and try again.'
    );
  }

  const zipEntries = unzipSync(bytes, {
    filter: (entry) => {
      const name = entry.name.toLowerCase();
      return (
        entry.originalSize <= 64 * 1024 * 1024 &&
        (name === 'xl/workbook.xml' ||
          name === 'xl/_rels/workbook.xml.rels' ||
          name === 'xl/sharedstrings.xml' ||
          name === 'xl/styles.xml' ||
          (name.startsWith('xl/worksheets/') && name.endsWith('.xml')))
      );
    },
  });

  const getEntryText = (targetPath: string): string | null => {
    const exact = zipEntries[targetPath];
    if (exact) return strFromU8(exact);
    const lowerTarget = targetPath.toLowerCase();
    for (const [key, data] of Object.entries(zipEntries)) {
      if (key.toLowerCase() === lowerTarget) return strFromU8(data);
    }
    return null;
  };

  const workbookXml = getEntryText('xl/workbook.xml');
  const relsXml = getEntryText('xl/_rels/workbook.xml.rels');

  const sheetMap: { name: string; path: string }[] = [];
  if (workbookXml) {
    const relTargets = new Map<string, string>();
    if (relsXml) {
      const relDoc = parseXmlDoc(relsXml);
      const rels = relDoc.getElementsByTagName('Relationship');
      for (let i = 0; i < rels.length; i++) {
        const id = rels[i].getAttribute('Id') ?? '';
        const target = rels[i].getAttribute('Target') ?? '';
        if (id && target) {
          const normalized = target.startsWith('/')
            ? target.slice(1)
            : target.startsWith('xl/')
            ? target
            : `xl/${target.replace(/^\.\//, '')}`;
          relTargets.set(id, normalized);
        }
      }
    }

    const wbDoc = parseXmlDoc(workbookXml);
    const sheets = wbDoc.getElementsByTagName('sheet');
    for (let i = 0; i < sheets.length; i++) {
      const name = sheets[i].getAttribute('name') || `Sheet${i + 1}`;
      const rId =
        sheets[i].getAttribute('r:id') ??
        sheets[i].getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'id'
        ) ??
        '';
      const target = relTargets.get(rId) || `xl/worksheets/sheet${i + 1}.xml`;
      sheetMap.push({ name, path: target });
    }
  }

  if (sheetMap.length === 0) {
    const fallbackSheets = Object.keys(zipEntries)
      .filter((k) => k.toLowerCase().startsWith('xl/worksheets/') && k.toLowerCase().endsWith('.xml'))
      .sort();
    fallbackSheets.forEach((path, idx) => {
      sheetMap.push({ name: `Sheet${idx + 1}`, path });
    });
  }

  const sharedStringsXml = getEntryText('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsXml ? extractSharedStringsList(sharedStringsXml) : [];
  const dateStyleIndices = extractDateStyleIndices(getEntryText('xl/styles.xml'));

  const salesRows: LedgerRow[] = [];
  const purchasesRows: LedgerRow[] = [];
  const tinMap = new Map<string, TinRecord>();
  const sheetSummaries: { sheetName: string; mode: LedgerMode; rowCount: number }[] = [];

  for (const sheet of sheetMap) {
    const sheetXml = getEntryText(sheet.path);
    if (!sheetXml) continue;
    const matrix = parseWorksheetFullMatrix(sheetXml, sharedStrings, dateStyleIndices);
    const parsed = importFilingMatrix(matrix, fallbackMode, sheet.name);
    if (parsed.rows.length === 0) continue;

    const sheetMode = parsed.detectedMode ?? fallbackMode;
    if (sheetMode === 'SALES') {
      salesRows.push(...parsed.rows);
    } else {
      purchasesRows.push(...parsed.rows);
    }
    parsed.extractedTins.forEach((tinRec) => {
      tinMap.set(tinRec.digits, tinRec);
    });
    sheetSummaries.push({
      sheetName: sheet.name,
      mode: sheetMode,
      rowCount: parsed.rows.length,
    });
  }

  return {
    salesRows,
    purchasesRows,
    extractedTins: Array.from(tinMap.values()),
    sheetSummaries,
  };
}
