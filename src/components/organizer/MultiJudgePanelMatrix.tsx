import React, { useEffect, useMemo, useState } from 'react';
import {
  Users,
  Search,
  Download,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  Save,
  X,
  AlertTriangle,
  CheckCircle2,
  Scale,
  Edit3,
  Layers,
  Minus,
  Plus,
  Star,
} from 'lucide-react';
import { EvaluationRoundId, JudgingRubricItem, TeamTicket } from '../../types';
import {
  AccessEntry,
  JudgeScoreEntry,
  unlockSingleJudgeScore,
  upsertSingleJudgeScore,
} from '../../services/supabaseApi';
import { DEFAULT_JUDGING_RUBRICS, fetchJudgingRubrics } from '../../services/platformService';

interface MultiJudgePanelMatrixProps {
  teams: TeamTicket[];
  allEntries: JudgeScoreEntry[];
  accessEntries: AccessEntry[];
  actorEmail: string;
  isMainAdmin: boolean;
  roundId?: EvaluationRoundId;
  roundLabel?: string;
  roundSubtitle?: string;
  nextRoundLabel?: string;
  nextRoundShortlist?: string[];
  onToggleNextShortlist?: (teamId: string) => void;
  onScoreSaved: (entry: JudgeScoreEntry) => void;
  onUnlocked: (teamId: string, judgeEmail: string, round: EvaluationRoundId) => void;
}

interface JudgeSlot {
  index: number;
  email: string;
  displayName: string;
  isActiveJudge: boolean;
  accent: string;
  scoredCount: number;
  mean: number;
  stdDev: number;
  biasLabel: 'Strict' | 'Balanced' | 'Generous' | 'Pending';
}

type RubricKey = 'innovation' | 'execution' | 'presentation' | 'impact';
const RUBRIC_FIELDS: RubricKey[] = ['innovation', 'execution', 'presentation', 'impact'];

interface DraftScores {
  innovation: number;
  execution: number;
  presentation: number;
  impact: number;
  remarks: string;
}

const SLOT_ACCENTS = [
  'border-cyan-500/40 bg-cyan-950/20 text-cyan-300',
  'border-amber-500/40 bg-amber-950/20 text-amber-300',
  'border-purple-500/40 bg-purple-950/20 text-purple-300',
  'border-emerald-500/40 bg-emerald-950/20 text-emerald-300',
  'border-rose-500/40 bg-rose-950/20 text-rose-300',
  'border-sky-500/40 bg-sky-950/20 text-sky-300',
];

const BAR_COLORS = [
  'bg-cyan-400',
  'bg-amber-400',
  'bg-purple-400',
  'bg-emerald-400',
  'bg-rose-400',
  'bg-sky-400',
];

function csvSafeCell(value: unknown): string {
  const raw = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function prettifyEmailName(email: string): string {
  const local = email.split('@')[0] || email;
  return local
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 26);
}

export const MultiJudgePanelMatrix: React.FC<MultiJudgePanelMatrixProps> = ({
  teams,
  allEntries,
  accessEntries,
  actorEmail,
  isMainAdmin,
  roundId = 'round1',
  roundLabel = 'Round 1',
  roundSubtitle = 'Ideation & Screening',
  nextRoundLabel,
  nextRoundShortlist,
  onToggleNextShortlist,
  onScoreSaved,
  onUnlocked,
}) => {
  const [search, setSearch] = useState('');
  const [psFilter, setPsFilter] = useState('all');
  const [missingJudgeEmail, setMissingJudgeEmail] = useState<string>('all');
  const [onlyEligible, setOnlyEligible] = useState(true);
  const [blindMode, setBlindMode] = useState(false);
  const [rankingMode, setRankingMode] = useState<'raw' | 'normalized'>('raw');
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [editingSlotEmail, setEditingSlotEmail] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftScores>({
    innovation: 0,
    execution: 0,
    presentation: 0,
    impact: 0,
    remarks: '',
  });
  const [savingSlot, setSavingSlot] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rubrics, setRubrics] = useState<JudgingRubricItem[]>(DEFAULT_JUDGING_RUBRICS);

  useEffect(() => {
    void fetchJudgingRubrics().then((list) => {
      if (list.length >= 4) setRubrics(list);
    });
  }, []);

  const rubInfo = useMemo(() => {
    const get = (key: RubricKey, label: string, desc: string) => {
      const f = rubrics.find((r) => r.key === key);
      return {
        label: f?.label || label,
        description: f?.description || desc,
        maxScore: f?.maxScore || 25,
      };
    };
    return {
      innovation: get('innovation', 'Innovation', 'Originality & novelty'),
      execution: get('execution', 'Execution', 'Prototype & engineering'),
      presentation: get('presentation', 'Presentation', 'Demo & Q&A clarity'),
      impact: get('impact', 'Impact', 'Feasibility & value'),
    };
  }, [rubrics]);

  const totalMax =
    rubInfo.innovation.maxScore +
    rubInfo.execution.maxScore +
    rubInfo.presentation.maxScore +
    rubInfo.impact.maxScore;

  // Scope scores strictly to the selected round
  const roundEntries = useMemo(
    () => allEntries.filter((e) => (e.round || 'round1') === roundId),
    [allEntries, roundId]
  );

  const nextShortlistSet = useMemo(
    () => new Set((nextRoundShortlist || []).map((id) => String(id || '').toUpperCase()).filter(Boolean)),
    [nextRoundShortlist]
  );

  // Build global stats + dynamic Judge Slots (1 slot per authorized judge + any historical scorer)
  const { judgeSlots, globalMean, globalStd, slotMap } = useMemo(() => {
    const allTotals = roundEntries.map((e) => e.totalScore);
    const gMean =
      allTotals.length > 0 ? allTotals.reduce((s, x) => s + x, 0) / allTotals.length : 0;
    const gVar =
      allTotals.length > 1
        ? allTotals.reduce((s, x) => s + (x - gMean) ** 2, 0) / allTotals.length
        : 0;
    const gStd = Math.sqrt(gVar);

    const byJudge: Record<string, number[]> = {};
    const nameHint: Record<string, string> = {};
    roundEntries.forEach((e) => {
      const em = e.judgeEmail.trim().toLowerCase();
      if (!byJudge[em]) byJudge[em] = [];
      byJudge[em].push(e.totalScore);
      if (e.judgeName) nameHint[em] = e.judgeName;
    });

    const orderedEmails: Array<{ email: string; active: boolean }> = [];
    const seen = new Set<string>();

    // First: every currently authorized judge from organizer_access (in granted order)
    accessEntries
      .filter((a) => a.role === 'judge')
      .forEach((a) => {
        const em = a.email.trim().toLowerCase();
        if (em && !seen.has(em)) {
          seen.add(em);
          orderedEmails.push({ email: em, active: true });
        }
      });

    // Second: any historical / admin evaluator who already entered marks
    Object.keys(byJudge)
      .sort()
      .forEach((em) => {
        if (!seen.has(em)) {
          seen.add(em);
          orderedEmails.push({ email: em, active: false });
        }
      });

    const slots: JudgeSlot[] = orderedEmails.map((item, idx) => {
      const scores = byJudge[item.email] || [];
      const mean =
        scores.length > 0 ? scores.reduce((s, x) => s + x, 0) / scores.length : 0;
      const variance =
        scores.length > 1
          ? scores.reduce((s, x) => s + (x - mean) ** 2, 0) / scores.length
          : 0;
      const stdDev = Math.sqrt(variance);
      const diff = mean - gMean;
      const biasLabel: JudgeSlot['biasLabel'] =
        scores.length < 2
          ? 'Pending'
          : diff <= -6
            ? 'Strict'
            : diff >= 6
              ? 'Generous'
              : 'Balanced';

      return {
        index: idx + 1,
        email: item.email,
        displayName: nameHint[item.email] || prettifyEmailName(item.email),
        isActiveJudge: item.active,
        accent: SLOT_ACCENTS[idx % SLOT_ACCENTS.length],
        scoredCount: scores.length,
        mean: round1(mean),
        stdDev: round1(stdDev),
        biasLabel,
      };
    });

    const map: Record<string, JudgeSlot> = {};
    slots.forEach((s) => {
      map[s.email] = s;
    });
    return { judgeSlots: slots, globalMean: gMean, globalStd: gStd, slotMap: map };
  }, [accessEntries, roundEntries]);

  const entryMatrix = useMemo(() => {
    const map: Record<string, Record<string, JudgeScoreEntry>> = {};
    roundEntries.forEach((e) => {
      const tid = e.teamId;
      const em = e.judgeEmail.trim().toLowerCase();
      if (!map[tid]) map[tid] = {};
      map[tid][em] = e;
    });
    return map;
  }, [roundEntries]);

  const activeJudgeCount = judgeSlots.filter((s) => s.isActiveJudge).length;
  const labelForSlot = (slot: JudgeSlot) =>
    blindMode ? `Judge ${slot.index}` : `J${slot.index} · ${slot.displayName}`;

  const computeNormalized = (entry: JudgeScoreEntry): number => {
    const slot = slotMap[entry.judgeEmail.trim().toLowerCase()];
    if (!slot || slot.scoredCount < 2 || slot.stdDev <= 0.01 || globalStd <= 0.01) {
      return entry.totalScore;
    }
    const z = (entry.totalScore - slot.mean) / slot.stdDev;
    return Math.max(0, Math.min(totalMax, globalMean + z * globalStd));
  };

  const baseTeams = useMemo(
    () => (onlyEligible ? teams.filter((t) => Boolean(t.checkedIn && t.problemStatementLocked)) : teams),
    [teams, onlyEligible]
  );

  const problemStatements = useMemo(() => {
    const s = new Set<string>();
    baseTeams.forEach((t) => {
      if (t.problemStatement) s.add(t.problemStatement);
    });
    return Array.from(s).sort();
  }, [baseTeams]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mapped = baseTeams
      .filter((t) => {
        if (psFilter !== 'all' && t.problemStatement !== psFilter) return false;
        if (missingJudgeEmail !== 'all') {
          const teamEntries = entryMatrix[t.teamId] || {};
          if (teamEntries[missingJudgeEmail]) return false;
        }
        if (!q) return true;
        return (
          t.teamName.toLowerCase().includes(q) ||
          t.teamId.toLowerCase().includes(q) ||
          (t.problemStatement || '').toLowerCase().includes(q) ||
          t.college.toLowerCase().includes(q)
        );
      })
      .map((team) => {
        const teamMap = entryMatrix[team.teamId] || {};
        const entries = Object.values(teamMap);
        const totals = entries.map((e) => e.totalScore);
        const n = entries.length;
        const avgTotal = n > 0 ? round1(totals.reduce((s, x) => s + x, 0) / n) : 0;
        const normTotal =
          n > 0 ? round1(entries.reduce((s, e) => s + computeNormalized(e), 0) / n) : 0;
        const spread = n >= 2 ? round1(Math.max(...totals) - Math.min(...totals)) : 0;
        const completedRequired = judgeSlots.filter((s) => s.isActiveJudge && Boolean(teamMap[s.email])).length;
        return {
          team,
          teamMap,
          entries,
          judgeCount: n,
          completedRequired,
          avgTotal,
          normTotal,
          spread,
          highSpread: n >= 2 && spread >= 20,
        };
      });

    const primary = (r: (typeof mapped)[number]) =>
      rankingMode === 'normalized' ? r.normTotal : r.avgTotal;

    return mapped.sort((a, b) => {
      if (a.judgeCount === 0 && b.judgeCount > 0) return 1;
      if (b.judgeCount === 0 && a.judgeCount > 0) return -1;
      if (primary(a) !== primary(b)) return primary(b) - primary(a);
      return a.team.teamName.localeCompare(b.team.teamName);
    });
  }, [baseTeams, entryMatrix, judgeSlots, psFilter, missingJudgeEmail, search, rankingMode, globalMean, globalStd]);

  const selectedTeam = useMemo(
    () => (selectedTeamId ? teams.find((t) => t.teamId === selectedTeamId) || null : null),
    [selectedTeamId, teams]
  );

  const openPanelForTeam = (teamId: string, focusSlotEmail?: string) => {
    setSelectedTeamId(teamId);
    setStatusMsg(null);
    if (focusSlotEmail && isMainAdmin) {
      const existing = entryMatrix[teamId]?.[focusSlotEmail];
      if (!existing || !existing.locked) {
        setDraft({
          innovation: existing?.innovation ?? 0,
          execution: existing?.execution ?? 0,
          presentation: existing?.presentation ?? 0,
          impact: existing?.impact ?? 0,
          remarks: existing?.remarks ?? '',
        });
        setEditingSlotEmail(focusSlotEmail);
        return;
      }
    }
    setEditingSlotEmail(null);
  };

  const startEditSlot = (teamId: string, slot: JudgeSlot) => {
    const existing = entryMatrix[teamId]?.[slot.email];
    setDraft({
      innovation: existing?.innovation ?? 0,
      execution: existing?.execution ?? 0,
      presentation: existing?.presentation ?? 0,
      impact: existing?.impact ?? 0,
      remarks: existing?.remarks ?? '',
    });
    setEditingSlotEmail(slot.email);
  };

  const clamp = (field: RubricKey, value: number) =>
    Math.min(rubInfo[field].maxScore, Math.max(0, Math.round(Number(value) || 0)));

  const handleSaveSlot = async (teamId: string, slot: JudgeSlot) => {
    if (!isMainAdmin) return;
    setSavingSlot(true);
    setStatusMsg(null);
    const isProxy = slot.email !== actorEmail.trim().toLowerCase();
    const rawRemarks = draft.remarks.trim();
    const tag = `[Recorded by Admin ${actorEmail.trim().toLowerCase()}]`;
    const finalRemarks = isProxy
      ? rawRemarks.includes('[Recorded by Admin')
        ? rawRemarks
        : rawRemarks
          ? `${rawRemarks} ${tag}`
          : tag
      : rawRemarks;

    const res = await upsertSingleJudgeScore({
      teamId,
      judgeEmail: slot.email,
      judgeName: slot.displayName,
      round: roundId,
      innovation: clamp('innovation', draft.innovation),
      execution: clamp('execution', draft.execution),
      presentation: clamp('presentation', draft.presentation),
      impact: clamp('impact', draft.impact),
      remarks: finalRemarks,
    });
    setSavingSlot(false);
    if (res.ok && res.entry) {
      onScoreSaved(res.entry);
      setEditingSlotEmail(null);
      setStatusMsg({
        ok: true,
        text: `Saved & locked ${roundLabel} · ${labelForSlot(slot)} (${res.entry.totalScore}/${totalMax}) for ${teamId}.`,
      });
    } else {
      setStatusMsg({ ok: false, text: res.message || 'Could not save marks for this judge slot.' });
    }
  };

  const handleUnlockSlot = async (teamId: string, slot: JudgeSlot) => {
    const res = await unlockSingleJudgeScore(actorEmail, teamId, slot.email, roundId);
    setStatusMsg({ ok: res.ok, text: res.message });
    if (res.ok) {
      onUnlocked(teamId, slot.email, roundId);
    }
  };

  const handleExportMatrixCsv = () => {
    const headers = [
      'Rank',
      'Team ID',
      'Team Name',
      'College',
      'Problem Statement',
      ...judgeSlots.map((s) => `${labelForSlot(s)} (${s.email})`),
      'Judges Completed',
      'Spread (Max-Min)',
      'Consensus',
      `Raw Avg (${totalMax})`,
      `Fairness Z-Score (${totalMax})`,
    ];
    const dataRows = rows.map((r, idx) => {
      const consensus =
        r.judgeCount < 2
          ? 'Single/None'
          : r.spread < 10
            ? 'High Agreement'
            : r.spread < 20
              ? 'Moderate'
              : 'Review Needed';
      return [
        idx + 1,
        r.team.teamId,
        r.team.teamName,
        r.team.college,
        r.team.problemStatement || '',
        ...judgeSlots.map((s) => {
          const e = r.teamMap[s.email];
          return e ? e.totalScore : 'Pending';
        }),
        activeJudgeCount > 0 ? `${r.completedRequired}/${activeJudgeCount}` : r.judgeCount,
        r.judgeCount >= 2 ? r.spread : '',
        consensus,
        r.judgeCount > 0 ? r.avgTotal : '',
        r.judgeCount > 0 ? r.normTotal : '',
      ]
        .map(csvSafeCell)
        .join(',');
    });
    const csv = [headers.map(csvSafeCell).join(','), ...dataRows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `synora26-${roundId}-judge-panel-matrix-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-slate-900/75 border border-purple-500/35 rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-lg bg-purple-500/15 text-purple-300 shrink-0">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-white font-semibold flex flex-wrap items-center gap-2">
                <span>Dynamic Multi-Judge Panel Matrix</span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 font-semibold">
                  {roundLabel} · {roundSubtitle}
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-200 border border-purple-400/40 font-mono">
                  {judgeSlots.length} Judge Section{judgeSlots.length === 1 ? '' : 's'}
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                Automatically creates 1 dedicated mark column &amp; scoring section for every judge granted access in{' '}
                <strong className="text-slate-200">Access Control</strong>. Click any card below to filter missing scores.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setBlindMode((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                blindMode
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/40'
                  : 'bg-slate-950 text-slate-300 border-slate-700 hover:text-white'
              }`}
            >
              {blindMode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              {blindMode ? 'Blind Mode On' : 'Show Judge Names'}
            </button>

            <button
              type="button"
              onClick={() => setRankingMode((m) => (m === 'raw' ? 'normalized' : 'raw'))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border bg-slate-950 text-slate-200 border-slate-700 hover:border-cyan-400/50 cursor-pointer"
            >
              <Scale className="w-3.5 h-3.5 text-cyan-300" />
              {rankingMode === 'normalized' ? 'Z-Score Fair' : 'Raw Panel Avg'}
            </button>

            <button
              type="button"
              onClick={handleExportMatrixCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export Matrix CSV
            </button>
          </div>
        </div>

        {/* Auto-Generated Judge Slot Cards (N cards for N judges!) */}
        {judgeSlots.length === 0 ? (
          <div className="rounded-xl bg-slate-950/70 border border-dashed border-slate-700 p-4 text-xs text-slate-300 flex items-center gap-2.5">
            <Users className="w-4 h-4 text-amber-300 shrink-0" />
            <span>
              No judges granted yet. Grant the <strong className="text-white">judge</strong> role to 2, 3, or more emails in{' '}
              <strong>Access Control</strong> — separate mark columns and scoring sections appear here automatically!
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {judgeSlots.map((slot, idx) => {
              const targetCount = baseTeams.length;
              const doneForBase = baseTeams.filter((t) => Boolean(entryMatrix[t.teamId]?.[slot.email])).length;
              const pct = targetCount > 0 ? Math.round((doneForBase / targetCount) * 100) : 0;
              const isFiltering = missingJudgeEmail === slot.email;

              return (
                <button
                  key={slot.email}
                  type="button"
                  onClick={() => setMissingJudgeEmail(isFiltering ? 'all' : slot.email)}
                  className={`text-left rounded-xl border p-3 transition cursor-pointer ${slot.accent} ${
                    isFiltering ? 'ring-2 ring-white/70 scale-[1.01]' : 'hover:brightness-110'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold uppercase tracking-wider opacity-85">
                        Judge {slot.index} {!slot.isActiveJudge ? '· Former/Admin' : ''}
                      </div>
                      <div className="text-sm font-bold text-white truncate mt-0.5">
                        {blindMode ? `Evaluator #${slot.index}` : slot.displayName}
                      </div>
                      {!blindMode && (
                        <div className="text-[10px] text-slate-400 truncate font-mono">{slot.email}</div>
                      )}
                    </div>
                    <span className="text-xs font-mono font-bold text-white shrink-0">
                      {doneForBase}/{targetCount}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-950/80 overflow-hidden mt-2">
                    <div
                      className={`h-full rounded-full ${BAR_COLORS[idx % BAR_COLORS.length]}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] mt-1.5 text-slate-300">
                    <span>Avg: <strong className="text-white">{slot.scoredCount > 0 ? slot.mean : '—'}</strong></span>
                    <span>
                      {isFiltering ? 'Showing missing ✓' : `${slot.biasLabel} · ${pct}%`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700">
            <input
              type="checkbox"
              checked={onlyEligible}
              onChange={(e) => setOnlyEligible(e.target.checked)}
              className="rounded bg-slate-900 border-slate-600"
            />
            Checked-In &amp; PS Locked Only
          </label>

          {missingJudgeEmail !== 'all' && (
            <button
              type="button"
              onClick={() => setMissingJudgeEmail('all')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-rose-500/15 text-rose-200 border border-rose-500/40 cursor-pointer"
            >
              <X className="w-3 h-3" /> Clear Missing Filter
            </button>
          )}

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

          <div className="relative flex-1 min-w-[160px] max-w-[240px]">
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

      {statusMsg && !selectedTeam && (
        <div
          className={`text-xs rounded-lg px-3 py-2 border ${
            statusMsg.ok
              ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
              : 'text-rose-200 bg-rose-500/10 border-rose-500/30'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Dynamic N-Column Matrix Table */}
      <div className="overflow-x-auto mobile-scroll-x bg-slate-900/60 border border-slate-800 rounded-xl">
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead className="bg-slate-950/80 text-slate-400 uppercase text-[10px]">
            <tr>
              <th className="px-3 py-3">Rank</th>
              <th className="px-3 py-3">Team &amp; PS</th>
              {judgeSlots.map((slot) => (
                <th key={slot.email} className="px-3 py-3 text-center whitespace-nowrap">
                  <div>{labelForSlot(slot)}</div>
                  {!blindMode && <div className="text-[9px] text-slate-500 normal-case">/{totalMax}</div>}
                </th>
              ))}
              <th className="px-3 py-3 text-center">Done</th>
              <th className="px-3 py-3 text-center">Spread</th>
              <th className="px-3 py-3 text-center">
                {rankingMode === 'normalized' ? 'Fair Score' : 'Panel Avg'}
              </th>
              <th className="px-3 py-3 text-right">Panel</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {rows.map((r, idx) => {
              const displayScore = rankingMode === 'normalized' ? r.normTotal : r.avgTotal;
              return (
                <tr key={r.team.teamId} className="hover:bg-slate-800/35">
                  <td className="px-3 py-2.5 font-bold text-slate-300">#{idx + 1}</td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-white">{r.team.teamName}</div>
                    <div className="text-[10px] font-mono text-cyan-300">{r.team.teamId}</div>
                  </td>
                  {judgeSlots.map((slot) => {
                    const entry = r.teamMap[slot.email];
                    return (
                      <td key={slot.email} className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => openPanelForTeam(r.team.teamId, slot.email)}
                          className={`min-w-[66px] px-2 py-1 rounded-lg border text-xs font-bold transition cursor-pointer ${
                            entry
                              ? entry.locked
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/25'
                                : 'bg-amber-500/20 text-amber-200 border-amber-400/40 hover:bg-amber-500/30'
                              : isMainAdmin
                                ? 'bg-slate-950 text-slate-500 border-dashed border-slate-700 hover:border-cyan-400/60 hover:text-cyan-200'
                                : 'bg-slate-950 text-slate-600 border-slate-800'
                          }`}
                        >
                          {entry ? (
                            <span className="inline-flex items-center gap-1">
                              {entry.totalScore}
                              {entry.locked ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
                            </span>
                          ) : isMainAdmin ? (
                            '+ Score'
                          ) : (
                            'Pending'
                          )}
                        </button>
                      </td>
                    );
                  })}
                  <td className="px-3 py-2.5 text-center font-mono text-slate-300">
                    {activeJudgeCount > 0 ? `${r.completedRequired}/${activeJudgeCount}` : r.judgeCount}
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono">
                    {r.judgeCount >= 2 ? (
                      <span className={r.highSpread ? 'text-rose-300 font-bold' : 'text-slate-400'}>
                        Δ{r.spread}
                      </span>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center font-bold text-cyan-300">
                    {r.judgeCount > 0 ? displayScore : <span className="text-slate-500 font-normal">—</span>}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {isMainAdmin && nextRoundLabel && onToggleNextShortlist && (
                        <button
                          type="button"
                          onClick={() => onToggleNextShortlist(r.team.teamId)}
                          title={`Toggle ${nextRoundLabel} shortlist`}
                          className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer whitespace-nowrap ${
                            nextShortlistSet.has(String(r.team?.teamId || '').toUpperCase())
                              ? 'bg-amber-500/25 text-amber-200 border-amber-400/50'
                              : 'bg-slate-950 text-slate-400 border-slate-700 hover:text-amber-200'
                          }`}
                        >
                          <Star className="w-3 h-3" />
                          {nextShortlistSet.has(String(r.team?.teamId || '').toUpperCase()) ? `In ${nextRoundLabel}` : `+ ${nextRoundLabel}`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openPanelForTeam(r.team.teamId)}
                        className="px-2.5 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 border border-purple-400/30 font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Open ({judgeSlots.length})
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={judgeSlots.length + 6} className="px-4 py-8 text-center text-slate-500">
                  No teams match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Multi-Section Team Evaluation Panel Modal (1 Distinct Section per Judge!) */}
      {selectedTeam && (() => {
        const teamMap = entryMatrix[selectedTeam.teamId] || {};
        const teamEntries = Object.values(teamMap);
        const totals = teamEntries.map((e) => e.totalScore);
        const spread = totals.length >= 2 ? round1(Math.max(...totals) - Math.min(...totals)) : 0;
        const avgTotal =
          totals.length > 0 ? round1(totals.reduce((s, x) => s + x, 0) / totals.length) : 0;
        const normAvg =
          teamEntries.length > 0
            ? round1(teamEntries.reduce((s, e) => s + computeNormalized(e), 0) / teamEntries.length)
            : 0;
        const consensus =
          totals.length < 2
            ? { label: 'Awaiting More Judges', cls: 'bg-slate-800 text-slate-300 border-slate-700' }
            : spread < 10
              ? { label: `High Agreement (Δ${spread})`, cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' }
              : spread < 20
                ? { label: `Moderate Agreement (Δ${spread})`, cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' }
                : { label: `High Disagreement (Δ${spread})`, cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40' };

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm">
            <div className="w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-2xl bg-slate-950 border border-purple-500/40 shadow-2xl p-4 sm:p-6 space-y-4">
              {/* Modal Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-cyan-300">{selectedTeam.teamId}</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/20 text-purple-200 border border-purple-400/40">
                      {roundLabel}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${consensus.cls}`}>
                      {consensus.label}
                    </span>
                  </div>
                  <h4 className="text-lg sm:text-xl font-bold text-white mt-0.5">
                    {selectedTeam.teamName}
                  </h4>
                  <p className="text-xs text-slate-400">
                    {selectedTeam.college} · {selectedTeam.problemStatement || 'PS not locked'}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right pr-3 border-r border-slate-800">
                    <div className="text-xl font-extrabold text-cyan-300 leading-none">
                      {teamEntries.length > 0 ? avgTotal : '—'}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      raw avg {teamEntries.length > 0 ? `· z: ${normAvg}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTeamId(null);
                      setEditingSlotEmail(null);
                    }}
                    className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 cursor-pointer"
                    aria-label="Close panel"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {statusMsg && (
                <div
                  className={`text-xs rounded-lg px-3 py-2 border ${
                    statusMsg.ok
                      ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                      : 'text-rose-200 bg-rose-500/10 border-rose-500/30'
                  }`}
                >
                  {statusMsg.text}
                </div>
              )}

              {/* N Separate Judge Sections (Responsive Grid) */}
              {judgeSlots.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">
                  Grant judge access in Access Control to generate judge scoring sections automatically.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {judgeSlots.map((slot, idx) => {
                    const entry = teamMap[slot.email];
                    const isEditing = editingSlotEmail === slot.email;
                    const draftTotal =
                      clamp('innovation', draft.innovation) +
                      clamp('execution', draft.execution) +
                      clamp('presentation', draft.presentation) +
                      clamp('impact', draft.impact);

                    return (
                      <div
                        key={slot.email}
                        className={`rounded-xl border p-4 space-y-3 ${slot.accent}`}
                      >
                        {/* Section Header */}
                        <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-extrabold uppercase tracking-wider opacity-90">
                              {roundLabel} · Judge {slot.index} Section {!slot.isActiveJudge ? '· Former' : ''}
                            </div>
                            <div className="text-sm font-bold text-white truncate">
                              {blindMode ? `Evaluator #${slot.index}` : slot.displayName}
                            </div>
                            {!blindMode && (
                              <div className="text-[10px] font-mono text-slate-400 truncate">
                                {slot.email}
                              </div>
                            )}
                          </div>
                          <div className="text-right shrink-0">
                            {isEditing ? (
                              <span className="text-lg font-extrabold text-white">{draftTotal}</span>
                            ) : entry ? (
                              <span className="text-lg font-extrabold text-white">{entry.totalScore}</span>
                            ) : (
                              <span className="text-[11px] font-semibold text-slate-400">Pending</span>
                            )}
                            <div className="text-[9px] text-slate-400">/ {totalMax}</div>
                          </div>
                        </div>

                        {/* Section Body: Edit Form vs Read-only Breakdown vs Empty */}
                        {isEditing && isMainAdmin ? (
                          <div className="space-y-2.5">
                            {RUBRIC_FIELDS.map((field) => {
                              const meta = rubInfo[field];
                              const val = clamp(field, draft[field]);
                              return (
                                <div key={field} className="space-y-1">
                                  <div className="flex items-center justify-between text-[11px]">
                                    <span className="font-semibold text-slate-200">
                                      {meta.label} <span className="text-slate-400">({meta.maxScore})</span>
                                    </span>
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => setDraft((p) => ({ ...p, [field]: clamp(field, val - 1) }))}
                                        className="w-6 h-6 rounded bg-slate-950 border border-slate-700 flex items-center justify-center text-slate-200 cursor-pointer"
                                      >
                                        <Minus className="w-3 h-3" />
                                      </button>
                                      <input
                                        type="number"
                                        min={0}
                                        max={meta.maxScore}
                                        value={val}
                                        onFocus={(e) => e.target.select()}
                                        onChange={(e) =>
                                          setDraft((p) => ({ ...p, [field]: clamp(field, Number(e.target.value)) }))
                                        }
                                        className="w-11 h-6 bg-slate-950 border border-white/25 rounded text-center text-xs font-bold text-white"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => setDraft((p) => ({ ...p, [field]: clamp(field, val + 1) }))}
                                        className="w-6 h-6 rounded bg-slate-950 border border-slate-700 flex items-center justify-center text-slate-200 cursor-pointer"
                                      >
                                        <Plus className="w-3 h-3" />
                                      </button>
                                    </div>
                                  </div>
                                  <input
                                    type="range"
                                    min={0}
                                    max={meta.maxScore}
                                    value={val}
                                    onChange={(e) =>
                                      setDraft((p) => ({ ...p, [field]: clamp(field, Number(e.target.value)) }))
                                    }
                                    className="w-full accent-cyan-400 cursor-pointer"
                                  />
                                </div>
                              );
                            })}
                            <textarea
                              rows={2}
                              maxLength={400}
                              value={draft.remarks}
                              onChange={(e) => setDraft((p) => ({ ...p, remarks: e.target.value }))}
                              placeholder="Remarks (optional)..."
                              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                            />
                            <div className="flex items-center justify-end gap-1.5 pt-1">
                              <button
                                type="button"
                                disabled={savingSlot}
                                onClick={() => setEditingSlotEmail(null)}
                                className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-200 text-[11px] font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={savingSlot}
                                onClick={() => void handleSaveSlot(selectedTeam.teamId, slot)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                <Save className="w-3 h-3" />
                                {savingSlot ? 'Saving...' : 'Save & Lock'}
                              </button>
                            </div>
                          </div>
                        ) : entry ? (
                          <div className="space-y-2.5 text-xs">
                            {RUBRIC_FIELDS.map((field) => {
                              const meta = rubInfo[field];
                              const val = Number(entry[field] || 0);
                              const pct = Math.max(0, Math.min(100, (val / meta.maxScore) * 100));
                              return (
                                <div key={field} className="space-y-0.5">
                                  <div className="flex justify-between text-[11px]">
                                    <span className="text-slate-300">{meta.label}</span>
                                    <span className="font-mono font-bold text-white">
                                      {val} / {meta.maxScore}
                                    </span>
                                  </div>
                                  <div className="h-1.5 rounded-full bg-slate-950/80 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${BAR_COLORS[idx % BAR_COLORS.length]}`}
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                </div>
                              );
                            })}

                            {entry.remarks && (
                              <div className="p-2 rounded-lg bg-slate-950/70 border border-white/5 text-[11px] italic text-slate-300 break-words">
                                &ldquo;{entry.remarks}&rdquo;
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/10">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                  entry.locked
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-amber-500/20 text-amber-200'
                                }`}
                              >
                                {entry.locked ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
                                {entry.locked ? 'Locked' : 'Unlocked'}
                              </span>

                              {isMainAdmin && (
                                <div className="flex items-center gap-1">
                                  {entry.locked ? (
                                    <button
                                      type="button"
                                      onClick={() => void handleUnlockSlot(selectedTeam.teamId, slot)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-[10px] font-semibold cursor-pointer"
                                    >
                                      <Unlock className="w-2.5 h-2.5" /> Allow Edit
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => startEditSlot(selectedTeam.teamId, slot)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 text-[10px] font-semibold cursor-pointer"
                                    >
                                      <Edit3 className="w-2.5 h-2.5" /> Enter Marks
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="py-5 text-center space-y-2">
                            <p className="text-[11px] text-slate-400">
                              Waiting for {labelForSlot(slot)} evaluation.
                            </p>
                            {isMainAdmin && (
                              <button
                                type="button"
                                onClick={() => startEditSlot(selectedTeam.teamId, slot)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                Enter Marks (Admin Proxy)
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Bottom Consensus Note */}
              {spread >= 20 && (
                <div className="rounded-xl bg-rose-950/35 border border-rose-500/40 p-3 text-xs text-rose-100 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                  <span>
                    Large disagreement detected (<strong>Δ{spread} pts</strong> between highest and lowest judge). Review remarks or unlock a section before locking final winners.
                  </span>
                </div>
              )}
              {totals.length >= 2 && spread < 10 && (
                <div className="rounded-xl bg-emerald-950/30 border border-emerald-500/30 p-3 text-xs text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Strong consensus across judges (spread only Δ{spread} pts).</span>
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
