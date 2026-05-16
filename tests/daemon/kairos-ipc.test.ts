import { describe, it, expect, vi, beforeEach } from "vitest";
import { KairosIPCServer, KairosIPCClient, type IPCServerConfig } from "../../src/daemon/kairos-ipc.js";
import { KairosRPCHandler, type RPCStreamEvent } from "../../src/daemon/kairos-rpc.js";

// ── Mock node:net and node:fs ──────────────────────────────

vi.mock("node:net", () => {
  const mockSocket = {
    on: vi.fn(),
    end: vi.fn(),
    write: vi.fn(),
    destroyed: false,
    setTimeout: vi.fn(),
  };

  const mockServer = {
    listen: vi.fn((_path: string, cb?: () => void) => {
      cb?.();
    }),
    close: vi.fn(),
    on: vi.fn(),
    maxConnections: 10,
    listening: true,
  };

  return {
    createServer: vi.fn((_handler: unknown) => mockServer),
    createConnection: vi.fn(),
    __mockSocket: mockSocket,
    __mockServer: mockServer,
  };
});

vi.mock("node:fs", () => ({
  existsSync: vi.fn(() => false),
  unlinkSync: vi.fn(),
  // Session-token file helpers (B1) — tests don't exercise the token path.
  readFileSync: vi.fn(() => ""),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  chmodSync: vi.fn(),
}));

vi.mock("node:path", async () => {
  const actual = await vi.importActual<typeof import("node:path")>("node:path");
  return {
    ...actual,
    join: (...args: string[]) => args.join("/"),
  };
});

vi.mock("node:os", () => ({
  homedir: () => "/mock-home",
}));

// ── Tests ──────────────────────────────────────────────────

describe("KairosIPCServer", () => {
  let rpcHandler: KairosRPCHandler;
  let server: KairosIPCServer;

  beforeEach(() => {
    vi.clearAllMocks();
    rpcHandler = new KairosRPCHandler();
    server = new KairosIPCServer(rpcHandler, {
      socketPath: "/tmp/test-kairos.sock",
      maxConnections: 5,
      keepAliveMs: 30_000,
    });
  });

  describe("constructor", () => {
    it("creates server with custom config", () => {
      expect(server.getSocketPath()).toBe("/tmp/test-kairos.sock");
    });

    it("uses default config when not provided", () => {
      const defaultServer = new KairosIPCServer(rpcHandler);
      // Default IPC endpoint: POSIX uses ~/.wotann/kairos.sock,
      // Windows uses a named pipe at \\.\pipe\wotann-kairos. Match
      // "kairos" either way so the contract test stays cross-platform.
      expect(defaultServer.getSocketPath()).toMatch(/kairos/i);
    });
  });

  describe("start / stop", () => {
    it("starts the server without throwing", () => {
      expect(() => server.start()).not.toThrow();
    });

    it("cleans up stale socket file on start", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValueOnce(true);

      server.start();

      const { unlinkSync } = await import("node:fs");
      expect(unlinkSync).toHaveBeenCalled();
    });

    it("stops the server without throwing", () => {
      server.start();
      expect(() => server.stop()).not.toThrow();
    });

    it("stop is safe to call when not started", () => {
      expect(() => server.stop()).not.toThrow();
    });
  });

  describe("isRunning", () => {
    it("returns false before start", () => {
      expect(server.isRunning()).toBe(false);
    });

    it("returns true after start", () => {
      server.start();
      expect(server.isRunning()).toBe(true);
    });

    it("returns false after stop", () => {
      server.start();
      server.stop();
      expect(server.isRunning()).toBe(false);
    });
  });

  describe("getConnections", () => {
    it("returns empty array when no clients connected", () => {
      expect(server.getConnections()).toEqual([]);
    });
  });

  describe("broadcast", () => {
    it("does not throw when no clients connected", () => {
      const event: RPCStreamEvent = {
        jsonrpc: "2.0",
        method: "stream",
        params: {
          type: "text",
          content: "hello",
          sessionId: "s1",
        },
      };

      expect(() => server.broadcast(event)).not.toThrow();
    });
  });

  describe("send", () => {
    it("does not throw for unknown connection ID", () => {
      expect(() =>
        server.send("nonexistent", {
          jsonrpc: "2.0",
          result: "ok",
          id: 1,
        }),
      ).not.toThrow();
    });
  });

  describe("getSocketPath", () => {
    it("returns the configured socket path", () => {
      expect(server.getSocketPath()).toBe("/tmp/test-kairos.sock");
    });
  });
});

describe("KairosIPCClient", () => {
  describe("constructor", () => {
    it("uses default socket path when none provided", () => {
      const client = new KairosIPCClient();
      // Client is created without errors
      expect(client).toBeTruthy();
    });

    it("accepts custom socket path", () => {
      const client = new KairosIPCClient("/tmp/custom.sock");
      expect(client).toBeTruthy();
    });
  });

  describe("isConnected", () => {
    it("returns false before connecting", () => {
      const client = new KairosIPCClient();
      expect(client.isConnected()).toBe(false);
    });
  });

  describe("disconnect", () => {
    it("is safe to call when not connected", () => {
      const client = new KairosIPCClient();
      expect(() => client.disconnect()).not.toThrow();
    });
  });

  describe("call", () => {
    it("throws when not connected", async () => {
      const client = new KairosIPCClient();
      await expect(client.call("ping")).rejects.toThrow("Not connected to KAIROS daemon");
    });

    it("times out unanswered daemon RPC calls with the configured deadline", async () => {
      const client = new KairosIPCClient(undefined, { requestTimeoutMs: 10 });
      (client as unknown as { socket: { write: (_frame: string) => void; destroyed: boolean } }).socket = {
        destroyed: false,
        write() {
          // Simulate a wedged daemon: the IPC socket accepts frames but never responds.
        },
      };

      await expect(client.call("ping")).rejects.toThrow("RPC timeout: ping");
      expect(
        (client as unknown as { responseCallbacks: Map<unknown, unknown> }).responseCallbacks.size,
      ).toBe(0);
    });
  });

  describe("isDaemonRunning (static)", () => {
    it("returns false when socket file does not exist", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValueOnce(false);

      expect(KairosIPCClient.isDaemonRunning("/tmp/no.sock")).toBe(false);
    });

    it("returns true when socket file exists", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValueOnce(true);

      expect(KairosIPCClient.isDaemonRunning("/tmp/yes.sock")).toBe(true);
    });

    it("uses default path when none provided", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValueOnce(false);

      KairosIPCClient.isDaemonRunning();
      expect(existsSync).toHaveBeenCalled();
    });

    // CRIT-5 audit fix: existsSync returns false for Windows named pipes
    // (kernel namespace, not filesystem). The new isDaemonRunning treats
    // any path that looks like a named pipe as "running" — the caller's
    // next connect() attempt is the authoritative liveness check.
    it("returns true for a Windows named pipe path even when existsSync is false", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValue(false);

      expect(KairosIPCClient.isDaemonRunning("\\\\.\\pipe\\wotann-test")).toBe(true);
      // existsSync should NOT have been the deciding call for named pipes.
      // We accept that it MAY be invoked elsewhere but the pipe branch
      // short-circuits before consulting it.
    });

    it("returns true for a forward-slash named pipe path too", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValue(false);

      expect(KairosIPCClient.isDaemonRunning("//./pipe/wotann-test")).toBe(true);
    });
  });

  describe("onStream", () => {
    it("registers a stream callback without throwing", () => {
      const client = new KairosIPCClient();
      expect(() =>
        client.onStream("session-1", (_event) => {
          // no-op
        }),
      ).not.toThrow();
    });
  });

  describe("connect", () => {
    it("returns false when socket file does not exist", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValueOnce(false);

      const client = new KairosIPCClient("/tmp/missing.sock");
      const connected = await client.connect();
      expect(connected).toBe(false);
    });

    // CRIT-5 audit fix: connect() must skip the existsSync short-circuit
    // for named-pipe paths so the actual connect attempt runs on Windows.
    // We verify by ensuring existsSync was NOT called for the pipe path
    // (or if it was, its false return did NOT cause the connect to
    // abort early — the mocked createConnection still gets invoked).
    it("does not short-circuit on existsSync for a Windows named pipe path", async () => {
      const { existsSync } = await import("node:fs");
      vi.mocked(existsSync).mockReturnValue(false);
      const { createConnection } = await import("node:net");
      const mockCreateConnection = vi.mocked(createConnection);
      // Reset the call history so we can assert createConnection fires.
      mockCreateConnection.mockClear();

      // Return a never-resolving socket so the connect() promise stays
      // pending — we only care that createConnection was invoked at all,
      // proving the existsSync short-circuit was bypassed.
      mockCreateConnection.mockReturnValueOnce({
        on: vi.fn(),
        end: vi.fn(),
        destroy: vi.fn(),
        destroyed: false,
        setTimeout: vi.fn(),
      } as unknown as ReturnType<typeof createConnection>);

      const client = new KairosIPCClient("\\\\.\\pipe\\wotann-test");
      // We don't await — connect() will hang because our mock socket
      // never fires "connect" or "error". The assertion is that
      // createConnection got called at all.
      void client.connect();
      // Give the microtask queue one tick to flush the connect call.
      await new Promise((r) => setImmediate(r));
      expect(mockCreateConnection).toHaveBeenCalledWith(
        "\\\\.\\pipe\\wotann-test",
        expect.any(Function),
      );
    });
  });
});
