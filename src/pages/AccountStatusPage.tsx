import React from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Ban,
  Clock,
  LogOut,
  ShieldAlert,
} from 'lucide-react';
import { useAuth } from '@/lib/authContext';
import { LegalFooter } from '@/components/LegalFooter';

export const AccountStatusPage: React.FC = () => {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();

  const status = user?.status ?? 'pending';
  const isRejected = status === 'rejected';
  const isRevoked = status === 'revoked';

  const handleSignOut = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };

  const badgeStyles = isRejected
    ? 'border-rose-200 bg-rose-50 text-rose-800'
    : isRevoked
    ? 'border-slate-300 bg-slate-100 text-slate-700'
    : 'border-amber-200 bg-amber-50 text-amber-800';

  const statusLabel = isRejected
    ? 'Application Rejected'
    : isRevoked
    ? 'Access Revoked'
    : 'Pending Administrator Approval';

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] flex flex-col justify-between p-4 sm:p-6">
      <div className="flex flex-1 items-center justify-center">
        <main className="w-full max-w-lg rounded-3xl border-2 border-white/95 bg-white/90 p-6 sm:p-8 shadow-xl backdrop-blur-xl">
          <div className="flex flex-col items-center text-center">
            <div
              className={`flex h-14 w-14 items-center justify-center rounded-2xl ${
                isRejected
                  ? 'bg-rose-100 text-rose-700'
                  : isRevoked
                  ? 'bg-slate-200 text-slate-700'
                  : 'bg-amber-100 text-amber-700'
              }`}
            >
              {isRejected ? (
                <ShieldAlert className="h-7 w-7" />
              ) : isRevoked ? (
                <Ban className="h-7 w-7" />
              ) : (
                <Clock className="h-7 w-7" />
              )}
            </div>

            <span
              className={`mt-4 inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${badgeStyles}`}
            >
              {statusLabel}
            </span>

            <h1 className="mt-3 font-display text-xl font-bold text-slate-900">
              {isRejected
                ? 'Your business registration needs attention'
                : isRevoked
                ? 'Your workspace access has been revoked'
                : 'Workspace access is awaiting approval'}
            </h1>

            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              {isRejected
                ? 'The firm administrator could not approve your registration with the submitted details. Please contact NPB Tax & Accounting Services or submit an updated application.'
                : isRevoked
                ? 'Contact the firm administrator to restore access to your taxpayer directory.'
                : 'Your account has been received and is queued for verification by the NPB CPA team. Once approved and assigned to your client directory, you can sign in immediately with the official password you registered.'}
            </p>
          </div>

          {isRejected && user?.rejectionReason && (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs text-rose-900">
              <div className="font-semibold uppercase tracking-wide text-[10px] text-rose-700">
                Reviewer Reason
              </div>
              <p className="mt-1 break-words">{user.rejectionReason}</p>
            </div>
          )}

          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-xs space-y-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Submitted Business Details
            </div>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2">
              <div>
                <dt className="text-slate-500">Company Name</dt>
                <dd className="font-semibold text-slate-900 break-words">
                  {user?.companyName || user?.fullName || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Trade Name</dt>
                <dd className="font-medium text-slate-800 break-words">
                  {user?.tradeName || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">TIN</dt>
                <dd className="tabular-nums-mono font-medium text-slate-800">
                  {user?.tin || 'Not provided'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">RDO / Tax Type</dt>
                <dd className="font-medium text-slate-800">
                  {user?.rdoCode || '—'} · {user?.taxClassification === 'NON_VAT' ? 'Non-VAT' : 'VAT 12%'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Contact</dt>
                <dd className="font-medium text-slate-800 break-words">
                  {user?.contactInfo || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Account Email / Username</dt>
                <dd className="font-medium text-slate-800 break-words">
                  {user?.email || '—'}
                </dd>
              </div>
            </dl>
            {user?.acceptedTermsVersion && (
              <div className="pt-2 border-t border-slate-200/80 text-[11px] text-slate-500">
                Terms v{user.acceptedTermsVersion} accepted
                {user.acceptedTermsAt ? ` on ${new Date(user.acceptedTermsAt).toLocaleString()}` : ''}.
              </div>
            )}
          </div>

          <div className="mt-6 flex">
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>

          <LegalFooter compact />
        </main>
      </div>
    </div>
  );
};

export default AccountStatusPage;
