import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock,
  Eye,
  Monitor,
  Phone,
  Send,
  Smartphone,
  X,
} from 'lucide-react';
import { ActiveUserSession, TeamTicket } from '../../types';
import {
  formatDwellTime,
  formatStageLabel,
  getContextualGuidance,
} from '../../utils/liveStage';

interface LiveStageInspectorModalProps {
  session: ActiveUserSession;
  matchedTeam?: TeamTicket;
  nowMs: number;
  onClose: () => void;
  onSendGuidance: (email: string, label: string, title: string, message: string, level: 'info' | 'warning' | 'urgent') => void;
}

const REG_STEPS = [
  { key: 'auth', label: 'Google Sign-In' },
  { key: 'step1', label: '1. Team & College' },
  { key: 'step2', label: '2. Leader Info' },
  { key: 'step3', label: '3. Co-Delegates' },
  { key: 'step4', label: '4. Payment / ID' },
  { key: 'step5', label: '5. Final Submit' },
  { key: 'done', label: 'Registered ✓' },
];

export const LiveStageInspectorModal: React.FC<LiveStageInspectorModalProps> = ({
  session,
  matchedTeam,
  nowMs,
  onClose,
  onSendGuidance,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const sec = (session.activeSection || '').toLowerCase();
  const meta = session.stageMeta || {};
  const stageSecondsLive = session.stageEnteredAt
    ? Math.max(0, Math.floor((nowMs - new Date(session.stageEnteredAt).getTime()) / 1000))
    : Number(session.stageSeconds || 0);
  const lastSeenSecondsLive = session.lastSeenAt
    ? Math.max(0, Math.floor((nowMs - new Date(session.lastSeenAt).getTime()) / 1000))
    : Number(session.secondsAgo || 0);

  const enrichedSession: ActiveUserSession = {
    ...session,
    stageSeconds: stageSecondsLive,
    secondsAgo: lastSeenSecondsLive,
  };

  const guidance = getContextualGuidance(enrichedSession);

  let activeStepIndex = -1;
  if (session.isRegistered || sec === 'register-success' || sec === 'register-locked') {
    activeStepIndex = 6;
  } else if (session.currentView === 'register' && session.registrationStep) {
    activeStepIndex = session.registrationStep;
  } else if (sec === 'register-auth') {
    activeStepIndex = 0;
  }

  const isInternal = meta.collegeType === 'internal';
  const checklist: Array<{ label: string; ok: boolean; warn?: boolean; detail?: string }> = [
    { label: 'Verified Google Account', ok: true },
    { label: 'Team Name entered', ok: Boolean(meta.hasTeamName || session.isRegistered) },
    { label: 'College name entered', ok: Boolean(meta.hasCollege || session.isRegistered) },
    { label: 'Leader mobile entered', ok: Boolean(meta.hasLeaderPhone || session.isRegistered) },
    { label: 'Member 2 details entered', ok: Boolean(meta.hasMember1 || session.isRegistered) },
    isInternal
      ? { label: 'SIMATS ID Card uploaded', ok: Boolean(meta.hasIdCard || session.isRegistered) }
      : {
          label: meta.utrDuplicate ? 'Duplicate UTR blocked!' : 'UPI UTR entered',
          ok: Boolean((meta.hasTxnId && !meta.utrDuplicate) || session.isRegistered),
          warn: Boolean(meta.utrDuplicate),
        },
    ...(isInternal
      ? []
      : [{ label: 'Payment screenshot attached', ok: Boolean(meta.hasScreenshot || session.isRegistered) }]),
    { label: 'Terms accepted', ok: Boolean(meta.termsAccepted || session.isRegistered) },
  ];

  const isMobile = meta.device === 'Mobile';
  const phone = matchedTeam?.leaderPhone;

  return createPortal(
    <div
      className="fixed inset-0 z-[115] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-w-xl w-full max-h-[88vh] overflow-y-auto rounded-2xl bg-slate-900 border border-cyan-500/40 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 bg-slate-950/80 border-b border-slate-800 sticky top-0 z-10">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-cyan-300 text-xs font-semibold">
              <Eye className="w-4 h-4 shrink-0" />
              <span>Live Page &amp; Stage Inspector</span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Live
              </span>
            </div>
            <h3 className="text-base font-bold text-white mt-1 truncate">
              {session.fullName || 'Google User'}
            </h3>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400 font-mono">
              <span className="truncate">{session.email}</span>
              {phone && (
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <Phone className="w-3 h-3" /> {phone}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer shrink-0"
            aria-label="Close inspector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 text-xs">
          {/* Current Stage Banner */}
          <div className="rounded-xl bg-slate-950/80 border border-slate-700/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Currently Serving Stage
              </div>
              <div className="text-sm font-bold text-white mt-0.5">
                {formatStageLabel(enrichedSession)}
              </div>
              <div className="flex flex-wrap items-center gap-2.5 mt-1.5 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-cyan-400" />
                  On stage: <strong className="text-slate-200 font-mono">{formatDwellTime(stageSecondsLive)}</strong>
                </span>
                <span className="inline-flex items-center gap-1">
                  {isMobile ? (
                    <Smartphone className="w-3.5 h-3.5 text-amber-300" />
                  ) : (
                    <Monitor className="w-3.5 h-3.5 text-slate-300" />
                  )}
                  {meta.device || 'Browser'}
                </span>
                <span className="font-mono text-slate-500">
                  Seen {formatDwellTime(lastSeenSecondsLive)} ago
                </span>
              </div>
            </div>

            {meta.collegeType && (
              <div className="flex flex-col items-start sm:items-end gap-1 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-purple-500/15 text-purple-200 border border-purple-500/35 uppercase">
                  {meta.collegeType === 'internal' ? 'SIMATS (Free)' : 'External (Paid)'}
                </span>
                {meta.memberCount ? (
                  <span className="text-[10px] text-slate-400 font-mono">
                    {meta.memberCount} delegate{meta.memberCount === 1 ? '' : 's'}
                    {meta.category ? ` · ${meta.category}` : ''}
                  </span>
                ) : null}
              </div>
            )}
          </div>

          {/* Visual Journey / Registration Stepper */}
          <div className="space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
              Visual Registration Journey
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {REG_STEPS.map((st, idx) => {
                const isDone = activeStepIndex > idx;
                const isCurrent = activeStepIndex === idx;
                const isPayHot = isCurrent && (idx === 4 || idx === 5) && !session.isRegistered;
                return (
                  <div
                    key={st.key}
                    className={`rounded-lg px-2.5 py-2 border flex items-center gap-1.5 text-[11px] font-semibold ${
                      isPayHot
                        ? 'bg-rose-500/20 border-rose-400/60 text-rose-100 animate-pulse'
                        : isCurrent
                          ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-100'
                          : isDone
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            : 'bg-slate-950/50 border-slate-800 text-slate-500'
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                    ) : isCurrent ? (
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          isPayHot ? 'bg-rose-400' : 'bg-cyan-300'
                        } animate-pulse`}
                      />
                    ) : (
                      <Circle className="w-3.5 h-3.5 shrink-0 text-slate-600" />
                    )}
                    <span className="truncate">{st.label}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Progress Checklist (Boolean flags only — zero raw text/screenshots) */}
          {(activeStepIndex >= 1 || session.isRegistered) && (
            <div className="space-y-2">
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Form Readiness Checklist
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {checklist.map((item) => (
                  <div
                    key={item.label}
                    className={`px-3 py-2 rounded-lg border flex items-center gap-2 text-[11px] ${
                      item.warn
                        ? 'bg-rose-950/40 border-rose-500/45 text-rose-200 font-semibold'
                        : item.ok
                          ? 'bg-emerald-950/25 border-emerald-500/25 text-emerald-200'
                          : 'bg-slate-950/60 border-slate-800 text-slate-400'
                    }`}
                  >
                    {item.warn ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                    ) : item.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <Circle className="w-3.5 h-3.5 shrink-0 text-slate-600" />
                    )}
                    <span className="truncate">{item.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Smart Contextual Guidance Box + 1-Click Send */}
          <div
            className={`rounded-xl p-4 border space-y-3 ${
              guidance.urgency === 'urgent'
                ? 'bg-rose-950/35 border-rose-500/45 text-rose-100'
                : guidance.urgency === 'warning'
                  ? 'bg-amber-950/35 border-amber-500/40 text-amber-100'
                  : 'bg-cyan-950/30 border-cyan-500/35 text-cyan-100'
            }`}
          >
            <div>
              <div className="text-xs font-bold flex items-center gap-1.5">
                {guidance.urgency === 'urgent' && <AlertTriangle className="w-4 h-4 text-rose-300" />}
                <span>Guidance Suggestion: {guidance.title}</span>
              </div>
              <p className="text-[11px] opacity-90 mt-1 leading-relaxed">{guidance.tip}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onSendGuidance(
                  session.email,
                  session.fullName || session.email,
                  guidance.title,
                  guidance.suggestedMessage,
                  guidance.urgency
                );
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-900 font-bold text-xs cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              Send Guidance Message to {session.fullName || 'User'}
            </button>
          </div>

          <p className="text-[10px] text-slate-500 text-center">
            Privacy-safe telemetry: displays active page, step, dwell time, and completion checkmarks only — never keystrokes, raw form text, or screenshots.
          </p>
        </div>
      </div>
    </div>,
    document.body
  );
};
