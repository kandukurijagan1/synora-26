import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileText,
  CheckCircle2,
  Clock,
  Copy,
  Check,
  Download,
  RefreshCw,
  Search,
  Phone,
  Mail,
  MessageSquare,
  Unlock,
  AlertCircle,
} from 'lucide-react';
import { ProblemStatementItem, TeamTicket } from '../../types';
import { listTeamsFromSupabase, unlockProblemStatement } from '../../services/supabaseApi';
import { fetchProblemStatements } from '../../services/platformService';

interface ProblemStatementTrackerPanelProps {
  teams: TeamTicket[];
  isMainAdmin?: boolean;
  actorEmail?: string;
  onRefreshTeams?: (fresh: TeamTicket[]) => void;
  onOpenTeamDetails?: (team: TeamTicket) => void;
}

type PsFilterMode = 'pending_lock' | 'locked' | 'checked_in' | 'not_checked_in' | 'all';

function csvSafeCell(value: unknown): string {
  const raw = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export const ProblemStatementTrackerPanel: React.FC<ProblemStatementTrackerPanelProps> = ({
  teams,
  isMainAdmin = false,
  actorEmail = '',
  onRefreshTeams,
  onOpenTeamDetails,
}) => {
  const [psItems, setPsItems] = useState<ProblemStatementItem[]>([]);
  const [selectedPsCode, setSelectedPsCode] = useState<string>('all');
  const [filterMode, setFilterMode] = useState<PsFilterMode>('pending_lock');
  const [showDuplicatesOnly, setShowDuplicatesOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [unlockingId, setUnlockingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(75);

  useEffect(() => {
    const loadPs = (force = false) => {
      void fetchProblemStatements(force).then(setPsItems);
    };
    loadPs(true);
    const onPsUpdated = () => loadPs(true);
    window.addEventListener('synora-ps-updated', onPsUpdated);
    return () => window.removeEventListener('synora-ps-updated', onPsUpdated);
  }, []);

  const stats = useMemo(() => {
    const checkedIn = teams.filter((t) => Boolean(t.checkedIn));
    const notCheckedIn = teams.filter((t) => !t.checkedIn);
    const locked = teams.filter((t) => Boolean(t.problemStatementLocked));
    const lockedCheckedIn = checkedIn.filter((t) => Boolean(t.problemStatementLocked));
    const pendingLock = checkedIn.filter((t) => !t.problemStatementLocked);
    const pct =
      checkedIn.length > 0
        ? Math.min(100, Math.round((lockedCheckedIn.length / checkedIn.length) * 100))
        : 0;
    return {
      total: teams.length,
      checkedInCount: checkedIn.length,
      notCheckedInCount: notCheckedIn.length,
      lockedCount: locked.length,
      lockedCheckedInCount: lockedCheckedIn.length,
      pendingLock,
      pendingLockCount: pendingLock.length,
      pct,
    };
  }, [teams]);

  const didAutoSwitchRef = useRef(false);

  // If every checked-in team already locked a PS on initial load, default once to locked list
  useEffect(() => {
    if (didAutoSwitchRef.current) return;
    if (stats.checkedInCount > 0 && stats.pendingLockCount === 0 && filterMode === 'pending_lock') {
      didAutoSwitchRef.current = true;
      setFilterMode('locked');
    } else if (stats.pendingLockCount > 0) {
      didAutoSwitchRef.current = true;
    }
  }, [stats.checkedInCount, stats.pendingLockCount, filterMode]);

  // Detect duplicate leader emails (e.g., legacy test rows) that cause Team Portal vs Organizer confusion
  const duplicateEmailStats = useMemo(() => {
    const counts = new Map<string, number>();
    teams.forEach((t) => {
      const email = String(t.leaderEmail || '').trim().toLowerCase();
      if (!email) return;
      counts.set(email, (counts.get(email) || 0) + 1);
    });
    const dupEmails = new Set<string>();
    let extraRows = 0;
    counts.forEach((cnt, email) => {
      if (cnt > 1) {
        dupEmails.add(email);
        extraRows += cnt - 1;
      }
    });
    return {
      counts,
      dupEmails,
      duplicateGroupCount: dupEmails.size,
      extraRows,
    };
  }, [teams]);

  // Count strictly LOCKED teams per Problem Statement so card sums ALWAYS equal Locked (N)
  const psDistribution = useMemo(() => {
    const countsByCode = new Map<string, number>();
    const extras = new Map<string, { code: string; title: string; count: number }>();

    teams.forEach((t) => {
      if (!t.problemStatementLocked) return;
      const code = (
        t.problemStatementCode ||
        (t.problemStatement || '').split(':')[0] ||
        ''
      )
        .trim()
        .toUpperCase();
      if (!code) return;
      countsByCode.set(code, (countsByCode.get(code) || 0) + 1);
      if (!psItems.some((p) => String(p?.code || '').toUpperCase() === code)) {
        const cur = extras.get(code);
        extras.set(code, {
          code,
          title: t.problemStatement || code,
          count: (cur?.count || 0) + 1,
        });
      }
    });

    const configured = psItems
      .filter((p) => p && String(p.code || '').trim())
      .map((p) => {
        const normCode = String(p.code || '').trim().toUpperCase();
        return {
          code: normCode,
          title: p.title || normCode,
          track: p.track || 'General',
          maxTeams: p.maxTeams || 25,
          count: countsByCode.get(normCode) || 0,
        };
      });

    const extraRows = Array.from(extras.values()).map((e) => ({
      code: e.code,
      title: e.title,
      track: 'Custom',
      maxTeams: 0,
      count: e.count,
    }));

    return [...configured, ...extraRows];
  }, [teams, psItems]);

  const matchesSearch = (t: TeamTicket, q: string) =>
    !q ||
    t.teamName.toLowerCase().includes(q) ||
    t.teamId.toLowerCase().includes(q) ||
    t.leaderName.toLowerCase().includes(q) ||
    t.leaderEmail.toLowerCase().includes(q) ||
    (t.leaderPhone || '').toLowerCase().includes(q) ||
    t.college.toLowerCase().includes(q) ||
    (t.problemStatement || '').toLowerCase().includes(q);

  const filteredTeams = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...teams]
      .filter((t) => {
        const att = Boolean(t.checkedIn);
        const locked = Boolean(t.problemStatementLocked);
        const emailNorm = String(t.leaderEmail || '').trim().toLowerCase();

        if (showDuplicatesOnly && !duplicateEmailStats.dupEmails.has(emailNorm)) {
          return false;
        }

        if (selectedPsCode !== 'all') {
          if (!locked) return false;
          const teamCode = (
            t.problemStatementCode ||
            (t.problemStatement || '').split(':')[0] ||
            ''
          )
            .trim()
            .toUpperCase();
          if (teamCode !== selectedPsCode) return false;
        } else {
          if (filterMode === 'pending_lock' && !(att && !locked)) return false;
          if (filterMode === 'locked' && !locked) return false;
          if (filterMode === 'checked_in' && !att) return false;
          if (filterMode === 'not_checked_in' && att) return false;
        }

        return matchesSearch(t, q);
      })
      .sort((a, b) => {
        const aLock = a.problemStatementLocked ? 1 : 0;
        const bLock = b.problemStatementLocked ? 1 : 0;
        if (aLock !== bLock) return aLock - bLock; // Pending first
        return a.teamName.localeCompare(b.teamName);
      });
  }, [teams, filterMode, selectedPsCode, showDuplicatesOnly, duplicateEmailStats.dupEmails, search]);

  const hiddenSearchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || (selectedPsCode === 'all' && filterMode === 'all' && !showDuplicatesOnly)) return 0;
    const totalMatches = teams.filter((t) => matchesSearch(t, q)).length;
    return Math.max(0, totalMatches - filteredTeams.length);
  }, [teams, filteredTeams.length, search, selectedPsCode, filterMode, showDuplicatesOnly]);

  const copyText = async (key: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 2000);
    } catch {}
  };

  const pendingEmailsText = useMemo(
    () =>
      Array.from(
        new Set(stats.pendingLock.map((t) => t.leaderEmail.trim()).filter(Boolean))
      ).join(', '),
    [stats.pendingLock]
  );

  const pendingPhonesText = useMemo(
    () =>
      Array.from(
        new Set(stats.pendingLock.map((t) => (t.leaderPhone || '').trim()).filter(Boolean))
      ).join(', '),
    [stats.pendingLock]
  );

  const reminderMessage = useMemo(
    () =>
      `Hi Team Leaders! Please lock your Problem Statement right now to be eligible for judging: open the Team Portal (${window.location.origin}${window.location.pathname}#team), sign in with your Team Leader Google account, pick your Problem Statement, and click Lock. (${stats.pendingLockCount} team(s) still pending!)`,
    [stats.pendingLockCount]
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    setStatusMsg(null);
    try {
      const [live, ps] = await Promise.all([
        listTeamsFromSupabase(),
        fetchProblemStatements(true),
      ]);
      setPsItems(ps);
      if (live.length > 0 && onRefreshTeams) {
        onRefreshTeams(live);
        setStatusMsg(`Synced ${live.length} teams from Supabase.`);
      }
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to refresh Problem Statement tracker.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleUnlockPs = async (team: TeamTicket) => {
    if (!isMainAdmin) return;
    setUnlockingId(team.teamId);
    setStatusMsg(null);
    const res = await unlockProblemStatement(actorEmail, team.teamId);
    setUnlockingId(null);
    setStatusMsg(res.message);
    if (res.ok && onRefreshTeams) {
      onRefreshTeams(
        teams.map((t) =>
          t.teamId === team.teamId
            ? {
                ...t,
                problemStatementLocked: false,
                problemStatement: undefined,
                problemStatementCode: undefined,
              }
            : t
        )
      );
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Pass ID',
      'Team Name',
      'College',
      'Leader Name',
      'Leader Email',
      'Leader Phone',
      'Checked In',
      'PS Status',
      'PS Code',
      'Problem Statement',
    ];
    const rows = filteredTeams.map((t) => [
      t.teamId,
      t.teamName,
      t.college,
      t.leaderName,
      t.leaderEmail,
      t.leaderPhone || '',
      t.checkedIn ? 'YES' : 'NO',
      t.problemStatementLocked ? 'LOCKED' : t.checkedIn ? 'PENDING LOCK' : 'NOT CHECKED IN',
      t.problemStatementCode || '',
      t.problemStatement || '',
    ]);
    const csv = [headers, ...rows]
      .map((line) => line.map(csvSafeCell).join(','))
      .join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `CRISPR26_Problem_Statements_${selectedPsCode !== 'all' ? selectedPsCode : filterMode}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Header & Progress Bar */}
      <div className="bg-slate-900/75 border border-cyan-500/35 rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-white font-semibold text-sm sm:text-base">
                Problem Statement Lock Tracker
              </h3>
              <p className="text-xs text-slate-400">
                Live view of who has locked a Problem Statement, who still needs to lock one, and how many teams picked each PS.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh Live
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export PS CSV
            </button>
          </div>
        </div>

        {/* Completion Bar */}
        <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-300 font-medium">
              PS Lock Progress:{' '}
              <strong className="text-cyan-300">{stats.lockedCheckedInCount} Locked</strong> ·{' '}
              <strong className="text-amber-300">{stats.pendingLockCount} Pending</strong>{' '}
              (of {stats.checkedInCount} checked-in teams)
            </span>
            <span className="font-mono font-bold text-white">{stats.pct}%</span>
          </div>
          <div className="h-2 rounded-full bg-slate-950 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                stats.pct === 100
                  ? 'bg-emerald-400'
                  : 'bg-gradient-to-r from-amber-400 to-cyan-400'
              }`}
              style={{ width: `${stats.pct}%` }}
            />
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
            <div className="text-slate-400">Checked-In Teams</div>
            <div className="text-xl font-black text-white mt-0.5">{stats.checkedInCount}</div>
          </div>
          <div className="rounded-xl bg-cyan-950/35 border border-cyan-500/35 p-3">
            <div className="text-cyan-200">PS Locked ✓</div>
            <div className="text-xl font-black text-cyan-300 mt-0.5">{stats.lockedCount}</div>
          </div>
          <div className="rounded-xl bg-amber-950/35 border border-amber-500/40 p-3">
            <div className="text-amber-200">Pending PS Lock</div>
            <div className="text-xl font-black text-amber-300 mt-0.5">{stats.pendingLockCount}</div>
          </div>
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
            <div className="text-slate-400">Not Checked-In</div>
            <div className="text-xl font-black text-slate-300 mt-0.5">{stats.notCheckedInCount}</div>
          </div>
        </div>

        {/* Per-PS Distribution Cards (Click any PS to filter!) */}
        {psDistribution.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="font-semibold uppercase tracking-wider">
                Teams per Problem Statement (click a card to filter)
              </span>
              {selectedPsCode !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedPsCode('all')}
                  className="text-cyan-300 hover:underline font-semibold cursor-pointer"
                >
                  Clear PS Filter ({selectedPsCode})
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {psDistribution.map((ps) => {
                const isActive = selectedPsCode === ps.code;
                const fillPct =
                  ps.maxTeams > 0 ? Math.min(100, Math.round((ps.count / ps.maxTeams) * 100)) : 0;
                const barCls =
                  fillPct >= 100
                    ? 'bg-rose-400'
                    : fillPct >= 80
                      ? 'bg-amber-400'
                      : 'bg-cyan-400';
                return (
                  <button
                    key={ps.code}
                    type="button"
                    onClick={() => setSelectedPsCode(isActive ? 'all' : ps.code)}
                    className={`text-left rounded-xl p-3 border transition cursor-pointer ${
                      isActive
                        ? 'bg-cyan-500/15 border-cyan-400/70 ring-1 ring-cyan-400/50'
                        : 'bg-slate-950/75 border-slate-800 hover:border-cyan-500/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-cyan-300">{ps.code}</span>
                      <span className="text-xs font-mono font-bold text-white">
                        {ps.count}
                        {ps.maxTeams > 0 ? ` / ${ps.maxTeams}` : ' teams'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-300 line-clamp-1 mt-0.5">{ps.title}</div>
                    {ps.maxTeams > 0 && (
                      <div className="h-1.5 rounded-full bg-slate-900 overflow-hidden mt-2">
                        <div className={`h-full rounded-full ${barCls}`} style={{ width: `${fillPct}%` }} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Filters & 1-Click Outreach */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['pending_lock', `Pending Lock (${stats.pendingLockCount})`, 'bg-amber-500/20 text-amber-200 border-amber-400/50'],
              ['locked', `Locked (${stats.lockedCount})`, 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'],
              ['checked_in', `All Checked-In (${stats.checkedInCount})`, 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'],
              ['not_checked_in', `Not Checked-In (${stats.notCheckedInCount})`, 'bg-slate-800 text-slate-200 border-slate-600'],
              ['all', `All Teams (${stats.total})`, 'bg-slate-800 text-white border-slate-600'],
            ] as const
          ).map(([key, label, activeCls]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setSelectedPsCode('all');
                setShowDuplicatesOnly(false);
                setFilterMode(key);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                selectedPsCode === 'all' && !showDuplicatesOnly && filterMode === key
                  ? activeCls
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stats.pendingLockCount > 0 && (
            <>
              <button
                type="button"
                onClick={() => void copyText('emails', pendingEmailsText)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-cyan-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
              >
                {copiedKey === 'emails' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'emails' ? 'Copied!' : 'Copy Pending Emails'}
              </button>
              <button
                type="button"
                onClick={() => void copyText('phones', pendingPhonesText)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-emerald-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
              >
                {copiedKey === 'phones' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Phone className="w-3.5 h-3.5" />}
                {copiedKey === 'phones' ? 'Copied!' : 'Copy Phones'}
              </button>
              <button
                type="button"
                onClick={() => void copyText('reminder', reminderMessage)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 text-[11px] font-semibold cursor-pointer"
              >
                {copiedKey === 'reminder' ? <Check className="w-3.5 h-3.5" /> : <MessageSquare className="w-3.5 h-3.5" />}
                {copiedKey === 'reminder' ? 'Copied!' : 'Copy Reminder Msg'}
              </button>
            </>
          )}
          <div className="relative w-full sm:w-60">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search team, PS, phone..."
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
            />
          </div>
        </div>
      </div>

      {duplicateEmailStats.extraRows > 0 && (
        <div className="rounded-xl bg-amber-950/35 border border-amber-500/40 px-3.5 py-2.5 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="text-amber-200">Duplicate leader email detected:</strong>{' '}
            {duplicateEmailStats.duplicateGroupCount} email(s) appear on multiple rows ({duplicateEmailStats.extraRows} extra row(s)). Team Portal opens only the newest checked-in team per email, so duplicates can look inconsistent across tabs.
          </span>
          <button
            type="button"
            onClick={() => {
              setSelectedPsCode('all');
              setFilterMode('all');
              setShowDuplicatesOnly((v) => !v);
            }}
            className="px-2.5 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-[11px] shrink-0 cursor-pointer"
          >
            {showDuplicatesOnly ? 'Show All Teams' : 'Review Duplicates'}
          </button>
        </div>
      )}

      {hiddenSearchMatches > 0 && (
        <div className="rounded-xl bg-cyan-950/35 border border-cyan-500/40 px-3.5 py-2 text-xs text-cyan-100 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>{hiddenSearchMatches}</strong> other team(s) also match &ldquo;{search.trim()}&rdquo; outside the current filter (e.g. already locked).
          </span>
          <button
            type="button"
            onClick={() => {
              setSelectedPsCode('all');
              setShowDuplicatesOnly(false);
              setFilterMode('all');
            }}
            className="px-2.5 py-1 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-[11px] shrink-0 cursor-pointer"
          >
            Show All Matches
          </button>
        </div>
      )}

      {statusMsg && (
        <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
          {statusMsg}
        </div>
      )}

      {/* Teams PS Table */}
      <div className="rounded-xl bg-slate-900/75 border border-slate-800 overflow-x-auto mobile-scroll-x">
        <table className="w-full min-w-[740px] text-left text-xs">
          <thead className="bg-slate-950 text-slate-400 uppercase text-[10px]">
            <tr>
              <th className="px-4 py-3">Team</th>
              <th className="px-4 py-3">Leader &amp; Contact</th>
              <th className="px-3 py-3 text-center">Att</th>
              <th className="px-3 py-3 text-center">PS Status</th>
              <th className="px-4 py-3">Problem Statement</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {filteredTeams.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-emerald-300 font-medium">
                  {filterMode === 'pending_lock' && selectedPsCode === 'all' && stats.checkedInCount > 0 && !search
                    ? '🎉 Every checked-in team has locked their Problem Statement!'
                    : 'No teams match this filter.'}
                </td>
              </tr>
            ) : (
              filteredTeams.slice(0, visibleLimit).map((t) => {
                const locked = Boolean(t.problemStatementLocked);
                return (
                  <tr
                    key={t.teamId}
                    className={
                      locked
                        ? 'bg-cyan-950/10 hover:bg-cyan-950/20'
                        : t.checkedIn
                          ? 'bg-amber-950/10 hover:bg-amber-950/20'
                          : 'hover:bg-slate-800/35'
                    }
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-white">{t.teamName}</span>
                        {(duplicateEmailStats.counts.get(String(t.leaderEmail || '').trim().toLowerCase()) || 0) > 1 && (
                          <span
                            className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-400/40 text-[9px] font-bold"
                            title="Multiple team rows share this leader email"
                          >
                            DUP ×{duplicateEmailStats.counts.get(String(t.leaderEmail || '').trim().toLowerCase())}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[10px] text-orange-300">{t.teamId}</div>
                      <div className="text-[10px] text-slate-500 truncate max-w-[180px]">{t.college}</div>
                    </td>
                    <td className="px-4 py-3 space-y-0.5">
                      <div className="font-medium text-slate-200">{t.leaderName}</div>
                      <div className="flex flex-wrap items-center gap-2 text-[10px]">
                        {/^[^\s@?#&]+@[^\s@?#&]+\.[^\s@?#&]+$/.test(String(t.leaderEmail || '').trim()) ? (
                          <a
                            href={`mailto:${String(t.leaderEmail).trim()}`}
                            className="inline-flex items-center gap-1 text-cyan-300 hover:underline truncate max-w-[200px]"
                          >
                            <Mail className="w-3 h-3 shrink-0" />
                            {t.leaderEmail}
                          </a>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-400 truncate max-w-[200px]">
                            <Mail className="w-3 h-3 shrink-0" />
                            {t.leaderEmail}
                          </span>
                        )}
                        {t.leaderPhone && (
                          <a
                            href={`tel:${t.leaderPhone.replace(/[^+\d]/g, '')}`}
                            className="inline-flex items-center gap-1 text-emerald-300 hover:underline font-mono"
                          >
                            <Phone className="w-3 h-3 shrink-0" />
                            {t.leaderPhone}
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-center whitespace-nowrap">
                      <span className={t.checkedIn ? 'text-emerald-300 font-bold' : 'text-slate-500'}>
                        {t.checkedIn ? 'Present ✓' : 'Absent'}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-center whitespace-nowrap">
                      {locked ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-cyan-500/15 text-cyan-300 border border-cyan-500/35">
                          <CheckCircle2 className="w-3 h-3" /> Locked ✓
                        </span>
                      ) : t.checkedIn ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                          <Clock className="w-3 h-3" /> Pending Lock
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-400 border border-slate-700">
                          <AlertCircle className="w-3 h-3" /> Need Check-In
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 max-w-[260px]">
                      {locked && t.problemStatement ? (
                        <div className="text-cyan-200 font-medium break-words">{t.problemStatement}</div>
                      ) : !locked && t.problemStatement ? (
                        <div className="text-amber-200/85 italic break-words">
                          Unlocked (old draft: {t.problemStatement}) — waiting to re-lock
                        </div>
                      ) : (
                        <span className="text-amber-200/75 italic">
                          {t.checkedIn ? 'Waiting for leader to lock in #team' : 'Check-in required first'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {isMainAdmin && locked && (
                          <button
                            type="button"
                            disabled={unlockingId === t.teamId}
                            onClick={() => void handleUnlockPs(t)}
                            title="Unlock so team can re-select their Problem Statement"
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                          >
                            <Unlock className="w-3 h-3" />
                            Unlock PS
                          </button>
                        )}
                        {onOpenTeamDetails && (
                          <button
                            type="button"
                            onClick={() => onOpenTeamDetails(t)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
                          >
                            Details
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
            {filteredTeams.length > visibleLimit && (
              <tr>
                <td colSpan={6} className="px-4 py-3 text-center bg-slate-950/50">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((n) => n + 75)}
                    className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Show more ({filteredTeams.length - visibleLimit} remaining of {filteredTeams.length})
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
