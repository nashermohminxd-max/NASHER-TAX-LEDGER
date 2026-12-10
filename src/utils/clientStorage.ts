import {
  upgradePurchasesRows,
  upgradeSalesRows,
  upgradeTinRecords,
} from '../data/seedData';
import type {
  ClientProfile,
  LedgerRow,
  TinRecord,
} from '../types/tax';
import { getLatestPeriodFromRows } from './taxEngine';

const LEGACY_DEFAULT_ACCOUNT_TITLES = [
  'COST OF GOODS SOLD',
  'FUEL & OIL',
  'UTILITIES EXPENSE',
  'RENT EXPENSE',
  'OFFICE SUPPLIES',
  'REPAIRS & MAINTENANCE',
  'PROFESSIONAL FEES',
  'FREIGHT & DELIVERY',
  'COMMUNICATION EXPENSE',
  'TAXES & LICENSES',
  'REPRESENTATION EXPENSE',
  'MISCELLANEOUS EXPENSE',
];

export const DEFAULT_ACCOUNT_TITLES: string[] = [];

export function stripLegacyDefaultAccountTitles(titles: string[]): string[] {
  if (
    titles.length === LEGACY_DEFAULT_ACCOUNT_TITLES.length &&
    titles.every((t, idx) => t === LEGACY_DEFAULT_ACCOUNT_TITLES[idx])
  ) {
    return [];
  }
  return titles;
}

export const REGISTRY_KEYS = {
  CLIENTS: 'ph_taxledger_clients_v1',
  ACTIVE_CLIENT: 'ph_taxledger_active_client_v1',
  AUTOCALC: 'ph_taxledger_autocalc_v1',
  SAMPLE_PURGED: 'ph_taxledger_sample_purged_v1',
} as const;

export function getClientStorageKeys(clientId: string) {
  return {
    SALES: `ph_taxledger_c_${clientId}_sales_v1`,
    PURCHASES: `ph_taxledger_c_${clientId}_purchases_v1`,
    TINS: `ph_taxledger_c_${clientId}_tins_v1`,
    ACCOUNT_TITLES: `ph_taxledger_c_${clientId}_accounts_v1`,
    MONTH_COVER: `ph_taxledger_c_${clientId}_month_cover_v1`,
    YEAR_COVER: `ph_taxledger_c_${clientId}_year_cover_v1`,
  };
}

export function slugifyClientName(name: string): string {
  const base = (name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'client';
}

export function safeLoadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function safeSaveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore localStorage quota errors
  }
}

export function isLegacySampleClient(c: ClientProfile): boolean {
  if (c.id === 'client-northstar-opc' && c.name === 'NORTHSTAR LOGISTICS OPC') {
    return true;
  }
  if (
    c.id === 'client-default' &&
    (c.name === 'MAIN CLIENT' ||
      (c.name === 'NASHER TRADING CORPORATION' && (!c.tin || c.tin === '008-412-650-000')))
  ) {
    return true;
  }
  return false;
}

function purgeLegacySampleClientsOnce(): void {
  try {
    if (localStorage.getItem(REGISTRY_KEYS.SAMPLE_PURGED) === 'true') return;

    const existingClients = safeLoadJson<ClientProfile[]>(REGISTRY_KEYS.CLIENTS, []);
    if (Array.isArray(existingClients) && existingClients.length > 0) {
      const removed = existingClients.filter(isLegacySampleClient);
      if (removed.length > 0) {
        const remaining = existingClients.filter((c) => !isLegacySampleClient(c));
        safeSaveJson(REGISTRY_KEYS.CLIENTS, remaining);

        const savedActiveId = safeLoadJson<string>(REGISTRY_KEYS.ACTIVE_CLIENT, '');
        if (removed.some((r) => r.id === savedActiveId)) {
          safeSaveJson(REGISTRY_KEYS.ACTIVE_CLIENT, remaining[0]?.id ?? '');
        }

        const dirMeta = safeLoadJson<Record<string, unknown>>('nasher_portal_dir_meta_v1', {});
        removed.forEach((r) => {
          deleteClientWorkspaceStorage(r.id);
          delete dirMeta[r.id];
          try {
            localStorage.removeItem(`nasher_portal_expenses_v1_${r.id}`);
          } catch {
            // ignore
          }
        });
        safeSaveJson('nasher_portal_dir_meta_v1', dirMeta);
      }
    }

    const vaultFiles = safeLoadJson<Array<{ id?: string }>>('nasher_portal_vault_files_v1', []);
    if (Array.isArray(vaultFiles) && vaultFiles.some((f) => f.id === 'vault-demo-2026-q1')) {
      safeSaveJson(
        'nasher_portal_vault_files_v1',
        vaultFiles.filter((f) => f.id !== 'vault-demo-2026-q1')
      );
    }

    localStorage.setItem(REGISTRY_KEYS.SAMPLE_PURGED, 'true');
  } catch {
    // ignore storage errors
  }
}

function resolveClientSlugFromUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('client');
    if (q) return q.trim().toLowerCase();
    const match = window.location.pathname.match(/^\/client\/([^/]+)/i);
    if (match?.[1]) return decodeURIComponent(match[1]).trim().toLowerCase();
  } catch {
    // ignore
  }
  return '';
}

export function initializeClientRegistry(): {
  clients: ClientProfile[];
  activeClientId: string;
} {
  purgeLegacySampleClientsOnce();

  const existingClients = safeLoadJson<ClientProfile[]>(REGISTRY_KEYS.CLIENTS, []);
  if (Array.isArray(existingClients) && existingClients.length > 0) {
    const urlSlug = resolveClientSlugFromUrl();
    const byUrl = urlSlug
      ? existingClients.find((c) => c.slug === urlSlug || c.id === urlSlug)
      : undefined;
    const savedActiveId = safeLoadJson<string>(REGISTRY_KEYS.ACTIVE_CLIENT, '');
    const active =
      byUrl ??
      existingClients.find((c) => c.id === savedActiveId) ??
      existingClients[0];
    return {
      clients: existingClients,
      activeClientId: active.id,
    };
  }

  return {
    clients: [],
    activeClientId: '',
  };
}

export function loadClientWorkspace(clientId: string): {
  salesRows: LedgerRow[];
  purchasesRows: LedgerRow[];
  tinDirectory: TinRecord[];
  accountTitles: string[];
  monthCover: string;
  yearCover: string;
} {
  const keys = getClientStorageKeys(clientId);
  const salesRows = upgradeSalesRows(safeLoadJson<LedgerRow[]>(keys.SALES, []));
  const purchasesRows = upgradePurchasesRows(safeLoadJson<LedgerRow[]>(keys.PURCHASES, []));
  const latest = getLatestPeriodFromRows([...salesRows, ...purchasesRows]);
  const savedMonth = safeLoadJson<string>(keys.MONTH_COVER, '');
  const savedYear = safeLoadJson<string>(keys.YEAR_COVER, '');

  return {
    salesRows,
    purchasesRows,
    tinDirectory: upgradeTinRecords(safeLoadJson<TinRecord[]>(keys.TINS, [])),
    accountTitles: stripLegacyDefaultAccountTitles(
      safeLoadJson<string[]>(keys.ACCOUNT_TITLES, DEFAULT_ACCOUNT_TITLES)
    ),
    monthCover: savedMonth || latest.month,
    yearCover: savedYear || latest.year,
  };
}

export function seedEmptyClientWorkspace(
  clientId: string,
  options?: {
    copyTinsFrom?: TinRecord[];
    copyAccountsFrom?: string[];
  }
): void {
  const keys = getClientStorageKeys(clientId);
  safeSaveJson(keys.SALES, []);
  safeSaveJson(keys.PURCHASES, []);
  safeSaveJson(keys.TINS, options?.copyTinsFrom ?? []);
  safeSaveJson(keys.ACCOUNT_TITLES, options?.copyAccountsFrom ?? DEFAULT_ACCOUNT_TITLES);
}

export function deleteClientWorkspaceStorage(clientId: string): void {
  const keys = getClientStorageKeys(clientId);
  try {
    localStorage.removeItem(keys.SALES);
    localStorage.removeItem(keys.PURCHASES);
    localStorage.removeItem(keys.TINS);
    localStorage.removeItem(keys.ACCOUNT_TITLES);
    localStorage.removeItem(keys.MONTH_COVER);
    localStorage.removeItem(keys.YEAR_COVER);
  } catch {
    // ignore
  }
}
