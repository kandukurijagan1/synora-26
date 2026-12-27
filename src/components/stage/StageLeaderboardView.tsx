import React, { useEffect, useMemo, useState } from 'react';
import { Trophy, Snowflake, ArrowLeft, Sparkles, Maximize2 } from 'lucide-react';
import { EventConfig } from '../../types';
import {
  DEFAULT_EVENT_CONFIG,
  PublicLeaderboardEntry,
  fetchEventConfig,
  fetchPublicLeaderboard,
} from '../../services/platformService';
import { getRoundDisplayName, getRoundShortLabel, normalizeEvaluationRounds } from '../../utils/evaluationRounds';
import { trafficController } from '../../utils/trafficController';

interface StageLeaderboardViewProps {
  onBackHome: () => void;
}

export const StageLeaderboardView: React.FC<StageLeaderboardViewProps> = ({ onBackHome }) => {
  const [config, setConfig] = useState<EventConfig>(DEFAULT_EVENT_CONFIG);
  const [entries, setEntries] = useState<PublicLeaderboardEntry[]>([]);
  const [lastUpdated, setLastUpdated] = useState<string>(new Date().toLocaleTimeString());

  const loadData = async () => {
    const [cfg, leaderboard] = await Promise.all([
      fetchEventConfig(false),
      fetchPublicLeaderboard(),
    ]);
    setConfig(cfg);
    setEntries(leaderboard);
    setLastUpdated(new Date().toLocaleTimeString());
  };

  useEffect(() => {
    let disposed = false;
    let timerId: number | undefined;

    // 0 WebSockets for public/projector viewers so 500+ phones never exhaust Supabase Realtime limits.
    // Adaptive polling relaxes automatically when trafficController detects elevated/heavy backend load.
    const scheduleNext = () => {
      if (disposed) return;
      const mult = trafficController.getPollingMultiplier();
      const delayMs = Math.round((20_000 + Math.floor(Math.random() * 8_000)) * mult);
      timerId = window.setTimeout(() => {
        if (disposed) return;
        if (!document.hidden) void loadData();
        scheduleNext();
      }, delayMs);
    };

    const onVisibility = () => {
      if (!document.hidden) void loadData();
    };

    void loadData();
    scheduleNext();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const roundsConfig = useMemo(
    () => normalizeEvaluationRounds(config.evaluationRounds),
    [config.evaluationRounds]
  );

  const ranked = useMemo(() => {
    return entries.map((e) => ({
      team: {
        teamId: e.teamId,
        teamName: e.teamName,
        college: e.college,
        problemStatement: e.problemStatement,
      },
      judgeCount: e.judgeCount,
      avg: e.overallScore ?? e.avgScore,
      roundAverages: e.roundAverages || {
        round1: e.round1Avg ?? null,
        round2: e.round2Avg ?? null,
        round3: e.round3Avg ?? null,
      },
    }));
  }, [entries]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.();
    } else {
      void document.exitFullscreen?.();
    }
  };

  return (
    <div className="min-h-[100svh] bg-gradient-to-br from-slate-950 via-[#070b1f] to-slate-950 text-white px-3 py-5 sm:px-6 sm:py-8 overflow-x-clip">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Top Stage Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
          <div className="flex items-center gap-4">
            <div className="p-3 rounded-2xl bg-amber-500/20 text-amber-300 border border-amber-400/30">
              <Trophy className="w-8 h-8" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight leading-tight">
                {config.eventName} <span className="text-cyan-400">Live Leaderboard</span>
              </h1>
              <p className="text-xs sm:text-sm text-slate-400 mt-1">
                {config.venue} · Live Round:{' '}
                <span className="uppercase text-amber-300 font-semibold">
                  {getRoundDisplayName(roundsConfig, config.activeRound)}
                </span>{' '}
                · Updated {lastUpdated}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              <Sparkles className="w-3.5 h-3.5 animate-pulse" /> Live
            </span>
            <button
              type="button"
              onClick={toggleFullscreen}
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300"
              title="Fullscreen projector mode"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Home
            </button>
          </div>
        </div>

        {/* Freeze Screen OR Live Rankings */}
        {config.leaderboardFrozen ? (
          <div className="py-24 px-6 text-center rounded-3xl bg-sky-950/30 border border-sky-500/40 space-y-5">
            <div className="inline-flex p-5 rounded-full bg-sky-500/20 text-sky-300 border border-sky-400/40">
              <Snowflake className="w-14 h-14 animate-pulse" />
            </div>
            <h2 className="text-4xl font-extrabold text-white">Scoreboard Frozen!</h2>
            <p className="text-base text-sky-200/90 max-w-xl mx-auto">
              Judges are finalizing the final scores. Stand by for the live winner reveal on stage!
            </p>
          </div>
        ) : (
          <>
            {ranked.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {ranked.slice(0, 3).map((r, i) => {
                  const styles = [
                    'from-amber-500/25 to-yellow-950/40 border-amber-400/60',
                    'from-slate-400/20 to-slate-900/60 border-slate-300/40',
                    'from-orange-600/20 to-stone-950/60 border-orange-500/40',
                  ];
                  const titles = ['🥇 1ST PLACE', '🥈 2ND PLACE', '🥉 3RD PLACE'];
                  return (
                    <div
                      key={r.team.teamId}
                      className={`rounded-3xl p-6 bg-gradient-to-br border-2 ${styles[i]} flex flex-col justify-between gap-4`}
                    >
                      <div className="text-sm font-bold tracking-wider text-amber-200">
                        {titles[i]}
                      </div>
                      <div>
                        <div className="text-2xl font-extrabold text-white">{r.team.teamName}</div>
                        <div className="text-sm text-slate-300 mt-1">{r.team.college}</div>
                        {r.team.problemStatement && (
                          <div className="text-xs text-cyan-200/90 mt-2 line-clamp-2">
                            {r.team.problemStatement}
                          </div>
                        )}
                      </div>
                      <div className="flex items-baseline justify-between pt-3 border-t border-white/10">
                        <span className="text-xs text-slate-400">
                          {r.judgeCount} Judge{r.judgeCount > 1 ? 's' : ''}
                        </span>
                        <span className="text-4xl font-black text-cyan-300">
                          {r.avg}
                          <span className="text-base font-normal text-slate-400"> / 100</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-x-auto mobile-scroll-x">
              <table className="w-full min-w-[560px] text-left">
                <thead className="bg-slate-950 text-slate-400 text-xs uppercase">
                  <tr>
                    <th className="px-3 sm:px-6 py-3 sm:py-4">Rank</th>
                    <th className="px-3 sm:px-6 py-3 sm:py-4">Team</th>
                    <th className="px-3 sm:px-6 py-3 sm:py-4">Problem Statement</th>
                    <th className="px-3 sm:px-6 py-3 sm:py-4 text-center">Judges</th>
                    <th className="px-3 sm:px-6 py-3 sm:py-4 text-center whitespace-nowrap">
                      {roundsConfig.map((rd) => getRoundShortLabel(rd)).join(' / ')}
                    </th>
                    <th className="px-3 sm:px-6 py-3 sm:py-4 text-right">Overall Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-sm sm:text-base">
                  {ranked.map((r, i) => (
                    <tr key={r.team.teamId} className="hover:bg-slate-800/30">
                      <td className="px-3 sm:px-6 py-3 sm:py-4 font-extrabold text-amber-300">#{i + 1}</td>
                      <td className="px-3 sm:px-6 py-3 sm:py-4">
                        <div className="font-bold text-white">{r.team.teamName}</div>
                        <div className="text-xs text-slate-400">{r.team.college}</div>
                      </td>
                      <td className="px-3 sm:px-6 py-3 sm:py-4 text-xs sm:text-sm text-cyan-200 max-w-xs sm:max-w-md truncate">
                        {r.team.problemStatement || '—'}
                      </td>
                      <td className="px-3 sm:px-6 py-3 sm:py-4 text-center text-xs sm:text-sm text-slate-300">
                        {r.judgeCount}
                      </td>
                      <td className="px-3 sm:px-6 py-3 sm:py-4 text-center text-xs font-mono text-slate-300 whitespace-nowrap">
                        {roundsConfig
                          .map((rd) => r.roundAverages[rd.id] ?? '—')
                          .join(' / ')}
                      </td>
                      <td className="px-3 sm:px-6 py-3 sm:py-4 text-right font-black text-cyan-300 text-lg sm:text-xl">
                        {r.avg}
                      </td>
                    </tr>
                  ))}
                  {ranked.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-6 py-16 text-center text-slate-500">
                        Waiting for judge evaluations to appear live...
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default StageLeaderboardView;
