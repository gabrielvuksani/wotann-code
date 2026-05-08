import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTH_EXEMPT_METHODS,
  AuthTokenStore,
  CompanionServer,
  PairingManager,
  CompanionRPCHandler,
  generateSessionFingerprint,
} from "../../src/desktop/companion-server.js";
import { resetProviderService } from "../../src/providers/provider-service.js";

describe("PairingManager", () => {
  it("should generate pairing requests", () => {
    const manager = new PairingManager();
    const request = manager.generatePairingRequest();
    expect(request.pin).toHaveLength(6);
    expect(request.requestId).toBeTruthy();
    expect(new Date(request.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("should complete pairing successfully", () => {
    const manager = new PairingManager();
    const request = manager.generatePairingRequest();
    const result = manager.completePairing(
      request.requestId,
      request.pin,
      "iPhone 16 Pro",
      "device-001",
    );
    expect(result.success).toBe(true);
    expect(result.sessionId).toBeTruthy();
  });

  it("should reject invalid pairing request", () => {
    const manager = new PairingManager();
    const result = manager.completePairing("invalid", "000000", "Phone", "dev-1");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Invalid");
  });

  it("should enforce max devices limit", () => {
    const manager = new PairingManager(2);

    // Pair two devices
    for (let i = 0; i < 2; i++) {
      const req = manager.generatePairingRequest();
      manager.completePairing(req.requestId, req.pin, `Device ${i}`, `dev-${i}`);
    }

    // Third should fail — upsertDeviceSession throws when max devices exceeded
    const req = manager.generatePairingRequest();
    expect(() => manager.completePairing(req.requestId, req.pin, "Extra", "dev-extra"))
      .toThrow("Maximum");
  });

  it("should unpair devices", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    manager.completePairing(req.requestId, req.pin, "Phone", "dev-1");

    expect(manager.getPairedDevices()).toHaveLength(1);
    expect(manager.unpairDevice("dev-1")).toBe(true);
    expect(manager.getPairedDevices()).toHaveLength(0);
  });

  it("should track active sessions", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    manager.completePairing(req.requestId, req.pin, "Phone", "dev-1");

    const sessions = manager.getActiveSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.status).toBe("active");
  });

  it("should validate sessions", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    const pairing = manager.completePairing(req.requestId, req.pin, "Phone", "dev-1");

    const session = manager.validateSession(pairing.sessionId!);
    expect(session).not.toBeNull();
    expect(session?.device.name).toBe("Phone");

    expect(manager.validateSession("nonexistent")).toBeNull();
  });

  it("should generate QR data", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    const qr = manager.generateQRData(req.requestId, req.pin, "192.168.1.100", 3849);
    expect(qr).toContain("wotann://pair");
    expect(qr).toContain(req.pin);
    expect(qr).toContain("3849");
  });

  it("should embed remote access metadata in QR data when available", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    const qr = manager.generateQRData(req.requestId, req.pin, "192.168.1.100", 3849, {
      status: "ready",
      mode: "configured-url",
      message: "Off-WiFi ready",
      endpoints: [
        {
          kind: "configured",
          label: "Remote Bridge",
          host: "wotann.example.com",
          port: 443,
          scheme: "wss",
        },
      ],
      setupOptions: [],
    });
    const url = new URL(qr);
    const endpoints = JSON.parse(url.searchParams.get("remoteEndpoints") ?? "[]") as Array<{
      host?: string;
      scheme?: string;
    }>;
    const remoteAccess = JSON.parse(url.searchParams.get("remoteAccess") ?? "{}") as {
      status?: string;
      mode?: string;
    };

    expect(endpoints).toEqual([
      expect.objectContaining({ host: "wotann.example.com", scheme: "wss" }),
    ]);
    expect(remoteAccess).toMatchObject({ status: "ready", mode: "configured-url" });
  });

  it("should update device last-seen", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    manager.completePairing(req.requestId, req.pin, "Phone", "dev-1");

    const before = manager.getPairedDevices()[0]?.lastSeen;
    manager.touchDevice("dev-1");
    const after = manager.getPairedDevices()[0]?.lastSeen;

    // Timestamps should be different or equal (might run in same ms)
    expect(after).toBeTruthy();
    expect(new Date(after!).getTime()).toBeGreaterThanOrEqual(new Date(before!).getTime());
  });
});

describe("CompanionRPCHandler", () => {
  it("should register and handle methods", async () => {
    const handler = new CompanionRPCHandler();
    handler.register("ping", async () => ({ status: "ok" }));

    const response = await handler.handle({
      method: "ping",
      params: {},
      id: "1",
    });

    expect(response.result).toEqual({ status: "ok" });
    expect(response.id).toBe("1");
  });

  it("should return error for unknown methods", async () => {
    const handler = new CompanionRPCHandler();
    const response = await handler.handle({
      method: "unknown_method",
      params: {},
      id: "2",
    });

    expect(response.error).toBeTruthy();
    expect(response.error?.code).toBe(-32601);
  });

  it("should handle errors in handlers", async () => {
    const handler = new CompanionRPCHandler();
    handler.register("ping", async () => {
      throw new Error("Something broke");
    });

    const response = await handler.handle({
      method: "ping",
      params: {},
      id: "3",
    });

    expect(response.error?.message).toBe("Something broke");
  });

  it("should list registered methods", () => {
    const handler = new CompanionRPCHandler();
    handler.register("ping", async () => ({}));
    handler.register("status", async () => ({}));

    expect(handler.getMethods()).toContain("ping");
    expect(handler.getMethods()).toContain("status");
  });
});

describe("AuthTokenStore", () => {
  it("persists session tokens across daemon restarts", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-auth-tokens-"));
    try {
      const dbPath = join(dir, "tokens.db");
      const firstStore = new AuthTokenStore(60_000, dbPath);
      const token = firstStore.issue("session-1", "device-1");

      expect(firstStore.validate(token)?.deviceId).toBe("device-1");

      const restartedStore = new AuthTokenStore(60_000, dbPath);
      const restored = restartedStore.validate(token);
      expect(restored?.sessionId).toBe("session-1");
      expect(restored?.deviceId).toBe("device-1");

      expect(restartedStore.revoke(token)).toBe(true);
      const afterRevoke = new AuthTokenStore(60_000, dbPath);
      expect(afterRevoke.validate(token)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CompanionServer", () => {
  let previousWotannHome: string | undefined;
  let isolatedWotannHome: string | null = null;

  beforeEach(() => {
    previousWotannHome = process.env.WOTANN_HOME;
    isolatedWotannHome = mkdtempSync(join(tmpdir(), "wotann-companion-test-"));
    process.env.WOTANN_HOME = isolatedWotannHome;
  });

  afterEach(() => {
    if (isolatedWotannHome) {
      rmSync(isolatedWotannHome, { recursive: true, force: true });
      isolatedWotannHome = null;
    }
    if (previousWotannHome === undefined) {
      delete process.env.WOTANN_HOME;
    } else {
      process.env.WOTANN_HOME = previousWotannHome;
    }
  });

  it("should start and stop", () => {
    const server = new CompanionServer({ port: 3850 });
    expect(server.isRunning()).toBe(false);

    const info = server.start();
    expect(info.port).toBe(3850);
    expect(server.isRunning()).toBe(true);

    server.stop();
    expect(server.isRunning()).toBe(false);
  });

  it("should generate pairing QR codes", () => {
    const server = new CompanionServer();
    const qr = server.generatePairingQR();
    expect(qr.qrData).toContain("wotann://pair");
    expect(qr.pin).toHaveLength(6);
    expect(qr.expiresAt).toBeTruthy();
  });

  it("routes iOS chat.send through the daemon bridge when available", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    const authToken = server.getAuthTokens().issue("session-bridge", "ios-device");
    const sent: string[] = [];
    let bridgedImages: unknown = null;

    server.setBridgeRPCHandler({
      async handleMessage(raw: string) {
        const parsed = JSON.parse(raw) as { params?: Record<string, unknown> };
        bridgedImages = parsed.params?.images;
        return (async function* () {
          yield {
            jsonrpc: "2.0" as const,
            method: "stream.text" as const,
            params: {
              type: "text" as const,
              content: "bridge response",
              sessionId: "conversation-1",
            },
          };
          yield {
            jsonrpc: "2.0" as const,
            method: "stream.done" as const,
            params: {
              type: "done" as const,
              content: "",
              sessionId: "conversation-1",
            },
          };
        })();
      },
    });

    await (
      server as unknown as {
        handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
      }
    ).handleWebSocketMessage(
      { send: (payload: string) => sent.push(payload) },
      JSON.stringify({
        jsonrpc: "2.0",
        method: "chat.send",
        id: "chat-1",
        params: {
          authToken,
          conversationId: "conversation-1",
          content: "what is in this image?",
          images: ["base64-image"],
        },
      }),
    );

    expect(bridgedImages).toEqual(["base64-image"]);
    expect(sent.map((payload) => JSON.parse(payload) as { method?: string; result?: unknown })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "stream.text" }),
        expect.objectContaining({ method: "stream.done" }),
        expect.objectContaining({ result: { content: "bridge response" } }),
      ]),
    );
  });

  it("mirrors iOS chat.send turns into persisted conversation sync", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    const authToken = server.getAuthTokens().issue("session-ios", "ios-device");
    const sent: string[] = [];
    const session = {
      id: "runtime-session",
      startedAt: new Date(),
      provider: "openai",
      model: "gpt-5.5",
      totalTokens: 0,
      totalCost: 0,
      toolCalls: 0,
      messages: [],
      incognito: false,
    };

    server.setRuntime({
      getSession: () => session,
      query: async function* () {
        session.totalTokens = 42;
        session.totalCost = 0.01;
        yield { type: "text" as const, content: "desktop reply", provider: "openai", model: "gpt-5.5" };
      },
    } as any);

    await (
      server as unknown as {
        handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
      }
    ).handleWebSocketMessage(
      { send: (payload: string) => sent.push(payload) },
      JSON.stringify({
        jsonrpc: "2.0",
        method: "chat.send",
        id: "chat-sync-1",
        params: {
          authToken,
          conversationId: "conversation-1",
          content: "hello daemon",
          provider: "openai",
          model: "gpt-5.5",
        },
      }),
    );

    expect(sent.map((payload) => JSON.parse(payload) as { method?: string; result?: unknown })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "stream.text" }),
        expect.objectContaining({ method: "stream.done" }),
        expect.objectContaining({ result: { content: "desktop reply", conversationId: "conversation-1" } }),
      ]),
    );

    const batch = await server.getRPCHandler().handle({
      method: "sync.messages",
      params: { conversationId: "conversation-1", since: new Date(0).toISOString() },
      id: "sync-msg-1",
    });
    expect((batch.result as { messages: Array<{ content: string }> }).messages.map((m) => m.content))
      .toEqual(["hello daemon", "desktop reply"]);

    const restarted = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    const restored = await restarted.getRPCHandler().handle({
      method: "sync.messages",
      params: { conversationId: "conversation-1", since: new Date(0).toISOString() },
      id: "sync-msg-2",
    });
    expect((restored.result as { messages: Array<{ content: string }> }).messages.map((m) => m.content))
      .toEqual(["hello daemon", "desktop reply"]);
  });

  it("advertises a reachable host when bound for LAN pairing", () => {
    const server = new CompanionServer({ host: "0.0.0.0" });
    const qr = server.generatePairingQR();
    const parsed = new URL(qr.qrData);

    expect(parsed.searchParams.get("host")).toBe(qr.host);
    expect(qr.host).not.toBe("0.0.0.0");
    expect(qr.host).not.toBe("127.0.0.1");
  });

  it("publishes LAN connection details in Bonjour TXT records", () => {
    const server = new CompanionServer({ host: "0.0.0.0", port: 3888 });
    const records = server.getBonjourTxtRecords();
    const hostRecord = records.find((record) => record.startsWith("host="));

    expect(records).toContain("port=3888");
    expect(records).toContain("scheme=ws");
    expect(hostRecord).toBeTruthy();
    expect(hostRecord).not.toBe("host=0.0.0.0");
    expect(hostRecord).not.toBe("host=127.0.0.1");
  });

  it("publishes one-tap local pairing details in Bonjour TXT records", () => {
    const server = new CompanionServer({ host: "0.0.0.0", port: 3888 });
    const records = server.getBonjourTxtRecords();

    const values = new Map(records.map((record) => record.split("=", 2) as [string, string]));
    expect(values.get("requestId")).toBeTruthy();
    expect(values.get("pin")).toMatch(/^[0-9A-F]{6}$/);
    expect(values.get("expiresAt")).toBeTruthy();

    const result = server
      .getPairingManager()
      .completeLocalPairing(
        values.get("requestId")!,
        values.get("pin")!,
        "iPhone",
        "device-1",
      );

    expect(result.success).toBe(true);
    expect(result.sessionId).toBeTruthy();
  });

  it("refreshes the Bonjour pairing offer when a CLI pairing link is generated", () => {
    const server = new CompanionServer({ host: "0.0.0.0", port: 3888 });
    const before = new Map(
      server.getBonjourTxtRecords().map((record) => record.split("=", 2) as [string, string]),
    );

    const qr = server.generatePairingQR();
    const after = new Map(
      server.getBonjourTxtRecords().map((record) => record.split("=", 2) as [string, string]),
    );

    const parsed = new URL(qr.qrData);
    expect(after.get("requestId")).toBe(parsed.searchParams.get("id"));
    expect(after.get("pin")).toBe(parsed.searchParams.get("pin"));
    expect(after.get("requestId")).not.toBe(before.get("requestId"));
  });

  it("should expose pairing manager", () => {
    const server = new CompanionServer();
    expect(server.getPairingManager()).toBeDefined();
  });

  it("should have default RPC handlers", async () => {
    const server = new CompanionServer();
    const handler = server.getRPCHandler();

    const pingResult = await handler.handle({
      method: "ping",
      params: {},
      id: "test-1",
    });
    expect(pingResult.result).toHaveProperty("status", "ok");
  });

  it("returns honest provider metadata from the legacy providers RPC", async () => {
    resetProviderService();
    const server = new CompanionServer();
    server.setRuntime({
      getStatus: () => ({
        providers: ["anthropic"],
        activeProvider: "anthropic",
        activeModel: "claude-sonnet-4-5",
        hookCount: 0,
        middlewareLayers: 0,
        memoryEnabled: false,
        sessionId: "test-session",
        totalTokens: 0,
        totalCost: 0,
        currentMode: "default",
        traceEntries: 0,
        semanticIndexSize: 0,
        skillCount: 0,
        contextPercent: 0,
        messageCount: 0,
      }),
      query: async function* () {},
    } as any);

    const result = await server.getRPCHandler().handle({
      method: "providers",
      params: {},
      id: "providers-1",
    });

    expect(result.result).toEqual({
      providers: [
        {
          id: "anthropic",
          name: "anthropic",
          configured: true,
          available: true,
          models: [],
          defaultModel: "claude-sonnet-4-5",
        },
      ],
      count: 1,
      active: "anthropic",
      activeModel: "claude-sonnet-4-5",
    });
  });

  it("exposes an auth-exempt one-tap pairing offer for detected iOS clients", async () => {
    const server = new CompanionServer({ host: "0.0.0.0", port: 3888 });
    const handler = server.getRPCHandler();

    expect(AUTH_EXEMPT_METHODS.has("pair.offer")).toBe(true);

    const response = await handler.handle({
      method: "pair.offer",
      params: {},
      id: "offer-1",
    });

    const result = response.result as {
      requestId?: string;
      pin?: string;
      host?: string;
      port?: number;
      qrData?: string;
      remoteAccess?: {
        status?: string;
        endpoints?: unknown[];
        setupOptions?: Array<{ id?: string }>;
      };
    };

    expect(result.requestId).toBeTruthy();
    expect(result.pin).toMatch(/^[0-9A-F]{6}$/);
    expect(result.host).not.toBe("0.0.0.0");
    expect(result.port).toBe(3888);
    expect(result.qrData).toContain(`id=${result.requestId}`);
    expect(result.remoteAccess?.status).toMatch(/^(ready|missing-endpoint)$/);
    expect(Array.isArray(result.remoteAccess?.endpoints)).toBe(true);
    expect(result.remoteAccess?.setupOptions?.map((option) => option.id)).toContain("tailscale");

    const pairing = server
      .getPairingManager()
      .completePairing(result.requestId!, result.pin!, "iPhone", "device-offer");

    expect(pairing.success).toBe(true);
    expect(pairing.sessionId).toBeTruthy();
  });

  it("includes configured remote endpoints in one-tap pairing offers", async () => {
    const previous = process.env.WOTANN_COMPANION_REMOTE_URL;
    process.env.WOTANN_COMPANION_REMOTE_URL = "wss://wotann.example.com";

    try {
      const server = new CompanionServer({ host: "0.0.0.0", port: 3888 });
      const handler = server.getRPCHandler();

      const response = await handler.handle({
        method: "pair.offer",
        params: {},
        id: "offer-remote",
      });

      const result = response.result as {
        remoteEndpoints?: Array<{
          kind?: string;
          label?: string;
          host?: string;
          port?: number;
          scheme?: string;
          path?: string;
          url?: string;
        }>;
        remoteAccess?: {
          status?: string;
          mode?: string;
          endpoints?: Array<{
            kind?: string;
            label?: string;
            host?: string;
            port?: number;
            scheme?: string;
            path?: string;
            url?: string;
          }>;
        };
      };

      expect(result.remoteEndpoints).toEqual([
        {
          kind: "configured",
          label: "Remote Bridge",
          host: "wotann.example.com",
          port: 443,
          scheme: "wss",
          url: "wss://wotann.example.com/",
        },
      ]);
      expect(result.remoteAccess).toMatchObject({
        status: "ready",
        mode: "configured-url",
        endpoints: result.remoteEndpoints,
      });
    } finally {
      if (previous === undefined) {
        delete process.env.WOTANN_COMPANION_REMOTE_URL;
      } else {
        process.env.WOTANN_COMPANION_REMOTE_URL = previous;
      }
    }
  });

  it("uses persisted remote-access config when env and Tailscale are unavailable", async () => {
    const previous = process.env.WOTANN_COMPANION_REMOTE_URL;
    const previousDisableTailscale = process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
    const previousHome = process.env.WOTANN_HOME;
    const home = mkdtempSync(join(tmpdir(), "wotann-remote-access-"));

    delete process.env.WOTANN_COMPANION_REMOTE_URL;
    process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = "1";
    process.env.WOTANN_HOME = home;
    writeFileSync(
      join(home, "remote-access.json"),
      JSON.stringify({ remoteUrl: "wss://persisted.example.net/wotann" }),
    );

    try {
      const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
      const handler = server.getRPCHandler();

      const response = await handler.handle({
        method: "pair.offer",
        params: {},
        id: "offer-persisted-remote",
      });

      const result = response.result as {
        remoteEndpoints?: Array<{
          kind?: string;
          label?: string;
          host?: string;
          port?: number;
          scheme?: string;
          path?: string;
          url?: string;
        }>;
        remoteAccess?: {
          status?: string;
          mode?: string;
          endpoints?: unknown[];
        };
      };

      expect(result.remoteEndpoints).toEqual([
        {
          kind: "configured",
          label: "Remote Bridge",
          host: "persisted.example.net",
          port: 443,
          scheme: "wss",
          path: "/wotann",
          url: "wss://persisted.example.net/wotann",
        },
      ]);
      expect(result.remoteAccess).toMatchObject({
        status: "ready",
        mode: "configured-url",
        endpoints: result.remoteEndpoints,
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      if (previous === undefined) {
        delete process.env.WOTANN_COMPANION_REMOTE_URL;
      } else {
        process.env.WOTANN_COMPANION_REMOTE_URL = previous;
      }
      if (previousDisableTailscale === undefined) {
        delete process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
      } else {
        process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = previousDisableTailscale;
      }
      if (previousHome === undefined) {
        delete process.env.WOTANN_HOME;
      } else {
        process.env.WOTANN_HOME = previousHome;
      }
    }
  });

  it("reports missing remote configuration when no remote endpoint is present", async () => {
    const previous = process.env.WOTANN_COMPANION_REMOTE_URL;
    const previousDisableTailscale = process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
    delete process.env.WOTANN_COMPANION_REMOTE_URL;
    process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = "1";

    try {
      const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
      const handler = server.getRPCHandler();

      const response = await handler.handle({
        method: "pair.offer",
        params: {},
        id: "offer-local-only",
      });

      const result = response.result as {
        remoteAccess?: {
          status?: string;
          mode?: string;
          message?: string;
          endpoints?: unknown[];
          setupOptions?: Array<{
            id?: string;
            label?: string;
            command?: string;
            url?: string;
            recommended?: boolean;
          }>;
        };
      };

      expect(result.remoteAccess).toMatchObject({
        status: "missing-endpoint",
        mode: "unconfigured",
        endpoints: [],
      });
      expect(result.remoteAccess?.message).toContain("No Tailscale or configured remote endpoint");
      expect(result.remoteAccess?.setupOptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "tailscale",
            recommended: true,
            url: "https://tailscale.com/download",
          }),
          expect.objectContaining({
            id: "configured-url",
            command: expect.stringContaining("remote-access.json"),
          }),
        ]),
      );
    } finally {
      if (previous === undefined) {
        delete process.env.WOTANN_COMPANION_REMOTE_URL;
      } else {
        process.env.WOTANN_COMPANION_REMOTE_URL = previous;
      }
      if (previousDisableTailscale === undefined) {
        delete process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
      } else {
        process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = previousDisableTailscale;
      }
    }
  });

  it("persists a configured remote endpoint through remote access RPC", async () => {
    const previous = process.env.WOTANN_COMPANION_REMOTE_URL;
    const previousDisableTailscale = process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
    const previousHome = process.env.WOTANN_HOME;
    const home = mkdtempSync(join(tmpdir(), "wotann-remote-rpc-"));

    delete process.env.WOTANN_COMPANION_REMOTE_URL;
    process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = "1";
    process.env.WOTANN_HOME = home;

    try {
      const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
      const handler = server.getRPCHandler();

      const configured = await handler.handle({
        method: "remote.access.configure",
        params: { url: "https://phone.example.org" },
        id: "remote-configure",
      });
      expect(configured.result).toMatchObject({
        status: "ready",
        mode: "configured-url",
        endpoints: [
          {
            kind: "configured",
            label: "Remote Bridge",
            host: "phone.example.org",
            port: 443,
            scheme: "wss",
          },
        ],
      });

      const restarted = new CompanionServer({ host: "127.0.0.1", port: 3888 });
      const status = await restarted.getRPCHandler().handle({
        method: "remote.access.status",
        params: {},
        id: "remote-status",
      });
      expect(status.result).toMatchObject({
        status: "ready",
        mode: "configured-url",
        endpoints: [
          {
            host: "phone.example.org",
            scheme: "wss",
          },
        ],
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      if (previous === undefined) {
        delete process.env.WOTANN_COMPANION_REMOTE_URL;
      } else {
        process.env.WOTANN_COMPANION_REMOTE_URL = previous;
      }
      if (previousDisableTailscale === undefined) {
        delete process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
      } else {
        process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = previousDisableTailscale;
      }
      if (previousHome === undefined) {
        delete process.env.WOTANN_HOME;
      } else {
        process.env.WOTANN_HOME = previousHome;
      }
    }
  });

  it("rejects invalid configured remote endpoint URLs", async () => {
    const previous = process.env.WOTANN_COMPANION_REMOTE_URL;
    const previousDisableTailscale = process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
    const previousHome = process.env.WOTANN_HOME;
    const home = mkdtempSync(join(tmpdir(), "wotann-remote-invalid-"));

    delete process.env.WOTANN_COMPANION_REMOTE_URL;
    process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = "1";
    process.env.WOTANN_HOME = home;

    try {
      const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
      const invalid = await server.getRPCHandler().handle({
        method: "remote.access.configure",
        params: { url: "not a valid url" },
        id: "remote-invalid",
      });

      expect(invalid.result).toEqual({
        success: false,
        error: "Remote URL must be a valid ws, wss, http, or https URL",
      });

      const status = await server.getRPCHandler().handle({
        method: "remote.access.status",
        params: {},
        id: "remote-status",
      });
      expect(status.result).toMatchObject({
        status: "missing-endpoint",
        mode: "unconfigured",
        endpoints: [],
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      if (previous === undefined) {
        delete process.env.WOTANN_COMPANION_REMOTE_URL;
      } else {
        process.env.WOTANN_COMPANION_REMOTE_URL = previous;
      }
      if (previousDisableTailscale === undefined) {
        delete process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
      } else {
        process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = previousDisableTailscale;
      }
      if (previousHome === undefined) {
        delete process.env.WOTANN_HOME;
      } else {
        process.env.WOTANN_HOME = previousHome;
      }
    }
  });
});

describe("generateSessionFingerprint", () => {
  it("should generate consistent fingerprints", () => {
    const fp1 = generateSessionFingerprint("dev-1", "2026-04-03");
    const fp2 = generateSessionFingerprint("dev-1", "2026-04-03");
    expect(fp1).toBe(fp2);
  });

  it("should generate different fingerprints for different inputs", () => {
    const fp1 = generateSessionFingerprint("dev-1", "2026-04-03");
    const fp2 = generateSessionFingerprint("dev-2", "2026-04-03");
    expect(fp1).not.toBe(fp2);
  });

  it("should produce 16-char hex strings", () => {
    const fp = generateSessionFingerprint("test", "now");
    expect(fp).toHaveLength(16);
    expect(/^[0-9a-f]+$/.test(fp)).toBe(true);
  });
});
