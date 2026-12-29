import React, { useEffect, useState } from 'react';
import { EVENT_DETAILS } from '../../data/hackathonData';

interface AppSplashProps {
  enabled: boolean;
}

/**
 * Branded cold-start splash screen shown strictly in app shell mode
 * (TWA, Capacitor APK, or installed standalone PWA). Zero impact on desktop web.
 */
export const AppSplash: React.FC<AppSplashProps> = ({ enabled }) => {
  const [phase, setPhase] = useState<'visible' | 'fading' | 'gone'>(enabled ? 'visible' : 'gone');

  useEffect(() => {
    if (!enabled) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const fadeTimer = window.setTimeout(() => setPhase('fading'), reduced ? 100 : 550);
    const hideTimer = window.setTimeout(() => setPhase('gone'), reduced ? 200 : 900);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(hideTimer);
    };
  }, [enabled]);

  if (phase === 'gone') return null;

  return (
    <div
      aria-hidden={phase === 'fading'}
      className={`fixed inset-0 z-[200] flex flex-col items-center justify-center bg-[#090514] text-white transition-opacity duration-300 ${
        phase === 'fading' ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="relative mb-6">
        <div className="absolute -inset-4 rounded-full bg-gradient-to-tr from-red-600/40 via-orange-500/30 to-cyan-400/30 blur-2xl animate-pulse" />
        <img
          src="./logo.jpg"
          alt="CRISPR '26"
          className="relative w-24 h-24 rounded-full object-cover border-2 border-orange-400/80 shadow-[0_0_40px_rgba(249,115,22,0.45)]"
        />
      </div>
      <h1 className="font-display font-black text-3xl tracking-tight">
        CRISPR <span className="text-orange-400">'26</span>
      </h1>
      <p className="text-xs text-slate-400 mt-1.5 tracking-wide uppercase font-semibold">
        {EVENT_DETAILS.institution}
      </p>
      <div className="mt-8 w-36 h-1 rounded-full bg-white/10 overflow-hidden">
        <div className="h-full w-2/3 bg-gradient-to-r from-orange-500 via-amber-400 to-cyan-400 rounded-full animate-pulse" />
      </div>
    </div>
  );
};
