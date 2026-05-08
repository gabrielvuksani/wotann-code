/**
 * Tests for src/mcp/chrome-devtools.ts.
 *
 * Each tool routes through a stub bridge:
 *   - happy path returns ok=true + payload
 *   - bridge unavailable → ok=false, "chrome-bridge:unavailable"
 *   - probe throws → "chrome-bridge:probe-error:..."
 *   - invalid URLs are rejected before any CDP call
 *   - perf trace validates duration bounds
 *   - cdp errors are folded into ok=false
 *   - allDevtoolsToolKinds enumerates the 3 tool kinds
 */
import { describe, expect, it, vi } from "vitest";
import {
  allDevtoolsToolKinds,
  axTreeSnapshot,
  type ChromeDevtoolsBridge,
  findAxNode,
  lighthouseAudit,
  memorySnapshot,
  parseAxTree,
  perfTraceInsights,
  perfTraceRecord,
  perfTraceWithInsights,
} from "../../src/mcp/chrome-devtools.js";

function makeBridge(
  overrides: Partial<ChromeDevtoolsBridge> = {},
): ChromeDevtoolsBridge {
  return {
    isAvailable: vi.fn().mockResolvedValue(true),
    getStatus: vi.fn().mockReturnValue("connected"),
    sendCdp: vi.fn().mockResolvedValue({ result: "ok" }),
    ...overrides,
  };
}

describe("lighthouse_audit", () => {
  it("returns ok=true with raw payload on happy path", async () => {
    const bridge = makeBridge({
      sendCdp: vi.fn().mockResolvedValue({ score: 92 }),
    });
    const r = await lighthouseAudit(bridge, { url: "https://example.com" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.payload).toEqual({ score: 92 });
    expect(bridge.sendCdp).toHaveBeenCalledWith(
      "https://example.com",
      "Audits.run",
      expect.any(Object),
    );
  });

  it("rejects invalid URL before probing the bridge", async () => {
    const sendCdp = vi.fn();
    const bridge = makeBridge({ sendCdp });
    const r = await lighthouseAudit(bridge, { url: "not-a-url" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("invalid-url");
    expect(sendCdp).not.toHaveBeenCalled();
  });

  it("rejects non-http(s) protocol", async () => {
    const r = await lighthouseAudit(makeBridge(), { url: "file:///etc/passwd" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("invalid-url:protocol");
  });

  it("returns ok=false when bridge is unavailable", async () => {
    const bridge = makeBridge({ isAvailable: vi.fn().mockResolvedValue(false) });
    const r = await lighthouseAudit(bridge, { url: "https://x.com" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("chrome-bridge:unavailable");
  });

  it("forwards categories override", async () => {
    const sendCdp = vi.fn().mockResolvedValue({});
    const bridge = makeBridge({ sendCdp });
    await lighthouseAudit(bridge, {
      url: "https://x.com",
      categories: ["performance"],
    });
    expect(sendCdp).toHaveBeenCalledWith("https://x.com", "Audits.run", {
      categories: ["performance"],
    });
  });
});

describe("perf_trace_record", () => {
  it("starts trace, sleeps, ends trace, returns payload", async () => {
    const sendCdp = vi
      .fn()
      .mockResolvedValueOnce({ started: true })
      .mockResolvedValueOnce({ events: [1, 2, 3] });
    const bridge = makeBridge({ sendCdp });
    const r = await perfTraceRecord(bridge, { url: "https://x.com", durationMs: 5 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.payload).toEqual({ events: [1, 2, 3] });
    expect(sendCdp).toHaveBeenCalledTimes(2);
    expect(sendCdp).toHaveBeenNthCalledWith(1, "https://x.com", "Tracing.start", expect.any(Object));
    expect(sendCdp).toHaveBeenNthCalledWith(2, "https://x.com", "Tracing.end", expect.any(Object));
  });

  it("rejects non-finite duration", async () => {
    const r = await perfTraceRecord(makeBridge(), {
      url: "https://x.com",
      durationMs: Number.NaN,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("invalid-duration");
  });

  it("rejects zero or negative duration", async () => {
    const r = await perfTraceRecord(makeBridge(), { url: "https://x.com", durationMs: 0 });
    expect(r.ok).toBe(false);
  });

  it("rejects duration > 60000ms", async () => {
    const r = await perfTraceRecord(makeBridge(), { url: "https://x.com", durationMs: 60001 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("duration-too-long");
  });

  it("folds CDP errors into ok=false", async () => {
    const bridge = makeBridge({
      sendCdp: vi.fn().mockRejectedValue(new Error("ws-closed")),
    });
    const r = await perfTraceRecord(bridge, { url: "https://x.com", durationMs: 5 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("cdp-error");
  });
});

describe("memory_snapshot", () => {
  it("returns ok=true with payload on happy path", async () => {
    const bridge = makeBridge({
      sendCdp: vi.fn().mockResolvedValue({ chunks: ["snapshot-blob"] }),
    });
    const r = await memorySnapshot(bridge, { url: "https://x.com" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.payload).toEqual({ chunks: ["snapshot-blob"] });
    expect(bridge.sendCdp).toHaveBeenCalledWith(
      "https://x.com",
      "HeapProfiler.takeHeapSnapshot",
      expect.any(Object),
    );
  });

  it("returns ok=false on probe throw", async () => {
    const bridge = makeBridge({
      isAvailable: vi.fn().mockRejectedValue(new Error("probe-down")),
    });
    const r = await memorySnapshot(bridge, { url: "https://x.com" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("chrome-bridge:probe-error");
  });
});

describe("allDevtoolsToolKinds enumerator", () => {
  it("contains every exposed tool kind", () => {
    expect(new Set(allDevtoolsToolKinds)).toEqual(
      new Set([
        "lighthouse_audit",
        "perf_trace_record",
        "perf_trace_insights",
        "memory_snapshot",
        "ax_tree_snapshot",
      ]),
    );
  });
});

describe("axTreeSnapshot", () => {
  const axPayload = {
    nodes: [
      {
        nodeId: "1",
        role: { type: "role", value: "RootWebArea" },
        name: { type: "computedString", value: "Example" },
        childIds: ["2", "3"],
      },
      {
        nodeId: "2",
        role: { type: "role", value: "button" },
        name: { type: "computedString", value: "Sign in" },
        childIds: [],
      },
      {
        nodeId: "3",
        role: { type: "role", value: "textbox" },
        name: { type: "computedString", value: "Email address" },
        value: { type: "string", value: "" },
        childIds: [],
      },
    ],
  };

  it("returns ok=true with parsed nodes on happy path", async () => {
    const bridge = makeBridge({
      sendCdp: vi.fn().mockResolvedValue(axPayload),
    });
    const r = await axTreeSnapshot(bridge, { url: "https://x.com" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const payload = r.payload as {
      nodes: Array<{ ref: string; role: string | null; name: string | null }>;
    };
    expect(payload.nodes.length).toBe(3);
    expect(payload.nodes[0]?.ref).toBe("1");
    expect(payload.nodes[1]?.role).toBe("button");
    expect(payload.nodes[1]?.name).toBe("Sign in");
  });

  it("respects maxNodes cap", async () => {
    const bridge = makeBridge({
      sendCdp: vi.fn().mockResolvedValue(axPayload),
    });
    const r = await axTreeSnapshot(bridge, { url: "https://x.com", maxNodes: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const payload = r.payload as { nodes: unknown[] };
    expect(payload.nodes.length).toBe(1);
  });

  it("returns ok=false on invalid URL", async () => {
    const bridge = makeBridge();
    const r = await axTreeSnapshot(bridge, { url: "not-a-url" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("invalid-url");
  });

  it("returns ok=false when bridge unavailable", async () => {
    const bridge = makeBridge({ isAvailable: vi.fn().mockResolvedValue(false) });
    const r = await axTreeSnapshot(bridge, { url: "https://x.com" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("chrome-bridge:unavailable");
  });
});

describe("parseAxTree + findAxNode helpers", () => {
  const tree = parseAxTree(
    {
      nodes: [
        {
          nodeId: "a",
          role: { type: "role", value: "button" },
          name: { type: "computedString", value: "Submit form" },
          childIds: [],
        },
        {
          nodeId: "b",
          role: { type: "role", value: "link" },
          name: { type: "computedString", value: "Submit feedback" },
          childIds: [],
        },
      ],
    },
    100,
  );

  it("findAxNode matches by case-insensitive name substring", () => {
    const found = findAxNode(tree, "submit");
    expect(found?.ref).toBe("a"); // first match wins
  });

  it("findAxNode filters by role", () => {
    const found = findAxNode(tree, "submit", "link");
    expect(found?.ref).toBe("b");
  });

  it("findAxNode returns null when nothing matches", () => {
    expect(findAxNode(tree, "missing")).toBeNull();
  });
});

describe("perfTraceInsights extractor", () => {
  it("computes LCP / FCP / CLS / TBT from raw trace events", () => {
    const insights = perfTraceInsights({
      traceEvents: [
        { name: "firstContentfulPaint", ts: 1000 },
        { name: "largestContentfulPaint::Candidate", ts: 2500 },
        {
          name: "LayoutShift",
          ts: 1500,
          args: { data: { score: 0.15 } },
        },
        {
          name: "LayoutShift",
          ts: 1700,
          args: { data: { score: 0.05 } },
        },
        { name: "RunTask", ts: 3000, dur: 80_000 }, // 80ms long task
        { name: "RunTask", ts: 4000, dur: 120_000 }, // 120ms long task
        { name: "RunTask", ts: 5000, dur: 30_000 }, // <50ms — ignored
      ],
    });
    expect(insights.firstContentfulPaint).toBe(0); // (1000 - 1000) / 1000 ms
    expect(insights.largestContentfulPaint).toBe(1.5); // (2500-1000)/1000 ms
    expect(insights.cumulativeLayoutShift).toBeCloseTo(0.2);
    expect(insights.totalBlockingTime).toBe(80 - 50 + 120 - 50); // 100 ms
    expect(insights.longTaskCount).toBe(2);
  });

  it("handles missing fields gracefully", () => {
    const empty = perfTraceInsights({});
    expect(empty.largestContentfulPaint).toBeNull();
    expect(empty.firstContentfulPaint).toBeNull();
    expect(empty.cumulativeLayoutShift).toBe(0);
    expect(empty.totalBlockingTime).toBe(0);
    expect(empty.longTaskCount).toBe(0);
  });

  it("supports raw-array trace shape", () => {
    const insights = perfTraceInsights([
      { name: "firstContentfulPaint", ts: 0 },
      { name: "largestContentfulPaint::Candidate", ts: 1000 },
    ]);
    expect(insights.largestContentfulPaint).toBe(1);
  });
});

describe("perfTraceWithInsights", () => {
  it("returns recorded trace + insights when ok", async () => {
    const traceShape = {
      traceEvents: [{ name: "firstContentfulPaint", ts: 0 }],
    };
    const sendCdp = vi.fn();
    sendCdp.mockResolvedValueOnce(undefined); // Tracing.start
    sendCdp.mockResolvedValueOnce(traceShape); // Tracing.end
    const bridge = makeBridge({ sendCdp });

    const r = await perfTraceWithInsights(bridge, {
      url: "https://x.com",
      durationMs: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe("perf_trace_insights");
    const payload = r.payload as { insights: { firstContentfulPaint: number } };
    expect(payload.insights.firstContentfulPaint).toBe(0);
  });

  it("propagates failure when trace recording errors", async () => {
    const bridge = makeBridge({
      sendCdp: vi.fn().mockRejectedValue(new Error("boom")),
    });
    const r = await perfTraceWithInsights(bridge, {
      url: "https://x.com",
      durationMs: 1,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("cdp-error");
  });
});
