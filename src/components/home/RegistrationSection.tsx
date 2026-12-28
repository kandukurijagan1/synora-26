import React, { useEffect, useState } from 'react';
import {
  Users,
  CreditCard,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Upload,
  ArrowRight,
  ArrowLeft,
  Ticket,
  FileCheck,
  MessageCircle,
  PlusCircle,
  Sparkles,
  ExternalLink,
  ShieldCheck,
  UserPlus,
  Trash2,
  Phone,
  Mail,
  User,
  Building,
  GraduationCap,
  Calendar,
  BellRing,
  Lock,
  LogOut,
  Pencil,
  Save,
  RefreshCw
} from 'lucide-react';
import { getGoogleCalendarUrl, downloadIcsWithReminders } from '../../utils/calendarHelper';
import confetti from 'canvas-confetti';
import { EVENT_DETAILS } from '../../data/hackathonData';
import { SynoraApi } from '../../services/api';
import {
  fetchEventConfig,
  fetchRegistrationGateStatus,
  notifyAdminEvent,
  notifyAdminEventOnce,
  signInForRegistrationWithGoogleOAuth,
  signOutSupabaseAuth,
} from '../../services/platformService';
import { openContactAdminModal } from '../common/ContactAdminModal';
import { RegistrationClosed } from './RegistrationClosed';
import {
  checkUtrAvailable,
  fetchMyRegisteredTeamFromSupabase,
  updateMyRegisteredTeamInSupabase,
  uploadEditModeDocViaEdge,
} from '../../services/supabaseApi';
import { RegistrationGateStatus, TeamTicket, TeamTicketMember } from '../../types';
import { supabase, isSupabaseConfigured, activeAuthProvider } from '../../services/supabaseClient';
import { soundFX } from '../../utils/audio';
import { emitLiveStage } from '../../utils/liveStage';

interface RegistrationSectionProps {
  onPassGenerated: (teamId: string, leaderEmail?: string) => void;
  onOpenTerms: () => void;
  onRegistrationStepChange?: (step: number | null) => void;
}

export const RegistrationSection: React.FC<RegistrationSectionProps> = ({
  onPassGenerated,
  onOpenTerms,
  onRegistrationStepChange,
}) => {
  const [currentStep, setCurrentStep] = useState(1);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [copiedTeamId, setCopiedTeamId] = useState(false);
  // Fail-closed initial state: NEVER flash the registration form open before live server check finishes
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [registrationStatusLoaded, setRegistrationStatusLoaded] = useState(false);
  const [gateStatus, setGateStatus] = useState<RegistrationGateStatus | null>(null);

  // Quick Pass Search Input
  const [quickSearchInput, setQuickSearchInput] = useState('');

  // Mandatory Verified Google Account for Team Leader Email
  const [verifiedGoogleEmail, setVerifiedGoogleEmail] = useState('');
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [isStartingGoogleAuth, setIsStartingGoogleAuth] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Already-Registered Team Read-Only View & Admin-Approved One-Time Edit State
  const [existingTeam, setExistingTeam] = useState<TeamTicket | null>(null);
  const [teammateNotice, setTeammateNotice] = useState<{
    teamId: string;
    teamName: string;
    maskedLeaderEmail: string;
    message: string;
  } | null>(null);
  const [isLoadingExistingTeam, setIsLoadingExistingTeam] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editFeedback, setEditFeedback] = useState<string | null>(null);
  const [editTeamName, setEditTeamName] = useState('');
  const [editCollege, setEditCollege] = useState('');
  const [editCollegeType, setEditCollegeType] = useState<'internal' | 'external'>('external');
  const [editCategory, setEditCategory] = useState<'student' | 'faculty'>('student');
  const [editLeaderName, setEditLeaderName] = useState('');
  const [editLeaderPhone, setEditLeaderPhone] = useState('');
  const [editLeaderDesignation, setEditLeaderDesignation] = useState('');
  const [editTxnId, setEditTxnId] = useState('');
  const [editInternalRegNo, setEditInternalRegNo] = useState('');
  const [editMembers, setEditMembers] = useState<TeamTicketMember[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  const [editAddonTxnId, setEditAddonTxnId] = useState('');
  const [editAddonUtrCheck, setEditAddonUtrCheck] = useState<{ status: 'idle' | 'checking' | 'ok' | 'duplicate'; message?: string }>({ status: 'idle' });
  const [editAddonReceiptName, setEditAddonReceiptName] = useState('');
  const [editAddonReceiptBase64, setEditAddonReceiptBase64] = useState('');
  const [editAddonReceiptMime, setEditAddonReceiptMime] = useState('image/jpeg');
  const [editAddonCompressing, setEditAddonCompressing] = useState(false);
  const [editIdCardName, setEditIdCardName] = useState('');
  const [editIdCardBase64, setEditIdCardBase64] = useState('');
  const [editIdCardMime, setEditIdCardMime] = useState('image/jpeg');
  const [editIdCardCompressing, setEditIdCardCompressing] = useState(false);
  const [editCopiedUpi, setEditCopiedUpi] = useState(false);
  const [liveStudentFee, setLiveStudentFee] = useState<number>(EVENT_DETAILS.studentFee);
  const [liveFacultyFee, setLiveFacultyFee] = useState<number>(EVENT_DETAILS.facultyFee);

  // Step 1: Category, Team Name (MUST), & College
  const [participantCategory, setParticipantCategory] = useState<'student' | 'faculty'>('student');
  const [teamName, setTeamName] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [collegeType, setCollegeType] = useState<'internal' | 'external'>('external');

  // Step 2: Team Leader (Primary Delegate)
  const [leaderName, setLeaderName] = useState('');
  const [leaderPhone, setLeaderPhone] = useState('');
  const [leaderEmail, setLeaderEmail] = useState('');
  const [leaderDesignation, setLeaderDesignation] = useState('3rd Year B.Tech / B.Sc / B.E.');

  // Step 3: Co-Delegates / Team Members (Minimum 2 Members Required)
  const [hasMember1] = useState(true); // Member 2 is mandatory
  const [member1Name, setMember1Name] = useState('');
  const [member1Phone, setMember1Phone] = useState('');
  const [member1Email, setMember1Email] = useState('');
  const [member1Year, setMember1Year] = useState('3rd Year B.Tech / B.Sc / B.E.');

  const [hasMember2, setHasMember2] = useState(false);
  const [member2Name, setMember2Name] = useState('');
  const [member2Phone, setMember2Phone] = useState('');
  const [member2Email, setMember2Email] = useState('');
  const [member2Year, setMember2Year] = useState('3rd Year B.Tech / B.Sc / B.E.');

  const [hasMember3, setHasMember3] = useState(false);
  const [member3Name, setMember3Name] = useState('');
  const [member3Phone, setMember3Phone] = useState('');
  const [member3Email, setMember3Email] = useState('');
  const [member3Year, setMember3Year] = useState('3rd Year B.Tech / B.Sc / B.E.');

  // Step 4: Payment & Verification Details
  const [internalRegNo, setInternalRegNo] = useState('');
  const [txnId, setTxnId] = useState('');
  const [paymentScreenshotName, setPaymentScreenshotName] = useState('');
  const [paymentScreenshotBase64, setPaymentScreenshotBase64] = useState('');
  const [isCompressingImage, setIsCompressingImage] = useState(false);

  // SIMATS Student College ID Card State (Mandatory for internal SIMATS students only)
  const [collegeIdCardName, setCollegeIdCardName] = useState('');
  const [collegeIdCardBase64, setCollegeIdCardBase64] = useState('');
  const [isCompressingIdCard, setIsCompressingIdCard] = useState(false);

  // Step 5: Submission & Review
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitInFlightRef = React.useRef(false);
  const pendingRegRef = React.useRef<{ idempotencyKey: string; email: string } | null>(null);
  const lastGateVisSyncRef = React.useRef<number>(0);
  const editAddonUploadedRef = React.useRef<{ key: string; url: string } | null>(null);
  const editIdCardUploadedRef = React.useRef<{ key: string; url: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedTeamId, setSubmittedTeamId] = useState<string | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);

  // Auto-save draft state & live duplicate-UTR check state
  const [draftRestoredBanner, setDraftRestoredBanner] = useState<{ savedAt: number; step: number } | null>(null);
  const draftHydratedRef = React.useRef<string>('');
  const [utrCheck, setUtrCheck] = useState<{ status: 'idle' | 'checking' | 'ok' | 'duplicate'; message?: string }>({
    status: 'idle',
  });

  const getDraftKey = (email: string) => `synora_reg_draft_v1:${email.trim().toLowerCase()}`;

  const clearSavedDraft = (email?: string) => {
    const keyEmail = (email ?? verifiedGoogleEmail).trim().toLowerCase();
    if (!keyEmail) return;
    try {
      localStorage.removeItem(getDraftKey(keyEmail));
    } catch {}
    setDraftRestoredBanner(null);
  };

  const resetFormAfterClearDraft = () => {
    clearSavedDraft();
    setParticipantCategory('student');
    setTeamName('');
    setCollegeName('');
    setCollegeType('external');
    setLeaderPhone('');
    setLeaderDesignation('3rd Year B.Tech / B.Sc / B.E.');
    setMember1Name('');
    setMember1Phone('');
    setMember1Email('');
    setMember1Year('3rd Year B.Tech / B.Sc / B.E.');
    setHasMember2(false);
    setMember2Name('');
    setMember2Phone('');
    setMember2Email('');
    setMember2Year('3rd Year B.Tech / B.Sc / B.E.');
    setHasMember3(false);
    setMember3Name('');
    setMember3Phone('');
    setMember3Email('');
    setMember3Year('3rd Year B.Tech / B.Sc / B.E.');
    setInternalRegNo('');
    setTxnId('');
    setUtrCheck({ status: 'idle' });
    setCurrentStep(1);
  };

  const hydrateEditFormFromTeam = (t: TeamTicket) => {
    setEditTeamName(t.teamName || '');
    setEditCollege(t.college || '');
    setEditCollegeType(t.collegeType === 'internal' ? 'internal' : 'external');
    setEditCategory(t.participantCategory === 'faculty' ? 'faculty' : 'student');
    setEditLeaderName(t.leaderName || '');
    setEditLeaderPhone(t.leaderPhone || '');
    setEditLeaderDesignation(t.leaderDesignation || '');
    setEditTxnId(t.txnId || '');
    setEditInternalRegNo(t.internalRegNo || '');
    const details =
      Array.isArray(t.memberDetails) && t.memberDetails.length > 0
        ? t.memberDetails
        : Array.isArray(t.members)
          ? t.members.map((name, idx) => ({ name, role: `Member ${idx + 2}` }))
          : [];
    setEditMembers(details.map((m, idx) => ({ ...m, role: m.role || `Member ${idx + 2}` })));
    setEditError(null);
    setEditAddonTxnId('');
    setEditAddonUtrCheck({ status: 'idle' });
    setEditAddonReceiptName('');
    setEditAddonReceiptBase64('');
    setEditAddonReceiptMime('image/jpeg');
    setEditIdCardName('');
    setEditIdCardBase64('');
    setEditIdCardMime('image/jpeg');
  };

  const loadExistingTeamForSignedInUser = async (showSpinner = false) => {
    if (showSpinner) setIsLoadingExistingTeam(true);
    try {
      const res = await fetchMyRegisteredTeamFromSupabase();
      if (res.ok && res.ticket) {
        setExistingTeam(res.ticket);
        setTeammateNotice(null);
        hydrateEditFormFromTeam(res.ticket);
      } else if (res.code === 'TEAMMATE_ONLY' && res.teamId) {
        setExistingTeam(null);
        setTeammateNotice({
          teamId: res.teamId,
          teamName: res.teamName || 'Registered Team',
          maskedLeaderEmail: res.maskedLeaderEmail || '••••',
          message:
            res.message ||
            'You are registered as a team member. Only the Team Leader can access team registration edits or the Team Portal.',
        });
      } else {
        setExistingTeam(null);
        setTeammateNotice(null);
      }
    } finally {
      if (showSpinner) setIsLoadingExistingTeam(false);
    }
  };

  useEffect(() => {
    let active = true;

    const applySessionUser = (session: any) => {
      if (!active) return;
      const email = session?.user?.email?.trim().toLowerCase() || '';
      if (email) {
        setVerifiedGoogleEmail(email);
        setLeaderEmail(email);
        const fullName = String(session?.user?.user_metadata?.full_name || '').trim();
        if (fullName) {
          setLeaderName((prev) => (prev.trim() ? prev : fullName));
        }
        setAuthError(null);
        void loadExistingTeamForSignedInUser(true);
        if (window.location.search.includes('register=') || window.location.search.includes('code=')) {
          window.history.replaceState({}, '', `${window.location.pathname}#register`);
          setTimeout(() => {
            document.getElementById('register')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 120);
        }
      } else {
        setVerifiedGoogleEmail('');
        setLeaderEmail('');
        setExistingTeam(null);
        setTeammateNotice(null);
      }
      setIsCheckingAuth(false);
    };

    if (!isSupabaseConfigured || !supabase) {
      setIsCheckingAuth(false);
      return;
    }

    void supabase.auth.getSession().then(({ data }) => {
      applySessionUser(data?.session);
    });

    const { data: subData } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED') return;
      applySessionUser(session);
    });

    return () => {
      active = false;
      subData?.subscription?.unsubscribe();
    };
  }, []);

  const syncGateStatus = React.useCallback((force = false) => {
    void Promise.all([
      fetchRegistrationGateStatus(force),
      fetchEventConfig(force),
    ]).then(([gate, cfg]) => {
      setGateStatus(gate);
      setRegistrationOpen(gate.open === true);
      if (Number(cfg.studentFee) > 0) setLiveStudentFee(Number(cfg.studentFee));
      if (Number(cfg.facultyFee) > 0) setLiveFacultyFee(Number(cfg.facultyFee));
      setRegistrationStatusLoaded(true);
    });
  }, []);

  // Live registration-open sync (cached RPC + 20s visibility cooldown + stops polling once registered)
  useEffect(() => {
    if (existingTeam || submittedTeamId) return;
    let active = true;
    const runSync = (force = false) => {
      void Promise.all([
        fetchRegistrationGateStatus(force),
        fetchEventConfig(force),
      ]).then(([gate, cfg]) => {
        if (!active) return;
        setGateStatus(gate);
        setRegistrationOpen(gate.open === true);
        if (Number(cfg.studentFee) > 0) setLiveStudentFee(Number(cfg.studentFee));
        if (Number(cfg.facultyFee) > 0) setLiveFacultyFee(Number(cfg.facultyFee));
        setRegistrationStatusLoaded(true);
      });
    };
    runSync(false);

    const onConfigUpdated = () => {
      // Always re-verify via live server RPC rather than trusting custom events
      runSync(true);
    };
    const onVis = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastGateVisSyncRef.current < 20_000) return;
      lastGateVisSyncRef.current = now;
      runSync(false);
    };

    window.addEventListener('synora-event-config-updated', onConfigUpdated);
    document.addEventListener('visibilitychange', onVis);
    const pollDelay = 60000 + Math.floor(Math.random() * 15000);
    const poll = setInterval(() => {
      if (!document.hidden) runSync(false);
    }, pollDelay);

    return () => {
      active = false;
      clearInterval(poll);
      window.removeEventListener('synora-event-config-updated', onConfigUpdated);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [existingTeam, submittedTeamId]);

  const handleRegistrationGoogleLogin = async () => {
    soundFX.playClick();
    setIsStartingGoogleAuth(true);
    setAuthError(null);
    const res = await signInForRegistrationWithGoogleOAuth();
    if (!res.ok) {
      setIsStartingGoogleAuth(false);
      if (!res.cancelled) {
        setAuthError(res.message || 'Could not start Google Sign-In. Please try again.');
      }
    } else if (activeAuthProvider === 'firebase') {
      setIsStartingGoogleAuth(false);
    }
  };

  // Restore saved draft for the signed-in Google account (never saves base64 screenshots)
  useEffect(() => {
    const email = verifiedGoogleEmail.trim().toLowerCase();
    if (!email || existingTeam || submittedTeamId) return;
    if (draftHydratedRef.current === email) return;
    draftHydratedRef.current = email;
    try {
      const raw = localStorage.getItem(getDraftKey(email));
      if (!raw) return;
      const d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return;
      if (d.participantCategory === 'student' || d.participantCategory === 'faculty') setParticipantCategory(d.participantCategory);
      if (typeof d.teamName === 'string') setTeamName(d.teamName);
      if (typeof d.collegeName === 'string') setCollegeName(d.collegeName);
      if (d.collegeType === 'internal' || d.collegeType === 'external') setCollegeType(d.collegeType);
      if (typeof d.leaderName === 'string' && d.leaderName.trim()) setLeaderName(d.leaderName);
      if (typeof d.leaderPhone === 'string') setLeaderPhone(d.leaderPhone);
      if (typeof d.leaderDesignation === 'string' && d.leaderDesignation) setLeaderDesignation(d.leaderDesignation);
      if (typeof d.member1Name === 'string') setMember1Name(d.member1Name);
      if (typeof d.member1Phone === 'string') setMember1Phone(d.member1Phone);
      if (typeof d.member1Email === 'string') setMember1Email(d.member1Email);
      if (typeof d.member1Year === 'string' && d.member1Year) setMember1Year(d.member1Year);
      if (typeof d.hasMember2 === 'boolean') setHasMember2(d.hasMember2);
      if (typeof d.member2Name === 'string') setMember2Name(d.member2Name);
      if (typeof d.member2Phone === 'string') setMember2Phone(d.member2Phone);
      if (typeof d.member2Email === 'string') setMember2Email(d.member2Email);
      if (typeof d.member2Year === 'string' && d.member2Year) setMember2Year(d.member2Year);
      if (typeof d.hasMember3 === 'boolean') setHasMember3(d.hasMember3);
      if (typeof d.member3Name === 'string') setMember3Name(d.member3Name);
      if (typeof d.member3Phone === 'string') setMember3Phone(d.member3Phone);
      if (typeof d.member3Email === 'string') setMember3Email(d.member3Email);
      if (typeof d.member3Year === 'string' && d.member3Year) setMember3Year(d.member3Year);
      if (typeof d.internalRegNo === 'string') setInternalRegNo(d.internalRegNo);
      if (typeof d.txnId === 'string') setTxnId(d.txnId);
      const restoredStep = typeof d.currentStep === 'number' && d.currentStep >= 1 && d.currentStep <= 4 ? d.currentStep : 1;
      const hasContent = Boolean(d.teamName || d.collegeName || d.leaderPhone || d.member1Name || d.txnId || d.internalRegNo);
      if (hasContent) {
        setCurrentStep(restoredStep);
        setDraftRestoredBanner({ savedAt: Number(d.savedAt || Date.now()), step: restoredStep });
      }
    } catch {}
  }, [verifiedGoogleEmail, existingTeam, submittedTeamId]);

  // Auto-save text fields to localStorage (debounced 400ms; excludes base64 files)
  useEffect(() => {
    const email = verifiedGoogleEmail.trim().toLowerCase();
    if (!email || draftHydratedRef.current !== email || existingTeam || submittedTeamId || teammateNotice) return;
    const hasAnyInput = Boolean(
      teamName.trim() ||
        collegeName.trim() ||
        leaderPhone.trim() ||
        member1Name.trim() ||
        internalRegNo.trim() ||
        txnId.trim()
    );
    if (!hasAnyInput) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(
          getDraftKey(email),
          JSON.stringify({
            savedAt: Date.now(),
            currentStep: Math.min(currentStep, 4),
            participantCategory,
            teamName,
            collegeName,
            collegeType,
            leaderName,
            leaderPhone,
            leaderDesignation,
            member1Name,
            member1Phone,
            member1Email,
            member1Year,
            hasMember2,
            member2Name,
            member2Phone,
            member2Email,
            member2Year,
            hasMember3,
            member3Name,
            member3Phone,
            member3Email,
            member3Year,
            internalRegNo,
            txnId,
          })
        );
      } catch {}
    }, 400);
    return () => clearTimeout(timer);
  }, [
    verifiedGoogleEmail,
    existingTeam,
    submittedTeamId,
    teammateNotice,
    currentStep,
    participantCategory,
    teamName,
    collegeName,
    collegeType,
    leaderName,
    leaderPhone,
    leaderDesignation,
    member1Name,
    member1Phone,
    member1Email,
    member1Year,
    hasMember2,
    member2Name,
    member2Phone,
    member2Email,
    member2Year,
    hasMember3,
    member3Name,
    member3Phone,
    member3Email,
    member3Year,
    internalRegNo,
    txnId,
  ]);

  const verifyUtrLive = async (raw: string): Promise<{ ok: boolean; reason?: string }> => {
    const clean = raw.trim();
    if (collegeType === 'internal' || !clean) {
      setUtrCheck({ status: 'idle' });
      return { ok: true };
    }
    setUtrCheck({ status: 'checking' });
    const res = await checkUtrAvailable(clean);
    if (!res.available) {
      const reason = res.reason || 'This UTR is already used by another team.';
      setUtrCheck({ status: 'duplicate', message: reason });
      return { ok: false, reason };
    }
    setUtrCheck({ status: 'ok', message: 'UTR verified unique & available ✓' });
    return { ok: true };
  };

  const handleSwitchRegistrationAccount = async () => {
    soundFX.playClick();
    clearSavedDraft();
    draftHydratedRef.current = '';
    await signOutSupabaseAuth();
    setVerifiedGoogleEmail('');
    setLeaderEmail('');
    setExistingTeam(null);
    setTeammateNotice(null);
    setEditFeedback(null);
    setAuthError(null);
  };

  const compressEditProofFile = (
    file: File,
    onDone: (name: string, base64: string, mime: string) => void,
    setBusy: (b: boolean) => void
  ) => {
    setEditError(null);
    if (file.size > 5 * 1024 * 1024) {
      setEditError('File size exceeds 5 MB limit. Please upload a smaller screenshot or PDF.');
      return;
    }
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isAllowedImg = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.type.toLowerCase());
    if (!isPdf && !isAllowedImg) {
      setEditError('Only PNG, JPEG, WebP images or PDF receipts are allowed.');
      return;
    }
    setBusy(true);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = String(ev.target?.result || '');
      if (isPdf) {
        onDone(file.name, dataUrl, 'application/pdf');
        setBusy(false);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 720;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const compressed = canvas.toDataURL('image/jpeg', 0.56);
          const safeName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
          onDone(safeName, compressed, 'image/jpeg');
        } else {
          onDone(file.name, dataUrl, file.type === 'image/png' ? 'image/png' : file.type === 'image/webp' ? 'image/webp' : 'image/jpeg');
        }
        setBusy(false);
      };
      img.onerror = () => {
        setEditError('Could not read the selected image. Please try another file.');
        setBusy(false);
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  // Authoritative preview calculation matching Migration 019 server-side math
  const editPrevCoDelegates = existingTeam
    ? (Array.isArray(existingTeam.memberDetails) && existingTeam.memberDetails.length > 0
        ? existingTeam.memberDetails.length
        : Array.isArray(existingTeam.members)
          ? existingTeam.members.length
          : 0)
    : 0;
  const editPrevDelegateCount = 1 + editPrevCoDelegates;
  const editFilledMembers = editMembers
    .map((m, idx) => ({
      name: (m.name || '').trim(),
      email: m.email?.trim() || undefined,
      phone: m.phone?.trim() || undefined,
      designation: m.designation?.trim() || undefined,
      role: `Member ${idx + 2}`,
    }))
    .filter((m) => m.name.length > 0);
  const editNewDelegateCount = 1 + editFilledMembers.length;
  const editPrevUnitFee =
    existingTeam?.participantCategory === 'faculty' ? liveFacultyFee : liveStudentFee;
  const editNewUnitFee = editCategory === 'faculty' ? liveFacultyFee : liveStudentFee;
  const editPrevFee = !existingTeam || existingTeam.collegeType === 'internal'
    ? 0
    : Number(existingTeam.totalFee || 0) > 0
      ? Number(existingTeam.totalFee)
      : editPrevDelegateCount * editPrevUnitFee;
  const editNewTotalFee = editCollegeType === 'internal' ? 0 : editNewDelegateCount * editNewUnitFee;
  const editExtraFee = Math.max(0, editNewTotalFee - editPrevFee);
  const editAddonUpiUrl = existingTeam
    ? `upi://pay?pa=9014978716@indus&pn=CRISPR%20Workshop%20SIMATS&am=${editExtraFee}&cu=INR&tn=${encodeURIComponent(`CRISPR26_ADDON_${existingTeam.teamId}`)}`
    : '';

  const verifyEditAddonUtrLive = async (raw: string): Promise<{ ok: boolean; reason?: string }> => {
    const clean = raw.trim();
    if (editExtraFee <= 0 || !clean) {
      setEditAddonUtrCheck({ status: 'idle' });
      return { ok: true };
    }
    if (clean.length < 6) {
      const reason = 'Enter at least 6 characters for the new UPI Ref / UTR ID.';
      setEditAddonUtrCheck({ status: 'duplicate', message: reason });
      return { ok: false, reason };
    }
    const norm = (v?: string) => String(v || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (
      norm(clean) === norm(existingTeam?.txnId) ||
      norm(clean) === norm(existingTeam?.addonTxnId)
    ) {
      const reason = 'Please enter the NEW transaction ID for the extra payment (cannot reuse your previous UTR).';
      setEditAddonUtrCheck({ status: 'duplicate', message: reason });
      return { ok: false, reason };
    }
    setEditAddonUtrCheck({ status: 'checking' });
    const res = await checkUtrAvailable(clean);
    if (!res.available) {
      const reason = res.reason || 'This UTR is already used by another team.';
      setEditAddonUtrCheck({ status: 'duplicate', message: reason });
      return { ok: false, reason };
    }
    setEditAddonUtrCheck({ status: 'ok', message: 'New UTR verified unique & available ✓' });
    return { ok: true };
  };

  const handleSaveApprovedEdits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!existingTeam) return;
    setEditError(null);
    setEditFeedback(null);

    if (editFilledMembers.length > 3) {
      setEditError('Maximum 4 members allowed per team (1 leader + 3 co-delegates).');
      return;
    }

    // Validate additional payment requirements BEFORE uploading files
    let addonReceiptUrl: string | undefined;
    if (editExtraFee > 0) {
      const cleanAddonUtr = editAddonTxnId.trim();
      if (cleanAddonUtr.length < 6) {
        setEditError(`Additional fee of ₹${editExtraFee} requires a valid NEW UPI Ref / UTR ID (minimum 6 characters).`);
        return;
      }
      const utrOk = await verifyEditAddonUtrLive(cleanAddonUtr);
      if (!utrOk.ok) {
        setEditError(utrOk.reason || 'Please enter a valid, unused add-on UTR ID.');
        return;
      }
      if (!editAddonReceiptBase64) {
        setEditError(`Please upload the payment screenshot / PDF for the additional ₹${editExtraFee} payment before saving.`);
        return;
      }
    }

    setEditSaving(true);

    try {
      if (editExtraFee > 0 && editAddonReceiptBase64) {
        const addonKey = `${existingTeam.teamId}:${editAddonReceiptName}:${editAddonReceiptBase64.length}`;
        if (editAddonUploadedRef.current?.key === addonKey) {
          addonReceiptUrl = editAddonUploadedRef.current.url;
        } else {
          const upAddon = await uploadEditModeDocViaEdge({
            teamId: existingTeam.teamId,
            docType: 'addon_receipt',
            fileName: editAddonReceiptName || 'addon_receipt.jpg',
            mimeType: editAddonReceiptMime || 'image/jpeg',
            base64Data: editAddonReceiptBase64,
          });
          if (!upAddon.ok || !upAddon.path) {
            setEditSaving(false);
            setEditError(upAddon.message || 'Could not upload the add-on payment screenshot. Please retry.');
            return;
          }
          addonReceiptUrl = upAddon.path;
          editAddonUploadedRef.current = { key: addonKey, url: upAddon.path };
        }
      }

      let updatedIdCardUrl: string | undefined;
      if (editIdCardBase64) {
        const idKey = `${existingTeam.teamId}:${editIdCardName}:${editIdCardBase64.length}`;
        if (editIdCardUploadedRef.current?.key === idKey) {
          updatedIdCardUrl = editIdCardUploadedRef.current.url;
        } else {
          const upId = await uploadEditModeDocViaEdge({
            teamId: existingTeam.teamId,
            docType: 'id_card_update',
            fileName: editIdCardName || 'id_card.jpg',
            mimeType: editIdCardMime || 'image/jpeg',
            base64Data: editIdCardBase64,
          });
          if (!upId.ok || !upId.path) {
            setEditSaving(false);
            setEditError(upId.message || 'Could not upload the College ID card. Please retry.');
            return;
          }
          updatedIdCardUrl = upId.path;
          editIdCardUploadedRef.current = { key: idKey, url: upId.path };
        }
      }

      const res = await updateMyRegisteredTeamInSupabase({
        teamId: existingTeam.teamId,
        teamName: editTeamName,
        college: editCollege,
        collegeType: editCollegeType,
        participantCategory: editCategory,
        leaderName: editLeaderName,
        leaderPhone: editLeaderPhone,
        leaderDesignation: editLeaderDesignation,
        members: editFilledMembers.map((m) => m.name),
        memberDetails: editFilledMembers,
        txnId: editCollegeType === 'external' ? editTxnId : undefined,
        internalRegNo: editCollegeType === 'internal' ? editInternalRegNo : undefined,
        addonTxnId: editExtraFee > 0 ? editAddonTxnId.trim() : undefined,
        addonPaymentScreenshotUrl: addonReceiptUrl,
        collegeIdCardUrl: updatedIdCardUrl,
      });

      setEditSaving(false);
      if (!res.ok) {
        setEditError(res.message || 'Unable to save registration changes.');
        return;
      }
      editAddonUploadedRef.current = null;
      editIdCardUploadedRef.current = null;

      setEditFeedback(res.message);
      if (res.ticket) {
        soundFX.playSuccess();
        if (editExtraFee > 0) {
          void notifyAdminEvent({
            eventType: 'team_addon_payment',
            title: `Add-on Payment Proof: ${existingTeam.teamId} (+₹${editExtraFee})`,
            summary: `Team "${editTeamName.trim()}" updated delegates (${editPrevDelegateCount} → ${editNewDelegateCount}) and uploaded an additional payment proof.\nPrevious Fee: ₹${editPrevFee}\nNew Total Fee: ₹${editNewTotalFee}\nAdd-on Amount: +₹${editExtraFee}\nAdd-on UTR: ${editAddonTxnId.trim()}\nOriginal UTR: ${existingTeam.txnId || 'N/A'}\nLeader: ${editLeaderName.trim()} (${verifiedGoogleEmail})`,
            replyTo: verifiedGoogleEmail,
          });
        }
        setExistingTeam(res.ticket);
        hydrateEditFormFromTeam(res.ticket);
      }
    } catch (err: any) {
      setEditSaving(false);
      setEditError(err?.message || 'Unexpected error while saving edits.');
    }
  };

  // Delegate Count & Pricing Calculations (use live event_config fees so payment matches server floor)
  const totalDelegates = 1 + (hasMember1 ? 1 : 0) + (hasMember2 ? 1 : 0) + (hasMember3 ? 1 : 0);
  const perPersonFee = collegeType === 'internal'
    ? 0
    : (participantCategory === 'faculty' ? liveFacultyFee : liveStudentFee);
  const totalFee = collegeType === 'internal' ? 0 : totalDelegates * perPersonFee;

  const defaultDesignationsStudent = [
    '1st Year B.Tech / B.Sc / B.E.',
    '2nd Year B.Tech / B.Sc / B.E.',
    '3rd Year B.Tech / B.Sc / B.E.',
    'Final Year B.Tech / B.Sc / B.E.',
    'Postgraduate (M.Tech / M.Sc / MS)',
    'Ph.D. Research Scholar'
  ];

  const defaultDesignationsFaculty = [
    'Assistant Professor',
    'Associate Professor',
    'Professor',
    'Head of Department / Dean',
    'Postdoctoral Research Fellow',
    'Industry Delegate / Scientist'
  ];

  const designationsList = participantCategory === 'faculty' ? defaultDesignationsFaculty : defaultDesignationsStudent;

  const copyUpiId = () => {
    soundFX.playClick();
    navigator.clipboard?.writeText?.('9014978716@indus')?.catch(() => {});
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 2000);
  };

  // Client-Side Canvas Image Compressor for UPI Payment Screenshot (1024px @ 0.68 keeps UTR legible)
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      setStepError('Please upload a JPG, PNG, or WebP screenshot image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setStepError('File size exceeds 5MB limit. Please select a smaller screenshot.');
      return;
    }

    setStepError(null);
    setIsCompressingImage(true);
    setPaymentScreenshotName(file.name);

    const reader = new FileReader();
    reader.onerror = () => {
      setIsCompressingImage(false);
      setPaymentScreenshotName('');
      setStepError('Could not read the selected image. Please try another file.');
    };
    reader.onload = (event) => {
      const img = new Image();
      img.onerror = () => {
        setIsCompressingImage(false);
        setPaymentScreenshotName('');
        setStepError('Image could not be decoded. Please upload a valid JPG, PNG, or WebP file.');
      };
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 1024;
        let w = img.width;
        let h = img.height;

        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }

        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.68);
          setPaymentScreenshotBase64(compressedDataUrl);
        } else {
          setPaymentScreenshotBase64(event.target?.result as string);
        }
        canvas.width = 0;
        canvas.height = 0;
        setIsCompressingImage(false);
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const removeUploadedFile = () => {
    soundFX.playClick();
    setPaymentScreenshotName('');
    setPaymentScreenshotBase64('');
  };

  // Client-Side Canvas Image Compressor for SIMATS College ID Card (1024px @ 0.68 keeps text legible)
  const handleIdCardUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      setStepError('Please upload a JPG, PNG, or WebP image of your College ID card.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setStepError('ID card file size exceeds 5MB limit.');
      return;
    }

    setStepError(null);
    setIsCompressingIdCard(true);
    setCollegeIdCardName(file.name);

    const reader = new FileReader();
    reader.onerror = () => {
      setIsCompressingIdCard(false);
      setCollegeIdCardName('');
      setStepError('Could not read the ID card image. Please try another file.');
    };
    reader.onload = (event) => {
      const img = new Image();
      img.onerror = () => {
        setIsCompressingIdCard(false);
        setCollegeIdCardName('');
        setStepError('ID card image could not be decoded. Please upload a valid JPG, PNG, or WebP file.');
      };
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 1024;
        let w = img.width;
        let h = img.height;

        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }

        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.68);
          setCollegeIdCardBase64(compressedDataUrl);
        } else {
          setCollegeIdCardBase64(event.target?.result as string);
        }
        canvas.width = 0;
        canvas.height = 0;
        setIsCompressingIdCard(false);
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const removeIdCardFile = () => {
    soundFX.playClick();
    setCollegeIdCardName('');
    setCollegeIdCardBase64('');
  };

  // Step-by-Step Validation
  const validateStep = (step: number): boolean => {
    setStepError(null);
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    // STEP 1: Team Name (MUST), Category, Institution
    if (step === 1) {
      if (!verifiedGoogleEmail) {
        setStepError('Please sign in with the Team Leader Google account first.');
        return false;
      }
      if (!teamName.trim() || teamName.trim().length < 2) {
        setStepError('Team / Delegate Name is required (minimum 2 characters).');
        return false;
      }
      const cleanTName = teamName.trim().toLowerCase();
      const existingTeams = SynoraApi.getAllTeams();
      const nameExists = existingTeams.some(
        (t) => t && t.teamName && t.teamName.trim().toLowerCase() === cleanTName
      );
      if (nameExists) {
        setStepError(`Team name "${teamName.trim()}" is already registered. Please choose a unique team name.`);
        return false;
      }

      if (!collegeName.trim() || collegeName.trim().length < 2) {
        setStepError('Please enter your College, Institute, or University name.');
        return false;
      }
      return true;
    }

    // STEP 2: Team Leader Details (Name, 10-digit Phone, Email)
    if (step === 2) {
      if (!leaderName.trim() || leaderName.trim().length < 2) {
        setStepError('Please enter Team Leader Full Name (minimum 2 characters).');
        return false;
      }
      const cleanPhone = leaderPhone.replace(/\D/g, '');
      if (cleanPhone.length < 10) {
        setStepError('Please enter a valid 10-digit Mobile / WhatsApp number for the Team Leader.');
        return false;
      }
      if (!verifiedGoogleEmail || !emailRegex.test(verifiedGoogleEmail)) {
        setStepError('Verified Google email is required. Please sign in with Google first.');
        return false;
      }

      const cleanLEmail = verifiedGoogleEmail.trim().toLowerCase();
      const cleanLPhone = cleanPhone.slice(-10);
      const isLeaderWhitelisted = cleanLEmail === 'kandukurijagan99@gmail.com';

      if (!isLeaderWhitelisted) {
        const existingTeams = SynoraApi.getAllTeams();
        for (const t of existingTeams) {
          if (!t) continue;
          const tEmails = [t.leaderEmail, ...(t.memberDetails?.map((m) => m?.email) || [])].filter(Boolean).map((e) => (e as string).toLowerCase().trim());
          if (tEmails.includes(cleanLEmail)) {
            setStepError(`Email address "${leaderEmail.trim()}" is already registered with another team.`);
            return false;
          }
          const tPhones = [t.leaderPhone, ...(t.memberDetails?.map((m) => m?.phone) || [])].filter(Boolean).map((p) => (p as string).replace(/\D/g, '').slice(-10));
          if (tPhones.includes(cleanLPhone)) {
            setStepError(`Mobile number "${cleanPhone}" is already registered with another team.`);
            return false;
          }
        }
      }

      return true;
    }

    // STEP 3: Co-Delegates / Team Members (Minimum 2 Members Required)
    if (step === 3) {
      // Member 2 is strictly mandatory (Min 2 members per team)
      if (!member1Name.trim() || member1Name.trim().length < 2) {
        setStepError('Please enter Full Name for Member 2 (minimum 2 characters).');
        return false;
      }
      const cleanPhone1 = member1Phone.replace(/\D/g, '');
      if (cleanPhone1.length < 10) {
        setStepError('Please enter a valid 10-digit Mobile number for Member 2.');
        return false;
      }
      if (!member1Email.trim() || !emailRegex.test(member1Email.trim())) {
        setStepError('Please enter a valid Email Address for Member 2.');
        return false;
      }

      // Check intra-team duplicate with Leader
      const cleanLEmail = leaderEmail.trim().toLowerCase();
      const cleanLPhone = leaderPhone.replace(/\D/g, '').slice(-10);
      const cleanM1Email = member1Email.trim().toLowerCase();
      const cleanM1Phone = cleanPhone1.slice(-10);

      if (cleanM1Email === cleanLEmail) {
        setStepError('Member 2 cannot have the same email address as the Team Leader.');
        return false;
      }
      if (cleanM1Phone === cleanLPhone) {
        setStepError('Member 2 cannot have the same mobile number as the Team Leader.');
        return false;
      }

      const isWhitelisted = cleanLEmail === 'kandukurijagan99@gmail.com';

      if (!isWhitelisted) {
        const existingTeams = SynoraApi.getAllTeams();
        for (const t of existingTeams) {
          if (!t) continue;
          const tEmails = [t.leaderEmail, ...(t.memberDetails?.map((m) => m?.email) || [])].filter(Boolean).map((e) => (e as string).toLowerCase().trim());
          if (tEmails.includes(cleanM1Email)) {
            setStepError(`Member 2 email "${member1Email.trim()}" is already registered with another team.`);
            return false;
          }
          const tPhones = [t.leaderPhone, ...(t.memberDetails?.map((m) => m?.phone) || [])].filter(Boolean).map((p) => (p as string).replace(/\D/g, '').slice(-10));
          if (tPhones.includes(cleanM1Phone)) {
            setStepError(`Member 2 mobile "${cleanPhone1}" is already registered with another team.`);
            return false;
          }
        }
      }

      if (hasMember2) {
        if (!member2Name.trim() || member2Name.trim().length < 2) {
          setStepError('Please enter Full Name for Member 3.');
          return false;
        }
        const cleanPhone2 = member2Phone.replace(/\D/g, '');
        if (cleanPhone2.length < 10) {
          setStepError('Please enter a valid 10-digit Mobile number for Member 3.');
          return false;
        }
        if (!member2Email.trim() || !emailRegex.test(member2Email.trim())) {
          setStepError('Please enter a valid Email Address for Member 3.');
          return false;
        }

        const cleanM2Email = member2Email.trim().toLowerCase();
        const cleanM2Phone = cleanPhone2.slice(-10);

        if (cleanM2Email === cleanLEmail || cleanM2Email === cleanM1Email) {
          setStepError('Member 3 cannot share the same email address as Leader or Member 2.');
          return false;
        }
        if (cleanM2Phone === cleanLPhone || cleanM2Phone === cleanM1Phone) {
          setStepError('Member 3 cannot share the same mobile number as Leader or Member 2.');
          return false;
        }

        if (!isWhitelisted) {
          const existingTeams = SynoraApi.getAllTeams();
          for (const t of existingTeams) {
            if (!t) continue;
            const tEmails = [t.leaderEmail, ...(t.memberDetails?.map((m) => m?.email) || [])].filter(Boolean).map((e) => (e as string).toLowerCase().trim());
            if (tEmails.includes(cleanM2Email)) {
              setStepError(`Member 3 email "${member2Email.trim()}" is already registered with another team.`);
              return false;
            }
            const tPhones = [t.leaderPhone, ...(t.memberDetails?.map((m) => m?.phone) || [])].filter(Boolean).map((p) => (p as string).replace(/\D/g, '').slice(-10));
            if (tPhones.includes(cleanM2Phone)) {
              setStepError(`Member 3 mobile "${cleanPhone2}" is already registered with another team.`);
              return false;
            }
          }
        }
      }

      if (hasMember3) {
        if (!member3Name.trim() || member3Name.trim().length < 2) {
          setStepError('Please enter Full Name for Member 4.');
          return false;
        }
        const cleanPhone3 = member3Phone.replace(/\D/g, '');
        if (cleanPhone3.length < 10) {
          setStepError('Please enter a valid 10-digit Mobile number for Member 4.');
          return false;
        }
        if (!member3Email.trim() || !emailRegex.test(member3Email.trim())) {
          setStepError('Please enter a valid Email Address for Member 4.');
          return false;
        }

        const cleanM3Email = member3Email.trim().toLowerCase();
        const cleanM3Phone = cleanPhone3.slice(-10);

        if (cleanM3Email === cleanLEmail || cleanM3Email === cleanM1Email || (hasMember2 && cleanM3Email === member2Email.trim().toLowerCase())) {
          setStepError('Member 4 cannot share the same email address as existing team members.');
          return false;
        }
        if (cleanM3Phone === cleanLPhone || cleanM3Phone === cleanM1Phone || (hasMember2 && cleanM3Phone === member2Phone.replace(/\D/g, '').slice(-10))) {
          setStepError('Member 4 cannot share the same mobile number as existing team members.');
          return false;
        }

        if (!isWhitelisted) {
          const existingTeams = SynoraApi.getAllTeams();
          for (const t of existingTeams) {
            if (!t) continue;
            const tEmails = [t.leaderEmail, ...(t.memberDetails?.map((m) => m?.email) || [])].filter(Boolean).map((e) => (e as string).toLowerCase().trim());
            if (tEmails.includes(cleanM3Email)) {
              setStepError(`Member 4 email "${member3Email.trim()}" is already registered with another team.`);
              return false;
            }
            const tPhones = [t.leaderPhone, ...(t.memberDetails?.map((m) => m?.phone) || [])].filter(Boolean).map((p) => (p as string).replace(/\D/g, '').slice(-10));
            if (tPhones.includes(cleanM3Phone)) {
              setStepError(`Member 4 mobile "${cleanPhone3}" is already registered with another team.`);
              return false;
            }
          }
        }
      }
      return true;
    }

    // STEP 4: UPI Payment OR SIMATS Student Verification
    if (step === 4) {
      // For SIMATS Internal Students ONLY: registration number & college ID card are mandatory (No payment required)
      if (collegeType === 'internal') {
        if (!internalRegNo.trim() || internalRegNo.trim().length < 3) {
          setStepError('Please enter your valid SIMATS Registration / Student ID Number (e.g. 192001001).');
          return false;
        }
        if (!collegeIdCardBase64) {
          setStepError('SIMATS College ID Card attachment is mandatory for SIMATS student verification. Please attach your ID card photo.');
          return false;
        }
        return true;
      }

      // For External Delegates: UPI transaction ID & payment screenshot are mandatory
      if (!txnId.trim()) {
        setStepError('Please enter your UPI Transaction / Reference / UTR Number.');
        return false;
      }
      if (!paymentScreenshotBase64) {
        setStepError('Payment screenshot receipt is mandatory for safety & verification. Please upload your UPI payment screenshot.');
        return false;
      }
      return true;
    }

    return true;
  };

  const nextStep = async () => {
    if (!validateStep(currentStep)) return;
    if (currentStep === 4 && collegeType === 'external') {
      const check = await verifyUtrLive(txnId);
      if (!check.ok) {
        setStepError(check.reason || 'This UPI Transaction / UTR ID is already used by another team.');
        return;
      }
    }
    soundFX.playClick();
    const stepLabels: Record<number, string> = {
      1: 'Team & College',
      2: 'Team Leader',
      3: 'Co-Delegates',
      4: collegeType === 'internal' ? 'SIMATS ID Card' : 'Payment & UTR',
    };
    if (verifiedGoogleEmail) {
      notifyAdminEventOnce(`regstep:${verifiedGoogleEmail}:${currentStep}`, {
        eventType: 'reg_step_completed',
        title: `Reg Step ${currentStep} Completed (${stepLabels[currentStep] || 'Step'})`,
        summary: `Team: ${teamName.trim() || '—'} · ${collegeType === 'internal' ? 'SIMATS Internal (₹0)' : `External (₹${totalFee})`}\nDelegates: ${totalDelegates} · College: ${collegeName.trim() || '—'}\nMoved to Step ${Math.min(currentStep + 1, 5)}/5`,
        replyTo: verifiedGoogleEmail,
      });
    }
    setCurrentStep((prev) => Math.min(prev + 1, 5));
    setStepError(null);
  };

  const prevStep = () => {
    soundFX.playClick();
    setCurrentStep((prev) => Math.max(prev - 1, 1));
    setStepError(null);
  };

  // Submit Registration
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifiedGoogleEmail) {
      setSubmitError('Please sign in with the Team Leader Google account before submitting.');
      return;
    }
    if (collegeType === 'internal') {
      if (!internalRegNo.trim() || internalRegNo.trim().length < 3) {
        setSubmitError('Please enter your SIMATS Registration / Student ID Number.');
        return;
      }
      if (!collegeIdCardBase64) {
        setSubmitError('SIMATS College ID Card attachment is mandatory for SIMATS students. Please attach your ID card.');
        return;
      }
    } else {
      if (!txnId.trim()) {
        setSubmitError('Please enter your UPI Transaction / Reference / UTR Number.');
        return;
      }
      if (!paymentScreenshotBase64) {
        setSubmitError('Payment screenshot receipt is mandatory for safety & verification. Please upload your UPI payment screenshot.');
        return;
      }
    }
    if (!termsAccepted) {
      setSubmitError('Please accept the Workshop Terms & Conditions to proceed.');
      return;
    }

    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    const emailKey = verifiedGoogleEmail.trim().toLowerCase();
    const getOrCreateIdempotencyKey = (): string => {
      if (pendingRegRef.current && pendingRegRef.current.email === emailKey) {
        return pendingRegRef.current.idempotencyKey;
      }
      const randBytes = new Uint8Array(12);
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(randBytes);
      } else {
        for (let i = 0; i < randBytes.length; i++) randBytes[i] = (Date.now() + i * 31) & 255;
      }
      const hex = Array.from(randBytes).map((b) => b.toString(16).padStart(2, '0')).join('');
      const key = `reg_${hex}`;
      pendingRegRef.current = { idempotencyKey: key, email: emailKey };
      try {
        sessionStorage.setItem('synora_pending_reg_key', JSON.stringify(pendingRegRef.current));
      } catch {}
      return key;
    };
    const idempotencyKey = getOrCreateIdempotencyKey();

    const finishSuccess = (teamId: string, noticeText?: string) => {
      clearSavedDraft();
      pendingRegRef.current = null;
      try { sessionStorage.removeItem('synora_pending_reg_key'); } catch {}
      setSubmittedTeamId(teamId);
      if (noticeText) setSubmitError(noticeText);
      void notifyAdminEvent({
        eventType: 'new_registration',
        title: `New Team Registered: ${teamId}`,
        summary: `Team "${teamName.trim()}" (${collegeType === 'internal' ? 'SIMATS Internal · Rs 0' : `External · Rs ${finalFee}`})\nCollege: ${collegeName.trim()}\nLeader: ${leaderName.trim()} (${emailKey})\nRef/UTR: ${finalTxnId}`,
        replyTo: emailKey,
      });
      void loadExistingTeamForSignedInUser(false);
      setTimeout(() => {
        const el = document.getElementById('register');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else window.scrollTo({ top: 0, behavior: 'smooth' });
      }, 60);
      soundFX.playSuccess();
      try {
        confetti({ particleCount: 120, spread: 85, origin: { y: 0.6 } });
      } catch {}
    };

    const finalTxnId = collegeType === 'internal' ? `SIMATS-${internalRegNo.trim() || 'VERIFIED'}` : txnId.trim();
    const finalFee = collegeType === 'internal' ? 0 : totalFee;

    try {
      // Single authoritative gate re-check before submitting (skip duplicate check inside api.registerTeam)
      const latestGate = await fetchRegistrationGateStatus(true);
      setGateStatus(latestGate);
      if (!latestGate.open) {
        setRegistrationOpen(false);
        setSubmitError(
          latestGate.reason === 'NETWORK_ERROR'
            ? latestGate.message
            : `${latestGate.message} If you already completed payment, save your UTR/transaction ID and screenshot and contact the organizers immediately.`
        );
        return;
      }

      const result = await SynoraApi.registerTeam({
        teamName: teamName.trim(),
        track: EVENT_DETAILS.title,
        college: collegeName.trim(),
        collegeType,
        participantCategory,
        leaderName: leaderName.trim(),
        leaderEmail: emailKey,
        leaderPhone: leaderPhone.trim(),
        leaderYear: leaderDesignation,
        member1Name: member1Name.trim(),
        member1Email: member1Email.trim(),
        member1Phone: member1Phone.trim(),
        member1Year: member1Year,
        member2Name: hasMember2 ? member2Name.trim() : undefined,
        member2Email: hasMember2 ? member2Email.trim() : undefined,
        member2Phone: hasMember2 ? member2Phone.trim() : undefined,
        member2Year: hasMember2 ? member2Year : undefined,
        member3Name: hasMember3 ? member3Name.trim() : undefined,
        member3Email: hasMember3 ? member3Email.trim() : undefined,
        member3Phone: hasMember3 ? member3Phone.trim() : undefined,
        member3Year: hasMember3 ? member3Year : undefined,
        internalRegNo: internalRegNo.trim() || undefined,
        txnId: finalTxnId,
        totalFee: finalFee,
        paymentScreenshotBase64: paymentScreenshotBase64 || undefined,
        paymentScreenshotName: paymentScreenshotName || undefined,
        collegeIdCardBase64: collegeIdCardBase64 || undefined,
        collegeIdCardName: collegeIdCardName || undefined,
        idempotencyKey,
        skipGateRecheck: true,
      });

      if (result.success && result.teamId) {
        const docWarn =
          result.receiptUploadFailed || result.idCardUploadFailed
            ? 'Your registration is saved, but an attachment upload failed. Please notify the Organizer Desk with your Pass ID so they can verify your proof.'
            : undefined;
        finishSuccess(result.teamId, docWarn);
        return;
      }

      // Recover automatically if DB committed right before a connection drop or retry hit DUPLICATE_LEADER / 23505
      const errMsg = String(result.message || '');
      const mayHaveCommitted =
        errMsg.includes('DUPLICATE_LEADER') ||
        errMsg.includes('23505') ||
        errMsg.toLowerCase().includes('fetch') ||
        errMsg.toLowerCase().includes('network') ||
        errMsg.toLowerCase().includes('timeout');

      if (mayHaveCommitted) {
        try {
          const recovered = await fetchMyRegisteredTeamFromSupabase(true);
          if (recovered.ok && recovered.ticket?.teamId) {
            finishSuccess(recovered.ticket.teamId);
            return;
          }
        } catch {}
      }

      setSubmitError(result.message || 'Registration failed. Please check your details and try again.');
    } catch (err: any) {
      try {
        const recovered = await fetchMyRegisteredTeamFromSupabase(true);
        if (recovered.ok && recovered.ticket?.teamId) {
          finishSuccess(recovered.ticket.teamId);
          return;
        }
      } catch {}
      setSubmitError(err?.message || 'Registration failed due to a network issue. Please retry safely.');
    } finally {
      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const stepLabels = [
    { num: 1, title: 'Team Profile', subtitle: 'Category & Name' },
    { num: 2, title: 'Team Leader', subtitle: 'Contact Info' },
    { num: 3, title: 'Members', subtitle: 'Co-Delegates' },
    { num: 4, title: collegeType === 'internal' ? 'Verification' : 'Payment', subtitle: collegeType === 'internal' ? 'ID & Reg No' : 'UPI & UTR' },
    { num: 5, title: 'Review & Pass', subtitle: 'Instant Badge' }
  ];

  const upiPayUrl = `upi://pay?pa=9014978716@indus&pn=CRISPR%20Workshop%20SIMATS&am=${totalFee}&cu=INR&tn=CRISPR26%20Registration`;

  // Report current registration step + privacy-safe stage checklist to App.tsx heartbeat
  useEffect(() => {
    const activeInForm =
      Boolean(verifiedGoogleEmail) &&
      registrationOpen &&
      !submittedTeamId &&
      !existingTeam &&
      !teammateNotice;
    onRegistrationStepChange?.(activeInForm ? currentStep : null);

    const memberCount = 1 + (hasMember1 ? 1 : 0) + (hasMember2 ? 1 : 0) + (hasMember3 ? 1 : 0);
    let section = 'register-auth';
    if (submittedTeamId) section = 'register-success';
    else if (existingTeam) section = 'register-locked';
    else if (teammateNotice) section = 'register-teammate';
    else if (registrationStatusLoaded && !registrationOpen) section = 'register-closed';
    else if (activeInForm) {
      section =
        currentStep === 4
          ? collegeType === 'internal'
            ? 'reg-step-4-internal'
            : 'reg-step-4-external'
          : `reg-step-${currentStep}`;
    }

    emitLiveStage(section, {
      collegeType,
      category: participantCategory,
      memberCount,
      hasTeamName: Boolean(teamName.trim()),
      hasCollege: Boolean(collegeName.trim()),
      hasLeaderPhone: leaderPhone.replace(/\D/g, '').length >= 10,
      hasMember1: Boolean(member1Name.trim()),
      hasIdCard: Boolean(collegeIdCardBase64),
      hasTxnId: Boolean(txnId.trim()),
      hasScreenshot: Boolean(paymentScreenshotBase64),
      utrDuplicate: utrCheck.status === 'duplicate',
      termsAccepted,
      lastError:
        utrCheck.status === 'duplicate'
          ? 'DUPLICATE_UTR'
          : submitError
            ? 'SUBMIT_ERROR'
            : stepError
              ? 'STEP_ERROR'
              : authError
                ? 'AUTH_ERROR'
                : undefined,
    });
  }, [
    onRegistrationStepChange,
    verifiedGoogleEmail,
    registrationOpen,
    registrationStatusLoaded,
    submittedTeamId,
    existingTeam,
    teammateNotice,
    currentStep,
    collegeType,
    participantCategory,
    hasMember1,
    hasMember2,
    hasMember3,
    teamName,
    collegeName,
    leaderPhone,
    member1Name,
    collegeIdCardBase64,
    txnId,
    paymentScreenshotBase64,
    utrCheck.status,
    termsAccepted,
    submitError,
    stepError,
    authError,
  ]);

  useEffect(() => {
    return () => {
      onRegistrationStepChange?.(null);
    };
  }, [onRegistrationStepChange]);

  // Fail-closed loading state: never flash form inputs before server gate responds
  if (
    !registrationStatusLoaded &&
    !submittedTeamId &&
    !existingTeam &&
    !teammateNotice
  ) {
    return (
      <section id="register" className="py-24 relative z-10">
        <div className="max-w-2xl mx-auto px-4 text-center">
          <div className="p-8 rounded-3xl glass-card border border-white/10 inline-flex items-center gap-3 text-sm text-gray-300">
            <RefreshCw className="w-4 h-4 text-orange-400 animate-spin" />
            <span>Checking live registration availability...</span>
          </div>
        </div>
      </section>
    );
  }

  // Hard UI lock: once server reports closed / capped / locked / deadline passed / unverifiable, block new registrations immediately
  if (
    registrationStatusLoaded &&
    !registrationOpen &&
    !submittedTeamId &&
    !existingTeam &&
    !teammateNotice
  ) {
    return (
      <RegistrationClosed
        onOpenPass={() => onPassGenerated('')}
        hasPendingPayment={currentStep >= 4 || Boolean(txnId.trim() || paymentScreenshotBase64)}
        pendingTxnId={txnId.trim()}
        gateStatus={gateStatus}
        onRetryGate={() => syncGateStatus(true)}
      />
    );
  }

  return (
    <section id="register" className="py-24 relative z-10">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Section Header */}
        <div className="text-center max-w-2xl mx-auto mb-8">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-orange-500/10 border border-orange-500/30 text-orange-300 text-xs font-semibold mb-3">
            <Sparkles className="w-3.5 h-3.5 text-amber-400 animate-pulse" />
            <span>{EVENT_DETAILS.sponsorFull}</span>
          </div>
          <h2 className="font-display font-extrabold text-3xl sm:text-4xl text-white mb-2">
            Workshop <span className="grad-text">Registration</span>
          </h2>
          <p className="text-xs sm:text-sm text-gray-400">
            National Level Hands-on Workshop on <strong>"CRISPR Gene Editing Technologies"</strong> · November 20, 2026 at RB Seminar Hall.
          </p>

          {/* Quick Already Registered Pass Finder */}
          <div className="mt-4 p-3 rounded-2xl bg-white/[0.03] border border-white/10 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-gray-300">
              <Ticket className="w-4 h-4 text-orange-400 shrink-0" />
              <span>Already registered? Look up your official pass:</span>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <input
                type="text"
                value={quickSearchInput}
                onChange={(e) => setQuickSearchInput(e.target.value)}
                placeholder="Enter Mobile / Email / Pass ID"
                className="w-full sm:w-52 px-3 py-1.5 rounded-lg bg-black/40 border border-white/10 text-white text-xs placeholder-gray-500 focus:outline-none focus:border-orange-400"
              />
              <button
                type="button"
                onClick={() => {
                  soundFX.playClick();
                  const q = quickSearchInput.trim();
                  onPassGenerated(q, q.includes('@') ? q : undefined);
                }}
                className="px-3.5 py-1.5 rounded-lg font-bold text-xs bg-orange-500 hover:bg-orange-400 text-black shrink-0 transition cursor-pointer"
              >
                Find Pass
              </button>
            </div>
          </div>
        </div>

        {/* ==================== ANIMATED CONFIRMATION & STEP-BY-STEP WORKFLOW GUIDE ==================== */}
        {submittedTeamId ? (
          <div className="space-y-6 animate-in fade-in zoom-in-95 duration-500">
            
            {/* 1. Main Celebration & Hero Pass Card */}
            <div className="p-5 sm:p-10 rounded-3xl glass-card border border-amber-500/40 text-center shadow-[0_20px_60px_rgba(245,158,11,0.25)] relative overflow-hidden">
              <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-400 via-orange-400 to-red-500 animate-pulse" />
              
              {/* Success Badge with Glowing Ripple Animation */}
              <div className="relative inline-block mb-4">
                <svg className="success-checkmark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 52">
                  <circle className="success-checkmark__circle" cx="26" cy="26" r="25" fill="none" />
                  <path className="success-checkmark__check" fill="none" d="M14.1 27.2l7.1 7.2 16.7-16.8" />
                </svg>
                <span className="absolute inset-0 rounded-full border border-amber-400/20 animate-ping" style={{ animationDelay: '1.2s', animationDuration: '2s' }} />
              </div>

              <div className="success-text-animate">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-semibold mb-3">
                  <CheckCircle2 className="w-4 h-4 text-amber-400" />
                  <span>Registration Confirmed · CRISPR '26 Workshop</span>
                </div>

                <h3 className="font-display font-extrabold text-2xl sm:text-4xl text-amber-400 mb-2 tracking-tight uppercase" style={{ textShadow: '0 0 20px rgba(16, 185, 129, 0.4)' }}>
                  Registered Successfully! 🎉
                </h3>
              </div>
              <p className="text-xs sm:text-sm text-gray-300 max-w-xl mx-auto mb-6 leading-relaxed">
                Welcome to the <strong className="text-orange-300">CRISPR '26 National Level Hands-on Workshop</strong> on Gene Editing Technologies! Your registration for Team <strong className="text-white">"{teamName}"</strong> led by <strong className="text-white">{leaderName}</strong> is active and recorded in our live database.
              </p>

              {/* Holographic Pass ID Card */}
              <div className="inline-block p-6 rounded-2xl bg-gradient-to-br from-[#0c061a] to-[#12082b] border border-orange-500/40 mb-6 max-w-lg w-full text-left relative overflow-hidden shadow-[0_10px_40px_rgba(249,115,22,0.15)]">
                <div className="absolute top-0 right-0 w-32 h-32 bg-orange-500/10 rounded-full blur-2xl pointer-events-none" />
                
                <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-5 h-5 text-amber-400" />
                    <span className="text-xs font-bold uppercase tracking-wider text-orange-300">CRISPR '26 Workshop Pass</span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase bg-amber-500/20 text-amber-300 border border-amber-500/30">
                    Verified
                  </span>
                </div>

                <div className="space-y-3">
                  <div>
                    <span className="text-[10px] uppercase font-mono tracking-wider text-gray-400 block">Encrypted Delegate Pass ID:</span>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <span className="font-mono font-extrabold text-2xl sm:text-3xl text-orange-400 tracking-wider">
                        {submittedTeamId}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          soundFX.playClick();
                          navigator.clipboard.writeText(submittedTeamId);
                          setCopiedTeamId(true);
                          setTimeout(() => setCopiedTeamId(false), 2000);
                        }}
                        className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/20 text-white flex items-center gap-1.5 transition cursor-pointer border border-white/10"
                      >
                        {copiedTeamId ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-amber-400" />
                            <span className="text-amber-400 font-bold">Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5 text-orange-300" />
                            <span>Copy ID</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/5 text-xs text-gray-300">
                    <div>
                      <span className="text-[10px] text-gray-500 uppercase font-semibold block">Team Name</span>
                      <span className="font-bold text-white truncate block">{teamName}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-gray-500 uppercase font-semibold block">Leader Contact</span>
                      <span className="font-mono text-orange-300 truncate block">{leaderPhone}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-gray-500 uppercase font-semibold block">Institution</span>
                      <span className="text-gray-300 truncate block">{collegeName || 'SIMATS Engineering'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-gray-500 uppercase font-semibold block">Headcount</span>
                      <span className="font-semibold text-red-300">{totalDelegates} Delegate(s)</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Priority Step 1: Add to Google Calendar & Smart Reminders */}
              <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-orange-950/60 via-amber-950/40 to-stone-900 border border-orange-500/40 space-y-3 text-left">
                <div className="flex items-start gap-3">
                  <div className="p-2.5 rounded-xl bg-orange-500/20 text-orange-300 shrink-0">
                    <BellRing className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white">
                      Step 1: Save Event to Google Calendar &amp; Set Reminders
                    </h4>
                    <p className="text-xs text-gray-300 mt-0.5">
                      Add the event first so you get an automatic reminder the <strong>day before</strong> and again at <strong>6:00 AM on event morning</strong>.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 pl-0 sm:pl-12">
                  <a
                    href={getGoogleCalendarUrl(submittedTeamId)}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => soundFX.playClick()}
                    className="px-4 py-2.5 rounded-xl font-bold text-xs bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black shadow-[0_0_20px_rgba(245,158,11,0.3)] transition inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Calendar className="w-4 h-4" />
                    <span>Add to Google Calendar</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      soundFX.playClick();
                      downloadIcsWithReminders(submittedTeamId);
                    }}
                    className="px-4 py-2.5 rounded-xl font-bold text-xs bg-white/10 hover:bg-white/15 text-orange-200 border border-orange-400/40 transition inline-flex items-center gap-2 cursor-pointer"
                  >
                    <BellRing className="w-4 h-4 text-amber-300" />
                    <span>Save Auto-Reminder (.ICS: Day Before + 6:00 AM)</span>
                  </button>
                </div>
              </div>

              {/* Main Primary Action Buttons */}
              <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
                <button
                  type="button"
                  onClick={() => {
                    soundFX.playClick();
                    onPassGenerated(submittedTeamId, leaderEmail);
                  }}
                  className="px-7 py-3.5 rounded-full font-bold text-sm bg-gradient-to-r from-red-600 via-orange-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white shadow-[0_0_25px_rgba(249,115,22,0.4)] transition flex items-center gap-2 cursor-pointer"
                >
                  <Ticket className="w-4 h-4 text-orange-300" />
                  <span>View &amp; Download Digital Entry Pass (PDF / QR)</span>
                </button>

                <a
                  href={EVENT_DETAILS.whatsappGroupUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-6 py-3.5 rounded-full font-bold text-sm bg-[#25d366] hover:bg-[#20ba59] text-white shadow-[0_0_20px_rgba(37,211,102,0.35)] transition flex items-center gap-2 cursor-pointer"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Join Delegate WhatsApp Group</span>
                </a>
              </div>
            </div>

            {/* 2. Visual "How It Actually Works" Step-by-Step Instructions Guide */}
            <div className="p-6 sm:p-8 rounded-3xl glass-card border border-red-500/30 shadow-2xl">
              <div className="text-center max-w-xl mx-auto mb-6">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-semibold mb-2">
                  <Sparkles className="w-3.5 h-3.5 text-orange-400" />
                  <span>Workshop Delegate Roadmap</span>
                </div>
                <h4 className="font-display font-extrabold text-xl sm:text-2xl text-white">
                  How the Workshop Process <span className="grad-text">Actually Works</span>
                </h4>
                <p className="text-xs text-gray-400 mt-1">
                  Follow these 4 simple steps from registration to hands-on sessions &amp; certification.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                
                {/* Step 1 */}
                <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/10 hover:border-orange-500/40 transition space-y-2 relative overflow-hidden group">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-orange-500/20 border border-orange-500/40 flex items-center justify-center text-xs font-mono font-bold text-orange-300 shrink-0">
                      01
                    </div>
                    <h5 className="font-bold text-sm text-white flex items-center gap-1.5">
                      <Ticket className="w-4 h-4 text-orange-400" />
                      <span>Save Your Pass ID &amp; QR Code</span>
                    </h5>
                  </div>
                  <p className="text-xs text-gray-400 leading-relaxed pl-11">
                    Your official Pass ID <strong className="text-orange-300 font-mono">[{submittedTeamId}]</strong> is your verified entry key. Click <em>"View &amp; Download Digital Entry Pass"</em> above to save your pass or download the high-resolution PDF pass with QR code.
                  </p>
                </div>

                {/* Step 2 */}
                <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/10 hover:border-red-500/40 transition space-y-2 relative overflow-hidden group">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-xs font-mono font-bold text-red-300 shrink-0">
                      02
                    </div>
                    <h5 className="font-bold text-sm text-white flex items-center gap-1.5">
                      <Mail className="w-4 h-4 text-red-400" />
                      <span>Automated 5-Minute Email Dispatch</span>
                    </h5>
                  </div>
                  <p className="text-xs text-gray-400 leading-relaxed pl-11">
                    Our automated background engine queues your confirmation email and QR ticket, delivering it to <strong className="text-red-300 font-mono">{leaderEmail}</strong> within 5 minutes. (Please check your Inbox and Spam folders).
                  </p>
                </div>

                {/* Step 3 */}
                <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/10 hover:border-amber-500/40 transition space-y-2 relative overflow-hidden group">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-xs font-mono font-bold text-amber-300 shrink-0">
                      03
                    </div>
                    <h5 className="font-bold text-sm text-white flex items-center gap-1.5">
                      <MessageCircle className="w-4 h-4 text-amber-400" />
                      <span>Join WhatsApp Broadcast Group</span>
                    </h5>
                  </div>
                  <p className="text-xs text-gray-400 leading-relaxed pl-11">
                    Join the official WhatsApp group to receive in silico CRISPR software installation guides (Benchling, BioPython, sgRNA tools), technical session schedules, and lab instructions.
                  </p>
                </div>

                {/* Step 4 */}
                <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/10 hover:border-amber-500/40 transition space-y-2 relative overflow-hidden group">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-xs font-mono font-bold text-amber-300 shrink-0">
                      04
                    </div>
                    <h5 className="font-bold text-sm text-white flex items-center gap-1.5">
                      <Building className="w-4 h-4 text-amber-400" />
                      <span>On-Spot QR Check-In &amp; IET Certificate</span>
                    </h5>
                  </div>
                  <p className="text-xs text-gray-400 leading-relaxed pl-11">
                    On <strong>Friday, November 20, 2026 at 08:30 AM</strong>, present your Digital Pass at the <strong>RB Seminar Hall Reception Desk</strong> for badge &amp; kit issuance. After QR check-in, the Team Leader signs in with Google on <strong>Team Portal</strong> to lock a problem statement &amp; submit your project for IET certification!
                  </p>
                </div>

              </div>

              {/* Bottom Support & Register Another Delegate Footer */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mt-6 pt-5 border-t border-white/10 text-xs text-gray-400">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  <span>Venue: RB Seminar Hall, SIMATS Engineering, Chennai</span>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    soundFX.playClick();
                    setSubmittedTeamId(null);
                    void loadExistingTeamForSignedInUser(true);
                  }}
                  className="px-4 py-2 rounded-xl font-semibold bg-white/5 hover:bg-white/10 text-gray-200 border border-white/10 transition flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>View My Locked Team Details</span>
                </button>
              </div>
            </div>

          </div>
        ) : existingTeam ? (
          /* ==================== LOCKED REGISTERED TEAM DETAILS (ADMIN-APPROVED ONE-TIME EDIT) ==================== */
          <div className="rounded-3xl glass-card border border-emerald-500/40 shadow-[0_20px_60px_rgba(0,0,0,0.85)] overflow-hidden">
            {/* Top Status Bar */}
            <div className="px-5 py-3 bg-emerald-950/50 border-b border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-300 font-semibold min-w-0">
                {existingTeam.registrationEditUnlocked ? (
                  <>
                    <Pencil className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span className="text-amber-200">
                      Admin granted <strong>one-time edit access</strong> for <strong className="font-mono text-white">{existingTeam.teamId}</strong>
                    </span>
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      Registered · Locked View Only (<strong className="font-mono text-white">{existingTeam.teamId}</strong>)
                    </span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => void loadExistingTeamForSignedInUser(true)}
                  disabled={isLoadingExistingTeam}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoadingExistingTeam ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSwitchRegistrationAccount()}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-amber-200 cursor-pointer"
                >
                  <LogOut className="w-3 h-3" />
                  <span>Switch account</span>
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-8 space-y-6">
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
                <div>
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-orange-500/20 text-orange-300 border border-orange-500/40">
                      {existingTeam.teamId}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        soundFX.playClick();
                        navigator.clipboard.writeText(existingTeam.teamId);
                        setCopiedTeamId(true);
                        setTimeout(() => setCopiedTeamId(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-gray-300 hover:text-white cursor-pointer"
                    >
                      {copiedTeamId ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedTeamId ? 'Copied!' : 'Copy ID'}</span>
                    </button>
                  </div>
                  <h3 className="font-display font-extrabold text-2xl sm:text-3xl text-white">
                    {existingTeam.teamName}
                  </h3>
                  <p className="text-xs sm:text-sm text-gray-400 mt-0.5">{existingTeam.college}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-semibold border ${
                      existingTeam.checkedIn
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    }`}
                  >
                    {existingTeam.checkedIn ? 'Checked In ✓' : 'Pending Check-In'}
                  </span>
                  <span className="px-3 py-1 rounded-full text-xs font-semibold border bg-white/5 text-gray-200 border-white/10 uppercase">
                    {existingTeam.collegeType === 'internal' ? 'SIMATS Internal' : 'External'} · {existingTeam.participantCategory || 'student'}
                  </span>
                  {existingTeam.collegeType !== 'internal' && (
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-semibold border ${
                        existingTeam.paymentStatus === 'verified'
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                          : existingTeam.paymentStatus === 'rejected'
                            ? 'bg-rose-500/20 text-rose-200 border-rose-500/45'
                            : 'bg-amber-500/15 text-amber-200 border-amber-500/35'
                      }`}
                    >
                      {existingTeam.paymentStatus === 'verified'
                        ? 'Payment Verified ✓'
                        : existingTeam.paymentStatus === 'rejected'
                          ? 'Payment Rejected · On Hold'
                          : 'Payment Review Pending'}
                    </span>
                  )}
                </div>
              </div>

              {existingTeam.collegeType !== 'internal' && existingTeam.paymentStatus === 'rejected' && (
                <div className="p-3.5 rounded-2xl bg-rose-950/50 border border-rose-500/45 text-xs text-rose-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <strong className="text-rose-200 block mb-0.5">Payment Rejected — Digital Pass On Hold</strong>
                    <span>
                      {existingTeam.paymentNote ? `Reason: ${existingTeam.paymentNote}. ` : ''}
                      Contact the organizers with your payment receipt and UTR to resolve verification.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      openContactAdminModal({
                        category: 'payment',
                        urgency: 'high',
                        teamId: existingTeam.teamId,
                        subject: `Payment review help for ${existingTeam.teamId}`,
                        message: `My payment status shows rejected (${existingTeam.paymentNote || 'no reason listed'}). UTR: ${existingTeam.txnId || 'N/A'}. Please review.`,
                        pageContext: 'register-existing',
                      })
                    }
                    className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs cursor-pointer"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    Message Admin
                  </button>
                </div>
              )}

              {editFeedback && (
                <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-xs flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-cyan-300" />
                  <span>{editFeedback}</span>
                </div>
              )}

              {!existingTeam.registrationEditUnlocked ? (
                /* ---- READ-ONLY LOCKED VIEW ---- */
                <div className="space-y-5">
                  <div className="p-3.5 rounded-2xl bg-amber-950/35 border border-amber-500/35 text-xs text-amber-200 flex items-start gap-2.5">
                    <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      <strong>Registration Locked:</strong> Your team details are read-only and cannot be edited. If you need to correct a name, phone number, or teammate, ask the <strong>Admin</strong> to unlock one-time edit access for Pass ID <strong className="font-mono text-white">{existingTeam.teamId}</strong>.
                    </span>
                  </div>

                  {/* Leader Card */}
                  <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-orange-300 flex items-center gap-1.5">
                      <User className="w-3.5 h-3.5" />
                      Team Leader (Verified &amp; Locked)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <span className="text-gray-400 block text-[10px] uppercase">Full Name</span>
                        <span className="text-white font-semibold">{existingTeam.leaderName}</span>
                      </div>
                      <div>
                        <span className="text-gray-400 block text-[10px] uppercase">Verified Google Email</span>
                        <span className="text-emerald-300 font-mono">{existingTeam.leaderEmail}</span>
                      </div>
                      <div>
                        <span className="text-gray-400 block text-[10px] uppercase">Mobile / WhatsApp</span>
                        <span className="text-white font-mono">{existingTeam.leaderPhone || '—'}</span>
                      </div>
                      <div>
                        <span className="text-gray-400 block text-[10px] uppercase">Designation / Year</span>
                        <span className="text-gray-200">{existingTeam.leaderDesignation || '—'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Members Card */}
                  <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5" />
                      Team Members ({(existingTeam.memberDetails?.length || existingTeam.members?.length || 0) + 1} Delegate(s) Total)
                    </div>
                    {(existingTeam.memberDetails && existingTeam.memberDetails.length > 0) ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                        {existingTeam.memberDetails.map((m, idx) => (
                          <div key={idx} className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-0.5">
                            <div className="text-white font-semibold">
                              Member {idx + 2}: {m.name}
                            </div>
                            {m.email && <div className="text-gray-300 font-mono text-[11px] truncate">{m.email}</div>}
                            {m.phone && <div className="text-gray-400 font-mono text-[11px]">{m.phone}</div>}
                            {m.designation && <div className="text-gray-400 text-[11px]">{m.designation}</div>}
                          </div>
                        ))}
                      </div>
                    ) : (Array.isArray(existingTeam.members) && existingTeam.members.length > 0) ? (
                      <div className="flex flex-wrap gap-2 text-xs">
                        {existingTeam.members.map((name: string, idx: number) => (
                          <span key={idx} className="px-3 py-1 rounded-lg bg-black/30 border border-white/10 text-gray-200">
                            Member {idx + 2}: {name}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-xs text-gray-400 italic">No co-delegates listed.</div>
                    )}
                  </div>

                  {/* Registration Metadata */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10">
                      <span className="text-gray-400 block text-[10px] uppercase">Fee / Payment</span>
                      <span className="text-amber-300 font-bold">
                        {existingTeam.collegeType === 'internal' ? '₹0 (SIMATS Free)' : `₹${existingTeam.totalFee ?? 0}`}
                      </span>
                      {existingTeam.collegeType !== 'internal' && Number(existingTeam.addonFeeAmount || 0) > 0 && (
                        <div className="text-[11px] text-cyan-300 font-semibold mt-0.5">
                          Includes +₹{existingTeam.addonFeeAmount} Add-on Fee
                        </div>
                      )}
                      {(existingTeam.txnId || existingTeam.internalRegNo) && (
                        <div className="text-[11px] text-gray-400 font-mono mt-0.5 truncate">
                          {existingTeam.collegeType === 'internal' ? existingTeam.internalRegNo : existingTeam.txnId}
                        </div>
                      )}
                      {existingTeam.addonTxnId && (
                        <div className="text-[11px] text-cyan-300/90 font-mono mt-0.5 truncate">
                          Add-on UTR: {existingTeam.addonTxnId}
                        </div>
                      )}
                    </div>
                    <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10">
                      <span className="text-gray-400 block text-[10px] uppercase">Problem Statement</span>
                      <span className="text-white font-medium line-clamp-2">
                        {existingTeam.problemStatement || 'Unlocked after check-in'}
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10">
                      <span className="text-gray-400 block text-[10px] uppercase">Certificate Status</span>
                      <span className="text-cyan-300 font-semibold uppercase">
                        {existingTeam.certificateStatus || 'pending'}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                /* ---- ONE-TIME EDIT FORM (UNLOCKED BY ADMIN ONLY) ---- */
                <form onSubmit={(e) => void handleSaveApprovedEdits(e)} className="space-y-4">
                  <div className="p-3.5 rounded-2xl bg-amber-950/35 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2.5">
                    <Pencil className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      <strong>One-Time Edit Mode Active:</strong> Save your corrections below. Your Pass ID and verified Google email remain locked, and registration will automatically re-lock after saving.
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">Team Name *</label>
                      <input
                        type="text"
                        required
                        value={editTeamName}
                        onChange={(e) => setEditTeamName(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">Institution / College *</label>
                      <input
                        type="text"
                        required
                        value={editCollege}
                        onChange={(e) => setEditCollege(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">College Type</label>
                      <select
                        value={editCollegeType}
                        onChange={(e) => setEditCollegeType(e.target.value as 'internal' | 'external')}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 text-white"
                      >
                        <option value="external">External College</option>
                        <option value="internal">SIMATS Internal</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">Category</label>
                      <select
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value as 'student' | 'faculty')}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 text-white"
                      >
                        <option value="student">Student</option>
                        <option value="faculty">Faculty / Researcher</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">Leader Full Name *</label>
                      <input
                        type="text"
                        required
                        value={editLeaderName}
                        onChange={(e) => setEditLeaderName(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">Leader Mobile (10-digit) *</label>
                      <input
                        type="tel"
                        required
                        value={editLeaderPhone}
                        onChange={(e) => setEditLeaderPhone(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-white font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">Leader Designation / Year</label>
                      <input
                        type="text"
                        value={editLeaderDesignation}
                        onChange={(e) => setEditLeaderDesignation(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-white"
                      />
                    </div>
                    <div>
                      <label className="text-gray-300 font-semibold block mb-1">
                        {editCollegeType === 'internal'
                          ? 'SIMATS Reg No'
                          : editExtraFee > 0
                            ? 'Original UPI Ref / UTR ID (Preserved)'
                            : 'UPI Ref / UTR ID'}
                      </label>
                      <input
                        type="text"
                        readOnly={editCollegeType !== 'internal' && editExtraFee > 0}
                        value={editCollegeType === 'internal' ? editInternalRegNo : editTxnId}
                        onChange={(e) =>
                          editCollegeType === 'internal'
                            ? setEditInternalRegNo(e.target.value)
                            : setEditTxnId(e.target.value)
                        }
                        className={`w-full px-3 py-2 rounded-xl border text-white font-mono ${
                          editCollegeType !== 'internal' && editExtraFee > 0
                            ? 'bg-black/25 border-white/10 text-gray-400 cursor-not-allowed'
                            : 'bg-black/40 border-white/15'
                        }`}
                      />
                    </div>
                  </div>

                  {/* Editable Members List */}
                  <div className="space-y-2.5 pt-2 border-t border-white/10">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-cyan-300">Co-Delegates / Team Members</span>
                      {editMembers.length < 3 && (
                        <button
                          type="button"
                          onClick={() =>
                            setEditMembers((prev) => [
                              ...prev,
                              { name: '', email: '', phone: '', designation: '', role: `Member ${prev.length + 2}` },
                            ])
                          }
                          className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-semibold cursor-pointer"
                        >
                          <PlusCircle className="w-3.5 h-3.5" /> Add Member
                        </button>
                      )}
                    </div>
                    {editMembers.map((m, idx) => (
                      <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-3 rounded-xl bg-black/30 border border-white/10 text-xs items-center">
                        <input
                          type="text"
                          placeholder={`Member ${idx + 2} Name`}
                          value={m.name || ''}
                          onChange={(e) =>
                            setEditMembers((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item))
                            )
                          }
                          className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/15 text-white"
                        />
                        <input
                          type="email"
                          placeholder="Email"
                          value={m.email || ''}
                          onChange={(e) =>
                            setEditMembers((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, email: e.target.value } : item))
                            )
                          }
                          className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/15 text-white"
                        />
                        <input
                          type="tel"
                          placeholder="Phone"
                          value={m.phone || ''}
                          onChange={(e) =>
                            setEditMembers((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, phone: e.target.value } : item))
                            )
                          }
                          className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/15 text-white font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => setEditMembers((prev) => prev.filter((_, i) => i !== idx))}
                          className="sm:col-span-1 flex justify-center text-rose-400 hover:text-rose-300 cursor-pointer"
                          title="Remove member"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Live Fee Difference Summary & Add-on Payment Proof */}
                  <div
                    className={`p-4 rounded-2xl border text-xs space-y-3 ${
                      editExtraFee > 0
                        ? 'bg-amber-950/35 border-amber-500/45'
                        : 'bg-emerald-950/20 border-emerald-500/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-white flex items-center gap-2">
                          <CreditCard className={`w-4 h-4 ${editExtraFee > 0 ? 'text-amber-400' : 'text-emerald-400'}`} />
                          <span>
                            Delegate Count: {editPrevDelegateCount} → {editNewDelegateCount}
                          </span>
                        </div>
                        <div className="text-[11px] text-gray-300 mt-0.5">
                          Previous Recorded Fee: <strong className="font-mono text-white">₹{editPrevFee}</strong> ·
                          New Total Fee: <strong className="font-mono text-white">₹{editNewTotalFee}</strong>
                          {editCollegeType === 'internal' ? ' (SIMATS Internal — Free)' : ` (₹${editNewUnitFee}/delegate)`}
                        </div>
                      </div>
                      <span
                        className={`px-3 py-1 rounded-full font-extrabold text-xs border ${
                          editExtraFee > 0
                            ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                            : 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
                        }`}
                      >
                        {editExtraFee > 0 ? `Additional Due: +₹${editExtraFee}` : 'No Extra Payment Due'}
                      </span>
                    </div>

                    {editExtraFee > 0 && (
                      <div className="space-y-3 pt-3 border-t border-amber-500/25">
                        <p className="text-[11px] text-amber-100 leading-relaxed">
                          Because your updated registration costs <strong>₹{editExtraFee} more</strong> than your original fee, please pay only the difference (<strong>₹{editExtraFee}</strong>) via UPI, enter the <strong>NEW</strong> UTR / Ref ID, and upload the new payment screenshot. Your original receipt stays safely preserved for Admin verification.
                        </p>

                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={editAddonUpiUrl}
                            className="px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 text-black inline-flex items-center gap-1.5"
                          >
                            <span>⚡ 1-Tap Pay ₹{editExtraFee} via UPI</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText('9014978716@indus');
                              setEditCopiedUpi(true);
                              setTimeout(() => setEditCopiedUpi(false), 2000);
                            }}
                            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-black/40 hover:bg-black/60 text-orange-300 border border-orange-500/35 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {editCopiedUpi ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{editCopiedUpi ? 'Copied!' : '9014978716@indus'}</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="text-amber-200 font-semibold block mb-1">
                              NEW Add-on UPI Ref / UTR ID *
                            </label>
                            <input
                              type="text"
                              required
                              value={editAddonTxnId}
                              onChange={(e) => {
                                setEditAddonTxnId(e.target.value);
                                setEditAddonUtrCheck({ status: 'idle' });
                              }}
                              onBlur={(e) => void verifyEditAddonUtrLive(e.target.value)}
                              placeholder="12-digit UTR for the extra ₹ amount"
                              className="w-full px-3 py-2 rounded-xl bg-black/50 border border-amber-500/40 text-white font-mono"
                            />
                            {editAddonUtrCheck.status === 'checking' && (
                              <span className="text-[10px] text-gray-300 block mt-1">Checking UTR uniqueness...</span>
                            )}
                            {editAddonUtrCheck.status === 'ok' && (
                              <span className="text-[10px] text-emerald-300 block mt-1">{editAddonUtrCheck.message}</span>
                            )}
                            {editAddonUtrCheck.status === 'duplicate' && (
                              <span className="text-[10px] text-rose-300 block mt-1">{editAddonUtrCheck.message}</span>
                            )}
                          </div>

                          <div>
                            <label className="text-amber-200 font-semibold block mb-1">
                              NEW Add-on Payment Screenshot / PDF *
                            </label>
                            {editAddonReceiptBase64 ? (
                              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/50 border border-emerald-500/40">
                                <span className="text-[11px] text-emerald-200 truncate">
                                  ✓ {editAddonReceiptName}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditAddonReceiptBase64('');
                                    setEditAddonReceiptName('');
                                  }}
                                  className="text-rose-300 hover:text-rose-200 text-[11px] font-semibold cursor-pointer shrink-0"
                                >
                                  Remove
                                </button>
                              </div>
                            ) : (
                              <label className="flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-black/50 hover:bg-black/70 border border-dashed border-amber-400/50 text-amber-200 cursor-pointer">
                                <Upload className="w-4 h-4 shrink-0" />
                                <span className="text-[11px] font-semibold">
                                  {editAddonCompressing ? 'Compressing...' : 'Upload Screenshot / PDF (max 5 MB)'}
                                </span>
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/webp,application/pdf"
                                  className="hidden"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (!f) return;
                                    compressEditProofFile(
                                      f,
                                      (name, b64, mime) => {
                                        setEditAddonReceiptName(name);
                                        setEditAddonReceiptBase64(b64);
                                        setEditAddonReceiptMime(mime);
                                      },
                                      setEditAddonCompressing
                                    );
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            )}
                          </div>
                        </div>

                        {editAddonReceiptBase64 && editAddonReceiptMime.startsWith('image/') && (
                          <img
                            src={editAddonReceiptBase64}
                            alt="Add-on payment proof preview"
                            className="max-h-36 rounded-xl border border-white/15 object-contain bg-black/40 p-1"
                          />
                        )}
                      </div>
                    )}

                    {editCollegeType === 'internal' && (
                      <div className="pt-2 border-t border-white/10">
                        <label className="text-gray-300 font-semibold block mb-1">
                          Optional: Upload / Replace SIMATS College ID Card
                        </label>
                        {editIdCardBase64 ? (
                          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/40 border border-emerald-500/40 max-w-md">
                            <span className="text-[11px] text-emerald-200 truncate">✓ {editIdCardName}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditIdCardBase64('');
                                setEditIdCardName('');
                              }}
                              className="text-rose-300 hover:text-rose-200 text-[11px] font-semibold cursor-pointer"
                            >
                              Remove
                            </button>
                          </div>
                        ) : (
                          <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-black/40 hover:bg-black/60 border border-dashed border-white/25 text-gray-200 cursor-pointer">
                            <Upload className="w-3.5 h-3.5" />
                            <span className="text-[11px]">
                              {editIdCardCompressing ? 'Compressing...' : 'Upload ID Card (PNG/JPG/WebP/PDF, max 5 MB)'}
                            </span>
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp,application/pdf"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (!f) return;
                                compressEditProofFile(
                                  f,
                                  (name, b64, mime) => {
                                    setEditIdCardName(name);
                                    setEditIdCardBase64(b64);
                                    setEditIdCardMime(mime);
                                  },
                                  setEditIdCardCompressing
                                );
                                e.target.value = '';
                              }}
                            />
                          </label>
                        )}
                      </div>
                    )}
                  </div>

                  {editError && (
                    <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/45 text-rose-200 text-xs flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{editError}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={editSaving || editAddonCompressing || editIdCardCompressing}
                    className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black font-bold text-xs inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>
                      {editSaving
                        ? editExtraFee > 0
                          ? 'Uploading Proof & Re-Locking...'
                          : 'Saving & Re-Locking...'
                        : editExtraFee > 0
                          ? `Submit +₹${editExtraFee} Proof & Re-Lock`
                          : 'Save Changes & Re-Lock Registration'}
                    </span>
                  </button>
                </form>
              )}

              {/* Quick Actions Footer */}
              <div className="flex flex-wrap items-center gap-2.5 pt-4 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => {
                    soundFX.playClick();
                    onPassGenerated(existingTeam.teamId, existingTeam.leaderEmail);
                  }}
                  className="px-4 py-2.5 rounded-xl font-bold text-xs bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-500 hover:to-orange-500 text-white inline-flex items-center gap-2 cursor-pointer"
                >
                  <Ticket className="w-4 h-4" />
                  <span>View Digital Entry Pass (PDF / QR)</span>
                </button>
                <a
                  href={getGoogleCalendarUrl(existingTeam.teamId)}
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2.5 rounded-xl font-bold text-xs bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 inline-flex items-center gap-2"
                >
                  <Calendar className="w-4 h-4" />
                  <span>Add to Google Calendar</span>
                </a>
                <button
                  type="button"
                  onClick={() => downloadIcsWithReminders(existingTeam.teamId)}
                  className="px-4 py-2.5 rounded-xl font-bold text-xs bg-white/5 hover:bg-white/10 text-gray-200 border border-white/10 inline-flex items-center gap-2 cursor-pointer"
                >
                  <BellRing className="w-4 h-4 text-amber-300" />
                  <span>Save Reminder (.ICS)</span>
                </button>
                <a
                  href={EVENT_DETAILS.whatsappGroupUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2.5 rounded-xl font-bold text-xs bg-[#25d366]/20 hover:bg-[#25d366]/30 text-emerald-300 border border-emerald-500/35 inline-flex items-center gap-2"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>WhatsApp Group</span>
                </a>
              </div>
            </div>
          </div>
        ) : teammateNotice ? (
          /* ==================== TEAMMATE ALREADY REGISTERED NOTICE (NO EDIT / NO PORTAL LOGIN) ==================== */
          <div className="p-5 sm:p-10 rounded-3xl glass-card border border-amber-500/40 shadow-[0_20px_60px_rgba(0,0,0,0.85)] space-y-5 relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500" />
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-300 shrink-0">
                  <Lock className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-display font-extrabold text-xl sm:text-2xl text-white">
                    Already Registered as Team Member
                  </h3>
                  <p className="text-xs text-gray-300 mt-0.5 font-mono break-all">{verifiedGoogleEmail}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSwitchRegistrationAccount()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-amber-300 border border-white/10 text-xs font-semibold cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Switch account</span>
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-amber-950/35 border border-amber-500/35 text-xs sm:text-sm text-amber-100 leading-relaxed">
              {teammateNotice.message}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10">
                <span className="text-gray-400 block text-[10px] uppercase">Team Name</span>
                <span className="text-white font-bold">{teammateNotice.teamName}</span>
              </div>
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10">
                <span className="text-gray-400 block text-[10px] uppercase">Pass ID</span>
                <span className="text-orange-300 font-mono font-bold">{teammateNotice.teamId}</span>
              </div>
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10">
                <span className="text-gray-400 block text-[10px] uppercase">Authorized Team Leader</span>
                <span className="text-emerald-300 font-mono">{teammateNotice.maskedLeaderEmail}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  soundFX.playClick();
                  onPassGenerated(teammateNotice.teamId);
                }}
                className="px-4 py-2.5 rounded-xl font-bold text-xs bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-500 hover:to-orange-500 text-white inline-flex items-center gap-2 cursor-pointer"
              >
                <Ticket className="w-4 h-4" />
                <span>View Public Digital Pass</span>
              </button>
              <button
                type="button"
                disabled={isLoadingExistingTeam}
                onClick={() => void loadExistingTeamForSignedInUser(true)}
                className="px-4 py-2.5 rounded-xl font-semibold text-xs bg-white/5 hover:bg-white/10 text-gray-200 border border-white/10 inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingExistingTeam ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>
        ) : !verifiedGoogleEmail ? (
          /* ==================== GOOGLE SIGN-IN GATE BEFORE REGISTRATION ==================== */
          <div className="p-5 sm:p-10 rounded-3xl glass-card border border-orange-500/40 shadow-[0_20px_60px_rgba(0,0,0,0.85)] text-center space-y-5 relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-orange-500 via-red-500 to-amber-500" />
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-orange-600/30 via-red-600/30 to-amber-600/30 border border-orange-500/40 flex items-center justify-center mx-auto shadow-[0_0_30px_rgba(249,115,22,0.3)]">
              <ShieldCheck className="w-8 h-8 text-orange-300" />
            </div>
            <div className="space-y-2 max-w-lg mx-auto">
              <h3 className="font-display font-extrabold text-2xl sm:text-3xl text-white">
                Verify Team Leader <span className="grad-text">Google Account</span>
              </h3>
              <p className="text-xs sm:text-sm text-gray-300 leading-relaxed">
                Sign in with the <strong>Team Leader&apos;s Google email</strong> before registering. Your email will be filled in automatically and locked — preventing typos, fake emails, and Team Portal access issues later.
              </p>
            </div>

            <div className="max-w-md mx-auto rounded-2xl bg-white/[0.03] border border-white/10 p-4 text-left text-xs text-gray-300 space-y-1.5">
              <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>Why verify first?</span>
              </div>
              <p>• Your verified Google email is locked into the Team Leader Email field.</p>
              <p>• Only this Google account can later open <strong>Team Portal</strong> to lock a Problem Statement and submit your project.</p>
              <p>• Your confirmation pass &amp; certificate emails go straight to your verified inbox.</p>
            </div>

            {authError && (
              <div className="max-w-md mx-auto p-3 rounded-xl bg-red-950/40 border border-red-500/40 text-red-200 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                <span>{authError}</span>
              </div>
            )}

            <div className="pt-1 flex justify-center">
              <button
                type="button"
                disabled={isCheckingAuth || isStartingGoogleAuth}
                onClick={() => void handleRegistrationGoogleLogin()}
                className="w-full max-w-md py-3.5 px-5 rounded-2xl bg-white hover:bg-slate-100 text-slate-900 font-bold text-sm flex items-center justify-center gap-3 shadow-[0_4px_25px_rgba(255,255,255,0.18)] transition disabled:opacity-60 cursor-pointer"
              >
                <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/>
                  <path fill="#34A853" d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"/>
                  <path fill="#FBBC05" d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"/>
                  <path fill="#EA4335" d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/>
                </svg>
                <span>
                  {isCheckingAuth
                    ? 'Checking Google session...'
                    : isStartingGoogleAuth
                    ? 'Opening Google Sign-In...'
                    : 'Continue with Google to Register'}
                </span>
              </button>
            </div>
          </div>
        ) : (
          /* ==================== 5-STEP ADVANCED WIZARD ==================== */
          <div className="rounded-3xl glass-card border border-red-500/30 shadow-[0_20px_60px_rgba(0,0,0,0.85)] overflow-hidden">
            {/* Verified Google Leader Identity Bar */}
            <div className="px-5 py-2.5 bg-emerald-950/50 border-b border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-300 font-semibold min-w-0">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  Verified Team Leader: <strong className="text-white font-mono">{verifiedGoogleEmail}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleSwitchRegistrationAccount()}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-amber-200 cursor-pointer shrink-0"
              >
                <LogOut className="w-3 h-3" />
                <span>Switch account</span>
              </button>
            </div>

            {draftRestoredBanner && (
              <div className="px-5 py-2 bg-cyan-950/40 border-b border-cyan-500/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-cyan-100">
                <span>
                  Draft restored automatically (Step {draftRestoredBanner.step}) — re-attach screenshot/ID if needed before final submit.
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={resetFormAfterClearDraft}
                    className="font-semibold text-rose-300 hover:text-rose-200 cursor-pointer"
                  >
                    Clear Draft
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftRestoredBanner(null)}
                    className="font-semibold text-cyan-300 hover:text-white cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            
            {/* Step Progress Indicators Header */}
            <div className="px-3 py-4 sm:p-5 bg-[#0a0518] border-b border-white/10">
              <div className="flex items-center justify-between gap-1 max-w-3xl mx-auto relative">
                {stepLabels.map((step) => {
                  const isActive = currentStep === step.num;
                  const isDone = currentStep > step.num;

                  return (
                    <div key={step.num} className="flex flex-col items-center relative z-10">
                      <div
                        className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold transition-all duration-300 ${
                          isActive
                            ? 'bg-red-600 text-white ring-4 ring-red-600/30 shadow-[0_0_15px_#7c3aed]'
                            : isDone
                            ? 'bg-orange-500 text-black font-extrabold'
                            : 'bg-white/5 border border-white/10 text-gray-400'
                        }`}
                      >
                        {isDone ? <Check className="w-4 h-4" /> : step.num}
                      </div>
                      <div className="text-center mt-1.5 hidden sm:block">
                        <div className={`text-[11px] font-bold ${
                          isActive ? 'text-white' : isDone ? 'text-orange-400' : 'text-gray-500'
                        }`}>
                          {step.title}
                        </div>
                        <div className="text-[9px] text-gray-500 leading-none">
                          {step.subtitle}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Form Steps Body */}
            <form onSubmit={handleSubmit} className="p-4 sm:p-10 space-y-5 sm:space-y-6">
              
              {/* ==================== STEP 1: CATEGORY & TEAM PROFILE (TEAM NAME IS MUST) ==================== */}
              {currentStep === 1 && (
                <div className="space-y-6 animate-in fade-in duration-200">
                  <div className="border-b border-white/5 pb-3">
                    <h3 className="font-display font-bold text-lg text-white flex items-center gap-2">
                      <GraduationCap className="w-5 h-5 text-orange-400" />
                      <span>Step 1: Delegate Category & Team Profile</span>
                    </h3>
                    <p className="text-xs text-gray-400 mt-1">
                      Select your participant tier and provide your mandatory Team / Delegate Name and Institution.
                    </p>
                  </div>

                  {/* 1. Delegate Tier Cards */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-2">
                      Select Delegate Category *
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          soundFX.playClick();
                          setParticipantCategory('student');
                          setLeaderDesignation('3rd Year B.Tech / B.Sc / B.E.');
                          setMember1Year('3rd Year B.Tech / B.Sc / B.E.');
                          setMember2Year('3rd Year B.Tech / B.Sc / B.E.');
                          setMember3Year('3rd Year B.Tech / B.Sc / B.E.');
                        }}
                        className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
                          participantCategory === 'student'
                            ? 'bg-amber-950/40 border-amber-400 text-white shadow-[0_0_20px_rgba(245,158,11,0.25)]'
                            : 'bg-white/[0.02] border-white/10 text-gray-400 hover:text-white'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-bold text-sm text-amber-300">🎓 Student Delegate</span>
                          <span className="font-display font-extrabold text-lg text-amber-400">
                            {collegeType === 'internal' ? '₹0 (Free)' : '₹200'}
                          </span>
                        </div>
                        <div className="text-[11px] text-gray-400">
                          {collegeType === 'internal' ? 'SIMATS Student ID verification · Free Entry' : 'UG / PG Students & Ph.D. Research Scholars'}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          soundFX.playClick();
                          setParticipantCategory('faculty');
                          setLeaderDesignation('Assistant Professor');
                          setMember1Year('Assistant Professor');
                          setMember2Year('Assistant Professor');
                          setMember3Year('Assistant Professor');
                        }}
                        className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
                          participantCategory === 'faculty'
                            ? 'bg-red-950/40 border-red-400 text-white shadow-[0_0_20px_rgba(239,68,68,0.25)]'
                            : 'bg-white/[0.02] border-white/10 text-gray-400 hover:text-white'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-bold text-sm text-red-300">🔬 Faculty / Researcher</span>
                          <span className="font-display font-extrabold text-lg text-red-400">
                            {collegeType === 'internal' ? '₹0 (Free)' : '₹500'}
                          </span>
                        </div>
                        <div className="text-[11px] text-gray-400">Professors, Postdocs & Industry Delegates</div>
                      </button>
                    </div>
                  </div>

                  {/* 2. Team / Delegate Name (MANDATORY MUST) */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      Team / Delegate Name <span className="text-red-400 font-bold">* (Mandatory)</span>
                    </label>
                    <div className="relative">
                      <Users className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={teamName}
                        onChange={(e) => setTeamName(e.target.value)}
                        placeholder="e.g. CRISPR Innovators / BioGen Team / Individual Name"
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 transition"
                        required
                      />
                    </div>
                  </div>

                  {/* 3. Event Info Banner */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      Workshop Title
                    </label>
                    <div className="px-4 py-2.5 rounded-xl bg-white/[0.03] border border-orange-500/30 text-orange-300 text-xs font-semibold flex items-center justify-between">
                      <span>🧬 CRISPR Gene Editing Technologies</span>
                      <span className="text-[10px] text-gray-400 font-mono">November 20, 2026 · RB Seminar Hall</span>
                    </div>
                  </div>

                  {/* 4. College / University Name */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      College / University / Institute Name *
                    </label>
                    <div className="relative">
                      <Building className="w-4 h-4 text-red-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={collegeName}
                        onChange={(e) => setCollegeName(e.target.value)}
                        placeholder="e.g. SIMATS Engineering / Anna University / SRM / IIT Madras"
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-red-400 transition"
                        required
                      />
                    </div>
                  </div>

                  {/* 5. College Type */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      Institution Type *
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setCollegeType('external')}
                        className={`py-2.5 px-4 rounded-xl text-xs font-semibold border transition cursor-pointer flex flex-col items-center justify-center gap-0.5 ${
                          collegeType === 'external'
                            ? 'bg-red-600/30 border-red-400 text-white shadow-[0_0_15px_rgba(239,68,68,0.25)]'
                            : 'bg-white/[0.02] border-white/10 text-gray-400 hover:text-white'
                        }`}
                      >
                        <span>External College / University</span>
                        <span className="text-[10px] text-gray-400">UPI Payment Required</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCollegeType('internal');
                          if (!collegeName) setCollegeName('SIMATS Engineering, Chennai');
                        }}
                        className={`py-2.5 px-4 rounded-xl text-xs font-semibold border transition cursor-pointer flex flex-col items-center justify-center gap-0.5 ${
                          collegeType === 'internal'
                            ? 'bg-orange-500/30 border-orange-400 text-white shadow-[0_0_15px_rgba(249,115,22,0.25)]'
                            : 'bg-white/[0.02] border-white/10 text-gray-400 hover:text-white'
                        }`}
                      >
                        <span>SIMATS Student / Internal</span>
                        <span className="text-[10px] text-amber-400 font-bold">100% Free · ID Card Verification</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== STEP 2: TEAM LEADER (PRIMARY DELEGATE) ==================== */}
              {currentStep === 2 && (
                <div className="space-y-6 animate-in fade-in duration-200">
                  <div className="border-b border-white/5 pb-3">
                    <h3 className="font-display font-bold text-lg text-white flex items-center gap-2">
                      <User className="w-5 h-5 text-red-400" />
                      <span>Step 2: Team Leader (Primary Delegate) Details</span>
                    </h3>
                    <p className="text-xs text-gray-400 mt-1">
                      Official credentials for certificate issuance and physical entry pass verification.
                    </p>
                  </div>

                  {/* Leader Full Name */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      Team Leader Full Name (As required on IET Certificate) *
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={leaderName}
                        onChange={(e) => setLeaderName(e.target.value)}
                        placeholder="e.g. Kandukuri Jagan"
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 transition"
                        required
                      />
                    </div>
                  </div>

                  {/* Leader Phone & Email */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                        Team Leader WhatsApp / Mobile Number *
                      </label>
                      <div className="relative">
                        <Phone className="w-4 h-4 text-amber-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="tel"
                          value={leaderPhone}
                          onChange={(e) => setLeaderPhone(e.target.value)}
                          placeholder="e.g. 9014978716"
                          maxLength={10}
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 font-mono transition"
                          required
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5 gap-2">
                        <label className="text-xs font-semibold text-gray-300">
                          Team Leader Email Address *
                        </label>
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                          <Lock className="w-2.5 h-2.5" />
                          Verified &amp; Locked
                        </span>
                      </div>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-emerald-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          value={verifiedGoogleEmail}
                          readOnly
                          disabled
                          className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-emerald-950/30 border border-emerald-500/40 text-emerald-100 text-sm font-mono cursor-not-allowed opacity-95"
                          required
                        />
                        <Lock className="w-3.5 h-3.5 text-emerald-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
                      </div>
                      <p className="text-[10px] text-gray-400 mt-1">
                        Locked to your signed-in Google account. Use &ldquo;Switch account&rdquo; at the top to change.
                      </p>
                    </div>
                  </div>

                  {/* Leader Designation */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      {participantCategory === 'faculty' ? 'Designation / Academic Role *' : 'Year of Study / Academic Level *'}
                    </label>
                    <select
                      value={leaderDesignation}
                      onChange={(e) => setLeaderDesignation(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-[#0e0720] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 transition"
                    >
                      {designationsList.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* ==================== STEP 3: CO-DELEGATES (TEAM MEMBERS - MINIMUM 2) ==================== */}
              {currentStep === 3 && (
                <div className="space-y-6 animate-in fade-in duration-200">
                  <div className="border-b border-white/5 pb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display font-bold text-lg text-white flex items-center gap-2">
                        <Users className="w-5 h-5 text-pink-400" />
                        <span>Step 3: Team Members (Minimum 2 Members Required)</span>
                      </h3>
                      <p className="text-xs text-gray-400 mt-1">
                        Each team requires a minimum of 2 members (Leader + Member 2). You can add up to 4 members in total.
                      </p>
                    </div>

                    {/* Member Quick-Add Button */}
                    {(!hasMember2 || !hasMember3) && (
                      <button
                        type="button"
                        onClick={() => {
                          soundFX.playClick();
                          if (!hasMember2) setHasMember2(true);
                          else if (!hasMember3) setHasMember3(true);
                        }}
                        className="px-3.5 py-1.5 rounded-full text-xs font-bold bg-orange-500/10 hover:bg-orange-500/20 text-orange-300 border border-orange-400/40 flex items-center gap-1.5 transition cursor-pointer shadow-[0_0_10px_rgba(249,115,22,0.2)]"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>{!hasMember2 ? '+ Add Member 3' : '+ Add Member 4'}</span>
                      </button>
                    )}
                  </div>

                  {/* Leader Summary Pill */}
                  <div className="p-3.5 rounded-xl bg-amber-950/20 border border-amber-500/30 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                      <span className="text-gray-300">
                        Primary Leader (Member 1): <strong className="text-white">{leaderName || 'Leader'}</strong> ({leaderPhone || 'Phone'})
                      </span>
                    </div>
                    <span className="text-amber-400 font-bold font-mono">₹{perPersonFee}</span>
                  </div>

                  {/* ----------------- MEMBER 2 DETAILS (MANDATORY) ----------------- */}
                  <div className="p-5 rounded-2xl bg-white/[0.02] border border-red-500/30 space-y-4 animate-in fade-in duration-200">
                    <div className="flex items-center justify-between border-b border-white/10 pb-2">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full bg-red-600/40 border border-red-400/60 text-red-300 flex items-center justify-center text-xs font-bold">
                          2
                        </span>
                        <span className="text-xs font-bold text-white uppercase tracking-wider">
                          Member 2 Details (Mandatory)
                        </span>
                      </div>
                      <span className="text-[11px] font-semibold text-red-300 bg-red-500/10 border border-red-500/30 px-2.5 py-0.5 rounded-full">
                        Required (Min 2 Members)
                      </span>
                    </div>

                    <div>
                      <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                        Member 2 Full Name *
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-red-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={member1Name}
                          onChange={(e) => setMember1Name(e.target.value)}
                          placeholder="e.g. Tharani R"
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-red-400 transition"
                          required
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                          Member 2 WhatsApp / Mobile Number *
                        </label>
                        <div className="relative">
                          <Phone className="w-4 h-4 text-amber-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="tel"
                            value={member1Phone}
                            onChange={(e) => setMember1Phone(e.target.value)}
                            placeholder="e.g. 9014978716"
                            maxLength={10}
                            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-red-400 font-mono transition"
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                          Member 2 Email Address *
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="email"
                            value={member1Email}
                            onChange={(e) => setMember1Email(e.target.value)}
                            placeholder="e.g. member2@gmail.com"
                            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-red-400 transition"
                            required
                          />
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                        {participantCategory === 'faculty' ? 'Member 2 Designation *' : 'Member 2 Year of Study *'}
                      </label>
                      <select
                        value={member1Year}
                        onChange={(e) => setMember1Year(e.target.value)}
                        className="w-full px-4 py-2.5 rounded-xl bg-[#0e0720] border border-white/10 text-white text-sm focus:outline-none focus:border-red-400 transition"
                      >
                        {designationsList.map((item) => (
                          <option key={item} value={item}>
                            {item}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* ----------------- MEMBER 3 DETAILS ----------------- */}
                  {hasMember2 && (
                    <div className="p-5 rounded-2xl bg-white/[0.02] border border-orange-500/30 space-y-4 animate-in fade-in duration-200">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2">
                        <div className="flex items-center gap-2">
                          <span className="w-6 h-6 rounded-full bg-orange-600/40 border border-orange-400/60 text-orange-300 flex items-center justify-center text-xs font-bold">
                            3
                          </span>
                          <span className="text-xs font-bold text-white uppercase tracking-wider">
                            Member 3 Details
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            soundFX.playClick();
                            setHasMember2(false);
                            setMember2Name('');
                            setMember2Phone('');
                            setMember2Email('');
                          }}
                          className="text-red-400 hover:text-red-300 text-xs flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                          Member 3 Full Name *
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={member2Name}
                            onChange={(e) => setMember2Name(e.target.value)}
                            placeholder="e.g. Yugandhar P"
                            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 transition"
                            required={hasMember2}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                            Member 3 WhatsApp / Mobile Number *
                          </label>
                          <div className="relative">
                            <Phone className="w-4 h-4 text-amber-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="tel"
                              value={member2Phone}
                              onChange={(e) => setMember2Phone(e.target.value)}
                              placeholder="e.g. 6302389449"
                              maxLength={10}
                              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 font-mono transition"
                              required={hasMember2}
                            />
                          </div>
                        </div>

                        <div>
                          <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                            Member 3 Email Address *
                          </label>
                          <div className="relative">
                            <Mail className="w-4 h-4 text-red-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="email"
                              value={member2Email}
                              onChange={(e) => setMember2Email(e.target.value)}
                              placeholder="e.g. member3@gmail.com"
                              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 transition"
                              required={hasMember2}
                            />
                          </div>
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                          {participantCategory === 'faculty' ? 'Member 3 Designation *' : 'Member 3 Year of Study *'}
                        </label>
                        <select
                          value={member2Year}
                          onChange={(e) => setMember2Year(e.target.value)}
                          className="w-full px-4 py-2.5 rounded-xl bg-[#0e0720] border border-white/10 text-white text-sm focus:outline-none focus:border-orange-400 transition"
                        >
                          {designationsList.map((item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {/* ----------------- MEMBER 4 DETAILS ----------------- */}
                  {hasMember3 && (
                    <div className="p-5 rounded-2xl bg-white/[0.02] border border-pink-500/30 space-y-4 animate-in fade-in duration-200">
                      <div className="flex items-center justify-between border-b border-white/10 pb-2">
                        <div className="flex items-center gap-2">
                          <span className="w-6 h-6 rounded-full bg-pink-600/40 border border-pink-400/60 text-pink-300 flex items-center justify-center text-xs font-bold">
                            4
                          </span>
                          <span className="text-xs font-bold text-white uppercase tracking-wider">
                            Member 4 Details
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            soundFX.playClick();
                            setHasMember3(false);
                            setMember3Name('');
                            setMember3Phone('');
                            setMember3Email('');
                          }}
                          className="text-red-400 hover:text-red-300 text-xs flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                          Member 4 Full Name *
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-pink-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={member3Name}
                            onChange={(e) => setMember3Name(e.target.value)}
                            placeholder="e.g. Hemanth K"
                            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-pink-400 transition"
                            required={hasMember3}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                            Member 4 WhatsApp / Mobile Number *
                          </label>
                          <div className="relative">
                            <Phone className="w-4 h-4 text-amber-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="tel"
                              value={member3Phone}
                              onChange={(e) => setMember3Phone(e.target.value)}
                              placeholder="e.g. 6382122447"
                              maxLength={10}
                              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-pink-400 font-mono transition"
                              required={hasMember3}
                            />
                          </div>
                        </div>

                        <div>
                          <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                            Member 4 Email Address *
                          </label>
                          <div className="relative">
                            <Mail className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="email"
                              value={member3Email}
                              onChange={(e) => setMember3Email(e.target.value)}
                              placeholder="e.g. member4@gmail.com"
                              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-white text-sm focus:outline-none focus:border-pink-400 transition"
                              required={hasMember3}
                            />
                          </div>
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                          {participantCategory === 'faculty' ? 'Member 4 Designation *' : 'Member 4 Year of Study *'}
                        </label>
                        <select
                          value={member3Year}
                          onChange={(e) => setMember3Year(e.target.value)}
                          className="w-full px-4 py-2.5 rounded-xl bg-[#0e0720] border border-white/10 text-white text-sm focus:outline-none focus:border-pink-400 transition"
                        >
                          {designationsList.map((item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {/* Optional Co-Delegates Addition CTA (Up to 4 delegates) */}
                  {(!hasMember2 || !hasMember3) && (
                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          soundFX.playClick();
                          if (!hasMember2) setHasMember2(true);
                          else if (!hasMember3) setHasMember3(true);
                        }}
                        className="px-5 py-2.5 rounded-xl text-xs font-bold bg-white/[0.04] hover:bg-white/[0.08] text-orange-300 border border-orange-400/30 flex items-center gap-2 transition cursor-pointer hover:border-orange-400 shadow-[0_0_15px_rgba(249,115,22,0.15)]"
                      >
                        <UserPlus className="w-4 h-4 text-orange-400" />
                        <span>{!hasMember2 ? '+ Add Member 3 (Optional)' : '+ Add Member 4 (Optional)'}</span>
                      </button>
                    </div>
                  )}

                  {/* Real-time Dynamic Fee Summary Banner */}
                  <div className="p-4 rounded-2xl bg-gradient-to-r from-red-950/40 via-[#0e0720] to-orange-950/40 border border-red-500/30 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-gray-300">
                      Total Booking Size: <strong className="text-white">{totalDelegates} Delegate(s)</strong>
                      <span className="text-gray-400 text-[11px] block mt-0.5">
                        {collegeType === 'internal'
                          ? 'SIMATS Student Exemption (100% Free Entry Waiver)'
                          : `${totalDelegates} × ₹${perPersonFee} (${participantCategory === 'faculty' ? 'Faculty Tier' : 'Student Tier'})`}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] uppercase font-bold text-orange-400 tracking-wider block">Total Payable</span>
                      <span className="font-display font-extrabold text-2xl text-amber-400">
                        {collegeType === 'internal' ? '₹0 (Free Entry)' : `₹${totalFee}`}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== STEP 4 (INTERNAL): SIMATS STUDENT VERIFICATION ONLY ==================== */}
              {currentStep === 4 && collegeType === 'internal' && (
                <div className="space-y-6 animate-in fade-in duration-200">
                  <div className="border-b border-white/5 pb-3">
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-500/10 border border-orange-500/30 text-orange-300 text-xs font-semibold mb-2">
                      <Sparkles className="w-3.5 h-3.5 text-orange-400" />
                      <span>SIMATS Student 100% Fee Exemption</span>
                    </div>
                    <h3 className="font-display font-bold text-lg text-white flex items-center gap-2">
                      <Building className="w-5 h-5 text-orange-400" />
                      <span>Step 4: SIMATS Student Verification</span>
                    </h3>
                    <p className="text-xs text-gray-400 mt-1">
                      SIMATS students are exempted from workshop registration fees. Please enter your SIMATS Student Registration Number and attach your College ID Card for internal verification.
                    </p>
                  </div>

                  {/* Fee Waiver Highlight Card */}
                  <div className="p-6 rounded-3xl bg-gradient-to-br from-orange-950/40 via-[#0a1826] to-black border border-orange-500/40 text-center relative overflow-hidden shadow-[0_0_30px_rgba(249,115,22,0.15)]">
                    <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 text-xs font-bold uppercase tracking-wider mb-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-amber-400" />
                      <span>100% Registration Fee Waived</span>
                    </div>
                    <div className="font-display font-black text-4xl sm:text-5xl text-amber-400 mb-2 drop-shadow-[0_0_20px_rgba(245,158,11,0.4)]">
                      ₹0 <span className="text-lg font-normal text-gray-400">(Free Entry)</span>
                    </div>
                    <div className="text-xs text-gray-300">
                      Internal SIMATS Student Delegate · Team <strong className="text-white">"{teamName}"</strong> ({totalDelegates} Delegate{totalDelegates > 1 ? 's' : ''})
                    </div>
                    <p className="text-[11px] text-orange-300/80 mt-2 max-w-md mx-auto">
                      No UPI payment is required. Your registration is validated with your official SIMATS Student Registration Number &amp; College ID Card photo.
                    </p>
                  </div>

                  {/* Verification Input Box */}
                  <div className="p-6 rounded-2xl bg-orange-950/20 border border-orange-500/40 space-y-5 shadow-[0_0_20px_rgba(249,115,22,0.15)]">
                    <div className="flex items-center justify-between border-b border-white/10 pb-3">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-5 h-5 text-orange-400" />
                        <span className="text-xs font-bold text-white uppercase tracking-wider">
                          Required Credentials for Verification
                        </span>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-orange-500/20 text-orange-300 border border-orange-400/30">
                        2 Requirements Only
                      </span>
                    </div>

                    {/* 1. SIMATS Registration Number Input */}
                    <div>
                      <label className="text-xs font-semibold text-gray-200 block mb-1.5">
                        SIMATS Student Registration / ID Number <span className="text-red-400 font-bold">* (Mandatory)</span>
                      </label>
                      <div className="relative">
                        <GraduationCap className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={internalRegNo}
                          onChange={(e) => setInternalRegNo(e.target.value)}
                          placeholder="e.g. 192001001 or 152301045"
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/[0.04] border border-orange-500/40 text-white text-sm focus:outline-none focus:border-orange-400 font-mono transition"
                          required
                        />
                      </div>
                      <span className="text-[11px] text-gray-400 mt-1 block">
                        Enter your official SIMATS University Student Registration Number.
                      </span>
                    </div>

                    {/* 2. SIMATS College ID Card Upload */}
                    <div>
                      <label className="text-xs font-semibold text-gray-200 block mb-1.5">
                        Attach SIMATS College ID Card Photo <span className="text-red-400 font-bold">* (Mandatory)</span>
                      </label>
                      <div className={`p-5 rounded-2xl border border-dashed text-center transition ${
                        collegeIdCardName
                          ? 'border-amber-500/60 bg-amber-950/20'
                          : 'border-orange-400/30 bg-white/[0.02] hover:border-orange-400/60'
                      }`}>
                        {collegeIdCardName ? (
                          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-gray-200">
                            <div className="flex items-center gap-2">
                              <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse" />
                              <span className="font-bold text-amber-400">ID Card Attached:</span>
                              <span className="font-medium text-white break-all">{collegeIdCardName}</span>
                              {isCompressingIdCard && (
                                <span className="text-orange-400 font-mono text-[10px] animate-pulse">(Optimizing...)</span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={removeIdCardFile}
                              className="px-3 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-semibold transition cursor-pointer"
                            >
                              Remove / Replace
                            </button>
                          </div>
                        ) : (
                          <label className="cursor-pointer flex flex-col items-center gap-2 py-3">
                            <div className="w-10 h-10 rounded-full bg-orange-500/10 border border-orange-400/30 flex items-center justify-center text-orange-300 shadow-[0_0_12px_rgba(249,115,22,0.2)]">
                              <Upload className="w-5 h-5" />
                            </div>
                            <div className="text-xs font-bold text-white">
                              Click to upload your SIMATS College ID Card photo / scan
                            </div>
                            <span className="text-[11px] text-gray-400">
                              PNG, JPG, WebP up to 5MB (Instant auto-compression)
                            </span>
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              onChange={handleIdCardUpload}
                              className="hidden"
                              required
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== STEP 4 (EXTERNAL): UPI FEE PAYMENT ==================== */}
              {currentStep === 4 && collegeType === 'external' && (
                <div className="space-y-6 animate-in fade-in duration-200">
                  <div className="border-b border-white/5 pb-3">
                    <h3 className="font-display font-bold text-lg text-white flex items-center gap-2">
                      <CreditCard className="w-5 h-5 text-amber-400" />
                      <span>Step 4: Registration Fee Payment (UPI)</span>
                    </h3>
                    <p className="text-xs text-gray-400 mt-1">
                      Pay using any UPI App (Google Pay, PhonePe, Paytm, BHIM) and enter the 12-digit UTR / Ref Number.
                    </p>
                  </div>

                  {/* Total Fee Highlight Card */}
                  <div className="p-6 rounded-3xl bg-gradient-to-br from-red-950/40 via-orange-950/20 to-black border border-orange-500/30 text-center">
                    <div className="text-xs uppercase tracking-wider text-orange-400 font-bold mb-1">
                      Total Payable Registration Fee
                    </div>
                    <div className="font-display font-black text-4xl sm:text-5xl text-white mb-2 drop-shadow-[0_0_20px_rgba(249,115,22,0.4)]">
                      ₹{totalFee}
                    </div>
                    <div className="text-xs text-gray-300">
                      {totalDelegates} Delegate(s) for Team <strong className="text-white">{teamName}</strong>
                    </div>

                    {/* 1-Tap UPI Launch Button */}
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2 pt-3 border-t border-white/10">
                      <a
                        href={upiPayUrl}
                        className="px-5 py-2.5 rounded-xl text-xs font-bold bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 text-black flex items-center gap-2 shadow-[0_0_15px_rgba(245,158,11,0.3)] transition cursor-pointer"
                      >
                        <span>⚡ 1-Tap Pay ₹{totalFee} via UPI App</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>

                  {/* UPI ID & Copy Box */}
                  <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4">
                    <div className="space-y-1 text-center sm:text-left">
                      <div className="text-xs text-gray-400">Official Event UPI ID:</div>
                      <div className="font-mono font-bold text-base text-orange-400 select-all break-all">
                        9014978716@indus
                      </div>
                      <div className="text-[11px] text-gray-500">Department of Medical Biotechnology / Synora</div>
                    </div>

                    <button
                      type="button"
                      onClick={copyUpiId}
                      className="px-4 py-2.5 rounded-xl font-bold text-xs bg-orange-500/10 hover:bg-orange-500/20 text-orange-300 border border-orange-500/30 transition flex items-center gap-1.5 cursor-pointer"
                    >
                      {copiedUpi ? (
                        <>
                          <Check className="w-4 h-4 text-amber-400" />
                          <span className="text-amber-400 font-bold">Copied UPI!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-4 h-4" />
                          <span>Copy UPI ID</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Transaction ID Input */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      UPI Transaction / Ref / UTR Number <span className="text-red-400 font-bold">*</span>
                    </label>
                    <input
                      type="text"
                      value={txnId}
                      onChange={(e) => {
                        setTxnId(e.target.value);
                        if (utrCheck.status !== 'idle') setUtrCheck({ status: 'idle' });
                      }}
                      onBlur={(e) => void verifyUtrLive(e.target.value)}
                      placeholder="Enter UPI Transaction / UTR / Reference ID"
                      className={`w-full px-4 py-3 rounded-xl bg-white/[0.04] border text-white text-sm focus:outline-none font-mono transition ${
                        utrCheck.status === 'duplicate'
                          ? 'border-rose-500 focus:border-rose-400'
                          : utrCheck.status === 'ok'
                            ? 'border-emerald-500 focus:border-emerald-400'
                            : 'border-white/10 focus:border-amber-400'
                      }`}
                      required
                    />
                    {utrCheck.status === 'checking' && (
                      <p className="text-[11px] text-cyan-300 mt-1">Checking UTR uniqueness...</p>
                    )}
                    {utrCheck.status === 'ok' && (
                      <p className="text-[11px] text-emerald-300 mt-1">{utrCheck.message}</p>
                    )}
                    {utrCheck.status === 'duplicate' && (
                      <p className="text-[11px] text-rose-300 font-semibold mt-1">{utrCheck.message}</p>
                    )}
                  </div>

                  {/* Screenshot Upload with Local Canvas Compression */}
                  <div>
                    <label className="text-xs font-semibold text-gray-300 block mb-1.5">
                      Upload Payment Receipt Screenshot <span className="text-red-400 font-bold">* (Mandatory for Safety & Verification)</span>
                    </label>
                    <div className={`p-5 rounded-2xl border border-dashed text-center transition ${
                      paymentScreenshotName
                        ? 'border-amber-500/60 bg-amber-950/20'
                        : 'border-white/20 bg-white/[0.02] hover:border-orange-400/60'
                    }`}>
                      {paymentScreenshotName ? (
                        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-gray-200">
                          <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse" />
                            <span className="font-bold text-amber-400">Receipt Attached:</span>
                            <span className="font-medium text-white break-all">{paymentScreenshotName}</span>
                            {isCompressingImage && (
                              <span className="text-orange-400 font-mono text-[10px] animate-pulse">(Optimizing...)</span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={removeUploadedFile}
                            className="px-3 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-semibold transition cursor-pointer"
                          >
                            Remove / Replace
                          </button>
                        </div>
                      ) : (
                        <label className="cursor-pointer flex flex-col items-center gap-2 py-2">
                          <div className="w-10 h-10 rounded-full bg-orange-500/10 border border-orange-400/30 flex items-center justify-center text-orange-300 shadow-[0_0_15px_rgba(249,115,22,0.2)]">
                            <Upload className="w-5 h-5" />
                          </div>
                          <div className="text-xs font-bold text-white">
                            Click to upload your UPI payment receipt screenshot
                          </div>
                          <span className="text-[11px] text-gray-400">
                            PNG, JPG, WebP up to 5MB (Auto-compressed for instant upload)
                          </span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={handleFileUpload}
                            className="hidden"
                            required={collegeType === 'external'}
                          />
                        </label>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== STEP 5: REVIEW SUMMARY & CONFIRM ==================== */}
              {currentStep === 5 && (
                <div className="space-y-6 animate-in fade-in duration-200">
                  <div className="border-b border-white/5 pb-3">
                    <h3 className="font-display font-bold text-lg text-white flex items-center gap-2">
                      <FileCheck className="w-5 h-5 text-amber-400" />
                      <span>Step 5: Review Registration & Confirm</span>
                    </h3>
                    <p className="text-xs text-gray-400 mt-1">
                      Verify all delegate names, mobile numbers, and emails before generating your official encrypted workshop pass.
                    </p>
                  </div>

                  {/* Summary Box */}
                  <div className="p-4 sm:p-5 rounded-2xl bg-white/[0.02] border border-white/10 space-y-3 text-xs">
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1 border-b border-white/5">
                      <span className="text-gray-400 shrink-0">Workshop Title:</span>
                      <span className="font-bold text-white sm:text-right break-words">CRISPR Gene Editing Technologies</span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1 border-b border-white/5">
                      <span className="text-gray-400 shrink-0">Team / Delegate Name:</span>
                      <span className="font-bold text-orange-300 sm:text-right break-words">{teamName}</span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1 border-b border-white/5">
                      <span className="text-gray-400 shrink-0">Sponsor:</span>
                      <span className="font-bold text-amber-300 sm:text-right">IET (Institute of Engineering and Technology)</span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1 border-b border-white/5">
                      <span className="text-gray-400 shrink-0">Delegate Category:</span>
                      <span className="font-bold text-orange-300 sm:text-right">
                        {collegeType === 'internal'
                          ? 'SIMATS Student Delegate (100% Fee Exemption · ₹0)'
                          : participantCategory === 'faculty'
                          ? 'Faculty / Researcher Delegate (₹500/person)'
                          : 'Student Delegate (₹200/person)'}
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1 border-b border-white/5">
                      <span className="text-gray-400 shrink-0">Institution:</span>
                      <span className="font-bold text-white sm:text-right break-words">{collegeName} ({collegeType === 'internal' ? 'SIMATS Internal' : 'External'})</span>
                    </div>

                    {collegeType === 'internal' && (
                      <div className="py-2 border-b border-white/5 bg-orange-950/30 px-3 rounded-lg flex flex-col sm:flex-row justify-between gap-1">
                        <span className="text-orange-300 font-bold">🏛️ SIMATS Student Reg No:</span>
                        <span className="font-mono font-bold text-white break-all">{internalRegNo || 'N/A'} (ID Card: {collegeIdCardName ? 'Attached' : 'Pending'})</span>
                      </div>
                    )}

                    {/* Team Leader Line */}
                    <div className="py-2 border-b border-white/5 bg-orange-950/20 px-3 rounded-lg">
                      <div className="font-bold text-orange-300 mb-0.5">👤 Team Leader:</div>
                      <div className="text-gray-200 break-anywhere">{leaderName} · 📞 {leaderPhone} · ✉️ {leaderEmail}</div>
                      <div className="text-[11px] text-gray-400">{leaderDesignation}</div>
                    </div>

                    {/* Co-Delegates Summary */}
                    {hasMember1 && (
                      <div className="py-1.5 border-b border-white/5 px-3">
                        <div className="font-bold text-red-300 mb-0.5">👤 Member 2:</div>
                        <div className="text-gray-200 break-anywhere">{member1Name} · 📞 {member1Phone} · ✉️ {member1Email}</div>
                        <div className="text-[11px] text-gray-400">{member1Year}</div>
                      </div>
                    )}
                    {hasMember2 && (
                      <div className="py-1.5 border-b border-white/5 px-3">
                        <div className="font-bold text-orange-300 mb-0.5">👤 Member 3:</div>
                        <div className="text-gray-200 break-anywhere">{member2Name} · 📞 {member2Phone} · ✉️ {member2Email}</div>
                        <div className="text-[11px] text-gray-400">{member2Year}</div>
                      </div>
                    )}
                    {hasMember3 && (
                      <div className="py-1.5 border-b border-white/5 px-3">
                        <div className="font-bold text-pink-300 mb-0.5">👤 Member 4:</div>
                        <div className="text-gray-200 break-anywhere">{member3Name} · 📞 {member3Phone} · ✉️ {member3Email}</div>
                        <div className="text-[11px] text-gray-400">{member3Year}</div>
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1 border-b border-white/5">
                      <span className="text-gray-400 shrink-0">Venue & Date:</span>
                      <span className="font-bold text-red-300 sm:text-right">RB Seminar Hall · November 20, 2026 (09:00 AM)</span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1 border-b border-white/5">
                      <span className="text-gray-400 shrink-0">Total Delegates / Amount:</span>
                      <span className="font-bold text-amber-400 sm:text-right">
                        {collegeType === 'internal' ? `${totalDelegates} Delegate(s) · Free Entry (₹0)` : `${totalDelegates} Delegate(s) · ₹${totalFee}`}
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 py-1">
                      <span className="text-gray-400 shrink-0">{collegeType === 'internal' ? 'Verification Status:' : 'UPI Ref / UTR ID:'}</span>
                      <span className="font-mono font-bold text-orange-400 sm:text-right break-all">
                        {collegeType === 'internal' ? `SIMATS-VERIFIED (${internalRegNo})` : txnId}
                      </span>
                    </div>
                  </div>

                  {/* Terms Checkbox */}
                  <div className="p-4 rounded-xl bg-red-950/20 border border-red-500/20">
                    <label className="flex items-start gap-2.5 cursor-pointer text-xs text-gray-300">
                      <input
                        type="checkbox"
                        checked={termsAccepted}
                        onChange={(e) => setTermsAccepted(e.target.checked)}
                        className="w-4 h-4 mt-0.5 rounded text-red-600 focus:ring-red-500 bg-white/10 border-white/20"
                        required
                      />
                      <span>
                        I agree to the{' '}
                        <button
                          type="button"
                          onClick={onOpenTerms}
                          className="text-orange-400 underline hover:text-orange-300 font-semibold"
                        >
                          Workshop Terms & Conditions
                        </button>
                        , non-refundable registration policy, and confirm bringing official institutional ID for venue entry.
                      </span>
                    </label>
                  </div>
                </div>
              )}

              {/* Error Alert Box */}
              {(stepError || submitError) && (
                <div className="p-4 rounded-xl bg-red-950/30 border border-red-500/40 text-red-200 text-xs flex items-center gap-2.5">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>{stepError || submitError}</span>
                </div>
              )}

              {/* Navigation Actions */}
              <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 pt-4 border-t border-white/10">
                {currentStep > 1 ? (
                  <button
                    type="button"
                    onClick={prevStep}
                    className="w-full sm:w-auto justify-center min-h-[44px] px-5 py-2.5 rounded-full text-xs font-semibold bg-white/5 hover:bg-white/10 text-gray-300 border border-white/10 transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Previous</span>
                  </button>
                ) : <div className="hidden sm:block" />}

                {currentStep < 5 ? (
                  <button
                    type="button"
                    onClick={nextStep}
                    className="w-full sm:w-auto justify-center min-h-[44px] px-6 py-2.5 rounded-full font-bold text-xs bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-500 hover:to-orange-500 text-white shadow-[0_0_15px_rgba(249,115,22,0.3)] transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Next Step</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={isSubmitting || !termsAccepted}
                    className="w-full sm:w-auto justify-center min-h-[46px] px-6 sm:px-8 py-3 rounded-full font-bold text-sm bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black shadow-[0_0_20px_rgba(245,158,11,0.4)] disabled:opacity-50 transition flex items-center gap-2 cursor-pointer"
                  >
                    {isSubmitting ? (
                      <>
                        <span className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
                        <span>Generating Secure Pass...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Confirm & Generate Digital Pass</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </form>
          </div>
        )}
      </div>
    </section>
  );
};
