import React, { useState } from 'react';
import { Shield, ShieldCheck, Send, CheckCircle2, AlertTriangle, Info } from 'lucide-react';
import { supabase, isSupabaseConfigured } from '../../services/supabaseClient';

interface SecurityGuardStatusCardProps {
  alertsActive: boolean;
  unackedAlerts: number;
}

type LayerStatus = 'active' | 'configured' | 'pending';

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

  const layers: GuardLayer[] = [
    {
      name: 'Headers & CSP Shield',
      detail: 'Strict CSP, HSTS, X-Frame-Options DENY, nosniff, Permissions-Policy',
      status: 'active',
    },
    {
      name: 'Identity & Role Binding',
      detail: 'Verified Firebase/Supabase JWT checked against live organizer_access',
      status: 'active',
    },
    {
      name: 'Closed-Event Bot Shield',
      detail: 'Blocks unregistered Google accounts with 403 before quota/OAuth calls',
      status: 'configured',
    },
    {
      name: 'Edge Guard & Rate Limits',
      detail: 'no-store, bounded JSON, consume_rate_limit, alert hooks across all 7 Edge Functions',
      status: 'configured',
    },
    {
      name: 'DB RLS & Immutable Alerts',
      detail: alertsActive
        ? `Live RPC active (${unackedAlerts} unacknowledged alert${unackedAlerts === 1 ? '' : 's'})`
        : 'Apply Migration 044 to enable immutable security alerts & lockdown RPCs',
      status: alertsActive ? 'active' : 'pending',
    },
    {
      name: 'Emergency Lockdown Gate',
      detail: 'Typed LOCKDOWN / UNLOCK server-side mutation freeze (controls below)',
      status: alertsActive ? 'active' : 'pending',
    },
    {
      name: 'Telegram Live Escalation',
      detail: 'Instant redacted alerts via telegram-security-guard Edge Function',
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
    <div className="space-y-3 bg-slate-900/70 border border-cyan-500/30 rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-cyan-400" />
          <h4 className="text-white font-semibold text-sm">Full-Stack Security Guard (7 Layers)</h4>
        </div>
        <button
          type="button"
          disabled={pinging}
          onClick={() => void handlePingGuard()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/40 text-xs font-semibold cursor-pointer disabled:opacity-50"
        >
          <Send className="w-3.5 h-3.5" />
          {pinging ? 'Pinging...' : 'Ping Telegram Guard'}
        </button>
      </div>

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
          <strong className="text-slate-300">Note:</strong> “Configured” items depend on deploying updated Edge Functions and secrets; run{' '}
          <code className="font-mono text-cyan-300">npm run security:check</code> before every release.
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
