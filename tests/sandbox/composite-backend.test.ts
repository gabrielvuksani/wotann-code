import { describe, expect, it, vi } from "vitest";

import { CompositeBackend } from "../../src/sandbox/composite-backend.js";
import type {
  BackendType,
  ExecOptions,
  ExecResult,
  TerminalBackend,
} from "../../src/sandbox/terminal-backends.js";

class FakeBackend implements TerminalBackend {
  readonly type: BackendType = "local";
  private connected = false;
  constructor(
    public readonly name: string,
    private opts: {
      connectFails?: boolean;
      executeFails?: boolean;
      executeAnswer?: string;
    } = {},
  ) {}
  async connect(): Promise<void> {
    if (this.opts.connectFails) throw new Error(`${this.name} connect failed`);
    this.connected = true;
  }
  async execute(_command: string, _options?: ExecOptions): Promise<ExecResult> {
    if (this.opts.executeFails) throw new Error(`${this.name} execute failed`);
    return {
      stdout: this.opts.executeAnswer ?? `from ${this.name}`,
      stderr: "",
      exitCode: 0,
      durationMs: 1,
    };
  }
  async disconnect(): Promise<void> {
    this.connected = false;
  }
  isConnected(): boolean {
    return this.connected;
  }
}

describe("CompositeBackend", () => {
  it("rejects empty child list", () => {
    expect(() => new CompositeBackend([])).toThrow(/at least one/);
  });

  it("uses the first child when all connect", async () => {
    const a = new FakeBackend("a");
    const b = new FakeBackend("b");
    const c = new CompositeBackend([a, b]);
    await c.connect();
    expect(c.currentChildName()).toBe("a");
    const r = await c.execute("echo");
    expect(r.stdout).toBe("from a");
  });

  it("falls back to next child when first fails to connect", async () => {
    const a = new FakeBackend("a", { connectFails: true });
    const b = new FakeBackend("b");
    const c = new CompositeBackend([a, b]);
    await c.connect();
    expect(c.currentChildName()).toBe("b");
    const r = await c.execute("echo");
    expect(r.stdout).toBe("from b");
  });

  it("falls through on execute failure", async () => {
    const a = new FakeBackend("a", { executeFails: true });
    const b = new FakeBackend("b", { executeAnswer: "OK" });
    const c = new CompositeBackend([a, b]);
    await c.connect();
    const r = await c.execute("echo");
    expect(r.stdout).toBe("OK");
    // Sticky-route: subsequent calls go straight to b.
    expect(c.currentChildName()).toBe("b");
  });

  it("throws if every child fails", async () => {
    const a = new FakeBackend("a", { executeFails: true });
    const b = new FakeBackend("b", { executeFails: true });
    const c = new CompositeBackend([a, b]);
    await c.connect();
    await expect(c.execute("echo")).rejects.toThrow(/execute failed/);
    expect(c.isConnected()).toBe(false);
  });

  it("throws on connect if EVERY child fails", async () => {
    const a = new FakeBackend("a", { connectFails: true });
    const b = new FakeBackend("b", { connectFails: true });
    const c = new CompositeBackend([a, b]);
    await expect(c.connect()).rejects.toThrow(/connect failed/);
  });

  it("disconnects every child even if one throws", async () => {
    const a = new FakeBackend("a");
    const b = new FakeBackend("b");
    const dispose = vi.spyOn(b, "disconnect").mockRejectedValue(new Error("b disconnect"));
    const c = new CompositeBackend([a, b]);
    await c.connect();
    await c.disconnect();
    // Even though b's disconnect threw, both should be marked disconnected
    expect(a.isConnected()).toBe(false);
    expect(c.isConnected()).toBe(false);
    expect(dispose).toHaveBeenCalled();
  });
});
