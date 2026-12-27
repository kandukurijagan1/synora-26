import React, { useEffect, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { EventAnnouncement, fetchActiveAnnouncements } from '../../services/supabaseApi';
import { trafficController } from '../../utils/trafficController';

/**
 * High-concurrency broadcast banner (0 WebSockets).
 * Uses shared 45s TTL cache + in-flight dedup + jittered visibility-aware refresh
 * so 500–5,000+ public visitors never exhaust Supabase Realtime connections.
 */
export const LiveAnnouncementBanner: React.FC = () => {
  const [latest, setLatest] = useState<EventAnnouncement | null>(null);

  useEffect(() => {
    let active = true;
    let timerId: number | undefined;

    const load = async (force = false) => {
      const list = await fetchActiveAnnouncements(force);
      if (active) setLatest(list[0] ?? null);
    };

    const scheduleNext = () => {
      // Jittered 55–75s window scaled by adaptive traffic multiplier prevents synchronized spikes
      const mult = trafficController.getPollingMultiplier();
      const delayMs = Math.round((55_000 + Math.floor(Math.random() * 20_000)) * mult);
      timerId = window.setTimeout(() => {
        if (!document.hidden) void load(false);
        scheduleNext();
      }, delayMs);
    };

    const onVisibility = () => {
      if (!document.hidden) void load(false);
    };

    void load(false);
    scheduleNext();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  if (!latest) return null;

  const colorClasses =
    latest.level === 'urgent'
      ? 'bg-rose-950/80 border-rose-500/50 text-rose-200'
      : latest.level === 'warning'
      ? 'bg-amber-950/80 border-amber-500/50 text-amber-200'
      : 'bg-cyan-950/80 border-cyan-500/40 text-cyan-100';

  return (
    <div className={`border rounded-xl px-4 py-2.5 flex items-center gap-3 text-xs sm:text-sm ${colorClasses}`}>
      <Megaphone className="w-4 h-4 shrink-0 animate-pulse" />
      <div className="flex-1">
        <span className="font-bold mr-1.5">{latest.title}:</span>
        <span>{latest.message}</span>
      </div>
    </div>
  );
};
