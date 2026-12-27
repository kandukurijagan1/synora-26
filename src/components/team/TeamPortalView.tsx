import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  Download,
  Lock,
  LogOut,
  Users,
  FileText,
  Upload,
  GitBranch,
  Globe,
  Save,
  RefreshCw,
} from 'lucide-react';
import { ProblemStatementItem, TeamFeedbackRecord, TeamTicket } from '../../types';
import { emitLiveStage } from '../../utils/liveStage';
import { trafficController } from '../../utils/trafficController';
import {
  fetchMyLeaderTeamFromSupabase,
  fetchMyLeaderTeamStatusFromSupabase,
  invalidateMyRegisteredTeamCache,
  lockProblemStatement,
} from '../../services/supabaseApi';
import {
  DEFAULT_PROBLEM_STATEMENTS,
  fetchEventConfig,
  fetchMyFeedbackStatus,
  fetchProblemStatements,
  fetchProblemStatementUsage,
  formatProblemStatementLabel,
  isSubmissionWindowClosed,
  notifyAdminEvent,
  saveTeamSubmission,
  signInTeamLeaderWithGoogleOAuth,
  signOutSupabaseAuth,
} from '../../services/platformService';
import { supabase, isSupabaseConfigured } from '../../services/supabaseClient';
import { uploadFileToStorage } from '../../services/storageService';
import { buildTeamCertificatesZip } from '../../utils/certificateGenerator';
import { LiveAnnouncementBanner } from '../home/LiveAnnouncementBanner';
import { openContactAdminModal } from '../common/ContactAdminModal';
import { TeamFeedbackCard } from './TeamFeedbackCard';

interface TeamPortalViewProps {
  onBackHome: () => void;
}

const TEAM_PORTAL_SESSION_KEY = 'synora_team_portal_session_v1';

function saveTeamSession(ticket: TeamTicket | null): void {
  try {
    if (!ticket) {
      localStorage.removeItem(TEAM_PORTAL_SESSION_KEY);
    } else {
      // SEC-011: Never store plaintext teamPassword inside localStorage
      const { teamPassword: _redacted, ...safeTicket } = ticket;
      localStorage.setItem(
        TEAM_PORTAL_SESSION_KEY,
        JSON.stringify({ ticket: safeTicket, savedAt: Date.now() })
      );
    }
  } catch {}
}

export const TeamPortalView: React.FC<TeamPortalViewProps> = ({ onBackHome }) => {
  const [googleEmailSignedIn, setGoogleEmailSignedIn] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<TeamTicket | null>(null);
  const deckFileRef = useRef<HTMLInputElement>(null);

  // Dynamic Problem Statements & Quotas
  const [psOptions, setPsOptions] = useState<ProblemStatementItem[]>(DEFAULT_PROBLEM_STATEMENTS);
  const [psUsage, setPsUsage] = useState<Record<string, number>>({});
  const [selectedPS, setSelectedPS] = useState('');
  const [locking, setLocking] = useState(false);
  const [psMessage, setPsMessage] = useState<string | null>(null);

  // Project Submission Hub
  const [repoUrl, setRepoUrl] = useState('');
  const [demoUrl, setDemoUrl] = useState('');
  const [deckUrl, setDeckUrl] = useState('');
  const [techStack, setTechStack] = useState('');
  const [summary, setSummary] = useState('');
  const [submittingProject, setSubmittingProject] = useState(false);
  const [uploadingDeck, setUploadingDeck] = useState(false);
  const [submissionMsg, setSubmissionMsg] = useState<string | null>(null);

  // Event template URL, submission deadline & admin-controlled visibility toggles
  const [templateUrl, setTemplateUrl] = useState('./certificate-template.png');
  const [submissionDeadline, setSubmissionDeadline] = useState('');
  const [projectSubmissionEnabled, setProjectSubmissionEnabled] = useState(false);
  const [teamPortalEnabled, setTeamPortalEnabled] = useState(false);
  const [portalConfigLoaded, setPortalConfigLoaded] = useState(false);

  // Event & Website feedback gate for certificate download
  const [feedbackRequired, setFeedbackRequired] = useState(false);
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);
  const [feedbackRecord, setFeedbackRecord] = useState<TeamFeedbackRecord | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackJustSubmittedMsg, setFeedbackJustSubmittedMsg] = useState<string | null>(null);

  const feedbackHydratedForRef = useRef<string>('');
  const restoreInFlightRef = useRef(false);
  // Monotonic auth generation & active identity refs (immutable user.id + email + teamId)
  // prevent stale async responses from overwriting state after logout or rapid account switch.
  const authGenRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);
  const activeLeaderEmailRef = useRef<string | null>(null);
  const activeTeamIdRef = useRef<string | null>(null);

  const clearPortalIdentityState = (errorMessage: string | null = null) => {
    authGenRef.current++;
    activeUserIdRef.current = null;
    activeLeaderEmailRef.current = null;
    activeTeamIdRef.current = null;
    feedbackHydratedForRef.current = '';
    waitingForReleaseRef.current = false;
    syncInFlightRef.current = false;
    invalidateMyRegisteredTeamCache();
    saveTeamSession(null);
    setGoogleEmailSignedIn(null);
    setTicket(null);
    setIsEvaluated(false);
    setFeedbackRequired(false);
    setFeedbackSubmitted(false);
    setFeedbackRecord(null);
    setFeedbackLoading(false);
    setFeedbackJustSubmittedMsg(null);
    setSelectedPS('');
    setPsMessage(null);
    setRepoUrl('');
    setDemoUrl('');
    setDeckUrl('');
    setTechStack('');
    setSummary('');
    setSubmissionMsg(null);
    setUploadingDeck(false);
    setLocking(false);
    setSubmittingProject(false);
    setError(errorMessage);
  };

  useEffect(() => {
    // Auto-sign in ONLY when a verified Team Leader Google OAuth session is active.
    // Every async response checks authGenRef + activeLeaderEmailRef so stale Team A
    // responses can NEVER overwrite Team B's portal after logout/account switch.
    const tryRestoreGoogleLeader = async () => {
      if (!isSupabaseConfigured || !supabase) return;
      const gen = ++authGenRef.current;
      restoreInFlightRef.current = true;
      try {
        const { data: sessData } = await supabase.auth.getSession();
        if (authGenRef.current !== gen) return;
        const userId = sessData?.session?.user?.id?.trim() || null;
        const email = sessData?.session?.user?.email?.trim().toLowerCase() || null;
        if (!userId || !email) {
          clearPortalIdentityState(null);
          return;
        }
        if (
          (activeUserIdRef.current && activeUserIdRef.current !== userId) ||
          (activeLeaderEmailRef.current && activeLeaderEmailRef.current !== email)
        ) {
          clearPortalIdentityState(null);
        }
        const activeGen = authGenRef.current;
        activeUserIdRef.current = userId;
        activeLeaderEmailRef.current = email;
        setGoogleEmailSignedIn(email);

        if (window.location.search.includes('team=') || window.location.search.includes('code=') || window.location.hash.includes('access_token=')) {
          window.history.replaceState({}, '', `${window.location.pathname}#team`);
        }

        setFeedbackLoading(true);
        const [res, fbStatus] = await Promise.all([
          fetchMyLeaderTeamFromSupabase(),
          fetchMyFeedbackStatus(),
        ]);
        if (authGenRef.current !== activeGen || activeUserIdRef.current !== userId || activeLeaderEmailRef.current !== email) return;
        setFeedbackLoading(false);

        if (res.ok && res.ticket) {
          // Verify returned ticket strictly matches the signed-in Google account
          const returnedLeader = (res.ticket.leaderEmail || '').trim().toLowerCase();
          if (returnedLeader && returnedLeader !== email) {
            clearPortalIdentityState('Identity verification mismatch detected. Please sign in again.');
            return;
          }
          activeTeamIdRef.current = res.ticket.teamId;
          setTicket(res.ticket);
          hydrateTeamFields(res.ticket);
          setError(null);
          void fetchMyLeaderTeamStatusFromSupabase().then((st) => {
            if (authGenRef.current !== activeGen || activeTeamIdRef.current !== res.ticket!.teamId) return;
            if (st.ok && typeof st.evaluated === 'boolean') setIsEvaluated(st.evaluated);
          });
          if (fbStatus.ok && (!fbStatus.teamId || fbStatus.teamId.toUpperCase() === res.ticket.teamId.toUpperCase())) {
            setFeedbackRequired(fbStatus.required);
            setFeedbackSubmitted(fbStatus.submitted);
            setFeedbackRecord(fbStatus.feedback);
            feedbackHydratedForRef.current = res.ticket.teamId;
          }
        } else {
          clearPortalIdentityState(res.message);
          setGoogleEmailSignedIn(email);
        }
      } catch {
        if (authGenRef.current === gen) setFeedbackLoading(false);
      } finally {
        restoreInFlightRef.current = false;
      }
    };
    void tryRestoreGoogleLeader();

    let authSub: { unsubscribe: () => void } | undefined;
    if (isSupabaseConfigured && supabase) {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'INITIAL_SESSION') return;
        if (event === 'SIGNED_OUT' || !session?.user?.email) {
          clearPortalIdentityState(null);
          return;
        }
        const nextUserId = session.user.id?.trim() || null;
        const nextEmail = session.user.email.trim().toLowerCase();
        if (
          (activeUserIdRef.current && nextUserId && activeUserIdRef.current !== nextUserId) ||
          (activeLeaderEmailRef.current && activeLeaderEmailRef.current !== nextEmail)
        ) {
          clearPortalIdentityState(null);
        }
        setGoogleEmailSignedIn(nextEmail);
        if (event === 'SIGNED_IN' || activeUserIdRef.current !== nextUserId || activeLeaderEmailRef.current !== nextEmail) {
          void tryRestoreGoogleLeader();
        }
      });
      authSub = data?.subscription;
    }

    const onGlobalIdle = () => {
      clearPortalIdentityState('You were automatically logged out after 10 minutes of inactivity. Please sign in again.');
    };
    window.addEventListener('synora-idle-logout', onGlobalIdle);

    // Use SWR cache on mount (instant on tab switch, still refreshes in background)
    void Promise.all([
      fetchProblemStatements(false),
      fetchProblemStatementUsage(false),
      fetchEventConfig(false),
    ]).then(([ps, use, cfg]) => {
      setPsOptions(ps.filter((p) => p.active));
      setPsUsage(use);
      if (cfg.certificateTemplateUrl) setTemplateUrl(cfg.certificateTemplateUrl);
      setSubmissionDeadline(cfg.submissionDeadline || '');
      setProjectSubmissionEnabled(Boolean(cfg.projectSubmissionEnabled));
      setTeamPortalEnabled(Boolean(cfg.teamPortalEnabled));
      setFeedbackRequired(Boolean(cfg.feedbackRequiredForCertificates));
      setPortalConfigLoaded(true);
    });

    return () => {
      authSub?.unsubscribe();
      window.removeEventListener('synora-idle-logout', onGlobalIdle);
    };
  }, []);

  useEffect(() => {
    if (!ticket) {
      emitLiveStage('team-login');
    } else if (!ticket.problemStatementLocked) {
      emitLiveStage('team-ps');
    } else if (projectSubmissionEnabled && !ticket.submittedAt) {
      emitLiveStage('team-submit');
    } else {
      emitLiveStage('team-cert');
    }
  }, [ticket, projectSubmissionEnabled]);

  useEffect(() => {
    if (!ticket) {
      setFeedbackSubmitted(false);
      setFeedbackRecord(null);
      setFeedbackLoading(false);
      feedbackHydratedForRef.current = '';
      return;
    }
    // Skip duplicate fetch if already hydrated in parallel with initial leader lookup
    if (feedbackHydratedForRef.current === ticket.teamId) return;
    const expectedTeamId = ticket.teamId;
    const activeGen = authGenRef.current;
    let active = true;
    setFeedbackLoading(true);
    void fetchMyFeedbackStatus().then((st) => {
      if (!active || authGenRef.current !== activeGen || activeTeamIdRef.current !== expectedTeamId) return;
      setFeedbackLoading(false);
      if (!st.ok) return;
      if (st.teamId && st.teamId.toUpperCase() !== expectedTeamId.toUpperCase()) return;
      setFeedbackRequired(st.required);
      setFeedbackSubmitted(st.submitted);
      setFeedbackRecord(st.feedback);
      feedbackHydratedForRef.current = expectedTeamId;
    });
    return () => {
      active = false;
    };
  }, [ticket?.teamId, ticket?.checkedIn]);

  const hydrateTeamFields = (t: TeamTicket) => {
    setSelectedPS(t.problemStatement || '');
    setRepoUrl(t.submissionRepoUrl || '');
    setDemoUrl(t.submissionDemoUrl || '');
    setDeckUrl(t.submissionDeckUrl || '');
    setTechStack(t.submissionTechStack || '');
    setSummary(t.submissionSummary || '');
  };

  const handleGoogleLeaderLogin = async () => {
    setLoading(true);
    setError(null);
    const res = await signInTeamLeaderWithGoogleOAuth();
    if (!res.ok) {
      setLoading(false);
      setError(res.message || 'Could not start Google Sign-In.');
    }
  };

  const handleLockPS = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket || !selectedPS) return;
    const chosenObj = psOptions.find((p) => formatProblemStatementLabel(p) === selectedPS);
    const usedCount = chosenObj
      ? psUsage[chosenObj.code.toUpperCase()] || psUsage[selectedPS] || 0
      : 0;
    if (chosenObj && usedCount >= chosenObj.maxTeams) {
      setPsMessage('This problem statement is full. Please choose another available one.');
      return;
    }

    const expectedGen = authGenRef.current;
    const expectedTeamId = ticket.teamId;
    setLocking(true);
    setPsMessage(null);
    const res = await lockProblemStatement(ticket, selectedPS, chosenObj?.code);
    if (authGenRef.current !== expectedGen || activeTeamIdRef.current !== expectedTeamId) return;
    setLocking(false);
    if (res.ok && res.ticket) {
      setTicket(res.ticket);
      setPsMessage(
        projectSubmissionEnabled
          ? 'Problem statement locked! Project Submission Hub is now unlocked below.'
          : 'Problem statement locked!'
      );
      void fetchProblemStatementUsage(true).then(setPsUsage);
    } else {
      setPsMessage(res.message);
    }
  };

  const handleDeckUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !ticket) return;
    const expectedGen = authGenRef.current;
    const expectedTeamId = ticket.teamId;
    setUploadingDeck(true);
    setSubmissionMsg(null);
    const up = await uploadFileToStorage('submissions', expectedTeamId, file.name, file);
    if (authGenRef.current !== expectedGen || activeTeamIdRef.current !== expectedTeamId) return;
    setUploadingDeck(false);
    if (up.ok && (up.path || up.url)) {
      // Persist private storage path (never an expiring 1-hour signed URL)
      setDeckUrl(up.path || up.url || '');
      setSubmissionMsg('Pitch deck uploaded to private Supabase Storage! Click "Save Project Submission" to confirm.');
    } else {
      setSubmissionMsg(`Could not upload file (${up.message}). Paste a Google Drive / PDF link instead.`);
    }
    e.target.value = '';
  };

  const handleSaveSubmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket) return;
    const expectedGen = authGenRef.current;
    const expectedTeamId = ticket.teamId;
    setSubmittingProject(true);
    setSubmissionMsg(null);
    const res = await saveTeamSubmission(
      expectedTeamId,
      {
        repoUrl,
        demoUrl,
        deckUrl,
        summary,
        techStack,
      }
    );
    if (authGenRef.current !== expectedGen || activeTeamIdRef.current !== expectedTeamId) return;
    setSubmittingProject(false);
    setSubmissionMsg(res.message);
    if (res.ok) {
      void notifyAdminEvent({
        eventType: 'project_submitted',
        title: `Project Submitted: ${ticket.teamId}`,
        summary: `Team "${ticket.teamName}" submitted/updated their project.\nRepo: ${repoUrl.trim() || 'N/A'}\nDemo: ${demoUrl.trim() || 'N/A'}\nDeck: ${deckUrl.trim() || 'N/A'}`,
        replyTo: ticket.leaderEmail,
      });
      setTicket((prev) =>
        prev
          ? {
              ...prev,
              submissionRepoUrl: repoUrl.trim(),
              submissionDemoUrl: demoUrl.trim(),
              submissionDeckUrl: deckUrl.trim(),
              submissionSummary: summary.trim(),
              submissionTechStack: techStack.trim(),
              submittedAt: res.submittedAt,
              submissionEditUnlocked: false,
            }
          : prev
      );
    }
  };

  const [downloadingZip, setDownloadingZip] = useState(false);
  const [storageTick, setStorageTick] = useState(0);
  const [isEvaluated, setIsEvaluated] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const waitingForReleaseRef = useRef(false);
  const syncInFlightRef = useRef(false);

  const syncTeamStatus = async (requestedTeamId: string, showSpinner = false) => {
    if (syncInFlightRef.current) return;
    const expectedGen = authGenRef.current;
    const expectedEmail = activeLeaderEmailRef.current;
    syncInFlightRef.current = true;
    if (showSpinner) setRefreshingStatus(true);
    try {
      const [statusRes, cfg] = await Promise.all([
        fetchMyLeaderTeamStatusFromSupabase(),
        fetchEventConfig(showSpinner),
      ]);
      if (authGenRef.current !== expectedGen || activeLeaderEmailRef.current !== expectedEmail) return;
      setSubmissionDeadline(cfg.submissionDeadline || '');
      setProjectSubmissionEnabled(Boolean(cfg.projectSubmissionEnabled));
      setTeamPortalEnabled(Boolean(cfg.teamPortalEnabled));
      setPortalConfigLoaded(true);
      if (cfg.certificateTemplateUrl) setTemplateUrl(cfg.certificateTemplateUrl);
      if (statusRes.ok && statusRes.ticket) {
        const latest = statusRes.ticket;
        // Strictly refuse any mismatched teamId or leaderEmail update
        if (
          latest.teamId.toUpperCase() !== requestedTeamId.toUpperCase() ||
          (expectedEmail && latest.leaderEmail && latest.leaderEmail.trim().toLowerCase() !== expectedEmail)
        ) {
          clearPortalIdentityState('Session changed. Please sign in again.');
          return;
        }
        const evaluated = Boolean(statusRes.evaluated);
        setIsEvaluated(evaluated);
        waitingForReleaseRef.current = Boolean(
          latest.checkedIn &&
            latest.problemStatementLocked &&
            evaluated &&
            latest.certificateStatus !== 'issued'
        );
        // Server-authoritative merge (do NOT retain stale checkedIn:true if organizer unchecked!)
        setTicket((prev) =>
          prev && prev.teamId === latest.teamId
            ? {
                ...prev,
                ...latest,
                checkedIn: Boolean(latest.checkedIn),
                problemStatement: latest.problemStatement,
                problemStatementLocked: Boolean(latest.problemStatementLocked),
              }
            : latest
        );
      }
      setStorageTick((n) => n + 1);
    } finally {
      syncInFlightRef.current = false;
      if (showSpinner && authGenRef.current === expectedGen) setRefreshingStatus(false);
    }
  };

  useEffect(() => {
    if (!ticket?.teamId) return;
    const activeTeamId = ticket.teamId;
    let disposed = false;
    let timerId: number | undefined;

    // 0 WebSockets for participants: adaptive jittered polling scales effortlessly past 500–2,000+ users
    const scheduleNext = () => {
      if (disposed) return;
      const isUrgent = waitingForReleaseRef.current;
      const baseMs = isUrgent ? 35_000 : 60_000;
      const mult = trafficController.getPollingMultiplier();
      const jitterMs = Math.floor(Math.random() * (isUrgent ? 10_000 : 15_000));
      timerId = window.setTimeout(() => {
        if (disposed) return;
        if (!document.hidden) {
          void syncTeamStatus(activeTeamId, false);
        }
        scheduleNext();
      }, Math.round((baseMs + jitterMs) * mult));
    };

    let lastVisSyncAt = 0;
    const onVisibility = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastVisSyncAt < 15_000) return;
      lastVisSyncAt = now;
      void syncTeamStatus(activeTeamId, false);
    };
    const onStorage = (e: StorageEvent) => {
      // Cross-tab logout or account switch immediately clears this tab's Team Portal state
      if (e.key === TEAM_PORTAL_SESSION_KEY) {
        if (!e.newValue) {
          clearPortalIdentityState(null);
          return;
        }
        try {
          const parsed = JSON.parse(e.newValue) as { ticket?: { teamId?: string; leaderEmail?: string } };
          const nextTeamId = String(parsed?.ticket?.teamId || '').trim().toUpperCase();
          const nextEmail = String(parsed?.ticket?.leaderEmail || '').trim().toLowerCase();
          if (
            (activeTeamIdRef.current && nextTeamId && nextTeamId !== activeTeamIdRef.current.toUpperCase()) ||
            (activeLeaderEmailRef.current && nextEmail && nextEmail !== activeLeaderEmailRef.current)
          ) {
            clearPortalIdentityState('Account changed in another tab. Please reload or sign in again.');
            return;
          }
        } catch {}
      }
      setStorageTick((n) => n + 1);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onVisibility);
    window.addEventListener('storage', onStorage);
    // Skip redundant immediate re-fetch right after mount (leader ticket was just fetched)
    scheduleNext();

    return () => {
      disposed = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onVisibility);
      window.removeEventListener('storage', onStorage);
    };
  }, [ticket?.teamId]);

  useEffect(() => {
    if (ticket) saveTeamSession(ticket);
  }, [ticket]);

  const handleDownloadCertificate = async () => {
    if (!ticket || !isTeamQualified) return;
    if (activeTeamIdRef.current !== ticket.teamId) return;
    const expectedGen = authGenRef.current;
    const expectedTeamId = ticket.teamId;
    setDownloadingZip(true);
    try {
      const zipBlob = await buildTeamCertificatesZip(ticket, undefined, templateUrl);
      if (authGenRef.current !== expectedGen || activeTeamIdRef.current !== expectedTeamId) return;
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${expectedTeamId}-certificates.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      if (authGenRef.current === expectedGen) setDownloadingZip(false);
    }
  };

  const membersList = Array.isArray(ticket?.members) ? ticket!.members : [];

  const feedbackGateSatisfied = !feedbackRequired || feedbackSubmitted;

  const isTeamQualified = Boolean(
    ticket?.checkedIn && ticket?.problemStatementLocked && isEvaluated && feedbackGateSatisfied
  );

  const isCoreQualified = Boolean(
    ticket?.checkedIn && ticket?.problemStatementLocked && isEvaluated
  );

  // Strictly trust server-returned certificateStatus === 'issued' (never localStorage overrides)
  const certsReleased = Boolean(
    storageTick >= 0 &&
      ticket &&
      isTeamQualified &&
      ticket.certificateStatus === 'issued'
  );

  return (
    <div className="min-h-screen bg-slate-950 text-white pt-24 pb-12 px-4">
      <div className="max-w-3xl mx-auto space-y-6">
        <LiveAnnouncementBanner />
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-2 text-sm text-slate-300 hover:text-cyan-300"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </button>
          {ticket && (
            <button
              type="button"
              onClick={() => {
                clearPortalIdentityState(null);
                void signOutSupabaseAuth('local');
              }}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
            >
              <LogOut className="w-3.5 h-3.5" />
              Logout
            </button>
          )}
        </div>

        {!portalConfigLoaded ? (
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 text-center text-sm text-slate-400">
            Checking Team Portal availability...
          </div>
        ) : !teamPortalEnabled ? (
          <div className="bg-slate-900/80 border border-amber-500/30 rounded-2xl p-6 sm:p-8 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
              <Lock className="w-6 h-6 text-amber-300" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-white">Team Portal Not Open Yet</h1>
              <p className="text-sm text-slate-300 mt-1.5 max-w-md mx-auto">
                The organizer has temporarily hidden the Team Portal. It will appear in the navigation bar once released.
              </p>
            </div>
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold border border-slate-700"
            >
              <ArrowLeft className="w-4 h-4" />
              Return to Home
            </button>
          </div>
        ) : !ticket ? (
          <div className="bg-slate-900/80 border border-cyan-500/30 rounded-2xl p-6 sm:p-8 space-y-5">
            <div>
              <h1 className="text-2xl font-bold text-white">Team Leader Portal Login</h1>
              <p className="text-sm text-slate-400 mt-1">
                Only the registered Team Leader signs in with Google — no passwords needed, no team sharing.
              </p>
              <p className="text-xs text-amber-300/90 mt-1.5">
                Venue QR check-in must be completed at the Organizer Desk before your login activates.
              </p>
            </div>

            {error && (
              <div className="text-sm text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div className="rounded-xl bg-slate-950/70 border border-emerald-500/25 p-4 text-xs text-slate-300 space-y-1.5">
                <p className="font-semibold text-emerald-300">Single-Access Team Leader Login</p>
                <p>• Sign in with the exact Google account entered as <strong>Team Leader Email</strong> during registration.</p>
                <p>• Only 1 verified leader per team controls problem statement selection and project submission.</p>
              </div>

              {googleEmailSignedIn && (
                <div className="flex items-center justify-between gap-2 text-xs text-slate-300 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2">
                  <span className="truncate">Signed in as: <strong className="text-white">{googleEmailSignedIn}</strong></span>
                  <button
                    type="button"
                    onClick={() => {
                      clearPortalIdentityState(null);
                      void signOutSupabaseAuth('local');
                    }}
                    className="text-rose-300 hover:text-rose-200 font-semibold shrink-0"
                  >
                    Switch account
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleGoogleLeaderLogin()}
                disabled={loading}
                className="w-full py-3 rounded-xl bg-white hover:bg-slate-100 text-slate-900 font-bold text-sm flex items-center justify-center gap-2.5 shadow-lg transition disabled:opacity-50"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/>
                  <path fill="#34A853" d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"/>
                  <path fill="#FBBC05" d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"/>
                  <path fill="#EA4335" d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/>
                </svg>
                <span>{loading ? 'Opening Google...' : 'Continue with Google (Team Leader)'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Team Details */}
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-mono text-cyan-400">{ticket.teamId}</span>
                  <h2 className="text-2xl font-bold text-white">{ticket.teamName}</h2>
                  <p className="text-sm text-slate-400">{ticket.college}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={refreshingStatus}
                    onClick={() => void syncTeamStatus(ticket.teamId, true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-50"
                    title="Refresh live status"
                  >
                    <RefreshCw className={`w-3 h-3 ${refreshingStatus ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-semibold ${
                      ticket.checkedIn
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                    }`}
                  >
                    {ticket.checkedIn ? '✓ Attendance Marked' : 'Pending Check-In'}
                  </span>
                </div>
              </div>

              {ticket.checkedIn && (
                <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/35 px-3.5 py-2.5 text-xs text-emerald-100 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
                  <span>
                    <strong className="text-emerald-200">Your team attendance is marked!</strong>
                    {ticket.checkinTime ? (
                      <span className="font-mono text-emerald-300/90 ml-1.5">
                        ({new Date(ticket.checkinTime).toLocaleString([], {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })})
                      </span>
                    ) : null}
                  </span>
                </div>
              )}

              <div className="pt-3 border-t border-slate-800">
                <h3 className="text-xs uppercase text-slate-400 font-semibold mb-2 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" /> Team Roster
                </h3>
                <ul className="space-y-1.5 text-sm text-slate-200">
                  <li>
                    <span className="text-cyan-300 font-medium">{ticket.leaderName}</span> (Leader · {ticket.leaderEmail})
                  </li>
                  {membersList.map((m, idx) => (
                    <li key={idx} className="text-slate-300">
                      • {m}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* One-time Problem Statement Selection with Live Quotas */}
            <div className="bg-slate-900/80 border border-cyan-500/30 rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold text-white flex items-center gap-2">
                  <FileText className="w-5 h-5 text-cyan-400" />
                  Problem Statement
                </h3>
                {ticket.problemStatementLocked && (
                  <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    <Lock className="w-3 h-3" /> Locked
                  </span>
                )}
              </div>

              {ticket.problemStatementLocked ? (
                <div className="p-4 rounded-xl bg-slate-950 border border-emerald-500/30 text-emerald-200 text-sm flex items-start gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Selected & Permanently Locked:</div>
                    <div className="text-white text-base font-medium mt-1">
                      {ticket.problemStatement}
                    </div>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleLockPS} className="space-y-3">
                  <p className="text-xs text-amber-300">
                    You can select and submit your problem statement only ONCE. Quotas update live—full tracks cannot be picked.
                  </p>
                  <select
                    required
                    value={selectedPS}
                    onChange={(e) => setSelectedPS(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-lg text-white text-sm"
                  >
                    <option value="">-- Select a Problem Statement --</option>
                    {psOptions.map((ps) => {
                      const label = formatProblemStatementLabel(ps);
                      const used = psUsage[ps.code.toUpperCase()] || psUsage[label] || 0;
                      const full = used >= ps.maxTeams;
                      return (
                        <option key={ps.code} value={label} disabled={full}>
                          {label} [{used}/{ps.maxTeams} {full ? 'FULL' : 'slots'}]
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="submit"
                    disabled={locking || !selectedPS}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm disabled:opacity-50"
                  >
                    <Lock className="w-4 h-4" />
                    {locking ? 'Locking...' : 'Submit & Lock Problem Statement'}
                  </button>
                </form>
              )}

              {psMessage && (
                <div className="text-xs text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3 py-2">
                  {psMessage}
                </div>
              )}
            </div>

            {/* Project Submission Hub (Shown ONLY when Admin enables it) */}
            {ticket.problemStatementLocked && projectSubmissionEnabled && (() => {
              const windowClosed = isSubmissionWindowClosed(submissionDeadline);
              const alreadySubmitted = Boolean(ticket.submittedAt);
              const submissionBlocked = (alreadySubmitted || windowClosed) && !ticket.submissionEditUnlocked;
              return (
              <form
                onSubmit={handleSaveSubmission}
                className="bg-slate-900/80 border border-indigo-500/30 rounded-2xl p-6 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-white flex items-center gap-2">
                    <GitBranch className="w-5 h-5 text-indigo-400" />
                    Project Submission Hub
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {submissionDeadline && (
                      <span
                        className={`text-[11px] px-2.5 py-0.5 rounded-full border font-semibold ${
                          windowClosed
                            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                        }`}
                      >
                        Due: {new Date(submissionDeadline).toLocaleString()}
                      </span>
                    )}
                    {ticket.submissionEditUnlocked && (
                      <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold">
                        Admin Edit Unlocked ✓
                      </span>
                    )}
                    {ticket.submittedAt && (
                      <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                        Submitted ✓
                      </span>
                    )}
                  </div>
                </div>
                <p className="text-xs text-slate-400">
                  Submit your prototype repository, live demo, and pitch deck so judges can inspect them directly during evaluation.
                </p>
                {submissionBlocked && (
                  <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <Lock className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                      <span>
                        {alreadySubmitted
                          ? 'Project submitted & locked! Contact the Admin if you need permission to edit your submission.'
                          : 'The scheduled submission deadline has passed. Contact the Organizer / Admin if you need Edit Access.'}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        openContactAdminModal({
                          category: 'change_request',
                          teamId: ticket.teamId,
                          subject: `Request submission edit unlock for ${ticket.teamId}`,
                          pageContext: 'team-portal',
                        })
                      }
                      className="px-3 py-1 rounded-full bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-semibold text-[11px] cursor-pointer"
                    >
                      Contact Admin
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <div>
                    <label className="text-xs text-slate-400 mb-1 flex items-center gap-1">
                      <GitBranch className="w-3.5 h-3.5" /> GitHub Repo URL
                    </label>
                    <input
                      type="url"
                      value={repoUrl}
                      onChange={(e) => setRepoUrl(e.target.value)}
                      placeholder="https://github.com/team/project"
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-slate-400 mb-1 flex items-center gap-1">
                      <Globe className="w-3.5 h-3.5" /> Live Demo / Video URL
                    </label>
                    <input
                      type="url"
                      value={demoUrl}
                      onChange={(e) => setDemoUrl(e.target.value)}
                      placeholder="https://your-demo.vercel.app"
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs text-slate-400">Pitch Deck PDF URL (or upload)</label>
                    <button
                      type="button"
                      disabled={uploadingDeck}
                      onClick={() => deckFileRef.current?.click()}
                      className="text-[11px] text-indigo-300 hover:text-indigo-200 inline-flex items-center gap-1"
                    >
                      <Upload className="w-3 h-3" />
                      {uploadingDeck ? 'Uploading...' : 'Upload PDF'}
                    </button>
                    <input
                      ref={deckFileRef}
                      type="file"
                      accept="application/pdf,image/png,image/jpeg"
                      className="hidden"
                      onChange={(e) => void handleDeckUpload(e)}
                    />
                  </div>
                  <input
                    type="url"
                    value={deckUrl}
                    onChange={(e) => setDeckUrl(e.target.value)}
                    placeholder="https://drive.google.com/... or upload PDF above"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
                  />
                </div>

                <div>
                  <label className="text-xs text-slate-400 block mb-1">Tech Stack</label>
                  <input
                    type="text"
                    value={techStack}
                    onChange={(e) => setTechStack(e.target.value)}
                    placeholder="e.g. React, Python, FastAPI, Supabase, PyTorch"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
                  />
                </div>

                <div>
                  <label className="text-xs text-slate-400 block mb-1">Solution Summary *</label>
                  <textarea
                    rows={3}
                    required
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    placeholder="Briefly describe the problem, your approach, and impact..."
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white text-xs"
                  />
                </div>

                {!submissionBlocked && (
                  <button
                    type="submit"
                    disabled={submittingProject}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white font-semibold text-xs disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {submittingProject ? 'Saving...' : 'Save Project Submission'}
                  </button>
                )}

                {submissionMsg && (
                  <div className="text-xs text-indigo-200 bg-indigo-500/10 border border-indigo-500/30 rounded-lg px-3 py-2">
                    {submissionMsg}
                  </div>
                )}
              </form>
              );
            })()}

            {/* Event & Website Feedback Gate (one-time — disappears completely once submitted) */}
            {!feedbackSubmitted && (
              <TeamFeedbackCard
                teamId={ticket.teamId}
                teamName={ticket.teamName}
                checkedIn={Boolean(ticket.checkedIn)}
                required={feedbackRequired}
                loading={feedbackLoading}
                existingFeedback={feedbackRecord}
                onSubmitted={(fb) => {
                  if (activeTeamIdRef.current !== ticket.teamId) return;
                  setFeedbackRecord(fb);
                  setFeedbackSubmitted(true);
                  setFeedbackJustSubmittedMsg('Thank you! Your feedback has been submitted and your certificates are now unlocked.');
                }}
              />
            )}
            {feedbackJustSubmittedMsg && (
              <div className="rounded-xl bg-emerald-950/35 border border-emerald-500/40 px-4 py-3 text-xs text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{feedbackJustSubmittedMsg}</span>
              </div>
            )}

            {/* Certificate Section */}
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-lg bg-amber-500/15 text-amber-400">
                    <Award className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-white font-semibold">Event Certificate</h3>
                    <p className="text-xs text-slate-400">
                      {!isCoreQualified
                        ? 'Complete Attendance + Problem Statement + Judge Evaluation + Feedback to become eligible.'
                        : !feedbackGateSatisfied
                          ? 'Almost done! Submit Event & Website feedback above to unlock your official certificates.'
                          : certsReleased
                            ? 'Your team is qualified and your official certificates are ready to download!'
                            : 'All steps completed! Certificates are pending organizer release.'}
                    </p>
                  </div>
                </div>

                {certsReleased ? (
                  <button
                    type="button"
                    onClick={handleDownloadCertificate}
                    disabled={downloadingZip}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    {downloadingZip ? 'Preparing ZIP...' : 'Download Certificates (.zip)'}
                  </button>
                ) : !feedbackGateSatisfied && ticket.checkedIn ? (
                  <button
                    type="button"
                    onClick={() =>
                      document.getElementById('team-feedback-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                    }
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-400/40 font-semibold text-xs cursor-pointer"
                  >
                    Complete Feedback to Unlock ↑
                  </button>
                ) : (
                  <span className="text-xs px-3 py-1.5 rounded-lg bg-slate-800 text-slate-400 text-center">
                    {isTeamQualified ? 'Pending Release' : 'Steps Pending'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-3 border-t border-slate-800 text-[11px] font-semibold text-center">
                <div
                  className={`px-2 py-1.5 rounded-lg border ${
                    ticket.checkedIn
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-950 text-slate-500 border-slate-800'
                  }`}
                >
                  1. Attendance {ticket.checkedIn ? '✓' : 'Pending'}
                </div>
                <div
                  className={`px-2 py-1.5 rounded-lg border ${
                    ticket.problemStatementLocked
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-950 text-slate-500 border-slate-800'
                  }`}
                >
                  2. Problem Statement {ticket.problemStatementLocked ? '✓' : 'Pending'}
                </div>
                <div
                  className={`px-2 py-1.5 rounded-lg border ${
                    isEvaluated
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-950 text-slate-500 border-slate-800'
                  }`}
                >
                  3. Judge Evaluation {isEvaluated ? '✓' : 'Pending'}
                </div>
                <div
                  className={`px-2 py-1.5 rounded-lg border ${
                    feedbackSubmitted
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : feedbackRequired
                        ? 'bg-amber-500/10 text-amber-300 border-amber-500/35'
                        : 'bg-slate-950 text-slate-400 border-slate-800'
                  }`}
                >
                  4. Feedback {feedbackSubmitted ? '✓' : feedbackRequired ? 'Required' : 'Optional'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default TeamPortalView;
