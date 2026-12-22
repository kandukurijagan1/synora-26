import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { ActiveSessionsSnapshot, ActiveUserSession } from '../../types';
import {
  fetchActiveSessions,
  signInWithSupabaseGoogleOAuth,
} from '../../services/platformService';

interface LivePresencePanelProps {
  onSnapshot?: (snapshot: ActiveSessionsSnapshot) => void;
  refreshSignal?: number;
}

const VIEW_LABELS: Record<string, string> = {
  home: 'Home Page',
  register: 'Registration',
  team: 'Team Portal',
  pass: 'Digital Pass',
  organizer: 'Organizer Desk',
  stage: 'Stage Board',
};

export function formatRegistrationStepLabel(step?: number | null): string {
  switch (step) {
    case 1:
      return 'Step 1 · Team & College';
    case 2:
      return 'Step 2 · Leader Info';
    case 3:
      return 'Step 3 · Co-Delegates';
    case 4:
      return 'Step 4 · Payment / ID Upload';
    case 5:
      return 'Step 5 · Final Review & Submit';
    default:
      return 'Registration Flow';
  }
}

export function formatSecondsAgo(sec: number): string {
  if (sec < 15) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

export const LivePresencePanel: React.FC<LivePresencePanelProps> = ({
  onSnapshot,
  refreshSignal = 0,
}) => {
  const [windowSeconds, setWindowSeconds] = useState<number>(300);
  const [loading, setLoading] = useState<boolean>(false);
  const [snapshot, setSnapshot] = useState<ActiveSessionsSnapshot>({
    ok: true,
    windowSeconds: 300,
    summary: {
      totalActive: 0,
      inRegistration: 0,
      onPaymentStep: 0,
      unregisteredActive: 0,
      alreadyRegistered: 0,
    },
    sessions: [],
  });

  const loadSessions = async (win = windowSeconds) => {
    setLoading(true);
    const res = await fetchActiveSessions(win);
    setSnapshot(res);
    setLoading(false);
    onSnapshot?.(res);
  };

  useEffect(() => {
    void loadSessions(windowSeconds);
    const timer = setInterval(() => {
      if (!document.hidden) void loadSessions(windowSeconds);
    }, 20000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowSeconds, refreshSignal]);

  const paymentUsers = snapshot.sessions.filter(
    (s) => !s.isRegistered && s.currentView === 'register' && (s.registrationStep || 0) >= 4
  );

  const renderStatusBadge = (s: ActiveUserSession) => {
    if (s.isRegistered) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" />
          Registered {s.teamId ? `· ${s.teamId}` : ''}
        </span>
      );
    }
    if (s.currentView === 'register' && (s.registrationStep || 0) >= 4) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-200 border border-rose-500/40 animate-pulse">
          <CreditCard className="w-3 h-3" />
          In Payment / Submit
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-200 border border-amber-500/30">
        Not Registered Yet
      </span>
    );
  };

  return (
    <div className="bg-slate-900/60 border border-emerald-500/30 rounded-xl p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-300">
            <Activity className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-sm font-semibold text-white flex flex-wrap items-center gap-2">
              Live Logged-In Users Monitor
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Live · Updates every 20s
              </span>
            </h4>
            <p className="text-xs text-slate-400 mt-0.5">
              Check who is signed in with Google and which registration step they are on before closing registration (avoids cutting off users mid-payment).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={windowSeconds}
            onChange={(e) => setWindowSeconds(Number(e.target.value))}
            className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200"
            aria-label="Activity time window"
          >
            <option value={120}>Last 2 mins</option>
            <option value={180}>Last 3 mins</option>
            <option value={300}>Last 5 mins</option>
            <option value={900}>Last 15 mins</option>
          </select>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSessions(windowSeconds)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {!snapshot.ok ? (
        snapshot.message?.startsWith('NEEDS_GOOGLE_AUTH:') ? (
          <div className="p-3.5 rounded-lg bg-cyan-950/35 border border-cyan-500/35 text-xs text-cyan-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 text-cyan-300 mt-0.5" />
              <span>{snapshot.message.replace('NEEDS_GOOGLE_AUTH:', '').trim()}</span>
            </div>
            <button
              type="button"
              onClick={() => void signInWithSupabaseGoogleOAuth()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-900 font-semibold text-xs shrink-0 cursor-pointer"
            >
              Sign In with Google
            </button>
          </div>
        ) : (
          <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
            <span>{snapshot.message || 'Unable to load active sessions.'}</span>
          </div>
        )
      ) : (
        <>
          {paymentUsers.length > 0 && (
            <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-100 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-300 mt-0.5" />
              <span>
                <strong>Wait before closing!</strong> {paymentUsers.length}{' '}
                {paymentUsers.length === 1 ? 'user is' : 'users are'} currently on the{' '}
                <strong>Payment / Final Submit</strong> step and haven&apos;t finished registering yet.
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">Online Now</div>
              <div className="text-xl font-bold text-white mt-0.5">{snapshot.summary.totalActive}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 border border-amber-500/25 p-3">
              <div className="text-[10px] text-amber-300 uppercase font-semibold">In Registration</div>
              <div className="text-xl font-bold text-amber-200 mt-0.5">{snapshot.summary.inRegistration}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 border border-rose-500/30 p-3">
              <div className="text-[10px] text-rose-300 uppercase font-semibold">On Payment / Submit</div>
              <div className="text-xl font-bold text-rose-200 mt-0.5">{snapshot.summary.onPaymentStep}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 border border-emerald-500/25 p-3">
              <div className="text-[10px] text-emerald-300 uppercase font-semibold">Already Registered</div>
              <div className="text-xl font-bold text-emerald-200 mt-0.5">{snapshot.summary.alreadyRegistered}</div>
            </div>
          </div>

          {snapshot.sessions.length === 0 ? (
            <div className="rounded-lg bg-slate-950/50 border border-slate-800 p-5 text-center text-xs text-slate-400 flex flex-col items-center gap-1.5">
              <Users className="w-5 h-5 text-slate-500" />
              <span>No signed-in Google users active in the selected time window.</span>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/50">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-900/90 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                  <tr>
                    <th className="py-2 px-3">User / Google Email</th>
                    <th className="py-2 px-3">Current Screen</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3 text-right">Last Active</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {snapshot.sessions.map((s) => (
                    <tr
                      key={s.userId}
                      className={
                        !s.isRegistered && s.currentView === 'register' && (s.registrationStep || 0) >= 4
                          ? 'bg-rose-950/20'
                          : ''
                      }
                    >
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-white">{s.fullName || 'Google User'}</div>
                        <div className="text-[11px] font-mono text-slate-400">{s.email}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="text-slate-200 font-medium">
                          {VIEW_LABELS[s.currentView] || s.currentView}
                        </div>
                        {s.currentView === 'register' && s.registrationStep ? (
                          <div
                            className={`text-[11px] mt-0.5 ${
                              !s.isRegistered && s.registrationStep >= 4
                                ? 'text-rose-300 font-semibold'
                                : 'text-cyan-300'
                            }`}
                          >
                            {formatRegistrationStepLabel(s.registrationStep)}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3">
                        <div>{renderStatusBadge(s)}</div>
                        {s.isRegistered && (s.teamName || s.collegeType || s.totalFee != null) && (
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {s.teamName ? <span className="text-slate-300">{s.teamName}</span> : null}
                            {s.collegeType ? ` · ${s.collegeType === 'internal' ? 'SIMATS' : 'External'}` : ''}
                            {s.totalFee != null ? ` · ₹${s.totalFee}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        <div className="text-slate-200">{formatSecondsAgo(s.secondsAgo)}</div>
                        <div className="text-[10px] text-slate-500">
                          {s.lastSeenAt
                            ? new Date(s.lastSeenAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })
                            : ''}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
};
