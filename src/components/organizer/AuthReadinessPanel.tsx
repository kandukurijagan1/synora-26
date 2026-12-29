import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
  Search,
  Copy,
  ShieldCheck,
} from 'lucide-react';
import { AuthOnboardingReadinessSnapshot, AuthOnboardingStatus } from '../../types';
import { fetchAuthOnboardingReadiness } from '../../services/platformService';

interface AuthReadinessPanelProps {
  currentUserEmail?: string;
}

export const AuthReadinessPanel: React.FC<AuthReadinessPanelProps> = () => {
  const [statusFilter, setStatusFilter] = useState<'all' | AuthOnboardingStatus>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [snapshot, setSnapshot] = useState<AuthOnboardingReadinessSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [copyMsg, setCopyMsg] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  const load = async (filter = statusFilter, q = debouncedSearch) => {
    setLoading(true);
    const res = await fetchAuthOnboardingReadiness(filter, q, 250, 0);
    setSnapshot(res);
    setLoading(false);
  };

  useEffect(() => {
    void load(statusFilter, debouncedSearch);
  }, [statusFilter, debouncedSearch]);

  const pendingOrFailedEmails = useMemo(() => {
    if (!snapshot?.teams) return [];
    const unique = new Set<string>();
    for (const row of snapshot.teams) {
      if ((row.status === 'pending' || row.status === 'failed') && row.leaderEmail) {
        unique.add(row.leaderEmail);
      }
    }
    return Array.from(unique);
  }, [snapshot]);

  const handleCopyEmails = async (emails: string[], label: string) => {
    if (emails.length === 0) {
      setCopyMsg(`No ${label} leader emails in the current view.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(emails.join(', '));
      setCopyMsg(`Copied ${emails.length} ${label} email(s) to clipboard.`);
    } catch {
      setCopyMsg('Clipboard access unavailable. Copy emails from the table below.');
    }
    window.setTimeout(() => setCopyMsg(null), 3500);
  };

  const handleCopyOnboardUrl = async () => {
    const url = `${window.location.origin}${window.location.pathname}#onboard`;
    try {
      await navigator.clipboard.writeText(url);
      setCopyMsg(`Copied Pre-Event Login Check link: ${url}`);
    } catch {
      setCopyMsg(`Share this link with Team Leaders: ${url}`);
    }
    window.setTimeout(() => setCopyMsg(null), 4000);
  };

  const summary = snapshot?.summary;
  const psSlots = snapshot?.problemStatements?.activeSlots ?? 0;
  const psCount = snapshot?.problemStatements?.activeCount ?? 0;
  const showPsSlotWarning = Boolean(snapshot?.ok && psSlots < 500);

  return (
    <div className="p-4 sm:p-5 space-y-5">
      {/* Header & Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm sm:text-base font-bold text-white">Pre-Event Auth Onboarding Readiness</h3>
            <p className="text-xs text-stone-400">
              Tracks which registered Team Leaders have verified Google/Firebase sign-in and received <code className="text-cyan-300">role: authenticated</code> before event day.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyOnboardUrl()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-xs font-semibold cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy #onboard Link
          </button>
          <button
            type="button"
            onClick={() => void handleCopyEmails(pendingOrFailedEmails, 'pending/failed')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-xs font-semibold cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy Pending Emails ({pendingOrFailedEmails.length})
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 border border-stone-700 text-stone-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {copyMsg && (
        <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
          {copyMsg}
        </div>
      )}

      {snapshot?.missingMigration && (
        <div className="text-xs text-amber-100 bg-amber-500/15 border border-amber-500/40 rounded-xl p-3.5 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-amber-200">Migration 041 not applied on this database yet</p>
            <p className="text-amber-100/80 mt-0.5">
              Apply <code>supabase/migrations/041_firebase_onboarding_readiness.sql</code> to enable server-verified pre-event onboarding tracking.
            </p>
          </div>
        </div>
      )}

      {snapshot && !snapshot.ok && !snapshot.missingMigration && (
        <div className="text-xs text-rose-200 bg-rose-500/10 border border-rose-500/30 rounded-xl p-3.5">
          {snapshot.message || 'Could not load authentication readiness status.'}
        </div>
      )}

      {showPsSlotWarning && (
        <div className="text-xs text-amber-100 bg-amber-500/10 border border-amber-500/35 rounded-xl p-3.5 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-amber-200">
              Problem Statement Capacity Below 500 ({psSlots} active slots across {psCount} statements)
            </p>
            <p className="text-amber-100/80 mt-0.5">
              Before opening problem statement selection for 500 teams, add active problem statements totaling at least 500 slots in <strong>Event Setup</strong>.
            </p>
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl bg-stone-950/70 border border-stone-800 p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-stone-400 font-semibold">Total Teams</div>
          <div className="text-2xl font-bold text-white mt-1">{summary?.totalTeams ?? '—'}</div>
          <div className="text-[11px] text-stone-500 mt-0.5">{summary?.checkedInCount ?? 0} checked in</div>
        </div>
        <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/30 p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-emerald-300 font-semibold flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Completed
          </div>
          <div className="text-2xl font-bold text-emerald-200 mt-1">{summary?.completedCount ?? '—'}</div>
          <div className="text-[11px] text-emerald-300/80 mt-0.5">
            {summary?.completionRatePct ?? 0}% ready ({summary?.firebaseCompletedCount ?? 0} Firebase)
          </div>
        </div>
        <div className="rounded-xl bg-amber-950/30 border border-amber-500/30 p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-amber-300 font-semibold flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" />
            Pending
          </div>
          <div className="text-2xl font-bold text-amber-200 mt-1">{summary?.pendingCount ?? '—'}</div>
          <div className="text-[11px] text-amber-200/70 mt-0.5">Not verified yet</div>
        </div>
        <div className="rounded-xl bg-rose-950/30 border border-rose-500/30 p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-rose-300 font-semibold flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" />
            Failed
          </div>
          <div className="text-2xl font-bold text-rose-200 mt-1">{summary?.failedCount ?? '—'}</div>
          <div className="text-[11px] text-rose-200/70 mt-0.5">Needs retry</div>
        </div>
        <div className={`rounded-xl border p-3.5 col-span-2 lg:col-span-1 ${showPsSlotWarning ? 'bg-amber-950/30 border-amber-500/40' : 'bg-stone-950/70 border-stone-800'}`}>
          <div className="text-[11px] uppercase tracking-wider text-stone-300 font-semibold">PS Slots</div>
          <div className={`text-2xl font-bold mt-1 ${showPsSlotWarning ? 'text-amber-200' : 'text-cyan-200'}`}>
            {psSlots}
          </div>
          <div className="text-[11px] text-stone-400 mt-0.5">{psCount} active statements</div>
        </div>
      </div>

      {/* Progress Bar */}
      {summary && summary.totalTeams > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-stone-400">
            <span>Pre-Event Auth Completion</span>
            <span className="font-mono text-emerald-300">{summary.completionRatePct}% ({summary.completedCount}/{summary.totalTeams})</span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-stone-800 overflow-hidden flex">
            <div
              className="bg-emerald-500 h-full transition-all"
              style={{ width: `${Math.min(100, (summary.completedCount / summary.totalTeams) * 100)}%` }}
            />
            <div
              className="bg-rose-500 h-full transition-all"
              style={{ width: `${Math.min(100, (summary.failedCount / summary.totalTeams) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'failed', 'pending', 'completed'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize border transition cursor-pointer ${
                statusFilter === st
                  ? st === 'completed'
                    ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'
                    : st === 'failed'
                      ? 'bg-rose-500/20 text-rose-200 border-rose-400/50'
                      : st === 'pending'
                        ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                        : 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                  : 'bg-stone-800/80 text-stone-400 border-stone-700 hover:text-white'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-stone-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Pass ID, team, email..."
            className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-stone-950 border border-stone-700 text-xs text-white focus:outline-none focus:border-cyan-400"
          />
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-stone-800 bg-stone-950/50">
        <table className="w-full text-left text-xs">
          <thead className="bg-stone-900/90 text-stone-400 uppercase text-[10px] tracking-wider">
            <tr>
              <th className="px-3 py-2.5">Team</th>
              <th className="px-3 py-2.5">Leader</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Provider</th>
              <th className="px-3 py-2.5">Attempts</th>
              <th className="px-3 py-2.5">Last Error / Ready At</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-800/80">
            {(snapshot?.teams || []).map((row) => (
              <tr key={row.teamId} className="hover:bg-stone-900/50">
                <td className="px-3 py-2.5">
                  <div className="font-mono font-semibold text-white">{row.teamId}</div>
                  <div className="text-stone-400 truncate max-w-[180px]">{row.teamName}</div>
                </td>
                <td className="px-3 py-2.5">
                  <div className="text-stone-200">{row.leaderName}</div>
                  <div className="text-stone-400 break-all">{row.leaderEmail}</div>
                </td>
                <td className="px-3 py-2.5">
                  {row.status === 'completed' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
                      <CheckCircle2 className="w-3 h-3" /> Completed
                    </span>
                  ) : row.status === 'failed' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300 font-semibold">
                      <AlertTriangle className="w-3 h-3" /> Failed
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold">
                      <Clock className="w-3 h-3" /> Pending
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 font-mono uppercase text-stone-300">
                  {row.provider || '—'}
                </td>
                <td className="px-3 py-2.5 font-mono text-stone-300">{row.attemptCount}</td>
                <td className="px-3 py-2.5 text-stone-400 max-w-[240px]">
                  {row.status === 'failed' && row.lastError ? (
                    <span className="text-rose-300 break-words">{row.lastError}</span>
                  ) : row.onboardedAt ? (
                    <span>{new Date(row.onboardedAt).toLocaleString()}</span>
                  ) : (
                    <span>—</span>
                  )}
                </td>
              </tr>
            ))}
            {!loading && (snapshot?.teams || []).length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-stone-500">
                  No teams match the selected filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {snapshot && snapshot.totalFiltered > snapshot.teams.length && (
        <p className="text-[11px] text-stone-500 text-right">
          Showing first {snapshot.teams.length} of {snapshot.totalFiltered} matching teams. Use search to narrow results.
        </p>
      )}
    </div>
  );
};
