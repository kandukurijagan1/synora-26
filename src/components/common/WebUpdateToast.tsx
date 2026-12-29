import React, { useEffect, useState } from 'react';
import { RefreshCw, Sparkles, X } from 'lucide-react';

interface WebUpdateToastProps {
  appMode: boolean;
}

/**
 * Surfaces live website updates inside TWA / PWA / browser via Service Worker
 * `synora-web-update-available` events so users always run the latest deployed
 * code without downloading a new Android APK.
 */
export const WebUpdateToast: React.FC<WebUpdateToastProps> = ({ appMode }) => {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onUpdate = (e: Event) => {
      const detail = (e as CustomEvent<{ registration?: ServiceWorkerRegistration | null }>).detail;
      setRegistration(detail?.registration || null);
      setVisible(true);
    };
    window.addEventListener('synora-web-update-available', onUpdate);
    return () => window.removeEventListener('synora-web-update-available', onUpdate);
  }, []);

  if (!visible) return null;

  const handleApply = () => {
    if (registration?.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
    window.location.reload();
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed ${
        appMode ? 'bottom-[calc(4.75rem+env(safe-area-inset-bottom))]' : 'bottom-4'
      } left-1/2 -translate-x-1/2 z-[115] w-[calc(100%-1.5rem)] max-w-md rounded-2xl bg-slate-900/95 backdrop-blur-xl border border-cyan-400/45 shadow-2xl px-4 py-3 flex items-center justify-between gap-3 text-white`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <Sparkles className="w-4 h-4 text-cyan-300 shrink-0" />
        <span className="text-xs font-medium text-slate-100 leading-snug">
          A new CRISPR &apos;26 update is ready.
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={handleApply}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          Refresh
        </button>
        <button
          type="button"
          onClick={() => setVisible(false)}
          aria-label="Dismiss update notification"
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
