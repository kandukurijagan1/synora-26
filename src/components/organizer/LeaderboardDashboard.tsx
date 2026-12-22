import React, { useMemo, useState } from 'react';
import { Trophy, Download, Search, Sparkles, ChevronDown, ChevronUp, Lock, Unlock, ExternalLink } from 'lucide-react';
import { TeamTicket } from '../../types';
import { JudgeScoreEntry, unlockSingleJudgeScore } from '../../services/supabaseApi';

interface LeaderboardDashboardProps {
  teams: TeamTicket[];
  allEntries: JudgeScoreEntry[];
  actorEmail: string;
  isMainAdmin: boolean;
  onUnlocked: (teamId: string, judgeEmail: string) => void;
}

interface AggregatedTeamRow {
  team: TeamTicket;
  entries: JudgeScoreEntry[];
  judgeCount: number;
  avgInnov: number;
  avgExec: number;
  avgPitch: number;
  avgImpact: number;
  avgTotal: number;
}

export const LeaderboardDashboard: React.FC<LeaderboardDashboardProps> = ({
  teams,
  allEntries,
  actorEmail,
  isMainAdmin,
  onUnlocked,
}) => {
  const [search, setSearch] = useState('');
  const [psFilter, setPsFilter] = useState('all');
  const [expandedTeamId, setExpandedTeamId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const entriesByTeam = useMemo(() => {
    const map: Record<string, JudgeScoreEntry[]> = {};
    allEntries.forEach((e) => {
      if (!map[e.teamId]) map[e.teamId] = [];
      map[e.teamId].push(e);
    });
    return map;
  }, [allEntries]);

  const problemStatements = useMemo(() => {
    const set = new Set<string>();
    teams.forEach((t) => {
      if (t.problemStatement) set.add(t.problemStatement);
    });
    return Array.from(set).sort();
  }, [teams]);

  const rankedRows: AggregatedTeamRow[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = teams.filter((t) => {
      if (psFilter !== 'all' && t.problemStatement !== psFilter) return false;
      if (!q) return true;
      return (
        t.teamName.toLowerCase().includes(q) ||
        t.teamId.toLowerCase().includes(q) ||
        (t.problemStatement || '').toLowerCase().includes(q) ||
        t.college.toLowerCase().includes(q)
      );
    });

    const rows = filtered.map((team) => {
      const entries = entriesByTeam[team.teamId] || [];
      const n = entries.length;
      const round1 = (val: number) => Math.round(val * 10) / 10;
      const avg = (fn: (e: JudgeScoreEntry) => number) =>
        n > 0 ? round1(entries.reduce((s, e) => s + fn(e), 0) / n) : 0;

      return {
        team,
        entries,
        judgeCount: n,
        avgInnov: avg((e) => e.innovation),
        avgExec: avg((e) => e.execution),
        avgPitch: avg((e) => e.presentation),
        avgImpact: avg((e) => e.impact),
        avgTotal: avg((e) => e.totalScore),
      };
    });

    return rows.sort((a, b) => {
      if (a.judgeCount === 0 && b.judgeCount > 0) return 1;
      if (b.judgeCount === 0 && a.judgeCount > 0) return -1;
      if (b.avgTotal !== a.avgTotal) return b.avgTotal - a.avgTotal;
      return a.team.teamName.localeCompare(b.team.teamName);
    });
  }, [teams, entriesByTeam, psFilter, search]);

  const topThree = useMemo(
    () => rankedRows.filter((r) => r.judgeCount > 0).slice(0, 3),
    [rankedRows]
  );

  const handleUnlock = async (teamId: string, judgeEmail: string) => {
    const res = await unlockSingleJudgeScore(actorEmail, teamId, judgeEmail);
    setStatusMsg(res.message);
    if (res.ok) {
      onUnlocked(teamId, judgeEmail);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Rank',
      'Team ID',
      'Team Name',
      'College',
      'Problem Statement',
      'Judges Count',
      'Avg Innovation',
      'Avg Execution',
      'Avg Presentation',
      'Avg Impact',
      'Final Average (100)',
      'Per-Judge Breakdown',
    ];
    const rows = rankedRows.map((r, idx) => {
      const breakdown = r.entries
        .map((e) => `${e.judgeEmail}: ${e.totalScore}/100`)
        .join(' | ');
      return [
        idx + 1,
        r.team.teamId,
        r.team.teamName,
        r.team.college,
        r.team.problemStatement || '',
        r.judgeCount,
        r.judgeCount > 0 ? r.avgInnov : '',
        r.judgeCount > 0 ? r.avgExec : '',
        r.judgeCount > 0 ? r.avgPitch : '',
        r.judgeCount > 0 ? r.avgImpact : '',
        r.judgeCount > 0 ? r.avgTotal : '',
        breakdown,
      ]
        .map((val) => `"${String(val).replace(/"/g, '""')}"`)
        .join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'synora26-multi-judge-leaderboard.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/70 border border-amber-500/30 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-amber-500/15 text-amber-400">
            <Trophy className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold flex items-center gap-2">
              Aggregated Multi-Judge Leaderboard
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <Sparkles className="w-3 h-3" /> Live Panel Average
              </span>
            </h3>
            <p className="text-xs text-slate-400">
              Automatically averages scores across all judges and ranks highest to lowest.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={psFilter}
            onChange={(e) => setPsFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg text-xs bg-slate-950 text-slate-200 border border-slate-700 max-w-[200px]"
          >
            <option value="all">All Problem Statements</option>
            {problemStatements.map((ps) => (
              <option key={ps} value={ps}>
                {ps}
              </option>
            ))}
          </select>

          <div className="relative w-48">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search team or PS..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white"
            />
          </div>

          <button
            type="button"
            onClick={() =>
              window.open(`${window.location.origin}${window.location.pathname}#stage`, '_blank')
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/40 text-xs font-semibold"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Projector (#stage)
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-xs font-semibold"
          >
            <Download className="w-3.5 h-3.5" />
            Export Results
          </button>
        </div>
      </div>

      {topThree.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {topThree.map((row, idx) => {
            const medals = ['🥇 1st Place', '🥈 2nd Place', '🥉 3rd Place'];
            return (
              <div
                key={row.team.teamId}
                className="bg-slate-900/80 border border-amber-500/30 rounded-xl p-4 flex items-center justify-between"
              >
                <div>
                  <div className="text-xs font-semibold text-amber-300">{medals[idx]}</div>
                  <div className="text-white font-bold mt-0.5">{row.team.teamName}</div>
                  <div className="text-[11px] text-slate-400">
                    {row.judgeCount} Judge{row.judgeCount > 1 ? 's' : ''} evaluated
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-2xl font-extrabold text-cyan-300">{row.avgTotal}</div>
                  <div className="text-[11px] text-slate-400">/ 100 avg</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {statusMsg && (
        <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
          {statusMsg}
        </div>
      )}

      <div className="overflow-x-auto bg-slate-900/60 border border-slate-800 rounded-xl">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-950/80 text-slate-400 text-xs uppercase">
            <tr>
              <th className="px-4 py-3">Rank</th>
              <th className="px-4 py-3">Team & PS</th>
              <th className="px-3 py-3 text-center">Judges</th>
              <th className="px-3 py-3 text-center">Avg Innov</th>
              <th className="px-3 py-3 text-center">Avg Exec</th>
              <th className="px-3 py-3 text-center">Avg Pitch</th>
              <th className="px-3 py-3 text-center">Avg Impact</th>
              <th className="px-4 py-3 text-center">Panel Avg (100)</th>
              <th className="px-4 py-3 text-right">Breakdown</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {rankedRows.map((row, idx) => {
              const isExpanded = expandedTeamId === row.team.teamId;
              const isTop3 = idx < 3 && row.judgeCount > 0;

              return (
                <React.Fragment key={row.team.teamId}>
                  <tr className="hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-bold">
                      <span
                        className={
                          isTop3
                            ? 'inline-flex items-center justify-center w-7 h-7 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/40'
                            : 'text-slate-400'
                        }
                      >
                        #{idx + 1}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-white">{row.team.teamName}</div>
                      <div className="text-xs text-cyan-300/90 max-w-[260px] truncate">
                        {row.team.problemStatement || 'PS not locked'}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-center">
                      <span className="px-2 py-0.5 rounded-full text-xs bg-slate-800 text-slate-300">
                        {row.judgeCount}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-center text-slate-300">
                      {row.judgeCount > 0 ? row.avgInnov : '—'}
                    </td>
                    <td className="px-3 py-3 text-center text-slate-300">
                      {row.judgeCount > 0 ? row.avgExec : '—'}
                    </td>
                    <td className="px-3 py-3 text-center text-slate-300">
                      {row.judgeCount > 0 ? row.avgPitch : '—'}
                    </td>
                    <td className="px-3 py-3 text-center text-slate-300">
                      {row.judgeCount > 0 ? row.avgImpact : '—'}
                    </td>
                    <td className="px-4 py-3 text-center font-bold text-cyan-300">
                      {row.judgeCount > 0 ? row.avgTotal : 'Pending'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {row.judgeCount > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTeamId(isExpanded ? null : row.team.teamId)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs"
                        >
                          {isExpanded ? (
                            <>
                              Hide <ChevronUp className="w-3.5 h-3.5" />
                            </>
                          ) : (
                            <>
                              View ({row.judgeCount}) <ChevronDown className="w-3.5 h-3.5" />
                            </>
                          )}
                        </button>
                      ) : (
                        <span className="text-xs text-slate-500">No marks</span>
                      )}
                    </td>
                  </tr>

                  {isExpanded && (
                    <tr className="bg-slate-950/70">
                      <td colSpan={9} className="px-4 py-3">
                        <div className="space-y-2">
                          <div className="text-[11px] uppercase text-slate-400 font-semibold">
                            Individual Judge Evaluations for {row.team.teamName}
                          </div>
                          {row.entries.map((entry) => (
                            <div
                              key={entry.judgeEmail}
                              className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs"
                            >
                              <div>
                                <span className="text-cyan-300 font-semibold">
                                  {entry.judgeEmail}
                                </span>
                                <span className="text-slate-400 ml-2">
                                  (Innov: {entry.innovation} · Exec: {entry.execution} · Pitch:{' '}
                                  {entry.presentation} · Impact: {entry.impact})
                                </span>
                                {entry.remarks && (
                                  <div className="text-slate-400 italic mt-0.5">
                                    "{entry.remarks}"
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-white">
                                  {entry.totalScore} / 100
                                </span>
                                {entry.locked ? (
                                  <>
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                      <Lock className="w-3 h-3" /> Locked
                                    </span>
                                    {isMainAdmin && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleUnlock(row.team.teamId, entry.judgeEmail)
                                        }
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30"
                                      >
                                        <Unlock className="w-3 h-3" /> Allow Edit
                                      </button>
                                    )}
                                  </>
                                ) : (
                                  <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">
                                    Unlocked for Edit
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
