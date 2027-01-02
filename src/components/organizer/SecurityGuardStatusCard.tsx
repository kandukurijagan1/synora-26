import React, { useEffect, useMemo, useState } from 'react';
import {
  Shield,
  ShieldCheck,
  Send,
  CheckCircle2,
  AlertTriangle,
  Info,
  RefreshCw,
  Database,
  Monitor,
  Download,
  Trash2,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '../../services/supabaseClient';
import { SecurityPostureSnapshot, fetchSecurityPosture } from '../../services/platformService';
import {
  GuardEventEntry,
  clearBrowserGuardEvents,
  exportBrowserGuardCsv,
  getBrowserGuardEvents,
  getBrowserGuardStats,
  subscribeBrowserGuard,
} from '../../utils/browserSecurityGuard';

interface SecurityGuardStatusCardProps {
  alertsActive: boolean;
  unackedAlerts: number;
}

type LayerStatus = 'active' | 'configured' | 'pending';
type GuardFilter = 'all' | 'logins' | 'blocked' | 'http' | 'tamper';

interface GuardLayer {
  name: string;
  detail: string;
  status: LayerStatus;
}

export const SecurityGuardStatusCard: React.FC<SecurityGuardStatusCardProps> = ({
  alertsActive,
  unackedAlerts,
}) => {
  const [pinging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [posture, setPosture] = useState<SecurityPostureSnapshot | null>(null);
  const [loadingPosture, setLoadingPosture] = useState(false);
  const [guardEvents, setGuardEvents] = useState<GuardEventEntry[]>(() => getBrowserGuardEvents());
  const [guardFilter, setGuardFilter] = useState<GuardFilter>('all');

  const loadPosture = async () => {
    setLoadingPosture(true);
    try {
      setPosture(await fetchSecurityPosture());
    } finally {
      setLoadingPosture(false);
    }
  };

  useEffect(() => {
    void loadPosture();
    const unsub = subscribeBrowserGuard(() => {
      setGuardEvents(getBrowserGuardEvents());
    });
    return unsub;
  }, []);

  const stats = useMemo(() => getBrowserGuardStats(10 * 60 * 1000), [guardEvents]);

  const filteredEvents = useMemo(() => {
    return guardEvents.filter((e) => {
      if (guardFilter === 'logins') {
        return (
          e.type === 'LOGIN_ATTEMPT' ||
          e.type === 'LOGIN_SUCCESS' ||
          e.type === 'OTP_REQUEST' ||
          e.type === 'OTP_VERIFIED' ||
          e.type === 'LOGOUT' ||
          e.type === 'IDLE_LOCK' ||
          e.type === 'CROSS_TAB_LOGOUT'
        );
      }
      if (guardFilter === 'blocked') {
        return e.type === 'LOGIN_DENIED' || e.type === 'BRUTE_FORCE_WARNING';
      }
      if (guardFilter === 'http') {
        return (
          e.type === 'HTTP_UNAUTHORIZED' ||
          e.type === 'HTTP_FORBIDDEN' ||
          e.type === 'HTTP_RATE_LIMITED'
        );
      }
      if (guardFilter === 'tamper') {
        return (
          e.type === 'STORAGE_TAMPER_BLOCKED' ||
          e.type === 'UNSAFE_REDIRECT_BLOCKED' ||
          e.type === 'CSP_VIOLATION' ||
          e.type === 'IDENTITY_MISMATCH' ||
          e.type === 'INSECURE_CONTEXT'
        );
      }
      return true;
    });
  }, [guardEvents, guardFilter]);

  const handleExportGuardCsv = () => {
    const csv = exportBrowserGuardCsv();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `synora-browser-guard-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const dbPostureClean = Boolean(
    posture?.ok &&
      posture.tablesMissingRls === 0 &&
      posture.permissiveAllPolicies === 0 &&
      posture.definerWithoutSearchPath === 0 &&
      posture.teamsInsertPolicyCount === 1 &&
      posture.anonWriteGrants === 0 &&
      posture.auditLogsImmutable &&
      posture.securityAlertsImmutable
  );

  const layers: GuardLayer[] = [
    {
      name: 'Main Browser Security Guard',
      detail: 'Live watchdog: logins, OTP, fetch 401/403/429, CSP violations, storage & redirect tamper',
      status: stats.bruteForceActive ? 'pending' : 'active',
    },
    {
      name: 'Headers & CSP Shield',
      detail: 'CSP, HSTS, X-Frame-Options DENY, CORP same-origin, nosniff, Permissions-Policy',
      status: 'active',
    },
    {
      name: 'Identity & Cross-Tab Guard',
      detail: 'Verified JWT + live organizer_access + 10m idle lock + cross-tab sign-out sync',
      status: 'active',
    },
    {
      name: 'Closed-Event Bot & Spam Shield',
      detail: 'Unknown Organizer emails alerted + auto-blocked (3 tries / 10m); blocks bots on closed reg',
      status: 'configured',
    },
    {
      name: 'Edge Guard & Rate Limits',
      detail: 'no-store, bounded JSON, consume_rate_limit, alert hooks across all 7 Edge Functions',
      status: 'configured',
    },
    {
      name: 'DB RLS & Immutable Audit',
      detail: posture?.ok
        ? dbPostureClean
          ? 'Live DB PASS: 0 missing RLS, 0 anon writes, 1 teams INSERT policy'
          : `Live DB REVIEW: ${posture.tablesMissingRls} no-RLS, ${posture.permissiveAllPolicies} open ALL, ${posture.anonWriteGrants} anon writes`
        : alertsActive
          ? `Alerts RPC active (${unackedAlerts} unacked) · ${posture?.message || 'Apply Migration 046 for live scan'}`
          : 'Apply Migration 044/046 to enable immutable alerts & live DB posture scan',
      status: posture?.ok ? (dbPostureClean ? 'active' : 'pending') : alertsActive ? 'active' : 'pending',
    },
    {
      name: 'Emergency Lockdown Gate',
      detail: posture?.ok
        ? posture.lockdownActive
          ? 'LOCKDOWN ACTIVE — non-admin mutations frozen'
          : 'Standby (typed LOCKDOWN / UNLOCK control below)'
        : 'Typed LOCKDOWN / UNLOCK server-side mutation freeze (controls below)',
      status: alertsActive ? 'active' : 'pending',
    },
    {
      name: 'Telegram Escalation (Optional)',
      detail: 'Secondary phone push via telegram-security-guard when away from the desk',
      status: 'configured',
    },
  ];

  const handlePingGuard = async () => {
    setPinging(true);
    setPingResult(null);
    try {
      const supabaseUrl = String(import.meta.env?.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
      const anonKey = String(import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
      if (!isSupabaseConfigured || !supabase || !supabaseUrl || !anonKey) {
        setPingResult({ ok: false, message: 'Supabase is not configured in this build.' });
        return;
      }
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) {
        setPingResult({ ok: false, message: 'No active admin JWT session found. Sign in again.' });
        return;
      }
      const res = await fetch(`${supabaseUrl}/functions/v1/telegram-security-guard`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ action: 'heartbeat' }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; delivered?: boolean; error?: string };
      if (res.ok && json.delivered) {
        setPingResult({ ok: true, message: 'Guard heartbeat delivered to your Telegram chat.' });
      } else if (res.status === 404) {
        setPingResult({
          ok: false,
          message: 'telegram-security-guard is not deployed yet. Follow docs/TELEGRAM_SECURITY_GUARD_SETUP.md.',
        });
      } else {
        setPingResult({
          ok: false,
          message: json.error || `Heartbeat failed (HTTP ${res.status}). Check Edge Function secrets.`,
        });
      }
    } catch {
      setPingResult({ ok: false, message: 'Network error reaching telegram-security-guard.' });
    } finally {
      setPinging(false);
    }
  };

  return (
    <div className="space-y-4 bg-slate-900/70 border border-cyan-500/30 rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-cyan-400" />
          <h4 className="text-white font-semibold text-sm">SYNORA Main Security Guard (Browser + Edge + DB)</h4>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loadingPosture}
            onClick={() => void loadPosture()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingPosture ? 'animate-spin' : ''}`} />
            Scan DB
          </button>
          <button
            type="button"
            disabled={pinging}
            onClick={() => void handlePingGuard()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/40 text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            {pinging ? 'Pinging...' : 'Ping Telegram'}
          </button>
        </div>
      </div>

      {/* Live Browser Guard Counters (works even without Telegram) */}
      <div className="space-y-2 bg-slate-950/70 border border-slate-800 rounded-xl p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Monitor className="w-3.5 h-3.5 text-emerald-400" />
            <span>Live Browser Activity Monitor (Last 10 min · This Browser)</span>
            {stats.bruteForceActive && (
              <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-mono uppercase">
                Brute-force alert
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleExportGuardCsv}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] cursor-pointer"
            >
              <Download className="w-3 h-3" />
              CSV
            </button>
            <button
              type="button"
              onClick={clearBrowserGuardEvents}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Clear
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
          <div className="bg-slate-900/80 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            Logins OK: <strong className="text-emerald-300">{stats.loginsOk}</strong>
          </div>
          <div className="bg-slate-900/80 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            Denied: <strong className={stats.loginsDenied === 0 ? 'text-slate-200' : 'text-amber-300'}>{stats.loginsDenied}</strong>
          </div>
          <div className="bg-slate-900/80 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            401/403: <strong className={stats.httpAuthErrors === 0 ? 'text-slate-200' : 'text-rose-300'}>{stats.httpAuthErrors}</strong>
          </div>
          <div className="bg-slate-900/80 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            429 Limit: <strong className={stats.httpRateLimited === 0 ? 'text-slate-200' : 'text-amber-300'}>{stats.httpRateLimited}</strong>
          </div>
          <div className="bg-slate-900/80 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            Tamper/CSP: <strong className={stats.tamperOrCsp === 0 ? 'text-emerald-300' : 'text-rose-300'}>{stats.tamperOrCsp}</strong>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 text-[10px]">
          {(
            [
              ['all', 'All'],
              ['logins', 'Logins & OTP'],
              ['blocked', 'Denied'],
              ['http', 'HTTP 401/403/429'],
              ['tamper', 'Tamper & CSP'],
            ] as Array<[GuardFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setGuardFilter(key)}
              className={`px-2 py-0.5 rounded border cursor-pointer ${
                guardFilter === key
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40 font-semibold'
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="max-h-48 overflow-y-auto divide-y divide-slate-800/80 border border-slate-800 rounded-lg bg-slate-900/40">
          {filteredEvents.length === 0 ? (
            <div className="px-3 py-3 text-center text-[11px] text-slate-500">
              No matching browser guard events yet.
            </div>
          ) : (
            filteredEvents.slice(0, 30).map((e) => (
              <div key={e.id} className="px-2.5 py-1.5 text-[11px] flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`font-mono uppercase text-[9px] px-1 py-0.5 rounded ${
                        e.severity === 'critical' || e.severity === 'high'
                          ? 'bg-rose-500/20 text-rose-300'
                          : e.severity === 'warning'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {e.type}
                    </span>
                    <span className="text-slate-200 break-words">{e.detail}</span>
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {e.actor} · {e.source}
                  </div>
                </div>
                <span className="text-[10px] text-slate-500 font-mono shrink-0">
                  {new Date(e.ts).toLocaleTimeString('en-IN')}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {posture?.ok && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span className="text-slate-300">No-RLS: <strong className={posture.tablesMissingRls === 0 ? 'text-emerald-300' : 'text-rose-300'}>{posture.tablesMissingRls}</strong></span>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            Anon Writes: <strong className={posture.anonWriteGrants === 0 ? 'text-emerald-300' : 'text-rose-300'}>{posture.anonWriteGrants}</strong>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            Audit Imm.: <strong className={posture.auditLogsImmutable && posture.securityAlertsImmutable ? 'text-emerald-300' : 'text-amber-300'}>{posture.auditLogsImmutable && posture.securityAlertsImmutable ? 'YES' : 'CHECK'}</strong>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-300">
            Crit Alerts: <strong className={posture.unackedCriticalAlerts === 0 ? 'text-emerald-300' : 'text-rose-300'}>{posture.unackedCriticalAlerts}</strong> · 24h: {posture.alertsLast24h}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
        {layers.map((layer) => (
          <div
            key={layer.name}
            className="flex items-start gap-2 bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2"
          >
            {layer.status === 'active' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
            ) : layer.status === 'pending' ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <Info className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-white font-medium">{layer.name}</span>
                <span
                  className={`text-[9px] uppercase font-mono px-1.5 py-0.5 rounded ${
                    layer.status === 'active'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : layer.status === 'pending'
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-cyan-500/15 text-cyan-300'
                  }`}
                >
                  {layer.status}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">{layer.detail}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5 text-slate-500 shrink-0" />
        <span>
          <strong className="text-slate-300">Note:</strong> Browser monitoring gives instant local visibility with or without Telegram; server JWT checks, RLS, and Migrations 044–046 remain the final security wall.
        </span>
      </div>

      {pingResult && (
        <div
          className={`px-3 py-2 rounded-lg text-xs border ${
            pingResult.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
          }`}
        >
          {pingResult.message}
        </div>
      )}
    </div>
  );
};
