import { createECDH } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { WotannRuntime } from "../../src/core/runtime.js";
import { KairosRPCHandler, validateBase64Image } from "../../src/daemon/kairos-rpc.js";

function makeRPCRequest(
  method: string,
  params?: Record<string, unknown>,
  id: string | number = 1,
): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id });
}

describe("KairosRPCHandler security.keyExchange", () => {
  it("returns the canonical publicKey field expected by iOS", async () => {
    const client = createECDH("prime256v1");
    client.generateKeys();
    const handler = new KairosRPCHandler();
    handler.setRuntime({ getStatus: vi.fn() } as unknown as WotannRuntime);

    const response = await handler.handleMessage(
      makeRPCRequest("security.keyExchange", {
        publicKey: client.getPublicKey().toString("base64"),
        sessionId: "ios-test-session",
      }),
    );

    const rpc = response as { error?: unknown; result?: unknown };
    expect(response).toMatchObject({ jsonrpc: "2.0", id: 1 });
    expect(rpc.error).toBeUndefined();

    const result = rpc.result as {
      publicKey: string;
      serverPublicKey: string;
      sessionId: string;
      algorithm: string;
    };
    expect(result.publicKey).toBeTruthy();
    expect(result.serverPublicKey).toBe(result.publicKey);
    expect(result.sessionId).toBe("ios-test-session");
    expect(result.algorithm).toBe("ECDH-P256-HKDF-SHA256");

    const serverPublicKey = Buffer.from(result.publicKey, "base64");
    expect(serverPublicKey[0]).toBe(0x04);
    expect(() => client.computeSecret(serverPublicKey)).not.toThrow();
  });

  it("rejects oversized public keys before ECDH processing", async () => {
    const handler = new KairosRPCHandler();
    handler.setRuntime({ getStatus: vi.fn() } as unknown as WotannRuntime);

    const response = await handler.handleMessage(
      makeRPCRequest("security.keyExchange", {
        publicKey: Buffer.alloc(66).toString("base64"),
        sessionId: "oversized-key",
      }),
    );

    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        error: "ECDH public key exceeds 65 byte limit",
      },
    });
  });
});

describe("validateBase64Image", () => {
  it("rejects oversized encoded images before allocating decoded bytes", () => {
    const oversized = "A".repeat(Math.ceil((20 * 1024 * 1024) / 3) * 4 + 1);

    expect(validateBase64Image(oversized)).toEqual({
      ok: false,
      error: "Image payload failed to decode as base64",
    });
  });
});
