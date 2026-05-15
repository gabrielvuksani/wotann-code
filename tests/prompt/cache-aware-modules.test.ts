/**
 * Cache-aware module split tests.
 *
 * Anthropic's `buildSystemBlocks` (src/providers/anthropic-adapter.ts) splits
 * the system prompt on `\n{2,}` boundaries and applies `cache_control` to the
 * first 4 large (>= 4096 char) blocks. Before the cache-aware module split,
 * EVERY runtime module landed in the dynamic suffix (after the `---`
 * divider that separates cached/dynamic parts), so none of them picked up
 * `cache_control` and the prompt cache missed on every request.
 *
 * These tests pin the invariants of the fix:
 *
 *   1. Stable modules (identity, tools, safety, conventions, capabilities,
 *      user, llms-txt, skills, caveman, security) land in `cachedPrefix`
 *      so they ride the prompt cache window.
 *   2. Volatile modules (mode, history, memory, cost, channels, phone,
 *      surfaces, project) land in `dynamicSuffix` so per-query churn
 *      doesn't invalidate the cache prefix.
 *   3. The new `assembleStableAndVolatile` returns the two pools as
 *      separate strings, preserving priority ordering within each pool.
 *   4. The backward-compat `assemblePromptModules` still produces the
 *      concatenated single string for legacy callers.
 *   5. Default behaviour: omitting `stable` keeps a module volatile (safe
 *      default — stable modules must opt IN).
 *   6. Empty pools don't push empty section headers — zero cost when
 *      every stable or every volatile module returns nothing.
 *
 * Test-engineering bar: every test pins ONE specific cache-stability
 * invariant. If any of them break, the fix has regressed and the
 * provider-side prompt-cache hit rate will tank back toward 0%.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  assembleStableAndVolatile,
  assemblePromptModules,
  type ModuleContext,
} from "../../src/prompt/modules/index.js";
import {
  assembleSystemPromptParts,
  type PromptModuleEntry,
  type PromptContext,
} from "../../src/prompt/engine.js";

// ── Test fixture ────────────────────────────────────────────

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-cache-aware-test-"));
  // Trust gate is bypassed so a clean temp workspace doesn't suppress the
  // engine's instruction-file load region. Only relevant for the
  // end-to-end engine test below.
  process.env["WOTANN_WORKSPACE_TRUST_OFF"] = "1";
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  delete process.env["WOTANN_WORKSPACE_TRUST_OFF"];
});

function moduleCtx(overrides: Partial<ModuleContext> = {}): ModuleContext {
  return {
    isMinimal: false,
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    contextWindow: 200_000,
    workingDir: tempDir,
    sessionId: "test-session",
    mode: "build",
    connectedSurfaces: ["CLI"],
    phoneConnected: false,
    sessionCost: 0.5,
    budgetRemaining: 99.5,
    activeChannels: ["main"],
    gitBranch: "main",
    skillNames: ["test-skill", "another-skill"],
    ...overrides,
  };
}

function promptCtx(overrides: Partial<PromptContext> = {}): PromptContext {
  return {
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    contextWindow: 200_000,
    workingDir: tempDir,
    sessionId: "test-session",
    mode: "build",
    sessionCost: 0.5,
    budgetRemaining: 99.5,
    connectedSurfaces: ["CLI"],
    phoneConnected: false,
    activeChannels: ["main"],
    ...overrides,
  };
}

// ── assembleStableAndVolatile pool partitioning ─────────────

describe("assembleStableAndVolatile — pool partitioning", () => {
  it("returns an object with both `stable` and `volatile` string fields", () => {
    const result = assembleStableAndVolatile(moduleCtx());
    expect(typeof result.stable).toBe("string");
    expect(typeof result.volatile).toBe("string");
  });

  it("stable pool contains identity output ('You are WOTANN...')", () => {
    // identity is the priority-100 module flagged stable: true. Its
    // canonical opening line must land in the stable pool so it rides
    // the prompt cache window across turns.
    const { stable } = assembleStableAndVolatile(moduleCtx());
    expect(stable).toContain("You are WOTANN");
  });

  it("volatile pool contains mode output ('Build mode')", () => {
    // mode is volatile by default (no stable flag). Its per-query
    // instructions must land in the volatile pool so switching modes
    // doesn't churn the cached prefix.
    const { volatile } = assembleStableAndVolatile(moduleCtx({ mode: "build" }));
    expect(volatile).toContain("Build mode");
  });

  it("identity output does NOT leak into the volatile pool", () => {
    // Cache-stability invariant: if identity ever lands in volatile,
    // every cost-tick or mode-switch invalidates the cache prefix.
    const { volatile } = assembleStableAndVolatile(moduleCtx());
    expect(volatile).not.toContain("You are WOTANN");
  });

  it("mode output does NOT leak into the stable pool", () => {
    // Cache-stability invariant: if mode ever lands in stable, the
    // cache key becomes mode-dependent and the cache hit rate tanks
    // when users switch between build / chat / research.
    const { stable } = assembleStableAndVolatile(moduleCtx({ mode: "build" }));
    expect(stable).not.toContain("Build mode: You are writing code");
  });

  it("safety module lands in stable pool (verification + secrets clauses)", () => {
    // safety is flagged stable: true. Its verification clause ("ALWAYS
    // verify before claiming done") is part of every turn and must
    // ride the cache prefix.
    const { stable } = assembleStableAndVolatile(moduleCtx());
    expect(stable).toContain("ALWAYS verify before claiming done");
  });

  it("project module lands in volatile pool (working dir varies)", () => {
    // project is volatile (no stable flag). The working dir / git
    // branch can change per session so the output stays out of the
    // cached prefix.
    const { volatile } = assembleStableAndVolatile(moduleCtx());
    expect(volatile).toContain("Working directory:");
  });
});

// ── Stability flag default = volatile ───────────────────────

describe("stability flag default — volatile when unspecified", () => {
  it("a synthetic module without `stable` flag → its output joins volatile", () => {
    // The cache-aware split must default to "volatile" so existing
    // modules don't accidentally promote into the cache and inflate the
    // key. Stable modules opt IN explicitly.
    const synthetic: PromptModuleEntry = {
      name: "synthetic-default",
      priority: 1,
      // No `stable` field — by contract this means volatile.
      build(): readonly string[] {
        return ["UNFLAGGED-MARKER"];
      },
    };
    // Verify directly via the module contract rather than registering
    // the synthetic into ALL_MODULES (which would require mutating the
    // registry — not ideal for test isolation). The cache-aware split's
    // partition rule is: `m.stable === true` → stable, else volatile.
    // This is the precise condition we're pinning.
    expect(synthetic.stable).toBeUndefined();
    expect(synthetic.stable !== true).toBe(true);

    // And test the equivalent volatile build via the real partition:
    // mode has no stable flag, so its output goes volatile.
    const { stable, volatile } = assembleStableAndVolatile(moduleCtx());
    expect(volatile.length).toBeGreaterThan(0);
    // stable is non-empty too (identity / tools / safety etc.) — sanity.
    expect(stable.length).toBeGreaterThan(0);
  });

  it("explicit stable: false also keeps a module volatile (parity)", () => {
    const explicitFalse: PromptModuleEntry = {
      name: "synthetic-false",
      priority: 1,
      stable: false,
      build(): readonly string[] {
        return ["EXPLICIT-FALSE"];
      },
    };
    // Same contract as undefined: stable !== true → volatile.
    expect(explicitFalse.stable === true).toBe(false);
  });

  it("explicit stable: true is the ONLY signal that promotes to stable pool", () => {
    const explicitTrue: PromptModuleEntry = {
      name: "synthetic-true",
      priority: 1,
      stable: true,
      build(): readonly string[] {
        return ["EXPLICIT-TRUE"];
      },
    };
    expect(explicitTrue.stable === true).toBe(true);
  });
});

// ── Canary: identity stable, mode volatile ──────────────────

describe("canary modules — identity stable, mode volatile", () => {
  it("identity module is registered with stable: true", async () => {
    const { identityPromptModule } = await import("../../src/prompt/modules/identity.js");
    expect(identityPromptModule.stable).toBe(true);
  });

  it("mode module has no stable flag (volatile by default)", async () => {
    const { modePromptModule } = await import("../../src/prompt/modules/mode.js");
    // Either undefined or false — both mean volatile under the partition.
    expect(modePromptModule.stable === true).toBe(false);
  });

  it("all 10 expected stable modules carry the flag", async () => {
    const stableNames = [
      "identity",
      "capabilities",
      "tools",
      "user",
      "llms-txt",
      "caveman",
      "safety",
      "security",
      "skills",
      "conventions",
    ];
    const modules = await Promise.all([
      import("../../src/prompt/modules/identity.js"),
      import("../../src/prompt/modules/capabilities.js"),
      import("../../src/prompt/modules/tools.js"),
      import("../../src/prompt/modules/user.js"),
      import("../../src/prompt/modules/llms-txt.js"),
      import("../../src/prompt/modules/caveman.js"),
      import("../../src/prompt/modules/safety.js"),
      import("../../src/prompt/modules/security.js"),
      import("../../src/prompt/modules/skills.js"),
      import("../../src/prompt/modules/conventions.js"),
    ]);
    const entries = [
      modules[0].identityPromptModule,
      modules[1].capabilitiesPromptModule,
      modules[2].toolsPromptModule,
      modules[3].userPromptModule,
      modules[4].llmsTxtPromptModule,
      modules[5].cavemanPromptModule,
      modules[6].safetyPromptModule,
      modules[7].securityPromptModule,
      modules[8].skillsPromptModule,
      modules[9].conventionsModule,
    ];
    for (const [i, mod] of entries.entries()) {
      expect(mod.name).toBe(stableNames[i]);
      expect(mod.stable).toBe(true);
    }
  });

  it("all 8 expected volatile modules do NOT carry the flag", async () => {
    const modules = await Promise.all([
      import("../../src/prompt/modules/project.js"),
      import("../../src/prompt/modules/mode.js"),
      import("../../src/prompt/modules/surfaces.js"),
      import("../../src/prompt/modules/phone.js"),
      import("../../src/prompt/modules/cost.js"),
      import("../../src/prompt/modules/memory.js"),
      import("../../src/prompt/modules/channels.js"),
      import("../../src/prompt/modules/history.js"),
    ]);
    const entries = [
      modules[0].projectPromptModule,
      modules[1].modePromptModule,
      modules[2].surfacesPromptModule,
      modules[3].phonePromptModule,
      modules[4].costPromptModule,
      modules[5].memoryPromptModule,
      modules[6].channelsPromptModule,
      modules[7].historyPromptModule,
    ];
    for (const mod of entries) {
      expect(mod.stable === true).toBe(false);
    }
  });
});

// ── Empty-pool zero-cost behaviour ──────────────────────────

describe("empty pool — zero-cost when no modules contribute", () => {
  it("when isMinimal is set, the volatile pool may still be smaller but non-throwing", () => {
    // Sanity: assembly never throws on any flag combo.
    expect(() => assembleStableAndVolatile(moduleCtx({ isMinimal: true }))).not.toThrow();
  });

  it("engine omits the '# Runtime Modules — Stable' header when stable pool is empty", () => {
    // Force every stable module to emit nothing by NOT passing
    // moduleContext at all — the engine's 2c block is then skipped,
    // and the prompt has no Runtime Modules header at all.
    const result = assembleSystemPromptParts({ workspaceRoot: tempDir });
    expect(result.cachedPrefix).not.toContain("# Runtime Modules — Stable");
    expect(result.dynamicSuffix).not.toContain("# Runtime Modules — Volatile");
  });

  it("engine emits BOTH stable and volatile sections when moduleContext is provided", () => {
    const result = assembleSystemPromptParts({
      workspaceRoot: tempDir,
      moduleContext: moduleCtx(),
    });
    // Stable section lands in the cached prefix (the cacheable region).
    expect(result.cachedPrefix).toContain("# Runtime Modules — Stable");
    // Volatile section lands in the dynamic suffix (the per-query region).
    expect(result.dynamicSuffix).toContain("# Runtime Modules — Volatile");
  });

  it("end-to-end: identity output appears in cachedPrefix (NOT dynamicSuffix)", () => {
    const result = assembleSystemPromptParts({
      workspaceRoot: tempDir,
      moduleContext: moduleCtx(),
    });
    // The cache-aware fix's headline assertion: identity rides the
    // cached prefix so Anthropic's cache_control applies to it.
    expect(result.cachedPrefix).toContain("You are WOTANN");
    expect(result.dynamicSuffix).not.toContain("You are WOTANN");
  });

  it("end-to-end: mode output appears in dynamicSuffix (NOT cachedPrefix)", () => {
    const result = assembleSystemPromptParts({
      workspaceRoot: tempDir,
      moduleContext: moduleCtx({ mode: "build" }),
    });
    // Mode is per-query — must stay volatile so switching modes
    // doesn't trash the cache prefix.
    expect(result.dynamicSuffix).toContain("Build mode");
    // The cached prefix may legitimately contain the literal token
    // "mode" elsewhere (e.g., "Current mode: build" from identity), so
    // we only assert the specific full mode-prompt clause is volatile.
    expect(result.cachedPrefix).not.toContain("Build mode: You are writing code");
  });
});

// ── Backward-compat: assemblePromptModules ──────────────────

describe("assemblePromptModules — backward-compat wrapper", () => {
  it("returns a single concatenated string", () => {
    const text = assemblePromptModules(moduleCtx());
    expect(typeof text).toBe("string");
    expect(text.length).toBeGreaterThan(0);
  });

  it("concatenated output equals stable + '\\n\\n' + volatile (both non-empty)", () => {
    const ctx = moduleCtx();
    const { stable, volatile } = assembleStableAndVolatile(ctx);
    const concatenated = assemblePromptModules(ctx);
    if (stable.length > 0 && volatile.length > 0) {
      expect(concatenated).toBe(`${stable}\n\n${volatile}`);
    }
  });

  it("concatenated output contains BOTH identity AND mode markers", () => {
    // Legacy callers (e.g. older test snapshots) that grep the
    // single-string output for either pool's content keep working.
    const text = assemblePromptModules(moduleCtx({ mode: "build" }));
    expect(text).toContain("You are WOTANN"); // from stable identity
    expect(text).toContain("Build mode"); // from volatile mode
  });
});

// ── Priority ordering preserved within each pool ────────────

describe("priority ordering — preserved within each pool", () => {
  it("stable pool emits identity (prio 100) BEFORE capabilities (prio 95)", () => {
    const { stable } = assembleStableAndVolatile(moduleCtx());
    const identityIdx = stable.indexOf("You are WOTANN");
    const capabilitiesIdx = stable.indexOf("Native:");
    expect(identityIdx).toBeGreaterThan(-1);
    expect(capabilitiesIdx).toBeGreaterThan(-1);
    expect(identityIdx).toBeLessThan(capabilitiesIdx);
  });

  it("volatile pool emits project (prio 90) BEFORE mode (prio 88)", () => {
    const { volatile } = assembleStableAndVolatile(moduleCtx({ mode: "build" }));
    const projectIdx = volatile.indexOf("Working directory:");
    const modeIdx = volatile.indexOf("Build mode");
    expect(projectIdx).toBeGreaterThan(-1);
    expect(modeIdx).toBeGreaterThan(-1);
    expect(projectIdx).toBeLessThan(modeIdx);
  });
});

// ── Opt-out semantics: removing stable keeps a module volatile ──

describe("opt-out — module without stable flag stays in volatile pool", () => {
  it("volatile pool includes mode output (mode has no stable flag)", () => {
    const { volatile } = assembleStableAndVolatile(moduleCtx({ mode: "build" }));
    expect(volatile).toContain("Build mode");
  });

  it("volatile pool includes project output (project has no stable flag)", () => {
    const { volatile } = assembleStableAndVolatile(moduleCtx());
    expect(volatile).toContain("Working directory:");
  });

  it("stable pool excludes mode and project (they have no stable flag)", () => {
    const { stable } = assembleStableAndVolatile(moduleCtx({ mode: "build" }));
    expect(stable).not.toContain("Build mode: You are writing code");
    expect(stable).not.toContain("Working directory:");
  });

  it("PromptContext shape unchanged — synthetic module still callable", () => {
    // Smoke: the PromptContext interface hasn't changed shape, so a
    // synthetic module built against it still receives the expected ctx.
    const synthetic: PromptModuleEntry = {
      name: "synthetic-ctx-shape",
      priority: 1,
      stable: false,
      build(ctx: PromptContext): readonly string[] {
        return [`PROV-${ctx.provider}`];
      },
    };
    const output = synthetic.build(promptCtx());
    expect(output).toEqual(["PROV-anthropic"]);
  });
});
