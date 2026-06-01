import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
import { KairosRPCHandler } from "../../src/daemon/kairos-rpc.js";
import { resetProviderService } from "../../src/providers/provider-service.js";

describe("Companion screen export containment", () => {
  it("keeps standalone remote screen capture disabled until milestone 3 binds a relay principal", async () => {
    const server = new CompanionServer();

    const result = await server.getRPCHandler().handle({
      method: "screen.capture",
      params: {},
      id: "screen-export-disabled",
    });

    expect(result.result).toEqual({
      error: "Remote screen export is disabled until the relay-blind session principal is wired.",
    });
  });
});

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
      undefined,
      request.nonce,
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
      manager.completePairing(req.requestId, req.pin, `Device ${i}`, `dev-${i}`, undefined, req.nonce);
    }

    // Third should fail — upsertDeviceSession throws when max devices exceeded
    const req = manager.generatePairingRequest();
    expect(() => manager.completePairing(req.requestId, req.pin, "Extra", "dev-extra", undefined, req.nonce))
      .toThrow("Maximum");
  });

  it("should unpair devices", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    manager.completePairing(req.requestId, req.pin, "Phone", "dev-1", undefined, req.nonce);

    expect(manager.getPairedDevices()).toHaveLength(1);
    expect(manager.unpairDevice("dev-1")).toBe(true);
    expect(manager.getPairedDevices()).toHaveLength(0);
  });

  it("should track active sessions", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    manager.completePairing(req.requestId, req.pin, "Phone", "dev-1", undefined, req.nonce);

    const sessions = manager.getActiveSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.status).toBe("active");
  });

  it("should validate sessions", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    const pairing = manager.completePairing(req.requestId, req.pin, "Phone", "dev-1", undefined, req.nonce);

    const session = manager.validateSession(pairing.sessionId!);
    expect(session).not.toBeNull();
    expect(session?.device.name).toBe("Phone");

    expect(manager.validateSession("nonexistent")).toBeNull();
  });

  it("should reject reused pairing request IDs after successful nonce-bound pairing", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();

    const first = manager.completePairing(req.requestId, req.pin, "Phone", "dev-1", undefined, req.nonce);
    const second = manager.completePairing(req.requestId, req.pin, "Phone 2", "dev-2", undefined, req.nonce);

    expect(first.success).toBe(true);
    expect(second).toMatchObject({ success: false, error: "Pairing request already redeemed" });
  });

  it("should reject mismatched pairing nonces", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();

    const result = manager.completePairing(req.requestId, req.pin, "Phone", "dev-1", undefined, "bad-nonce");

    expect(result).toMatchObject({ success: false, error: "Invalid nonce" });
  });

  it("should generate QR data", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    const qr = manager.generateQRData(req.requestId, req.pin, req.nonce, "192.168.1.100", 3849);
    expect(qr).toContain("wotann://pair");
    expect(qr).toContain(req.pin);
    expect(qr).toContain(req.nonce);
    expect(qr).toContain("3849");
  });

  it("should embed remote access metadata in QR data when available", () => {
    const manager = new PairingManager();
    const req = manager.generatePairingRequest();
    const qr = manager.generateQRData(req.requestId, req.pin, req.nonce, "192.168.1.100", 3849, {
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
    manager.completePairing(req.requestId, req.pin, "Phone", "dev-1", undefined, req.nonce);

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

  it("rotates tokens with a bounded grace period", async () => {
    const store = new AuthTokenStore(10_000, undefined, 1, 25);
    const token = store.issue("session-1", "device-1");

    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(store.validate(token)?.rotationDue).toBe(true);

    const rotated = store.rotate(token);
    expect(rotated.success).toBe(true);
    expect(rotated.authToken).toBeTruthy();
    expect(rotated.authToken).not.toBe(token);
    expect(store.validate(token)).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(store.validate(token)).toBeNull();
    expect(store.validate(rotated.authToken!)?.deviceId).toBe("device-1");
  });

  it("revokes both rotated and replacement tokens for a device", () => {
    const store = new AuthTokenStore(10_000, undefined, 1, 1_000);
    const token = store.issue("session-1", "device-1");
    const rotated = store.rotate(token);

    expect(rotated.success).toBe(true);
    expect(store.revokeForDevice("device-1")).toBe(2);
    expect(store.validate(token)).toBeNull();
    expect(store.validate(rotated.authToken!)).toBeNull();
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

  it("routes remote desktop screen actions through the daemon bridge when available", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    const authToken = server.getAuthTokens().issue("session-screen", "ios-screen-device");
    const bridgedMethods: string[] = [];
    server.setBridgeRPCHandler({
      handleMessage: async (raw: string) => {
        const request = JSON.parse(raw) as { method: string; id: string };
        bridgedMethods.push(request.method);
        return {
          jsonrpc: "2.0" as const,
          id: request.id,
          result: { success: false, error: "daemon-screen-sentinel" },
        };
      },
    });
    const sent: string[] = [];

    await (
      server as unknown as {
        handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
      }
    ).handleWebSocketMessage(
      { send: (payload: string) => sent.push(payload) },
      JSON.stringify({
        jsonrpc: "2.0",
        method: "screen.input",
        id: "screen-bridge-1",
        params: { authToken, action: "unknown-action", x: 1, y: 2 },
      }),
    );

    expect(bridgedMethods).toEqual(["screen.input"]);
    expect(JSON.parse(sent.at(-1) ?? "{}")).toMatchObject({
      result: { success: false, error: "daemon-screen-sentinel" },
    });
  });

  it("rejects bridged daemon RPC when a companion token impersonates another deviceId", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    server.setBridgeRPCHandler(new KairosRPCHandler());

    const phoneToken = server.getAuthTokens().issue("phone-session", "phone-1");
    const desktopToken = server.getAuthTokens().issue("desktop-session", "desktop-1");

    async function callViaCompanion(
      authToken: string,
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const created = await callViaCompanion(
      phoneToken,
      "computer.session.create",
      {
        creatorDeviceId: "phone-1",
        taskSpec: { task: "inspect desktop state" },
      },
      "create-session",
    );
    const sessionId = (created.result as { id?: string } | undefined)?.id;
    expect(sessionId).toMatch(/^cs-/);

    const claimed = await callViaCompanion(
      desktopToken,
      "computer.session.claim",
      {
        sessionId,
        deviceId: "desktop-1",
      },
      "claim-session",
    );
    expect((claimed.result as { claimedByDeviceId?: string } | undefined)?.claimedByDeviceId).toBe(
      "desktop-1",
    );

    const impersonated = await callViaCompanion(
      phoneToken,
      "computer.session.step",
      {
        sessionId,
        deviceId: "desktop-1",
        step: { action: "noop" },
      },
      "impersonate-step",
    );

    expect(impersonated.error?.message).toMatch(/deviceId.*phone-1.*desktop-1|unauthorized/i);
  });

  it("scopes bridged computer sessions to the authenticated companion device", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    server.setBridgeRPCHandler(new KairosRPCHandler());

    const ownerToken = server.getAuthTokens().issue("owner-session", "phone-owner");
    const desktopToken = server.getAuthTokens().issue("desktop-session", "desktop-owner");
    const otherPhoneToken = server.getAuthTokens().issue("other-session", "phone-other");

    async function callViaCompanion(
      authToken: string,
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const created = await callViaCompanion(
      ownerToken,
      "computer.session.create",
      {
        creatorDeviceId: "phone-owner",
        taskSpec: { task: "private owner task" },
      },
      "create-owner-session",
    );
    const sessionId = (created.result as { id?: string } | undefined)?.id;
    expect(sessionId).toMatch(/^cs-/);

    await callViaCompanion(
      desktopToken,
      "computer.session.claim",
      {
        sessionId,
        deviceId: "desktop-owner",
      },
      "claim-owner-session",
    );

    const ownerList = await callViaCompanion(ownerToken, "computer.session.list", {}, "owner-list");
    expect((ownerList.result as Array<{ id: string }> | undefined)?.map((s) => s.id)).toContain(
      sessionId,
    );

    const unrelatedList = await callViaCompanion(
      otherPhoneToken,
      "computer.session.list",
      {},
      "other-list",
    );
    expect((unrelatedList.result as Array<{ id: string }> | undefined)?.map((s) => s.id)).not.toContain(
      sessionId,
    );

    const unrelatedStream = await callViaCompanion(
      otherPhoneToken,
      "computer.session.stream",
      { sessionId },
      "other-stream",
    );
    expect(unrelatedStream.error?.message).toMatch(/unauthorized/i);

    const unrelatedSubscribeAll = await callViaCompanion(
      otherPhoneToken,
      "computer.session.stream",
      { subscribeAll: true },
      "other-subscribe-all",
    );
    expect(unrelatedSubscribeAll.error?.message).toMatch(/unauthorized/i);

    const unrelatedRelease = await callViaCompanion(
      otherPhoneToken,
      "computer.session.release",
      { sessionId },
      "other-release",
    );
    expect(unrelatedRelease.error?.message).toMatch(/unauthorized/i);
  });

  it("scopes bridged session adjunct data to the authenticated companion device", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    server.setBridgeRPCHandler(new KairosRPCHandler());

    const ownerToken = server.getAuthTokens().issue("owner-session", "phone-owner");
    const desktopToken = server.getAuthTokens().issue("desktop-session", "desktop-owner");
    const otherPhoneToken = server.getAuthTokens().issue("other-session", "phone-other");

    async function callViaCompanion(
      authToken: string,
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const created = await callViaCompanion(
      ownerToken,
      "computer.session.create",
      {
        creatorDeviceId: "phone-owner",
        taskSpec: { task: "private adjunct task" },
      },
      "create-adjunct-session",
    );
    const sessionId = (created.result as { id?: string } | undefined)?.id;
    expect(sessionId).toMatch(/^cs-/);
    await callViaCompanion(
      desktopToken,
      "computer.session.claim",
      { sessionId, deviceId: "desktop-owner" },
      "claim-adjunct-session",
    );
    await callViaCompanion(
      desktopToken,
      "computer.session.step",
      { sessionId, deviceId: "desktop-owner", step: { action: "noop" } },
      "step-adjunct-session",
    );
    await callViaCompanion(
      desktopToken,
      "computer.session.requestApproval",
      { sessionId, deviceId: "desktop-owner", summary: "approve private action" },
      "request-adjunct-approval",
    );
    await callViaCompanion(
      ownerToken,
      "creations.save",
      { sessionId, filename: "private.txt", content: "secret" },
      "save-adjunct-creation",
    );
    await callViaCompanion(
      ownerToken,
      "delivery.notify",
      { sessionId, filename: "private.txt" },
      "notify-adjunct-delivery",
    );
    await callViaCompanion(
      desktopToken,
      "liveActivity.step",
      { sessionId, title: "Private work", progress: 0.5 },
      "live-adjunct-step",
    );

    const leakedCreation = await callViaCompanion(
      otherPhoneToken,
      "creations.list",
      { sessionId },
      "other-creations-list",
    );
    expect(leakedCreation.error?.message).toMatch(/unauthorized/i);

    const leakedApproval = await callViaCompanion(
      otherPhoneToken,
      "approvals.pending",
      { sessionId },
      "other-approvals-pending",
    );
    expect(leakedApproval.error?.message).toMatch(/unauthorized/i);

    const leakedDelivery = await callViaCompanion(
      otherPhoneToken,
      "delivery.pending",
      { sessionId },
      "other-delivery-pending",
    );
    expect(leakedDelivery.error?.message).toMatch(/unauthorized/i);

    const leakedLiveActivity = await callViaCompanion(
      otherPhoneToken,
      "liveActivity.pending",
      { sessionId },
      "other-live-pending",
    );
    expect(leakedLiveActivity.error?.message).toMatch(/unauthorized/i);

    const spoofedCursor = await callViaCompanion(
      otherPhoneToken,
      "cursor.emit",
      { sessionId, deviceId: "phone-other", action: "move", x: 10, y: 20 },
      "other-cursor-emit",
    );
    expect(spoofedCursor.error?.message).toMatch(/unauthorized/i);
  });

  it("scopes bridged device dispatch, fleet views, and handoff expiry", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    server.setBridgeRPCHandler(new KairosRPCHandler());

    const ownerToken = server.getAuthTokens().issue("owner-session", "phone-owner");
    const desktopToken = server.getAuthTokens().issue("desktop-session", "desktop-owner");
    const otherPhoneToken = server.getAuthTokens().issue("other-session", "phone-other");

    async function callViaCompanion(
      authToken: string,
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const spoofedWatch = await callViaCompanion(
      ownerToken,
      "watch.dispatch",
      {
        templateId: "summarize.url",
        slots: { url: "https://example.com" },
        deviceId: "phone-other",
      },
      "spoof-watch-dispatch",
    );
    expect(spoofedWatch.error?.message).toMatch(/deviceId.*phone-owner.*phone-other|unauthorized/i);

    const spoofedCarPlay = await callViaCompanion(
      ownerToken,
      "carplay.dispatch",
      {
        transcript: "navigate to the airport",
        deviceId: "phone-other",
      },
      "spoof-carplay-dispatch",
    );
    expect(spoofedCarPlay.error?.message).toMatch(
      /deviceId.*phone-owner.*phone-other|unauthorized/i,
    );

    const created = await callViaCompanion(
      ownerToken,
      "computer.session.create",
      {
        creatorDeviceId: "phone-owner",
        taskSpec: { task: "private fleet task" },
      },
      "create-fleet-session",
    );
    const sessionId = (created.result as { id?: string } | undefined)?.id;
    expect(sessionId).toMatch(/^cs-/);

    await callViaCompanion(
      desktopToken,
      "computer.session.claim",
      { sessionId, deviceId: "desktop-owner" },
      "claim-fleet-session",
    );

    const otherFleet = await callViaCompanion(otherPhoneToken, "fleet.list", {}, "other-fleet");
    expect(
      (otherFleet.result as { sessions?: Array<{ id: string }> } | undefined)?.sessions?.map(
        (s) => s.id,
      ),
    ).not.toContain(sessionId);

    const handoff = await callViaCompanion(
      desktopToken,
      "computer.session.handoff",
      { sessionId, fromDeviceId: "desktop-owner", toDeviceId: "phone-owner" },
      "handoff-fleet-session",
    );
    const handoffId = (
      handoff.result as { handoff?: { id?: string } } | undefined
    )?.handoff?.id;
    expect(handoffId).toMatch(/^ho-/);

    const expiredByOther = await callViaCompanion(
      otherPhoneToken,
      "computer.session.expireHandoff",
      { sessionId, handoffId },
      "other-expire-handoff",
    );
    expect(expiredByOther.error?.message).toMatch(/unauthorized/i);
  });

  it("scopes bridged continuity photos and APNs tokens to the authenticated companion", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    server.setBridgeRPCHandler(new KairosRPCHandler());

    const ownerToken = server.getAuthTokens().issue("owner-session", "phone-owner");
    const desktopToken = server.getAuthTokens().issue("desktop-session", "desktop-owner");
    const otherPhoneToken = server.getAuthTokens().issue("other-session", "phone-other");

    async function callViaCompanion(
      authToken: string,
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const created = await callViaCompanion(
      ownerToken,
      "computer.session.create",
      {
        creatorDeviceId: "phone-owner",
        taskSpec: { task: "private continuity task" },
      },
      "create-continuity-session",
    );
    const sessionId = (created.result as { id?: string } | undefined)?.id;
    expect(sessionId).toMatch(/^cs-/);
    await callViaCompanion(
      desktopToken,
      "computer.session.claim",
      { sessionId, deviceId: "desktop-owner" },
      "claim-continuity-session",
    );

    const spoofedPhoto = await callViaCompanion(
      otherPhoneToken,
      "continuity.photo",
      {
        data: Buffer.from("private image bytes").toString("base64"),
        sessionId,
        deviceId: "phone-owner",
        metadata: { source: "camera" },
      },
      "spoof-continuity-photo",
    );
    expect(spoofedPhoto.error?.message).toMatch(/deviceId.*phone-other.*phone-owner|unauthorized/i);

    const spoofedApns = await callViaCompanion(
      ownerToken,
      "device.registerAPNsToken",
      { token: "apns-token-owner", kind: "apns", deviceId: "phone-other" },
      "spoof-apns-token",
    );
    expect(spoofedApns.error?.message).toMatch(/deviceId.*phone-owner.*phone-other|unauthorized/i);

    const ownerApns = await callViaCompanion(
      ownerToken,
      "device.registerAPNsToken",
      { token: "apns-token-owner", kind: "apns", deviceId: "phone-owner" },
      "owner-apns-token",
    );
    expect((ownerApns.result as { ok?: boolean } | undefined)?.ok).toBe(true);
  });

  it("rejects bridged local-admin daemon RPCs from companion devices", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    server.setBridgeRPCHandler(new KairosRPCHandler());
    const authToken = server.getAuthTokens().issue("phone-session", "phone-admin-attempt");

    async function callViaCompanion(
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const providerWrite = await callViaCompanion(
      "providers.saveCredential",
      { providerId: "openai", method: "apiKey", token: "sk-test" },
      "provider-write",
    );
    expect(providerWrite.error?.message).toMatch(/local.*only|admin|unauthorized/i);

    const configWrite = await callViaCompanion(
      "config.set",
      { key: "theme", value: "dark" },
      "config-write",
    );
    expect(configWrite.error?.message).toMatch(/local.*only|admin|unauthorized/i);

    const sandboxExec = await callViaCompanion(
      "sandbox.exec",
      { command: "true" },
      "sandbox-exec",
    );
    expect(sandboxExec.error?.message).toMatch(/local.*only|admin|unauthorized/i);

    const multiTierMemory = await callViaCompanion(
      "memory.multiTierQuery",
      { sessionId: "session-other", query: "private facts" },
      "multi-tier-memory",
    );
    expect(multiTierMemory.error?.message).toMatch(/local.*only|admin|unauthorized/i);
  });

  it("scopes bridged companion management RPCs to the authenticated companion", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    const bridge = new KairosRPCHandler();
    const endedSessions: string[] = [];
    const unpairedDevices: string[] = [];
    bridge.setDaemon({
      getCompanionServer: () => ({
        isRunning: () => true,
        getAuthTokens: () => ({
          revokeForDevice: (deviceId: string) => (unpairedDevices.includes(deviceId) ? 1 : 0),
        }),
        getPairingManager: () => ({
          getActiveSessions: () => [
            {
              id: "owner-session",
              device: { id: "owner-device", name: "Owner Phone" },
              establishedAt: new Date("2026-01-01T00:00:00Z").toISOString(),
              messagesExchanged: 1,
              status: "active",
            },
            {
              id: "other-session",
              device: { id: "other-device", name: "Other Phone" },
              establishedAt: new Date("2026-01-01T00:00:00Z").toISOString(),
              messagesExchanged: 2,
              status: "active",
            },
          ],
          getPairedDevices: () => [
            {
              id: "owner-device",
              name: "Owner Phone",
              platform: "ios",
              lastSeen: new Date("2026-01-01T00:00:00Z").toISOString(),
            },
            {
              id: "other-device",
              name: "Other Phone",
              platform: "ios",
              lastSeen: new Date("2026-01-01T00:00:00Z").toISOString(),
            },
          ],
          endSession: (sessionId: string) => {
            endedSessions.push(sessionId);
            return true;
          },
          unpairDevice: (deviceId: string) => {
            unpairedDevices.push(deviceId);
            return true;
          },
        }),
      }),
    } as any);
    server.setBridgeRPCHandler(bridge);
    const authToken = server.getAuthTokens().issue("owner-session", "owner-device");

    async function callViaCompanion(
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const sessions = await callViaCompanion("companion.sessions", {}, "sessions");
    expect(
      (sessions.result as Array<{ id: string }> | undefined)?.map((session) => session.id),
    ).toEqual(["owner-session"]);

    const devices = await callViaCompanion("companion.devices", {}, "devices");
    expect((devices.result as Array<{ id: string }> | undefined)?.map((device) => device.id)).toEqual(
      ["owner-device"],
    );

    const endOther = await callViaCompanion(
      "companion.session.end",
      { sessionId: "other-session" },
      "end-other",
    );
    expect(endOther.error?.message).toMatch(/unauthorized/i);
    expect(endedSessions).toEqual([]);

    const unpairOther = await callViaCompanion(
      "companion.unpair",
      { deviceId: "other-device" },
      "unpair-other",
    );
    expect(unpairOther.error?.message).toMatch(/unauthorized/i);
    expect(unpairedDevices).toEqual([]);
  });

  it("binds bridged voice streams to the authenticated companion device", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    const bridge = new KairosRPCHandler();
    bridge.setRuntime({
      getStatus: () => ({
        providers: [],
        activeProvider: null,
        hookCount: 0,
        middlewareLayers: 0,
        memoryEnabled: false,
        sessionId: "voice-test",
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
    server.setBridgeRPCHandler(bridge);

    const ownerToken = server.getAuthTokens().issue("owner-session", "owner-device");
    const otherToken = server.getAuthTokens().issue("other-session", "other-device");

    async function callViaCompanion(
      authToken: string,
      method: string,
      params: Record<string, unknown>,
      id: string,
    ): Promise<{ result?: unknown; error?: { message: string } }> {
      const sent: string[] = [];
      await (
        server as unknown as {
          handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
        }
      ).handleWebSocketMessage(
        { send: (payload: string) => sent.push(payload) },
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          id,
          params: { authToken, ...params },
        }),
      );
      return JSON.parse(sent.at(-1) ?? "{}") as {
        result?: unknown;
        error?: { message: string };
      };
    }

    const start = await callViaCompanion(
      ownerToken,
      "voice.stream.start",
      { source: "ios-duplex" },
      "voice-start",
    );
    const streamId = (start.result as { streamId?: string } | undefined)?.streamId;
    expect(streamId).toMatch(/^vstream-/);

    const appendOther = await callViaCompanion(
      otherToken,
      "voice.stream.append",
      { streamId, text: "stolen partial" },
      "voice-append-other",
    );
    expect(appendOther.error?.message).toMatch(/unauthorized/i);

    const pollOther = await callViaCompanion(
      otherToken,
      "voice.stream.poll",
      { streamId, cursor: 0 },
      "voice-poll-other",
    );
    expect(pollOther.error?.message).toMatch(/unauthorized/i);

    const appendOwner = await callViaCompanion(
      ownerToken,
      "voice.stream.append",
      { streamId, text: "owner partial", isFinal: true },
      "voice-append-owner",
    );
    expect((appendOwner.result as { ok?: boolean } | undefined)?.ok).toBe(true);

    const pollOwner = await callViaCompanion(
      ownerToken,
      "voice.stream.poll",
      { streamId, cursor: 0 },
      "voice-poll-owner",
    );
    expect((pollOwner.result as { chunks?: Array<{ text: string }> } | undefined)?.chunks).toEqual([
      expect.objectContaining({ text: "owner partial" }),
    ]);
  });

  it("mirrors iOS chat.send turns into persisted conversation sync", async () => {
    const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
    const authToken = server.getAuthTokens().issue("session-ios", "ios-device");
    const sent: string[] = [];
    const registerInboundTaintSource = vi.fn();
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
      registerInboundTaintSource,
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
    expect(registerInboundTaintSource).toHaveBeenCalledWith("hello daemon");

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
    expect(values.get("nonce")).toBeTruthy();
    expect(values.get("expiresAt")).toBeTruthy();

    const result = server
      .getPairingManager()
      .completeLocalPairing(
        values.get("requestId")!,
        values.get("pin")!,
        values.get("nonce")!,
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

  it("gates legacy companion screen input before direct platform dispatch", async () => {
    const server = new CompanionServer();
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "blocked-test",
    }));
    server.setRuntime({
      authorizeTaintAction,
      getWorkingDir: () => process.cwd(),
    } as any);

    const result = await server.getRPCHandler().handle({
      method: "screen.input",
      params: { action: "unknown-action", x: 1, y: 2 },
      id: "screen-input-taint",
    });

    expect(result.result).toEqual({ success: false, error: "denied by taint policy: blocked-test" });
    expect(authorizeTaintAction).toHaveBeenCalledWith({
      tool: "computer_use",
      args: { action: "unknown-action", x: 1, y: 2 },
      cwd: process.cwd(),
    });
  });

  it("binds legacy companion drag destination coordinates into taint authorization", async () => {
    const server = new CompanionServer();
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "blocked-test",
    }));
    server.setRuntime({
      authorizeTaintAction,
      getWorkingDir: () => process.cwd(),
    } as any);

    const result = await server.getRPCHandler().handle({
      method: "screen.input",
      params: { action: "drag", x: 1, y: 2, endX: 30, endY: 40 },
      id: "screen-input-drag-taint",
    });

    expect(result.result).toEqual({ success: false, error: "denied by taint policy: blocked-test" });
    expect(authorizeTaintAction).toHaveBeenCalledWith({
      tool: "computer_use",
      args: { action: "drag", x: 1, y: 2, endX: 30, endY: 40 },
      cwd: process.cwd(),
    });
  });

  it("fails legacy companion screen input closed when the taint runtime is unavailable", async () => {
    const server = new CompanionServer();

    const result = await server.getRPCHandler().handle({
      method: "screen.input",
      params: { action: "click", x: 1, y: 2 },
      id: "screen-input-no-runtime",
    });

    expect(result.result).toEqual({
      success: false,
      error: "runtime taint substrate is unavailable",
    });
  });

  it("registers legacy companion clipboard text as inbound before denial", async () => {
    const registerInboundTaintSource = vi.fn();
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "blocked-test",
    }));
    const server = new CompanionServer();
    server.setRuntime({
      registerInboundTaintSource,
      authorizeTaintAction,
      getWorkingDir: () => process.cwd(),
    } as any);

    const result = await server.getRPCHandler().handle({
      method: "clipboard.inject",
      params: { text: "remote clipboard text" },
      id: "clipboard-inbound-taint",
    });

    expect(result.result).toEqual({ accepted: false, reason: "denied by taint policy: blocked-test" });
    expect(registerInboundTaintSource).toHaveBeenCalledWith("remote clipboard text");
  });

  it("registers legacy companion keyboard text as inbound before denial", async () => {
    const registerInboundTaintSource = vi.fn();
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "blocked-test",
    }));
    const server = new CompanionServer();
    server.setRuntime({
      registerInboundTaintSource,
      authorizeTaintAction,
      getWorkingDir: () => process.cwd(),
    } as any);

    const result = await server.getRPCHandler().handle({
      method: "screen.keyboard",
      params: { text: "remote keyboard text" },
      id: "keyboard-inbound-taint",
    });

    expect(result.result).toEqual({ success: false, error: "denied by taint policy: blocked-test" });
    expect(registerInboundTaintSource).toHaveBeenCalledWith("remote keyboard text");
  });

  it("denies legacy companion photos after registering inbound bytes but before writing", async () => {
    const previousHome = process.env["WOTANN_HOME"];
    const wotannHome = mkdtempSync(join(tmpdir(), "wotann-companion-home-"));
    const payload = Buffer.from("private camera bytes");
    const content = payload.toString("utf8");
    const contentSha256 = createHash("sha256").update(payload).digest("hex");
    const registerInboundTaintSource = vi.fn();
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "blocked-test",
    }));
    process.env["WOTANN_HOME"] = wotannHome;
    const server = new CompanionServer();
    server.setRuntime({
      registerInboundTaintSource,
      authorizeTaintAction,
      getWorkingDir: () => process.cwd(),
    } as any);

    try {
      const result = await server.getRPCHandler().handle({
        method: "continuity.photo",
        params: {
          data: payload.toString("base64"),
          deviceId: "phone-owner",
          format: "jpeg",
          sizeBytes: payload.length,
        },
        id: "photo-inbound-taint",
      });

      expect(result.result).toEqual({ accepted: false, reason: "denied by taint policy: blocked-test" });
      expect(existsSync(join(wotannHome, "captures"))).toBe(false);
      expect(registerInboundTaintSource).toHaveBeenCalledWith(content);
      expect(authorizeTaintAction).toHaveBeenCalledWith({
        tool: "file.receive",
        args: {
          source: "continuity.photo",
          deviceId: "phone-owner",
          format: "jpeg",
          sizeBytes: payload.length,
          destination: expect.stringMatching(/captures\/continuity-.*\.jpg$/),
          content,
          contentSha256,
        },
        cwd: process.cwd(),
      });
    } finally {
      if (previousHome === undefined) delete process.env["WOTANN_HOME"];
      else process.env["WOTANN_HOME"] = previousHome;
      rmSync(wotannHome, { recursive: true, force: true });
    }
  });

  it("denies legacy companion file uploads after registering inbound bytes but before writing", async () => {
    const filename = `taint-denied-${Date.now()}.txt`;
    const targetPath = join(tmpdir(), "wotann-shared", filename);
    const payload = Buffer.from("private uploaded bytes");
    const content = payload.toString("utf8");
    const contentSha256 = createHash("sha256").update(payload).digest("hex");
    const registerInboundTaintSource = vi.fn();
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "blocked-test",
    }));
    rmSync(targetPath, { force: true });
    const server = new CompanionServer();
    server.setRuntime({
      registerInboundTaintSource,
      authorizeTaintAction,
      getWorkingDir: () => process.cwd(),
    } as any);

    const result = await server.getRPCHandler().handle({
      method: "file",
      params: {
        filename,
        dataBase64: payload.toString("base64"),
        mimeType: "text/plain",
      },
      id: "file-upload-inbound-taint",
    });

    expect(result.result).toEqual({ accepted: false, reason: "denied by taint policy: blocked-test" });
    expect(existsSync(targetPath)).toBe(false);
    expect(registerInboundTaintSource).toHaveBeenCalledWith(content);
    expect(authorizeTaintAction).toHaveBeenCalledWith({
      tool: "file.receive",
      args: { filename, mimeType: "text/plain", content, contentSha256 },
      cwd: process.cwd(),
    });
  });

  it("denies legacy companion file.get before returning protected workspace bytes", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "wotann-companion-workspace-"));
    const secretPath = join(workspaceDir, ".env");
    const secret = "OPENAI_API_KEY=sk-legacy-companion-secret-1234567890";
    const contentSha256 = createHash("sha256").update(secret).digest("hex");
    writeFileSync(secretPath, secret, "utf8");
    const registerTaintSource = vi.fn();
    const authorizeTaintAction = vi.fn(async () => ({
      ok: false as const,
      reason: "private external blocked",
    }));
    const server = new CompanionServer();
    server.setRuntime({
      registerTaintSource,
      authorizeTaintAction,
      getWorkingDir: () => workspaceDir,
    } as any);

    try {
      const result = await server.getRPCHandler().handle({
        method: "file.get",
        params: { path: secretPath },
        id: "file-get-secret",
      });

      expect(result.result).toEqual({ error: "denied by taint policy: private external blocked" });
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(registerTaintSource).toHaveBeenCalledWith({
        kind: "workspace-file",
        content: secret,
        integrity: "untrusted",
        metadata: { filePath: secretPath },
      });
      expect(authorizeTaintAction).toHaveBeenCalledWith({
        tool: "file.send",
        args: { filePath: secretPath, content: secret, contentSha256 },
        cwd: workspaceDir,
      });
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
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
      nonce?: string;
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
    expect(result.nonce).toBeTruthy();
    expect(result.host).not.toBe("0.0.0.0");
    expect(result.port).toBe(3888);
    expect(result.qrData).toContain(`id=${result.requestId}`);
    expect(result.remoteAccess?.status).toMatch(/^(ready|missing-endpoint)$/);
    expect(Array.isArray(result.remoteAccess?.endpoints)).toBe(true);
    expect(result.remoteAccess?.setupOptions?.map((option) => option.id)).toContain("tailscale");

    const pairing = server
      .getPairingManager()
      .completePairing(result.requestId!, result.pin!, "iPhone", "device-offer", undefined, result.nonce);

    expect(pairing.success).toBe(true);
    expect(pairing.sessionId).toBeTruthy();
  });

  it("accepts pair_local PIN-auth shape over WebSocket and rejects the removed clientPublicKey-only shape", async () => {
    const server = new CompanionServer({ host: "0.0.0.0", port: 3888 });
    const sent: string[] = [];
    const ws = { send: (payload: string) => sent.push(payload) };
    const offer = (await server.getRPCHandler().handle({
      method: "pair.offer",
      params: {},
      id: "offer-android",
    })).result as { requestId: string; pin: string; nonce: string };

    await (
      server as unknown as {
        handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
      }
    ).handleWebSocketMessage(
      ws,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "pair.local",
        id: "pair-android-ok",
        params: {
          requestId: offer.requestId,
          pin: offer.pin,
          nonce: offer.nonce,
          deviceName: "Pixel",
          deviceId: "android-device-1",
        },
      }),
    );

    const ok = JSON.parse(sent.pop() ?? "{}") as {
      result?: { success?: boolean; sessionId?: string; authToken?: string };
      error?: unknown;
    };
    expect(ok.error).toBeUndefined();
    expect(ok.result).toMatchObject({ success: true });
    expect(ok.result?.sessionId).toBeTruthy();
    expect(ok.result?.authToken).toBeTruthy();

    await (
      server as unknown as {
        handleWebSocketMessage(ws: { send(payload: string): void }, raw: string): Promise<void>;
      }
    ).handleWebSocketMessage(
      ws,
      JSON.stringify({
        jsonrpc: "2.0",
        method: "pair.local",
        id: "pair-android-old-shape",
        params: {
          clientPublicKey: "legacy-shape",
          deviceName: "Pixel",
          deviceId: "android-device-2",
        },
      }),
    );

    const rejected = JSON.parse(sent.pop() ?? "{}") as {
      result?: { success?: boolean; error?: string };
      error?: { code?: number; message?: string };
    };
    expect(rejected.result).toMatchObject({
      success: false,
      error: "pair.local requires requestId, pin, nonce, deviceName, and deviceId",
    });
    expect(rejected.error).toMatchObject({ code: -32602, message: "invalid_params" });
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
      expect(result.remoteAccess?.message).toContain("No Tailscale or Cloudflare Tunnel endpoint");
      expect(result.remoteAccess?.setupOptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "tailscale",
            recommended: true,
            url: "https://tailscale.com/download",
          }),
          expect.objectContaining({
            id: "cloudflare-tunnel",
            command: expect.stringContaining("cloudflareTunnelUrl"),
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

  it("uses Cloudflare Tunnel config as the explicit off-WiFi fallback", async () => {
    const previous = process.env.WOTANN_COMPANION_REMOTE_URL;
    const previousDisableTailscale = process.env.WOTANN_DISABLE_TAILSCALE_DETECTION;
    const previousHome = process.env.WOTANN_HOME;
    const home = mkdtempSync(join(tmpdir(), "wotann-cloudflare-access-"));

    delete process.env.WOTANN_COMPANION_REMOTE_URL;
    process.env.WOTANN_DISABLE_TAILSCALE_DETECTION = "1";
    process.env.WOTANN_HOME = home;
    writeFileSync(
      join(home, "remote-access.json"),
      JSON.stringify({ cloudflareTunnelUrl: "https://desktop.trycloudflare.com/wotann" }),
    );

    try {
      const server = new CompanionServer({ host: "127.0.0.1", port: 3888 });
      const response = await server.getRPCHandler().handle({
        method: "pair.offer",
        params: {},
        id: "offer-cloudflare-remote",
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
          kind: "cloudflare-tunnel",
          label: "Cloudflare Tunnel",
          host: "desktop.trycloudflare.com",
          port: 443,
          scheme: "wss",
          path: "/wotann",
          url: "https://desktop.trycloudflare.com/wotann",
        },
      ]);
      expect(result.remoteAccess).toMatchObject({
        status: "ready",
        mode: "cloudflare-tunnel",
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
