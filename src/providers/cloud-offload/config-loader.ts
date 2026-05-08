import { existsSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type { CloudOffloadAdapter, CloudOffloadProvider } from "./adapter.js";
import { createAnthropicManagedCloudOffloadAdapter } from "./anthropic-managed.js";
import { createCloudflareAgentsCloudOffloadAdapter } from "./cloudflare-agents.js";
import { createFlyCloudOffloadAdapter } from "./fly-sprites.js";

export interface CloudOffloadConfigLoadResult {
  readonly adapters: readonly CloudOffloadAdapter[];
  readonly warnings: readonly string[];
}

type ConfigObject = Readonly<Record<string, unknown>>;

export function loadCloudOffloadAdaptersFromFile(input: {
  readonly filePath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): CloudOffloadConfigLoadResult {
  if (!existsSync(input.filePath)) return { adapters: [], warnings: [] };
  const raw = readFileSync(input.filePath, "utf8");
  return loadCloudOffloadAdaptersFromYaml({ yamlText: raw, env: input.env });
}

export function loadCloudOffloadAdaptersFromYaml(input: {
  readonly yamlText: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): CloudOffloadConfigLoadResult {
  let parsed: unknown;
  try {
    parsed = parseYaml(input.yamlText);
  } catch (err) {
    return {
      adapters: [],
      warnings: [`cloud-offload.yaml parse failed: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { adapters: [], warnings: ["cloud-offload.yaml must contain an object"] };
  }
  return buildCloudOffloadAdapters({
    config: parsed as ConfigObject,
    env: input.env,
  });
}

export function buildCloudOffloadAdapters(input: {
  readonly config: ConfigObject;
  readonly env: Readonly<Record<string, string | undefined>>;
}): CloudOffloadConfigLoadResult {
  const warnings: string[] = [];
  const adapters: CloudOffloadAdapter[] = [];

  const anthropic = section(input.config, "anthropic-managed");
  const anthropicApiKey =
    resolveSecret(anthropic, input.env, "apiKey", "api_key", "token") ??
    input.env["ANTHROPIC_MANAGED_AGENTS_API_KEY"] ??
    input.env["ANTHROPIC_API_KEY"];
  if (anthropic || anthropicApiKey) {
    if (!anthropicApiKey) {
      warnings.push("anthropic-managed skipped: apiKey missing");
    } else {
      adapters.push(
        createAnthropicManagedCloudOffloadAdapter({
          apiKey: anthropicApiKey,
          ...stringOptions(anthropic, ["baseUrl", "base_url"]),
        }),
      );
    }
  }

  const fly = section(input.config, "fly-sprites");
  const flyApiToken =
    resolveSecret(fly, input.env, "apiToken", "api_token", "token") ?? input.env["FLY_API_TOKEN"];
  const flyOrgSlug =
    stringValue(fly, "orgSlug", "org_slug", "app", "appName", "app_name") ??
    input.env["FLY_ORG_SLUG"] ??
    input.env["FLY_APP_NAME"];
  if (fly || flyApiToken || flyOrgSlug) {
    if (!flyApiToken || !flyOrgSlug) {
      warnings.push("fly-sprites skipped: apiToken and orgSlug are required");
    } else {
      adapters.push(
        createFlyCloudOffloadAdapter({
          apiToken: flyApiToken,
          orgSlug: flyOrgSlug,
          ...stringOptions(fly, ["imageRef", "image_ref", "region"]),
          ...numberOptions(fly, ["cpuCount", "cpu_count", "memoryMb", "memory_mb"]),
        }),
      );
    }
  }

  const cloudflare = section(input.config, "cloudflare-agents");
  const cfApiToken =
    resolveSecret(cloudflare, input.env, "apiToken", "api_token", "token") ??
    input.env["CLOUDFLARE_API_TOKEN"];
  const accountId =
    stringValue(cloudflare, "accountId", "account_id") ?? input.env["CLOUDFLARE_ACCOUNT_ID"];
  const namespaceId =
    stringValue(cloudflare, "namespaceId", "namespace_id") ??
    input.env["CLOUDFLARE_DURABLE_OBJECT_NAMESPACE_ID"];
  if (cloudflare || cfApiToken || accountId || namespaceId) {
    if (!cfApiToken || !accountId || !namespaceId) {
      warnings.push("cloudflare-agents skipped: apiToken, accountId, and namespaceId are required");
    } else {
      adapters.push(
        createCloudflareAgentsCloudOffloadAdapter({
          apiToken: cfApiToken,
          accountId,
          namespaceId,
          ...stringOptions(cloudflare, ["scriptName", "script_name", "baseUrl", "base_url"]),
          ...numberOptions(cloudflare, [
            "idleCostUsdPerHour",
            "idle_cost_usd_per_hour",
            "activeMsRatePerRequestUsd",
            "active_ms_rate_per_request_usd",
          ]),
        }),
      );
    }
  }

  return { adapters, warnings };
}

function section(config: ConfigObject, provider: CloudOffloadProvider): ConfigObject | undefined {
  const root = objectValue(config, "providers") ?? config;
  return objectValue(root, provider);
}

function objectValue(config: ConfigObject | undefined, key: string): ConfigObject | undefined {
  if (!config) return undefined;
  const value = config[key];
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as ConfigObject)
    : undefined;
}

function stringValue(config: ConfigObject | undefined, ...keys: readonly string[]): string | undefined {
  if (!config) return undefined;
  for (const key of keys) {
    const value = config[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function resolveSecret(
  config: ConfigObject | undefined,
  env: Readonly<Record<string, string | undefined>>,
  ...keys: readonly string[]
): string | undefined {
  const value = stringValue(config, ...keys);
  if (!value) return undefined;
  const envMatch = value.match(/^\$\{?([A-Z0-9_]+)\}?$/);
  return envMatch?.[1] ? env[envMatch[1]] : value;
}

function stringOptions(
  config: ConfigObject | undefined,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = stringValue(config, key);
    if (!value) continue;
    out[toCamel(key)] = value;
  }
  return out;
}

function numberOptions(
  config: ConfigObject | undefined,
  keys: readonly string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!config) return out;
  for (const key of keys) {
    const value = config[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (Number.isFinite(parsed)) out[toCamel(key)] = parsed;
  }
  return out;
}

function toCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}
