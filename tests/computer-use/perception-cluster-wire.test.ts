/**
 * perception-cluster-wire — runtime caller tests for the three
 * previously-zombie modules from src/intelligence/perception/:
 *   - page-comprehension.ts          (via PerceptionAdapter.summarizePage)
 *   - element-resolver.ts            (via ComputerUseAgent.locateElement)
 *   - screenshot-anchored-memory.ts  (via ComputerUseAgent.recordScreenshot*)
 *
 * Each wire is exercised at the public-API surface so we'd catch any
 * accidental unwiring + feature-flag regression. The tests also verify
 * the honest-stub behaviour required by QB#6 (no fabricated coordinates,
 * no silent success) and the per-instance state required by QB#7 (each
 * agent owns its own AnchoredIndex).
 */

import { describe, expect, it, vi } from "vitest";
import { ComputerUseAgent } from "../../src/computer-use/computer-agent.js";
import {
  MAX_OCR_SCREENSHOT_BYTES,
  PerceptionEngine,
} from "../../src/computer-use/perception-engine.js";
import { PerceptionAdapter } from "../../src/computer-use/perception-adapter.js";
import type {
  ActiveWindow,
  CUGuardrails,
  Perception,
  ScreenElement,
} from "../../src/computer-use/types.js";
import type {
  ElementCandidate,
  LLMResolver,
} from "../../src/intelligence/perception/element-resolver.js";
import type { AnchoredObservation } from "../../src/intelligence/perception/screenshot-anchored-memory.js";
import { ProvenanceTracker } from "../../src/security/provenance-tracker.js";

// ── Test fixtures ─────────────────────────────────────────────────────

const NO_GUARDRAILS: CUGuardrails = {
  blockedDomains: [],
  maxActionsPerMinute: 999,
  requirePermissionFor: [],
  redactPasswords: false,
};

const ACTIVE_WIN: ActiveWindow = {
  name: "Test",
  app: "Test",
  pid: 0,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};

function makeButton(label: string, x: number, y: number): ScreenElement {
  return {
    index: 0,
    type: "button",
    label,
    x,
    y,
    width: 80,
    height: 30,
    focused: false,
    disabled: false,
  };
}

function makePerception(elements: readonly ScreenElement[]): Perception {
  return {
    screenshot: null,
    a11yTree: null,
    elements,
    activeWindow: ACTIVE_WIN,
    timestamp: Date.now(),
  };
}

function makeAgent(opts: Parameters<typeof ComputerUseAgent.prototype.constructor>[0] = {}) {
  const perception = new PerceptionEngine("darwin");
  vi.spyOn(perception, "perceive").mockImplementation(
    async () => makePerception([makeButton("Submit", 200, 300), makeButton("Cancel", 400, 300)]),
  );
  return new ComputerUseAgent({
    perception,
    guardrails: NO_GUARDRAILS,
    disableHumanize: true,
    ...opts,
  });
}

// ── page-comprehension wire (perception-adapter) ──────────────────────

describe("perception-cluster-wire — page-comprehension via PerceptionAdapter", () => {
  it("summarizePage returns null when wire is disabled", () => {
    const adapter = new PerceptionAdapter({ enablePageComprehension: false });
    expect(adapter.isPageComprehensionEnabled()).toBe(false);
    expect(adapter.summarizePage("<html><title>Hi</title></html>")).toBe(null);
  });

  it("summarizePage returns null for empty/undefined snapshot", () => {
    const adapter = new PerceptionAdapter();
    expect(adapter.summarizePage(undefined)).toBe(null);
    expect(adapter.summarizePage("")).toBe(null);
  });

  it("summarizePage returns typed PageSummary for real HTML", () => {
    const adapter = new PerceptionAdapter();
    expect(adapter.isPageComprehensionEnabled()).toBe(true);
    const html =
      "<html><head><title>Welcome</title></head>" +
      "<body><main>Hello world from WOTANN</main>" +
      '<a href="/buy">Buy now</a>' +
      "</body></html>";
    const summary = adapter.summarizePage(html);
    expect(summary).not.toBe(null);
    if (!summary) return;
    expect(summary.title).toBe("Welcome");
    expect(summary.wordCount).toBeGreaterThan(0);
    expect(summary.callToActions.some((c) => c.text === "Buy now")).toBe(true);
  });

  it("adapt attaches pageSummary to text-only output with htmlSnapshot extra", () => {
    const adapter = new PerceptionAdapter();
    const perception = makePerception([makeButton("Submit", 200, 300)]);
    const out = adapter.adapt(perception, "text-only", 200_000, {
      htmlSnapshot: "<html><title>T</title><body><main>Hi</main></body></html>",
    });
    expect(out.pageSummary).toBeDefined();
    expect(out.pageSummary?.title).toBe("T");
    // Page summary is prepended to text description for text-only models.
    expect(out.textDescription).toContain("Page:");
    expect(out.textDescription).toContain("Active window");
  });

  it("adapt without htmlSnapshot does not include pageSummary", () => {
    const adapter = new PerceptionAdapter();
    const perception = makePerception([makeButton("Submit", 200, 300)]);
    const out = adapter.adapt(perception, "text-only", 200_000);
    expect(out.pageSummary).toBeUndefined();
  });

  it("adapt respects enablePageComprehension=false flag", () => {
    const adapter = new PerceptionAdapter({ enablePageComprehension: false });
    const perception = makePerception([makeButton("Submit", 200, 300)]);
    const out = adapter.adapt(perception, "text-only", 200_000, {
      htmlSnapshot: "<html><title>T</title></html>",
    });
    expect(out.pageSummary).toBeUndefined();
  });
});

// ── element-resolver wire (computer-agent.locateElement) ──────────────

describe("perception-cluster-wire — element-resolver via locateElement", () => {
  it("locateElement falls back to snapshot label-match when no LLM", async () => {
    const agent = makeAgent();
    expect(agent.isLocateElementEnabled()).toBe(true);
    expect(agent.getLLMResolver()).toBe(null);
    const result = await agent.locateElement("Submit button");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.candidates[0]?.label).toBe("Submit");
    expect(result.candidates[0]?.source).toBe("label-match");
  });

  it("locateElement uses injected LLM resolver when present", async () => {
    const llmCandidate: ElementCandidate = {
      bbox: { x: 999, y: 999, w: 50, h: 50 },
      confidence: 0.95,
      label: "LLM-found Submit",
      source: "llm",
    };
    const llmResolver: LLMResolver = {
      resolve: vi.fn(async () => [llmCandidate]),
    };
    const agent = makeAgent({ llmResolver });
    expect(agent.getLLMResolver()).toBe(llmResolver);
    const result = await agent.locateElement("Submit button");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.candidates[0]?.source).toBe("llm");
    expect(result.candidates[0]?.confidence).toBe(0.95);
    expect(llmResolver.resolve).toHaveBeenCalledTimes(1);
  });

  it("locateElement returns no-llm honestly when wire is disabled", async () => {
    const agent = makeAgent({ enableLocateElement: false });
    expect(agent.isLocateElementEnabled()).toBe(false);
    const result = await agent.locateElement("Submit button");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("no-llm");
    expect(result.detail).toContain("disabled");
  });

  it("locateElement returns empty-input for blank description", async () => {
    const agent = makeAgent();
    const result = await agent.locateElement("");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("empty-input");
  });

  it("locateElement returns no-llm when no LLM and no a11y match", async () => {
    const agent = makeAgent();
    const result = await agent.locateElement("nonexistent-widget-xyz");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("no-llm");
  });

  it("locateElementClickPoint reduces top candidate to (x,y)", async () => {
    const agent = makeAgent();
    const point = await agent.locateElementClickPoint("Submit");
    expect(point).not.toBe(null);
    if (!point) return;
    // bbox(200,300,80,30) → center (240, 315)
    expect(point.x).toBe(240);
    expect(point.y).toBe(315);
    expect(point.candidate.label).toBe("Submit");
  });

  it("locateElementClickPoint returns null when locate fails", async () => {
    const agent = makeAgent({ enableLocateElement: false });
    expect(await agent.locateElementClickPoint("any")).toBe(null);
  });

  it("locateElement accepts an externally-supplied perception (no re-perceive)", async () => {
    const agent = makeAgent();
    const perceiveSpy = vi.spyOn(agent["perception"], "perceive");
    const custom = makePerception([makeButton("Login", 50, 50)]);
    const result = await agent.locateElement("Login", { perception: custom });
    expect(perceiveSpy).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.candidates[0]?.label).toBe("Login");
  });
});

// ── screenshot-anchored-memory wire (computer-agent) ──────────────────

describe("perception-cluster-wire — anchored-memory via computer-agent", () => {
  it("agent starts with an empty AnchoredIndex (per-instance, QB#7)", () => {
    const a = makeAgent();
    const b = makeAgent();
    expect(a.isAnchoredMemoryEnabled()).toBe(true);
    expect(a.getAnchoredIndex()).not.toBe(b.getAnchoredIndex());
    expect(a.lookupScreenshotRegion({
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 10, h: 10 },
    })).toEqual([]);
  });

  it("recordScreenshotObservation rebinds to a NEW index (QB#1 immutability)", () => {
    const agent = makeAgent();
    const before = agent.getAnchoredIndex();
    const obs: AnchoredObservation = {
      id: "o1",
      screenshotId: "s1",
      region: { x: 10, y: 10, w: 50, h: 50 },
      note: "clicked Submit",
      timestamp: 1000,
      kind: "action",
    };
    const after = agent.recordScreenshotObservation(obs);
    expect(after).not.toBe(before);
    expect(agent.getAnchoredIndex()).toBe(after);
  });

  it("lookupScreenshotRegion finds the recorded observation", () => {
    const agent = makeAgent();
    agent.recordScreenshotObservation({
      id: "o1",
      screenshotId: "s1",
      region: { x: 100, y: 100, w: 40, h: 40 },
      note: "saw Submit",
      timestamp: 1,
      kind: "observation",
    });
    const hits = agent.lookupScreenshotRegion({
      screenshotId: "s1",
      region: { x: 110, y: 110, w: 10, h: 10 },
    });
    expect(hits.length).toBe(1);
    expect(hits[0]?.id).toBe("o1");
  });

  it("lookupScreenshotPoint finds observations whose region contains (x,y)", () => {
    const agent = makeAgent();
    agent.recordScreenshotObservation({
      id: "o2",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 100, h: 100 },
      note: "viewport",
      timestamp: 2,
    });
    const hits = agent.lookupScreenshotPoint({ screenshotId: "s1", x: 50, y: 50 });
    expect(hits.length).toBe(1);
    expect(hits[0]?.id).toBe("o2");
  });

  it("anchored-memory wire honestly no-ops when disabled", () => {
    const agent = makeAgent({ enableAnchoredMemory: false });
    expect(agent.isAnchoredMemoryEnabled()).toBe(false);
    const before = agent.getAnchoredIndex();
    const after = agent.recordScreenshotObservation({
      id: "o-disabled",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 10, h: 10 },
      note: "ignored",
      timestamp: 0,
    });
    expect(after).toBe(before);
    expect(agent.lookupScreenshotRegion({
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 10, h: 10 },
    })).toEqual([]);
    expect(agent.lookupScreenshotPoint({ screenshotId: "s1", x: 0, y: 0 })).toEqual([]);
  });

  it("lookups respect kind filter via the LookupRegionQuery option", () => {
    const agent = makeAgent();
    agent.recordScreenshotObservation({
      id: "act",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 100, h: 100 },
      note: "click",
      timestamp: 1,
      kind: "action",
    });
    agent.recordScreenshotObservation({
      id: "err",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 100, h: 100 },
      note: "boom",
      timestamp: 2,
      kind: "error",
    });
    const actions = agent.lookupScreenshotRegion({
      screenshotId: "s1",
      region: { x: 10, y: 10, w: 5, h: 5 },
      kind: "action",
    });
    expect(actions.length).toBe(1);
    expect(actions[0]?.id).toBe("act");
  });

  it("constructor accepts a pre-seeded AnchoredIndex", async () => {
    const seedAgent = makeAgent();
    seedAgent.recordScreenshotObservation({
      id: "seed",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 10, h: 10 },
      note: "seeded",
      timestamp: 1,
    });
    const seeded = seedAgent.getAnchoredIndex();
    const heir = makeAgent({ anchoredIndex: seeded });
    expect(heir.getAnchoredIndex()).toBe(seeded);
    expect(heir.lookupScreenshotPoint({ screenshotId: "s1", x: 5, y: 5 })[0]?.id).toBe("seed");
  });
});

// ── screenshot OCR provenance wire (perception-engine) ──────────────

describe("perception-cluster-wire — OCR provenance via perception-engine", () => {
  it("rejects oversized screenshots before invoking OCR", async () => {
    const perception = new PerceptionEngine("linux");
    const extract = vi.spyOn(
      perception as unknown as { extractTextRegions: (path: string) => Promise<unknown> },
      "extractTextRegions",
    );

    await expect(
      perception.ocrFromBase64("A".repeat(Math.ceil(MAX_OCR_SCREENSHOT_BYTES / 3) * 4 + 1)),
    ).rejects.toThrow(`OCR screenshot exceeds ${MAX_OCR_SCREENSHOT_BYTES} byte limit`);
    expect(extract).not.toHaveBeenCalled();
  });

  it("registers extracted OCR spans when a provenance tracker is wired", async () => {
    const tracker = new ProvenanceTracker();
    const perception = new PerceptionEngine("linux", { rows: 1, cols: 1 }, {}, tracker);
    vi.spyOn(perception as unknown as { extractTextRegions: (path: string) => Promise<unknown> }, "extractTextRegions")
      .mockResolvedValue([
        {
          text: "copied-ocr-target-42",
          x: 10,
          y: 10,
          width: 100,
          height: 18,
          confidence: 0.99,
        },
      ]);
    vi.spyOn(perception as unknown as { getImageDimensions: (path: string) => Promise<unknown> }, "getImageDimensions")
      .mockResolvedValue({ width: 200, height: 100 });

    await perception.ocrFromBase64(Buffer.from("fake-image").toString("base64"));

    expect(tracker.traceArguments({ text: "copied-ocr-target-42" }).sources[0]?.kind).toBe(
      "screenshot-ocr",
    );
  });
});
