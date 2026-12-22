import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, Edit3, Lock, Save, Search, X, GitBranch, Globe, FileText } from 'lucide-react';
import { JudgingRubricItem, TeamTicket } from '../../types';
import { JudgeScoreEntry, upsertSingleJudgeScore } from '../../services/supabaseApi';
import { DEFAULT_JUDGING_RUBRICS, fetchJudgingRubrics } from '../../services/platformService';

interface JudgeEvaluationDeskProps {
  teams: TeamTicket[];
  allEntries: JudgeScoreEntry[];
  judgeEmail: string;
  judgeName?: string;
  focusTeamId?: string | null;
  onClearFocusTeam?: () => void;
  onScoreSaved: (entry: JudgeScoreEntry) => void;
}

export const JudgeEvaluationDesk: React.FC<JudgeEvaluationDeskProps> = ({
  teams,
  allEntries,
  judgeEmail,
  judgeName,
  focusTeamId,
  onClearFocusTeam,
  onScoreSaved,
}) => {
  const cleanJudgeEmail = judgeEmail.trim().toLowerCase();
  const [search, setSearch] = useState('');
  const [psFilter, setPsFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'submitted'>('all');
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [draft, setDraft] = useState({
    innovation: 0,
    execution: 0,
    presentation: 0,
    impact: 0,
    remarks: '',
  });
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [rubrics, setRubrics] = useState<JudgingRubricItem[]>(DEFAULT_JUDGING_RUBRICS);

  useEffect(() => {
    void fetchJudgingRubrics().then((list) => {
      if (list.length >= 4) setRubrics(list);
    });
  }, []);

  useEffect(() => {
    if (!focusTeamId) return;
    const target = teams.find((t) => t.teamId === focusTeamId);
    if (target) {
      setSearch(target.teamId);
      setStatusFilter('all');
      setPsFilter('all');
      if (target.checkedIn && target.problemStatementLocked) {
        const existing = allEntries.find(
          (e) => e.teamId === target.teamId && e.judgeEmail.toLowerCase() === cleanJudgeEmail
        );
        if (!existing || !existing.locked) {
          setDraft({
            innovation: existing?.innovation ?? 0,
            execution: existing?.execution ?? 0,
            presentation: existing?.presentation ?? 0,
            impact: existing?.impact ?? 0,
            remarks: existing?.remarks ?? '',
          });
          setEditingTeamId(target.teamId);
          setStatusMsg(null);
        } else {
          setStatusMsg(
            `Showing "${target.teamName}". Your submitted score is locked — only the main admin can unlock edits.`
          );
        }
      }
    }
    onClearFocusTeam?.();
  }, [focusTeamId, teams, allEntries, cleanJudgeEmail, onClearFocusTeam]);

  const rubLabel = (key: string, fallback: string) =>
    rubrics.find((r) => r.key === key)?.label || fallback;
  const rubMax = (key: string, fallback = 25) =>
    rubrics.find((r) => r.key === key)?.maxScore || fallback;
  const totalMax =
    rubMax('innovation') + rubMax('execution') + rubMax('presentation') + rubMax('impact');

  const myScoresMap = useMemo(() => {
    const map: Record<string, JudgeScoreEntry> = {};
    allEntries.forEach((e) => {
      if (e.judgeEmail.toLowerCase() === cleanJudgeEmail) {
        map[e.teamId] = e;
      }
    });
    return map;
  }, [allEntries, cleanJudgeEmail]);

  const eligibleTeams = useMemo(
    () => teams.filter((t) => Boolean(t.checkedIn && t.problemStatementLocked)),
    [teams]
  );

  const problemStatements = useMemo(() => {
    const set = new Set<string>();
    eligibleTeams.forEach((t) => {
      if (t.problemStatement) set.add(t.problemStatement);
    });
    return Array.from(set).sort();
  }, [eligibleTeams]);

  const filteredTeams = useMemo(() => {
    const q = search.trim().toLowerCase();
    return eligibleTeams.filter((t) => {
      const mine = myScoresMap[t.teamId];
      if (statusFilter === 'pending' && mine) return false;
      if (statusFilter === 'submitted' && !mine) return false;
      if (psFilter !== 'all' && t.problemStatement !== psFilter) return false;
      if (!q) return true;
      return (
        t.teamName.toLowerCase().includes(q) ||
        t.teamId.toLowerCase().includes(q) ||
        (t.problemStatement || '').toLowerCase().includes(q) ||
        t.college.toLowerCase().includes(q)
      );
    });
  }, [eligibleTeams, myScoresMap, statusFilter, psFilter, search]);

  const submittedCount = useMemo(
    () => eligibleTeams.filter((t) => Boolean(myScoresMap[t.teamId])).length,
    [eligibleTeams, myScoresMap]
  );

  const openEditor = (team: TeamTicket) => {
    const existing = myScoresMap[team.teamId];
    if (existing && existing.locked) {
      setStatusMsg(
        `Your score for "${team.teamName}" is locked. Only the main admin can unlock edits.`
      );
      return;
    }
    setDraft({
      innovation: existing?.innovation ?? 0,
      execution: existing?.execution ?? 0,
      presentation: existing?.presentation ?? 0,
      impact: existing?.impact ?? 0,
      remarks: existing?.remarks ?? '',
    });
    setEditingTeamId(team.teamId);
    setStatusMsg(null);
  };

  const handleSave = async () => {
    if (!editingTeamId) return;
    setSaving(true);
    const res = await upsertSingleJudgeScore({
      teamId: editingTeamId,
      judgeEmail: cleanJudgeEmail,
      judgeName: judgeName || cleanJudgeEmail.split('@')[0],
      innovation: Math.min(rubMax('innovation'), Math.max(0, Number(draft.innovation) || 0)),
      execution: Math.min(rubMax('execution'), Math.max(0, Number(draft.execution) || 0)),
      presentation: Math.min(rubMax('presentation'), Math.max(0, Number(draft.presentation) || 0)),
      impact: Math.min(rubMax('impact'), Math.max(0, Number(draft.impact) || 0)),
      remarks: draft.remarks.trim(),
    });
    setSaving(false);
    if (res.ok && res.entry) {
      onScoreSaved(res.entry);
      setEditingTeamId(null);
      setStatusMsg('Your evaluation has been saved & locked!');
    } else {
      setStatusMsg(res.message || 'Failed to save your evaluation.');
    }
  };

  const draftTotal =
    (Number(draft.innovation) || 0) +
    (Number(draft.execution) || 0) +
    (Number(draft.presentation) || 0) +
    (Number(draft.impact) || 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/70 border border-cyan-500/30 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-cyan-500/15 text-cyan-300">
            <ClipboardCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold">
              Personal Judge Evaluation Sheet
            </h3>
            <p className="text-xs text-slate-400">
              Judge: <span className="text-cyan-300 font-medium">{cleanJudgeEmail}</span> · Evaluated:{' '}
              <span className="text-emerald-300 font-semibold">
                {submittedCount} / {eligibleTeams.length}
              </span>{' '}
              eligible teams (1-time entry per team)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-700 overflow-hidden text-xs">
            {(
              [
                ['all', 'All'],
                ['pending', 'Pending Mine'],
                ['submitted', 'Submitted'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`px-3 py-1.5 font-semibold ${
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
            value={psFilter}
            onChange={(e) => setPsFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg text-xs bg-slate-950 text-slate-200 border border-slate-700 max-w-[190px]"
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
        </div>
      </div>

      {statusMsg && (
        <div className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
          {statusMsg}
        </div>
      )}

      <div className="overflow-x-auto bg-slate-900/60 border border-slate-800 rounded-xl">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-950/80 text-slate-400 text-xs uppercase">
            <tr>
              <th className="px-4 py-3">Team</th>
              <th className="px-4 py-3">Locked PS & Submission</th>
              <th className="px-3 py-3 text-center">{rubLabel('innovation', 'Innov')} ({rubMax('innovation')})</th>
              <th className="px-3 py-3 text-center">{rubLabel('execution', 'Exec')} ({rubMax('execution')})</th>
              <th className="px-3 py-3 text-center">{rubLabel('presentation', 'Pitch')} ({rubMax('presentation')})</th>
              <th className="px-3 py-3 text-center">{rubLabel('impact', 'Impact')} ({rubMax('impact')})</th>
              <th className="px-3 py-3 text-center">My Total ({totalMax})</th>
              <th className="px-4 py-3 text-right">Status / Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {filteredTeams.map((team) => {
              const mine = myScoresMap[team.teamId];
              const isEditing = editingTeamId === team.teamId;

              return (
                <React.Fragment key={team.teamId}>
                  <tr className={isEditing ? 'bg-cyan-950/30' : 'hover:bg-slate-800/40'}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-white">{team.teamName}</div>
                      <div className="text-xs text-slate-400">{team.teamId}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-cyan-200 max-w-[280px] space-y-1">
                      <div>{team.problemStatement}</div>
                      {(team.submissionRepoUrl || team.submissionDemoUrl || team.submissionDeckUrl) && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {team.submissionRepoUrl && (
                            <a
                              href={team.submissionRepoUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px]"
                            >
                              <GitBranch className="w-3 h-3" /> Repo
                            </a>
                          )}
                          {team.submissionDemoUrl && (
                            <a
                              href={team.submissionDemoUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 text-[10px]"
                            >
                              <Globe className="w-3 h-3" /> Demo
                            </a>
                          )}
                          {team.submissionDeckUrl && (
                            <a
                              href={team.submissionDeckUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[10px]"
                            >
                              <FileText className="w-3 h-3" /> Deck
                            </a>
                          )}
                        </div>
                      )}
                      {team.submissionTechStack && (
                        <div className="inline-block px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 border border-indigo-500/30 text-[10px] font-mono">
                          {team.submissionTechStack}
                        </div>
                      )}
                      {team.submissionSummary && (
                        <div className="text-[10px] text-slate-300 whitespace-pre-wrap break-words">
                          {team.submissionSummary}
                        </div>
                      )}
                    </td>

                    {isEditing ? (
                      <>
                        {(['innovation', 'execution', 'presentation', 'impact'] as const).map(
                          (field) => (
                            <td key={field} className="px-2 py-2 text-center">
                              <input
                                type="number"
                                min={0}
                                max={rubMax(field)}
                                value={draft[field]}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    [field]: Number(e.target.value),
                                  }))
                                }
                                className="w-14 px-2 py-1.5 bg-slate-950 border border-cyan-400/60 rounded-lg text-white text-center text-sm focus:outline-none focus:border-cyan-300"
                              />
                            </td>
                          )
                        )}
                        <td className="px-3 py-3 text-center font-bold text-cyan-300">
                          {draftTotal}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => void handleSave()}
                            disabled={saving}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs disabled:opacity-50"
                          >
                            <Save className="w-3.5 h-3.5" />
                            {saving ? '...' : 'Submit'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingTeamId(null)}
                            className="inline-flex items-center p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="px-3 py-3 text-center text-slate-300">
                          {mine ? mine.innovation : '—'}
                        </td>
                        <td className="px-3 py-3 text-center text-slate-300">
                          {mine ? mine.execution : '—'}
                        </td>
                        <td className="px-3 py-3 text-center text-slate-300">
                          {mine ? mine.presentation : '—'}
                        </td>
                        <td className="px-3 py-3 text-center text-slate-300">
                          {mine ? mine.impact : '—'}
                        </td>
                        <td className="px-3 py-3 text-center font-bold text-cyan-300">
                          {mine ? `${mine.totalScore}/${totalMax}` : 'Pending'}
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
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-xs font-medium border border-cyan-500/30"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              {mine ? 'Re-Enter' : 'Evaluate'}
                            </button>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                  {isEditing && (
                    <tr className="bg-cyan-950/20">
                      <td colSpan={8} className="px-4 py-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                          <span className="text-xs text-cyan-300 font-semibold shrink-0">
                            My Remarks:
                          </span>
                          <input
                            type="text"
                            value={draft.remarks}
                            onChange={(e) =>
                              setDraft((prev) => ({ ...prev, remarks: e.target.value }))
                            }
                            placeholder="Optional confidential feedback for organizers..."
                            className="flex-1 px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
                          />
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {filteredTeams.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  No eligible teams found (teams appear here once checked in and Problem Statement is locked).
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
