import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Lock } from 'lucide-react';
import { LegalFooter } from '@/components/LegalFooter';

export const PrivacyPage: React.FC = () => {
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
            RA 10173 Notice
          </span>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6">
        <article className="rounded-2xl border border-white/90 bg-white/90 p-6 sm:p-8 shadow-sm space-y-6">
          <div className="flex items-start gap-3 border-b border-slate-200 pb-5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0B4DA2] text-white">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-bold text-slate-900">
                Data Privacy Policy
              </h1>
              <p className="mt-1 text-xs text-slate-500">
                In compliance with Republic Act No. 10173 (Philippine Data Privacy Act of 2012)
              </p>
            </div>
          </div>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              1. Personal &amp; Taxpayer Information Collected
            </h2>
            <p>
              To provide tax ledger management, we collect only information necessary for BIR
              compliance and account verification: company/taxpayer name, trade name, TIN, RDO
              code, tax classification (VAT/Non-VAT), contact details, login email/username,
              transaction entries, counterparty TIN directory records, and uploaded workbook
              backups.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              2. Security Safeguards &amp; Encryption
            </h2>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong>Password Protection:</strong> Account passwords are never stored in
                plaintext; they are hashed using PBKDF2-SHA256 with per-account random salts.
              </li>
              <li>
                <strong>Key Wrapping:</strong> Workspace access keys are encrypted using
                AES-256-GCM before storage in cloud records, paired with single-use commit-reveal
                update verification.
              </li>
              <li>
                <strong>Tenant Isolation:</strong> Each client directory is strictly separated by
                role and directory assignment so unauthorized users cannot enumerate or read
                another taxpayer&apos;s books.
              </li>
              <li>
                <strong>Spreadsheet Safety:</strong> CSV/XLSX imports and exports neutralize
                formula injection and validate file structure using bounded XML parsing.
              </li>
            </ul>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              3. Retention &amp; Disposal Policy
            </h2>
            <p>
              Active taxpayer ledgers and exported workbook vaults are retained for as long as the
              client engagement remains active and up to ten (10) years thereafter to align with
              BIR recordkeeping rules (RR No. 17-2013 / NIRC), unless earlier lawful deletion is
              requested and no legal hold applies. Rejected registration requests may be purged
              periodically by the firm administrator.
            </p>
          </section>

          <section className="space-y-2 text-sm leading-relaxed text-slate-700">
            <h2 className="font-display text-base font-bold text-slate-900">
              4. Your Rights Under RA 10173
            </h2>
            <p>
              As a data subject, you have the right to be informed, access, rectify, object to
              processing, request erasure/blocking where lawful, and seek data portability or
              lodge a complaint with the National Privacy Commission (NPC).
            </p>
          </section>

          <section className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
            <h2 className="font-display text-sm font-bold text-slate-900">
              5. Data Protection Officer (DPO) Contact
            </h2>
            <p>
              <strong>Office:</strong> Noverben P. Bachiller, CPA — Tax &amp; Accounting Services
            </p>
            <p>
              <strong>Email:</strong> [Replace with official DPO email, e.g., dpo@yourfirm.ph]
            </p>
            <p>
              <strong>Address:</strong> [Replace with registered office address, Philippines]
            </p>
          </section>
        </article>
      </main>

      <LegalFooter />
    </div>
  );
};

export default PrivacyPage;
