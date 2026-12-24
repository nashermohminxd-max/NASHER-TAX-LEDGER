import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'error' | 'local';

const PLACEHOLDER_HOSTS = new Set(['your-project-ref.supabase.co', 'example.supabase.co']);

function validateSupabaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (PLACEHOLDER_HOSTS.has(parsed.hostname.toLowerCase())) {
      return '';
    }
    const isLocalhost =
      parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol === 'https:' || (isLocalhost && parsed.protocol === 'http:')) {
      return parsed.origin;
    }
  } catch {
    // invalid URL
  }
  return '';
}

function validateAnonKey(rawKey: string): string {
  const trimmed = (rawKey ?? '').trim();
  if (!trimmed || trimmed === 'your-supabase-anon-key-placeholder') {
    return '';
  }
  return trimmed;
}

export const supabaseUrl = validateSupabaseUrl(import.meta.env.VITE_SUPABASE_URL ?? '');
export const supabaseAnonKey = validateAnonKey(import.meta.env.VITE_SUPABASE_ANON_KEY ?? '');

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    })
  : null;

/**
 * Ephemeral non-persisting client used strictly when an authenticated Admin
 * provisions a new Client auth user via signUp without overwriting the Admin's session.
 */
export function createEphemeralSignUpClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
