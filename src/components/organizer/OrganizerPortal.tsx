import React, { useState, useEffect, useRef } from 'react';
import {
  ShieldCheck,
  Lock,
  Search,
  Camera,
  Users,
  Award,
  Download,
  Copy,
  Check,
  ArrowLeft,
  RefreshCw,
  LogOut,
  FileSpreadsheet,
  Building,
  GraduationCap,
  CheckCheck,
  UserCheck,
  ExternalLink,
  X,
  CreditCard,
  Code2,
  Database,
  Sparkles,
  FileCode,
  ShieldAlert,
  History,
  Clock,
  Fingerprint,
  Settings,
  Link2,
  Mail,
  Send,
  UserPlus,
  Trash2,
  AtSign,
  Key,
  Volume2,
  VolumeX,
  Zap,
  Layers,
  Printer,
  HelpCircle,
  RotateCcw,
  FlipHorizontal,
  Upload,
  FileText,
  GitBranch,
  Globe
} from 'lucide-react';
const JudgingLeaderboard = React.lazy(() => import('./JudgingLeaderboard').then((m) => ({ default: m.JudgingLeaderboard })));
const RegistrationsHub = React.lazy(() => import('./RegistrationsHub').then((m) => ({ default: m.RegistrationsHub })));
const SubmissionsHub = React.lazy(() => import('./SubmissionsHub').then((m) => ({ default: m.SubmissionsHub })));
const ProblemStatementTrackerPanel = React.lazy(() => import('./ProblemStatementTrackerPanel').then((m) => ({ default: m.ProblemStatementTrackerPanel })));
const AccessManager = React.lazy(() => import('./AccessManager').then((m) => ({ default: m.AccessManager })));
const AuthReadinessPanel = React.lazy(() => import('./AuthReadinessPanel').then((m) => ({ default: m.AuthReadinessPanel })));
const FeedbackAnalyticsPanel = React.lazy(() => import('./FeedbackAnalyticsPanel').then((m) => ({ default: m.FeedbackAnalyticsPanel })));
const CertificateHub = React.lazy(() => import('./CertificateHub').then((m) => ({ default: m.CertificateHub })));
const OrganizerAnalyticsHub = React.lazy(() => import('./OrganizerAnalyticsHub').then((m) => ({ default: m.OrganizerAnalyticsHub })));
const EventConfigManager = React.lazy(() => import('./EventConfigManager').then((m) => ({ default: m.EventConfigManager })));
const SupportInboxPanel = React.lazy(() => import('./SupportInboxPanel').then((m) => ({ default: m.SupportInboxPanel })));

const hasProjectSubmission = (t: TeamTicket): boolean =>
  Boolean(
    t.submittedAt ||
      t.submissionRepoUrl ||
      t.submissionDemoUrl ||
      t.submissionDeckUrl ||
      t.submissionSummary
  );

const TabLoadingFallback: React.FC = () => (
  <div className="p-8 text-center text-xs text-stone-400">Loading module...</div>
);
import {
  isPrimaryAdmin,
  PRIMARY_ADMIN_EMAIL,
  invalidateTeamsCache,
  subscribeToTeamsRealtime,
  flushOfflineCheckinQueue,
  syncAccessListToLocalSecurity,
  grantAccess,
  revokeAccess,
  AccessRole,
  unlockProblemStatement,
  setTeamRegistrationEditAccess,
  setTeamPaymentStatus,
  deleteTeamRegistrationInSupabase,
  fetchTeamProofsFromSupabase,
  fetchTeamStatusFromSupabase,
  searchTeamsInSupabase,
} from '../../services/supabaseApi';
import {
  RegistrationSyncQueueStats,
  fetchActiveSessions,
  fetchRegistrationSyncQueueStats,
  getSupportTicketBadge,
  notifyAdminEvent,
  requeueFailedSyncJobs,
  reportUnauthorizedOrganizerAttempt,
  resendRegistrationConfirmationEmail,
  signInWithSupabaseGoogleOAuth,
  signOutSupabaseAuth,
} from '../../services/platformService';
import { supabase, isSupabaseConfigured, activeAuthProvider } from '../../services/supabaseClient';
import { getSignedStorageUrl, StorageBucket } from '../../services/storageService';
import type { Html5Qrcode } from 'html5-qrcode';
import confetti from 'canvas-confetti';
import { SynoraApi, extractTeamIdFromQr, isSignedQrV3Payload } from '../../services/api';
import { decodeQrFromImageFile } from '../../utils/qrDecoder';
import {
  sendOtpToAuthorizedEmail,
  verifyEmailOtp,
  getOtpGuardStatus,
  OtpGuardStatus,
  getAllAuthorizedOrganizers,
  addAuthorizedOrganizer,
  removeAuthorizedOrganizer,
  restoreSupabaseOrganizerSession,
  validateActiveSession,
  terminateSession,
  getLockoutStatus,
  logAuditEvent,
  getAuditLogs,
  generateAntiAgentChallenge,
  verifyAntiAgentChallenge,
  AntiAgentVerification,
  OrganizerSession,
  AuthorizedOrganizer,
  AuditLogEntry
} from '../../utils/security';
import { TeamTicket } from '../../types';
import { soundFX } from '../../utils/audio';
import { broadcastSessionInvalidation, installCrossTabSessionGuard } from '../../utils/securityGuard';
import { recordGuardEvent } from '../../utils/browserSecurityGuard';

interface OrganizerPortalProps {
  onBackToHome: () => void;
  onOpenPass?: (teamId: string) => void;
}

const GoogleIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg className={`${className} shrink-0`} viewBox="0 0 24 24">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.25C.45 8.17 0 9.99 0 12s.45 3.83 1.25 5.42l4.03-3.15z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
    />
  </svg>
);

export const OrganizerPortal: React.FC<OrganizerPortalProps> = ({
  onBackToHome,
  onOpenPass
}) => {
  // Authentication & Session State
  const [session, setSession] = useState<OrganizerSession | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [organizerName, setOrganizerName] = useState('Desk Coordinator');
  
  // Login Modes: 'google' (OAuth - Primary) | 'otp' (Gmail Code)
  const [loginMode, setLoginMode] = useState<'google' | 'otp'>('google');
  const [emailInput, setEmailInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [lockoutTimer, setLockoutTimer] = useState(0);
  const [sessionTimeRemaining, setSessionTimeRemaining] = useState<string>('--:--');

  // Real Gmail Code Dispatch State
  const [otpInput, setOtpInput] = useState('');
  const [isSendingOtp, setIsSendingOtp] = useState(false);
  const [otpFeedback, setOtpFeedback] = useState<string | null>(null);
  const [otpGuard, setOtpGuard] = useState<OtpGuardStatus>(() => getOtpGuardStatus());

  // Anti-AI Agent & Bot Proof-of-Humanity Challenge State
  const [humanChallenge, setHumanChallenge] = useState<AntiAgentVerification | null>(null);
  const [challengeAnswer, setChallengeAnswer] = useState('');
  const [isHumanVerified, setIsHumanVerified] = useState(false);

  // Authorized Organizers Modal State
  const [isOrganizersModalOpen, setIsOrganizersModalOpen] = useState(false);
  const [authorizedOrganizersList, setAuthorizedOrganizersList] = useState<AuthorizedOrganizer[]>([]);
  const [newOrgEmail, setNewOrgEmail] = useState('');
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgRole, setNewOrgRole] = useState<'superadmin' | 'coordinator' | 'reception' | 'verifier' | 'judge'>('coordinator');
  const [newOrgDept, setNewOrgDept] = useState('SIMATS Biotechnology');

  // Activity & Audit Log State
  const [isAuditLogModalOpen, setIsAuditLogModalOpen] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  // Live Attendance Data
  const [teams, setTeams] = useState<TeamTicket[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'registrations' | 'present' | 'pending' | 'student' | 'faculty' | 'ps_tracker' | 'submissions' | 'judging' | 'certificates' | 'analytics' | 'inbox' | 'feedback' | 'access' | 'auth_readiness' | 'live' | 'setup'>('all');
  const [liveBadge, setLiveBadge] = useState<{ total: number; paymentRisk: number }>({ total: 0, paymentRisk: 0 });
  const [inboxBadge, setInboxBadge] = useState<{ open: number; urgent: number }>({ open: 0, urgent: 0 });
  const [syncQueueStats, setSyncQueueStats] = useState<RegistrationSyncQueueStats | null>(null);
  const [requeueingSync, setRequeueingSync] = useState(false);
  const [appsScriptSourceText, setAppsScriptSourceText] = useState<string>('');
  const pendingRosterFlushRef = useRef<Map<string, TeamTicket>>(new Map());
  const rosterFlushTimerRef = useRef<number | undefined>(undefined);

  // Only subscribe to Realtime & flush offline check-in queue AFTER staff authentication
  useEffect(() => {
    if (!isAuthenticated) return;

    syncAccessListToLocalSecurity().then(() => {
      setAuthorizedOrganizersList(getAllAuthorizedOrganizers());
    });

    const flushPendingRoster = () => {
      if (rosterFlushTimerRef.current !== undefined) {
        window.clearTimeout(rosterFlushTimerRef.current);
        rosterFlushTimerRef.current = undefined;
      }
      if (pendingRosterFlushRef.current.size === 0) return;
      pendingRosterFlushRef.current.forEach((ticket) => {
        SynoraApi.saveToAttendanceRoster(ticket);
      });
      pendingRosterFlushRef.current.clear();
    };

    const scheduleRosterSave = (ticket: TeamTicket) => {
      pendingRosterFlushRef.current.set(ticket.teamId, ticket);
      if (rosterFlushTimerRef.current !== undefined) return;
      rosterFlushTimerRef.current = window.setTimeout(flushPendingRoster, 2000);
    };

    const unsub = subscribeToTeamsRealtime((updatedTicket) => {
      invalidateTeamsCache();
      setTeams((prev) => {
        const idx = prev.findIndex((t) => t.teamId === updatedTicket.teamId);
        if (idx >= 0) {
          const next = [...prev];
          const merged = { ...next[idx], ...updatedTicket };
          next[idx] = merged;
          scheduleRosterSave(merged);
          return next;
        }
        scheduleRosterSave(updatedTicket);
        return [updatedTicket, ...prev];
      });
    });

    const handleOnline = () => {
      flushOfflineCheckinQueue().catch(() => {});
    };
    window.addEventListener('online', handleOnline);
    flushOfflineCheckinQueue().catch(() => {});

    return () => {
      unsub();
      flushPendingRoster();
      window.removeEventListener('online', handleOnline);
    };
  }, [isAuthenticated]);
  const [selectedTeam, setSelectedTeam] = useState<TeamTicket | null>(null);
  const [focusEvalTeamId, setFocusEvalTeamId] = useState<string | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [busyDetailAction, setBusyDetailAction] = useState(false);
  const [detailFeedback, setDetailFeedback] = useState<string | null>(null);
  const [teamToDelete, setTeamToDelete] = useState<TeamTicket | null>(null);
  const [isDeletingTeam, setIsDeletingTeam] = useState(false);
  const [openingDocLabel, setOpeningDocLabel] = useState<string | null>(null);
  const [privateDocPreview, setPrivateDocPreview] = useState<{ label: string; url: string; isPdf: boolean } | null>(null);
  const [loadingTeamProofs, setLoadingTeamProofs] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [isAppsScriptModalOpen, setIsAppsScriptModalOpen] = useState(false);

  useEffect(() => {
    if (!isAppsScriptModalOpen || appsScriptSourceText) return;
    void import('../../data/appsScriptSource').then((mod) => {
      setAppsScriptSourceText(mod.GOOGLE_APPS_SCRIPT_SOURCE);
    });
  }, [isAppsScriptModalOpen, appsScriptSourceText]);

  // Lazy-fetch legacy base64 proofs & Drive/Storage URLs when opening Team Details modal
  useEffect(() => {
    if (!isDetailModalOpen || !selectedTeam?.teamId) return;
    const activeId = selectedTeam.teamId;
    let cancelled = false;
    setLoadingTeamProofs(true);
    void fetchTeamProofsFromSupabase(activeId)
      .then((proofs) => {
        if (cancelled || !proofs) return;
        setSelectedTeam((prev) => {
          if (!prev || prev.teamId !== activeId) return prev;
          return {
            ...prev,
            paymentScreenshotUrl: proofs.paymentScreenshotUrl || prev.paymentScreenshotUrl,
            paymentScreenshotBase64: proofs.paymentScreenshotBase64 || prev.paymentScreenshotBase64,
            addonFeeAmount: proofs.addonFeeAmount ?? prev.addonFeeAmount,
            addonTxnId: proofs.addonTxnId || prev.addonTxnId,
            addonPaymentScreenshotUrl: proofs.addonPaymentScreenshotUrl || prev.addonPaymentScreenshotUrl,
            paymentHistory: proofs.paymentHistory || prev.paymentHistory,
            collegeIdCardUrl: proofs.collegeIdCardUrl || prev.collegeIdCardUrl,
            collegeIdCardBase64: proofs.collegeIdCardBase64 || prev.collegeIdCardBase64,
            memberDetails:
              proofs.memberDetails && proofs.memberDetails.length > 0
                ? proofs.memberDetails
                : prev.memberDetails,
          };
        });
      })
      .finally(() => {
        if (!cancelled) setLoadingTeamProofs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isDetailModalOpen, selectedTeam?.teamId]);

  // Google Sheet Live Sync & API Config State
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [isApiConfigOpen, setIsApiConfigOpen] = useState(false);
  const [apiConfigUrl, setApiConfigUrl] = useState(SynoraApi.getScriptUrl());
  const [apiConfigSaved, setApiConfigSaved] = useState(false);

  // Performance & Filter States
  const [isShortcutsModalOpen, setIsShortcutsModalOpen] = useState(false);
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>([]);
  const [isDenseView, setIsDenseView] = useState(() => localStorage.getItem('crispr26_dense_view') === 'true');
  const [isMuted, setIsMuted] = useState(() => soundFX.getMuted());
  const [latencyInfo, setLatencyInfo] = useState<{ latencyMs: number | null; ok: boolean | null; message: string; lastTested: string | null }>({
    latencyMs: null,
    ok: null,
    message: 'Apps Script Ready',
    lastTested: null
  });
  const [isTestingPing, setIsTestingPing] = useState(false);
  const [autoSyncInterval, setAutoSyncInterval] = useState<'off' | '1s' | '5s' | '15s' | '30s' | '60s'>('off');
  const [isKioskMode, setIsKioskMode] = useState(true); // Continuous rapid scanner mode enabled by default
  const [sessionScanHistory, setSessionScanHistory] = useState<Array<{ teamId: string; teamName: string; time: string; timestamp: number; memberCount?: number; alreadyCheckedIn?: boolean; scanNumber?: number }>>([]);
  const [lastScannedTeam, setLastScannedTeam] = useState<TeamTicket | null>(null);
  const [lastScannedAlreadyCheckedIn, setLastScannedAlreadyCheckedIn] = useState(false);
  const [lastScannedMeta, setLastScannedMeta] = useState<{
    scanNumber: number;
    originalCheckinTime?: string;
    originalVerifiedBy?: string;
  } | null>(null);
  const [loadingLastScannedDetails, setLoadingLastScannedDetails] = useState(false);
  const lastScannedCardRef = useRef<HTMLDivElement>(null);
  const [collegeFilter, setCollegeFilter] = useState<'all' | 'internal' | 'external'>('all');
  const [sortBy, setSortBy] = useState<'registeredAt' | 'teamName' | 'teamId' | 'college' | 'checkinTime' | 'totalFee'>('registeredAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [visibleRowLimit, setVisibleRowLimit] = useState(75);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setVisibleRowLimit(75);
  }, [activeTab, collegeFilter, searchQuery, sortBy, sortOrder]);

  // QR Scanner State
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);
  const [isSearchingLive, setIsSearchingLive] = useState(false);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [cameraFacingMode, setCameraFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modalManualQuery, setModalManualQuery] = useState('');
  const qrScannerRef = useRef<Html5Qrcode | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastScannedCodeRef = useRef<string>('');
  const lastScannedTimeRef = useRef<number>(0);

  // Copy Feedback
  const [copiedMails, setCopiedMails] = useState(false);
  const [copiedTeamId, setCopiedTeamId] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);

  // Modal Scroll Lock Guard (Prevents background page scrolling or footer overlapping when modals are open)
  const isAnyModalOpen =
    isScannerOpen ||
    isDetailModalOpen ||
    isReceiptModalOpen ||
    isAppsScriptModalOpen ||
    isOrganizersModalOpen ||
    isAuditLogModalOpen ||
    isApiConfigOpen ||
    isShortcutsModalOpen ||
    Boolean(teamToDelete) ||
    Boolean(privateDocPreview);

  useEffect(() => {
    if (isAnyModalOpen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = originalOverflow || '';
      };
    }
  }, [isAnyModalOpen]);

  // Initialize and validate session on mount (fail-closed, cancellation-safe)
  useEffect(() => {
    let authMountCancelled = false;
    try {
      localStorage.removeItem('crispr26_google_client_id');
    } catch {}
    void (async () => {
      // Check lockout status
      const lock = getLockoutStatus();
      if (lock.isLocked && !authMountCancelled) {
        setLockoutTimer(lock.remainingSeconds);
      }

      // Verify signed active session
      const validSession = await validateActiveSession();
      if (authMountCancelled) return;
      if (validSession) {
        if (window.location.search.includes('organizer=') || window.location.search.includes('code=') || window.location.hash.includes('access_token=')) {
          window.history.replaceState({}, '', `${window.location.pathname}#organizer`);
        }
        setSession(validSession);
        setIsAuthenticated(true);
        setOrganizerName(validSession.name);
        void handleSyncSheet(false);
      } else {
        setIsAuthenticated(false);
        setSession(null);
        setOrganizerName('');
        setTeams([]);
      }
    })();

    let authSub: { unsubscribe: () => void } | undefined;
    if (isSupabaseConfigured && supabase) {
      const { data } = supabase.auth.onAuthStateChange((event, authSession) => {
        if (authMountCancelled) return;
        if (event === 'SIGNED_OUT') {
          authMountCancelled = true;
          terminateSession('Signed out.');
          setIsAuthenticated(false);
          setSession(null);
          setOrganizerName('');
          setTeams([]);
          return;
        }
        if (event === 'SIGNED_IN' && authSession?.user?.email) {
          void restoreSupabaseOrganizerSession().then(async (sbSession) => {
            if (authMountCancelled) return;
            if (sbSession && (sbSession.email || '').toLowerCase() === authSession.user.email?.toLowerCase()) {
              if (window.location.search.includes('organizer=') || window.location.search.includes('code=') || window.location.hash.includes('access_token=')) {
                window.history.replaceState({}, '', `${window.location.pathname}#organizer`);
              }
              setSession(sbSession);
              setIsAuthenticated(true);
              setOrganizerName(sbSession.name);
              setAuthError(null);
              void handleSyncSheet(false);
            } else {
              // Report verified offending email BEFORE terminating session so PostgreSQL
              // derives the exact email from `auth.jwt() ->> 'email'` (zero spoofing/framing)
              const report = await reportUnauthorizedOrganizerAttempt('organizer_google').catch(() => ({
                ok: false,
                blocked: false,
                remainingBeforeBlock: undefined as number | undefined,
              }));
              recordGuardEvent({
                severity: report.blocked ? 'critical' : 'high',
                type: 'LOGIN_DENIED',
                actor: authSession.user.email,
                source: 'organizer-google',
                detail: report.blocked
                  ? 'Account auto-blocked after repeated unauthorized Organizer Desk attempts.'
                  : 'Unauthorized Google account attempted Organizer Desk login.',
              });
              terminateSession('Unauthorized account attempted Organizer Desk login.');
              if (authMountCancelled) return;
              setIsAuthenticated(false);
              setSession(null);
              setOrganizerName('');
              setTeams([]);
              setIsAuthenticating(false);
              setAuthError(
                report.blocked
                  ? 'Access Blocked — Repeated unauthorized attempts detected. This email has been blocked for 24 hours.'
                  : 'Access Denied — This account is not authorized to access the Organizer Desk'
              );
            }
          });
        }
      });
      authSub = data?.subscription;
    }

    loadAttendanceData();
    return () => {
      authSub?.unsubscribe();
    };
  }, []);

  // Lockout countdown timer
  useEffect(() => {
    if (lockoutTimer > 0) {
      const interval = setInterval(() => {
        setLockoutTimer((prev) => {
          if (prev <= 1) return 0;
          return prev - 1;
        });
      }, 1000);
      return () => clearInterval(interval);
    }
  }, [lockoutTimer]);

  // Live OTP rate/hide guard countdown (max 2/min; hides Mail OTP if >5 requests in 15m)
  useEffect(() => {
    if (otpGuard.hidden && loginMode === 'otp') {
      setLoginMode('google');
      setOtpFeedback(null);
      setOtpInput('');
    }
    if (otpGuard.allowed && !otpGuard.hidden) return;
    const timer = window.setInterval(() => {
      const next = getOtpGuardStatus();
      setOtpGuard(next);
      if (next.hidden && loginMode === 'otp') {
        setLoginMode('google');
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpGuard.allowed, otpGuard.hidden, otpGuard.remainingSeconds, loginMode]);

  // Session Time Remaining Calculation (Interval)
  useEffect(() => {
    if (!isAuthenticated || !session) return;

    const updateRemaining = () => {
      const now = Date.now();
      const diffMs = session.expiresAt - now;
      if (diffMs <= 0) {
        handleLockScreen('Session expired after 4 hours');
        return;
      }
      const totalMinutes = Math.floor(diffMs / (60 * 1000));
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      setSessionTimeRemaining(`${hours}h ${minutes.toString().padStart(2, '0')}m`);
    };

    updateRemaining();
    const interval = setInterval(updateRemaining, 30000); // every 30s
    return () => clearInterval(interval);
  }, [isAuthenticated, session]);

  // Inactivity auto-lock guard (10 minutes idle time, synced with global idle logout)
  useEffect(() => {
    if (!isAuthenticated) return;

    let idleTimer: ReturnType<typeof setTimeout>;
    const IDLE_LIMIT = 10 * 60 * 1000; // 10 Minutes
    const lockMsg = 'Desk auto-locked and signed out due to 10 minutes of inactivity for security.';

    const lockNow = () => {
      soundFX.playClick();
      recordGuardEvent({
        severity: 'warning',
        type: 'IDLE_LOCK',
        actor: session?.email,
        source: 'organizer-desk',
        detail: 'Desk auto-locked after 10 minutes of inactivity.',
      });
      terminateSession('Desk auto-locked due to 10 minutes of inactivity');
      broadcastSessionInvalidation('idle_lock');
      void signOutSupabaseAuth();
      setTeams([]);
      setIsAuthenticated(false);
      setSession(null);
      setAuthError(lockMsg);
    };

    const stopCrossTabGuard = installCrossTabSessionGuard((reason) => {
      recordGuardEvent({
        severity: 'warning',
        type: 'CROSS_TAB_LOGOUT',
        actor: session?.email,
        source: 'organizer-desk',
        detail: `Session ended in another tab (${reason}).`,
      });
      terminateSession('Session ended in another browser tab');
      setTeams([]);
      setIsAuthenticated(false);
      setSession(null);
      setAuthError('🔒 Signed out from another tab. Please sign in again.');
    });

    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(lockNow, IDLE_LIMIT);
    };

    const onGlobalIdle = () => lockNow();
    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((evt) => window.addEventListener(evt, resetIdle, { passive: true }));
    window.addEventListener('synora-idle-logout', onGlobalIdle);
    resetIdle();

    return () => {
      stopCrossTabGuard();
      clearTimeout(idleTimer);
      events.forEach((evt) => window.removeEventListener(evt, resetIdle));
      window.removeEventListener('synora-idle-logout', onGlobalIdle);
    };
  }, [isAuthenticated]);

  // Global Keyboard Power Shortcuts Handler
  useEffect(() => {
    if (!isAuthenticated) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInputFocused =
        activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT');

      // 1. Escape: Close modals or unfocus search
      if (e.key === 'Escape') {
        if (isScannerOpen) { stopCameraScanner(); return; }
        if (isDetailModalOpen) { setIsDetailModalOpen(false); return; }
        if (isReceiptModalOpen) { setIsReceiptModalOpen(false); return; }
        if (isAppsScriptModalOpen) { setIsAppsScriptModalOpen(false); return; }
        if (isOrganizersModalOpen) { setIsOrganizersModalOpen(false); return; }
        if (isAuditLogModalOpen) { setIsAuditLogModalOpen(false); return; }
        if (isApiConfigOpen) { setIsApiConfigOpen(false); return; }
        if (isShortcutsModalOpen) { setIsShortcutsModalOpen(false); return; }
        if (isInputFocused) { (activeEl as HTMLElement).blur(); }
        return;
      }

      // 2. Hotkeys with Ctrl or Alt modifiers
      if (e.ctrlKey || e.altKey) {
        if (e.key.toLowerCase() === 'k') {
          e.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
          return;
        }
        if (e.key.toLowerCase() === 's') {
          e.preventDefault();
          void handleSyncSheet(true);
          return;
        }
        if (e.key.toLowerCase() === 'q') {
          if (!canViewAttendance) return;
          e.preventDefault();
          if (isScannerOpen) stopCameraScanner();
          else startCameraScanner();
          return;
        }
        if (e.key.toLowerCase() === 'e') {
          if (!isFullAdmin) return;
          e.preventDefault();
          handleExportCsv();
          return;
        }
        if (e.key.toLowerCase() === 'm') {
          if (!isFullAdmin) return;
          e.preventDefault();
          handleCopyCertificateEmails();
          return;
        }
        if (e.key.toLowerCase() === 'b' && selectedTeamIds.length > 0) {
          if (!canViewAttendance) return;
          e.preventDefault();
          void handleBulkMarkPresent();
          return;
        }
      }

      // 3. Single-key shortcuts when NOT inside an input/textarea
      if (!isInputFocused) {
        if (e.key === '/') {
          e.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
          return;
        }
        if (e.key === '?') {
          e.preventDefault();
          setIsShortcutsModalOpen((prev) => !prev);
          soundFX.playClick();
          return;
        }
        if (e.key === '1') { setActiveTab('all'); soundFX.playClick(); return; }
        if (e.key === '2') { setActiveTab('present'); soundFX.playClick(); return; }
        if (e.key === '3') { setActiveTab('pending'); soundFX.playClick(); return; }
        if (e.key === '4') { setActiveTab('student'); soundFX.playClick(); return; }
        if (e.key === '5') { setActiveTab('faculty'); soundFX.playClick(); return; }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isAuthenticated,
    isScannerOpen,
    isDetailModalOpen,
    isReceiptModalOpen,
    isAppsScriptModalOpen,
    isOrganizersModalOpen,
    isAuditLogModalOpen,
    isApiConfigOpen,
    isShortcutsModalOpen,
    selectedTeamIds
  ]);

  // Auto-Sync background polling
  useEffect(() => {
    if (!isAuthenticated || autoSyncInterval === 'off') return;
    const intervalMs = autoSyncInterval === '30s' ? 30000 : 60000;
    const timer = setInterval(() => {
      void handleSyncSheet(false);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [isAuthenticated, autoSyncInterval]);

  // Network Ping Test
  const handleTestPing = async () => {
    setIsTestingPing(true);
    soundFX.playPamLock();
    try {
      const res = await SynoraApi.measurePing();
      setLatencyInfo({
        latencyMs: res.latencyMs,
        ok: res.ok,
        message: res.message,
        lastTested: new Date().toLocaleTimeString()
      });
      if (res.ok) soundFX.playSuccess();
      else soundFX.playClick();
      logAuditEvent('PING_TEST', `Latency test: ${res.latencyMs}ms (${res.ok ? 'OK' : 'FAIL'})`, res.ok ? 'SUCCESS' : 'WARN', session?.name || organizerName, session?.roleTitle || 'Organizer');
    } catch {
      setLatencyInfo({
        latencyMs: 999,
        ok: false,
        message: 'Ping Failed',
        lastTested: new Date().toLocaleTimeString()
      });
    } finally {
      setIsTestingPing(false);
    }
  };

  // Sound FX Toggle
  const handleToggleSound = () => {
    const muted = soundFX.toggleMute();
    setIsMuted(muted);
    if (!muted) soundFX.playSuccess();
  };

  // Dense View Toggle
  const handleToggleDenseView = () => {
    soundFX.playClick();
    setIsDenseView((prev) => {
      const next = !prev;
      localStorage.setItem('crispr26_dense_view', String(next));
      return next;
    });
  };

  // Bulk Mark Attendance Present
  const handleBulkMarkPresent = async () => {
    if (selectedTeamIds.length === 0) return;
    soundFX.playSuccess();
    try {
      confetti({ particleCount: 90, spread: 70, origin: { y: 0.6 } });
    } catch {}

    const res = await SynoraApi.bulkMarkAttendance(selectedTeamIds, organizerName);
    loadAttendanceData();
    logAuditEvent('BULK_CHECKIN', `Checked in ${res.count} teams`, 'SUCCESS', session?.name || organizerName, session?.roleTitle || 'Organizer');
    setSyncFeedback(`✅ Checked in ${res.count} teams!`);
    setSelectedTeamIds([]);
    setTimeout(() => setSyncFeedback(null), 3500);
  };

  // Bulk Unmark Attendance
  const handleBulkUnmark = async () => {
    if (selectedTeamIds.length === 0) return;
    soundFX.playClick();
    const res = await SynoraApi.bulkUnmarkAttendance(selectedTeamIds);
    loadAttendanceData();
    logAuditEvent('BULK_UNMARK', `Reverted check-in for ${res.count} teams`, 'SUCCESS', session?.name || organizerName, session?.roleTitle || 'Organizer');
    setSyncFeedback(`🔄 Reverted check-in for ${res.count} teams.`);
    setSelectedTeamIds([]);
    setTimeout(() => setSyncFeedback(null), 3500);
  };

  // Bulk Copy Selected Emails
  const handleBulkCopyEmails = () => {
    soundFX.playClick();
    const selectedTeamsList = teams.filter((t) => selectedTeamIds.includes(t.teamId));
    const emails: string[] = [];
    selectedTeamsList.forEach((t) => {
      if (t.leaderEmail) emails.push(t.leaderEmail);
      if (Array.isArray(t.memberDetails)) {
        t.memberDetails.forEach((m) => {
          if (m.email) emails.push(m.email);
        });
      }
    });
    const unique = Array.from(new Set(emails));
    navigator.clipboard.writeText(unique.join(', '));
    setCopiedMails(true);
    setTimeout(() => setCopiedMails(false), 2500);
  };

  // Bulk Export Selected Rows to CSV
  const handleBulkExportCsv = () => {
    soundFX.playClick();
    const selectedTeamsList = teams.filter((t) => selectedTeamIds.includes(t.teamId));
    const csvData = SynoraApi.exportAttendanceCsv(selectedTeamsList);
    const blob = new Blob([csvData], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `CRISPR26_Selected_${selectedTeamsList.length}_Teams_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Toggle Single Row Selection
  const handleToggleSelectRow = (teamId: string) => {
    setSelectedTeamIds((prev) =>
      prev.includes(teamId) ? prev.filter((id) => id !== teamId) : [...prev, teamId]
    );
  };

  // Toggle Select All Visible Rows
  const handleToggleSelectAll = () => {
    if (selectedTeamIds.length === filteredTeams.length && filteredTeams.length > 0) {
      setSelectedTeamIds([]);
    } else {
      setSelectedTeamIds(filteredTeams.map((t) => t.teamId));
    }
  };

  // Print Pass Badge Helper
  const handlePrintBadge = (team: TeamTicket) => {
    soundFX.playClick();
    const esc = (v: unknown): string =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    const printWindow = window.open('', '_blank', 'width=800,height=700');
    if (!printWindow) return;
    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>SYNORA Entry Pass - ${esc(team.teamId)}</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px; color: #111; }
            .card { border: 2px solid #000; border-radius: 16px; padding: 24px; max-width: 500px; margin: 0 auto; }
            .header { text-align: center; border-bottom: 2px solid #333; padding-bottom: 12px; margin-bottom: 16px; }
            .title { font-size: 20px; font-weight: 800; text-transform: uppercase; }
            .subtitle { font-size: 12px; color: #555; }
            .row { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 13px; }
            .label { color: #666; font-weight: 600; }
            .value { font-weight: 700; }
            .tag { display: inline-block; padding: 4px 10px; background: #e0f2fe; color: #0369a1; border-radius: 6px; font-weight: 800; font-size: 14px; }
            .footer { text-align: center; font-size: 10px; color: #777; margin-top: 16px; border-top: 1px dashed #aaa; padding-top: 10px; }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="header">
              <div class="title">SYNORA Workshop</div>
              <div class="subtitle">SIMATS Engineering · Department of Medical Biotechnology (Sponsored by IET)</div>
              <div style="margin-top:8px;"><span class="tag">${esc(team.teamId)}</span></div>
            </div>
            <div class="row"><span class="label">Team / Delegate:</span><span class="value">${esc(team.teamName)}</span></div>
            <div class="row"><span class="label">Team Leader:</span><span class="value">${esc(team.leaderName)}</span></div>
            <div class="row"><span class="label">Mobile:</span><span class="value">${esc(team.leaderPhone || 'N/A')}</span></div>
            <div class="row"><span class="label">Email:</span><span class="value">${esc(team.leaderEmail)}</span></div>
            <div class="row"><span class="label">College:</span><span class="value">${esc(team.college)}</span></div>
            <div class="row"><span class="label">Category:</span><span class="value">${esc(String(team.participantCategory || 'student').toUpperCase())} TIER</span></div>
            <div class="row"><span class="label">Venue:</span><span class="value">RB Seminar Hall</span></div>
            <div class="row"><span class="label">Status:</span><span class="value">${team.checkedIn ? 'PRESENT (VERIFIED)' : 'REGISTERED DELEGATE'}</span></div>
            <div class="footer">Please present this pass badge at the registration desk for verification.</div>
          </div>
        </body>
      </html>
    `);
    printWindow.document.close();
    setTimeout(() => {
      try {
        printWindow.focus();
        printWindow.print();
      } catch {}
    }, 150);
  };

  const loadAttendanceData = () => {
    const data = SynoraApi.getAllTeams();
    setTeams([...data]);
  };

  // Sync latest registration & attendance records from Google Sheet
  const handleSyncSheet = async (showNotification = true) => {
    setIsSyncing(true);
    if (showNotification) soundFX.playClick();

    try {
      const res = await SynoraApi.syncWithGoogleSheet();
      setTeams([...res.teams]);
      if (showNotification) {
        if (res.success) {
          soundFX.playSuccess();
          setSyncFeedback(`✅ ${res.message}`);
          logAuditEvent('SYNC_SHEET', res.message, 'SUCCESS', session?.name || organizerName, session?.roleTitle || 'Organizer');
        } else {
          setSyncFeedback(`ℹ️ ${res.message}`);
        }
      }
    } catch {
      if (showNotification) {
        setSyncFeedback('⚠️ Connection timeout syncing with Google Sheets.');
      }
    } finally {
      setIsSyncing(false);
      if (showNotification) {
        setTimeout(() => setSyncFeedback(null), 3500);
      }
    }
  };

  // Save custom Apps Script Web App URL
  const handleSaveApiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    soundFX.playClick();
    SynoraApi.setScriptUrl(apiConfigUrl);
    setApiConfigSaved(true);
    logAuditEvent('CONFIG_UPDATE', 'Updated Google Sheets integration URL', 'SUCCESS', session?.name || organizerName, session?.roleTitle || 'Organizer');
    await handleSyncSheet(true);
    setTimeout(() => {
      setApiConfigSaved(false);
      setIsApiConfigOpen(false);
    }, 1500);
  };

  // Reset Apps Script URL to default
  const handleResetApiUrl = () => {
    soundFX.playClick();
    SynoraApi.setScriptUrl('');
    setApiConfigUrl(SynoraApi.getScriptUrl());
    setApiConfigSaved(true);
    setTimeout(() => setApiConfigSaved(false), 2000);
  };

  // Load and refresh authorized organizers list
  const refreshOrganizersList = () => {
    setAuthorizedOrganizersList(getAllAuthorizedOrganizers());
  };

  useEffect(() => {
    refreshOrganizersList();
  }, []);

  const refreshHumanChallenge = async () => {
    try {
      const ch = await generateAntiAgentChallenge();
      setHumanChallenge(ch);
      setChallengeAnswer('');
    } catch {}
  };

  useEffect(() => {
    if (!isAuthenticated) {
      void refreshHumanChallenge();
    }
  }, [isAuthenticated]);

  // Send 6-Digit Code to Authorized Gmail (Anti-AI Agent & Whitelist Guarded)
  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanEmail = emailInput.trim().toLowerCase();
    if (!cleanEmail) {
      setAuthError('Please enter your organizer email address.');
      return;
    }

    // Anti-AI Agent / Bot Proof-of-Humanity Verification Check
    if (!isHumanVerified && humanChallenge) {
      const isPassed = await verifyAntiAgentChallenge(challengeAnswer, humanChallenge);
      if (!isPassed) {
        soundFX.playClick();
        setAuthError('🛡️ Anti-Agent Verification failed. Please answer the Human Verification Check accurately.');
        void refreshHumanChallenge();
        return;
      }
      setIsHumanVerified(true);
    }

    setIsSendingOtp(true);
    setAuthError(null);
    const keepExistingPrompt = Boolean(otpFeedback);
    if (!keepExistingPrompt) {
      setOtpFeedback(null);
    }
    soundFX.playClick();

    // Always delegate authorization strictly to the server-side Apps Script `sendadminotp`
    // handler (never pre-block non-primary organizers against signed-out localStorage cache).
    try {
      const res = await sendOtpToAuthorizedEmail(cleanEmail, SynoraApi.getScriptUrl());
      const nextGuard = getOtpGuardStatus();
      setOtpGuard(nextGuard);
      if (res.success) {
        soundFX.playSuccess();
        setLoginMode('otp');
        setOtpFeedback(res.message);
        setOtpInput('');
      } else {
        soundFX.playClick();
        if (res.locked || nextGuard.hidden) {
          setLoginMode('google');
          setOtpFeedback(null);
          setOtpInput('');
        }
        setAuthError(res.message);
      }
    } catch (err) {
      setOtpGuard(getOtpGuardStatus());
      setAuthError('Could not connect to the email verification service.');
    } finally {
      setIsSendingOtp(false);
    }
  };

  // Verify 6-Digit Email Code
  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockoutTimer > 0) return;

    if (!otpInput.trim()) {
      setAuthError('Please enter the 6-digit login code sent to your Gmail.');
      return;
    }

    setAuthError(null);
    setIsAuthenticating(true);

    try {
      const res = await verifyEmailOtp(emailInput.trim(), otpInput.trim(), SynoraApi.getScriptUrl());
      if (res.success && res.session) {
        soundFX.playSuccess();
        try {
          confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
        } catch {}
        setSession(res.session);
        setIsAuthenticated(true);
        setOrganizerName(res.session.name);
        setOtpInput('');
        setOtpFeedback(null);
        void handleSyncSheet(false);
      } else {
        soundFX.playClick();
        setAuthError(res.error || 'Incorrect 6-digit login code.');
      }
    } catch (err) {
      setAuthError('Error verifying code. Please try again.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  // Chief Organizer Access Check (Strictly server-verified primary admin email — never display name)
  const isStrictOwner =
    Boolean(session?.serverVerified) && isPrimaryAdmin(session?.email);

  const handleUnlockSelectedTeamPS = async (teamId: string) => {
    setBusyDetailAction(true);
    setDetailFeedback(null);
    const res = await unlockProblemStatement(session?.email || '', teamId);
    setBusyDetailAction(false);
    setDetailFeedback(res.message);
    if (res.ok) {
      setTeams((prev) =>
        prev.map((item) =>
          item.teamId === teamId
            ? {
                ...item,
                problemStatementLocked: false,
                problemStatement: undefined,
                problemStatementCode: undefined,
              }
            : item
        )
      );
      setSelectedTeam((prev) =>
        prev && prev.teamId === teamId
          ? {
              ...prev,
              problemStatementLocked: false,
              problemStatement: undefined,
              problemStatementCode: undefined,
            }
          : prev
      );
    }
  };

  const handleResendRegistrationEmail = async (
    team: TeamTicket
  ): Promise<{ ok: boolean; message: string }> => {
    setDetailFeedback(null);
    const edgeRes = await resendRegistrationConfirmationEmail(team.teamId);
    if (edgeRes.ok) {
      soundFX.playSuccess();
      setSyncFeedback(`✉️ ${edgeRes.message}`);
      setDetailFeedback(edgeRes.message);
      setTimeout(() => setSyncFeedback(null), 5000);
      return { ok: true, message: edgeRes.message };
    }
    // If logged in via legacy Apps Script OTP token, fall back directly to Code.gs MailApp/GmailApp
    if (session?.token && session.authProvider !== 'supabase') {
      const gasRes = await SynoraApi.resendConfirmationEmail(team.teamId, session.token);
      if (gasRes.success) {
        soundFX.playSuccess();
        setSyncFeedback(`✉️ ${gasRes.message}`);
        setDetailFeedback(gasRes.message);
        setTimeout(() => setSyncFeedback(null), 5000);
        return { ok: true, message: gasRes.message };
      }
      setDetailFeedback(gasRes.message || edgeRes.message);
      return { ok: false, message: gasRes.message || edgeRes.message };
    }
    setDetailFeedback(edgeRes.message);
    return { ok: false, message: edgeRes.message };
  };

  const handleToggleRegistrationEditAccess = async (team: TeamTicket) => {
    const nextUnlocked = !Boolean(team.registrationEditUnlocked);
    setBusyDetailAction(true);
    setDetailFeedback(null);
    const res = await setTeamRegistrationEditAccess(team.teamId, nextUnlocked);
    setBusyDetailAction(false);
    setDetailFeedback(res.message);
    if (res.ok) {
      setTeams((prev) =>
        prev.map((item) =>
          item.teamId === team.teamId ? { ...item, registrationEditUnlocked: nextUnlocked } : item
        )
      );
      setSelectedTeam((prev) =>
        prev && prev.teamId === team.teamId ? { ...prev, registrationEditUnlocked: nextUnlocked } : prev
      );
    }
  };

  const handleOpenPrivateDoc = async (bucket: StorageBucket, rawPathOrUrl: string, label: string) => {
    const clean = (rawPathOrUrl || '').trim();
    if (!clean) return;
    setDetailFeedback(null);

    // Already a full external URL (e.g., Google Drive link) — open directly
    if (/^https?:\/\//i.test(clean)) {
      window.open(clean, '_blank', 'noopener,noreferrer');
      return;
    }

    setOpeningDocLabel(label);
    try {
      const signed = await getSignedStorageUrl(bucket, clean, 300);
      if (!signed.ok || !signed.url) {
        setDetailFeedback(
          `Could not open ${label}: ${signed.message || 'Please run migration 009_staff_read_receipts.sql in Supabase SQL Editor and ensure you are signed in as Admin.'}`
        );
        return;
      }
      const isPdf = /\.pdf(\?|$)/i.test(clean);
      setPrivateDocPreview({ label, url: signed.url, isPdf });
    } finally {
      setOpeningDocLabel(null);
    }
  };

  const handleConfirmDeleteTeam = async () => {
    if (!teamToDelete) return;
    const target = teamToDelete;
    setIsDeletingTeam(true);
    setSyncFeedback(null);

    const sbRes = await deleteTeamRegistrationInSupabase({
      teamId: target.teamId,
      teamName: target.teamName,
      paymentScreenshotUrl: target.paymentScreenshotUrl,
      collegeIdCardUrl: target.collegeIdCardUrl,
    });

    if (!sbRes.ok) {
      setIsDeletingTeam(false);
      setDetailFeedback(sbRes.message);
      setSyncFeedback(`❌ Delete failed: ${sbRes.message}`);
      setTimeout(() => setSyncFeedback(null), 5000);
      return;
    }

    // Remove from local caches & blocklist so Sheet sync cannot resurrect it
    SynoraApi.removeTicketFromCache(target.teamId);

    // Best-effort Google Sheet row deletion (succeeds once updated Code.gs is redeployed)
    let sheetNote = '';
    if (session?.token) {
      const sheetRes = await SynoraApi.deleteTeamFromSheet(target.teamId, session.token);
      if (sheetRes.success) {
        sheetNote = ' (Also removed from Google Sheets.)';
      } else {
        sheetNote = ' (Removed from Supabase & portal; remove the row in Google Sheets manually if Apps Script is not redeployed yet.)';
      }
    } else {
      sheetNote = ' (Removed from Supabase & portal; remove the row in Google Sheets manually if still listed.)';
    }

    setTeams((prev) => prev.filter((item) => String(item?.teamId || '').toUpperCase() !== String(target?.teamId || '').toUpperCase()));
    setSelectedTeamIds((prev) => prev.filter((id) => String(id || '').toUpperCase() !== String(target?.teamId || '').toUpperCase()));
    if (selectedTeam && String(selectedTeam?.teamId || '').toUpperCase() === String(target?.teamId || '').toUpperCase()) {
      setIsDetailModalOpen(false);
      setSelectedTeam(null);
    }
    setTeamToDelete(null);
    setIsDeletingTeam(false);
    logAuditEvent(
      'TEAM_DELETED',
      `Permanently deleted registration "${target.teamName}" (${target.teamId})`,
      'ALERT',
      session?.name || organizerName,
      session?.roleTitle || 'Admin'
    );
    setSyncFeedback(`🗑️ Deleted "${target.teamName}" (${target.teamId}).${sheetNote}`);
    setTimeout(() => setSyncFeedback(null), 6500);
  };

  const isChiefAdmin =
    Boolean(session?.serverVerified) &&
    (session?.email?.toLowerCase().trim() === PRIMARY_ADMIN_EMAIL || session?.role === 'superadmin');

  // Role-Based Access Control (RBAC)
  const effectiveRole = isChiefAdmin ? 'superadmin' : session?.role || 'coordinator';
  const isFullAdmin = effectiveRole === 'superadmin';
  const isJudge = effectiveRole === 'judge';
  const canViewAttendance = isFullAdmin || effectiveRole === 'coordinator' || effectiveRole === 'reception';
  const canViewJudging = isFullAdmin || effectiveRole === 'coordinator' || effectiveRole === 'verifier' || isJudge;
  const canEditJudging = isFullAdmin || isJudge;
  const canViewCertificates = isFullAdmin || effectiveRole === 'verifier';
  const canBulkMailCertificates = isFullAdmin;
  const canViewAnalytics = isFullAdmin || effectiveRole === 'coordinator';
  const canViewInbox = isFullAdmin || effectiveRole === 'coordinator';

  useEffect(() => {
    if ((effectiveRole === 'verifier' || isJudge) && !canViewAttendance && activeTab === 'all') {
      setActiveTab('judging');
    }
  }, [effectiveRole, isJudge, canViewAttendance]);

  // Lightweight live online counter pill for Admin (skipped on 'live' and 'setup' tabs to avoid duplicate polling)
  useEffect(() => {
    if (!isChiefAdmin || !isAuthenticated || activeTab === 'live' || activeTab === 'setup') return;
    let active = true;
    const poll = () => {
      if (document.hidden) return;
      void fetchActiveSessions(300).then((snap) => {
        if (!active || !snap.ok) return;
        setLiveBadge({
          total: snap.summary.totalActive || snap.sessions.length,
          paymentRisk: snap.summary.onPaymentStep || 0,
        });
      });
    };
    poll();
    const t = setInterval(poll, 30000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [isChiefAdmin, isAuthenticated, activeTab]);

  // Lightweight background sync queue health monitor for Chief Admin (0 extra load when hidden)
  useEffect(() => {
    if (!isChiefAdmin || !isAuthenticated) return;
    let active = true;
    const pollQueue = () => {
      if (document.hidden) return;
      void fetchRegistrationSyncQueueStats(false).then((st) => {
        if (active && st.ok) setSyncQueueStats(st);
      });
    };
    pollQueue();
    const t = setInterval(pollQueue, 60_000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [isChiefAdmin, isAuthenticated]);

  // Lightweight open support ticket badge for Admin & Coordinator
  useEffect(() => {
    if (!canViewInbox || !isAuthenticated || activeTab === 'inbox') return;
    let active = true;
    const poll = () => {
      if (document.hidden) return;
      void getSupportTicketBadge().then((res) => {
        if (!active || !res.ok) return;
        setInboxBadge({ open: res.openCount, urgent: res.urgentCount });
      });
    };
    poll();
    const t = setInterval(poll, 30000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [canViewInbox, isAuthenticated, activeTab]);

  // Add Authorized Organizer (Restricted to Chief Organizer only)
  const handleAddNewOrganizer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isChiefAdmin) {
      alert('Access Restricted: Only the Chief Organizer has permission to add new organizer accounts.');
      return;
    }
    if (!newOrgEmail.trim() || !newOrgName.trim()) return;

    const cleanEmail = newOrgEmail.trim().toLowerCase();
    const sbRoleMap: Record<typeof newOrgRole, AccessRole> = {
      superadmin: 'admin',
      coordinator: 'coordinator',
      reception: 'reception',
      verifier: 'verifier',
      judge: 'judge',
    };

    const res = await grantAccess(session?.email || '', cleanEmail, sbRoleMap[newOrgRole]);
    if (!res.ok) {
      alert(`Failed to save to Supabase: ${res.message}`);
      return;
    }

    soundFX.playSuccess();
    addAuthorizedOrganizer({
      email: cleanEmail,
      name: newOrgName.trim(),
      role: newOrgRole,
      roleTitle:
        newOrgRole === 'superadmin'
          ? 'Faculty Admin & Lead'
          : newOrgRole === 'coordinator'
          ? 'Student Event Coordinator'
          : newOrgRole === 'reception'
          ? 'Reception & QR Desk'
          : newOrgRole === 'judge'
          ? 'Event Jury & Judge'
          : 'Certificate Verifier',
      department: newOrgDept.trim() || 'SIMATS Engineering'
    });

    setNewOrgEmail('');
    setNewOrgName('');
    setAuthorizedOrganizersList(getAllAuthorizedOrganizers());
  };

  // Remove Authorized Organizer (Restricted to Chief Organizer only)
  const handleRemoveOrganizer = async (email: string) => {
    if (!isChiefAdmin) {
      alert('Access Restricted: Only the Chief Organizer has permission to remove organizer accounts.');
      return;
    }
    soundFX.playClick();
    const res = await revokeAccess(session?.email || '', email);
    if (!res.ok) {
      alert(`Failed to remove from Supabase: ${res.message}`);
      return;
    }
    removeAuthorizedOrganizer(email);
    setAuthorizedOrganizersList((prev) => prev.filter((o) => o.email.toLowerCase() !== email.toLowerCase()));
  };

  const handleLockScreen = (reason = 'Desk locked') => {
    soundFX.playClick();
    terminateSession(reason);
    broadcastSessionInvalidation('desk_locked');
    void signOutSupabaseAuth();
    setTeams([]);
    setIsAuthenticated(false);
    setSession(null);
    setAuthError('🔒 Desk locked. Please log in to resume.');
  };

  const handleLogout = () => {
    soundFX.playClick();
    recordGuardEvent({
      severity: 'info',
      type: 'LOGOUT',
      actor: session?.email,
      source: 'organizer-desk',
      detail: 'Organizer logged out manually.',
    });
    terminateSession('Organizer clicked logout');
    broadcastSessionInvalidation('organizer_logout');
    void signOutSupabaseAuth();
    setTeams([]);
    setIsAuthenticated(false);
    setSession(null);
    setAuthError(null);
  };

  const handleOpenAuditLogs = () => {
    soundFX.playClick();
    setAuditLogs(getAuditLogs());
    setIsAuditLogModalOpen(true);
  };

  // Core QR Processing logic (handles Camera, Image File, and In-Modal Manual Lookup)
  const handleProcessScannedCode = async (decodedText: string) => {
    const raw = (decodedText || '').trim();
    if (!raw) return;

    const now = Date.now();
    if (raw === lastScannedCodeRef.current && now - lastScannedTimeRef.current < 2500) {
      return;
    }
    lastScannedCodeRef.current = raw;
    lastScannedTimeRef.current = now;

    try {
      const extractedId = extractTeamIdFromQr(raw);
      setScanFeedback(`🔍 Checking Pass "${extractedId || raw}"...`);

      // 1. Lookup in local roster first
      const all = SynoraApi.getAllTeams();
      let hit: TeamTicket | null | undefined = all.find(
        (t) =>
          String(t?.teamId || '').toUpperCase() === String(extractedId || '').toUpperCase() ||
          t.leaderEmail.toLowerCase() === extractedId.toLowerCase() ||
          t.teamName.toLowerCase() === extractedId.toLowerCase() ||
          (t.leaderPhone && t.leaderPhone.replace(/\D/g, '') === extractedId.replace(/\D/g, ''))
      );

      // 2. NEVER trust unverified offline QR JSON payloads.
      //    If signed v3 QR token, go straight to authoritative server verification below.
      const isSignedV3 = isSignedQrV3Payload(raw) || raw.toUpperCase().startsWith('SYN26Q3.');

      // 3. If not found in local memory, query authoritative backend live
      if (!hit) {
        hit = await SynoraApi.getTicket(extractedId);
      }

      if (hit) {
        // Cross-desk live duplicate check BEFORE marking attendance (never overwrite original timestamp/verifier!)
        let liveTicket: TeamTicket = hit;
        try {
          const fresh = await fetchTeamStatusFromSupabase(hit.teamId);
          if (fresh) {
            liveTicket = { ...hit, ...fresh };
          }
        } catch {}

        const wasAlreadyCheckedIn = Boolean(liveTicket.checkedIn);
        const originalCheckinTime = liveTicket.checkinTime;
        const originalVerifiedBy = liveTicket.verifiedBy;
        let initialTicket: TeamTicket = liveTicket;

        if (!wasAlreadyCheckedIn || isSignedV3) {
          const res = await SynoraApi.markAttendance(isSignedV3 ? raw : liveTicket.teamId, organizerName);
          if (!res.success) {
            soundFX.playWarning();
            setScanFeedback(`❌ Check-in rejected: ${res.message}`);
            return;
          }
          loadAttendanceData();
          initialTicket = {
            ...liveTicket,
            ...(res.ticket || {}),
            checkedIn: true,
            checkinTime: res.ticket?.checkinTime || originalCheckinTime || new Date().toISOString(),
            verifiedBy: res.ticket?.verifiedBy || originalVerifiedBy || organizerName,
          };
        }

        const priorTeamScans = sessionScanHistory.filter(
          (s) => String(s?.teamId || '').toUpperCase() === String(initialTicket?.teamId || '').toUpperCase()
        ).length;
        const scanNumber = wasAlreadyCheckedIn ? Math.max(2, priorTeamScans + 1) : 1;

        const initialCoDelegates =
          Array.isArray(initialTicket.memberDetails) && initialTicket.memberDetails.length > 0
            ? initialTicket.memberDetails.length
            : Array.isArray(initialTicket.members)
              ? initialTicket.members.length
              : 0;

        setLastScannedTeam(initialTicket);
        setLastScannedAlreadyCheckedIn(wasAlreadyCheckedIn);
        setLastScannedMeta({
          scanNumber,
          originalCheckinTime: wasAlreadyCheckedIn ? originalCheckinTime : initialTicket.checkinTime,
          originalVerifiedBy: wasAlreadyCheckedIn ? originalVerifiedBy : initialTicket.verifiedBy,
        });
        setLoadingLastScannedDetails(true);

        void fetchTeamProofsFromSupabase(initialTicket.teamId)
          .then((proofs) => {
            if (!proofs) return;
            setLastScannedTeam((prev) => {
              if (!prev || prev.teamId !== initialTicket.teamId) return prev;
              const mergedMembers =
                proofs.memberDetails && proofs.memberDetails.length > 0
                  ? proofs.memberDetails
                  : prev.memberDetails;
              const mergedCount =
                1 +
                (mergedMembers && mergedMembers.length > 0
                  ? mergedMembers.length
                  : Array.isArray(prev.members)
                    ? prev.members.length
                    : 0);
              setSessionScanHistory((hist) =>
                hist.map((s) => (s.teamId === prev.teamId ? { ...s, memberCount: mergedCount } : s))
              );
              return {
                ...prev,
                paymentScreenshotUrl: proofs.paymentScreenshotUrl || prev.paymentScreenshotUrl,
                paymentScreenshotBase64: proofs.paymentScreenshotBase64 || prev.paymentScreenshotBase64,
                addonFeeAmount: proofs.addonFeeAmount ?? prev.addonFeeAmount,
                addonTxnId: proofs.addonTxnId || prev.addonTxnId,
                addonPaymentScreenshotUrl: proofs.addonPaymentScreenshotUrl || prev.addonPaymentScreenshotUrl,
                paymentHistory: proofs.paymentHistory || prev.paymentHistory,
                collegeIdCardUrl: proofs.collegeIdCardUrl || prev.collegeIdCardUrl,
                collegeIdCardBase64: proofs.collegeIdCardBase64 || prev.collegeIdCardBase64,
                memberDetails: mergedMembers,
              };
            });
          })
          .finally(() => setLoadingLastScannedDetails(false));

        setSessionScanHistory((prev) => [
          {
            teamId: initialTicket.teamId,
            teamName: initialTicket.teamName,
            time: new Date().toLocaleTimeString(),
            timestamp: Date.now(),
            memberCount: 1 + initialCoDelegates,
            alreadyCheckedIn: wasAlreadyCheckedIn,
            scanNumber,
          },
          ...prev.slice(0, 19),
        ]);

        if (wasAlreadyCheckedIn) {
          soundFX.playWarning();
          try {
            navigator.vibrate?.([120, 60, 120]);
          } catch {}
          setScanFeedback(
            `⚠️ Attendance Already Marked! Your team attendance is already marked (${initialTicket.teamName} · Scan #${scanNumber})`
          );
          void notifyAdminEvent({
            eventType: 'duplicate_scan',
            title: `⚠️ Duplicate Scan #${scanNumber}: ${initialTicket.teamId}`,
            summary: `Team "${initialTicket.teamName}" was scanned again by ${organizerName}.\nOriginally marked by: ${originalVerifiedBy || '—'}\nOriginal time: ${originalCheckinTime || '—'}`,
            replyTo: session?.email || undefined,
          });
        } else {
          soundFX.playSuccess();
          try {
            navigator.vibrate?.(60);
          } catch {}
          setScanFeedback(
            `✅ Your team attendance is marked! ${initialTicket.teamName} (${initialTicket.teamId})`
          );
          void notifyAdminEvent({
            eventType: 'attendance_marked',
            title: `✓ Attendance Marked: ${initialTicket.teamId}`,
            summary: `Team "${initialTicket.teamName}" (${1 + initialCoDelegates} delegates) checked in by ${organizerName}.`,
            replyTo: session?.email || undefined,
          });
          try {
            confetti({ particleCount: 75, spread: 60, origin: { y: 0.5 } });
          } catch {}
        }

        setTimeout(() => {
          lastScannedCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 80);

        if (!isKioskMode) {
          setSelectedTeam(initialTicket);
          setIsDetailModalOpen(true);
          await stopCameraScanner();
        }
      } else {
        soundFX.playWarning();
        setLastScannedTeam(null);
        setLastScannedAlreadyCheckedIn(false);
        setLastScannedMeta(null);
        setScanFeedback(`⚠️ Scanned ID "${extractedId}" not found in registered records.`);
      }
    } catch (err) {
      console.error('Scan processing error:', err);
      setScanFeedback('⚠️ Error reading pass data. Try searching manually.');
    }
  };

  // Launch Pro Camera QR Scanner directly (Zero default html5-qrcode clutter)
  const startCameraScanner = async (facingOverride?: unknown) => {
    soundFX.playClick();
    setIsScannerOpen(true);
    setScanFeedback(null);
    setLastScannedTeam(null);
    setLastScannedAlreadyCheckedIn(false);
    setLastScannedMeta(null);
    setCameraError(null);
    setIsCameraActive(false);

    const facing: 'environment' | 'user' =
      typeof facingOverride === 'string' && (facingOverride === 'environment' || facingOverride === 'user')
        ? facingOverride
        : cameraFacingMode;

    setTimeout(async () => {
      try {
        if (qrScannerRef.current) {
          try {
            if (qrScannerRef.current.isScanning) {
              await qrScannerRef.current.stop();
            }
            qrScannerRef.current.clear();
          } catch {}
          qrScannerRef.current = null;
        }

        const { Html5Qrcode: Html5QrcodeLib } = await import('html5-qrcode');
        const scanner = new Html5QrcodeLib('organizer-qr-reader');
        qrScannerRef.current = scanner;

        const config = {
          fps: 20,
          qrbox: { width: 250, height: 250 },
          aspectRatio: 1.0
        };

        await scanner.start(
          { facingMode: facing },
          config,
          (decodedText) => {
            void handleProcessScannedCode(decodedText);
          },
          () => {} // suppress per-frame no-code scan ticks
        );

        setIsCameraActive(true);
      } catch (e: any) {
        console.error('Camera Scanner start error:', e);
        setCameraError(
          e?.message ||
          'Camera access not available. Please allow camera permissions or upload a QR image screenshot.'
        );
        setIsCameraActive(false);
      }
    }, 150);
  };

  const stopCameraScanner = async () => {
    soundFX.playClick();
    if (qrScannerRef.current) {
      try {
        if (qrScannerRef.current.isScanning) {
          await qrScannerRef.current.stop();
        }
        qrScannerRef.current.clear();
      } catch (err) {
        console.error('Error stopping scanner:', err);
      }
      qrScannerRef.current = null;
    }
    setIsCameraActive(false);
    setIsScannerOpen(false);
  };

  const handleToggleCameraFacing = async () => {
    soundFX.playClick();
    const newFacing = cameraFacingMode === 'environment' ? 'user' : 'environment';
    setCameraFacingMode(newFacing);
    if (isScannerOpen) {
      await startCameraScanner(newFacing);
    }
  };

  const scanQrImageFile = async (file: File) => {
    soundFX.playClick();
    setScanFeedback('🔍 Analyzing QR image (7-pass decoder)...');

    try {
      const decodedResult = await decodeQrFromImageFile(file);
      if (decodedResult) {
        await handleProcessScannedCode(decodedResult);
      } else {
        setScanFeedback('⚠️ Could not decode QR code from this image. Please ensure the QR code is clearly visible.');
      }
    } catch (err: any) {
      console.error('Error reading QR image:', err);
      setScanFeedback(err?.message || '⚠️ No valid QR code detected in the image.');
    }
  };

  useEffect(() => {
    if (!isScannerOpen) return;

    const handlePaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            const pastedFile = new File([blob], 'pasted-qr.png', { type: item.type || 'image/png' });
            await scanQrImageFile(pastedFile);
            return;
          }
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [isScannerOpen]);

  const handleScanImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      await scanQrImageFile(file);
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // Quick Manual Check-in / ID Lookup
  const handleLiveDbSearch = async (rawQuery: string) => {
    const clean = rawQuery.trim();
    if (!clean) return;
    setIsSearchingLive(true);
    setSyncFeedback(`Searching live Supabase database for "${clean}"...`);
    try {
      const found = await searchTeamsInSupabase(clean, 30);
      if (found.length > 0) {
        setTeams((prev) => {
          const map = new Map<string, TeamTicket>();
          prev.forEach((t) => { const k = String(t?.teamId || '').toUpperCase(); if (k) map.set(k, t); });
          found.forEach((t) => {
            const key = String(t?.teamId || '').toUpperCase();
            if (!key) return;
            const existing = map.get(key);
            map.set(key, existing ? { ...existing, ...t, checkedIn: Boolean(t.checkedIn || existing.checkedIn) } : t);
          });
          return Array.from(map.values());
        });
        setActiveTab('all');
        setCollegeFilter('all');
        setSyncFeedback(`Found ${found.length} matching team(s) in live database.`);
        soundFX.playSuccess();
      } else {
        setSyncFeedback(`No team matched "${clean}" in live database. Try partial name, phone, or Pass ID.`);
      }
    } catch {
      setSyncFeedback('Live database search timed out — please retry in a moment.');
    } finally {
      setIsSearchingLive(false);
    }
  };

  const handleQuickLookup = async (queryText: string) => {
    const cleanId = extractTeamIdFromQr(queryText).trim();
    if (!cleanId) return;

    soundFX.playClick();
    setIsSearchingLive(true);

    try {
      const qLower = cleanId.toLowerCase();
      const qCompact = cleanId.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const qDigits = cleanId.replace(/\D/g, '');
      const qPhoneTail = qDigits.length >= 6 ? qDigits.slice(-10) : '';

      // Search merged React state first (includes Supabase-only + Google Sheet teams), then local cache
      const pool = teams.length > 0 ? teams : SynoraApi.getAllTeams();
      let hit: TeamTicket | null | undefined = pool.find((t) => {
        const tIdCompact = (t.teamId || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const tPhoneDigits = (t.leaderPhone || '').replace(/\D/g, '');
        const tPhoneTail = tPhoneDigits.length >= 6 ? tPhoneDigits.slice(-10) : '';
        return (
          tIdCompact === qCompact ||
          (t.leaderEmail || '').toLowerCase() === qLower ||
          (t.teamName || '').toLowerCase() === qLower ||
          (qPhoneTail !== '' && tPhoneTail !== '' && tPhoneTail === qPhoneTail)
        );
      });

      if (!hit) {
        hit = await SynoraApi.getTicket(cleanId);
      }
      if (!hit) {
        const liveMatches = await searchTeamsInSupabase(cleanId, 5);
        if (liveMatches.length === 1) {
          hit = liveMatches[0];
        } else if (liveMatches.length > 1) {
          setTeams((prev) => {
            const map = new Map<string, TeamTicket>();
            prev.forEach((t) => { const k = String(t?.teamId || '').toUpperCase(); if (k) map.set(k, t); });
            liveMatches.forEach((t) => { const k = String(t?.teamId || '').toUpperCase(); if (k) map.set(k, t); });
            return Array.from(map.values());
          });
          setActiveTab('all');
          setCollegeFilter('all');
          setSyncFeedback(`Found ${liveMatches.length} teams matching "${cleanId}". Select the exact row below.`);
          return;
        }
      }

      if (hit) {
        const liveStatus = isSupabaseConfigured ? await fetchTeamStatusFromSupabase(hit.teamId) : null;
        if (liveStatus && liveStatus.checkedIn) {
          setSelectedTeam({
            ...hit,
            checkedIn: true,
            checkinTime: liveStatus.checkinTime || hit.checkinTime,
            verifiedBy: liveStatus.verifiedBy || hit.verifiedBy,
          });
          setIsDetailModalOpen(true);
          setSyncFeedback(`Already checked in! Team ${hit.teamName} was verified earlier.`);
          return;
        }
        const actorLabel = session?.name || session?.email || organizerName;
        const res = await SynoraApi.markAttendance(hit.teamId, actorLabel);
        if (!res.success) {
          soundFX.playWarning();
          setSyncFeedback(`❌ Check-in rejected: ${res.message}`);
          return;
        }
        soundFX.playSuccess();
        loadAttendanceData();
        setSelectedTeam(res.ticket || hit);
        setIsDetailModalOpen(true);
        try {
          confetti({ particleCount: 80, spread: 60, origin: { y: 0.5 } });
        } catch {}
      } else {
        setSyncFeedback(`No exact match for "${cleanId}". Try clearing filters or checking spelling.`);
      }
    } catch (e) {
      console.error('Quick lookup error:', e);
      setSyncFeedback('Lookup experienced a network hiccup — please try again.');
    } finally {
      setIsSearchingLive(false);
    }
  };

  // Toggle Attendance Check-in for a team (authoritative backend confirmation required)
  const toggleAttendance = async (team: TeamTicket) => {
    soundFX.playClick();
    if (team.checkedIn) {
      const res = await SynoraApi.unmarkAttendance(team.teamId);
      if (!res.success) {
        soundFX.playWarning();
        setSyncFeedback(`❌ ${res.message}`);
        return;
      }
      loadAttendanceData();
      if (selectedTeam && selectedTeam.teamId === team.teamId && res.ticket) {
        setSelectedTeam({ ...res.ticket });
      }
    } else {
      const res = await SynoraApi.markAttendance(team.teamId, organizerName);
      if (!res.success) {
        soundFX.playWarning();
        setSyncFeedback(`❌ ${res.message}`);
        return;
      }
      loadAttendanceData();
      soundFX.playSuccess();
      try {
        confetti({ particleCount: 70, spread: 60, origin: { y: 0.6 } });
      } catch {}
      if (selectedTeam && selectedTeam.teamId === team.teamId && res.ticket) {
        setSelectedTeam({ ...res.ticket });
      }
    }
  };

  // Export Attendance CSV for Certificates
  const handleExportCsv = () => {
    soundFX.playClick();
    const csvData = SynoraApi.exportAttendanceCsv(teams);
    const blob = new Blob([csvData], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `CRISPR26_Present_Attendance_Register_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Copy Email List of Present Delegates
  const handleCopyCertificateEmails = () => {
    soundFX.playClick();
    const presentTeams = teams.filter((t) => t.checkedIn);
    const emailList: string[] = [];

    presentTeams.forEach((t) => {
      if (t.leaderEmail) emailList.push(t.leaderEmail);
      if (Array.isArray(t.memberDetails)) {
        t.memberDetails.forEach((m) => {
          if (m.email) emailList.push(m.email);
        });
      }
    });

    const uniqueEmails = Array.from(new Set(emailList));
    navigator.clipboard.writeText(uniqueEmails.join(', '));
    setCopiedMails(true);
    setTimeout(() => setCopiedMails(false), 2500);
  };

  // KPI Calculations
  const totalRegisteredTeams = teams.length;
  const presentTeamsList = teams.filter((t) => t.checkedIn);
  const presentTeamsCount = presentTeamsList.length;
  const pendingTeamsCount = totalRegisteredTeams - presentTeamsCount;
  const checkinPercentage = totalRegisteredTeams > 0 ? Math.round((presentTeamsCount / totalRegisteredTeams) * 100) : 0;

  const totalPresentDelegates = presentTeamsList.reduce((acc, t) => {
    const coDelegates = Array.isArray(t.memberDetails) ? t.memberDetails.length : Array.isArray(t.members) ? t.members.length : 1;
    return acc + 1 + coDelegates;
  }, 0);

  const isInternalSimats = (t: TeamTicket): boolean =>
    t.collegeType === 'internal' ||
    (t.college || '').toLowerCase().includes('simats') ||
    (t.college || '').toLowerCase().includes('saveetha') ||
    Boolean(t.internalRegNo && t.internalRegNo.trim());

  // Filtered & Sorted Teams List (memoized for instant 60fps typing even at 500–2,000+ teams)
  const filteredTeams = React.useMemo(() => {
    const rawQ = searchQuery.toLowerCase().trim();
    const compactQ = rawQ.replace(/[^a-z0-9]/g, '');
    const extractedId = rawQ ? extractTeamIdFromQr(searchQuery).toLowerCase().trim() : '';
    const extractedCompact = extractedId.replace(/[^a-z0-9]/g, '');
    const cleanDigits = rawQ.replace(/\D/g, '');
    const phoneTail = cleanDigits.length >= 4 ? cleanDigits.slice(-10) : '';

    return teams
      .filter((t) => {
        // Tab filter
        if (activeTab === 'present' && !t.checkedIn) return false;
        if (activeTab === 'pending' && t.checkedIn) return false;
        if (activeTab === 'student' && t.participantCategory === 'faculty') return false;
        if (activeTab === 'faculty' && t.participantCategory !== 'faculty') return false;

        // College type filter
        if (collegeFilter === 'internal' && !isInternalSimats(t)) return false;
        if (collegeFilter === 'external' && isInternalSimats(t)) return false;

        // Search query filter
        if (!rawQ) return true;

        const nameMatch =
          (t.teamName || '').toLowerCase().includes(rawQ) ||
          (t.leaderName || '').toLowerCase().includes(rawQ);
        const tIdLower = (t.teamId || '').toLowerCase();
        const tIdCompact = tIdLower.replace(/[^a-z0-9]/g, '');
        const idMatch =
          tIdLower.includes(rawQ) ||
          (compactQ.length >= 4 && tIdCompact.includes(compactQ)) ||
          (extractedCompact.length >= 4 && tIdCompact.includes(extractedCompact));
        const emailMatch = (t.leaderEmail || '').toLowerCase().includes(rawQ);
        const collegeMatch = (t.college || '').toLowerCase().includes(rawQ);
        const extraMatch =
          (t.problemStatement || '').toLowerCase().includes(rawQ) ||
          (t.txnId || '').toLowerCase().includes(rawQ) ||
          (t.internalRegNo || '').toLowerCase().includes(rawQ);
        const phoneMatch =
          phoneTail !== '' &&
          (t.leaderPhone || '').replace(/\D/g, '').includes(phoneTail);

        const memberMatch =
          Array.isArray(t.memberDetails) &&
          t.memberDetails.some(
            (m) =>
              (m.name || '').toLowerCase().includes(rawQ) ||
              (m.email && m.email.toLowerCase().includes(rawQ)) ||
              (phoneTail !== '' && (m.phone || '').replace(/\D/g, '').includes(phoneTail))
          );

        return nameMatch || idMatch || emailMatch || collegeMatch || extraMatch || phoneMatch || memberMatch;
      })
      .sort((a, b) => {
        let comparison = 0;
        if (sortBy === 'teamName') {
          comparison = (a.teamName || '').localeCompare(b.teamName || '');
        } else if (sortBy === 'teamId') {
          comparison = (a.teamId || '').localeCompare(b.teamId || '');
        } else if (sortBy === 'college') {
          comparison = (a.college || '').localeCompare(b.college || '');
        } else if (sortBy === 'checkinTime') {
          comparison = (a.checkinTime || '').localeCompare(b.checkinTime || '');
        } else if (sortBy === 'totalFee') {
          comparison = (a.totalFee || 0) - (b.totalFee || 0);
        } else {
          comparison = (a.registeredAt || '').localeCompare(b.registeredAt || '');
        }
        return sortOrder === 'asc' ? comparison : -comparison;
      });
  }, [teams, activeTab, collegeFilter, searchQuery, sortBy, sortOrder]);

  const visibleTeams = React.useMemo(
    () => filteredTeams.slice(0, visibleRowLimit),
    [filteredTeams, visibleRowLimit]
  );

  return (
    <div className="min-h-[100svh] bg-gradient-to-br from-[#2c0606] via-[#450a0a] to-[#1a0303] text-stone-100 pt-6 sm:pt-12 pb-[max(5rem,env(safe-area-inset-bottom))] px-3 sm:px-6 lg:px-8 relative z-10 overflow-x-clip">
      <div className="max-w-7xl mx-auto">
        
        {/* ==================== LOGIN SCREEN (IF NOT LOGGED IN) ==================== */}
        {!isAuthenticated ? (
          <div className="max-w-md mx-auto my-12 animate-in fade-in zoom-in-95 duration-300">
            <div className="text-center mb-6">
              <button
                type="button"
                onClick={onBackToHome}
                className="inline-flex items-center gap-1.5 text-xs text-stone-400 hover:text-orange-300 mb-4 transition cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Return to Event Website</span>
              </button>

              <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-orange-600/30 via-red-600/30 to-amber-600/30 border border-orange-500/40 flex items-center justify-center mx-auto mb-3 shadow-[0_0_35px_rgba(249,115,22,0.3)]">
                <ShieldCheck className="w-8 h-8 text-orange-300" />
              </div>
              <h2 className="font-display font-extrabold text-2xl text-white tracking-tight">
                Organizer <span className="text-transparent bg-clip-text bg-gradient-to-r from-orange-400 via-red-300 to-amber-400">Portal Login</span>
              </h2>
              <p className="text-xs text-stone-400 mt-1">
                SIMATS Engineering · SYNORA Workshop Management
              </p>
            </div>

            <div className="p-6 sm:p-8 rounded-3xl bg-stone-900/80 backdrop-blur-xl border border-stone-700/60 shadow-[0_25px_60px_rgba(0,0,0,0.6)] relative overflow-hidden">
              <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-orange-500 via-red-500 to-amber-500" />

              {/* Login Method Selector Tabs (Google OAuth vs Gmail Code) */}
              <div className="flex rounded-2xl bg-stone-950/60 p-1 border border-stone-700/70 mb-6">
                <button
                  type="button"
                  onClick={() => {
                    soundFX.playClick();
                    setLoginMode('google');
                    setAuthError(null);
                  }}
                  className={`flex-1 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer ${
                    loginMode === 'google'
                      ? 'bg-gradient-to-r from-orange-600 to-red-600 text-white shadow-lg shadow-orange-500/20'
                      : 'text-stone-400 hover:text-white'
                  }`}
                >
                  <GoogleIcon className="w-4 h-4" />
                  <span>Google Sign-In</span>
                </button>

                {!otpGuard.hidden && (
                  <button
                    type="button"
                    onClick={() => {
                      soundFX.playClick();
                      setLoginMode('otp');
                      setAuthError(null);
                    }}
                    className={`flex-1 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer ${
                      loginMode === 'otp'
                        ? 'bg-gradient-to-r from-red-600 to-orange-600 text-white shadow-lg shadow-red-500/20'
                        : 'text-stone-400 hover:text-white'
                    }`}
                  >
                    <Mail className="w-4 h-4" />
                    <span>Email Login Code</span>
                  </button>
                )}
              </div>

              {otpGuard.hidden && (
                <div className="mb-3 p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-200 text-[11px] flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    Email OTP is temporarily hidden for{' '}
                    <strong className="font-mono">
                      {String(Math.floor(otpGuard.remainingSeconds / 60)).padStart(2, '0')}:
                      {String(otpGuard.remainingSeconds % 60).padStart(2, '0')}
                    </strong>{' '}
                    due to repeated OTP requests (&gt;5). Please use Google Sign-In.
                  </span>
                </div>
              )}

              {/* OPTION 1: GOOGLE SIGN-IN */}
              {loginMode === 'google' && (
                <div className="space-y-4 animate-in fade-in duration-200">
                  <div className="text-center space-y-3">
                    <p className="text-xs text-stone-300">
                      Sign in with your approved organizer Google account.
                    </p>

                    {/* Single Supabase PKCE Google OAuth Button (issues verified JWT session) */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsAuthenticating(true);
                        setAuthError(null);
                        void signInWithSupabaseGoogleOAuth().then((res) => {
                          if (!res.ok) {
                            setIsAuthenticating(false);
                            if (!res.cancelled) {
                              setAuthError(res.message || 'Could not start Google Sign-In.');
                            }
                          } else if (activeAuthProvider === 'firebase') {
                            // Firebase signInWithPopup completes inline; release spinner if auth listener doesn't promote
                            window.setTimeout(() => setIsAuthenticating(false), 1200);
                          }
                        });
                      }}
                      disabled={lockoutTimer > 0 || isAuthenticating}
                      className="w-full py-3.5 px-4 rounded-2xl font-bold text-sm bg-white hover:bg-stone-100 text-stone-900 shadow-[0_4px_25px_rgba(255,255,255,0.15)] disabled:opacity-50 transition cursor-pointer flex items-center justify-center gap-3 border border-white/80 active:scale-[0.99]"
                    >
                      {isAuthenticating ? (
                        <>
                          <RefreshCw className="w-5 h-5 animate-spin text-orange-600" />
                          <span>Connecting to Google...</span>
                        </>
                      ) : (
                        <>
                          <GoogleIcon className="w-5 h-5" />
                          <span>Sign In with Google Account</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-orange-950/40 border border-orange-500/30 text-xs text-stone-300 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-orange-300 font-semibold">
                      <ShieldCheck className="w-4 h-4 text-amber-400" />
                      <span>Approved Organizers Only</span>
                    </div>
                    <p className="text-[11px] text-stone-400 leading-relaxed">
                      Only authorized coordinators registered in the organizer directory will be granted access.
                    </p>
                  </div>
                </div>
              )}

              {/* OPTION 2: EMAIL LOGIN CODE (GMAIL 6-DIGIT CODE) */}
              {loginMode === 'otp' && !otpGuard.hidden && (
                <div className="space-y-4 animate-in fade-in duration-200">
                  <form onSubmit={otpFeedback ? handleVerifyOtp : handleSendOtp} className="space-y-4">
                    <div>
                      <label className="text-xs font-semibold text-stone-300 block mb-1.5 flex items-center justify-between">
                        <span>Authorized Organizer Email *</span>
                        <span className="text-[10px] text-orange-400 font-mono">Gmail Inbox</span>
                      </label>
                      <div className="relative">
                        <AtSign className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          value={emailInput}
                          onChange={(e) => {
                            setEmailInput(e.target.value);
                            setAuthError(null);
                          }}
                          placeholder="Enter authorized email address"
                          autoComplete="email"
                          spellCheck={false}
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-stone-950/60 border border-stone-700 text-white text-sm focus:outline-none focus:border-orange-400 transition"
                          required
                        />
                      </div>
                    </div>

                    {otpFeedback ? (
                      <div className="space-y-3 pt-1">
                        <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2">
                          <Check className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>{otpFeedback}</span>
                        </div>

                        <div>
                          <label className="text-xs font-semibold text-stone-300 block mb-1 flex items-center justify-between">
                            <span>Enter 6-Digit Code from your Gmail *</span>
                            <span className="text-[10px] text-red-400 font-mono">Valid for 5 mins</span>
                          </label>
                          <div className="relative">
                            <Key className="w-4 h-4 text-red-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              maxLength={6}
                              value={otpInput}
                              onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                              placeholder="e.g. 482910"
                              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-stone-950/60 border border-stone-700 text-white text-base tracking-widest font-mono text-center focus:outline-none focus:border-orange-400 transition"
                              autoFocus
                              required
                            />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={lockoutTimer > 0 || isAuthenticating}
                          className="w-full py-3 rounded-xl font-bold text-sm bg-gradient-to-r from-amber-600 via-orange-600 to-red-600 hover:from-amber-500 hover:to-red-500 text-white shadow-[0_0_20px_rgba(245,158,11,0.4)] disabled:opacity-50 transition cursor-pointer flex items-center justify-center gap-2"
                        >
                          {isAuthenticating ? (
                            <>
                              <RefreshCw className="w-4 h-4 animate-spin" />
                              <span>Verifying Code...</span>
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="w-4 h-4" />
                              <span>Verify Code &amp; Log In</span>
                            </>
                          )}
                        </button>

                        <div className="flex items-center justify-between pt-1">
                          <button
                            type="button"
                            onClick={handleSendOtp}
                            disabled={isSendingOtp || !otpGuard.allowed}
                            className="text-xs text-orange-400 hover:text-orange-300 underline cursor-pointer disabled:opacity-50 disabled:no-underline"
                          >
                            {!otpGuard.allowed && otpGuard.reason === 'per_minute'
                              ? `Resend in ${otpGuard.remainingSeconds}s`
                              : 'Resend Code'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOtpFeedback(null);
                              setOtpInput('');
                            }}
                            className="text-xs text-stone-400 hover:text-white cursor-pointer"
                          >
                            Use different email
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {humanChallenge && (
                          <div className="p-3 rounded-2xl bg-stone-950/80 border border-orange-500/30 space-y-2">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-orange-300 font-semibold flex items-center gap-1.5">
                                <ShieldCheck className="w-3.5 h-3.5 text-orange-400" />
                                <span>Anti-Agent Human Check</span>
                              </span>
                              <button
                                type="button"
                                onClick={() => void refreshHumanChallenge()}
                                className="text-[10px] text-stone-400 hover:text-orange-300 flex items-center gap-1 cursor-pointer"
                              >
                                <RotateCcw className="w-2.5 h-2.5" />
                                <span>New Check</span>
                              </button>
                            </div>
                            <p className="text-xs text-stone-300 font-mono">
                              {humanChallenge.question}
                            </p>
                            <input
                              type="text"
                              value={challengeAnswer}
                              onChange={(e) => setChallengeAnswer(e.target.value)}
                              placeholder="Type calculation answer..."
                              className="w-full px-3 py-2 rounded-xl bg-stone-900 border border-stone-700 text-white font-mono text-xs focus:outline-none focus:border-orange-400 transition"
                            />
                          </div>
                        )}

                        <button
                          type="submit"
                          disabled={lockoutTimer > 0 || isSendingOtp || !otpGuard.allowed}
                          className="w-full py-3 rounded-xl font-bold text-sm bg-gradient-to-r from-red-600 via-orange-600 to-red-600 hover:from-red-500 hover:to-red-500 text-white shadow-[0_0_20px_rgba(239,68,68,0.4)] disabled:opacity-50 transition cursor-pointer flex items-center justify-center gap-2"
                        >
                          {isSendingOtp ? (
                            <>
                              <RefreshCw className="w-4 h-4 animate-spin" />
                              <span>Sending code to Gmail...</span>
                            </>
                          ) : !otpGuard.allowed && otpGuard.reason === 'per_minute' ? (
                            <span>Wait {otpGuard.remainingSeconds}s (max 2 OTPs/min)</span>
                          ) : (
                            <>
                              <Send className="w-4 h-4 text-orange-300" />
                              <span>Send 6-Digit Login Code</span>
                            </>
                          )}
                        </button>
                        <p className="text-[10px] text-center text-stone-400">
                          Limit: max 2 OTPs/min · Mail OTP hides temporarily after 5 requests / 15 min.
                        </p>
                      </div>
                    )}
                  </form>
                </div>
              )}

              {/* Error Message Box */}
              {authError && (
                <div className="p-3 mt-4 rounded-xl bg-red-950/40 border border-red-500/40 text-red-200 text-xs flex items-center gap-2 animate-in shake duration-200">
                  <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
                  <span>{authError}</span>
                </div>
              )}

              {/* Security Info Footer */}
              <div className="mt-6 pt-4 border-t border-stone-700/60 space-y-1.5 text-[11px] text-stone-400">
                <div className="flex items-center gap-2">
                  <Fingerprint className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                  <span>Verified Organizer Access Only</span>
                </div>
                <div className="flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span>Protected Access &amp; Activity Log</span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* ==================== MAIN ORGANIZER DASHBOARD ==================== */
          <div className="space-y-6 animate-in fade-in duration-300">
            
            {/* Top Navigation & Status Bar */}
            <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 p-4 sm:p-5 rounded-2xl bg-stone-900/80 backdrop-blur-xl border border-stone-700/60 shadow-2xl">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={onBackToHome}
                  className="p-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-300 transition cursor-pointer"
                  title="Return to Main Website"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
                    <h1 className="font-display font-extrabold text-base sm:text-xl text-white flex flex-wrap items-center gap-2 leading-snug">
                      <span>SYNORA Organizer &amp; Attendance Desk</span>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-gradient-to-r from-orange-500/20 to-red-500/20 text-orange-300 border border-orange-500/40 font-mono">
                        Live Desk
                      </span>
                    </h1>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-red-500/20 text-red-300 border border-red-500/40">
                      {session?.roleTitle || 'Organizer'}
                    </span>
                  </div>
                  <div className="text-xs text-stone-400 mt-0.5 flex flex-wrap items-center gap-2">
                    <span>Active: <strong className="text-orange-300">{organizerName}</strong></span>
                    <span>·</span>
                    <span>Venue: RB Seminar Hall</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-stone-300 font-mono bg-stone-800/80 px-2 py-0.5 rounded-md border border-stone-700">
                      <Clock className="w-3 h-3 text-orange-400" />
                      <span>{sessionTimeRemaining}</span>
                    </span>
                    <span>·</span>
                    {/* Live Sheet Latency */}
                    <button
                      type="button"
                      onClick={handleTestPing}
                      disabled={isTestingPing}
                      className="inline-flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-orange-950/60 border border-orange-500/40 text-orange-300 hover:bg-orange-900/60 transition cursor-pointer"
                      title="Check Google Sheet connection status"
                    >
                      <Zap className={`w-3 h-3 text-yellow-400 ${isTestingPing ? 'animate-spin' : ''}`} />
                      <span>
                        {isTestingPing
                          ? 'Pinging...'
                          : latencyInfo.latencyMs !== null
                          ? `⚡ ${latencyInfo.latencyMs}ms · Online`
                          : '⚡ Ping Sheet'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
                {/* Scan Participant QR Button (Attendance Desk Roles) */}
                {canViewAttendance && (
                  <button
                    type="button"
                    onClick={() => void startCameraScanner()}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-stone-950 shadow-[0_0_15px_rgba(245,158,11,0.3)] flex items-center gap-1.5 transition cursor-pointer"
                    title="Scan Participant QR Pass [Ctrl+Q]"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Scan Pass</span>
                    <kbd className="hidden sm:inline-block px-1.5 py-0.2 rounded bg-black/20 text-[10px] font-mono font-normal">
                      Ctrl+Q
                    </kbd>
                  </button>
                )}

                {/* Sync Sheet */}
                <button
                  type="button"
                  onClick={() => handleSyncSheet(true)}
                  disabled={isSyncing}
                  className="px-3 py-2 rounded-xl text-xs font-semibold bg-orange-600/20 hover:bg-orange-600/30 text-orange-200 border border-orange-500/40 flex items-center gap-1.5 transition cursor-pointer shadow-[0_0_15px_rgba(249,115,22,0.2)] disabled:opacity-50"
                  title="Sync with Google Sheets [Ctrl+S]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-orange-400 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>{isSyncing ? 'Syncing...' : 'Sync Live'}</span>
                  <kbd className="hidden sm:inline-block px-1.5 py-0.2 rounded bg-white/10 text-[10px] font-mono text-orange-300">
                    Ctrl+S
                  </kbd>
                </button>

                {/* Auto-Sync Interval Selector */}
                <div className="relative inline-flex items-center">
                  <select
                    value={autoSyncInterval}
                    onChange={(e) => {
                      setAutoSyncInterval(e.target.value as any);
                      soundFX.playClick();
                    }}
                    className="px-2.5 py-2 rounded-xl text-[11px] font-mono font-semibold bg-stone-800 hover:bg-stone-700 text-stone-200 border border-stone-700 focus:outline-none focus:border-orange-400 transition cursor-pointer"
                    title="Automatic background sheet sync interval"
                  >
                    <option value="off" className="bg-stone-900 text-stone-300">Auto: Off</option>
                    <option value="30s" className="bg-stone-900 text-amber-300">Auto: 30s</option>
                    <option value="60s" className="bg-stone-900 text-orange-300">Auto: 60s</option>
                  </select>
                </div>

                {/* Export CSV (Admin Only) */}
                {isFullAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      logAuditEvent('EXPORT_CSV', `Exported attendance sheet CSV (${teams.length} teams)`, 'SUCCESS', session?.name || organizerName, session?.roleTitle || 'Organizer');
                      handleExportCsv();
                    }}
                    className="px-3 py-2 rounded-xl text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-stone-200 border border-stone-700 flex items-center gap-1.5 transition cursor-pointer"
                    title="Export Attendance Sheet to CSV [Ctrl+E]"
                  >
                    <Download className="w-3.5 h-3.5 text-orange-400" />
                    <span>CSV</span>
                  </button>
                )}

                {/* Copy Certificate Emails (Admin Only) */}
                {isFullAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      logAuditEvent('COPY_EMAILS', `Copied ${presentTeamsList.length} present delegate email addresses`, 'SUCCESS', session?.name || organizerName, session?.roleTitle || 'Organizer');
                      handleCopyCertificateEmails();
                    }}
                    className="px-3 py-2 rounded-xl text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-stone-200 border border-stone-700 flex items-center gap-1.5 transition cursor-pointer"
                    title="Copy Present Participant Emails for Certificate Dispatch [Ctrl+M]"
                  >
                    {copiedMails ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-amber-400" />
                        <span className="text-amber-400 font-bold">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-red-400" />
                        <span>Cert Mails</span>
                      </>
                    )}
                  </button>
                )}

                {/* Sound Mute/Unmute Toggle */}
                <button
                  type="button"
                  onClick={handleToggleSound}
                  className={`p-2 rounded-xl border transition cursor-pointer ${
                    isMuted
                      ? 'bg-red-500/10 text-red-400 border-red-500/30 hover:bg-red-500/20'
                      : 'bg-amber-500/10 text-amber-400 border-amber-500/30 hover:bg-amber-500/20'
                  }`}
                  title={isMuted ? 'Unmute Sound Effects' : 'Mute Sound Effects'}
                >
                  {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>

                {/* Shortcuts HUD */}
                <button
                  type="button"
                  onClick={() => setIsShortcutsModalOpen(true)}
                  className="p-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/30 transition cursor-pointer"
                  title="Keyboard Shortcuts [?]"
                >
                  <HelpCircle className="w-4 h-4" />
                </button>

                {/* Google Sheets Setup Code (Chief Admin Only) */}
                {isChiefAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      logAuditEvent('VIEW_APPS_SCRIPT', 'Opened Google Apps Script integration code', 'SUCCESS', session?.name || organizerName, session?.roleTitle || 'Organizer');
                      setIsAppsScriptModalOpen(true);
                    }}
                    className="p-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-red-300 border border-stone-700 transition cursor-pointer"
                    title="View Google Sheets Sync Script Code (SuperAdmin)"
                  >
                    <Code2 className="w-4 h-4" />
                  </button>
                )}

                {/* Manage Approved Organizers (Chief Admin Only) */}
                {isChiefAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      refreshOrganizersList();
                      setIsOrganizersModalOpen(true);
                    }}
                    className="p-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-amber-300 border border-stone-700 transition cursor-pointer"
                    title="Manage Approved Organizer Accounts (SuperAdmin)"
                  >
                    <UserCheck className="w-4 h-4" />
                  </button>
                )}

                {/* API Settings (Admin Only) */}
                {isFullAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setApiConfigUrl(SynoraApi.getScriptUrl());
                      setIsApiConfigOpen(true);
                    }}
                    className="p-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-300 border border-stone-700 transition cursor-pointer"
                    title="Configure Google Apps Script URL"
                  >
                    <Settings className="w-4 h-4" />
                  </button>
                )}

                {/* Activity Logs (Admin Only) */}
                {isFullAdmin && (
                  <button
                    type="button"
                    onClick={handleOpenAuditLogs}
                    className="p-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-orange-300 border border-stone-700 transition cursor-pointer"
                    title="View Recent Activity Log"
                  >
                    <History className="w-4 h-4" />
                  </button>
                )}

                {/* Lock Screen */}
                <button
                  type="button"
                  onClick={() => handleLockScreen('Desk locked by coordinator')}
                  className="p-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 transition cursor-pointer"
                  title="Lock Desk Immediately"
                >
                  <Lock className="w-4 h-4" />
                </button>

                {/* Logout */}
                <button
                  type="button"
                  onClick={handleLogout}
                  className="p-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/30 transition cursor-pointer"
                  title="Logout Session"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Live Sync Toast */}
            {syncFeedback && (
              <div className="p-3.5 rounded-2xl bg-orange-950/70 border border-orange-500/50 text-orange-200 text-xs flex items-center justify-between shadow-[0_0_20px_rgba(249,115,22,0.2)] animate-in fade-in duration-200">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-orange-400 shrink-0" />
                  <span className="font-semibold">{syncFeedback}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSyncFeedback(null)}
                  className="text-stone-400 hover:text-white transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* KPI Summary Cards (Hidden for Judges) */}
            {!isJudge && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-2xl bg-stone-900/80 backdrop-blur-md border border-stone-700/60 shadow-lg">
                <div className="flex items-center justify-between text-xs text-stone-400 mb-1">
                  <span>Registered Teams</span>
                  <Users className="w-4 h-4 text-orange-400" />
                </div>
                <div className="font-display font-extrabold text-2xl text-white">
                  {totalRegisteredTeams}
                </div>
                <div className="text-[11px] text-stone-400 mt-0.5">Total registered teams</div>
              </div>

              <div className="p-4 rounded-2xl bg-amber-950/30 border border-amber-500/30 shadow-lg">
                <div className="flex items-center justify-between text-xs text-amber-300 mb-1">
                  <span>Present Teams</span>
                  <UserCheck className="w-4 h-4 text-amber-400" />
                </div>
                <div className="font-display font-extrabold text-2xl text-amber-400">
                  {presentTeamsCount} <span className="text-xs font-normal text-amber-300/80">({checkinPercentage}%)</span>
                </div>
                <div className="text-[11px] text-amber-400/80 mt-0.5">Checked in at RB Hall</div>
              </div>

              <div className="p-4 rounded-2xl bg-amber-950/30 border border-amber-500/30 shadow-lg">
                <div className="flex items-center justify-between text-xs text-amber-300 mb-1">
                  <span>Awaiting Arrival</span>
                  <RefreshCw className="w-4 h-4 text-amber-400" />
                </div>
                <div className="font-display font-extrabold text-2xl text-amber-400">
                  {pendingTeamsCount}
                </div>
                <div className="text-[11px] text-amber-400/80 mt-0.5">Pending check-in</div>
              </div>

              <div className="p-4 rounded-2xl bg-red-950/30 border border-red-500/30 shadow-lg">
                <div className="flex items-center justify-between text-xs text-red-300 mb-1">
                  <span>Certificate Eligible</span>
                  <Award className="w-4 h-4 text-red-400" />
                </div>
                <div className="font-display font-extrabold text-2xl text-red-300">
                  {totalPresentDelegates} <span className="text-xs font-normal text-red-300/80">Delegates</span>
                </div>
                <div className="text-[11px] text-red-300/80 mt-0.5">Verified attendees</div>
              </div>
            </div>
            )}

            {/* Quick Search & Filter Controls (Hidden for Judges) */}
            {!isJudge && (
            <div className="p-4 rounded-2xl bg-stone-900/80 backdrop-blur-xl border border-stone-700/60 space-y-3 shadow-lg">
              <div className="flex flex-col md:flex-row items-center justify-between gap-3">
                
                {/* Search Bar */}
                <div className="relative w-full md:w-[440px] flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && searchQuery.trim()) {
                          handleQuickLookup(searchQuery);
                        }
                      }}
                      placeholder="Search Pass ID, Name, Phone, Email... [/]"
                      className="w-full pl-10 pr-16 py-2 rounded-xl bg-stone-950/60 border border-stone-700 text-white text-xs focus:outline-none focus:border-orange-400 transition"
                    />
                    <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                      {searchQuery ? (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          className="text-stone-400 hover:text-white text-xs px-1"
                        >
                          ✕
                        </button>
                      ) : (
                        <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[9px] font-mono text-stone-400 bg-stone-800 rounded border border-stone-700">
                          /
                        </kbd>
                      )}
                    </div>
                  </div>
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => handleQuickLookup(searchQuery)}
                      disabled={isSearchingLive}
                      className="px-3 py-2 rounded-xl text-xs font-bold bg-orange-600 hover:bg-orange-500 text-white border border-orange-400/40 shrink-0 transition flex items-center gap-1 cursor-pointer"
                      title="Verify and Mark Attendance"
                    >
                      {isSearchingLive ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCheck className="w-3.5 h-3.5" />}
                      <span>Check-in</span>
                    </button>
                  )}
                </div>

                {/* Primary Category Filter Tabs */}
                <div className="flex flex-nowrap mobile-scroll-x sm:flex-wrap items-center gap-1.5 w-full md:w-auto pb-1 sm:pb-0 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
                  {canViewAttendance && (
                    <>
                      <button
                        type="button"
                        onClick={() => { setActiveTab('all'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'all'
                            ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        All ({totalRegisteredTeams})
                      </button>

                      <button
                        type="button"
                        onClick={() => { setActiveTab('registrations'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'registrations'
                            ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/50'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        📋 Registrations ({totalRegisteredTeams})
                      </button>

                      <button
                        type="button"
                        onClick={() => { setActiveTab('present'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'present'
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        Present ({presentTeamsCount})
                      </button>

                      <button
                        type="button"
                        onClick={() => { setActiveTab('pending'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'pending'
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        Pending ({pendingTeamsCount})
                      </button>
                    </>
                  )}

                  {(isFullAdmin || effectiveRole === 'coordinator') && (
                    <>
                      <button
                        type="button"
                        onClick={() => { setActiveTab('student'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'student'
                            ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        Students
                      </button>

                      <button
                        type="button"
                        onClick={() => { setActiveTab('faculty'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'faculty'
                            ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        Faculty
                      </button>
                    </>
                  )}

                  {canViewJudging && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('ps_tracker'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        activeTab === 'ps_tracker'
                          ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/50'
                          : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      📋 Problem Statements ({teams.filter((t) => Boolean(t.problemStatementLocked)).length}/{teams.filter((t) => Boolean(t.checkedIn)).length})
                    </button>
                  )}

                  {canViewJudging && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('submissions'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        activeTab === 'submissions'
                          ? 'bg-indigo-500/25 text-indigo-200 border border-indigo-400/50'
                          : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      📂 Submissions ({teams.filter(hasProjectSubmission).length})
                    </button>
                  )}

                  {canViewJudging && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('judging'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        activeTab === 'judging'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      {isJudge ? '📝 My Judge Evaluation' : '🏆 Judging & Leaderboard'}
                    </button>
                  )}

                  {canViewCertificates && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('certificates'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        activeTab === 'certificates'
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      🎓 Certificates & Mail
                    </button>
                  )}

                  {canViewAnalytics && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('analytics'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        activeTab === 'analytics'
                          ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                          : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      📊 Analytics & Broadcast
                    </button>
                  )}

                  {canViewInbox && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('inbox'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer inline-flex items-center gap-1.5 ${
                        activeTab === 'inbox'
                          ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/50'
                          : inboxBadge.urgent > 0
                            ? 'bg-rose-950/60 text-rose-200 border border-rose-500/50 animate-pulse'
                            : inboxBadge.open > 0
                              ? 'bg-amber-950/50 text-amber-200 border border-amber-500/45'
                              : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      <span>
                        Inbox{inboxBadge.open > 0 ? ` (${inboxBadge.open})` : ''}
                      </span>
                    </button>
                  )}

                  {(isFullAdmin || effectiveRole === 'coordinator' || effectiveRole === 'verifier') && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('feedback'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        activeTab === 'feedback'
                          ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/50'
                          : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      ⭐ Feedback
                    </button>
                  )}

                  {(isChiefAdmin || effectiveRole === 'coordinator') && (
                    <button
                      type="button"
                      onClick={() => { setActiveTab('auth_readiness'); soundFX.playClick(); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        activeTab === 'auth_readiness'
                          ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/50'
                          : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                      }`}
                    >
                      🎯 Auth Readiness
                    </button>
                  )}

                  {isChiefAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={() => { setActiveTab('access'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'access'
                            ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        🔐 Access Control
                      </button>

                      <button
                        type="button"
                        onClick={() => { setActiveTab('live'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer inline-flex items-center gap-1.5 ${
                          activeTab === 'live'
                            ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/50'
                            : liveBadge.paymentRisk > 0
                              ? 'bg-rose-950/60 text-rose-200 border border-rose-500/50 animate-pulse'
                              : 'bg-stone-800/80 text-emerald-300 hover:text-white border border-stone-700'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            liveBadge.paymentRisk > 0 ? 'bg-rose-400' : 'bg-emerald-400'
                          } animate-pulse`}
                        />
                        <span>
                          Live Users{liveBadge.total > 0 ? ` (${liveBadge.total})` : ''}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => { setActiveTab('setup'); soundFX.playClick(); }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          activeTab === 'setup'
                            ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                            : 'bg-stone-800/80 text-stone-400 hover:text-white border border-stone-700'
                        }`}
                      >
                        ⚙️ Event Setup
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Secondary Filter & Sorter Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-700/60 text-xs">
                {/* College Filter */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-stone-400 font-semibold uppercase tracking-wider">College:</span>
                  <button
                    type="button"
                    onClick={() => { setCollegeFilter('all'); soundFX.playClick(); }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      collegeFilter === 'all'
                        ? 'bg-stone-700 text-white font-bold'
                        : 'text-stone-400 hover:text-white'
                    }`}
                  >
                    All Colleges
                  </button>
                  <button
                    type="button"
                    onClick={() => { setCollegeFilter('internal'); soundFX.playClick(); }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      collegeFilter === 'internal'
                        ? 'bg-orange-500/20 text-orange-300 font-bold border border-orange-500/30'
                        : 'text-stone-400 hover:text-white'
                    }`}
                  >
                    SIMATS Internal
                  </button>
                  <button
                    type="button"
                    onClick={() => { setCollegeFilter('external'); soundFX.playClick(); }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      collegeFilter === 'external'
                        ? 'bg-red-500/20 text-red-300 font-bold border border-red-500/30'
                        : 'text-stone-400 hover:text-white'
                    }`}
                  >
                    External Universities
                  </button>
                </div>

                {/* Sorter & Density View */}
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] text-stone-400">Sort:</span>
                    <select
                      value={sortBy}
                      onChange={(e) => {
                        setSortBy(e.target.value as any);
                        soundFX.playClick();
                      }}
                      className="px-2 py-1 rounded-md bg-stone-950 text-[11px] text-stone-200 border border-stone-700 focus:outline-none focus:border-orange-400 transition"
                    >
                      <option value="registeredAt">Registration Date</option>
                      <option value="teamName">Team / Delegate Name</option>
                      <option value="college">College / University</option>
                      <option value="teamId">Pass ID</option>
                      <option value="checkinTime">Check-in Time</option>
                      <option value="totalFee">Fee Amount</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                        soundFX.playClick();
                      }}
                      className="p-1 rounded-md bg-stone-800 hover:bg-stone-700 text-stone-200 border border-stone-700 text-[11px] font-mono"
                      title={sortOrder === 'asc' ? 'Ascending Order' : 'Descending Order'}
                    >
                      {sortOrder === 'asc' ? '▲' : '▼'}
                    </button>
                  </div>

                  {/* Compact / Dense View Toggle */}
                  <button
                    type="button"
                    onClick={handleToggleDenseView}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer flex items-center gap-1 ${
                      isDenseView
                        ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                        : 'bg-stone-800 text-stone-400 border-stone-700 hover:text-white'
                    }`}
                    title="Toggle High Density Table View"
                  >
                    <Layers className="w-3 h-3" />
                    <span>{isDenseView ? 'Compact' : 'Standard'}</span>
                  </button>
                </div>
              </div>
            </div>
            )}

            {/* Attendance Roster Table */}
            <div className="rounded-2xl bg-stone-900/80 backdrop-blur-xl border border-stone-700/60 overflow-hidden shadow-2xl relative">
              <div className="p-4 bg-stone-950/40 border-b border-stone-700/60 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-orange-400" />
                  <span className="font-bold text-xs uppercase tracking-wider text-white">
                    {activeTab === 'live'
                      ? 'Live Logged-In Users & Registration Gate'
                      : activeTab === 'setup'
                        ? 'Event Platform Setup & Controls'
                        : activeTab === 'certificates'
                          ? 'Certificates, Eligibility & Mail Hub'
                          : activeTab === 'analytics'
                            ? 'Analytics & Live Broadcasts'
                            : activeTab === 'access'
                              ? 'Access Control & Team Locks'
                              : activeTab === 'auth_readiness'
                                ? 'Pre-Event Auth Onboarding Readiness'
                                : activeTab === 'ps_tracker'
                                ? 'Problem Statement Lock Tracker'
                                : activeTab === 'feedback'
                                  ? 'Event & Website Feedback Tracker'
                                  : activeTab === 'inbox'
                                    ? 'Support Inbox'
                                    : activeTab === 'submissions'
                                      ? 'Project Submissions Hub'
                                : activeTab === 'judging'
                                  ? 'Judging & Leaderboard'
                                  : activeTab === 'registrations'
                                    ? 'Registered Teams Directory & Edit Control'
                                    : 'Attendance Register & Certificate Dispatch'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-stone-400 font-mono">
                  {isChiefAdmin && syncQueueStats && (syncQueueStats.failedRetryable > 0 || syncQueueStats.deadLetter > 0) && (
                    <button
                      type="button"
                      disabled={requeueingSync}
                      onClick={async () => {
                        setRequeueingSync(true);
                        await requeueFailedSyncJobs();
                        const fresh = await fetchRegistrationSyncQueueStats(true);
                        if (fresh.ok) setSyncQueueStats(fresh);
                        setRequeueingSync(false);
                      }}
                      className="px-2.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-sans font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                      title="Retry failed Google Sheets / email backup sync jobs"
                    >
                      {requeueingSync
                        ? 'Requeueing...'
                        : `Retry Sync (${syncQueueStats.failedRetryable + syncQueueStats.deadLetter})`}
                    </button>
                  )}
                  {selectedTeamIds.length > 0 && (
                    <span className="text-orange-300 font-bold bg-orange-950/80 px-2 py-0.5 rounded border border-orange-500/40">
                      {selectedTeamIds.length} Selected
                    </span>
                  )}
                  {activeTab !== 'live' && activeTab !== 'setup' && activeTab !== 'access' && activeTab !== 'auth_readiness' && activeTab !== 'analytics' && (
                    <span>
                      Showing {filteredTeams.length} of {totalRegisteredTeams} Teams
                    </span>
                  )}
                </div>
              </div>

              <React.Suspense fallback={<TabLoadingFallback />}>
              {activeTab === 'registrations' && canViewAttendance && (
                <RegistrationsHub
                  teams={teams}
                  isMainAdmin={isStrictOwner}
                  onOpenTeamDetails={(team) => {
                    setSelectedTeam(team);
                    setDetailFeedback(null);
                    setIsDetailModalOpen(true);
                  }}
                  onOpenPass={onOpenPass}
                  onToggleRegEditAccess={handleToggleRegistrationEditAccess}
                  onResendEmail={handleResendRegistrationEmail}
                  onDeleteTeam={(team) => setTeamToDelete(team)}
                  onUpdatePaymentStatus={async (team, status, note) => {
                    const res = await setTeamPaymentStatus(team.teamId, status, note);
                    if (!res.ok) {
                      alert(`Payment update failed: ${res.message}`);
                      return;
                    }
                    soundFX.playSuccess();
                    setTeams((prev) =>
                      prev.map((t) =>
                        t.teamId === team.teamId
                          ? {
                              ...t,
                              paymentStatus: res.paymentStatus || status,
                              paymentNote: res.paymentNote,
                              paymentVerifiedBy: res.paymentVerifiedBy,
                              paymentVerifiedAt: res.paymentVerifiedAt,
                            }
                          : t
                      )
                    );
                  }}
                />
              )}

              {activeTab === 'ps_tracker' && canViewJudging && (
                <div className="mb-6">
                  <ProblemStatementTrackerPanel
                    teams={teams}
                    isMainAdmin={isChiefAdmin}
                    actorEmail={session?.email || ''}
                    onRefreshTeams={(fresh) => {
                      setTeams((prev) => {
                        const map = new Map<string, TeamTicket>();
                        prev.forEach((t) => map.set(t.teamId, t));
                        fresh.forEach((t) => {
                          const existing = map.get(t.teamId);
                          map.set(t.teamId, existing ? { ...existing, ...t } : t);
                        });
                        return Array.from(map.values());
                      });
                    }}
                    onOpenTeamDetails={(team) => {
                      setSelectedTeam(team);
                      setDetailFeedback(null);
                      setIsDetailModalOpen(true);
                    }}
                  />
                </div>
              )}

              {activeTab === 'submissions' && canViewJudging && (
                <div className="mb-6">
                  <SubmissionsHub
                    teams={teams}
                    canEvaluate={canEditJudging}
                    isMainAdmin={isChiefAdmin}
                    actorEmail={session?.email || ''}
                    onEvaluateTeam={(team) => {
                      setFocusEvalTeamId(team.teamId);
                      setActiveTab('judging');
                      soundFX.playClick();
                    }}
                    onRefreshTeams={(fresh) => {
                      setTeams((prev) => {
                        const map = new Map<string, TeamTicket>();
                        prev.forEach((t) => map.set(t.teamId, t));
                        fresh.forEach((t) => {
                          const existing = map.get(t.teamId);
                          map.set(t.teamId, existing ? { ...existing, ...t } : t);
                        });
                        return Array.from(map.values());
                      });
                    }}
                    onOpenTeamDetails={(team) => {
                      setSelectedTeam(team);
                      setDetailFeedback(null);
                      setIsDetailModalOpen(true);
                    }}
                  />
                </div>
              )}

              {activeTab === 'judging' && canViewJudging && (
                <div className="mb-6">
                  <JudgingLeaderboard
                    teams={teams}
                    judgeEmail={session?.email || ''}
                    judgeName={session?.name || session?.email || ''}
                    canEditScores={canEditJudging}
                    isMainAdmin={isChiefAdmin}
                    showJudgeDeskOnly={isJudge}
                    showLeaderboardOnly={effectiveRole === 'coordinator' || effectiveRole === 'verifier'}
                    focusTeamId={focusEvalTeamId}
                    onClearFocusTeam={() => setFocusEvalTeamId(null)}
                  />
                </div>
              )}

              {activeTab === 'certificates' && canViewCertificates && (
                <div className="mb-6">
                  <CertificateHub
                    teams={teams}
                    adminKey={session?.token || ''}
                    canBulkMail={canBulkMailCertificates}
                    onUpdateTeamCertificateStatus={(teamId, issued) => {
                      setTeams((prev) =>
                        prev.map((t) =>
                          t.teamId === teamId
                            ? { ...t, certificateStatus: issued ? 'issued' : 'pending' }
                            : t
                        )
                      );
                    }}
                  />
                </div>
              )}

              {activeTab === 'analytics' && canViewAnalytics && (
                <div className="mb-6">
                  <OrganizerAnalyticsHub
                    teams={teams}
                    organizerEmail={session?.email || ''}
                  />
                </div>
              )}

              {activeTab === 'inbox' && canViewInbox && (
                <div className="mb-6">
                  <SupportInboxPanel
                    onOpenCountChange={(openCount, urgentCount) => {
                      setInboxBadge({ open: openCount, urgent: urgentCount });
                    }}
                  />
                </div>
              )}

              {activeTab === 'feedback' && (isFullAdmin || effectiveRole === 'coordinator' || effectiveRole === 'verifier') && (
                <div className="mb-6">
                  <FeedbackAnalyticsPanel
                    teams={teams}
                    onOpenTeamDetails={(team) => {
                      setSelectedTeam(team);
                      setDetailFeedback(null);
                      setIsDetailModalOpen(true);
                    }}
                  />
                </div>
              )}

              {activeTab === 'auth_readiness' && (isChiefAdmin || effectiveRole === 'coordinator') && (
                <div className="mb-6">
                  <AuthReadinessPanel currentUserEmail={session?.email || ''} />
                </div>
              )}

              {(activeTab === 'live' || activeTab === 'setup') && isChiefAdmin && (
                <div className="mb-6">
                  <EventConfigManager
                    mode={activeTab === 'live' ? 'live-only' : 'full'}
                    teams={teams}
                    staffEmails={authorizedOrganizersList.map((o) => o.email)}
                    onPresenceUpdated={(snap) => {
                      if (snap.ok) {
                        setLiveBadge({
                          total: snap.summary.totalActive || snap.sessions.length,
                          paymentRisk: snap.summary.onPaymentStep || 0,
                        });
                      }
                    }}
                    currentUserEmail={session?.email || ''}
                  />
                </div>
              )}

              {activeTab === 'access' && isChiefAdmin && (
                <div className="mb-6">
                  <AccessManager
                    currentUserEmail={session?.email || ''}
                    teams={teams}
                    onTeamProblemStatementUnlocked={(teamId) => {
                      setTeams((prev) =>
                        prev.map((t) =>
                          t.teamId === teamId
                            ? {
                                ...t,
                                problemStatementLocked: false,
                                problemStatement: undefined,
                                problemStatementCode: undefined,
                              }
                            : t
                        )
                      );
                    }}
                  />
                </div>
              )}
              </React.Suspense>

              <div
                className={
                  !canViewAttendance ||
                  activeTab === 'registrations' ||
                  activeTab === 'ps_tracker' ||
                  activeTab === 'submissions' ||
                  activeTab === 'judging' ||
                  activeTab === 'certificates' ||
                  activeTab === 'analytics' ||
                  activeTab === 'inbox' ||
                  activeTab === 'feedback' ||
                  activeTab === 'access' ||
                  activeTab === 'live' ||
                  activeTab === 'setup'
                    ? 'hidden'
                    : 'overflow-x-auto'
                }
              >
                <table className="w-full text-left text-xs">
                  <thead className="bg-stone-950 text-stone-400 border-b border-stone-700/80 uppercase text-[10px] tracking-wider">
                    <tr>
                      <th className="py-2.5 px-3 w-8 text-center">
                        <input
                          type="checkbox"
                          checked={selectedTeamIds.length === filteredTeams.length && filteredTeams.length > 0}
                          onChange={handleToggleSelectAll}
                          className="rounded bg-stone-950 border-stone-700 text-orange-500 focus:ring-orange-400 cursor-pointer"
                          title="Select All Visible Teams"
                        />
                      </th>
                      <th className="py-2.5 px-3">Pass ID</th>
                      <th className="py-2.5 px-3">Team &amp; College</th>
                      <th className="py-2.5 px-3">Team Leader</th>
                      <th className="py-2.5 px-3">Co-Delegates</th>
                      <th className="py-2.5 px-3">Category &amp; Fee</th>
                      <th className="py-2.5 px-3">Attendance Status</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {visibleTeams.length > 0 ? (
                      visibleTeams.map((team) => {
                        const isSelected = selectedTeamIds.includes(team.teamId);
                        const cellPadding = isDenseView ? 'py-1.5 px-3' : 'py-3 px-4';
                        return (
                          <tr
                            key={team.teamId}
                            className={`hover:bg-stone-800/50 transition ${
                              isSelected
                                ? 'bg-orange-950/40'
                                : team.checkedIn
                                ? 'bg-amber-950/20'
                                : ''
                            }`}
                          >
                            {/* Checkbox */}
                            <td className={`${cellPadding} text-center`}>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleSelectRow(team.teamId)}
                                className="rounded bg-stone-950 border-stone-700 text-orange-500 focus:ring-orange-400 cursor-pointer"
                              />
                            </td>

                            {/* Pass ID */}
                            <td className={`${cellPadding} font-mono font-bold text-orange-300`}>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedTeam(team);
                                  setDetailFeedback(null);
                                  setIsDetailModalOpen(true);
                                }}
                                className="hover:underline text-left cursor-pointer block"
                                title="View full team details"
                              >
                                {team.teamId}
                              </button>
                            </td>

                            {/* Team & College */}
                            <td className={cellPadding}>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedTeam(team);
                                  setDetailFeedback(null);
                                  setIsDetailModalOpen(true);
                                }}
                                className="font-bold text-white hover:text-orange-300 text-left cursor-pointer"
                              >
                                {team.teamName}
                              </button>
                              <div className="text-[11px] text-stone-400 flex items-center gap-1">
                                <Building className="w-3 h-3 text-red-400 shrink-0" />
                                <span className="truncate max-w-[180px]">{team.college}</span>
                              </div>
                            </td>

                            {/* Team Leader */}
                            <td className={cellPadding}>
                              <div className="font-semibold text-stone-200">{team.leaderName}</div>
                              <div className="text-[11px] text-stone-400 font-mono">
                                📞 {team.leaderPhone || 'N/A'}
                              </div>
                              <div className="text-[10px] text-stone-400 truncate max-w-[160px]">
                                ✉️ {team.leaderEmail}
                              </div>
                            </td>

                            {/* Co-Delegates */}
                            <td className={cellPadding}>
                              {Array.isArray(team.memberDetails) && team.memberDetails.length > 0 ? (
                                <div className="space-y-0.5">
                                  {team.memberDetails.map((m, idx) => (
                                    <div key={idx} className="text-[11px] text-stone-300 flex items-center gap-1">
                                      <span className="w-1.5 h-1.5 rounded-full bg-orange-400 shrink-0" />
                                      <span className="truncate max-w-[140px]">{m.name}</span>
                                      {m.phone && (
                                        <span className="text-[10px] text-stone-400 font-mono">({m.phone})</span>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ) : Array.isArray(team.members) && team.members.length > 0 ? (
                                <div className="text-[11px] text-stone-300 truncate max-w-[160px]">
                                  {team.members.join(', ')}
                                </div>
                              ) : (
                                <span className="text-[11px] text-stone-400">Solo / No members</span>
                              )}
                            </td>

                            {/* Category & Fee */}
                            <td className={cellPadding}>
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                                  team.participantCategory === 'faculty'
                                    ? 'bg-red-500/20 text-red-300 border border-red-500/30'
                                    : 'bg-orange-500/20 text-orange-300 border border-orange-500/30'
                                }`}
                              >
                                {team.participantCategory || 'student'}
                              </span>
                              <div className="font-mono text-amber-400 font-bold mt-0.5">
                                ₹{team.totalFee || (team.participantCategory === 'faculty' ? 1000 : 400)}
                              </div>
                            </td>

                            {/* Attendance Status */}
                            <td className={cellPadding}>
                              {team.checkedIn ? (
                                <div>
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                    <CheckCheck className="w-3 h-3" />
                                    <span>PRESENT</span>
                                  </span>
                                  <div className="text-[10px] text-stone-400 font-mono mt-0.5">
                                    {team.checkinTime || 'Verified'}
                                  </div>
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-300 border border-amber-500/30">
                                  <span>Pending</span>
                                </span>
                              )}
                            </td>

                            {/* Action Buttons */}
                            <td className={`${cellPadding} text-right`}>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => toggleAttendance(team)}
                                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                                    team.checkedIn
                                      ? 'bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/30'
                                      : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40'
                                  }`}
                                >
                                  {team.checkedIn ? 'Undo' : 'Check-in'}
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedTeam(team);
                                    setIsDetailModalOpen(true);
                                  }}
                                  className="px-2 py-1 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 border border-stone-700 transition cursor-pointer"
                                  title="View Details"
                                >
                                  Details
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    ) : (
                      <tr>
                        <td colSpan={8} className="py-10 px-4 text-center space-y-3">
                          <div className="text-stone-300 text-sm font-semibold">
                            No teams found matching the current filter or search query.
                          </div>
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            {(activeTab !== 'all' || collegeFilter !== 'all') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveTab('all');
                                  setCollegeFilter('all');
                                  soundFX.playClick();
                                }}
                                className="px-3 py-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 text-orange-300 border border-orange-500/40 text-xs font-semibold cursor-pointer"
                              >
                                Show All Teams
                              </button>
                            )}
                            {searchQuery.trim() && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSearchQuery('');
                                  soundFX.playClick();
                                }}
                                className="px-3 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-200 border border-stone-700 text-xs font-semibold cursor-pointer"
                              >
                                Clear Search
                              </button>
                            )}
                            {searchQuery.trim() && (
                              <button
                                type="button"
                                disabled={isSearchingLive}
                                onClick={() => void handleLiveDbSearch(searchQuery)}
                                className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {isSearchingLive ? 'Searching...' : 'Search Live Database'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleSyncSheet(true)}
                              className="px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-xs font-semibold cursor-pointer"
                            >
                              Sync Live Now
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {canViewAttendance &&
                activeTab !== 'submissions' &&
                activeTab !== 'judging' &&
                activeTab !== 'certificates' &&
                activeTab !== 'analytics' &&
                activeTab !== 'access' &&
                activeTab !== 'setup' &&
                filteredTeams.length > visibleRowLimit && (
                  <div className="px-4 py-3 border-t border-stone-700/60 bg-stone-950/40 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-stone-400">
                      Showing <strong className="text-white">{visibleTeams.length}</strong> of{' '}
                      <strong className="text-white">{filteredTeams.length}</strong> teams (fast windowed view)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setVisibleRowLimit((n) => n + 75)}
                        className="px-3 py-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 text-orange-300 border border-orange-500/40 font-semibold cursor-pointer"
                      >
                        Show 75 More
                      </button>
                      <button
                        type="button"
                        onClick={() => setVisibleRowLimit(filteredTeams.length)}
                        className="px-3 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-200 border border-stone-700 font-semibold cursor-pointer"
                      >
                        Show All ({filteredTeams.length})
                      </button>
                    </div>
                  </div>
                )}
            </div>

            {/* Floating Bulk Action Bar (Docked at bottom when rows are selected) */}
            {selectedTeamIds.length > 0 && (
              <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] inset-x-3 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-40 animate-in slide-in-from-bottom-5 duration-300">
                <div className="bg-stone-900/95 backdrop-blur-xl border border-orange-500/50 rounded-2xl px-3.5 py-2.5 sm:px-5 sm:py-3 shadow-[0_15px_50px_rgba(249,115,22,0.3)] flex flex-wrap items-center justify-center sm:justify-start gap-2 sm:gap-3">
                  <div className="flex items-center gap-2 border-r border-stone-700 pr-3 text-xs">
                    <span className="w-2.5 h-2.5 rounded-full bg-orange-400 animate-pulse" />
                    <span className="font-bold text-white">{selectedTeamIds.length} Teams Selected</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleBulkMarkPresent}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-stone-950 transition cursor-pointer flex items-center gap-1.5 shadow-[0_0_15px_rgba(245,158,11,0.3)]"
                      title="Mark Present [Ctrl+B]"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      <span>Mark Present</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleBulkUnmark}
                      className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/30 transition cursor-pointer flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Revert Check-in</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleBulkCopyEmails}
                      className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer flex items-center gap-1.5"
                    >
                      <Copy className="w-3.5 h-3.5 text-red-400" />
                      <span>Copy Emails</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleBulkExportCsv}
                      className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5 text-orange-400" />
                      <span>Export CSV</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedTeamIds([])}
                      className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer ml-1"
                      title="Clear Selection"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

          </div>
        )}

        {/* ==================== CAMERA QR SCANNER MODAL ==================== */}
        {isScannerOpen && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-2.5 sm:p-4 bg-stone-950/85 backdrop-blur-xl animate-in fade-in duration-200">
            <div className="bg-stone-900/95 border border-orange-500/40 rounded-2xl sm:rounded-3xl max-w-md w-full p-4 sm:p-6 shadow-[0_20px_70px_rgba(249,115,22,0.25)] space-y-3.5 sm:space-y-4 max-h-[92dvh] overflow-y-auto overscroll-contain pb-[max(1rem,env(safe-area-inset-bottom))]">
              
              {/* Header */}
              <div className="flex items-center justify-between border-b border-stone-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-orange-500/10 border border-orange-500/30 text-orange-400">
                    <Camera className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white tracking-wide">Live Pass Scanner</h3>
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className={`w-2 h-2 rounded-full ${isCameraActive ? 'bg-amber-400 animate-pulse' : cameraError ? 'bg-amber-400' : 'bg-orange-400 animate-ping'}`} />
                      <span className="text-stone-400 font-mono">
                        {isCameraActive ? 'Camera Active' : cameraError ? 'Camera Paused' : 'Connecting Stream...'}
                      </span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={stopCameraScanner}
                  className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer"
                  title="Close Scanner"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Controls Toolbar */}
              <div className="grid grid-cols-3 gap-2 text-xs">
                {/* Continuous Rapid Kiosk Toggle */}
                <button
                  type="button"
                  onClick={() => {
                    setIsKioskMode(!isKioskMode);
                    soundFX.playClick();
                  }}
                  className={`p-2 rounded-xl border flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                    isKioskMode
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                      : 'bg-stone-950/60 border-stone-800 text-stone-400 hover:text-white'
                  }`}
                  title="Fast Scan keeps scanner open after every successful scan"
                >
                  <Zap className={`w-3.5 h-3.5 ${isKioskMode ? 'text-amber-400 fill-amber-400/30' : ''}`} />
                  <span className="text-[10px] font-bold">{isKioskMode ? 'Fast Scan ON' : 'Fast Scan OFF'}</span>
                </button>

                {/* Flip Camera */}
                <button
                  type="button"
                  onClick={handleToggleCameraFacing}
                  className="p-2 rounded-xl bg-stone-950/60 border border-stone-800 text-stone-300 hover:text-orange-300 hover:border-orange-500/30 flex flex-col items-center justify-center gap-1 transition cursor-pointer"
                  title="Switch between rear and front camera"
                >
                  <FlipHorizontal className="w-3.5 h-3.5 text-orange-400" />
                  <span className="text-[10px] font-bold">{cameraFacingMode === 'environment' ? 'Rear Cam' : 'Front Cam'}</span>
                </button>

                {/* Upload / Paste Image QR */}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="p-2 rounded-xl bg-stone-950/60 border border-stone-800 text-stone-300 hover:text-red-300 hover:border-red-500/30 flex flex-col items-center justify-center gap-1 transition cursor-pointer"
                  title="Upload QR screenshot or press Ctrl+V to paste"
                >
                  <Upload className="w-3.5 h-3.5 text-red-400" />
                  <span className="text-[10px] font-bold">Upload / Ctrl+V</span>
                </button>
                <input
                  type="file"
                  ref={fileInputRef}
                  accept="image/*"
                  onChange={handleScanImageFile}
                  className="hidden"
                />
              </div>

              {/* Viewfinder Viewport Container */}
              <div className="relative w-full aspect-square max-w-[260px] sm:max-w-[320px] mx-auto rounded-2xl sm:rounded-3xl overflow-hidden bg-stone-950 border border-orange-500/30 shadow-[inset_0_0_20px_rgba(0,0,0,0.8)] flex items-center justify-center">
                
                {/* Futuristic HUD Corner Brackets */}
                <div className="absolute top-3 left-3 w-5 h-5 border-t-2 border-l-2 border-orange-400 rounded-tl-lg pointer-events-none z-10 shadow-[0_0_8px_#f97316]" />
                <div className="absolute top-3 right-3 w-5 h-5 border-t-2 border-r-2 border-orange-400 rounded-tr-lg pointer-events-none z-10 shadow-[0_0_8px_#f97316]" />
                <div className="absolute bottom-3 left-3 w-5 h-5 border-b-2 border-l-2 border-orange-400 rounded-bl-lg pointer-events-none z-10 shadow-[0_0_8px_#f97316]" />
                <div className="absolute bottom-3 right-3 w-5 h-5 border-b-2 border-r-2 border-orange-400 rounded-br-lg pointer-events-none z-10 shadow-[0_0_8px_#f97316]" />

                {/* Laser Scanning Line */}
                {isCameraActive && (
                  <div className="absolute inset-x-6 h-[2px] bg-gradient-to-r from-transparent via-orange-400 to-transparent shadow-[0_0_12px_#f97316] animate-scanner-laser pointer-events-none z-20" />
                )}

                {/* Live Camera Stream Mount Node */}
                <div id="organizer-qr-reader" className="w-full h-full flex items-center justify-center" />

                {/* Camera Error / Permission Fallback */}
                {cameraError && (
                  <div className="absolute inset-0 bg-stone-950/95 flex flex-col items-center justify-center p-6 text-center space-y-3 z-30">
                    <ShieldAlert className="w-10 h-10 text-amber-400 animate-pulse" />
                    <p className="text-xs text-stone-300 leading-relaxed font-medium">
                      {cameraError}
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => startCameraScanner()}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-orange-500 hover:bg-orange-400 text-stone-950 transition cursor-pointer"
                      >
                        Retry Camera
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                      >
                        Pick QR Image
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* In-Modal Quick ID / Search Input Fallback */}
              <div className="space-y-1.5">
                <div className="relative">
                  <input
                    type="text"
                    value={modalManualQuery}
                    onChange={(e) => setModalManualQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && modalManualQuery.trim()) {
                        void handleProcessScannedCode(modalManualQuery);
                        setModalManualQuery('');
                      }
                    }}
                    placeholder="Or enter Pass ID, Email, Phone..."
                    className="w-full bg-stone-950/70 border border-stone-700/80 rounded-xl px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500 transition pr-20"
                  />
                  <button
                    type="button"
                    disabled={!modalManualQuery.trim()}
                    onClick={() => {
                      if (modalManualQuery.trim()) {
                        void handleProcessScannedCode(modalManualQuery);
                        setModalManualQuery('');
                      }
                    }}
                    className="absolute right-1 top-1 bottom-1 px-2.5 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-40 disabled:hover:bg-orange-500 text-stone-950 font-bold text-[11px] transition cursor-pointer flex items-center gap-1"
                  >
                    <span>Check In</span>
                  </button>
                </div>
              </div>

              {/* Scan Feedback Banner */}
              {scanFeedback && (
                <div
                  className={`p-2.5 rounded-xl border text-xs text-center font-semibold animate-in fade-in ${
                    lastScannedAlreadyCheckedIn && lastScannedTeam
                      ? 'bg-amber-950/70 border-amber-500/50 text-amber-200'
                      : scanFeedback.startsWith('⚠️')
                        ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                        : 'bg-emerald-950/60 border-emerald-500/45 text-emerald-200'
                  }`}
                >
                  {scanFeedback}
                </div>
              )}

              {/* Complete Scanned Team & Members Details Card */}
              {lastScannedTeam && (() => {
                const detailMembers =
                  Array.isArray(lastScannedTeam.memberDetails) && lastScannedTeam.memberDetails.length > 0
                    ? lastScannedTeam.memberDetails
                    : [];
                const nameMembers =
                  Array.isArray(lastScannedTeam.members)
                    ? lastScannedTeam.members
                    : typeof lastScannedTeam.members === 'string' && lastScannedTeam.members.trim()
                      ? lastScannedTeam.members.split(',').map((s) => s.trim()).filter(Boolean)
                      : [];
                const coDelegateCount = detailMembers.length > 0 ? detailMembers.length : nameMembers.length;
                const totalDelegatesCount = 1 + coDelegateCount;
                const isInternal = lastScannedTeam.collegeType === 'internal';
                const pStatus = isInternal ? 'verified' : lastScannedTeam.paymentStatus || 'pending';
                const paymentBadgeCls =
                  pStatus === 'verified'
                    ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                    : pStatus === 'rejected'
                      ? 'bg-rose-500/25 text-rose-200 border-rose-500/50'
                      : 'bg-amber-500/20 text-amber-200 border-amber-500/40';
                return (
                  <div
                    ref={lastScannedCardRef}
                    className={`rounded-2xl border p-3.5 space-y-3 text-xs animate-in fade-in ${
                      !isInternal && pStatus === 'rejected'
                        ? 'bg-rose-950/40 border-rose-500/50'
                        : lastScannedAlreadyCheckedIn
                          ? 'bg-amber-950/30 border-amber-500/45'
                          : 'bg-stone-950/85 border-emerald-500/40'
                    }`}
                  >
                    {/* Pro Check-In Status Banner (First Scan vs Repeat Scan) */}
                    {lastScannedAlreadyCheckedIn ? (
                      <div className="rounded-xl bg-amber-500/15 border border-amber-400/55 px-3 py-2.5 flex items-start gap-2.5">
                        <ShieldAlert className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="font-extrabold text-amber-200 text-xs flex flex-wrap items-center gap-1.5">
                            <span>Your team attendance is already marked!</span>
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/25 border border-amber-400/40 text-[10px] font-mono">
                              Scan #{lastScannedMeta?.scanNumber || 2}
                            </span>
                          </div>
                          <div className="text-[11px] text-amber-100/90 mt-0.5 leading-snug">
                            First checked in{' '}
                            <strong className="font-mono text-white">
                              {lastScannedMeta?.originalCheckinTime || lastScannedTeam.checkinTime
                                ? new Date(
                                    lastScannedMeta?.originalCheckinTime || lastScannedTeam.checkinTime!
                                  ).toLocaleString([], {
                                    day: '2-digit',
                                    month: 'short',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                    second: '2-digit',
                                  })
                                : 'earlier'}
                            </strong>
                            {(lastScannedMeta?.originalVerifiedBy || lastScannedTeam.verifiedBy) && (
                              <>
                                {' '}
                                by{' '}
                                <strong className="text-white">
                                  {lastScannedMeta?.originalVerifiedBy || lastScannedTeam.verifiedBy}
                                </strong>
                              </>
                            )}
                            . Original record preserved.
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl bg-emerald-500/15 border border-emerald-400/50 px-3 py-2 flex items-center gap-2">
                        <CheckCheck className="w-4 h-4 text-emerald-300 shrink-0" />
                        <div className="text-[11px] text-emerald-100">
                          <strong className="text-emerald-200">Your team attendance is marked!</strong>{' '}
                          <span className="font-mono text-emerald-300">
                            First scan verified
                            {lastScannedMeta?.originalCheckinTime
                              ? ` · ${new Date(lastScannedMeta.originalCheckinTime).toLocaleTimeString()}`
                              : ''}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Top Identity Strip */}
                    <div className="flex items-start justify-between gap-2 border-b border-stone-800 pb-2.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h4 className="font-bold text-sm text-white truncate">{lastScannedTeam.teamName}</h4>
                          <span className="px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-200 border border-orange-500/35 text-[10px] font-bold">
                            {totalDelegatesCount} Delegate{totalDelegatesCount === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-orange-300 mt-0.5">{lastScannedTeam.teamId}</div>
                        <div className="text-[11px] text-stone-300 mt-0.5 truncate">
                          {lastScannedTeam.college || '—'} · {isInternal ? 'SIMATS Internal' : 'External'} ·{' '}
                          <span className="capitalize">{lastScannedTeam.participantCategory || 'student'}</span>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${paymentBadgeCls}`}
                      >
                        {isInternal
                          ? 'Free ✓'
                          : pStatus === 'verified'
                            ? 'Paid ✓'
                            : pStatus === 'rejected'
                              ? 'Pay Hold!'
                              : 'Pay Pending'}
                      </span>
                    </div>

                    {/* Fee & Ref Summary */}
                    <div className="grid grid-cols-2 gap-2 text-[11px] bg-stone-900/70 rounded-xl p-2 border border-stone-800">
                      <div>
                        <span className="text-stone-400 block text-[10px] uppercase">Fee</span>
                        <span className="font-mono font-bold text-amber-300">
                          {isInternal ? '₹0 (SIMATS)' : `₹${lastScannedTeam.totalFee ?? 0}`}
                        </span>
                        {!isInternal && Number(lastScannedTeam.addonFeeAmount || 0) > 0 && (
                          <span className="text-cyan-300 font-semibold ml-1">(+₹{lastScannedTeam.addonFeeAmount})</span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <span className="text-stone-400 block text-[10px] uppercase">
                          {isInternal ? 'SIMATS Reg No' : 'UTR / Ref ID'}
                        </span>
                        <span className="font-mono text-stone-200 truncate block">
                          {isInternal
                            ? lastScannedTeam.internalRegNo || lastScannedTeam.txnId || '—'
                            : lastScannedTeam.txnId || '—'}
                        </span>
                        {lastScannedTeam.addonTxnId && (
                          <span className="font-mono text-cyan-300 text-[10px] truncate block">
                            Add-on: {lastScannedTeam.addonTxnId}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Team Leader */}
                    <div className="rounded-xl bg-stone-900/80 border border-orange-500/25 p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] uppercase font-bold tracking-wider text-orange-300">
                          Member 1 · Team Leader
                        </span>
                        {lastScannedTeam.leaderDesignation && (
                          <span className="text-[10px] text-stone-400 truncate max-w-[140px]">
                            {lastScannedTeam.leaderDesignation}
                          </span>
                        )}
                      </div>
                      <div className="font-bold text-white text-xs">{lastScannedTeam.leaderName || '—'}</div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono">
                        {lastScannedTeam.leaderPhone && (
                          <a
                            href={`tel:${lastScannedTeam.leaderPhone.replace(/[^0-9+]/g, '')}`}
                            className="text-amber-300 hover:underline"
                          >
                            📞 {lastScannedTeam.leaderPhone}
                          </a>
                        )}
                        {lastScannedTeam.leaderEmail && (
                          <span className="text-cyan-300 break-all">{lastScannedTeam.leaderEmail}</span>
                        )}
                      </div>
                    </div>

                    {/* Co-Delegates / Team Members */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] uppercase font-bold tracking-wider text-cyan-300">
                        <span>Co-Delegates / Team Members ({coDelegateCount})</span>
                        {loadingLastScannedDetails && (
                          <span className="text-stone-400 normal-case font-normal">Loading full info...</span>
                        )}
                      </div>
                      {detailMembers.length > 0 ? (
                        <div className="space-y-1.5">
                          {detailMembers.map((m, idx) => (
                            <div
                              key={idx}
                              className="rounded-xl bg-stone-900/75 border border-stone-800 px-2.5 py-2 space-y-0.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-white text-xs">
                                  Member {idx + 2}: {m.name}
                                </span>
                                {m.designation && (
                                  <span className="text-[10px] text-stone-400 truncate max-w-[120px]">
                                    {m.designation}
                                  </span>
                                )}
                              </div>
                              {(m.phone || m.email) && (
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono">
                                  {m.phone && (
                                    <a
                                      href={`tel:${String(m.phone).replace(/[^0-9+]/g, '')}`}
                                      className="text-amber-300 hover:underline"
                                    >
                                      📞 {m.phone}
                                    </a>
                                  )}
                                  {m.email && <span className="text-cyan-300 break-all">{m.email}</span>}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : nameMembers.length > 0 ? (
                        <div className="space-y-1">
                          {nameMembers.map((name, idx) => (
                            <div
                              key={idx}
                              className="rounded-lg bg-stone-900/70 border border-stone-800 px-2.5 py-1.5 text-stone-200 text-xs"
                            >
                              Member {idx + 2}: <span className="font-semibold text-white">{name}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-stone-400 italic">No co-delegates registered.</div>
                      )}
                    </div>

                    {/* Action Row */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-stone-800">
                      <button
                        type="button"
                        onClick={async () => {
                          soundFX.playClick();
                          const t = lastScannedTeam;
                          setSelectedTeam(t);
                          setIsDetailModalOpen(true);
                          await stopCameraScanner();
                        }}
                        className="flex-1 min-w-[140px] px-3 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-stone-950 font-bold text-[11px] transition cursor-pointer"
                      >
                        Full Details &amp; Proofs
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          soundFX.playClick();
                          const id = lastScannedTeam.teamId;
                          await SynoraApi.unmarkAttendance(id);
                          loadAttendanceData();
                          setSessionScanHistory((prev) => prev.filter((s) => s.teamId !== id));
                          setLastScannedTeam(null);
                          setLastScannedAlreadyCheckedIn(false);
                          setScanFeedback(`↩️ Undid check-in for ${id}`);
                        }}
                        className="px-3 py-2 rounded-xl bg-rose-950/70 hover:bg-rose-900 border border-rose-500/40 text-rose-200 font-semibold text-[11px] cursor-pointer"
                      >
                        Undo Check-in
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLastScannedTeam(null);
                          setLastScannedAlreadyCheckedIn(false);
                          setScanFeedback(null);
                        }}
                        className="px-3 py-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-200 font-semibold text-[11px] cursor-pointer"
                      >
                        Next Scan
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Session Scan History */}
              {sessionScanHistory.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11px] text-stone-400 font-mono">
                    <span>Scanned in this session ({sessionScanHistory.length}):</span>
                    <button
                      type="button"
                      onClick={() => setSessionScanHistory([])}
                      className="text-[10px] text-stone-400 hover:text-white"
                    >
                      Clear Log
                    </button>
                  </div>
                  <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
                    {sessionScanHistory.map((item, idx) => (
                      <div
                        key={`${item.teamId}-${idx}`}
                        className="p-2 rounded-lg bg-stone-950/60 border border-stone-800 text-xs flex items-center justify-between gap-2"
                      >
                        <button
                          type="button"
                          onClick={async () => {
                            soundFX.playClick();
                            const found = teams.find((t) => t.teamId === item.teamId) || SynoraApi.getAllTeams().find((t) => t.teamId === item.teamId);
                            if (found) {
                              setLastScannedTeam(found);
                              setLastScannedAlreadyCheckedIn(Boolean(item.alreadyCheckedIn));
                              setLastScannedMeta({
                                scanNumber: item.scanNumber || (item.alreadyCheckedIn ? 2 : 1),
                                originalCheckinTime: found.checkinTime,
                                originalVerifiedBy: found.verifiedBy,
                              });
                              setLoadingLastScannedDetails(true);
                              const proofs = await fetchTeamProofsFromSupabase(found.teamId);
                              setLoadingLastScannedDetails(false);
                              if (proofs) {
                                setLastScannedTeam((prev) =>
                                  prev && prev.teamId === found.teamId
                                    ? {
                                        ...prev,
                                        ...proofs,
                                        memberDetails:
                                          proofs.memberDetails && proofs.memberDetails.length > 0
                                            ? proofs.memberDetails
                                            : prev.memberDetails,
                                      }
                                    : prev
                                );
                              }
                            }
                          }}
                          className="truncate mr-1 text-left cursor-pointer hover:text-orange-200 flex-1 min-w-0"
                          title="Tap to view complete team member details"
                        >
                          <span className="font-bold text-white">{item.teamName}</span>{' '}
                          <span className="text-[10px] font-mono text-orange-300">({item.teamId})</span>
                          {item.memberCount ? (
                            <span className="text-[10px] text-cyan-300 ml-1">· {item.memberCount} mem</span>
                          ) : null}
                          {item.alreadyCheckedIn ? (
                            <span className="text-[10px] text-amber-300 font-semibold ml-1">
                              · #{item.scanNumber || 2} marked
                            </span>
                          ) : null}
                        </button>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <span className="text-[10px] text-stone-400 font-mono">{item.time}</span>
                          <button
                            type="button"
                            onClick={async () => {
                              soundFX.playClick();
                              await SynoraApi.unmarkAttendance(item.teamId);
                              loadAttendanceData();
                              setSessionScanHistory((prev) => prev.filter((s) => s.teamId !== item.teamId));
                              if (lastScannedTeam?.teamId === item.teamId) {
                                setLastScannedTeam(null);
                              }
                            }}
                            className="text-[10px] text-red-400 hover:text-red-300 underline cursor-pointer"
                          >
                            Undo
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Footer */}
              <div className="flex items-center justify-between pt-1 border-t border-stone-800/80">
                <span className="text-[10px] font-mono text-stone-400">
                  SYNORA Fast Desk
                </span>
                <button
                  type="button"
                  onClick={stopCameraScanner}
                  className="px-4 py-1.5 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                >
                  Done Scanning
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TEAM FULL DETAILS MODAL ==================== */}
        {isDetailModalOpen && selectedTeam && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-4 bg-stone-950/80 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-stone-900 border border-red-500/40 rounded-2xl sm:rounded-3xl max-w-2xl w-full p-4 sm:p-8 shadow-[0_20px_60px_rgba(239,68,68,0.3)] space-y-5 max-h-[92dvh] overflow-y-auto overscroll-contain">
              
              {/* Header */}
              <div className="flex items-start justify-between border-b border-stone-700 pb-4">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-mono font-bold text-xs bg-orange-500/20 text-orange-300 border border-orange-500/30 px-2.5 py-0.5 rounded-full">
                      {selectedTeam.teamId}
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-bold uppercase ${
                        selectedTeam.participantCategory === 'faculty'
                          ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                          : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      }`}
                    >
                      {selectedTeam.participantCategory || 'Student'} Tier
                    </span>
                  </div>
                  <h3 className="font-display font-extrabold text-2xl text-white">
                    {selectedTeam.teamName}
                  </h3>
                  <div className="text-xs text-stone-400 mt-0.5">
                    {selectedTeam.college} ({selectedTeam.collegeType === 'internal' ? 'SIMATS Internal' : 'External University'})
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsDetailModalOpen(false)}
                  className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Attendance Status Banner */}
              <div
                className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${
                  selectedTeam.checkedIn
                    ? 'bg-amber-950/40 border-amber-500/40'
                    : 'bg-amber-950/30 border-amber-500/30'
                }`}
              >
                <div>
                  <div className="text-xs font-semibold text-stone-300">Attendance Status:</div>
                  <div className="font-bold text-base mt-0.5 flex items-center gap-2">
                    {selectedTeam.checkedIn ? (
                      <>
                        <CheckCheck className="w-5 h-5 text-amber-400" />
                        <span className="text-amber-300">PRESENT · Eligible for Certificate</span>
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-4 h-4 text-amber-400" />
                        <span className="text-amber-300">Pending Check-in</span>
                      </>
                    )}
                  </div>
                  {selectedTeam.checkinTime && (
                    <div className="text-[11px] text-stone-400 font-mono mt-0.5">
                      Checked in at: {selectedTeam.checkinTime} (by {selectedTeam.verifiedBy || 'Organizer'})
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => toggleAttendance(selectedTeam)}
                  className={`px-5 py-2.5 rounded-xl font-bold text-xs transition cursor-pointer shadow ${
                    selectedTeam.checkedIn
                      ? 'bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/40'
                      : 'bg-amber-500 hover:bg-amber-400 text-stone-950 shadow-[0_0_15px_rgba(245,158,11,0.3)]'
                  }`}
                >
                  {selectedTeam.checkedIn ? 'Undo Check-in' : '✅ Mark Present & Confirm'}
                </button>
              </div>

              {/* Primary Leader Details */}
              <div className="p-4 rounded-2xl bg-orange-950/30 border border-orange-500/30 space-y-2">
                <div className="flex items-center gap-2 text-orange-300 font-bold text-xs uppercase tracking-wider">
                  <GraduationCap className="w-4 h-4" />
                  <span>Team Leader (Member 1)</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-stone-400">Full Name:</span>{' '}
                    <strong className="text-white">{selectedTeam.leaderName}</strong>
                  </div>
                  <div>
                    <span className="text-stone-400">WhatsApp / Mobile:</span>{' '}
                    <strong className="text-amber-400 font-mono">{selectedTeam.leaderPhone || 'N/A'}</strong>
                  </div>
                  <div>
                    <span className="text-stone-400">Email Address:</span>{' '}
                    <strong className="text-stone-200">{selectedTeam.leaderEmail}</strong>
                  </div>
                  <div>
                    <span className="text-stone-400">Designation / Year:</span>{' '}
                    <strong className="text-red-300">{selectedTeam.leaderDesignation || 'N/A'}</strong>
                  </div>
                </div>
              </div>

              {/* Co-Delegates Breakdown */}
              <div className="space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-red-300 flex items-center gap-1.5">
                  <Users className="w-4 h-4" />
                  <span>Accompanying Team Members</span>
                </div>

                {Array.isArray(selectedTeam.memberDetails) && selectedTeam.memberDetails.length > 0 ? (
                  <div className="grid grid-cols-1 gap-2.5">
                    {selectedTeam.memberDetails.map((m, idx) => (
                      <div
                        key={idx}
                        className="p-3.5 rounded-xl bg-stone-950/60 border border-stone-700 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-bold text-white flex items-center gap-2">
                            <span className="w-5 h-5 rounded-full bg-red-600/40 border border-red-400/50 text-red-300 flex items-center justify-center text-[10px]">
                              {idx + 2}
                            </span>
                            <span>{m.name}</span>
                            <span className="text-[10px] text-stone-400 font-mono">({m.role || `Member ${idx + 2}`})</span>
                          </div>
                          <div className="text-[11px] text-stone-400 mt-1 flex flex-wrap gap-x-3 gap-y-1">
                            {m.phone && <span>📞 {m.phone}</span>}
                            {m.email && <span>✉️ {m.email}</span>}
                            {m.designation && <span className="text-red-300">🎓 {m.designation}</span>}
                          </div>
                        </div>
                        <span className="text-[10px] font-semibold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20 self-start sm:self-auto">
                          Certificate Eligible
                        </span>
                      </div>
                    ))}
                  </div>
                ) : Array.isArray(selectedTeam.members) && selectedTeam.members.length > 0 ? (
                  <div className="p-3 rounded-xl bg-stone-950/60 border border-stone-700 text-xs">
                    {selectedTeam.members.map((m, idx) => (
                      <div key={idx} className="py-1 text-stone-200">
                        👤 Member {idx + 2}: <strong>{m}</strong>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-stone-400 italic p-3">No co-delegates listed.</div>
                )}
              </div>

              {/* Problem Statement, Submissions & Certificate Status */}
              <div className="p-4 rounded-2xl bg-indigo-950/25 border border-indigo-500/30 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold uppercase tracking-wider text-indigo-300 flex items-center gap-1.5">
                    <FileText className="w-4 h-4" />
                    Problem Statement &amp; Submission
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        selectedTeam.registrationEditUnlocked
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      }`}
                    >
                      {selectedTeam.registrationEditUnlocked ? 'Reg Edit Open' : 'Reg Locked ✓'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        selectedTeam.problemStatementLocked
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-stone-800 text-stone-400 border-stone-700'
                      }`}
                    >
                      {selectedTeam.problemStatementLocked ? 'PS Locked ✓' : 'PS Unlocked'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        selectedTeam.certificateStatus === 'issued'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-stone-800 text-stone-400 border-stone-700'
                      }`}
                    >
                      Cert: {selectedTeam.certificateStatus || 'pending'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-white font-medium">
                    {selectedTeam.problemStatement || 'No problem statement selected yet.'}
                  </div>
                  {isStrictOwner && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyDetailAction}
                        onClick={() => void handleToggleRegistrationEditAccess(selectedTeam)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                          selectedTeam.registrationEditUnlocked
                            ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border-rose-500/35'
                            : 'bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border-cyan-500/35'
                        }`}
                      >
                        {selectedTeam.registrationEditUnlocked ? 'Lock Reg Edit' : 'Allow Reg Edit'}
                      </button>
                      {selectedTeam.problemStatementLocked && (
                        <button
                          type="button"
                          disabled={busyDetailAction}
                          onClick={() => void handleUnlockSelectedTeamPS(selectedTeam.teamId)}
                          className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          Allow PS Change
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {detailFeedback && (
                  <div className="text-[11px] text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-2.5 py-1.5">
                    {detailFeedback}
                  </div>
                )}

                {(selectedTeam.submissionRepoUrl ||
                  selectedTeam.submissionDemoUrl ||
                  selectedTeam.submissionDeckUrl ||
                  selectedTeam.submissionSummary) && (
                  <div className="pt-2 border-t border-indigo-500/20 space-y-1.5">
                    <div className="flex flex-wrap gap-2">
                      {selectedTeam.submissionRepoUrl && /^https?:\/\//i.test(selectedTeam.submissionRepoUrl.trim()) && (
                        <a
                          href={selectedTeam.submissionRepoUrl.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-900 border border-stone-700 text-cyan-300 hover:border-cyan-500/50"
                        >
                          <GitBranch className="w-3 h-3" /> GitHub Repo
                        </a>
                      )}
                      {selectedTeam.submissionDemoUrl && /^https?:\/\//i.test(selectedTeam.submissionDemoUrl.trim()) && (
                        <a
                          href={selectedTeam.submissionDemoUrl.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-900 border border-stone-700 text-emerald-300 hover:border-emerald-500/50"
                        >
                          <Globe className="w-3 h-3" /> Live Demo
                        </a>
                      )}
                      {selectedTeam.submissionDeckUrl && (
                        <button
                          type="button"
                          disabled={openingDocLabel === 'Pitch Deck'}
                          onClick={() =>
                            void handleOpenPrivateDoc('submissions', selectedTeam.submissionDeckUrl!, 'Pitch Deck')
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-900 border border-stone-700 text-amber-300 hover:border-amber-500/50 cursor-pointer disabled:opacity-50"
                        >
                          <ExternalLink className="w-3 h-3" />
                          {openingDocLabel === 'Pitch Deck' ? 'Opening...' : 'Pitch Deck'}
                        </button>
                      )}
                    </div>
                    {selectedTeam.submissionTechStack && (
                      <div className="text-[11px] text-stone-400">
                        Stack: <span className="text-stone-200">{selectedTeam.submissionTechStack}</span>
                      </div>
                    )}
                    {selectedTeam.submissionSummary && (
                      <div className="text-[11px] text-stone-300">{selectedTeam.submissionSummary}</div>
                    )}
                  </div>
                )}

                {selectedTeam.certificateEmailedAt && (
                  <div className="text-[11px] text-emerald-300">
                    Certificate emailed at: {new Date(selectedTeam.certificateEmailedAt).toLocaleString()}
                  </div>
                )}
              </div>

              {/* Payment Details */}
              <div className="p-4 rounded-2xl bg-stone-950/60 border border-stone-700 text-xs grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <span className="text-stone-400">Total Registration Fee:</span>
                  <div className="font-mono font-bold text-base text-amber-400">
                    {selectedTeam.collegeType === 'internal'
                      ? '₹0 (SIMATS Free)'
                      : `₹${selectedTeam.totalFee ?? (selectedTeam.participantCategory === 'faculty' ? 500 : 200)}`}
                  </div>
                  {selectedTeam.collegeType !== 'internal' && Number(selectedTeam.addonFeeAmount || 0) > 0 && (
                    <div className="text-[11px] text-cyan-300 font-semibold mt-0.5">
                      Includes +₹{selectedTeam.addonFeeAmount} Add-on Member Fee
                    </div>
                  )}
                </div>

                <div>
                  <span className="text-stone-400">
                    {selectedTeam.collegeType === 'internal' ? 'SIMATS Reg No:' : 'Original UPI Ref / UTR ID:'}
                  </span>
                  <div className="font-mono font-bold text-orange-300">
                    {selectedTeam.collegeType === 'internal'
                      ? selectedTeam.internalRegNo || selectedTeam.txnId || 'SIMATS Verified'
                      : selectedTeam.txnId || 'Verified via UPI'}
                  </div>
                  {selectedTeam.addonTxnId && (
                    <div className="mt-1">
                      <span className="text-stone-400 block text-[11px]">Add-on Member UTR ID:</span>
                      <span className="font-mono font-bold text-cyan-300">{selectedTeam.addonTxnId}</span>
                    </div>
                  )}
                </div>

                {(selectedTeam.paymentScreenshotBase64 ||
                  selectedTeam.paymentScreenshotUrl ||
                  selectedTeam.addonPaymentScreenshotUrl ||
                  selectedTeam.collegeIdCardBase64 ||
                  selectedTeam.collegeIdCardUrl ||
                  loadingTeamProofs) ? (
                  <div className="sm:col-span-2 pt-2 border-t border-stone-800 flex flex-wrap items-center gap-3">
                    {loadingTeamProofs &&
                      !selectedTeam.paymentScreenshotBase64 &&
                      !selectedTeam.paymentScreenshotUrl &&
                      !selectedTeam.addonPaymentScreenshotUrl &&
                      !selectedTeam.collegeIdCardBase64 &&
                      !selectedTeam.collegeIdCardUrl && (
                        <span className="text-[11px] text-stone-400 italic">Checking attached proof...</span>
                      )}
                    {selectedTeam.paymentScreenshotBase64 && (
                      <button
                        type="button"
                        onClick={() => setIsReceiptModalOpen(true)}
                        className="text-xs font-bold text-orange-400 hover:text-orange-300 underline flex items-center gap-1 cursor-pointer"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>View Uploaded Payment Receipt</span>
                      </button>
                    )}
                    {selectedTeam.paymentScreenshotUrl && (
                      <button
                        type="button"
                        disabled={openingDocLabel === 'Payment Receipt'}
                        onClick={() =>
                          void handleOpenPrivateDoc('receipts', selectedTeam.paymentScreenshotUrl!, 'Payment Receipt')
                        }
                        className="text-xs font-bold text-cyan-300 hover:text-cyan-200 underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{openingDocLabel === 'Payment Receipt' ? 'Signing Link...' : 'Open Receipt (Storage)'}</span>
                      </button>
                    )}
                    {selectedTeam.addonPaymentScreenshotUrl && (
                      <button
                        type="button"
                        disabled={openingDocLabel === 'Add-on Payment Receipt'}
                        onClick={() =>
                          void handleOpenPrivateDoc('receipts', selectedTeam.addonPaymentScreenshotUrl!, 'Add-on Payment Receipt')
                        }
                        className="text-xs font-bold text-amber-300 hover:text-amber-200 underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>
                          {openingDocLabel === 'Add-on Payment Receipt'
                            ? 'Signing Link...'
                            : `Open Add-on Receipt (+₹${selectedTeam.addonFeeAmount || 0})`}
                        </span>
                      </button>
                    )}
                    {selectedTeam.collegeIdCardBase64 && !selectedTeam.collegeIdCardUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setPrivateDocPreview({
                            label: 'College ID Card',
                            url: selectedTeam.collegeIdCardBase64!,
                            isPdf: /^data:application\/pdf/i.test(selectedTeam.collegeIdCardBase64!),
                          })
                        }
                        className="text-xs font-bold text-emerald-300 hover:text-emerald-200 underline flex items-center gap-1 cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>View College ID Card</span>
                      </button>
                    )}
                    {selectedTeam.collegeIdCardUrl && (
                      <button
                        type="button"
                        disabled={openingDocLabel === 'College ID Card'}
                        onClick={() =>
                          void handleOpenPrivateDoc('receipts', selectedTeam.collegeIdCardUrl!, 'College ID Card')
                        }
                        className="text-xs font-bold text-emerald-300 hover:text-emerald-200 underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{openingDocLabel === 'College ID Card' ? 'Signing Link...' : 'Open College ID Card'}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="sm:col-span-2 pt-2 border-t border-stone-800 text-[11px] text-stone-500 italic">
                    No receipt or ID card proof attached for this registration record.
                  </div>
                )}

                {Array.isArray(selectedTeam.paymentHistory) && selectedTeam.paymentHistory.length > 0 && (
                  <div className="sm:col-span-2 pt-2 border-t border-stone-800 space-y-1.5">
                    <div className="text-[10px] uppercase font-bold tracking-wider text-cyan-300">
                      Add-on Payment History ({selectedTeam.paymentHistory.length})
                    </div>
                    {selectedTeam.paymentHistory.map((h, i) => (
                      <div key={i} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-stone-900 border border-stone-800 text-[11px]">
                        <span className="text-stone-300">
                          {h.prevMembers ?? '?'} → {h.newMembers ?? '?'} delegates ·{' '}
                          <strong className="text-amber-300">+₹{h.extraFee}</strong> (₹{h.prevFee ?? 0} → ₹{h.newFee ?? 0})
                          {h.txnId ? <span className="font-mono text-cyan-300 ml-2">UTR: {h.txnId}</span> : null}
                        </span>
                        {h.receiptUrl && (
                          <button
                            type="button"
                            onClick={() => void handleOpenPrivateDoc('receipts', h.receiptUrl!, `Add-on Receipt #${i + 1}`)}
                            className="text-amber-300 hover:text-amber-200 underline font-semibold cursor-pointer"
                          >
                            View Receipt
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Actions Footer */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-700">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(selectedTeam.teamId);
                      setCopiedTeamId(true);
                      setTimeout(() => setCopiedTeamId(false), 2000);
                    }}
                    className="px-3 py-2 rounded-xl text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-stone-300 border border-stone-700 transition cursor-pointer flex items-center gap-1.5"
                  >
                    {copiedTeamId ? <Check className="w-3.5 h-3.5 text-amber-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedTeamId ? 'Copied ID!' : 'Copy ID'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePrintBadge(selectedTeam)}
                    className="px-3 py-2 rounded-xl text-xs font-semibold bg-orange-600/20 hover:bg-orange-600/30 text-orange-200 border border-orange-500/40 transition cursor-pointer flex items-center gap-1.5"
                    title="Print Entry Pass Badge"
                  >
                    <Printer className="w-3.5 h-3.5 text-orange-400" />
                    <span>Print Badge</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyDetailAction}
                    onClick={async () => {
                      setBusyDetailAction(true);
                      try {
                        await handleResendRegistrationEmail(selectedTeam);
                      } finally {
                        setBusyDetailAction(false);
                      }
                    }}
                    className="px-3 py-2 rounded-xl text-xs font-semibold bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-500/40 transition cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                    title={`Resend official confirmation email to ${selectedTeam.leaderEmail}`}
                  >
                    <Mail className="w-3.5 h-3.5 text-sky-300" />
                    <span>Resend Mail</span>
                  </button>

                  {isStrictOwner && (
                    <button
                      type="button"
                      disabled={isDeletingTeam}
                      onClick={() => setTeamToDelete(selectedTeam)}
                      className="px-3 py-2 rounded-xl text-xs font-semibold bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 border border-rose-500/40 transition cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                      title="Permanently delete this team registration"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Registration</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {onOpenPass && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsDetailModalOpen(false);
                        onOpenPass(selectedTeam.teamId);
                      }}
                      className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600/30 hover:bg-red-600/40 text-red-200 border border-red-400/40 transition cursor-pointer flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open Digital Pass</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsDetailModalOpen(false)}
                    className="px-5 py-2 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== PRIVATE DOCUMENT PREVIEW MODAL (SIGNED URL) ==================== */}
        {privateDocPreview && (
          <div className="fixed inset-0 z-[1060] flex items-center justify-center p-4 bg-stone-950/90 backdrop-blur-md">
            <div className="bg-stone-900 border border-emerald-500/40 rounded-3xl max-w-3xl w-full p-5 sm:p-6 shadow-[0_20px_60px_rgba(16,185,129,0.2)] space-y-4">
              <div className="flex items-center justify-between gap-3 border-b border-stone-800 pb-3">
                <div>
                  <h3 className="font-display font-bold text-base text-white">{privateDocPreview.label}</h3>
                  <p className="text-[11px] text-emerald-300/90">
                    Protected private file · temporary signed link (expires in 5 minutes)
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={privateDocPreview.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 text-xs font-semibold"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open in New Tab</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setPrivateDocPreview(null)}
                    className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="rounded-2xl bg-stone-950 border border-stone-800 overflow-hidden max-h-[70vh] flex items-center justify-center">
                {privateDocPreview.isPdf ? (
                  <iframe
                    src={privateDocPreview.url}
                    title={privateDocPreview.label}
                    className="w-full h-[65vh] bg-white"
                  />
                ) : (
                  <img
                    src={privateDocPreview.url}
                    alt={privateDocPreview.label}
                    className="max-h-[68vh] w-auto object-contain"
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== DELETE REGISTRATION CONFIRMATION MODAL ==================== */}
        {teamToDelete && (
          <div className="fixed inset-0 z-[1050] flex items-center justify-center p-4 bg-stone-950/85 backdrop-blur-md">
            <div className="bg-stone-900 border border-rose-500/50 rounded-3xl max-w-md w-full p-6 sm:p-7 shadow-[0_20px_60px_rgba(244,63,94,0.3)] space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400 shrink-0">
                    <Trash2 className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display font-extrabold text-lg text-white">
                      Delete Registration?
                    </h3>
                    <p className="text-[11px] text-rose-300 font-semibold">
                      Permanent action — cannot be undone
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isDeletingTeam}
                  onClick={() => setTeamToDelete(null)}
                  className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white cursor-pointer disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3.5 rounded-xl bg-stone-950/70 border border-stone-800 text-xs space-y-1">
                <div className="text-white font-bold text-sm">{teamToDelete.teamName}</div>
                <div className="font-mono text-orange-300">{teamToDelete.teamId}</div>
                <div className="text-stone-300">
                  Leader: {teamToDelete.leaderName} ({teamToDelete.leaderEmail})
                </div>
                <div className="text-stone-400">{teamToDelete.college}</div>
              </div>

              <p className="text-xs text-stone-300 leading-relaxed">
                This will permanently delete the team record, check-in status, judge scores, mentor requests, and stored receipt/ID files. Once deleted, their leader &amp; teammate emails can register fresh again.
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isDeletingTeam}
                  onClick={() => setTeamToDelete(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-stone-200 cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingTeam}
                  onClick={() => void handleConfirmDeleteTeam()}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isDeletingTeam ? 'Deleting...' : 'Yes, Delete Permanently'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== KEYBOARD SHORTCUTS HUD MODAL ==================== */}
        {isShortcutsModalOpen && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-4 bg-stone-950/80 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-stone-900 border border-orange-500/40 rounded-3xl max-w-lg w-full p-6 sm:p-8 shadow-[0_20px_60px_rgba(249,115,22,0.3)] space-y-5">
              <div className="flex items-start justify-between border-b border-stone-700 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-orange-600/20 border border-orange-500/40 flex items-center justify-center text-orange-300">
                    <Zap className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display font-extrabold text-lg text-white">
                      Keyboard Shortcuts
                    </h3>
                    <p className="text-xs text-stone-400">
                      Quick hotkeys for faster desk check-in operations
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsShortcutsModalOpen(false)}
                  className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-2 text-xs">
                {[
                  { keys: ['/ ', 'Ctrl + K'], desc: 'Focus instant search bar' },
                  { keys: ['Ctrl + Q'], desc: 'Launch camera pass QR scanner' },
                  { keys: ['Ctrl + S'], desc: 'Force sync live Google Sheet' },
                  { keys: ['Ctrl + B'], desc: 'Bulk check-in selected teams' },
                  { keys: ['Ctrl + E'], desc: 'Export full attendance CSV' },
                  { keys: ['Ctrl + M'], desc: 'Copy present participant emails' },
                  { keys: ['1 .. 5'], desc: 'Switch tabs: All, Present, Pending, Students, Faculty' },
                  { keys: ['Esc'], desc: 'Dismiss any open modal or unfocus search' },
                  { keys: ['?'], desc: 'Open this shortcuts cheatsheet' }
                ].map((item, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-xl bg-stone-950/60 border border-stone-700/60 flex items-center justify-between"
                  >
                    <span className="text-stone-300">{item.desc}</span>
                    <div className="flex items-center gap-1 font-mono">
                      {item.keys.map((k, kIdx) => (
                        <kbd
                          key={kIdx}
                          className="px-2 py-0.5 rounded bg-stone-800 border border-stone-700 text-orange-300 font-bold text-[11px]"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-stone-700">
                <span className="text-[11px] text-stone-400 font-mono">SYNORA Desk</span>
                <button
                  type="button"
                  onClick={() => setIsShortcutsModalOpen(false)}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                >
                  Got It
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== RECEIPT VIEWER MODAL ==================== */}
        {isReceiptModalOpen && selectedTeam?.paymentScreenshotBase64 && (
          <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-stone-950/90 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-stone-900 border border-orange-500/40 rounded-3xl max-w-md w-full p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-stone-700 pb-2">
                <span className="font-bold text-xs text-white">UPI Payment Receipt</span>
                <button
                  type="button"
                  onClick={() => setIsReceiptModalOpen(false)}
                  className="p-1 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-xl overflow-hidden border border-stone-700 max-h-96 flex items-center justify-center bg-black">
                <img
                  src={selectedTeam.paymentScreenshotBase64}
                  alt="Payment Receipt"
                  className="max-h-96 object-contain"
                />
              </div>

              <div className="text-center">
                <button
                  type="button"
                  onClick={() => setIsReceiptModalOpen(false)}
                  className="px-4 py-1.5 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white"
                >
                  Close Receipt
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== GOOGLE APPS SCRIPT BACKEND SETUP MODAL ==================== */}
        {isAppsScriptModalOpen && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-4 bg-stone-950/80 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-stone-900 border border-red-500/40 rounded-2xl sm:rounded-3xl max-w-4xl w-full p-4 sm:p-8 shadow-[0_20px_60px_rgba(239,68,68,0.3)] space-y-6 max-h-[92dvh] overflow-y-auto overscroll-contain">
              
              {/* Header */}
              <div className="flex items-start justify-between border-b border-stone-700 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-red-600/20 border border-red-500/40 flex items-center justify-center text-red-300">
                    <Database className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                        Google Sheets Live Sync
                      </span>
                      <span className="text-xs text-red-300 font-semibold">Google Sheets &amp; Apps Script</span>
                    </div>
                    <h3 className="font-display font-extrabold text-2xl text-white mt-0.5">
                      Spreadsheet Integration Code
                    </h3>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsAppsScriptModalOpen(false)}
                  className="p-2 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Dual Sheet Overview */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl bg-red-950/20 border border-red-500/30 space-y-1.5">
                  <div className="flex items-center gap-2 text-red-300 font-bold text-xs uppercase tracking-wider">
                    <FileSpreadsheet className="w-4 h-4 text-red-400" />
                    <span>Sheet 1: "Registrations" (Master List)</span>
                  </div>
                  <p className="text-xs text-stone-300 leading-relaxed">
                    Stores all registered participants, leader details, co-delegate lists, college, and payment status.
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-amber-950/20 border border-amber-500/30 space-y-1.5">
                  <div className="flex items-center gap-2 text-amber-300 font-bold text-xs uppercase tracking-wider">
                    <CheckCheck className="w-4 h-4 text-amber-400" />
                    <span>Sheet 2: "Attendance" (Present Teams)</span>
                  </div>
                  <p className="text-xs text-stone-300 leading-relaxed">
                    Auto-updated when a pass is scanned. Stores arrival time and certificate eligibility.
                  </p>
                </div>
              </div>

              {/* Step-by-Step Instructions */}
              <div className="p-5 rounded-2xl bg-stone-950/60 border border-stone-700 space-y-3">
                <div className="font-bold text-sm text-white flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-orange-400" />
                  <span>3-Minute Google Sheets Setup Guide</span>
                </div>
                <ol className="text-xs text-stone-300 space-y-2 list-decimal list-inside leading-relaxed">
                  <li>
                    Open <a href="https://sheets.google.com" target="_blank" rel="noreferrer" className="text-orange-300 underline font-semibold">Google Sheets</a> and create a new spreadsheet.
                  </li>
                  <li>
                    Click <strong className="text-white">Extensions &gt; Apps Script</strong> in the top menu.
                  </li>
                  <li>
                    Replace the code in <code className="text-red-300 bg-stone-800 px-1 py-0.5 rounded">Code.gs</code> with the code below.
                  </li>
                  <li>
                    Click <strong className="text-white">Deploy &gt; New deployment</strong>.
                  </li>
                  <li>
                    Select <strong className="text-orange-300">Web app</strong>, set access to <strong className="text-amber-300">Anyone</strong>, and deploy.
                  </li>
                  <li>
                    Copy the Web app URL and paste it into Organizer Settings.
                  </li>
                </ol>
              </div>

              {/* Script Action Box */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-orange-400">
                    <FileCode className="w-4 h-4" />
                    <span>Google Apps Script Code (Code.gs)</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(appsScriptSourceText);
                      setCopiedScript(true);
                      soundFX.playSuccess();
                      setTimeout(() => setCopiedScript(false), 3000);
                    }}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-500 hover:to-orange-500 text-white flex items-center gap-1.5 transition cursor-pointer shadow-[0_0_15px_rgba(249,115,22,0.3)]"
                  >
                    {copiedScript ? (
                      <>
                        <Check className="w-4 h-4 text-amber-300" />
                        <span className="text-amber-300">Copied to Clipboard!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Copy Apps Script Code</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Code Preview */}
                <div className="relative rounded-2xl overflow-hidden border border-stone-700 bg-stone-950 max-h-80 overflow-y-auto font-mono text-[11px] p-4 text-stone-300 leading-relaxed">
                  <pre className="whitespace-pre-wrap">{appsScriptSourceText || 'Loading Apps Script source...'}</pre>
                </div>
              </div>

              {/* Close Button */}
              <div className="flex items-center justify-between pt-2 border-t border-stone-700">
                <span className="text-xs text-stone-400">
                  📁 File is also saved in repository at <code className="text-orange-300 font-mono">google-apps-script/Code.gs</code>
                </span>
                <button
                  type="button"
                  onClick={() => setIsAppsScriptModalOpen(false)}
                  className="px-6 py-2.5 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                >
                  Done
                </button>
              </div>

            </div>
          </div>
        )}

        {/* ==================== ACTIVITY & AUDIT LOG MODAL ==================== */}
        {isAuditLogModalOpen && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-4 bg-stone-950/80 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-stone-900 border border-orange-500/40 rounded-2xl sm:rounded-3xl max-w-3xl w-full p-4 sm:p-8 shadow-[0_20px_60px_rgba(249,115,22,0.3)] space-y-5 max-h-[92dvh] overflow-y-auto overscroll-contain">
              
              {/* Header */}
              <div className="flex items-start justify-between border-b border-stone-700 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-orange-600/20 border border-orange-500/40 flex items-center justify-center text-orange-300">
                    <History className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-orange-500/20 text-orange-300 border border-orange-500/40">
                        Activity History
                      </span>
                      <span className="text-xs text-stone-400 font-semibold">Live Event Log</span>
                    </div>
                    <h3 className="font-display font-extrabold text-2xl text-white mt-0.5">
                      Recent Activity &amp; Check-in Log
                    </h3>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsAuditLogModalOpen(false)}
                  className="p-2 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <p className="text-xs text-stone-400">
                Live chronological record of logins, check-ins, scans, and sheet synchronizations.
              </p>

              {/* Log List */}
              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {auditLogs.length > 0 ? (
                  auditLogs.map((log) => {
                    const isAlert = log.status === 'ALERT';
                    const isWarn = log.status === 'WARN';
                    return (
                      <div
                        key={log.id}
                        className={`p-3.5 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 transition ${
                          isAlert
                            ? 'bg-red-950/30 border-red-500/40 text-red-200'
                            : isWarn
                            ? 'bg-amber-950/30 border-amber-500/40 text-amber-200'
                            : 'bg-stone-950/60 border-stone-700 text-stone-200'
                        }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                                isAlert
                                  ? 'bg-red-500/20 text-red-300 border border-red-500/30'
                                  : isWarn
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                  : 'bg-orange-500/20 text-orange-300 border border-orange-500/30'
                              }`}
                            >
                              {log.action}
                            </span>
                            <span className="font-semibold text-white">{log.details}</span>
                          </div>
                          <div className="text-[11px] text-stone-400 flex items-center gap-2">
                            <span>Organizer: <strong className="text-stone-300">{log.operator}</strong> ({log.role})</span>
                          </div>
                        </div>

                        <div className="text-[10px] font-mono text-stone-400 self-start sm:self-auto shrink-0">
                          ⏱️ {log.timestamp}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="p-8 text-center text-stone-400 text-xs">
                    No activity events logged yet in this session.
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between pt-3 border-t border-stone-700">
                <span className="text-[11px] text-stone-400 font-mono">
                  {auditLogs.length} Events Recorded
                </span>
                <button
                  type="button"
                  onClick={() => setIsAuditLogModalOpen(false)}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                >
                  Close Activity Log
                </button>
              </div>

            </div>
          </div>
        )}

        {/* ==================== GOOGLE APPS SCRIPT API CONFIG MODAL ==================== */}
        {isApiConfigOpen && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-4 bg-stone-950/80 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-stone-900 border border-orange-500/40 rounded-3xl max-w-xl w-full p-6 sm:p-8 shadow-[0_20px_60px_rgba(249,115,22,0.3)] space-y-5">
              <div className="flex items-start justify-between border-b border-stone-700 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-orange-600/20 border border-orange-500/40 flex items-center justify-center text-orange-300">
                    <Settings className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display font-extrabold text-lg text-white">
                      Google Sheets Web App URL
                    </h3>
                    <p className="text-xs text-stone-400">
                      Connection endpoint for live registration and attendance sync
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsApiConfigOpen(false)}
                  className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveApiConfig} className="space-y-4">
                <div>
                  <label className="text-xs font-semibold text-stone-300 block mb-1.5 flex items-center justify-between">
                    <span>Deployed Web App URL</span>
                    <span className="text-[10px] text-orange-400 font-mono">/exec URL</span>
                  </label>
                  <div className="relative">
                    <Link2 className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="url"
                      value={apiConfigUrl}
                      onChange={(e) => setApiConfigUrl(e.target.value)}
                      placeholder="https://script.google.com/macros/s/.../exec"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-stone-950/60 border border-stone-700 text-white text-xs font-mono focus:outline-none focus:border-orange-400 transition"
                      required
                    />
                  </div>
                </div>

                {apiConfigSaved && (
                  <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2 animate-in fade-in duration-200">
                    <Check className="w-4 h-4 text-amber-400" />
                    <span>Configuration updated and synchronized!</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleResetApiUrl}
                    className="text-xs text-stone-400 hover:text-orange-300 underline cursor-pointer"
                  >
                    Reset to Default URL
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsApiConfigOpen(false)}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSyncing}
                      className="px-5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-orange-600 to-red-600 hover:from-orange-500 hover:to-red-500 text-white transition cursor-pointer flex items-center gap-1.5 shadow-[0_0_15px_rgba(249,115,22,0.3)]"
                    >
                      {isSyncing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      <span>Save &amp; Test Sync</span>
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* ==================== AUTHORIZED ORGANIZERS MODAL ==================== */}
        {isOrganizersModalOpen && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-4 bg-stone-950/80 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-stone-900 border border-amber-500/40 rounded-2xl sm:rounded-3xl max-w-2xl w-full p-4 sm:p-8 shadow-[0_20px_60px_rgba(245,158,11,0.3)] space-y-6 max-h-[92dvh] flex flex-col">
              
              {/* Header */}
              <div className="flex items-start justify-between border-b border-stone-700 pb-4 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-600/20 border border-amber-500/40 flex items-center justify-center text-amber-300">
                    <UserCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display font-extrabold text-lg text-white">
                      Approved Organizers Directory
                    </h3>
                    <p className="text-xs text-stone-400">
                      Coordinators permitted to log in via Google or Email Code
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsOrganizersModalOpen(false)}
                  className="p-1.5 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Organizers List */}
              <div className="space-y-3 overflow-y-auto pr-1 flex-1">
                <span className="text-xs font-semibold text-stone-300 block">
                  Approved Coordinator Emails ({authorizedOrganizersList.length}):
                </span>
                
                <div className="space-y-2">
                  {authorizedOrganizersList.map((org) => {
                    return (
                      <div
                        key={org.email}
                        className="p-3.5 rounded-2xl bg-stone-950/60 border border-stone-700 flex items-center justify-between gap-3 hover:border-amber-500/30 transition"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-white">{org.name}</span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                              org.role === 'superadmin'
                                ? 'bg-orange-500/20 text-orange-300 border border-orange-500/30'
                                : org.role === 'coordinator'
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                : 'bg-red-500/20 text-red-300 border border-red-500/30'
                            }`}>
                              {org.roleTitle}
                            </span>
                          </div>
                          <div className="text-xs text-stone-400 flex items-center gap-2 font-mono">
                            <Mail className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                            <span>{org.email}</span>
                            <span>·</span>
                            <span className="text-stone-400">{org.department || 'SIMATS Engineering'}</span>
                          </div>
                        </div>

                        {/* Removal action (Restricted strictly to Chief Organizer) */}
                        {isChiefAdmin && org.email.toLowerCase() !== PRIMARY_ADMIN_EMAIL.toLowerCase() && (
                          <button
                            type="button"
                            onClick={() => handleRemoveOrganizer(org.email)}
                            className="p-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 transition cursor-pointer"
                            title="Remove from Approved List"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Add New Authorized Organizer Section (Restricted to Chief Organizer) */}
                <div className="pt-4 border-t border-stone-700">
                  {isChiefAdmin ? (
                    <>
                      <span className="text-xs font-semibold text-amber-300 block mb-3 flex items-center gap-1.5">
                        <UserPlus className="w-4 h-4" />
                        <span>Add New Organizer / Coordinator:</span>
                      </span>

                      <form onSubmit={handleAddNewOrganizer} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <input
                            type="email"
                            value={newOrgEmail}
                            onChange={(e) => setNewOrgEmail(e.target.value)}
                            placeholder="Enter coordinator email"
                            className="w-full px-3.5 py-2 rounded-xl bg-stone-950/60 border border-stone-700 text-white text-xs focus:outline-none focus:border-amber-400 transition"
                            required
                          />
                        </div>

                        <div>
                          <input
                            type="text"
                            value={newOrgName}
                            onChange={(e) => setNewOrgName(e.target.value)}
                            placeholder="Full Name (e.g. John Doe)"
                            className="w-full px-3.5 py-2 rounded-xl bg-stone-950/60 border border-stone-700 text-white text-xs focus:outline-none focus:border-amber-400 transition"
                            required
                          />
                        </div>

                        <div>
                          <select
                            value={newOrgRole}
                            onChange={(e) => setNewOrgRole(e.target.value as any)}
                            className="w-full px-3.5 py-2 rounded-xl bg-stone-950 border border-stone-700 text-white text-xs focus:outline-none focus:border-amber-400 transition"
                          >
                            <option value="coordinator">Student Event Coordinator</option>
                            <option value="reception">Reception &amp; QR Desk</option>
                            <option value="judge">Event Jury / Judge</option>
                            <option value="verifier">Certificate Verifier</option>
                            <option value="superadmin">Faculty Admin</option>
                          </select>
                        </div>

                        <div>
                          <input
                            type="text"
                            value={newOrgDept}
                            onChange={(e) => setNewOrgDept(e.target.value)}
                            placeholder="Department / Institution"
                            className="w-full px-3.5 py-2 rounded-xl bg-stone-950/60 border border-stone-700 text-white text-xs focus:outline-none focus:border-amber-400 transition"
                          />
                        </div>

                        <div className="sm:col-span-2 flex justify-end pt-1">
                          <button
                            type="submit"
                            className="px-5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white transition cursor-pointer flex items-center gap-1.5 shadow-[0_0_15px_rgba(245,158,11,0.3)]"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>Add Organizer</span>
                          </button>
                        </div>
                      </form>
                    </>
                  ) : (
                    <div className="p-3.5 rounded-2xl bg-stone-950/70 border border-stone-700/80 text-xs text-stone-400 flex items-start gap-2.5">
                      <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold text-stone-200 block mb-0.5">Management Restricted</span>
                        <span>Adding and removing authorized organizer accounts is strictly restricted to the Chief Organizer.</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="flex items-center justify-between pt-3 border-t border-stone-700 shrink-0">
                <span className="text-[11px] text-stone-400 font-mono">
                  Synced live with Supabase organizer_access across all devices
                </span>
                <button
                  type="button"
                  onClick={() => setIsOrganizersModalOpen(false)}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-stone-800 hover:bg-stone-700 text-white transition cursor-pointer"
                >
                  Done
                </button>
              </div>

            </div>
          </div>
        )}

      </div>
    </div>
  );
};
