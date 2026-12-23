import React, { useEffect, useMemo, useState } from 'react';
import {
  ClipboardCheck,
  Edit3,
  Lock,
  Save,
  Search,
  X,
  GitBranch,
  Globe,
  FileText,
  ArrowRight,
  AlertTriangle,
  Minus,
  Plus,
  Sparkles,
} from 'lucide-react';
import { EvaluationRoundId, JudgingRubricItem, TeamTicket } from '../../types';
import { JudgeScoreEntry, upsertSingleJudgeScore } from '../../services/supabaseApi';
import { DEFAULT_JUDGING_RUBRICS, fetchJudgingRubrics } from '../../services/platformService';
import { getSignedStorageUrl } from '../../services/storageService';

interface JudgeEvaluationDeskProps {
  teams: TeamTicket[];
  allEntries: JudgeScoreEntry[];
  judgeEmail: string;
  judgeName?: string;
  roundId?: EvaluationRoundId;
  roundLabel?: string;
  roundSubtitle?: string;
  focusTeamId?: string | null;
  onClearFocusTeam?: () => void;
  onScoreSaved: (entry: JudgeScoreEntry) => void;
}

type RubricKey = 'innovation' | 'execution' | 'presentation' | 'impact';
const RUBRIC_FIELDS: RubricKey[] = ['innovation', 'execution', 'presentation', 'impact'];

interface DraftState {
  innovation: number;
  execution: number;
  presentation: number;
  impact: number;
  remarks: string;
}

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

function getGradeBadge(score: number, maxScore: number): { label: string; className: string } {
  const pct = maxScore > 0 ? (score / maxScore) * 100 : 0;
  if (pct >= 85) {
    return { label: 'Outstanding', className: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40' };
  }
  if (pct >= 70) {
    return { label: 'Strong', className: 'bg-cyan-500/20 text-cyan-300 border-cyan-400/40' };
  }
  if (pct >= 55) {
    return { label: 'Good', className: 'bg-amber-500/20 text-amber-300 border-amber-400/40' };
  }
  return { label: 'Needs Work', className: 'bg-rose-500/20 text-rose-300 border-rose-400/40' };
}

export const JudgeEvaluationDesk: React.FC<JudgeEvaluationDeskProps> = ({
  teams,
  allEntries,
  judgeEmail,
  judgeName,
  roundId = 'round1',
  roundLabel = 'Round 1',
  roundSubtitle = 'Ideation & Screening',
  focusTeamId,
  onClearFocusTeam,
  onScoreSaved,
}) => {
  const cleanJudgeEmail = judgeEmail.trim().toLowerCase();
  const [search, setSearch] = useState('');
  const [psFilter, setPsFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'submitted'>('all');
  const [submissionFilter, setSubmissionFilter] = useState<'all' | 'with_links' | 'no_links'>('all');
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState>({
    innovation: 0,
    execution: 0,
    presentation: 0,
    impact: 0,
    remarks: '',
  });
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmOutlier, setConfirmOutlier] = useState(false);
  const [openingDeckId, setOpeningDeckId] = useState<string | null>(null);
  const [rubrics, setRubrics] = useState<JudgingRubricItem[]>(DEFAULT_JUDGING_RUBRICS);

  const handleOpenPrivateDeck = async (teamId: string, deckPath: string) => {
    setOpeningDeckId(teamId);
    const res = await getSignedStorageUrl('submissions', deckPath.trim(), 300);
    setOpeningDeckId(null);
    if (res.ok && res.url && /^https?:\/\//i.test(res.url)) {
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } else {
      setStatusMsg({ ok: false, text: res.message || 'Could not open Pitch Deck.' });
    }
  };

  const getDraftStorageKey = (teamId: string) => `synora_eval_draft_v1:${cleanJudgeEmail}:${roundId}:${teamId}`;

  const saveDraftLocal = (teamId: string, next: DraftState) => {
    try {
      sessionStorage.setItem(getDraftStorageKey(teamId), JSON.stringify(next));
    } catch {}
  };

  const clearDraftLocal = (teamId: string) => {
    try {
      sessionStorage.removeItem(getDraftStorageKey(teamId));
    } catch {}
  };

  const readDraftLocal = (teamId: string): DraftState | null => {
    try {
      const raw = sessionStorage.getItem(getDraftStorageKey(teamId));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<DraftState>;
      if (typeof parsed !== 'object' || !parsed) return null;
      return {
        innovation: Number(parsed.innovation) || 0,
        execution: Number(parsed.execution) || 0,
        presentation: Number(parsed.presentation) || 0,
        impact: Number(parsed.impact) || 0,
        remarks: String(parsed.remarks || ''),
      };
    } catch {
      return null;
    }
  };

  useEffect(() => {
    void fetchJudgingRubrics().then((list) => {
      if (list.length >= 4) setRubrics(list);
    });
  }, []);

  const rubMeta = (key: RubricKey, fallbackLabel: string, fallbackDesc: string) => {
    const found = rubrics.find((r) => r.key === key);
    return {
      label: found?.label || fallbackLabel,
      description: found?.description || fallbackDesc,
      maxScore: found?.maxScore || 25,
    };
  };

  const rubInfo: Record<RubricKey, { label: string; description: string; maxScore: number }> = {
    innovation: rubMeta('innovation', 'Innovation', 'Originality, novelty, and depth of solution'),
    execution: rubMeta('execution', 'Execution', 'Working prototype quality, engineering & completeness'),
    presentation: rubMeta('presentation', 'Presentation', 'Clarity of demo, pitch structure & Q&A'),
    impact: rubMeta('impact', 'Impact', 'Real-world feasibility, scalability & societal value'),
  };

  const totalMax =
    rubInfo.innovation.maxScore +
    rubInfo.execution.maxScore +
    rubInfo.presentation.maxScore +
    rubInfo.impact.maxScore;

  const myScoresMap = useMemo(() => {
    const map: Record<string, JudgeScoreEntry> = {};
    allEntries.forEach((e) => {
      if (e.judgeEmail.toLowerCase() === cleanJudgeEmail && (e.round || 'round1') === roundId) {
        map[e.teamId] = e;
      }
    });
    return map;
  }, [allEntries, cleanJudgeEmail, roundId]);

  const eligibleTeams = useMemo(
    () =>
      teams.filter((t) => Boolean(t.checkedIn && t.problemStatementLocked)),
    [teams]
  );

  const problemStatements = useMemo(() => {
    const set = new Set<string>();
    eligibleTeams.forEach((t) => {
      if (t.problemStatement) set.add(t.problemStatement);
    });
    return Array.from(set).sort();
  }, [eligibleTeams]);

  const hasSubmission = (t: TeamTicket) =>
    Boolean(t.submissionRepoUrl || t.submissionDemoUrl || t.submissionDeckUrl || t.submissionSummary);

  const filteredTeams = useMemo(() => {
    const q = search.trim().toLowerCase();
    return eligibleTeams.filter((t) => {
      const mine = myScoresMap[t.teamId];
      if (statusFilter === 'pending' && mine) return false;
      if (statusFilter === 'submitted' && !mine) return false;
      if (submissionFilter === 'with_links' && !hasSubmission(t)) return false;
      if (submissionFilter === 'no_links' && hasSubmission(t)) return false;
      if (psFilter !== 'all' && t.problemStatement !== psFilter) return false;
      if (!q) return true;
      return (
        t.teamName.toLowerCase().includes(q) ||
        t.teamId.toLowerCase().includes(q) ||
        (t.problemStatement || '').toLowerCase().includes(q) ||
        t.college.toLowerCase().includes(q)
      );
    });
  }, [eligibleTeams, myScoresMap, statusFilter, submissionFilter, psFilter, search]);

  const pendingTeams = useMemo(
    () => eligibleTeams.filter((t) => !myScoresMap[t.teamId]),
    [eligibleTeams, myScoresMap]
  );

  const submittedCount = eligibleTeams.length - pendingTeams.length;
  const progressPct =
    eligibleTeams.length > 0 ? Math.round((submittedCount / eligibleTeams.length) * 100) : 0;

  const editingTeam = useMemo(
    () => (editingTeamId ? teams.find((t) => t.teamId === editingTeamId) || null : null),
    [editingTeamId, teams]
  );

  const openEditor = (team: TeamTicket) => {
    const existing = myScoresMap[team.teamId];
    if (existing && existing.locked) {
      setStatusMsg({
        ok: false,
        text: `Your score for "${team.teamName}" is locked. Only the main admin can unlock edits.`,
      });
      return;
    }
    const savedLocal = !existing ? readDraftLocal(team.teamId) : null;
    setDraft(
      savedLocal || {
        innovation: existing?.innovation ?? 0,
        execution: existing?.execution ?? 0,
        presentation: existing?.presentation ?? 0,
        impact: existing?.impact ?? 0,
        remarks: existing?.remarks ?? '',
      }
    );
    setConfirmOutlier(false);
    setEditingTeamId(team.teamId);
    setStatusMsg(null);
  };

  useEffect(() => {
    if (!focusTeamId) return;
    const target = teams.find((t) => t.teamId === focusTeamId);
    if (target) {
      setSearch(target.teamId);
      setStatusFilter('all');
      setSubmissionFilter('all');
      setPsFilter('all');
      if (target.checkedIn && target.problemStatementLocked) {
        openEditor(target);
      }
    }
    onClearFocusTeam?.();
  }, [focusTeamId, teams, allEntries, cleanJudgeEmail, onClearFocusTeam]);

  const updateDraft = (updater: (prev: DraftState) => DraftState) => {
    setConfirmOutlier(false);
    setDraft((prev) => {
      const next = updater(prev);
      if (editingTeamId) saveDraftLocal(editingTeamId, next);
      return next;
    });
  };

  const clampField = (field: RubricKey, value: number) =>
    Math.min(rubInfo[field].maxScore, Math.max(0, Math.round(Number(value) || 0)));

  const draftTotal =
    clampField('innovation', draft.innovation) +
    clampField('execution', draft.execution) +
    clampField('presentation', draft.presentation) +
    clampField('impact', draft.impact);

  const isOutlierScore = draftTotal === 0 || draftTotal < totalMax * 0.2 || draftTotal === totalMax;
  const grade = getGradeBadge(draftTotal, totalMax);

  const findNextPendingTeam = (excludeTeamId?: string): TeamTicket | null => {
    const pool = filteredTeams.filter((t) => !myScoresMap[t.teamId] && t.teamId !== excludeTeamId);
    if (pool.length > 0) return pool[0];
    return pendingTeams.find((t) => t.teamId !== excludeTeamId) || null;
  };

  const handleSave = async (advanceToNext = false) => {
    if (!editingTeamId) return;
    // Safeguard against accidental blank/0 or typo 100/100 before permanent lock
    if (isOutlierScore && !confirmOutlier) {
      setConfirmOutlier(true);
      return;
    }

    const currentId = editingTeamId;
    setSaving(true);
    const res = await upsertSingleJudgeScore({
      teamId: currentId,
      judgeEmail: cleanJudgeEmail,
      judgeName: judgeName || cleanJudgeEmail.split('@')[0],
      round: roundId,
      innovation: clampField('innovation', draft.innovation),
      execution: clampField('execution', draft.execution),
      presentation: clampField('presentation', draft.presentation),
      impact: clampField('impact', draft.impact),
      remarks: draft.remarks.trim(),
    });
    setSaving(false);

    if (res.ok && res.entry) {
      clearDraftLocal(currentId);
      onScoreSaved(res.entry);
      setConfirmOutlier(false);
      if (advanceToNext) {
        const nextTeam = findNextPendingTeam(currentId);
        if (nextTeam) {
          openEditor(nextTeam);
          setStatusMsg({
            ok: true,
            text: `Saved & locked ${currentId} (${res.entry.totalScore}/${totalMax}) — moved to next pending team: ${nextTeam.teamName}.`,
          });
          return;
        }
      }
      setEditingTeamId(null);
      setStatusMsg({
        ok: true,
        text: `Evaluation for ${currentId} (${res.entry.totalScore}/${totalMax}) saved & locked!`,
      });
    } else {
      setStatusMsg({ ok: false, text: res.message || 'Failed to save your evaluation.' });
    }
  };

  // Keyboard shortcuts inside scoring drawer: Ctrl/Cmd+Enter saves, Escape closes
  useEffect(() => {
    if (!editingTeamId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        setEditingTeamId(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !saving) {
        e.preventDefault();
        void handleSave(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingTeamId, saving, draft, confirmOutlier]);

  const applyPreset = (field: RubricKey, pct: number) => {
    const val = Math.round((rubInfo[field].maxScore * pct) / 100);
    updateDraft((prev) => ({ ...prev, [field]: val }));
  };

  return (
    <div className="space-y-4">
      {/* Judge Progress Header */}
      <div className="bg-slate-900/75 border border-cyan-500/30 rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-lg bg-cyan-500/15 text-cyan-300 shrink-0">
              <ClipboardCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-white font-semibold flex flex-wrap items-center gap-2">
                <span>Personal Judge Evaluation Sheet</span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-200 border border-purple-400/40 font-semibold">
                  {roundLabel} · {roundSubtitle}
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono">
                  {progressPct}% Done
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                Judge: <span className="text-cyan-300 font-medium">{cleanJudgeEmail}</span> · Evaluated:{' '}
                <span className="text-emerald-300 font-semibold">
                  {submittedCount} / {eligibleTeams.length}
                </span>{' '}
                eligible teams · Pending:{' '}
                <span className="text-amber-300 font-semibold">{pendingTeams.length}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {pendingTeams.length > 0 && (
              <button
                type="button"
                onClick={() => openEditor(findNextPendingTeam() || pendingTeams[0])}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Next Pending Team
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Completion progress bar */}
        <div className="h-2 rounded-full bg-slate-950 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-500"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <div className="inline-flex rounded-lg border border-slate-700 overflow-hidden text-xs">
            {(
              [
                ['all', `All (${eligibleTeams.length})`],
                ['pending', `Pending (${pendingTeams.length})`],
                ['submitted', `Submitted (${submittedCount})`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`px-3 py-1.5 font-semibold cursor-pointer ${
                  statusFilter === k
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={submissionFilter}
            onChange={(e) => setSubmissionFilter(e.target.value as 'all' | 'with_links' | 'no_links')}
            className="px-3 py-1.5 rounded-lg text-xs bg-slate-950 text-slate-200 border border-slate-700"
          >
            <option value="all">All Submissions</option>
            <option value="with_links">Has Project Links</option>
            <option value="no_links">No Links Yet</option>
          </select>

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

      {/* Teams Table */}
      <div className="overflow-x-auto mobile-scroll-x bg-slate-900/60 border border-slate-800 rounded-xl">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="bg-slate-950/80 text-slate-400 text-xs uppercase">
            <tr>
              <th className="px-4 py-3">Team</th>
              <th className="px-4 py-3">Locked PS &amp; Submission</th>
              <th className="px-3 py-3 text-center">{rubInfo.innovation.label} ({rubInfo.innovation.maxScore})</th>
              <th className="px-3 py-3 text-center">{rubInfo.execution.label} ({rubInfo.execution.maxScore})</th>
              <th className="px-3 py-3 text-center">{rubInfo.presentation.label} ({rubInfo.presentation.maxScore})</th>
              <th className="px-3 py-3 text-center">{rubInfo.impact.label} ({rubInfo.impact.maxScore})</th>
              <th className="px-3 py-3 text-center">My Total ({totalMax})</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {filteredTeams.map((team) => {
              const mine = myScoresMap[team.teamId];
              const repoHref = safeExternalUrl(team.submissionRepoUrl);
              const demoHref = safeExternalUrl(team.submissionDemoUrl);
              const deckHref = safeExternalUrl(team.submissionDeckUrl);
              const hasLocalDraft = !mine && Boolean(readDraftLocal(team.teamId));

              return (
                <tr key={team.teamId} className="hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-medium text-white flex items-center gap-1.5">
                      <span>{team.teamName}</span>
                      {hasLocalDraft && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          DRAFT
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-slate-400">{team.teamId}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-cyan-200 max-w-[280px] space-y-1">
                    <div>{team.problemStatement}</div>
                    {(repoHref || demoHref || deckHref || isPrivateStoragePath(team.submissionDeckUrl)) && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {repoHref && (
                          <a
                            href={repoHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px]"
                          >
                            <GitBranch className="w-3 h-3" /> Repo
                          </a>
                        )}
                        {demoHref && (
                          <a
                            href={demoHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 text-[10px]"
                          >
                            <Globe className="w-3 h-3" /> Demo
                          </a>
                        )}
                        {deckHref ? (
                          <a
                            href={deckHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[10px]"
                          >
                            <FileText className="w-3 h-3" /> Deck
                          </a>
                        ) : isPrivateStoragePath(team.submissionDeckUrl) ? (
                          <button
                            type="button"
                            disabled={openingDeckId === team.teamId}
                            onClick={() => void handleOpenPrivateDeck(team.teamId, team.submissionDeckUrl!)}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[10px] cursor-pointer disabled:opacity-50"
                          >
                            <FileText className="w-3 h-3" /> {openingDeckId === team.teamId ? '...' : 'Deck'}
                          </button>
                        ) : null}
                      </div>
                    )}
                    {team.submissionTechStack && (
                      <div className="inline-block px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 text-[10px] font-mono">
                        {team.submissionTechStack}
                      </div>
                    )}
                    {team.submissionSummary && (
                      <div className="text-[10px] text-slate-300 line-clamp-2 break-words">
                        {team.submissionSummary}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-3 text-center text-slate-300">{mine ? mine.innovation : '—'}</td>
                  <td className="px-3 py-3 text-center text-slate-300">{mine ? mine.execution : '—'}</td>
                  <td className="px-3 py-3 text-center text-slate-300">{mine ? mine.presentation : '—'}</td>
                  <td className="px-3 py-3 text-center text-slate-300">{mine ? mine.impact : '—'}</td>
                  <td className="px-3 py-3 text-center font-bold text-cyan-300">
                    {mine ? `${mine.totalScore}/${totalMax}` : <span className="text-slate-500 font-normal">Pending</span>}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {mine && mine.locked ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 text-xs border border-emerald-500/30">
                        <Lock className="w-3 h-3" />
                        Submitted
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openEditor(team)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-xs font-semibold border border-cyan-500/30 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        {mine ? 'Re-Score' : hasLocalDraft ? 'Resume' : 'Evaluate'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {filteredTeams.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  No eligible teams match these filters (teams appear once checked in and Problem Statement is locked).
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Tactile Mobile-Friendly Scoring Modal */}
      {editingTeam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-slate-950 border border-cyan-500/40 shadow-2xl p-4 sm:p-6 space-y-4">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-cyan-300">{editingTeam.teamId}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/20 text-purple-200 border border-purple-400/40">
                    {roundLabel}
                  </span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${grade.className}`}>
                    {grade.label}
                  </span>
                </div>
                <h4 className="text-lg font-bold text-white mt-0.5 truncate">{editingTeam.teamName}</h4>
                <p className="text-xs text-slate-400 truncate">
                  {editingTeam.college} · {editingTeam.problemStatement}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <div className="text-right pr-2 border-r border-slate-800">
                  <div className="text-2xl font-extrabold text-cyan-300 leading-none">{draftTotal}</div>
                  <div className="text-[10px] text-slate-400">/ {totalMax} pts</div>
                </div>
                <button
                  type="button"
                  onClick={() => !saving && setEditingTeamId(null)}
                  className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 cursor-pointer"
                  aria-label="Close scoring panel"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Project Summary & Links inside Drawer */}
            {(editingTeam.submissionRepoUrl || editingTeam.submissionDemoUrl || editingTeam.submissionDeckUrl || editingTeam.submissionSummary) && (
              <div className="rounded-xl bg-slate-900/70 border border-slate-800 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap gap-2">
                  {safeExternalUrl(editingTeam.submissionRepoUrl) && (
                    <a
                      href={safeExternalUrl(editingTeam.submissionRepoUrl)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
                    >
                      <GitBranch className="w-3.5 h-3.5" /> Open Repo
                    </a>
                  )}
                  {safeExternalUrl(editingTeam.submissionDemoUrl) && (
                    <a
                      href={safeExternalUrl(editingTeam.submissionDemoUrl)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 font-semibold"
                    >
                      <Globe className="w-3.5 h-3.5" /> Open Demo
                    </a>
                  )}
                  {safeExternalUrl(editingTeam.submissionDeckUrl) ? (
                    <a
                      href={safeExternalUrl(editingTeam.submissionDeckUrl)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold"
                    >
                      <FileText className="w-3.5 h-3.5" /> Pitch Deck
                    </a>
                  ) : isPrivateStoragePath(editingTeam.submissionDeckUrl) ? (
                    <button
                      type="button"
                      disabled={openingDeckId === editingTeam.teamId}
                      onClick={() => void handleOpenPrivateDeck(editingTeam.teamId, editingTeam.submissionDeckUrl!)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      {openingDeckId === editingTeam.teamId ? 'Opening...' : 'Pitch Deck'}
                    </button>
                  ) : null}
                </div>
                {editingTeam.submissionSummary && (
                  <p className="text-slate-300 leading-relaxed whitespace-pre-wrap break-words">
                    {editingTeam.submissionSummary}
                  </p>
                )}
              </div>
            )}

            {/* Rubric Sliders + Steppers + Quick Presets */}
            <div className="space-y-3">
              {RUBRIC_FIELDS.map((field) => {
                const meta = rubInfo[field];
                const val = clampField(field, draft[field]);
                return (
                  <div
                    key={field}
                    className="rounded-xl bg-slate-900/75 border border-slate-800 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-white">{meta.label}</div>
                        <div className="text-[11px] text-slate-400">{meta.description}</div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateDraft((p) => ({ ...p, [field]: clampField(field, val - 1) }))}
                          className="w-8 h-8 rounded-lg bg-slate-950 border border-slate-700 hover:border-cyan-400 flex items-center justify-center text-slate-200 cursor-pointer"
                          aria-label={`Decrease ${meta.label}`}
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="number"
                          min={0}
                          max={meta.maxScore}
                          value={val}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) =>
                            updateDraft((p) => ({ ...p, [field]: clampField(field, Number(e.target.value)) }))
                          }
                          className="w-14 h-8 bg-slate-950 border border-cyan-500/50 rounded-lg text-center font-bold text-white text-sm focus:outline-none focus:border-cyan-300"
                        />
                        <button
                          type="button"
                          onClick={() => updateDraft((p) => ({ ...p, [field]: clampField(field, val + 1) }))}
                          className="w-8 h-8 rounded-lg bg-slate-950 border border-slate-700 hover:border-cyan-400 flex items-center justify-center text-slate-200 cursor-pointer"
                          aria-label={`Increase ${meta.label}`}
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <span className="text-xs text-slate-400 ml-1">/ {meta.maxScore}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="range"
                        min={0}
                        max={meta.maxScore}
                        step={1}
                        value={val}
                        onChange={(e) =>
                          updateDraft((p) => ({ ...p, [field]: clampField(field, Number(e.target.value)) }))
                        }
                        className="flex-1 min-w-[140px] accent-cyan-400 cursor-pointer"
                      />
                      <div className="flex items-center gap-1">
                        {[50, 70, 85, 100].map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => applyPreset(field, pct)}
                            className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-950 border border-slate-700 hover:border-cyan-400/60 text-slate-300 hover:text-cyan-200 cursor-pointer"
                          >
                            {pct}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Remarks */}
            <div className="space-y-1">
              <label className="text-xs font-semibold text-cyan-300 block">
                Confidential Judge Remarks (optional)
              </label>
              <textarea
                rows={2}
                maxLength={500}
                value={draft.remarks}
                onChange={(e) => updateDraft((p) => ({ ...p, remarks: e.target.value }))}
                placeholder="Key strengths, standout technical choices, or concerns for organizers..."
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-cyan-400"
              />
            </div>

            {confirmOutlier && (
              <div className="rounded-xl bg-amber-950/50 border border-amber-500/50 p-3 text-xs text-amber-100 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  You entered <strong>{draftTotal} / {totalMax}</strong>. Click Submit again to confirm and permanently lock this evaluation.
                </span>
              </div>
            )}

            {/* Modal Footer */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-slate-800">
              <div className="text-[11px] text-slate-500 hidden sm:block">
                Draft auto-saves on this device · Ctrl+Enter submits · Esc closes
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setEditingTeamId(null)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave(false)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : confirmOutlier ? `Confirm Lock (${draftTotal})` : 'Save & Lock'}
                </button>
                {findNextPendingTeam(editingTeam.teamId) && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-extrabold text-xs disabled:opacity-50 cursor-pointer"
                  >
                    {saving ? '...' : 'Save & Next Pending'}
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
