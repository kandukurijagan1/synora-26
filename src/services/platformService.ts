import { supabase, isSupabaseConfigured, activeAuthProvider } from './supabaseClient';
import { EVENT_DETAILS } from '../data/hackathonData';
import {
  ActiveSessionsSnapshot,
  AuthOnboardingReadinessSnapshot,
  AuthOnboardingStatus,
  EventConfig,
  JudgingRubricItem,
  LiveStageMeta,
  ProblemStatementItem,
  RegistrationGateReason,
  RegistrationGateStatus,
  RegistrationLockMode,
  SupportTicket,
  SupportTicketCategory,
  SupportTicketStatus,
  SupportTicketUrgency,
  TeamFeedbackPayload,
  TeamFeedbackRecord,
  FeedbackAnalyticsSnapshot,
  UserPing,
} from '../types';
import {
  DEFAULT_EVALUATION_ROUNDS,
  normalizeEvaluationRound,
  normalizeEvaluationRounds,
} from '../utils/evaluationRounds';
import { invalidateMyRegisteredTeamCache, isPrimaryAdmin, PRIMARY_ADMIN_EMAIL } from './supabaseApi';
import { trafficController } from '../utils/trafficController';
import {
  getOAuthRedirectUrl,
  isNativeAndroidApp,
  launchNativeOAuthIfNeeded,
} from '../utils/nativeApp';

// ============================================================================
// DEFAULT FALLBACKS (Used instantly before migration SQL is executed)
// ============================================================================
export const DEFAULT_EVENT_CONFIG: EventConfig = {
  id: 'default',
  eventName: EVENT_DETAILS.name,
  eventTitle: EVENT_DETAILS.title,
  eventSubtitle: EVENT_DETAILS.subtitle,
  institution: EVENT_DETAILS.institution,
  department: EVENT_DETAILS.department,
  sponsorFull: EVENT_DETAILS.sponsorFull,
  venue: EVENT_DETAILS.venue,
  eventDate: EVENT_DETAILS.eventDate,
  dateFormatted: EVENT_DETAILS.dateFormatted,
  studentFee: EVENT_DETAILS.studentFee,
  facultyFee: EVENT_DETAILS.facultyFee,
  registrationOpen: true,
  registrationOpensAt: null,
  registrationClosesAt: null,
  maxTeams: null,
  maxDelegates: null,
  registrationLockMode: 'normal',
  registrationClosedMessage: null,
  leaderboardFrozen: false,
  certificateTemplateUrl: './certificate-template.png',
  whatsappGroupUrl: EVENT_DETAILS.whatsappGroupUrl,
  activeRound: 'round1',
  evaluationRounds: DEFAULT_EVALUATION_ROUNDS,
  projectSubmissionEnabled: false,
  teamPortalEnabled: false,
  feedbackRequiredForCertificates: true,
};

export const DEFAULT_PROBLEM_STATEMENTS: ProblemStatementItem[] = [
  {
    code: 'PS-01',
    title: 'AI-Driven Early Disease Screening & Diagnostics',
    description: 'Build an ML/AI pipeline for early biomarker or imaging-based screening.',
    track: 'Healthcare AI',
    maxTeams: 25,
    active: true,
    sortOrder: 1,
  },
  {
    code: 'PS-02',
    title: 'Smart Campus Energy & Sustainability Optimizer',
    description: 'Monitor and reduce campus energy/water waste with data-driven automation.',
    track: 'Sustainability',
    maxTeams: 25,
    active: true,
    sortOrder: 2,
  },
  {
    code: 'PS-03',
    title: 'Real-Time Fake News & Deepfake Verification',
    description: 'Detect manipulated media or misinformation claims with explainable scoring.',
    track: 'Trust & Safety',
    maxTeams: 25,
    active: true,
    sortOrder: 3,
  },
  {
    code: 'PS-04',
    title: 'Assistive Tech for Visually / Hearing Impaired',
    description: 'Create accessible tools for navigation, speech, or real-time captioning.',
    track: 'Accessibility',
    maxTeams: 25,
    active: true,
    sortOrder: 4,
  },
  {
    code: 'PS-05',
    title: 'Automated Crop Health & Precision Agriculture',
    description: 'Diagnose plant diseases and suggest targeted interventions for farmers.',
    track: 'AgriTech',
    maxTeams: 25,
    active: true,
    sortOrder: 5,
  },
  {
    code: 'PS-06',
    title: 'Open Innovation (Custom Problem Statement)',
    description: 'Propose and solve a high-impact real-world engineering or biotech problem.',
    track: 'Open Track',
    maxTeams: 50,
    active: true,
    sortOrder: 6,
  },
];

export const DEFAULT_JUDGING_RUBRICS: JudgingRubricItem[] = [
  {
    id: 'rub-innov',
    key: 'innovation',
    label: 'Innovation',
    description: 'Originality, novelty, and depth of solution',
    maxScore: 25,
    weight: 1,
    sortOrder: 1,
    active: true,
  },
  {
    id: 'rub-exec',
    key: 'execution',
    label: 'Execution',
    description: 'Working prototype quality, engineering & completeness',
    maxScore: 25,
    weight: 1,
    sortOrder: 2,
    active: true,
  },
  {
    id: 'rub-pitch',
    key: 'presentation',
    label: 'Presentation',
    description: 'Clarity of demo, pitch structure & Q&A',
    maxScore: 25,
    weight: 1,
    sortOrder: 3,
    active: true,
  },
  {
    id: 'rub-impact',
    key: 'impact',
    label: 'Impact',
    description: 'Real-world feasibility, scalability & societal value',
    maxScore: 25,
    weight: 1,
    sortOrder: 4,
    active: true,
  },
];

const LOCAL_EVENT_CONFIG_KEY = 'synora_event_config_v1';
const LOCAL_PS_KEY = 'synora_problem_statements_v1';
const LOCAL_RUBRICS_KEY = 'synora_judging_rubrics_v1';
const LOCAL_EMAIL_LOG_KEY = 'synora_email_emailed_map_v1';

// In-memory TTL cache + optional stale-while-revalidate (SWR) + in-flight dedup.
// SECURITY: Never enable swrMs on authorization or registration-gate caches!
function createTtlCache<T>(ttlMs: number, swrMs = 0) {
  let entry: { value: T; expiresAt: number; staleUntil: number } | null = null;
  let inFlight: Promise<T> | null = null;
  return {
    get(): T | null {
      if (entry && entry.expiresAt > Date.now()) return entry.value;
      return null;
    },
    set(value: T): void {
      const now = Date.now();
      entry = { value, expiresAt: now + ttlMs, staleUntil: now + ttlMs + swrMs };
    },
    clear(): void {
      entry = null;
    },
    async run(fetcher: () => Promise<T>, forceRefresh = false): Promise<T> {
      const now = Date.now();
      if (!forceRefresh && entry) {
        if (entry.expiresAt > now) return entry.value;
        // Serve stale non-authoritative read-only data immediately while refreshing once in background
        if (swrMs > 0 && entry.staleUntil > now && !inFlight) {
          inFlight = fetcher()
            .then((val) => {
              this.set(val);
              return val;
            })
            .catch(() => entry!.value)
            .finally(() => {
              inFlight = null;
            });
          return entry.value;
        }
        if (swrMs > 0 && entry.staleUntil > now && inFlight) {
          return entry.value;
        }
      }
      if (inFlight) return inFlight;
      inFlight = fetcher()
        .then((val) => {
          this.set(val);
          return val;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}

// SWR enabled ONLY for public, non-authoritative read-only caches (never registration gate!)
const eventConfigCache = createTtlCache<EventConfig>(120_000, 120_000);
const registrationGateCache = createTtlCache<RegistrationGateStatus>(30_000, 0);
const problemStatementsCache = createTtlCache<ProblemStatementItem[]>(60_000, 180_000);
const psUsageCache = createTtlCache<Record<string, number>>(15_000, 30_000);
const rubricsCache = createTtlCache<JudgingRubricItem[]>(60_000, 180_000);
const leaderboardCache = createTtlCache<PublicLeaderboardEntry[]>(15_000, 45_000);
const feedbackIdsCache = createTtlCache<Set<string>>(20_000, 0);
const feedbackAnalyticsCache = createTtlCache<FeedbackAnalyticsSnapshot>(20_000, 0);

export function clearPlatformCaches(): void {
  eventConfigCache.clear();
  registrationGateCache.clear();
  problemStatementsCache.clear();
  psUsageCache.clear();
  rubricsCache.clear();
}

// ============================================================================
// 1. MULTI-EVENT CONFIG
// ============================================================================
function mapConfigRow(row: any): EventConfig {
  return {
    id: row.id || 'default',
    eventName: row.event_name || DEFAULT_EVENT_CONFIG.eventName,
    eventTitle: row.event_title || DEFAULT_EVENT_CONFIG.eventTitle,
    eventSubtitle: row.event_subtitle || DEFAULT_EVENT_CONFIG.eventSubtitle,
    institution: row.institution || DEFAULT_EVENT_CONFIG.institution,
    department: row.department || DEFAULT_EVENT_CONFIG.department,
    sponsorFull: row.sponsor_full || DEFAULT_EVENT_CONFIG.sponsorFull,
    venue: row.venue || DEFAULT_EVENT_CONFIG.venue,
    eventDate: row.event_date || DEFAULT_EVENT_CONFIG.eventDate,
    dateFormatted: row.date_formatted || DEFAULT_EVENT_CONFIG.dateFormatted,
    studentFee: Number(row.student_fee ?? DEFAULT_EVENT_CONFIG.studentFee),
    facultyFee: Number(row.faculty_fee ?? DEFAULT_EVENT_CONFIG.facultyFee),
    registrationOpen: row.registration_open !== false,
    registrationOpensAt: row.registration_opens_at ?? null,
    registrationClosesAt: row.registration_closes_at ?? null,
    maxTeams: row.max_teams != null ? Number(row.max_teams) : null,
    maxDelegates: row.max_delegates != null ? Number(row.max_delegates) : null,
    registrationLockMode:
      row.registration_lock_mode === 'emergency_lock' || row.registration_lock_mode === 'grace'
        ? row.registration_lock_mode
        : 'normal',
    registrationClosedMessage: row.registration_closed_message ?? null,
    leaderboardFrozen: Boolean(row.leaderboard_frozen),
    certificateTemplateUrl:
      !row.certificate_template_url || row.certificate_template_url === '/certificate-template.png'
        ? './certificate-template.png'
        : row.certificate_template_url,
    whatsappGroupUrl: row.whatsapp_group_url || DEFAULT_EVENT_CONFIG.whatsappGroupUrl,
    activeRound: normalizeEvaluationRound(row.active_round),
    evaluationRounds: normalizeEvaluationRounds(row.evaluation_rounds_json),
    submissionDeadline: row.submission_deadline || '',
    projectSubmissionEnabled: Boolean(row.project_submission_enabled),
    teamPortalEnabled: Boolean(row.team_portal_enabled),
    feedbackRequiredForCertificates: row.feedback_required_for_certificates !== false,
    updatedAt: row.updated_at ?? undefined,
  };
}

export async function fetchRegistrationGateStatus(
  forceRefresh = false
): Promise<RegistrationGateStatus> {
  const closedFallback = (reason: RegistrationGateReason, message: string): RegistrationGateStatus => ({
    open: false,
    reason,
    lockMode: reason === 'EMERGENCY_LOCK' || reason === 'CONFIG_MISSING' ? 'emergency_lock' : 'normal',
    opensAt: null,
    closesAt: null,
    maxTeams: null,
    currentTeams: 0,
    teamsRemaining: null,
    maxDelegates: null,
    currentDelegates: 0,
    seatsRemaining: null,
    message,
  });

  if (!isSupabaseConfigured || !supabase) {
    return closedFallback(
      'NETWORK_ERROR',
      'Live registration service is not configured. Please refresh or contact the organizer.'
    );
  }

  if (forceRefresh) {
    registrationGateCache.clear();
  } else {
    const cachedGate = registrationGateCache.get();
    if (cachedGate) return cachedGate;
  }

  try {
    const result = await registrationGateCache.run(async () => {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const rpcRes = await supabase!.rpc('get_registration_gate_status');
      const dt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      trafficController.recordSample({
        op: 'rpc_gate_status',
        priority: 0,
        durationMs: dt,
        ok: !rpcRes.error,
        rateLimited: String(rpcRes.error?.message || '').includes('RATE_LIMITED'),
      });
      if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
        const d = rpcRes.data as Record<string, any>;
        const lockMode: RegistrationLockMode =
          d.lockMode === 'emergency_lock' || d.lockMode === 'grace' ? d.lockMode : 'normal';
        const reason = String(d.reason || (d.open === true ? 'OPEN' : 'MANUALLY_CLOSED')) as RegistrationGateReason;
        return {
          open: d.open === true,
          reason,
          lockMode,
          opensAt: d.opensAt ?? null,
          closesAt: d.closesAt ?? null,
          maxTeams: d.maxTeams != null ? Number(d.maxTeams) : null,
          currentTeams: Number(d.currentTeams ?? 0),
          teamsRemaining: d.teamsRemaining != null ? Number(d.teamsRemaining) : null,
          maxDelegates: d.maxDelegates != null ? Number(d.maxDelegates) : null,
          currentDelegates: Number(d.currentDelegates ?? 0),
          seatsRemaining: d.seatsRemaining != null ? Number(d.seatsRemaining) : null,
          message: String(d.message || (d.open === true ? 'Registrations are open.' : 'Registrations are closed.')),
          serverTime: d.serverTime ?? undefined,
        };
      }

      // Backwards-compatible fallback if Migration 022 hasn't been executed yet:
      // Read live `event_config.registration_open` directly (NEVER trust localStorage to open registration!).
      const msg = String(rpcRes.error?.message || '').toLowerCase();
      if (msg.includes('could not find the function') || msg.includes('get_registration_gate_status')) {
        const cfgRes = await supabase!
          .from('event_config')
          .select('registration_open')
          .eq('id', 'default')
          .maybeSingle();
        if (!cfgRes.error && cfgRes.data) {
          if (forceRefresh) eventConfigCache.clear();
          const isOpen = cfgRes.data.registration_open === true;
          return {
            open: isOpen,
            reason: (isOpen ? 'OPEN' : 'MANUALLY_CLOSED') as RegistrationGateReason,
            lockMode: 'normal' as RegistrationLockMode,
            opensAt: null,
            closesAt: null,
            maxTeams: null,
            currentTeams: 0,
            teamsRemaining: null,
            maxDelegates: null,
            currentDelegates: 0,
            seatsRemaining: null,
            message: isOpen
              ? 'Registrations are open.'
              : 'Registrations are officially closed by the organizer. No new submissions are accepted.',
          };
        }
      }
      throw new Error('GATE_RPC_FAILED');
    }, forceRefresh);
    return result;
  } catch {
    registrationGateCache.clear();
  }

  // FAIL CLOSED on network/verification error (never fall back to cached localStorage!)
  return closedFallback(
    'NETWORK_ERROR',
    'Could not verify live registration status right now. Please check your connection and tap Retry.'
  );
}

export async function fetchEventConfig(forceRefresh = false): Promise<EventConfig> {
  return eventConfigCache.run(async () => {
    if (isSupabaseConfigured && supabase) {
      try {
        const fullCols =
          'id, event_name, event_title, event_subtitle, institution, department, sponsor_full, venue, event_date, date_formatted, student_fee, faculty_fee, registration_open, registration_opens_at, registration_closes_at, max_teams, max_delegates, registration_lock_mode, registration_closed_message, leaderboard_frozen, certificate_template_url, whatsapp_group_url, active_round, evaluation_rounds_json, submission_deadline, project_submission_enabled, team_portal_enabled, feedback_required_for_certificates, updated_at';
        let res = await supabase
          .from('event_config')
          .select(fullCols)
          .eq('id', 'default')
          .maybeSingle();
        if (res.error && res.error.message.toLowerCase().includes('evaluation_rounds_json')) {
          res = await supabase
            .from('event_config')
            .select(
              'id, event_name, event_title, event_subtitle, institution, department, sponsor_full, venue, event_date, date_formatted, student_fee, faculty_fee, registration_open, registration_opens_at, registration_closes_at, max_teams, max_delegates, registration_lock_mode, registration_closed_message, leaderboard_frozen, certificate_template_url, whatsapp_group_url, active_round, submission_deadline, project_submission_enabled, team_portal_enabled, feedback_required_for_certificates, updated_at'
            )
            .eq('id', 'default')
            .maybeSingle();
        }
        if (res.error && res.error.message.toLowerCase().includes('registration_lock_mode')) {
          res = await supabase
            .from('event_config')
            .select(
              'id, event_name, event_title, event_subtitle, institution, department, sponsor_full, venue, event_date, date_formatted, student_fee, faculty_fee, registration_open, leaderboard_frozen, certificate_template_url, whatsapp_group_url, active_round, submission_deadline, project_submission_enabled, team_portal_enabled, feedback_required_for_certificates, updated_at'
            )
            .eq('id', 'default')
            .maybeSingle();
        }
        if (res.error && res.error.message.toLowerCase().includes('feedback_required_for_certificates')) {
          res = await supabase
            .from('event_config')
            .select(
              'id, event_name, event_title, event_subtitle, institution, department, sponsor_full, venue, event_date, date_formatted, student_fee, faculty_fee, registration_open, leaderboard_frozen, certificate_template_url, whatsapp_group_url, active_round, submission_deadline, project_submission_enabled, team_portal_enabled, updated_at'
            )
            .eq('id', 'default')
            .maybeSingle();
        }
        if (!res.error && res.data) {
          const cfg = mapConfigRow(res.data);
          try {
            localStorage.setItem(LOCAL_EVENT_CONFIG_KEY, JSON.stringify(cfg));
          } catch {}
          return cfg;
        }
      } catch {}
    }
    try {
      const raw = localStorage.getItem(LOCAL_EVENT_CONFIG_KEY);
      if (raw) return { ...DEFAULT_EVENT_CONFIG, ...JSON.parse(raw) };
    } catch {}
    return DEFAULT_EVENT_CONFIG;
  }, forceRefresh);
}

export async function saveEventConfig(
  actorEmail: string,
  config: EventConfig
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can update event configuration.` };
  }
  eventConfigCache.set(config);
  try {
    localStorage.setItem(LOCAL_EVENT_CONFIG_KEY, JSON.stringify(config));
    window.dispatchEvent(new CustomEvent('synora-event-config-updated', { detail: config }));
  } catch {}

  if (!isSupabaseConfigured || !supabase) {
    return { ok: true, message: 'Saved event config locally.' };
  }

  const basePayload: Record<string, any> = {
    id: 'default',
    event_name: config.eventName,
    event_title: config.eventTitle,
    event_subtitle: config.eventSubtitle,
    institution: config.institution,
    department: config.department,
    sponsor_full: config.sponsorFull,
    venue: config.venue,
    event_date: config.eventDate,
    date_formatted: config.dateFormatted,
    student_fee: config.studentFee,
    faculty_fee: config.facultyFee,
    registration_open: config.registrationOpen,
    registration_opens_at: config.registrationOpensAt || null,
    registration_closes_at: config.registrationClosesAt || null,
    max_teams: config.maxTeams && config.maxTeams > 0 ? Math.floor(config.maxTeams) : null,
    max_delegates: config.maxDelegates && config.maxDelegates > 0 ? Math.floor(config.maxDelegates) : null,
    registration_lock_mode: config.registrationLockMode || 'normal',
    registration_closed_message: config.registrationClosedMessage?.trim() || null,
    leaderboard_frozen: config.leaderboardFrozen,
    certificate_template_url: config.certificateTemplateUrl,
    whatsapp_group_url: config.whatsappGroupUrl,
    active_round: normalizeEvaluationRound(config.activeRound),
    evaluation_rounds_json: normalizeEvaluationRounds(config.evaluationRounds),
    submission_deadline: config.submissionDeadline || '',
    project_submission_enabled: Boolean(config.projectSubmissionEnabled),
    team_portal_enabled: Boolean(config.teamPortalEnabled),
    feedback_required_for_certificates: config.feedbackRequiredForCertificates !== false,
    updated_at: new Date().toISOString(),
  };

  let { error } = await supabase.from('event_config').upsert(basePayload);
  let missingPortalColumn = false;
  let missingToggleColumn = false;

  if (error && error.message.toLowerCase().includes('evaluation_rounds_json')) {
    const withoutRounds = { ...basePayload };
    delete withoutRounds.evaluation_rounds_json;
    const retryRounds = await supabase.from('event_config').upsert(withoutRounds);
    error = retryRounds.error;
  }

  if (
    error &&
    /registration_opens_at|registration_closes_at|max_teams|max_delegates|registration_lock_mode|registration_closed_message/i.test(
      error.message
    )
  ) {
    const withoutGate = { ...basePayload };
    delete withoutGate.registration_opens_at;
    delete withoutGate.registration_closes_at;
    delete withoutGate.max_teams;
    delete withoutGate.max_delegates;
    delete withoutGate.registration_lock_mode;
    delete withoutGate.registration_closed_message;
    const retryGate = await supabase.from('event_config').upsert(withoutGate);
    error = retryGate.error;
  }

  if (error && error.message.toLowerCase().includes('feedback_required_for_certificates')) {
    const withoutFeedback = { ...basePayload };
    delete withoutFeedback.feedback_required_for_certificates;
    const retryFb = await supabase.from('event_config').upsert(withoutFeedback);
    error = retryFb.error;
  }

  if (error && error.message.toLowerCase().includes('team_portal_enabled')) {
    missingPortalColumn = true;
    const withoutPortal = { ...basePayload };
    delete withoutPortal.team_portal_enabled;
    const retryPortal = await supabase.from('event_config').upsert(withoutPortal);
    error = retryPortal.error;
  }

  if (error && error.message.toLowerCase().includes('project_submission_enabled')) {
    missingToggleColumn = true;
    const withoutToggle = { ...basePayload };
    delete withoutToggle.project_submission_enabled;
    if (missingPortalColumn) delete withoutToggle.team_portal_enabled;
    const retry = await supabase.from('event_config').upsert(withoutToggle);
    error = retry.error;
  }

  if (error && error.message.toLowerCase().includes('submission_deadline')) {
    const withoutDeadline = { ...basePayload };
    delete withoutDeadline.submission_deadline;
    if (missingPortalColumn) delete withoutDeadline.team_portal_enabled;
    if (missingToggleColumn) delete withoutDeadline.project_submission_enabled;
    const fallback = await supabase.from('event_config').upsert(withoutDeadline);
    error = fallback.error;
  }

  if (missingPortalColumn && !error) {
    return {
      ok: true,
      message: 'Saved locally (run supabase/migrations/011_team_portal_toggle.sql in Supabase SQL Editor to hide/release Team Portal globally).',
    };
  }

  if (missingToggleColumn && !error) {
    return {
      ok: true,
      message: 'Saved locally (run supabase/migrations/010_project_submission_toggle.sql in Supabase SQL Editor to enforce Online Submission toggle globally).',
    };
  }

  if (error) {
    return { ok: false, message: `Failed to save to Supabase (kept locally only): ${error.message}` };
  }
  eventConfigCache.clear();
  return { ok: true, message: 'Event configuration saved live to Supabase!' };
}

export function subscribeToEventConfigRealtime(onChange: () => void): () => void {
  if (!isSupabaseConfigured || !supabase) return () => {};
  const ch = supabase
    .channel('event-config-realtime')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'event_config' }, () => onChange())
    .subscribe();
  return () => {
    supabase?.removeChannel(ch);
  };
}

// ============================================================================
// 2. DYNAMIC PROBLEM STATEMENTS WITH QUOTAS
// ============================================================================
export function formatProblemStatementLabel(ps: ProblemStatementItem): string {
  return `${ps.code}: ${ps.title}`;
}

export async function fetchProblemStatements(
  forceRefresh = false
): Promise<ProblemStatementItem[]> {
  return problemStatementsCache.run(async () => {
    if (isSupabaseConfigured && supabase) {
      try {
        const { data, error } = await supabase
          .from('problem_statements')
          .select('code, title, description, track, max_teams, active, sort_order')
          .order('sort_order', { ascending: true });
        // Authoritative: even an EMPTY array ([]) from Supabase means zero problem
        // statements exist — NEVER resurrect stale localStorage or hardcoded defaults!
        if (!error && Array.isArray(data)) {
          const mapped = data.map((r: any) => ({
            code: r.code,
            title: r.title,
            description: r.description || '',
            track: r.track || 'General',
            maxTeams: Number(r.max_teams ?? 25),
            active: r.active !== false,
            sortOrder: Number(r.sort_order ?? 0),
          }));
          try {
            localStorage.setItem(LOCAL_PS_KEY, JSON.stringify(mapped));
          } catch {}
          return mapped;
        }
      } catch {}
      // On transient Supabase error, do NOT resurrect hardcoded defaults.
      try {
        const raw = localStorage.getItem(LOCAL_PS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            return parsed.filter(
              (p): p is ProblemStatementItem =>
                Boolean(p && typeof p.code === 'string' && p.code.trim())
            );
          }
        }
      } catch {}
      return [];
    }
    try {
      const raw = localStorage.getItem(LOCAL_PS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (p): p is ProblemStatementItem =>
              Boolean(p && typeof p.code === 'string' && p.code.trim())
          );
        }
      }
    } catch {}
    return DEFAULT_PROBLEM_STATEMENTS;
  }, forceRefresh);
}

function broadcastProblemStatementsUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('synora-ps-updated'));
  }
}

export async function saveProblemStatement(
  actorEmail: string,
  item: ProblemStatementItem
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can manage problem statements.` };
  }
  const cleanCode = item.code.trim().toUpperCase();
  const normalized: ProblemStatementItem = {
    ...item,
    code: cleanCode,
    title: item.title.trim(),
    description: item.description.trim(),
    track: item.track.trim() || 'General',
    maxTeams: Math.max(1, Number(item.maxTeams) || 20),
    sortOrder: Number(item.sortOrder) || 0,
  };

  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.from('problem_statements').upsert({
      code: normalized.code,
      title: normalized.title,
      description: normalized.description,
      track: normalized.track,
      max_teams: normalized.maxTeams,
      active: normalized.active,
      sort_order: normalized.sortOrder,
    });
    if (error) {
      return { ok: false, message: `Failed to save ${normalized.code} to Supabase (${error.message})` };
    }
    problemStatementsCache.clear();
    psUsageCache.clear();
    const fresh = await fetchProblemStatements(true);
    try {
      localStorage.setItem(LOCAL_PS_KEY, JSON.stringify(fresh));
    } catch {}
    broadcastProblemStatementsUpdated();
    return { ok: true, message: `Saved ${normalized.code} to Supabase!` };
  }

  const current = await fetchProblemStatements();
  const next = [...current.filter((p) => p.code !== cleanCode), normalized].sort(
    (a, b) => a.sortOrder - b.sortOrder
  );
  problemStatementsCache.clear();
  try {
    localStorage.setItem(LOCAL_PS_KEY, JSON.stringify(next));
  } catch {}
  broadcastProblemStatementsUpdated();
  return { ok: true, message: `Saved ${cleanCode} locally.` };
}

export function invalidateProblemStatementUsageCache(): void {
  psUsageCache.clear();
  problemStatementsCache.clear();
}

export async function deleteProblemStatement(
  actorEmail: string,
  code: string
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can delete problem statements.` };
  }
  const cleanCode = code.trim().toUpperCase();
  if (isSupabaseConfigured && supabase) {
    // Prevent deleting a problem statement that active teams have already locked
    const { count: lockedTeamCount, error: countErr } = await supabase
      .from('teams')
      .select('team_id', { count: 'exact', head: true })
      .eq('problem_statement_locked', true)
      .is('deleted_at', null)
      .ilike('problem_statement_code', cleanCode);
    if (!countErr && typeof lockedTeamCount === 'number' && lockedTeamCount > 0) {
      return {
        ok: false,
        message: `Cannot delete ${cleanCode}: ${lockedTeamCount} active team(s) have locked it. Unlock those teams or deactivate instead.`,
      };
    }
    const { error } = await supabase.from('problem_statements').delete().eq('code', cleanCode);
    if (error) {
      return { ok: false, message: `Failed to delete ${cleanCode} from Supabase (${error.message})` };
    }
    problemStatementsCache.clear();
    psUsageCache.clear();
    const fresh = await fetchProblemStatements(true);
    try {
      localStorage.setItem(LOCAL_PS_KEY, JSON.stringify(fresh));
    } catch {}
    broadcastProblemStatementsUpdated();
    return { ok: true, message: `Removed ${cleanCode} from Supabase.` };
  }

  const current = await fetchProblemStatements();
  try {
    localStorage.setItem(LOCAL_PS_KEY, JSON.stringify(current.filter((p) => p.code !== cleanCode)));
  } catch {}
  problemStatementsCache.clear();
  psUsageCache.clear();
  broadcastProblemStatementsUpdated();
  return { ok: true, message: `Removed ${cleanCode}.` };
}

export async function fetchProblemStatementUsage(
  forceRefresh = false
): Promise<Record<string, number>> {
  return psUsageCache.run(async () => {
    const counts: Record<string, number> = {};
    if (!isSupabaseConfigured || !supabase) return counts;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const rpcRes = await supabase.rpc('get_problem_statement_usage');
      trafficController.recordSample({
        op: 'rpc_ps_usage',
        priority: 2,
        durationMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
        ok: !rpcRes.error,
      });
      if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
        Object.entries(rpcRes.data as Record<string, unknown>).forEach(([k, v]) => {
          const num = Number(v);
          if (Number.isFinite(num) && num > 0) counts[k] = num;
        });
        return counts;
      }
      const { data, error } = await supabase
        .from('teams')
        .select('problem_statement, problem_statement_code')
        .eq('problem_statement_locked', true)
        .is('deleted_at', null);
      if (!error && data) {
        data.forEach((row: any) => {
          const label = String(row.problem_statement || '');
          const code = String(row.problem_statement_code || label.split(':')[0] || '')
            .trim()
            .toUpperCase();
          if (code) counts[code] = (counts[code] || 0) + 1;
          if (label) counts[label] = (counts[label] || 0) + 1;
        });
      }
    } catch {}
    return counts;
  }, forceRefresh);
}

export interface PublicLeaderboardEntry {
  teamId: string;
  teamName: string;
  college: string;
  problemStatement: string;
  judgeCount: number;
  avgScore: number;
  overallScore?: number;
  roundAverages?: Record<string, number | null>;
  round1Avg?: number | null;
  round2Avg?: number | null;
  round3Avg?: number | null;
  activeRound?: string;
}

export async function fetchPublicLeaderboard(
  forceRefresh = false
): Promise<PublicLeaderboardEntry[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  return leaderboardCache.run(async () => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const { data, error } = await supabase!.rpc('get_public_leaderboard');
      trafficController.recordSample({
        op: 'rpc_leaderboard',
        priority: 2,
        durationMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
        ok: !error,
      });
      if (error || !Array.isArray(data)) return [];
      return data.map((row: any) => {
        const roundAverages: Record<string, number | null> =
          row.roundAverages && typeof row.roundAverages === 'object'
            ? Object.fromEntries(
                Object.entries(row.roundAverages).map(([k, v]) => [
                  String(k),
                  v != null ? Number(v) : null,
                ])
              )
            : {};
        if (roundAverages.round1 === undefined && row.round1Avg != null) {
          roundAverages.round1 = Number(row.round1Avg);
        }
        if (roundAverages.round2 === undefined && row.round2Avg != null) {
          roundAverages.round2 = Number(row.round2Avg);
        }
        if (roundAverages.round3 === undefined && row.round3Avg != null) {
          roundAverages.round3 = Number(row.round3Avg);
        }
        return {
          teamId: String(row.teamId || ''),
          teamName: String(row.teamName || ''),
          college: String(row.college || ''),
          problemStatement: String(row.problemStatement || ''),
          judgeCount: Number(row.judgeCount || 0),
          avgScore: Number(row.avgScore ?? row.overallScore ?? 0),
          overallScore: row.overallScore != null ? Number(row.overallScore) : Number(row.avgScore || 0),
          roundAverages,
          round1Avg: row.round1Avg != null ? Number(row.round1Avg) : null,
          round2Avg: row.round2Avg != null ? Number(row.round2Avg) : null,
          round3Avg: row.round3Avg != null ? Number(row.round3Avg) : null,
          activeRound: row.activeRound ? String(row.activeRound) : undefined,
        };
      });
    } catch {
      return [];
    }
  }, forceRefresh);
}

// ============================================================================
// 3. DYNAMIC JUDGING RUBRICS
// ============================================================================
export async function fetchJudgingRubrics(forceRefresh = false): Promise<JudgingRubricItem[]> {
  return rubricsCache.run(async () => {
    if (isSupabaseConfigured && supabase) {
      try {
        const { data, error } = await supabase
          .from('judging_rubrics')
          .select('id, key, label, description, max_score, weight, sort_order, active')
          .order('sort_order', { ascending: true });
        if (!error && data && data.length > 0) {
          const mapped = data.map((r: any) => ({
            id: r.id,
            key: r.key,
            label: r.label,
            description: r.description || '',
            maxScore: Number(r.max_score ?? 25),
            weight: Number(r.weight ?? 1),
            sortOrder: Number(r.sort_order ?? 0),
            active: r.active !== false,
          }));
          try {
            localStorage.setItem(LOCAL_RUBRICS_KEY, JSON.stringify(mapped));
          } catch {}
          return mapped;
        }
      } catch {}
    }
    try {
      const raw = localStorage.getItem(LOCAL_RUBRICS_KEY);
      if (raw) return JSON.parse(raw) as JudgingRubricItem[];
    } catch {}
    return DEFAULT_JUDGING_RUBRICS;
  }, forceRefresh);
}

export async function saveJudgingRubric(
  actorEmail: string,
  rubric: JudgingRubricItem
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can update judging rubrics.` };
  }
  const current = await fetchJudgingRubrics();
  const next = [...current.filter((r) => r.id !== rubric.id), rubric].sort(
    (a, b) => a.sortOrder - b.sortOrder
  );
  rubricsCache.clear();
  try {
    localStorage.setItem(LOCAL_RUBRICS_KEY, JSON.stringify(next));
  } catch {}

  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.from('judging_rubrics').upsert({
      id: rubric.id,
      key: rubric.key,
      label: rubric.label.trim(),
      description: rubric.description.trim(),
      max_score: Math.max(1, Math.min(100, Number(rubric.maxScore) || 25)),
      weight: Number(rubric.weight) || 1,
      sort_order: Number(rubric.sortOrder) || 0,
      active: rubric.active,
    });
    if (error) return { ok: false, message: `Failed to update rubric in Supabase (${error.message})` };
  }
  return { ok: true, message: `Updated rubric "${rubric.label}".` };
}

// Mentor Help Queue UI was removed per event requirements; DB table remains intact for compatibility.

// ============================================================================
// 4B. LIVE DATABASE & STORAGE HEALTH CHECK
// ============================================================================
export interface DatabaseHealthItem {
  name: string;
  kind: 'table' | 'bucket';
  status: 'active' | 'pending';
  detail: string;
}

const REQUIRED_TABLES = [
  'teams',
  'organizer_access',
  'judge_scores',
  'multi_judge_scores',
  'announcements',
  'event_config',
  'problem_statements',
  'judging_rubrics',
  'mentor_requests',
  'email_dispatch_log',
];

const REQUIRED_BUCKETS = ['event-media', 'submissions'];

export async function checkDatabaseHealth(): Promise<{
  items: DatabaseHealthItem[];
  checkedAt: string;
  allReady: boolean;
}> {
  const checkedAt = new Date().toISOString();
  if (!isSupabaseConfigured || !supabase) {
    return {
      items: [
        ...REQUIRED_TABLES.map((name) => ({
          name,
          kind: 'table' as const,
          status: 'pending' as const,
          detail: 'Supabase URL/key not configured',
        })),
        ...REQUIRED_BUCKETS.map((name) => ({
          name,
          kind: 'bucket' as const,
          status: 'pending' as const,
          detail: 'Supabase URL/key not configured',
        })),
      ],
      checkedAt,
      allReady: false,
    };
  }

  const client = supabase;

  const tableChecks = await Promise.all(
    REQUIRED_TABLES.map(async (name): Promise<DatabaseHealthItem> => {
      try {
        const { count, error } = await client
          .from(name)
          .select('*', { count: 'exact', head: true });
        if (error) {
          return { name, kind: 'table', status: 'pending', detail: error.message };
        }
        return {
          name,
          kind: 'table',
          status: 'active',
          detail: `${count ?? 0} row(s)`,
        };
      } catch (err: any) {
        return { name, kind: 'table', status: 'pending', detail: err?.message || 'Unavailable' };
      }
    })
  );

  const bucketChecks = await Promise.all(
    REQUIRED_BUCKETS.map(async (name): Promise<DatabaseHealthItem> => {
      try {
        const { error } = await client.storage.from(name).list('', { limit: 1 });
        if (error) {
          return { name, kind: 'bucket', status: 'pending', detail: error.message };
        }
        return { name, kind: 'bucket', status: 'active', detail: 'Bucket accessible' };
      } catch (err: any) {
        return { name, kind: 'bucket', status: 'pending', detail: err?.message || 'Unavailable' };
      }
    })
  );

  const items = [...tableChecks, ...bucketChecks];
  return {
    items,
    checkedAt,
    allReady: items.every((i) => i.status === 'active'),
  };
}

// ============================================================================
// 5. TEAM PROJECT SUBMISSION HUB
// ============================================================================
export function isSubmissionWindowClosed(deadline?: string): boolean {
  if (!deadline || !deadline.trim()) return false;
  const ms = new Date(deadline).getTime();
  if (Number.isNaN(ms)) return false;
  return Date.now() > ms;
}

export function isValidHttpUrl(raw?: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function saveTeamSubmission(
  teamId: string,
  submission: {
    repoUrl: string;
    demoUrl?: string;
    deckUrl?: string;
    summary: string;
    techStack?: string;
  },
  teamPassword?: string
): Promise<{ ok: boolean; submittedAt?: string; message: string }> {
  const cleanRepo = submission.repoUrl.trim();
  const cleanDemo = (submission.demoUrl || '').trim();
  const cleanDeck = (submission.deckUrl || '').trim();
  const cleanSummary = submission.summary.trim();
  const cleanStack = (submission.techStack || '').trim();

  if (!cleanRepo && !cleanDemo && !cleanDeck) {
    return { ok: false, message: 'Provide at least a GitHub repo, live demo, or pitch deck link.' };
  }
  if (!isValidHttpUrl(cleanRepo) || !isValidHttpUrl(cleanDemo) || !isValidHttpUrl(cleanDeck)) {
    return { ok: false, message: 'All URLs must begin with http:// or https://.' };
  }
  if (!cleanSummary || cleanSummary.length > 4000) {
    return { ok: false, message: 'Write a short summary of your project solution (max 4,000 characters).' };
  }

  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase backend is not configured.' };
  }

  // 0. Prefer verified Team Leader Google OAuth RPC when signed in (no shared password!)
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.access_token) {
      const { data: gData, error: gErr } = await supabase.rpc('submit_team_project_google', {
        p_team_id: teamId,
        p_repo_url: cleanRepo || null,
        p_demo_url: cleanDemo || null,
        p_deck_url: cleanDeck || null,
        p_summary: cleanSummary,
        p_tech_stack: cleanStack || null,
      });
      if (!gErr && gData) {
        if (!gData.ok) {
          return { ok: false, message: gData.message || 'Submission rejected by server.' };
        }
        return {
          ok: true,
          submittedAt: gData.submittedAt,
          message: gData.message || 'Project submitted and locked!',
        };
      }
    }
  } catch {}

  // SEC-013: Authoritative server-side submission check (deadline, one-time lock, ownership, edit unlock)
  // Client NEVER sends bypassDeadline or editUnlocked flags.
  const { data: rpcData, error: rpcErr } = await supabase.rpc('submit_team_project', {
    p_team_id: teamId,
    p_repo_url: cleanRepo || null,
    p_demo_url: cleanDemo || null,
    p_deck_url: cleanDeck || null,
    p_summary: cleanSummary,
    p_tech_stack: cleanStack || null,
    p_team_password: teamPassword || null,
  });

  if (!rpcErr && rpcData) {
    if (!rpcData.ok) {
      return { ok: false, message: rpcData.message || 'Submission rejected by server.' };
    }
    return {
      ok: true,
      submittedAt: rpcData.submittedAt,
      message: rpcData.message || 'Project submitted and locked!',
    };
  }

  if (rpcErr && rpcErr.message.toLowerCase().includes('submit_team_project')) {
    return {
      ok: false,
      message: 'Run supabase/migrations/002_security_hardening.sql in Supabase SQL Editor to enable server-verified project submissions.',
    };
  }

  return { ok: false, message: rpcErr?.message || 'Unable to save project submission.' };
}

export async function clearTeamSubmission(
  actorEmail: string,
  teamId: string
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can delete/clear team submissions.` };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { ok: true, message: `Cleared submission locally for ${teamId}.` };
  }
  const { error } = await supabase
    .from('teams')
    .update({
      submission_repo_url: null,
      submission_demo_url: null,
      submission_deck_url: null,
      submission_summary: null,
      submission_tech_stack: null,
      submitted_at: null,
    })
    .eq('team_id', teamId);

  if (error) return { ok: false, message: error.message };
  return { ok: true, message: `Cleared project submission for ${teamId}.` };
}

export async function setTeamSubmissionEditAccess(
  actorEmail: string,
  teamId: string,
  unlocked: boolean
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can grant submission edit access.` };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { ok: true, message: `${unlocked ? 'Granted' : 'Revoked'} edit access locally for ${teamId}.` };
  }
  const { error } = await supabase
    .from('teams')
    .update({ submission_edit_unlocked: unlocked })
    .eq('team_id', teamId);

  if (error) {
    if (error.message.toLowerCase().includes('submission_edit_unlocked')) {
      return {
        ok: false,
        message: 'Run the latest migration SQL in Supabase to add submission_edit_unlocked column.',
      };
    }
    return { ok: false, message: error.message };
  }
  return {
    ok: true,
    message: unlocked
      ? `Edit access granted for ${teamId} (can edit even after deadline).`
      : `Edit access locked for ${teamId}.`,
  };
}

// ============================================================================
// 6. SCALABLE CERTIFICATE EMAIL DISPATCH (EDGE FUNCTION + TRACKING)
// ============================================================================
export function getLocalEmailedMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LOCAL_EMAIL_LOG_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function markTeamEmailedLocally(teamId: string, isoTime: string): void {
  try {
    const map = getLocalEmailedMap();
    map[teamId.toUpperCase()] = isoTime;
    localStorage.setItem(LOCAL_EMAIL_LOG_KEY, JSON.stringify(map));
  } catch {}
}

export async function dispatchCertificateEmailViaEdge(payload: {
  teamId: string;
  eventName: string;
  attachments: Array<{ name: string; mimeType: string; base64Data: string }>;
  allowIneligible?: boolean;
  forceResend?: boolean;
}): Promise<{ ok: boolean; provider?: string; shouldFallback: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, shouldFallback: true, message: 'Supabase not configured.' };
  }

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) {
      return {
        ok: false,
        shouldFallback: true,
        message: 'Supabase Auth organizer session required for Edge Function dispatch.',
      };
    }

    const { data, error } = await supabase.functions.invoke('send-certificate-email', {
      body: {
        teamId: payload.teamId,
        eventName: payload.eventName,
        attachments: payload.attachments,
        allowIneligible: Boolean(payload.allowIneligible),
        forceResend: Boolean(payload.forceResend),
      },
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (error) {
      let detail = error.message;
      try {
        if (error.context && typeof error.context.json === 'function') {
          const parsed = await error.context.json();
          if (parsed?.message) detail = String(parsed.message);
        }
      } catch {}
      return { ok: false, shouldFallback: false, message: detail };
    }
    if (data && data.success) {
      const now = new Date().toISOString();
      markTeamEmailedLocally(payload.teamId, now);
      return { ok: true, provider: data.provider, shouldFallback: false, message: data.message };
    }
    if (data && data.code === 'NO_PROVIDER') {
      return { ok: false, shouldFallback: true, message: data.message };
    }
    return {
      ok: false,
      shouldFallback: false,
      message: data?.message || 'Edge function dispatch failed.',
    };
  } catch {
    return { ok: false, shouldFallback: true, message: 'Edge function unavailable.' };
  }
}

export async function recordCertificateEmailed(
  teamId: string,
  recipientEmail: string,
  provider: string,
  dispatchedBy: string
): Promise<void> {
  const now = new Date().toISOString();
  markTeamEmailedLocally(teamId, now);
  if (!isSupabaseConfigured || !supabase) return;
  try {
    await supabase.from('teams').update({ certificate_emailed_at: now }).eq('team_id', teamId);
    await supabase.from('email_dispatch_log').insert({
      team_id: teamId,
      recipient_email: recipientEmail,
      provider,
      status: 'sent',
      dispatched_by: dispatchedBy,
    });
  } catch {}
}

// ============================================================================
// 7. SUPABASE NATIVE AUTH HELPER (FOR STRICT RLS)
// ============================================================================
export async function signInWithSupabaseGoogleOAuth(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  code?: string;
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  try {
    sessionStorage.setItem('synora_oauth_return_view', 'organizer');
  } catch {}
  if (activeAuthProvider === 'firebase') {
    const { signInWithFirebaseGoogle } = await import('./firebaseAuth');
    const res = await signInWithFirebaseGoogle();
    return { ok: res.ok, cancelled: res.cancelled, code: res.code, message: res.message };
  }
  const native = isNativeAndroidApp();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getOAuthRedirectUrl('organizer'),
      queryParams: { prompt: 'select_account' },
      skipBrowserRedirect: native,
    },
  });
  if (error) return { ok: false, message: error.message };
  await launchNativeOAuthIfNeeded(data?.url);
  return { ok: true };
}

export async function signInTeamLeaderWithGoogleOAuth(options?: {
  signal?: AbortSignal;
  onClaimProgress?: (state: {
    phase: 'waiting_retry' | 'bootstrapping';
    attempt: number;
    maxAttempts: number;
    retryInSec: number;
    message: string;
    isRateLimited: boolean;
  }) => void;
}): Promise<{
  ok: boolean;
  cancelled?: boolean;
  code?: string;
  status?: number;
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Supabase is not configured.' };
  }
  try {
    sessionStorage.setItem('synora_oauth_return_view', 'team');
  } catch {}
  if (activeAuthProvider === 'firebase') {
    const { signInWithFirebaseGoogle } = await import('./firebaseAuth');
    const res = await signInWithFirebaseGoogle(options);
    return {
      ok: res.ok,
      cancelled: res.cancelled,
      code: res.code,
      status: res.status,
      message: res.message,
    };
  }
  const native = isNativeAndroidApp();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getOAuthRedirectUrl('team'),
      queryParams: { prompt: 'select_account' },
      skipBrowserRedirect: native,
    },
  });
  if (error) {
    const errAny = error as { status?: number; code?: string; message?: string };
    return {
      ok: false,
      code: errAny.code,
      status: errAny.status,
      message: error.message,
    };
  }
  await launchNativeOAuthIfNeeded(data?.url);
  return { ok: true };
}

export async function signInForRegistrationWithGoogleOAuth(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  code?: string;
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  try {
    sessionStorage.setItem('synora_oauth_return_view', 'register');
  } catch {}
  if (activeAuthProvider === 'firebase') {
    const { signInWithFirebaseGoogle } = await import('./firebaseAuth');
    const res = await signInWithFirebaseGoogle();
    return { ok: res.ok, cancelled: res.cancelled, code: res.code, message: res.message };
  }
  const native = isNativeAndroidApp();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getOAuthRedirectUrl('register'),
      queryParams: { prompt: 'select_account' },
      skipBrowserRedirect: native,
    },
  });
  if (error) return { ok: false, message: error.message };
  await launchNativeOAuthIfNeeded(data?.url);
  return { ok: true };
}

export async function signInForPassLookupWithGoogleOAuth(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  code?: string;
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  try {
    sessionStorage.setItem('synora_oauth_return_view', 'pass');
  } catch {}
  if (activeAuthProvider === 'firebase') {
    const { signInWithFirebaseGoogle } = await import('./firebaseAuth');
    const res = await signInWithFirebaseGoogle();
    return { ok: res.ok, cancelled: res.cancelled, code: res.code, message: res.message };
  }
  const native = isNativeAndroidApp();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getOAuthRedirectUrl('pass'),
      queryParams: { prompt: 'select_account' },
      skipBrowserRedirect: native,
    },
  });
  if (error) return { ok: false, message: error.message };
  await launchNativeOAuthIfNeeded(data?.url);
  return { ok: true };
}

export async function signOutSupabaseAuth(scope: 'local' | 'global' = 'local'): Promise<void> {
  // Always wipe client identity caches immediately so account switching cannot leak prior team state
  setCachedAuthBearerToken('');
  invalidateMyRegisteredTeamCache();
  feedbackIdsCache.clear();
  feedbackAnalyticsCache.clear();
  try {
    localStorage.removeItem('synora_team_portal_session_v1');
  } catch {}
  if (!isSupabaseConfigured || !supabase) return;
  try {
    await clearMyActiveSession();
  } catch {}
  if (activeAuthProvider === 'firebase') {
    try {
      const { signOutFirebase } = await import('./firebaseAuth');
      await signOutFirebase();
    } catch {}
    return;
  }
  try {
    await supabase.auth.signOut({ scope });
  } catch {}
}

// ============================================================================
// 8. LIVE PRESENCE HEARTBEAT & ADMIN ACTIVE USERS SNAPSHOT (ZERO WEBSOCKETS)
// ============================================================================
export async function heartbeatActiveSession(
  currentView: string,
  registrationStep?: number | null,
  activeSection?: string | null,
  stageMeta?: LiveStageMeta | null
): Promise<UserPing[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  try {
    const { data: sessData } = await supabase.auth.getSession();
    if (!sessData?.session?.user) return [];
    const { data, error } = await supabase.rpc('heartbeat_active_session', {
      p_current_view: currentView,
      p_registration_step:
        typeof registrationStep === 'number' && registrationStep >= 1 && registrationStep <= 5
          ? registrationStep
          : null,
      p_active_section: activeSection || null,
      p_stage_meta: stageMeta && typeof stageMeta === 'object' ? stageMeta : null,
    });
    if (error || !data || typeof data !== 'object') return [];
    const pings = (data as any).pings;
    return Array.isArray(pings) ? (pings as UserPing[]) : [];
  } catch {
    return [];
  }
}

export async function sendUserPing(params: {
  targetEmail?: string | null;
  targetAudience?: 'all' | 'unregistered' | 'payment_step' | 'email';
  title: string;
  message: string;
  level?: 'info' | 'warning' | 'urgent';
  ttlMinutes?: number;
}): Promise<{ ok: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const audience = params.targetEmail
    ? 'email'
    : params.targetAudience || 'all';
  try {
    const { data, error } = await supabase.rpc('send_user_ping', {
      p_target_email: params.targetEmail?.trim().toLowerCase() || null,
      p_title: params.title.trim() || 'Notice from Organizers',
      p_message: params.message.trim(),
      p_level: params.level || 'warning',
      p_ttl_minutes: params.ttlMinutes ?? 15,
      p_target_audience: audience,
    });
    if (error) return { ok: false, message: error.message || 'Could not send live message.' };
    if (!data || !(data as any).ok) {
      return { ok: false, message: (data as any)?.message || 'Message rejected.' };
    }
    return {
      ok: true,
      message: params.targetEmail
        ? `Live message sent to ${params.targetEmail}.`
        : audience === 'unregistered'
          ? 'Message sent to ALL unregistered online users.'
          : audience === 'payment_step'
            ? 'Message sent to users on the Payment / Submit step.'
            : 'Broadcast sent to all logged-in users.',
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error sending message.' };
  }
}

export async function dismissUserPing(pingId: string): Promise<void> {
  if (!isSupabaseConfigured || !supabase || !pingId) return;
  try {
    await supabase.rpc('dismiss_user_ping', { p_ping_id: pingId });
  } catch {}
}

export async function clearMyActiveSession(): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  try {
    const { data: sessData } = await supabase.auth.getSession();
    if (!sessData?.session?.user) return;
    await supabase.rpc('clear_my_active_session');
  } catch {}
}

export async function fetchActiveSessions(
  windowSeconds = 180
): Promise<ActiveSessionsSnapshot> {
  const emptySummary = {
    totalActive: 0,
    inRegistration: 0,
    onPaymentStep: 0,
    unregisteredActive: 0,
    alreadyRegistered: 0,
  };
  if (!isSupabaseConfigured || !supabase) {
    return {
      ok: false,
      message: 'Supabase is not configured.',
      windowSeconds,
      summary: emptySummary,
      sessions: [],
    };
  }
  try {
    const { data, error } = await supabase.rpc('get_active_sessions', {
      p_window_seconds: windowSeconds,
    });
    if (error) {
      const msg = error.message || '';
      const lower = msg.toLowerCase();
      const missingMigration =
        error.code === 'PGRST202' ||
        error.code === '42883' ||
        lower.includes('could not find the function');
      const needsGoogleJwt =
        error.code === '42501' ||
        lower.includes('permission denied') ||
        lower.includes('unauthorized');
      return {
        ok: false,
        missingMigration,
        message: missingMigration
          ? 'Run supabase/migrations/012_registration_lock_and_presence.sql in Supabase SQL Editor to activate live logged-in tracking and server-side registration locking.'
          : needsGoogleJwt
            ? 'NEEDS_GOOGLE_AUTH: Sign in to the Organizer Desk with Google Sign-In (Supabase Auth JWT) to view live logged-in users.'
            : msg,
        windowSeconds,
        summary: emptySummary,
        sessions: [],
      };
    }
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        message: 'Unexpected response from get_active_sessions.',
        windowSeconds,
        summary: emptySummary,
        sessions: [],
      };
    }
    return {
      ok: Boolean((data as any).ok),
      windowSeconds: Number((data as any).windowSeconds || windowSeconds),
      checkedAt: (data as any).checkedAt,
      summary: {
        ...emptySummary,
        ...((data as any).summary || {}),
      },
      sessions: Array.isArray((data as any).sessions) ? (data as any).sessions : [],
    };
  } catch (err: any) {
    return {
      ok: false,
      message: err?.message || 'Failed to load active sessions.',
      windowSeconds,
      summary: emptySummary,
      sessions: [],
    };
  }
}

// ============================================================================
// 9. TWO-WAY ADMIN SUPPORT TICKETS & AUTOMATED EMAIL CONFIRMATION ALERTS
// ============================================================================
export type AdminEventType =
  | 'new_registration'
  | 'team_addon_payment'
  | 'registration_closed'
  | 'registration_reopened'
  | 'payment_issue'
  | 'mentor_request'
  | 'project_submitted'
  | 'critical_error'
  | 'user_logged_in'
  | 'reg_step_completed'
  | 'user_left'
  | 'attendance_marked'
  | 'duplicate_scan'
  | 'pass_lookup';

async function getOptionalAccessToken(): Promise<string | undefined> {
  if (!isSupabaseConfigured || !supabase) return undefined;
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token || undefined;
  } catch {
    return undefined;
  }
}

async function extractEdgeErrorMessage(error: any, fallback: string): Promise<string> {
  try {
    if (error?.context && typeof error.context.json === 'function') {
      const parsed = await error.context.json();
      if (parsed?.message) return String(parsed.message);
    }
  } catch {}
  return error?.message ? String(error.message) : fallback;
}

export async function resendRegistrationConfirmationEmail(
  teamId: string
): Promise<{ ok: boolean; sentTo?: string; message: string }> {
  const cleanId = teamId.trim().toUpperCase();
  if (!cleanId) return { ok: false, message: 'Pass ID is required.' };
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  try {
    const token = await getOptionalAccessToken();
    if (!token) {
      return { ok: false, message: 'Please sign in as an authorized Admin/Coordinator first.' };
    }
    const { data, error } = await supabase.functions.invoke('admin-comms', {
      body: {
        action: 'resend_registration_email',
        teamId: cleanId,
      },
      headers: { Authorization: `Bearer ${token}` },
    });
    if (error) {
      return {
        ok: false,
        message: await extractEdgeErrorMessage(error, 'Could not resend confirmation email.'),
      };
    }
    return {
      ok: Boolean(data?.ok),
      sentTo: data?.sentTo ? String(data.sentTo) : undefined,
      message: String(data?.message || (data?.ok ? `Confirmation email resent for ${cleanId}.` : 'Failed to resend email.')),
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error resending confirmation email.' };
  }
}

export async function submitSupportTicket(payload: {
  name: string;
  email: string;
  phone?: string;
  teamId?: string;
  category: SupportTicketCategory;
  urgency: SupportTicketUrgency;
  subject: string;
  message: string;
  pageContext?: string;
}): Promise<{ ok: boolean; ticketCode?: string; adminEmailSent?: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Messaging service is not configured right now.' };
  }
  try {
    const token = await getOptionalAccessToken();
    const { data, error } = await supabase.functions.invoke('admin-comms', {
      body: {
        action: 'submit_ticket',
        ...payload,
      },
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (error) {
      return {
        ok: false,
        message: await extractEdgeErrorMessage(error, 'Could not send message. Please try again.'),
      };
    }
    return {
      ok: Boolean(data?.ok),
      ticketCode: data?.ticketCode ? String(data.ticketCode) : undefined,
      adminEmailSent: Boolean(data?.adminEmailSent),
      message: String(data?.message || (data?.ok ? 'Message sent to Admin.' : 'Could not send message.')),
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error while contacting Admin.' };
  }
}

export async function fetchMySupportTickets(): Promise<{
  ok: boolean;
  tickets: SupportTicket[];
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, tickets: [], message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('get_my_support_tickets');
    if (error) {
      return { ok: false, tickets: [], message: error.message || 'Could not load your messages.' };
    }
    return {
      ok: Boolean((data as any)?.ok),
      tickets: Array.isArray((data as any)?.tickets) ? ((data as any).tickets as SupportTicket[]) : [],
    };
  } catch (err: any) {
    return { ok: false, tickets: [], message: err?.message || 'Could not load your messages.' };
  }
}

export async function listSupportTickets(
  status: 'all' | SupportTicketStatus = 'all',
  limit = 200
): Promise<{
  ok: boolean;
  openCount: number;
  tickets: SupportTicket[];
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, openCount: 0, tickets: [], message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('list_support_tickets', {
      p_status: status,
      p_limit: limit,
    });
    if (error) {
      const lower = String(error.message || '').toLowerCase();
      const missingMigration =
        error.code === 'PGRST202' ||
        error.code === '42883' ||
        lower.includes('could not find the function');
      return {
        ok: false,
        openCount: 0,
        tickets: [],
        message: missingMigration
          ? 'Run supabase/migrations/018_admin_support_and_alerts.sql in Supabase SQL Editor and deploy the admin-comms Edge Function to activate the Support Inbox.'
          : error.message || 'Could not load support inbox.',
      };
    }
    return {
      ok: Boolean((data as any)?.ok),
      openCount: Number((data as any)?.openCount || 0),
      tickets: Array.isArray((data as any)?.tickets) ? ((data as any).tickets as SupportTicket[]) : [],
    };
  } catch (err: any) {
    return { ok: false, openCount: 0, tickets: [], message: err?.message || 'Could not load support inbox.' };
  }
}

export async function getSupportTicketBadge(): Promise<{
  ok: boolean;
  openCount: number;
  urgentCount: number;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, openCount: 0, urgentCount: 0 };
  }
  try {
    const { data, error } = await supabase.rpc('get_support_ticket_badge');
    if (error || !data) return { ok: false, openCount: 0, urgentCount: 0 };
    return {
      ok: Boolean((data as any).ok),
      openCount: Number((data as any).openCount || 0),
      urgentCount: Number((data as any).urgentCount || 0),
    };
  } catch {
    return { ok: false, openCount: 0, urgentCount: 0 };
  }
}

export async function replyToSupportTicket(params: {
  ticketId: string;
  reply: string;
  status: 'in_progress' | 'answered' | 'resolved' | 'closed';
}): Promise<{ ok: boolean; emailSent?: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  try {
    const token = await getOptionalAccessToken();
    if (!token) {
      return { ok: false, message: 'Sign in with Google as Admin/Coordinator to reply.' };
    }
    const { data, error } = await supabase.functions.invoke('admin-comms', {
      body: {
        action: 'reply_ticket',
        ticketId: params.ticketId,
        reply: params.reply,
        status: params.status,
      },
      headers: { Authorization: `Bearer ${token}` },
    });
    if (error) {
      return {
        ok: false,
        message: await extractEdgeErrorMessage(error, 'Failed to send reply.'),
      };
    }
    return {
      ok: Boolean(data?.ok),
      emailSent: Boolean(data?.emailSent),
      message: String(data?.message || (data?.ok ? 'Reply sent.' : 'Failed to send reply.')),
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error sending reply.' };
  }
}

export async function notifyAdminEvent(params: {
  eventType: AdminEventType;
  title: string;
  summary: string;
  replyTo?: string;
}): Promise<boolean> {
  if (!isSupabaseConfigured || !supabase) return false;
  try {
    const token = await getOptionalAccessToken();
    const { data, error } = await supabase.functions.invoke('admin-comms', {
      body: {
        action: 'notify_admin_event',
        eventType: params.eventType,
        title: params.title,
        summary: params.summary,
        replyTo: params.replyTo,
      },
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    return !error && Boolean(data?.ok);
  } catch {
    return false;
  }
}

export function notifyAdminEventOnce(
  dedupeKey: string,
  params: {
    eventType: AdminEventType;
    title: string;
    summary: string;
    replyTo?: string;
  }
): void {
  try {
    const key = `synora_tg_once:${dedupeKey}`;
    if (sessionStorage.getItem(key) === '1') return;
    sessionStorage.setItem(key, '1');
  } catch {}
  void notifyAdminEvent(params);
}

let cachedExitBearerToken = '';
export function setCachedAuthBearerToken(token?: string | null): void {
  cachedExitBearerToken = token ? String(token).trim() : '';
}

export function sendAdminExitBeacon(params: {
  title: string;
  summary: string;
  replyTo?: string;
}): void {
  // Avoid firing unauthenticated 401 requests (notify_admin_event requires a valid JWT)
  if (!cachedExitBearerToken) return;
  const baseUrl = String(import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  if (!baseUrl) return;
  try {
    const url = `${baseUrl}/functions/v1/admin-comms`;
    const payload = JSON.stringify({
      action: 'notify_admin_event',
      eventType: 'user_left',
      title: params.title,
      summary: params.summary,
      replyTo: params.replyTo,
    });
    if (typeof fetch === 'function') {
      void fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cachedExitBearerToken}`,
        },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {}
}

// ============================================================================
// 9. EVENT & WEBSITE FEEDBACK GATE FOR CERTIFICATES (MIGRATION 021)
// ============================================================================
export async function fetchMyFeedbackStatus(): Promise<{
  ok: boolean;
  required: boolean;
  submitted: boolean;
  checkedIn: boolean;
  teamId?: string;
  feedback: TeamFeedbackRecord | null;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, required: false, submitted: false, checkedIn: false, feedback: null };
  }
  try {
    const { data, error } = await supabase.rpc('get_my_feedback_status');
    if (error || !data || typeof data !== 'object') {
      // Migration 021 not yet applied — keep portal non-blocking
      return { ok: false, required: false, submitted: false, checkedIn: false, feedback: null };
    }
    const d = data as Record<string, any>;
    return {
      ok: Boolean(d.ok),
      required: d.required !== false,
      submitted: Boolean(d.submitted),
      checkedIn: Boolean(d.checkedIn),
      teamId: d.teamId ? String(d.teamId) : undefined,
      feedback: d.feedback ? (d.feedback as TeamFeedbackRecord) : null,
    };
  } catch {
    return { ok: false, required: false, submitted: false, checkedIn: false, feedback: null };
  }
}

export async function submitTeamFeedback(
  payload: TeamFeedbackPayload
): Promise<{ ok: boolean; alreadySubmitted?: boolean; feedback?: TeamFeedbackRecord; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('submit_team_feedback', {
      p_event_overall: payload.eventOverallRating,
      p_content_quality: payload.contentQualityRating,
      p_hands_on: payload.handsOnRating,
      p_mentorship: payload.mentorshipRating,
      p_organization: payload.organizationRating,
      p_website_overall: payload.websiteOverallRating,
      p_registration_ease: payload.registrationEaseRating,
      p_digital_pass: payload.digitalPassRating,
      p_portal_speed: payload.portalSpeedRating,
      p_nps_score: payload.npsScore,
      p_would_recommend: payload.wouldRecommend,
      p_favorite_part: payload.favoritePart.trim(),
      p_website_issues: payload.websiteIssues?.trim() || null,
      p_event_suggestions: payload.eventSuggestions?.trim() || null,
      p_future_topics: payload.futureTopics.slice(0, 6),
      p_testimonial_consent: Boolean(payload.testimonialConsent),
    });
    if (error) {
      return { ok: false, message: error.message || 'Could not submit feedback.' };
    }
    const d = (data || {}) as Record<string, any>;
    if (!d.ok) {
      return { ok: false, message: String(d.message || 'Feedback validation failed.') };
    }
    feedbackIdsCache.clear();
    feedbackAnalyticsCache.clear();
    return {
      ok: true,
      alreadySubmitted: Boolean(d.alreadySubmitted),
      feedback: d.feedback ? (d.feedback as TeamFeedbackRecord) : undefined,
      message: String(d.message || 'Feedback submitted — certificates unlocked!'),
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error while submitting feedback.' };
  }
}

export async function fetchFeedbackSubmittedTeamIds(
  forceRefresh = false
): Promise<Set<string>> {
  if (!isSupabaseConfigured || !supabase) return new Set();
  return feedbackIdsCache.run(async () => {
    try {
      const { data, error } = await supabase!.rpc('get_feedback_submitted_team_ids');
      if (error || !data || !(data as any).ok || !Array.isArray((data as any).teamIds)) {
        return new Set();
      }
      return new Set(
        ((data as any).teamIds as string[]).map((id) => String(id || '').trim().toUpperCase())
      );
    } catch {
      return new Set();
    }
  }, forceRefresh);
}

export async function fetchFeedbackAnalytics(
  forceRefresh = false
): Promise<FeedbackAnalyticsSnapshot> {
  const emptySummary = {
    totalResponses: 0,
    checkedInTeams: 0,
    responseRatePct: 0,
    npsScore: 0,
    promoters: 0,
    detractors: 0,
    recommendPct: 0,
    avgEventOverall: 0,
    avgContentQuality: 0,
    avgHandsOn: 0,
    avgMentorship: 0,
    avgOrganization: 0,
    avgWebsiteOverall: 0,
    avgRegistrationEase: 0,
    avgDigitalPass: 0,
    avgPortalSpeed: 0,
  };
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, summary: emptySummary, topTopics: [], items: [], message: 'Supabase is not configured.' };
  }
  return feedbackAnalyticsCache.run(async () => {
    try {
      const { data, error } = await supabase!.rpc('list_event_feedback_analytics');
      if (error) {
        return { ok: false, summary: emptySummary, topTopics: [], items: [], message: error.message };
      }
      const d = (data || {}) as Record<string, any>;
      if (!d.ok) {
        return {
          ok: false,
          summary: emptySummary,
          topTopics: [],
          items: [],
          message: String(d.message || 'Could not load feedback analytics.'),
        };
      }
      return {
        ok: true,
        summary: { ...emptySummary, ...(d.summary || {}) },
        topTopics: Array.isArray(d.topTopics) ? d.topTopics : [],
        items: Array.isArray(d.items) ? d.items : [],
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: emptySummary,
        topTopics: [],
        items: [],
        message: err?.message || 'Could not load feedback analytics.',
      };
    }
  }, forceRefresh);
}

export interface SystemUsageStats {
  ok: boolean;
  dbBytes: number;
  dbLimitBytes: number;
  storageBytes: number;
  storageLimitBytes: number;
  storageFiles: number;
  receiptsBytes: number;
  submissionsBytes: number;
  emailLogsTotal: number;
  emailLogsToday: number;
  checkedAt?: string;
  message?: string;
}

const systemUsageCache = createTtlCache<SystemUsageStats>(30_000);

export async function fetchSystemUsageStats(
  forceRefresh = false
): Promise<SystemUsageStats> {
  const empty: SystemUsageStats = {
    ok: false,
    dbBytes: 0,
    dbLimitBytes: 524_288_000,
    storageBytes: 0,
    storageLimitBytes: 1_073_741_824,
    storageFiles: 0,
    receiptsBytes: 0,
    submissionsBytes: 0,
    emailLogsTotal: 0,
    emailLogsToday: 0,
  };
  if (!isSupabaseConfigured || !supabase) {
    return { ...empty, message: 'Supabase is not configured.' };
  }
  return systemUsageCache.run(async () => {
    try {
      const { data, error } = await supabase!.rpc('get_system_usage_stats');
      if (error || !data || typeof data !== 'object') {
        return { ...empty, message: error?.message || 'Could not read usage stats.' };
      }
      const d = data as Record<string, any>;
      if (!d.ok) {
        return { ...empty, message: String(d.message || 'Staff access required.') };
      }
      return {
        ok: true,
        dbBytes: Number(d.dbBytes || 0),
        dbLimitBytes: Number(d.dbLimitBytes || 524_288_000),
        storageBytes: Number(d.storageBytes || 0),
        storageLimitBytes: Number(d.storageLimitBytes || 1_073_741_824),
        storageFiles: Number(d.storageFiles || 0),
        receiptsBytes: Number(d.receiptsBytes || 0),
        submissionsBytes: Number(d.submissionsBytes || 0),
        emailLogsTotal: Number(d.emailLogsTotal || 0),
        emailLogsToday: Number(d.emailLogsToday || 0),
        checkedAt: d.checkedAt ? String(d.checkedAt) : undefined,
      };
    } catch (err: any) {
      return { ...empty, message: err?.message || 'Usage stats unavailable.' };
    }
  }, forceRefresh);
}

export interface SyncQueueFailureItem {
  teamId: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastErrorClass?: string | null;
  lastError?: string | null;
  nextRetryAt?: string | null;
  updatedAt?: string | null;
}

export interface RegistrationSyncQueueStats {
  ok: boolean;
  pending: number;
  processing: number;
  succeeded: number;
  failedRetryable: number;
  deadLetter: number;
  total: number;
  oldestPendingAgeSec: number;
  recentFailures: SyncQueueFailureItem[];
  message?: string;
}

const syncQueueStatsCache = createTtlCache<RegistrationSyncQueueStats>(20_000);

export async function fetchRegistrationSyncQueueStats(
  forceRefresh = false
): Promise<RegistrationSyncQueueStats> {
  const empty: RegistrationSyncQueueStats = {
    ok: false,
    pending: 0,
    processing: 0,
    succeeded: 0,
    failedRetryable: 0,
    deadLetter: 0,
    total: 0,
    oldestPendingAgeSec: 0,
    recentFailures: [],
  };
  if (!isSupabaseConfigured || !supabase) return empty;
  return syncQueueStatsCache.run(async () => {
    try {
      const { data, error } = await supabase!.rpc('get_registration_sync_queue_stats');
      if (error || !data || typeof data !== 'object') {
        return { ...empty, message: error?.message || 'Sync queue RPC not installed yet.' };
      }
      const d = data as Record<string, any>;
      if (!d.ok) return { ...empty, message: String(d.code || 'FORBIDDEN') };
      return {
        ok: true,
        pending: Number(d.pending || 0),
        processing: Number(d.processing || 0),
        succeeded: Number(d.succeeded || 0),
        failedRetryable: Number(d.failedRetryable || 0),
        deadLetter: Number(d.deadLetter || 0),
        total: Number(d.total || 0),
        oldestPendingAgeSec: Number(d.oldestPendingAgeSec || 0),
        recentFailures: Array.isArray(d.recentFailures) ? d.recentFailures : [],
      };
    } catch (err: any) {
      return { ...empty, message: err?.message || 'Sync queue stats unavailable.' };
    }
  }, forceRefresh);
}

export async function requeueFailedSyncJobs(
  teamIds?: string[]
): Promise<{ ok: boolean; requeued: number; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, requeued: 0, message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('requeue_failed_sync_jobs', {
      p_team_ids: teamIds && teamIds.length > 0 ? teamIds : null,
    });
    syncQueueStatsCache.clear();
    if (error || !data || typeof data !== 'object') {
      return { ok: false, requeued: 0, message: error?.message || 'Could not requeue failed sync jobs.' };
    }
    const d = data as Record<string, any>;
    return {
      ok: Boolean(d.ok),
      requeued: Number(d.requeued || 0),
      message: d.message ? String(d.message) : undefined,
    };
  } catch (err: any) {
    return { ok: false, requeued: 0, message: err?.message || 'Requeue failed.' };
  }
}

export interface QueueCountSummary {
  pending: number;
  processing: number;
  succeeded: number;
  failedRetryable: number;
  deadLetter: number;
}

export interface SystemHealthSnapshot {
  ok: boolean;
  checkedAt?: string;
  totalTeams: number;
  totalDelegates: number;
  syncQueue: QueueCountSummary;
  backgroundJobs: QueueCountSummary;
  emailLast24h: { sent: number; failed: number };
  message?: string;
}

const emptyCounts = (): QueueCountSummary => ({
  pending: 0,
  processing: 0,
  succeeded: 0,
  failedRetryable: 0,
  deadLetter: 0,
});

const systemHealthCache = createTtlCache<SystemHealthSnapshot>(20_000, 0);

export async function fetchSystemHealthSnapshot(
  forceRefresh = false
): Promise<SystemHealthSnapshot> {
  const empty: SystemHealthSnapshot = {
    ok: false,
    totalTeams: 0,
    totalDelegates: 0,
    syncQueue: emptyCounts(),
    backgroundJobs: emptyCounts(),
    emailLast24h: { sent: 0, failed: 0 },
  };
  if (!isSupabaseConfigured || !supabase) return empty;
  return systemHealthCache.run(async () => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const { data, error } = await supabase!.rpc('get_system_health_snapshot');
      trafficController.recordSample({
        op: 'rpc_health_snapshot',
        priority: 2,
        durationMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
        ok: !error,
      });
      if (error || !data || typeof data !== 'object') {
        return { ...empty, message: error?.message || 'Health RPC unavailable (apply Migration 031).' };
      }
      const d = data as Record<string, any>;
      if (!d.ok) return { ...empty, message: String(d.code || 'FORBIDDEN') };
      const mapC = (o: any): QueueCountSummary => ({
        pending: Number(o?.pending || 0),
        processing: Number(o?.processing || 0),
        succeeded: Number(o?.succeeded || 0),
        failedRetryable: Number(o?.failedRetryable || 0),
        deadLetter: Number(o?.deadLetter || 0),
      });
      return {
        ok: true,
        checkedAt: d.checkedAt ? String(d.checkedAt) : undefined,
        totalTeams: Number(d.totalTeams || 0),
        totalDelegates: Number(d.totalDelegates || 0),
        syncQueue: mapC(d.syncQueue),
        backgroundJobs: mapC(d.backgroundJobs),
        emailLast24h: {
          sent: Number(d.emailLast24h?.sent || 0),
          failed: Number(d.emailLast24h?.failed || 0),
        },
      };
    } catch (err: any) {
      return { ...empty, message: err?.message || 'Health snapshot failed.' };
    }
  }, forceRefresh);
}

export async function requeueFailedBackgroundJobs(
  jobIds?: string[]
): Promise<{ ok: boolean; requeued: number; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, requeued: 0, message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('requeue_failed_background_jobs', {
      p_job_ids: jobIds && jobIds.length > 0 ? jobIds : null,
    });
    systemHealthCache.clear();
    if (error || !data || typeof data !== 'object') {
      return { ok: false, requeued: 0, message: error?.message || 'Could not requeue background jobs.' };
    }
    const d = data as Record<string, any>;
    return { ok: Boolean(d.ok), requeued: Number(d.requeued || 0), message: d.message ? String(d.message) : undefined };
  } catch (err: any) {
    return { ok: false, requeued: 0, message: err?.message || 'Requeue failed.' };
  }
}

export async function signInForOnboardingWithGoogleOAuth(options?: {
  signal?: AbortSignal;
  onClaimProgress?: (state: {
    phase: 'waiting_retry' | 'bootstrapping';
    attempt: number;
    maxAttempts: number;
    retryInSec: number;
    message: string;
    isRateLimited: boolean;
  }) => void;
}): Promise<{
  ok: boolean;
  cancelled?: boolean;
  code?: string;
  status?: number;
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Supabase is not configured.' };
  }
  try {
    sessionStorage.setItem('synora_oauth_return_view', 'onboard');
  } catch {}
  if (activeAuthProvider === 'firebase') {
    const { signInWithFirebaseGoogle } = await import('./firebaseAuth');
    const res = await signInWithFirebaseGoogle(options);
    return {
      ok: res.ok,
      cancelled: res.cancelled,
      code: res.code,
      status: res.status,
      message: res.message,
    };
  }
  const native = isNativeAndroidApp();
  const redirectTo = native
    ? getOAuthRedirectUrl('team')
    : `${window.location.origin}${window.location.pathname}?onboard=1`;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      queryParams: { prompt: 'select_account' },
      skipBrowserRedirect: native,
    },
  });
  if (error) {
    const errAny = error as { status?: number; code?: string; message?: string };
    return {
      ok: false,
      code: errAny.code,
      status: errAny.status,
      message: error.message,
    };
  }
  await launchNativeOAuthIfNeeded(data?.url);
  return { ok: true };
}

export async function confirmMyAuthOnboarding(): Promise<{
  ok: boolean;
  code?: string;
  status?: AuthOnboardingStatus;
  provider?: string;
  email?: string;
  teamId?: string;
  teamName?: string;
  team?: {
    teamId: string;
    teamName: string;
    track: string;
    checkedIn: boolean;
    onboardedAt: string | null;
  };
  message: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('confirm_my_auth_onboarding');
    if (error || !data || typeof data !== 'object') {
      return {
        ok: false,
        code: error?.code || 'RPC_ERROR',
        message: error?.message || 'Could not verify pre-event login status.',
      };
    }
    const d = data as Record<string, any>;
    const identity = d.identity as Record<string, any> | undefined;
    const team = d.team as Record<string, any> | undefined;
    return {
      ok: Boolean(d.ok),
      code: d.code ? String(d.code) : undefined,
      status: d.status ? (String(d.status) as AuthOnboardingStatus) : undefined,
      provider: d.provider ? String(d.provider) : undefined,
      email: identity?.email ? String(identity.email) : d.email ? String(d.email) : undefined,
      teamId: d.teamId ? String(d.teamId) : undefined,
      teamName: d.teamName ? String(d.teamName) : undefined,
      team: team
        ? {
            teamId: String(team.teamId || ''),
            teamName: String(team.teamName || ''),
            track: String(team.track || ''),
            checkedIn: Boolean(team.checkedIn),
            onboardedAt: team.onboardedAt ? String(team.onboardedAt) : null,
          }
        : undefined,
      message: String(d.message || ''),
    };
  } catch (err: any) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: err?.message || 'Network error while verifying pre-event login.',
    };
  }
}

export async function fetchAuthOnboardingReadiness(
  status: 'all' | AuthOnboardingStatus = 'all',
  search = '',
  limit = 250,
  offset = 0
): Promise<AuthOnboardingReadinessSnapshot> {
  const empty: AuthOnboardingReadinessSnapshot = {
    ok: false,
    summary: {
      totalTeams: 0,
      completedCount: 0,
      pendingCount: 0,
      failedCount: 0,
      firebaseCompletedCount: 0,
      checkedInCount: 0,
      completionRatePct: 0,
    },
    problemStatements: { activeCount: 0, activeSlots: 0 },
    totalFiltered: 0,
    teams: [],
  };
  if (!isSupabaseConfigured || !supabase) {
    return { ...empty, message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('get_auth_onboarding_readiness', {
      p_status: status,
      p_search: search,
      p_limit: limit,
      p_offset: offset,
    });
    if (error) {
      const msg = error.message || '';
      const missing = error.code === 'PGRST202' || /could not find the function/i.test(msg);
      return {
        ...empty,
        missingMigration: missing,
        message: missing ? 'Migration 041 is not applied yet.' : msg,
      };
    }
    if (!data || typeof data !== 'object') {
      return { ...empty, message: 'Invalid response from readiness RPC.' };
    }
    const d = data as Record<string, any>;
    if (!d.ok) {
      return { ...empty, code: d.code ? String(d.code) : undefined, message: String(d.message || 'Access denied.') };
    }
    const s = (d.summary || {}) as Record<string, any>;
    const ps = (d.problemStatements || {}) as Record<string, any>;
    return {
      ok: true,
      checkedAt: d.checkedAt ? String(d.checkedAt) : undefined,
      summary: {
        totalTeams: Number(s.totalTeams || 0),
        completedCount: Number(s.completedCount || 0),
        pendingCount: Number(s.pendingCount || 0),
        failedCount: Number(s.failedCount || 0),
        firebaseCompletedCount: Number(s.firebaseCompletedCount || 0),
        checkedInCount: Number(s.checkedInCount || 0),
        completionRatePct: Number(s.completionRatePct || 0),
      },
      problemStatements: {
        activeCount: Number(ps.activeCount || 0),
        activeSlots: Number(ps.activeSlots || 0),
      },
      totalFiltered: Number(d.totalFiltered || 0),
      teams: Array.isArray(d.teams) ? d.teams : [],
    };
  } catch (err: any) {
    return { ...empty, message: err?.message || 'Failed to load auth readiness status.' };
  }
}

export interface SecurityAlertEntry {
  id: string;
  severity: 'info' | 'warning' | 'high' | 'critical';
  category: string;
  actor_email: string | null;
  actor_role: string | null;
  target_type: string | null;
  target_id: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  acknowledged: boolean;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  created_at: string;
}

export async function setSecurityLockdown(
  enabled: boolean,
  reason: string,
  confirmPhrase: string
): Promise<{ ok: boolean; securityLockdown?: boolean; missingMigration?: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('set_security_lockdown', {
    p_enabled: enabled,
    p_reason: reason.trim().slice(0, 240) || null,
    p_confirm_phrase: confirmPhrase.trim(),
  });
  if (error) {
    const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '');
    return { ok: false, missingMigration: missing, message: missing ? 'Migration 044 is not applied yet.' : error.message };
  }
  return {
    ok: Boolean(data?.ok),
    securityLockdown: typeof data?.securityLockdown === 'boolean' ? data.securityLockdown : undefined,
    message: String(data?.message || (data?.ok ? 'Lockdown state updated.' : 'Action denied.')),
  };
}

export async function fetchSecurityAlerts(
  onlyUnacked = false,
  limit = 50
): Promise<{ ok: boolean; missingMigration?: boolean; alerts: SecurityAlertEntry[]; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, alerts: [], message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('list_security_alerts', {
    p_only_unacked: onlyUnacked,
    p_limit: limit,
  });
  if (error) {
    const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '');
    return { ok: false, missingMigration: missing, alerts: [], message: missing ? 'Migration 044 is not applied yet.' : error.message };
  }
  const d = (data || {}) as { ok?: boolean; alerts?: SecurityAlertEntry[]; message?: string };
  return {
    ok: Boolean(d.ok),
    alerts: Array.isArray(d.alerts) ? d.alerts : [],
    message: d.message,
  };
}

export async function acknowledgeSecurityAlert(alertId: string): Promise<{ ok: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('acknowledge_security_alert', { p_alert_id: alertId });
  if (error) return { ok: false, message: error.message };
  return { ok: Boolean(data?.ok), message: String(data?.message || '') };
}

export interface SecurityPostureSnapshot {
  ok: boolean;
  missingMigration?: boolean;
  checkedAt?: string;
  tablesMissingRls: number;
  tablesMissingRlsList: string[];
  permissiveAllPolicies: number;
  definerWithoutSearchPath: number;
  teamsInsertPolicyCount: number;
  anonWriteGrants: number;
  auditLogsImmutable: boolean;
  securityAlertsImmutable: boolean;
  lockdownActive: boolean;
  registrationOpen: boolean;
  adminCount: number;
  unackedCriticalAlerts: number;
  unackedHighAlerts: number;
  alertsLast24h: number;
  message?: string;
}

export async function fetchSecurityPosture(): Promise<SecurityPostureSnapshot> {
  const empty: SecurityPostureSnapshot = {
    ok: false,
    tablesMissingRls: 0,
    tablesMissingRlsList: [],
    permissiveAllPolicies: 0,
    definerWithoutSearchPath: 0,
    teamsInsertPolicyCount: 0,
    anonWriteGrants: 0,
    auditLogsImmutable: false,
    securityAlertsImmutable: false,
    lockdownActive: false,
    registrationOpen: false,
    adminCount: 0,
    unackedCriticalAlerts: 0,
    unackedHighAlerts: 0,
    alertsLast24h: 0,
  };
  if (!isSupabaseConfigured || !supabase) {
    return { ...empty, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('get_security_posture');
  if (error) {
    const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '');
    return {
      ...empty,
      missingMigration: missing,
      message: missing ? 'Apply Migration 046 for live DB posture scan.' : error.message,
    };
  }
  const d = (data || {}) as Partial<SecurityPostureSnapshot> & { ok?: boolean };
  if (!d.ok) {
    return { ...empty, message: String(d.message || 'Admin permission required.') };
  }
  return {
    ok: true,
    checkedAt: d.checkedAt,
    tablesMissingRls: Number(d.tablesMissingRls || 0),
    tablesMissingRlsList: Array.isArray(d.tablesMissingRlsList) ? d.tablesMissingRlsList : [],
    permissiveAllPolicies: Number(d.permissiveAllPolicies || 0),
    definerWithoutSearchPath: Number(d.definerWithoutSearchPath || 0),
    teamsInsertPolicyCount: Number(d.teamsInsertPolicyCount || 0),
    anonWriteGrants: Number(d.anonWriteGrants || 0),
    auditLogsImmutable: Boolean(d.auditLogsImmutable),
    securityAlertsImmutable: Boolean(d.securityAlertsImmutable),
    lockdownActive: Boolean(d.lockdownActive),
    registrationOpen: Boolean(d.registrationOpen),
    adminCount: Number(d.adminCount || 0),
    unackedCriticalAlerts: Number(d.unackedCriticalAlerts || 0),
    unackedHighAlerts: Number(d.unackedHighAlerts || 0),
    alertsLast24h: Number(d.alertsLast24h || 0),
  };
}

export interface BlockedEmailEntry {
  email: string;
  reason: string;
  attempt_count: number;
  blocked_by: string;
  blocked_at: string;
  expires_at: string | null;
  active: boolean;
}

export async function reportUnauthorizedOrganizerAttempt(
  source: 'organizer_google' | 'otp_exchange' | 'organizer_refresh' = 'organizer_google'
): Promise<{ ok: boolean; blocked: boolean; attemptCount?: number; remainingBeforeBlock?: number; blockedUntil?: string | null }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, blocked: false };
  }
  const { data, error } = await supabase.rpc('report_unauthorized_organizer_attempt', {
    p_source: source,
  });
  if (error || !data || typeof data !== 'object') {
    return { ok: false, blocked: false };
  }
  const d = data as {
    ok?: boolean;
    blocked?: boolean;
    attemptCount?: number;
    remainingBeforeBlock?: number;
    blockedUntil?: string | null;
  };
  return {
    ok: Boolean(d.ok),
    blocked: Boolean(d.blocked),
    attemptCount: typeof d.attemptCount === 'number' ? d.attemptCount : undefined,
    remainingBeforeBlock: typeof d.remainingBeforeBlock === 'number' ? d.remainingBeforeBlock : undefined,
    blockedUntil: d.blockedUntil ?? null,
  };
}

export async function fetchBlockedEmails(): Promise<{
  ok: boolean;
  missingMigration?: boolean;
  entries: BlockedEmailEntry[];
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, entries: [], message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('list_blocked_emails');
  if (error) {
    const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '');
    return {
      ok: false,
      missingMigration: missing,
      entries: [],
      message: missing ? 'Apply Migration 047 to enable email spam blocking.' : error.message,
    };
  }
  const d = (data || {}) as { ok?: boolean; entries?: BlockedEmailEntry[]; message?: string };
  return {
    ok: Boolean(d.ok),
    entries: Array.isArray(d.entries) ? d.entries : [],
    message: d.message,
  };
}

export async function adminBlockEmail(
  email: string,
  reason: string,
  hours = 24
): Promise<{ ok: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('admin_block_email', {
    p_email: email.trim().toLowerCase(),
    p_reason: reason.trim().slice(0, 240) || null,
    p_hours: hours,
  });
  if (error) return { ok: false, message: error.message };
  return { ok: Boolean(data?.ok), message: String(data?.message || '') };
}

export async function adminUnblockEmail(email: string): Promise<{ ok: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('admin_unblock_email', {
    p_email: email.trim().toLowerCase(),
  });
  if (error) return { ok: false, message: error.message };
  return { ok: Boolean(data?.ok), message: String(data?.message || '') };
}
