import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, FileText, ShieldCheck } from 'lucide-react';
import { TERMS_VERSION } from '@/lib/validation';
import { LegalFooter } from '@/components/LegalFooter';

export const TermsPage: React.FC = () => {
  return (
    <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] text-slate-900 flex flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back</span>
          </Link>
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[#0B4DA2]">
            Version {TERMS_VERSION}
          </span>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6">
        <article className="rounded-2xl border border-white/90 bg-white/90 p-6 sm:p-8 shadow-sm space-y-6">
          <div className="flex items-start gap-3 border-b border-slate-200 pb-5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0B4DA2] text-white">
              <FileText className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-bold text-slate-900">
                Terms &amp; Conditions
              </h1>
              <p className="mt-1 text-xs text-slate-500">
                NPB SALES AND PURCHASES · Noverben P. Bachiller, CPA · Tax &amp; Accounting Services
              </p>
            </div>
          </div>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              1. Scope of Service &amp; CPA / BIR Filing Disclaimer
            </h2>
            <p>
              This web application is an electronic bookkeeping, tax computation, and ledger
              preparation tool intended to support Philippine BIR Sales, Purchases, and Expense
              recordkeeping. Automated VAT (12%), Expanded Withholding Tax (1%/2%/5%), and
              Government VAT withholding (5%) calculations are provided strictly as encoding aids.
            </p>
            <p>
              <strong>Important:</strong> Using this platform does not by itself constitute
              official BIR filing, legal advice, or a certified audit opinion. Final statutory
              returns (e.g., BIR Forms 2550Q, 1601-EQ, 0619-E, RELIEF / SLSP) must be reviewed and
              submitted through authorized BIR channels (eFPS, eBIRForms, or an accredited CPA)
              by the taxpayer or their engaged practitioner.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              2. Account Lifecycle &amp; Access Rules
            </h2>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong>Pending (pending):</strong> Self-registered business accounts start in
                pending status and have no workspace or ledger access until verified and approved
                by the firm administrator.
              </li>
              <li>
                <strong>Active (active):</strong> Approved accounts may encode, review, and export
                only the taxpayer directory explicitly assigned to them. Firm administrators and
                assigned staff maintain role-isolated access to their authorized client spaces.
              </li>
              <li>
                <strong>Rejected (rejected):</strong> Applications that fail verification or
                contain incomplete/inaccurate taxpayer information remain blocked and display the
                reviewer&apos;s stated reason.
              </li>
              <li>
                <strong>Revoked (revoked):</strong> Administrators may suspend or revoke access
                at any time for security, non-engagement, or policy violations. Revocation takes
                effect immediately across active sessions.
              </li>
            </ul>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              3. Taxpayer Responsibilities &amp; Source Documents
            </h2>
            <p>
              You are solely responsible for the accuracy, completeness, and authenticity of all
              official receipts, sales invoices, TINs, RDO codes, and withholding certificates
              encoded into your ledger. Keep original physical or electronic source documents for
              the statutory retention period prescribed by the Bureau of Internal Revenue.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              4. Acceptable Use &amp; Account Security
            </h2>
            <p>
              Do not share login credentials, attempt to access another taxpayer&apos;s directory,
              upload malicious spreadsheets, or circumvent validation and audit controls. Notify
              your firm administrator immediately if you suspect unauthorized account access.
            </p>
          </section>

          <div className="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-xs text-slate-700">
            <ShieldCheck className="h-4 w-4 text-[#0B4DA2] shrink-0 mt-0.5" />
            <div>
              By creating or using an account, you acknowledge Terms version{' '}
              <strong>{TERMS_VERSION}</strong> and our{' '}
              <Link to="/privacy" className="font-semibold text-[#0B4DA2] hover:underline">
                Privacy Policy (RA 10173)
              </Link>
              .
            </div>
          </div>
        </article>
      </main>

      <LegalFooter />
    </div>
  );
};

export default TermsPage;
