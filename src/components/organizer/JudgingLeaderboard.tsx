import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, Layers, Trophy } from 'lucide-react';
import { TeamTicket } from '../../types';
import {
  AccessEntry,
  JudgeScoreEntry,
  fetchAllMultiJudgeScores,
  fetchMyJudgeScores,
  isPrimaryAdmin,
  fetchAccessList,
  subscribeToMultiJudgeRealtime,
} from '../../services/supabaseApi';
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

  useEffect(() => {
    if (focusTeamId && canEditScores && !showLeaderboardOnly) {
      setSubView('evaluate');
    }
  }, [focusTeamId, canEditScores, showLeaderboardOnly]);

  const loadAll = async () => {
    if (showJudgeDeskOnly) {
      const list = await fetchMyJudgeScores(judgeEmail);
      setAllEntries(list);
      return;
    }
    const [list, access] = await Promise.all([
      fetchAllMultiJudgeScores(),
      fetchAccessList().catch(() => [] as AccessEntry[]),
    ]);
    setAllEntries(list);
    setAccessEntries(access);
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

  useEffect(() => {
    let debounceTimer: number | undefined;
    const scheduleReload = () => {
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (!document.hidden) void loadAll();
      }, 450);
    };

    void loadAll();
    const unsub = subscribeToMultiJudgeRealtime(() => {
      scheduleReload();
    });
    const onVisibility = () => {
      if (!document.hidden) void loadAll();
    };
    const interval = window.setInterval(() => {
      if (!document.hidden) void loadAll();
    }, 60_000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsub();
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const handleScoreSaved = (saved: JudgeScoreEntry) => {
    setAllEntries((prev) => {
      const idx = prev.findIndex(
        (e) =>
          e.teamId === saved.teamId &&
          e.judgeEmail.toLowerCase() === saved.judgeEmail.toLowerCase()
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

  const handleUnlocked = (teamId: string, targetJudgeEmail: string) => {
    setAllEntries((prev) =>
      prev.map((e) =>
        e.teamId === teamId &&
        e.judgeEmail.toLowerCase() === targetJudgeEmail.toLowerCase()
          ? { ...e, locked: false }
          : e
      )
    );
  };

  return (
    <div className="space-y-4">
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
          teams={teams}
          allEntries={allEntries}
          judgeEmail={judgeEmail}
          judgeName={judgeName}
          focusTeamId={focusTeamId}
          onClearFocusTeam={onClearFocusTeam}
          onScoreSaved={handleScoreSaved}
        />
      ) : subView === 'matrix' && !showLeaderboardOnly && !showJudgeDeskOnly ? (
        <MultiJudgePanelMatrix
          teams={teams}
          allEntries={allEntries}
          accessEntries={accessEntries}
          actorEmail={judgeEmail}
          isMainAdmin={isOwner}
          onScoreSaved={handleScoreSaved}
          onUnlocked={handleUnlocked}
        />
      ) : (
        <LeaderboardDashboard
          teams={teams}
          allEntries={allEntries}
          actorEmail={judgeEmail}
          isMainAdmin={isOwner}
          onUnlocked={handleUnlocked}
        />
      )}
    </div>
  );
};
