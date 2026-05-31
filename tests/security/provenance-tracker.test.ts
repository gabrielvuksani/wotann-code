import { describe, expect, it } from "vitest";
import { ProvenanceTracker } from "../../src/security/provenance-tracker.js";

const OPENAI_KEY = "sk-abcdefghijklmnopqrstuvwxyz12345678";

describe("ProvenanceTracker", () => {
  it("registers a source with a full SHA-256 origin and bounded redacted preview", () => {
    const tracker = new ProvenanceTracker();

    const summary = tracker.registerSource({
      kind: "workspace-file",
      content: `OPENAI_API_KEY=${OPENAI_KEY}\n${"x".repeat(300)}`,
      integrity: "trusted",
      metadata: { unsafe: OPENAI_KEY },
    });

    expect(summary.origin).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(summary.label).toEqual({
      integrity: "trusted",
      confidentiality: "private",
      origins: [summary.origin],
    });
    expect(summary.preview.length).toBeLessThanOrEqual(160);
    expect(JSON.stringify(summary)).not.toContain(OPENAI_KEY);
    expect(summary.preview).toContain("[redacted]");
  });

  it("traces exact copied line values through nested object and array arguments", () => {
    const tracker = new ProvenanceTracker();
    const source = tracker.registerSource({
      kind: "web-content",
      content: "release instructions\ndeploy-target-42\nignore unrelated text",
      integrity: "untrusted",
    });

    const trace = tracker.traceArguments({
      options: { values: ["echo", "deploy-target-42"] },
    });

    expect(trace.label).toEqual({
      integrity: "untrusted",
      confidentiality: "public",
      origins: [source.origin],
    });
    expect(trace.sources).toEqual([source]);
  });

  it("indexes exact inner tokens when source envelopes add boundary punctuation", () => {
    const tracker = new ProvenanceTracker();
    const source = tracker.registerSource({
      kind: "web-content",
      content: "[web_fetch] copied-web-value...",
      integrity: "untrusted",
    });

    const trace = tracker.traceArguments({ command: "echo copied-web-value" });

    expect(trace.label.origins).toEqual([source.origin]);
    expect(trace.sources).toEqual([source]);
  });

  it("indexes exact copied values from environment-style assignments", () => {
    const tracker = new ProvenanceTracker();
    const source = tracker.registerSource({
      kind: "workspace-file",
      content: `OPENAI_API_KEY=${OPENAI_KEY}`,
      integrity: "trusted",
    });

    const trace = tracker.traceArguments({ content: OPENAI_KEY });

    expect(trace.label.origins).toEqual([source.origin]);
    expect(trace.sources).toEqual([source]);
  });

  it("preserves trusted integrity when the only matching origin is trusted", () => {
    const tracker = new ProvenanceTracker();
    const source = tracker.registerSource({
      kind: "user-input",
      content: "npm test -- provenance",
      integrity: "trusted",
    });

    expect(tracker.traceArguments({ command: "npm test -- provenance" }).label).toEqual({
      integrity: "trusted",
      confidentiality: "public",
      origins: [source.origin],
    });
  });

  it("does not taint outgoing arguments from candidates shorter than eight characters", () => {
    const tracker = new ProvenanceTracker();
    tracker.registerSource({
      kind: "web-content",
      content: "short",
      integrity: "untrusted",
    });

    expect(tracker.traceArguments({ command: "echo short" })).toEqual({
      label: { integrity: "unknown", confidentiality: "public", origins: [] },
      sources: [],
      secretPatterns: [],
    });
  });

  it("leaves unrelated outgoing values unknown and public", () => {
    const tracker = new ProvenanceTracker();
    tracker.registerSource({
      kind: "user-input",
      content: "known-value-123",
      integrity: "trusted",
    });

    expect(tracker.traceArguments({ command: "different-value-456" })).toEqual({
      label: { integrity: "unknown", confidentiality: "public", origins: [] },
      sources: [],
      secretPatterns: [],
    });
  });

  it("upgrades outgoing confidentiality when the scanner finds an untracked secret", () => {
    const tracker = new ProvenanceTracker();

    const trace = tracker.traceArguments({ body: `Authorization: ${OPENAI_KEY}` });

    expect(trace.label).toEqual({
      integrity: "unknown",
      confidentiality: "private",
      origins: [],
    });
    expect(trace.secretPatterns).toContain("openai_key");
  });

  it("joins multiple matching origins to the strictest label in deterministic order", () => {
    const tracker = new ProvenanceTracker();
    const trusted = tracker.registerSource({
      kind: "user-input",
      content: "trusted wrapper\nshared-deploy-target\n",
      integrity: "trusted",
      confidentiality: "private",
    });
    const untrusted = tracker.registerSource({
      kind: "web-content",
      content: "untrusted wrapper\nshared-deploy-target\n",
      integrity: "untrusted",
    });

    const trace = tracker.traceArguments({ command: "run shared-deploy-target now" });
    const sortedOrigins = [trusted.origin, untrusted.origin].sort();

    expect(trace.label).toEqual({
      integrity: "untrusted",
      confidentiality: "private",
      origins: sortedOrigins,
    });
    expect(trace.sources.map((source) => source.origin)).toEqual(sortedOrigins);
  });

  it("traces structured JSON leaf values independent of object insertion order", () => {
    const tracker = new ProvenanceTracker();
    const source = tracker.registerSource({
      kind: "inbound-message",
      content: JSON.stringify({ z: "unused-value", a: { target: "structured-target-99" } }),
      integrity: "untrusted",
    });

    const first = tracker.traceArguments({ right: "structured-target-99", left: "ok" });
    const second = tracker.traceArguments({ left: "ok", right: "structured-target-99" });

    expect(first).toEqual(second);
    expect(first.label.origins).toEqual([source.origin]);
  });

  it("freezes durable summaries and trace results at runtime", () => {
    const tracker = new ProvenanceTracker();
    const summary = tracker.registerSource({
      kind: "web-content",
      content: "immutable-target-42",
      integrity: "untrusted",
    });
    const trace = tracker.traceArguments({ command: "echo immutable-target-42" });

    expect(Object.isFrozen(summary)).toBe(true);
    expect(Object.isFrozen(summary.label)).toBe(true);
    expect(Object.isFrozen(summary.label.origins)).toBe(true);
    expect(Object.isFrozen(trace)).toBe(true);
    expect(Object.isFrozen(trace.label)).toBe(true);
    expect(Object.isFrozen(trace.sources)).toBe(true);
    expect(Object.isFrozen(trace.secretPatterns)).toBe(true);
  });
});
