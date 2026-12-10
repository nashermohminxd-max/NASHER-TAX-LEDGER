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
  autoFixedCount: number;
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

function parseRowNumFromRef(ref: string): number {
  const match = /(\d+)$/.exec(ref);
  if (!match) return -1;
  const n = parseInt(match[1], 10);
  return Number.isFinite(n) && n >= 1 ? n : -1;
}

function colIdxToLetters(colIdx: number): string {
  let n = colIdx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function shiftFormulaRefs(formula: string, dRow: number, dCol: number): string {
  return formula
    .split(/("(?:[^"]|"")*")/g)
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (full, absCol, colStr, absRow, rowStr) => {
        const colIdx = parseColIndexFromRef(colStr);
        const rowNum = parseInt(rowStr, 10);
        if (colIdx < 0 || !Number.isFinite(rowNum)) return full;
        const nextColIdx = absCol ? colIdx : colIdx + dCol;
        const nextRowNum = absRow ? rowNum : rowNum + dRow;
        if (nextColIdx < 0 || nextRowNum < 1) return full;
        return `${absCol}${colIdxToLetters(nextColIdx)}${absRow}${nextRowNum}`;
      });
    })
    .join('');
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

interface RawWorksheetCell {
  rowNum: number;
  colIdx: number;
  cellType: string;
  styleIdx: number;
  rawVal: string;
  formula: string;
  staticText: string | null;
}

function splitFormulaArgs(inner: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let current = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === '(') {
      depth += 1;
      current += ch;
    } else if (!inQuotes && ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (!inQuotes && depth === 0 && ch === ',') {
      args.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '' || args.length > 0) {
    args.push(current.trim());
  }
  return args;
}

function evaluateArithmeticExpression(expr: string): number | null {
  const clean = expr.replace(/\s+/g, '');
  if (!clean) return null;
  type Tok = { type: 'num'; val: number } | { type: 'op'; val: string };
  const tokens: Tok[] = [];
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let s = '';
      let dots = 0;
      while (i < clean.length && ((clean[i] >= '0' && clean[i] <= '9') || clean[i] === '.')) {
        if (clean[i] === '.') dots += 1;
        if (dots > 1) return null;
        s += clean[i];
        i += 1;
      }
      if (s === '.') return null;
      let num = Number(s);
      if (!Number.isFinite(num)) return null;
      if (i < clean.length && clean[i] === '%') {
        num = num / 100;
        i += 1;
      }
      tokens.push({ type: 'num', val: num });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ type: 'op', val: ch });
      i += 1;
      continue;
    }
    return null;
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek()?.val === '+' || peek()?.val === '-')) {
      const op = next().val;
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number | null => {
    let left = parseFactor();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek()?.val === '*' || peek()?.val === '/')) {
      const op = next().val;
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
    if (tok.type === 'op' && (tok.val === '+' || tok.val === '-')) {
      next();
      const v = parseFactor();
      if (v === null) return null;
      return tok.val === '-' ? -v : v;
    }
    if (tok.type === 'op' && tok.val === '(') {
      next();
      const v = parseExpr();
      if (v === null) return null;
      const close = peek();
      if (!close || close.type !== 'op' || close.val !== ')') return null;
      next();
      return v;
    }
    if (tok.type === 'num') {
      next();
      return tok.val;
    }
    return null;
  };

  const out = parseExpr();
  if (out === null || pos !== tokens.length || !Number.isFinite(out)) return null;
  return out;
}

function parseWorksheetFullMatrix(
  xmlText: string,
  sharedStrings: string[],
  dateStyleIndices: Set<number>
): string[][] {
  const doc = parseXmlDoc(xmlText);
  const rowNodes = doc.getElementsByTagName('row');
  const cellMap = new Map<string, RawWorksheetCell>();
  const rowEntries: { maxCol: number; rowNum: number; cols: Map<number, RawWorksheetCell> }[] = [];
  const sharedFormulas = new Map<string, { baseRow: number; baseCol: number; formula: string }>();

  for (let r = 0; r < rowNodes.length && rowEntries.length < MAX_XLSX_IMPORT_ROWS_PER_SHEET; r++) {
    const rowEl = rowNodes[r];
    const rowAttrNum = parseInt(rowEl.getAttribute('r') ?? '', 10);
    const fallbackRowNum = Number.isFinite(rowAttrNum) && rowAttrNum >= 1 ? rowAttrNum : r + 1;
    const cellNodes = rowEl.getElementsByTagName('c');
    const cols = new Map<number, RawWorksheetCell>();
    let maxCol = -1;
    let nextSeqCol = 0;

    for (let c = 0; c < cellNodes.length; c++) {
      const cell = cellNodes[c];
      const ref = cell.getAttribute('r') ?? '';
      const colIdx = parseColIndexFromRef(ref);
      const targetIdx = colIdx >= 0 ? colIdx : nextSeqCol;
      nextSeqCol = targetIdx + 1;
      if (targetIdx > 150) continue;

      const refRowNum = parseRowNumFromRef(ref);
      const rowNum = refRowNum >= 1 ? refRowNum : fallbackRowNum;
      const cellType = cell.getAttribute('t') ?? '';
      const styleIdx = parseInt(cell.getAttribute('s') ?? '', 10);

      let staticText: string | null = null;
      let rawVal = '';
      let formula = '';

      if (cellType === 'inlineStr') {
        const tNodes = cell.getElementsByTagName('t');
        let txt = '';
        for (let k = 0; k < tNodes.length; k++) {
          txt += tNodes[k].textContent ?? '';
        }
        staticText = txt;
      } else {
        const vNode = cell.getElementsByTagName('v')[0];
        rawVal = vNode?.textContent ?? '';
        if (cellType === 's') {
          const idx = parseInt(rawVal, 10);
          staticText =
            Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
              ? sharedStrings[idx]
              : '';
        } else if (cellType === 'b') {
          staticText = rawVal === '1' ? 'TRUE' : 'FALSE';
        } else if (cellType === 'str') {
          staticText = rawVal;
        }
      }

      const fNode = cell.getElementsByTagName('f')[0];
      if (fNode) {
        const fType = fNode.getAttribute('t') ?? '';
        const si = fNode.getAttribute('si') ?? '';
        const fText = (fNode.textContent ?? '').trim();
        if (fType === 'shared' && si) {
          if (fText) {
            sharedFormulas.set(si, { baseRow: rowNum, baseCol: targetIdx, formula: fText });
            formula = fText;
          } else {
            const base = sharedFormulas.get(si);
            if (base) {
              formula = shiftFormulaRefs(base.formula, rowNum - base.baseRow, targetIdx - base.baseCol);
            }
          }
        } else if (fText) {
          formula = fText;
        }
      }

      const entry: RawWorksheetCell = {
        rowNum,
        colIdx: targetIdx,
        cellType,
        styleIdx,
        rawVal,
        formula,
        staticText,
      };
      cellMap.set(`${rowNum}:${targetIdx}`, entry);
      cols.set(targetIdx, entry);
      if (targetIdx > maxCol) maxCol = targetIdx;
    }

    rowEntries.push({ maxCol, rowNum: fallbackRowNum, cols });
  }

  const resolvedMemo = new Map<string, string>();
  const visiting = new Set<string>();

  const toNumericOrZero = (valStr: string): number => {
    const clean = (valStr || '').replace(/,/g, '').replace(/₱/g, '').trim();
    if (!clean || clean === '-' || clean.startsWith('#')) return 0;
    const n = Number(clean);
    return Number.isFinite(n) ? n : 0;
  };

  const resolveCellRawValue = (rowNum: number, colIdx: number): string => {
    const key = `${rowNum}:${colIdx}`;
    if (resolvedMemo.has(key)) return resolvedMemo.get(key)!;
    const cell = cellMap.get(key);
    if (!cell) return '';

    if (cell.staticText !== null) {
      const trimmed = cell.staticText.trim();
      resolvedMemo.set(key, trimmed);
      return trimmed;
    }

    const rawTrimmed = (cell.rawVal || '').trim();
    const isErrorVal = cell.cellType === 'e' || rawTrimmed.startsWith('#');
    const needsFormulaEval = Boolean(cell.formula) && (rawTrimmed === '' || isErrorVal);

    let resultVal = isErrorVal ? '' : rawTrimmed;
    if (needsFormulaEval && !visiting.has(key) && visiting.size < 25) {
      visiting.add(key);
      const evaluated = evaluateFormulaText(cell.formula);
      visiting.delete(key);
      if (evaluated !== null) {
        resultVal = evaluated;
      }
    }

    if (
      resultVal &&
      !isErrorVal &&
      Number.isFinite(cell.styleIdx) &&
      dateStyleIndices.has(cell.styleIdx)
    ) {
      resultVal = formatExcelSerialDate(resultVal) ?? resultVal;
    }

    const finalVal = resultVal.trim();
    resolvedMemo.set(key, finalVal);
    return finalVal;
  };

  const evaluateCondition = (condRaw: string): boolean | null => {
    const cond = condRaw.trim();
    const andMatch = /^AND\(([\s\S]*)\)$/i.exec(cond);
    if (andMatch) {
      const parts = splitFormulaArgs(andMatch[1]);
      if (parts.length === 0) return null;
      for (const p of parts) {
        const res = evaluateCondition(p);
        if (res === null) return null;
        if (!res) return false;
      }
      return true;
    }
    const orMatch = /^OR\(([\s\S]*)\)$/i.exec(cond);
    if (orMatch) {
      const parts = splitFormulaArgs(orMatch[1]);
      if (parts.length === 0) return null;
      for (const p of parts) {
        const res = evaluateCondition(p);
        if (res === true) return true;
      }
      return false;
    }

    const cmpMatch = /^([\s\S]+?)(<>|!=|>=|<=|=|>|<)([\s\S]+)$/.exec(cond);
    if (!cmpMatch) return null;
    const leftExpr = cmpMatch[1].trim();
    const op = cmpMatch[2];
    const rightExpr = cmpMatch[3].trim();

    const evalSide = (s: string): string => {
      const strLit = /^"((?:[^"]|"")*)"$/.exec(s);
      if (strLit) return strLit[1].replace(/""/g, '"');
      const refOnly = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(s);
      if (refOnly) {
        const ci = parseColIndexFromRef(refOnly[1]);
        const rn = parseInt(refOnly[2], 10);
        return resolveCellRawValue(rn, ci);
      }
      const numVal = evaluateFormulaNumeric(s);
      return numVal !== null ? String(numVal) : s;
    };

    const lv = evalSide(leftExpr);
    const rv = evalSide(rightExpr);
    const ln = Number(lv);
    const rn = Number(rv);
    const bothNumeric = lv !== '' && rv !== '' && Number.isFinite(ln) && Number.isFinite(rn);

    if (op === '=') return bothNumeric ? Math.abs(ln - rn) < 1e-9 : lv.toUpperCase() === rv.toUpperCase();
    if (op === '<>' || op === '!=') return bothNumeric ? Math.abs(ln - rn) >= 1e-9 : lv.toUpperCase() !== rv.toUpperCase();
    if (!bothNumeric) return null;
    if (op === '>') return ln > rn;
    if (op === '<') return ln < rn;
    if (op === '>=') return ln >= rn;
    if (op === '<=') return ln <= rn;
    return null;
  };

  const evaluateFormulaNumeric = (formulaRaw: string): number | null => {
    const strRes = evaluateFormulaText(formulaRaw);
    if (strRes === null || strRes === '') return null;
    const n = Number(strRes);
    return Number.isFinite(n) ? n : null;
  };

  const evaluateFormulaText = (formulaRaw: string): string | null => {
    let expr = (formulaRaw || '').trim();
    if (expr.startsWith('=')) expr = expr.slice(1).trim();
    if (!expr) return null;

    // Handle string literal
    const strLit = /^"((?:[^"]|"")*)"$/.exec(expr);
    if (strLit) return strLit[1].replace(/""/g, '"');

    // Expand innermost IF / SUM / ROUND / ABS / MAX / MIN iteratively (max 15 passes)
    for (let pass = 0; pass < 15; pass++) {
      const fnMatch = /\b(IF|SUM|ROUND|ABS|MAX|MIN)\(([^()]*)\)/i.exec(expr);
      if (!fnMatch) break;
      const fnName = fnMatch[1].toUpperCase();
      const args = splitFormulaArgs(fnMatch[2]);
      let replacement: string | null = null;

      if (fnName === 'SUM') {
        let sum = 0;
        for (const arg of args) {
          if (!arg) continue;
          const rangeMatch = /^\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)$/i.exec(arg);
          if (rangeMatch) {
            const c1 = parseColIndexFromRef(rangeMatch[1]);
            const r1 = parseInt(rangeMatch[2], 10);
            const c2 = parseColIndexFromRef(rangeMatch[3]);
            const r2 = parseInt(rangeMatch[4], 10);
            if (c1 >= 0 && c2 >= c1 && r1 >= 1 && r2 >= r1 && (r2 - r1) * (c2 - c1 + 1) <= 50000) {
              for (let rr = r1; rr <= r2; rr++) {
                for (let cc = c1; cc <= c2; cc++) {
                  sum += toNumericOrZero(resolveCellRawValue(rr, cc));
                }
              }
            }
          } else {
            const val = evaluateFormulaNumeric(arg);
            if (val !== null) sum += val;
          }
        }
        replacement = String(sum);
      } else if (fnName === 'ROUND' && args.length >= 1) {
        const val = evaluateFormulaNumeric(args[0]);
        const digits = args[1] ? Math.max(0, Math.min(8, Math.trunc(evaluateFormulaNumeric(args[1]) ?? 2))) : 0;
        if (val !== null) {
          const factor = Math.pow(10, digits);
          replacement = String(Math.round((val + Number.EPSILON) * factor) / factor);
        }
      } else if (fnName === 'ABS' && args.length === 1) {
        const val = evaluateFormulaNumeric(args[0]);
        if (val !== null) replacement = String(Math.abs(val));
      } else if ((fnName === 'MAX' || fnName === 'MIN') && args.length >= 1) {
        const vals: number[] = [];
        for (const arg of args) {
          const rangeMatch = /^\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)$/i.exec(arg);
          if (rangeMatch) {
            const c1 = parseColIndexFromRef(rangeMatch[1]);
            const r1 = parseInt(rangeMatch[2], 10);
            const c2 = parseColIndexFromRef(rangeMatch[3]);
            const r2 = parseInt(rangeMatch[4], 10);
            for (let rr = r1; rr <= r2; rr++) {
              for (let cc = c1; cc <= c2; cc++) {
                const rawCell = resolveCellRawValue(rr, cc);
                if (rawCell !== '') vals.push(toNumericOrZero(rawCell));
              }
            }
          } else {
            const val = evaluateFormulaNumeric(arg);
            if (val !== null) vals.push(val);
          }
        }
        if (vals.length > 0) {
          replacement = String(fnName === 'MAX' ? Math.max(...vals) : Math.min(...vals));
        }
      } else if (fnName === 'IF' && args.length >= 2) {
        // Wait until nested AND/OR inside IF condition are preserved cleanly: handle directly when needed
        const condRes = evaluateCondition(args[0]);
        if (condRes !== null) {
          const chosen = condRes ? args[1] : (args[2] ?? '0');
          const evaluatedChosen = evaluateFormulaText(chosen);
          replacement = evaluatedChosen ?? '0';
        }
      }

      if (replacement === null) break;
      expr = expr.slice(0, fnMatch.index) + replacement + expr.slice(fnMatch.index + fnMatch[0].length);
    }

    // Also handle outer IF(AND(...), a, b) or IF(OR(...), a, b) where AND/OR had inner parentheses
    const outerIfMatch = /^IF\(([\s\S]+)\)$/i.exec(expr.trim());
    if (outerIfMatch) {
      const args = splitFormulaArgs(outerIfMatch[1]);
      if (args.length >= 2) {
        const condRes = evaluateCondition(args[0]);
        if (condRes !== null) {
          return evaluateFormulaText(condRes ? args[1] : (args[2] ?? '0'));
        }
      }
    }

    // Substitute remaining cell references with numeric values
    const withRefsReplaced = expr
      .split(/("(?:[^"]|"")*")/g)
      .map((part, idx) => {
        if (idx % 2 === 1) return part;
        return part.replace(/\$?([A-Z]{1,3})\$?(\d+)/gi, (_full, colStr, rowStr) => {
          const ci = parseColIndexFromRef(colStr);
          const rn = parseInt(rowStr, 10);
          return String(toNumericOrZero(resolveCellRawValue(rn, ci)));
        });
      })
      .join('');

    const numResult = evaluateArithmeticExpression(withRefsReplaced);
    if (numResult !== null) {
      return String(Math.round((numResult + Number.EPSILON) * 10000) / 10000);
    }
    return null;
  };

  const rows: string[][] = [];
  for (const entry of rowEntries) {
    const arr: string[] = new Array(Math.max(0, entry.maxCol + 1)).fill('');
    entry.cols.forEach((cell, colIdx) => {
      arr[colIdx] = resolveCellRawValue(cell.rowNum, colIdx);
    });
    rows.push(arr);
  }
  return rows;
}

export async function importFilingXlsxWorkbook(
  file: File,
  fallbackMode: LedgerMode,
  existingTins?: TinRecord[]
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
  let autoFixedCount = 0;

  for (const sheet of sheetMap) {
    const sheetXml = getEntryText(sheet.path);
    if (!sheetXml) continue;
    const matrix = parseWorksheetFullMatrix(sheetXml, sharedStrings, dateStyleIndices);
    const knownForSheet = [...Array.from(tinMap.values()), ...(existingTins ?? [])];
    const parsed = importFilingMatrix(matrix, fallbackMode, sheet.name, knownForSheet);
    if (parsed.rows.length === 0) continue;

    autoFixedCount += parsed.autoFixedCount;
    const sheetMode = parsed.detectedMode ?? fallbackMode;
    if (sheetMode === 'SALES') {
      salesRows.push(...parsed.rows);
    } else {
      purchasesRows.push(...parsed.rows);
    }
    parsed.extractedTins.forEach((tinRec) => {
      const prev = tinMap.get(tinRec.digits);
      if (!prev) {
        tinMap.set(tinRec.digits, tinRec);
        return;
      }
      const nextClass =
        tinRec.defaultPayeeClassification === 'INDIVIDUAL' ||
        tinRec.defaultPayeeClassification === 'CORP'
          ? tinRec.defaultPayeeClassification
          : prev.defaultPayeeClassification === 'INDIVIDUAL' ||
            prev.defaultPayeeClassification === 'CORP'
          ? prev.defaultPayeeClassification
          : tinRec.defaultPayeeClassification ?? prev.defaultPayeeClassification;
      tinMap.set(tinRec.digits, {
        ...prev,
        ...tinRec,
        payor: tinRec.payor?.trim() ? tinRec.payor : prev.payor,
        branchTradeName: tinRec.branchTradeName?.trim()
          ? tinRec.branchTradeName
          : prev.branchTradeName,
        address: tinRec.address?.trim() ? tinRec.address : prev.address,
        address2: tinRec.address2?.trim() ? tinRec.address2 : prev.address2,
        defaultAccountTitle: tinRec.defaultAccountTitle?.trim()
          ? tinRec.defaultAccountTitle
          : prev.defaultAccountTitle,
        defaultPayeeClassification: nextClass,
      });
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
    autoFixedCount,
  };
}
