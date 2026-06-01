import { describe, expect, it } from "vitest";
import { homedir } from "node:os";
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

  it("redacts the full preview when a source is explicitly private", () => {
    const tracker = new ProvenanceTracker();
    const rawPrivateValue = "sensitive-internal-value-42";

    const summary = tracker.registerSource({
      kind: "workspace-file",
      content: rawPrivateValue,
      integrity: "trusted",
      confidentiality: "private",
    });

    expect(JSON.stringify(summary)).not.toContain(rawPrivateValue);
    expect(summary.preview).toBe("[redacted]");
  });

  it("marks protected workspace paths private even when content has no recognized secret pattern", () => {
    const tracker = new ProvenanceTracker();

    const summary = tracker.registerSource({
      kind: "workspace-file",
      content: "sensitive-internal-value-42",
      integrity: "untrusted",
      metadata: { filePath: `${homedir()}/.ssh/internal-note` },
    });

    expect(summary.label.confidentiality).toBe("private");
    expect(summary.preview).toBe("[redacted]");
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
    expect(trace.sources).toEqual([
      { ...source, matchKind: "exact-copy", matchedArgumentPaths: ["$.options.values[1]"] },
    ]);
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
    expect(trace.sources).toEqual([
      { ...source, matchKind: "exact-copy", matchedArgumentPaths: ["$.command"] },
    ]);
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
    expect(trace.sources).toEqual([
      { ...source, matchKind: "exact-copy", matchedArgumentPaths: ["$.content"] },
    ]);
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

  it("keeps duplicate-content source previews private when any registration is private", () => {
    const tracker = new ProvenanceTracker();
    const value = "sensitive-internal-value-42";
    tracker.registerSource({
      kind: "workspace-file",
      content: value,
      integrity: "trusted",
      metadata: { filePath: `${homedir()}/.ssh/internal-note` },
    });
    tracker.registerSource({
      kind: "inbound-message",
      content: value,
      integrity: "untrusted",
    });

    const trace = tracker.traceArguments({ body: value });

    expect(trace.label.confidentiality).toBe("private");
    expect(trace.sources).toHaveLength(1);
    expect(trace.sources[0]?.label.confidentiality).toBe("private");
    expect(trace.sources[0]?.preview).toBe("[redacted]");
    expect(JSON.stringify(trace.sources)).not.toContain(value);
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

  it("fails closed when a source exceeds the bounded exact-copy index", () => {
    const tracker = new ProvenanceTracker({ candidateLimit: 4 });
    const source = tracker.registerSource({
      kind: "web-content",
      content: [
        "attacker-controlled-line-1",
        "attacker-controlled-line-2",
        "attacker-controlled-line-3",
        "late-payload-that-exceeds-the-index",
      ].join("\n"),
      integrity: "untrusted",
    });

    const trace = tracker.traceArguments({ command: "echo late-payload-that-exceeds-the-index" });

    expect(source.candidateIndexSaturated).toBe(true);
    expect(trace.label).toEqual({
      integrity: "untrusted",
      confidentiality: "public",
      origins: [source.origin],
    });
    expect(trace.sources).toEqual([
      {
        ...source,
        matchKind: "conservative-saturation",
        matchedArgumentPaths: ["$.command"],
      },
    ]);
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
