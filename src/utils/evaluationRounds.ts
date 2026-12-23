import { EvaluationRoundConfig, EvaluationRoundId, TeamTicket } from '../types';
import { JudgeScoreEntry } from '../services/supabaseApi';

export const MIN_EVALUATION_ROUNDS = 1;
export const MAX_EVALUATION_ROUNDS = 10;

export const DEFAULT_EVALUATION_ROUNDS: EvaluationRoundConfig[] = [
  {
    id: 'round1',
    label: 'Round 1',
    subtitle: 'Ideation & Screening',
    weight: 20,
    active: true,
    shortlistedTeamIds: [],
  },
  {
    id: 'round2',
    label: 'Round 2',
    subtitle: 'Prototype & Mid-Review',
    weight: 30,
    active: false,
    shortlistedTeamIds: [],
  },
  {
    id: 'round3',
    label: 'Round 3',
    subtitle: 'Grand Finale Pitch',
    weight: 50,
    active: false,
    shortlistedTeamIds: [],
  },
];

export function extractRoundNumber(raw?: string | null): number {
  const clean = String(raw || '').trim().toLowerCase();
  const match = clean.match(/^(?:round|r)[-_]?([1-9]\d*)$/);
  return match ? Number(match[1]) : 1;
}

export function normalizeEvaluationRound(raw?: string | null): EvaluationRoundId {
  return `round${extractRoundNumber(raw)}` as EvaluationRoundId;
}

export function normalizeEvaluationRounds(raw?: unknown): EvaluationRoundConfig[] {
  const arr = Array.isArray(raw) ? raw : [];
  if (arr.length === 0) {
    return DEFAULT_EVALUATION_ROUNDS.map((r) => ({ ...r, shortlistedTeamIds: [] }));
  }

  const seen = new Set<EvaluationRoundId>();
  const normalized: EvaluationRoundConfig[] = [];

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, any>;
    const id = normalizeEvaluationRound(rec.id);
    if (seen.has(id)) continue;
    seen.add(id);

    const num = extractRoundNumber(id);
    const weightRaw = Number(rec.weight);
    const weight =
      Number.isFinite(weightRaw) && weightRaw >= 0 && weightRaw <= 100
        ? Math.round(weightRaw)
        : 0;
    const ids = Array.isArray(rec.shortlistedTeamIds)
      ? Array.from(
          new Set(
            rec.shortlistedTeamIds
              .map((tid: unknown) => String(tid || '').trim().toUpperCase())
              .filter(Boolean)
          )
        )
      : [];

    normalized.push({
      id,
      label: String(rec.label || `Round ${num}`).trim().slice(0, 32) || `Round ${num}`,
      subtitle:
        String(rec.subtitle || (num === 1 ? 'Screening' : `Stage ${num} Evaluation`))
          .trim()
          .slice(0, 60) || `Stage ${num} Evaluation`,
      weight,
      active: Boolean(rec.active),
      shortlistedTeamIds: ids,
    });
    if (normalized.length >= MAX_EVALUATION_ROUNDS) break;
  }

  if (normalized.length === 0) {
    return DEFAULT_EVALUATION_ROUNDS.map((r) => ({ ...r, shortlistedTeamIds: [] }));
  }

  return normalized.sort((a, b) => extractRoundNumber(a.id) - extractRoundNumber(b.id));
}

export function createNextRound(existing: EvaluationRoundConfig[]): EvaluationRoundConfig {
  const maxNum = existing.reduce((m, r) => Math.max(m, extractRoundNumber(r.id)), 0);
  const nextNum = maxNum + 1;
  const presets: Record<number, string> = {
    1: 'Ideation & Screening',
    2: 'Prototype & Mid-Review',
    3: 'Semi-Final Review',
    4: 'Grand Finale Pitch',
    5: 'Final Jury Tie-Breaker',
  };
  return {
    id: `round${nextNum}` as EvaluationRoundId,
    label: `Round ${nextNum}`,
    subtitle: presets[nextNum] || `Stage ${nextNum} Evaluation`,
    weight: 0,
    active: false,
    shortlistedTeamIds: [],
  };
}

export function rebalanceRoundWeights(rounds: EvaluationRoundConfig[]): EvaluationRoundConfig[] {
  if (rounds.length === 0) return rounds;
  const base = Math.floor(100 / rounds.length);
  const remainder = 100 - base * rounds.length;
  // Give rounding remainder to the final round (typically highest-stakes finale)
  return rounds.map((r, idx) => ({
    ...r,
    weight: idx === rounds.length - 1 ? base + remainder : base,
  }));
}

export function getRoundMeta(
  rounds: EvaluationRoundConfig[],
  roundId: EvaluationRoundId
): EvaluationRoundConfig {
  const norm = normalizeEvaluationRound(roundId);
  return (
    rounds.find((r) => r.id === norm) ||
    rounds[0] ||
    DEFAULT_EVALUATION_ROUNDS[0]
  );
}

export function getRoundDisplayName(
  rounds: EvaluationRoundConfig[],
  rawRound?: string | null
): string {
  const id = normalizeEvaluationRound(rawRound);
  const meta = getRoundMeta(rounds, id);
  return `${meta.label} · ${meta.subtitle}`;
}

export function getRoundShortLabel(round: EvaluationRoundConfig): string {
  return `R${extractRoundNumber(round.id)}`;
}

export function getRoundEligibleTeams(
  teams: TeamTicket[],
  roundId: EvaluationRoundId,
  rounds: EvaluationRoundConfig[]
): TeamTicket[] {
  const base = teams.filter((t) => Boolean(t.checkedIn && t.problemStatementLocked));
  const firstId = rounds[0]?.id || 'round1';
  if (roundId === firstId) return base;
  const meta = rounds.find((r) => r.id === roundId);
  if (!meta || !meta.shortlistedTeamIds || meta.shortlistedTeamIds.length === 0) {
    return base;
  }
  const set = new Set(meta.shortlistedTeamIds.map((id) => String(id || '').toUpperCase()).filter(Boolean));
  return base.filter((t) => set.has(String(t?.teamId || '').toUpperCase()));
}

export function round1Dec(val: number): number {
  return Math.round(val * 10) / 10;
}

export interface CumulativeTeamBreakdown {
  roundAverages: Record<string, number | null>;
  roundCounts: Record<string, number>;
  totalJudges: number;
  scoredRoundCount: number;
  weightedNormalized: number;
  weightedStrict: number;
}

export function computeMultiRoundCumulative(
  entriesForTeam: JudgeScoreEntry[],
  rounds: EvaluationRoundConfig[],
  globalScoredRoundIds?: Set<string>
): CumulativeTeamBreakdown {
  const activeRounds = rounds.length > 0 ? rounds : DEFAULT_EVALUATION_ROUNDS;
  const buckets: Record<string, number[]> = {};
  activeRounds.forEach((r) => {
    buckets[r.id] = [];
  });

  entriesForTeam.forEach((e) => {
    const rid = normalizeEvaluationRound(e.round);
    if (buckets[rid]) buckets[rid].push(e.totalScore);
  });

  const roundAverages: Record<string, number | null> = {};
  const roundCounts: Record<string, number> = {};
  let activeWeightSum = 0;
  let globalActiveWeightSum = 0;
  let totalWeightSum = 0;
  let weightedSum = 0;
  let scoredRoundCount = 0;
  let totalJudges = 0;
  let hasAnyPositiveWeight = false;

  activeRounds.forEach((r) => {
    const w = Math.max(0, Number(r.weight) || 0);
    if (w > 0) hasAnyPositiveWeight = true;
    totalWeightSum += w;
    if (globalScoredRoundIds && globalScoredRoundIds.has(r.id)) {
      globalActiveWeightSum += w;
    }
    const scores = buckets[r.id] || [];
    roundCounts[r.id] = scores.length;
    totalJudges += scores.length;
    if (scores.length > 0) {
      const rawAvg = scores.reduce((s, x) => s + x, 0) / scores.length;
      roundAverages[r.id] = round1Dec(rawAvg);
      activeWeightSum += w;
      weightedSum += rawAvg * w;
      scoredRoundCount += 1;
    } else {
      roundAverages[r.id] = null;
    }
  });

  const denom =
    globalScoredRoundIds && globalScoredRoundIds.size > 0
      ? globalActiveWeightSum
      : activeWeightSum;

  // Only fall back to equal mean when ALL configured rounds have weight 0
  const equalAvg =
    !hasAnyPositiveWeight && scoredRoundCount > 0
      ? round1Dec(
          Object.values(roundAverages)
            .filter((v): v is number => v !== null)
            .reduce((s, x) => s + x, 0) / scoredRoundCount
        )
      : 0;

  return {
    roundAverages,
    roundCounts,
    totalJudges,
    scoredRoundCount,
    weightedNormalized: hasAnyPositiveWeight
      ? (denom > 0 ? round1Dec(weightedSum / denom) : 0)
      : equalAvg,
    weightedStrict: hasAnyPositiveWeight
      ? (totalWeightSum > 0 ? round1Dec(weightedSum / totalWeightSum) : 0)
      : equalAvg,
  };
}
