import { REGISTRY_KEYS } from '@/utils/clientStorage';

export type BrowserSyncScope =
  | 'ALL'
  | 'SESSION'
  | 'DIRECTORIES'
  | 'LEDGER'
  | 'VAULT'
  | 'PREFS';

export interface BrowserSyncEvent {
  scope: BrowserSyncScope;
  clientId?: string;
  ts: number;
}

const SYNC_CHANNEL_NAME = 'npb_tax_ledger_browser_sync_v1';

let sharedChannel: BroadcastChannel | null = null;
let storagePersistedRequested = false;

function getSyncChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

export function emitBrowserSync(scope: BrowserSyncScope = 'ALL', clientId?: string): void {
  const payload: BrowserSyncEvent = {
    scope,
    clientId,
    ts: Date.now(),
  };
  try {
    getSyncChannel()?.postMessage(payload);
  } catch {
    // ignore BroadcastChannel errors in restricted contexts
  }
}

function classifyStorageKey(key: string | null): BrowserSyncEvent | null {
  if (!key) {
    return { scope: 'ALL', ts: Date.now() };
  }
  if (
    key === 'nasher_portal_preview_session_user_id_v1' ||
    key === 'nasher_portal_users_v1'
  ) {
    return { scope: 'SESSION', ts: Date.now() };
  }
  if (key === REGISTRY_KEYS.CLIENTS || key === 'nasher_portal_dir_meta_v1') {
    return { scope: 'DIRECTORIES', ts: Date.now() };
  }
  if (key === 'nasher_portal_vault_files_v1') {
    return { scope: 'VAULT', ts: Date.now() };
  }
  if (key === REGISTRY_KEYS.AUTOCALC) {
    return { scope: 'PREFS', ts: Date.now() };
  }
  if (key.startsWith('nasher_portal_expenses_v1_')) {
    return {
      scope: 'LEDGER',
      clientId: key.slice('nasher_portal_expenses_v1_'.length),
      ts: Date.now(),
    };
  }
  if (key.endsWith('_custom_years_v1')) {
    return {
      scope: 'PREFS',
      clientId: key.slice(0, -'_custom_years_v1'.length),
      ts: Date.now(),
    };
  }
  const clientMatch = /^ph_taxledger_c_(.+)_(sales|purchases|tins|accounts|month_cover|year_cover)_v1$/.exec(
    key
  );
  if (clientMatch) {
    const [, clientId, field] = clientMatch;
    const isPref = field === 'accounts' || field === 'month_cover' || field === 'year_cover';
    return {
      scope: isPref ? 'PREFS' : 'LEDGER',
      clientId,
      ts: Date.now(),
    };
  }
  return null;
}

export function subscribeBrowserSync(
  listener: (event: BrowserSyncEvent) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const channel = getSyncChannel();
  const handleChannelMessage = (evt: MessageEvent<BrowserSyncEvent>) => {
    if (!evt.data || typeof evt.data !== 'object') return;
    listener(evt.data);
  };
  channel?.addEventListener('message', handleChannelMessage);

  const handleStorageEvent = (evt: StorageEvent) => {
    const mapped = classifyStorageKey(evt.key);
    if (mapped) {
      listener(mapped);
    }
  };
  window.addEventListener('storage', handleStorageEvent);

  return () => {
    channel?.removeEventListener('message', handleChannelMessage);
    window.removeEventListener('storage', handleStorageEvent);
  };
}

export async function requestPersistentBrowserStorage(): Promise<void> {
  if (storagePersistedRequested) return;
  storagePersistedRequested = true;
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return;
  try {
    const alreadyPersisted = await navigator.storage.persisted?.();
    if (!alreadyPersisted) {
      await navigator.storage.persist();
    }
  } catch {
    // ignore storage permission errors
  }
}
