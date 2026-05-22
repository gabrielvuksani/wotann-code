import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { TwoPhaseMemoryStateDb } from "../../src/memory/two-phase-state-db.js";

function dbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "wotann-phase2-")), "state.sqlite");
}

describe("TwoPhaseMemoryStateDb", () => {
  it("claims exactly one active phase-two lease", () => {
    const db = new TwoPhaseMemoryStateDb(dbPath());
    try {
      const first = db.claimLease("worker-a", 1_000, 10);
      const second = db.claimLease("worker-b", 1_000, 20);

      expect(first).toEqual({ owner: "worker-a", leaseExpiresAt: 1_010 });
      expect(second).toBeNull();
      expect(db.getState(20).lease?.owner).toBe("worker-a");
    } finally {
      db.close();
    }
  });

  it("allows another worker to claim after lease expiry", () => {
    const db = new TwoPhaseMemoryStateDb(dbPath());
    try {
      db.claimLease("worker-a", 10, 100);
      const next = db.claimLease("worker-b", 10, 111);

      expect(next).toEqual({ owner: "worker-b", leaseExpiresAt: 121 });
      expect(db.getState(112).lease?.owner).toBe("worker-b");
    } finally {
      db.close();
    }
  });

  it("updates watermark only for the active lease owner", () => {
    const db = new TwoPhaseMemoryStateDb(dbPath());
    try {
      db.claimLease("worker-a", 1_000, 10);
      db.updateWatermark("worker-a", 42);
      db.updateWatermark("worker-a", 10);

      expect(db.getState(20).watermark).toBe(42);
      expect(() => db.updateWatermark("worker-b", 50)).toThrow(/active lease/);
    } finally {
      db.close();
    }
  });

  it("releases leases by owner and persists state across handles", () => {
    const path = dbPath();
    const db1 = new TwoPhaseMemoryStateDb(path);
    db1.claimLease("worker-a", 1_000, 10);
    db1.updateWatermark("worker-a", 7);
    expect(db1.releaseLease("worker-b")).toBe(false);
    expect(db1.releaseLease("worker-a")).toBe(true);
    db1.close();

    const db2 = new TwoPhaseMemoryStateDb(path);
    try {
      expect(db2.getState(20)).toEqual({ watermark: 7, lease: null });
      expect(db2.claimLease("worker-b", 1_000, 20)?.owner).toBe("worker-b");
    } finally {
      db2.close();
    }
  });
});
