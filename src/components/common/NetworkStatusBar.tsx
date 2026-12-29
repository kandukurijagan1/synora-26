import React, { useEffect, useState } from 'react';
import { WifiOff, RefreshCw, Ticket, CheckCircle2 } from 'lucide-react';

interface NetworkStatusBarProps {
  onOpenPass: () => void;
  appMode: boolean;
}

/**
 * Monitors live network connectivity across web, PWA, and TWA.
 * Shows a branded offline screen with Retry when disconnected (allowing users
 * to still view cached Digital Passes), plus a brief reconnected pill.
 */
export const NetworkStatusBar: React.FC<NetworkStatusBarProps> = ({ onOpenPass, appMode }) => {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [retrying, setRetrying] = useState(false);
  const [dismissedOffline, setDismissedOffline] = useState(false);
  const [justReconnected, setJustReconnected] = useState(false);

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      setDismissedOffline(false);
      setJustReconnected(true);
      window.setTimeout(() => setJustReconnected(false), 3000);
    };
    const handleOffline = () => {
      setOnline(false);
      setDismissedOffline(false);
      setJustReconnected(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      const res = await fetch(`./manifest.webmanifest?ping=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        setOnline(true);
        setDismissedOffline(false);
        window.location.reload();
        return;
      }
    } catch {
      // Still offline
    } finally {
      setRetrying(false);
    }
    setOnline(typeof navigator !== 'undefined' ? navigator.onLine : false);
  };

  if (justReconnected) {
    return (
      <div
        role="status"
        className={`fixed ${appMode ? 'top-[calc(3.75rem+env(safe-area-inset-top))]' : 'top-20'} left-1/2 -translate-x-1/2 z-[110] px-4 py-2 rounded-full bg-emerald-950/95 border border-emerald-400/50 text-emerald-200 text-xs font-semibold shadow-2xl flex items-center gap-2`}
      >
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
        <span>Back online</span>
      </div>
    );
  }

  if (online) return null;

  if (dismissedOffline) {
    return (
      <div
        role="status"
        className={`fixed ${appMode ? 'top-[calc(3.6rem+env(safe-area-inset-top))]' : 'top-16'} left-0 right-0 z-[105] bg-amber-950/95 border-b border-amber-500/40 px-4 py-2 text-xs text-amber-100 flex items-center justify-between gap-2`}
      >
        <span className="flex items-center gap-1.5 font-medium">
          <WifiOff className="w-3.5 h-3.5 text-amber-300 shrink-0" />
          Offline — showing cached data
        </span>
        <button
          type="button"
          onClick={() => void handleRetry()}
          className="px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold text-[11px] cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="fixed inset-0 z-[150] bg-[#090514]/98 backdrop-blur-xl flex flex-col items-center justify-center p-6 text-center text-white"
    >
      <div className="w-20 h-20 rounded-2xl bg-amber-500/10 border border-amber-400/35 flex items-center justify-center mb-5 shadow-[0_0_40px_rgba(245,158,11,0.18)]">
        <WifiOff className="w-9 h-9 text-amber-300" />
      </div>
      <h2 className="font-display font-bold text-2xl text-white">No Internet Connection</h2>
      <p className="text-sm text-slate-400 mt-2 max-w-sm leading-relaxed">
        CRISPR &apos;26 needs a connection for live registration, Team Portal, and Problem Statement selection. Check Wi-Fi or mobile data and retry.
      </p>
      <div className="mt-6 flex flex-col gap-2.5 w-full max-w-xs">
        <button
          type="button"
          disabled={retrying}
          onClick={() => void handleRetry()}
          className="w-full min-h-[46px] rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
          <span>{retrying ? 'Checking Connection...' : 'Retry Connection'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setDismissedOffline(true);
            onOpenPass();
          }}
          className="w-full min-h-[44px] rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-orange-200 font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer"
        >
          <Ticket className="w-4 h-4 text-orange-300" />
          <span>Open Cached Digital Pass</span>
        </button>
      </div>
    </div>
  );
};
