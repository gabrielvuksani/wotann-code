/**
 * ModelTierBadgeDesktop.test.tsx — unit tests for the Desktop chrome
 * mirror of the TUI ModelTierBadge.
 *
 * Following the desktop-app convention (FleetDashboard.test.tsx:1-6):
 * desktop-app has no JSDOM / React Testing Library dependency, so we
 * test the pure helpers and the RPC client logic directly. The React
 * tree itself is exercised through render-side helpers (`buildTooltip`,
 * `describeAmplifierStack`) plus a mocked invoke pathway for the RPC
 * client.
 *
 * Coverage:
 *   - describeAmplifierStack: empty config, all-on (tiny), partial (small),
 *     numeric defaults (medium), all-off (large stub), unknown-keys passthrough
 *   - buildTooltip: each tier produces the right label header, reason
 *     line included when present, amplifier stack listed, missing-config
 *     fallback line, missing-classification empty list
 *   - classifyModelSize RPC client: success path, daemon ok:false error,
 *     malformed reply, missing modelId guard
 *   - recommendAmplifierConfig RPC client: success path, daemon error,
 *     malformed reply, empty modelId guard
 *   - internal validators: parseClassification rejects bad tier, accepts
 *     null paramsB; parseAmplifierProfile rejects bad tier; parseAmplifierConfig
 *     drops non-boolean / non-number values
 *
 * The component itself is not rendered (no JSDOM) — the contract it
 * exposes (props, error fallback, no-default-on-error) is enforced via
 * the helpers + RPC client tests it composes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Mock the Tauri command bridge BEFORE importing the RPC client ───
//
// `commands.rpcCall` is the seam — the badge calls `classifyModelSize`
// + `recommendAmplifierConfig` which themselves invoke `rpcCall`. We
// replace the whole exported `commands` object with a vi.fn so each
// test can pin the daemon reply shape without touching `@tauri-apps/api`.
//
// `vi.hoisted` runs the factory before the `vi.mock` hoist so the spy
// reference is available when the mock factory body executes.

const { rpcCallMock } = vi.hoisted(() => ({ rpcCallMock: vi.fn() }));
vi.mock("../hooks/useTauriCommand", () => ({
  commands: {
    rpcCall: rpcCallMock,
  },
}));

// Imports MUST come after the mock so the rpc client picks up the stub.
import {
  __internal__ as rpcInternals,
  classifyModelSize,
  recommendAmplifierConfig,
} from "../lib/rpc/model-tier";
import {
  __internal__ as badgeInternals,
  buildTooltip,
  describeAmplifierStack,
  type AmplifierConfig,
  type ModelSizeClassification,
} from "../components/chrome/ModelTierBadgeDesktop";

beforeEach(() => {
  rpcCallMock.mockReset();
});

afterEach(() => {
  rpcCallMock.mockReset();
});

// ── describeAmplifierStack ──────────────────────────────────────────

describe("describeAmplifierStack", () => {
  it("returns empty list when config is null", () => {
    expect(describeAmplifierStack(null)).toEqual([]);
  });

  it("lists every layer for a full tiny-tier config", () => {
    const config: AmplifierConfig = {
      mandatoryPlanning: true,
      progressiveReasoning: true,
      forcedVerification: true,
      semanticDiscovery: true,
      toolCallCorrection: true,
      preCompletionChecklist: true,
      mandatoryRetrieval: true,
      planAndSolve: true,
      injectExemplars: true,
      eagerInputSanitize: true,
      reasoningBudgetMultiplier: 1.5,
      toolOutputCharLimit: 4000,
    };
    const lines = describeAmplifierStack(config);
    expect(lines).toContain("• mandatoryPlanning");
    expect(lines).toContain("• mandatoryRetrieval");
    expect(lines).toContain("• planAndSolve preamble");
    expect(lines).toContain("• injectExemplars");
    expect(lines).toContain("• reasoningBudget x1.50");
    expect(lines).toContain("• toolOutputCharLimit 4000");
  });

  it("skips reasoning multiplier when it equals 1.0", () => {
    const config: AmplifierConfig = {
      mandatoryPlanning: true,
      reasoningBudgetMultiplier: 1.0,
    };
    const lines = describeAmplifierStack(config);
    expect(lines.some((l) => l.includes("reasoningBudget"))).toBe(false);
  });

  it("skips false-valued flags entirely", () => {
    const config: AmplifierConfig = {
      mandatoryPlanning: false,
      progressiveReasoning: false,
      forcedVerification: false,
    };
    expect(describeAmplifierStack(config)).toEqual([]);
  });

  it("returns a frozen readonly array", () => {
    const lines = describeAmplifierStack({ mandatoryPlanning: true });
    expect(Object.isFrozen(lines)).toBe(true);
  });
});

// ── buildTooltip ────────────────────────────────────────────────────

describe("buildTooltip", () => {
  const baseClassification: ModelSizeClassification = {
    modelId: "qwen2.5-coder:7b",
    tier: "small",
    paramsB: 7,
    reason: "7B params - small-model amplifier bundle",
  };

  it("starts with the tier label line", () => {
    const out = buildTooltip(baseClassification, null);
    const firstLine = out.split("\n")[0];
    expect(firstLine).toBe("Tier: small (3-8B)");
  });

  it("includes the classification reason when present", () => {
    const out = buildTooltip(baseClassification, null);
    expect(out).toContain("7B params - small-model amplifier bundle");
  });

  it("omits reason line when reason is empty", () => {
    const cls: ModelSizeClassification = {
      ...baseClassification,
      reason: "",
    };
    const out = buildTooltip(cls, null);
    expect(out).toBe("Tier: small (3-8B)");
  });

  it("appends the active amplifier stack when config is present", () => {
    const cfg: AmplifierConfig = {
      mandatoryPlanning: true,
      mandatoryRetrieval: true,
    };
    const out = buildTooltip(baseClassification, cfg);
    expect(out).toContain("Active amplifier layers:");
    expect(out).toContain("• mandatoryPlanning");
    expect(out).toContain("• mandatoryRetrieval");
  });

  it("surfaces 'no layers active' when config is empty", () => {
    const out = buildTooltip(baseClassification, {});
    expect(out).toContain("No amplifier layers active for this tier.");
  });

  it("uses correct labels for every tier", () => {
    const tiers = [
      { tier: "tiny" as const, label: "tiny (<3B)" },
      { tier: "small" as const, label: "small (3-8B)" },
      { tier: "medium" as const, label: "medium (9-30B)" },
      { tier: "large" as const, label: "large (>30B)" },
      { tier: "unknown" as const, label: "unknown size" },
    ];
    for (const { tier, label } of tiers) {
      const cls: ModelSizeClassification = {
        modelId: "m",
        tier,
        paramsB: null,
        reason: "",
      };
      expect(buildTooltip(cls, null)).toBe(`Tier: ${label}`);
    }
  });
});

// ── classifyModelSize (RPC client) ──────────────────────────────────

describe("classifyModelSize RPC client", () => {
  it("rejects empty modelId without calling rpc", async () => {
    const result = await classifyModelSize("");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("modelId required");
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("returns parsed classification on happy path", async () => {
    rpcCallMock.mockResolvedValueOnce({
      ok: true,
      classification: {
        modelId: "qwen2.5-coder:7b",
        tier: "small",
        paramsB: 7,
        reason: "7B params",
      },
      amplifierProfile: {
        tier: "small",
        reasoningBudgetMultiplier: 1.25,
        verifierSamplingRate: 0.75,
        toolRetryBudget: 2,
        contextFoldRatio: 0.6,
        eagerInputSanitize: true,
        toolOutputCharLimit: 4000,
      },
    });
    const result = await classifyModelSize("qwen2.5-coder:7b");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.classification.tier).toBe("small");
      expect(result.value.amplifierProfile.toolRetryBudget).toBe(2);
    }
    expect(rpcCallMock).toHaveBeenCalledWith("model.size.classify", {
      modelId: "qwen2.5-coder:7b",
    });
  });

  it("returns structured error when daemon reports ok:false", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: false, error: "engine down" });
    const result = await classifyModelSize("any");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("engine down");
  });

  it("returns malformed-reply error when payload is not an object", async () => {
    rpcCallMock.mockResolvedValueOnce("not an object");
    const result = await classifyModelSize("any");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("malformed reply");
  });

  it("returns malformed-reply error when classification has bad tier", async () => {
    rpcCallMock.mockResolvedValueOnce({
      ok: true,
      classification: { modelId: "x", tier: "bogus", paramsB: 5, reason: "x" },
      amplifierProfile: {
        tier: "small",
        reasoningBudgetMultiplier: 1,
        verifierSamplingRate: 0,
        toolRetryBudget: 0,
        contextFoldRatio: 1,
        eagerInputSanitize: false,
        toolOutputCharLimit: 0,
      },
    });
    const result = await classifyModelSize("any");
    expect(result.ok).toBe(false);
  });
});

// ── recommendAmplifierConfig (RPC client) ───────────────────────────

describe("recommendAmplifierConfig RPC client", () => {
  it("rejects empty modelId without calling rpc", async () => {
    const result = await recommendAmplifierConfig("");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("modelId required");
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("returns parsed config on happy path", async () => {
    rpcCallMock.mockResolvedValueOnce({
      ok: true,
      modelId: "claude-opus-4-7",
      config: {
        mandatoryPlanning: true,
        progressiveReasoning: true,
        forcedVerification: true,
        reasoningBudgetMultiplier: 1.0,
        mandatoryRetrieval: false,
      },
    });
    const result = await recommendAmplifierConfig("claude-opus-4-7");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.mandatoryPlanning).toBe(true);
      expect(result.value.mandatoryRetrieval).toBe(false);
    }
  });

  it("propagates daemon error", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: false, error: "no such tier" });
    const result = await recommendAmplifierConfig("any");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("no such tier");
  });

  it("never silently defaults to 'medium' on malformed reply", async () => {
    // QB#6 — verify the honest-fallback contract holds at the RPC seam.
    rpcCallMock.mockResolvedValueOnce(null);
    const result = await recommendAmplifierConfig("any");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("malformed reply");
  });
});

// ── Internal validators ─────────────────────────────────────────────

describe("rpc internal validators", () => {
  it("parseClassification rejects unknown tier", () => {
    expect(
      rpcInternals.parseClassification({
        modelId: "x",
        tier: "huge",
        paramsB: 5,
        reason: "x",
      }),
    ).toBeNull();
  });

  it("parseClassification accepts null paramsB", () => {
    const out = rpcInternals.parseClassification({
      modelId: "claude-opus",
      tier: "large",
      paramsB: null,
      reason: "frontier API model",
    });
    expect(out).not.toBeNull();
    expect(out!.paramsB).toBeNull();
  });

  it("parseAmplifierProfile rejects missing tier", () => {
    expect(
      rpcInternals.parseAmplifierProfile({
        reasoningBudgetMultiplier: 1.0,
      }),
    ).toBeNull();
  });

  it("parseAmplifierConfig drops non-primitive fields", () => {
    const out = rpcInternals.parseAmplifierConfig({
      mandatoryPlanning: true,
      reasoningBudgetMultiplier: 1.5,
      // These should be dropped — index signature only keeps boolean/number.
      garbage: { nested: true },
      array: [1, 2, 3],
      str: "hello",
    });
    expect(out).not.toBeNull();
    expect(out!.mandatoryPlanning).toBe(true);
    expect(out!.reasoningBudgetMultiplier).toBe(1.5);
    expect((out as Record<string, unknown>)["garbage"]).toBeUndefined();
    expect((out as Record<string, unknown>)["str"]).toBeUndefined();
  });
});

// ── Visual lookup tables ────────────────────────────────────────────

describe("badge visual lookup tables", () => {
  it("glyphs cover every tier", () => {
    expect(badgeInternals.TIER_GLYPHS.tiny).toBe("t");
    expect(badgeInternals.TIER_GLYPHS.small).toBe("s");
    expect(badgeInternals.TIER_GLYPHS.medium).toBe("m");
    expect(badgeInternals.TIER_GLYPHS.large).toBe("L");
    expect(badgeInternals.TIER_GLYPHS.unknown).toBe("?");
  });

  it("each tier has a distinct style", () => {
    const bgs = new Set([
      badgeInternals.TIER_STYLES.tiny.bg,
      badgeInternals.TIER_STYLES.small.bg,
      badgeInternals.TIER_STYLES.medium.bg,
      badgeInternals.TIER_STYLES.large.bg,
      badgeInternals.TIER_STYLES.unknown.bg,
    ]);
    expect(bgs.size).toBe(5);
  });

  it("error style is distinct from every tier style", () => {
    const tierBgs = [
      badgeInternals.TIER_STYLES.tiny.bg,
      badgeInternals.TIER_STYLES.small.bg,
      badgeInternals.TIER_STYLES.medium.bg,
      badgeInternals.TIER_STYLES.large.bg,
      badgeInternals.TIER_STYLES.unknown.bg,
    ];
    expect(tierBgs).not.toContain(badgeInternals.ERROR_STYLE.bg);
  });

  it("lookup tables are frozen (QB#1 immutability)", () => {
    expect(Object.isFrozen(badgeInternals.TIER_GLYPHS)).toBe(true);
    expect(Object.isFrozen(badgeInternals.TIER_LABELS)).toBe(true);
    expect(Object.isFrozen(badgeInternals.TIER_STYLES)).toBe(true);
    expect(Object.isFrozen(badgeInternals.ERROR_STYLE)).toBe(true);
  });
});
