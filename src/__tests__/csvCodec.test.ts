import { describe, expect, it } from 'vitest';
import type { LedgerRow } from '@/types/tax';
import {
  exportFilingCsv,
  importFilingCsv,
  neutralizeSpreadsheetFormula,
} from '@/utils/csvCodec';

function makeSampleRow(overrides: Partial<LedgerRow> = {}): LedgerRow {
  return {
    id: 'row-1',
    date: '01/15/2026',
    month: 'JANUARY',
    branchTradeName: 'MAIN',
    payor: 'TEST SUPPLIER',
    tin: '123-456-789-000',
    address: 'BRGY 1',
    address2: 'MAKATI CITY',
    category: 'GOODS',
    privateOrGovt: 'PRIVATE',
    nonVatExempt: null,
    grossOfVat: 1120,
    netOfVat: 1000,
    vat: 120,
    total: 1120,
    wtGoods1: 10,
    wtServices2: null,
    wtRental5: null,
    wtVat5: null,
    actual: 1110,
    remarks: 'OK',
    applyGovtVat5: false,
    manualOverride: false,
    createdAt: '2026-01-15T00:00:00.000Z',
    updatedAt: '2026-01-15T00:00:00.000Z',
    ...overrides,
  };
}

describe('csvCodec — formula injection neutralization', () => {
  it('prefixes dangerous spreadsheet formula starters with a single quote', () => {
    expect(neutralizeSpreadsheetFormula('=cmd|"/C calc"!A0')).toBe('\'=cmd|"/C calc"!A0');
    expect(neutralizeSpreadsheetFormula('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(neutralizeSpreadsheetFormula('-2+3')).toBe("'-2+3");
    expect(neutralizeSpreadsheetFormula('@SUM(1,2)')).toBe("'@SUM(1,2)");
    expect(neutralizeSpreadsheetFormula('\t=1+1')).toBe("'\t=1+1");
    expect(neutralizeSpreadsheetFormula('\r=1+1')).toBe("'\r=1+1");
  });

  it('preserves plain negative numbers, literal dash, and safe strings', () => {
    expect(neutralizeSpreadsheetFormula('-')).toBe('-');
    expect(neutralizeSpreadsheetFormula('-1,234.56')).toBe('-1,234.56');
    expect(neutralizeSpreadsheetFormula('-500')).toBe('-500');
    expect(neutralizeSpreadsheetFormula('ACME TRADING CORP')).toBe('ACME TRADING CORP');
  });

  it('neutralizes formula payloads during exportFilingCsv', () => {
    const csv = exportFilingCsv('SALES', [
      makeSampleRow({ payor: '=HYPERLINK("https://evil.example","Click")', remarks: '+1+1' }),
    ]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"\'=HYPERLINK(""https://evil.example"",""Click"")"');
    expect(csv).toContain("'+1+1");
  });
});

describe('csvCodec — import safety guards', () => {
  it('rejects oversized CSV strings (> 10 MB)', () => {
    const oversized = 'A'.repeat(10 * 1024 * 1024 + 1);
    expect(() => importFilingCsv(oversized, 'SALES')).toThrow(/10 MB/i);
  });

  it('rejects CSVs exceeding 25,000 rows', () => {
    const header = 'DATE,PAYOR,TIN,GROSS OF VAT\n';
    const body = '01/01/2026,A,123456789,112\n'.repeat(25_001);
    expect(() => importFilingCsv(header + body, 'SALES')).toThrow(/25,000 rows/i);
  });

  it('round-trips a basic SALES CSV export/import accurately', () => {
    const exported = exportFilingCsv('SALES', [makeSampleRow()]);
    const imported = importFilingCsv(exported, 'SALES');
    expect(imported.detectedMode).toBe('SALES');
    expect(imported.rows).toHaveLength(1);
    expect(imported.rows[0].payor).toBe('TEST SUPPLIER');
    expect(imported.rows[0].grossOfVat).toBe(1120);
    expect(imported.rows[0].netOfVat).toBe(1000);
    expect(imported.rows[0].vat).toBe(120);
    expect(imported.rows[0].total).toBe(1120);
  });
});
