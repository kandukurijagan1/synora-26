import React, { useEffect, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { soundFX } from '../../utils/audio';

type AppView = 'home' | 'pass' | 'organizer' | 'team' | 'onboard' | 'stage';

interface AppHeaderProps {
  activeView: AppView;
  onNavigateHome: () => void;
  appModeLabel: string;
}

const VIEW_TITLES: Record<AppView, string> = {
  home: "CRISPR '26",
  team: 'Team Portal',
  onboard: 'Login Check',
  pass: 'Digital Pass',
  organizer: 'Organizer Desk',
  stage: 'Live Leaderboard',
};

/**
 * Compact native-style mobile app top bar rendered strictly in app shell mode
 * (TWA, Capacitor APK, or standalone PWA). Zero website navigation links.
 */
export const AppHeader: React.FC<AppHeaderProps> = ({
  activeView,
  onNavigateHome,
  appModeLabel,
}) => {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  const isSubView = activeView !== 'home';

  return (
    <header className="fixed top-0 left-0 right-0 z-50 bg-[#090514]/95 backdrop-blur-xl border-b border-white/10 pt-[env(safe-area-inset-top)] shadow-lg shadow-black/30">
      <div className="h-14 px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          {isSubView ? (
            <button
              type="button"
              onClick={() => {
                soundFX.playClick();
                onNavigateHome();
              }}
              aria-label="Back to Home"
              className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-slate-200 hover:bg-white/10 active:scale-95 transition cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          ) : (
            <img
              src="./logo.jpg"
              alt="CRISPR '26"
              className="w-8 h-8 rounded-full object-cover border border-orange-400/75 shadow-[0_0_12px_rgba(249,115,22,0.35)] shrink-0"
            />
          )}
          <div className="min-w-0">
            <div className="font-display font-extrabold text-base tracking-tight text-white truncate leading-tight flex items-center gap-1.5">
              <span>{VIEW_TITLES[activeView]}</span>
              {activeView === 'home' && (
                <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/30 text-[9px] font-mono font-bold text-cyan-300 uppercase leading-none">
                  {appModeLabel}
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-400 flex items-center gap-1.5 leading-tight mt-0.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  online ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                }`}
              />
              <span>{online ? 'Live · SIMATS Engineering' : 'Offline Mode'}</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            soundFX.playClick();
            window.location.reload();
          }}
          aria-label="Refresh app"
          title="Sync latest updates"
          className="w-9 h-9 rounded-full bg-white/5 hover:bg-white/10 active:scale-95 border border-white/10 flex items-center justify-center text-slate-300 transition cursor-pointer shrink-0"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
