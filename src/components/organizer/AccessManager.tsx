import React, { useEffect, useMemo, useState } from 'react';
import { ShieldCheck, ShieldAlert, UserPlus, Trash2, Unlock, Search, CheckCircle2, Lock } from 'lucide-react';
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
import {
  BlockedEmailEntry,
  SecurityAlertEntry,
  acknowledgeSecurityAlert,
  adminBlockEmail,
  adminUnblockEmail,
  fetchBlockedEmails,
  fetchSecurityAlerts,
  setSecurityLockdown,
} from '../../services/platformService';
import { removeAuthorizedOrganizer } from '../../utils/security';
import { SecurityGuardStatusCard } from './SecurityGuardStatusCard';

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
  const [alerts, setAlerts] = useState<SecurityAlertEntry[]>([]);
  const [alertsNotice, setAlertsNotice] = useState<string | null>(null);
  const [blockedEntries, setBlockedEntries] = useState<BlockedEmailEntry[]>([]);
  const [blockedNotice, setBlockedNotice] = useState<string | null>(null);
  const [blockEmailInput, setBlockEmailInput] = useState('');
  const [blockReasonInput, setBlockReasonInput] = useState('');
  const [lockdownReason, setLockdownReason] = useState('');
  const [lockdownPhrase, setLockdownPhrase] = useState('');

  const isOwner = isPrimaryAdmin(currentUserEmail);

  const loadList = async () => {
    const [list, liveTeams, alertRes, blockedRes] = await Promise.all([
      fetchAccessList(),
      listTeamsFromSupabase(),
      fetchSecurityAlerts(false, 25),
      fetchBlockedEmails(),
    ]);
    setEntries(list);
    setSbTeams(liveTeams);
    if (alertRes.ok) {
      setAlerts(alertRes.alerts);
      setAlertsNotice(null);
    } else if (alertRes.missingMigration) {
      setAlerts([]);
      setAlertsNotice('Apply Migration 044 to enable live security alerts and emergency lockdown.');
    }
    if (blockedRes.ok) {
      setBlockedEntries(blockedRes.entries);
      setBlockedNotice(null);
    } else if (blockedRes.missingMigration) {
      setBlockedEntries([]);
      setBlockedNotice('Apply Migration 047 to enable unknown Organizer email auto-blocking.');
    }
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
    const target = entries.find((e) => e.email.toLowerCase() === targetEmail.toLowerCase());
    if (target?.role === 'admin') {
      const typed = window.prompt(
        `Confirm revoking ADMIN access for ${targetEmail}.\nType REVOKE to continue:`
      );
      if (typed?.trim().toUpperCase() !== 'REVOKE') {
        setFeedback('Admin revocation cancelled.');
        return;
      }
    }
    const res = await revokeAccess(currentUserEmail, targetEmail);
    setFeedback(res.message);
    if (res.ok) {
      removeAuthorizedOrganizer(targetEmail);
      await loadList();
    }
  };

  const handleLockdownToggle = async (enable: boolean) => {
    setLoading(true);
    const res = await setSecurityLockdown(enable, lockdownReason, lockdownPhrase);
    setLoading(false);
    setFeedback(res.message);
    if (res.ok) {
      setLockdownPhrase('');
      setLockdownReason('');
      await loadList();
    }
  };

  const handleAckAlert = async (alertId: string) => {
    const res = await acknowledgeSecurityAlert(alertId);
    if (res.ok) {
      await loadList();
    } else if (res.message) {
      setFeedback(res.message);
    }
  };

  const handleManualBlockEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blockEmailInput.trim()) return;
    setLoading(true);
    const res = await adminBlockEmail(blockEmailInput, blockReasonInput || 'Blocked manually from Organizer Desk', 24);
    setLoading(false);
    setFeedback(res.message);
    if (res.ok) {
      setBlockEmailInput('');
      setBlockReasonInput('');
      await loadList();
    }
  };

  const handleUnblockEmail = async (targetEmail: string) => {
    setLoading(true);
    const res = await adminUnblockEmail(targetEmail);
    setLoading(false);
    setFeedback(res.message);
    if (res.ok) {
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

      {/* 7-Layer Full-Stack Security Guard Posture */}
      <SecurityGuardStatusCard
        alertsActive={!alertsNotice}
        unackedAlerts={alerts.filter((a) => !a.acknowledged).length}
      />

      {/* Emergency Security Lockdown & 2-Step Verification Reminder */}
      <div className="space-y-3 bg-rose-950/30 border border-rose-500/35 rounded-xl p-4">
        <div className="flex items-start gap-2.5">
          <Lock className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h4 className="text-white font-semibold text-sm">Emergency Security Lockdown (Data-Preserving)</h4>
            <p className="text-xs text-rose-200/80">
              Freezes registrations, Team Portal, submissions, and all non-admin modifications while preserving 100% of participant data. Ensure <strong>Google Account 2-Step Verification</strong> is enabled on every Admin account.
            </p>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={lockdownReason}
            onChange={(e) => setLockdownReason(e.target.value)}
            placeholder="Incident reason (optional)"
            className="flex-1 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
          />
          <input
            type="text"
            value={lockdownPhrase}
            onChange={(e) => setLockdownPhrase(e.target.value)}
            placeholder="Type LOCKDOWN or UNLOCK"
            className="sm:w-48 px-3 py-2 bg-slate-950 border border-rose-500/40 rounded-lg text-white text-xs font-mono"
          />
          <button
            type="button"
            disabled={loading || lockdownPhrase.trim().toUpperCase() !== 'LOCKDOWN'}
            onClick={() => void handleLockdownToggle(true)}
            className="px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs disabled:opacity-40"
          >
            Freeze
          </button>
          <button
            type="button"
            disabled={loading || lockdownPhrase.trim().toUpperCase() !== 'UNLOCK'}
            onClick={() => void handleLockdownToggle(false)}
            className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs disabled:opacity-40"
          >
            Lift
          </button>
        </div>
      </div>

      {/* Live Security Alerts Feed */}
      <div className="space-y-3 bg-slate-900/70 border border-slate-700 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-white font-semibold text-sm flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            Security Alerts &amp; Privilege Audit
          </h4>
          <span className="text-[11px] font-mono text-slate-400">
            {alerts.filter((a) => !a.acknowledged).length} unacknowledged
          </span>
        </div>
        {alertsNotice ? (
          <div className="text-xs text-slate-400 bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2.5">
            {alertsNotice}
          </div>
        ) : alerts.length === 0 ? (
          <div className="text-xs text-slate-500 px-3 py-4 text-center">No security alerts recorded.</div>
        ) : (
          <div className="bg-slate-950/60 border border-slate-800 rounded-xl divide-y divide-slate-800 max-h-72 overflow-y-auto">
            {alerts.map((a) => (
              <div key={a.id} className="px-3 py-2.5 flex items-start justify-between gap-3 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`uppercase font-mono px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      a.severity === 'critical' ? 'bg-rose-500/20 text-rose-300' :
                      a.severity === 'high' ? 'bg-orange-500/20 text-orange-300' :
                      'bg-amber-500/20 text-amber-300'
                    }`}>{a.severity}</span>
                    <span className="text-white font-medium break-words">{a.summary}</span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {a.actor_email || 'system'} · {new Date(a.created_at).toLocaleString('en-IN')}
                  </div>
                </div>
                {!a.acknowledged ? (
                  <button
                    type="button"
                    onClick={() => void handleAckAlert(a.id)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-cyan-200 shrink-0"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    Ack
                  </button>
                ) : (
                  <span className="text-[10px] text-emerald-400 shrink-0">Acked</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Blocked Emails (Auto-blocks spam after 3 unknown Organizer Desk attempts in 10m) */}
      <div className="space-y-3 bg-slate-900/70 border border-rose-500/30 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h4 className="text-white font-semibold text-sm flex items-center gap-2">
            <Lock className="w-4 h-4 text-rose-400" />
            Blocked Emails (Spam Auto-Block)
          </h4>
          <span className="text-[11px] font-mono text-slate-400">
            {blockedEntries.filter((b) => b.active).length} active · auto-blocks at 3 tries / 10m
          </span>
        </div>

        <form onSubmit={handleManualBlockEmail} className="flex flex-col sm:flex-row gap-2">
          <input
            type="email"
            required
            value={blockEmailInput}
            onChange={(e) => setBlockEmailInput(e.target.value)}
            placeholder="spammer@example.com"
            className="flex-1 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
          />
          <input
            type="text"
            value={blockReasonInput}
            onChange={(e) => setBlockReasonInput(e.target.value)}
            placeholder="Reason (optional)"
            className="sm:w-56 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
          />
          <button
            type="submit"
            disabled={loading}
            className="px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs disabled:opacity-50"
          >
            Block 24h
          </button>
        </form>

        {blockedNotice ? (
          <div className="text-xs text-slate-400 bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2.5">
            {blockedNotice}
          </div>
        ) : blockedEntries.filter((b) => b.active).length === 0 ? (
          <div className="text-xs text-slate-500 px-3 py-3 text-center">No blocked emails right now.</div>
        ) : (
          <div className="bg-slate-950/60 border border-slate-800 rounded-xl divide-y divide-slate-800 max-h-60 overflow-y-auto">
            {blockedEntries
              .filter((b) => b.active)
              .map((entry) => (
                <div key={entry.email} className="px-3 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="text-white font-mono break-all">{entry.email}</div>
                    <div className="text-[11px] text-slate-400">
                      {entry.reason} · {entry.attempt_count} attempt(s)
                      {entry.expires_at ? ` · until ${new Date(entry.expires_at).toLocaleString('en-IN')}` : ' · permanent'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handleUnblockEmail(entry.email)}
                    className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-semibold shrink-0 disabled:opacity-50"
                  >
                    Unblock
                  </button>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
};
