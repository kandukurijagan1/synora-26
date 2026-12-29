import React, { useState, useEffect, Suspense, lazy } from 'react';
import { CanvasBackground } from './components/home/CanvasBackground';
import { CustomCursor } from './components/home/CustomCursor';
import { Navbar } from './components/layout/Navbar';
import { Hero } from './components/home/Hero';
import { Stats } from './components/home/Stats';
import { About } from './components/home/About';
import { Timeline } from './components/home/Timeline';
import { Prizes } from './components/home/Prizes';
import { FAQ } from './components/home/FAQ';
import { RegistrationSection } from './components/home/RegistrationSection';
import { FacultyCoordinators } from './components/home/FacultyCoordinators';
import { FacultyOrganizers } from './components/home/FacultyOrganizers';
import { ContactSection } from './components/home/ContactSection';
import { TermsModal } from './components/home/TermsModal';
import { Footer } from './components/layout/Footer';
import { LiveAnnouncementBanner } from './components/home/LiveAnnouncementBanner';
import { LivePingOverlay } from './components/common/LivePingOverlay';
import {
  ContactAdminModal,
  ContactAdminPrefill,
  OPEN_CONTACT_ADMIN_EVENT,
} from './components/common/ContactAdminModal';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { Ticket, Loader2 } from 'lucide-react';
import { soundFX } from './utils/audio';
import {
  fetchEventConfig,
  heartbeatActiveSession,
  notifyAdminEventOnce,
  sendAdminExitBeacon,
  setCachedAuthBearerToken,
  signOutSupabaseAuth,
} from './services/platformService';
import { getOrganizerSessionSync, terminateSession } from './utils/security';
import { supabase, isSupabaseConfigured } from './services/supabaseClient';
import { LiveStageMeta, UserPing } from './types';
import { LIVE_STAGE_EVENT, LiveStageUpdate, detectDeviceType } from './utils/liveStage';
import { registerNativeAuthListener } from './utils/nativeApp';
import { recordLoginMetric } from './utils/loginBurstManager';
import { trafficController } from './utils/trafficController';
import { UpdateBanner } from './components/common/UpdateBanner';
import { PullToRefresh } from './components/common/PullToRefresh';
import { AppSplash } from './components/common/AppSplash';
import { NetworkStatusBar } from './components/common/NetworkStatusBar';
import { WebUpdateToast } from './components/common/WebUpdateToast';
import { AppHeader } from './components/layout/AppHeader';
import { AppBottomNav } from './components/layout/AppBottomNav';
import { getAppMode } from './utils/appContext';

// Route-level code splitting keeps the landing page fast for 500+ concurrent visitors
const DigitalPassView = lazy(() =>
  import('./components/pass/DigitalPassView').then((m) => ({ default: m.DigitalPassView }))
);
const OrganizerPortal = lazy(() =>
  import('./components/organizer/OrganizerPortal').then((m) => ({ default: m.OrganizerPortal }))
);
const TeamPortalView = lazy(() =>
  import('./components/team/TeamPortalView').then((m) => ({ default: m.TeamPortalView }))
);
const PreEventOnboardingView = lazy(() =>
  import('./components/team/PreEventOnboardingView').then((m) => ({
    default: m.PreEventOnboardingView,
  }))
);
const StageLeaderboardView = lazy(() =>
  import('./components/stage/StageLeaderboardView').then((m) => ({
    default: m.StageLeaderboardView,
  }))
);

type ActiveView = 'home' | 'pass' | 'organizer' | 'team' | 'onboard' | 'stage';

const ViewFallback: React.FC = () => (
  <div className="min-h-screen flex items-center justify-center bg-slate-950/90 text-cyan-300">
    <div className="flex items-center gap-3 text-sm font-semibold">
      <Loader2 className="w-5 h-5 animate-spin" />
      <span>Loading portal module...</span>
    </div>
  </div>
);

export const App: React.FC = () => {
  const [activeView, setActiveView] = useState<ActiveView>('home');
  const [isTermsOpen, setIsTermsOpen] = useState(false);
  const [selectedPassId, setSelectedPassId] = useState<string>('');
  const [selectedPassEmail, setSelectedPassEmail] = useState<string>('');
  const [teamPortalEnabled, setTeamPortalEnabled] = useState<boolean>(false);
  const [registrationStep, setRegistrationStep] = useState<number | null>(null);
  const [activePings, setActivePings] = useState<UserPing[]>([]);
  const [contactOpen, setContactOpen] = useState(false);
  const [contactPrefill, setContactPrefill] = useState<ContactAdminPrefill | undefined>(undefined);
  const [appMode] = useState(() => getAppMode());
  const isAppMode = appMode !== 'web';
  const appModeLabel = appMode === 'twa' ? 'App' : appMode === 'capacitor' ? 'APK' : 'App';
  const [moreOpen, setMoreOpen] = useState(false);
  const [idleLogoutNotice, setIdleLogoutNotice] = useState<string | null>(null);
  const [idleWarning, setIdleWarning] = useState<{ minutesLeft: number; policyMinutes: number } | null>(null);
  const stageSectionRef = React.useRef<string | null>(null);
  const stageMetaRef = React.useRef<LiveStageMeta>({ device: detectDeviceType() });
  const stageBeatTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const signedInEmailRef = React.useRef<string>('');
  const activeViewRef = React.useRef<ActiveView>('home');
  const regStepRef = React.useRef<number | null>(null);

  useEffect(() => {
    activeViewRef.current = activeView;
    regStepRef.current = registrationStep;
  }, [activeView, registrationStep]);

  // Live session telemetry for user login & tab exit (de-duplicated, non-blocking, zero email spam)
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    let active = true;
    const reportLogin = (session: any) => {
      if (!active) return;
      setCachedAuthBearerToken(session?.access_token || '');
      const email = String(session?.user?.email || '').trim().toLowerCase();
      signedInEmailRef.current = email;
      if (!email) return;
      // Do not amplify 500-user Team Portal login bursts with non-essential admin notifications
      if (activeViewRef.current === 'team' || trafficController.shouldPauseBackground()) return;
      const fullName = String(session?.user?.user_metadata?.full_name || '').trim();
      notifyAdminEventOnce(`login:${email}:${activeViewRef.current}`, {
        eventType: 'user_logged_in',
        title: `User Logged In (${activeViewRef.current.toUpperCase()})`,
        summary: `${fullName ? `${fullName} ` : ''}(${email}) signed in on ${activeViewRef.current}${regStepRef.current ? ` · Step ${regStepRef.current}` : ''}.`,
        replyTo: email,
      });
    };

    void supabase.auth.getSession().then(({ data }) => reportLogin(data?.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN') {
        try {
          localStorage.setItem('synora_last_activity_at', String(Date.now()));
        } catch {}
        setIdleLogoutNotice(null);
        setIdleWarning(null);
        reportLogin(session);
      } else if (event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') {
        if (event === 'TOKEN_REFRESHED') setCachedAuthBearerToken(session?.access_token || '');
        else reportLogin(session);
      } else if (event === 'SIGNED_OUT') {
        signedInEmailRef.current = '';
        setCachedAuthBearerToken('');
      }
    });

    const onPageHide = () => {
      const email = signedInEmailRef.current;
      const step = regStepRef.current;
      if (!email && step === null) return;
      // Avoid noisy "User Left" alerts during transient tab switches (e.g. mobile UPI app switch)
      if (step === 4 && document.visibilityState === 'hidden') return;
      const isPayment = step === 4;
      sendAdminExitBeacon({
        title: isPayment
          ? '⚠️ User Left On Payment Step'
          : step !== null
            ? `User Left Registration (Step ${step})`
            : `User Left Site (${activeViewRef.current})`,
        summary: `Last view: ${activeViewRef.current}${step !== null ? ` · Reg Step ${step}/5` : ''}${stageSectionRef.current ? ` · Section: ${stageSectionRef.current}` : ''}${isPayment ? '\nNote: User exited while on the payment / upload step.' : ''}`,
        replyTo: email || undefined,
      });
    };
    window.addEventListener('pagehide', onPageHide);
    const unregisterNativeAuth = registerNativeAuthListener(supabase, (nextView) => {
      setActiveView(nextView);
    });

    return () => {
      active = false;
      sub?.subscription?.unsubscribe();
      window.removeEventListener('pagehide', onPageHide);
      unregisterNativeAuth();
    };
  }, []);

  // Role-aware cross-tab, sleep-safe inactivity policy (zero extra DB calls, zero fake heartbeats):
  //   - Organizer Desk / staff sessions: 10 minutes idle (warning at 8 min)
  //   - Team Portal / participant sessions: 60 minutes idle (warning at 55 min)
  useEffect(() => {
    const ORGANIZER_IDLE_MS = 10 * 60 * 1000;
    const ORGANIZER_WARN_MS = 2 * 60 * 1000;
    const PARTICIPANT_IDLE_MS = 60 * 60 * 1000;
    const PARTICIPANT_WARN_MS = 5 * 60 * 1000;
    const IDLE_STORAGE_KEY = 'synora_last_activity_at';
    const WRITE_THROTTLE_MS = 15_000;
    let lastWriteAt = 0;
    let loggingOut = false;

    const getIdlePolicy = (): { timeoutMs: number; warnBeforeMs: number; minutes: number } => {
      const isOrganizer = Boolean(getOrganizerSessionSync()) || activeViewRef.current === 'organizer';
      return isOrganizer
        ? { timeoutMs: ORGANIZER_IDLE_MS, warnBeforeMs: ORGANIZER_WARN_MS, minutes: 10 }
        : { timeoutMs: PARTICIPANT_IDLE_MS, warnBeforeMs: PARTICIPANT_WARN_MS, minutes: 60 };
    };

    const readLastActivity = (): number => {
      try {
        const raw = localStorage.getItem(IDLE_STORAGE_KEY);
        const parsed = raw ? Number(raw) : 0;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
      } catch {
        return 0;
      }
    };

    const writeActivity = (force = false) => {
      const now = Date.now();
      if (!force && now - lastWriteAt < WRITE_THROTTLE_MS) return;
      lastWriteAt = now;
      try {
        localStorage.setItem(IDLE_STORAGE_KEY, String(now));
      } catch {}
      setIdleWarning(null);
    };

    const hasSignedInSessionSync = (): boolean => {
      if (getOrganizerSessionSync()) return true;
      if (signedInEmailRef.current) return true;
      return false;
    };

    const forceIdleLogout = async (policyMinutes = getIdlePolicy().minutes) => {
      if (loggingOut) return;
      loggingOut = true;
      const msg = `You were automatically logged out after ${policyMinutes} minutes of inactivity for security. Please sign in again.`;
      try {
        localStorage.removeItem(IDLE_STORAGE_KEY);
      } catch {}
      signedInEmailRef.current = '';
      setIdleWarning(null);
      recordLoginMetric('idle_logout');
      try {
        terminateSession(`Inactivity timeout (${policyMinutes} minutes)`);
      } catch {}
      try {
        await signOutSupabaseAuth('local');
      } catch {}
      window.dispatchEvent(new CustomEvent('synora-idle-logout', { detail: { message: msg, policyMinutes } }));
      setIdleLogoutNotice(msg);
      loggingOut = false;
    };

    const hasSignedInSession = async (): Promise<boolean> => {
      if (hasSignedInSessionSync()) return true;
      if (isSupabaseConfigured && supabase) {
        try {
          const { data } = await supabase.auth.getSession();
          if (data?.session?.user?.email) {
            signedInEmailRef.current = data.session.user.email.trim().toLowerCase();
            return true;
          }
        } catch {}
      }
      return false;
    };

    const checkIdleExpiry = async (): Promise<boolean> => {
      if (loggingOut) return true;
      const active = await hasSignedInSession();
      if (!active) {
        setIdleWarning(null);
        return false;
      }

      const lastAt = readLastActivity();
      if (!lastAt) {
        writeActivity(true);
        return false;
      }
      const policy = getIdlePolicy();
      const elapsed = Date.now() - lastAt;
      if (elapsed >= policy.timeoutMs) {
        await forceIdleLogout(policy.minutes);
        return true;
      }
      const remainingMs = policy.timeoutMs - elapsed;
      if (remainingMs <= policy.warnBeforeMs) {
        setIdleWarning({
          minutesLeft: Math.max(1, Math.ceil(remainingMs / 60_000)),
          policyMinutes: policy.minutes,
        });
      } else {
        setIdleWarning(null);
      }
      return false;
    };

    const onActivity = () => {
      if (loggingOut || !hasSignedInSessionSync()) return;
      const policy = getIdlePolicy();
      const lastAt = readLastActivity();
      if (lastAt && Date.now() - lastAt >= policy.timeoutMs) {
        void forceIdleLogout(policy.minutes);
        return;
      }
      writeActivity(false);
    };
    const onStayActive = () => {
      writeActivity(true);
      setIdleLogoutNotice(null);
    };
    const onManualIdleLogout = () => {
      void forceIdleLogout(getIdlePolicy().minutes);
    };
    const onWakeCheck = () => {
      if (!document.hidden) void checkIdleExpiry();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === IDLE_STORAGE_KEY && !e.newValue && hasSignedInSessionSync()) {
        void forceIdleLogout(getIdlePolicy().minutes);
      }
      if (e.key === IDLE_STORAGE_KEY && e.newValue) {
        setIdleWarning(null);
      }
    };

    // Check immediately on mount (catches tabs left open overnight / after sleep)
    void checkIdleExpiry();

    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'];
    events.forEach((evt) => window.addEventListener(evt, onActivity, { passive: true }));
    document.addEventListener('visibilitychange', onWakeCheck);
    window.addEventListener('focus', onWakeCheck);
    window.addEventListener('storage', onStorage);
    window.addEventListener('synora-stay-signed-in', onStayActive);
    window.addEventListener('synora-force-logout', onManualIdleLogout);
    const interval = window.setInterval(() => {
      void checkIdleExpiry();
    }, 30_000);

    return () => {
      window.clearInterval(interval);
      events.forEach((evt) => window.removeEventListener(evt, onActivity));
      document.removeEventListener('visibilitychange', onWakeCheck);
      window.removeEventListener('focus', onWakeCheck);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('synora-stay-signed-in', onStayActive);
      window.removeEventListener('synora-force-logout', onManualIdleLogout);
    };
  }, []);

  // Zero-WebSocket presence heartbeat + live stage telemetry + piggybacked pings (55-65s jittered, 20s cooldown)
  useEffect(() => {
    const viewForPresence = regStepRef.current !== null && activeView === 'home' ? 'register' : activeView;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    let lastBeatAt = 0;

    const sendBeat = (force = false) => {
      if (document.hidden) return;
      const now = Date.now();
      if (!force && now - lastBeatAt < 20_000) return;
      lastBeatAt = now;
      const liveStep = activeView === 'home' ? regStepRef.current : null;
      const liveView = liveStep !== null && activeView === 'home' ? 'register' : viewForPresence;
      void heartbeatActiveSession(
        liveView,
        liveStep,
        stageSectionRef.current,
        stageMetaRef.current
      ).then((pings) => {
        if (active) setActivePings(pings);
      });
    };

    const onStageUpdate = (e: Event) => {
      const detail = (e as CustomEvent<LiveStageUpdate>).detail;
      if (!detail) return;
      const nextSection = detail.section !== undefined ? detail.section : stageSectionRef.current;
      const nextMeta = detail.meta ? { ...stageMetaRef.current, ...detail.meta } : stageMetaRef.current;
      const changedSection = nextSection !== stageSectionRef.current;
      const changedMeta = JSON.stringify(nextMeta) !== JSON.stringify(stageMetaRef.current);
      stageSectionRef.current = nextSection ?? null;
      stageMetaRef.current = nextMeta;
      if (changedSection || changedMeta) {
        if (stageBeatTimerRef.current) clearTimeout(stageBeatTimerRef.current);
        stageBeatTimerRef.current = setTimeout(() => sendBeat(false), 3000);
      }
    };

    window.addEventListener(LIVE_STAGE_EVENT, onStageUpdate);

    // Lightweight scroll-section observer on Home page (only reports non-registration sections if user isn't inside the form)
    let observer: IntersectionObserver | undefined;
    if (activeView === 'home' && typeof IntersectionObserver !== 'undefined') {
      const sectionIds = ['about', 'timeline', 'prizes', 'faq', 'coordinators', 'contact'];
      observer = new IntersectionObserver(
        (entries) => {
          if (regStepRef.current !== null) return;
          const visible = entries
            .filter((en) => en.isIntersecting)
            .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
          if (visible?.target?.id && visible.target.id !== stageSectionRef.current) {
            stageSectionRef.current = visible.target.id;
            if (stageBeatTimerRef.current) clearTimeout(stageBeatTimerRef.current);
            stageBeatTimerRef.current = setTimeout(() => sendBeat(false), 4000);
          }
        },
        { threshold: [0.35, 0.6] }
      );
      sectionIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el) observer?.observe(el);
      });
    } else if (activeView === 'stage') {
      stageSectionRef.current = 'stage-leaderboard';
    } else if (activeView === 'organizer') {
      stageSectionRef.current = null;
    }

    timer = setTimeout(() => sendBeat(true), 800);
    const jitterMs = 55000 + Math.floor(Math.random() * 10000);
    interval = setInterval(() => sendBeat(false), jitterMs);

    const onVis = () => {
      if (!document.hidden) sendBeat(false);
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (stageBeatTimerRef.current) clearTimeout(stageBeatTimerRef.current);
      if (interval) clearInterval(interval);
      observer?.disconnect();
      window.removeEventListener(LIVE_STAGE_EVENT, onStageUpdate);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [activeView]);

  useEffect(() => {
    let active = true;
    const syncPortalFlag = (force = false) => {
      void fetchEventConfig(force).then((cfg) => {
        if (active) setTeamPortalEnabled(Boolean(cfg.teamPortalEnabled));
      });
    };
    syncPortalFlag(false);

    const onConfigUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ teamPortalEnabled?: boolean }>).detail;
      if (detail && typeof detail.teamPortalEnabled === 'boolean') {
        setTeamPortalEnabled(detail.teamPortalEnabled);
      } else {
        syncPortalFlag(true);
      }
    };
    const onVisibility = () => {
      if (!document.hidden) syncPortalFlag(false);
    };

    window.addEventListener('synora-event-config-updated', onConfigUpdated);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.removeEventListener('synora-event-config-updated', onConfigUpdated);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const onOpenContact = (e: Event) => {
      const detail = (e as CustomEvent<ContactAdminPrefill>).detail || {};
      setContactPrefill(detail);
      setContactOpen(true);
    };
    window.addEventListener(OPEN_CONTACT_ADMIN_EVENT, onOpenContact);
    return () => window.removeEventListener(OPEN_CONTACT_ADMIN_EVENT, onOpenContact);
  }, []);

  useEffect(() => {
    const handleUrlRoute = () => {
      const path = window.location.pathname.toLowerCase();
      const hash = window.location.hash.toLowerCase();
      const search = window.location.search.toLowerCase();

      // Handle return from Supabase Google OAuth (PKCE ?code= or legacy implicit #access_token=)
      try {
        const oauthReturn = sessionStorage.getItem('synora_oauth_return_view');
        if (oauthReturn && (hash.includes('access_token=') || search.includes('code='))) {
          sessionStorage.removeItem('synora_oauth_return_view');
          if (oauthReturn === 'onboard') {
            setActiveView('onboard');
            return;
          }
          if (oauthReturn === 'team') {
            setActiveView('team');
            return;
          }
          if (oauthReturn === 'organizer') {
            setActiveView('organizer');
            return;
          }
          if (oauthReturn === 'register') {
            setActiveView('home');
            setTimeout(() => {
              document.getElementById('register')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 250);
            return;
          }
          if (oauthReturn === 'pass') {
            setActiveView('pass');
            return;
          }
        }
      } catch {}

      if (path.includes('stage') || hash.startsWith('#stage') || search.includes('stage=')) {
        setActiveView('stage');
      } else if (path.includes('organizer') || hash.startsWith('#organizer') || search.includes('organizer') || search.includes('admin')) {
        setActiveView('organizer');
      } else if (path.includes('onboard') || hash.startsWith('#onboard') || search.includes('onboard=')) {
        setActiveView('onboard');
      } else if (path.includes('team') || hash.startsWith('#team') || search.includes('team=')) {
        setActiveView('team');
      } else if (search.includes('register=')) {
        setActiveView('home');
        setTimeout(() => {
          document.getElementById('register')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 250);
      } else if (path.includes('pass') || hash.startsWith('#pass') || search.includes('id=') || search.includes('pass=')) {
        setActiveView('pass');
      } else {
        setActiveView('home');
      }
    };

    handleUrlRoute();
    window.addEventListener('hashchange', handleUrlRoute);
    window.addEventListener('popstate', handleUrlRoute);

    return () => {
      window.removeEventListener('hashchange', handleUrlRoute);
      window.removeEventListener('popstate', handleUrlRoute);
    };
  }, []);

  const navigateToView = (view: ActiveView) => {
    soundFX.playClick();
    setActiveView(view);
    if (view === 'home') {
      window.history.pushState({}, '', window.location.pathname);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      window.history.pushState({}, '', `#${view}`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const scrollToSection = (sectionId: string) => {
    soundFX.playClick();
    if (activeView !== 'home') {
      setActiveView('home');
      setTimeout(() => {
        const el = document.getElementById(sectionId);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } else {
      const el = document.getElementById(sectionId);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const hideChrome = activeView === 'organizer' || activeView === 'stage';

  // Close app-mode More sheet gracefully on Android back button / popstate
  useEffect(() => {
    if (!isAppMode) return;
    const onPop = () => {
      if (moreOpen) setMoreOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isAppMode, moreOpen]);

  return (
    <div
      className={`relative min-h-[100svh] overflow-x-clip bg-transparent text-white selection:bg-orange-500 selection:text-black ${
        isAppMode ? 'app-shell-mode pb-[calc(4.25rem+env(safe-area-inset-bottom))]' : ''
      }`}
    >
      <AppSplash enabled={isAppMode} />
      <NetworkStatusBar appMode={isAppMode} onOpenPass={() => navigateToView('pass')} />
      {activeView !== 'stage' && <CanvasBackground />}
      {activeView !== 'stage' && <CustomCursor />}

      {isAppMode ? (
        <AppHeader
          activeView={activeView}
          onNavigateHome={() => {
            setMoreOpen(false);
            navigateToView('home');
          }}
          appModeLabel={appModeLabel}
        />
      ) : (
        !hideChrome && (
          <Navbar
            onOpenPass={() => navigateToView('pass')}
            onOpenTeam={teamPortalEnabled ? () => navigateToView('team') : undefined}
            onOpenOrganizer={() => navigateToView('organizer')}
            activeView={activeView === 'onboard' ? 'home' : activeView}
            onNavigateHome={() => navigateToView('home')}
          />
        )
      )}

      <main className={isAppMode ? 'pt-[calc(3.5rem+env(safe-area-inset-top))]' : ''}>
        {idleWarning && !idleLogoutNotice && (
          <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-xl rounded-xl bg-cyan-950/95 border border-cyan-400/50 px-4 py-3 text-xs sm:text-sm text-cyan-100 shadow-2xl flex flex-wrap items-center justify-between gap-3">
            <span>
              Your session will log out in <strong>{idleWarning.minutesLeft} min</strong> due to inactivity ({idleWarning.policyMinutes}-minute policy).
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event('synora-stay-signed-in'))}
                className="px-3 py-1 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold cursor-pointer"
              >
                Stay Signed In
              </button>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event('synora-force-logout'))}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Logout
              </button>
            </div>
          </div>
        )}
        {idleLogoutNotice && (
          <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-xl rounded-xl bg-amber-950/95 border border-amber-500/50 px-4 py-3 text-xs sm:text-sm text-amber-100 shadow-2xl flex items-center justify-between gap-3">
            <span>{idleLogoutNotice}</span>
            <button
              type="button"
              onClick={() => setIdleLogoutNotice(null)}
              className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-xs font-semibold shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
        {activeView === 'home' && (
          <div className={`max-w-6xl mx-auto px-3 sm:px-4 ${isAppMode ? 'pt-3' : 'pt-20 sm:pt-24'}`}>
            <LiveAnnouncementBanner />
          </div>
        )}
        {activeView === 'home' && (
          <>
            <Hero
              onOpenPass={() => navigateToView('pass')}
              onViewSchedule={() => scrollToSection('timeline')}
            />
            <Stats />
            <About />
            <Timeline />
            <Prizes />
            <FAQ onOpenTerms={() => setIsTermsOpen(true)} />
            <RegistrationSection
              onPassGenerated={(teamId, email) => {
                setSelectedPassId(teamId);
                setSelectedPassEmail(email || '');
                navigateToView('pass');
              }}
              onOpenTerms={() => setIsTermsOpen(true)}
              onRegistrationStepChange={setRegistrationStep}
            />
            <FacultyCoordinators />
            <FacultyOrganizers />
            <ContactSection />
          </>
        )}

        <ErrorBoundary fallbackTitle="Portal Module Error">
          <Suspense fallback={<ViewFallback />}>
            {activeView === 'team' && (
              <TeamPortalView
                onBackHome={() => navigateToView('home')}
                onOpenOnboard={() => navigateToView('onboard')}
              />
            )}

            {activeView === 'onboard' && (
              <PreEventOnboardingView onBackHome={() => navigateToView('home')} />
            )}

            {activeView === 'stage' && (
              <StageLeaderboardView onBackHome={() => navigateToView('home')} />
            )}

            {activeView === 'pass' && (
              <DigitalPassView
                onBack={() => navigateToView('home')}
                initialQuery={selectedPassId}
                initialEmail={selectedPassEmail}
              />
            )}

            {activeView === 'organizer' && (
              <OrganizerPortal
                onBackToHome={() => navigateToView('home')}
                onOpenPass={(teamId) => {
                  setSelectedPassId(teamId);
                  navigateToView('pass');
                }}
              />
            )}
          </Suspense>
        </ErrorBoundary>
      </main>

      <TermsModal isOpen={isTermsOpen} onClose={() => setIsTermsOpen(false)} />

      <LivePingOverlay
        pings={activePings}
        onDismiss={(id) => setActivePings((prev) => prev.filter((p) => p.id !== id))}
      />

      <ContactAdminModal
        isOpen={contactOpen}
        onClose={() => setContactOpen(false)}
        prefill={contactPrefill}
        defaultPageContext={activeView}
      />

      <WebUpdateToast appMode={isAppMode} />
      <UpdateBanner />
      <PullToRefresh />

      {isAppMode ? (
        <AppBottomNav
          activeView={activeView}
          teamPortalEnabled={teamPortalEnabled}
          moreOpen={moreOpen}
          onToggleMore={setMoreOpen}
          onNavigate={(view) => navigateToView(view)}
          onScrollHomeSection={(sectionId) => scrollToSection(sectionId)}
          onOpenTerms={() => setIsTermsOpen(true)}
          onOpenSupport={() => {
            setContactPrefill(undefined);
            setContactOpen(true);
          }}
          appModeLabel={appModeLabel}
        />
      ) : (
        !hideChrome && (
          <Footer
            onOpenTerms={() => setIsTermsOpen(true)}
            onOpenPass={() => navigateToView('pass')}
            onOpenOnboard={() => navigateToView('onboard')}
            onOpenOrganizer={() => navigateToView('organizer')}
          />
        )
      )}

      {activeView === 'home' && !isAppMode && (
        <div className="sm:hidden fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-[max(1rem,env(safe-area-inset-right))] z-40">
          <button
            type="button"
            onClick={() => navigateToView('pass')}
            className="flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-full font-bold text-xs bg-gradient-to-r from-red-600 to-orange-600 text-white shadow-[0_4px_20px_rgba(249,115,22,0.4)] border border-orange-400/50 cursor-pointer"
          >
            <Ticket className="w-4 h-4 text-orange-300" />
            <span>Digital Pass</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default App;
