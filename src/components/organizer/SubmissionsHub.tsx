import React, { useMemo, useState } from 'react';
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
} from 'lucide-react';
import { EventConfig, TeamTicket } from '../../types';
import { listTeamsFromSupabase } from '../../services/supabaseApi';
import {
  clearTeamSubmission,
  fetchEventConfig,
  isSubmissionWindowClosed,
  saveEventConfig,
  setTeamSubmissionEditAccess,
} from '../../services/platformService';

interface SubmissionsHubProps {
  teams: TeamTicket[];
  canEvaluate?: boolean;
  isMainAdmin?: boolean;
  actorEmail?: string;
  onEvaluateTeam?: (team: TeamTicket) => void;
  onRefreshTeams?: (fresh: TeamTicket[]) => void;
  onOpenTeamDetails?: (team: TeamTicket) => void;
}

export const hasProjectSubmission = (t: TeamTicket): boolean =>
  Boolean(
    t.submittedAt ||
      t.submissionRepoUrl ||
      t.submissionDemoUrl ||
      t.submissionDeckUrl ||
      t.submissionSummary
  );

export const SubmissionsHub: React.FC<SubmissionsHubProps> = ({
  teams,
  canEvaluate = false,
  isMainAdmin = false,
  actorEmail = '',
  onEvaluateTeam,
  onRefreshTeams,
  onOpenTeamDetails,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'submitted' | 'missing' | 'not_locked'>('all');
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<string>('');
  const [eventConfig, setEventConfig] = useState<EventConfig | null>(null);
  const [togglingForm, setTogglingForm] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  React.useEffect(() => {
    void fetchEventConfig(true).then((cfg) => {
      setEventConfig(cfg);
      setDeadline(cfg.submissionDeadline || '');
    });
  }, []);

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
    return { total, checkedIn, psLocked, submitted, missingAfterLock };
  }, [teams]);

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

  const handleRefresh = async () => {
    setRefreshing(true);
    setStatusMsg(null);
    try {
      const [live, cfg] = await Promise.all([
        listTeamsFromSupabase(),
        fetchEventConfig(true),
      ]);
      setDeadline(cfg.submissionDeadline || '');
      if (live.length > 0 && onRefreshTeams) {
        onRefreshTeams(live);
        setStatusMsg(`Synced ${live.length} teams from Supabase.`);
      } else {
        setStatusMsg('No live changes returned.');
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
    const rows = filteredTeams.map((t) => [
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
    ]);
    const csv = [headers, ...rows]
      .map((line) => line.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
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
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900/75 border border-indigo-500/35 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
            <GitBranch className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold">All Project Submissions &amp; Status Hub</h3>
            <p className="text-xs text-slate-400">
              Live Supabase view of every team&apos;s Problem Statement, GitHub Repo, Live Demo, Pitch Deck PDF, Tech Stack, and Summary.
              {deadline && (
                <span className={`ml-2 font-semibold ${isSubmissionWindowClosed(deadline) ? 'text-rose-300' : 'text-amber-300'}`}>
                  · Deadline: {new Date(deadline).toLocaleString()} ({isSubmissionWindowClosed(deadline) ? 'Closed' : 'Open'})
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
              {eventConfig.projectSubmissionEnabled ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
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
              {eventConfig.projectSubmissionEnabled ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
              {eventConfig.projectSubmissionEnabled
                ? 'Online Form: ON (Click to Turn Off)'
                : 'Online Form: OFF · Face-to-Face (Enable)'}
            </button>
          )}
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
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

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
          <div className="text-xl font-bold text-indigo-300 mt-0.5">{stats.submitted}</div>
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
            placeholder="Search team, PS, stack, summary..."
            className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-950/80 border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-indigo-400"
          />
        </div>
      </div>

      {statusMsg && (
        <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
          {statusMsg}
        </div>
      )}

      {/* Unified Submissions Table */}
      <div className="overflow-x-auto bg-slate-900/60 border border-slate-800 rounded-xl">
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
            {filteredTeams.map((team) => {
              const submitted = hasProjectSubmission(team);
              return (
                <tr
                  key={team.teamId}
                  className={submitted ? 'bg-indigo-950/15 hover:bg-indigo-950/25' : 'hover:bg-slate-800/40'}
                >
                  <td className="px-4 py-3 align-top">
                    <div className="font-bold text-white">{team.teamName}</div>
                    <div className="font-mono text-[11px] text-orange-300">{team.teamId}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{team.leaderName}</div>
                    <div className="text-[10px] text-slate-500 truncate max-w-[180px]">{team.leaderEmail}</div>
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
                          team.checkedIn ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-500'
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
                    {submitted ? (
                      <div className="flex flex-wrap gap-1.5">
                        {team.submissionRepoUrl && (
                          <a
                            href={team.submissionRepoUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 font-semibold"
                          >
                            <GitBranch className="w-3 h-3" /> Repo
                          </a>
                        )}
                        {team.submissionDemoUrl && (
                          <a
                            href={team.submissionDemoUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-semibold"
                          >
                            <Globe className="w-3 h-3" /> Demo
                          </a>
                        )}
                        {team.submissionDeckUrl && (
                          <a
                            href={team.submissionDeckUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-semibold"
                          >
                            <FileText className="w-3 h-3" /> Pitch Deck
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                        {!team.submissionRepoUrl &&
                          !team.submissionDemoUrl &&
                          !team.submissionDeckUrl && (
                            <span className="text-slate-500 italic">No URLs attached</span>
                          )}
                      </div>
                    ) : (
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
                            {team.submissionEditUnlocked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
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
    </div>
  );
};
