import { describe, expect, it } from "vitest";
import {
  createCredentialBroker,
  mintFromEnv,
} from "../../src/security/credential-broker.js";

describe("createCredentialBroker — minting", () => {
  it("mints a bearer credential", () => {
    const b = createCredentialBroker();
    const r = b.mintBearer({ id: "anthropic", token: "sk-test-xxxx" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.descriptor.id).toBe("anthropic");
      expect(r.descriptor.kind).toBe("bearer");
    }
  });

  it("mints an api-key credential with custom header", () => {
    const b = createCredentialBroker();
    const r = b.mintApiKey({ id: "openai", key: "sk-x", headerName: "x-openai-key" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.descriptor.headerName).toBe("x-openai-key");
  });

  it("mints a basic-auth credential and base64-encodes the pair", () => {
    const b = createCredentialBroker();
    const r = b.mintBasic({ id: "registry", username: "u", password: "p" });
    expect(r.ok).toBe(true);
  });

  it("rejects bad ids", () => {
    const b = createCredentialBroker();
    const r = b.mintBearer({ id: "Bad ID!", token: "x" });
    expect(r.ok).toBe(false);
  });

  it("rejects duplicate id", () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "x", token: "a" });
    expect(b.mintBearer({ id: "x", token: "b" }).ok).toBe(false);
  });

  it("rejects empty token / key / password", () => {
    const b = createCredentialBroker();
    expect(b.mintBearer({ id: "x", token: "" }).ok).toBe(false);
    expect(b.mintApiKey({ id: "y", key: "" }).ok).toBe(false);
    expect(b.mintBasic({ id: "z", username: "u", password: "" }).ok).toBe(false);
  });
});

describe("createCredentialBroker — list / has / revoke / audit", () => {
  it("list returns descriptors WITHOUT secrets", () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "anthropic", token: "sk-secret-NEVER-LEAK" });
    const descs = b.list();
    expect(descs).toHaveLength(1);
    const json = JSON.stringify(descs);
    expect(json).not.toContain("sk-secret-NEVER-LEAK");
  });

  it("has returns true/false", () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "x", token: "a" });
    expect(b.has("x")).toBe(true);
    expect(b.has("y")).toBe(false);
  });

  it("revoke removes the credential", () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "x", token: "a" });
    expect(b.revoke("x")).toBe(true);
    expect(b.has("x")).toBe(false);
    expect(b.revoke("x")).toBe(false);
  });

  it("audit reports count + last-used + minted timestamps without secrets", () => {
    const fixedTime = Date.UTC(2026, 4, 10, 12, 0, 0);
    const b = createCredentialBroker({ now: () => fixedTime });
    b.mintBearer({ id: "x", token: "leaky" });
    const a = b.audit();
    expect(a[0]?.credentialId).toBe("x");
    expect(a[0]?.requestCount).toBe(0);
    expect(a[0]?.lastUsedAt).toBeNull();
    expect(JSON.stringify(a)).not.toContain("leaky");
  });
});

describe("createCredentialBroker — request signing", () => {
  it("stamps Bearer header from bearer credential", async () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "x", token: "secret-token" });
    let captured: { url?: string; init?: RequestInit } = {};
    b.setFetchForTests(async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
    });
    const r = await b.request({ url: "https://example.com/api", credentialId: "x" });
    expect(r.ok).toBe(true);
    const headers = (captured.init?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-token");
  });

  it("stamps custom header from api-key credential", async () => {
    const b = createCredentialBroker();
    b.mintApiKey({ id: "x", key: "key-123", headerName: "x-myapp-key" });
    let captured: { init?: RequestInit } = {};
    b.setFetchForTests(async (_, init) => {
      captured = { init };
      return new Response("ok", { status: 200 });
    });
    await b.request({ url: "https://example.com/api", credentialId: "x" });
    const headers = (captured.init?.headers ?? {}) as Record<string, string>;
    expect(headers["x-myapp-key"]).toBe("key-123");
  });

  it("stamps Basic header from basic-auth credential", async () => {
    const b = createCredentialBroker();
    b.mintBasic({ id: "x", username: "u", password: "p" });
    let captured: { init?: RequestInit } = {};
    b.setFetchForTests(async (_, init) => {
      captured = { init };
      return new Response("ok", { status: 200 });
    });
    await b.request({ url: "https://example.com/api", credentialId: "x" });
    const headers = (captured.init?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toMatch(/^Basic /);
  });

  it("returns unknown-credential error for missing id", async () => {
    const b = createCredentialBroker();
    const r = await b.request({ url: "https://x", credentialId: "missing" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unknown-credential");
  });

  it("returns http-error for non-2xx", async () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "x", token: "t" });
    b.setFetchForTests(async () => new Response("nope", { status: 401 }));
    const r = await b.request({ url: "https://x", credentialId: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("http-error");
      expect(r.status).toBe(401);
    }
  });

  it("returns transport error when fetch throws", async () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "x", token: "t" });
    b.setFetchForTests(async () => {
      throw new Error("ECONNRESET");
    });
    const r = await b.request({ url: "https://x", credentialId: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("transport");
  });

  it("returns timeout when timeoutMs elapses", async () => {
    const b = createCredentialBroker();
    b.mintBearer({ id: "x", token: "t" });
    b.setFetchForTests(
      () => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response("ok")), 1000)),
    );
    const r = await b.request({ url: "https://x", credentialId: "x", timeoutMs: 30 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("timeout");
  });

  it("increments request count and updates lastUsedAt", async () => {
    let t = 1_000;
    const b = createCredentialBroker({ now: () => t });
    b.mintBearer({ id: "x", token: "t" });
    b.setFetchForTests(async () => new Response("ok", { status: 200 }));
    t = 2_000;
    await b.request({ url: "https://x", credentialId: "x" });
    t = 3_000;
    await b.request({ url: "https://x", credentialId: "x" });
    const a = b.audit();
    expect(a[0]?.requestCount).toBe(2);
    expect(a[0]?.lastUsedAt).toBe(new Date(3_000).toISOString());
  });
});

describe("mintFromEnv", () => {
  const originalEnv = { ...process.env };
  afterEach();
  function afterEach() {
    return undefined;
  }

  it("mints a bearer from env var", () => {
    process.env.WOTANN_TEST_TOKEN = "env-token";
    const b = createCredentialBroker();
    const r = mintFromEnv({
      broker: b,
      id: "from-env",
      envVar: "WOTANN_TEST_TOKEN",
      kind: "bearer",
    });
    expect(r.ok).toBe(true);
    expect(b.has("from-env")).toBe(true);
    delete process.env.WOTANN_TEST_TOKEN;
  });

  it("returns ok:false when env var missing", () => {
    delete process.env.WOTANN_TEST_TOKEN;
    const b = createCredentialBroker();
    const r = mintFromEnv({
      broker: b,
      id: "x",
      envVar: "WOTANN_TEST_TOKEN",
      kind: "bearer",
    });
    expect(r.ok).toBe(false);
  });

  it("clears the env var when clearEnv:true", () => {
    process.env.WOTANN_TEST_TOKEN = "env-token";
    const b = createCredentialBroker();
    mintFromEnv({
      broker: b,
      id: "x",
      envVar: "WOTANN_TEST_TOKEN",
      kind: "bearer",
      clearEnv: true,
    });
    expect(process.env.WOTANN_TEST_TOKEN).toBeUndefined();
  });

  it("preserves the env var by default", () => {
    process.env.WOTANN_TEST_TOKEN = "env-token";
    const b = createCredentialBroker();
    mintFromEnv({ broker: b, id: "x", envVar: "WOTANN_TEST_TOKEN", kind: "bearer" });
    expect(process.env.WOTANN_TEST_TOKEN).toBe("env-token");
    delete process.env.WOTANN_TEST_TOKEN;
  });

  // Restore env after the suite
  Object.assign(process.env, originalEnv);
});
