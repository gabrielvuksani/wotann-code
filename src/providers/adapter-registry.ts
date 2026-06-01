import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { BillingType, ProviderAuth, ProviderName } from "../core/types.js";
import type { ProviderCapabilities } from "./types.js";
import { type ProviderDefault, PROVIDER_DEFAULTS } from "./model-defaults.js";
import { isForbiddenTrustLayerProvider } from "./fallback-chain.js";

const providerNameSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z][a-z0-9_-]*$/, "provider names must be lowercase alnum, dash, or underscore");

const envKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Z_][A-Z0-9_]*$/, "auth env keys must look like environment variables");

const authSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("env"), envKey: envKeySchema }).strict(),
  z.object({ type: z.literal("none") }).strict(),
]);

const runtimeProviderManifestSchema = z
  .object({
    provider: providerNameSchema,
    label: z.string().min(1).max(80),
    baseUrl: z.string().url(),
    auth: authSchema,
    defaultModel: z.string().min(1),
    workerModel: z.string().min(1).optional(),
    oracleModel: z.string().min(1).optional(),
    models: z.array(z.string().min(1)).min(1),
    modelFamilies: z.array(z.string()).optional(),
    billing: z.enum(["subscription", "api-key", "free"]).optional(),
    capabilities: z
      .object({
        supportsComputerUse: z.boolean().default(false),
        supportsToolCalling: z.boolean().default(true),
        supportsVision: z.boolean().default(false),
        supportsStreaming: z.boolean().default(true),
        supportsThinking: z.boolean().default(false),
        maxContextWindow: z.number().int().positive().default(32_768),
      })
      .strict(),
  })
  .strict();

export type RuntimeProviderManifest = z.infer<typeof runtimeProviderManifestSchema>;

export interface RuntimeProviderRegistration {
  readonly manifest: RuntimeProviderManifest;
  readonly defaults: ProviderDefault;
  readonly capabilities: ProviderCapabilities;
  readonly auth?: ProviderAuth;
}

export interface RuntimeProviderSkipped {
  readonly name: string;
  readonly reason: string;
}

export interface RuntimeProviderLoadResult {
  readonly ok: true;
  readonly loaded: readonly RuntimeProviderRegistration[];
  readonly skipped: readonly RuntimeProviderSkipped[];
}

export interface RuntimeProviderLoadOptions {
  readonly root?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly allowOverride?: boolean;
}

export function loadRuntimeProviderDefaults(
  options: RuntimeProviderLoadOptions = {},
): RuntimeProviderLoadResult {
  const root = options.root ?? join(process.cwd(), ".wotann", "providers");
  const env = options.env ?? process.env;
  if (!existsSync(root)) {
    return { ok: true, loaded: [], skipped: [] };
  }

  const loaded: RuntimeProviderRegistration[] = [];
  const skipped: RuntimeProviderSkipped[] = [];
  for (const entry of readdirSync(root)) {
    if (!isSafeRuntimeProviderDirectoryName(entry)) {
      skipped.push({ name: entry, reason: "unsafe provider directory name" });
      continue;
    }
    const providerDir = join(root, entry);
    if (!statSync(providerDir).isDirectory()) continue;
    const manifestPath = join(providerDir, "provider.json");
    if (!existsSync(manifestPath)) {
      skipped.push({ name: entry, reason: "missing provider.json" });
      continue;
    }

    const parsed = parseRuntimeProviderManifest(entry, manifestPath);
    if (!parsed.ok) {
      skipped.push({ name: entry, reason: parsed.reason });
      continue;
    }
    if (isForbiddenTrustLayerProvider(parsed.manifest.provider as ProviderName)) {
      skipped.push({ name: entry, reason: "provider is disabled in the WOTANN trust layer" });
      continue;
    }
    if (parsed.manifest.auth.type === "none") {
      skipped.push({ name: entry, reason: "unauthenticated provider endpoints are disabled" });
      continue;
    }
    if (PROVIDER_DEFAULTS[parsed.manifest.provider] && !options.allowOverride) {
      skipped.push({ name: entry, reason: "refuses to override built-in provider defaults" });
      continue;
    }

    const auth = resolveRuntimeProviderAuth(parsed.manifest, env);
    if (!auth.ok) {
      skipped.push({ name: entry, reason: auth.reason });
      continue;
    }
    loaded.push({
      manifest: parsed.manifest,
      defaults: manifestToProviderDefault(parsed.manifest),
      capabilities: parsed.manifest.capabilities,
      ...(auth.auth ? { auth: auth.auth } : {}),
    });
  }

  return { ok: true, loaded, skipped };
}

export function runtimeRegistrationsToDefaults(
  registrations: readonly RuntimeProviderRegistration[],
): Readonly<Record<ProviderName, ProviderDefault>> {
  return Object.freeze(
    Object.fromEntries(registrations.map((registration) => [registration.manifest.provider, registration.defaults])),
  );
}

function parseRuntimeProviderManifest(
  directoryName: string,
  manifestPath: string,
): { readonly ok: true; readonly manifest: RuntimeProviderManifest } | { readonly ok: false; readonly reason: string } {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      reason: `invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const parsed = runtimeProviderManifestSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join("; ") };
  }
  if (parsed.data.provider !== directoryName) {
    return {
      ok: false,
      reason: `provider field "${parsed.data.provider}" must match directory "${directoryName}"`,
    };
  }
  return { ok: true, manifest: parsed.data };
}

function resolveRuntimeProviderAuth(
  manifest: RuntimeProviderManifest,
  env: Readonly<Record<string, string | undefined>>,
):
  | { readonly ok: true; readonly auth: ProviderAuth }
  | { readonly ok: false; readonly reason: string } {
  if (manifest.auth.type === "none") {
    return { ok: false, reason: "unauthenticated provider endpoints are disabled" };
  }
  const token = env[manifest.auth.envKey];
  if (typeof token !== "string" || token.length === 0) {
    return { ok: false, reason: `missing required auth env ${manifest.auth.envKey}` };
  }
  return {
    ok: true,
    auth: {
      provider: manifest.provider,
      method: "api-key",
      token,
      billing: (manifest.billing ?? "api-key") as BillingType,
      label: manifest.label,
      models: manifest.models,
    },
  };
}

function manifestToProviderDefault(manifest: RuntimeProviderManifest): ProviderDefault {
  return {
    defaultModel: manifest.defaultModel,
    workerModel: manifest.workerModel ?? manifest.defaultModel,
    oracleModel: manifest.oracleModel ?? manifest.defaultModel,
    envKeys: manifest.auth.type === "env" ? [manifest.auth.envKey] : [],
    label: manifest.label,
    baseUrl: manifest.baseUrl,
    modelFamilies: manifest.modelFamilies ?? [],
  };
}

function isSafeRuntimeProviderDirectoryName(name: string): boolean {
  return (
    providerNameSchema.safeParse(name).success &&
    !name.includes("/") &&
    !name.includes("\\") &&
    name !== "." &&
    name !== ".."
  );
}
