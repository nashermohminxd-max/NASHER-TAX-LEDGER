import type { LedgerRow, TinRecord } from '../types/tax';

function splitLegacyAddress(addr: string): { address: string; address2: string } {
  const parts = (addr || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return { address: addr || '', address2: '' };
  const last = parts.pop() || '';
  return { address: parts.join(', '), address2: last };
}

export function upgradeSalesRows(rows: LedgerRow[]): LedgerRow[] {
  return rows.map((r) => {
    if (r.address2 === undefined) {
      const split = splitLegacyAddress(r.address);
      return { ...r, address: split.address, address2: split.address2 };
    }
    return r;
  });
}

export function upgradePurchasesRows(rows: LedgerRow[]): LedgerRow[] {
  return rows.map((r) => {
    const split =
      r.address2 === undefined
        ? splitLegacyAddress(r.address)
        : { address: r.address, address2: r.address2 };
    return {
      ...r,
      address: split.address,
      address2: split.address2,
      payeeClassification: r.payeeClassification ?? 'N/A',
      supportingDocs: r.supportingDocs ?? '',
      referenceNo: r.referenceNo ?? '',
      particular: r.particular ?? r.remarks ?? '',
      accountTitle: r.accountTitle ?? '',
      withholdingAgent:
        r.withholdingAgent ??
        ((r.wtGoods1 ?? 0) + (r.wtServices2 ?? 0) + (r.wtRental5 ?? 0) > 0 ? 'YES' : 'NO'),
    };
  });
}

export function upgradeTinRecords(records: TinRecord[]): TinRecord[] {
  return records.map((t) => {
    if (t.address2 === undefined) {
      const split = splitLegacyAddress(t.address);
      return { ...t, address: split.address, address2: split.address2 };
    }
    return t;
  });
}
