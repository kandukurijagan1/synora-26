import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Settings,
  Save,
  Plus,
  Trash2,
  Snowflake,
  Sun,
  ExternalLink,
  FileText,
  SlidersHorizontal,
  Upload,
  ShieldCheck,
  Database,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Lock,
  Unlock,
  X,
} from 'lucide-react';
import {
  ActiveSessionsSnapshot,
  EventConfig,
  JudgingRubricItem,
  ProblemStatementItem,
  RegistrationGateStatus,
  RegistrationLockMode,
  TeamTicket,
} from '../../types';
import {
  DatabaseHealthItem,
  DEFAULT_EVENT_CONFIG,
  checkDatabaseHealth,
  fetchActiveSessions,
  fetchEventConfig,
  fetchJudgingRubrics,
  fetchProblemStatements,
  fetchProblemStatementUsage,
  fetchRegistrationGateStatus,
  notifyAdminEvent,
  saveEventConfig,
  saveJudgingRubric,
  saveProblemStatement,
  deleteProblemStatement,
  signInWithSupabaseGoogleOAuth,
} from '../../services/platformService';
import { uploadFileToStorage } from '../../services/storageService';
import { isPrimaryAdmin, PRIMARY_ADMIN_EMAIL } from '../../services/supabaseApi';
import { normalizeEvaluationRound, normalizeEvaluationRounds } from '../../utils/evaluationRounds';
import {
  LivePresencePanel,
  formatRegistrationStepLabel,
  isStaffSession,
} from './LivePresencePanel';
import { SystemHealthPanel } from './SystemHealthPanel';

interface EventConfigManagerProps {
  currentUserEmail: string;
  teams?: TeamTicket[];
  staffEmails?: string[];
  mode?: 'full' | 'live-only';
  onConfigUpdated?: (cfg: EventConfig) => void;
  onPresenceUpdated?: (snapshot: ActiveSessionsSnapshot) => void;
}

export const EventConfigManager: React.FC<EventConfigManagerProps> = ({
  currentUserEmail,
  teams = [],
  staffEmails = [],
  mode = 'full',
  onConfigUpdated,
  onPresenceUpdated,
}) => {
  const isOwner = isPrimaryAdmin(currentUserEmail);
  const [config, setConfig] = useState<EventConfig>(DEFAULT_EVENT_CONFIG);
  const [psList, setPsList] = useState<ProblemStatementItem[]>([]);
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [rubrics, setRubrics] = useState<JudgingRubricItem[]>([]);
  const [newPs, setNewPs] = useState<ProblemStatementItem>({
    code: '',
    title: '',
    description: '',
    track: 'General',
    maxTeams: 25,
    active: true,
    sortOrder: 10,
  });
  const [saving, setSaving] = useState(false);
  const [uploadingTpl, setUploadingTpl] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [healthItems, setHealthItems] = useState<DatabaseHealthItem[]>([]);
  const [healthAllReady, setHealthAllReady] = useState(false);
  const [healthCheckedAt, setHealthCheckedAt] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [closeModalOpen, setCloseModalOpen] = useState(false);
  const [closeCheckLoading, setCloseCheckLoading] = useState(false);
  const [closeSnapshot, setCloseSnapshot] = useState<ActiveSessionsSnapshot | null>(null);
  const [presenceRefreshSignal, setPresenceRefreshSignal] = useState(0);
  const [liveGateStatus, setLiveGateStatus] = useState<RegistrationGateStatus | null>(null);
  const [showAdvancedGate, setShowAdvancedGate] = useState(false);
  const tplInputRef = useRef<HTMLInputElement>(null);

  const handleRequestCloseRegistration = async () => {
    setCloseModalOpen(true);
    setCloseCheckLoading(true);
    const snap = await fetchActiveSessions(300);
    setCloseSnapshot(snap);
    setCloseCheckLoading(false);
    onPresenceUpdated?.(snap);
  };

  useEffect(() => {
    if (!closeModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCloseModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeModalOpen]);

  const staffEmailSet = new Set(staffEmails.map((e) => e.trim().toLowerCase()));

  const handleConfirmCloseRegistration = async () => {
    setCloseModalOpen(false);
    await handleSaveConfig({ registrationOpen: false });
    setPresenceRefreshSignal((n) => n + 1);
  };

  const runHealthCheck = async () => {
    setCheckingHealth(true);
    const res = await checkDatabaseHealth();
    setHealthItems(res.items);
    setHealthAllReady(res.allReady);
    setHealthCheckedAt(res.checkedAt);
    setCheckingHealth(false);
  };

  const handleCopyMigrationSql = async () => {
    try {
      const mod = await import('../../../supabase/migrations/001_production_upgrade.sql?raw');
      await navigator.clipboard.writeText(mod.default);
      setFeedback('Copied supabase/migrations/001_production_upgrade.sql to clipboard! Paste & run in Supabase SQL Editor.');
    } catch {
      setFeedback('Could not access clipboard. Open supabase/migrations/001_production_upgrade.sql in your workspace.');
    }
  };

  const loadAll = async () => {
    const [cfg, gate, ps, psUse, rub] = await Promise.all([
      fetchEventConfig(true),
      fetchRegistrationGateStatus(true),
      fetchProblemStatements(true),
      fetchProblemStatementUsage(true),
      fetchJudgingRubrics(),
    ]);
    setConfig(cfg);
    setLiveGateStatus(gate);
    setPsList(ps);
    setUsage(psUse);
    setRubrics(rub);
  };

  useEffect(() => {
    if (!isOwner || mode === 'live-only') return;
    void loadAll();
    void runHealthCheck();
  }, [isOwner, mode]);

  if (!isOwner) {
    return (
      <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-6 text-center text-rose-200 text-sm">
        Access Restricted: Only <strong>{PRIMARY_ADMIN_EMAIL}</strong> can edit event setup, quotas, and rubrics.
      </div>
    );
  }

  const handleSaveConfig = async (override?: Partial<EventConfig>) => {
    const prevRegOpen = config.registrationOpen;
    const next = { ...config, ...override };
    setConfig(next);
    setSaving(true);
    const res = await saveEventConfig(currentUserEmail, next);
    setSaving(false);
    setFeedback(res.message);
    void fetchRegistrationGateStatus(true).then(setLiveGateStatus);
    onConfigUpdated?.(next);
    if (
      res.ok &&
      typeof override?.registrationOpen === 'boolean' &&
      override.registrationOpen !== prevRegOpen
    ) {
      void notifyAdminEvent({
        eventType: override.registrationOpen ? 'registration_reopened' : 'registration_closed',
        title: override.registrationOpen ? 'Registration Reopened' : 'Registration Closed',
        summary: `Workshop registration gate was changed to ${override.registrationOpen ? 'OPEN' : 'CLOSED'} by ${currentUserEmail} at ${new Date().toLocaleString()}.`,
        replyTo: currentUserEmail,
      });
    }
  };

  const handleTemplateUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingTpl(true);
    const up = await uploadFileToStorage('event-media', 'templates', file.name, file);
    setUploadingTpl(false);
    if (up.ok && up.url) {
      await handleSaveConfig({ certificateTemplateUrl: up.url });
    } else {
      setFeedback(`Template upload failed (${up.message}). Ensure Supabase Storage bucket "event-media" exists.`);
    }
    e.target.value = '';
  };

  const handleAddPs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPs.code.trim() || !newPs.title.trim()) return;
    setSaving(true);
    const res = await saveProblemStatement(currentUserEmail, {
      ...newPs,
      code: newPs.code.trim().toUpperCase(),
      sortOrder: psList.length + 1,
    });
    setSaving(false);
    setFeedback(res.message);
    setNewPs({
      code: '',
      title: '',
      description: '',
      track: 'General',
      maxTeams: 25,
      active: true,
      sortOrder: psList.length + 2,
    });
    void loadAll();
  };

  const handleDeletePs = async (code: string) => {
    const res = await deleteProblemStatement(currentUserEmail, code);
    setFeedback(res.message);
    void loadAll();
  };

  const handleUpdatePsQuota = async (ps: ProblemStatementItem, maxTeams: number) => {
    const res = await saveProblemStatement(currentUserEmail, {
      ...ps,
      maxTeams: Math.max(1, maxTeams),
    });
    setFeedback(res.message);
    void loadAll();
  };

  const handleSaveRubric = async (rubric: JudgingRubricItem) => {
    setSaving(true);
    const res = await saveJudgingRubric(currentUserEmail, rubric);
    setSaving(false);
    setFeedback(res.message);
    void loadAll();
  };

  const openStageBoard = () => {
    window.open(`${window.location.origin}${window.location.pathname}#stage`, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/70 border border-indigo-500/30 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-indigo-500/15 text-indigo-300">
            <Settings className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold">Event Platform Setup (Multi-Event SaaS Control)</h3>
            <p className="text-xs text-slate-400">
              Manage event branding, certificate templates, problem statement quotas, judging rubrics, and stage reveal mode.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSaveConfig({ leaderboardFrozen: !config.leaderboardFrozen })}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border ${
              config.leaderboardFrozen
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
            }`}
          >
            {config.leaderboardFrozen ? <Snowflake className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            {config.leaderboardFrozen ? 'Stage Frozen (Unfreeze)' : 'Freeze Stage Rankings'}
          </button>
          <button
            type="button"
            onClick={openStageBoard}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Launch #stage Projector
          </button>
        </div>
      </div>

      {feedback && (
        <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
          {feedback}
        </div>
      )}

      {/* 0. Prominent Registration Open / Closed Gate (Hard Server-Side Lock) */}
      <div
        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl p-4 border ${
          config.registrationOpen
            ? 'bg-emerald-950/25 border-emerald-500/35'
            : 'bg-rose-950/35 border-rose-500/45'
        }`}
      >
        <div>
          <div className="text-sm font-semibold text-white flex flex-wrap items-center gap-2">
            Workshop Registration Gate
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                config.registrationOpen
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-rose-500/20 text-rose-200 border-rose-500/40'
              }`}
            >
              {config.registrationOpen
                ? 'Open (Accepting Teams)'
                : 'Closed (Blocked on UI & Database)'}
            </span>
          </div>
          <p className="text-xs text-slate-300 mt-1">
            {config.registrationOpen
              ? 'Closing registration checks active logged-in users first, then blocks all new registrations on both the website and Supabase/Apps Script.'
              : 'No new registrations can be submitted. Already-registered teams can still view their Digital Pass and locked team details.'}
          </p>
        </div>
        {config.registrationOpen ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleRequestCloseRegistration()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold border shrink-0 disabled:opacity-50 bg-rose-600 hover:bg-rose-500 text-white border-rose-400 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            Close Registration
          </button>
        ) : (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveConfig({ registrationOpen: true, registrationLockMode: 'normal' })}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold border shrink-0 disabled:opacity-50 bg-emerald-500 hover:bg-emerald-400 text-slate-950 border-emerald-300 cursor-pointer"
          >
            <Unlock className="w-3.5 h-3.5" />
            Re-open Registration
          </button>
        )}
      </div>

      {/* 0b. Advanced Registration Gate Controls (Schedule, Team/Seat Caps, Emergency Hard-Lock) */}
      <div className="rounded-xl p-4 border bg-slate-900/60 border-slate-800 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-white flex flex-wrap items-center gap-2">
              Advanced Gate Enforcement
              {liveGateStatus && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    liveGateStatus.open
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                  }`}
                >
                  Live: {liveGateStatus.reason}
                </span>
              )}
              {config.registrationLockMode === 'emergency_lock' && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-600/30 text-red-200 border border-red-500/50">
                  EMERGENCY HARD-LOCK
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Enforced atomically in Postgres (FOR NO KEY UPDATE lock) and independently checked by Apps Script before writing to Sheet1.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAdvancedGate((v) => !v)}
            className="text-xs px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-slate-200 cursor-pointer shrink-0"
          >
            {showAdvancedGate ? 'Hide Advanced Rules' : 'Configure Caps & Schedule'}
          </button>
        </div>

        {(config.maxTeams || config.maxDelegates) && liveGateStatus && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
            {config.maxTeams ? (
              <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
                <div className="flex justify-between text-slate-300 mb-1">
                  <span>Teams Capacity</span>
                  <span className="font-mono text-white">{liveGateStatus.currentTeams} / {config.maxTeams}</span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-orange-400"
                    style={{ width: `${Math.min(100, Math.round((liveGateStatus.currentTeams / Math.max(1, config.maxTeams)) * 100))}%` }}
                  />
                </div>
              </div>
            ) : null}
            {config.maxDelegates ? (
              <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
                <div className="flex justify-between text-slate-300 mb-1">
                  <span>Delegates Seat Cap</span>
                  <span className="font-mono text-white">{liveGateStatus.currentDelegates} / {config.maxDelegates}</span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-cyan-400"
                    style={{ width: `${Math.min(100, Math.round((liveGateStatus.currentDelegates / Math.max(1, config.maxDelegates)) * 100))}%` }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        )}

        {showAdvancedGate && (
          <div className="pt-2 border-t border-slate-800 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-slate-300 font-medium">Lock Mode</span>
                <select
                  value={config.registrationLockMode || 'normal'}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      registrationLockMode: e.target.value as RegistrationLockMode,
                    }))
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                >
                  <option value="normal">Normal (follow toggle / schedule / caps)</option>
                  <option value="grace">Grace Window</option>
                  <option value="emergency_lock">Emergency Hard-Lock (blocks all non-admin)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-300 font-medium">Max Teams (optional)</span>
                <input
                  type="number"
                  min={1}
                  placeholder="Unlimited"
                  value={config.maxTeams ?? ''}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      maxTeams: e.target.value ? Math.max(1, parseInt(e.target.value, 10) || 1) : null,
                    }))
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-300 font-medium">Max Delegates / Seats (optional)</span>
                <input
                  type="number"
                  min={1}
                  placeholder="Unlimited"
                  value={config.maxDelegates ?? ''}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      maxDelegates: e.target.value ? Math.max(1, parseInt(e.target.value, 10) || 1) : null,
                    }))
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-slate-300 font-medium">Auto-Open At (optional)</span>
                <input
                  type="datetime-local"
                  value={(() => {
                    if (!config.registrationOpensAt) return '';
                    const d = new Date(config.registrationOpensAt);
                    if (Number.isNaN(d.getTime())) return '';
                    const pad = (n: number) => String(n).padStart(2, '0');
                    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
                  })()}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) {
                      setConfig((prev) => ({ ...prev, registrationOpensAt: null }));
                      return;
                    }
                    const d = new Date(val);
                    if (!Number.isNaN(d.getTime())) {
                      setConfig((prev) => ({ ...prev, registrationOpensAt: d.toISOString() }));
                    }
                  }}
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
              </label>

              <label className="space-y-1">
                <span className="text-slate-300 font-medium">Auto-Close Deadline At (optional)</span>
                <input
                  type="datetime-local"
                  value={(() => {
                    if (!config.registrationClosesAt) return '';
                    const d = new Date(config.registrationClosesAt);
                    if (Number.isNaN(d.getTime())) return '';
                    const pad = (n: number) => String(n).padStart(2, '0');
                    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
                  })()}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) {
                      setConfig((prev) => ({ ...prev, registrationClosesAt: null }));
                      return;
                    }
                    const d = new Date(val);
                    if (!Number.isNaN(d.getTime())) {
                      setConfig((prev) => ({ ...prev, registrationClosesAt: d.toISOString() }));
                    }
                  }}
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Custom Closed Message (optional, max 400 chars)</span>
              <input
                type="text"
                maxLength={400}
                placeholder="e.g., Venue seats are completely full — walk-in inquiries open at RB Seminar Hall."
                value={config.registrationClosedMessage || ''}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    registrationClosedMessage: e.target.value || null,
                  }))
                }
                className="w-full px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-400">
                Apps Script emergency kill-switch property: <code className="text-amber-300">REGISTRATIONS_FORCE_CLOSED=true</code>
              </span>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveConfig()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                Save Gate Rules
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 0a. Certificate Feedback Gate Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl p-4 border bg-amber-950/20 border-amber-500/30">
        <div>
          <div className="text-sm font-semibold text-white flex flex-wrap items-center gap-2">
            Certificate Feedback Gate (Event &amp; Website)
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                config.feedbackRequiredForCertificates !== false
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-slate-800 text-slate-300 border-slate-700'
              }`}
            >
              {config.feedbackRequiredForCertificates !== false ? 'Required (Active)' : 'Optional (Off)'}
            </span>
          </div>
          <p className="text-xs text-slate-300 mt-1">
            When ON, teams must submit Event &amp; Website feedback in Team Portal before downloading or receiving certificates via CollegeMailer.
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() =>
            void handleSaveConfig({
              feedbackRequiredForCertificates: !(config.feedbackRequiredForCertificates !== false),
            })
          }
          className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold border shrink-0 disabled:opacity-50 cursor-pointer ${
            config.feedbackRequiredForCertificates !== false
              ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border-amber-400/40'
              : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 border-emerald-300'
          }`}
        >
          {config.feedbackRequiredForCertificates !== false ? 'Make Optional' : 'Require Feedback'}
        </button>
      </div>

      {/* 0a. Live System Health & Traffic Control (Chief Admin only) */}
      <SystemHealthPanel />

      {/* 0b. Live Logged-In Users Monitor */}
      <LivePresencePanel
        teams={teams}
        staffEmails={staffEmails}
        refreshSignal={presenceRefreshSignal}
        onSnapshot={onPresenceUpdated}
      />

      {mode === 'full' && (
        <>
          {/* 1. Core Event Branding & Template */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-semibold text-white">Event Configuration & Certificate Template</h4>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveConfig()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            Save Event Config
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="text-slate-400 block mb-1">Event Name</label>
            <input
              type="text"
              value={config.eventName}
              onChange={(e) => setConfig({ ...config, eventName: e.target.value })}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
            />
          </div>
          <div>
            <label className="text-slate-400 block mb-1">Event Title</label>
            <input
              type="text"
              value={config.eventTitle}
              onChange={(e) => setConfig({ ...config, eventTitle: e.target.value })}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
            />
          </div>
          <div>
            <label className="text-slate-400 block mb-1">Date Formatted</label>
            <input
              type="text"
              value={config.dateFormatted}
              onChange={(e) => setConfig({ ...config, dateFormatted: e.target.value })}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
            />
          </div>
          <div>
            <label className="text-slate-400 block mb-1">Venue</label>
            <input
              type="text"
              value={config.venue}
              onChange={(e) => setConfig({ ...config, venue: e.target.value })}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
            />
          </div>
          <div>
            <label className="text-slate-400 block mb-1">Active Judging Round</label>
            <select
              value={normalizeEvaluationRound(config.activeRound)}
              onChange={(e) => setConfig({ ...config, activeRound: e.target.value })}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
            >
              {normalizeEvaluationRounds(config.evaluationRounds).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} ({r.subtitle})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-slate-400 block mb-1">Certificate Template URL</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={config.certificateTemplateUrl}
                onChange={(e) => setConfig({ ...config, certificateTemplateUrl: e.target.value })}
                className="flex-1 px-2.5 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white font-mono"
              />
              <button
                type="button"
                disabled={uploadingTpl}
                onClick={() => tplInputRef.current?.click()}
                className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700"
                title="Upload custom template PNG to Supabase Storage"
              >
                <Upload className="w-3.5 h-3.5" />
              </button>
              <input
                ref={tplInputRef}
                type="file"
                accept="image/png,image/jpeg"
                className="hidden"
                onChange={(e) => void handleTemplateUpload(e)}
              />
            </div>
          </div>
          <div className="sm:col-span-2 lg:col-span-3 space-y-3 pt-1">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-slate-950/70 border border-cyan-500/30 p-3.5">
              <div>
                <div className="text-xs font-semibold text-white flex flex-wrap items-center gap-2">
                  Team Portal Visibility (Navbar Button &amp; Login)
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      config.teamPortalEnabled
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-slate-800 text-slate-300 border-slate-700'
                    }`}
                  >
                    {config.teamPortalEnabled ? 'Released (Visible to Teams)' : 'Hidden (Not Released)'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  {config.teamPortalEnabled
                    ? 'The Team Portal button is shown in the header and Team Leaders can log into /#team.'
                    : 'The Team Portal button is hidden from all users and /#team shows "Not Open Yet".'}
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void handleSaveConfig({
                    teamPortalEnabled: !config.teamPortalEnabled,
                  })
                }
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border shrink-0 disabled:opacity-50 ${
                  config.teamPortalEnabled
                    ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-600'
                    : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 border-cyan-400'
                }`}
              >
                {config.teamPortalEnabled ? 'Hide Team Portal' : 'Release Team Portal'}
              </button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-slate-950/70 border border-indigo-500/30 p-3.5">
              <div>
                <div className="text-xs font-semibold text-white flex flex-wrap items-center gap-2">
                  Project Submission Hub Form
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      config.projectSubmissionEnabled
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-slate-800 text-slate-300 border-slate-700'
                    }`}
                  >
                    {config.projectSubmissionEnabled ? 'Enabled (Online Form Open)' : 'Disabled (Face-to-Face Mode)'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  {config.projectSubmissionEnabled
                    ? 'Teams can currently see and submit repo, demo, and deck links in /#team.'
                    : 'Teams do NOT see any online submission form — judges meet them face-to-face and enter marks directly.'}
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void handleSaveConfig({
                    projectSubmissionEnabled: !config.projectSubmissionEnabled,
                  })
                }
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border shrink-0 disabled:opacity-50 ${
                  config.projectSubmissionEnabled
                    ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-600'
                    : 'bg-indigo-500 hover:bg-indigo-400 text-white border-indigo-400'
                }`}
              >
                {config.projectSubmissionEnabled
                  ? 'Disable (Switch to Face-to-Face)'
                  : 'Enable Submission Form'}
              </button>
            </div>

            {config.projectSubmissionEnabled && (
              <div>
                <label className="text-slate-400 block mb-1">
                  Project Submission Deadline (Scheduler — leaves open if blank)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="datetime-local"
                    value={
                      config.submissionDeadline
                        ? config.submissionDeadline.slice(0, 16)
                        : ''
                    }
                    onChange={(e) =>
                      setConfig({ ...config, submissionDeadline: e.target.value })
                    }
                    className="px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white font-mono"
                  />
                  {config.submissionDeadline && (
                    <button
                      type="button"
                      onClick={() => void handleSaveConfig({ submissionDeadline: '' })}
                      className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-xs"
                    >
                      Clear Deadline (Keep Open)
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 2. Dynamic Problem Statements & Quotas */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-4">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4 text-cyan-400" />
          <h4 className="text-sm font-semibold text-white">Problem Statements & Team Quotas</h4>
        </div>

        <form onSubmit={handleAddPs} className="grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs">
          <input
            type="text"
            required
            placeholder="Code (PS-07)"
            value={newPs.code}
            onChange={(e) => setNewPs({ ...newPs, code: e.target.value.toUpperCase() })}
            className="sm:col-span-2 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white font-mono"
          />
          <input
            type="text"
            required
            placeholder="Problem Statement Title"
            value={newPs.title}
            onChange={(e) => setNewPs({ ...newPs, title: e.target.value })}
            className="sm:col-span-5 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
          />
          <input
            type="text"
            placeholder="Track"
            value={newPs.track}
            onChange={(e) => setNewPs({ ...newPs, track: e.target.value })}
            className="sm:col-span-2 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
          />
          <input
            type="number"
            min={1}
            placeholder="Max"
            value={newPs.maxTeams}
            onChange={(e) => setNewPs({ ...newPs, maxTeams: Number(e.target.value) })}
            className="sm:col-span-1 px-2 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-center"
          />
          <button
            type="submit"
            disabled={saving}
            className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-semibold"
          >
            <Plus className="w-3.5 h-3.5" /> Add PS
          </button>
        </form>

        <div className="divide-y divide-slate-800 bg-slate-950/50 rounded-xl border border-slate-800">
          {psList.map((ps) => {
            const label = `${ps.code}: ${ps.title}`;
            const used = usage[String(ps?.code || '').toUpperCase()] || usage[label] || 0;
            const pct = Math.min(100, Math.round((used / Math.max(1, ps.maxTeams)) * 100));
            return (
              <div
                key={ps.code}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 text-xs"
              >
                <div className="flex-1 min-w-0">
                  <div className="text-white font-semibold truncate">
                    <span className="font-mono text-cyan-300 mr-2">{ps.code}</span>
                    {ps.title}
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-slate-400">
                    <span>Track: {ps.track}</span>
                    <span>
                      Used: <strong className={used >= ps.maxTeams ? 'text-rose-400' : 'text-emerald-300'}>{used} / {ps.maxTeams}</strong>
                    </span>
                    <div className="w-24 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div className="h-full bg-cyan-500" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <label className="text-slate-400">Cap:</label>
                  <input
                    type="number"
                    min={1}
                    defaultValue={ps.maxTeams}
                    onBlur={(e) => void handleUpdatePsQuota(ps, Number(e.target.value))}
                    className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded text-white text-center"
                  />
                  <button
                    type="button"
                    onClick={() => void handleDeletePs(ps.code)}
                    className="p-1.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                    title="Delete PS"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
          {psList.length === 0 && (
            <div className="px-4 py-6 text-center text-xs text-slate-400">
              No problem statements are configured in Supabase right now. Add one using the form above.
            </div>
          )}
        </div>
      </div>

      {/* 3. Dynamic Judging Rubrics */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-amber-400" />
          <h4 className="text-sm font-semibold text-white">Judging Rubric Criteria</h4>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {rubrics.map((r, idx) => (
            <div
              key={r.id}
              className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-2 text-xs"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={r.label}
                  onChange={(e) => {
                    const next = [...rubrics];
                    next[idx] = { ...r, label: e.target.value };
                    setRubrics(next);
                  }}
                  className="flex-1 px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded text-white font-semibold"
                />
                <input
                  type="number"
                  min={5}
                  max={25}
                  value={r.maxScore}
                  onChange={(e) => {
                    const next = [...rubrics];
                    next[idx] = { ...r, maxScore: Math.max(1, Math.min(25, Number(e.target.value) || 25)) };
                    setRubrics(next);
                  }}
                  title="Per-criterion max is 25 (4 criteria × 25 = 100 total)"
                  className="w-16 px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-cyan-300 text-center font-mono"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveRubric(rubrics[idx])}
                  className="px-2.5 py-1.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/30"
                >
                  Save
                </button>
              </div>
              <input
                type="text"
                value={r.description}
                onChange={(e) => {
                  const next = [...rubrics];
                  next[idx] = { ...r, description: e.target.value };
                  setRubrics(next);
                }}
                placeholder="Criterion guidance for judges..."
                className="w-full px-2.5 py-1 bg-slate-900 border border-slate-800 rounded text-slate-300"
              />
            </div>
          ))}
        </div>
      </div>

      {/* 4. Live Database & Storage Health Check */}
      <div className="bg-slate-900/60 border border-cyan-500/30 rounded-xl p-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Database className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              <h4 className="text-sm font-semibold text-white flex flex-wrap items-center gap-2">
                Live Database & Storage Health Check
                {healthCheckedAt && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      healthAllReady
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    }`}
                  >
                    {healthAllReady
                      ? 'All Active ✓'
                      : `${healthItems.filter((i) => i.status === 'pending').length} Pending Migration`}
                  </span>
                )}
              </h4>
              <p className="text-xs text-slate-400">
                Verifies live Supabase tables and Storage buckets. Run{' '}
                <code className="text-cyan-300">supabase/migrations/001_production_upgrade.sql</code>{' '}
                in Supabase SQL Editor to activate any pending items.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyMigrationSql()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/40 text-xs font-semibold"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy Migration SQL
            </button>
            <a
              href={`${(import.meta.env.VITE_SUPABASE_URL || '').replace('https://', 'https://supabase.com/dashboard/project/').replace('.supabase.co', '/sql/new') || 'https://supabase.com/dashboard'}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              SQL Editor
            </a>
            <button
              type="button"
              disabled={checkingHealth}
              onClick={() => void runHealthCheck()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingHealth ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
          {healthItems.map((item) => (
            <div
              key={`${item.kind}:${item.name}`}
              className={`flex items-start justify-between gap-2 px-3 py-2.5 rounded-lg border ${
                item.status === 'active'
                  ? 'bg-slate-950/70 border-emerald-500/25'
                  : 'bg-amber-950/20 border-amber-500/30'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-semibold text-white truncate">{item.name}</span>
                  <span className="text-[10px] uppercase text-slate-500">{item.kind}</span>
                </div>
                <div className="text-[10px] text-slate-400 truncate mt-0.5">{item.detail}</div>
              </div>
              {item.status === 'active' ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-300 shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300 shrink-0">
                  <AlertTriangle className="w-3.5 h-3.5" /> Pending
                </span>
              )}
            </div>
          ))}
          {healthItems.length === 0 && (
            <div className="text-slate-500 col-span-full py-2">
              {checkingHealth ? 'Checking Supabase tables and buckets...' : 'Click Refresh to check database status.'}
            </div>
          )}
        </div>
      </div>

      {/* 5. Strict Supabase Auth Upgrade */}
      <div className="bg-slate-900/60 border border-emerald-500/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <h4 className="text-sm font-semibold text-white">Strict Supabase Auth Session (Optional Production Hardening)</h4>
            <p className="text-xs text-slate-400">
              After running <code className="text-cyan-300">supabase/migrations/001_production_upgrade.sql</code> and enabling Google Provider in Supabase Auth, sign in here to bind a server-verified JWT.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={async () => {
            const res = await signInWithSupabaseGoogleOAuth();
            if (!res.ok) setFeedback(res.message || 'Configure Google Provider in Supabase Auth first.');
          }}
          className="px-3.5 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-semibold shrink-0"
        >
          Link Supabase Auth JWT
        </button>
      </div>
        </>
      )}

      {/* Confirm Close Registration Modal rendered via portal so parent backdrop-blur never traps it */}
      {closeModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
            onClick={() => setCloseModalOpen(false)}
          >
            <div
              className="max-w-lg w-full max-h-[85vh] overflow-y-auto rounded-2xl bg-slate-900 border border-rose-500/40 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-3.5 bg-rose-950/40 border-b border-rose-500/30 sticky top-0">
                <div className="flex items-center gap-2 text-rose-200 font-semibold text-sm">
                  <Lock className="w-4 h-4 text-rose-400" />
                  <span>Confirm Closing Registration</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCloseModalOpen(false)}
                  className="p-1 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
                  aria-label="Close dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 text-xs">
                <p className="text-slate-300 leading-relaxed">
                  Once closed, <strong>no new teams can register</strong> (blocked on the live form, before Google Sheets sync, and inside the Supabase database).
                </p>

                {closeCheckLoading ? (
                  <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 text-slate-400 text-center">
                    Checking who is currently logged in...
                  </div>
                ) : closeSnapshot && closeSnapshot.ok ? (
                  (() => {
                    const rows = closeSnapshot.sessions.map((s) => ({
                      ...s,
                      isStaff: isStaffSession(s, staffEmailSet),
                    }));
                    const paymentRiskRows = rows.filter(
                      (s) => !s.isStaff && !s.isRegistered && s.currentView === 'register' && (s.registrationStep || 0) >= 4
                    );
                    const fillingRows = rows.filter(
                      (s) => !s.isStaff && !s.isRegistered && s.currentView === 'register' && (s.registrationStep || 0) < 4
                    );
                    const participantCount = rows.filter((s) => !s.isStaff).length;
                    const staffCount = rows.filter((s) => s.isStaff).length;

                    return (
                      <div className="space-y-3">
                        {paymentRiskRows.length > 0 ? (
                          <div className="p-3.5 rounded-xl bg-rose-950/50 border border-rose-500/50 text-rose-100 flex items-start gap-2.5">
                            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                            <div>
                              <strong className="text-rose-200 block mb-0.5">
                                {paymentRiskRows.length}{' '}
                                {paymentRiskRows.length === 1 ? 'participant is' : 'participants are'} currently on Payment / Final Submit!
                              </strong>
                              <span>
                                Wait 2–3 minutes if they might already be transferring the fee.
                              </span>
                            </div>
                          </div>
                        ) : fillingRows.length > 0 ? (
                          <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-100 flex items-start gap-2.5">
                            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                            <span>
                              {fillingRows.length} unregistered{' '}
                              {fillingRows.length === 1 ? 'participant is' : 'participants are'} currently filling out the registration form.
                            </span>
                          </div>
                        ) : (
                          <div className="p-3.5 rounded-xl bg-emerald-950/35 border border-emerald-500/35 text-emerald-200 flex items-start gap-2">
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                            <span>
                              Safe to close: 0 unregistered participants are inside the registration form ({participantCount} participant{participantCount === 1 ? '' : 's'}, {staffCount} staff online).
                            </span>
                          </div>
                        )}

                        {rows.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                              Currently Online ({rows.length})
                            </div>
                            <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/70 divide-y divide-slate-800">
                              {rows.map((s) => (
                                <div key={s.userId} className="px-3 py-2 flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="text-white font-semibold truncate">{s.fullName || s.email}</div>
                                    <div className="text-[11px] font-mono text-slate-400 truncate">{s.email}</div>
                                  </div>
                                  {s.isStaff ? (
                                    <span className="text-[10px] font-semibold shrink-0 px-2 py-0.5 rounded-full border bg-cyan-500/15 text-cyan-200 border-cyan-500/35">
                                      Admin / Staff
                                    </span>
                                  ) : s.isRegistered ? (
                                    <span className="text-[10px] font-semibold shrink-0 px-2 py-0.5 rounded-full border bg-emerald-500/15 text-emerald-300 border-emerald-500/30">
                                      Registered {s.teamId ? `· ${s.teamId}` : ''}
                                    </span>
                                  ) : s.currentView === 'register' ? (
                                    <span
                                      className={`text-[10px] font-semibold shrink-0 px-2 py-0.5 rounded-full border ${
                                        (s.registrationStep || 0) >= 4
                                          ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                                          : 'bg-amber-500/15 text-amber-200 border-amber-500/30'
                                      }`}
                                    >
                                      {formatRegistrationStepLabel(s.registrationStep)}
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-semibold shrink-0 px-2 py-0.5 rounded-full border bg-slate-800 text-slate-300 border-slate-700">
                                      Browsing
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()
                ) : (
                  <div className="p-3 rounded-xl bg-cyan-950/35 border border-cyan-500/35 text-cyan-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <span>
                      {(closeSnapshot?.message || 'Live session check unavailable.').replace('NEEDS_GOOGLE_AUTH:', '').trim()}
                    </span>
                    {closeSnapshot?.message?.startsWith('NEEDS_GOOGLE_AUTH:') && (
                      <button
                        type="button"
                        onClick={() => void signInWithSupabaseGoogleOAuth()}
                        className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-900 font-semibold text-xs shrink-0 cursor-pointer"
                      >
                        Sign In with Google
                      </button>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setCloseModalOpen(false)}
                    className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                  >
                    Cancel &amp; Wait
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleConfirmCloseRegistration()}
                    className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    Close Registration Now
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
