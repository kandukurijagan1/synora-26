/**
 * SYNORA-26 — Intelligent Client-Side Traffic Controller
 * Zero-cost (₹0/mo), dependency-free module implementing:
 *   1. Priority-based request scheduling (P0 Critical -> P3 Background)
 *      with bounded queue limits and aging-based starvation prevention.
 *   2. Dependency circuit breakers (closed -> open -> half-open -> closed)
 *      for `apps_script`, `realtime`, and `supabase_read`.
 *   3. Adaptive traffic state machine (normal | elevated | heavy | overloaded)
 *      driven strictly by measured rolling latency, error rate, and 429 rate.
 *   4. Zero-PII in-memory telemetry for the Organizer SystemHealthPanel.
 *
 * SECURITY: Never caches private data, never bypasses server validation,
 * and never fakes success when Supabase rejects or is unavailable.
 */

export type RequestPriority = 0 | 1 | 2 | 3;
export type TrafficMode = 'normal' | 'elevated' | 'heavy' | 'overloaded';
export type CircuitDependency = 'apps_script' | 'realtime' | 'supabase_read';
export type CircuitState = 'closed' | 'open' | 'half_open';

export interface TelemetrySample {
  ts: number;
  op: string;
  priority: RequestPriority;
  durationMs: number;
  ok: boolean;
  statusCode?: number;
  rateLimited?: boolean;
}

export interface CircuitSnapshot {
  dependency: CircuitDependency;
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
  cooldownRemainingMs: number;
  lastErrorAt: number | null;
  lastSuccessAt: number | null;
}

export interface TrafficSnapshot {
  mode: TrafficMode;
  pollingMultiplier: number;
  pauseBackground: boolean;
  sampleCount: number;
  successRatePct: number;
  errorCount: number;
  rateLimitedCount: number;
  p50Ms: number;
  p95Ms: number;
  inFlightByPriority: Record<RequestPriority, number>;
  queueDepthByPriority: Record<RequestPriority, number>;
  totalDropped: number;
  realtimeStatus: 'SUBSCRIBED' | 'DISCONNECTED' | 'UNUSED';
  lastSyncOkAt: number | null;
  circuits: CircuitSnapshot[];
}

interface QueuedTask<T> {
  priority: RequestPriority;
  enqueuedAt: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

const MAX_SAMPLES = 120;
const SAMPLE_WINDOW_MS = 60_000;
const MAX_QUEUE_PER_PRIORITY: Record<RequestPriority, number> = {
  0: 60,
  1: 50,
  2: 40,
  3: 40,
};
const AGING_PROMOTION_MS = 15_000;

interface InternalCircuit {
  state: CircuitState;
  consecutiveFailures: number;
  failureThreshold: number;
  cooldownMs: number;
  openedAt: number | null;
  halfOpenInFlight: boolean;
  lastErrorAt: number | null;
  lastSuccessAt: number | null;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export class TrafficController {
  private samples: TelemetrySample[] = [];
  private queues: Record<RequestPriority, Array<QueuedTask<any>>> = {
    0: [],
    1: [],
    2: [],
    3: [],
  };
  private inFlight: Record<RequestPriority, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  private totalDropped = 0;
  private realtimeStatus: 'SUBSCRIBED' | 'DISCONNECTED' | 'UNUSED' = 'UNUSED';
  private lastSyncOkAt: number | null = null;
  private listeners = new Set<() => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  private circuits: Record<CircuitDependency, InternalCircuit> = {
    apps_script: {
      state: 'closed',
      consecutiveFailures: 0,
      failureThreshold: 3,
      cooldownMs: 60_000,
      openedAt: null,
      halfOpenInFlight: false,
      lastErrorAt: null,
      lastSuccessAt: null,
    },
    realtime: {
      state: 'closed',
      consecutiveFailures: 0,
      failureThreshold: 3,
      cooldownMs: 30_000,
      openedAt: null,
      halfOpenInFlight: false,
      lastErrorAt: null,
      lastSuccessAt: null,
    },
    supabase_read: {
      state: 'closed',
      consecutiveFailures: 0,
      failureThreshold: 5,
      cooldownMs: 15_000,
      openedAt: null,
      halfOpenInFlight: false,
      lastErrorAt: null,
      lastSuccessAt: null,
    },
  };

  private emit(): void {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.listeners.forEach((cb) => {
        try { cb(); } catch {}
      });
    }, 250);
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public recordSample(sample: Omit<TelemetrySample, 'ts'> & { ts?: number }): void {
    const now = sample.ts ?? Date.now();
    this.samples.push({
      ts: now,
      op: sample.op.slice(0, 48),
      priority: sample.priority,
      durationMs: Math.max(0, sample.durationMs),
      ok: sample.ok,
      statusCode: sample.statusCode,
      rateLimited: Boolean(sample.rateLimited || sample.statusCode === 429),
    });
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    }
    this.pruneOldSamples(now);
    this.emit();
  }

  private pruneOldSamples(now = Date.now()): void {
    const cutoff = now - SAMPLE_WINDOW_MS;
    let firstValid = 0;
    while (firstValid < this.samples.length && this.samples[firstValid].ts < cutoff) {
      firstValid++;
    }
    if (firstValid > 0) this.samples.splice(0, firstValid);
  }

  public setRealtimeHealth(status: 'SUBSCRIBED' | 'DISCONNECTED' | 'UNUSED'): void {
    this.realtimeStatus = status;
    if (status === 'SUBSCRIBED') this.reportCircuitSuccess('realtime');
    else if (status === 'DISCONNECTED') this.reportCircuitFailure('realtime');
    this.emit();
  }

  public markSyncSuccess(ts = Date.now()): void {
    this.lastSyncOkAt = ts;
    this.emit();
  }

  public canCallCircuit(dep: CircuitDependency, now = Date.now()): boolean {
    const c = this.circuits[dep];
    if (c.state === 'closed') return true;
    if (c.state === 'open') {
      if (c.openedAt !== null && now - c.openedAt >= c.cooldownMs) {
        c.state = 'half_open';
        c.halfOpenInFlight = true;
        this.emit();
        return true;
      }
      return false;
    }
    // half_open allows only one single probe request at a time
    if (!c.halfOpenInFlight) {
      c.halfOpenInFlight = true;
      return true;
    }
    return false;
  }

  public reportCircuitSuccess(dep: CircuitDependency, now = Date.now()): void {
    const c = this.circuits[dep];
    c.state = 'closed';
    c.consecutiveFailures = 0;
    c.openedAt = null;
    c.halfOpenInFlight = false;
    c.lastSuccessAt = now;
    if (dep === 'apps_script') this.lastSyncOkAt = now;
    this.emit();
  }

  public reportCircuitFailure(dep: CircuitDependency, now = Date.now()): void {
    const c = this.circuits[dep];
    c.consecutiveFailures++;
    c.lastErrorAt = now;
    c.halfOpenInFlight = false;
    if (c.state === 'half_open' || c.consecutiveFailures >= c.failureThreshold) {
      c.state = 'open';
      c.openedAt = now;
    }
    this.emit();
  }

  public getTrafficMode(now = Date.now()): TrafficMode {
    this.pruneOldSamples(now);
    const n = this.samples.length;
    if (n < 5) return 'normal';
    const durations = this.samples.map((s) => s.durationMs).sort((a, b) => a - b);
    const p95 = percentile(durations, 95);
    const errors = this.samples.filter((s) => !s.ok).length;
    const rateLimited = this.samples.filter((s) => s.rateLimited).length;
    const errRate = errors / n;
    const rlRate = rateLimited / n;

    if (errRate >= 0.25 || rlRate >= 0.15 || p95 >= 4500) return 'overloaded';
    if (errRate >= 0.10 || rlRate >= 0.05 || p95 >= 2500) return 'heavy';
    if (errRate >= 0.03 || p95 >= 1200) return 'elevated';
    return 'normal';
  }

  public getPollingMultiplier(now = Date.now()): number {
    const mode = this.getTrafficMode(now);
    if (mode === 'overloaded') return 3.5;
    if (mode === 'heavy') return 2.5;
    if (mode === 'elevated') return 1.5;
    return 1;
  }

  public shouldPauseBackground(now = Date.now()): boolean {
    const mode = this.getTrafficMode(now);
    return mode === 'heavy' || mode === 'overloaded';
  }

  private getConcurrencyCap(priority: RequestPriority): number {
    const mode = this.getTrafficMode();
    if (priority === 0) return 10;
    if (priority === 1) return mode === 'overloaded' ? 3 : 6;
    if (priority === 2) return mode === 'overloaded' ? 2 : mode === 'heavy' ? 3 : 5;
    return mode === 'overloaded' ? 0 : mode === 'heavy' ? 1 : 2;
  }

  private getTotalInFlight(): number {
    return this.inFlight[0] + this.inFlight[1] + this.inFlight[2] + this.inFlight[3];
  }

  public schedule<T>(
    priority: RequestPriority,
    fn: () => Promise<T>,
    options?: { circuit?: CircuitDependency; op?: string }
  ): Promise<T> {
    if (options?.circuit && !this.canCallCircuit(options.circuit)) {
      this.totalDropped++;
      this.emit();
      return Promise.reject(new Error(`CIRCUIT_OPEN:${options.circuit}`));
    }

    const q = this.queues[priority];
    if (q.length >= MAX_QUEUE_PER_PRIORITY[priority]) {
      this.totalDropped++;
      this.emit();
      return Promise.reject(new Error(`QUEUE_FULL:P${priority}`));
    }

    return new Promise<T>((resolve, reject) => {
      q.push({
        priority,
        enqueuedAt: Date.now(),
        run: async () => {
          const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
          try {
            const val = await fn();
            const dt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
            if (options?.circuit) this.reportCircuitSuccess(options.circuit);
            if (options?.op) {
              this.recordSample({ op: options.op, priority, durationMs: dt, ok: true });
            }
            return val;
          } catch (err) {
            const dt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
            if (options?.circuit) this.reportCircuitFailure(options.circuit);
            if (options?.op) {
              const msg = String((err as any)?.message || '');
              const is429 = msg.includes('429') || msg.includes('RATE_LIMITED');
              this.recordSample({ op: options.op, priority, durationMs: dt, ok: false, rateLimited: is429 });
            }
            throw err;
          }
        },
        resolve,
        reject,
      });
      this.pump();
    });
  }

  private pump(): void {
    const now = Date.now();
    const GLOBAL_MAX = 14;

    while (this.getTotalInFlight() < GLOBAL_MAX) {
      // Pick highest effective priority with starvation-preventing aging for long-waiting tasks
      let chosen: RequestPriority | null = null;
      let bestScore = Infinity;

      for (const p of [0, 1, 2, 3] as RequestPriority[]) {
        const q = this.queues[p];
        if (q.length === 0) continue;
        const cap = this.getConcurrencyCap(p);
        if (this.inFlight[p] >= cap && !(p === 3 && now - q[0].enqueuedAt >= AGING_PROMOTION_MS && this.inFlight[3] === 0)) {
          continue;
        }
        const waitedMs = now - q[0].enqueuedAt;
        const agedBoost = waitedMs >= AGING_PROMOTION_MS ? 2 : 0;
        const effectivePriority = Math.max(0, p - agedBoost);
        if (effectivePriority < bestScore) {
          bestScore = effectivePriority;
          chosen = p;
        }
      }

      if (chosen === null) break;
      const task = this.queues[chosen].shift();
      if (!task) break;
      this.inFlight[chosen]++;

      void task
        .run()
        .then(task.resolve, task.reject)
        .finally(() => {
          this.inFlight[chosen!] = Math.max(0, this.inFlight[chosen!] - 1);
          this.emit();
          this.pump();
        });
    }
  }

  public resetForTests(): void {
    this.samples = [];
    this.queues = { 0: [], 1: [], 2: [], 3: [] };
    this.inFlight = { 0: 0, 1: 0, 2: 0, 3: 0 };
    this.totalDropped = 0;
    this.realtimeStatus = 'UNUSED';
    this.lastSyncOkAt = null;
    (Object.keys(this.circuits) as CircuitDependency[]).forEach((k) => {
      this.circuits[k].state = 'closed';
      this.circuits[k].consecutiveFailures = 0;
      this.circuits[k].openedAt = null;
      this.circuits[k].halfOpenInFlight = false;
      this.circuits[k].lastErrorAt = null;
      this.circuits[k].lastSuccessAt = null;
    });
  }

  public getSnapshot(now = Date.now()): TrafficSnapshot {
    this.pruneOldSamples(now);
    const n = this.samples.length;
    const durations = this.samples.map((s) => s.durationMs).sort((a, b) => a - b);
    const errors = this.samples.filter((s) => !s.ok).length;
    const rateLimited = this.samples.filter((s) => s.rateLimited).length;
    const mode = this.getTrafficMode(now);

    const circuits: CircuitSnapshot[] = (Object.keys(this.circuits) as CircuitDependency[]).map((dep) => {
      const c = this.circuits[dep];
      const rem = c.state === 'open' && c.openedAt !== null ? Math.max(0, c.cooldownMs - (now - c.openedAt)) : 0;
      return {
        dependency: dep,
        state: c.state,
        consecutiveFailures: c.consecutiveFailures,
        openedAt: c.openedAt,
        cooldownRemainingMs: rem,
        lastErrorAt: c.lastErrorAt,
        lastSuccessAt: c.lastSuccessAt,
      };
    });

    return {
      mode,
      pollingMultiplier: this.getPollingMultiplier(now),
      pauseBackground: this.shouldPauseBackground(now),
      sampleCount: n,
      successRatePct: n > 0 ? Number((((n - errors) / n) * 100).toFixed(1)) : 100,
      errorCount: errors,
      rateLimitedCount: rateLimited,
      p50Ms: Number(percentile(durations, 50).toFixed(0)),
      p95Ms: Number(percentile(durations, 95).toFixed(0)),
      inFlightByPriority: { ...this.inFlight },
      queueDepthByPriority: {
        0: this.queues[0].length,
        1: this.queues[1].length,
        2: this.queues[2].length,
        3: this.queues[3].length,
      },
      totalDropped: this.totalDropped,
      realtimeStatus: this.realtimeStatus,
      lastSyncOkAt: this.lastSyncOkAt,
      circuits,
    };
  }
}

export const trafficController = new TrafficController();
