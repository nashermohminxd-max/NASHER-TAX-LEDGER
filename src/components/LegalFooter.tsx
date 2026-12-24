import React from 'react';
import { Link } from 'react-router-dom';

interface LegalFooterProps {
  compact?: boolean;
}

export const LegalFooter: React.FC<LegalFooterProps> = ({ compact = false }) => (
  <footer
    className={`w-full text-center text-[11px] text-slate-500 ${
      compact ? 'mt-4 pt-3 border-t border-slate-200/70' : 'border-t border-slate-200/70 bg-white/60 py-4 px-4'
    }`}
  >
    <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-3 gap-y-1">
      <span>&copy; {new Date().getFullYear()} NPB Tax &amp; Accounting Services</span>
      <span aria-hidden="true">·</span>
      <Link to="/terms" className="font-medium text-[#0B4DA2] hover:underline">
        Terms &amp; Conditions
      </Link>
      <span aria-hidden="true">·</span>
      <Link to="/privacy" className="font-medium text-[#0B4DA2] hover:underline">
        Privacy Policy (RA 10173)
      </Link>
    </div>
  </footer>
);
