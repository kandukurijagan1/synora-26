import React, { useMemo, useState } from 'react';
import {
  Trophy,
  Download,
  Search,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Lock,
  Unlock,
  ExternalLink,
  AlertTriangle,
  Scale,
  Users,
  Award,
} from 'lucide-react';
import { EvaluationRoundConfig, EvaluationRoundId, TeamTicket } from '../../types';
import { JudgeScoreEntry, unlockSingleJudgeScore } from '../../services/supabaseApi';
import {
  DEFAULT_EVALUATION_ROUNDS,
  computeMultiRoundCumulative,
  getRoundMeta,
  getRoundShortLabel,
  normalizeEvaluationRound,
} from '../../utils/evaluationRounds';

interface LeaderboardDashboardProps {
  teams: TeamTicket[];
  allEntries: JudgeScoreEntry[];
  actorEmail: string;
  isMainAdmin: boolean;
  roundView?: EvaluationRoundId | 'overall';
  roundsConfig?: EvaluationRoundConfig[];
  onUnlocked: (teamId: string, judgeEmail: string, round?: EvaluationRoundId) => void;
}

interface JudgeCalibration {
  email: string;
  count: number;
  mean: number;
  stdDev: number;
  min: number;
  max: number;
  biasLabel: 'Strict' | 'Balanced' | 'Generous' | 'Pending';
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
  normalizedTotal: number;
  spread: number;
  highSpread: boolean;
  roundAverages: Record<string, number | null>;
  weightedStrict: number;
}

const HIGH_SPREAD_THRESHOLD = 20;

function csvSafeCell(value: unknown): string {
  const raw = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export const LeaderboardDashboard: React.FC<LeaderboardDashboardProps> = ({
  teams,
  allEntries,
  actorEmail,
  isMainAdmin,
  roundView = 'overall',
  roundsConfig = DEFAULT_EVALUATION_ROUNDS,
  onUnlocked,
}) => {
  const isOverall = roundView === 'overall';
  const [search, setSearch] = useState('');
  const [psFilter, setPsFilter] = useState('all');
  const [coverageFilter, setCoverageFilter] = useState<'all' | 'zero' | 'single' | 'multi' | 'flagged'>('all');
  const [rankingMode, setRankingMode] = useState<'raw' | 'normalized'>('raw');
  const [showCalibration, setShowCalibration] = useState(false);
  const [expandedTeamId, setExpandedTeamId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const scopedEntries = useMemo(
    () =>
      isOverall
        ? allEntries
        : allEntries.filter((e) => normalizeEvaluationRound(e.round) === roundView),
    [allEntries, isOverall, roundView]
  );

  const activeRounds = roundsConfig.length > 0 ? roundsConfig : DEFAULT_EVALUATION_ROUNDS;
  const lastRound = activeRounds[activeRounds.length - 1];
  const lastRoundSet = useMemo(
    () => new Set((lastRound?.shortlistedTeamIds || []).map((id) => String(id || '').toUpperCase()).filter(Boolean)),
    [lastRound]
  );
  const weightSummary = activeRounds.map((r) => `${r.weight}%`).join(' / ');
  const totalCols = isOverall ? activeRounds.length + 7 : 10;

  const entriesByTeam = useMemo(() => {
    const map: Record<string, JudgeScoreEntry[]> = {};
    scopedEntries.forEach((e) => {
      if (!map[e.teamId]) map[e.teamId] = [];
      map[e.teamId].push(e);
    });
    return map;
  }, [scopedEntries]);

  // Compute global panel stats & per-judge Z-score calibration to eliminate strict/generous judge bias
  const { globalMean, globalStd, judgeCalibrations, judgeStatsMap } = useMemo(() => {
    const allTotals = scopedEntries.map((e) => e.totalScore);
    const gMean =
      allTotals.length > 0 ? allTotals.reduce((s, x) => s + x, 0) / allTotals.length : 0;
    const gVar =
      allTotals.length > 1
        ? allTotals.reduce((s, x) => s + (x - gMean) ** 2, 0) / allTotals.length
        : 0;
    const gStd = Math.sqrt(gVar);

    const byJudge: Record<string, number[]> = {};
    scopedEntries.forEach((e) => {
      const k = e.judgeEmail.trim().toLowerCase();
      if (!byJudge[k]) byJudge[k] = [];
      byJudge[k].push(e.totalScore);
    });

    const statsMap: Record<string, JudgeCalibration> = {};
    const list: JudgeCalibration[] = Object.entries(byJudge).map(([email, scores]) => {
      const mean = scores.reduce((s, x) => s + x, 0) / scores.length;
      const variance =
        scores.length > 1 ? scores.reduce((s, x) => s + (x - mean) ** 2, 0) / scores.length : 0;
      const stdDev = Math.sqrt(variance);
      const diff = mean - gMean;
      const biasLabel: JudgeCalibration['biasLabel'] =
        scores.length < 2
          ? 'Pending'
          : diff <= -6
            ? 'Strict'
            : diff >= 6
              ? 'Generous'
              : 'Balanced';

      const cal: JudgeCalibration = {
        email,
        count: scores.length,
        mean: round1(mean),
        stdDev: round1(stdDev),
        min: Math.min(...scores),
        max: Math.max(...scores),
        biasLabel,
      };
      statsMap[email] = cal;
      return cal;
    });

    list.sort((a, b) => b.count - a.count || a.email.localeCompare(b.email));
    return {
      globalMean: gMean,
      globalStd: gStd,
      judgeCalibrations: list,
      judgeStatsMap: statsMap,
    };
  }, [scopedEntries]);

  const computeNormalizedScore = (entry: JudgeScoreEntry): number => {
    const cal = judgeStatsMap[entry.judgeEmail.trim().toLowerCase()];
    if (!cal || cal.count < 2 || cal.stdDev <= 0.01 || globalStd <= 0.01) {
      return entry.totalScore;
    }
    const z = (entry.totalScore - cal.mean) / cal.stdDev;
    return Math.max(0, Math.min(100, globalMean + z * globalStd));
  };

  const problemStatements = useMemo(() => {
    const set = new Set<string>();
    teams.forEach((t) => {
      if (t.problemStatementLocked && t.problemStatement) set.add(t.problemStatement);
    });
    return Array.from(set).sort();
  }, [teams]);

  const globalScoredRoundIds = useMemo(() => {
    const s = new Set<string>();
    allEntries.forEach((e) => {
      s.add(normalizeEvaluationRound(e.round));
    });
    return s;
  }, [allEntries]);

  const allAggregatedRows: AggregatedTeamRow[] = useMemo(() => {
    return teams.map((team) => {
      const entries = entriesByTeam[team.teamId] || [];
      const n = entries.length;
      const avg = (fn: (e: JudgeScoreEntry) => number) =>
        n > 0 ? round1(entries.reduce((s, e) => s + fn(e), 0) / n) : 0;
      const totals = entries.map((e) => e.totalScore);
      // Only compute judge-disagreement spread within a single round (avoid false cross-round growth flags)
      const spread = !isOverall && n >= 2 ? round1(Math.max(...totals) - Math.min(...totals)) : 0;
      const cum = computeMultiRoundCumulative(entries, activeRounds, globalScoredRoundIds);

      return {
        team,
        entries,
        judgeCount: n,
        avgInnov: avg((e) => e.innovation),
        avgExec: avg((e) => e.execution),
        avgPitch: avg((e) => e.presentation),
        avgImpact: avg((e) => e.impact),
        avgTotal: isOverall ? cum.weightedNormalized : avg((e) => e.totalScore),
        normalizedTotal: isOverall ? cum.weightedNormalized : avg(computeNormalizedScore),
        spread,
        highSpread: !isOverall && n >= 2 && spread >= HIGH_SPREAD_THRESHOLD,
        roundAverages: cum.roundAverages,
        weightedStrict: cum.weightedStrict,
      };
    });
  }, [teams, entriesByTeam, judgeStatsMap, globalMean, globalStd, isOverall, activeRounds, globalScoredRoundIds]);

  const coverageStats = useMemo(() => {
    let zero = 0;
    let single = 0;
    let multi = 0;
    let flagged = 0;
    allAggregatedRows.forEach((r) => {
      if (r.judgeCount === 0) zero += 1;
      else if (r.judgeCount === 1) single += 1;
      else multi += 1;
      if (r.highSpread) flagged += 1;
    });
    return { zero, single, multi, flagged };
  }, [allAggregatedRows]);

  const rankedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = allAggregatedRows.filter((r) => {
      if (psFilter !== 'all' && r.team.problemStatement !== psFilter) return false;
      if (coverageFilter === 'zero' && r.judgeCount !== 0) return false;
      if (coverageFilter === 'single' && r.judgeCount !== 1) return false;
      if (coverageFilter === 'multi' && r.judgeCount < 2) return false;
      if (coverageFilter === 'flagged' && !r.highSpread) return false;
      if (!q) return true;
      return (
        String(r.team.teamName || '').toLowerCase().includes(q) ||
        String(r.team.teamId || '').toLowerCase().includes(q) ||
        String(r.team.problemStatement || '').toLowerCase().includes(q) ||
        String(r.team.college || '').toLowerCase().includes(q)
      );
    });

    const primaryScore = (r: AggregatedTeamRow) =>
      rankingMode === 'normalized' ? r.normalizedTotal : r.avgTotal;

    // Deterministic tie-breaker: Final -> Execution -> Innovation -> Impact -> Judge Count -> Name
    return filtered.sort((a, b) => {
      if (a.judgeCount === 0 && b.judgeCount > 0) return 1;
      if (b.judgeCount === 0 && a.judgeCount > 0) return -1;
      if (primaryScore(a) !== primaryScore(b)) return primaryScore(b) - primaryScore(a);
      if (a.avgExec !== b.avgExec) return b.avgExec - a.avgExec;
      if (a.avgInnov !== b.avgInnov) return b.avgInnov - a.avgInnov;
      if (a.avgImpact !== b.avgImpact) return b.avgImpact - a.avgImpact;
      if (a.judgeCount !== b.judgeCount) return b.judgeCount - a.judgeCount;
      return a.team.teamName.localeCompare(b.team.teamName);
    });
  }, [allAggregatedRows, psFilter, coverageFilter, search, rankingMode]);

  const topThree = useMemo(
    () => rankedRows.filter((r) => r.judgeCount > 0).slice(0, 3),
    [rankedRows]
  );

  const categoryWinners = useMemo(() => {
    const scored = allAggregatedRows.filter((r) => r.judgeCount > 0);
    if (scored.length === 0) return [];
    const bestBy = (fn: (r: AggregatedTeamRow) => number) =>
      [...scored].sort((a, b) => fn(b) - fn(a) || b.avgTotal - a.avgTotal)[0];
    const innovW = bestBy((r) => r.avgInnov);
    const execW = bestBy((r) => r.avgExec);
    const pitchW = bestBy((r) => r.avgPitch);
    const impactW = bestBy((r) => r.avgImpact);
    return [
      { label: 'Best Innovation', winner: innovW, score: innovW.avgInnov, color: 'text-cyan-300 border-cyan-500/30 bg-cyan-950/30' },
      { label: 'Best Execution', winner: execW, score: execW.avgExec, color: 'text-emerald-300 border-emerald-500/30 bg-emerald-950/30' },
      { label: 'Best Pitch', winner: pitchW, score: pitchW.avgPitch, color: 'text-amber-300 border-amber-500/30 bg-amber-950/30' },
      { label: 'Best Impact', winner: impactW, score: impactW.avgImpact, color: 'text-purple-300 border-purple-500/30 bg-purple-950/30' },
    ];
  }, [allAggregatedRows]);

  const handleUnlock = async (teamId: string, judgeEmail: string, round: EvaluationRoundId) => {
    const res = await unlockSingleJudgeScore(actorEmail, teamId, judgeEmail, round);
    setStatusMsg(res.message);
    if (res.ok) {
      onUnlocked(teamId, judgeEmail, round);
    }
  };

  const handleExportCsv = () => {
    const headers = isOverall
      ? [
          'Rank',
          'Team ID',
          'Team Name',
          'College',
          'Problem Statement',
          'Highest Shortlist Stage',
          'Total Evaluations',
          ...activeRounds.map((r) => `${r.label} (${r.weight}%)`),
          'Weighted Overall (Scored Rounds)',
          `Weighted Strict (All ${activeRounds.length} Rounds)`,
          'Per-Judge Breakdown',
        ]
      : [
          'Rank',
          'Round',
          'Ranking Mode',
          'Team ID',
          'Team Name',
          'College',
          'Problem Statement',
          'Judges Count',
          'Avg Innovation',
          'Avg Execution',
          'Avg Presentation',
          'Avg Impact',
          'Raw Average (100)',
          'Z-Normalized Score (100)',
          'Judge Spread (Max-Min)',
          'High Spread Flag',
          'Per-Judge Breakdown',
        ];
    const rows = rankedRows.map((r, idx) => {
      const breakdown = r.entries
        .map(
          (e) =>
            `[${normalizeEvaluationRound(e.round).toUpperCase()}] ${e.judgeEmail}: ${e.totalScore}/100${e.remarks ? ` (${e.remarks})` : ''}`
        )
        .join(' | ');
      const upperTid = String(r.team?.teamId || '').toUpperCase();
      let shortlistTag = activeRounds[0]?.label || 'Round 1';
      for (let i = activeRounds.length - 1; i >= 1; i--) {
        if (activeRounds[i].shortlistedTeamIds.includes(upperTid)) {
          shortlistTag =
            i === activeRounds.length - 1 ? `${activeRounds[i].label} Finalist` : activeRounds[i].label;
          break;
        }
      }
      if (isOverall) {
        return [
          idx + 1,
          r.team.teamId,
          r.team.teamName,
          r.team.college,
          r.team.problemStatement || '',
          shortlistTag,
          r.judgeCount,
          ...activeRounds.map((rd) => r.roundAverages[rd.id] ?? ''),
          r.judgeCount > 0 ? r.avgTotal : '',
          r.judgeCount > 0 ? r.weightedStrict : '',
          breakdown,
        ]
          .map(csvSafeCell)
          .join(',');
      }
      return [
        idx + 1,
        getRoundMeta(roundsConfig, roundView).label,
        rankingMode === 'normalized' ? 'Fairness Z-Score' : 'Raw Panel Avg',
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
        r.judgeCount > 0 ? r.normalizedTotal : '',
        r.judgeCount >= 2 ? r.spread : '',
        r.highSpread ? 'YES' : 'NO',
        breakdown,
      ]
        .map(csvSafeCell)
        .join(',');
    });
    const csv = [headers.map(csvSafeCell).join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `synora26-leaderboard-${roundView}-${rankingMode}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-col gap-3 bg-slate-900/75 border border-amber-500/30 rounded-xl p-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-lg bg-amber-500/15 text-amber-400 shrink-0">
              <Trophy className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-white font-semibold flex flex-wrap items-center gap-2">
                <span>
                  {isOverall
                    ? `Final ${activeRounds.length}-Round Weighted Leaderboard`
                    : `${getRoundMeta(activeRounds, roundView).label} Leaderboard`}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  <Sparkles className="w-3 h-3" />{' '}
                  {isOverall
                    ? `${weightSummary} Weighted`
                    : rankingMode === 'normalized'
                      ? 'Fairness Normalized'
                      : 'Live Panel Average'}
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                Tie-breaker: Final → Execution → Innovation → Impact → Judges Count → Name.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Raw vs Z-score fairness toggle */}
            <div className="inline-flex rounded-lg border border-slate-700 overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => setRankingMode('raw')}
                className={`px-3 py-1.5 font-semibold cursor-pointer ${
                  rankingMode === 'raw'
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                Raw Avg
              </button>
              <button
                type="button"
                onClick={() => setRankingMode('normalized')}
                className={`inline-flex items-center gap-1 px-3 py-1.5 font-semibold cursor-pointer ${
                  rankingMode === 'normalized'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                <Scale className="w-3 h-3" />
                Fairness Z-Score
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowCalibration((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-200 border border-slate-700 text-xs font-semibold cursor-pointer"
            >
              <Users className="w-3.5 h-3.5" />
              Judge Calibration ({judgeCalibrations.length})
            </button>

            <button
              type="button"
              onClick={() =>
                window.open(
                  `${window.location.origin}${window.location.pathname}#stage`,
                  '_blank',
                  'noopener,noreferrer'
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/40 text-xs font-semibold cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Projector
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        {/* Coverage KPI pills + filters */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {(
              [
                ['all', `All (${allAggregatedRows.length})`, 'bg-slate-800 text-slate-200 border-slate-700'],
                ['multi', `2+ Judges (${coverageStats.multi})`, 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'],
                ['single', `1 Judge (${coverageStats.single})`, 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'],
                ['zero', `Unevaluated (${coverageStats.zero})`, 'bg-slate-900 text-slate-400 border-slate-700'],
                ['flagged', `High Spread ≥${HIGH_SPREAD_THRESHOLD} (${coverageStats.flagged})`, 'bg-rose-500/15 text-rose-300 border-rose-500/40'],
              ] as const
            ).map(([key, label, activeCls]) => (
              <button
                key={key}
                type="button"
                onClick={() => setCoverageFilter(key)}
                className={`px-2.5 py-1 rounded-full border font-semibold cursor-pointer transition ${
                  coverageFilter === key
                    ? activeCls
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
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

            <div className="relative w-44">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search team or PS..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible Judge Calibration & Bias Monitor */}
      {showCalibration && (
        <div className="rounded-xl bg-slate-900/75 border border-cyan-500/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-white flex items-center gap-2">
                <Scale className="w-4 h-4 text-cyan-300" />
                Judge Calibration &amp; Scoring Distribution
              </h4>
              <p className="text-[11px] text-slate-400">
                Global mean: <strong className="text-white">{round1(globalMean)}</strong> / 100 · Spread (SD):{' '}
                <strong className="text-white">{round1(globalStd)}</strong>. Z-Score mode adjusts judges with 2+ scores onto the same scale.
              </p>
            </div>
          </div>
          {judgeCalibrations.length === 0 ? (
            <p className="text-xs text-slate-500">No judge evaluations submitted yet.</p>
          ) : (
            <div className="overflow-x-auto mobile-scroll-x">
              <table className="w-full min-w-[520px] text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 uppercase text-[10px]">
                  <tr>
                    <th className="px-3 py-2">Judge Email</th>
                    <th className="px-3 py-2 text-center">Teams Scored</th>
                    <th className="px-3 py-2 text-center">Mean Given</th>
                    <th className="px-3 py-2 text-center">Range</th>
                    <th className="px-3 py-2 text-center">SD</th>
                    <th className="px-3 py-2 text-right">Calibration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {judgeCalibrations.map((c) => {
                    const tagCls =
                      c.biasLabel === 'Strict'
                        ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                        : c.biasLabel === 'Generous'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                          : c.biasLabel === 'Balanced'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-800 text-slate-400 border-slate-700';
                    return (
                      <tr key={c.email}>
                        <td className="px-3 py-2 font-mono text-cyan-200">{c.email}</td>
                        <td className="px-3 py-2 text-center font-bold text-white">{c.count}</td>
                        <td className="px-3 py-2 text-center text-slate-200">{c.mean}</td>
                        <td className="px-3 py-2 text-center text-slate-400">{c.min} – {c.max}</td>
                        <td className="px-3 py-2 text-center text-slate-400">{c.stdDev}</td>
                        <td className="px-3 py-2 text-right">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${tagCls}`}>
                            {c.biasLabel}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Top 3 Podium */}
      {topThree.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {topThree.map((row, idx) => {
            const medals = ['🥇 1st Place', '🥈 2nd Place', '🥉 3rd Place'];
            const displayScore = rankingMode === 'normalized' ? row.normalizedTotal : row.avgTotal;
            return (
              <div
                key={row.team.teamId}
                className="bg-slate-900/80 border border-amber-500/30 rounded-xl p-4 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-amber-300">{medals[idx]}</div>
                  <div className="text-white font-bold mt-0.5 truncate">{row.team.teamName}</div>
                  <div className="text-[11px] text-slate-400">
                    {row.judgeCount} Judge{row.judgeCount > 1 ? 's' : ''}
                    {row.highSpread ? ` · ⚠ Δ${row.spread}` : ''}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-2xl font-extrabold text-cyan-300">{displayScore}</div>
                  <div className="text-[10px] text-slate-400">
                    {rankingMode === 'normalized' ? 'z-score' : '/ 100 avg'}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Category Winners Spotlight */}
      {categoryWinners.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          {categoryWinners.map((item) => (
            <div key={item.label} className={`rounded-xl border p-3 text-xs ${item.color}`}>
              <div className="flex items-center gap-1 font-bold uppercase text-[10px] tracking-wider opacity-90">
                <Award className="w-3.5 h-3.5" />
                {item.label}
              </div>
              <div className="text-white font-semibold mt-1 truncate">{item.winner.team.teamName}</div>
              <div className="font-mono text-[11px] opacity-90">{item.score} pts avg</div>
            </div>
          ))}
        </div>
      )}

      {statusMsg && (
        <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
          {statusMsg}
        </div>
      )}

      {/* Main Ranked Table */}
      <div className="overflow-x-auto mobile-scroll-x bg-slate-900/60 border border-slate-800 rounded-xl">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="bg-slate-950/80 text-slate-400 text-xs uppercase">
            <tr>
              <th className="px-4 py-3">Rank</th>
              <th className="px-4 py-3">Team &amp; PS</th>
              <th className="px-3 py-3 text-center">{isOverall ? 'Evals' : 'Judges'}</th>
              {isOverall ? (
                <>
                  {activeRounds.map((rd) => (
                    <th key={rd.id} className="px-3 py-3 text-center whitespace-nowrap">
                      {getRoundShortLabel(rd)} ({rd.weight}%)
                    </th>
                  ))}
                  <th className="px-3 py-3 text-center whitespace-nowrap">Strict Total</th>
                </>
              ) : (
                <>
                  <th className="px-3 py-3 text-center">Innov</th>
                  <th className="px-3 py-3 text-center">Exec</th>
                  <th className="px-3 py-3 text-center">Pitch</th>
                  <th className="px-3 py-3 text-center">Impact</th>
                </>
              )}
              <th className="px-3 py-3 text-center">Spread</th>
              <th className="px-4 py-3 text-center">
                {isOverall
                  ? 'Weighted Total'
                  : rankingMode === 'normalized'
                    ? 'Fair Score'
                    : 'Panel Avg'}
              </th>
              <th className="px-4 py-3 text-right">Breakdown</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {rankedRows.map((row, idx) => {
              const isExpanded = expandedTeamId === row.team.teamId;
              const isTop3 = idx < 3 && row.judgeCount > 0;
              const displayTotal = rankingMode === 'normalized' ? row.normalizedTotal : row.avgTotal;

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
                      <div className="font-medium text-white flex flex-wrap items-center gap-1.5">
                        <span>{row.team.teamName}</span>
                        {activeRounds.length > 1 && lastRoundSet.has(String(row.team?.teamId || '').toUpperCase()) ? (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/40">
                            FINALIST
                          </span>
                        ) : (
                          (() => {
                            const upperTid = String(row.team?.teamId || '').toUpperCase();
                            const hit = [...activeRounds]
                              .slice(1, -1)
                              .reverse()
                              .find((rd) => rd.shortlistedTeamIds.includes(upperTid));
                            return hit ? (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40">
                                {getRoundShortLabel(hit)}
                              </span>
                            ) : null;
                          })()
                        )}
                        {row.highSpread && (
                          <span
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/40"
                            title="Large score disagreement across judges — review before finalizing winners"
                          >
                            <AlertTriangle className="w-3 h-3" />
                            Review
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-cyan-300/90 max-w-[260px] truncate">
                        {row.team.problemStatement || 'PS not locked'}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-center">
                      <span className="px-2 py-0.5 rounded-full text-xs bg-slate-800 text-slate-300">
                        {row.judgeCount}
                      </span>
                    </td>
                    {isOverall ? (
                      <>
                        {activeRounds.map((rd, rdIdx) => (
                          <td
                            key={rd.id}
                            className={`px-3 py-3 text-center font-mono ${
                              rdIdx === activeRounds.length - 1
                                ? 'text-amber-200'
                                : rdIdx > 0
                                  ? 'text-cyan-200'
                                  : 'text-slate-200'
                            }`}
                          >
                            {row.roundAverages[rd.id] !== null && row.roundAverages[rd.id] !== undefined
                              ? row.roundAverages[rd.id]
                              : '—'}
                          </td>
                        ))}
                        <td className="px-3 py-3 text-center font-mono text-slate-400">
                          {row.judgeCount > 0 ? row.weightedStrict : '—'}
                        </td>
                      </>
                    ) : (
                      <>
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
                      </>
                    )}
                    <td className="px-3 py-3 text-center text-xs font-mono">
                      {row.judgeCount >= 2 ? (
                        <span className={row.highSpread ? 'text-rose-300 font-bold' : 'text-slate-400'}>
                          Δ{row.spread}
                        </span>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      {row.judgeCount > 0 ? (
                        <div>
                          <div className="font-bold text-cyan-300">{displayTotal}</div>
                          {rankingMode === 'normalized' && (
                            <div className="text-[10px] text-slate-500">raw {row.avgTotal}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-500 text-xs">Pending</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {row.judgeCount > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTeamId(isExpanded ? null : row.team.teamId)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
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
                      <td colSpan={totalCols} className="px-4 py-3">
                        <div className="space-y-2">
                          <div className="text-[11px] uppercase text-slate-400 font-semibold">
                            Individual Judge Evaluations for {row.team.teamName}
                          </div>
                          {row.entries.map((entry) => {
                            const entryRound = normalizeEvaluationRound(entry.round);
                            const norm = round1(computeNormalizedScore(entry));
                            return (
                              <div
                                key={`${entryRound}::${entry.judgeEmail}`}
                                className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs"
                              >
                                <div>
                                  <span className="px-1.5 py-0.5 mr-2 rounded text-[10px] font-bold bg-purple-500/20 text-purple-200 border border-purple-400/35 uppercase">
                                    {getRoundMeta(roundsConfig, entryRound).label}
                                  </span>
                                  <span className="text-cyan-300 font-semibold">
                                    {entry.judgeEmail}
                                  </span>
                                  <span className="text-slate-400 ml-2">
                                    (Innov: {entry.innovation} · Exec: {entry.execution} · Pitch:{' '}
                                    {entry.presentation} · Impact: {entry.impact})
                                  </span>
                                  {entry.remarks && (
                                    <div className="text-slate-400 italic mt-0.5">
                                      &ldquo;{entry.remarks}&rdquo;
                                    </div>
                                  )}
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-white">
                                    {entry.totalScore} / 100
                                  </span>
                                  {rankingMode === 'normalized' && !isOverall && (
                                    <span className="text-[10px] text-cyan-300 font-mono">
                                      (z: {norm})
                                    </span>
                                  )}
                                  {entry.locked ? (
                                    <>
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                        <Lock className="w-3 h-3" /> Locked
                                      </span>
                                      {isMainAdmin && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleUnlock(
                                              row.team.teamId,
                                              entry.judgeEmail,
                                              entryRound
                                            )
                                          }
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 cursor-pointer"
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
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {rankedRows.length === 0 && (
              <tr>
                <td colSpan={totalCols} className="px-4 py-8 text-center text-slate-500">
                  No teams match the current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
