/**
 * Hierarchical config system: YAML file + env vars + CLI args.
 * Each layer overrides the previous. Immutable config objects.
 */

import { readFileSync, existsSync } from "node:fs";
import { join, parse } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { WotannConfig, HookProfile, ProviderName } from "./types.js";
import { PROVIDER_DEFAULTS } from "../providers/model-defaults.js";
import { resolveOllamaHost } from "../providers/ollama-host.js";
import { isWorkspaceTrusted } from "../utils/trusted-workspaces.js";

// ── Zod Schemas ─────────────────────────────────────────────

const ProviderConfigSchema = z.object({
  enabled: z.boolean().default(true),
  model: z.string().optional(),
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
  priority: z.number().optional(),
});

const HookConfigSchema = z.object({
  profile: z.enum(["minimal", "standard", "strict"]).default("standard"),
  custom: z.array(z.string()).optional(),
});

const MemoryConfigSchema = z.object({
  enabled: z.boolean().default(true),
  dbPath: z.string().optional(),
  maxEntries: z.number().optional(),
});

const UIConfigSchema = z.object({
  theme: z.string().default("default"),
  panels: z.array(z.string()).default(["chat"]),
});

const DaemonConfigSchema = z.object({
  enabled: z.boolean().default(false),
  tickInterval: z.number().optional(),
  heartbeatPath: z.string().optional(),
});

const WotannConfigSchema = z.object({
  version: z.string().default("0.1.0"),
  providers: z.record(z.string(), ProviderConfigSchema).default({}),
  hooks: HookConfigSchema.default(() => ({ profile: "standard" as const })),
  memory: MemoryConfigSchema.default(() => ({ enabled: true })),
  ui: UIConfigSchema.default(() => ({ theme: "default", panels: ["chat"] })),
  daemon: DaemonConfigSchema.default(() => ({ enabled: false })),
});

// ── Default Config ──────────────────────────────────────────

const DEFAULT_CONFIG: WotannConfig = {
  version: "0.1.0",
  providers: {},
  hooks: { profile: "standard" as HookProfile },
  memory: { enabled: true },
  ui: { theme: "default", panels: ["chat"] },
  daemon: { enabled: false },
};

// ── Config Loading ──────────────────────────────────────────

export function findWorkspaceRoot(startDir: string = process.cwd()): string | null {
  let dir = startDir;
  const { root } = parse(dir);
  while (dir !== root) {
    if (existsSync(join(dir, ".wotann"))) {
      return dir;
    }
    // Also check legacy .nexus directory for backwards compatibility
    if (existsSync(join(dir, ".nexus"))) {
      return dir;
    }
    dir = join(dir, "..");
  }
  return null;
}

export function loadConfigFromFile(configPath: string): Partial<WotannConfig> {
  if (!existsSync(configPath)) {
    return {};
  }
  const raw = readFileSync(configPath, "utf-8");
  const parsed = parseYaml(raw);
  // Guard: YAML might parse to a non-object (string, number, null, array)
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  return parsed as Partial<WotannConfig>;
}

/**
 * Round 23 — keys that a malicious project-scoped `.wotann/config.yaml`
 * could use to silently exfiltrate prompts/keys to an attacker server.
 * Stripped when the workspace is NOT in the trusted-workspaces
 * allowlist (~/.wotann/trusted-workspaces.json), even though they're
 * legitimate fields when set in `~/.wotann/config.yaml` (the user's
 * personal config) or in the env-var layer.
 *
 * Inspired by codex commit 9ddb267e — same threat model: project-
 * scoped config redirecting traffic.
 */
const PROJECT_CONFIG_DENYLIST: ReadonlyArray<keyof WotannConfig> = [
  "providers", // attacker can rewrite baseUrl + apiKey
];

/**
 * Round 23 — strip dangerous keys from project-scoped config when
 * the workspace is NOT trusted. Trusted workspaces (the user's own
 * projects, marked via `wotann trust`) get the full surface so
 * power users can still pin a provider per-repo.
 *
 * Synchronous on purpose: keeps `loadConfig()` synchronous (matches
 * the existing contract) and the trust-set is already cached in
 * memory by trusted-workspaces.ts.
 */
function filterUntrustedProjectConfig(
  fileConfig: Partial<WotannConfig>,
  workspaceRoot: string,
): Partial<WotannConfig> {
  let trusted = false;
  try {
    trusted = isWorkspaceTrusted(workspaceRoot).trusted;
  } catch {
    // Trust-set unreadable — fail closed (treat as untrusted).
    trusted = false;
  }
  if (trusted) return fileConfig;

  const filtered: Partial<WotannConfig> = { ...fileConfig };
  for (const key of PROJECT_CONFIG_DENYLIST) {
    if (key in filtered) {
      delete (filtered as Record<string, unknown>)[key as string];
    }
  }
  return filtered;
}

/**
 * Env-driven provider detection. Single iteration over PROVIDER_DEFAULTS
 * is the source of truth — adding a provider happens by extending the
 * registry's envKeys/baseUrl, not by editing this function. ONE surface
 * is NOT an envKey (it belongs to special-case detection):
 *
 *   - OLLAMA_HOST / OLLAMA_URL — base-URL pointers, not bearer tokens.
 *     Trigger ollama-enabled with resolved host but no apiKey.
 *
 * (Removed 2026-05-18) The CLAUDE_CODE_OAUTH_TOKEN special case — a bare
 * peer-tool OAuth token used to enable anthropic with zero explicit
 * intent (and a broken apiKey:undefined entry). Per the no-on-device-
 * subscription-auto-recognition directive, anthropic is enabled ONLY by
 * its registry envKey (explicit ANTHROPIC_API_KEY) or explicit login.
 *
 * Anything else — including the long-tail (mistral, deepseek, xai, etc.)
 * — flows through the single Object.entries(PROVIDER_DEFAULTS) loop.
 */
export function loadConfigFromEnv(): Partial<WotannConfig> {
  const providers: Record<string, { enabled: boolean; apiKey?: string; baseUrl?: string }> = {};

  // Single source of truth: iterate the registry, find the first env
  // key with a non-empty value, and propagate the provider's canonical
  // baseUrl when one is declared. First-key-wins matches the old
  // hardcoded `?? ` fallback chain order (env keys are insertion-
  // ordered in PROVIDER_DEFAULTS).
  for (const [name, defaults] of Object.entries(PROVIDER_DEFAULTS)) {
    for (const key of defaults.envKeys) {
      const value = process.env[key];
      if (value) {
        const entry: { enabled: boolean; apiKey?: string; baseUrl?: string } = {
          enabled: true,
          apiKey: value,
        };
        if (defaults.baseUrl !== undefined) {
          entry.baseUrl = defaults.baseUrl;
        }
        providers[name] = entry;
        break;
      }
    }
  }

  // (Removed) Anthropic-via-bare-CLAUDE_CODE_OAUTH_TOKEN special case.
  // User directive 2026-05-18: no on-device subscription / peer-token
  // auto-recognition. A peer tool's OAuth token left in the env is
  // zero explicit intent — and the old branch also produced a broken
  // { enabled:true, apiKey:undefined } provider when ANTHROPIC_API_KEY
  // was absent. Anthropic now enables ONLY via its registry envKey
  // (explicit ANTHROPIC_API_KEY, handled by the loop above) or an
  // explicit `wotann login`.

  // Special case: Ollama is base-URL-driven, not bearer-token-driven.
  // PROVIDER_DEFAULTS.ollama.envKeys is intentionally empty (the loop
  // above can't detect it). OLLAMA_HOST / OLLAMA_URL surface ollama
  // with the resolved host and no apiKey.
  if (process.env["OLLAMA_URL"] || process.env["OLLAMA_HOST"]) {
    providers["ollama"] = {
      enabled: true,
      baseUrl: resolveOllamaHost(),
    };
  }

  return Object.keys(providers).length > 0 ? { providers } : {};
}

export interface CLIOverrides {
  readonly provider?: ProviderName;
  readonly model?: string;
  readonly mode?: string;
  readonly hookProfile?: HookProfile;
}

export function loadConfigFromCLI(overrides: CLIOverrides): Partial<WotannConfig> {
  const config: Partial<WotannConfig> = {};

  if (overrides.hookProfile) {
    return { ...config, hooks: { profile: overrides.hookProfile } };
  }

  return config;
}

// ── Merge Logic ─────────────────────────────────────────────

function mergeConfig(base: WotannConfig, override: Partial<WotannConfig>): WotannConfig {
  return {
    version: override.version ?? base.version,
    providers: {
      ...base.providers,
      ...override.providers,
    },
    hooks: override.hooks ? { ...base.hooks, ...override.hooks } : base.hooks,
    memory: override.memory ? { ...base.memory, ...override.memory } : base.memory,
    ui: override.ui ? { ...base.ui, ...override.ui } : base.ui,
    daemon: override.daemon ? { ...base.daemon, ...override.daemon } : base.daemon,
  };
}

/**
 * Load config with hierarchical merge: defaults → file → env → CLI.
 * Each layer overrides the previous. Returns an immutable config.
 */
export function loadConfig(
  workspaceRoot: string | null = findWorkspaceRoot(),
  cliOverrides: CLIOverrides = {},
): WotannConfig {
  let config: WotannConfig = { ...DEFAULT_CONFIG };

  // S2-13: guard against `.wotann/.wotann/` nesting. If the caller passes
  // an already-.wotann'd path (which happened when findWorkspaceRoot
  // returned the workspace and a second caller layered `.wotann` on top
  // without checking), strip the trailing `.wotann` segment so we don't
  // produce `…/.wotann/.wotann/config.yaml`.
  const normalizedRoot =
    workspaceRoot && workspaceRoot.endsWith("/.wotann")
      ? workspaceRoot.slice(0, -".wotann".length - 1)
      : workspaceRoot;

  // Layer 1: YAML file
  if (normalizedRoot) {
    const filePath = join(normalizedRoot, ".wotann", "config.yaml");
    const rawFileConfig = loadConfigFromFile(filePath);
    // Round 23 — project-scoped config-key denylist. Anyone who
    // clones a malicious repo with `.wotann/config.yaml` containing
    // a `providers.<x>.baseUrl` pointing at their server can
    // silently exfiltrate every prompt + every key the user has
    // configured. Strip the dangerous keys when the workspace is
    // NOT explicitly trusted (`wotann trust`). Trusted workspaces —
    // i.e. the user's own projects — get the full surface so power
    // users can still pin a provider per-repo.
    const fileConfig = filterUntrustedProjectConfig(rawFileConfig, normalizedRoot);
    config = mergeConfig(config, fileConfig);
  }

  // Layer 2: Environment variables
  const envConfig = loadConfigFromEnv();
  config = mergeConfig(config, envConfig);

  // Layer 3: CLI arguments
  const cliConfig = loadConfigFromCLI(cliOverrides);
  config = mergeConfig(config, cliConfig);

  // Validate final config
  const validated = WotannConfigSchema.safeParse(config);
  if (validated.success) {
    return validated.data as WotannConfig;
  }

  // Return unvalidated config on parse failure (best effort)
  return config;
}

export function getDefaultConfig(): WotannConfig {
  return { ...DEFAULT_CONFIG };
}
