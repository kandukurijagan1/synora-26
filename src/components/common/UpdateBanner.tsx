import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  UpdateCheckResult,
  UpdateDownloadProgress,
  checkForAppUpdate,
  downloadAndInstallApkUpdate,
  isNativeAndroidApp,
  openInstallUnknownAppsSettings,
  registerAppResumeListener,
  retryInstallCachedUpdate,
} from '../../utils/nativeApp';

const CHECK_COOLDOWN_MS = 15 * 60 * 1000; // check at most once every 15 min on resume

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0';
  return (bytes / (1024 * 1024)).toFixed(1);
}

type UiPhase = 'idle' | 'downloading' | 'verifying' | 'needs_permission' | 'ready' | 'error';

export const UpdateBanner: React.FC = () => {
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [dismissedCode, setDismissedCode] = useState<number>(0);
  const [phase, setPhase] = useState<UiPhase>('idle');
  const [progress, setProgress] = useState<UpdateDownloadProgress>({
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    phase: 'downloading',
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const lastCheckAtRef = useRef(0);
  const awaitingPermRetryRef = useRef(false);
  const remoteRef = useRef<UpdateCheckResult['remote']>(null);
  const updateInFlightRef = useRef(false);

  useEffect(() => {
    remoteRef.current = updateInfo?.remote || null;
  }, [updateInfo?.remote]);

  const runCheck = useCallback(async (force = false) => {
    if (!isNativeAndroidApp() || updateInFlightRef.current) return;
    const now = Date.now();
    if (!force && now - lastCheckAtRef.current < CHECK_COOLDOWN_MS) return;
    lastCheckAtRef.current = now;
    if (force) setChecking(true);
    try {
      const result = await checkForAppUpdate();
      if (result.hasUpdate && result.remote) {
        setUpdateInfo(result);
      } else if (force) {
        setUpdateInfo(null);
      }
    } finally {
      if (force) setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!isNativeAndroidApp()) return;
    // Slight delay so initial screen renders instantly before update check
    const timer = window.setTimeout(() => {
      void runCheck(true);
    }, 2500);

    const unregResume = registerAppResumeListener(() => {
      // If user just returned from granting "Install unknown apps", immediately launch installer
      const pendingRemote = remoteRef.current;
      if (awaitingPermRetryRef.current && pendingRemote) {
        awaitingPermRetryRef.current = false;
        void retryInstallCachedUpdate(pendingRemote.versionCode)
          .then((res) => {
            if (!res.needsPermission && res.startedInstaller) {
              setPhase('ready');
              setErrorMsg(null);
            } else if (res.needsPermission) {
              setPhase('needs_permission');
            }
          })
          .catch((err) => {
            setPhase('error');
            setErrorMsg(err instanceof Error ? err.message : 'Could not start update installer.');
          });
        return;
      }
      void runCheck(false);
    });

    return () => {
      window.clearTimeout(timer);
      unregResume();
    };
  }, [runCheck]);

  if (!isNativeAndroidApp() || !updateInfo?.hasUpdate || !updateInfo.remote) {
    return null;
  }

  const remote = updateInfo.remote;
  const current = updateInfo.current;
  const mandatory = updateInfo.forceUpdate;
  if (!mandatory && dismissedCode === remote.versionCode && phase === 'idle') {
    return null;
  }

  const handleStartUpdate = async () => {
    if (updateInFlightRef.current) return;
    updateInFlightRef.current = true;
    setErrorMsg(null);
    setPhase('downloading');
    setProgress({ downloadedBytes: 0, totalBytes: 0, percent: 0, phase: 'downloading' });
    try {
      const res = await downloadAndInstallApkUpdate(remote, (p) => {
        setProgress(p);
        if (p.phase === 'verified') {
          setPhase('verifying');
        }
      });
      if (res.needsPermission) {
        setPhase('needs_permission');
      } else if (res.startedInstaller) {
        setPhase('ready');
      }
    } catch (err) {
      setPhase('error');
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not download update. Please check your internet connection and retry.'
      );
    } finally {
      updateInFlightRef.current = false;
    }
  };

  const handleOpenPermission = async () => {
    awaitingPermRetryRef.current = true;
    setErrorMsg(null);
    try {
      await openInstallUnknownAppsSettings();
    } catch (err) {
      awaitingPermRetryRef.current = false;
      setPhase('error');
      setErrorMsg(err instanceof Error ? err.message : 'Could not open Android install settings.');
    }
  };

  const handleRetryCached = async () => {
    setErrorMsg(null);
    try {
      const res = await retryInstallCachedUpdate(remote.versionCode);
      if (res.needsPermission) {
        setPhase('needs_permission');
      } else if (res.startedInstaller) {
        setPhase('ready');
      }
    } catch {
      await handleStartUpdate();
    }
  };

  const pct = progress.percent >= 0 ? Math.min(100, progress.percent) : null;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-update-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-cyan-500/40 shadow-2xl shadow-cyan-500/10 p-5 space-y-4 text-white">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/15 border border-cyan-400/30 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5 text-cyan-300" />
            </div>
            <div>
              <h2 id="app-update-title" className="text-base font-bold text-white">
                {mandatory ? 'Required App Update' : 'New Update Available'}
              </h2>
              <p className="text-xs text-slate-400">
                v{current?.versionName || '1.0.0'} →{' '}
                <span className="text-cyan-300 font-semibold">v{remote.versionName}</span> (Build{' '}
                {remote.versionCode})
              </p>
            </div>
          </div>
          {!mandatory && phase !== 'downloading' && (
            <button
              type="button"
              onClick={() => setDismissedCode(remote.versionCode)}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              aria-label="Close update prompt"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 text-xs text-slate-300 space-y-1.5">
          <div className="flex items-center gap-1.5 text-emerald-300 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            Updates in-place — no uninstall needed, login stays saved
          </div>
          {remote.releaseNotes && (
            <p className="text-slate-300 leading-relaxed pt-1">{remote.releaseNotes}</p>
          )}
        </div>

        {phase === 'downloading' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>Downloading update...</span>
              <span className="font-mono text-cyan-300">
                {pct !== null ? `${pct}%` : '...'}
                {progress.totalBytes > 0
                  ? ` (${formatMb(progress.downloadedBytes)} / ${formatMb(progress.totalBytes)} MB)`
                  : progress.downloadedBytes > 0
                    ? ` (${formatMb(progress.downloadedBytes)} MB)`
                    : ''}
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-150"
                style={{ width: `${pct !== null ? pct : 35}%` }}
              />
            </div>
          </div>
        )}

        {phase === 'verifying' && (
          <div className="flex items-center gap-2 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Package verified! Opening Android installer...</span>
          </div>
        )}

        {phase === 'needs_permission' && (
          <div className="space-y-2 rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-100">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <span>
                One-time Android setting needed: enable <strong>Allow from this source</strong> for
                CRISPR &apos;26, then return here and the update will install automatically.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleOpenPermission()}
              className="w-full py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs"
            >
              Open Android Install Setting
            </button>
          </div>
        )}

        {phase === 'ready' && (
          <div className="space-y-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-200">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Tap <strong>Update</strong> in the Android prompt to finish installing.</span>
            </div>
            <button
              type="button"
              onClick={() => void handleRetryCached()}
              className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs border border-slate-700"
            >
              Open Installer Again
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          {!mandatory && phase !== 'downloading' && (
            <button
              type="button"
              onClick={() => setDismissedCode(remote.versionCode)}
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold"
            >
              Later
            </button>
          )}
          <button
            type="button"
            disabled={phase === 'downloading' || checking}
            onClick={() => void (phase === 'needs_permission' ? handleRetryCached() : handleStartUpdate())}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-slate-950 font-bold text-xs shadow-lg disabled:opacity-60"
          >
            {phase === 'downloading' ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Downloading...
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                {phase === 'error'
                  ? 'Retry Update'
                  : phase === 'needs_permission'
                    ? 'Install Downloaded Update'
                    : 'Update Now'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
