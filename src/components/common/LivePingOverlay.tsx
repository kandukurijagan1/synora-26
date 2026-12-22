import React from 'react';
import { BellRing, AlertTriangle, Info, X } from 'lucide-react';
import { UserPing } from '../../types';
import { dismissUserPing } from '../../services/platformService';

interface LivePingOverlayProps {
  pings: UserPing[];
  onDismiss: (id: string) => void;
}

export const LivePingOverlay: React.FC<LivePingOverlayProps> = ({
  pings,
  onDismiss,
}) => {
  if (!pings || pings.length === 0) return null;

  const handleDismiss = (id: string) => {
    onDismiss(id);
    void dismissUserPing(id);
  };

  return (
    <div
      className="fixed bottom-[max(4.75rem,calc(env(safe-area-inset-bottom)+4rem))] left-3 right-3 sm:left-auto sm:right-5 sm:bottom-5 z-[120] flex flex-col gap-2.5 sm:max-w-sm pointer-events-none"
      role="status"
      aria-live="polite"
    >
      {pings.map((ping) => {
        const isUrgent = ping.level === 'urgent';
        const isWarning = ping.level === 'warning';
        const Icon = isUrgent ? AlertTriangle : isWarning ? BellRing : Info;
        const styleClasses = isUrgent
          ? 'bg-rose-950/95 border-rose-400/70 text-rose-50 shadow-[0_12px_40px_rgba(244,63,94,0.4)]'
          : isWarning
            ? 'bg-amber-950/95 border-amber-400/70 text-amber-50 shadow-[0_12px_40px_rgba(245,158,11,0.35)]'
            : 'bg-slate-900/95 border-cyan-400/60 text-cyan-50 shadow-[0_12px_40px_rgba(6,182,212,0.3)]';

        return (
          <div
            key={ping.id}
            className={`pointer-events-auto rounded-2xl border backdrop-blur-xl p-4 flex items-start gap-3 animate-in fade-in slide-in-from-bottom-4 duration-300 ${styleClasses}`}
          >
            <div className="p-2 rounded-xl bg-white/10 shrink-0 mt-0.5">
              <Icon className="w-4 h-4" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-extrabold uppercase tracking-wider truncate">
                  {ping.title}
                </div>
                <button
                  type="button"
                  onClick={() => handleDismiss(ping.id)}
                  className="p-1 rounded-lg hover:bg-white/15 text-white/75 hover:text-white cursor-pointer shrink-0"
                  aria-label="Dismiss alert"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-xs mt-1 leading-relaxed text-white/95 break-words">
                {ping.message}
              </p>
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono text-white/60">
                  {ping.targetEmail || ping.targetAudience === 'email'
                    ? 'Direct Organizer Message'
                    : ping.targetAudience === 'unregistered'
                      ? 'To Unregistered Participants'
                      : ping.targetAudience === 'payment_step'
                        ? 'Payment Step Support'
                        : 'Live Event Broadcast'}
                </span>
                <button
                  type="button"
                  onClick={() => handleDismiss(ping.id)}
                  className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-[11px] font-semibold text-white cursor-pointer"
                >
                  Got it
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
