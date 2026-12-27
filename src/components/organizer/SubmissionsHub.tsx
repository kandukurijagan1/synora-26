import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  GitBranch,
  Globe,
  RefreshCw,
  Search,
  Lock,
  Unlock,
  Trash2,
  AlertCircle,
  ClipboardCheck,
  Copy,
  Check,
  Phone,
  ListChecks,
} from 'lucide-react';
import { EventConfig, TeamTicket } from '../../types';
import {
  JudgeScoreEntry,
  fetchAllMultiJudgeScores,
  listTeamsFromSupabase,
} from '../../services/supabaseApi';
import {
  clearTeamSubmission,
  fetchEventConfig,
  fetchFeedbackSubmittedTeamIds,
  isSubmissionWindowClosed,
  saveEventConfig,
  setTeamSubmissionEditAccess,
} from '../../services/platformService';
import { getSignedStorageUrl } from '../../services/storageService';
import { normalizeEvaluationRound, normalizeEvaluationRounds } from '../../utils/evaluationRounds';

interface SubmissionsHubProps {
  teams: TeamTicket[];
  canEvaluate?: boolean;
  isMainAdmin?: boolean;
  actorEmail?: string;
  onEvaluateTeam?: (team: TeamTicket) => void;
  onRefreshTeams?: (fresh: TeamTicket[]) => void;
  onOpenTeamDetails?: (team: TeamTicket) => void;
}

function csvSafeCell(value: unknown): string {
  const raw = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export const hasProjectSubmission = (t: TeamTicket): boolean =>
  Boolean(
    t.submittedAt ||
      t.submissionRepoUrl ||
      t.submissionDemoUrl ||
      t.submissionDeckUrl ||
      t.submissionSummary
  );

function safeExternalUrl(url?: string): string | null {
  const s = String(url || '').trim();
  if (!/^https?:\/\//i.test(s)) return null;
  return s;
}

function isPrivateStoragePath(val?: string): boolean {
  const s = String(val || '').trim();
  if (!s || s.includes('..')) return false;
  return !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(s);
}

type TrackerFilter =
  | 'all'
  | 'complete'
  | 'need_att'
  | 'need_ps'
  | 'need_sub'
  | 'need_eval'
  | 'need_fb';

export const SubmissionsHub: React.FC<SubmissionsHubProps> = ({
  teams,
  canEvaluate = false,
  isMainAdmin = false,
  actorEmail = '',
  onEvaluateTeam,
  onRefreshTeams,
  onOpenTeamDetails,
}) => {
  const [hubView, setHubView] = useState<'projects' | 'tracker'>('projects');
  const [filterMode, setFilterMode] = useState<'all' | 'submitted' | 'missing' | 'not_locked'>('all');
  const [trackerFilter, setTrackerFilter] = useState<TrackerFilter>('all');
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<string>('');
  const [eventConfig, setEventConfig] = useState<EventConfig | null>(null);
  const [togglingForm, setTogglingForm] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [openingDeckId, setOpeningDeckId] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(75);

  const handleOpenPrivateDeck = async (teamId: string, deckPath: string) => {
    setOpeningDeckId(teamId);
    setStatusMsg(null);
    const res = await getSignedStorageUrl('submissions', deckPath.trim(), 300);
    setOpeningDeckId(null);
    if (res.ok && res.url && /^https?:\/\//i.test(res.url)) {
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } else {
      setStatusMsg(res.message || 'Could not generate temporary link for Pitch Deck.');
    }
  };

  // Loaded lazily only when organizer opens All-Stages Tracker
  const [feedbackIds, setFeedbackIds] = useState<Set<string>>(new Set());
  const [allScores, setAllScores] = useState<JudgeScoreEntry[]>([]);
  const [trackerLoading, setTrackerLoading] = useState(false);
  const [trackerLoaded, setTrackerLoaded] = useState(false);

  useEffect(() => {
    void fetchEventConfig(true).then((cfg) => {
      setEventConfig(cfg);
      setDeadline(cfg.submissionDeadline || '');
    });
  }, []);

  const loadTrackerData = async (forceRefresh = false) => {
    setTrackerLoading(true);
    try {
      const [fbIds, scores, cfg] = await Promise.all([
        fetchFeedbackSubmittedTeamIds(forceRefresh),
        fetchAllMultiJudgeScores(),
        fetchEventConfig(forceRefresh),
      ]);
      setFeedbackIds(fbIds);
      setAllScores(scores);
      setEventConfig(cfg);
      setDeadline(cfg.submissionDeadline || '');
      setTrackerLoaded(true);
    } finally {
      setTrackerLoading(false);
    }
  };

  useEffect(() => {
    if (hubView === 'tracker' && !trackerLoaded) {
      void loadTrackerData(false);
    }
  }, [hubView, trackerLoaded]);

  const handleToggleSubmissionForm = async () => {
    if (!isMainAdmin || !eventConfig) return;
    setTogglingForm(true);
    const nextCfg: EventConfig = {
      ...eventConfig,
      projectSubmissionEnabled: !eventConfig.projectSubmissionEnabled,
    };
    const res = await saveEventConfig(actorEmail, nextCfg);
    setEventConfig(nextCfg);
    setStatusMsg(res.message);
    setTogglingForm(false);
  };

  const stats = useMemo(() => {
    const total = teams.length;
    const checkedIn = teams.filter((t) => t.checkedIn).length;
    const psLocked = teams.filter((t) => t.problemStatementLocked).length;
    const submitted = teams.filter(hasProjectSubmission).length;
    const missingAfterLock = teams.filter(
      (t) => t.problemStatementLocked && !hasProjectSubmission(t)
    ).length;
    const pct = psLocked > 0 ? Math.min(100, Math.round((submitted / psLocked) * 100)) : 0;
    return { total, checkedIn, psLocked, submitted, missingAfterLock, pct };
  }, [teams]);

  const evalRoundsByTeam = useMemo(() => {
    const map: Record<string, Set<string>> = {};
    allScores.forEach((s) => {
      const tid = String(s?.teamId || '').toUpperCase();
      if (!tid) return;
      if (!map[tid]) map[tid] = new Set();
      map[tid].add(normalizeEvaluationRound(s.round));
    });
    return map;
  }, [allScores]);

  const configuredRounds = useMemo(
    () => normalizeEvaluationRounds(eventConfig?.evaluationRounds),
    [eventConfig?.evaluationRounds]
  );

  const trackerRows = useMemo(() => {
    return teams.map((team) => {
      const tid = String(team?.teamId || '').toUpperCase();
      const att = Boolean(team.checkedIn);
      const ps = Boolean(team.problemStatementLocked);
      const sub = hasProjectSubmission(team);
      const scoredRounds = evalRoundsByTeam[tid] || new Set<string>();
      const evaluated = scoredRounds.size > 0;
      const fb = feedbackIds.has(tid);
      const certIssued = team.certificateStatus === 'issued';
      const missing: string[] = [];
      if (!att) missing.push('Attendance');
      if (!ps) missing.push('PS Lock');
      if (eventConfig?.projectSubmissionEnabled && !sub) missing.push('Project');
      if (!evaluated) missing.push('Evaluation');
      if (!fb) missing.push('Feedback');

      const totalSteps = eventConfig?.projectSubmissionEnabled ? 5 : 4;
      const doneSteps = totalSteps - missing.length;
      return {
        team,
        att,
        ps,
        sub,
        scoredRounds,
        evaluated,
        fb,
        certIssued,
        missing,
        doneSteps,
        totalSteps,
        isComplete: missing.length === 0,
      };
    });
  }, [teams, evalRoundsByTeam, feedbackIds, eventConfig?.projectSubmissionEnabled]);

  const trackerStats = useMemo(() => {
    const checkedIn = trackerRows.filter((r) => r.att);
    return {
      complete: trackerRows.filter((r) => r.isComplete).length,
      needAtt: trackerRows.filter((r) => !r.att).length,
      needPs: checkedIn.filter((r) => !r.ps).length,
      needSub: checkedIn.filter((r) => !r.sub).length,
      needEval: checkedIn.filter((r) => r.ps && !r.evaluated).length,
      needFb: checkedIn.filter((r) => !r.fb).length,
    };
  }, [trackerRows]);

  const filteredTrackerRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return trackerRows
      .filter((r) => {
        if (trackerFilter === 'complete' && !r.isComplete) return false;
        if (trackerFilter === 'need_att' && r.att) return false;
        if (trackerFilter === 'need_ps' && (!r.att || r.ps)) return false;
        if (trackerFilter === 'need_sub' && (!r.att || r.sub)) return false;
        if (trackerFilter === 'need_eval' && (!r.att || !r.ps || r.evaluated)) return false;
        if (trackerFilter === 'need_fb' && (!r.att || r.fb)) return false;
        if (!q) return true;
        return (
          r.team.teamName.toLowerCase().includes(q) ||
          r.team.teamId.toLowerCase().includes(q) ||
          r.team.leaderName.toLowerCase().includes(q) ||
          r.team.leaderEmail.toLowerCase().includes(q) ||
          (r.team.leaderPhone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.missing.length - b.missing.length || a.team.teamName.localeCompare(b.team.teamName));
  }, [trackerRows, trackerFilter, search]);

  const filteredTeams = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...teams]
      .filter((t) => {
        const sub = hasProjectSubmission(t);
        if (filterMode === 'submitted' && !sub) return false;
        if (filterMode === 'missing' && !(t.problemStatementLocked && !sub)) return false;
        if (filterMode === 'not_locked' && t.problemStatementLocked) return false;
        if (!q) return true;
        return (
          t.teamName.toLowerCase().includes(q) ||
          t.teamId.toLowerCase().includes(q) ||
          t.leaderName.toLowerCase().includes(q) ||
          t.leaderEmail.toLowerCase().includes(q) ||
          (t.leaderPhone || '').toLowerCase().includes(q) ||
          (t.problemStatement || '').toLowerCase().includes(q) ||
          (t.submissionTechStack || '').toLowerCase().includes(q) ||
          (t.submissionSummary || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aSub = hasProjectSubmission(a) ? 0 : 1;
        const bSub = hasProjectSubmission(b) ? 0 : 1;
        if (aSub !== bSub) return aSub - bSub;
        const aLock = a.problemStatementLocked ? 0 : 1;
        const bLock = b.problemStatementLocked ? 0 : 1;
        if (aLock !== bLock) return aLock - bLock;
        if (a.submittedAt && b.submittedAt) {
          return new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime();
        }
        return a.teamName.localeCompare(b.teamName);
      });
  }, [teams, filterMode, search]);

  const copyFilteredEmails = async (list: TeamTicket[], key: string) => {
    const text = Array.from(new Set(list.map((t) => t.leaderEmail.trim()).filter(Boolean))).join(', ');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 2000);
    } catch {}
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setStatusMsg(null);
    try {
      const [live, cfg] = await Promise.all([
        listTeamsFromSupabase(),
        fetchEventConfig(true),
      ]);
      setEventConfig(cfg);
      setDeadline(cfg.submissionDeadline || '');
      if (live.length > 0 && onRefreshTeams) {
        onRefreshTeams(live);
        setStatusMsg(`Synced ${live.length} teams from Supabase.`);
      } else {
        setStatusMsg('No live changes returned.');
      }
      if (hubView === 'tracker' || trackerLoaded) {
        await loadTrackerData(true);
      }
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to refresh submissions.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleClearSubmission = async (team: TeamTicket) => {
    setBusyId(team.teamId);
    setStatusMsg(null);
    const res = await clearTeamSubmission(actorEmail, team.teamId);
    setBusyId(null);
    setStatusMsg(res.message);
    if (res.ok && onRefreshTeams) {
      onRefreshTeams(
        teams.map((t) =>
          t.teamId === team.teamId
            ? {
                ...t,
                submissionRepoUrl: undefined,
                submissionDemoUrl: undefined,
                submissionDeckUrl: undefined,
                submissionSummary: undefined,
                submissionTechStack: undefined,
                submittedAt: undefined,
              }
            : t
        )
      );
    }
  };

  const handleToggleEditAccess = async (team: TeamTicket) => {
    const next = !team.submissionEditUnlocked;
    setBusyId(team.teamId);
    setStatusMsg(null);
    const res = await setTeamSubmissionEditAccess(actorEmail, team.teamId, next);
    setBusyId(null);
    setStatusMsg(res.message);
    if (res.ok && onRefreshTeams) {
      onRefreshTeams(
        teams.map((t) =>
          t.teamId === team.teamId ? { ...t, submissionEditUnlocked: next } : t
        )
      );
    }
  };

  const handleExportCsv = () => {
    if (hubView === 'tracker') {
      const headers = [
        'Pass ID',
        'Team Name',
        'College',
        'Leader Name',
        'Leader Email',
        'Leader Phone',
        'Attendance',
        'PS Locked',
        'Project Submitted',
        'Rounds Evaluated',
        'Feedback Submitted',
        'Certificate Status',
        'Missing Items',
      ];
      const rows = filteredTrackerRows.map((r) =>
        [
          r.team.teamId,
          r.team.teamName,
          r.team.college,
          r.team.leaderName,
          r.team.leaderEmail,
          r.team.leaderPhone || '',
          r.att ? 'YES' : 'PENDING',
          r.ps ? 'YES' : 'PENDING',
          r.sub ? 'SUBMITTED' : 'PENDING',
          Array.from(r.scoredRounds).join(' / ') || 'NONE',
          r.fb ? 'SUBMITTED' : 'PENDING',
          r.team.certificateStatus || 'pending',
          r.missing.join('; ') || 'ALL DONE',
        ]
          .map(csvSafeCell)
          .join(',')
      );
      const blob = new Blob([[headers.map(csvSafeCell).join(','), ...rows].join('\r\n')], {
        type: 'text/csv;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `crispr26-all-stages-tracker-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    const headers = [
      'Pass ID',
      'Team Name',
      'College',
      'Leader Name',
      'Leader Email',
      'Leader Phone',
      'Checked In',
      'Problem Statement',
      'PS Locked',
      'Submission Status',
      'Submitted At',
      'GitHub Repo URL',
      'Live Demo URL',
      'Pitch Deck URL',
      'Tech Stack',
      'Solution Summary',
    ];
    const rows = filteredTeams.map((t) =>
      [
        t.teamId,
        t.teamName,
        t.college,
        t.leaderName,
        t.leaderEmail,
        t.leaderPhone || '',
        t.checkedIn ? 'YES' : 'NO',
        t.problemStatement || '',
        t.problemStatementLocked ? 'YES' : 'NO',
        hasProjectSubmission(t) ? 'SUBMITTED' : t.problemStatementLocked ? 'MISSING' : 'NOT_LOCKED',
        t.submittedAt ? new Date(t.submittedAt).toLocaleString() : '',
        t.submissionRepoUrl || '',
        t.submissionDemoUrl || '',
        t.submissionDeckUrl || '',
        t.submissionTechStack || '',
        t.submissionSummary || '',
      ]
        .map(csvSafeCell)
        .join(',')
    );
    const blob = new Blob([[headers.map(csvSafeCell).join(','), ...rows].join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `crispr26-submissions-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="flex flex-col gap-3 bg-slate-900/75 border border-indigo-500/35 rounded-xl p-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 shrink-0">
              {hubView === 'tracker' ? (
                <ListChecks className="w-5 h-5" />
              ) : (
                <GitBranch className="w-5 h-5" />
              )}
            </div>
            <div>
              <h3 className="text-white font-semibold">
                {hubView === 'tracker'
                  ? 'All-Stages Submission & Completion Tracker'
                  : 'All Project Submissions & Status Hub'}
              </h3>
              <p className="text-xs text-slate-400">
                {hubView === 'tracker'
                  ? 'Single view of who completed vs. who still owes Attendance, PS Lock, Project, Evaluation, and Feedback.'
                  : 'Live Supabase view of every team\'s Problem Statement, GitHub Repo, Live Demo, Pitch Deck PDF, Tech Stack, and Summary.'}
                {hubView === 'projects' && deadline && (
                  <span
                    className={`ml-2 font-semibold ${
                      isSubmissionWindowClosed(deadline) ? 'text-rose-300' : 'text-amber-300'
                    }`}
                  >
                    · Deadline: {new Date(deadline).toLocaleString()} (
                    {isSubmissionWindowClosed(deadline) ? 'Closed' : 'Open'})
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {eventConfig && !isMainAdmin && (
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border ${
                  eventConfig.projectSubmissionEnabled
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                {eventConfig.projectSubmissionEnabled ? (
                  <Unlock className="w-3.5 h-3.5" />
                ) : (
                  <Lock className="w-3.5 h-3.5" />
                )}
                {eventConfig.projectSubmissionEnabled ? 'Online Form: ON' : 'Face-to-Face Mode'}
              </span>
            )}
            {eventConfig && isMainAdmin && (
              <button
                type="button"
                disabled={togglingForm}
                onClick={() => void handleToggleSubmissionForm()}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border cursor-pointer disabled:opacity-50 ${
                  eventConfig.projectSubmissionEnabled
                    ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/40'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-600'
                }`}
                title="Toggle whether teams see the online Project Submission Hub form in /#team"
              >
                {eventConfig.projectSubmissionEnabled ? (
                  <Unlock className="w-3.5 h-3.5" />
                ) : (
                  <Lock className="w-3.5 h-3.5" />
                )}
                {eventConfig.projectSubmissionEnabled
                  ? 'Online Form: ON'
                  : 'Online Form: OFF · Enable'}
              </button>
            )}
            <button
              type="button"
              disabled={refreshing || trackerLoading}
              onClick={() => void handleRefresh()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing || trackerLoading ? 'animate-spin' : ''}`}
              />
              Refresh Live
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        {/* Sub-view Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setHubView('projects')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                hubView === 'projects'
                  ? 'bg-indigo-500/25 text-indigo-200 border-indigo-400/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              Project Submissions ({stats.submitted}/{stats.psLocked})
            </button>
            <button
              type="button"
              onClick={() => setHubView('tracker')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                hubView === 'tracker'
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5" />
              All-Stages Tracker (PS · Sub · Eval · Feedback)
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              void copyFilteredEmails(
                hubView === 'tracker' ? filteredTrackerRows.map((r) => r.team) : filteredTeams,
                'filtered'
              )
            }
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-cyan-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
          >
            {copiedKey === 'filtered' ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copiedKey === 'filtered' ? 'Copied Filtered Emails!' : 'Copy Filtered Emails'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
          {statusMsg}
        </div>
      )}

      {hubView === 'tracker' ? (
        <div className="space-y-3">
          {/* Tracker Filter Pills */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {(
                [
                  ['all', `All (${teams.length})`, 'bg-slate-800 text-white border-slate-600'],
                  ['complete', `All Done (${trackerStats.complete})`, 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'],
                  ['need_att', `Need Att (${trackerStats.needAtt})`, 'bg-slate-800 text-amber-200 border-amber-400/40'],
                  ['need_ps', `Need PS Lock (${trackerStats.needPs})`, 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'],
                  ['need_sub', `Need Project (${trackerStats.needSub})`, 'bg-indigo-500/20 text-indigo-200 border-indigo-400/50'],
                  ['need_eval', `Need Marks (${trackerStats.needEval})`, 'bg-purple-500/20 text-purple-200 border-purple-400/50'],
                  ['need_fb', `Need Feedback (${trackerStats.needFb})`, 'bg-amber-500/20 text-amber-200 border-amber-400/50'],
                ] as const
              ).map(([key, label, activeCls]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTrackerFilter(key)}
                  className={`px-2.5 py-1.5 rounded-lg font-semibold border cursor-pointer ${
                    trackerFilter === key
                      ? activeCls
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search team or phone..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-950/80 border border-slate-700 rounded-lg text-white"
              />
            </div>
          </div>

          <div className="overflow-x-auto mobile-scroll-x bg-slate-900/60 border border-slate-800 rounded-xl">
            <table className="w-full min-w-[820px] text-left text-xs">
              <thead className="bg-slate-950/85 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-3">Team &amp; Leader Contact</th>
                  <th className="px-2 py-3 text-center">1. Att</th>
                  <th className="px-2 py-3 text-center">2. PS Lock</th>
                  <th className="px-2 py-3 text-center">3. Project</th>
                  <th className="px-2 py-3 text-center">4. Eval</th>
                  <th className="px-2 py-3 text-center">5. Feedback</th>
                  <th className="px-2 py-3 text-center">6. Cert</th>
                  <th className="px-4 py-3">Missing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {trackerLoading && !trackerLoaded ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      Loading live feedback &amp; evaluation statuses...
                    </td>
                  </tr>
                ) : filteredTrackerRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      No teams match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredTrackerRows.map((r) => (
                    <tr
                      key={r.team.teamId}
                      className={r.isComplete ? 'bg-emerald-950/15 hover:bg-emerald-950/25' : 'hover:bg-slate-800/40'}
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-bold text-white">{r.team.teamName}</div>
                        <div className="font-mono text-[10px] text-orange-300">{r.team.teamId}</div>
                        <div className="text-[10px] text-slate-400 flex flex-wrap items-center gap-2 mt-0.5">
                          <span>{r.team.leaderName}</span>
                          {r.team.leaderPhone && (
                            <a
                              href={`tel:${r.team.leaderPhone.replace(/[^+\d]/g, '')}`}
                              className="inline-flex items-center gap-0.5 text-emerald-300 hover:underline font-mono"
                            >
                              <Phone className="w-2.5 h-2.5" />
                              {r.team.leaderPhone}
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-2.5 text-center">
                        <span className={r.att ? 'text-emerald-300 font-bold' : 'text-amber-300'}>
                          {r.att ? '✓' : 'Pending'}
                        </span>
                      </td>
                      <td className="px-2 py-2.5 text-center">
                        <span className={r.ps ? 'text-cyan-300 font-bold' : 'text-amber-300'}>
                          {r.ps ? '✓' : 'Pending'}
                        </span>
                      </td>
                      <td className="px-2 py-2.5 text-center">
                        <span className={r.sub ? 'text-indigo-300 font-bold' : 'text-slate-500'}>
                          {r.sub ? '✓' : eventConfig?.projectSubmissionEnabled ? 'Pending' : '—'}
                        </span>
                      </td>
                      <td className="px-2 py-2.5 text-center">
                        {r.evaluated ? (
                          <span className="text-purple-200 font-mono text-[10px] font-bold">
                            {configuredRounds
                              .filter((rd) => r.scoredRounds.has(rd.id))
                              .map((rd) => rd.id.replace('round', 'R'))
                              .join(' · ') || '✓'}
                          </span>
                        ) : (
                          <span className="text-amber-300">Pending</span>
                        )}
                      </td>
                      <td className="px-2 py-2.5 text-center">
                        <span className={r.fb ? 'text-emerald-300 font-bold' : 'text-amber-300'}>
                          {r.fb ? '✓' : 'Pending'}
                        </span>
                      </td>
                      <td className="px-2 py-2.5 text-center">
                        <span
                          className={
                            r.certIssued
                              ? 'text-emerald-300 font-bold'
                              : r.fb && r.att
                                ? 'text-cyan-300'
                                : 'text-slate-500'
                          }
                        >
                          {r.certIssued ? 'Sent ✓' : r.fb && r.att ? 'Ready' : 'Locked'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        {r.isComplete ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                            <CheckCircle2 className="w-3 h-3" /> All Done
                          </span>
                        ) : (
                          <span className="text-[11px] text-amber-200">{r.missing.join(', ')}</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3">
              <div className="text-slate-400">Total Teams</div>
              <div className="text-xl font-bold text-white mt-0.5">{stats.total}</div>
            </div>
            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3">
              <div className="text-slate-400">Checked In</div>
              <div className="text-xl font-bold text-emerald-300 mt-0.5">{stats.checkedIn}</div>
            </div>
            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3">
              <div className="text-slate-400">PS Locked</div>
              <div className="text-xl font-bold text-cyan-300 mt-0.5">{stats.psLocked}</div>
            </div>
            <div className="bg-indigo-950/40 border border-indigo-500/40 rounded-xl p-3">
              <div className="text-indigo-200">Submitted ✓</div>
              <div className="text-xl font-bold text-indigo-300 mt-0.5">
                {stats.submitted}{' '}
                <span className="text-xs font-mono text-indigo-200/80">({stats.pct}%)</span>
              </div>
            </div>
            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3 col-span-2 sm:col-span-1">
              <div className="text-slate-400">Awaiting (PS Locked)</div>
              <div className="text-xl font-bold text-amber-300 mt-0.5">{stats.missingAfterLock}</div>
            </div>
          </div>

          {/* Filter & Search Toolbar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', `All (${stats.total})`],
                  ['submitted', `Submitted (${stats.submitted})`],
                  ['missing', `Awaiting (${stats.missingAfterLock})`],
                  ['not_locked', `No PS Lock (${stats.total - stats.psLocked})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilterMode(key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                    filterMode === key
                      ? 'bg-indigo-500/25 text-indigo-200 border-indigo-400/50'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search team, PS, phone, stack..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-950/80 border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-indigo-400"
              />
            </div>
          </div>

          {/* Unified Submissions Table */}
          <div className="overflow-x-auto mobile-scroll-x bg-slate-900/60 border border-slate-800 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/85 text-slate-400 uppercase text-[10px] tracking-wider">
                <tr>
                  <th className="px-4 py-3">Team &amp; Leader</th>
                  <th className="px-4 py-3">Status Pipeline</th>
                  <th className="px-4 py-3">Problem Statement</th>
                  <th className="px-4 py-3">Project Links &amp; Deck</th>
                  <th className="px-4 py-3">Tech Stack &amp; Summary</th>
                  <th className="px-4 py-3 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filteredTeams.slice(0, visibleLimit).map((team) => {
                  const submitted = hasProjectSubmission(team);
                  return (
                    <tr
                      key={team.teamId}
                      className={
                        submitted
                          ? 'bg-indigo-950/15 hover:bg-indigo-950/25'
                          : 'hover:bg-slate-800/40'
                      }
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="font-bold text-white">{team.teamName}</div>
                        <div className="font-mono text-[11px] text-orange-300">{team.teamId}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">{team.leaderName}</div>
                        <div className="text-[10px] text-slate-500 truncate max-w-[180px]">
                          {team.leaderEmail}
                        </div>
                        {team.leaderPhone && (
                          <a
                            href={`tel:${team.leaderPhone.replace(/[^+\d]/g, '')}`}
                            className="inline-flex items-center gap-1 text-[10px] text-emerald-300 hover:underline font-mono mt-0.5"
                          >
                            <Phone className="w-2.5 h-2.5" />
                            {team.leaderPhone}
                          </a>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top whitespace-nowrap space-y-1">
                        <div>
                          {submitted ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                              <CheckCircle2 className="w-3 h-3" /> Submitted
                            </span>
                          ) : team.problemStatementLocked ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                              <Clock className="w-3 h-3" /> Awaiting Submission
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-400 border border-slate-700">
                              <AlertCircle className="w-3 h-3" /> Need PS Lock
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 text-[10px]">
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              team.checkedIn
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-slate-800 text-slate-500'
                            }`}
                          >
                            Att {team.checkedIn ? '✓' : '✗'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              team.problemStatementLocked
                                ? 'bg-cyan-500/15 text-cyan-300'
                                : 'bg-slate-800 text-slate-500'
                            }`}
                          >
                            <Lock className="w-2.5 h-2.5 inline mr-0.5" />
                            PS {team.problemStatementLocked ? '✓' : '✗'}
                          </span>
                        </div>
                        {team.submittedAt && (
                          <div className="text-[10px] text-slate-400 font-mono">
                            {new Date(team.submittedAt).toLocaleString()}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top max-w-[220px]">
                        {team.problemStatement ? (
                          <div className="text-cyan-200 font-medium">{team.problemStatement}</div>
                        ) : (
                          <span className="text-slate-500 italic">Not locked yet</span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top">
                        {submitted ? (() => {
                          const repoHref = safeExternalUrl(team.submissionRepoUrl);
                          const demoHref = safeExternalUrl(team.submissionDemoUrl);
                          const deckHref = safeExternalUrl(team.submissionDeckUrl);
                          const deckPrivate = !deckHref && isPrivateStoragePath(team.submissionDeckUrl);
                          return (
                            <div className="flex flex-wrap gap-1.5">
                              {repoHref && (
                                <a
                                  href={repoHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 font-semibold"
                                >
                                  <GitBranch className="w-3 h-3" /> Repo
                                </a>
                              )}
                              {demoHref && (
                                <a
                                  href={demoHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-semibold"
                                >
                                  <Globe className="w-3 h-3" /> Demo
                                </a>
                              )}
                              {deckHref && (
                                <a
                                  href={deckHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-semibold"
                                >
                                  <FileText className="w-3 h-3" /> Pitch Deck
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              )}
                              {deckPrivate && (
                                <button
                                  type="button"
                                  disabled={openingDeckId === team.teamId}
                                  onClick={() => void handleOpenPrivateDeck(team.teamId, team.submissionDeckUrl!)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  <FileText className="w-3 h-3" />
                                  {openingDeckId === team.teamId ? 'Opening...' : 'Pitch Deck'}
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </button>
                              )}
                              {!repoHref && !demoHref && !deckHref && !deckPrivate && (
                                <span className="text-slate-500 italic">No valid URLs attached</span>
                              )}
                            </div>
                          );
                        })() : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top max-w-[260px] space-y-1">
                        {team.submissionTechStack && (
                          <div className="inline-block px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 text-[10px] font-mono">
                            {team.submissionTechStack}
                          </div>
                        )}
                        {team.submissionSummary ? (
                          <div className="text-slate-300 whitespace-pre-wrap break-words">
                            {team.submissionSummary}
                          </div>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          {canEvaluate && onEvaluateTeam && (
                            <button
                              type="button"
                              disabled={!team.checkedIn || !team.problemStatementLocked}
                              onClick={() => onEvaluateTeam(team)}
                              title={
                                !team.checkedIn || !team.problemStatementLocked
                                  ? 'Requires Attendance Check-In + Locked Problem Statement'
                                  : 'Enter / view marks for this team'
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-[11px] font-semibold cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5" />
                              Marks
                            </button>
                          )}
                          {isMainAdmin && (
                            <>
                              <button
                                type="button"
                                disabled={busyId === team.teamId}
                                onClick={() => void handleToggleEditAccess(team)}
                                title={
                                  team.submissionEditUnlocked
                                    ? 'Lock team submission editing'
                                    : 'Grant team permission to edit submission (even after deadline)'
                                }
                                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer disabled:opacity-40 ${
                                  team.submissionEditUnlocked
                                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                    : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border-amber-500/30'
                                }`}
                              >
                                {team.submissionEditUnlocked ? (
                                  <Unlock className="w-3 h-3" />
                                ) : (
                                  <Lock className="w-3 h-3" />
                                )}
                                {team.submissionEditUnlocked ? 'Edit Open' : 'Allow Edit'}
                              </button>
                              {hasProjectSubmission(team) && (
                                <button
                                  type="button"
                                  disabled={busyId === team.teamId}
                                  onClick={() => void handleClearSubmission(team)}
                                  title="Clear / delete this team's submission"
                                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Clear
                                </button>
                              )}
                            </>
                          )}
                          {onOpenTeamDetails && (
                            <button
                              type="button"
                              onClick={() => onOpenTeamDetails(team)}
                              className="px-2.5 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-200 border border-stone-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Details
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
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
                {filteredTeams.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No teams match this filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
