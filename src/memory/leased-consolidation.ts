import { join } from "node:path";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import { TwoPhaseMemoryStateDb } from "./two-phase-state-db.js";

export interface ObservationConsolidationReport {
  readonly read: number;
  readonly routed: number;
  readonly classificationFailed: number;
  readonly decisionLogged: number;
  readonly byBlock: Readonly<Record<string, number>>;
}

export interface ObservationConsolidationRuntime {
  consolidateObservations(batchSize?: number): ObservationConsolidationReport | null;
}

export type LeasedConsolidationResult =
  | {
      readonly status: "skipped";
      readonly reason: "lease-held" | "no-store";
      readonly owner: string;
      readonly watermark: number;
    }
  | {
      readonly status: "completed";
      readonly owner: string;
      readonly read: number;
      readonly routed: number;
      readonly classificationFailed: number;
      readonly decisionLogged: number;
      readonly watermark: number;
      readonly byBlock: Readonly<Record<string, number>>;
    };

export interface RunLeasedObservationConsolidationOptions {
  readonly runtime: ObservationConsolidationRuntime;
  readonly owner: string;
  readonly batchSize: number;
  readonly ttlMs?: number;
  readonly stateDbPath?: string;
  readonly now?: () => number;
}

const DEFAULT_LEASE_TTL_MS = 5 * 60_000;

export function defaultTwoPhaseMemoryStatePath(): string {
  return join(resolveWotannHomeSubdir("memory"), "phase2-state.sqlite");
}

export function runLeasedObservationConsolidation(
  options: RunLeasedObservationConsolidationOptions,
): LeasedConsolidationResult {
  const now = options.now ?? Date.now;
  const state = new TwoPhaseMemoryStateDb(options.stateDbPath ?? defaultTwoPhaseMemoryStatePath());
  try {
    const lease = state.claimLease(options.owner, options.ttlMs ?? DEFAULT_LEASE_TTL_MS, now());
    if (!lease) {
      return {
        status: "skipped",
        reason: "lease-held",
        owner: options.owner,
        watermark: state.getState(now()).watermark,
      };
    }

    const report = options.runtime.consolidateObservations(options.batchSize);
    if (!report) {
      return {
        status: "skipped",
        reason: "no-store",
        owner: options.owner,
        watermark: state.getState(now()).watermark,
      };
    }
    const nextWatermark = state.getState(now()).watermark + report.read;
    state.updateWatermark(options.owner, nextWatermark);
    return {
      status: "completed",
      owner: options.owner,
      read: report.read,
      routed: report.routed,
      classificationFailed: report.classificationFailed,
      decisionLogged: report.decisionLogged,
      watermark: nextWatermark,
      byBlock: report.byBlock,
    };
  } finally {
    state.releaseLease(options.owner);
    state.close();
  }
}
