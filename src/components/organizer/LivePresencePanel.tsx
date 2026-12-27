import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  BellRing,
  CheckCircle2,
  CreditCard,
  Eye,
  Phone,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldCheck,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { ActiveSessionsSnapshot, ActiveUserSession, TeamTicket } from '../../types';
import {
  fetchActiveSessions,
  sendUserPing,
  signInWithSupabaseGoogleOAuth,
} from '../../services/platformService';
import { isPrimaryAdmin } from '../../services/supabaseApi';
import { formatDwellTime, formatStageLabel } from '../../utils/liveStage';
import { LiveStageInspectorModal } from './LiveStageInspectorModal';
import { trafficController } from '../../utils/trafficController';

interface LivePresencePanelProps {
  teams?: TeamTicket[];
  staffEmails?: string[];
  onSnapshot?: (snapshot: ActiveSessionsSnapshot) => void;
  refreshSignal?: number;
}

type PresenceFilter = 'all' | 'payment' | 'unregistered' | 'registered' | 'staff';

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
  const s = Math.max(0, Math.floor(sec));
  if (s < 15) return 'just now';
  if (s < 60) return `${s}s ago`;
  const mins = Math.floor(s / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

export function isStaffSession(
  s: ActiveUserSession,
  staffSet: Set<string>
): boolean {
  const email = (s.email || '').trim().toLowerCase();
  return (
    s.currentView === 'organizer' ||
    isPrimaryAdmin(email) ||
    staffSet.has(email)
  );
}

export const LivePresencePanel: React.FC<LivePresencePanelProps> = ({
  teams = [],
  staffEmails = [],
  onSnapshot,
  refreshSignal = 0,
}) => {
  const [windowSeconds, setWindowSeconds] = useState<number>(300);
  const [loading, setLoading] = useState<boolean>(false);
  const [filter, setFilter] = useState<PresenceFilter>('all');
  const [search, setSearch] = useState<string>('');
  const [pageSize, setPageSize] = useState<50 | 100 | 0>(50);
  const [page, setPage] = useState<number>(1);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [pingTarget, setPingTarget] = useState<{
    email: string | null;
    audience: 'all' | 'unregistered' | 'payment_step' | 'email';
    label: string;
    isPayment?: boolean;
  } | null>(null);
  const [pingTitle, setPingTitle] = useState('Notice from Organizers');
  const [pingMsg, setPingMsg] = useState('');
  const [pingLevel, setPingLevel] = useState<'info' | 'warning' | 'urgent'>('warning');
  const [pingTtl, setPingTtl] = useState(15);
  const [pingSending, setPingSending] = useState(false);
  const [pingFeedback, setPingFeedback] = useState<string | null>(null);
  const [inspectedUserId, setInspectedUserId] = useState<string | null>(null);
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

  const staffSet = useMemo(() => {
    const set = new Set<string>();
    staffEmails.forEach((e) => {
      if (e) set.add(e.trim().toLowerCase());
    });
    return set;
  }, [staffEmails]);

  const teamById = useMemo(() => {
    const map = new Map<string, TeamTicket>();
    teams.forEach((t) => {
      if (t.teamId) map.set(t.teamId.toUpperCase(), t);
    });
    return map;
  }, [teams]);

  const teamByEmail = useMemo(() => {
    const map = new Map<string, TeamTicket>();
    teams.forEach((t) => {
      const em = (t.leaderEmail || '').trim().toLowerCase();
      if (em && !map.has(em)) map.set(em, t);
    });
    return map;
  }, [teams]);

  const loadSessions = async (win = windowSeconds) => {
    setLoading(true);
    const res = await fetchActiveSessions(win);
    setSnapshot(res);
    setLoading(false);
    setNowMs(Date.now());
    if (res.ok) setLastSyncedAt(new Date());
    onSnapshot?.(res);
  };

  useEffect(() => {
    let disposed = false;
    let pollTimer: number | undefined;
    const schedule = () => {
      if (disposed) return;
      const delayMs = Math.round(20_000 * trafficController.getPollingMultiplier());
      pollTimer = window.setTimeout(() => {
        if (disposed) return;
        if (!document.hidden) void loadSessions(windowSeconds);
        schedule();
      }, delayMs);
    };
    void loadSessions(windowSeconds);
    schedule();
    return () => {
      disposed = true;
      if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowSeconds, refreshSignal]);

  // Smooth local elapsed ticker every 5s (paused in hidden tabs to save CPU/battery)
  useEffect(() => {
    const tick = setInterval(() => {
      if (!document.hidden) setNowMs(Date.now());
    }, 5000);
    return () => clearInterval(tick);
  }, []);

  const enriched = useMemo(() => {
    return snapshot.sessions.map((s) => {
      const staff = isStaffSession(s, staffSet);
      const matchedTeam =
        (s.teamId ? teamById.get(s.teamId.toUpperCase()) : undefined) ||
        teamByEmail.get((s.email || '').trim().toLowerCase());
      const liveSecondsAgo = s.lastSeenAt
        ? Math.max(0, Math.floor((nowMs - new Date(s.lastSeenAt).getTime()) / 1000))
        : s.secondsAgo;
      const inPaymentRisk =
        !staff &&
        !s.isRegistered &&
        s.currentView === 'register' &&
        (s.registrationStep || 0) >= 4;
      const inRegEarly =
        !staff &&
        !s.isRegistered &&
        s.currentView === 'register' &&
        (s.registrationStep || 0) < 4;
      return {
        ...s,
        isStaff: staff,
        matchedTeam,
        liveSecondsAgo,
        inPaymentRisk,
        inRegEarly,
      };
    });
  }, [snapshot.sessions, staffSet, teamById, teamByEmail, nowMs]);

  const counts = useMemo(() => {
    const total = enriched.length;
    const paymentRisk = enriched.filter((x) => x.inPaymentRisk).length;
    const fillingForm = enriched.filter((x) => x.inRegEarly).length;
    const unregisteredParticipants = enriched.filter((x) => !x.isStaff && !x.isRegistered).length;
    const registeredParticipants = enriched.filter((x) => !x.isStaff && x.isRegistered).length;
    const staffCount = enriched.filter((x) => x.isStaff).length;
    return {
      total,
      paymentRisk,
      fillingForm,
      unregisteredParticipants,
      registeredParticipants,
      staffCount,
    };
  }, [enriched]);

  const openPingModal = (target: {
    email: string | null;
    audience: 'all' | 'unregistered' | 'payment_step' | 'email';
    label: string;
    isPayment?: boolean;
  }) => {
    setPingTarget(target);
    setPingFeedback(null);
    if (target.email && target.isPayment) {
      setPingTitle('Payment Support Notice');
      setPingMsg('We see you are on the Payment step — take 3–5 minutes to complete your transfer and upload the screenshot. Registration is held open briefly.');
      setPingLevel('warning');
      setPingTtl(15);
    } else if (!target.email && target.audience === 'unregistered') {
      setPingTitle('Complete Your Registration');
      setPingMsg('We noticed you have not completed registration yet. Registrations will close shortly — please finish filling out your details and payment upload.');
      setPingLevel('warning');
      setPingTtl(15);
    } else if (!target.email && target.audience === 'payment_step') {
      setPingTitle('Finish Payment Upload');
      setPingMsg('Please finish entering your UTR and uploading your payment screenshot now before registrations close.');
      setPingLevel('urgent');
      setPingTtl(10);
    } else if (!target.email) {
      setPingTitle('Registration Closing Soon');
      setPingMsg('Registrations will close in 5 minutes. If you are currently paying, please finish submitting your UTR & screenshot now.');
      setPingLevel('urgent');
      setPingTtl(10);
    } else {
      setPingTitle('Message from Organizers');
      setPingMsg('');
      setPingLevel('info');
      setPingTtl(15);
    }
  };

  const handleSendPingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pingTarget || !pingMsg.trim()) return;
    setPingSending(true);
    const res = await sendUserPing({
      targetEmail: pingTarget.audience === 'email' ? pingTarget.email : null,
      targetAudience: pingTarget.audience,
      title: pingTitle,
      message: pingMsg,
      level: pingLevel,
      ttlMinutes: pingTtl,
    });
    setPingSending(false);
    setPingFeedback(res.message);
    if (res.ok) {
      setTimeout(() => {
        setPingTarget(null);
      }, 900);
    }
  };

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enriched.filter((s) => {
      if (filter === 'payment' && !s.inPaymentRisk) return false;
      if (filter === 'unregistered' && (s.isStaff || s.isRegistered)) return false;
      if (filter === 'registered' && (s.isStaff || !s.isRegistered)) return false;
      if (filter === 'staff' && !s.isStaff) return false;
      if (!q) return true;
      return (
        (s.fullName || '').toLowerCase().includes(q) ||
        (s.email || '').toLowerCase().includes(q) ||
        (s.teamId || '').toLowerCase().includes(q) ||
        (s.teamName || s.matchedTeam?.teamName || '').toLowerCase().includes(q) ||
        (s.matchedTeam?.leaderPhone || '').toLowerCase().includes(q)
      );
    });
  }, [enriched, filter, search]);

  useEffect(() => {
    setPage(1);
  }, [filter, search, pageSize, windowSeconds]);

  const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = pageSize === 0 ? 0 : (safePage - 1) * pageSize;
  const visibleRows =
    pageSize === 0 ? filteredRows : filteredRows.slice(startIdx, startIdx + pageSize);

  const renderStatusBadge = (s: (typeof enriched)[number]) => {
    if (s.isStaff) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/15 text-cyan-200 border border-cyan-500/35">
          <Shield className="w-3 h-3" />
          Admin / Staff
        </span>
      );
    }
    if (s.inPaymentRisk) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-200 border border-rose-500/45 animate-pulse">
          <CreditCard className="w-3 h-3" />
          In Payment / Submit
        </span>
      );
    }
    if (s.inRegEarly) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-200 border border-amber-500/35">
          Filling Registration
        </span>
      );
    }
    if (s.isRegistered) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" />
          Registered {s.teamId ? `· ${s.teamId}` : ''}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-300 border border-slate-700">
        Browsing (Not Registered)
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
              See every Google-signed-in user active on the site, separated into participants vs staff, so you never close registration while someone is paying.
              {lastSyncedAt ? (
                <span className="text-slate-500 ml-1.5 font-mono">
                  (Synced {lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })})
                </span>
              ) : null}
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
            onClick={() =>
              openPingModal({
                email: null,
                audience: 'unregistered',
                label: 'All Unregistered Users',
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/40 text-xs font-semibold cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            Message Unregistered ({counts.unregisteredParticipants})
          </button>
          <button
            type="button"
            onClick={() =>
              openPingModal({
                email: null,
                audience: 'all',
                label: 'All Logged-In Users',
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 text-xs font-semibold cursor-pointer"
          >
            <BellRing className="w-3.5 h-3.5" />
            Broadcast All
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSessions(windowSeconds)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold disabled:opacity-50 cursor-pointer"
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
          {counts.paymentRisk > 0 && (
            <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-100 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-300 mt-0.5" />
              <span>
                <strong>Wait before closing!</strong> {counts.paymentRisk}{' '}
                {counts.paymentRisk === 1 ? 'participant is' : 'participants are'} currently on the{' '}
                <strong>Payment / Final Submit</strong> step and haven&apos;t finished registering yet.
              </span>
            </div>
          )}

          {/* Accurate Summary Cards (Participants separated from Staff) */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
            <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">Online Now</div>
              <div className="text-xl font-bold text-white mt-0.5">{counts.total}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 border border-rose-500/35 p-3">
              <div className="text-[10px] text-rose-300 uppercase font-semibold">Payment / Submit</div>
              <div className="text-xl font-bold text-rose-200 mt-0.5">{counts.paymentRisk}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 border border-amber-500/25 p-3">
              <div className="text-[10px] text-amber-300 uppercase font-semibold">Filling Form (1–3)</div>
              <div className="text-xl font-bold text-amber-200 mt-0.5">{counts.fillingForm}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 border border-emerald-500/25 p-3">
              <div className="text-[10px] text-emerald-300 uppercase font-semibold">Registered Online</div>
              <div className="text-xl font-bold text-emerald-200 mt-0.5">{counts.registeredParticipants}</div>
            </div>
            <div className="rounded-lg bg-slate-950/70 border border-cyan-500/25 p-3">
              <div className="text-[10px] text-cyan-300 uppercase font-semibold">Admin / Staff</div>
              <div className="text-xl font-bold text-cyan-200 mt-0.5">{counts.staffCount}</div>
            </div>
          </div>

          {/* Filter Chips & Search */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {(
                [
                  { id: 'all', label: `All (${counts.total})` },
                  { id: 'payment', label: `Payment Risk (${counts.paymentRisk})` },
                  { id: 'unregistered', label: `Unregistered (${counts.unregisteredParticipants})` },
                  { id: 'registered', label: `Registered (${counts.registeredParticipants})` },
                  { id: 'staff', label: `Staff (${counts.staffCount})` },
                ] as Array<{ id: PresenceFilter; label: string }>
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setFilter(chip.id)}
                  className={`px-2.5 py-1 rounded-full font-semibold border transition cursor-pointer ${
                    filter === chip.id
                      ? chip.id === 'payment'
                        ? 'bg-rose-500/25 text-rose-200 border-rose-400/50'
                        : 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'
                      : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, team..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
              />
            </div>
          </div>

          {filteredRows.length === 0 ? (
            <div className="rounded-lg bg-slate-950/50 border border-slate-800 p-5 text-center text-xs text-slate-400 flex flex-col items-center gap-1.5">
              <Users className="w-5 h-5 text-slate-500" />
              <span>
                {enriched.length === 0
                  ? 'No signed-in Google users active in the selected time window.'
                  : 'No active users match this filter.'}
              </span>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/50">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-900/90 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                  <tr>
                    <th className="py-2 px-3">User / Google Email</th>
                    <th className="py-2 px-3">Current Screen</th>
                    <th className="py-2 px-3">Status &amp; Details</th>
                    <th className="py-2 px-3 text-right">Last Active</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {visibleRows.map((s) => {
                    const teamName = s.teamName || s.matchedTeam?.teamName;
                    const collegeType = s.collegeType || s.matchedTeam?.collegeType;
                    const fee = s.totalFee ?? s.matchedTeam?.totalFee;
                    const phone = s.matchedTeam?.leaderPhone;
                    const txn = s.txnId || s.matchedTeam?.txnId;
                    const checkedIn = s.matchedTeam?.checkedIn;

                    return (
                      <tr
                        key={s.userId}
                        className={s.inPaymentRisk ? 'bg-rose-950/25' : s.isStaff ? 'bg-cyan-950/10' : ''}
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-white">{s.fullName || 'Google User'}</div>
                          <div className="text-[11px] font-mono text-slate-400">{s.email}</div>
                          {!s.isStaff && phone ? (
                            <div className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-300 mt-0.5">
                              <Phone className="w-2.5 h-2.5 text-emerald-400" />
                              {phone}
                            </div>
                          ) : null}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-200 font-medium flex flex-wrap items-center gap-1.5">
                            <span>
                              {!s.isStaff && s.isRegistered && s.currentView === 'home' && !s.activeSection
                                ? 'Site / Viewing Team'
                                : formatStageLabel(s)}
                            </span>
                            {s.stageMeta?.device === 'Mobile' && (
                              <Smartphone className="w-3 h-3 text-amber-300 shrink-0" aria-label="Mobile device" />
                            )}
                          </div>
                          {!s.isStaff && (s.stageEnteredAt || s.stageSeconds != null) && (
                            <div
                              className={`text-[10px] mt-0.5 font-mono ${
                                s.inPaymentRisk && (s.stageSeconds || 0) >= 120
                                  ? 'text-rose-300 font-semibold'
                                  : 'text-slate-400'
                              }`}
                            >
                              On stage:{' '}
                              {formatDwellTime(
                                s.stageEnteredAt
                                  ? Math.max(0, Math.floor((nowMs - new Date(s.stageEnteredAt).getTime()) / 1000))
                                  : s.stageSeconds
                              )}
                            </div>
                          )}
                          {s.stageMeta?.utrDuplicate && (
                            <div className="text-[10px] mt-0.5 text-rose-300 font-semibold">
                              ⚠ Duplicate UTR blocked
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div>{renderStatusBadge(s)}</div>
                          {!s.isStaff && s.isRegistered && (teamName || collegeType || fee != null) && (
                            <div className="text-[11px] text-slate-400 mt-1 space-y-0.5">
                              <div>
                                {teamName ? <span className="text-slate-200 font-medium">{teamName}</span> : null}
                                {collegeType ? ` · ${collegeType === 'internal' ? 'SIMATS' : 'External'}` : ''}
                                {fee != null ? ` · ₹${fee}` : ''}
                                {checkedIn !== undefined
                                  ? checkedIn
                                    ? ' · Checked In ✓'
                                    : ' · Pending Check-In'
                                  : ''}
                              </div>
                              {txn ? (
                                <div className="font-mono text-[10px] text-slate-500">
                                  Txn: {txn}
                                </div>
                              ) : null}
                            </div>
                          )}
                          {s.inPaymentRisk && (
                            <div className="text-[10px] text-rose-300 mt-0.5">
                              May be transferring UPI fee right now — wait before closing.
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-[11px] text-slate-400 whitespace-nowrap">
                          <div className="flex items-center justify-end gap-2">
                            {!s.isStaff && (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setInspectedUserId(s.userId)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 text-[10px] font-sans font-semibold cursor-pointer"
                                  title="Inspect exact page, step, checklist & guidance"
                                >
                                  <Eye className="w-2.5 h-2.5" />
                                  Stage
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openPingModal({
                                      email: s.email,
                                      audience: 'email',
                                      label: s.fullName || s.email,
                                      isPayment: s.inPaymentRisk,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 text-[10px] font-sans font-semibold cursor-pointer"
                                  title="Send private popup message to this user"
                                >
                                  <Send className="w-2.5 h-2.5" />
                                  Message
                                </button>
                              </div>
                            )}
                            <div>
                              <div className="text-slate-200">{formatSecondsAgo(s.liveSecondsAgo)}</div>
                              <div className="text-[10px] text-slate-500">
                                {s.lastSeenAt
                                  ? new Date(s.lastSeenAt).toLocaleTimeString([], {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      second: '2-digit',
                                    })
                                  : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Pagination bar for smooth rendering with 200–1,000+ live users */}
              <div className="px-3 py-2.5 border-t border-slate-800 bg-slate-900/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                <div className="font-mono text-slate-400">
                  Showing{' '}
                  <strong className="text-white">
                    {startIdx + 1}–{Math.min(startIdx + visibleRows.length, filteredRows.length)}
                  </strong>{' '}
                  of <strong className="text-white">{filteredRows.length}</strong>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1">
                    <span className="text-slate-500">Rows:</span>
                    {([50, 100, 0] as const).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => setPageSize(sz)}
                        className={`px-2 py-0.5 rounded border font-semibold cursor-pointer ${
                          pageSize === sz
                            ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'
                            : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                        }`}
                      >
                        {sz === 0 ? 'All' : sz}
                      </button>
                    ))}
                  </div>

                  {pageSize !== 0 && totalPages > 1 && (
                    <div className="flex items-center gap-1.5 pl-2 border-l border-slate-800">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40 cursor-pointer"
                      >
                        Prev
                      </button>
                      <span className="font-mono text-slate-300 px-1">
                        {safePage} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40 cursor-pointer"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Portaled Live Ping / Broadcast Composer Modal */}
      {pingTarget &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
            onClick={() => setPingTarget(null)}
          >
            <div
              className="max-w-md w-full rounded-2xl bg-slate-900 border border-amber-500/40 shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-3.5 bg-amber-950/35 border-b border-amber-500/30">
                <div className="flex items-center gap-2 text-amber-200 font-semibold text-sm">
                  <BellRing className="w-4 h-4 text-amber-400" />
                  <span>
                    {pingTarget.audience === 'email'
                      ? `Message ${pingTarget.label}`
                      : pingTarget.audience === 'unregistered'
                        ? 'Message All Unregistered'
                        : pingTarget.audience === 'payment_step'
                          ? 'Message Payment Step Users'
                          : 'Broadcast to Everyone Online'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setPingTarget(null)}
                  className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
                  aria-label="Close message modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={(e) => void handleSendPingSubmit(e)} className="p-5 space-y-3 text-xs">
                {pingTarget.audience === 'email' ? (
                  <div className="text-[11px] text-slate-400">
                    Individual recipient:{' '}
                    <strong className="font-mono text-white">{pingTarget.email}</strong>
                    <span className="block text-[10px] text-slate-500 mt-0.5">
                      Only this user sees this popup (appears on their next heartbeat within ~60s).
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <label className="text-slate-400 block">Send To Audience (1 single fast message)</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'unregistered', label: `Unregistered (${counts.unregisteredParticipants})` },
                          { id: 'payment_step', label: `Payment (${counts.paymentRisk})` },
                          { id: 'all', label: `Everyone (${counts.total})` },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setPingTarget({ ...pingTarget, audience: opt.id })}
                          className={`px-2 py-1.5 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                            pingTarget.audience === opt.id
                              ? opt.id === 'payment_step'
                                ? 'bg-rose-500/25 text-rose-200 border-rose-400/50'
                                : opt.id === 'unregistered'
                                  ? 'bg-amber-500/25 text-amber-100 border-amber-400/50'
                                  : 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                              : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <span className="block text-[10px] text-slate-500">
                      {pingTarget.audience === 'unregistered'
                        ? 'Reaches every signed-in non-staff user who has not registered yet (including new ones arriving before it expires).'
                        : pingTarget.audience === 'payment_step'
                          ? 'Only reaches unregistered users currently on Step 4 (Payment) or Step 5 (Submit).'
                          : 'Reaches every signed-in user currently active on the site.'}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {pingTarget.audience === 'email' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setPingTitle('Need Help Registering?');
                          setPingMsg('Hi! We noticed you are on the registration page. Reply in our WhatsApp group or call the desk if you need help completing registration.');
                          setPingLevel('info');
                        }}
                        className="px-2.5 py-1 rounded-full bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 text-[10px] font-semibold cursor-pointer"
                      >
                        Need help?
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPingTitle('Payment Support Notice');
                          setPingMsg('Take 3–5 minutes to complete your UPI transfer and upload the screenshot. Please contact organizers if you face any issue.');
                          setPingLevel('warning');
                        }}
                        className="px-2.5 py-1 rounded-full bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 text-[10px] font-semibold cursor-pointer"
                      >
                        Payment support
                      </button>
                    </>
                  ) : (
                    [10, 5, 2].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => {
                          setPingTitle(`Registration Closing in ${mins} Mins`);
                          setPingMsg(
                            `Online registrations will close in ${mins} minutes. If you are completing payment, finish uploading your UTR & screenshot now.`
                          );
                          setPingLevel('urgent');
                          setPingTtl(mins + 5);
                        }}
                        className="px-2.5 py-1 rounded-full bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/40 text-[10px] font-semibold cursor-pointer"
                      >
                        Closing in {mins}m
                      </button>
                    ))
                  )}
                </div>

                <div>
                  <label className="text-slate-400 block mb-1">Title</label>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={pingTitle}
                    onChange={(e) => setPingTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                  />
                </div>
                <div>
                  <label className="text-slate-400 block mb-1">Message</label>
                  <textarea
                    required
                    rows={3}
                    maxLength={400}
                    value={pingMsg}
                    onChange={(e) => setPingMsg(e.target.value)}
                    placeholder="Type a short clear message..."
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-slate-400 block mb-1">Urgency</label>
                    <select
                      value={pingLevel}
                      onChange={(e) => setPingLevel(e.target.value as 'info' | 'warning' | 'urgent')}
                      className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                    >
                      <option value="info">Info (Cyan)</option>
                      <option value="warning">Notice (Amber)</option>
                      <option value="urgent">Urgent (Red)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-400 block mb-1">Expires After</label>
                    <select
                      value={pingTtl}
                      onChange={(e) => setPingTtl(Number(e.target.value))}
                      className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                    >
                      <option value={5}>5 minutes</option>
                      <option value={10}>10 minutes</option>
                      <option value={15}>15 minutes</option>
                      <option value={30}>30 minutes</option>
                      <option value={60}>1 hour</option>
                    </select>
                  </div>
                </div>

                {pingFeedback && (
                  <div className="p-2.5 rounded-lg bg-emerald-950/40 border border-emerald-500/35 text-emerald-200 text-[11px]">
                    {pingFeedback}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setPingTarget(null)}
                    className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={pingSending}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {pingSending
                      ? 'Sending...'
                      : pingTarget.audience === 'email'
                        ? 'Send Individual Message'
                        : pingTarget.audience === 'unregistered'
                          ? `Send to Unregistered (${counts.unregisteredParticipants})`
                          : pingTarget.audience === 'payment_step'
                            ? `Send to Payment Step (${counts.paymentRisk})`
                            : `Broadcast to All (${counts.total})`}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body
        )}

      {/* Live Stage & Page Inspector Modal */}
      {inspectedUserId && (() => {
        const target = enriched.find((x) => x.userId === inspectedUserId);
        if (!target) return null;
        return (
          <LiveStageInspectorModal
            session={target}
            matchedTeam={target.matchedTeam}
            nowMs={nowMs}
            onClose={() => setInspectedUserId(null)}
            onSendGuidance={(email, label, title, message, level) => {
              setPingTarget({ email, audience: 'email', label, isPayment: target.inPaymentRisk });
              setPingTitle(title);
              setPingMsg(message);
              setPingLevel(level);
              setPingTtl(15);
              setPingFeedback(null);
            }}
          />
        );
      })()}
    </div>
  );
};
