#!/usr/bin/env node
/* global console, process */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");
const manifestPath = resolve(root, "src/daemon/rpc-protocol.json");
const tsPath = resolve(root, "src/daemon/rpc-protocol.ts");
const openApiPath = resolve(root, "src/daemon/rpc-openapi.json");
const swiftPath = resolve(root, "ios/WOTANN/Networking/RPCProtocol.swift");
const kotlinPath = resolve(
  root,
  "android/app/src/main/kotlin/com/wotann/android/generated/RpcProtocol.kt",
);

const protocol = JSON.parse(readFileSync(manifestPath, "utf8"));

function assertArray(name, value) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${name} must be an array of strings`);
  }
  return value;
}

function assertString(name, value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
}

function assertNumber(name, value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number`);
  }
  return value;
}

const version = assertNumber("protocolVersion", protocol.protocolVersion);
const companion = protocol.transports?.companionWebSocket;
if (!companion || typeof companion !== "object") {
  throw new Error("transports.companionWebSocket is required");
}
const bootstrap = assertArray(
  "transports.companionWebSocket.bootstrapExemptMethods",
  companion.bootstrapExemptMethods,
);
if (bootstrap.includes("auth.handshake")) {
  throw new Error("auth.handshake must not be a companion bootstrap-exempt method");
}
const events = assertArray("transports.companionWebSocket.events", companion.events);
const sharedSchemas = protocol.sharedSchemas;
if (!sharedSchemas || typeof sharedSchemas !== "object" || Array.isArray(sharedSchemas)) {
  throw new Error("sharedSchemas must be an object");
}
const sharedSchemaNames = Object.keys(sharedSchemas).sort((a, b) => a.localeCompare(b));
for (const schemaName of sharedSchemaNames) {
  assertString("sharedSchemas schema name", schemaName);
  const schema = sharedSchemas[schemaName];
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new Error(`sharedSchemas.${schemaName} must be an object`);
  }
}
const methodEntries = Object.entries(companion.methods ?? {}).sort(([a], [b]) => a.localeCompare(b));
for (const [method, spec] of methodEntries) {
  assertString(`transports.companionWebSocket.methods.${method}`, method);
  if (!spec || typeof spec !== "object") {
    throw new Error(`transports.companionWebSocket.methods.${method} must be an object`);
  }
  if (spec.params) {
    assertArray(`transports.companionWebSocket.methods.${method}.params.required`, spec.params.required ?? []);
    assertArray(`transports.companionWebSocket.methods.${method}.params.optional`, spec.params.optional ?? []);
  }
  if (spec.result) {
    assertArray(`transports.companionWebSocket.methods.${method}.result.required`, spec.result.required ?? []);
    assertArray(`transports.companionWebSocket.methods.${method}.result.optional`, spec.result.optional ?? []);
  }
}
const hkdf = protocol.crypto?.ecdh?.hkdf;
if (!hkdf || typeof hkdf !== "object") {
  throw new Error("crypto.ecdh.hkdf is required");
}
const hkdfSalt = assertString("crypto.ecdh.hkdf.salt", hkdf.salt);
const hkdfKeyByteCount = assertNumber("crypto.ecdh.hkdf.keyByteCount", hkdf.keyByteCount);
const daemonMethods = extractDaemonMethods();
const daemonMethodSetHash = createHash("sha256").update(daemonMethods.join("\n")).digest("hex");

function quotedList(items, indent = "  ") {
  return items.map((item) => `${indent}${JSON.stringify(item)}`).join(",\n");
}

function swiftQuotedList(items, indent = "        ") {
  return items.map((item) => `${indent}${JSON.stringify(item)}`).join(",\n");
}

function kotlinQuotedList(items, indent = "        ") {
  return items.map((item) => `${indent}${JSON.stringify(item)}`).join(",\n");
}

function fieldArray(fields) {
  return `[${fields.map((field) => JSON.stringify(field)).join(", ")}]`;
}

function objectSchemaCode(method, side, spec) {
  const required = spec?.[side]?.required ?? [];
  const optional = spec?.[side]?.optional ?? [];
  const schemaName = `${JSON.stringify(method)} ${side}`;
  return `makeRpcObjectSchema(${JSON.stringify(schemaName)}, ${fieldArray(required)}, ${fieldArray(optional)})`;
}

function typeNameForMethod(method, suffix) {
  const name = method
    .split(/[^A-Za-z0-9]+/g)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join("");
  return `${name}${suffix}`;
}

const BOOLEAN_FIELDS = new Set(["success", "ok", "enabled", "verified"]);
const INT_FIELDS = new Set(["protocolVersion", "count", "limit"]);

function generatedFields(spec, side) {
  const required = spec?.[side]?.required ?? [];
  const optional = spec?.[side]?.optional ?? [];
  return [
    ...required.map((name) => ({ name, required: true })),
    ...optional.map((name) => ({ name, required: false })),
  ];
}

function swiftType(field, required) {
  const base = BOOLEAN_FIELDS.has(field) ? "Bool" : INT_FIELDS.has(field) ? "Int" : "String";
  return required ? base : `${base}?`;
}

function kotlinType(field, required) {
  const base = BOOLEAN_FIELDS.has(field) ? "Boolean" : INT_FIELDS.has(field) ? "Int" : "String";
  return required ? base : `${base}?`;
}

function swiftGeneratedStruct(method, side, spec) {
  const fields = generatedFields(spec, side);
  const structName = typeNameForMethod(method, side === "params" ? "Params" : "Result");
  if (fields.length === 0) {
    return `struct ${structName}: Codable, Equatable {
    init() {}
}`;
  }
  return `struct ${structName}: Codable, Equatable {
${fields.map((field) => `    let ${field.name}: ${swiftType(field.name, field.required)}`).join("\n")}
}`;
}

function kotlinGeneratedClass(method, side, spec) {
  const fields = generatedFields(spec, side);
  const className = typeNameForMethod(method, side === "params" ? "Params" : "Result");
  if (fields.length === 0) {
    return `@JsonClass(generateAdapter = true)
class ${className}`;
  }
  return `@JsonClass(generateAdapter = true)
data class ${className}(
${fields
  .map((field) => {
    const suffix = field.required ? "" : " = null";
    return `    @Json(name = ${JSON.stringify(field.name)}) val ${field.name}: ${kotlinType(field.name, field.required)}${suffix}`;
  })
  .join(",\n")}
)`;
}

function openApiObjectSchema(method, side, spec) {
  const required = spec?.[side]?.required ?? [];
  const optional = spec?.[side]?.optional ?? [];
  const properties = {};
  for (const field of [...required, ...optional]) {
    properties[field] = {};
  }
  return {
    type: "object",
    additionalProperties: false,
    properties,
    ...(required.length > 0 ? { required } : {}),
    description: `${method} ${side} schema generated from src/daemon/rpc-protocol.json`,
  };
}

function genericRpcObjectSchema(description) {
  return {
    type: "object",
    additionalProperties: true,
    description,
  };
}

function jsonRpcRequestSchema(method, paramsSchema) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["jsonrpc", "id", "method", "params"],
    properties: {
      jsonrpc: { const: protocol.wire?.jsonrpc ?? "2.0" },
      id: { oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
      method: { const: method },
      params: paramsSchema,
    },
  };
}

function jsonRpcResponseSchema(method, resultSchema) {
  return {
    oneOf: [
      {
        type: "object",
        additionalProperties: false,
        required: ["jsonrpc", "id", "result"],
        properties: {
          jsonrpc: { const: protocol.wire?.jsonrpc ?? "2.0" },
          id: { oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
          result: resultSchema,
        },
      },
      {
        type: "object",
        additionalProperties: false,
        required: ["jsonrpc", "id", "error"],
        properties: {
          jsonrpc: { const: protocol.wire?.jsonrpc ?? "2.0" },
          id: { oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
          error: {
            type: "object",
            required: ["code", "message"],
            properties: {
              code: { type: "integer" },
              message: { type: "string" },
              data: {},
            },
            additionalProperties: true,
          },
        },
      },
    ],
    description: `${method} JSON-RPC response envelope`,
  };
}

function rpcPathItem(method, paramsSchema, resultSchema, tags) {
  return {
    post: {
      tags,
      operationId: method.replace(/[^A-Za-z0-9]+/g, "_"),
      summary: method,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: jsonRpcRequestSchema(method, paramsSchema),
          },
        },
      },
      responses: {
        "200": {
          description: "JSON-RPC response envelope",
          content: {
            "application/json": {
              schema: jsonRpcResponseSchema(method, resultSchema),
            },
          },
        },
      },
    },
  };
}

function extractDaemonMethods() {
  // Use file:// URL so this works on Windows where bare absolute paths
  // like `D:\path\file.ts` are rejected by the ESM loader with
  // ERR_UNSUPPORTED_ESM_URL_SCHEME (Node enforces file://, data:, node:
  // schemes only). pathToFileURL() converts cross-platform.
  const kairosRpcUrl = pathToFileURL(resolve(root, "src/daemon/kairos-rpc.ts")).href;
  const script = `
    import { KairosRPCHandler } from ${JSON.stringify(kairosRpcUrl)};
    const methods = [...new KairosRPCHandler().getMethods()].sort((a, b) => a.localeCompare(b));
    console.log(JSON.stringify(methods));
    process.exit(0);
  `;
  const stdout = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const methods = JSON.parse(stdout);
  if (!Array.isArray(methods) || methods.some((method) => typeof method !== "string")) {
    throw new Error("dynamic daemon method extraction returned an invalid payload");
  }
  return methods;
}

const ts = `// AUTO-GENERATED from src/daemon/rpc-protocol.json.
// Run: npm run rpc:generate

import { z } from "zod";

export const RPC_PROTOCOL_VERSION = ${version} as const;

export const RPC_JSONRPC_VERSION = ${JSON.stringify(protocol.wire?.jsonrpc ?? "2.0")} as const;

export const RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS = [
${quotedList(bootstrap)}
] as const;

export type RpcCompanionBootstrapExemptMethod =
  (typeof RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS)[number];

export const RPC_COMPANION_STREAM_EVENTS = [
${quotedList(events)}
] as const;

export type RpcCompanionStreamEvent = (typeof RPC_COMPANION_STREAM_EVENTS)[number];

export const RPC_SHARED_SCHEMA_NAMES = [
${quotedList(sharedSchemaNames)}
] as const;

export type RpcSharedSchemaName = (typeof RPC_SHARED_SCHEMA_NAMES)[number];

export const RPC_COMPANION_METHODS = [
${quotedList(methodEntries.map(([method]) => method))}
] as const;

export type RpcCompanionMethod = (typeof RPC_COMPANION_METHODS)[number];

export const RPC_DAEMON_METHODS = [
${quotedList(daemonMethods)}
] as const;

export type RpcDaemonMethod = (typeof RPC_DAEMON_METHODS)[number];

export const RPC_HKDF_SALT = ${JSON.stringify(hkdfSalt)} as const;

export const RPC_HKDF_KEY_BYTE_COUNT = ${hkdfKeyByteCount} as const;

export const RPC_DAEMON_METHOD_SET_HASH = ${JSON.stringify(daemonMethodSetHash)} as const;

export const RPC_PROTOCOL = ${JSON.stringify(protocol, null, 2)} as const;

function makeRpcObjectSchema(
  label: string,
  required: readonly string[],
  optional: readonly string[],
): z.ZodType<Readonly<Record<string, unknown>>> {
  const allowed = new Set([...required, ...optional]);
  return z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
    for (const field of required) {
      if (!(field in value)) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: \`\${label}: missing required field "\${field}"\`,
        });
      }
    }
    for (const field of Object.keys(value)) {
      if (!allowed.has(field)) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: \`\${label}: unknown field "\${field}"\`,
        });
      }
    }
  });
}

export const RPC_COMPANION_METHOD_SCHEMAS = {
${methodEntries
  .map(
    ([method, spec]) => `  ${JSON.stringify(method)}: {
    params: ${objectSchemaCode(method, "params", spec)},
    result: ${objectSchemaCode(method, "result", spec)},
  }`,
  )
  .join(",\n")}
} as const;

const RPC_DAEMON_PARAMS_SCHEMA: z.ZodType<Readonly<Record<string, unknown>>> = z.record(
  z.string(),
  z.unknown(),
);

const RPC_DAEMON_EMPTY_PARAMS_SCHEMA = z.object({}).strict();

const RPC_DAEMON_VOLUME_MOUNT_SCHEMA = z
  .object({
    hostPath: z.string().min(1),
    containerPath: z.string().min(1),
    readOnly: z.boolean(),
  })
  .strict();

const RPC_DAEMON_IMAGE_SCHEMA = z.union([
  z.string().min(1),
  z.object({ base64: z.string().min(1) }).passthrough(),
  z.object({ data: z.string().min(1) }).passthrough(),
]);

const RPC_DAEMON_ATTACHMENT_SCHEMA = z
  .object({
    type: z.string().optional(),
    data: z.string().optional(),
  })
  .passthrough();

const RPC_DAEMON_METHOD_SCHEMAS = {
  "chat.send": z
    .object({
      content: z.string().optional(),
      prompt: z.string().optional(),
      message: z.string().optional(),
      conversationId: z.string().optional(),
      sessionId: z.string().optional(),
      model: z.string().optional(),
      provider: z.string().optional(),
      stream: z.boolean().optional(),
      image: z.string().optional(),
      images: z.array(RPC_DAEMON_IMAGE_SCHEMA).optional(),
      attachments: z.array(RPC_DAEMON_ATTACHMENT_SCHEMA).optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      const hasText = [value.content, value.prompt, value.message].some(
        (item) => typeof item === "string" && item.length > 0,
      );
      const hasMedia =
        (typeof value.image === "string" && value.image.length > 0) ||
        ((value.images?.length ?? 0) > 0) ||
        ((value.attachments?.length ?? 0) > 0);
      if (!hasText && !hasMedia) {
        ctx.addIssue({
          code: "custom",
          path: ["content"],
          message: "chat.send params: content, prompt, message, or media is required",
        });
      }
    }),
  "sandbox.exec": z
    .object({
      command: z.string().min(1),
      backend: z.string().optional(),
      workingDir: z.string().optional(),
      timeoutMs: z.number().positive().optional(),
    })
    .strict(),
  "sandbox.list": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "sandbox.session.exec": z
    .object({
      sessionId: z.string().min(1),
      command: z.string().min(1),
      image: z.string().optional(),
      memoryMb: z.number().positive().optional(),
      cpuLimit: z.number().positive().optional(),
      timeoutMs: z.number().positive().optional(),
      networkPolicy: z.enum(["none", "restricted", "full"]).optional(),
      volumes: z.array(RPC_DAEMON_VOLUME_MOUNT_SCHEMA).optional(),
    })
    .strict(),
  "sandbox.session.list": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "sandbox.session.destroy": z.object({ sessionId: z.string().min(1) }).strict(),
  "providers.list": z.object({ force: z.boolean().optional() }).strict(),
  "providers.snapshot": z.object({ force: z.boolean().optional() }).strict(),
  "providers.saveCredential": z
    .object({
      providerId: z.string().min(1),
      method: z.string().min(1),
      token: z.string().min(1),
      expiresAt: z.number().finite().optional(),
      label: z.string().optional(),
    })
    .strict(),
  "providers.deleteCredential": z.object({ providerId: z.string().min(1) }).strict(),
  "providers.test": z.object({ providerId: z.string().min(1) }).strict(),
  "providers.refresh": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "providers.switch": z
    .object({
      provider: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
    })
    .strict(),
  "config.get": z.object({ key: z.string().optional() }).strict(),
  "config.set": z.object({ key: z.string().min(1), value: z.unknown() }).strict(),
  "config.sync": z
    .object({
      config: z.record(z.string(), z.unknown()).optional(),
      direction: z.enum(["pull", "push"]).optional(),
    })
    .strict(),
  "memory.search": z.object({ query: z.string() }).strict(),
  "memory.verify": z.object({ entryId: z.string().min(1) }).strict(),
  "memory.fence": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "memory.quality": RPC_DAEMON_EMPTY_PARAMS_SCHEMA,
  "memory.mine": z.object({ text: z.string().min(1) }).strict(),
  "memory.add": z
    .object({
      id: z.string().optional(),
      key: z.string().min(1),
      value: z.string().min(1),
      layer: z.string().optional(),
      blockType: z.string().optional(),
      verified: z.boolean().optional(),
      confidence: z.number().min(0).max(1).optional(),
      tags: z.array(z.string()).optional(),
      sessionId: z.string().optional(),
    })
    .strict(),
  "memory.update": z
    .object({
      id: z.string().min(1),
      key: z.string().optional(),
      value: z.string().optional(),
      verified: z.boolean().optional(),
      confidence: z.number().min(0).max(1).optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (
        value.key === undefined &&
        value.value === undefined &&
        value.verified === undefined &&
        value.confidence === undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message: "memory.update params: at least one update field is required",
        });
      }
    }),
  "memory.delete": z.object({ id: z.string().min(1) }).strict(),
} satisfies Partial<Record<RpcDaemonMethod, z.ZodType<Readonly<Record<string, unknown>>>>>;

export function isRpcCompanionBootstrapExemptMethod(
  method: string,
): method is RpcCompanionBootstrapExemptMethod {
  return (RPC_COMPANION_BOOTSTRAP_EXEMPT_METHODS as readonly string[]).includes(method);
}

export function isRpcCompanionMethod(method: string): method is RpcCompanionMethod {
  return (RPC_COMPANION_METHODS as readonly string[]).includes(method);
}

export function isRpcDaemonMethod(method: string): method is RpcDaemonMethod {
  return (RPC_DAEMON_METHODS as readonly string[]).includes(method);
}

export function validateRpcCompanionParams(
  method: RpcCompanionMethod,
  params: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return RPC_COMPANION_METHOD_SCHEMAS[method].params.parse(params);
}

export function validateRpcCompanionResult(
  method: RpcCompanionMethod,
  result: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return RPC_COMPANION_METHOD_SCHEMAS[method].result.parse(result);
}

export function validateRpcDaemonParams(
  method: RpcDaemonMethod,
  params: unknown,
): Readonly<Record<string, unknown>> {
  const schema =
    (RPC_DAEMON_METHOD_SCHEMAS as Partial<
      Record<RpcDaemonMethod, z.ZodType<Readonly<Record<string, unknown>>>>
    >)[method] ?? RPC_DAEMON_PARAMS_SCHEMA;
  return schema.parse(params);
}
`;

const swift = `// AUTO-GENERATED from src/daemon/rpc-protocol.json.
// Run: npm run rpc:generate

import Foundation

struct RPCGeneratedRequest<Params: Encodable>: Encodable {
    let jsonrpc: String = RPCProtocol.jsonrpcVersion
    let id: Int
    let method: String
    let params: Params
}

struct RPCGeneratedError: Codable, Equatable {
    let code: Int
    let message: String
    let data: String?
}

struct RPCGeneratedResponse<Result: Decodable>: Decodable {
    let jsonrpc: String
    let id: Int?
    let result: Result?
    let error: RPCGeneratedError?
}

${methodEntries
  .flatMap(([method, spec]) => [
    swiftGeneratedStruct(method, "params", spec),
    swiftGeneratedStruct(method, "result", spec),
  ])
  .join("\n\n")}

enum RPCProtocol {
    static let protocolVersion = ${version}
    static let jsonrpcVersion = ${JSON.stringify(protocol.wire?.jsonrpc ?? "2.0")}
    static let companionBootstrapExemptMethods: Set<String> = [
${swiftQuotedList(bootstrap)}
    ]
    static let companionStreamEvents: Set<String> = [
${swiftQuotedList(events)}
    ]
    static let sharedSchemaNames: Set<String> = [
${swiftQuotedList(sharedSchemaNames)}
    ]
    static let companionMethods: Set<String> = [
${swiftQuotedList(methodEntries.map(([method]) => method))}
    ]
    static let daemonMethods: Set<String> = [
${swiftQuotedList(daemonMethods)}
    ]
    static let daemonMethodSetHash = ${JSON.stringify(daemonMethodSetHash)}
    static let hkdfSalt = ${JSON.stringify(hkdfSalt)}
    static let hkdfKeyByteCount = ${hkdfKeyByteCount}
}
`;

const kotlin = `// AUTO-GENERATED from src/daemon/rpc-protocol.json.
// Run: npm run rpc:generate

package com.wotann.android.generated

import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass

@JsonClass(generateAdapter = true)
data class RpcGeneratedRequest<Params>(
    @Json(name = "jsonrpc") val jsonrpc: String = RpcProtocol.JSONRPC_VERSION,
    @Json(name = "id") val id: Int,
    @Json(name = "method") val method: String,
    @Json(name = "params") val params: Params,
)

@JsonClass(generateAdapter = true)
data class RpcGeneratedError(
    @Json(name = "code") val code: Int,
    @Json(name = "message") val message: String,
    @Json(name = "data") val data: String? = null,
)

@JsonClass(generateAdapter = true)
data class RpcGeneratedResponse<Result>(
    @Json(name = "jsonrpc") val jsonrpc: String,
    @Json(name = "id") val id: Int? = null,
    @Json(name = "result") val result: Result? = null,
    @Json(name = "error") val error: RpcGeneratedError? = null,
)

${methodEntries
  .flatMap(([method, spec]) => [
    kotlinGeneratedClass(method, "params", spec),
    kotlinGeneratedClass(method, "result", spec),
  ])
  .join("\n\n")}

object RpcProtocol {
    const val PROTOCOL_VERSION: Int = ${version}
    const val JSONRPC_VERSION: String = ${JSON.stringify(protocol.wire?.jsonrpc ?? "2.0")}
    const val HKDF_SALT: String = ${JSON.stringify(hkdfSalt)}
    const val HKDF_KEY_BYTE_COUNT: Int = ${hkdfKeyByteCount}

    val COMPANION_BOOTSTRAP_EXEMPT_METHODS: Set<String> = setOf(
${kotlinQuotedList(bootstrap)}
    )

    val COMPANION_STREAM_EVENTS: Set<String> = setOf(
${kotlinQuotedList(events)}
    )

    val SHARED_SCHEMA_NAMES: Set<String> = setOf(
${kotlinQuotedList(sharedSchemaNames)}
    )

    val COMPANION_METHODS: Set<String> = setOf(
${kotlinQuotedList(methodEntries.map(([method]) => method))}
    )

    val DAEMON_METHODS: Set<String> = setOf(
${kotlinQuotedList(daemonMethods)}
    )
    const val DAEMON_METHOD_SET_HASH: String = ${JSON.stringify(daemonMethodSetHash)}
}
`;

const openApiPaths = {};
for (const [method, spec] of methodEntries) {
  openApiPaths[`/rpc/companion/${method}`] = rpcPathItem(
    method,
    openApiObjectSchema(method, "params", spec),
    openApiObjectSchema(method, "result", spec),
    ["companion"],
  );
}
for (const method of daemonMethods) {
  openApiPaths[`/rpc/daemon/${method}`] = rpcPathItem(
    method,
    genericRpcObjectSchema(`${method} daemon params. Strict high-risk runtime validation lives in src/daemon/rpc-protocol.ts.`),
    genericRpcObjectSchema(`${method} daemon result`),
    ["daemon"],
  );
}

const openApi = `${JSON.stringify(
  {
    openapi: "3.1.0",
    info: {
      title: "WOTANN JSON-RPC Protocol",
      version: String(version),
      description:
        "Generated JSON-RPC 2.0 protocol surface for companion and daemon transports.",
    },
    "x-wotann-protocol-version": version,
    "x-wotann-daemon-method-set-hash": daemonMethodSetHash,
    components: {
      schemas: sharedSchemas,
    },
    paths: openApiPaths,
  },
  null,
  2,
)}\n`;

const targets = [
  [tsPath, ts],
  [openApiPath, openApi],
  [swiftPath, swift],
  [kotlinPath, kotlin],
];

let drift = false;
for (const [path, content] of targets) {
  let existing = "";
  try {
    existing = readFileSync(path, "utf8");
  } catch {
    existing = "";
  }
  if (existing !== content) {
    drift = true;
    if (checkOnly) {
      console.error(`${path} is out of date; run npm run rpc:generate`);
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      console.log(`wrote ${path}`);
    }
  }
}

if (checkOnly && drift) {
  process.exit(1);
}

if (checkOnly) {
  console.log("RPC protocol generated files are up to date");
}
