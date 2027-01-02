import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ShieldCheck,
  AlertTriangle,
  LogOut,
  Loader2,
  Users,
} from 'lucide-react';
import {
  confirmMyAuthOnboarding,
  signInForOnboardingWithGoogleOAuth,
  signOutSupabaseAuth,
} from '../../services/platformService';
import { supabase, isSupabaseConfigured, activeAuthProvider } from '../../services/supabaseClient';
import {
  HIGH_TRAFFIC_LOGIN_MESSAGE,
  LoginBurstUiState,
  classifyLoginError,
  executeWithBoundedRetry,
} from '../../utils/loginBurstManager';
import { LiveAnnouncementBanner } from '../home/LiveAnnouncementBanner';

interface PreEventOnboardingViewProps {
  onBackHome: () => void;
}

interface OnboardingResultState {
  kind: 'completed' | 'teammate' | 'not_found' | 'error';
  email?: string;
  provider?: string;
  teamId?: string;
  teamName?: string;
  track?: string;
  checkedIn?: boolean;
  onboardedAt?: string | null;
  message: string;
}

/**
 * Dedicated Pre-Event Google/Firebase Auth Verification view (`#onboard`).
 *
 * Works COMPLETELY INDEPENDENTLY of:
 *   - `team_portal_enabled`
 *   - `project_submission_enabled`
 *   - `checked_in` (venue QR attendance)
 *   - problem statement configuration
 *
 * Completing this once before event day grants and verifies `role: 'authenticated'`
 * so all 500 Team Leaders bypass `firebase-claim-role` during the event-day login burst.
 */
export const PreEventOnboardingView: React.FC<PreEventOnboardingViewProps> = ({ onBackHome }) => {
  const [signedInEmail, setSignedInEmail] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<OnboardingResultState | null>(null);
  const [loginBurstUi, setLoginBurstUi] = useState<LoginBurstUiState>({
    phase: 'idle',
    attempt: 0,
    maxAttempts: 4,
    retryInSec: 0,
    message: '',
    isRateLimited: false,
  });

  const loginInFlightRef = useRef(false);
  const retryAbortRef = useRef<AbortController | null>(null);
  const verifiedSubRef = useRef<string>('');
  const authGenRef = useRef(0);

  const runVerification = async (expectedUid?: string, force = false) => {
    if (!force && expectedUid && verifiedSubRef.current === expectedUid) return;
    const gen = ++authGenRef.current;
    setVerifying(true);
    setResult(null);
    try {
      const res = await confirmMyAuthOnboarding();
      if (authGenRef.current !== gen) return;
      if (res.ok && res.team) {
        if (expectedUid) verifiedSubRef.current = expectedUid;
        setResult({
          kind: 'completed',
          email: res.email,
          provider: res.provider,
          teamId: res.team.teamId,
          teamName: res.team.teamName,
          track: res.team.track,
          checkedIn: res.team.checkedIn,
          onboardedAt: res.team.onboardedAt,
          message: res.message,
        });
      } else if (res.code === 'TEAMMATE_NOT_ALLOWED') {
        setResult({
          kind: 'teammate',
          email: res.email,
          provider: res.provider,
          teamId: res.teamId,
          teamName: res.teamName,
          message: res.message,
        });
      } else if (res.code === 'NOT_FOUND') {
        setResult({
          kind: 'not_found',
          email: res.email,
          provider: res.provider,
          message: res.message,
        });
      } else {
        setResult({
          kind: 'error',
          email: res.email,
          message: res.message || 'Could not verify your login status. Please try again.',
        });
      }
    } finally {
      if (authGenRef.current === gen) setVerifying(false);
    }
  };

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    let active = true;

    const handleSession = (session: any) => {
      if (!active) return;
      const email = String(session?.user?.email || '').trim().toLowerCase();
      const uid = String(session?.user?.id || '').trim();
      setSignedInEmail(email);
      if (email && uid) {
        void runVerification(uid, false);
      } else {
        verifiedSubRef.current = '';
        setResult(null);
      }
    };

    void supabase.auth.getSession().then(({ data }) => handleSession(data?.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT') {
        authGenRef.current++;
        verifiedSubRef.current = '';
        setSignedInEmail('');
        setResult(null);
        return;
      }
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
        handleSession(session);
      }
    });

    return () => {
      active = false;
      retryAbortRef.current?.abort();
      sub?.subscription?.unsubscribe();
    };
  }, []);

  const handleCancelRetry = () => {
    retryAbortRef.current?.abort();
    retryAbortRef.current = null;
    loginInFlightRef.current = false;
    setBusy(false);
    setLoginBurstUi({ phase: 'idle', attempt: 0, maxAttempts: 4, retryInSec: 0, message: '', isRateLimited: false });
  };

  const handleGoogleVerify = async () => {
    if (loginInFlightRef.current) return;
    loginInFlightRef.current = true;
    retryAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    retryAbortRef.current = abortCtrl;
    setBusy(true);
    setResult(null);
    setLoginBurstUi({
      phase: 'starting',
      attempt: 1,
      maxAttempts: 4,
      retryInSec: 0,
      message: 'Opening Google Sign-In...',
      isRateLimited: false,
    });

    try {
      const run = await executeWithBoundedRetry(
        () =>
          signInForOnboardingWithGoogleOAuth({
            signal: abortCtrl.signal,
            onClaimProgress: (state) => {
              if (!abortCtrl.signal.aborted) {
                setLoginBurstUi(state);
              }
            },
          }),
        {
          maxAttempts: 4,
          signal: abortCtrl.signal,
          onWait: (ui) => setLoginBurstUi(ui),
          isRetryableResult: (r) => {
            if (r.ok) return { retry: false };
            const kind = classifyLoginError({ code: r.code, status: r.status, message: r.message });
            return { retry: kind !== 'permanent', kind, message: r.message };
          },
        }
      );

      if (run.cancelled) return;
      if (run.result?.ok) {
        if (activeAuthProvider === 'firebase') {
          setBusy(false);
          setLoginBurstUi({ phase: 'idle', attempt: 0, maxAttempts: 4, retryInSec: 0, message: '', isRateLimited: false });
          void runVerification(undefined, true);
        }
        return;
      }
      if (run.result?.cancelled) {
        setBusy(false);
        setLoginBurstUi({ phase: 'idle', attempt: 0, maxAttempts: 4, retryInSec: 0, message: '', isRateLimited: false });
        return;
      }
      setBusy(false);
      setLoginBurstUi({ phase: 'idle', attempt: 0, maxAttempts: 4, retryInSec: 0, message: '', isRateLimited: false });
      const msg = run.result?.message || (run.error instanceof Error ? run.error.message : 'Google Sign-In failed.');
      const kind = classifyLoginError({ code: run.result?.code, status: run.result?.status, message: msg });
      setResult({
        kind: 'error',
        message: kind === 'rate_limited'
          ? `${HIGH_TRAFFIC_LOGIN_MESSAGE} Please retry in a few seconds.`
          : msg,
      });
    } finally {
      loginInFlightRef.current = false;
    }
  };

  const handleSignOut = async () => {
    authGenRef.current++;
    verifiedSubRef.current = '';
    setResult(null);
    setSignedInEmail('');
    await signOutSupabaseAuth('local');
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white pt-24 pb-16 px-4">
      <div className="max-w-xl mx-auto space-y-6">
        <LiveAnnouncementBanner />

        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-2 text-sm text-slate-300 hover:text-cyan-300 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </button>
          {signedInEmail && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Switch Account
            </button>
          )}
        </div>

        <div className="bg-slate-900/85 border border-cyan-500/30 rounded-2xl p-6 sm:p-8 space-y-5 shadow-2xl">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-white">Pre-Event Login Check</h1>
              <p className="text-sm text-slate-300 mt-1">
                Verify your registered <strong>Team Leader</strong> Google account before event day so your portal opens instantly when launched.
              </p>
            </div>
          </div>

          <div className="text-xs text-slate-300 bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-1.5">
            <p className="font-semibold text-cyan-200">Works independently of Team Portal &amp; Problem Statements</p>
            <ul className="list-disc pl-4 space-y-1 text-slate-400">
              <li>You do <strong>not</strong> need to wait for check-in or Team Portal opening.</li>
              <li>This activates your account securely once — zero extra setup on event day.</li>
              <li>Only the registered <strong>Team Leader email</strong> needs to complete this check.</li>
            </ul>
          </div>

          {loginBurstUi.phase === 'waiting_retry' && (
            <div
              className="text-xs sm:text-sm text-amber-100 bg-amber-500/15 border border-amber-400/40 rounded-xl px-4 py-3 space-y-2"
              role="status"
              aria-live="polite"
            >
              <p className="font-semibold text-amber-200">{loginBurstUi.message}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  Attempt <strong>{loginBurstUi.attempt}</strong>/{loginBurstUi.maxAttempts} · Retrying in <strong>{loginBurstUi.retryInSec}s</strong>
                </span>
                <button
                  type="button"
                  onClick={handleCancelRetry}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {verifying && (
            <div className="flex items-center gap-2.5 text-sm text-cyan-200 bg-cyan-500/10 border border-cyan-500/30 rounded-xl px-4 py-3">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>Checking your Team Leader registration and activating event-day access...</span>
            </div>
          )}

          {result?.kind === 'completed' && (
            <div className="bg-emerald-500/10 border border-emerald-500/40 rounded-xl p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-emerald-200">Ready for Event Day!</p>
                  <p className="text-xs text-emerald-100/90 mt-0.5">{result.message}</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs bg-slate-950/60 border border-emerald-500/20 rounded-lg p-3">
                <div>
                  <span className="text-slate-400 block">Team Pass ID</span>
                  <span className="font-mono font-semibold text-white">{result.teamId}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">Team Name</span>
                  <span className="font-semibold text-white">{result.teamName}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">Verified Account</span>
                  <span className="text-cyan-200 break-all">{result.email}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">Auth Provider</span>
                  <span className="uppercase text-emerald-300 font-mono">{result.provider || activeAuthProvider}</span>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                {result.checkedIn
                  ? 'Venue check-in is already marked. You can open Team Portal whenever the organizer enables it.'
                  : 'Venue QR check-in will still be completed at the Organizer Desk on event day before Team Portal unlocks.'}
              </p>
            </div>
          )}

          {result?.kind === 'teammate' && (
            <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl p-4 flex items-start gap-2.5">
              <Users className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-100 space-y-1">
                <p className="font-bold text-amber-200">Teammate Account Signed In</p>
                <p>{result.message}</p>
              </div>
            </div>
          )}

          {(result?.kind === 'not_found' || result?.kind === 'error') && (
            <div className="bg-rose-500/10 border border-rose-500/40 rounded-xl p-4 flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-rose-300 shrink-0 mt-0.5" />
              <div className="text-xs text-rose-100 space-y-1">
                <p className="font-bold text-rose-200">
                  {result.kind === 'not_found' ? 'No Matching Leader Registration' : 'Verification Needs Retry'}
                </p>
                <p>{result.message}</p>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={busy || verifying}
              onClick={() => void handleGoogleVerify()}
              className="w-full min-h-[46px] px-4 py-3 rounded-xl bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 font-bold text-sm flex items-center justify-center gap-2.5 transition cursor-pointer"
            >
              {busy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{loginBurstUi.message || 'Connecting to Google...'}</span>
                </>
              ) : (
                <span>
                  {result?.kind === 'completed'
                    ? 'Verify Again / Use Another Account'
                    : signedInEmail
                      ? 'Continue with Google (Switch / Retry)'
                      : 'Verify Team Leader Login with Google'}
                </span>
              )}
            </button>
            {signedInEmail && !verifying && result?.kind !== 'completed' && (
              <button
                type="button"
                onClick={() => void runVerification(undefined, true)}
                className="w-full px-4 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-200 text-xs font-semibold cursor-pointer"
              >
                Re-check Status for {signedInEmail}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
