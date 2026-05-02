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
  type ChromeDevtoolsBridge,
  lighthouseAudit,
  memorySnapshot,
  perfTraceRecord,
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
  it("contains exactly the three tool kinds", () => {
    expect(new Set(allDevtoolsToolKinds)).toEqual(
      new Set(["lighthouse_audit", "perf_trace_record", "memory_snapshot"]),
    );
  });
});
