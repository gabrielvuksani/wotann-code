/**
 * `wotann login` — unified provider authentication.
 *
 * Supports provider auth flows:
 * 1. Anthropic: delegates to `claude login` (subscription) OR direct OAuth (API)
 * 2. Codex/ChatGPT: PKCE browser flow via auth.openai.com, stores to ~/.codex/auth.json
 * 3. GitHub Copilot: device code flow (shows code, user enters in browser)
 * 4. Gemini: opens browser to AI Studio API key page (user copies key)
 * 5. Ollama: no login needed — verifies server and suggests models
 * 6. OpenAI-compatible API providers: env var check + instructions
 *
 * PORT FALLBACK: If the OAuth callback port is taken (18920-18930),
 * the browser flow falls back to device code flow automatically.
 */

import { existsSync, mkdirSync, chmodSync } from "node:fs";
import { writeFileAtomic } from "./../utils/atomic-io.js";
import { join } from "node:path";
import { homedir } from "node:os";
import { resolveWotannHome, resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import chalk from "chalk";
import { runDeviceCodeFlow, getGitHubDeviceCodeConfig } from "./oauth-server.js";
import {
  type AuthMode,
  type AuthModeConfig,
  createAuthModeConfig,
  refuseReasonForMode,
  bannerLabelForMode,
} from "./auth-mode.js";
import { PROVIDER_SPECS, type ProviderSpec } from "../providers/provider-service.js";
import { claudeBinary } from "../utils/platform.js";
import { persistSubscriptionOptIn } from "../claude/hardening/feature-flag.js";
import { nodeToolBinary } from "../utils/platform.js";

export type LoginProvider = string;

export interface LoginResult {
  readonly provider: LoginProvider;
  readonly success: boolean;
  readonly message: string;
  readonly method: string;
}

/**
 * --mode parameter accepted by `wotann login`. Maps directly onto
 * AuthMode minus a third "ask" sentinel for the interactive prompt.
 * Per V9 SB-07 dual-auth: personal = OAuth-via-CC, business = API key.
 */
export type LoginModeArg = "personal" | "business";

/**
 * Path on disk where the AuthModeConfig is persisted. Single source
 * of truth — exported so tests can stub `homedir()` and assert path.
 */
export const AUTH_MODE_CONFIG_PATH = resolveWotannHomeSubdir("auth-mode.json");

/**
 * Persist an AuthModeConfig to ~/.wotann/auth-mode.json with mode-0600
 * perms (user-only read/write). Centralised so the wizard + the CLI
 * verb call the same write path.
 *
 * Returns the absolute path written to so callers can log it.
 */
export function persistAuthModeConfig(
  config: AuthModeConfig,
  configPath: string = AUTH_MODE_CONFIG_PATH,
): string {
  const dir = join(configPath, "..");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // Wave 6.5-UU (H-22) — auth config holds the active mode + provider
  // selection. writeFileAtomic survives crashes mid-write.
  writeFileAtomic(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  // Defensive chmod — writeFileSync's mode arg only applies on file
  // *creation*, so an overwrite of an existing file with looser perms
  // would silently keep the looser bits. Re-set explicitly.
  try {
    chmodSync(configPath, 0o600);
  } catch {
    // chmod can fail on Windows or odd FS — non-fatal; file is still written.
  }
  return configPath;
}

/**
 * Detect whether Anthropic Claude Code OAuth credentials are present.
 * Looks for ~/.claude/.credentials.json which is what the official
 * Claude Code CLI writes after `claude login`. Pure read — no probe
 * to Anthropic's servers.
 */
function hasClaudeCliCreds(): boolean {
  return existsSync(join(homedir(), ".claude", ".credentials.json"));
}

/**
 * Detect whether the user has a real ANTHROPIC_API_KEY in env. Used
 * by the dual-auth gate — business mode requires this; OAuth alone
 * is not enough since 2026-01-09.
 */
function hasAnthropicApiKey(env: NodeJS.ProcessEnv = process.env): boolean {
  const key = env["ANTHROPIC_API_KEY"];
  return typeof key === "string" && key.trim().length > 0;
}

/**
 * Run the dual-auth gate before we touch any provider login. Returns
 * { ok: true } when the user's chosen mode is compatible with their
 * available creds, or { ok: false, reason } when business mode was
 * picked with no API key (the policy-rejected combo).
 */
export function checkAuthModeGate(opts: {
  readonly mode: AuthMode;
  readonly env?: NodeJS.ProcessEnv;
}): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const env = opts.env ?? process.env;
  const reason = refuseReasonForMode({
    mode: opts.mode,
    hasClaudeCliCreds: hasClaudeCliCreds(),
    hasAnthropicApiKey: hasAnthropicApiKey(env),
  });
  if (reason !== null) return { ok: false, reason };
  return { ok: true };
}

/**
 * Convert the CLI-flag form ("personal" | "business") into the
 * canonical AuthMode used everywhere else. Kept as a pure function
 * so tests don't need to mount commander.
 */
export function authModeFromCliArg(arg: LoginModeArg): AuthMode {
  return arg === "personal" ? "personal-oauth" : "business-api-key";
}

// ── Anthropic Login ────────────────────────────────────────

async function loginAnthropic(): Promise<LoginResult> {
  // Only path: delegate to Claude Code CLI. Per V9 T0.1, WOTANN must not
  // hold its own copy of a Claude subscription OAuth token — the `claude`
  // binary is the credential holder, WOTANN just invokes it.
  try {
    const { execFileSync } = await import("node:child_process");
    try {
      // HIGH-1 audit fix: bare "claude" ENOENTs on Windows (claude.cmd shim).
      const claudeBin = claudeBinary();
      execFileSync(claudeBin, ["--version"], { stdio: "pipe", timeout: 5000 });
      console.log(chalk.dim("  Found Claude Code CLI. Delegating login..."));
      execFileSync(claudeBin, ["login"], { stdio: "inherit", timeout: 120_000 });
      // EXPLICIT consent: the user just ran `wotann login anthropic`
      // and completed `claude login`. Enable the sanctioned Claude
      // Agent SDK bridge for them (the analog of ~/.wotann/
      // codex.optin.json) — without this the user is logged into
      // Claude Code but WOTANN never actually uses the subscription
      // (the bridge is OFF by default; honest no-silent-activation).
      // Anthropic officially re-allows third-party harnesses on Claude
      // subscriptions via the Agent SDK; from 2026-06-15 that usage
      // draws a separate Agent SDK credit (Pro $20 / Max 5x $100 /
      // Max 20x $200) — informational, NOT a functional gate (it
      // works today on the regular subscription pool).
      persistSubscriptionOptIn(true);
      return {
        provider: "anthropic",
        success: true,
        message:
          "Logged in via Claude Code CLI; Claude subscription enabled in WOTANN " +
          "(via the official Agent SDK bridge). From 2026-06-15 this draws your " +
          "plan's Agent SDK credit; it works today on your subscription. Disable " +
          "anytime with WOTANN_SUBSCRIPTION_SDK_ENABLED=0.",
        method: "cli-delegation",
      };
    } catch {
      // Claude CLI not installed — fall through to API-key instructions.
    }
  } catch {
    // Module import failed — fall through.
  }

  // CLI unavailable: print actionable instructions. Subscription auth
  // requires the Claude CLI (WOTANN cannot legally hold a Claude Pro/Max
  // OAuth token itself); pay-per-token auth uses ANTHROPIC_API_KEY.
  console.log(chalk.dim("\n  Claude Code CLI not found."));
  console.log(chalk.dim("  For your Claude Max/Pro subscription, install the CLI:"));
  console.log(chalk.dim("    npm i -g @anthropic-ai/claude-code"));
  console.log(chalk.dim("    claude login"));
  console.log(chalk.dim("    wotann login anthropic   # re-run after install\n"));
  console.log(chalk.dim("  For pay-per-token access, set your API key manually:"));
  console.log(chalk.dim("    export ANTHROPIC_API_KEY=sk-ant-..."));
  console.log(chalk.dim("    (get a key at https://console.anthropic.com/settings/keys)\n"));

  return {
    provider: "anthropic",
    success: false,
    message:
      "Install Claude Code CLI (npm i -g @anthropic-ai/claude-code) for subscription access, or set ANTHROPIC_API_KEY for pay-per-token.",
    method: "manual",
  };
}

// ── Codex/ChatGPT Login ────────────────────────────────────

async function loginCodex(): Promise<LoginResult> {
  // Only path: delegate to Codex CLI. Per V9 T0.2, WOTANN no longer runs
  // its own PKCE flow against auth.openai.com with Codex CLI's public
  // client_id — that would masquerade as the official CLI. The Codex
  // CLI is the legitimate credential holder.
  console.log(chalk.dim("  Delegating to Codex CLI...\n"));
  console.log(chalk.dim("  This uses your ChatGPT Plus/Pro/Team subscription."));
  console.log(
    chalk.dim("  Codex models (codexplan, codexspark) require a ChatGPT subscription.\n"),
  );

  try {
    const { execFileSync } = await import("node:child_process");
    execFileSync(nodeToolBinary("npx"), ["@openai/codex", "login"], {
      stdio: "inherit",
      timeout: 180_000,
    });
    // Record EXPLICIT opt-in. discoverProviders() consults the Codex
    // CLI's own ~/.codex/auth.json ONLY when this marker exists — so a
    // stray auth.json from unrelated Codex-CLI use never silently
    // registers a ChatGPT-subscription provider (user directive
    // 2026-05-18). Using the official OpenAI OAuth login like this is
    // sanctioned for personal development use.
    const wotannHome = resolveWotannHome();
    if (!existsSync(wotannHome)) mkdirSync(wotannHome, { recursive: true });
    writeFileAtomic(
      resolveWotannHomeSubdir("codex.optin.json"),
      JSON.stringify({ optedInAt: new Date().toISOString(), via: "wotann login codex" }, null, 2),
      { mode: 0o600 },
    );
    return {
      provider: "codex",
      success: true,
      message:
        "Authenticated via Codex CLI (personal use). Tokens stay in the CLI's " +
        "~/.codex/auth.json; WOTANN recorded your explicit opt-in at " +
        "~/.wotann/codex.optin.json.",
      method: "cli-delegation",
    };
  } catch {
    console.log(chalk.dim("\n  Codex CLI delegation failed."));
    console.log(chalk.dim("  Install and run the Codex CLI directly:"));
    console.log(chalk.dim("    npm i -g @openai/codex"));
    console.log(chalk.dim("    codex login"));
    console.log(chalk.dim("    wotann login codex   # re-run after login\n"));

    return {
      provider: "codex",
      success: false,
      message:
        "Install and run: npm i -g @openai/codex && codex login. WOTANN detects existing ~/.codex/auth.json.",
      method: "manual",
    };
  }
}

// ── GitHub Copilot Login ───────────────────────────────────

async function loginCopilot(): Promise<LoginResult> {
  console.log(chalk.dim("  Starting GitHub device code flow...\n"));
  console.log(chalk.dim("  This uses your GitHub Copilot subscription."));
  console.log(chalk.dim("  Free: GPT-4.1-mini, Claude 3.5 Haiku (2K completions/mo)"));
  console.log(chalk.dim("  Pro ($10/mo): GPT-4.1, Claude Sonnet 4, Gemini 2.5 Pro"));
  console.log(chalk.dim("  Pro+ ($39/mo): GPT-5, Claude Opus 4, o3, unlimited\n"));

  const config = getGitHubDeviceCodeConfig();

  const result = await runDeviceCodeFlow(config, (response) => {
    console.log();
    console.log(chalk.bold("  Enter this code at GitHub:"));
    console.log(chalk.cyan(`  ${response.userCode}`));
    console.log(chalk.dim(`  URL: ${response.verificationUri}`));
    console.log(chalk.dim("  Waiting for authorization..."));
    console.log();
  });

  if (!result.success || !result.tokens) {
    return {
      provider: "copilot",
      success: false,
      message: result.error ?? "Device code flow failed. Try: export GH_TOKEN=$(gh auth token)",
      method: "device-code",
    };
  }

  // Save the token for use as GH_TOKEN
  const wotannConfigDir = resolveWotannHome();
  if (!existsSync(wotannConfigDir)) mkdirSync(wotannConfigDir, { recursive: true });

  const tokenData = {
    provider: "copilot",
    token: result.tokens.accessToken,
    refresh_token: result.tokens.refreshToken,
    expires_in: result.tokens.expiresIn,
    scope: result.tokens.scope,
    saved_at: new Date().toISOString(),
  };

  // Wave 6.5-UU (H-22) — Copilot OAuth tokens. Atomic write so a crash
  // mid-write doesn't leave the user with a corrupt token file (forcing
  // a full re-auth instead of a normal session restart).
  writeFileAtomic(join(wotannConfigDir, "copilot-token.json"), JSON.stringify(tokenData, null, 2), {
    mode: 0o600,
  });

  return {
    provider: "copilot",
    success: true,
    message: "GitHub Copilot authenticated. Token saved to ~/.wotann/copilot-token.json",
    method: "device-code",
  };
}

// ── Gemini Login ───────────────────────────────────────────

async function loginGemini(): Promise<LoginResult> {
  console.log(chalk.dim("  Opening Google AI Studio for API key...\n"));
  console.log(chalk.dim("  Gemini has a generous free tier:"));
  console.log(chalk.dim("  - Flash: 1.5M tokens/day, 1000 RPM"));
  console.log(chalk.dim("  - Pro: 50 requests/day (free), unlimited with billing\n"));

  const { execFileSync } = await import("node:child_process");
  const { urlOpener } = await import("../utils/platform.js");

  const url = "https://aistudio.google.com/app/apikey";
  try {
    const opener = urlOpener(url);
    execFileSync(opener.file, [...opener.argv], { stdio: "pipe" });
  } catch {
    console.log(chalk.dim(`  Open this URL: ${url}`));
  }

  console.log(chalk.bold("  Get your free API key from Google AI Studio."));
  console.log(chalk.dim("  Then set it: export GEMINI_API_KEY=<your-key>"));
  console.log(chalk.dim("  Or add to .wotann/config.yaml:\n"));
  console.log(chalk.dim("  providers:"));
  console.log(chalk.dim("    gemini:"));
  console.log(chalk.dim("      enabled: true"));
  console.log(chalk.dim("      apiKey: AI...\n"));

  return {
    provider: "gemini",
    success: true,
    message: "Opened AI Studio. Set GEMINI_API_KEY after getting your key.",
    method: "manual",
  };
}

async function openSetupUrl(url: string): Promise<void> {
  const { execFileSync } = await import("node:child_process");
  const { urlOpener } = await import("../utils/platform.js");

  try {
    const opener = urlOpener(url);
    execFileSync(opener.file, [...opener.argv], { stdio: "pipe" });
  } catch {
    console.log(chalk.dim(`  Open this URL: ${url}`));
  }
}

function providerEnvHint(spec: ProviderSpec): string {
  const primary = spec.envKeys[0];
  if (!primary) return "No API key is required for this provider.";
  return `export ${primary}=<your-key>`;
}

async function loginApiKeyProvider(provider: string): Promise<LoginResult> {
  const spec = PROVIDER_SPECS.find((candidate) => candidate.id === provider);
  if (!spec) {
    return {
      provider,
      success: false,
      message: `Unknown provider: ${provider}. Available: ${PROVIDER_SPECS.map((p) => p.id).join(", ")}`,
      method: "none",
    };
  }

  const configuredKey = spec.envKeys.find((key) => {
    const value = process.env[key];
    return typeof value === "string" && value.trim().length > 0;
  });
  if (configuredKey) {
    return {
      provider,
      success: true,
      message: `${configuredKey} is already set for ${spec.name}.`,
      method: "env-var",
    };
  }

  console.log(chalk.bold(`  Set up ${spec.name}:`));
  console.log(chalk.dim(`  ${providerEnvHint(spec)}`));
  if (spec.docsUrl) {
    console.log(chalk.dim(`  Get a key: ${spec.docsUrl}`));
    await openSetupUrl(spec.docsUrl);
  }
  console.log(chalk.dim("  Or add it in the desktop/iOS Provider Settings screen.\n"));

  return {
    provider,
    success: false,
    message: `${spec.name} is not configured. ${providerEnvHint(spec)}`,
    method: "manual",
  };
}

// ── Ollama Check ───────────────────────────────────────────

async function loginOllama(): Promise<LoginResult> {
  console.log(chalk.dim("  Checking Ollama status...\n"));

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const { ollamaUrl } = await import("../providers/ollama-host.js");
    const response = await fetch(ollamaUrl("/api/tags"), { signal: controller.signal });
    clearTimeout(timeout);

    if (response.ok) {
      const data = (await response.json()) as {
        models?: readonly { name: string; size: number }[];
      };
      const models = data.models ?? [];
      const modelCount = models.length;

      console.log(chalk.green(`  Ollama is running with ${modelCount} model(s):`));
      for (const m of models.slice(0, 10)) {
        const sizeGB = (m.size / 1e9).toFixed(1);
        console.log(chalk.dim(`    - ${m.name} (${sizeGB}GB)`));
      }

      if (modelCount === 0) {
        console.log(chalk.yellow("\n  No models installed. Recommended for coding:"));
        console.log(
          chalk.dim("    ollama pull qwen3-coder-next    # 80B MoE, best coding (18GB VRAM)"),
        );
        console.log(
          chalk.dim("    ollama pull qwen3.5:27b         # multimodal, 256K context (20GB)"),
        );
        console.log(chalk.dim("    ollama pull devstral:24b         # fast coding agent (16GB)"));
        console.log(chalk.dim("    ollama pull qwen3-coder:7b       # entry level (5GB)"));
      }

      return {
        provider: "ollama",
        success: true,
        message: `Ollama is running with ${modelCount} model(s). No login needed.`,
        method: "local-check",
      };
    }
  } catch {
    // Not running
  }

  console.log(chalk.yellow("  Ollama is not running."));
  console.log(chalk.dim("\n  Install:  https://ollama.ai"));
  console.log(chalk.dim("  Start:    ollama serve"));
  console.log(chalk.dim("  Pull:     ollama pull qwen3-coder-next"));
  console.log(chalk.dim("  Verify:   ollama list\n"));

  return {
    provider: "ollama",
    success: false,
    message:
      "Ollama is not running. Install from https://ollama.ai, then: ollama serve && ollama pull qwen3-coder-next",
    method: "local-check",
  };
}

// ── OpenAI API Key ─────────────────────────────────────────

async function loginOpenAI(): Promise<LoginResult> {
  if (process.env["OPENAI_API_KEY"]) {
    return {
      provider: "openai",
      success: true,
      message: "OPENAI_API_KEY is already set.",
      method: "env-var",
    };
  }

  console.log(chalk.bold("  Set your OpenAI API key:"));
  console.log(chalk.dim("  export OPENAI_API_KEY=sk-..."));
  console.log(chalk.dim("  Get a key at: https://platform.openai.com/api-keys"));
  console.log(chalk.dim("  Note: OpenAI API models (GPT-5.x, o-series) require API billing."));
  console.log(chalk.dim("  For ChatGPT subscription models (Codex), use: wotann login codex\n"));

  return {
    provider: "openai",
    success: false,
    message: "OPENAI_API_KEY not set. Set it in your shell profile.",
    method: "manual",
  };
}

// ── Unified Login Command ──────────────────────────────────

export interface RunLoginOptions {
  /**
   * Dual-auth mode the user picked via `--mode personal|business`.
   * Omitted → interactive prompt (or inferred from invocation flag).
   * Per V9 SB-07: no silent default — we'd rather refuse than guess.
   */
  readonly mode?: LoginModeArg;
}

export async function runLogin(provider?: string, options: RunLoginOptions = {}): Promise<void> {
  console.log(chalk.bold("\nWOTANN Login\n"));

  // ── SB-07 dual-auth gate ────────────────────────────────
  // If the user passed --mode, persist it BEFORE any provider login.
  // This ensures business-mode rejection happens up front rather than
  // halfway through a CLI-delegation flow.
  if (options.mode) {
    const mode = authModeFromCliArg(options.mode);
    const gate = checkAuthModeGate({ mode });
    if (!gate.ok) {
      console.log(chalk.red("  Cannot proceed in business mode:"));
      console.log(chalk.yellow(`  ${gate.reason}\n`));
      // Do not persist a mode the user couldn't actually use.
      return;
    }

    const config = createAuthModeConfig({ mode, userAcknowledgedTos: true });
    const written = persistAuthModeConfig(config);
    console.log(chalk.green(`  Auth mode set to: ${bannerLabelForMode(mode)}`));
    console.log(chalk.dim(`  Saved to ${written} (mode 0600)\n`));

    if (mode === "personal-oauth") {
      // QB#1 honest one-line warning — no vendor-biased silent fallback.
      console.log(
        chalk.yellow("  WARNING: personal-oauth mode is for personal experimentation only."),
      );
      console.log(
        chalk.dim("  Anthropic rejects non-Claude-Code OAuth tokens server-side since 2026-01-09."),
      );
      console.log(
        chalk.dim("  For products/business use --mode business with an ANTHROPIC_API_KEY.\n"),
      );
    }
  }

  if (provider) {
    const result = await loginSingleProvider(provider as LoginProvider);
    printLoginResult(result);
    return;
  }

  // Interactive: show the unified ProviderService registry, not a stale
  // hardcoded subset. This keeps NVIDIA, HuggingFace, OpenRouter, Copilot,
  // and future OpenAI-compatible providers visible in every auth surface.
  const providers = PROVIDER_SPECS.map((spec) => ({
    name: spec.id,
    label: spec.name,
    cost:
      spec.tier === "local"
        ? "free / local"
        : spec.tier === "free"
          ? "free"
          : spec.supportedMethods.includes("subscription")
            ? "subscription"
            : "API key",
  }));

  console.log(chalk.dim("  Select a provider to authenticate:\n"));
  for (let i = 0; i < providers.length; i++) {
    const p = providers[i];
    if (p) console.log(`  ${chalk.cyan(`${i + 1}`)}. ${p.label} ${chalk.dim(`[${p.cost}]`)}`);
  }
  console.log();
  console.log(chalk.dim("  Usage: wotann login <provider>"));
  console.log(chalk.dim("  Example: wotann login anthropic"));
  console.log(chalk.dim("           wotann login codex"));
  console.log(chalk.dim("           wotann login copilot"));
  console.log(chalk.dim("           wotann login gemini"));
  console.log(chalk.dim("           wotann login ollama"));
  console.log(chalk.dim("           wotann login nvidia"));
  console.log(chalk.dim("           wotann login huggingface\n"));
}

async function loginSingleProvider(provider: LoginProvider): Promise<LoginResult> {
  switch (provider) {
    case "anthropic":
      return loginAnthropic();
    case "codex":
      return loginCodex();
    case "copilot":
      return loginCopilot();
    case "gemini":
      return loginGemini();
    case "ollama":
      return loginOllama();
    case "openai":
      return loginOpenAI();
    default:
      return loginApiKeyProvider(provider);
  }
}

function printLoginResult(result: LoginResult): void {
  const icon = result.success ? chalk.green("ok") : chalk.red("--");
  const msg = result.success ? chalk.green(result.message) : chalk.yellow(result.message);
  console.log(`  ${icon} ${msg}\n`);
}
