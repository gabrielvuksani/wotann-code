/**
 * Smoke test for the public-API re-exports added in the May-2026
 * backlog-port pass. Embedders (Tauri shell, iOS bridge, future
 * third-party packages) reach the modules via `import { ... } from
 * "wotann/lib"` and a dropped re-export breaks them silently.
 *
 * This test catches:
 *   - missing exports (compile-time TS error)
 *   - renamed-but-not-aliased symbols (the alias chain stays intact)
 *   - one happy-path call per module so a circular-import or other
 *     load-time failure surfaces here, not in production.
 */
import { describe, expect, it } from "vitest";
import * as lib from "../src/lib.js";

describe("lib.ts — backlog port re-exports", () => {
  it("OSV preflight + helpers are exposed", async () => {
    expect(typeof lib.osvPreflight).toBe("function");
    expect(typeof lib.osvCheckServer).toBe("function");
    expect(typeof lib.osvCheckServers).toBe("function");
    expect(typeof lib.osvClassifySeverity).toBe("function");
    expect(typeof lib.osvExtractPackage).toBe("function");
    expect(typeof lib.osvBlockedServers).toBe("function");
    expect(typeof lib.osvWarningServers).toBe("function");
    expect(typeof lib.osvFormatReport).toBe("function");
    // Smoke: skip:true returns proceed with no network call.
    const v = await lib.osvPreflight([{ name: "x", command: "npx", args: [] }], {
      skip: true,
    });
    expect(v.proceed).toBe(true);
  });

  it("effort-cascade classifier + helpers are exposed", () => {
    expect(typeof lib.classifyEffort).toBe("function");
    expect(typeof lib.cascadeProbe).toBe("function");
    expect(typeof lib.nextEffortTier).toBe("function");
    expect(typeof lib.effortTierAtLeast).toBe("function");
    expect(lib.EFFORT_ORDER).toEqual(["minimal", "low", "medium", "high"]);
    expect(lib.classifyEffort("rename")).toBe("minimal");
  });

  it("recipe finalOutput validator is exposed", () => {
    expect(typeof lib.validateFinalOutput).toBe("function");
    expect(typeof lib.formatFinalOutputErrors).toBe("function");
    const r = lib.validateFinalOutput("hi", { type: "string", minLength: 1 });
    expect(r.ok).toBe(true);
  });

  it("description-optimizer + activation-telemetry are exposed", async () => {
    expect(typeof lib.optimizeDescription).toBe("function");
    expect(typeof lib.evaluateDescription).toBe("function");
    expect(typeof lib.generateHeuristicRewrites).toBe("function");
    expect(typeof lib.descriptionHeuristicScorer).toBe("function");
    expect(typeof lib.SkillActivationTelemetry).toBe("function");
    expect(typeof lib.extractCorpusForSkill).toBe("function");
    expect(typeof lib.loadTelemetryLog).toBe("function");

    const r = await lib.evaluateDescription(
      "auth login",
      ["Add auth"],
      ["Render component"],
    );
    expect(typeof r.f1).toBe("number");
  });

  it("session-rewind helpers are exposed", () => {
    expect(typeof lib.rewindByMessages).toBe("function");
    expect(typeof lib.rewindBySteps).toBe("function");
    expect(typeof lib.turnCount).toBe("function");
    expect(typeof lib.userMessageIndices).toBe("function");
    expect(lib.userMessageIndices([])).toEqual([]);
  });

  it("chrome-devtools + a11y refs are exposed", () => {
    expect(typeof lib.axTreeSnapshot).toBe("function");
    expect(typeof lib.parseAxTree).toBe("function");
    expect(typeof lib.findAxNode).toBe("function");
    expect(typeof lib.perfTraceInsights).toBe("function");
    expect(typeof lib.perfTraceWithInsights).toBe("function");
    expect(typeof lib.lighthouseAudit).toBe("function");
    expect(lib.allDevtoolsToolKinds.length).toBeGreaterThan(0);
    const insights = lib.perfTraceInsights({});
    expect(insights.cumulativeLayoutShift).toBe(0);
  });

  it("research-strategies + IterDRAG are exposed", async () => {
    expect(typeof lib.dualConfidenceSearch).toBe("function");
    expect(typeof lib.recursivelyDecompose).toBe("function");
    expect(typeof lib.iterDrag).toBe("function");
    expect(typeof lib.iterDragNodes).toBe("function");
    expect(typeof lib.rephraseQuery).toBe("function");
    expect(typeof lib.defaultCompoundCheck).toBe("function");

    const r = await lib.dualConfidenceSearch(
      "test",
      async () => [{ url: "u" }],
      { rephrase: () => "twin" },
    );
    expect(typeof r.confidence).toBe("number");
  });

  it("run-manifest + renderers are exposed", () => {
    expect(typeof lib.buildManifest).toBe("function");
    expect(typeof lib.renderManifestMarkdown).toBe("function");
    expect(typeof lib.renderManifestJson).toBe("function");

    const m = lib.buildManifest({
      id: "smoke",
      startedAt: 0,
      endedAt: 1,
      frames: [],
    });
    expect(m.id).toBe("smoke");
  });
});
