import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Megaphone,
  Send,
  Trash2,
  Download,
  CheckCircle2,
  Award,
  Users,
  ClipboardCheck,
  RefreshCw,
} from 'lucide-react';
import { TeamTicket } from '../../types';
import {
  AnnouncementLevel,
  EventAnnouncement,
  JudgeScore,
  JudgeScoreEntry,
  dismissAnnouncement,
  fetchAccessList,
  fetchActiveAnnouncements,
  fetchAllMultiJudgeScores,
  fetchJudgeScores,
  publishAnnouncement,
  subscribeToAnnouncementsRealtime,
  subscribeToScoresRealtime,
} from '../../services/supabaseApi';

interface OrganizerAnalyticsHubProps {
  teams: TeamTicket[];
  organizerEmail: string;
}

export const OrganizerAnalyticsHub: React.FC<OrganizerAnalyticsHubProps> = ({
  teams,
  organizerEmail,
}) => {
  const [scoresMap, setScoresMap] = useState<Record<string, JudgeScore>>({});
  const [multiScores, setMultiScores] = useState<JudgeScoreEntry[]>([]);
  const [registeredJudges, setRegisteredJudges] = useState<string[]>([]);
  const [announcements, setAnnouncements] = useState<EventAnnouncement[]>([]);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [level, setLevel] = useState<AnnouncementLevel>('info');
  const [publishing, setPublishing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadAnnouncements = async () => {
    const list = await fetchActiveAnnouncements();
    setAnnouncements(list);
  };

  const loadJudgeMatrixData = () => {
    void fetchAllMultiJudgeScores()
      .then((multi) => {
        setMultiScores(multi);
        const grouped: Record<string, JudgeScoreEntry[]> = {};
        multi.forEach((entry) => {
          if (!grouped[entry.teamId]) grouped[entry.teamId] = [];
          grouped[entry.teamId].push(entry);
        });
        const derived: Record<string, JudgeScore> = {};
        Object.entries(grouped).forEach(([teamId, rows]) => {
          const avg = (k: 'innovation' | 'execution' | 'presentation' | 'impact') =>
            Math.round((rows.reduce((s, r) => s + r[k], 0) / rows.length) * 10) / 10;
          const innov = avg('innovation');
          const exec = avg('execution');
          const pitch = avg('presentation');
          const impact = avg('impact');
          derived[teamId] = {
            teamId,
            innovation: innov,
            execution: exec,
            presentation: pitch,
            impact,
            totalScore: Math.round((innov + exec + pitch + impact) * 10) / 10,
            judgeEmail: `${rows.length} Judge(s)`,
            locked: rows.every((r) => r.locked),
          };
        });
        setScoresMap(derived);
      })
      .catch(() => {
        void fetchJudgeScores().then((scores) => {
          const map: Record<string, JudgeScore> = {};
          scores.forEach((s) => {
            map[s.teamId] = s;
          });
          setScoresMap(map);
        });
      });
    void fetchAccessList()
      .then((entries) => {
        setRegisteredJudges(
          entries
            .filter((e) => e.role === 'judge')
            .map((e) => e.email.trim().toLowerCase())
        );
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadJudgeMatrixData();
    loadAnnouncements();
    let scoreTimer: number | undefined;
    const unsubAnn = subscribeToAnnouncementsRealtime(() => {
      loadAnnouncements();
    });
    const unsubScores = subscribeToScoresRealtime(() => {
      if (scoreTimer !== undefined) window.clearTimeout(scoreTimer);
      scoreTimer = window.setTimeout(() => {
        if (!document.hidden) loadJudgeMatrixData();
      }, 1500);
    });
    return () => {
      unsubAnn();
      unsubScores();
      if (scoreTimer !== undefined) window.clearTimeout(scoreTimer);
    };
  }, []);

  const stats = useMemo(() => {
    const total = teams.length;
    const checkedIn = teams.filter((t) => t.checkedIn).length;
    const internal = teams.filter((t) => t.collegeType === 'internal').length;
    const external = total - internal;
    const psLocked = teams.filter((t) => t.problemStatementLocked).length;
    const scored = teams.filter((t) => Boolean(scoresMap[t.teamId])).length;
    const released = teams.filter((t) => t.certificateStatus === 'issued').length;
    const avgScore =
      scored > 0
        ? (
            Object.values(scoresMap).reduce((sum, s) => sum + s.totalScore, 0) / scored
          ).toFixed(1)
        : '—';

    const trackCounts: Record<string, { total: number; present: number }> = {};
    teams.forEach((t) => {
      const key = (t.problemStatementLocked && t.problemStatement) ? t.problemStatement : t.track || 'Unassigned';
      if (!trackCounts[key]) trackCounts[key] = { total: 0, present: 0 };
      trackCounts[key].total += 1;
      if (t.checkedIn) trackCounts[key].present += 1;
    });

    const sortedTracks = Object.entries(trackCounts).sort((a, b) => b[1].total - a[1].total);

    return {
      total,
      checkedIn,
      internal,
      external,
      psLocked,
      scored,
      released,
      avgScore,
      sortedTracks,
    };
  }, [teams, scoresMap]);

  const judgeMatrix = useMemo(() => {
    const eligibleIds = new Set(
      teams.filter((t) => Boolean(t.checkedIn && t.problemStatementLocked)).map((t) => t.teamId)
    );
    const eligibleCount = eligibleIds.size;

    const allJudgeEmails = new Set<string>(registeredJudges);
    const byJudge: Record<string, JudgeScoreEntry[]> = {};
    multiScores.forEach((entry) => {
      const email = entry.judgeEmail.trim().toLowerCase();
      if (!email) return;
      allJudgeEmails.add(email);
      if (!byJudge[email]) byJudge[email] = [];
      byJudge[email].push(entry);
    });

    return Array.from(allJudgeEmails)
      .sort()
      .map((email) => {
        const entries = (byJudge[email] || []).filter((e) => eligibleIds.has(e.teamId));
        const uniqueTeams = new Set(entries.map((e) => e.teamId)).size;
        const missing = Math.max(0, eligibleCount - uniqueTeams);
        const avg =
          entries.length > 0
            ? (entries.reduce((sum, e) => sum + e.totalScore, 0) / entries.length).toFixed(1)
            : '—';
        const pct = eligibleCount > 0 ? Math.min(100, Math.round((uniqueTeams / eligibleCount) * 100)) : 0;
        return { email, evaluated: uniqueTeams, eligibleCount, missing, avg, pct };
      });
  }, [teams, multiScores, registeredJudges]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !message.trim()) return;
    setPublishing(true);
    setStatusMsg(null);
    const res = await publishAnnouncement(title, message, level, organizerEmail);
    setPublishing(false);
    if (res.ok) {
      setTitle('');
      setMessage('');
      setStatusMsg('Broadcast published live to all participant screens!');
      loadAnnouncements();
    } else {
      setStatusMsg(res.message || 'Failed to publish broadcast.');
    }
  };

  const handleDismiss = async (id: string) => {
    await dismissAnnouncement(id);
    loadAnnouncements();
  };

  const handleMasterExport = () => {
    const headers = [
      'Team ID',
      'Team Name',
      'Category',
      'College Type',
      'College',
      'Leader Name',
      'Leader Email',
      'Leader Phone',
      'Members',
      'Checked In',
      'Check-In Time',
      'Problem Statement',
      'PS Locked',
      'Judge Score (100)',
      'Certificate Status',
    ];
    const rows = teams.map((t) => {
      const s = scoresMap[t.teamId];
      const members = Array.isArray(t.members) ? t.members.join(' | ') : t.members || '';
      return [
        t.teamId,
        t.teamName,
        t.participantCategory || 'student',
        t.collegeType || 'external',
        t.college,
        t.leaderName,
        t.leaderEmail,
        t.leaderPhone || '',
        members,
        t.checkedIn ? 'YES' : 'NO',
        t.checkinTime || '',
        t.problemStatement || '',
        t.problemStatementLocked ? 'YES' : 'NO',
        s ? s.totalScore : '',
        t.certificateStatus || 'pending',
      ]
        .map((v) => {
          const raw = String(v ?? '');
          const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
          return `"${safe.replace(/"/g, '""')}"`;
        })
        .join(',');
    });
    const csv = [
      headers.map((h) => `"${String(h).replace(/"/g, '""')}"`).join(','),
      ...rows,
    ].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `synora26-master-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header & Master Export */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-900/70 border border-purple-500/30 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-purple-500/15 text-purple-300">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold">Live Command Analytics & Broadcast</h3>
            <p className="text-xs text-slate-400">
              Real-time event funnel, judging coverage, and instant participant announcements.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleMasterExport}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-purple-500 hover:bg-purple-400 text-white font-semibold text-xs"
        >
          <Download className="w-4 h-4" />
          Export Master Report CSV
        </button>
      </div>

      {/* Telemetry Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-cyan-400" /> Internal / External
          </div>
          <div className="text-xl font-bold text-white mt-1">
            {stats.internal} <span className="text-slate-500 text-sm">/</span> {stats.external}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">SIMATS vs External teams</div>
        </div>

        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Problem Statements Locked
          </div>
          <div className="text-xl font-bold text-emerald-300 mt-1">
            {stats.psLocked} <span className="text-slate-500 text-sm">/ {stats.total}</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Locked via /#team portal</div>
        </div>

        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <Award className="w-3.5 h-3.5 text-amber-400" /> Judging Coverage
          </div>
          <div className="text-xl font-bold text-amber-300 mt-1">
            {stats.scored} <span className="text-slate-500 text-sm">/ {stats.total}</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Avg Score: {stats.avgScore} / 100</div>
        </div>

        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">Attendance Conversion</div>
          <div className="text-xl font-bold text-cyan-300 mt-1">
            {stats.total > 0 ? Math.round((stats.checkedIn / stats.total) * 100) : 0}%
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {stats.checkedIn} checked in · {stats.released} certs released
          </div>
        </div>
      </div>

      {/* Track / Problem Statement Distribution */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
        <h4 className="text-sm font-semibold text-white">Track & Problem Statement Breakdown</h4>
        <div className="space-y-2.5">
          {stats.sortedTracks.map(([label, counts]) => {
            const pct = stats.total > 0 ? Math.round((counts.total / stats.total) * 100) : 0;
            return (
              <div key={label} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-200 truncate max-w-[70%]">{label}</span>
                  <span className="text-slate-400">
                    {counts.total} teams ({counts.present} present) · {pct}%
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-950 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-cyan-500 to-purple-500"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
          {stats.sortedTracks.length === 0 && (
            <div className="text-xs text-slate-500">No team data available yet.</div>
          )}
        </div>
      </div>

      {/* Judge Completion Matrix */}
      <div className="bg-slate-900/60 border border-amber-500/30 rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="w-5 h-5 text-amber-400" />
            <div>
              <h4 className="text-sm font-semibold text-white">Judge Completion Matrix</h4>
              <p className="text-xs text-slate-400">
                Per-judge evaluation progress across eligible teams (Checked In + PS Locked).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadJudgeMatrixData}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
            title="Refresh judge matrix"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {judgeMatrix.length === 0 ? (
          <div className="text-xs text-slate-500 py-3">
            No judge accounts or multi-judge evaluations recorded yet. Grant judge access in Access Control or submit scores to populate this matrix.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-400 uppercase border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Judge</th>
                  <th className="py-2 px-3">Progress</th>
                  <th className="py-2 px-3 text-center">Scored / Eligible</th>
                  <th className="py-2 px-3 text-center">Missing</th>
                  <th className="py-2 px-3 text-center">Avg Given</th>
                  <th className="py-2 pl-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {judgeMatrix.map((row) => (
                  <tr key={row.email}>
                    <td className="py-2.5 pr-3 font-medium text-white">{row.email}</td>
                    <td className="py-2.5 px-3 min-w-[140px]">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 bg-slate-950 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${
                              row.pct >= 100 ? 'bg-emerald-500' : 'bg-amber-500'
                            }`}
                            style={{ width: `${row.pct}%` }}
                          />
                        </div>
                        <span className="text-slate-400 font-mono w-9 text-right">{row.pct}%</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono text-cyan-300">
                      {row.evaluated} / {row.eligibleCount}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono text-rose-300">
                      {row.missing}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono text-slate-200">{row.avg}</td>
                    <td className="py-2.5 pl-3 text-right">
                      {row.eligibleCount > 0 && row.missing === 0 ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                          Complete ✓
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                          {row.missing} Pending
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Live Event Announcement Broadcast */}
      <div className="bg-slate-900/70 border border-cyan-500/30 rounded-xl p-4 space-y-4">
        <div className="flex items-center gap-2">
          <Megaphone className="w-5 h-5 text-cyan-400" />
          <div>
            <h4 className="text-white font-semibold text-sm">Live Event Broadcast</h4>
            <p className="text-xs text-slate-400">
              Push real-time alerts to Home (/) and Team Portal (/#team) immediately.
            </p>
          </div>
        </div>

        <form onSubmit={handlePublish} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Alert title (e.g. Judging Starts in 15m)"
            className="sm:col-span-4 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-sm"
          />
          <input
            type="text"
            required
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Message for participants..."
            className="sm:col-span-5 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-sm"
          />
          <select
            value={level}
            onChange={(e) => setLevel(e.target.value as AnnouncementLevel)}
            className="sm:col-span-1 px-2 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
          >
            <option value="info">Info</option>
            <option value="warning">Warn</option>
            <option value="urgent">Urgent</option>
          </select>
          <button
            type="submit"
            disabled={publishing}
            className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            {publishing ? 'Sending...' : 'Broadcast'}
          </button>
        </form>

        {statusMsg && (
          <div className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
            {statusMsg}
          </div>
        )}

        {announcements.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-slate-800">
            <div className="text-xs font-semibold text-slate-400 uppercase">Active Broadcasts</div>
            {announcements.map((a) => (
              <div
                key={a.id}
                className="flex items-center justify-between gap-3 bg-slate-950/70 border border-slate-800 rounded-lg px-3 py-2 text-xs"
              >
                <div>
                  <span
                    className={`uppercase font-bold mr-2 ${
                      a.level === 'urgent'
                        ? 'text-rose-400'
                        : a.level === 'warning'
                        ? 'text-amber-400'
                        : 'text-cyan-400'
                    }`}
                  >
                    [{a.level}]
                  </span>
                  <span className="text-white font-semibold">{a.title}:</span>{' '}
                  <span className="text-slate-300">{a.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDismiss(a.id)}
                  className="text-rose-300 hover:text-rose-200 p-1"
                  title="Clear announcement"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
