import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw, ShieldAlert, CheckCircle2, AlertTriangle, Server } from 'lucide-react';
import { trafficController, TrafficSnapshot } from '../../utils/trafficController';
import {
  SystemHealthSnapshot,
  SystemUsageStats,
  fetchSystemHealthSnapshot,
  fetchSystemUsageStats,
  requeueFailedBackgroundJobs,
  requeueFailedSyncJobs,
} from '../../services/platformService';

const formatMb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export const SystemHealthPanel: React.FC = () => {
  const [traffic, setTraffic] = useState<TrafficSnapshot>(() => trafficController.getSnapshot());
  const [serverHealth, setServerHealth] = useState<SystemHealthSnapshot | null>(null);
  const [usage, setUsage] = useState<SystemUsageStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadServer = async (force = false) => {
    setLoading(true);
    const [h, u] = await Promise.all([
      fetchSystemHealthSnapshot(force),
      fetchSystemUsageStats(force),
    ]);
    setServerHealth(h);
    setUsage(u);
    setLoading(false);
  };

  useEffect(() => {
    const unsub = trafficController.subscribe(() => {
      setTraffic(trafficController.getSnapshot());
    });
    let disposed = false;
    let timerId: number | undefined;
    const schedule = () => {
      if (disposed) return;
      const delayMs = Math.round(30_000 * trafficController.getPollingMultiplier());
      timerId = window.setTimeout(() => {
        if (disposed) return;
        if (!document.hidden) void loadServer(false);
        schedule();
      }, delayMs);
    };
    void loadServer(false);
    schedule();
    return () => {
      disposed = true;
      unsub();
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, []);

  const handleRetryQueues = async () => {
    setRetrying(true);
    setNotice(null);
    const [syncRes, bgRes] = await Promise.all([
      requeueFailedSyncJobs(),
      requeueFailedBackgroundJobs(),
    ]);
    setNotice(`Requeued ${syncRes.requeued} registration sync job(s) and ${bgRes.requeued} background job(s).`);
    await loadServer(true);
    setRetrying(false);
  };

  const modeBadge =
    traffic.mode === 'overloaded'
      ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
      : traffic.mode === 'heavy'
        ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
        : traffic.mode === 'elevated'
          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
          : 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40';

  const totalFailedJobs =
    (serverHealth?.syncQueue.failedRetryable || 0) +
    (serverHealth?.syncQueue.deadLetter || 0) +
    (serverHealth?.backgroundJobs.failedRetryable || 0) +
    (serverHealth?.backgroundJobs.deadLetter || 0);

  return (
    <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-cyan-400" />
          <h4 className="text-sm font-semibold text-white">Live System Health & Traffic Control</h4>
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${modeBadge}`}>
            {traffic.mode} · {traffic.pollingMultiplier}x poll
          </span>
        </div>
        <div className="flex items-center gap-2">
          {totalFailedJobs > 0 && (
            <button
              type="button"
              disabled={retrying}
              onClick={() => void handleRetryQueues()}
              className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {retrying ? 'Requeueing...' : `Retry Failed (${totalFailedJobs})`}
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadServer(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs">
          {notice}
        </div>
      )}

      {/* Client-Measured Telemetry */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
          Client-Measured (This Browser Session · Last 60s)
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
            <div className="text-slate-400 text-[10px]">API Latency P50 / P95</div>
            <div className="text-white font-bold mt-0.5">{traffic.p50Ms}ms / {traffic.p95Ms}ms</div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
            <div className="text-slate-400 text-[10px]">Success / 429 / Err</div>
            <div className="text-white font-bold mt-0.5">
              {traffic.successRatePct}% · {traffic.rateLimitedCount} · {traffic.errorCount}
            </div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
            <div className="text-slate-400 text-[10px]">Queue Depth (P0–P3)</div>
            <div className="text-white font-bold mt-0.5">
              {traffic.queueDepthByPriority[0]}/{traffic.queueDepthByPriority[1]}/{traffic.queueDepthByPriority[2]}/{traffic.queueDepthByPriority[3]}
            </div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
            <div className="text-slate-400 text-[10px]">This Tab Realtime WS</div>
            <div className={`font-bold mt-0.5 ${traffic.realtimeStatus === 'SUBSCRIBED' ? 'text-emerald-300' : traffic.realtimeStatus === 'DISCONNECTED' ? 'text-amber-300' : 'text-slate-300'}`}>
              {traffic.realtimeStatus}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 mt-2 text-[11px]">
          {traffic.circuits.map((c) => (
            <span
              key={c.dependency}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${
                c.state === 'closed'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                  : c.state === 'half_open'
                    ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-200'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
              }`}
            >
              {c.state === 'closed' ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
              {c.dependency}: {c.state}
              {c.cooldownRemainingMs > 0 ? ` (${Math.ceil(c.cooldownRemainingMs / 1000)}s)` : ''}
            </span>
          ))}
          {traffic.lastSyncOkAt && (
            <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950/60 text-slate-300">
              Last Sync OK: {new Date(traffic.lastSyncOkAt).toLocaleTimeString()}
            </span>
          )}
        </div>
      </div>

      {/* Server-Measured Telemetry */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
          Server-Measured (Postgres RPC Snapshot)
        </div>
        {serverHealth?.ok ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
              <div className="text-slate-400 text-[10px]">Teams / Delegates</div>
              <div className="text-white font-bold mt-0.5">
                {serverHealth.totalTeams} / {serverHealth.totalDelegates}
              </div>
            </div>
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
              <div className="text-slate-400 text-[10px]">Reg Sync Queue</div>
              <div className="text-white font-bold mt-0.5">
                {serverHealth.syncQueue.pending} pend · {serverHealth.syncQueue.failedRetryable + serverHealth.syncQueue.deadLetter} fail
              </div>
            </div>
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
              <div className="text-slate-400 text-[10px]">Background Jobs</div>
              <div className="text-white font-bold mt-0.5">
                {serverHealth.backgroundJobs.pending} pend · {serverHealth.backgroundJobs.failedRetryable + serverHealth.backgroundJobs.deadLetter} fail
              </div>
            </div>
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
              <div className="text-slate-400 text-[10px]">24h Emails (Sent/Fail)</div>
              <div className="text-white font-bold mt-0.5">
                {serverHealth.emailLast24h.sent} / {serverHealth.emailLast24h.failed}
              </div>
            </div>
          </div>
        ) : (
          <div className="px-3 py-2 rounded-lg bg-slate-950/50 border border-slate-800 text-slate-400 text-xs flex items-center gap-2">
            <Server className="w-3.5 h-3.5" />
            <span>{serverHealth?.message || 'Apply Migration 031 in Supabase SQL Editor to enable server queue health metrics.'}</span>
          </div>
        )}
        {usage?.ok && (
          <div className="grid grid-cols-2 gap-2 text-xs mt-2">
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
              <div className="text-slate-400 text-[10px]">DB Size (Free Tier 500 MB)</div>
              <div className="text-white font-bold mt-0.5">{formatMb(usage.dbBytes)} / {formatMb(usage.dbLimitBytes)}</div>
            </div>
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2.5">
              <div className="text-slate-400 text-[10px]">Storage (Free Tier 1 GB)</div>
              <div className="text-white font-bold mt-0.5">{formatMb(usage.storageBytes)} / {formatMb(usage.storageLimitBytes)}</div>
            </div>
          </div>
        )}
      </div>

      {/* Explicitly Unavailable / Provider-Level Metrics */}
      <div className="px-3 py-2 rounded-lg bg-slate-950/40 border border-slate-800/80 text-[11px] text-slate-400 flex items-start gap-2">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-500" />
        <span>
          <strong className="text-slate-300">Unavailable in browser:</strong> Postgres CPU/RAM, Supavisor active pool connections, global Realtime WebSocket count across all tabs, and CDN monthly egress. View these directly in <strong className="text-slate-300">Supabase Dashboard → Reports</strong> and <strong className="text-slate-300">Netlify → Usage</strong>.
        </span>
      </div>
    </div>
  );
};
