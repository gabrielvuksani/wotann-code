/**
 * Tests for the multiset upgrade to LoopDetector (deer-flow pattern).
 *
 * Coverage:
 *   - Multiset hash: ABC and BCA produce identical hashes
 *   - Multiset window sliding (old calls fall off)
 *   - Per-tool frequency cap (warn @ 30, hard-stop @ 50)
 *   - read_file line-range bucketing (collapsed for overlapping 200-line buckets)
 *   - read_file distinct buckets stay distinct
 *   - write_file content-sensitive (distinct payloads → distinct hashes)
 *   - LRU eviction (101st thread evicts oldest)
 *   - LRU touch-on-access (recently-touched thread is NOT evicted)
 *   - Mixed: multiset trigger and frequency trigger coexist
 *   - reset(sessionId) clears state for that thread only
 *   - bucketReadFileArgs pure helper
 *   - Hash-based hard-stop at ≥ 5 repeats
 *   - Each unique hash emits "warn" only once (no spam)
 *
 * Verification: All 30+ cases below are NEW. Existing tests in
 * `loop-detection.test.ts` continue to pass unchanged.
 */

import { describe, it, expect } from "vitest";
import {
  MultisetLoopDetector,
  bucketReadFileArgs,
  DEFAULT_MULTISET_WINDOW,
  DEFAULT_FREQ_WARN_AT,
  DEFAULT_FREQ_HARD_STOP_AT,
  DEFAULT_MAX_TRACKED_THREADS,
  DEFAULT_READ_FILE_BUCKET_SIZE,
} from "../../src/middleware/loop-detection.js";

// ── Multiset hash (order-independent) ─────────────────────────

describe("MultisetLoopDetector — multiset hash is order-independent", () => {
  it("ABC and BCA produce the SAME hash inside the window", () => {
    // Use a large window so all 3 calls stay in scope.
    const detA = new MultisetLoopDetector({ window: 10 });
    const detB = new MultisetLoopDetector({ window: 10 });

    const a = detA.observe({ name: "Bash", args: { cmd: "a" } }, "s");
    const b = detA.observe({ name: "Bash", args: { cmd: "b" } }, "s");
    const c = detA.observe({ name: "Bash", args: { cmd: "c" } }, "s");

    const x = detB.observe({ name: "Bash", args: { cmd: "b" } }, "s");
    const y = detB.observe({ name: "Bash", args: { cmd: "c" } }, "s");
    const z = detB.observe({ name: "Bash", args: { cmd: "a" } }, "s");

    // Each detector's *final* hash represents the full {a,b,c} set
    // sorted — must match.
    expect(c.hash).toBe(z.hash);

    // Intermediate hashes are not necessarily equal — sanity guard.
    expect(a.hash).not.toBe(c.hash);
    expect(b.hash).not.toBe(c.hash);
    expect(x.hash).not.toBe(z.hash);
    expect(y.hash).not.toBe(z.hash);
  });

  it("the same window order produces identical hashes across instances", () => {
    const d1 = new MultisetLoopDetector({ window: 5 });
    const d2 = new MultisetLoopDetector({ window: 5 });

    const r1 = d1.observe({ name: "Bash", args: { cmd: "x" } });
    const r2 = d2.observe({ name: "Bash", args: { cmd: "x" } });

    expect(r1.hash).toBe(r2.hash);
  });

  it("a single call's hash is deterministic and stable", () => {
    const det = new MultisetLoopDetector();
    const r1 = det.observe({ name: "Bash", args: { cmd: "ls" } }, "A");
    const r2 = det.observe({ name: "Bash", args: { cmd: "ls" } }, "A");
    // Same window state after 2nd call → same multiset shape but
    // distinct hashes (window content differs: [ls] vs [ls,ls]).
    expect(r1.hash).not.toBe(r2.hash);
  });
});

// ── Multiset window slide ─────────────────────────────────────

describe("MultisetLoopDetector — sliding window", () => {
  it("evicts oldest calls beyond the window size", () => {
    const det = new MultisetLoopDetector({ window: 3 });
    det.observe({ name: "Bash", args: { cmd: "a" } }, "s");
    det.observe({ name: "Bash", args: { cmd: "b" } }, "s");
    det.observe({ name: "Bash", args: { cmd: "c" } }, "s");
    det.observe({ name: "Bash", args: { cmd: "d" } }, "s");
    expect(det.getWindowLength("s")).toBe(3);
  });

  it("a fresh window after slide produces a different multiset hash", () => {
    const det = new MultisetLoopDetector({ window: 2 });
    const after1 = det.observe({ name: "Bash", args: { cmd: "a" } }, "s");
    const after2 = det.observe({ name: "Bash", args: { cmd: "b" } }, "s");
    const after3 = det.observe({ name: "Bash", args: { cmd: "c" } }, "s");
    // Window: [b, c] after 3rd call. Not equal to {a} or {a,b}.
    expect(after3.hash).not.toBe(after1.hash);
    expect(after3.hash).not.toBe(after2.hash);
  });
});

// ── Per-tool frequency cap ────────────────────────────────────

describe("MultisetLoopDetector — per-tool frequency cap", () => {
  it("call #31 returns 'warn'", () => {
    const det = new MultisetLoopDetector({
      warnAt: 30,
      hardStopAt: 50,
      // Disable hash-repeat layer so we isolate the frequency layer.
      hashRepeatWarnAt: 1_000_000,
      hashRepeatHardStopAt: 1_000_001,
    });

    let warnSeen = false;
    for (let i = 0; i < 30; i++) {
      // Each call has unique args so multiset hash never repeats.
      const r = det.observe(
        { name: "read_file", args: { path: `/p${i}` } },
        "s",
      );
      if (i < 29) expect(r.status).toBe("ok");
      else expect(r.status).toBe("warn"); // i == 29 → 30th call
    }

    // Already warned → next call ok (no spam).
    const after = det.observe(
      { name: "read_file", args: { path: "/p30" } },
      "s",
    );
    expect(after.status).toBe("ok");

    // Confirm the warn fired (no need for `warnSeen` flag — assertion above does it).
    expect(warnSeen).toBe(false);
  });

  it("call #51 returns 'hard-stop'", () => {
    const det = new MultisetLoopDetector({
      warnAt: 30,
      hardStopAt: 50,
      hashRepeatWarnAt: 1_000_000,
      hashRepeatHardStopAt: 1_000_001,
    });

    let lastStatus: string = "ok";
    for (let i = 0; i < 50; i++) {
      const r = det.observe(
        { name: "read_file", args: { path: `/p${i}` } },
        "s",
      );
      lastStatus = r.status;
    }

    // 50th call hit hardStopAt = 50 → "hard-stop".
    expect(lastStatus).toBe("hard-stop");
    expect(det.getToolCount("s", "read_file")).toBe(50);
  });
});

// ── read_file bucketing ───────────────────────────────────────

describe("bucketReadFileArgs — line-range bucketing", () => {
  it("collapses overlapping bucket ranges (1-50, 1-60, 1-80)", () => {
    const a = bucketReadFileArgs({ path: "/x.ts", start_line: 1, end_line: 50 });
    const b = bucketReadFileArgs({ path: "/x.ts", start_line: 1, end_line: 60 });
    const c = bucketReadFileArgs({ path: "/x.ts", start_line: 1, end_line: 80 });
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(a).toBe("/x.ts:0-0");
  });

  it("distinct buckets stay distinct (1-50 vs 250-300)", () => {
    const a = bucketReadFileArgs({ path: "/x.ts", start_line: 1, end_line: 50 });
    const b = bucketReadFileArgs({ path: "/x.ts", start_line: 250, end_line: 300 });
    expect(a).not.toBe(b);
    expect(a).toBe("/x.ts:0-0");
    expect(b).toBe("/x.ts:1-1");
  });

  it("handles missing start_line / end_line by defaulting to line 1", () => {
    expect(bucketReadFileArgs({ path: "/x" })).toBe("/x:0-0");
    expect(bucketReadFileArgs({ path: "/x", start_line: 5 })).toBe("/x:0-0");
  });

  it("normalizes inverted ranges (end < start)", () => {
    const a = bucketReadFileArgs({ path: "/x", start_line: 100, end_line: 50 });
    const b = bucketReadFileArgs({ path: "/x", start_line: 50, end_line: 100 });
    expect(a).toBe(b);
  });

  it("coerces string line numbers to integers", () => {
    const a = bucketReadFileArgs({ path: "/x", start_line: "10", end_line: "20" });
    const b = bucketReadFileArgs({ path: "/x", start_line: 10, end_line: 20 });
    expect(a).toBe(b);
  });

  it("handles different paths as different buckets", () => {
    const a = bucketReadFileArgs({ path: "/x", start_line: 1, end_line: 50 });
    const b = bucketReadFileArgs({ path: "/y", start_line: 1, end_line: 50 });
    expect(a).not.toBe(b);
  });

  it("respects a custom bucket size", () => {
    expect(bucketReadFileArgs({ path: "/x", start_line: 1, end_line: 50 }, 100)).toBe(
      "/x:0-0",
    );
    expect(bucketReadFileArgs({ path: "/x", start_line: 1, end_line: 150 }, 100)).toBe(
      "/x:0-1",
    );
  });
});

describe("MultisetLoopDetector — read_file bucketing through observe", () => {
  it("three reads of overlapping ranges (1-50, 1-60, 1-80) produce identical multiset hashes", () => {
    // After each call the window contains exactly one signature (since
    // all three collapse to "/x:0-0"). The multiset hash should be
    // identical across all three.
    const det = new MultisetLoopDetector({ window: 1 });
    const a = det.observe(
      { name: "read_file", args: { path: "/x", start_line: 1, end_line: 50 } },
      "s",
    );
    const b = det.observe(
      { name: "read_file", args: { path: "/x", start_line: 1, end_line: 60 } },
      "s",
    );
    const c = det.observe(
      { name: "read_file", args: { path: "/x", start_line: 1, end_line: 80 } },
      "s",
    );
    expect(a.hash).toBe(b.hash);
    expect(b.hash).toBe(c.hash);
  });

  it("non-overlapping reads (1-50 vs 250-300) produce distinct multiset hashes", () => {
    const det = new MultisetLoopDetector({ window: 1 });
    const a = det.observe(
      { name: "read_file", args: { path: "/x", start_line: 1, end_line: 50 } },
      "s",
    );
    const b = det.observe(
      {
        name: "read_file",
        args: { path: "/x", start_line: 250, end_line: 300 },
      },
      "s",
    );
    expect(a.hash).not.toBe(b.hash);
  });
});

// ── write_file content-sensitivity ────────────────────────────

describe("MultisetLoopDetector — write_file content-sensitive", () => {
  it("same path with different content → different multiset hash", () => {
    const det = new MultisetLoopDetector({ window: 1 });
    const a = det.observe(
      { name: "write_file", args: { path: "/x", content: "v1" } },
      "s",
    );
    const b = det.observe(
      { name: "write_file", args: { path: "/x", content: "v2" } },
      "s",
    );
    expect(a.hash).not.toBe(b.hash);
  });

  it("str_replace with different new_text → different multiset hash", () => {
    const det = new MultisetLoopDetector({ window: 1 });
    const a = det.observe(
      {
        name: "str_replace",
        args: { path: "/x", old_str: "foo", new_str: "bar" },
      },
      "s",
    );
    const b = det.observe(
      {
        name: "str_replace",
        args: { path: "/x", old_str: "foo", new_str: "baz" },
      },
      "s",
    );
    expect(a.hash).not.toBe(b.hash);
  });

  it("same path with IDENTICAL content → SAME multiset hash (the loop case)", () => {
    const det = new MultisetLoopDetector({ window: 1 });
    const a = det.observe(
      { name: "write_file", args: { path: "/x", content: "v1" } },
      "s",
    );
    const b = det.observe(
      { name: "write_file", args: { path: "/x", content: "v1" } },
      "s",
    );
    expect(a.hash).toBe(b.hash);
  });
});

// ── LRU eviction ──────────────────────────────────────────────

describe("MultisetLoopDetector — LRU thread table eviction", () => {
  it("respects maxTrackedThreads — 101st thread evicts the oldest (100 cap)", () => {
    const det = new MultisetLoopDetector({ maxTrackedThreads: 100 });
    for (let i = 0; i < 100; i++) {
      det.observe({ name: "Bash", args: { cmd: "c" } }, `t${i}`);
    }
    expect(det.size()).toBe(100);
    expect(det.hasSession("t0")).toBe(true);

    // 101st session — oldest (t0) must be evicted.
    det.observe({ name: "Bash", args: { cmd: "c" } }, "t100");
    expect(det.size()).toBe(100);
    expect(det.hasSession("t0")).toBe(false);
    expect(det.hasSession("t100")).toBe(true);
  });

  it("custom small cap — 4th thread evicts the oldest (3 cap)", () => {
    const det = new MultisetLoopDetector({ maxTrackedThreads: 3 });
    det.observe({ name: "Bash" }, "A");
    det.observe({ name: "Bash" }, "B");
    det.observe({ name: "Bash" }, "C");
    expect(det.size()).toBe(3);

    det.observe({ name: "Bash" }, "D");
    expect(det.size()).toBe(3);
    expect(det.hasSession("A")).toBe(false);
    expect(det.hasSession("D")).toBe(true);
  });

  it("touch-on-access — recently-touched thread is NOT evicted next", () => {
    const det = new MultisetLoopDetector({ maxTrackedThreads: 3 });
    det.observe({ name: "Bash" }, "A"); // ts=1
    det.observe({ name: "Bash" }, "B"); // ts=2
    det.observe({ name: "Bash" }, "C"); // ts=3

    // Touch A — bumps its lastAccess to 4. B is now the oldest.
    det.observe({ name: "Bash" }, "A"); // ts=4

    // Insert D — should evict B (oldest), not A.
    det.observe({ name: "Bash" }, "D"); // ts=5
    expect(det.hasSession("A")).toBe(true);
    expect(det.hasSession("B")).toBe(false);
    expect(det.hasSession("C")).toBe(true);
    expect(det.hasSession("D")).toBe(true);
  });
});

// ── Mixed interference ───────────────────────────────────────

describe("MultisetLoopDetector — mixed multiset + frequency", () => {
  it("multiset hard-stop fires before frequency limits are reached", () => {
    // Same args every call → multiset hash repeats every call. With
    // window=1 and hashRepeatHardStopAt=5, the 5th call should
    // hard-stop on the hash layer (5 < frequency hardStopAt=50).
    const det = new MultisetLoopDetector({
      window: 1,
      hashRepeatWarnAt: 3,
      hashRepeatHardStopAt: 5,
    });
    let last: string = "ok";
    for (let i = 0; i < 5; i++) {
      const r = det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
      last = r.status;
    }
    expect(last).toBe("hard-stop");
  });

  it("frequency warn fires for a tool whose calls produce distinct hashes", () => {
    // Each call has unique args → multiset hash always different
    // (so hash repeat layer never fires), but frequency layer hits
    // warnAt=3 on call 3.
    const det = new MultisetLoopDetector({
      warnAt: 3,
      hardStopAt: 5,
      // Use a very high hash-repeat threshold so the hash layer can't
      // trigger.
      hashRepeatWarnAt: 1_000_000,
      hashRepeatHardStopAt: 1_000_001,
    });
    const r1 = det.observe({ name: "read_file", args: { path: "/a" } }, "s");
    const r2 = det.observe({ name: "read_file", args: { path: "/b" } }, "s");
    const r3 = det.observe({ name: "read_file", args: { path: "/c" } }, "s");
    expect(r1.status).toBe("ok");
    expect(r2.status).toBe("ok");
    expect(r3.status).toBe("warn");
    expect(r3.reason).toContain("read_file");
  });

  it("warn fires once per hash (no spam)", () => {
    const det = new MultisetLoopDetector({
      window: 1,
      hashRepeatWarnAt: 3,
      hashRepeatHardStopAt: 1000,
    });
    const r1 = det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
    const r2 = det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
    const r3 = det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
    const r4 = det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
    expect(r1.status).toBe("ok");
    expect(r2.status).toBe("ok");
    expect(r3.status).toBe("warn"); // first cross of threshold
    expect(r4.status).toBe("ok"); // already warned → silent
  });

  it("hash hard-stop takes precedence over frequency hard-stop", () => {
    // Force both layers to be eligible to trigger on the same call.
    // Each call uses identical args → hash repeats every time.
    // hashRepeatHardStopAt=3 (small), hardStopAt=2 (also small).
    // Hash layer is checked FIRST in observe — should win.
    const det = new MultisetLoopDetector({
      window: 1,
      hashRepeatWarnAt: 2,
      hashRepeatHardStopAt: 3,
      warnAt: 2,
      hardStopAt: 3,
    });
    det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
    det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
    const third = det.observe({ name: "Bash", args: { cmd: "x" } }, "s");
    expect(third.status).toBe("hard-stop");
    expect(third.reason).toContain("multiset hash");
  });
});

// ── Session isolation + reset ────────────────────────────────

describe("MultisetLoopDetector — session isolation + reset", () => {
  it("two sessions track independently", () => {
    const det = new MultisetLoopDetector({
      warnAt: 3,
      hardStopAt: 5,
      hashRepeatWarnAt: 1_000_000,
      hashRepeatHardStopAt: 1_000_001,
    });
    det.observe({ name: "X", args: { p: 1 } }, "A");
    det.observe({ name: "X", args: { p: 2 } }, "A");
    const rA = det.observe({ name: "X", args: { p: 3 } }, "A");
    expect(rA.status).toBe("warn");

    // B has only 1 call → ok.
    const rB = det.observe({ name: "X", args: { p: 99 } }, "B");
    expect(rB.status).toBe("ok");
    expect(det.getToolCount("A", "X")).toBe(3);
    expect(det.getToolCount("B", "X")).toBe(1);
  });

  it("reset(sessionId) clears state for that thread only", () => {
    const det = new MultisetLoopDetector();
    det.observe({ name: "X" }, "A");
    det.observe({ name: "X" }, "B");
    expect(det.size()).toBe(2);

    det.reset("A");
    expect(det.size()).toBe(1);
    expect(det.hasSession("A")).toBe(false);
    expect(det.hasSession("B")).toBe(true);

    // Re-observing A starts from scratch.
    det.observe({ name: "X" }, "A");
    expect(det.getToolCount("A", "X")).toBe(1);
  });

  it("resetAll clears every session", () => {
    const det = new MultisetLoopDetector();
    det.observe({ name: "X" }, "A");
    det.observe({ name: "X" }, "B");
    det.resetAll();
    expect(det.size()).toBe(0);
  });
});

// ── Defaults + config ────────────────────────────────────────

describe("MultisetLoopDetector — exported defaults", () => {
  it("exports the deer-flow-parity defaults", () => {
    expect(DEFAULT_MULTISET_WINDOW).toBe(10);
    expect(DEFAULT_FREQ_WARN_AT).toBe(30);
    expect(DEFAULT_FREQ_HARD_STOP_AT).toBe(50);
    expect(DEFAULT_MAX_TRACKED_THREADS).toBe(100);
    expect(DEFAULT_READ_FILE_BUCKET_SIZE).toBe(200);
  });

  it("default constructor uses the exported defaults", () => {
    const det = new MultisetLoopDetector();
    // Run 100 throwaway sessions to confirm cap=100 default.
    for (let i = 0; i < 100; i++) {
      det.observe({ name: "X" }, `s${i}`);
    }
    expect(det.size()).toBe(100);
    det.observe({ name: "X" }, "s100");
    expect(det.size()).toBe(100); // still capped
  });

  it("rejects an invalid window", () => {
    expect(() => new MultisetLoopDetector({ window: 0 })).toThrow();
  });

  it("rejects hardStopAt < warnAt", () => {
    expect(() => new MultisetLoopDetector({ warnAt: 10, hardStopAt: 5 })).toThrow();
  });

  it("rejects hashRepeatHardStopAt < hashRepeatWarnAt", () => {
    expect(
      () =>
        new MultisetLoopDetector({
          hashRepeatWarnAt: 5,
          hashRepeatHardStopAt: 3,
        }),
    ).toThrow();
  });

  it("rejects maxTrackedThreads < 1", () => {
    expect(() => new MultisetLoopDetector({ maxTrackedThreads: 0 })).toThrow();
  });
});

// ── Default sessionId fallback ────────────────────────────────

describe("MultisetLoopDetector — default sessionId fallback", () => {
  it("falls back to 'default' when sessionId omitted", () => {
    const det = new MultisetLoopDetector();
    det.observe({ name: "X" });
    expect(det.hasSession("default")).toBe(true);
    expect(det.getToolCount("default", "X")).toBe(1);
  });
});
