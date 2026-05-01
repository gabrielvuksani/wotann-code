/**
 * Hierarchical config system: YAML file + env vars + CLI args.
 * Each layer overrides the previous. Immutable config objects.
 */

import { readFileSync, existsSync } from "node:fs";
import { join, parse } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { WotannConfig, HookProfile, ProviderName } from "./types.js";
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

export function loadConfigFromEnv(): Partial<WotannConfig> {
  const providers: Record<string, { enabled: boolean; apiKey?: string; baseUrl?: string }> = {};

  // Provider consolidation: detect the eight first-class providers
  // (anthropic, openai, codex, copilot, ollama, gemini, openrouter,
  // huggingface). Long-tail providers (mistral, deepseek, xai, etc.)
  // are reachable through OpenRouter using `<vendor>/<model>` slugs
  // — that's literally what OpenRouter exists for.

  if (process.env["ANTHROPIC_API_KEY"] || process.env["CLAUDE_CODE_OAUTH_TOKEN"]) {
    providers["anthropic"] = { enabled: true, apiKey: process.env["ANTHROPIC_API_KEY"] };
  }
  if (process.env["OPENAI_API_KEY"]) {
    providers["openai"] = { enabled: true, apiKey: process.env["OPENAI_API_KEY"] };
  }
  if (process.env["CODEX_API_KEY"]) {
    providers["codex"] = { enabled: true, apiKey: process.env["CODEX_API_KEY"] };
  }
  if (process.env["GH_TOKEN"] || process.env["GITHUB_TOKEN"]) {
    providers["copilot"] = {
      enabled: true,
      apiKey: process.env["GH_TOKEN"] ?? process.env["GITHUB_TOKEN"],
    };
  }
  if (process.env["GEMINI_API_KEY"] || process.env["GOOGLE_AI_API_KEY"]) {
    providers["gemini"] = {
      enabled: true,
      apiKey: process.env["GEMINI_API_KEY"] ?? process.env["GOOGLE_AI_API_KEY"],
    };
  }
  if (process.env["OPENROUTER_API_KEY"]) {
    providers["openrouter"] = {
      enabled: true,
      apiKey: process.env["OPENROUTER_API_KEY"],
      baseUrl: "https://openrouter.ai/api/v1",
    };
  }
  if (process.env["OLLAMA_URL"] || process.env["OLLAMA_HOST"]) {
    providers["ollama"] = {
      enabled: true,
      // Round 9: route through the single resolveOllamaHost() helper
      // so OLLAMA_URL / OLLAMA_HOST precedence + scheme normalization
      // (bare `host:port` → `http://host:port`) match every other
      // call site. Previously this branch had a flipped precedence
      // (URL > HOST) vs the rest of the codebase.
      baseUrl: resolveOllamaHost(),
    };
  }
  if (
    process.env["HF_TOKEN"] ||
    process.env["HUGGINGFACE_API_KEY"] ||
    process.env["HUGGING_FACE_HUB_TOKEN"]
  ) {
    providers["huggingface"] = {
      enabled: true,
      apiKey:
        process.env["HF_TOKEN"] ??
        process.env["HUGGINGFACE_API_KEY"] ??
        process.env["HUGGING_FACE_HUB_TOKEN"],
      baseUrl: "https://router.huggingface.co/v1",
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
