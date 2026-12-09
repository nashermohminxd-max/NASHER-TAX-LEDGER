import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Cloud,
  Eye,
  EyeOff,
  Loader2,
} from 'lucide-react';
import { useAuth } from '@/lib/authContext';
import { isFirebaseConfigured } from '@/lib/firebase';
import npbLogo from '@/assets/npb-logo.png';

const REMEMBER_EMAIL_KEY = 'npb_tax_ledger_remember_email_v1';

export const LoginPage: React.FC = () => {
  const { signIn, isSupabaseMode, cloudAuthError, clearCloudAuthError } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState<string>(() => {
    try {
      return localStorage.getItem(REMEMBER_EMAIL_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [rememberMe, setRememberMe] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem(REMEMBER_EMAIL_KEY));
    } catch {
      return false;
    }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!rememberMe) {
      try {
        localStorage.removeItem(REMEMBER_EMAIL_KEY);
      } catch {
        // ignore
      }
    }
  }, [rememberMe]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    clearCloudAuthError();
    setSubmitting(true);
    try {
      if (rememberMe && email.trim()) {
        try {
          localStorage.setItem(REMEMBER_EMAIL_KEY, email.trim());
        } catch {
          // ignore
        }
      }

      const profile = await signIn(email, password);

      if (profile.role === 'admin' || profile.role === 'staff') {
        navigate('/admin', { replace: true });
      } else {
        navigate('/client', { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const displayedError = error || cloudAuthError || '';
  const hasCentralCloud = isFirebaseConfigured || isSupabaseMode;

  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-gradient-to-b from-[#4B8FD8] via-[#9DC6ED] to-[#EEF5FC] flex flex-col items-center justify-center p-4 sm:p-8">
      {/* NPB Accounting Firm Atmospheric Background Layer */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        {/* Soft Daylight Cloud Horizon Illumination */}
        <div
          className="absolute inset-x-0 bottom-0 h-[62%]"
          style={{
            background:
              'radial-gradient(ellipse 85% 65% at 20% 85%, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.45) 45%, transparent 75%), radial-gradient(ellipse 90% 70% at 82% 82%, rgba(255,255,255,0.95) 0%, rgba(241,247,255,0.5) 50%, transparent 78%), radial-gradient(ellipse 65% 50% at 50% 95%, rgba(255,255,255,0.96) 0%, rgba(235,244,255,0.6) 55%, transparent 82%)',
          }}
        />

        {/* Crisp Subtle Accounting Ledger Grid Lines */}
        <div
          className="absolute inset-0 opacity-25"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.45) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.45) 1px, transparent 1px)',
            backgroundSize: '72px 72px',
          }}
        />

        {/* Concentric Precision Arcs Framing the Center Card */}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[540px] w-[540px] rounded-full border border-white/40" />
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[760px] w-[760px] rounded-full border border-white/35" />
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[1000px] w-[1000px] rounded-full border border-white/25" />
      </div>

      {/* Centered Frosted Glass Login Card */}
      <main className="relative z-10 w-full max-w-[440px]">
        <div className="rounded-[28px] border-2 border-white/95 bg-gradient-to-b from-white/75 via-white/82 to-white/90 px-6 py-7 sm:px-9 sm:py-8 shadow-[0_24px_60px_-15px_rgba(15,35,66,0.22)] backdrop-blur-2xl">
          {/* Circular Firm Logo Emblem */}
          <div className="relative mx-auto flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border border-white bg-white shadow-sm">
            <img
              src={npbLogo}
              alt="NPB CPA Logo"
              className="absolute left-1/2 top-1/2 h-auto w-[113%] max-w-none -translate-x-[51.7%] -translate-y-[53%]"
            />
          </div>

          <div className="mt-4 text-center">
            <h1 className="font-display text-2xl font-bold tracking-tight leading-snug text-slate-900">
              Welcome back
            </h1>
            <p className="mt-1 text-xs font-medium leading-normal text-slate-600">
              Sign in to access your NPB Tax Ledger across phone &amp; computer.
            </p>
            <p className="mt-1.5 text-[11px] font-semibold leading-normal text-[#0B4DA2]">
              Noverben P. Bachiller, CPA · Tax &amp; Accounting Services
            </p>
          </div>

          {displayedError && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50/95 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              <AlertCircle className="h-4 w-4 text-rose-600 mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <span className="block break-words">{displayedError}</span>
              </div>
            </div>
          )}

          {hasCentralCloud ? (
            <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-[#BBD6F2] bg-[#EBF3FC]/85 px-3.5 py-2.5 text-[11px] leading-snug text-[#0B4DA2]">
              <Cloud className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="block font-semibold">Central Cloud Sync Storage Active</span>
                <span className="mt-0.5 block text-slate-600">
                  Enter your Admin, Staff, or Client username and password on any device to
                  synchronize all ledgers, client files, and .xlsx storage in real time.
                </span>
              </div>
            </div>
          ) : (
            <div className="mt-5 rounded-xl border border-amber-200/90 bg-amber-50/85 px-3 py-2 text-[11px] leading-snug text-amber-900">
              <strong>Local device only:</strong> Cloud storage is not configured in this
              environment. Data saves inside this browser only.
            </div>
          )}

          <div className="my-4 flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-300/80" />
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {hasCentralCloud ? 'Central Cloud Sign-In' : 'Local Device Sign-In'}
            </span>
            <div className="h-px flex-1 bg-slate-300/80" />
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold leading-normal text-slate-800">
                Username
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your username..."
                className="mt-1.5 h-11 w-full rounded-xl border border-slate-400/50 bg-white/55 px-3.5 text-sm leading-normal text-slate-900 placeholder:text-slate-400 focus:border-[#0B4DA2] focus:bg-white/90 focus:outline-none transition-colors"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-800">
                Password
              </label>
              <div className="relative mt-1.5">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={1}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password..."
                  className="h-11 w-full rounded-xl border border-slate-400/50 bg-white/55 pl-3.5 pr-10 text-sm leading-normal text-slate-900 placeholder:text-slate-400 focus:border-[#0B4DA2] focus:bg-white/90 focus:outline-none transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#0B4DA2] hover:bg-white/70 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5 text-xs leading-normal">
              <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-400 text-slate-900 focus:ring-slate-900 cursor-pointer"
                />
                <span>Remember me</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="mt-1 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#18181B] px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
            </button>
          </form>
        </div>
      </main>
    </div>
  );
};
