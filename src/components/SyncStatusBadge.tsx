import React from 'react';
import { AlertCircle, Cloud, CloudOff, RefreshCw } from 'lucide-react';
import type { SyncStatus } from '@/lib/supabase';

interface SyncStatusBadgeProps {
  status: SyncStatus;
  pendingCount?: number;
  errorMessage?: string;
  onRetry?: () => void;
}

export const SyncStatusBadge: React.FC<SyncStatusBadgeProps> = ({
  status,
  pendingCount = 0,
  errorMessage,
  onRetry,
}) => {
  if (status === 'syncing') {
    return (
      <span
        title="Syncing changes with cloud database..."
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#BBD6F2] bg-[#EBF3FC]/90 px-2.5 sm:px-3 text-[11px] sm:text-xs font-medium text-[#0B4DA2] whitespace-nowrap shrink-0"
      >
        <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
        <span>Syncing</span>
      </span>
    );
  }

  if (status === 'offline') {
    return (
      <span
        title="Device is offline — queued changes will sync automatically when reconnected"
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-100 px-2.5 sm:px-3 text-[11px] sm:text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0"
      >
        <CloudOff className="h-3.5 w-3.5 text-slate-600 shrink-0" />
        <span>Offline{pendingCount > 0 ? ` (${pendingCount} pending)` : ''}</span>
      </span>
    );
  }

  if (status === 'error') {
    const label = onRetry ? 'Error (Retry)' : 'Error';
    const content = (
      <>
        <AlertCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
        <span>{label}</span>
      </>
    );

    if (onRetry) {
      return (
        <button
          type="button"
          onClick={onRetry}
          title={errorMessage || 'Sync failed — tap to retry'}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/90 px-2.5 sm:px-3 text-[11px] sm:text-xs font-medium text-rose-700 hover:bg-rose-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {content}
        </button>
      );
    }

    return (
      <span
        title={errorMessage || 'Sync error'}
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/90 px-2.5 sm:px-3 text-[11px] sm:text-xs font-medium text-rose-700 whitespace-nowrap shrink-0"
      >
        {content}
      </span>
    );
  }

  if (status === 'local') {
    return (
      <span
        title="Local device storage only — sign in with your Central Cloud credentials to sync across phone and computer"
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-200/90 bg-amber-50/90 px-2.5 sm:px-3 text-[11px] sm:text-xs font-semibold text-amber-800 whitespace-nowrap shrink-0"
      >
        <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />
        <span>Local Only{pendingCount > 0 ? ` (${pendingCount} pending)` : ''}</span>
      </span>
    );
  }

  return (
    <span
      title="Real-time cloud sync active across devices"
      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-emerald-200/90 bg-emerald-50/75 px-2.5 sm:px-3 text-[11px] sm:text-xs font-medium text-emerald-800 whitespace-nowrap shrink-0"
    >
      <Cloud className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
      <span>Synced</span>
    </span>
  );
};
