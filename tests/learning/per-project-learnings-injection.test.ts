import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  recordProjectLearning,
  loadProjectLearnings,
  injectPerProjectLearnings,
  persistExtractedLearning,
  projectLearningsPath,
} from "../../src/learning/per-project-learnings-injection.js";
import type { Learning } from "../../src/learning/cross-session.js";

function freshLearning(overrides: Partial<Learning> = {}): Learning {
  return {
    id: "id-" + Math.random().toString(36).slice(2),
    type: "error_pattern",
    trigger: "TypeError: cannot read property X of undefined",
    content: "Always check optional chaining on response.data",
    frequency: 1,
    lastSeen: new Date().toISOString(),
    firstSeen: new Date().toISOString(),
    confidence: 0.6,
    source: "session-1",
    ...overrides,
  };
}

describe("per-project-learnings — record + load", () => {
  let homeDir: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), "wotann-pll-test-"));
    prevHome = process.env["WOTANN_HOME"];
    process.env["WOTANN_HOME"] = homeDir;
  });

  afterEach(() => {
    if (prevHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = prevHome;
    }
    try {
      rmSync(homeDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("creates the directory + file on first record", () => {
    const root = "/tmp/my-project";
    const stored = recordProjectLearning(root, freshLearning());
    expect(stored.projectRoot).toBe(root);

    const path = projectLearningsPath(root);
    expect(path.startsWith(homeDir)).toBe(true);

    const loaded = loadProjectLearnings(root);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]!.content).toBe(stored.content);
  });

  it("returns [] for an unknown project", () => {
    expect(loadProjectLearnings("/never/seen")).toEqual([]);
  });

  it("survives malformed JSONL lines", () => {
    const root = "/tmp/another-project";
    const path = projectLearningsPath(root);
    mkdirSync(join(homeDir, "learnings"), { recursive: true });
    const good = JSON.stringify({ ...freshLearning(), projectRoot: root });
    writeFileSync(path, good + "\n{not json\n", "utf-8");
    const loaded = loadProjectLearnings(root);
    expect(loaded).toHaveLength(1);
  });

  it("survives a crash-truncated last line (no trailing newline)", () => {
    const root = "/tmp/crash-project";
    const path = projectLearningsPath(root);
    mkdirSync(join(homeDir, "learnings"), { recursive: true });
    const good = JSON.stringify({ ...freshLearning(), projectRoot: root });
    writeFileSync(path, good + "\n", "utf-8");
    appendFileSync(path, '{"id":"truncated"'); // no newline, partial
    const loaded = loadProjectLearnings(root);
    expect(loaded).toHaveLength(1); // the truncated entry is dropped
  });
});

describe("per-project-learnings — injection", () => {
  let homeDir: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), "wotann-pll-inject-"));
    prevHome = process.env["WOTANN_HOME"];
    process.env["WOTANN_HOME"] = homeDir;
  });

  afterEach(() => {
    if (prevHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = prevHome;
    }
    try {
      rmSync(homeDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("returns empty string when no learnings exist", () => {
    expect(injectPerProjectLearnings("/no/data")).toBe("");
  });

  it("returns top-N sorted by frequency * confidence", () => {
    const root = "/tmp/inject-test";
    recordProjectLearning(
      root,
      freshLearning({ content: "low-priority", frequency: 1, confidence: 0.4 }),
    );
    recordProjectLearning(
      root,
      freshLearning({ content: "high-priority", frequency: 5, confidence: 0.9 }),
    );
    recordProjectLearning(
      root,
      freshLearning({ content: "mid-priority", frequency: 2, confidence: 0.7 }),
    );

    const fragment = injectPerProjectLearnings(root, { topN: 2 });
    expect(fragment).toContain("high-priority");
    expect(fragment).toContain("mid-priority");
    expect(fragment).not.toContain("low-priority");
    // High-priority must appear before mid-priority.
    expect(fragment.indexOf("high-priority")).toBeLessThan(
      fragment.indexOf("mid-priority"),
    );
  });

  it("filters by minimum confidence", () => {
    const root = "/tmp/confidence-filter";
    recordProjectLearning(
      root,
      freshLearning({ content: "noise", confidence: 0.1, frequency: 10 }),
    );
    recordProjectLearning(
      root,
      freshLearning({ content: "signal", confidence: 0.8, frequency: 2 }),
    );

    const fragment = injectPerProjectLearnings(root, { minConfidence: 0.5 });
    expect(fragment).toContain("signal");
    expect(fragment).not.toContain("noise");
  });

  it("filters by task keywords", () => {
    const root = "/tmp/keyword-filter";
    recordProjectLearning(
      root,
      freshLearning({ content: "typescript pattern", trigger: "typescript" }),
    );
    recordProjectLearning(
      root,
      freshLearning({ content: "rust pattern", trigger: "rust" }),
    );

    const fragment = injectPerProjectLearnings(root, { taskKeywords: ["rust"] });
    expect(fragment).toContain("rust pattern");
    expect(fragment).not.toContain("typescript pattern");
  });
});

describe("per-project-learnings — persistExtractedLearning", () => {
  let homeDir: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), "wotann-pll-persist-"));
    prevHome = process.env["WOTANN_HOME"];
    process.env["WOTANN_HOME"] = homeDir;
  });

  afterEach(() => {
    if (prevHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = prevHome;
    }
    try {
      rmSync(homeDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("converts a Learning to a ProjectLearning row + persists", () => {
    const root = "/tmp/persist-test";
    const l = freshLearning();
    const stored = persistExtractedLearning(root, l);
    expect(stored.projectRoot).toBe(root);
    expect(stored.id).toBe(l.id);

    expect(loadProjectLearnings(root)).toHaveLength(1);
  });

  it("regenerates an id if the input learning has an empty id", () => {
    const root = "/tmp/empty-id";
    const l = freshLearning({ id: "" });
    const stored = persistExtractedLearning(root, l);
    expect(stored.id).not.toBe("");
    expect(stored.id.length).toBeGreaterThan(0);
  });
});

describe("per-project-learnings — wired into cross-session", () => {
  it("exposes injectPerProjectLearnings from cross-session module", async () => {
    const mod = await import("../../src/learning/cross-session.js");
    expect(typeof mod.injectPerProjectLearnings).toBe("function");
  });
});
