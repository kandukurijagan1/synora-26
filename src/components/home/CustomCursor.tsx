import React, { useEffect, useRef } from 'react';

export const CustomCursor: React.FC = () => {
  const dotRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Skip on touch devices and when user prefers reduced motion
    const isTouch = window.matchMedia('(hover: none) or (pointer: coarse)').matches;
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isTouch || prefersReduced) return;

    const dot = dotRef.current;
    const ring = ringRef.current;
    if (!dot || !ring) return;

    // Pure ref-driven GPU movement (0 React re-renders, 0 layout reflow)
    let targetX = -100;
    let targetY = -100;
    let ringX = -100;
    let ringY = -100;
    let visible = false;
    let hovering = false;
    let clicking = false;
    let rafId = 0;
    let lastTime = 0;

    const applyVisualState = () => {
      const dotScale = clicking ? 0.65 : 1;
      dot.style.transform = `translate3d(${targetX}px, ${targetY}px, 0) translate(-50%, -50%) scale(${dotScale})`;
      dot.style.opacity = visible ? '1' : '0';

      const ringScale = clicking ? 0.72 : hovering ? 1.45 : 1;
      ring.style.transform = `translate3d(${ringX}px, ${ringY}px, 0) translate(-50%, -50%) scale(${ringScale})`;
      ring.style.opacity = visible ? '1' : '0';
      ring.style.borderColor = clicking
        ? 'rgba(239, 68, 68, 0.9)'
        : hovering
        ? 'rgba(251, 146, 60, 0.95)'
        : 'rgba(249, 115, 22, 0.55)';
      ring.style.backgroundColor = clicking
        ? 'rgba(239, 68, 68, 0.16)'
        : hovering
        ? 'rgba(249, 115, 22, 0.1)'
        : 'transparent';
    };

    const tick = (now: number) => {
      const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 1 / 60;
      lastTime = now;

      // Frame-rate independent exponential smoothing (identical feel on 60Hz, 120Hz, 144Hz)
      const factor = 1 - Math.exp(-22 * dt);
      ringX += (targetX - ringX) * factor;
      ringY += (targetY - ringY) * factor;

      applyVisualState();

      if (Math.abs(targetX - ringX) > 0.15 || Math.abs(targetY - ringY) > 0.15) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        ringX = targetX;
        ringY = targetY;
        applyVisualState();
        rafId = 0;
        lastTime = 0;
      }
    };

    const ensureLoop = () => {
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };

    const handleMouseMove = (e: MouseEvent) => {
      targetX = e.clientX;
      targetY = e.clientY;
      if (!visible) {
        // Snap ring immediately on first entry so it never slides in from the corner
        ringX = targetX;
        ringY = targetY;
        visible = true;
      }

      const target = e.target as HTMLElement | null;
      hovering = Boolean(target?.closest('a, button, input, select, textarea, [role="button"], .interactive'));

      // Snap center dot instantly on this event frame
      const dotScale = clicking ? 0.65 : 1;
      dot.style.transform = `translate3d(${targetX}px, ${targetY}px, 0) translate(-50%, -50%) scale(${dotScale})`;
      dot.style.opacity = '1';

      ensureLoop();
    };

    const handleMouseDown = () => {
      clicking = true;
      applyVisualState();
    };

    const handleMouseUp = () => {
      clicking = false;
      applyVisualState();
    };

    const handleLeave = () => {
      visible = false;
      applyVisualState();
    };

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('mousedown', handleMouseDown, { passive: true });
    window.addEventListener('mouseup', handleMouseUp, { passive: true });
    document.addEventListener('mouseleave', handleLeave);
    window.addEventListener('blur', handleLeave);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('mouseleave', handleLeave);
      window.removeEventListener('blur', handleLeave);
    };
  }, []);

  return (
    <>
      {/* Instant GPU-locked center dot */}
      <div
        ref={dotRef}
        aria-hidden="true"
        className="fixed top-0 left-0 pointer-events-none z-[99999] w-2 h-2 rounded-full bg-orange-400 shadow-[0_0_8px_rgba(249,115,22,0.85)] opacity-0 will-change-transform"
        style={{ transform: 'translate3d(-100px, -100px, 0)' }}
      />

      {/* Smooth frame-rate independent outer ring */}
      <div
        ref={ringRef}
        aria-hidden="true"
        className="fixed top-0 left-0 pointer-events-none z-[99998] w-8 h-8 rounded-full border border-orange-500/55 opacity-0 will-change-transform transition-[border-color,background-color,opacity] duration-150 ease-out"
        style={{ transform: 'translate3d(-100px, -100px, 0)' }}
      />
    </>
  );
};
