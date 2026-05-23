import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runLeasedObservationConsolidation } from "../../src/memory/leased-consolidation.js";
import { TwoPhaseMemoryStateDb } from "../../src/memory/two-phase-state-db.js";
import type { ObservationConsolidationRuntime } from "../../src/memory/leased-consolidation.js";

function dbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "wotann-leased-consolidation-")), "state.sqlite");
}

describe("runLeasedObservationConsolidation", () => {
  it("claims a phase-2 lease, consolidates once, updates watermark, and releases", () => {
    const path = dbPath();
    let calls = 0;
    const runtime: ObservationConsolidationRuntime = {
      consolidateObservations(batchSize) {
        calls++;
        expect(batchSize).toBe(200);
        return {
          read: 3,
          routed: 2,
          classificationFailed: 1,
          decisionLogged: 1,
          byBlock: { decisions: 1 },
        };
      },
    };

    const result = runLeasedObservationConsolidation({
      runtime,
      owner: "worker-a",
      batchSize: 200,
      stateDbPath: path,
      now: () => 100,
    });

    expect(result).toMatchObject({
      status: "completed",
      read: 3,
      routed: 2,
      watermark: 3,
    });
    expect(calls).toBe(1);

    const state = new TwoPhaseMemoryStateDb(path);
    try {
      expect(state.getState(101)).toEqual({ watermark: 3, lease: null });
    } finally {
      state.close();
    }
  });

  it("skips without calling runtime when another owner holds the lease", () => {
    const path = dbPath();
    const state = new TwoPhaseMemoryStateDb(path);
    state.claimLease("other-worker", 10_000, 100);
    state.close();
    let calls = 0;

    const result = runLeasedObservationConsolidation({
      runtime: {
        consolidateObservations() {
          calls++;
          return null;
        },
      },
      owner: "worker-a",
      batchSize: 500,
      stateDbPath: path,
      now: () => 200,
    });

    expect(result).toEqual({
      status: "skipped",
      reason: "lease-held",
      owner: "worker-a",
      watermark: 0,
    });
    expect(calls).toBe(0);
  });
});
