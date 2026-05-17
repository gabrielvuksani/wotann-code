/**
 * VerifierPanel.test.tsx — unit tests for the Desktop Verifier
 * surface (VerifierPanel + lib/rpc/verifier).
 *
 * Following the desktop-app convention — no JSDOM. We exercise pure
 * helpers and the RPC client directly.
 *
 * Coverage matrix (≥10 tests):
 *   - verdictStyle / formatVerdictLabel: every verdict
 *   - formatScore: finite, NaN, Infinity, integer
 *   - formatDurationMs: 0, sub-ms, ms, seconds, negative guard
 *   - newestFirst: reverses without mutating
 *   - verifierEnabled: happy path, malformed, ok:false
 *   - verifierLastVerdict: null verdict, parsed verdict, bad verdict
 *     string, ok:false
 *   - verifierHistory: empty list, parsed entries, ok:false
 *   - internal validators: asVerdict, parseAggregateVerdict reject
 *     bad shapes, parsePerStrategy concerns filter.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpcCallMock } = vi.hoisted(() => ({ rpcCallMock: vi.fn() }));
vi.mock("../hooks/useTauriCommand", () => ({
  commands: { rpcCall: rpcCallMock },
}));

import {
  __internal__ as rpcInternals,
  verifierEnabled,
  verifierHistory,
  verifierLastVerdict,
} from "../lib/rpc/verifier";
import {
  __internal__ as panelInternals,
  formatDurationMs,
  formatScore,
  formatVerdictLabel,
  newestFirst,
  verdictStyle,
} from "../components/verifier/VerifierPanel";
import type { AggregateVerdict } from "../lib/rpc/verifier";

beforeEach(() => rpcCallMock.mockReset());
afterEach(() => rpcCallMock.mockReset());

// ── Pure helpers ─────────────────────────────────────────────────

describe("verdictStyle", () => {
  it("returns the PASS style for pass", () => {
    const s = verdictStyle("pass");
    expect(s.label).toBe("PASS");
    expect(s.fg).toMatch(/86efac/i);
  });

  it("returns distinct styles per verdict", () => {
    const bgs = new Set([
      verdictStyle("pass").bg,
      verdictStyle("needs-revision").bg,
      verdictStyle("rejected").bg,
    ]);
    expect(bgs.size).toBe(3);
  });

  it("formatVerdictLabel returns canonical UPPERCASE labels", () => {
    expect(formatVerdictLabel("pass")).toBe("PASS");
    expect(formatVerdictLabel("needs-revision")).toBe("REVISE");
    expect(formatVerdictLabel("rejected")).toBe("REJECTED");
  });
});

describe("formatScore", () => {
  it("returns two-decimal string for finite numbers", () => {
    expect(formatScore(0.5)).toBe("0.50");
    expect(formatScore(0)).toBe("0.00");
    expect(formatScore(1)).toBe("1.00");
  });

  it("returns '--' for non-finite values", () => {
    expect(formatScore(NaN)).toBe("--");
    expect(formatScore(Infinity)).toBe("--");
    expect(formatScore(-Infinity)).toBe("--");
  });

  it("never throws on a non-numeric input", () => {
    expect(formatScore("0.5" as unknown as number)).toBe("--");
  });
});

describe("formatDurationMs", () => {
  it("returns '0ms' for zero", () => {
    expect(formatDurationMs(0)).toBe("0ms");
  });

  it("returns '< 1ms' for sub-millisecond values", () => {
    expect(formatDurationMs(0.4)).toBe("< 1ms");
  });

  it("rounds milliseconds to integer", () => {
    expect(formatDurationMs(123.7)).toBe("124ms");
  });

  it("formats seconds for values >= 1000", () => {
    expect(formatDurationMs(2500)).toBe("2.50s");
  });

  it("guards negative inputs to '0ms'", () => {
    expect(formatDurationMs(-1)).toBe("0ms");
  });
});

describe("newestFirst", () => {
  it("reverses without mutating input (QB#1)", () => {
    const v: AggregateVerdict[] = [
      { verdict: "pass", score: 1, perStrategy: [], bypassed: false, totalDurationMs: 1 },
      { verdict: "rejected", score: 0, perStrategy: [], bypassed: false, totalDurationMs: 2 },
    ];
    const out = newestFirst(v);
    expect(out[0]!.verdict).toBe("rejected");
    expect(v[0]!.verdict).toBe("pass"); // input untouched
  });

  it("returns a frozen array", () => {
    const out = newestFirst([]);
    expect(Object.isFrozen(out)).toBe(true);
  });
});

// ── RPC: verifierEnabled ────────────────────────────────────────

describe("verifierEnabled RPC client", () => {
  it("returns ok:true when daemon reports enabled:true", async () => {
    rpcCallMock.mockResolvedValueOnce({ enabled: true });
    const r = await verifierEnabled();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(true);
  });

  it("returns ok:true with value=false when engine is off", async () => {
    rpcCallMock.mockResolvedValueOnce({ enabled: false });
    const r = await verifierEnabled();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(false);
  });

  it("returns honest error when daemon reports ok:false (QB#6)", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: false, error: "no runtime" });
    const r = await verifierEnabled();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("no runtime");
  });

  it("returns malformed error when enabled is not a boolean", async () => {
    rpcCallMock.mockResolvedValueOnce({ enabled: "yes" });
    const r = await verifierEnabled();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("enabled not boolean");
  });

  it("treats a thrown error as a tagged error chip", async () => {
    rpcCallMock.mockRejectedValueOnce(new Error("ipc broken"));
    const r = await verifierEnabled();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("ipc broken");
  });
});

// ── RPC: verifierLastVerdict ────────────────────────────────────

describe("verifierLastVerdict RPC client", () => {
  it("returns ok:true / value:null when daemon returns verdict:null", async () => {
    rpcCallMock.mockResolvedValueOnce({ verdict: null });
    const r = await verifierLastVerdict();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBeNull();
  });

  it("parses a complete AggregateVerdict reply", async () => {
    rpcCallMock.mockResolvedValueOnce({
      verdict: {
        verdict: "pass",
        score: 0.92,
        perStrategy: [
          {
            strategy: "self-consistency",
            verdict: "pass",
            confidence: 0.9,
            reasoning: "stable across samples",
            concerns: [],
          },
        ],
        bypassed: false,
        totalDurationMs: 432,
      },
    });
    const r = await verifierLastVerdict();
    expect(r.ok).toBe(true);
    if (r.ok && r.value !== null) {
      expect(r.value.verdict).toBe("pass");
      expect(r.value.score).toBe(0.92);
      expect(r.value.perStrategy.length).toBe(1);
      expect(r.value.perStrategy[0]!.reasoning).toBe("stable across samples");
    }
  });

  it("rejects a reply with an unknown verdict string", async () => {
    rpcCallMock.mockResolvedValueOnce({
      verdict: {
        verdict: "MAYBE", // not in the valid set
        score: 0.5,
        perStrategy: [],
        bypassed: false,
        totalDurationMs: 1,
      },
    });
    const r = await verifierLastVerdict();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("bad verdict shape");
  });
});

// ── RPC: verifierHistory ────────────────────────────────────────

describe("verifierHistory RPC client", () => {
  it("returns empty history honestly", async () => {
    rpcCallMock.mockResolvedValueOnce({ history: [] });
    const r = await verifierHistory();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual([]);
  });

  it("parses multiple entries and skips malformed ones", async () => {
    rpcCallMock.mockResolvedValueOnce({
      history: [
        {
          verdict: "pass",
          score: 1,
          perStrategy: [],
          bypassed: false,
          totalDurationMs: 1,
        },
        {
          verdict: "garbage", // dropped silently
          score: 0,
          perStrategy: [],
          bypassed: false,
          totalDurationMs: 1,
        },
        {
          verdict: "rejected",
          score: 0.1,
          perStrategy: [],
          bypassed: false,
          totalDurationMs: 1,
        },
      ],
    });
    const r = await verifierHistory();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.length).toBe(2);
      expect(r.value[0]!.verdict).toBe("pass");
      expect(r.value[1]!.verdict).toBe("rejected");
    }
  });

  it("rejects reply where history is not an array", async () => {
    rpcCallMock.mockResolvedValueOnce({ history: "not-array" });
    const r = await verifierHistory();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("history not array");
  });

  it("returns frozen array (QB#1)", async () => {
    rpcCallMock.mockResolvedValueOnce({ history: [] });
    const r = await verifierHistory();
    if (r.ok) expect(Object.isFrozen(r.value)).toBe(true);
  });
});

// ── Internal validators ─────────────────────────────────────────

describe("rpc internal validators", () => {
  it("asVerdict accepts canonical values, rejects others", () => {
    expect(rpcInternals.asVerdict("pass")).toBe("pass");
    expect(rpcInternals.asVerdict("needs-revision")).toBe("needs-revision");
    expect(rpcInternals.asVerdict("rejected")).toBe("rejected");
    expect(rpcInternals.asVerdict("unknown")).toBeNull();
    expect(rpcInternals.asVerdict(42)).toBeNull();
  });

  it("parseAggregateVerdict rejects records without a verdict", () => {
    expect(
      rpcInternals.parseAggregateVerdict({ score: 1 }),
    ).toBeNull();
  });

  it("parsePerStrategy strips non-string concerns", () => {
    const out = rpcInternals.parsePerStrategy({
      strategy: "s1",
      verdict: "pass",
      confidence: 0.5,
      concerns: ["fine", 42, null, "still fine"],
    });
    expect(out).not.toBeNull();
    expect(out!.concerns).toEqual(["fine", "still fine"]);
  });

  it("parsePerStrategy requires a strategy name", () => {
    expect(
      rpcInternals.parsePerStrategy({ verdict: "pass" }),
    ).toBeNull();
  });
});

// ── Panel visual contracts ─────────────────────────────────────

describe("panel internal styles", () => {
  it("VERDICT_STYLES has an entry per verdict", () => {
    const keys = Object.keys(panelInternals.VERDICT_STYLES).sort();
    expect(keys).toEqual(["needs-revision", "pass", "rejected"]);
  });

  it("style lookup tables are frozen (QB#1)", () => {
    expect(Object.isFrozen(panelInternals.VERDICT_STYLES)).toBe(true);
    expect(Object.isFrozen(panelInternals.PASS_STYLE)).toBe(true);
    expect(Object.isFrozen(panelInternals.REVISE_STYLE)).toBe(true);
    expect(Object.isFrozen(panelInternals.REJECT_STYLE)).toBe(true);
    expect(Object.isFrozen(panelInternals.EMPTY_PANEL_DATA)).toBe(true);
  });
});
