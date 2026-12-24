import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  variant?: 'page' | 'inline';
  label?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

function sanitizeBoundaryError(error: Error): string {
  const raw = error?.message || '';
  if (!raw) return 'An unexpected error occurred. Please try again.';
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string };
    if (parsed && typeof parsed === 'object' && parsed.error) {
      return `Unable to complete ${parsed.operationType ?? 'request'}. Please retry or refresh.`;
    }
  } catch {
    // non-JSON error message
  }
  if (/stack|at\s+\w+\s*\(/i.test(raw) || raw.length > 220) {
    return 'An unexpected error occurred while displaying this view. Please try again.';
  }
  return raw;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: sanitizeBoundaryError(error) };
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.variant === 'inline') {
        return (
          <div className="rounded-2xl border border-rose-200 bg-rose-50/90 p-5 text-center space-y-2.5">
            <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-rose-100 text-rose-600">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <h2 className="font-display text-sm font-bold text-slate-900">
              {this.props.label ? `${this.props.label} encountered an issue` : 'This section encountered an issue'}
            </h2>
            <p className="text-xs text-slate-600 break-words">{this.state.message}</p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Try Again</span>
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex h-8 items-center rounded-lg bg-[#18181B] px-3 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                Reload
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border-2 border-white bg-white/95 p-6 shadow-xl text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h1 className="mt-4 font-display text-lg font-bold text-slate-900">
              Something went wrong
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-slate-600 break-words">
              {this.state.message}
            </p>
            <div className="mt-5 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <span>Try Again</span>
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181B] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Reload Application</span>
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
