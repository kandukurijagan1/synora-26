import React, { useEffect, useMemo, useState } from 'react';
import {
  MessageSquareHeart,
  Download,
  RefreshCw,
  Loader2,
  Star,
  Globe,
  Sparkles,
  AlertTriangle,
  Quote,
  CheckCircle2,
  Clock,
  Copy,
  Check,
  Search,
  Phone,
  Mail,
  MessageSquare,
} from 'lucide-react';
import { FeedbackAnalyticsSnapshot, TeamFeedbackRecord, TeamTicket } from '../../types';
import { fetchFeedbackAnalytics } from '../../services/platformService';

interface FeedbackAnalyticsPanelProps {
  teams?: TeamTicket[];
  onOpenTeamDetails?: (team: TeamTicket) => void;
}

function csvSafeCell(value: unknown): string {
  const raw = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

const MetricBar: React.FC<{ label: string; value: number; colorClass: string }> = ({
  label,
  value,
  colorClass,
}) => {
  const pct = Math.max(0, Math.min(100, (value / 5) * 100));
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-300 font-medium">{label}</span>
        <span className="font-mono font-bold text-white">{value.toFixed(2)} / 5</span>
      </div>
      <div className="h-2 rounded-full bg-slate-950 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${colorClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
};

export const FeedbackAnalyticsPanel: React.FC<FeedbackAnalyticsPanelProps> = ({
  teams = [],
  onOpenTeamDetails,
}) => {
  const [data, setData] = useState<FeedbackAnalyticsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'analytics' | 'pending' | 'all_status'>('analytics');
  const [search, setSearch] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(75);

  const load = async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    const res = await fetchFeedbackAnalytics(forceRefresh);
    setLoading(false);
    if (!res.ok) {
      setError(res.message || 'Could not load feedback analytics.');
      return;
    }
    setData(res);
  };

  useEffect(() => {
    void load(false);
  }, []);

  const submittedMap = useMemo(() => {
    const map = new Map<string, TeamFeedbackRecord>();
    (data?.items || []).forEach((item) => {
      const id = String(item?.teamId || (item as any)?.team_id || '').toUpperCase();
      if (id) map.set(id, item);
    });
    return map;
  }, [data]);

  const checkedInTeams = useMemo(
    () =>
      teams
        .filter((t) => Boolean(t.checkedIn))
        .sort((a, b) => a.teamName.localeCompare(b.teamName)),
    [teams]
  );

  const pendingTeams = useMemo(
    () => checkedInTeams.filter((t) => !submittedMap.has(String(t?.teamId || '').toUpperCase())),
    [checkedInTeams, submittedMap]
  );

  const submittedTeamsCount = checkedInTeams.length > 0
    ? checkedInTeams.length - pendingTeams.length
    : data?.summary.totalResponses || 0;

  const totalTargetCount = checkedInTeams.length > 0
    ? checkedInTeams.length
    : data?.summary.checkedInTeams || 0;

  const completionPct =
    totalTargetCount > 0 ? Math.min(100, Math.round((submittedTeamsCount / totalTargetCount) * 100)) : 0;

  const filteredStatusTeams = useMemo(() => {
    const source = viewMode === 'pending' ? pendingTeams : checkedInTeams;
    const q = search.trim().toLowerCase();
    return source.filter((t) => {
      if (!q) return true;
      return (
        t.teamName.toLowerCase().includes(q) ||
        t.teamId.toLowerCase().includes(q) ||
        t.leaderName.toLowerCase().includes(q) ||
        t.leaderEmail.toLowerCase().includes(q) ||
        (t.leaderPhone || '').toLowerCase().includes(q) ||
        t.college.toLowerCase().includes(q)
      );
    });
  }, [viewMode, pendingTeams, checkedInTeams, search]);

  const copyText = async (key: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
    } catch {}
  };

  const pendingEmailsText = useMemo(
    () =>
      Array.from(
        new Set(pendingTeams.map((t) => t.leaderEmail.trim()).filter(Boolean))
      ).join(', '),
    [pendingTeams]
  );

  const reminderMessage = useMemo(
    () =>
      `Hi Team Leaders! Action needed to unlock your CRISPR '26 official certificates: please sign in to the Team Portal (${window.location.origin}${window.location.pathname}#team) with your leader Google account and submit the 45-second Event & Website Feedback form. Once submitted, your certificate unlocks immediately!`,
    []
  );

  const exportCsv = () => {
    if (!data || data.items.length === 0) return;
    const headers = [
      'Team ID',
      'Team Name',
      'College',
      'Submitted By',
      'Event Overall',
      'Content Quality',
      'Hands-On',
      'Mentorship',
      'Organization',
      'Website Overall',
      'Registration Ease',
      'Digital Pass',
      'Portal Speed',
      'NPS (0-10)',
      'Would Recommend',
      'Favorite Part',
      'Website Issues',
      'Event Suggestions',
      'Future Topics',
      'Quote Consent',
      'Updated At',
    ];
    const rows = data.items.map((r) =>
      [
        r.teamId,
        r.teamName || '',
        r.college || '',
        r.submittedByEmail || '',
        r.eventOverallRating,
        r.contentQualityRating,
        r.handsOnRating,
        r.mentorshipRating,
        r.organizationRating,
        r.websiteOverallRating,
        r.registrationEaseRating,
        r.digitalPassRating,
        r.portalSpeedRating,
        r.npsScore,
        r.wouldRecommend ? 'Yes' : 'No',
        r.favoritePart || '',
        r.websiteIssues || '',
        r.eventSuggestions || '',
        (r.futureTopics || []).join('; '),
        r.testimonialConsent ? 'Yes' : 'No',
        r.updatedAt || r.createdAt || '',
      ]
        .map(csvSafeCell)
        .join(',')
    );
    const blob = new Blob([[headers.map(csvSafeCell).join(','), ...rows].join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `CRISPR26_Feedback_Report_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPendingCsv = () => {
    const list = viewMode === 'all_status' ? checkedInTeams : pendingTeams;
    if (list.length === 0) return;
    const headers = [
      'Pass ID',
      'Team Name',
      'College',
      'Leader Name',
      'Leader Email',
      'Leader Phone',
      'Feedback Status',
      'Submitted At',
    ];
    const rows = list.map((t) => {
      const fb = submittedMap.get(String(t?.teamId || '').toUpperCase());
      return [
        t.teamId,
        t.teamName,
        t.college,
        t.leaderName,
        t.leaderEmail,
        t.leaderPhone || '',
        fb ? 'SUBMITTED' : 'PENDING',
        fb ? fb.updatedAt || fb.createdAt || '' : '',
      ]
        .map(csvSafeCell)
        .join(',');
    });
    const blob = new Blob([[headers.map(csvSafeCell).join(','), ...rows].join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `CRISPR26_Feedback_${viewMode === 'all_status' ? 'All_Status' : 'Pending'}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading && !data) {
    return (
      <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading Event &amp; Website feedback report...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-amber-500/35 bg-amber-950/30 p-5 text-xs text-amber-200 space-y-2">
        <div className="font-bold">Feedback analytics unavailable</div>
        <p>{error}</p>
        <p className="text-amber-300/80">
          Make sure migration <code>021_feedback_certificate_gate.sql</code> has been executed in Supabase SQL Editor.
        </p>
      </div>
    );
  }

  const s = data!.summary;
  const issueRows = data!.items.filter((i) => i.websiteIssues && i.websiteIssues.trim().length > 0);
  const testimonials = data!.items.filter(
    (i) => i.testimonialConsent && i.favoritePart && i.favoritePart.trim().length >= 10
  );

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 bg-slate-900/75 border border-emerald-500/30 rounded-xl p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-300 shrink-0">
              <MessageSquareHeart className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-white font-semibold text-sm sm:text-base">
                Event &amp; Website Feedback Tracker
              </h3>
              <p className="text-xs text-slate-400">
                Track who has submitted feedback and who still needs to submit to unlock certificates.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={viewMode === 'analytics' ? exportCsv : exportPendingCsv}
              disabled={
                viewMode === 'analytics'
                  ? !data || data.items.length === 0
                  : checkedInTeams.length === 0
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {viewMode === 'pending'
                ? 'Export Pending CSV'
                : viewMode === 'all_status'
                  ? 'Export Status CSV'
                  : 'Export Report CSV'}
            </button>
          </div>
        </div>

        {/* Completion Progress Bar */}
        <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-300 font-medium">
              Feedback Completion:{' '}
              <strong className="text-emerald-300">{submittedTeamsCount} Submitted</strong> ·{' '}
              <strong className="text-amber-300">
                {checkedInTeams.length > 0
                  ? pendingTeams.length
                  : Math.max(0, s.checkedInTeams - s.totalResponses)}{' '}
                Pending
              </strong>{' '}
              (of {totalTargetCount} checked-in teams)
            </span>
            <span className="font-mono font-bold text-white">{completionPct}%</span>
          </div>
          <div className="h-2 rounded-full bg-slate-950 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                completionPct === 100
                  ? 'bg-emerald-400'
                  : 'bg-gradient-to-r from-amber-400 to-emerald-400'
              }`}
              style={{ width: `${completionPct}%` }}
            />
          </div>
        </div>

        {/* View Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('analytics')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                viewMode === 'analytics'
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Submitted &amp; Analytics ({s.totalResponses})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('pending')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                viewMode === 'pending'
                  ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              Pending Feedback ({pendingTeams.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('all_status')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                viewMode === 'all_status'
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              All Checked-In ({checkedInTeams.length})
            </button>
          </div>

          {pendingTeams.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void copyText('emails', pendingEmailsText)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-cyan-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
              >
                {copiedKey === 'emails' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'emails' ? 'Copied Emails!' : 'Copy Pending Emails'}
              </button>
              <button
                type="button"
                onClick={() => void copyText('reminder', reminderMessage)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-500/35 text-[11px] font-semibold cursor-pointer"
              >
                {copiedKey === 'reminder' ? <Check className="w-3.5 h-3.5" /> : <MessageSquare className="w-3.5 h-3.5" />}
                {copiedKey === 'reminder' ? 'Copied Reminder!' : 'Copy Reminder Msg'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Pending / All Checked-In Visibility Table */}
      {viewMode !== 'analytics' ? (
        <div className="space-y-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search team, pass ID, leader, phone..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
            />
          </div>

          <div className="rounded-xl bg-slate-900/75 border border-slate-800 overflow-x-auto mobile-scroll-x">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-3">Team</th>
                  <th className="px-4 py-3">Leader &amp; Contact</th>
                  <th className="px-4 py-3">College</th>
                  <th className="px-4 py-3 text-center">Feedback Status</th>
                  <th className="px-4 py-3">Submitted / Ratings</th>
                  {onOpenTeamDetails && <th className="px-4 py-3 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filteredStatusTeams.length === 0 ? (
                  <tr>
                    <td colSpan={onOpenTeamDetails ? 6 : 5} className="px-4 py-10 text-center text-emerald-300 font-medium">
                      {viewMode === 'pending' && checkedInTeams.length > 0 && !search
                        ? '🎉 All checked-in teams have submitted feedback!'
                        : 'No matching checked-in teams found.'}
                    </td>
                  </tr>
                ) : (
                  filteredStatusTeams.slice(0, visibleLimit).map((t) => {
                    const fb = submittedMap.get(String(t?.teamId || '').toUpperCase());
                    return (
                      <tr
                        key={t.teamId}
                        className={fb ? 'bg-emerald-950/10 hover:bg-emerald-950/20' : 'bg-amber-950/10 hover:bg-amber-950/20'}
                      >
                        <td className="px-4 py-3">
                          <div className="font-bold text-white">{t.teamName}</div>
                          <div className="font-mono text-[10px] text-orange-300">{t.teamId}</div>
                        </td>
                        <td className="px-4 py-3 space-y-0.5">
                          <div className="font-medium text-slate-200">{t.leaderName}</div>
                          <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                            {/^[^\s@?#&]+@[^\s@?#&]+\.[^\s@?#&]+$/.test(String(t.leaderEmail || '').trim()) ? (
                              <a
                                href={`mailto:${String(t.leaderEmail).trim()}`}
                                className="inline-flex items-center gap-1 text-cyan-300 hover:underline truncate max-w-[200px]"
                              >
                                <Mail className="w-3 h-3 shrink-0" />
                                {t.leaderEmail}
                              </a>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-slate-400 truncate max-w-[200px]">
                                <Mail className="w-3 h-3 shrink-0" />
                                {t.leaderEmail}
                              </span>
                            )}
                            {t.leaderPhone && (
                              <a
                                href={`tel:${t.leaderPhone.replace(/[^+\d]/g, '')}`}
                                className="inline-flex items-center gap-1 text-emerald-300 hover:underline font-mono"
                              >
                                <Phone className="w-3 h-3 shrink-0" />
                                {t.leaderPhone}
                              </a>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-300 max-w-[200px] truncate">{t.college}</td>
                        <td className="px-4 py-3 text-center whitespace-nowrap">
                          {fb ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                              <CheckCircle2 className="w-3 h-3" /> Submitted
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                              <Clock className="w-3 h-3" /> Pending Feedback
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[11px] text-slate-300">
                          {fb ? (
                            <div>
                              <span className="text-amber-300 font-bold">Ev {fb.eventOverallRating}/5</span>
                              {' · '}
                              <span className="text-cyan-300 font-bold">Web {fb.websiteOverallRating}/5</span>
                              {' · '}
                              <span className="text-emerald-300 font-bold">NPS {fb.npsScore}</span>
                            </div>
                          ) : (
                            <span className="text-amber-200/80 italic">Certificate locked until submitted</span>
                          )}
                        </td>
                        {onOpenTeamDetails && (
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => onOpenTeamDetails(t)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Details
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
                {filteredStatusTeams.length > visibleLimit && (
                  <tr>
                    <td colSpan={onOpenTeamDetails ? 6 : 5} className="px-4 py-3 text-center bg-slate-950/50">
                      <button
                        type="button"
                        onClick={() => setVisibleLimit((n) => n + 75)}
                        className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        Show more ({filteredStatusTeams.length - visibleLimit} remaining of {filteredStatusTeams.length})
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="text-[10px] uppercase font-bold text-slate-400">Responses</div>
              <div className="text-2xl font-black text-white mt-1">{s.totalResponses}</div>
              <div className="text-[11px] text-emerald-300 mt-0.5">
                {s.responseRatePct}% of {s.checkedInTeams} checked-in
              </div>
            </div>
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="text-[10px] uppercase font-bold text-slate-400">Event Avg</div>
              <div className="text-2xl font-black text-amber-300 mt-1 flex items-center gap-1">
                {s.avgEventOverall.toFixed(2)}
                <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Out of 5.00</div>
            </div>
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="text-[10px] uppercase font-bold text-slate-400">Website Avg</div>
              <div className="text-2xl font-black text-cyan-300 mt-1 flex items-center gap-1">
                {s.avgWebsiteOverall.toFixed(2)}
                <Globe className="w-4 h-4 text-cyan-400" />
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Platform UX score</div>
            </div>
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="text-[10px] uppercase font-bold text-slate-400">Net Promoter Score</div>
              <div
                className={`text-2xl font-black mt-1 ${
                  s.npsScore >= 50 ? 'text-emerald-300' : s.npsScore >= 0 ? 'text-amber-300' : 'text-rose-300'
                }`}
              >
                {s.npsScore > 0 ? `+${s.npsScore}` : s.npsScore}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {s.promoters} promoters · {s.detractors} detractors
              </div>
            </div>
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="text-[10px] uppercase font-bold text-slate-400">Would Recommend</div>
              <div className="text-2xl font-black text-white mt-1">{s.recommendPct}%</div>
              <div className="text-[11px] text-slate-400 mt-0.5">Score ≥ 7 / 10</div>
            </div>
          </div>

          {/* Breakdown Bars */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-300">
                <Sparkles className="w-3.5 h-3.5" /> Event Experience Breakdown
              </div>
              <MetricBar label="Overall Event" value={s.avgEventOverall} colorClass="bg-amber-400" />
              <MetricBar label="Technical Content Quality" value={s.avgContentQuality} colorClass="bg-orange-400" />
              <MetricBar label="Hands-On Practical Sessions" value={s.avgHandsOn} colorClass="bg-emerald-400" />
              <MetricBar label="Mentors & Support" value={s.avgMentorship} colorClass="bg-sky-400" />
              <MetricBar label="Venue, Timing & Organization" value={s.avgOrganization} colorClass="bg-purple-400" />
            </div>

            <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-cyan-300">
                <Globe className="w-3.5 h-3.5" /> Website &amp; Platform UX Breakdown
              </div>
              <MetricBar label="Overall Website" value={s.avgWebsiteOverall} colorClass="bg-cyan-400" />
              <MetricBar label="Registration & Payment Flow" value={s.avgRegistrationEase} colorClass="bg-sky-400" />
              <MetricBar label="Digital Pass & QR Scan" value={s.avgDigitalPass} colorClass="bg-emerald-400" />
              <MetricBar label="Speed & Reliability" value={s.avgPortalSpeed} colorClass="bg-indigo-400" />
            </div>
          </div>

          {/* Future Topics + Website Issues + Consented Testimonials */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-4 space-y-2.5">
              <div className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                Top Requested Future Topics
              </div>
              {data!.topTopics.length === 0 ? (
                <p className="text-xs text-slate-500">No topic votes yet.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data!.topTopics.map((t) => (
                    <span
                      key={t.topic}
                      className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-cyan-500/15 text-cyan-200 border border-cyan-500/30"
                    >
                      {t.topic} <strong className="text-white ml-1">{t.count}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-rose-300">
                <AlertTriangle className="w-3.5 h-3.5" /> Website Issues Reported ({issueRows.length})
              </div>
              {issueRows.length === 0 ? (
                <p className="text-xs text-slate-500">No website bugs or friction reported yet.</p>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {issueRows.map((r) => (
                    <div key={r.teamId} className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800 text-xs">
                      <div className="font-mono text-[10px] text-rose-300">
                        {r.teamId} · {r.teamName}
                      </div>
                      <p className="text-slate-200 mt-0.5 break-words">{r.websiteIssues}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl bg-slate-900/75 border border-slate-800 p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-300">
                <Quote className="w-3.5 h-3.5" /> Consented Highlights ({testimonials.length})
              </div>
              {testimonials.length === 0 ? (
                <p className="text-xs text-slate-500">No consented quotes yet.</p>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {testimonials.map((r) => (
                    <div key={r.teamId} className="p-2.5 rounded-lg bg-emerald-950/25 border border-emerald-500/25 text-xs">
                      <p className="text-emerald-100 italic break-words">&ldquo;{r.favoritePart}&rdquo;</p>
                      <div className="text-[10px] text-emerald-300/80 mt-1">
                        — {r.teamName || r.teamId}
                        {r.college ? `, ${r.college}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Responses Table */}
          <div className="rounded-xl bg-slate-900/75 border border-slate-800 overflow-x-auto mobile-scroll-x">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2.5">Team</th>
                  <th className="px-3 py-2.5 text-center">Event ★</th>
                  <th className="px-3 py-2.5 text-center">Website ★</th>
                  <th className="px-3 py-2.5 text-center">NPS</th>
                  <th className="px-3 py-2.5">Highlight</th>
                  <th className="px-3 py-2.5">Suggestion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {data!.items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-10 text-center text-slate-500">
                      No feedback submitted yet.
                    </td>
                  </tr>
                ) : (
                  data!.items.map((r) => (
                    <tr key={r.teamId} className="hover:bg-slate-800/30">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-white">{r.teamName || r.teamId}</div>
                        <div className="font-mono text-[10px] text-cyan-300">{r.teamId}</div>
                      </td>
                      <td className="px-3 py-2.5 text-center font-bold text-amber-300">
                        {r.eventOverallRating}/5
                      </td>
                      <td className="px-3 py-2.5 text-center font-bold text-cyan-300">
                        {r.websiteOverallRating}/5
                      </td>
                      <td className="px-3 py-2.5 text-center font-bold text-emerald-300">
                        {r.npsScore}/10
                      </td>
                      <td className="px-3 py-2.5 text-slate-200 max-w-xs break-words">
                        {r.favoritePart || '—'}
                      </td>
                      <td className="px-3 py-2.5 text-slate-400 max-w-xs break-words">
                        {r.eventSuggestions || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
