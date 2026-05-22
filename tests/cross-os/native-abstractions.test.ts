import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DesktopSecretStore,
  InProcessPeriodicWorkScheduler,
  LiveActivityEphemeralUpdateManager,
  SqliteOfflineQueue,
} from "../../src/cross-os/native-abstractions.js";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotann-cross-os-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  delete process.env["WOTANN_HOME"];
});

describe("cross-OS native abstraction promotions", () => {
  it("uses the desktop secure-store as a SecretStore implementation", async () => {
    process.env["WOTANN_HOME"] = tempDir();
    const store = new DesktopSecretStore();
    const key = { namespace: "pairing", account: "device-1" };

    const set = await store.set(key, "secret-value");
    const read = await store.get(key);
    const removed = await store.delete(key);
    const afterDelete = await store.get(key);

    expect(set.account).toBe("pairing:device-1");
    expect(read.value).toBe("secret-value");
    expect(removed).toBe(true);
    expect(afterDelete.value).toBeNull();
  });

  it("schedules periodic work with per-instance state and explicit cancellation", async () => {
    let now = 100;
    const scheduler = new InProcessPeriodicWorkScheduler({ now: () => now });
    const runs: number[] = [];
    try {
      const record = scheduler.schedule(
        { id: "offlinequeue.flush", intervalMs: 60_000, requiresNetwork: true },
        (run) => {
          runs.push(run.lastRunAt ?? -1);
        },
      );
      expect(record.runCount).toBe(0);

      now = 250;
      const afterRun = await scheduler.triggerNow("offlinequeue.flush");

      expect(afterRun.runCount).toBe(1);
      expect(afterRun.lastRunAt).toBe(250);
      expect(runs).toEqual([250]);
      expect(scheduler.cancel("offlinequeue.flush")).toBe(true);
      expect(scheduler.list()).toEqual([]);
    } finally {
      scheduler.stopAll();
    }
  });

  it("maps generic ephemeral updates onto the existing LiveActivity manager", () => {
    let now = 1_000;
    const manager = new LiveActivityEphemeralUpdateManager({
      now: () => now,
      minGapMs: 1_000,
    });

    expect(
      manager.update({
        sessionId: "session-1",
        title: "Running tests",
        progress: 0.25,
        detail: "vitest focused suite",
        icon: "checkmark.circle",
      }),
    ).toBe("emitted");
    expect(manager.current("session-1")).toEqual(
      expect.objectContaining({
        sessionId: "session-1",
        title: "Running tests",
        progress: 0.25,
        expandedDetail: "vitest focused suite",
      }),
    );

    now = 1_100;
    expect(
      manager.update({
        sessionId: "session-1",
        title: "Typechecking",
        progress: 0.5,
      }),
    ).toBe("coalesced");
    expect(manager.current("session-1")?.title).toBe("Running tests");
    expect(manager.flush("session-1")?.title).toBe("Typechecking");
    expect(manager.end("session-1")).toBe(true);
    expect(manager.current("session-1")).toBeNull();
  });

  it("persists and drains offline commands in FIFO order", async () => {
    const dbPath = join(tempDir(), "offline.db");
    const queue = new SqliteOfflineQueue(dbPath);
    try {
      queue.enqueue({
        id: "first",
        kind: "chat.send",
        payload: { content: "hello" },
        enqueuedAt: 1,
      });
      queue.enqueue({
        id: "second",
        kind: "agent.cancel",
        payload: { taskId: "task-1" },
        enqueuedAt: 2,
      });

      const seen: string[] = [];
      const failed = await queue.drain(async (command) => {
        seen.push(command.id);
        if (command.id === "second") throw new Error("bridge offline");
      });

      expect(seen).toEqual(["first", "second"]);
      expect(failed).toEqual({
        drained: 1,
        remaining: 1,
        failedId: "second",
        error: "bridge offline",
      });
      expect(queue.list()).toEqual([
        expect.objectContaining({ id: "second", attempts: 1 }),
      ]);

      const reopened = new SqliteOfflineQueue(dbPath);
      try {
        expect(reopened.list()).toEqual([
          expect.objectContaining({ id: "second", attempts: 1 }),
        ]);
        const drained = await reopened.drain(async () => {});
        expect(drained).toEqual({ drained: 1, remaining: 0 });
      } finally {
        reopened.close();
      }
    } finally {
      queue.close();
    }
  });

  it("rejects invalid abstraction inputs instead of silently dropping them", () => {
    const scheduler = new InProcessPeriodicWorkScheduler();
    try {
      expect(() => scheduler.schedule({ id: "", intervalMs: 1 }, () => {})).toThrow(
        /id must be non-empty/,
      );
      expect(() => new SqliteOfflineQueue("")).toThrow(/dbPath must be non-empty/);
      const queue = new SqliteOfflineQueue(join(tempDir(), "offline.db"));
      try {
        expect(() => queue.enqueue({ kind: "", payload: {} })).toThrow(/kind must be non-empty/);
        expect(() => queue.enqueue({ kind: "x", payload: [] as unknown as Record<string, unknown> })).toThrow(
          /payload must be an object/,
        );
      } finally {
        queue.close();
      }
    } finally {
      scheduler.stopAll();
    }
  });
});
