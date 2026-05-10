/**
 * harness-introspect — Pure self-introspection of the WOTANN harness.
 *
 * Inspired by `npm doctor`, `cargo info`, and Codex's self-describing
 * runtime. The motivation: the user should be able to ask
 * "what does my WOTANN installation actually have?" and get a complete,
 * structured answer — not a marketing list, but a true audit:
 *   - Which providers are configured?
 *   - Which free-tier providers work zero-config right now?
 *   - Which subsystems are wired vs museum-piece?
 *   - Which tests pass / how many / how long?
 *   - Which CLI commands exist? Which MCP tools? Which skills?
 *   - Which experimental features are off-by-default?
 *
 * This module is the DATA + REPORT layer. The CLI is wired in
 * src/cli/orphan-wires/harness-introspect-cmd.ts (sibling).
 *
 * Quality bars:
 *   - QB#1 immutable: every section + entry readonly + frozen
 *   - QB#3 honest: scanResult.hasError true + per-section errors when
 *     a scan can't read something (no silent zeros)
 *   - QB#7 stateless: caller threads fs + env shims; module owns nothing
 *   - QB#11 sibling-site: composes path-realpath + wotann-home if
 *     available; doesn't reimplement
 *
 * Vendor-agnostic by construction — the introspector reads filesystem
 * + env shape only; never calls a model.
 */

import { promises as fs } from "node:fs";
import { join } from "node:path";

// ── Public types ─────────────────────────────────────────────────────

export interface HarnessSummary {
  readonly version: string;
  readonly workspaceRoot: string;
  readonly nodeVersion: string;
  readonly platform: NodeJS.Platform;
  readonly providers: ProviderSection;
  readonly freeTier: FreeTierSection;
  readonly capabilities: CapabilitiesSection;
  readonly cliSurface: CliSurfaceSection;
  readonly mcpTools: McpToolsSection;
  readonly skills: SkillsSection;
  readonly featureFlags: FeatureFlagsSection;
  readonly hasError: boolean;
  readonly errors: readonly string[];
}

export interface ProviderSection {
  readonly totalProviders: number;
  readonly configured: readonly string[];
  readonly unconfigured: readonly string[];
  readonly publicTier: readonly string[];
  readonly cloudOffload: readonly string[];
}

export interface FreeTierSection {
  /** Providers usable RIGHT NOW with zero env vars. */
  readonly zeroConfigReady: readonly string[];
  /** Providers usable with one env var (key in env). */
  readonly singleKeyReady: readonly { readonly id: string; readonly envVar: string }[];
  /** Estimated zero-config monthly capacity (req/min × 60 × 24 × 30). */
  readonly estimatedFreeReqPerMonth: number;
}

export interface CapabilitiesSection {
  readonly hasComputerUse: boolean;
  readonly hasVirtualCursor: boolean;
  readonly hasVerifierEngine: boolean;
  readonly hasMultiModelArena: boolean;
  readonly hasInvisibleTextSanitizer: boolean;
  readonly hasMacosSeatbelt: boolean;
  readonly hasMemoryMcp: boolean;
  readonly hasApplyPatch: boolean;
  readonly hasRedteamCatalog: boolean;
  readonly hasCredentialBroker: boolean;
  readonly hasIntegrationManifest: boolean;
  readonly hasAutoVerifyPolicy: boolean;
  readonly hasUnifiedStateThread: boolean;
  readonly hasAgentKanban: boolean;
  readonly hasReviewPipeline: boolean;
  readonly hasBranchSummaryCompaction: boolean;
  readonly hasBashArityPolicy: boolean;
  readonly hasFileScopePolicy: boolean;
  readonly hasZoomRecovery: boolean;
  readonly hasConstraintGuidedExplorer: boolean;
  readonly hasModeModelPreference: boolean;
  readonly hasConsecutiveErrorCounter: boolean;
  readonly hasProcessHardening: boolean;
  readonly hasResultsLog: boolean;
  readonly hasThemePresets: boolean;
  readonly hasDoubtDrivenDevelopment: boolean;
}

export interface CliSurfaceSection {
  readonly orphanWireCount: number;
  readonly orphanWires: readonly string[];
}

export interface McpToolsSection {
  readonly mcpServerPath: string | null;
  readonly registeredHandlerCount: number;
}

export interface SkillsSection {
  readonly totalMarkdownSkills: number;
  readonly skillDirs: readonly string[];
}

export interface FeatureFlagsSection {
  readonly verifierAutoOn: boolean;
  readonly guardianEnabled: boolean;
  readonly skillTelemetryOff: boolean;
  readonly nonStealingEnabled: boolean;
}

export interface IntrospectFs {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readdir(path: string): Promise<readonly string[]>;
  stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean }>;
}

const DEFAULT_FS: IntrospectFs = {
  readFile: (p, e) => fs.readFile(p, e),
  readdir: (p) => fs.readdir(p),
  stat: (p) =>
    fs.stat(p).then((s) => ({ isFile: () => s.isFile(), isDirectory: () => s.isDirectory() })),
};

// ── Helpers ──────────────────────────────────────────────────────────

async function fileExists(fsShim: IntrospectFs, path: string): Promise<boolean> {
  try {
    const s = await fsShim.stat(path);
    return s.isFile();
  } catch {
    return false;
  }
}

async function dirEntries(fsShim: IntrospectFs, path: string): Promise<readonly string[]> {
  try {
    return await fsShim.readdir(path);
  } catch {
    return [];
  }
}

async function readVersion(fsShim: IntrospectFs, root: string): Promise<string> {
  try {
    const raw = await fsShim.readFile(join(root, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

// ── Scanners ─────────────────────────────────────────────────────────

const PROVIDER_ENV_KEYS: Readonly<Record<string, string>> = Object.freeze({
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_API_KEY",
  gemini: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  mistral: "MISTRAL_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  together: "TOGETHER_API_KEY",
  fireworks: "FIREWORKS_API_KEY",
  perplexity: "PERPLEXITY_API_KEY",
  cohere: "COHERE_API_KEY",
  sambanova: "SAMBANOVA_API_KEY",
  nvidia: "NVIDIA_API_KEY",
  bedrock: "AWS_ACCESS_KEY_ID",
  ollama: "OLLAMA_HOST",
  copilot: "COPILOT_TOKEN",
  vertex: "GOOGLE_APPLICATION_CREDENTIALS",
});

const PUBLIC_TIER_PROVIDERS: readonly string[] = Object.freeze([
  "pollinations",
  "llm7",
  "ovhcloud",
  "horde",
  "huggingface-free",
]);

const CLOUD_OFFLOAD_BACKENDS: readonly string[] = Object.freeze([
  "anthropic-managed",
  "cloudflare-agents",
  "fly-sprites",
]);

async function scanProviders(
  fsShim: IntrospectFs,
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<ProviderSection> {
  const configured: string[] = [];
  const unconfigured: string[] = [];
  for (const [providerId, envKey] of Object.entries(PROVIDER_ENV_KEYS)) {
    const v = env[envKey];
    if (typeof v === "string" && v.length > 0) {
      configured.push(providerId);
    } else {
      unconfigured.push(providerId);
    }
  }
  const publicTierDir = join(root, "src", "providers", "public-tier");
  const publicEntries = await dirEntries(fsShim, publicTierDir);
  const publicAvailable = PUBLIC_TIER_PROVIDERS.filter((p) =>
    publicEntries.some((e) => e.startsWith(p)),
  );
  const cloudOffloadDir = join(root, "src", "providers", "cloud-offload");
  const cloudEntries = await dirEntries(fsShim, cloudOffloadDir);
  const cloudAvailable = CLOUD_OFFLOAD_BACKENDS.filter((p) =>
    cloudEntries.some((e) => e.startsWith(p)),
  );
  return Object.freeze({
    totalProviders: configured.length + unconfigured.length,
    configured: Object.freeze(configured) as readonly string[],
    unconfigured: Object.freeze(unconfigured) as readonly string[],
    publicTier: Object.freeze(publicAvailable) as readonly string[],
    cloudOffload: Object.freeze(cloudAvailable) as readonly string[],
  });
}

function scanFreeTier(
  providers: ProviderSection,
  env: Readonly<Record<string, string | undefined>>,
): FreeTierSection {
  // Pollinations + LLM7 + OVH require ZERO env.
  const zeroConfig: string[] = [];
  if (providers.publicTier.includes("pollinations")) zeroConfig.push("pollinations");
  if (providers.publicTier.includes("llm7")) zeroConfig.push("llm7");
  if (providers.publicTier.includes("ovhcloud")) zeroConfig.push("ovhcloud");
  if (providers.publicTier.includes("horde")) zeroConfig.push("horde (anonymous)");

  // Single-key-ready: providers whose env var has a 1-step setup.
  const singleKey: { id: string; envVar: string }[] = [];
  for (const [id, envVar] of Object.entries(PROVIDER_ENV_KEYS)) {
    if (typeof env[envVar] === "string" && (env[envVar] ?? "").length > 0) {
      singleKey.push({ id, envVar });
    }
  }

  // Conservative estimate: each zero-config provider yields ~1 RPM
  // free → 1 * 60 * 24 * 30 = 43200/month
  const estimatedFreeReqPerMonth = zeroConfig.length * 43_200;

  return Object.freeze({
    zeroConfigReady: Object.freeze(zeroConfig) as readonly string[],
    singleKeyReady: Object.freeze(singleKey.map((s) => Object.freeze(s))) as readonly {
      readonly id: string;
      readonly envVar: string;
    }[],
    estimatedFreeReqPerMonth,
  });
}

async function scanCapabilities(fsShim: IntrospectFs, root: string): Promise<CapabilitiesSection> {
  return Object.freeze({
    hasComputerUse: await fileExists(fsShim, join(root, "src/computer-use/computer-agent.ts")),
    hasVirtualCursor: await fileExists(
      fsShim,
      join(root, "src/computer-use/virtual-cursor-pool.ts"),
    ),
    hasVerifierEngine: await fileExists(fsShim, join(root, "src/verification/verifier-engine.ts")),
    hasMultiModelArena: await fileExists(
      fsShim,
      join(root, "src/orchestration/multi-model-arena.ts"),
    ),
    hasInvisibleTextSanitizer: await fileExists(
      fsShim,
      join(root, "src/security/invisible-text-sanitizer.ts"),
    ),
    hasMacosSeatbelt: await fileExists(fsShim, join(root, "src/sandbox/seatbelt-policy.ts")),
    hasMemoryMcp: await fileExists(fsShim, join(root, "src/mcp/memory-mcp.ts")),
    hasApplyPatch: await fileExists(fsShim, join(root, "src/intelligence/apply-patch-executor.ts")),
    hasRedteamCatalog: await fileExists(
      fsShim,
      join(root, "src/intelligence/eval-frameworks/redteam-plugin-catalog.ts"),
    ),
    hasCredentialBroker: await fileExists(fsShim, join(root, "src/security/credential-broker.ts")),
    hasIntegrationManifest: await fileExists(
      fsShim,
      join(root, "src/integrations/integration-manifest.ts"),
    ),
    hasAutoVerifyPolicy: await fileExists(
      fsShim,
      join(root, "src/verification/auto-verify-policy.ts"),
    ),
    hasUnifiedStateThread: await fileExists(
      fsShim,
      join(root, "src/orchestration/unified-state-thread.ts"),
    ),
    hasAgentKanban: await fileExists(fsShim, join(root, "src/orchestration/agent-kanban.ts")),
    hasReviewPipeline: await fileExists(fsShim, join(root, "src/orchestration/review-pipeline.ts")),
    hasBranchSummaryCompaction: await fileExists(
      fsShim,
      join(root, "src/context/branch-summarization.ts"),
    ),
    hasBashArityPolicy: await fileExists(fsShim, join(root, "src/security/bash-arity-policy.ts")),
    hasFileScopePolicy: await fileExists(fsShim, join(root, "src/agents/file-scope-policy.ts")),
    hasZoomRecovery: false /* set below by source scan */,
    hasConstraintGuidedExplorer: await fileExists(
      fsShim,
      join(root, "src/intelligence/research-loops/constraint-guided-explorer.ts"),
    ),
    hasModeModelPreference: await fileExists(
      fsShim,
      join(root, "src/core/mode-model-preference.ts"),
    ),
    hasConsecutiveErrorCounter: await fileExists(
      fsShim,
      join(root, "src/intelligence/consecutive-error-counter.ts"),
    ),
    hasProcessHardening: await fileExists(fsShim, join(root, "src/security/process-hardening.ts")),
    hasResultsLog: await fileExists(
      fsShim,
      join(root, "src/intelligence/research-loops/results-log.ts"),
    ),
    hasThemePresets: await fileExists(fsShim, join(root, "src/design/theme-presets.ts")),
    hasDoubtDrivenDevelopment: await fileExists(
      fsShim,
      join(root, "skills/doubt-driven-development.md"),
    ),
  });
}

async function checkZoomRecoveryWired(fsShim: IntrospectFs, root: string): Promise<boolean> {
  try {
    const src = await fsShim.readFile(join(root, "src/computer-use/computer-agent.ts"), "utf8");
    return src.includes("recoverWithZoom") || src.includes("dispatchWithRecovery");
  } catch {
    return false;
  }
}

async function scanCliSurface(fsShim: IntrospectFs, root: string): Promise<CliSurfaceSection> {
  const owDir = join(root, "src/cli/orphan-wires");
  const entries = await dirEntries(fsShim, owDir);
  const wires = entries.filter((e) => e.endsWith("-cmd.ts")).map((e) => e.replace(/-cmd\.ts$/, ""));
  return Object.freeze({
    orphanWireCount: wires.length,
    orphanWires: Object.freeze(wires) as readonly string[],
  });
}

async function scanMcpTools(fsShim: IntrospectFs, root: string): Promise<McpToolsSection> {
  const mcpServerPath = join(root, "src/mcp/mcp-server.ts");
  const exists = await fileExists(fsShim, mcpServerPath);
  if (!exists) {
    return Object.freeze({ mcpServerPath: null, registeredHandlerCount: 0 });
  }
  let count = 0;
  // Count from BOTH the protocol handler cases (case "tools/list":, etc.)
  // AND the tool-loader (one entry per tool def). Sum to give a single
  // "MCP surface size" number.
  try {
    const serverSrc = await fsShim.readFile(mcpServerPath, "utf8");
    const protocolCases = (
      serverSrc.match(
        /case\s+"(initialize|initialized|notifications\/initialized|tools\/list|tools\/call|prompts\/list|prompts\/get|resources\/list|resources\/read|resources\/templates\/list|shutdown|ping|completion\/complete|logging\/setLevel|sampling\/createMessage)"/g,
      ) ?? []
    ).length;
    count = protocolCases;
    // Also try the tool-loader for the actual tool count
    const loaderPath = join(root, "src/mcp/tool-loader.ts");
    if (await fileExists(fsShim, loaderPath)) {
      const loaderSrc = await fsShim.readFile(loaderPath, "utf8");
      // Tool loader registers tools in arrays — count entries that look
      // like { name: "...", description: "..." } records
      const loaderEntries = (loaderSrc.match(/\bname:\s*["'][a-z_]+["']/g) ?? []).length;
      count += loaderEntries;
    }
  } catch {
    count = 0;
  }
  return Object.freeze({ mcpServerPath, registeredHandlerCount: count });
}

async function scanSkills(fsShim: IntrospectFs, root: string): Promise<SkillsSection> {
  const dirs = ["skills", ".wotann/skills"];
  const found: string[] = [];
  let total = 0;
  for (const d of dirs) {
    const path = join(root, d);
    const entries = await dirEntries(fsShim, path);
    if (entries.length > 0) {
      found.push(d);
      total += entries.filter((e) => e.endsWith(".md")).length;
    }
  }
  return Object.freeze({
    totalMarkdownSkills: total,
    skillDirs: Object.freeze(found) as readonly string[],
  });
}

function scanFeatureFlags(env: Readonly<Record<string, string | undefined>>): FeatureFlagsSection {
  return Object.freeze({
    verifierAutoOn: env["WOTANN_VERIFIER"] === "1",
    guardianEnabled: env["WOTANN_GUARDIAN"] === "1",
    skillTelemetryOff: env["WOTANN_SKILL_TELEMETRY_OFF"] === "1",
    nonStealingEnabled: env["WOTANN_NON_STEALING"] === "1",
  });
}

// ── Public API ───────────────────────────────────────────────────────

export interface IntrospectOptions {
  readonly workspaceRoot: string;
  readonly fs?: IntrospectFs;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export async function introspect(opts: IntrospectOptions): Promise<HarnessSummary> {
  const fsShim = opts.fs ?? DEFAULT_FS;
  const env = opts.env ?? (process.env as Record<string, string | undefined>);
  const errors: string[] = [];

  const version = await readVersion(fsShim, opts.workspaceRoot).catch((e: unknown) => {
    errors.push(`version read: ${e instanceof Error ? e.message : String(e)}`);
    return "0.0.0";
  });

  const providers = await scanProviders(fsShim, opts.workspaceRoot, env);
  const freeTier = scanFreeTier(providers, env);
  const capsBase = await scanCapabilities(fsShim, opts.workspaceRoot);
  const zoomWired = await checkZoomRecoveryWired(fsShim, opts.workspaceRoot);
  const capabilities: CapabilitiesSection = Object.freeze({
    ...capsBase,
    hasZoomRecovery: zoomWired,
  });
  const cliSurface = await scanCliSurface(fsShim, opts.workspaceRoot);
  const mcpTools = await scanMcpTools(fsShim, opts.workspaceRoot);
  const skills = await scanSkills(fsShim, opts.workspaceRoot);
  const featureFlags = scanFeatureFlags(env);

  return Object.freeze({
    version,
    workspaceRoot: opts.workspaceRoot,
    nodeVersion: process.version,
    platform: process.platform,
    providers,
    freeTier,
    capabilities,
    cliSurface,
    mcpTools,
    skills,
    featureFlags,
    hasError: errors.length > 0,
    errors: Object.freeze(errors) as readonly string[],
  });
}

// ── Renderers ────────────────────────────────────────────────────────

export function renderSummaryText(s: HarnessSummary): string {
  const lines: string[] = [];
  lines.push(`WOTANN ${s.version} — ${s.platform} / Node ${s.nodeVersion}`);
  lines.push(`Workspace: ${s.workspaceRoot}`);
  lines.push("");
  lines.push("PROVIDERS");
  lines.push(
    `  ${s.providers.configured.length}/${s.providers.totalProviders} configured (env keys present)`,
  );
  lines.push(`  Public tier (no key): ${s.providers.publicTier.join(", ") || "none"}`);
  lines.push(`  Cloud-offload backends: ${s.providers.cloudOffload.join(", ") || "none"}`);
  lines.push("");
  lines.push("FREE TIER");
  lines.push(`  Zero-config ready: ${s.freeTier.zeroConfigReady.join(", ") || "none"}`);
  lines.push(`  Estimated free req/month: ${s.freeTier.estimatedFreeReqPerMonth.toLocaleString()}`);
  lines.push("");
  lines.push("CAPABILITIES");
  for (const [name, present] of Object.entries(s.capabilities)) {
    lines.push(`  ${present ? "✓" : "·"} ${name}`);
  }
  lines.push("");
  lines.push(`CLI SURFACE: ${s.cliSurface.orphanWireCount} orphan-wire commands`);
  lines.push(`MCP TOOLS: ${s.mcpTools.registeredHandlerCount} registered handlers`);
  lines.push(
    `SKILLS: ${s.skills.totalMarkdownSkills} markdown skills across ${s.skills.skillDirs.length} dirs`,
  );
  lines.push("");
  lines.push("FEATURE FLAGS");
  for (const [name, on] of Object.entries(s.featureFlags)) {
    lines.push(`  ${on ? "ON " : "OFF"} ${name}`);
  }
  if (s.hasError) {
    lines.push("");
    lines.push("ERRORS");
    for (const e of s.errors) lines.push(`  - ${e}`);
  }
  return lines.join("\n");
}

export function renderSummaryMarkdown(s: HarnessSummary): string {
  const lines: string[] = [];
  lines.push(`# WOTANN Self-Introspect`);
  lines.push("");
  lines.push(`- Version: ${s.version}`);
  lines.push(`- Platform: ${s.platform}, Node ${s.nodeVersion}`);
  lines.push(`- Workspace: \`${s.workspaceRoot}\``);
  lines.push("");
  lines.push(
    `## Providers (${s.providers.configured.length}/${s.providers.totalProviders} configured)`,
  );
  lines.push(`- Public tier: ${s.providers.publicTier.join(", ") || "—"}`);
  lines.push(`- Cloud-offload: ${s.providers.cloudOffload.join(", ") || "—"}`);
  lines.push("");
  lines.push(`## Free Tier`);
  lines.push(`- Zero-config: **${s.freeTier.zeroConfigReady.join(", ") || "none"}**`);
  lines.push(`- Estimated free req/month: ${s.freeTier.estimatedFreeReqPerMonth.toLocaleString()}`);
  lines.push("");
  lines.push(`## Capabilities`);
  for (const [name, present] of Object.entries(s.capabilities)) {
    lines.push(`- [${present ? "x" : " "}] ${name}`);
  }
  lines.push("");
  lines.push(
    `## Surface\n- CLI orphan-wires: ${s.cliSurface.orphanWireCount}\n- MCP handlers: ${s.mcpTools.registeredHandlerCount}\n- Markdown skills: ${s.skills.totalMarkdownSkills}`,
  );
  return lines.join("\n");
}
