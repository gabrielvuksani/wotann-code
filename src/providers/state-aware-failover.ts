import type { ProviderName } from "../core/types.js";
import type { FallbackEntry } from "./fallback-chain.js";
import { isForbiddenTrustLayerProvider } from "./fallback-chain.js";

export type LaneState = "active" | "rate_limited" | "exhausted" | "recovering";

export interface ProviderLaneSnapshot {
  readonly provider: ProviderName;
  readonly state: LaneState;
  readonly maxConcurrency: number;
  readonly currentConcurrency: number;
  readonly quotaResetAt?: number;
  readonly lastError?: string;
}

export interface FailoverDecision {
  readonly provider: ProviderName | null;
  readonly reason: "selected" | "all-exhausted" | "free-last-resort";
  readonly skipped: readonly ProviderName[];
}

export interface FailoverEvent {
  readonly name: "wotann.provider.failover";
  readonly timeUnixNano: number;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
}

export interface QuotaResumePlan {
  readonly resumeAt: number | null;
  readonly providers: readonly ProviderName[];
}

export function transitionProviderFailure(
  lane: ProviderLaneSnapshot,
  error: { readonly message: string; readonly rateLimited?: boolean; readonly quotaResetAt?: number },
  now: number = Date.now(),
): ProviderLaneSnapshot {
  if (error.rateLimited) {
    return {
      ...lane,
      state: "rate_limited",
      currentConcurrency: 0,
      quotaResetAt: error.quotaResetAt ?? lane.quotaResetAt ?? now + 60_000,
      lastError: error.message,
    };
  }
  return {
    ...lane,
    state: "exhausted",
    currentConcurrency: 0,
    lastError: error.message,
  };
}

export function transitionProviderSuccess(
  lane: ProviderLaneSnapshot,
  now: number = Date.now(),
): ProviderLaneSnapshot {
  const resetReached = lane.quotaResetAt === undefined || lane.quotaResetAt <= now;
  if (lane.state === "rate_limited" && !resetReached) return lane;
  return {
    ...lane,
    state: "active",
    currentConcurrency: restoreLaneConcurrency(lane),
    quotaResetAt: undefined,
    lastError: undefined,
  };
}

export function restoreLaneConcurrency(lane: ProviderLaneSnapshot): number {
  return Math.max(1, Math.min(lane.maxConcurrency, lane.currentConcurrency || lane.maxConcurrency));
}

export function resolveStateAwareFailover(
  chain: readonly FallbackEntry[],
  lanes: readonly ProviderLaneSnapshot[],
  now: number = Date.now(),
): FailoverDecision {
  const byProvider = new Map(lanes.map((lane) => [lane.provider, lane]));
  const skipped: ProviderName[] = [];

  for (const entry of chain) {
    if (isForbiddenTrustLayerProvider(entry.provider)) {
      skipped.push(entry.provider);
      continue;
    }
    const lane = byProvider.get(entry.provider);
    if (!entry.available || entry.rateLimited) {
      skipped.push(entry.provider);
      continue;
    }
    if (!lane) return { provider: entry.provider, reason: "selected", skipped };
    if (lane.state === "active" || (lane.state === "recovering" && lane.currentConcurrency > 0)) {
      return { provider: entry.provider, reason: "selected", skipped };
    }
    if (lane.state === "rate_limited" && lane.quotaResetAt !== undefined && lane.quotaResetAt <= now) {
      return { provider: entry.provider, reason: "selected", skipped };
    }
    skipped.push(entry.provider);
  }

  const freeLastResort = chain.find(
    (entry) =>
      entry.available && entry.isFree && !isForbiddenTrustLayerProvider(entry.provider),
  );
  if (freeLastResort) {
    return { provider: freeLastResort.provider, reason: "free-last-resort", skipped };
  }
  return { provider: null, reason: "all-exhausted", skipped };
}

export function exportFailoverOtlpEvent(args: {
  readonly fromProvider: ProviderName;
  readonly toProvider: ProviderName | null;
  readonly reason: string;
  readonly lane?: ProviderLaneSnapshot;
  readonly now?: number;
}): FailoverEvent {
  const now = args.now ?? Date.now();
  return {
    name: "wotann.provider.failover",
    timeUnixNano: now * 1_000_000,
    attributes: {
      "provider.from": args.fromProvider,
      "provider.to": args.toProvider ?? "none",
      "failover.reason": args.reason,
      ...(args.lane
        ? {
            "lane.state": args.lane.state,
            "lane.max_concurrency": args.lane.maxConcurrency,
            "lane.current_concurrency": args.lane.currentConcurrency,
            "lane.quota_reset_at": args.lane.quotaResetAt ?? 0,
          }
        : {}),
    },
  };
}

export function planQuotaResume(
  lanes: readonly ProviderLaneSnapshot[],
  now: number = Date.now(),
): QuotaResumePlan {
  const resumable = lanes
    .filter(
      (lane) =>
        lane.state === "rate_limited" &&
        lane.quotaResetAt !== undefined &&
        Number.isFinite(lane.quotaResetAt),
    )
    .sort((a, b) => (a.quotaResetAt ?? 0) - (b.quotaResetAt ?? 0));
  const firstFuture = resumable.find((lane) => (lane.quotaResetAt ?? 0) > now);
  if (!firstFuture?.quotaResetAt) {
    return { resumeAt: null, providers: [] };
  }
  return {
    resumeAt: firstFuture.quotaResetAt,
    providers: resumable
      .filter((lane) => lane.quotaResetAt === firstFuture.quotaResetAt)
      .map((lane) => lane.provider),
  };
}
