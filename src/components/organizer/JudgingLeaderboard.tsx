import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardCheck,
  Layers,
  Trophy,
  SlidersHorizontal,
  ArrowUpRight,
  CheckCircle2,
  Trash2,
  Save,
  Radio,
  Plus,
  Scale,
} from 'lucide-react';
import { EvaluationRoundConfig, EvaluationRoundId, EventConfig, TeamTicket } from '../../types';
import {
  AccessEntry,
  JudgeScoreEntry,
  fetchAllMultiJudgeScores,
  fetchMyJudgeScores,
  isPrimaryAdmin,
  fetchAccessList,
  subscribeToMultiJudgeRealtime,
} from '../../services/supabaseApi';
import {
  DEFAULT_EVENT_CONFIG,
  fetchEventConfig,
  saveEventConfig,
} from '../../services/platformService';
import {
  DEFAULT_EVALUATION_ROUNDS,
  MAX_EVALUATION_ROUNDS,
  MIN_EVALUATION_ROUNDS,
  createNextRound,
  getRoundEligibleTeams,
  getRoundMeta,
  getRoundShortLabel,
  normalizeEvaluationRound,
  normalizeEvaluationRounds,
  rebalanceRoundWeights,
} from '../../utils/evaluationRounds';
import { JudgeEvaluationDesk } from './JudgeEvaluationDesk';
import { LeaderboardDashboard } from './LeaderboardDashboard';
import { MultiJudgePanelMatrix } from './MultiJudgePanelMatrix';

interface JudgingLeaderboardProps {
  teams: TeamTicket[];
  judgeEmail: string;
  judgeName?: string;
  canEditScores: boolean;
  isMainAdmin?: boolean;
  showLeaderboardOnly?: boolean;
  showJudgeDeskOnly?: boolean;
  focusTeamId?: string | null;
  onClearFocusTeam?: () => void;
}

export const JudgingLeaderboard: React.FC<JudgingLeaderboardProps> = ({
  teams,
  judgeEmail,
  judgeName,
  canEditScores,
  isMainAdmin,
  showLeaderboardOnly = false,
  showJudgeDeskOnly = false,
  focusTeamId,
  onClearFocusTeam,
}) => {
  const isOwner = Boolean(isMainAdmin ?? isPrimaryAdmin(judgeEmail));
  const [subView, setSubView] = useState<'evaluate' | 'matrix' | 'leaderboard'>(
    showLeaderboardOnly ? 'leaderboard' : showJudgeDeskOnly ? 'evaluate' : isOwner ? 'matrix' : 'evaluate'
  );
  const [allEntries, setAllEntries] = useState<JudgeScoreEntry[]>([]);
  const [accessEntries, setAccessEntries] = useState<AccessEntry[]>([]);
  const [eventConfig, setEventConfig] = useState<EventConfig>(DEFAULT_EVENT_CONFIG);
  const [rounds, setRounds] = useState<EvaluationRoundConfig[]>(DEFAULT_EVALUATION_ROUNDS);
  const [selectedRound, setSelectedRound] = useState<EvaluationRoundId>('round1');
  const [leaderboardRoundView, setLeaderboardRoundView] = useState<EvaluationRoundId | 'overall'>('overall');
  const [showRoundSettings, setShowRoundSettings] = useState(false);
  const [draftRounds, setDraftRounds] = useState<EvaluationRoundConfig[]>(DEFAULT_EVALUATION_ROUNDS);
  const [promoteCount, setPromoteCount] = useState<number>(10);
  const [savingRounds, setSavingRounds] = useState(false);
  const [roundToast, setRoundToast] = useState<{ ok: boolean; text: string } | null>(null);
  const initializedRoundRef = useRef(false);
  const showRoundSettingsRef = useRef(false);

  useEffect(() => {
    showRoundSettingsRef.current = showRoundSettings;
  }, [showRoundSettings]);

  useEffect(() => {
    if (focusTeamId && canEditScores && !showLeaderboardOnly) {
      setSubView('evaluate');
    }
  }, [focusTeamId, canEditScores, showLeaderboardOnly]);

  const ensureValidRoundSelection = (
    normRounds: EvaluationRoundConfig[],
    preferred?: EvaluationRoundId
  ): EvaluationRoundId => {
    if (preferred && normRounds.some((r) => r.id === preferred)) return preferred;
    return normRounds[0]?.id || 'round1';
  };

  const loadSeqRef = useRef(0);

  const loadAll = async (forceConfig = false) => {
    const seq = ++loadSeqRef.current;
    const cfgPromise = fetchEventConfig(forceConfig);
    if (showJudgeDeskOnly) {
      const [list, cfg] = await Promise.all([fetchMyJudgeScores(judgeEmail), cfgPromise]);
      if (seq !== loadSeqRef.current) return;
      const normRounds = normalizeEvaluationRounds(cfg.evaluationRounds);
      setAllEntries(list);
      setEventConfig(cfg);
      setRounds(normRounds);
      if (!initializedRoundRef.current) {
        setSelectedRound(
          ensureValidRoundSelection(normRounds, normalizeEvaluationRound(cfg.activeRound))
        );
        initializedRoundRef.current = true;
      } else {
        setSelectedRound((cur) => ensureValidRoundSelection(normRounds, cur));
      }
      return;
    }
    const [list, access, cfg] = await Promise.all([
      fetchAllMultiJudgeScores(),
      fetchAccessList().catch(() => [] as AccessEntry[]),
      cfgPromise,
    ]);
    if (seq !== loadSeqRef.current) return;
    const normRounds = normalizeEvaluationRounds(cfg.evaluationRounds);
    setAllEntries(list);
    setAccessEntries(access);
    setEventConfig(cfg);
    setRounds(normRounds);
    if (!showRoundSettingsRef.current) {
      setDraftRounds(normRounds);
    }
    if (!initializedRoundRef.current) {
      setSelectedRound(
        ensureValidRoundSelection(normRounds, normalizeEvaluationRound(cfg.activeRound))
      );
      initializedRoundRef.current = true;
    } else {
      setSelectedRound((cur) => ensureValidRoundSelection(normRounds, cur));
      setLeaderboardRoundView((cur) =>
        cur === 'overall' ? 'overall' : ensureValidRoundSelection(normRounds, cur)
      );
    }
  };

  useEffect(() => {
    let debounceTimer: number | undefined;
    let isSubscribed = false;
    const scheduleReload = () => {
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (!document.hidden) void loadAll(false);
      }, 650);
    };

    void loadAll(false);
    const unsub = subscribeToMultiJudgeRealtime(
      () => {
        scheduleReload();
      },
      {
        judgeEmail: showJudgeDeskOnly ? judgeEmail : undefined,
        onStatusChange: (status) => {
          isSubscribed = status === 'SUBSCRIBED';
        },
      }
    );
    const onVisibility = () => {
      if (!document.hidden) void loadAll(false);
    };
    // Slow safety poll when Realtime WS is healthy; faster fallback poll when disconnected
    const interval = window.setInterval(() => {
      if (!document.hidden && !isSubscribed) void loadAll(false);
    }, 30_000);
    const safetyInterval = window.setInterval(() => {
      if (!document.hidden) void loadAll(false);
    }, 120_000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsub();
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      window.clearInterval(interval);
      window.clearInterval(safetyInterval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [judgeEmail, showJudgeDeskOnly]);

  const persistRounds = async (
    nextRounds: EvaluationRoundConfig[],
    nextActiveRound?: EvaluationRoundId,
    successMessage?: string
  ) => {
    if (!isOwner) return;
    if (nextRounds.length < MIN_EVALUATION_ROUNDS) {
      setRoundToast({ ok: false, text: 'Keep at least 1 evaluation round.' });
      return;
    }
    setSavingRounds(true);
    setRoundToast(null);
    const cleaned = normalizeEvaluationRounds(nextRounds);
    const candidateActive = nextActiveRound || normalizeEvaluationRound(eventConfig.activeRound);
    const activeId = ensureValidRoundSelection(cleaned, candidateActive);
    const syncedRounds = cleaned.map((r) => ({ ...r, active: r.id === activeId }));
    const nextConfig: EventConfig = {
      ...eventConfig,
      activeRound: activeId,
      evaluationRounds: syncedRounds,
    };
    const res = await saveEventConfig(judgeEmail, nextConfig);
    setSavingRounds(false);
    if (res.ok) {
      setEventConfig(nextConfig);
      setRounds(syncedRounds);
      setDraftRounds(syncedRounds);
      setSelectedRound((cur) => ensureValidRoundSelection(syncedRounds, cur));
      setLeaderboardRoundView((cur) =>
        cur === 'overall' ? 'overall' : ensureValidRoundSelection(syncedRounds, cur)
      );
      setRoundToast({ ok: true, text: successMessage || res.message });
    } else {
      setRoundToast({ ok: false, text: res.message });
    }
  };

  const handleAddDraftRound = () => {
    if (draftRounds.length >= MAX_EVALUATION_ROUNDS) {
      setRoundToast({ ok: false, text: `Maximum ${MAX_EVALUATION_ROUNDS} rounds supported.` });
      return;
    }
    setDraftRounds((prev) => [...prev, createNextRound(prev)]);
  };

  const handleRemoveDraftRound = (roundId: EvaluationRoundId) => {
    if (draftRounds.length <= MIN_EVALUATION_ROUNDS) return;
    const scoredCount = allEntries.filter(
      (e) => normalizeEvaluationRound(e.round) === roundId
    ).length;
    if (scoredCount > 0) {
      const ok = window.confirm(
        `${scoredCount} evaluation(s) already exist for ${getRoundMeta(draftRounds, roundId).label}. Removing it hides that round from the leaderboard (scores remain safe in database). Continue?`
      );
      if (!ok) return;
    }
    setDraftRounds((prev) => prev.filter((r) => r.id !== roundId));
  };

  const handleAutoBalanceDraft = () => {
    setDraftRounds((prev) => rebalanceRoundWeights(prev));
  };

  const handleSetLiveRound = async (roundId: EvaluationRoundId) => {
    const meta = getRoundMeta(rounds, roundId);
    setSelectedRound(roundId);
    await persistRounds(
      rounds,
      roundId,
      `${meta.label} (${meta.subtitle}) is now the LIVE active round for judges and stage scoreboard.`
    );
  };

  const handlePromoteTopN = async (fromRound: EvaluationRoundId, toRound: EvaluationRoundId) => {
    const count = Math.max(1, Math.min(200, Math.floor(Number(promoteCount) || 10)));
    const sourceEligible = getRoundEligibleTeams(teams, fromRound, rounds);
    const avgByTeam: Record<string, number[]> = {};
    allEntries
      .filter((e) => normalizeEvaluationRound(e.round) === fromRound)
      .forEach((e) => {
        if (!avgByTeam[e.teamId]) avgByTeam[e.teamId] = [];
        avgByTeam[e.teamId].push(e.totalScore);
      });

    const ranked = sourceEligible
      .map((t) => {
        const list = avgByTeam[t.teamId] || [];
        const avg = list.length > 0 ? list.reduce((s, x) => s + x, 0) / list.length : -1;
        return { teamId: t.teamId, teamName: t.teamName, avg };
      })
      .filter((r) => r.avg >= 0)
      .sort((a, b) => b.avg - a.avg || a.teamName.localeCompare(b.teamName));

    if (ranked.length === 0) {
      setRoundToast({
        ok: false,
        text: `No scored teams in ${getRoundMeta(rounds, fromRound).label} yet — score teams before promoting.`,
      });
      return;
    }

    const shortlisted = ranked.slice(0, count).map((r) => r.teamId.toUpperCase());
    const nextRounds = rounds.map((r) =>
      r.id === toRound ? { ...r, shortlistedTeamIds: shortlisted } : r
    );
    await persistRounds(
      nextRounds,
      undefined,
      `Promoted top ${shortlisted.length} team(s) from ${getRoundMeta(rounds, fromRound).label} to ${getRoundMeta(rounds, toRound).label}!`
    );
  };

  const handleClearShortlist = async (roundId: EvaluationRoundId) => {
    const nextRounds = rounds.map((r) =>
      r.id === roundId ? { ...r, shortlistedTeamIds: [] } : r
    );
    await persistRounds(
      nextRounds,
      undefined,
      `Cleared ${getRoundMeta(rounds, roundId).label} shortlist — all checked-in & PS-locked teams are now visible.`
    );
  };

  const handleToggleShortlist = async (targetRound: EvaluationRoundId, teamId: string) => {
    if (!isOwner) return;
    const upper = String(teamId || '').toUpperCase();
    const baseRounds = draftRounds.length === rounds.length ? rounds : rounds;
    const alreadyIn = getRoundMeta(baseRounds, targetRound).shortlistedTeamIds.includes(upper);
    const nextRounds = baseRounds.map((r) => {
      if (r.id !== targetRound) return r;
      const cur = r.shortlistedTeamIds || [];
      return {
        ...r,
        shortlistedTeamIds: alreadyIn
          ? cur.filter((id) => id !== upper)
          : Array.from(new Set([...cur, upper])),
      };
    });
    await persistRounds(
      nextRounds,
      undefined,
      `${alreadyIn ? 'Removed' : 'Added'} ${upper} ${alreadyIn ? 'from' : 'to'} ${getRoundMeta(baseRounds, targetRound).label} shortlist.`
    );
  };

  const activeJudgeCount = useMemo(() => {
    const emails = new Set<string>();
    accessEntries
      .filter((a) => a.role === 'judge')
      .forEach((a) => {
        const em = a.email.trim().toLowerCase();
        if (em) emails.add(em);
      });
    allEntries.forEach((e) => {
      const em = e.judgeEmail.trim().toLowerCase();
      if (em) emails.add(em);
    });
    return emails.size;
  }, [accessEntries, allEntries]);

  const handleScoreSaved = (saved: JudgeScoreEntry) => {
    setAllEntries((prev) => {
      const idx = prev.findIndex(
        (e) =>
          e.teamId === saved.teamId &&
          e.judgeEmail.toLowerCase() === saved.judgeEmail.toLowerCase() &&
          normalizeEvaluationRound(e.round) === normalizeEvaluationRound(saved.round)
      );
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = saved;
        return next;
      }
      return [saved, ...prev];
    });
    void loadAll();
  };

  const handleUnlocked = (
    teamId: string,
    targetJudgeEmail: string,
    round: EvaluationRoundId = selectedRound
  ) => {
    setAllEntries((prev) =>
      prev.map((e) =>
        e.teamId === teamId &&
        e.judgeEmail.toLowerCase() === targetJudgeEmail.toLowerCase() &&
        normalizeEvaluationRound(e.round) === round
          ? { ...e, locked: false }
          : e
      )
    );
  };

  const liveRoundId = ensureValidRoundSelection(rounds, normalizeEvaluationRound(eventConfig.activeRound));
  const currentRoundMeta = getRoundMeta(rounds, selectedRound);
  const currentRoundIdx = rounds.findIndex((r) => r.id === selectedRound);
  const nextRoundMeta =
    currentRoundIdx >= 0 && currentRoundIdx < rounds.length - 1
      ? rounds[currentRoundIdx + 1]
      : null;

  const roundEligibleTeams = useMemo(
    () => getRoundEligibleTeams(teams, selectedRound, rounds),
    [teams, selectedRound, rounds]
  );

  const weightTotal = draftRounds.reduce((sum, r) => sum + (Number(r.weight) || 0), 0);
  const firstRoundId = rounds[0]?.id;

  return (
    <div className="space-y-4">
      {/* Dynamic N-Round Selector Bar */}
      <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {rounds.map((meta) => {
              const isSelected =
                subView === 'leaderboard'
                  ? leaderboardRoundView === meta.id
                  : selectedRound === meta.id;
              const isLive = liveRoundId === meta.id;
              const scoredCount = new Set(
                allEntries
                  .filter((e) => normalizeEvaluationRound(e.round) === meta.id)
                  .map((e) => e.teamId)
              ).size;
              return (
                <button
                  key={meta.id}
                  type="button"
                  onClick={() => {
                    setSelectedRound(meta.id);
                    if (subView === 'leaderboard') setLeaderboardRoundView(meta.id);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                    isSelected
                      ? 'bg-purple-500/20 text-white border-purple-400/60 shadow-sm'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  <span>{meta.label}</span>
                  <span className="text-[10px] text-slate-400 hidden sm:inline">
                    · {meta.subtitle}
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full text-[9px] font-mono bg-slate-900 text-cyan-300 border border-slate-700">
                    {meta.weight}%
                  </span>
                  {meta.shortlistedTeamIds.length > 0 && meta.id !== firstRoundId && (
                    <span className="px-1.5 py-0.5 rounded-full text-[9px] font-mono bg-amber-500/20 text-amber-200 border border-amber-400/40">
                      {meta.shortlistedTeamIds.length} in
                    </span>
                  )}
                  {scoredCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full text-[9px] font-mono bg-emerald-500/15 text-emerald-300">
                      {scoredCount}★
                    </span>
                  )}
                  {isLive && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">
                      <Radio className="w-2.5 h-2.5 animate-pulse" /> LIVE
                    </span>
                  )}
                </button>
              );
            })}

            {subView === 'leaderboard' && !showJudgeDeskOnly && (
              <button
                type="button"
                onClick={() => setLeaderboardRoundView('overall')}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                  leaderboardRoundView === 'overall'
                    ? 'bg-gradient-to-r from-amber-500/25 to-cyan-500/20 text-amber-200 border-amber-400/60'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                }`}
              >
                <Trophy className="w-3.5 h-3.5" />
                Final {rounds.length}-Round Total
              </button>
            )}
          </div>

          {isOwner && !showJudgeDeskOnly && (
            <div className="flex flex-wrap items-center gap-2">
              {liveRoundId !== selectedRound && (
                <button
                  type="button"
                  disabled={savingRounds}
                  onClick={() => void handleSetLiveRound(selectedRound)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-400/40 text-[11px] font-semibold cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Set {currentRoundMeta.label} Live
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setDraftRounds(rounds);
                  setShowRoundSettings((v) => !v);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Customize Rounds ({rounds.length})
              </button>
            </div>
          )}
        </div>

        {/* Admin Dynamic Round Builder & Promotion Drawer */}
        {isOwner && showRoundSettings && !showJudgeDeskOnly && (
          <div className="pt-3 border-t border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-300">
                Add or remove rounds freely (use <strong>2, 3, 4, or up to {MAX_EVALUATION_ROUNDS} rounds</strong>), rename them, and set custom weights.
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleAutoBalanceDraft}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-cyan-200 border border-cyan-500/35 font-semibold cursor-pointer"
                >
                  <Scale className="w-3.5 h-3.5" /> Auto-Balance 100%
                </button>
                <button
                  type="button"
                  disabled={draftRounds.length >= MAX_EVALUATION_ROUNDS}
                  onClick={handleAddDraftRound}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-purple-500/20 hover:bg-purple-500/30 text-purple-200 border border-purple-400/40 font-semibold cursor-pointer disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Round
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
              {draftRounds.map((r, idx) => (
                <div
                  key={r.id}
                  className="rounded-xl bg-slate-950 border border-slate-800 p-3 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase text-purple-300 font-bold">
                      {r.id}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] text-slate-400">Weight %</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={r.weight}
                        onChange={(e) => {
                          const w = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
                          setDraftRounds((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, weight: w } : x))
                          );
                        }}
                        className="w-14 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-white text-center font-bold"
                      />
                      <button
                        type="button"
                        disabled={draftRounds.length <= MIN_EVALUATION_ROUNDS}
                        onClick={() => handleRemoveDraftRound(r.id)}
                        title="Remove this round"
                        className="p-1 rounded bg-rose-500/10 hover:bg-rose-500/25 text-rose-300 disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={r.label}
                    maxLength={32}
                    onChange={(e) =>
                      setDraftRounds((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x))
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-white font-semibold"
                  />
                  <input
                    type="text"
                    value={r.subtitle}
                    maxLength={60}
                    onChange={(e) =>
                      setDraftRounds((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, subtitle: e.target.value } : x))
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-300 text-[11px]"
                  />
                  {idx > 0 && (
                    <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1">
                      <span>
                        Shortlist:{' '}
                        <strong className="text-amber-300">
                          {r.shortlistedTeamIds.length > 0 ? `${r.shortlistedTeamIds.length} teams` : 'All eligible'}
                        </strong>
                      </span>
                      {r.shortlistedTeamIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleClearShortlist(r.id)}
                          className="inline-flex items-center gap-0.5 text-rose-300 hover:text-rose-200 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" /> Clear
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2 py-1 rounded-lg border font-mono text-[11px] ${
                    weightTotal === 100
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                  }`}
                >
                  Total Weight: {weightTotal}%{weightTotal === 100 ? ' ✓' : ' (recommended 100%)'}
                </span>

                {rounds.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5 pl-2 border-l border-slate-800">
                    <span className="text-slate-400">Promote Top</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={promoteCount}
                      onChange={(e) => setPromoteCount(Math.max(1, Number(e.target.value) || 10))}
                      className="w-14 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-white text-center font-bold"
                    />
                    {rounds.slice(0, -1).map((fromR, i) => {
                      const toR = rounds[i + 1];
                      return (
                        <button
                          key={`${fromR.id}-${toR.id}`}
                          type="button"
                          disabled={savingRounds}
                          onClick={() => void handlePromoteTopN(fromR.id, toR.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/40 font-semibold cursor-pointer"
                        >
                          {getRoundShortLabel(fromR)} <ArrowUpRight className="w-3 h-3" />{' '}
                          {getRoundShortLabel(toR)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={savingRounds}
                onClick={() =>
                  void persistRounds(
                    draftRounds,
                    undefined,
                    `Saved ${draftRounds.length}-round setup & weights!`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {savingRounds ? 'Saving...' : `Save ${draftRounds.length} Rounds`}
              </button>
            </div>
          </div>
        )}

        {roundToast && (
          <div
            className={`text-xs rounded-lg px-3 py-2 border ${
              roundToast.ok
                ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                : 'text-rose-200 bg-rose-500/10 border-rose-500/30'
            }`}
          >
            {roundToast.text}
          </div>
        )}
      </div>

      {/* Sub-View Switcher */}
      {!showLeaderboardOnly && !showJudgeDeskOnly && (
        <div className="flex flex-wrap items-center gap-2">
          {canEditScores && (
            <button
              type="button"
              onClick={() => setSubView('evaluate')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition ${
                subView === 'evaluate'
                  ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              <ClipboardCheck className="w-4 h-4" />
              Judge Evaluation Sheet
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubView('matrix')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition ${
              subView === 'matrix'
                ? 'bg-purple-500/20 text-purple-200 border-purple-400/40'
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
            }`}
          >
            <Layers className="w-4 h-4" />
            Panel Matrix{activeJudgeCount > 0 ? ` (${activeJudgeCount} Judge${activeJudgeCount === 1 ? '' : 's'})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setSubView('leaderboard')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition ${
              subView === 'leaderboard'
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
            }`}
          >
            <Trophy className="w-4 h-4" />
            Live Leaderboard Dashboard
          </button>
        </div>
      )}

      {subView === 'evaluate' && canEditScores ? (
        <JudgeEvaluationDesk
          teams={roundEligibleTeams}
          allEntries={allEntries}
          judgeEmail={judgeEmail}
          judgeName={judgeName}
          roundId={selectedRound}
          roundLabel={currentRoundMeta.label}
          roundSubtitle={currentRoundMeta.subtitle}
          focusTeamId={focusTeamId}
          onClearFocusTeam={onClearFocusTeam}
          onScoreSaved={handleScoreSaved}
        />
      ) : subView === 'matrix' && !showLeaderboardOnly && !showJudgeDeskOnly ? (
        <MultiJudgePanelMatrix
          teams={roundEligibleTeams}
          allEntries={allEntries}
          accessEntries={accessEntries}
          actorEmail={judgeEmail}
          isMainAdmin={isOwner}
          roundId={selectedRound}
          roundLabel={currentRoundMeta.label}
          roundSubtitle={currentRoundMeta.subtitle}
          nextRoundLabel={nextRoundMeta?.label}
          nextRoundShortlist={nextRoundMeta?.shortlistedTeamIds}
          onToggleNextShortlist={
            nextRoundMeta ? (tid) => void handleToggleShortlist(nextRoundMeta.id, tid) : undefined
          }
          onScoreSaved={handleScoreSaved}
          onUnlocked={handleUnlocked}
        />
      ) : (
        <LeaderboardDashboard
          teams={
            leaderboardRoundView === 'overall'
              ? teams
              : getRoundEligibleTeams(teams, leaderboardRoundView, rounds)
          }
          allEntries={allEntries}
          actorEmail={judgeEmail}
          isMainAdmin={isOwner}
          roundView={leaderboardRoundView}
          roundsConfig={rounds}
          onUnlocked={handleUnlocked}
        />
      )}
    </div>
  );
};
