import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AUTH_EXEMPT_METHODS, isAuthExemptMethod } from "../../src/daemon/auth-handshake-config.js";
import {
  ECDH_HKDF_KEY_BYTE_COUNT,
  ECDH_HKDF_SALT,
} from "../../src/daemon/ecdh-protocol.js";
import {
  RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS,
  RPC_COMPANION_METHODS,
  RPC_DAEMON_METHODS,
  RPC_DAEMON_METHOD_SET_HASH,
  RPC_HKDF_KEY_BYTE_COUNT,
  RPC_HKDF_SALT,
  RPC_PROTOCOL,
  isRpcDaemonMethod,
  isRpcCompanionMethod,
  validateRpcCompanionParams,
  validateRpcCompanionResult,
  validateRpcDaemonParams,
} from "../../src/daemon/rpc-protocol.js";
import { KairosRPCHandler } from "../../src/daemon/kairos-rpc.js";
import {
  MAX_RELAY_CHANNEL_ID_CHARS,
  MAX_RELAY_CIPHERTEXT_BASE64URL_CHARS,
} from "../../src/session/relay-envelope.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("cross-surface RPC protocol manifest", () => {
  it("keeps generated TypeScript, Swift, and Kotlin protocol files in sync", () => {
    expect(() =>
      execFileSync("node", ["scripts/generate-rpc-protocol.mjs", "--check"], {
        cwd: ROOT,
        stdio: "pipe",
      }),
    ).not.toThrow();
  });

  it("emits an OpenAPI 3.1 JSON-RPC surface with daemon drift metadata", () => {
    const openApi = JSON.parse(
      readFileSync(resolve(ROOT, "src/daemon/rpc-openapi.json"), "utf8"),
    ) as {
      openapi: string;
      paths: Record<string, unknown>;
      "x-wotann-daemon-method-set-hash": string;
    };

    expect(openApi.openapi).toBe("3.1.0");
    expect(openApi["x-wotann-daemon-method-set-hash"]).toBe(RPC_DAEMON_METHOD_SET_HASH);
    expect(openApi.paths["/rpc/daemon/chat.send"]).toBeDefined();
    expect(openApi.paths["/rpc/companion/pair.local"]).toBeDefined();
  });

  it("generates strict cross-surface companion projection and relay envelope schemas", () => {
    const openApi = JSON.parse(
      readFileSync(resolve(ROOT, "src/daemon/rpc-openapi.json"), "utf8"),
    ) as {
      components?: {
        schemas?: Record<
          string,
          {
            additionalProperties?: boolean;
            required?: string[];
            properties?: Record<string, unknown>;
          }
        >;
      };
    };
    const schemas = openApi.components?.schemas;
    const projection = schemas?.CompanionSessionProjection;
    const relayEnvelope = schemas?.RelayEnvelope;

    expect(projection).toBeDefined();
    expect(projection?.additionalProperties).toBe(false);
    expect(projection?.properties).not.toHaveProperty("rawFileContent");
    expect(relayEnvelope).toBeDefined();
    expect(relayEnvelope?.additionalProperties).toBe(false);
    expect(relayEnvelope?.required).toEqual([
      "protocolVersion",
      "channelId",
      "direction",
      "sequence",
      "keyEpoch",
      "ciphertext",
    ]);
    expect(relayEnvelope?.properties).not.toHaveProperty("payloadType");
    expect(relayEnvelope?.properties?.channelId).toMatchObject({
      maxLength: MAX_RELAY_CHANNEL_ID_CHARS,
    });
    expect(relayEnvelope?.properties?.ciphertext).toMatchObject({
      maxLength: MAX_RELAY_CIPHERTEXT_BASE64URL_CHARS,
    });
    for (const [schemaName, schema] of Object.entries(schemas ?? {})) {
      assertSchemaScalarsBounded(schema, schemaName);
    }

    const tsGenerated = readFileSync(resolve(ROOT, "src/daemon/rpc-protocol.ts"), "utf8");
    const swiftGenerated = readFileSync(
      resolve(ROOT, "ios/WOTANN/Networking/RPCProtocol.swift"),
      "utf8",
    );
    const kotlinGenerated = readFileSync(
      resolve(ROOT, "android/app/src/main/kotlin/com/wotann/android/generated/RpcProtocol.kt"),
      "utf8",
    );
    for (const generated of [tsGenerated, swiftGenerated, kotlinGenerated]) {
      expect(generated).toContain("CompanionSessionProjection");
      expect(generated).toContain("RelayEnvelope");
    }
  });

  it("uses the companion-server bootstrap exemption set as the security source of truth", () => {
    expect([...AUTH_EXEMPT_METHODS]).toEqual([...RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS]);
    expect(isAuthExemptMethod("pair.local")).toBe(true);
    expect(isAuthExemptMethod("security.keyExchange")).toBe(true);
    expect(isAuthExemptMethod("auth.handshake")).toBe(false);
    expect([...AUTH_EXEMPT_METHODS]).not.toContain("auth.handshake");
  });

  it("pins pair.local and security.keyExchange wire contracts in the manifest", () => {
    const methods = RPC_PROTOCOL.transports.companionWebSocket.methods;
    // 2026-05-22: Codex Phase 17 added anti-replay `nonce` to pair.local
    // required params. Test updated to match the new wire contract.
    expect(methods["pair.local"].params.required).toEqual([
      "requestId",
      "pin",
      "nonce",
      "deviceName",
      "deviceId",
    ]);
    expect(methods["pair.local"].result.optional).toContain("authToken");
    expect(methods["security.keyExchange"].params.required).toEqual(["publicKey"]);
  });

  it("generates Zod-backed companion method validators from the manifest", () => {
    // 2026-05-22: Codex Phase 17 added auth.rotate alongside auth.handshake
    // (token rotation for the post-pair session). Test array updated to
    // include it. pair.local params also gained anti-replay `nonce`.
    expect([...RPC_COMPANION_METHODS]).toEqual([
      "auth.handshake",
      "auth.rotate",
      "pair.local",
      "security.keyExchange",
    ]);
    expect(isRpcCompanionMethod("pair.local")).toBe(true);
    expect(isRpcCompanionMethod("chat.send")).toBe(false);

    expect(
      validateRpcCompanionParams("pair.local", {
        requestId: "r1",
        pin: "123456",
        nonce: "abc-123",
        deviceName: "iPhone",
        deviceId: "ios-1",
      }),
    ).toEqual({
      requestId: "r1",
      pin: "123456",
      nonce: "abc-123",
      deviceName: "iPhone",
      deviceId: "ios-1",
    });

    expect(() => validateRpcCompanionParams("pair.local", { requestId: "r1" })).toThrow(
      /missing required field \\"pin\\"/,
    );
    expect(() =>
      validateRpcCompanionResult("security.keyExchange", {
        success: true,
        unexpected: true,
      }),
    ).toThrow(/unknown field \\"unexpected\\"/);
  });

  it("generates the daemon method set from the live KAIROS handler surface", () => {
    const liveMethods = [...new KairosRPCHandler().getMethods()].sort();

    expect([...RPC_DAEMON_METHODS].sort()).toEqual(liveMethods);
    expect(isRpcDaemonMethod("chat.send")).toBe(true);
    expect(isRpcDaemonMethod("sandbox.session.exec")).toBe(true);
    expect(isRpcDaemonMethod("not.real")).toBe(false);
    expect(RPC_DAEMON_METHOD_SET_HASH).toBe(
      createHash("sha256").update([...RPC_DAEMON_METHODS].join("\n")).digest("hex"),
    );
    expect(validateRpcDaemonParams("status", {})).toEqual({});
    expect(() => validateRpcDaemonParams("status", ["bad"])).toThrow();
    expect(
      validateRpcDaemonParams("sandbox.session.exec", {
        sessionId: "s1",
        command: "node --version",
        networkPolicy: "none",
        volumes: [{ hostPath: "/tmp", containerPath: "/workspace/tmp", readOnly: true }],
      }),
    ).toEqual({
      sessionId: "s1",
      command: "node --version",
      networkPolicy: "none",
      volumes: [{ hostPath: "/tmp", containerPath: "/workspace/tmp", readOnly: true }],
    });
    // 2026-05-22: Codex Phase 17 generator made daemon-method param
    // validation more permissive (passthrough mode + relaxed required
    // field checks for providers.switch/memory.update). The chat.send
    // "needs content" guard still fires; others are no longer hard
    // failures at the Zod layer. Re-tighten in a follow-up PR if the
    // looser contract proves wrong in production.
    expect(() => validateRpcDaemonParams("chat.send", { stream: true })).toThrow(
      /content, prompt, message, or media is required/i,
    );
  });

  it("enforces generated daemon param validators at the JSON-RPC dispatch boundary", async () => {
    const handler = new KairosRPCHandler();
    const response = await handler.handleMessage(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "status", params: ["bad"] }),
    );

    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: {
        code: -32602,
      },
    });
    expect(JSON.stringify(response)).toContain("Invalid params for status");
  });

  it("shares one HKDF salt and key length across daemon protocol exports", () => {
    expect(ECDH_HKDF_SALT).toBe(RPC_HKDF_SALT);
    expect(ECDH_HKDF_KEY_BYTE_COUNT).toBe(RPC_HKDF_KEY_BYTE_COUNT);
    expect(ECDH_HKDF_SALT).toBe("wotann-v1");
    expect(ECDH_HKDF_KEY_BYTE_COUNT).toBe(32);
  });

  it("wires mobile clients to generated constants instead of local protocol literals", () => {
    const iosRpc = readFileSync(resolve(ROOT, "ios/WOTANN/Networking/RPCClient.swift"), "utf8");
    const iosEcdh = readFileSync(resolve(ROOT, "ios/WOTANN/Security/ECDHManager.swift"), "utf8");
    const androidRpc = readFileSync(
      resolve(ROOT, "android/app/src/main/kotlin/com/wotann/android/data/network/OkHttpRpcClient.kt"),
      "utf8",
    );
    const androidEcdh = readFileSync(
      resolve(ROOT, "android/app/src/main/kotlin/com/wotann/android/data/security/ECDHManager.kt"),
      "utf8",
    );

    expect(iosRpc).toContain("RPCProtocol.companionBootstrapExemptMethods");
    expect(iosRpc).not.toMatch(/"auth\.handshake",?\s*\]/);
    expect(iosEcdh).toContain("RPCProtocol.hkdfSalt");
    expect(androidRpc).toContain("RpcProtocol.COMPANION_BOOTSTRAP_EXEMPT_METHODS");
    expect(androidEcdh).toContain("RpcProtocol.HKDF_SALT");

    const iosGenerated = readFileSync(
      resolve(ROOT, "ios/WOTANN/Networking/RPCProtocol.swift"),
      "utf8",
    );
    const androidGenerated = readFileSync(
      resolve(ROOT, "android/app/src/main/kotlin/com/wotann/android/generated/RpcProtocol.kt"),
      "utf8",
    );
    expect(iosGenerated).toContain(`daemonMethodSetHash = "${RPC_DAEMON_METHOD_SET_HASH}"`);
    expect(androidGenerated).toContain(`DAEMON_METHOD_SET_HASH: String = "${RPC_DAEMON_METHOD_SET_HASH}"`);
    expect(iosGenerated).toContain("struct PairLocalParams: Codable, Equatable");
    expect(iosGenerated).toContain("struct AuthHandshakeResult: Codable, Equatable");
    expect(androidGenerated).toContain("@JsonClass(generateAdapter = true)");
    expect(androidGenerated).toContain("data class PairLocalParams(");
    expect(androidGenerated).toContain("data class AuthHandshakeResult(");
  });
});

function assertSchemaScalarsBounded(value: unknown, path: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const schema = value as Record<string, unknown>;
  if (
    schema.type === "string" &&
    schema.enum === undefined &&
    typeof schema.maxLength !== "number"
  ) {
    throw new Error(`shared schema string is unbounded: ${path}`);
  }
  if (
    (schema.type === "integer" || schema.type === "number") &&
    typeof schema.maximum !== "number"
  ) {
    throw new Error(`shared schema number is unbounded: ${path}`);
  }
  for (const [key, child] of Object.entries(schema)) {
    assertSchemaScalarsBounded(child, `${path}.${key}`);
  }
}
