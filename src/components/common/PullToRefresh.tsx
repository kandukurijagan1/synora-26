import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { isNativeAndroidApp } from '../../utils/nativeApp';

const PULL_THRESHOLD_PX = 78;
const MAX_PULL_PX = 120;

/**
 * Native-style pull-to-refresh strictly for the standalone Android APK (which has
 * zero browser address/reload bar). Triggers ONLY when the user pulls down while
 * already at the very top of the page (not inside scrolled modals/tables/inputs).
 */
export const PullToRefresh: React.FC = () => {
  const [pullPx, setPullPx] = useState(0);
  const [reloading, setReloading] = useState(false);

  const startYRef = useRef<number | null>(null);
  const pullPxRef = useRef(0);
  const reloadingRef = useRef(false);

  useEffect(() => {
    if (!isNativeAndroidApp()) return;

    const isInsideScrollableChild = (target: EventTarget | null): boolean => {
      let el = target instanceof HTMLElement ? target : null;
      while (el && el !== document.body && el !== document.documentElement) {
        const tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'DIALOG') {
          return true;
        }
        const role = el.getAttribute('role');
        if (role === 'dialog' || role === 'menu') return true;
        if (el.scrollTop > 0) return true;
        const style = window.getComputedStyle(el);
        const overflowY = style.overflowY;
        if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 2) {
          return true;
        }
        el = el.parentElement;
      }
      return false;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (reloadingRef.current || e.touches.length !== 1) return;
      if (window.scrollY > 2 || document.documentElement.scrollTop > 2) return;
      if (isInsideScrollableChild(e.target)) return;
      startYRef.current = e.touches[0].clientY;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (startYRef.current === null || reloadingRef.current || e.touches.length !== 1) return;
      if (window.scrollY > 2) {
        startYRef.current = null;
        pullPxRef.current = 0;
        setPullPx(0);
        return;
      }
      const delta = e.touches[0].clientY - startYRef.current;
      if (delta <= 8) {
        pullPxRef.current = 0;
        setPullPx(0);
        return;
      }
      // Gentle rubber-band resistance so accidental tiny drags don't fire reload
      const eased = Math.min(MAX_PULL_PX, Math.round((delta - 8) * 0.55));
      pullPxRef.current = eased;
      setPullPx(eased);
    };

    const finishPull = () => {
      if (startYRef.current === null) return;
      startYRef.current = null;
      if (pullPxRef.current >= PULL_THRESHOLD_PX && !reloadingRef.current) {
        reloadingRef.current = true;
        setReloading(true);
        setPullPx(PULL_THRESHOLD_PX);
        window.setTimeout(() => {
          window.location.reload();
        }, 180);
      } else {
        pullPxRef.current = 0;
        setPullPx(0);
      }
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', finishPull, { passive: true });
    window.addEventListener('touchcancel', finishPull, { passive: true });

    return () => {
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', finishPull);
      window.removeEventListener('touchcancel', finishPull);
    };
  }, []);

  if (!isNativeAndroidApp() || (pullPx <= 0 && !reloading)) return null;

  const ready = pullPx >= PULL_THRESHOLD_PX;
  const progress = Math.min(1, pullPx / PULL_THRESHOLD_PX);

  return (
    <div
      className="fixed left-1/2 z-[115] pointer-events-none transition-transform duration-100"
      style={{
        top: 'max(0.75rem, env(safe-area-inset-top))',
        transform: `translate(-50%, ${Math.round(pullPx * 0.6)}px)`,
        opacity: Math.max(0.35, progress),
      }}
      aria-live="polite"
    >
      <div
        className={`flex items-center gap-2 px-3.5 py-2 rounded-full border shadow-xl text-xs font-semibold backdrop-blur-md ${
          ready || reloading
            ? 'bg-cyan-500/90 border-cyan-300 text-slate-950'
            : 'bg-slate-900/90 border-slate-700 text-slate-200'
        }`}
      >
        <RefreshCw
          className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`}
          style={!reloading ? { transform: `rotate(${Math.round(progress * 270)}deg)` } : undefined}
        />
        <span>{reloading ? 'Reloading...' : ready ? 'Release to reload' : 'Pull to reload'}</span>
      </div>
    </div>
  );
};
