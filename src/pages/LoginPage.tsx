import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import { useAuth } from '@/lib/authContext';
import { LegalFooter } from '@/components/LegalFooter';
import { isFirebaseConfigured } from '@/lib/firebase';
import { submitPasswordResetRequestCloud } from '@/lib/firebaseStore';
import { submitLocalPasswordResetRequest } from '@/lib/registrationStore';
import {
  businessRegistrationSchema,
  getPasswordStrength,
  passwordResetRequestSchema,
  TERMS_VERSION,
} from '@/lib/validation';
import type { TaxClassification } from '@/types/portal';
import { formatTin } from '@/utils/taxEngine';
import npbLogo from '@/assets/npb-logo.png';

const REMEMBER_EMAIL_KEY = 'npb_tax_ledger_remember_email_v1';

export const LoginPage: React.FC = () => {
  const { signIn, registerBusiness, cloudAuthError, clearCloudAuthError } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'SIGN_IN' | 'REGISTER'>('SIGN_IN');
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
  const [showResetForm, setShowResetForm] = useState(false);
  const [resetUsername, setResetUsername] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [resetNote, setResetNote] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetSubmittedFor, setResetSubmittedFor] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const passwordInputRef = useRef<HTMLInputElement>(null);

  // Registration state
  const [regCompanyName, setRegCompanyName] = useState('');
  const [regTradeName, setRegTradeName] = useState('');
  const [regTin, setRegTin] = useState('');
  const [regRdoCode, setRegRdoCode] = useState('');
  const [regTaxClass, setRegTaxClass] = useState<TaxClassification>('VAT');
  const [regContactInfo, setRegContactInfo] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regAcceptedTerms, setRegAcceptedTerms] = useState(false);

  const strength = getPasswordStrength(regPassword);
  const resetStrength = getPasswordStrength(resetNewPassword);
  const strengthColors = [
    'bg-slate-200',
    'bg-rose-500',
    'bg-amber-500',
    'bg-sky-500',
    'bg-emerald-500',
  ];

  useEffect(() => {
    if (!rememberMe) {
      try {
        localStorage.removeItem(REMEMBER_EMAIL_KEY);
      } catch {
        // ignore
      }
    }
  }, [rememberMe]);

  const handleSignInSubmit = async (e: React.FormEvent) => {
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
      if (profile.status && profile.status !== 'active') {
        navigate('/account-status', { replace: true });
      } else if (profile.role === 'admin' || profile.role === 'staff') {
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

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    clearCloudAuthError();

    const parsed = businessRegistrationSchema.safeParse({
      companyName: regCompanyName,
      tradeName: regTradeName,
      tin: regTin,
      rdoCode: regRdoCode,
      taxClassification: regTaxClass,
      contactInfo: regContactInfo,
      email: regEmail,
      password: regPassword,
      confirmPassword: regConfirmPassword,
      acceptedTerms: regAcceptedTerms,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Please check the registration fields.');
      return;
    }

    setSubmitting(true);
    try {
      await registerBusiness({
        companyName: parsed.data.companyName,
        tradeName: parsed.data.tradeName,
        tin: parsed.data.tin,
        rdoCode: parsed.data.rdoCode,
        taxClassification: parsed.data.taxClassification,
        contactInfo: parsed.data.contactInfo,
        email: parsed.data.email,
        password: parsed.data.password,
        acceptedTerms: true,
      });
      navigate('/account-status', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    clearCloudAuthError();
    const parsed = passwordResetRequestSchema.safeParse({
      username: resetUsername,
      newPassword: resetNewPassword,
      confirmPassword: resetConfirmPassword,
      note: resetNote,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Please check the reset request fields.');
      return;
    }

    setResetSubmitting(true);
    try {
      if (isFirebaseConfigured) {
        await submitPasswordResetRequestCloud({
          username: parsed.data.username,
          newPassword: parsed.data.newPassword,
          note: parsed.data.note,
        });
      } else {
        await submitLocalPasswordResetRequest({
          username: parsed.data.username,
          newPassword: parsed.data.newPassword,
          note: parsed.data.note,
        });
      }
      setResetSubmittedFor(parsed.data.username);
      setResetNewPassword('');
      setResetConfirmPassword('');
      setResetNote('');
      setShowResetPassword(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit password reset request.');
    } finally {
      setResetSubmitting(false);
    }
  };

  const displayedError = error || cloudAuthError || '';

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden bg-gradient-to-b from-[#4B8FD8] via-[#9DC6ED] to-[#EEF5FC] flex flex-col items-center justify-center p-4 sm:p-8">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="absolute inset-x-0 bottom-0 h-[62%]"
          style={{
            background:
              'radial-gradient(ellipse 85% 65% at 20% 85%, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.45) 45%, transparent 75%), radial-gradient(ellipse 90% 70% at 82% 82%, rgba(255,255,255,0.95) 0%, rgba(241,247,255,0.5) 50%, transparent 78%), radial-gradient(ellipse 65% 50% at 50% 95%, rgba(255,255,255,0.96) 0%, rgba(235,244,255,0.6) 55%, transparent 82%)',
          }}
        />
        <div
          className="absolute inset-0 opacity-25"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.45) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.45) 1px, transparent 1px)',
            backgroundSize: '72px 72px',
          }}
        />
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[540px] w-[540px] rounded-full border border-white/40" />
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[760px] w-[760px] rounded-full border border-white/35" />
      </div>

      <main className={`relative z-10 w-full ${tab === 'REGISTER' ? 'max-w-[540px]' : 'max-w-[440px]'}`}>
        <div className="rounded-[28px] border-2 border-white/95 bg-gradient-to-b from-white/80 via-white/86 to-white/94 px-6 py-7 sm:px-8 sm:py-8 shadow-[0_24px_60px_-15px_rgba(15,35,66,0.22)] backdrop-blur-2xl">
          <div className="relative mx-auto flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-white bg-white shadow-sm">
            <img
              src={npbLogo}
              alt="NPB CPA Logo"
              className="absolute left-1/2 top-1/2 h-auto w-[113%] max-w-none -translate-x-[51.7%] -translate-y-[53%]"
            />
          </div>

          <div className="mt-3 text-center">
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              {tab === 'SIGN_IN' ? 'Welcome back' : 'Register Business Account'}
            </h1>
            <p className="mt-1 text-xs font-medium text-slate-600">
              Noverben P. Bachiller, CPA · Tax &amp; Accounting Services
            </p>
          </div>

          <div className="mt-5 grid grid-cols-2 rounded-xl border border-slate-200 bg-slate-100/90 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setTab('SIGN_IN');
                setShowResetForm(false);
                setResetSubmittedFor('');
                setError('');
              }}
              className={`h-9 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                tab === 'SIGN_IN'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('REGISTER');
                setShowResetForm(false);
                setResetSubmittedFor('');
                setError('');
              }}
              className={`h-9 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                tab === 'REGISTER'
                  ? 'bg-white text-[#0B4DA2] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Register Business
            </button>
          </div>

          {displayedError && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50/95 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              <AlertCircle className="h-4 w-4 text-rose-600 mt-0.5 shrink-0" />
              <span className="break-words">{displayedError}</span>
            </div>
          )}

          {tab === 'SIGN_IN' ? (
            showResetForm ? (
              <form onSubmit={handleResetRequestSubmit} className="mt-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                    <KeyRound className="h-4 w-4 text-[#0B4DA2]" />
                    <span>Request Password Reset</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowResetForm(false);
                      setResetSubmittedFor('');
                      setError('');
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0B4DA2] hover:underline cursor-pointer"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Sign In</span>
                  </button>
                </div>

                {resetSubmittedFor ? (
                  <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/95 p-4 text-xs text-emerald-900">
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                      <div className="space-y-1 leading-relaxed">
                        <div className="font-bold">Request sent to Admin</div>
                        <p>
                          Your password reset request for <strong>{resetSubmittedFor}</strong> is
                          now pending review. Your current password remains unchanged until the
                          firm administrator approves your request or sets a different password.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowResetForm(false);
                        setResetSubmittedFor('');
                        setError('');
                      }}
                      className="h-9 w-full rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800 cursor-pointer"
                    >
                      Return to Sign In
                    </button>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-800">
                        Username / Email *
                      </label>
                      <input
                        type="text"
                        required
                        autoComplete="username"
                        value={resetUsername}
                        onChange={(e) => setResetUsername(e.target.value)}
                        placeholder="Enter your registered username..."
                        className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-800">
                        Requested New Password *
                      </label>
                      <div className="relative mt-1">
                        <input
                          type={showResetPassword ? 'text' : 'password'}
                          required
                          autoComplete="new-password"
                          value={resetNewPassword}
                          onChange={(e) => setResetNewPassword(e.target.value)}
                          placeholder="Min 8 chars (letter + number)"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPassword((v) => !v)}
                          aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#0B4DA2] hover:bg-slate-100 cursor-pointer"
                        >
                          {showResetPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                      {resetNewPassword && (
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="grid flex-1 grid-cols-4 gap-1">
                            {[1, 2, 3, 4].map((idx) => (
                              <span
                                key={idx}
                                className={`h-1 rounded-full ${
                                  resetStrength.score >= idx
                                    ? strengthColors[resetStrength.score]
                                    : 'bg-slate-200'
                                }`}
                              />
                            ))}
                          </div>
                          <span className="text-[10px] font-semibold text-slate-600 whitespace-nowrap">
                            {resetStrength.label}
                          </span>
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-800">
                        Confirm New Password *
                      </label>
                      <div className="relative mt-1">
                        <input
                          type={showResetPassword ? 'text' : 'password'}
                          required
                          autoComplete="new-password"
                          value={resetConfirmPassword}
                          onChange={(e) => setResetConfirmPassword(e.target.value)}
                          placeholder="Re-enter new password"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPassword((v) => !v)}
                          aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#0B4DA2] hover:bg-slate-100 cursor-pointer"
                        >
                          {showResetPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-800">
                        Note for Admin (optional)
                      </label>
                      <input
                        type="text"
                        maxLength={300}
                        value={resetNote}
                        onChange={(e) => setResetNote(e.target.value)}
                        placeholder="e.g. contact number or reason"
                        className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={resetSubmitting}
                      className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0B4DA2] px-4 text-sm font-semibold text-white hover:bg-[#093D82] disabled:opacity-60 cursor-pointer"
                    >
                      {resetSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>
                        {resetSubmitting ? 'Submitting...' : 'Submit Request to Admin'}
                      </span>
                    </button>

                    <p className="text-[10.5px] leading-relaxed text-slate-500 text-center">
                      Your request goes to the Admin Approvals queue. Already signed in? Use{' '}
                      <strong>Account → Change Password</strong>.
                    </p>
                  </>
                )}
              </form>
            ) : (
              <form onSubmit={handleSignInSubmit} className="mt-5 space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-800">Username / Email</label>
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    enterKeyHint="next"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === 'Next') && !password) {
                        e.preventDefault();
                        passwordInputRef.current?.focus();
                      }
                    }}
                    placeholder="Enter your username..."
                    className="mt-1.5 h-11 w-full rounded-xl border border-slate-400/50 bg-white/70 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0B4DA2] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-800">Password</label>
                  <div className="relative mt-1.5">
                    <input
                      ref={passwordInputRef}
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={1}
                      autoComplete="current-password"
                      enterKeyHint="go"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password..."
                      className="h-11 w-full rounded-xl border border-slate-400/50 bg-white/70 pl-3.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0B4DA2] focus:bg-white focus:outline-none"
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

                <div className="flex items-center justify-between gap-2 text-xs">
                  <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-400 text-slate-900 cursor-pointer"
                    />
                    <span>Remember me</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setResetUsername(email.trim());
                      setResetSubmittedFor('');
                      setShowResetPassword(false);
                      setError('');
                      clearCloudAuthError();
                      setShowResetForm(true);
                    }}
                    className="font-semibold text-[#0B4DA2] hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Change / Reset password?
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#18181B] px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
                </button>
              </form>
            )
          ) : (
            <form onSubmit={handleRegisterSubmit} className="mt-5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Company / Registered Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={regCompanyName}
                    onChange={(e) => setRegCompanyName(e.target.value)}
                    placeholder="e.g. ABC Trading Corp."
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Trade / Branch Name
                  </label>
                  <input
                    type="text"
                    value={regTradeName}
                    onChange={(e) => setRegTradeName(e.target.value)}
                    placeholder="Optional"
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">TIN (9 or 12 digits)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={15}
                    value={regTin}
                    onChange={(e) => setRegTin(formatTin(e.target.value))}
                    placeholder="000-000-000-000"
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs tabular-nums-mono text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">RDO Code</label>
                  <input
                    type="text"
                    value={regRdoCode}
                    onChange={(e) => setRegRdoCode(e.target.value)}
                    placeholder="e.g. 047"
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">Tax Type *</label>
                  <select
                    value={regTaxClass}
                    onChange={(e) => setRegTaxClass(e.target.value as TaxClassification)}
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  >
                    <option value="VAT">VAT 12%</option>
                    <option value="NON_VAT">Non-VAT</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Contact / Representative *
                  </label>
                  <input
                    type="text"
                    required
                    value={regContactInfo}
                    onChange={(e) => setRegContactInfo(e.target.value)}
                    placeholder="Mobile or contact person"
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Login Email / Username *
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    placeholder="no spaces"
                    className="mt-1 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">Password *</label>
                  <div className="relative mt-1">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      placeholder="Min 8 chars (letter + number)"
                      className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#0B4DA2] hover:bg-slate-100 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {regPassword && (
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="grid flex-1 grid-cols-4 gap-1">
                        {[1, 2, 3, 4].map((idx) => (
                          <span
                            key={idx}
                            className={`h-1 rounded-full ${
                              strength.score >= idx ? strengthColors[strength.score] : 'bg-slate-200'
                            }`}
                          />
                        ))}
                      </div>
                      <span className="text-[10px] font-semibold text-slate-600 whitespace-nowrap">
                        {strength.label}
                      </span>
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Confirm Password *
                  </label>
                  <div className="relative mt-1">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={regConfirmPassword}
                      onChange={(e) => setRegConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-xs text-slate-900 focus:border-[#0B4DA2] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#0B4DA2] hover:bg-slate-100 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50/90 p-3 text-[11px] leading-relaxed text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={regAcceptedTerms}
                  onChange={(e) => setRegAcceptedTerms(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0B4DA2] cursor-pointer"
                />
                <span>
                  I have read and accept the{' '}
                  <Link to="/terms" target="_blank" className="font-semibold text-[#0B4DA2] hover:underline">
                    Terms &amp; Conditions (v{TERMS_VERSION})
                  </Link>{' '}
                  and{' '}
                  <Link to="/privacy" target="_blank" className="font-semibold text-[#0B4DA2] hover:underline">
                    Data Privacy Policy (RA 10173)
                  </Link>
                  . New accounts start as <strong>pending</strong> until approved by the firm administrator.
                </span>
              </label>

              <button
                type="submit"
                disabled={submitting || !regAcceptedTerms}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0B4DA2] px-4 text-sm font-semibold text-white hover:bg-[#093D82] disabled:cursor-not-allowed disabled:bg-slate-300 cursor-pointer"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                <span>{submitting ? 'Submitting...' : 'Submit Registration for Approval'}</span>
              </button>
            </form>
          )}

          <LegalFooter compact />
        </div>
      </main>
    </div>
  );
};
