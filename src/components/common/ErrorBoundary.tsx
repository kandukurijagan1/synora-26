import React from 'react';
import { AlertTriangle, RefreshCw, Mail } from 'lucide-react';
import { openContactAdminModal } from './ContactAdminModal';
import { notifyAdminEventOnce } from '../../services/platformService';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  where: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode; fallbackTitle?: string },
  ErrorBoundaryState
> {
  public state: ErrorBoundaryState = { hasError: false, message: '', where: '' };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
      where: '',
    };
  }

  public componentDidCatch(error: Error, info?: React.ErrorInfo): void {
    console.error('UI ErrorBoundary caught error:', error, info?.componentStack);
    const firstFrame = String(info?.componentStack || '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('at ')) || '';
    if (firstFrame) {
      this.setState({ where: firstFrame.slice(0, 90) });
    }
    const msg = String(error?.message || 'Unexpected rendering error').slice(0, 500);
    notifyAdminEventOnce(`err:${msg.slice(0, 60)}`, {
      eventType: 'critical_error',
      title: `UI Crash: ${this.props.fallbackTitle || 'Portal Module'}`,
      summary: `Error: ${msg}\n${firstFrame}\nURL: ${typeof window !== 'undefined' ? window.location.href : 'N/A'}`,
    });
  }

  private handleReload = (): void => {
    this.setState({ hasError: false, message: '', where: '' });
    window.location.reload();
  };

  public render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-[60vh] flex items-center justify-center px-6 py-16">
        <div className="max-w-md w-full rounded-2xl border border-rose-500/30 bg-slate-900/90 p-6 text-center shadow-2xl">
          <AlertTriangle className="w-10 h-10 text-rose-400 mx-auto mb-3" />
          <h2 className="text-lg font-bold text-white mb-2">
            {this.props.fallbackTitle || 'Something went wrong'}
          </h2>
          <p className="text-sm text-slate-300 mb-2 break-words">
            {this.state.message}
          </p>
          {this.state.where && (
            <p className="text-[11px] font-mono text-slate-500 mb-4 break-words">
              {this.state.where}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-500 text-slate-950 font-semibold text-sm hover:bg-cyan-400 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Reload View
            </button>
            <button
              type="button"
              onClick={() =>
                openContactAdminModal({
                  category: 'technical',
                  urgency: 'high',
                  subject: `UI Error: ${this.props.fallbackTitle || 'Portal Module'}`,
                  message: `Error encountered: ${this.state.message}`,
                  pageContext: 'error-boundary',
                })
              }
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-semibold text-sm transition-colors cursor-pointer"
            >
              <Mail className="w-4 h-4 text-cyan-300" />
              Report Issue to Admin
            </button>
          </div>
        </div>
      </div>
    );
  }
}
