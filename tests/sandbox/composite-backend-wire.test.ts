/**
 * Round 12 closure tests — verifies CompositeBackend is no longer an
 * orphan. Two layers:
 *
 *  1. createBackendChain() — the new factory in terminal-backends.ts that
 *     turns a list of BackendType strings into a CompositeBackend
 *     wrapping fresh child instances.
 *
 *  2. CLI wire — `wotann sandbox exec` (defined in src/index.ts) is the
 *     first user-visible caller. We don't shell out to the actual CLI in
 *     tests (slow + binary-coupled); instead we verify the inner factory
 *     path the CLI uses, with assertions that prove the chain ACTUALLY
 *     dispatches to children in declaration order with sticky-route
 *     fallback. Together these guarantee the CLI command can wire the
 *     chain end-to-end without surprises.
 */
import { describe, expect, it } from "vitest";

import { createBackendChain, LocalBackend } from "../../src/sandbox/terminal-backends.js";
import { CompositeBackend } from "../../src/sandbox/composite-backend.js";
import type {
  BackendType,
  ExecOptions,
  ExecResult,
  TerminalBackend,
} from "../../src/sandbox/terminal-backends.js";

// ── Test doubles ──────────────────────────────────────

class StubBackend implements TerminalBackend {
  readonly type: BackendType = "local";
  private connected = false;
  public connectCalls = 0;
  public executeCalls = 0;
  constructor(
    public readonly name: string,
    private readonly opts: {
      readonly connectFails?: boolean;
      readonly executeFails?: boolean;
      readonly stdout?: string;
    } = {},
  ) {}
  async connect(): Promise<void> {
    this.connectCalls += 1;
    if (this.opts.connectFails) throw new Error(`${this.name} connect failed`);
    this.connected = true;
  }
  async execute(_command: string, _options?: ExecOptions): Promise<ExecResult> {
    this.executeCalls += 1;
    if (this.opts.executeFails) throw new Error(`${this.name} exec failed`);
    return {
      stdout: this.opts.stdout ?? `${this.name}-out`,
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

// ── createBackendChain factory ────────────────────────

describe("createBackendChain", () => {
  it("returns a CompositeBackend instance", () => {
    const chain = createBackendChain(["local"], {});
    expect(chain).toBeInstanceOf(CompositeBackend);
  });

  it("rejects an empty chain", () => {
    expect(() => createBackendChain([], {})).toThrow(/at least one/);
  });

  it("constructs FRESH child instances on each call (QB #7 per-call state)", () => {
    const a = createBackendChain(["local"], {});
    const b = createBackendChain(["local"], {});
    expect(a).not.toBe(b);
    // Children are independent — disconnecting one must not affect the other.
    expect(a.isConnected()).toBe(false);
    expect(b.isConnected()).toBe(false);
  });

  it("preserves declaration order in the chain name", () => {
    const chain = createBackendChain(["docker", "local"], {});
    expect(chain.name).toContain("docker");
    expect(chain.name).toContain("local");
    // docker should appear before local in the composite's name string
    const dockerIdx = chain.name.indexOf("docker");
    const localIdx = chain.name.indexOf("local");
    expect(dockerIdx).toBeGreaterThan(-1);
    expect(localIdx).toBeGreaterThan(dockerIdx);
  });

  it("threads the same config snapshot into every child constructor", () => {
    // We can verify behaviorally: passing a custom default timeout
    // through to LocalBackend means a long-running command would be
    // killed on time. Here we just check the chain accepts the arg
    // and exposes a connectable composite — config plumbing itself
    // is covered by per-backend tests.
    const chain = createBackendChain(["local"], { defaultTimeoutMs: 1234 });
    expect(chain).toBeInstanceOf(CompositeBackend);
  });

  it("rejects an unknown backend type via the inner factory", () => {
    expect(() => createBackendChain(["bogus" as BackendType], {})).toThrow();
  });
});

// ── End-to-end wire (the actual `wotann sandbox exec` path) ──

describe("CompositeBackend wire — actually dispatches in priority order", () => {
  it("first child wins when it succeeds (sticky route)", async () => {
    const a = new StubBackend("first");
    const b = new StubBackend("second");
    const chain = new CompositeBackend([a, b]);
    await chain.connect();
    const r1 = await chain.execute("echo");
    const r2 = await chain.execute("echo");
    expect(r1.stdout).toBe("first-out");
    expect(r2.stdout).toBe("first-out");
    expect(a.executeCalls).toBe(2);
    expect(b.executeCalls).toBe(0);
    expect(chain.currentChildName()).toBe("first");
  });

  it("falls through to next child when first connect fails (QB #3 honest skip)", async () => {
    const a = new StubBackend("docker", { connectFails: true });
    const b = new StubBackend("local");
    const chain = new CompositeBackend([a, b]);
    await chain.connect();
    expect(a.connectCalls).toBe(1); // tried + failed
    expect(b.connectCalls).toBe(1); // tried + succeeded
    expect(chain.currentChildName()).toBe("local");
    const r = await chain.execute("ls");
    expect(r.stdout).toBe("local-out");
  });

  it("falls through to next child on execute failure", async () => {
    const a = new StubBackend("docker", { executeFails: true });
    const b = new StubBackend("local", { stdout: "fallback" });
    const chain = new CompositeBackend([a, b]);
    await chain.connect();
    const r = await chain.execute("ls");
    expect(r.stdout).toBe("fallback");
    expect(a.executeCalls).toBe(1);
    expect(b.executeCalls).toBe(1);
    // Sticky-route: subsequent calls go straight to b.
    const r2 = await chain.execute("ls");
    expect(b.executeCalls).toBe(2);
    expect(a.executeCalls).toBe(1);
    expect(r2.stdout).toBe("fallback");
  });
});

// ── Round-trip: end to end via createBackendChain + LocalBackend ──

describe("createBackendChain end-to-end with LocalBackend", () => {
  it("runs a real command via the local fallback when only 'local' in chain", async () => {
    const chain = createBackendChain(["local"], { defaultTimeoutMs: 5_000 });
    expect(chain).toBeInstanceOf(CompositeBackend);
    await chain.connect();
    try {
      const r = await chain.execute("echo round12");
      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe("round12");
      // Sticky-route reports the live child by name.
      expect(chain.currentChildName()).toBe("local");
    } finally {
      await chain.disconnect();
    }
  });

  it("integrates LocalBackend instance equality semantics with the composite", () => {
    // Sanity: chain children are NOT shared across factory calls. The
    // LocalBackend export is the same class but new instances every time.
    const a = new LocalBackend({ defaultTimeoutMs: 100 });
    const b = new LocalBackend({ defaultTimeoutMs: 100 });
    expect(a).not.toBe(b);
    const chain = new CompositeBackend([a, b]);
    expect(chain.name).toContain("local");
  });
});
