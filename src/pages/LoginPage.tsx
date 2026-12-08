import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Cloud,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
} from 'lucide-react';
import { useAuth } from '@/lib/authContext';
import { isFirebaseConfigured } from '@/lib/firebase';
import npbLogo from '@/assets/npb-logo.png';

const REMEMBER_EMAIL_KEY = 'npb_tax_ledger_remember_email_v1';

export const LoginPage: React.FC = () => {
  const { signIn, signInWithGoogle, isSupabaseMode, cloudAuthError, clearCloudAuthError } =
    useAuth();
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
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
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

  const handleGoogleSignIn = async () => {
    setError('');
    clearCloudAuthError();
    setGoogleSubmitting(true);
    let redirected = false;
    try {
      const profile = await signInWithGoogle();
      if (!profile) {
        redirected = true;
        return;
      }
      if (profile.role === 'admin') {
        navigate('/admin', { replace: true });
      } else {
        navigate('/client', { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Cloud Sync sign-in failed.');
    } finally {
      if (!redirected) {
        setGoogleSubmitting(false);
      }
    }
  };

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

      if (profile.role === 'admin') {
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
  const isInIframe = (() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  })();
  const showOpenInNewTabHint =
    isInIframe &&
    (displayedError.toLowerCase().includes('popup') ||
      displayedError.toLowerCase().includes('embedded'));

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
              <div className="min-w-0 flex-1 space-y-1.5">
                <span className="block break-words">{displayedError}</span>
                {showOpenInNewTabHint && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 transition-colors"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open in new browser tab
                  </a>
                )}
              </div>
            </div>
          )}

          {isFirebaseConfigured && (
            <div className="mt-5 space-y-2">
              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={googleSubmitting || submitting}
                className="flex h-11 w-full items-center justify-center gap-2.5 rounded-xl border border-[#BBD6F2] bg-white px-4 text-sm font-semibold text-slate-900 shadow-sm transition-all hover:border-[#0B4DA2] hover:bg-[#F5F9FF] disabled:opacity-60 cursor-pointer"
              >
                {googleSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#0B4DA2]" />
                ) : (
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                    />
                  </svg>
                )}
                <span>
                  {googleSubmitting
                    ? 'Connecting Cloud Sync...'
                    : 'Continue with Google (Cloud Sync)'}
                </span>
              </button>
              <div className="flex items-start gap-1.5 rounded-xl bg-[#EBF3FC]/85 border border-[#C7DDF6] px-3 py-2 text-[11px] leading-snug text-[#0B4DA2]">
                <Cloud className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  Sign in with <strong>staff.npbservices@gmail.com</strong> (Admin) or your linked
                  client Gmail on both desktop &amp; phone to sync all ledgers and .xlsx files.
                </span>
              </div>
            </div>
          )}

          <div className="my-4 flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-300/80" />
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {isSupabaseMode ? 'Or Password Sign-In' : 'Or Local Device Login'}
            </span>
            <div className="h-px flex-1 bg-slate-300/80" />
          </div>

          {!isSupabaseMode && (
            <div className="mb-3 rounded-xl border border-amber-200/90 bg-amber-50/85 px-3 py-2 text-[11px] leading-snug text-amber-900">
              <strong>Local device only:</strong> Username/password saves only inside this browser
              and will <strong>not</strong> sync to your phone. Use{' '}
              <strong>Continue with Google</strong> above for live cross-device sync.
            </div>
          )}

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
              disabled={submitting || googleSubmitting}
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
