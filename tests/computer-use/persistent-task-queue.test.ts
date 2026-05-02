/**
 * Tests for src/computer-use/persistent-task-queue.ts.
 *
 * Verifies queue immutability + 7-day TTL behavior + atomic save/load
 * round-trip + cancelExpired transition + dequeue returns the right
 * task with attempts++.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cancelExpired,
  dequeue,
  emptyQueue,
  enqueue,
  loadQueue,
  saveQueue,
  setStatus,
  SEVEN_DAYS_MS,
  summarize,
} from "../../src/computer-use/persistent-task-queue.js";

describe("persistent-task-queue", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wotann-ptq-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("emptyQueue returns version 1, no tasks", () => {
    const q = emptyQueue();
    expect(q.version).toBe(1);
    expect(q.tasks).toHaveLength(0);
  });

  it("enqueue adds a task with default 7-day TTL", () => {
    const fixedNow = 1_000_000_000_000;
    const q = enqueue(emptyQueue(), "t1", "describe", { now: () => fixedNow });
    expect(q.tasks).toHaveLength(1);
    expect(q.tasks[0]?.expiresAt).toBe(fixedNow + SEVEN_DAYS_MS);
    expect(q.tasks[0]?.status).toBe("pending");
  });

  it("enqueue with same id is a no-op (idempotent)", () => {
    let q = enqueue(emptyQueue(), "t1", "a");
    q = enqueue(q, "t1", "duplicate");
    expect(q.tasks).toHaveLength(1);
  });

  it("dequeue returns the next pending task and increments attempts", () => {
    let q = enqueue(emptyQueue(), "t1", "first");
    q = enqueue(q, "t2", "second");
    const r1 = dequeue(q);
    expect(r1.task?.id).toBe("t1");
    expect(r1.task?.status).toBe("running");
    expect(r1.task?.attempts).toBe(1);
    const r2 = dequeue(r1.queue);
    expect(r2.task?.id).toBe("t2");
  });

  it("dequeue skips expired tasks and returns null when none ready", () => {
    const t0 = 1_000_000;
    let q = enqueue(emptyQueue(), "t1", "expiring", { now: () => t0, ttlMs: 5 });
    // Now is past expiry
    const r = dequeue(q, () => t0 + 10);
    expect(r.task).toBeNull();
    // After cancelExpired, task is "expired"
    q = cancelExpired(q, () => t0 + 10);
    expect(q.tasks[0]?.status).toBe("expired");
  });

  it("setStatus moves the task into a terminal state with optional error", () => {
    let q = enqueue(emptyQueue(), "t1", "a");
    q = setStatus(q, "t1", "failed", "boom");
    expect(q.tasks[0]?.status).toBe("failed");
    expect(q.tasks[0]?.lastError).toBe("boom");
  });

  it("summarize counts every status", () => {
    let q = enqueue(emptyQueue(), "t1", "a");
    q = enqueue(q, "t2", "b");
    q = setStatus(q, "t1", "succeeded");
    const s = summarize(q);
    expect(s.succeeded).toBe(1);
    expect(s.pending).toBe(1);
  });

  it("save then load round-trips identically", async () => {
    const path = join(tmpDir, "queue.json");
    let q = enqueue(emptyQueue(), "t1", "first");
    q = enqueue(q, "t2", "second");
    await saveQueue(path, q);
    const r = await loadQueue(path);
    expect(r.ok).toBe(true);
    expect(r.queue.tasks).toHaveLength(2);
    // File on disk is JSON
    const raw = await readFile(path, "utf-8");
    expect(raw).toContain('"version": 1');
  });

  it("loadQueue returns empty on missing file", async () => {
    const r = await loadQueue(join(tmpDir, "nonexistent.json"));
    expect(r.ok).toBe(false);
    expect(r.queue.tasks).toHaveLength(0);
  });

  it("loadQueue rejects malformed json without throwing", async () => {
    const path = join(tmpDir, "bad.json");
    await saveQueue(path, emptyQueue());
    // Overwrite with garbage via raw write — we use Node fs to do it.
    const fs = await import("node:fs/promises");
    await fs.writeFile(path, "not-json");
    const r = await loadQueue(path);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("parse");
  });

  it("cancelExpired returns the same queue when nothing expired", () => {
    const t0 = 1000;
    const q = enqueue(emptyQueue(), "t1", "a", { now: () => t0, ttlMs: 1_000_000 });
    const next = cancelExpired(q, () => t0 + 10);
    expect(next).toBe(q);
  });
});
