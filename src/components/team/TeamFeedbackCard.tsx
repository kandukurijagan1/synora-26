import React, { useEffect, useState } from 'react';
import {
  Star,
  Sparkles,
  Globe,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  Send,
  Loader2,
  Lock,
  Edit3,
  MessageSquareHeart,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { TeamFeedbackPayload, TeamFeedbackRecord } from '../../types';
import { submitTeamFeedback } from '../../services/platformService';

interface TeamFeedbackCardProps {
  teamId: string;
  teamName: string;
  checkedIn: boolean;
  required: boolean;
  loading?: boolean;
  existingFeedback: TeamFeedbackRecord | null;
  onSubmitted: (feedback: TeamFeedbackRecord) => void;
}

function buildFormFromFeedback(fb: TeamFeedbackRecord | null): TeamFeedbackPayload {
  return {
    eventOverallRating: fb?.eventOverallRating || 0,
    contentQualityRating: fb?.contentQualityRating || 0,
    handsOnRating: fb?.handsOnRating || 0,
    mentorshipRating: fb?.mentorshipRating || 0,
    organizationRating: fb?.organizationRating || 0,
    websiteOverallRating: fb?.websiteOverallRating || 0,
    registrationEaseRating: fb?.registrationEaseRating || 0,
    digitalPassRating: fb?.digitalPassRating || 0,
    portalSpeedRating: fb?.portalSpeedRating || 0,
    npsScore: fb?.npsScore ?? -1,
    wouldRecommend: fb?.wouldRecommend ?? true,
    favoritePart: fb?.favoritePart || '',
    websiteIssues: fb?.websiteIssues || '',
    eventSuggestions: fb?.eventSuggestions || '',
    futureTopics: Array.isArray(fb?.futureTopics) ? fb!.futureTopics : [],
    testimonialConsent: fb?.testimonialConsent ?? false,
  };
}

const STAR_LABELS = ['', 'Poor', 'Fair', 'Good', 'Very Good', 'Excellent'];

const FUTURE_TOPIC_OPTIONS = [
  'CRISPR Prime & Base Editing',
  'Single-Cell RNA-seq',
  'AI Drug Discovery',
  'Protein Design (AlphaFold)',
  'Molecular Docking & MD',
  'Bioinformatics Pipelines',
  'Wet-Lab Gene Cloning',
  'Clinical Diagnostics AI',
];

const StarRow: React.FC<{
  label: string;
  hint?: string;
  value: number;
  onChange: (n: number) => void;
  disabled?: boolean;
}> = ({ label, hint, value, onChange, disabled }) => (
  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-slate-950/60 border border-slate-800/90">
    <div className="min-w-0">
      <div className="text-xs sm:text-sm font-semibold text-white">{label}</div>
      {hint && <div className="text-[11px] text-slate-400">{hint}</div>}
    </div>
    <div className="flex items-center gap-1 shrink-0">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          disabled={disabled}
          onClick={() => onChange(n)}
          aria-label={`${label}: ${n} stars`}
          className="p-1 rounded-lg hover:bg-white/5 transition cursor-pointer disabled:cursor-default"
        >
          <Star
            className={`w-6 h-6 transition-transform ${
              n <= value
                ? 'text-amber-400 fill-amber-400 scale-105'
                : 'text-slate-600 hover:text-amber-300/70'
            }`}
          />
        </button>
      ))}
      <span className="ml-1.5 w-16 text-right text-[11px] font-semibold text-amber-300">
        {value > 0 ? STAR_LABELS[value] : 'Rate'}
      </span>
    </div>
  </div>
);

export const TeamFeedbackCard: React.FC<TeamFeedbackCardProps> = ({
  teamId,
  teamName,
  checkedIn,
  required,
  loading = false,
  existingFeedback,
  onSubmitted,
}) => {
  const [editing, setEditing] = useState(!existingFeedback);
  const [step, setStep] = useState<1 | 2>(1);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [form, setForm] = useState<TeamFeedbackPayload>(() => buildFormFromFeedback(existingFeedback));

  // Sync submitted feedback & lock back into summary view when parent finishes async fetch
  useEffect(() => {
    if (existingFeedback) {
      setForm(buildFormFromFeedback(existingFeedback));
      setEditing(false);
    } else {
      setForm(buildFormFromFeedback(null));
      setEditing(true);
    }
  }, [existingFeedback?.teamId, existingFeedback?.updatedAt, existingFeedback?.createdAt]);

  const step1Done =
    form.eventOverallRating > 0 &&
    form.contentQualityRating > 0 &&
    form.handsOnRating > 0 &&
    form.mentorshipRating > 0 &&
    form.organizationRating > 0;

  const step2Done =
    form.websiteOverallRating > 0 &&
    form.registrationEaseRating > 0 &&
    form.digitalPassRating > 0 &&
    form.portalSpeedRating > 0 &&
    form.npsScore >= 0 &&
    form.favoritePart.trim().length >= 10;

  const toggleTopic = (topic: string) => {
    setForm((prev) => {
      if (prev.futureTopics.includes(topic)) {
        return { ...prev, futureTopics: prev.futureTopics.filter((t) => t !== topic) };
      }
      if (prev.futureTopics.length >= 6) return prev;
      return { ...prev, futureTopics: [...prev.futureTopics, topic] };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!step1Done || !step2Done) {
      setMsg({
        ok: false,
        text: 'Please complete all star ratings, your 0–10 recommendation score, and a short highlight (10+ characters).',
      });
      return;
    }
    setSubmitting(true);
    setMsg(null);
    const res = await submitTeamFeedback(form);
    setSubmitting(false);
    if (!res.ok || !res.feedback) {
      setMsg({ ok: false, text: res.message || 'Could not save feedback.' });
      return;
    }
    try {
      confetti({ particleCount: 70, spread: 70, origin: { y: 0.65 } });
    } catch {}
    setMsg({ ok: true, text: res.message });
    setEditing(false);
    onSubmitted(res.feedback);
  };

  if (!checkedIn) {
    return (
      <div
        id="team-feedback-section"
        className="bg-slate-900/75 border border-slate-800 rounded-2xl p-5 sm:p-6 flex items-start gap-3"
      >
        <div className="p-2.5 rounded-xl bg-slate-800 text-slate-400 shrink-0">
          <Lock className="w-5 h-5" />
        </div>
        <div>
          <h3 className="text-white font-semibold text-sm sm:text-base">
            Event &amp; Website Feedback
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Feedback unlocks once your team completes venue QR attendance check-in.
            {required ? ' Required before downloading or receiving certificates.' : ''}
          </p>
        </div>
      </div>
    );
  }

  if (loading && !existingFeedback) {
    return (
      <div
        id="team-feedback-section"
        className="bg-slate-900/75 border border-slate-800 rounded-2xl p-5 flex items-center gap-3 text-xs text-slate-300"
      >
        <Loader2 className="w-4 h-4 text-amber-300 animate-spin shrink-0" />
        <span>Checking your team&apos;s feedback status...</span>
      </div>
    );
  }

  if (existingFeedback && !editing) {
    return (
      <div
        id="team-feedback-section"
        className="bg-emerald-950/30 border border-emerald-500/40 rounded-2xl p-5 sm:p-6 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/20 text-emerald-300 shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-white font-semibold text-sm sm:text-base">
                Feedback Submitted — Certificates Unlocked!
              </h3>
              <p className="text-xs text-emerald-200/80">
                Thank you for rating the workshop &amp; platform for <strong className="text-white">{teamName}</strong> ({teamId}).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setForm(buildFormFromFeedback(existingFeedback));
              setMsg(null);
              setStep(1);
              setEditing(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-emerald-100 text-xs font-semibold cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5" />
            Edit Feedback
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-emerald-500/20 text-center text-xs">
          <div className="p-2.5 rounded-xl bg-slate-950/50">
            <div className="text-[10px] uppercase text-slate-400">Event Rating</div>
            <div className="font-bold text-amber-300 mt-0.5">{existingFeedback.eventOverallRating} / 5 ★</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-950/50">
            <div className="text-[10px] uppercase text-slate-400">Website Rating</div>
            <div className="font-bold text-cyan-300 mt-0.5">{existingFeedback.websiteOverallRating} / 5 ★</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-950/50">
            <div className="text-[10px] uppercase text-slate-400">NPS Score</div>
            <div className="font-bold text-emerald-300 mt-0.5">{existingFeedback.npsScore} / 10</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form
      id="team-feedback-section"
      onSubmit={handleSubmit}
      className="bg-slate-900/85 border border-amber-500/40 rounded-2xl p-4 sm:p-6 space-y-5 shadow-[0_0_30px_rgba(245,158,11,0.1)]"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
            <MessageSquareHeart className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-white font-bold text-sm sm:text-base">
                Event &amp; Website Feedback
              </h3>
              {required && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/20 text-amber-300 border border-amber-400/40">
                  Required for Certificate
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Takes ~45 seconds · Submitting unlocks official certificate download &amp; email delivery for your team.
            </p>
          </div>
        </div>

        {/* 2-Step Indicator */}
        <div className="flex items-center gap-2 text-[11px] font-semibold shrink-0">
          <button
            type="button"
            onClick={() => setStep(1)}
            className={`px-3 py-1.5 rounded-lg border cursor-pointer transition ${
              step === 1
                ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                : step1Done
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-slate-950 text-slate-400 border-slate-800'
            }`}
          >
            1. Event {step1Done ? '✓' : ''}
          </button>
          <button
            type="button"
            onClick={() => step1Done && setStep(2)}
            className={`px-3 py-1.5 rounded-lg border transition ${
              step === 2
                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50 cursor-pointer'
                : step1Done
                  ? 'bg-slate-950 text-slate-300 border-slate-700 cursor-pointer'
                  : 'bg-slate-950 text-slate-600 border-slate-800 cursor-not-allowed'
            }`}
          >
            2. Website &amp; Share {step2Done ? '✓' : ''}
          </button>
        </div>
      </div>

      {step === 1 ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-300">
            <Sparkles className="w-3.5 h-3.5" />
            Part 1 — Rate the Workshop / Event Experience
          </div>
          <StarRow
            label="Overall Event Experience"
            hint="Your overall impression of CRISPR '26"
            value={form.eventOverallRating}
            onChange={(n) => setForm((p) => ({ ...p, eventOverallRating: n }))}
          />
          <StarRow
            label="Technical Content & Depth"
            hint="Topics, clarity, and real-world relevance"
            value={form.contentQualityRating}
            onChange={(n) => setForm((p) => ({ ...p, contentQualityRating: n }))}
          />
          <StarRow
            label="Hands-On Practical Sessions"
            hint="In silico design & guided exercises"
            value={form.handsOnRating}
            onChange={(n) => setForm((p) => ({ ...p, handsOnRating: n }))}
          />
          <StarRow
            label="Mentors, Speakers & Support"
            hint="Helpfulness & doubt resolution"
            value={form.mentorshipRating}
            onChange={(n) => setForm((p) => ({ ...p, mentorshipRating: n }))}
          />
          <StarRow
            label="Venue, Timing & Organization"
            hint="Check-in flow, seating, schedule"
            value={form.organizationRating}
            onChange={(n) => setForm((p) => ({ ...p, organizationRating: n }))}
          />

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={!step1Done}
              onClick={() => {
                setMsg(null);
                setStep(2);
              }}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs disabled:opacity-40 cursor-pointer"
            >
              <span>Next: Website Feedback</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-cyan-300">
            <Globe className="w-3.5 h-3.5" />
            Part 2 — Rate the Website &amp; Platform Usage
          </div>
          <div className="space-y-2.5">
            <StarRow
              label="Overall Website Experience"
              hint="Design, clarity, and mobile friendliness"
              value={form.websiteOverallRating}
              onChange={(n) => setForm((p) => ({ ...p, websiteOverallRating: n }))}
            />
            <StarRow
              label="Registration & Payment Flow"
              hint="Google sign-in, form steps, receipt upload"
              value={form.registrationEaseRating}
              onChange={(n) => setForm((p) => ({ ...p, registrationEaseRating: n }))}
            />
            <StarRow
              label="Digital Pass & QR Check-In"
              hint="Pass lookup, PDF badge, venue scan"
              value={form.digitalPassRating}
              onChange={(n) => setForm((p) => ({ ...p, digitalPassRating: n }))}
            />
            <StarRow
              label="Speed & Reliability"
              hint="Loading speed, responsiveness, uptime"
              value={form.portalSpeedRating}
              onChange={(n) => setForm((p) => ({ ...p, portalSpeedRating: n }))}
            />
          </div>

          {/* 0-10 Net Promoter Score */}
          <div className="p-3.5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs sm:text-sm font-semibold text-white">
                How likely are you to recommend our next event to a friend? (0–10) *
              </label>
              <span className="text-[11px] font-semibold text-slate-400">
                0 = Not likely · 10 = Definitely
              </span>
            </div>
            <div className="grid grid-cols-11 gap-1">
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => {
                const selected = form.npsScore === n;
                const activeColor =
                  n >= 9
                    ? 'bg-emerald-500 text-slate-950 border-emerald-300'
                    : n >= 7
                      ? 'bg-amber-400 text-slate-950 border-amber-200'
                      : 'bg-rose-500 text-white border-rose-300';
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() =>
                      setForm((p) => ({
                        ...p,
                        npsScore: n,
                        wouldRecommend: n >= 7,
                      }))
                    }
                    className={`min-h-[38px] rounded-lg border text-xs font-bold transition cursor-pointer ${
                      selected
                        ? `${activeColor} scale-105`
                        : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Open text insights */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-200 mb-1">
                What did you like most about the event or website? *
              </label>
              <textarea
                rows={2}
                required
                minLength={10}
                maxLength={600}
                value={form.favoritePart}
                onChange={(e) => setForm((p) => ({ ...p, favoritePart: e.target.value }))}
                placeholder="Share a quick highlight (at least 10 characters)..."
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Any website bugs or confusing steps? (optional)
                </label>
                <textarea
                  rows={2}
                  maxLength={800}
                  value={form.websiteIssues || ''}
                  onChange={(e) => setForm((p) => ({ ...p, websiteIssues: e.target.value }))}
                  placeholder="Tell us anything that felt slow or unclear..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Suggestions to improve future events (optional)
                </label>
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={form.eventSuggestions || ''}
                  onChange={(e) => setForm((p) => ({ ...p, eventSuggestions: e.target.value }))}
                  placeholder="Topics, timing, logistics..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                />
              </div>
            </div>
          </div>

          {/* Multi-select future topics */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-300">
              Which future workshop topics interest you? (pick up to 6)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {FUTURE_TOPIC_OPTIONS.map((topic) => {
                const picked = form.futureTopics.includes(topic);
                return (
                  <button
                    key={topic}
                    type="button"
                    onClick={() => toggleTopic(topic)}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-semibold border transition cursor-pointer ${
                      picked
                        ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white hover:border-slate-600'
                    }`}
                  >
                    {picked ? '✓ ' : '+ '}
                    {topic}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={form.testimonialConsent}
              onChange={(e) => setForm((p) => ({ ...p, testimonialConsent: e.target.checked }))}
              className="mt-0.5 rounded bg-slate-950 border-slate-700"
            />
            <span>
              Allow the department &amp; IET sponsor report to quote my feedback highlight anonymously or with my team name.
            </span>
          </label>

          {msg && (
            <div
              className={`rounded-xl border px-3 py-2 text-xs ${
                msg.ok
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                  : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
              }`}
            >
              {msg.text}
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Back
              </button>
              {existingFeedback && (
                <button
                  type="button"
                  onClick={() => {
                    setForm(buildFormFromFeedback(existingFeedback));
                    setMsg(null);
                    setEditing(false);
                  }}
                  className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-xl border border-slate-700 text-slate-300 hover:text-white text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={submitting || !step2Done}
              className="w-full sm:w-auto min-h-[46px] inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-extrabold text-xs sm:text-sm disabled:opacity-45 cursor-pointer"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>{submitting ? 'Submitting...' : 'Submit Feedback & Unlock Certificates'}</span>
            </button>
          </div>
        </div>
      )}
    </form>
  );
};
