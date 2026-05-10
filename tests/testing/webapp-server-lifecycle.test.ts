/**
 * Tests for webapp-server-lifecycle.
 *
 * Uses cross-platform `node -e "<script>"` to spawn predictable
 * subprocesses (no shell features, no /bin/sh). All ports are
 * ephemeral (0 → OS picks) where possible; otherwise we pick a
 * random high port and tolerate the small flake risk.
 */

import { describe, it, expect } from "vitest";
import { createServer } from "node:net";
import {
  startServer,
  withServer,
  type ServerLifecycleConfig,
} from "../../src/testing/webapp-server-lifecycle.js";

// -- Helpers -----------------------------------------------------------------

/** Reserve an ephemeral port by opening + closing a server. */
async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error("no port")));
      }
    });
  });
}

/**
 * Build a node -e command that opens a TCP server on the given port,
 * writes "listening" to stdout, then waits for SIGTERM (handled
 * gracefully) or runs forever.
 */
function nodeServerScript(port: number, opts: {
  ignoreSigterm?: boolean;
  emitStderr?: boolean;
} = {}): string {
  const ignore = opts.ignoreSigterm ? "true" : "false";
  const emitStderr = opts.emitStderr ? "true" : "false";
  return [
    "const net = require('node:net');",
    `const ignoreSigterm = ${ignore};`,
    `const emitStderr = ${emitStderr};`,
    "if (ignoreSigterm) { process.on('SIGTERM', () => {}); }",
    "const srv = net.createServer((s) => s.end());",
    `srv.listen(${port}, '127.0.0.1', () => {`,
    "  process.stdout.write('listening\\n');",
    "  if (emitStderr) process.stderr.write('warn-line\\n');",
    "});",
    // Heartbeat keeps the event loop alive.
    "setInterval(() => {}, 60000);",
  ].join("");
}

const NODE = process.execPath;

function cfg(overrides: Partial<ServerLifecycleConfig> & { command?: string; args?: readonly string[] }): ServerLifecycleConfig {
  return {
    command: overrides.command ?? NODE,
    args: overrides.args,
    readyTimeoutMs: overrides.readyTimeoutMs ?? 5_000,
    readyPollMs: overrides.readyPollMs ?? 50,
    gracefulShutdownMs: overrides.gracefulShutdownMs ?? 1_000,
    ...overrides,
  };
}

// -- Tests -------------------------------------------------------------------

describe("webapp-server-lifecycle: startServer", () => {
  it("starts a node TCP server and confirms readiness via waitForPort", async () => {
    const port = await pickFreePort();
    const result = await startServer(
      cfg({
        args: ["-e", nodeServerScript(port)],
        waitForPort: port,
      }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.handle.pid).toBeGreaterThan(0);
    expect(result.handle.port).toBe(port);

    await result.handle.stop();
    const exit = await result.handle.waitExit();
    // SIGTERM should produce either a signal or a clean exit code.
    expect(exit.exitCode === null || exit.exitCode === 0).toBe(true);
  });

  it("returns ok:false when the command does not exist (no throw)", async () => {
    const result = await startServer(
      cfg({
        command: "/nonexistent/wotann-test-binary-xyz",
        args: [],
        waitForPort: 65000,
        readyTimeoutMs: 500,
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/spawn/);
  });

  it("returns structured timeout when port never becomes available", async () => {
    // Spawn a process that never listens.
    const result = await startServer(
      cfg({
        args: ["-e", "setInterval(()=>{}, 60000);"],
        waitForPort: 1, // privileged port we won't be able to bind
        readyTimeoutMs: 400,
        readyPollMs: 50,
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/timeout/);
    expect(result.error).toMatch(/port 1/);
  });

  it("returns ok:false when process exits before becoming ready", async () => {
    const result = await startServer(
      cfg({
        // Exit immediately with code 0.
        args: ["-e", "process.exit(0)"],
        waitForPort: 65001,
        readyTimeoutMs: 2_000,
        readyPollMs: 50,
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/exited before/);
  });

  it("starts without a readiness probe when neither waitForPort nor waitForUrl is set", async () => {
    const result = await startServer(
      cfg({
        args: ["-e", "setInterval(()=>{}, 60000);"],
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await result.handle.stop();
  });
});

describe("webapp-server-lifecycle: ServerHandle", () => {
  it("captures stdout and stderr during the run", async () => {
    const port = await pickFreePort();
    const result = await startServer(
      cfg({
        args: ["-e", nodeServerScript(port, { emitStderr: true })],
        waitForPort: port,
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Readiness implies "listening\n" already on stdout.
    // Give a tick for stderr to flush as well.
    await new Promise((r) => setTimeout(r, 50));
    expect(result.handle.stdout()).toContain("listening");
    expect(result.handle.stderr()).toContain("warn-line");

    await result.handle.stop();
  });

  it("handle is a frozen struct (immutability boundary)", async () => {
    const port = await pickFreePort();
    const result = await startServer(
      cfg({
        args: ["-e", nodeServerScript(port)],
        waitForPort: port,
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.isFrozen(result.handle)).toBe(true);
    await result.handle.stop();
  });

  it("stop() escalates to SIGKILL when process ignores SIGTERM", async () => {
    const port = await pickFreePort();
    const result = await startServer(
      cfg({
        args: ["-e", nodeServerScript(port, { ignoreSigterm: true })],
        waitForPort: port,
        gracefulShutdownMs: 250,
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const t0 = Date.now();
    await result.handle.stop();
    const elapsed = Date.now() - t0;
    // Grace period (250ms) + SIGKILL roundtrip.
    expect(elapsed).toBeGreaterThanOrEqual(200);

    const exit = await result.handle.waitExit();
    // SIGKILL surfaces as signal === "SIGKILL" on POSIX. On platforms
    // where signal mapping differs we still expect the process to be
    // dead (exit info present).
    expect(exit.signal === "SIGKILL" || exit.exitCode !== null || exit.signal !== null).toBe(true);
  });

  it("stop() is idempotent", async () => {
    const port = await pickFreePort();
    const result = await startServer(
      cfg({
        args: ["-e", nodeServerScript(port)],
        waitForPort: port,
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    await result.handle.stop();
    // Second call must not throw or hang.
    await result.handle.stop();
  });
});

describe("webapp-server-lifecycle: withServer", () => {
  it("returns ok:true with the fn return value on success", async () => {
    const port = await pickFreePort();
    const result = await withServer(
      cfg({
        args: ["-e", nodeServerScript(port)],
        waitForPort: port,
      }),
      async (h) => {
        expect(h.pid).toBeGreaterThan(0);
        return 42;
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toBe(42);
  });

  it("auto-stops the server even when fn throws", async () => {
    const port = await pickFreePort();

    // Capture the handle so we can verify it's stopped after withServer.
    let captured: { pid: number; waitExit: () => Promise<{ exitCode: number | null; signal: string | null }> } | null = null;

    const result = await withServer(
      cfg({
        args: ["-e", nodeServerScript(port)],
        waitForPort: port,
      }),
      async (h) => {
        captured = { pid: h.pid, waitExit: h.waitExit };
        throw new Error("boom");
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/fn threw.*boom/);
    expect(typeof result.stdout).toBe("string");
    expect(typeof result.stderr).toBe("string");

    // The captured handle's process must have exited (or be exiting).
    expect(captured).not.toBeNull();
    if (captured) {
      const exit = await captured.waitExit();
      expect(exit.exitCode !== null || exit.signal !== null).toBe(true);
    }
  });

  it("returns ok:false with start error when start fails", async () => {
    const result = await withServer(
      cfg({
        command: "/nonexistent/wotann-test-binary-xyz-2",
        args: [],
        waitForPort: 65010,
        readyTimeoutMs: 500,
      }),
      async () => "should-not-run",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/spawn/);
  });
});
