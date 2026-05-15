import { describe, it, expect, vi } from "vitest";
import { createSign, generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import { TeamsAdapter } from "../../src/channels/teams.js";

// JsonWebKey lives in lib.dom.d.ts which isn't included for node-only
// test contexts; using a structural `Record<string, unknown>` keeps
// the test file self-contained.
type Jwk = Record<string, unknown>;

// ── JWT signing helpers (real crypto, no mocks) ──────────────────────
//
// Build a real Bot Framework-style RS256 JWT against a generated key
// pair. We export the public side as a JWK so the test can feed the
// adapter's JWKS cache the exact key the token was signed with.

interface JwtComponents {
  readonly headerB64: string;
  readonly payloadB64: string;
  readonly signatureB64Url: string;
  readonly authHeader: string;
}

function b64url(buf: Buffer | string): string {
  const b = typeof buf === "string" ? Buffer.from(buf) : buf;
  return b.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function signJwt(
  privateKeyPem: string,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): JwtComponents {
  const headerB64 = b64url(JSON.stringify(header));
  const payloadB64 = b64url(JSON.stringify(payload));
  const signer = createSign("RSA-SHA256");
  signer.update(`${headerB64}.${payloadB64}`);
  const signatureB64Url = signer.sign(privateKeyPem).toString("base64url");
  return {
    headerB64,
    payloadB64,
    signatureB64Url,
    authHeader: `Bearer ${headerB64}.${payloadB64}.${signatureB64Url}`,
  };
}

interface BotFrameworkFixture {
  readonly publicJwk: Jwk & { kid: string };
  readonly privateKeyPem: string;
  readonly kid: string;
}

function makeFixture(kid = "test-kid-1"): BotFrameworkFixture {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  // Node's KeyObject.export({ format: "jwk" }) is the canonical
  // JWK exporter for asymmetric keys (added in Node 16).
  const jwk = publicKey.export({ format: "jwk" }) as Jwk;
  return {
    publicJwk: { ...jwk, kid },
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    kid,
  };
}

function makeFakeFetch(jwks: { keys: ReadonlyArray<unknown> }, opts?: { failOpenid?: boolean; failJwks?: boolean }): typeof fetch {
  return (async (url: string | URL): Promise<Response> => {
    const u = url.toString();
    if (u.includes("openidconfiguration")) {
      if (opts?.failOpenid) return new Response(null, { status: 500 });
      return new Response(JSON.stringify({ jwks_uri: "https://login.botframework.com/v1/.well-known/keys" }), { status: 200 });
    }
    if (u.includes("/keys")) {
      if (opts?.failJwks) return new Response(null, { status: 500 });
      return new Response(JSON.stringify(jwks), { status: 200 });
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

function freshPayload(audience: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "https://api.botframework.com",
    aud: audience,
    nbf: now - 60,
    exp: now + 3600,
    ...overrides,
  };
}

describe("Microsoft Teams Channel Adapter", () => {
  it("creates adapter with correct type and name", () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    expect(adapter.type).toBe("teams");
    expect(adapter.name).toBe("Microsoft Teams");
  });

  it("reports disconnected initially", () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    expect(adapter.isConnected()).toBe(false);
  });

  it("throws on start without credentials", async () => {
    const adapter = new TeamsAdapter("", "");
    await expect(adapter.start()).rejects.toThrow("TEAMS_APP_ID");
  });

  it("throws on start with appId but no password", async () => {
    const adapter = new TeamsAdapter("app-id", "");
    await expect(adapter.start()).rejects.toThrow("TEAMS_APP_ID");
  });

  it("fails to send when disconnected", async () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    const sent = await adapter.send({
      channelType: "teams",
      channelId: "https://service.url|conversation-id",
      content: "Hello Teams!",
    });
    expect(sent).toBe(false);
  });

  it("registers message handler", () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    const handler = vi.fn();
    adapter.onMessage(handler);
    expect(adapter.isConnected()).toBe(false);
  });

  it("stops gracefully and clears token", async () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    await adapter.stop();
    expect(adapter.isConnected()).toBe(false);
  });

  it("processes incoming Bot Framework activity", async () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    const received: unknown[] = [];

    adapter.onMessage(async (msg) => {
      received.push(msg);
    });

    await adapter.handleActivity({
      type: "message",
      id: "activity-1",
      timestamp: new Date().toISOString(),
      channelId: "msteams",
      from: { id: "user-1", name: "Test User" },
      conversation: { id: "conv-1" },
      text: "Hello from Teams",
      serviceUrl: "https://smba.trafficmanager.net/teams",
    });

    expect(received).toHaveLength(1);
    const msg = received[0] as {
      channelType: string;
      senderId: string;
      senderName: string;
      content: string;
      channelId: string;
    };
    expect(msg.channelType).toBe("teams");
    expect(msg.senderId).toBe("user-1");
    expect(msg.senderName).toBe("Test User");
    expect(msg.content).toBe("Hello from Teams");
    expect(msg.channelId).toBe("https://smba.trafficmanager.net/teams|conv-1");
  });

  it("ignores non-message activities", async () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    const received: unknown[] = [];

    adapter.onMessage(async (msg) => {
      received.push(msg);
    });

    await adapter.handleActivity({
      type: "typing",
      id: "activity-2",
      timestamp: new Date().toISOString(),
      channelId: "msteams",
      from: { id: "user-1", name: "Test User" },
      conversation: { id: "conv-1" },
      serviceUrl: "https://smba.trafficmanager.net/teams",
    });

    expect(received).toHaveLength(0);
  });

  it("ignores activities without text", async () => {
    const adapter = new TeamsAdapter("app-id", "app-password");
    const received: unknown[] = [];

    adapter.onMessage(async (msg) => {
      received.push(msg);
    });

    await adapter.handleActivity({
      type: "message",
      id: "activity-3",
      timestamp: new Date().toISOString(),
      channelId: "msteams",
      from: { id: "user-1", name: "Test User" },
      conversation: { id: "conv-1" },
      serviceUrl: "https://smba.trafficmanager.net/teams",
    });

    expect(received).toHaveLength(0);
  });

  it("handles activity when no handler registered", async () => {
    const adapter = new TeamsAdapter("app-id", "app-password");

    // Should not throw
    await adapter.handleActivity({
      type: "message",
      id: "activity-4",
      timestamp: new Date().toISOString(),
      channelId: "msteams",
      from: { id: "user-1", name: "Test User" },
      conversation: { id: "conv-1" },
      text: "Hello",
      serviceUrl: "https://smba.trafficmanager.net/teams",
    });
  });

  // ── JWKS-backed RS256 verification ──────────────────────────────────

  describe("verifySignature — RS256 + JWKS", () => {
    const appId = "11111111-2222-3333-4444-555555555555";

    it("accepts a token signed by a key in the JWKS cache", async () => {
      const fixture = makeFixture();
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixture.publicJwk] }));
      const jwt = signJwt(fixture.privateKeyPem, { alg: "RS256", typ: "JWT", kid: fixture.kid }, freshPayload(appId));
      expect(adapter.verifySignature(jwt.authHeader)).toBe(true);
    });

    it("rejects a token signed by a DIFFERENT key (signature mismatch)", async () => {
      const fixtureA = makeFixture("kid-a");
      const fixtureB = makeFixture("kid-a"); // same kid, different key — adversary tries replay
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixtureA.publicJwk] }));
      const jwt = signJwt(fixtureB.privateKeyPem, { alg: "RS256", typ: "JWT", kid: fixtureA.kid }, freshPayload(appId));
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("rejects when the kid is not in the cache (key rotation / unknown key)", async () => {
      const fixture = makeFixture("real-kid");
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixture.publicJwk] }));
      const jwt = signJwt(fixture.privateKeyPem, { alg: "RS256", typ: "JWT", kid: "rotated-kid" }, freshPayload(appId));
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("rejects a token with NO kid (RS256 with JWKS requires kid)", async () => {
      const fixture = makeFixture();
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixture.publicJwk] }));
      const jwt = signJwt(fixture.privateKeyPem, { alg: "RS256", typ: "JWT" }, freshPayload(appId));
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("rejects an expired token even with a valid signature", async () => {
      const fixture = makeFixture();
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixture.publicJwk] }));
      const expired = freshPayload(appId, { exp: Math.floor(Date.now() / 1000) - 60 });
      const jwt = signJwt(fixture.privateKeyPem, { alg: "RS256", typ: "JWT", kid: fixture.kid }, expired);
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("rejects a token with wrong audience (cross-tenant attack)", async () => {
      const fixture = makeFixture();
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixture.publicJwk] }));
      const jwt = signJwt(
        fixture.privateKeyPem,
        { alg: "RS256", typ: "JWT", kid: fixture.kid },
        freshPayload("wrong-audience"),
      );
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("rejects a token with wrong issuer", async () => {
      const fixture = makeFixture();
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixture.publicJwk] }));
      const wrongIss = freshPayload(appId, { iss: "https://attacker.example.com" });
      const jwt = signJwt(fixture.privateKeyPem, { alg: "RS256", typ: "JWT", kid: fixture.kid }, wrongIss);
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("rejects when alg is not RS256 (none-attack defence)", async () => {
      const fixture = makeFixture();
      const adapter = new TeamsAdapter(appId, "pwd");
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [fixture.publicJwk] }));
      const jwt = signJwt(fixture.privateKeyPem, { alg: "none", typ: "JWT", kid: fixture.kid }, freshPayload(appId));
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("rejects a malformed Authorization header", () => {
      const adapter = new TeamsAdapter(appId, "pwd");
      expect(adapter.verifySignature("")).toBe(false);
      expect(adapter.verifySignature("Basic foo")).toBe(false);
      expect(adapter.verifySignature("Bearer not.a.jwt.shape")).toBe(false);
      expect(adapter.verifySignature("Bearer onlyone")).toBe(false);
    });

    it("rejects when JWKS endpoint is unreachable (fail-closed)", async () => {
      const adapter = new TeamsAdapter(appId, "pwd");
      const fixture = makeFixture();
      // openid config fetch returns 500 → cache stays empty.
      await adapter.fetchJwksIfStale(makeFakeFetch({ keys: [] }, { failOpenid: true }));
      const jwt = signJwt(fixture.privateKeyPem, { alg: "RS256", typ: "JWT", kid: fixture.kid }, freshPayload(appId));
      expect(adapter.verifySignature(jwt.authHeader)).toBe(false);
    });

    it("coalesces concurrent fetchJwksIfStale calls", async () => {
      const fixture = makeFixture();
      const adapter = new TeamsAdapter(appId, "pwd");
      const calls = vi.fn();
      const fakeFetch = ((async (url: string | URL): Promise<Response> => {
        calls(url.toString());
        if (url.toString().includes("openidconfiguration")) {
          return new Response(JSON.stringify({ jwks_uri: "https://login.botframework.com/v1/.well-known/keys" }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ keys: [fixture.publicJwk] }), { status: 200 });
      }) as unknown) as typeof fetch;
      // Fire three concurrent refreshes — coalescer must dedupe to a single network pair.
      await Promise.all([
        adapter.fetchJwksIfStale(fakeFetch),
        adapter.fetchJwksIfStale(fakeFetch),
        adapter.fetchJwksIfStale(fakeFetch),
      ]);
      // 1 openid + 1 jwks fetch — not 3 of each.
      expect(calls).toHaveBeenCalledTimes(2);
    });
  });
});
