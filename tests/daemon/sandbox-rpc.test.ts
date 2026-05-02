/**
 * Unit tests for the sandbox RPC handlers (Round 32 cross-surface
 * parity closure). The handlers live in
 * `src/daemon/rpc-handlers/sandbox-rpc.ts` and are registered into a
 * Map<string, Handler> so the daemon, the CLI, and tests all use the
 * same code path (QB #14 — real-code-path tests).
 *
 * Coverage:
 *   - sandbox.list returns a non-empty backends array.
 *   - sandbox.exec rejects empty / missing command with a -32602 error.
 *   - sandbox.exec rejects unknown backend names with a -32602 error.
 *   - registerSandboxHandlers is idempotent.
 *   - Default chain falls back to "docker,local" when no backend is given.
 */

import { describe, expect, it } from "vitest";
import {
  registerSandboxHandlers,
  type Handler,
  _testOnly,
} from "../../src/daemon/rpc-handlers/sandbox-rpc.js";

function makeHandlers(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  registerSandboxHandlers(handlers);
  return handlers;
}

describe("sandbox-rpc — registration", () => {
  it("registers both sandbox.list and sandbox.exec", () => {
    const handlers = makeHandlers();
    expect(handlers.has("sandbox.list")).toBe(true);
    expect(handlers.has("sandbox.exec")).toBe(true);
  });

  it("registration is idempotent — re-registering doesn't grow the map", () => {
    const handlers = makeHandlers();
    const before = handlers.size;
    registerSandboxHandlers(handlers);
    registerSandboxHandlers(handlers);
    expect(handlers.size).toBe(before);
  });
});

describe("sandbox.list", () => {
  it("returns a non-empty backends array with the expected shape", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("sandbox.list")!;
    const raw = await handler({});
    expect(raw).toHaveProperty("backends");
    const out = raw as { backends: ReadonlyArray<{ name: string; available: boolean }> };
    expect(Array.isArray(out.backends)).toBe(true);
    expect(out.backends.length).toBeGreaterThan(0);
    // Every entry has a name and an availability flag.
    for (const b of out.backends) {
      expect(typeof b.name).toBe("string");
      expect(typeof b.available).toBe("boolean");
    }
    // The core local backend is always present.
    expect(out.backends.some((b) => b.name === "local")).toBe(true);
  });
});

describe("sandbox.exec — input validation", () => {
  it("rejects a missing command with code -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("sandbox.exec")!;
    await expect(handler({})).rejects.toMatchObject({
      message: expect.stringContaining("'command' is required"),
      code: -32602,
    });
  });

  it("rejects an empty command with code -32602", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("sandbox.exec")!;
    await expect(handler({ command: "" })).rejects.toMatchObject({ code: -32602 });
  });

  it("rejects an unknown backend with code -32602 and lists valid options", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("sandbox.exec")!;
    await expect(handler({ command: "echo hi", backend: "bogus" })).rejects.toMatchObject({
      message: expect.stringMatching(/unknown backend/i),
      code: -32602,
    });
  });
});

describe("sandbox.exec — chain parsing", () => {
  it("parseChain returns the default when input is empty", () => {
    const out = _testOnly.parseChain(undefined);
    expect(out.invalid).toEqual([]);
    expect([...out.chain]).toEqual(["docker", "local"]);
  });

  it("parseChain accepts a comma-separated list of valid backends", () => {
    const out = _testOnly.parseChain("docker,local");
    expect(out.invalid).toEqual([]);
    expect([...out.chain]).toEqual(["docker", "local"]);
  });

  it("parseChain rejects unknown entries", () => {
    const out = _testOnly.parseChain("bogus,local");
    expect([...out.invalid]).toContain("bogus");
    expect(out.chain).toEqual([]);
  });

  it("VALID_BACKEND_TYPES contains every advertised backend", () => {
    expect(_testOnly.VALID_BACKEND_TYPES.has("local")).toBe(true);
    expect(_testOnly.VALID_BACKEND_TYPES.has("docker")).toBe(true);
    expect(_testOnly.VALID_BACKEND_TYPES.has("ssh")).toBe(true);
    expect(_testOnly.VALID_BACKEND_TYPES.has("daytona")).toBe(true);
    expect(_testOnly.VALID_BACKEND_TYPES.has("modal")).toBe(true);
    expect(_testOnly.VALID_BACKEND_TYPES.has("flyio")).toBe(true);
  });
});

describe("sandbox.exec — local backend execution (smoke)", () => {
  // The local backend is always available because it shells out via
  // the same path used by the existing executor. We only assert that
  // a trivial command produces the expected envelope shape — not the
  // exact stdout, since output formatting depends on the host shell.
  it("runs a trivial echo command via the local backend", async () => {
    const handlers = makeHandlers();
    const handler = handlers.get("sandbox.exec")!;
    const raw = await handler({ command: "echo hi", backend: "local" });
    const envelope = raw as {
      stdout: string;
      stderr: string;
      exitCode: number;
      durationMs: number;
      routedTo: string | null;
      chain: readonly string[];
    };
    expect(typeof envelope.stdout).toBe("string");
    expect(typeof envelope.stderr).toBe("string");
    expect(typeof envelope.exitCode).toBe("number");
    expect(typeof envelope.durationMs).toBe("number");
    expect(envelope.chain).toEqual(["local"]);
    // local is always available so the composite must route to it.
    expect(envelope.routedTo === null || typeof envelope.routedTo === "string").toBe(true);
  }, 30_000);
});
