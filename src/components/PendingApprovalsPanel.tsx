import React, { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { rejectionReasonSchema } from '@/lib/validation';
import type {
  ClientDirectory,
  PasswordResetRequest,
  RegistrationRequest,
} from '@/types/portal';

interface PendingApprovalsPanelProps {
  requests: RegistrationRequest[];
  directories: ClientDirectory[];
  onApprove: (params: {
    request: RegistrationRequest;
    clientDirectoryId?: string;
    initialPassword?: string;
  }) => Promise<void>;
  onResetPassword?: (params: {
    request: RegistrationRequest;
    newPassword: string;
  }) => Promise<void>;
  onReject: (params: { request: RegistrationRequest; reason: string }) => Promise<void>;
  onDeleteRegistration?: (request: RegistrationRequest) => Promise<void>;
  resetRequests?: PasswordResetRequest[];
  onApproveReset?: (params: {
    request: PasswordResetRequest;
    overridePassword?: string;
  }) => Promise<void>;
  onRejectReset?: (params: {
    request: PasswordResetRequest;
    reason: string;
  }) => Promise<void>;
  onDeleteResetRequest?: (request: PasswordResetRequest) => Promise<void>;
}

export const PendingApprovalsPanel: React.FC<PendingApprovalsPanelProps> = ({
  requests,
  onApprove,
  onResetPassword,
  onReject,
  onDeleteRegistration,
  resetRequests = [],
  onApproveReset,
  onRejectReset,
  onDeleteResetRequest,
}) => {
  const [activeApproveId, setActiveApproveId] = useState<string | null>(null);
  const [activeRejectId, setActiveRejectId] = useState<string | null>(null);
  const [activeResetId, setActiveResetId] = useState<string | null>(null);
  const [passwordMode, setPasswordMode] = useState<'KEEP' | 'SET'>('KEEP');
  const [initialPassword, setInitialPassword] = useState('');
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');

  // Password reset queue state
  const [activeResetApproveId, setActiveResetApproveId] = useState<string | null>(null);
  const [activeResetRejectId, setActiveResetRejectId] = useState<string | null>(null);
  const [resetApprovalMode, setResetApprovalMode] = useState<'KEEP' | 'SET'>('KEEP');
  const [resetOverridePassword, setResetOverridePassword] = useState('');
  const [showResetOverridePassword, setShowResetOverridePassword] = useState(false);
  const [resetRejectReason, setResetRejectReason] = useState('');

  const pendingList = requests.filter((r) => r.status === 'pending');
  const reviewedList = requests.filter((r) => r.status !== 'pending');
  const pendingResetList = resetRequests.filter((r) => r.status === 'pending');
  const reviewedResetList = resetRequests.filter((r) => r.status !== 'pending');

  const handleConfirmApprove = async (req: RegistrationRequest) => {
    setLocalError('');
    const cleanPassword = passwordMode === 'SET' ? initialPassword : '';
    if (passwordMode === 'SET' && cleanPassword.length < 8) {
      setLocalError('Enter a reset password of at least 8 characters, or select "Keep Client\'s Password".');
      return;
    }
    setBusyId(req.accountId);
    try {
      await onApprove({
        request: req,
        ...(cleanPassword ? { initialPassword: cleanPassword } : {}),
      });
      setActiveApproveId(null);
      setInitialPassword('');
      setPasswordMode('KEEP');
      setShowPassword(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReject = async (req: RegistrationRequest) => {
    setLocalError('');
    const parsed = rejectionReasonSchema.safeParse(rejectReason);
    if (!parsed.success) {
      setLocalError(parsed.error.issues[0]?.message || 'Enter a rejection reason.');
      return;
    }
    setBusyId(req.accountId);
    try {
      await onReject({ request: req, reason: parsed.data });
      setActiveRejectId(null);
      setRejectReason('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Rejection failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReset = async (req: RegistrationRequest) => {
    if (!onResetPassword) return;
    setLocalError('');
    if (resetPasswordValue.length < 8) {
      setLocalError('New password must be at least 8 characters.');
      return;
    }
    setBusyId(req.accountId);
    try {
      await onResetPassword({ request: req, newPassword: resetPasswordValue });
      setActiveResetId(null);
      setResetPasswordValue('');
      setShowPassword(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmApproveResetRequest = async (req: PasswordResetRequest) => {
    if (!onApproveReset) return;
    setLocalError('');
    const override = resetApprovalMode === 'SET' ? resetOverridePassword : '';
    if (resetApprovalMode === 'SET' && override.length < 8) {
      setLocalError(
        'Enter a different password of at least 8 characters, or choose "Keep Requested Password".'
      );
      return;
    }
    setBusyId(req.requestId);
    try {
      await onApproveReset({
        request: req,
        ...(override ? { overridePassword: override } : {}),
      });
      setActiveResetApproveId(null);
      setResetApprovalMode('KEEP');
      setResetOverridePassword('');
      setShowResetOverridePassword(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to approve password reset.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmRejectResetRequest = async (req: PasswordResetRequest) => {
    if (!onRejectReset) return;
    setLocalError('');
    const parsed = rejectionReasonSchema.safeParse(resetRejectReason);
    if (!parsed.success) {
      setLocalError(parsed.error.issues[0]?.message || 'Enter a rejection reason.');
      return;
    }
    setBusyId(req.requestId);
    try {
      await onRejectReset({ request: req, reason: parsed.data });
      setActiveResetRejectId(null);
      setResetRejectReason('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to reject password reset.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteRegistration = async (req: RegistrationRequest) => {
    if (!onDeleteRegistration) return;
    setLocalError('');
    setBusyId(req.accountId);
    try {
      await onDeleteRegistration(req);
      setConfirmDeleteKey(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to delete record.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteResetRequest = async (req: PasswordResetRequest) => {
    if (!onDeleteResetRequest) return;
    setLocalError('');
    setBusyId(req.requestId);
    try {
      await onDeleteResetRequest(req);
      setConfirmDeleteKey(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to delete password reset request.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-4">
      {localError && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
          <span>{localError}</span>
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 bg-amber-50/60">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-700" />
            <h2 className="font-display text-sm font-bold text-slate-900">
              Pending Business Approvals ({pendingList.length})
            </h2>
          </div>
          <span className="text-[11px] text-slate-500">
            Client&apos;s submitted password becomes their official login password on approval
          </span>
        </div>

        {pendingList.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500">
            No pending business registrations right now.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {pendingList.map((req) => (
              <div key={req.accountId} className="p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-display text-sm font-bold text-slate-900 break-words">
                      {req.companyName}
                      {req.tradeName ? (
                        <span className="ml-1.5 text-xs font-medium text-slate-500">
                          ({req.tradeName})
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span className="tabular-nums-mono">TIN: {req.tin || 'Not provided'}</span>
                      <span>RDO: {req.rdoCode || '—'}</span>
                      <span>{req.taxClassification === 'NON_VAT' ? 'Non-VAT' : 'VAT 12%'}</span>
                      <span>Contact: {req.contactInfo}</span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Login: <strong className="text-slate-700">{req.username}</strong> · Terms v
                      {req.acceptedTermsVersion} accepted{' '}
                      {req.acceptedTermsAt ? new Date(req.acceptedTermsAt).toLocaleString() : '—'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveApproveId(req.accountId);
                        setActiveRejectId(null);
                        setActiveResetId(null);
                        setPasswordMode('KEEP');
                        setInitialPassword('');
                        setShowPassword(false);
                        setLocalError('');
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveRejectId(req.accountId);
                        setActiveApproveId(null);
                        setActiveResetId(null);
                        setRejectReason('');
                        setLocalError('');
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>

                {activeApproveId === req.accountId && (
                  <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                      <div className="sm:col-span-6">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-900 mb-1">
                          Client Directory
                        </div>
                        <div className="rounded-lg border border-emerald-200 bg-white px-3 py-2 text-[11px] leading-snug text-emerald-900">
                          <strong>Auto-created on approval</strong> for{' '}
                          <span className="font-semibold">{req.companyName}</span>
                          {req.tin ? ` · ${req.tin}` : ''}
                          {req.rdoCode ? ` · RDO ${req.rdoCode}` : ''}
                          {' · '}
                          {req.taxClassification === 'NON_VAT' ? 'Non-VAT' : 'VAT 12%'}
                        </div>
                      </div>

                      <div className="sm:col-span-6">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-emerald-900 mb-1">
                          Password Option
                        </label>
                        <div className="grid grid-cols-2 rounded-lg border border-emerald-300 bg-white p-0.5 text-[11px] font-semibold">
                          <button
                            type="button"
                            onClick={() => {
                              setPasswordMode('KEEP');
                              setInitialPassword('');
                              setLocalError('');
                            }}
                            className={`h-8 rounded-md px-2 whitespace-nowrap transition-colors cursor-pointer ${
                              passwordMode === 'KEEP'
                                ? 'bg-emerald-600 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Keep Client&apos;s Password
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPasswordMode('SET');
                              setLocalError('');
                            }}
                            className={`h-8 rounded-md px-2 whitespace-nowrap transition-colors cursor-pointer ${
                              passwordMode === 'SET'
                                ? 'bg-emerald-600 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Set / Reset Password
                          </button>
                        </div>
                      </div>
                    </div>

                    {passwordMode === 'KEEP' ? (
                      <p className="text-[11px] leading-relaxed text-emerald-900">
                        No opening password needed. Once approved,{' '}
                        <strong>{req.username}</strong> signs in immediately with the official
                        password they submitted during registration. You can reset it anytime after
                        approval.
                      </p>
                    ) : (
                      <div className="max-w-sm">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-emerald-900 mb-1">
                          New / Reset Password (min 8 chars)
                        </label>
                        <div className="relative">
                          <input
                            type={showPassword ? 'text' : 'password'}
                            value={initialPassword}
                            onChange={(e) => setInitialPassword(e.target.value)}
                            placeholder="Replaces applicant's password"
                            className="h-9 w-full rounded-lg border border-emerald-300 bg-white pl-2.5 pr-9 text-xs text-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((v) => !v)}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            {showPassword ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setActiveApproveId(null)}
                        className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-600 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busyId === req.accountId}
                        onClick={() => void handleConfirmApprove(req)}
                        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                      >
                        {busyId === req.accountId && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>
                          {passwordMode === 'KEEP'
                            ? 'Approve with Registered Password'
                            : 'Approve & Reset Password'}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {activeRejectId === req.accountId && (
                  <div className="flex flex-col sm:flex-row gap-2 rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                    <input
                      type="text"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Reason shown to applicant (e.g. invalid TIN or incomplete BIR registration)"
                      className="h-9 flex-1 rounded-lg border border-rose-300 bg-white px-3 text-xs text-slate-900"
                    />
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === req.accountId}
                        onClick={() => void handleConfirmReject(req)}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                      >
                        {busyId === req.accountId && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>Confirm Reject</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveRejectId(null)}
                        className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-600 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {reviewedList.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-2.5 bg-slate-50 text-xs font-semibold text-slate-700">
            Recent Decisions ({reviewedList.length})
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {reviewedList.slice(0, 15).map((req) => (
              <div key={req.accountId} className="px-4 py-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-900">{req.companyName}</span>
                    <span className="ml-2 text-slate-500">{req.username}</span>
                    {req.rejectionReason && (
                      <span className="ml-2 text-rose-700">· {req.rejectionReason}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    {req.status === 'approved' &&
                      req.assignedClientDirectoryId &&
                      onResetPassword && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveResetId(
                              activeResetId === req.accountId ? null : req.accountId
                            );
                            setResetPasswordValue('');
                            setShowPassword(false);
                            setLocalError('');
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 hover:text-[#0B4DA2] cursor-pointer"
                        >
                          <KeyRound className="h-3 w-3" />
                          <span>Reset Password</span>
                        </button>
                      )}
                    <span
                      className={`rounded-full px-2 py-0.5 font-semibold ${
                        req.status === 'approved'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {req.status.toUpperCase()}
                    </span>
                    <span className="text-slate-400">
                      {req.reviewedAt ? new Date(req.reviewedAt).toLocaleDateString() : ''}
                    </span>
                    {onDeleteRegistration &&
                      (confirmDeleteKey === `reg:${req.accountId}` ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busyId === req.accountId}
                            onClick={() => void handleConfirmDeleteRegistration(req)}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-rose-700 px-2 text-[11px] font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                          >
                            {busyId === req.accountId && <Loader2 className="h-3 w-3 animate-spin" />}
                            <span>Confirm</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteKey(null)}
                            className="h-7 rounded-md border border-slate-300 bg-white px-2 text-[11px] text-slate-600 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteKey(`reg:${req.accountId}`);
                            setActiveResetId(null);
                            setLocalError('');
                          }}
                          aria-label={`Delete ${req.companyName} record`}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Delete</span>
                        </button>
                      ))}
                  </div>
                </div>

                {activeResetId === req.accountId && onResetPassword && (
                  <div className="flex flex-col sm:flex-row gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                    <div className="relative flex-1">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={resetPasswordValue}
                        onChange={(e) => setResetPasswordValue(e.target.value)}
                        placeholder={`New password for ${req.username} (min 8 chars)`}
                        className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-3 pr-9 text-xs text-slate-900"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === req.accountId}
                        onClick={() => void handleConfirmReset(req)}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-[#0B4DA2] px-3 text-xs font-semibold text-white hover:bg-[#093D82] disabled:opacity-50 cursor-pointer"
                      >
                        {busyId === req.accountId && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>Save New Password</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveResetId(null)}
                        className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-600 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {onApproveReset && onRejectReset && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 bg-[#EBF3FC]/70">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[#0B4DA2]" />
              <h2 className="font-display text-sm font-bold text-slate-900">
                Pending Password Reset Requests ({pendingResetList.length})
              </h2>
            </div>
            <span className="text-[11px] text-slate-500">
              Approve with the user&apos;s requested password or set a different password
            </span>
          </div>

          {pendingResetList.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500">
              No pending password reset requests right now.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {pendingResetList.map((req) => (
                <div key={req.requestId} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-display text-sm font-bold text-slate-900 break-words">
                        {req.username}
                      </div>
                      {req.note ? (
                        <div className="text-xs text-slate-600 break-words">Note: {req.note}</div>
                      ) : (
                        <div className="text-xs text-slate-400">No note provided</div>
                      )}
                      <div className="text-[11px] text-slate-500">
                        Requested {req.createdAt ? new Date(req.createdAt).toLocaleString() : '—'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveResetApproveId(req.requestId);
                          setActiveResetRejectId(null);
                          setResetApprovalMode('KEEP');
                          setResetOverridePassword('');
                          setShowResetOverridePassword(false);
                          setLocalError('');
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B4DA2] px-3 text-xs font-semibold text-white hover:bg-[#093D82] cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Approve Reset</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveResetRejectId(req.requestId);
                          setActiveResetApproveId(null);
                          setConfirmDeleteKey(null);
                          setResetRejectReason('');
                          setLocalError('');
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Reject</span>
                      </button>
                      {onDeleteResetRequest &&
                        (confirmDeleteKey === `rst:${req.requestId}` ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busyId === req.requestId}
                              onClick={() => void handleConfirmDeleteResetRequest(req)}
                              className="inline-flex h-9 items-center gap-1 rounded-lg bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                            >
                              {busyId === req.requestId && <Loader2 className="h-3 w-3 animate-spin" />}
                              <span>Confirm</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteKey(null)}
                              className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-600 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteKey(`rst:${req.requestId}`);
                              setActiveResetApproveId(null);
                              setActiveResetRejectId(null);
                              setLocalError('');
                            }}
                            aria-label={`Delete reset request for ${req.username}`}
                            className="inline-flex h-9 items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ))}
                    </div>
                  </div>

                  {activeResetApproveId === req.requestId && (
                    <div className="space-y-3 rounded-xl border border-[#BBD6F2] bg-[#F4F8FD] p-3.5">
                      <div className="max-w-md">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-[#0B4DA2] mb-1">
                          Password Option
                        </label>
                        <div className="grid grid-cols-2 rounded-lg border border-[#BBD6F2] bg-white p-0.5 text-[11px] font-semibold">
                          <button
                            type="button"
                            onClick={() => {
                              setResetApprovalMode('KEEP');
                              setResetOverridePassword('');
                              setLocalError('');
                            }}
                            className={`h-8 rounded-md px-2 whitespace-nowrap transition-colors cursor-pointer ${
                              resetApprovalMode === 'KEEP'
                                ? 'bg-[#0B4DA2] text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Keep Requested Password
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetApprovalMode('SET');
                              setLocalError('');
                            }}
                            className={`h-8 rounded-md px-2 whitespace-nowrap transition-colors cursor-pointer ${
                              resetApprovalMode === 'SET'
                                ? 'bg-[#0B4DA2] text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            Set Different Password
                          </button>
                        </div>
                      </div>

                      {resetApprovalMode === 'KEEP' ? (
                        <p className="text-[11px] leading-relaxed text-slate-700">
                          Once accepted, <strong>{req.username}</strong> can sign in right away
                          using the new password they submitted in this request.
                        </p>
                      ) : (
                        <div className="max-w-sm">
                          <label className="block text-[10px] font-semibold uppercase tracking-wide text-[#0B4DA2] mb-1">
                            Different Password (min 8 chars)
                          </label>
                          <div className="relative">
                            <input
                              type={showResetOverridePassword ? 'text' : 'password'}
                              value={resetOverridePassword}
                              onChange={(e) => setResetOverridePassword(e.target.value)}
                              placeholder="Enter replacement password"
                              className="h-9 w-full rounded-lg border border-[#BBD6F2] bg-white pl-2.5 pr-9 text-xs text-slate-900"
                            />
                            <button
                              type="button"
                              onClick={() => setShowResetOverridePassword((v) => !v)}
                              aria-label={
                                showResetOverridePassword ? 'Hide password' : 'Show password'
                              }
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                            >
                              {showResetOverridePassword ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setActiveResetApproveId(null)}
                          className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-600 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={busyId === req.requestId}
                          onClick={() => void handleConfirmApproveResetRequest(req)}
                          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#0B4DA2] px-4 text-xs font-semibold text-white hover:bg-[#093D82] disabled:opacity-50 cursor-pointer"
                        >
                          {busyId === req.requestId && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>
                            {resetApprovalMode === 'KEEP'
                              ? 'Accept Requested Password'
                              : 'Accept & Set Different Password'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {activeResetRejectId === req.requestId && (
                    <div className="flex flex-col sm:flex-row gap-2 rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                      <input
                        type="text"
                        value={resetRejectReason}
                        onChange={(e) => setResetRejectReason(e.target.value)}
                        placeholder="Reason (e.g. could not verify identity or account not found)"
                        className="h-9 flex-1 rounded-lg border border-rose-300 bg-white px-3 text-xs text-slate-900"
                      />
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === req.requestId}
                          onClick={() => void handleConfirmRejectResetRequest(req)}
                          className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                        >
                          {busyId === req.requestId && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>Confirm Reject</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveResetRejectId(null)}
                          className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-600 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {reviewedResetList.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-2.5 bg-slate-50 text-xs font-semibold text-slate-700">
            Recent Password Reset Decisions ({reviewedResetList.length})
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {reviewedResetList.slice(0, 15).map((req) => (
              <div
                key={req.requestId}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-slate-900">{req.username}</span>
                  {req.note && <span className="ml-2 text-slate-500">· {req.note}</span>}
                  {req.rejectionReason && (
                    <span className="ml-2 text-rose-700">· {req.rejectionReason}</span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span
                    className={`rounded-full px-2 py-0.5 font-semibold ${
                      req.status === 'approved'
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {req.status.toUpperCase()}
                  </span>
                  <span className="text-slate-400">
                    {req.reviewedAt ? new Date(req.reviewedAt).toLocaleDateString() : ''}
                  </span>
                  {onDeleteResetRequest &&
                    (confirmDeleteKey === `rst:${req.requestId}` ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={busyId === req.requestId}
                          onClick={() => void handleConfirmDeleteResetRequest(req)}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-rose-700 px-2 text-[11px] font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                        >
                          {busyId === req.requestId && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>Confirm</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(null)}
                          className="h-7 rounded-md border border-slate-300 bg-white px-2 text-[11px] text-slate-600 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteKey(`rst:${req.requestId}`);
                          setLocalError('');
                        }}
                        aria-label={`Delete reset request for ${req.username}`}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Delete</span>
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
