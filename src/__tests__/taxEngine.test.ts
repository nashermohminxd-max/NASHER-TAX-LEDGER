import { describe, expect, it } from 'vitest';
import type { LedgerRow } from '@/types/tax';
import {
  auditRow,
  calculateRowTaxes,
  findDuplicateCompositeKeys,
  isPlaceholderTin,
  round2,
} from '@/utils/taxEngine';

function makeBaseRow(overrides: Partial<LedgerRow> = {}): LedgerRow {
  return {
    id: 'r1',
    date: '01/15/2026',
    month: 'JANUARY',
    branchTradeName: '',
    payor: 'ACME TRADING CORP',
    tin: '123-456-789-000',
    address: 'MAKATI CITY',
    category: 'GOODS',
    privateOrGovt: 'PRIVATE',
    nonVatExempt: null,
    grossOfVat: 11200,
    netOfVat: 10000,
    vat: 1200,
    total: 11200,
    wtGoods1: 100,
    wtServices2: null,
    wtRental5: null,
    wtVat5: null,
    actual: 11100,
    remarks: '',
    applyGovtVat5: false,
    manualOverride: false,
    createdAt: '2026-01-15T00:00:00.000Z',
    updatedAt: '2026-01-15T00:00:00.000Z',
    ...overrides,
  };
}

describe('taxEngine — 12% VAT & Withholding Calculations', () => {
  it('computes 12% VAT and 1% EWT for VATable GOODS sale', () => {
    const res = calculateRowTaxes({
      mode: 'SALES',
      category: 'GOODS',
      privateOrGovt: 'PRIVATE',
      grossAmount: 11200,
      applyGovtVat5: false,
    });
    expect(res.netOfVat).toBe(10000);
    expect(res.vat).toBe(1200);
    expect(res.total).toBe(11200);
    expect(res.wtGoods1).toBe(100);
    expect(res.wtServices2).toBeNull();
    expect(res.wtRental5).toBeNull();
    expect(res.wtVat5).toBeNull();
    expect(res.expectedActual).toBe(11100);
  });

  it('rounds tricky 12% VAT amounts cleanly with net + vat === gross', () => {
    const gross = 103218;
    const res = calculateRowTaxes({
      mode: 'PURCHASES',
      category: 'GOODS',
      privateOrGovt: 'PRIVATE',
      grossAmount: gross,
      applyGovtVat5: false,
      withholdingAgent: 'NO',
    });
    expect(res.netOfVat).toBe(round2(gross / 1.12));
    expect(res.vat).toBe(round2(gross - (res.netOfVat ?? 0)));
    expect(round2((res.netOfVat ?? 0) + (res.vat ?? 0))).toBe(gross);
    expect(res.wtGoods1).toBeNull();
  });

  it('computes 2% EWT for SERVICES and 5% EWT for RENTAL', () => {
    const services = calculateRowTaxes({
      mode: 'SALES',
      category: 'SERVICES',
      privateOrGovt: 'PRIVATE',
      grossAmount: 11200,
      applyGovtVat5: false,
    });
    expect(services.wtServices2).toBe(200);
    expect(services.expectedActual).toBe(11000);

    const rental = calculateRowTaxes({
      mode: 'SALES',
      category: 'RENTAL',
      privateOrGovt: 'PRIVATE',
      grossAmount: 11200,
      applyGovtVat5: false,
    });
    expect(rental.wtRental5).toBe(500);
    expect(rental.expectedActual).toBe(10700);
  });

  it('computes 5% Govt final VAT withholding on GOVT sales when enabled', () => {
    const res = calculateRowTaxes({
      mode: 'SALES',
      category: 'SERVICES',
      privateOrGovt: 'GOVT',
      grossAmount: 11200,
      applyGovtVat5: true,
    });
    expect(res.wtServices2).toBe(200);
    expect(res.wtVat5).toBe(500);
    expect(res.expectedActual).toBe(10500);
  });

  it('combines VATable and Non-VAT amounts on mixed invoices', () => {
    const res = calculateRowTaxes({
      mode: 'SALES',
      category: 'GOODS',
      privateOrGovt: 'PRIVATE',
      grossAmount: 1120,
      nonVatAmount: 500,
      applyGovtVat5: false,
    });
    expect(res.netOfVat).toBe(1000);
    expect(res.vat).toBe(120);
    expect(res.nonVatExempt).toBe(500);
    expect(res.total).toBe(1620);
    // 1% of (1000 net + 500 non-VAT) = 15
    expect(res.wtGoods1).toBe(15);
    expect(res.expectedActual).toBe(1605);
  });

  it('skips EWT on PURCHASES when withholdingAgent is NO or category is N/A', () => {
    const noAgent = calculateRowTaxes({
      mode: 'PURCHASES',
      category: 'SERVICES',
      privateOrGovt: 'PRIVATE',
      grossAmount: 22400,
      applyGovtVat5: false,
      withholdingAgent: 'NO',
    });
    expect(noAgent.wtServices2).toBeNull();
    expect(noAgent.expectedActual).toBe(22400);

    const naCategory = calculateRowTaxes({
      mode: 'PURCHASES',
      category: 'N/A',
      privateOrGovt: 'PRIVATE',
      grossAmount: 5600,
      applyGovtVat5: false,
      withholdingAgent: 'YES',
    });
    expect(naCategory.wtGoods1).toBeNull();
    expect(naCategory.wtServices2).toBeNull();
    expect(naCategory.wtRental5).toBeNull();
  });
});

describe('taxEngine — soft audit checks', () => {
  it('detects placeholder all-zero TINs and emits non-blocking PLACEHOLDER_TIN warning', () => {
    expect(isPlaceholderTin('000-000-000-000')).toBe(true);
    expect(isPlaceholderTin('000000000')).toBe(true);
    expect(isPlaceholderTin('123-456-789-000')).toBe(false);
    expect(isPlaceholderTin('')).toBe(false);

    const issues = auditRow(makeBaseRow({ tin: '000-000-000-000' }), 'SALES');
    const placeholder = issues.find((i) => i.code === 'PLACEHOLDER_TIN');
    expect(placeholder).toBeDefined();
    expect(placeholder?.severity).toBe('warning');
    expect(Boolean(placeholder?.canAutoFix)).toBe(false);
  });

  it('flags duplicate composite keys (TIN + RefNo + Date)', () => {
    const dupIds = findDuplicateCompositeKeys([
      { id: 'a', tin: '123-456-789-000', referenceNo: 'SI-001', date: '01/10/2026' },
      { id: 'b', tin: '123456789000', referenceNo: 'si-001', date: '01/10/2026' },
      { id: 'c', tin: '123-456-789-000', referenceNo: 'SI-002', date: '01/10/2026' },
    ]);
    expect(dupIds.has('a')).toBe(true);
    expect(dupIds.has('b')).toBe(true);
    expect(dupIds.has('c')).toBe(false);
  });
});
