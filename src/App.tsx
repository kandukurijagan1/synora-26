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
import { UpdateBanner } from './components/common/UpdateBanner';
import { PullToRefresh } from './components/common/PullToRefresh';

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
const StageLeaderboardView = lazy(() =>
  import('./components/stage/StageLeaderboardView').then((m) => ({
    default: m.StageLeaderboardView,
  }))
);

type ActiveView = 'home' | 'pass' | 'organizer' | 'team' | 'stage';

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
  const [idleLogoutNotice, setIdleLogoutNotice] = useState<string | null>(null);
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

  // Global cross-tab, sleep-safe 10-minute inactivity auto-logout (zero extra DB calls)
  useEffect(() => {
    const IDLE_LOGOUT_MS = 10 * 60 * 1000;
    const IDLE_STORAGE_KEY = 'synora_last_activity_at';
    const WRITE_THROTTLE_MS = 15_000;
    let lastWriteAt = 0;
    let loggingOut = false;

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
    };

    const hasSignedInSessionSync = (): boolean => {
      if (getOrganizerSessionSync()) return true;
      if (signedInEmailRef.current) return true;
      return false;
    };

    const forceIdleLogout = async () => {
      if (loggingOut) return;
      loggingOut = true;
      const msg = 'You were automatically logged out after 10 minutes of inactivity for security. Please sign in again.';
      try {
        localStorage.removeItem(IDLE_STORAGE_KEY);
      } catch {}
      signedInEmailRef.current = '';
      try {
        terminateSession('Inactivity timeout (10 minutes)');
      } catch {}
      try {
        await signOutSupabaseAuth('local');
      } catch {}
      window.dispatchEvent(new CustomEvent('synora-idle-logout', { detail: { message: msg } }));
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
      if (!active) return false;

      const lastAt = readLastActivity();
      if (!lastAt) {
        writeActivity(true);
        return false;
      }
      if (Date.now() - lastAt < IDLE_LOGOUT_MS) return false;

      await forceIdleLogout();
      return true;
    };

    const onActivity = () => {
      if (loggingOut || !hasSignedInSessionSync()) return;
      const lastAt = readLastActivity();
      if (lastAt && Date.now() - lastAt >= IDLE_LOGOUT_MS) {
        void forceIdleLogout();
        return;
      }
      writeActivity(false);
    };
    const onWakeCheck = () => {
      if (!document.hidden) void checkIdleExpiry();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === IDLE_STORAGE_KEY && !e.newValue && hasSignedInSessionSync()) {
        void forceIdleLogout();
      }
    };

    // Check immediately on mount (catches tabs left open overnight / after sleep)
    void checkIdleExpiry();

    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'];
    events.forEach((evt) => window.addEventListener(evt, onActivity, { passive: true }));
    document.addEventListener('visibilitychange', onWakeCheck);
    window.addEventListener('focus', onWakeCheck);
    window.addEventListener('storage', onStorage);
    const interval = window.setInterval(() => {
      void checkIdleExpiry();
    }, 30_000);

    return () => {
      window.clearInterval(interval);
      events.forEach((evt) => window.removeEventListener(evt, onActivity));
      document.removeEventListener('visibilitychange', onWakeCheck);
      window.removeEventListener('focus', onWakeCheck);
      window.removeEventListener('storage', onStorage);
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
    syncPortalFlag(true);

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

  return (
    <div className="relative min-h-[100svh] overflow-x-clip bg-transparent text-white selection:bg-orange-500 selection:text-black">
      {activeView !== 'stage' && <CanvasBackground />}
      {activeView !== 'stage' && <CustomCursor />}

      {!hideChrome && (
        <Navbar
          onOpenPass={() => navigateToView('pass')}
          onOpenTeam={teamPortalEnabled ? () => navigateToView('team') : undefined}
          onOpenOrganizer={() => navigateToView('organizer')}
          activeView={activeView}
          onNavigateHome={() => navigateToView('home')}
        />
      )}

      <main>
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
          <div className="max-w-6xl mx-auto px-3 sm:px-4 pt-20 sm:pt-24">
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
              <TeamPortalView onBackHome={() => navigateToView('home')} />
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

      <UpdateBanner />
      <PullToRefresh />

      {!hideChrome && (
        <Footer
          onOpenTerms={() => setIsTermsOpen(true)}
          onOpenPass={() => navigateToView('pass')}
          onOpenOrganizer={() => navigateToView('organizer')}
        />
      )}

      {activeView === 'home' && (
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
