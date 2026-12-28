import React, { useEffect, useMemo, useState } from 'react';
import { ShieldCheck, UserPlus, Trash2, Unlock, Search } from 'lucide-react';
import { TeamTicket } from '../../types';
import {
  AccessEntry,
  AccessRole,
  PRIMARY_ADMIN_EMAIL,
  fetchAccessList,
  grantAccess,
  isPrimaryAdmin,
  listTeamsFromSupabase,
  revokeAccess,
  syncAccessListToLocalSecurity,
  unlockProblemStatement,
} from '../../services/supabaseApi';
import { removeAuthorizedOrganizer } from '../../utils/security';

interface AccessManagerProps {
  currentUserEmail: string;
  teams?: TeamTicket[];
  onTeamProblemStatementUnlocked?: (teamId: string) => void;
}

export const AccessManager: React.FC<AccessManagerProps> = ({
  currentUserEmail,
  teams = [],
  onTeamProblemStatementUnlocked,
}) => {
  const [entries, setEntries] = useState<AccessEntry[]>([]);
  const [sbTeams, setSbTeams] = useState<TeamTicket[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AccessRole>('judge');
  const [teamSearch, setTeamSearch] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [updatingEmail, setUpdatingEmail] = useState<string | null>(null);

  const isOwner = isPrimaryAdmin(currentUserEmail);

  const loadList = async () => {
    const [list, liveTeams] = await Promise.all([
      fetchAccessList(),
      listTeamsFromSupabase(),
    ]);
    setEntries(list);
    setSbTeams(liveTeams);
    await syncAccessListToLocalSecurity(list);
  };

  useEffect(() => {
    if (isOwner) {
      loadList();
    }
  }, [isOwner]);

  const allMergedTeams = useMemo(() => {
    const mergedMap = new Map<string, TeamTicket>();
    teams.forEach((t) => mergedMap.set(t.teamId, t));
    sbTeams.forEach((t) => {
      const prev = mergedMap.get(t.teamId);
      mergedMap.set(t.teamId, { ...prev, ...t });
    });
    return Array.from(mergedMap.values());
  }, [teams, sbTeams]);

  const lockedTeams = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    return allMergedTeams.filter((t) => {
      if (!t.problemStatementLocked) return false;
      if (!q) return true;
      return (
        t.teamName.toLowerCase().includes(q) ||
        t.teamId.toLowerCase().includes(q) ||
        t.leaderName.toLowerCase().includes(q) ||
        (t.problemStatement || '').toLowerCase().includes(q)
      );
    });
  }, [allMergedTeams, teamSearch]);

  if (!isOwner) {
    return (
      <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-6 text-center text-rose-200 text-sm">
        Access Restricted: Only the primary admin (<strong>{PRIMARY_ADMIN_EMAIL}</strong>) can manage user access.
      </div>
    );
  }

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    const res = await grantAccess(currentUserEmail, email, role);
    setLoading(false);
    setFeedback(res.message);
    if (res.ok) {
      setEmail('');
      await loadList();
    }
  };

  const handleRevoke = async (targetEmail: string) => {
    const res = await revokeAccess(currentUserEmail, targetEmail);
    setFeedback(res.message);
    if (res.ok) {
      removeAuthorizedOrganizer(targetEmail);
      await loadList();
    }
  };

  const handleChangeRole = async (targetEmail: string, nextRole: AccessRole) => {
    if (targetEmail.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase()) return;
    setUpdatingEmail(targetEmail);
    setFeedback(null);
    const res = await grantAccess(currentUserEmail, targetEmail, nextRole);
    setUpdatingEmail(null);
    setFeedback(
      res.ok ? `Updated access role for ${targetEmail} to ${nextRole.toUpperCase()}.` : res.message
    );
    if (res.ok) {
      await loadList();
    }
  };

  const handleUnlockPS = async (teamId: string) => {
    setLoading(true);
    const res = await unlockProblemStatement(currentUserEmail, teamId);
    setLoading(false);
    setFeedback(res.message);
    if (res.ok) {
      onTeamProblemStatementUnlocked?.(teamId);
      await loadList();
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="bg-slate-900/70 border border-cyan-500/20 rounded-xl p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-cyan-500/15 text-cyan-300">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold">Primary Admin Access Control</h3>
            <p className="text-xs text-slate-400">
              Signed in as <span className="text-cyan-300">{PRIMARY_ADMIN_EMAIL}</span>. Granted Judges & Organizers sign in via Google Sign-In or Gmail OTP. Team Leaders sign in directly with their registered Google account.
            </p>
          </div>
        </div>

        <form
          onSubmit={handleGrant}
          className="flex flex-col sm:flex-row gap-3 bg-slate-900/60 border border-slate-800 rounded-xl p-4"
        >
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="user@example.com"
            className="flex-1 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-sm"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as AccessRole)}
            className="px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-sm"
          >
            <option value="judge">Event Jury / Judge</option>
            <option value="verifier">Certificate Verifier</option>
            <option value="coordinator">Student Event Coordinator</option>
            <option value="reception">Reception & QR Desk</option>
            <option value="admin">Faculty Admin</option>
          </select>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm disabled:opacity-50"
          >
            <UserPlus className="w-4 h-4" />
            Grant Access
          </button>
        </form>

        {feedback && (
          <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
            {feedback}
          </div>
        )}

        <div className="bg-slate-900/60 border border-slate-800 rounded-xl divide-y divide-slate-800">
          {entries.map((entry) => (
            <div key={entry.email} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 text-sm">
              <div>
                <div className="text-white font-medium">{entry.email}</div>
                <div className="text-xs text-slate-400">
                  Role: <span className="uppercase text-cyan-300">{entry.role}</span> · Granted by {entry.grantedBy}
                </div>
              </div>
              {entry.email !== PRIMARY_ADMIN_EMAIL && (
                <div className="flex items-center gap-2 shrink-0">
                  <select
                    aria-label={`Change role for ${entry.email}`}
                    value={entry.role}
                    disabled={updatingEmail === entry.email || loading}
                    onChange={(e) => void handleChangeRole(entry.email, e.target.value as AccessRole)}
                    className="px-2.5 py-1.5 bg-slate-950 border border-slate-700 hover:border-cyan-500/50 rounded-lg text-cyan-200 text-xs disabled:opacity-50"
                  >
                    <option value="judge">Event Jury / Judge</option>
                    <option value="verifier">Certificate Verifier</option>
                    <option value="coordinator">Student Event Coordinator</option>
                    <option value="reception">Reception &amp; QR Desk</option>
                    <option value="admin">Faculty Admin</option>
                  </select>
                  <button
                    type="button"
                    disabled={updatingEmail === entry.email || loading}
                    onClick={() => handleRevoke(entry.email)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke
                  </button>
                </div>
              )}
            </div>
          ))}
          {entries.length === 0 && (
            <div className="px-4 py-6 text-center text-slate-500 text-sm">
              No access entries found.
            </div>
          )}
        </div>
      </div>

      {/* Problem Statement Change Approval (Admin Override) */}
      <div className="space-y-3 bg-slate-900/70 border border-amber-500/30 rounded-xl p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-white font-semibold text-sm flex items-center gap-2">
              <Unlock className="w-4 h-4 text-amber-400" />
              Problem Statement Change Permission
            </h4>
            <p className="text-xs text-slate-400">
              If a team requests a change, unlock their selection so they can pick a new Problem Statement once in /#team.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={teamSearch}
              onChange={(e) => setTeamSearch(e.target.value)}
              placeholder="Search locked teams..."
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white"
            />
          </div>
        </div>

        <div className="bg-slate-950/60 border border-slate-800 rounded-xl divide-y divide-slate-800">
          {lockedTeams.map((team) => (
            <div
              key={team.teamId}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 text-sm"
            >
              <div>
                <div className="text-white font-medium">
                  {team.teamName}{' '}
                  <span className="text-xs font-mono text-slate-400">({team.teamId})</span>
                </div>
                <div className="text-xs text-cyan-300 mt-0.5">{team.problemStatement}</div>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => handleUnlockPS(team.teamId)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-xs font-semibold disabled:opacity-50"
              >
                <Unlock className="w-3.5 h-3.5" />
                Allow PS Change
              </button>
            </div>
          ))}
          {lockedTeams.length === 0 && (
            <div className="px-4 py-5 text-center text-slate-500 text-xs">
              No teams currently have a locked problem statement.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
