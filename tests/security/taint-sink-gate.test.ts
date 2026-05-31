import { describe, expect, it } from "vitest";
import type { ComputerAction } from "../../src/computer-use/driver-contract.js";
import type { ProvenanceLabel } from "../../src/security/provenance-label.js";
import {
  classifyComputerUseSink,
  classifyTaintSink,
  decideTaintVerdict,
  evaluateTaintSink,
  type TaintSinkKind,
} from "../../src/security/taint-sink-gate.js";
import { digestTaintAction } from "../../src/security/taint-receipt.js";

const trustedPublic: ProvenanceLabel = {
  integrity: "trusted",
  confidentiality: "public",
  origins: ["sha256:trusted"],
};
const unknownPublic: ProvenanceLabel = {
  integrity: "unknown",
  confidentiality: "public",
  origins: [],
};
const untrustedPublic: ProvenanceLabel = {
  integrity: "untrusted",
  confidentiality: "public",
  origins: ["sha256:untrusted"],
};
const trustedPrivate: ProvenanceLabel = {
  integrity: "trusted",
  confidentiality: "private",
  origins: ["sha256:private"],
};

describe("taint sink policy", () => {
  it.each<TaintSinkKind>(["none", "read-only"])("%s sinks emit receipt-only for any label", (sink) => {
    expect(decideTaintVerdict(sink, untrustedPublic)).toBe("receipt");
    expect(decideTaintVerdict(sink, trustedPrivate)).toBe("receipt");
  });

  it.each<TaintSinkKind>([
    "local-write",
    "local-exec",
    "destructive",
    "external-communication",
    "gui-mutation",
  ])("allows trusted public values at the %s sink", (sink) => {
    expect(decideTaintVerdict(sink, trustedPublic)).toBe("allow");
  });

  it.each<TaintSinkKind>([
    "local-write",
    "local-exec",
    "destructive",
    "external-communication",
    "gui-mutation",
  ])("requires approval for untrusted values at the %s sink", (sink) => {
    expect(decideTaintVerdict(sink, untrustedPublic)).toBe("require-approval");
  });

  it.each<TaintSinkKind>(["destructive", "external-communication"])(
    "requires approval for unknown values at the %s sink",
    (sink) => {
      expect(decideTaintVerdict(sink, unknownPublic)).toBe("require-approval");
    },
  );

  it.each<TaintSinkKind>(["local-write", "local-exec", "gui-mutation"])(
    "emits a receipt for unknown values at the %s sink",
    (sink) => {
      expect(decideTaintVerdict(sink, unknownPublic)).toBe("receipt");
    },
  );

  it("blocks private values from external communication", () => {
    expect(decideTaintVerdict("external-communication", trustedPrivate)).toBe("block");
  });

  it("does not misclassify private local operations as external exfiltration", () => {
    expect(decideTaintVerdict("local-write", trustedPrivate)).toBe("allow");
    expect(decideTaintVerdict("local-exec", trustedPrivate)).toBe("allow");
  });
});

describe("taint sink classification", () => {
  it.each([
    ["Read", "read-only"],
    ["Grep", "read-only"],
    ["Write", "local-write"],
    ["Edit", "local-write"],
    ["Bash", "local-exec"],
    ["Message", "external-communication"],
    ["WebSearch", "external-communication"],
    ["terminal_run", "local-exec"],
    ["monitor", "local-exec"],
    ["plan_list", "read-only"],
    ["rename_symbol", "local-write"],
    ["browser.goto", "external-communication"],
    ["browser.navigate", "external-communication"],
    ["browser.click", "external-communication"],
    ["browser.type", "external-communication"],
    ["browser.read_page", "read-only"],
    ["browser.read", "read-only"],
  ] as const)("classifies %s as %s", (tool, expected) => {
    expect(classifyTaintSink(tool)).toBe(expected);
  });

  it("classifies unfamiliar tools conservatively as external communication", () => {
    expect(classifyTaintSink("mcp_future_side_effect")).toBe("external-communication");
  });

  it.each<[ComputerAction, TaintSinkKind]>([
    [{ type: "screenshot" }, "read-only"],
    [{ type: "get_active_window" }, "read-only"],
    [{ type: "wait", ms: 5 }, "none"],
    [{ type: "click", x: 1, y: 2 }, "gui-mutation"],
    [{ type: "type", text: "hello" }, "gui-mutation"],
    [{ type: "clipboard", operation: "set", text: "hello" }, "gui-mutation"],
    [{ type: "open_url", url: "https://example.com" }, "external-communication"],
  ])("classifies computer-use $type as $expected", (action, expected) => {
    expect(classifyComputerUseSink(action)).toBe(expected);
  });
});

describe("taint receipts", () => {
  it("digests stable canonical action bytes and cwd", () => {
    const first = digestTaintAction({
      tool: "Write",
      args: { z: 1, a: { right: 2, left: 1 } },
      cwd: "/work",
    });
    const reordered = digestTaintAction({
      tool: "Write",
      args: { a: { left: 1, right: 2 }, z: 1 },
      cwd: "/work",
    });
    const driftedArgs = digestTaintAction({
      tool: "Write",
      args: { a: { left: 1, right: 3 }, z: 1 },
      cwd: "/work",
    });
    const driftedCwd = digestTaintAction({
      tool: "Write",
      args: { a: { left: 1, right: 2 }, z: 1 },
      cwd: "/other",
    });

    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(reordered).toBe(first);
    expect(driftedArgs).not.toBe(first);
    expect(driftedCwd).not.toBe(first);
  });

  it("builds a frozen durable receipt from an evaluated sink", () => {
    const evaluation = evaluateTaintSink({
      sessionId: "session-1",
      action: { tool: "Message", args: { content: "hello" }, cwd: "/work" },
      label: untrustedPublic,
      sources: [],
      now: () => 1_000,
      id: () => "receipt-1",
    });

    expect(evaluation.verdict).toBe("require-approval");
    expect(evaluation.receipt).toMatchObject({
      id: "receipt-1",
      sessionId: "session-1",
      createdAt: "1970-01-01T00:00:01.000Z",
      sink: "external-communication",
      verdict: "require-approval",
      tool: "Message",
      cwd: "/work",
      label: untrustedPublic,
    });
    expect(Object.isFrozen(evaluation.receipt)).toBe(true);
    expect(Object.isFrozen(evaluation.receipt.originPreviews)).toBe(true);
  });

  it("redacts source previews again at the durable receipt boundary", () => {
    const rawSecret = "sk-abcdefghijklmnopqrstuvwxyz12345678";
    const evaluation = evaluateTaintSink({
      sessionId: "session-1",
      action: { tool: "Read", args: { path: ".env" }, cwd: "/work" },
      label: trustedPrivate,
      sources: [
        {
          origin: "sha256:private",
          kind: "workspace-file",
          label: trustedPrivate,
          preview: `OPENAI_API_KEY=${rawSecret}`,
        },
      ],
    });

    expect(JSON.stringify(evaluation.receipt)).not.toContain(rawSecret);
    expect(evaluation.receipt.originPreviews[0]?.preview).toContain("[redacted]");
  });
});
