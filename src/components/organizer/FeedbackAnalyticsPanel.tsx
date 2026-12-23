import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import { FeedbackAnalyticsSnapshot } from '../../types';
import { fetchFeedbackAnalytics } from '../../services/platformService';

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
        <div className={`h-full rounded-full transition-all duration-500 ${colorClass}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
};

export const FeedbackAnalyticsPanel: React.FC = () => {
  const [data, setData] = useState<FeedbackAnalyticsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-900/75 border border-emerald-500/30 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-300">
            <MessageSquareHeart className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold text-sm sm:text-base">
              Event &amp; Website Feedback Analytics (IET Report Ready)
            </h3>
            <p className="text-xs text-slate-400">
              Verified post-check-in feedback that unlocks participant certificates.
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
            onClick={exportCsv}
            disabled={!data || data.items.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Report CSV
          </button>
        </div>
      </div>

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
                  <div className="font-mono text-[10px] text-rose-300">{r.teamId} · {r.teamName}</div>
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
                    — {r.teamName || r.teamId}{r.college ? `, ${r.college}` : ''}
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
                  <td className="px-3 py-2.5 text-center font-bold text-amber-300">{r.eventOverallRating}/5</td>
                  <td className="px-3 py-2.5 text-center font-bold text-cyan-300">{r.websiteOverallRating}/5</td>
                  <td className="px-3 py-2.5 text-center font-bold text-emerald-300">{r.npsScore}/10</td>
                  <td className="px-3 py-2.5 text-slate-200 max-w-xs break-words">{r.favoritePart || '—'}</td>
                  <td className="px-3 py-2.5 text-slate-400 max-w-xs break-words">{r.eventSuggestions || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
