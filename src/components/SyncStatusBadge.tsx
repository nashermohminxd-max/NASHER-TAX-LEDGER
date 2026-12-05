import React from 'react';
import { AlertCircle, Cloud, RefreshCw } from 'lucide-react';
import type { SyncStatus } from '@/lib/supabase';

interface SyncStatusBadgeProps {
  status: SyncStatus;
  errorMessage?: string;
  onRetry?: () => void;
}

export const SyncStatusBadge: React.FC<SyncStatusBadgeProps> = ({
  status,
  errorMessage,
  onRetry,
}) => {
  if (status === 'syncing') {
    return (
      <span
        title="Syncing changes with database..."
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#BBD6F2] bg-[#EBF3FC]/90 px-2.5 sm:px-3 text-xs font-medium text-[#0B4DA2] whitespace-nowrap shrink-0"
      >
        <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
        <span className="hidden sm:inline">Syncing...</span>
      </span>
    );
  }

  if (status === 'error') {
    const content = (
      <>
        <AlertCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
        <span className="hidden sm:inline">Sync error</span>
      </>
    );

    if (onRetry) {
      return (
        <button
          type="button"
          onClick={onRetry}
          title={errorMessage || 'Sync failed — click to retry'}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/90 px-2.5 sm:px-3 text-xs font-medium text-rose-700 hover:bg-rose-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {content}
        </button>
      );
    }

    return (
      <span
        title={errorMessage || 'Sync error'}
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/90 px-2.5 sm:px-3 text-xs font-medium text-rose-700 whitespace-nowrap shrink-0"
      >
        {content}
      </span>
    );
  }

  if (status === 'local') {
    return (
      <span
        title="Running in local browser storage mode (connect Supabase env vars for multi-device sync)"
        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/85 px-2.5 sm:px-3 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0"
      >
        <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />
        <span className="hidden sm:inline">Local</span>
      </span>
    );
  }

  return (
    <span
      title="Real-time cloud sync active"
      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-emerald-200/90 bg-emerald-50/75 px-2.5 sm:px-3 text-xs font-medium text-emerald-800 whitespace-nowrap shrink-0"
    >
      <Cloud className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
      <span className="hidden sm:inline">Synced</span>
    </span>
  );
};
