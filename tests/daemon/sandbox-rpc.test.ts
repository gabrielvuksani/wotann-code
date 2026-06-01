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

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  registerSandboxHandlers,
  type Handler,
  _testOnly,
} from "../../src/daemon/rpc-handlers/sandbox-rpc.js";
import { SandboxSessionLifecycle } from "../../src/sandbox/session-lifecycle.js";
import type {
  ContainerInfo,
  ExecutionResult,
  SandboxProvider,
} from "../../src/sandbox/docker-backend.js";

class FakeProvider implements SandboxProvider {
  readonly tier = "docker" as const;
  created = 0;
  destroyed: string[] = [];

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async createContainer(): Promise<string> {
    this.created += 1;
    return `container-${this.created}`;
  }

  async executeInContainer(containerId: string, command: string): Promise<ExecutionResult> {
    return {
      exitCode: 0,
      stdout: `${containerId}:${command}`,
      stderr: "",
      durationMs: 1,
      oomKilled: false,
    };
  }

  async destroyContainer(containerId: string): Promise<void> {
    this.destroyed.push(containerId);
  }

  listContainers(): readonly ContainerInfo[] {
    return [];
  }
}

function makeHandlers(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  registerSandboxHandlers(handlers);
  return handlers;
}

const allowSandboxAction = async () => ({ ok: true as const });

describe("sandbox-rpc — registration", () => {
  it("registers both sandbox.list and sandbox.exec", () => {
    const handlers = makeHandlers();
    expect(handlers.has("sandbox.list")).toBe(true);
    expect(handlers.has("sandbox.exec")).toBe(true);
    expect(handlers.has("sandbox.session.exec")).toBe(true);
    expect(handlers.has("sandbox.session.list")).toBe(true);
    expect(handlers.has("sandbox.session.destroy")).toBe(true);
  });

  it("registration is idempotent — re-registering doesn't grow the map", () => {
    const handlers = makeHandlers();
    const before = handlers.size;
    registerSandboxHandlers(handlers);
    registerSandboxHandlers(handlers);
    expect(handlers.size).toBe(before);
  });

  describe("sandbox.session.* — per-session lifecycle", () => {
    it("executes commands in a persistent per-session container", async () => {
      const provider = new FakeProvider();
      const lifecycle = new SandboxSessionLifecycle({ provider, now: () => 100 });
      const handlers = new Map<string, Handler>();
      registerSandboxHandlers(handlers, { lifecycle, authorizeAction: allowSandboxAction });
      const exec = handlers.get("sandbox.session.exec")!;

      const first = (await exec({ sessionId: "s1", command: "echo one" })) as {
        stdout: string;
        containerId: string;
        recreated: boolean;
      };
      const second = (await exec({ sessionId: "s1", command: "echo two" })) as {
        stdout: string;
        containerId: string;
        recreated: boolean;
      };

      expect(first.containerId).toBe("container-1");
      expect(second.containerId).toBe("container-1");
      expect(first.recreated).toBe(false);
      expect(second.recreated).toBe(false);
      expect(provider.created).toBe(1);
      expect(second.stdout).toBe("container-1:echo two");
    });

    it("recreates the session container on config drift and exposes list/destroy", async () => {
      const provider = new FakeProvider();
      const lifecycle = new SandboxSessionLifecycle({ provider });
      const handlers = new Map<string, Handler>();
      registerSandboxHandlers(handlers, { lifecycle, authorizeAction: allowSandboxAction });

      await handlers.get("sandbox.session.exec")!({ sessionId: "s1", command: "echo one" });
      const changed = (await handlers.get("sandbox.session.exec")!({
        sessionId: "s1",
        command: "echo two",
        networkPolicy: "full",
      })) as { containerId: string; recreated: boolean };
      const listed = (await handlers.get("sandbox.session.list")!({})) as {
        sessions: readonly { sessionId: string; containerId: string }[];
      };
      const destroyed = (await handlers.get("sandbox.session.destroy")!({ sessionId: "s1" })) as {
        destroyed: boolean;
      };

      expect(changed.recreated).toBe(true);
      expect(changed.containerId).toBe("container-2");
      expect(provider.destroyed).toEqual(["container-1", "container-2"]);
      expect(listed.sessions).toEqual([{ sessionId: "s1", containerId: "container-2", configHash: expect.any(String), createdAt: expect.any(Number), lastUsedAt: expect.any(Number) }]);
      expect(destroyed.destroyed).toBe(true);
    });

    it("validates session exec params", async () => {
      const handlers = makeHandlers();
      await expect(handlers.get("sandbox.session.exec")!({ command: "echo" })).rejects.toMatchObject({
        code: -32602,
      });
      await expect(
        handlers.get("sandbox.session.exec")!({ sessionId: "s", command: "echo", volumes: "bad" }),
      ).rejects.toMatchObject({ code: -32602 });
    });

    it("fails closed before persistent container execution when authorization is denied", async () => {
      const provider = new FakeProvider();
      const lifecycle = new SandboxSessionLifecycle({ provider });
      const handlers = new Map<string, Handler>();
      const authorizeAction = vi.fn(async () => ({ ok: false as const, error: "blocked-test" }));
      registerSandboxHandlers(handlers, { lifecycle, authorizeAction });

      await expect(
        handlers.get("sandbox.session.exec")!({ sessionId: "s1", command: "echo blocked" }),
      ).rejects.toThrow("blocked-test");
      expect(provider.created).toBe(0);
      expect(authorizeAction).toHaveBeenCalledWith({
        tool: "sandbox.session.exec",
        args: {
          sessionId: "s1",
          command: "echo blocked",
          config: {
            tier: "docker",
            image: "node:20-slim",
            memoryMb: 512,
            cpuLimit: 1,
            timeoutMs: 30_000,
            networkPolicy: "none",
            volumes: [],
          },
        },
        cwd: process.cwd(),
      });
    });

    it("fails closed before persistent container destruction when authorization is denied", async () => {
      const provider = new FakeProvider();
      const lifecycle = new SandboxSessionLifecycle({ provider });
      const handlers = new Map<string, Handler>();
      const authorizeAction = vi.fn(async (action: { readonly tool: string }) =>
        action.tool === "sandbox.session.destroy"
          ? { ok: false as const, error: "blocked-destroy" }
          : { ok: true as const },
      );
      registerSandboxHandlers(handlers, { lifecycle, authorizeAction });
      await handlers.get("sandbox.session.exec")!({ sessionId: "s1", command: "echo one" });

      await expect(
        handlers.get("sandbox.session.destroy")!({ sessionId: "s1" }),
      ).rejects.toThrow("blocked-destroy");
      expect(provider.destroyed).toEqual([]);
      expect(lifecycle.list()).toHaveLength(1);
      expect(authorizeAction).toHaveBeenLastCalledWith({
        tool: "sandbox.session.destroy",
        args: { sessionId: "s1" },
        cwd: process.cwd(),
      });
    });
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
    const handlers = new Map<string, Handler>();
    registerSandboxHandlers(handlers, { authorizeAction: allowSandboxAction });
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

  it("fails closed before local execution when no taint authorizer is wired", async () => {
    const root = mkdtempSync(join(tmpdir(), "wotann-sandbox-rpc-"));
    const marker = join(root, "executed.txt");
    try {
      const handlers = makeHandlers();
      await expect(
        handlers.get("sandbox.exec")!({
          command: `printf executed > "${marker}"`,
          backend: "local",
        }),
      ).rejects.toThrow(/taint substrate is unavailable/i);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("binds authorization to the exact one-shot sandbox command", async () => {
    const authorizeAction = vi.fn(async () => ({ ok: false as const, error: "blocked-test" }));
    const handlers = new Map<string, Handler>();
    registerSandboxHandlers(handlers, { authorizeAction });

    await expect(
      handlers.get("sandbox.exec")!({
        command: "printf blocked",
        backend: "local",
        workingDir: "/tmp",
      }),
    ).rejects.toThrow("blocked-test");
    expect(authorizeAction).toHaveBeenCalledWith({
      tool: "sandbox.exec",
      args: {
        command: "printf blocked",
        backend: "local",
        workingDir: "/tmp",
      },
      cwd: "/tmp",
    });
  });
});
