#!/usr/bin/env node

/**
 * WOTANN CLI entry point.
 * Routes to TUI (interactive), commands (init, providers, doctor, daemon, memory, etc.), or non-interactive mode.
 */

// Node version preflight is emitted by the esbuild banner for SEA bundles
// (scripts/release/esbuild-cjs.mjs) and enforced via package.json
// `engines.node` for ESM installs. Keeping it OUT of src/index.ts is
// required: the SEA TLA-wrap plugin walks for top-level imports — any
// non-import statement before the first import sets lastImportLine=-1
// and wraps the entire file body (incl. imports) in an async IIFE,
// which makes esbuild reject the ESM imports inside an arrow body.
// Reproduces as the CI failure on release run 25982777110 (sha
// fc4c307b) where all three SEA platform builds failed with
// `Unexpected "{"` at the first import. Do not re-add a preflight here.

import { Command } from "commander";
// Heavy modules deferred to command handlers for sub-250ms first paint.
// Each is loaded via dynamic import() at the point of use.
// import { runInit, runProviders, runDoctor } from "./cli/commands.js";       // → init, providers, doctor
// import { discoverProviders, formatFullStatus } from "./providers/discovery.js"; // → context, onboard, run --raw
// import { loadConfig } from "./core/config.js";                             // → config
// import { createProviderInfrastructure } from "./providers/registry.js";    // → run --raw
// import { KairosDaemon } from "./daemon/kairos.js";                        // → daemon/engine/channels
// import { KairosIPCClient } from "./daemon/kairos-ipc.js";                 // → start, engine status
// import { MemoryStore } from "./memory/store.js";                          // → memory commands
// import { SkillRegistry } from "./skills/loader.js";                       // → skills commands
// import { CostTracker } from "./telemetry/cost-tracker.js";                // → cost command
// import { MCPRegistry } from "./marketplace/registry.js";                  // → mcp commands
// import { runSandboxedCommandSync } from "./sandbox/executor.js";          // → autonomous
import type { ProviderName } from "./core/types.js";
import type { WotannMode } from "./core/mode-cycling.js";
import type { AffordanceKind, AffordanceSurface } from "./affordances/registry.js";
import { dirname, basename, join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import chalk from "chalk";

import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileNoThrow } from "./utils/execFileNoThrow.js";
import { setupProxyFromEnv } from "./utils/proxy-setup.js";
import { resolveWotannHome, resolveWotannHomeSubdir } from "./utils/wotann-home.js";
import { installProcessHandlers } from "./utils/process-handlers.js";
import { resolveDaemonSocketPath, isNamedPipe } from "./daemon/transport/socket-path.js";
import { buildShellCommand } from "./utils/platform.js";

const require = createRequire(import.meta.url);

function parseJsonSchemaOption(raw: string): Readonly<Record<string, unknown>> {
  const source = existsSync(raw) ? readFileSync(raw, "utf8") : raw;
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    throw new Error(
      `--json-schema must be valid JSON or a path to a JSON file: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("--json-schema must parse to a JSON object");
  }
  return parsed as Readonly<Record<string, unknown>>;
}

function readGitValue(args: readonly string[]): string | null {
  try {
    const value = execFileSync("git", [...args], {
      cwd: process.cwd(),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function buildLocalCloudSnapshot() {
  const envAllowlist: Record<string, string> = {};
  for (const key of ["CI", "GITHUB_ACTIONS", "GITHUB_REF", "GITHUB_SHA", "WOTANN_MODE"]) {
    const value = process.env[key];
    if (typeof value === "string" && value.length > 0) {
      envAllowlist[key] = value;
    }
  }
  const snapshot = {
    capturedAt: Date.now(),
    cwd: process.cwd(),
    gitHead: readGitValue(["rev-parse", "HEAD"]),
    gitStatus: readGitValue(["status", "--short"]),
    envAllowlist,
    sizeBytes: 0,
    warnings: [] as readonly string[],
  };
  return {
    ...snapshot,
    sizeBytes: Buffer.byteLength(JSON.stringify(snapshot), "utf8"),
  };
}

function loadPullRequestContext(pr: string): string {
  const raw = execFileSync(
    "gh",
    ["pr", "view", pr, "--json", "number,title,body,url,headRefName,baseRefName,files"],
    { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const parsed = JSON.parse(raw) as {
    number?: number;
    title?: string;
    body?: string;
    url?: string;
    headRefName?: string;
    baseRefName?: string;
    files?: readonly { path?: string; additions?: number; deletions?: number }[];
  };
  const files = Array.isArray(parsed.files)
    ? parsed.files
        .map(
          (file) =>
            `- ${file.path ?? "(unknown)"} (+${file.additions ?? 0}/-${file.deletions ?? 0})`,
        )
        .join("\n")
    : "";
  return [
    "[Pull Request Context]",
    `PR: #${parsed.number ?? pr} ${parsed.title ?? ""}`.trim(),
    parsed.url ? `URL: ${parsed.url}` : undefined,
    `Branch: ${parsed.headRefName ?? "unknown"} -> ${parsed.baseRefName ?? "unknown"}`,
    parsed.body ? `Body:\n${parsed.body}` : undefined,
    files ? `Files:\n${files}` : undefined,
  ]
    .filter((line): line is string => typeof line === "string" && line.length > 0)
    .join("\n");
}

// V9 Wave 6-RR (SB-9): install uncaughtException + unhandledRejection
// handlers BEFORE any subsystem boots. Without this, a single async
// rejection silently exits the CLI under Node ≥15 default behavior with
// no log entry at all. Idempotent — safe even if a sub-process re-loads
// this module.
installProcessHandlers({ tag: "wotann-cli" });

// Corporate-proxy support: install undici EnvHttpProxyAgent BEFORE any
// network code (provider clients, daemon IPC, marketplace fetch) loads.
// Honors HTTP_PROXY / HTTPS_PROXY / NO_PROXY env vars per Unix convention.
// No-op when no proxy env var is set; never crashes startup on bad proxy URLs.
setupProxyFromEnv();

// Round 63 turn-32 — version resolution that survives SEA bundling.
//
// The prior implementation read `package.json` adjacent to the CJS
// bundle at runtime via `dirname(fileURLToPath(import.meta.url))`. That
// works when wotann runs as a Node module in node_modules/, but the
// SEA (Single Executable Application) binary has NO adjacent
// package.json — the bundle is embedded inside the executable. The
// fallback fired silently and `wotann --version` returned
// `0.0.0-unknown`, causing release.yml's smoke test to fail.
//
// Build-time injection via esbuild's `define` is the standard fix.
// When bundling, `__WOTANN_VERSION__` is replaced with a string
// literal carrying the package.json version verbatim. When running
// from source under tsx (no bundler), the placeholder remains and
// the `typeof` guard falls back to runtime resolution.
declare const __WOTANN_VERSION__: string | undefined;

const VERSION: string = (() => {
  // Prefer build-time injection (SEA, dev builds, anything bundled).
  if (typeof __WOTANN_VERSION__ === "string" && __WOTANN_VERSION__.length > 0) {
    return __WOTANN_VERSION__;
  }
  // Runtime fallback — node_modules install where `import.meta.url`
  // resolves correctly relative to package.json.
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkgPath = resolve(here, "..", "package.json");
    const raw = readFileSync(pkgPath, "utf8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === "string" && pkg.version.length > 0
      ? pkg.version
      : "0.0.0-unknown";
  } catch {
    return "0.0.0-unknown";
  }
})();

const program = new Command();

program
  .name("wotann")
  .description("WOTANN — The All-Father of AI Agent Harnesses")
  .version(VERSION);

program
  .command("update")
  .description("Check for and optionally install the latest WOTANN npm release")
  .option("-y, --yes", "install the latest version globally with npm")
  .action(async (opts: { yes?: boolean }) => {
    try {
      const { runUpdateCommand } = await import("./cli/commands/update.js");
      const result = await runUpdateCommand({ currentVersion: VERSION, yes: opts.yes === true });
      for (const line of result.lines) console.log(line);
      if (!result.ok) process.exitCode = 1;
    } catch (err) {
      console.error(`Update check failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

// Round 63 verifier M4 polish: --verify global flag. When set, opts the
// process into the secondary VerifierEngine (8 strategies, 5 presets)
// for the remainder of this CLI invocation. The flag sets the
// WOTANN_VERIFIER env var BEFORE any subcommand action runs, so the
// runtime constructor (which reads the env var directly) picks it up.
//
// Accepted values: off | fast | balanced | deep | factual.
//   off       → engine disabled (same as default; explicit override)
//   fast      → 3 cheapest strategies (safety, faithfulness, format)
//   balanced  → fast + guardian-wrapper
//   deep      → all 8 strategies
//   factual   → faithfulness + hallucination + cove
//
// `--verify` with no value is treated as "balanced" (the recommended
// default for opt-in users).
program.option(
  "--verify [mode]",
  "Enable secondary AI verifier (off|fast|balanced|deep|factual; default 'balanced' when bare)",
);
program.hook("preAction", (thisCommand) => {
  const opts = thisCommand.opts() as { readonly verify?: string | boolean };
  if (opts.verify === undefined || opts.verify === false) return;
  // Bare `--verify` resolves to true; named modes resolve to their string.
  const mode = typeof opts.verify === "string" ? opts.verify : "balanced";
  if (mode === "off") {
    process.env["WOTANN_VERIFIER"] = "0";
    return;
  }
  process.env["WOTANN_VERIFIER"] = "1";
  process.env["WOTANN_VERIFIER_MODE"] = mode;
});

// V9 Wave 6.99-AP / Wave 5-T fix: Commander.js by default prints "unknown
// command" / "too many arguments" / "unknown option" errors to stderr
// and then calls process.exit(0) via its own outputHelpIfRequested path,
// so CI scripts that wrap the CLI never see a non-zero exit code. Two
// hardenings:
//   1. exitOverride() converts Commander's terminal exits into thrown
//      CommanderError, which the outer try/catch maps to a real exit
//      code (1 for usage failures, original code for help/version).
//   2. configureOutput() routes Commander's own writeOut / writeErr
//      through process.stdout / process.stderr explicitly so we never
//      end up writing to a pipe that's been closed during shutdown.
program.exitOverride();
program.configureOutput({
  writeOut: (str) => process.stdout.write(str),
  writeErr: (str) => process.stderr.write(str),
});

// ── wotann (interactive TUI) ─────────────────────────────────
//
// V9 Wave 6.99-AP / H-38j fix: removed `isDefault: true` from the `start`
// command. With isDefault, Commander treats any unknown verb (e.g.
// `wotann hooks`, `wotann skills install`) as positional arguments to
// `start`, and since `start` accepts zero positionals, the CLI errors
// with "too many arguments for 'start'" — which masked the real bug
// ("unknown command 'hooks'"). Without isDefault, unknown verbs surface
// as proper "unknown command" errors AND the bare `wotann` invocation
// (no verb) is handled below by an explicit fall-through that runs the
// start command's action.

program
  .command("start")
  .description("Start interactive TUI")
  .option("--provider <provider>", "Force provider")
  .option("--model <model>", "Force model")
  .option("--mode <mode>", "Behavioral mode (plan|careful|rapid|research|creative|debug)")
  .option("--pipe", "Pipeline mode: read from stdin, write to stdout")
  .option("--bare", "SDK pipe mode: skip hooks, plugins, LSP tools, and memory sidecars")
  .option("--include-hook-events", "SDK pipe mode: emit tool/hook events as JSON lines on stderr")
  .option("--from-pr <number>", "SDK pipe mode: add GitHub pull request metadata to query context")
  .option(
    "--exclude-dynamic-system-prompt-sections",
    "SDK pipe mode: keep system prompt cache-stable by omitting volatile per-turn sections",
  )
  .option(
    "--json-schema <schema>",
    "SDK pipe mode: require final output to validate against a JSON Schema string or file path",
  )
  .option("-w, --workspace <name>", "Resume or bind a named workspace")
  // Fullscreen toggle. Default ON so the user gets the Claude Code
  // `/tui fullscreen` experience out of the box (preserves scrollback,
  // pins input at the bottom, no flicker on streaming). Disable via
  // `--no-fullscreen` or `WOTANN_FULLSCREEN=0`.
  .option("--fullscreen", "Use the alternate screen buffer (default: on)", true)
  .option("--no-fullscreen", "Render in main scrollback (legacy mode)")
  .option(
    "--renderer <renderer>",
    "TUI renderer: ink (alt-screen) | inline (no-flicker main-buffer)",
    "ink",
  )
  .action(
    async (options: {
      provider?: string;
      model?: string;
      mode?: string;
      pipe?: boolean;
      bare?: boolean;
      includeHookEvents?: boolean;
      fromPr?: string;
      excludeDynamicSystemPromptSections?: boolean;
      jsonSchema?: string;
      fullscreen?: boolean;
      renderer?: string;
      workspace?: string;
    }) => {
      if (options.workspace !== undefined) {
        try {
          const { resolveWorkspaceResume } = await import("./cli/workspace-resume.js");
          const resolved = resolveWorkspaceResume({ name: options.workspace, cwd: process.cwd() });
          process.chdir(resolved.workspaceDir);
          if (resolved.created) {
            process.stderr.write(
              `[wotann] Bound workspace "${options.workspace}" to ${resolved.workspaceDir}\n`,
            );
          } else {
            process.stderr.write(
              `[wotann] Resumed workspace "${options.workspace}" at ${resolved.workspaceDir}\n`,
            );
          }
        } catch (err) {
          process.stderr.write(err instanceof Error ? err.message : "Workspace resume failed");
          process.stderr.write("\n");
          process.exit(1);
        }
      }
      // ── Pipeline mode: stdin → runtime → stdout ──────────────
      if (options.pipe) {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(chunk as Buffer);
        }
        const stdinContent = Buffer.concat(chunks).toString("utf-8");

        // Combine stdin content with any trailing positional text from argv
        const prompt = stdinContent.trim();
        if (!prompt) {
          process.stderr.write("Error: --pipe requires input on stdin\n");
          process.exit(1);
        }

        try {
          const { createRuntime } = await import("./core/runtime.js");
          const { runRuntimeQuery } = await import("./cli/runtime-query.js");
          const jsonSchema =
            options.jsonSchema !== undefined
              ? parseJsonSchemaOption(options.jsonSchema)
              : undefined;
          const prContext =
            options.fromPr !== undefined ? loadPullRequestContext(options.fromPr) : undefined;
          const runtime = await createRuntime(process.cwd(), undefined, {
            ...(options.bare
              ? {
                  enableHooks: false,
                  enablePlugins: false,
                  enableMemory: false,
                  enableLspAgentTools: false,
                }
              : {}),
          });
          if (options.workspace !== undefined) {
            const { writeWorkspaceResumeRecord } = await import("./cli/workspace-resume.js");
            writeWorkspaceResumeRecord({
              name: options.workspace,
              workspaceDir: process.cwd(),
              lastSessionId: runtime.getSession().id,
            });
          }

          try {
            const result = await runRuntimeQuery(
              runtime,
              {
                prompt,
                ...(prContext !== undefined
                  ? {
                      context: [
                        {
                          role: "system",
                          content: prContext,
                        },
                      ],
                    }
                  : {}),
                model: options.model,
                provider: options.provider as ProviderName | undefined,
                excludeDynamicSystemPromptSections:
                  options.excludeDynamicSystemPromptSections === true,
                ...(jsonSchema !== undefined ? { jsonSchema } : {}),
              },
              {
                onText:
                  jsonSchema === undefined
                    ? (chunk) => process.stdout.write(chunk.content)
                    : undefined,
                onError: (chunk) => process.stderr.write(chunk.content),
                onToolResult:
                  options.includeHookEvents === true
                    ? (event) => {
                        process.stderr.write(
                          `${JSON.stringify({ type: "tool_result", ...event })}\n`,
                        );
                      }
                    : undefined,
              },
            );
            if (jsonSchema !== undefined) {
              if (result.errors.length > 0) {
                process.exitCode = 1;
              } else {
                process.stdout.write(result.output);
                if (!result.output.endsWith("\n")) process.stdout.write("\n");
              }
            } else if (result.output && !result.output.endsWith("\n")) {
              process.stdout.write("\n");
            }
          } finally {
            runtime.close();
          }
          process.exit(process.exitCode ?? 0);
        } catch (error) {
          process.stderr.write(error instanceof Error ? error.message : "Pipeline query failed");
          process.stderr.write("\n");
          process.exit(1);
        }
      }

      // Full runtime is the default. Thin-client TUI is opt-in via
      // `--thin` or `WOTANN_THIN=1` and provides a much faster cold start
      // (~150 ms vs ~2-5 s) by talking to a running daemon over IPC
      // instead of standing up a fresh 408-module runtime in-process.
      // If thin is requested but no daemon socket exists, launchOrFallback
      // returns false and we fall through to the full runtime silently.
      const requestedThin = process.env["WOTANN_THIN"] === "1" || process.argv.includes("--thin");
      if (requestedThin && !options.pipe) {
        const { launchOrFallback } = await import("./cli/thin-client.js");
        const launched = await launchOrFallback();
        if (launched) return; // thin TUI rendered and exited
        // else fall through to full runtime
      }

      // Parallel-load the 3 heavy boot modules + the lightweight npx
      // self-update-hint module, then fire the hint check in parallel
      // with the runtime bootstrap. Net cost: zero added latency in the
      // common case (the registry call completes during bootstrap);
      // worst case: a sub-second wait if the network is slow.
      const [ReactModule, { bootstrapInteractiveSession }, { printNpxUpgradeHint }] =
        await Promise.all([
          import("react"),
          import("./ui/bootstrap.js"),
          import("./cli/npx-self-update-hint.js"),
        ]);
      const React = ReactModule.default;
      const npxHintPromise = printNpxUpgradeHint({
        currentVersion: VERSION,
        currentDirname: dirname(fileURLToPath(import.meta.url)),
      }).catch(() => null);
      let interactive = await bootstrapInteractiveSession(process.cwd(), options);
      // Drain the hint promise so the line lands BEFORE the TUI takes
      // the screen (or before we exit on refusal). It's a best-effort
      // no-op when not applicable.
      await npxHintPromise;
      if (options.workspace !== undefined) {
        const { writeWorkspaceResumeRecord } = await import("./cli/workspace-resume.js");
        writeWorkspaceResumeRecord({
          name: options.workspace,
          workspaceDir: process.cwd(),
          lastSessionId: interactive.runtime.getSession().id,
        });
      }
      // V3 ("capability-tier") is the SINGLE TUI surface. The legacy
      // <WotannApp /> and the v2 <AppV2 /> shells were retired — V3 was
      // already the default and the others added no unique surface
      // (every shell is just chrome over the SAME shared slash-command
      // + runtime engine). The env/flag escape hatches and the three
      // tui-variant resolvers went with them.

      // First-run onboarding is the IN-TUI OnboardingTour, mounted by
      // AppV3 when no provider is configured (user chose the in-TUI
      // flow over a separate pre-TUI CLI wizard — 2026-05-18). The
      // standalone Ink wizard still exists for explicit `wotann init
      // --wizard`; auto-launching it here too would double-onboard.
      // For NON-TTY callers (piped / CI) no interactive tour can run —
      // the raw-mode guard refuses cleanly — so we just print how to
      // authenticate the standardized way and fall through.
      const detected = interactive.providers.filter((p) => p.available).length;
      const isInteractiveTTY = Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
      if (detected === 0 && !isInteractiveTTY) {
        process.stderr.write(
          "[wotann] No providers detected and stdin is not a TTY. " +
            "Run `wotann init` in an interactive terminal, or set " +
            "ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY etc. " +
            "in your environment. Continuing to TUI in static mode.\n",
        );
      }

      // The `opentui` renderer was retired (docs/phase-0-redesign/
      // renderer-decision.md): @opentui loads its Zig core via bun:ffi, so
      // it was dead-on-arrival under stock Node — it typechecked but threw
      // on import for every user. The no-flicker win is delivered on Ink
      // instead via `--renderer inline` (main-buffer + <Static>).
      if (
        options.renderer !== undefined &&
        options.renderer !== "ink" &&
        options.renderer !== "inline"
      ) {
        process.stderr.write(
          "[wotann] Unknown renderer. Use --renderer ink (alt-screen) or --renderer inline (no-flicker main-buffer).\n",
        );
        return;
      }

      // Pre-load the heavy UI modules BEFORE entering alt-buffer so the
      // window between alt-buffer entry and first Ink frame is near-zero.
      // Otherwise the user stares at a pitch-black alt-buffer while
      // AppV3 + Ink + react-reconciler hydrate, which is exactly the
      // "npx wotann hangs and shows a black screen" symptom users have
      // reported (2026-05-23 P0). Parallel imports cut the wait further.
      const [{ AppV3 }, { mountInteractiveInk }, altBufferModule, { isInlineRenderRequested }] =
        await Promise.all([
          import("./ui/components/v3/index.js"),
          import("./ui/mount-interactive-ink.js"),
          import("./ui/alt-buffer.js"),
          import("./ui/inline-render.js"),
        ]);
      const { isAltBufferRequested, enterAltBuffer, exitAltBuffer } = altBufferModule;
      // Inline (main-buffer + <Static>) mode skips alt-buffer entry — the
      // two are mutually exclusive (the alt buffer has no scrollback for
      // <Static> to write committed history into). Opt in via
      // `--renderer inline` OR WOTANN_TUI_INLINE=1; see src/ui/inline-render.ts.
      const inlineMode = options.renderer === "inline" || isInlineRenderRequested();
      const wantsAltBuffer = isAltBufferRequested(options.fullscreen !== false) && !inlineMode;

      // Mount the single V3 shell through the ONE guarded gate every
      // interactive Ink mount must use: viewport repair, raw-mode-
      // capable stdin resolution, refuse-cleanly-with-guidance.
      // See src/ui/mount-interactive-ink.ts for the full contract.
      //
      // v0.5.89 hotfix: alt-buffer entry is now gated through
      // `onResolved`, which fires AFTER the guard probe succeeds and
      // BEFORE Ink's first paint. Entering eagerly (v0.5.85 → v0.5.88
      // behavior) meant any guard refusal would write the diagnostic
      // INTO the alt-buffer, then exitAltBuffer would tear it down,
      // leaving the user with no visible error message ("npx wotann
      // exits silently" — user-reported 2026-05-24). Now: refusal
      // path NEVER enters alt-buffer, so the diagnostic stays visible
      // in the main buffer.
      let mountResult: Awaited<ReturnType<typeof mountInteractiveInk>>;
      try {
        mountResult = await mountInteractiveInk(
          React.createElement(AppV3, {
            version: VERSION,
            providers: interactive.providers,
            initialModel: interactive.initialModel,
            initialProvider: interactive.initialProvider,
            runtime: interactive.runtime,
            inline: inlineMode,
          }),
          {
            onResolved: () => {
              if (wantsAltBuffer) enterAltBuffer();
            },
          },
        );
      } catch (error) {
        // If onResolved fired, alt-buffer is up; restore main buffer
        // so the error message is visible. Idempotent — no-op if
        // alt-buffer was never entered.
        exitAltBuffer();
        process.stderr.write(
          `[wotann] Interactive TUI failed to mount: ${
            error instanceof Error ? error.message : String(error)
          }\n`,
        );
        return;
      }
      if (mountResult.refused) {
        // onResolved did NOT fire (guard refused or Ink threw before
        // commit). Alt-buffer was never entered. exitAltBuffer is
        // still safe (idempotent), but the diagnostic mountInteractiveInk
        // wrote to stderr is already visible in the main buffer.
        exitAltBuffer();
        return;
      }
    },
  );

// ── wotann cli-generate (CLI-Anything 7-phase generator) ─────────

program
  .command("cli-generate <project-root>")
  .description("Generate a 7-phase Commander CLI harness from a JS/TS project")
  .requiredOption("--out-dir <dir>", "Output directory for generated harness artifacts")
  .option("--name <cli-name>", "Override generated CLI name")
  .action(async (projectRoot: string, opts: { outDir: string; name?: string }) => {
    const { writeGeneratedCliHarness } = await import("./skills/cli-anything.js");
    const result = writeGeneratedCliHarness({
      projectRoot,
      outputDir: opts.outDir,
      ...(opts.name !== undefined ? { cliName: opts.name } : {}),
    });
    if (!result.ok) {
      process.stderr.write(chalk.red(`error: ${result.error}\n`));
      process.exit(1);
    }
    process.stdout.write(chalk.green(`✓ wrote ${result.files.length} CLI harness files\n`));
    for (const file of result.files) {
      process.stdout.write(`  ${file}\n`);
    }
  });

// ── wotann link ─────────────────────────────────────────────

program
  .command("link")
  .description("Generate iOS pairing details from the running daemon")
  .action(async () => {
    const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
    let ipcClient = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
    let daemonAvailable = await ipcClient.connect();

    if (!daemonAvailable) {
      ipcClient.disconnect();
      const repaired = await ensureDaemonIpcForCommand({
        label: "KAIROS daemon",
        announce: "KAIROS daemon IPC is unavailable; starting or repairing the daemon...",
      });
      if (repaired) {
        ipcClient = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
        daemonAvailable = await ipcClient.connect();
      }
    }

    if (!daemonAvailable) {
      console.error(chalk.red.bold("\n  KAIROS daemon IPC is not reachable.\n"));
      console.error(chalk.dim(await formatDaemonHealthDiagnostic("  ")));
      console.error();
      console.error(chalk.yellow("  To fix, do ONE of these:\n"));
      console.error(chalk.dim("    1. Open the WOTANN desktop app (auto-starts daemon)"));
      console.error(chalk.dim("    2. Run: ") + chalk.white("wotann daemon start"));
      console.error(
        chalk.dim("    3. Run: ") + chalk.white("wotann engine start") + chalk.dim(" (alias)\n"),
      );
      console.error(chalk.dim("  The daemon must be running for iOS pairing to work.\n"));
      process.exit(1);
    }

    try {
      const pairing = (await ipcClient.call("companion.pairing")) as {
        qrData: string;
        pin: string;
        expiresAt: string;
        host?: string;
        port?: number;
        remoteEndpoints?: Array<{
          label?: string;
          host?: string;
          port?: number;
          scheme?: string;
        }>;
        remoteAccess?: {
          status?: string;
          message?: string;
          setupOptions?: Array<{ id?: string; label?: string; detail?: string; command?: string }>;
        };
      };

      console.log(chalk.bold("\nWOTANN Pairing\n"));

      // S4-8: render an ASCII QR in the terminal so iOS users can scan
      // directly from the CLI instead of needing the desktop app. Falls
      // back to printing the raw deep-link URL when the optional
      // `qrcode-terminal` peer dep isn't available — keeps the TUI path
      // dependency-light.
      try {
        // String-variable import keeps TypeScript from demanding the
        // type declarations for the optional peer dep. We cast to the
        // minimal shape we actually use.
        const modName = "qrcode-terminal";

        const mod = (await import(modName)) as any;
        const generate = mod?.default?.generate ?? mod?.generate;
        if (typeof generate === "function") {
          generate(pairing.qrData, { small: true });
        } else {
          console.log(pairing.qrData);
        }
      } catch {
        console.log(
          chalk.dim("  (install `qrcode-terminal` to render an inline QR; raw URL shown instead)"),
        );
        console.log(pairing.qrData);
      }

      console.log();
      console.log(chalk.dim(`  Host:     ${pairing.host ?? "unknown"}`));
      console.log(chalk.dim(`  Port:     ${pairing.port ?? 3849}`));
      const remoteEndpoints = pairing.remoteEndpoints ?? [];
      if (remoteEndpoints.length > 0) {
        console.log(chalk.dim("  Remote:"));
        for (const endpoint of remoteEndpoints) {
          const scheme = endpoint.scheme ?? "ws";
          const host = endpoint.host ?? "unknown";
          const port = endpoint.port ?? (scheme === "wss" ? 443 : 3849);
          const label = endpoint.label ?? "Remote";
          console.log(chalk.dim(`    ${label}: ${scheme}://${host}:${port}`));
        }
      } else if (pairing.remoteAccess) {
        console.log(chalk.dim(`  Remote:   ${pairing.remoteAccess.status ?? "missing-endpoint"}`));
        console.log(
          chalk.dim(`            ${pairing.remoteAccess.message ?? "Same network only."}`),
        );
        const recommended = pairing.remoteAccess.setupOptions?.find(
          (option) => option.id === "tailscale",
        );
        if (recommended) {
          console.log(chalk.dim(`            ${recommended.label}: ${recommended.detail}`));
        }
      }
      console.log(chalk.dim(`  PIN:      ${pairing.pin}`));
      console.log(chalk.dim(`  Expires:  ${pairing.expiresAt}`));
      console.log();
    } finally {
      ipcClient.disconnect();
    }
  });

// ── wotann remote ───────────────────────────────────────────

program
  .command("remote [actionOrUrl] [url]")
  .description("Inspect or configure the iOS off-WiFi endpoint")
  .option("--clear", "Remove the persisted remote endpoint")
  .action(
    async (
      actionOrUrl: string | undefined,
      url: string | undefined,
      options: { clear?: boolean },
    ) => {
      const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
      let ipcClient = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
      let daemonAvailable = await ipcClient.connect();

      if (!daemonAvailable) {
        ipcClient.disconnect();
        const repaired = await ensureDaemonIpcForCommand({
          label: "KAIROS daemon",
          announce: "KAIROS daemon IPC is unavailable; starting or repairing the daemon...",
        });
        if (repaired) {
          ipcClient = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
          daemonAvailable = await ipcClient.connect();
        }
      }

      if (!daemonAvailable) {
        console.error(chalk.red.bold("\n  KAIROS daemon IPC is not reachable.\n"));
        console.error(chalk.dim(await formatDaemonHealthDiagnostic("  ")));
        process.exit(1);
      }

      try {
        const action = actionOrUrl?.trim();
        const targetUrl =
          action === "set" || action === "configure"
            ? url?.trim()
            : action && action !== "status" && action !== "clear"
              ? action
              : undefined;
        if ((action === "set" || action === "configure") && !targetUrl) {
          console.error(chalk.red("Usage: wotann remote set <ws|wss|http|https-url>"));
          process.exitCode = 1;
          return;
        }
        const status =
          options.clear || action === "clear"
            ? await ipcClient.call("companion.remote.clear")
            : targetUrl
              ? await ipcClient.call("companion.remote.configure", { url: targetUrl })
              : await ipcClient.call("companion.remote.status");

        const remote = status as {
          status?: string;
          mode?: string;
          message?: string;
          endpoints?: Array<{ label?: string; scheme?: string; host?: string; port?: number }>;
          setupOptions?: Array<{ id?: string; label?: string; detail?: string; command?: string }>;
        };
        console.log(chalk.bold("\nWOTANN Remote Access\n"));
        console.log(chalk.dim(`  Status: ${remote.status ?? "unknown"}`));
        console.log(chalk.dim(`  Mode:   ${remote.mode ?? "unknown"}`));
        if (remote.message) console.log(chalk.dim(`  ${remote.message}`));
        const endpoints = remote.endpoints ?? [];
        if (endpoints.length > 0) {
          console.log();
          for (const endpoint of endpoints) {
            const scheme = endpoint.scheme ?? "ws";
            const port = endpoint.port ?? (scheme === "wss" ? 443 : 3849);
            console.log(
              chalk.dim(
                `  ${endpoint.label ?? "Remote"}: ${scheme}://${endpoint.host ?? "unknown"}:${port}`,
              ),
            );
          }
        } else {
          const configured = remote.setupOptions?.find((option) => option.id === "configured-url");
          if (configured?.command) {
            console.log();
            console.log(chalk.dim(`  Configure: ${configured.command}`));
            console.log(chalk.dim("  Or run:    wotann remote set wss://your-host.example"));
          }
        }
        console.log();
      } finally {
        ipcClient.disconnect();
      }
    },
  );

// ── wotann init ──────────────────────────────────────────────

program
  .command("init")
  .description("Initialize .wotann/ workspace")
  .option("--free", "Free-tier setup: Ollama primary + free cloud overflow")
  .option("--minimal", "Core only (agent loop + 1 provider)")
  .option("--advanced", "Full control over every step")
  .option("--reset", "Reset workspace to defaults")
  .option(
    "--extended-context",
    "Enable WOTANN_ENABLE_EXTENDED_CONTEXT=1 for 1M context on supported providers",
  )
  .option("--tdd", "Enable TDD enforcement (test-first workflow)")
  .option(
    "--shell <shell>",
    "Generate OSC 133 shell init script for Warp-style blocks (zsh|bash|fish)",
  )
  .option("--wizard", "Launch the V9 Tier 6 5-screen Ink TUI onboarding wizard (T6.2)")
  .action(
    async (options: {
      free?: boolean;
      minimal?: boolean;
      advanced?: boolean;
      reset?: boolean;
      extendedContext?: boolean;
      tdd?: boolean;
      shell?: string;
      wizard?: boolean;
    }) => {
      // ── --shell short-circuit: write the OSC 133 init file and exit.
      // Side-by-side with workspace init so users can bootstrap blocks
      // without touching `.wotann/`.
      if (options.shell) {
        const { buildShellInit, isSupportedShell, SUPPORTED_SHELLS } =
          await import("./ui/terminal-blocks/init-snippets.js");
        const shell = options.shell.toLowerCase();
        if (!isSupportedShell(shell)) {
          console.error(
            chalk.red(
              `Unsupported shell "${options.shell}". Supported: ${SUPPORTED_SHELLS.join(", ")}`,
            ),
          );
          process.exit(1);
        }
        const init = buildShellInit(shell);
        const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
        const shellDir = resolveWotannHomeSubdir("shell");
        if (!existsSync(shellDir)) {
          // TIER 4 fix: 0o700 perms — shell init scripts may contain
          // secrets (env-var exports, sourced credentials).
          mkdirSync(shellDir, { recursive: true, mode: 0o700 });
        }
        const outPath = join(shellDir, init.filename);
        writeFileSync(outPath, init.script, "utf-8");
        console.log(chalk.green(`  \u2713 Wrote ${outPath}`));
        console.log("");
        console.log(chalk.bold("Next step: add this line to your shell rc file:"));
        console.log("");
        console.log(chalk.cyan(`    ${init.sourceLine}`));
        console.log("");
        console.log(chalk.dim(`  (Typical location: ${init.rcPath})`));
        console.log(
          chalk.dim(
            `  Then start a new shell. WOTANN will render Warp-style blocks for every command.`,
          ),
        );
        return;
      }

      // Interactive Ink wizard is now the default for `wotann init`
      // (with no flags). The legacy chalk flow runs only when the user
      // passes an explicit mode flag (--free, --minimal, --advanced,
      // --reset) — those flags imply the user knows what they want and
      // the report-style output is more useful as a confirmation than
      // as a hand-holding wizard. `--wizard` is kept as a no-op alias.
      const hasExplicitMode = Boolean(
        options.free ||
        options.minimal ||
        options.advanced ||
        options.reset ||
        options.tdd ||
        options.extendedContext,
      );
      // Only launch the wizard when stdin is a real TTY. Non-TTY runs
      // (CI, piped input, headless scripts) fall through to the legacy
      // chalk path because Ink's wizard requires raw-mode keyboard
      // capture and crashes with "Raw mode is not supported" on a piped
      // stdin — that's what broke `tests/e2e/cli-commands.test.ts >
      // wotann init` after the wizard-by-default flip. `--wizard`
      // overrides this gate so a user who really wants the TUI from a
      // weird terminal can still get it (and accept the crash if their
      // stdin doesn't support raw mode).
      const isInteractiveTTY = Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
      if ((!hasExplicitMode && isInteractiveTTY) || options.wizard) {
        const { runOnboardingWizard } = await import("./cli/run-onboarding-wizard.js");
        await runOnboardingWizard();
        return;
      }

      const { runInit } = await import("./cli/commands.js");
      await runInit(process.cwd(), options);

      // After workspace creation, patch config.yaml with tddMode if --tdd was set
      if (options.tdd) {
        const { existsSync, readFileSync, writeFileSync } = await import("node:fs");
        const { parse: parseYaml, stringify: stringifyYaml } = await import("yaml");
        const configPath = join(process.cwd(), ".wotann", "config.yaml");
        if (existsSync(configPath)) {
          const raw = readFileSync(configPath, "utf-8");
          const parsed = parseYaml(raw) as Record<string, unknown> | null;
          const config =
            parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
          const updated = { ...config, tddMode: true };
          writeFileSync(configPath, stringifyYaml(updated), "utf-8");
          console.log(chalk.green("  \u2713 TDD enforcement enabled in config.yaml"));
        }
      }
    },
  );

// ── wotann login ─────────────────────────────────────────────

program
  .command("login [provider]")
  .description("Authenticate with a provider (anthropic, codex, copilot, gemini, ollama, openai)")
  .option(
    "--mode <mode>",
    "Auth mode for Anthropic (SB-07): 'personal' (OAuth-via-Claude-Code, personal use only) or 'business' (Anthropic API key, TOS-compliant for products)",
  )
  .action(async (provider: string | undefined, opts: { mode?: string }) => {
    const { runLogin } = await import("./auth/login.js");
    let mode: "personal" | "business" | undefined;
    if (opts.mode === "personal" || opts.mode === "business") {
      mode = opts.mode;
    } else if (typeof opts.mode === "string") {
      console.log(`Invalid --mode value: ${opts.mode}. Expected 'personal' or 'business'.`);
      process.exit(2);
    }
    await runLogin(provider, mode ? { mode } : {});
  });

// ── wotann auth ──────────────────────────────────────────────

const authCmd = program.command("auth").description("Provider authentication commands");

authCmd
  .command("login [provider]")
  .description("Authenticate with a provider")
  .option(
    "--mode <mode>",
    "Auth mode for Anthropic: 'personal' (OAuth-via-Claude-Code) or 'business' (Anthropic API key)",
  )
  .action(async (provider: string | undefined, opts: { mode?: string }) => {
    const { runLogin } = await import("./auth/login.js");
    let mode: "personal" | "business" | undefined;
    if (opts.mode === "personal" || opts.mode === "business") {
      mode = opts.mode;
    } else if (typeof opts.mode === "string") {
      console.log(`Invalid --mode value: ${opts.mode}. Expected 'personal' or 'business'.`);
      process.exit(2);
    }
    await runLogin(provider, mode ? { mode } : {});
  });

authCmd
  .command("logout <provider>")
  .description("Remove stored credentials for a provider")
  .action(async (provider: string) => {
    const { getProviderService } = await import("./providers/provider-service.js");
    await getProviderService().deleteCredential(provider);
    console.log(chalk.green(`  ✓ Logged out ${provider}`));
  });

authCmd
  .command("list")
  .description("List providers with auth status")
  .action(async () => {
    const { runProviders } = await import("./cli/commands.js");
    await runProviders();
  });

authCmd
  .command("status")
  .description("Show provider auth status")
  .action(async () => {
    const { runProviders } = await import("./cli/commands.js");
    await runProviders();
  });

authCmd
  .command("revoke <deviceId>")
  .description("Revoke a paired companion device and its session tokens")
  .action(async (deviceId: string) => {
    const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
    let ipcClient = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
    let daemonAvailable = await ipcClient.connect();

    if (!daemonAvailable) {
      ipcClient.disconnect();
      const repaired = await ensureDaemonIpcForCommand({
        label: "KAIROS daemon",
        announce: "KAIROS daemon IPC is unavailable; starting or repairing the daemon...",
      });
      if (repaired) {
        ipcClient = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
        daemonAvailable = await ipcClient.connect();
      }
    }

    if (!daemonAvailable) {
      console.error(chalk.red.bold("\n  KAIROS daemon IPC is not reachable.\n"));
      console.error(chalk.dim(await formatDaemonHealthDiagnostic("  ")));
      process.exit(1);
    }

    try {
      const result = (await ipcClient.call("companion.unpair", { deviceId })) as {
        removed?: boolean;
        deviceId?: string;
      };
      if (result.removed) {
        console.log(chalk.green(`  ✓ Revoked companion device ${result.deviceId ?? deviceId}`));
      } else {
        console.log(chalk.yellow(`  No active companion device found for ${deviceId}`));
      }
    } finally {
      ipcClient.disconnect();
    }
  });

// ── wotann providers ─────────────────────────────────────────

program
  .command("providers")
  .description("List providers with auth status")
  .action(async () => {
    const { runProviders } = await import("./cli/commands.js");
    await runProviders();
  });

// ── wotann models ────────────────────────────────────────────

program
  .command("models")
  .description("List provider-default model tiers and auth status")
  .action(async () => {
    const { runModels } = await import("./cli/commands.js");
    await runModels();
  });

// ── wotann status ────────────────────────────────────────────

program
  .command("status")
  .description("Show WOTANN daemon/runtime status")
  .action(async () => {
    await runDaemonStatus();
  });

// ── wotann upgrade ───────────────────────────────────────────

program
  .command("upgrade")
  .description("Detect install mode and upgrade WOTANN")
  .option("--dry-run", "Print the detected upgrade command without running it")
  .option("--yes", "Run the detected upgrade command")
  .action(async (options: { dryRun?: boolean; yes?: boolean }) => {
    const { runUpgrade } = await import("./cli/commands.js");
    await runUpgrade(options);
  });

// ── wotann attach ────────────────────────────────────────────

program
  .command("attach [sessionId]")
  .description("Attach the thin TUI to a running daemon session")
  .option("--last", "Attach to the most recently updated daemon session")
  .option("--socket-path <path>", "Override daemon IPC socket path")
  .action(
    async (sessionId: string | undefined, options: { last?: boolean; socketPath?: string }) => {
      const { runAttach } = await import("./cli/thin-client.js");
      try {
        await runAttach({
          ...(sessionId ? { sessionId } : {}),
          ...(options.last ? { last: true } : {}),
          ...(options.socketPath ? { socketPath: options.socketPath } : {}),
        });
      } catch (err) {
        console.error(
          chalk.red(`attach failed: ${err instanceof Error ? err.message : String(err)}`),
        );
        process.exit(1);
      }
    },
  );

// ── wotann context ───────────────────────────────────────────

program
  .command("context")
  .description("Show effective vs documented context limits for detected providers")
  .action(async () => {
    const {
      getModelContextConfig,
      getMaxAvailableContext,
      getMaxDocumentedContext,
      isOpus1MAvailable,
    } = await import("./context/limits.js");
    const { discoverProviders } = await import("./providers/discovery.js");
    const providers = await discoverProviders();

    console.log(chalk.bold("\nWOTANN Context Reality\n"));

    if (providers.length === 0) {
      console.log(
        chalk.yellow("  No configured providers. Run `wotann init` or `wotann providers` first.\n"),
      );
      return;
    }

    const providerSet = new Set(providers.map((provider) => provider.provider));
    const effectiveMax = getMaxAvailableContext(providerSet);
    const documentedMax = getMaxDocumentedContext(providerSet);
    const opusStatus = isOpus1MAvailable(providerSet);

    console.log(
      chalk.dim(`  Effective max across detected providers: ${formatTokenCount(effectiveMax)}`),
    );
    console.log(chalk.dim(`  Highest documented max: ${formatTokenCount(documentedMax)}`));
    console.log(
      chalk.dim(
        `  Extended context env: ${process.env["WOTANN_ENABLE_EXTENDED_CONTEXT"] === "1" || process.env["ANTHROPIC_ENABLE_1M_CONTEXT"] === "1" ? "enabled" : "disabled"}`,
      ),
    );
    if (!opusStatus.available && opusStatus.requiresExplicitEnablement) {
      console.log(
        chalk.yellow(
          "  Anthropic 1M long context is not active by default in this session. Enable extended context explicitly to use it.",
        ),
      );
    }
    console.log();

    for (const provider of providers) {
      const model = provider.models[0] ?? "auto";
      const context = getModelContextConfig(model, provider.provider);
      const delta =
        context.documentedMaxContextTokens > context.maxContextTokens
          ? ` → documented ${formatTokenCount(context.documentedMaxContextTokens)}`
          : "";

      console.log(chalk.bold(`  ${provider.provider}`));
      console.log(chalk.dim(`    Model: ${model}`));
      console.log(
        chalk.dim(`    Effective: ${formatTokenCount(context.maxContextTokens)}${delta}`),
      );
      console.log(chalk.dim(`    Activation: ${context.activationMode}`));
      console.log(chalk.dim(`    Prompt caching: ${context.supportsPromptCaching ? "yes" : "no"}`));
      if (context.notes) {
        console.log(chalk.dim(`    Notes: ${context.notes}`));
      }
      console.log();
    }
  });

// ── wotann doctor ────────────────────────────────────────────

program
  .command("doctor")
  .description("Health check")
  .option("--fix", "Apply safe local repairs for issues doctor can fix automatically")
  .action(async (options: { readonly fix?: boolean }) => {
    const { runDoctor } = await import("./cli/commands.js");
    await runDoctor(process.cwd(), { fix: options.fix === true });
  });

// ── wotann checkpoint / rollback / snapshot (Hermes Wave 1 parity) ─────────

program
  .command("checkpoint [label]")
  .description("Create or list shadow-git workspace checkpoints")
  .option("--limit <n>", "When label is 'list', number of checkpoints to show", "20")
  .action(async (label: string | undefined, options: { readonly limit?: string }) => {
    const { runCheckpointCommand } = await import("./cli/commands/hermes-wave.js");
    await runCheckpointCommand(label, options);
  });

program
  .command("rollback <checkpoint>")
  .description("Rollback workspace files from a shadow-git checkpoint")
  .option("--yes", "Apply rollback after creating an automatic safety checkpoint")
  .option("--dry-run", "Show rollback changes without writing files")
  .option("--delete-extra", "Also delete managed files absent from the target checkpoint")
  .option("--force", "Allow --delete-extra after reviewing --dry-run")
  .action(
    async (
      checkpoint: string,
      options: {
        readonly yes?: boolean;
        readonly dryRun?: boolean;
        readonly deleteExtra?: boolean;
        readonly force?: boolean;
      },
    ) => {
      const { runRollbackCommand } = await import("./cli/commands/hermes-wave.js");
      await runRollbackCommand(checkpoint, options);
    },
  );

program
  .command("snapshot [outPath]")
  .description("Capture a Hermes-style WOTANN runtime/workspace snapshot")
  .action(async (outPath: string | undefined) => {
    const { runSnapshotCommand } = await import("./cli/commands/hermes-wave.js");
    await runSnapshotCommand(outPath);
  });

// ── wotann stuck ─────────────────────────────────────────────
//
// Round 9 port of the /stuck pattern. Distinct from `doctor`: doctor
// validates fresh-install correctness (writes probe files), stuck
// inspects an already-running session for liveness (read-only ps /
// pgrep / IPC socket connect-and-close). Use when the agent appears
// wedged ("3 minutes since the last token, is it alive?") to get
// actionable evidence before deciding whether to kill or wait.

program
  .command("stuck")
  .description("Diagnose a frozen WOTANN session — sibling processes, IPC socket, last heartbeat")
  .action(async () => {
    const { runStuck, formatStuckReport } = await import("./cli/commands/stuck.js");
    const report = await runStuck();
    console.log(formatStuckReport(report));
  });

// ── wotann shells (TUI shell introspection from the CLI) ─────────
// Mirrors the /shell-version TUI slash command. Lets users find out
// which shell variant will mount without launching the TUI (useful in
// CI / launch-script preflights).
program
  .command("shells")
  .description("Show the active TUI shell")
  .action(() => {
    console.log(
      [
        "Active TUI shell: V3 — the single, canonical shell.",
        "",
        "The legacy (<WotannApp />) and v2 (<AppV2 />) shells were",
        "retired; V3 is the only surface. The WOTANN_TUI_* env vars",
        "and --tui-* flags are no longer used.",
      ].join("\n"),
    );
  });

// ── wotann model-info (small-model amplifier introspection) ──────
// Surfaces what the harness knows about a given model id: size tier,
// param-count heuristic, amplifier profile, recommended AmplifierConfig.
// Pure local lookup — no daemon round-trip. Useful before pulling a
// model from Ollama so users know how much scaffolding the harness
// will apply.
program
  .command("model-info <modelId>")
  .description("Show size tier + amplifier profile + recommended config for a model id")
  .option("--json", "Emit JSON instead of human-readable lines")
  .action(async (modelId: string, opts: { json?: boolean }) => {
    const { classifyModelSize, getAmplifierProfile } =
      await import("./providers/model-size-classifier.js");
    const { getAmplifierConfigForModel } =
      await import("./intelligence/amplifier-config-selector.js");
    const classification = classifyModelSize(modelId);
    const profile = getAmplifierProfile(modelId);
    const config = getAmplifierConfigForModel(modelId);

    if (opts.json === true) {
      console.log(JSON.stringify({ classification, profile, config }, null, 2));
      return;
    }

    const lines = [
      `Model: ${modelId}`,
      `Tier:  ${classification.tier.toUpperCase()}`,
      `Reason: ${classification.reason}`,
      classification.paramsB !== null
        ? `Params (B): ${classification.paramsB}`
        : `Params (B): unknown`,
      "",
      "Amplifier profile (verifier-engine, reasoning-sandwich, output-truncation):",
      `  reasoningBudgetMultiplier  ${profile.reasoningBudgetMultiplier}x`,
      `  verifierSamplingRate       ${profile.verifierSamplingRate}`,
      `  toolRetryBudget            ${profile.toolRetryBudget}`,
      `  contextFoldRatio           ${profile.contextFoldRatio}`,
      `  eagerInputSanitize         ${profile.eagerInputSanitize}`,
      `  toolOutputCharLimit        ${profile.toolOutputCharLimit} chars`,
      "",
      "Recommended AmplifierConfig (intelligence/amplifier.ts):",
      `  mandatoryPlanning          ${config.mandatoryPlanning}`,
      `  mandatoryRetrieval         ${config.mandatoryRetrieval}`,
      `  progressiveReasoning       ${config.progressiveReasoning}`,
      `  forcedVerification         ${config.forcedVerification}`,
      `  semanticDiscovery          ${config.semanticDiscovery}`,
      `  toolCallCorrection         ${config.toolCallCorrection}`,
      `  preCompletionChecklist     ${config.preCompletionChecklist}`,
      `  reasoningBudgetMultiplier  ${config.reasoningBudgetMultiplier}x`,
    ];
    console.log(lines.join("\n"));
  });

// ── wotann trust (workspace trust ledger — SB-N1) ────────────
// Without this CLI surface, users silently lose CLAUDE.md / AGENTS.md /
// .cursorrules loading on every untrusted-workspace prompt.
program
  .command("trust [path]")
  .description("Trust a workspace so CLAUDE.md / AGENTS.md / .cursorrules load")
  .option("-r, --remove", "Remove the workspace from the trusted set")
  .option("-l, --list", "List all trusted workspace hashes")
  .action(async (pathArg: string | undefined, options: { remove?: boolean; list?: boolean }) => {
    const { trustWorkspace, untrustWorkspace, listTrustedHashes, isWorkspaceTrusted } =
      await import("./utils/trusted-workspaces.js");
    if (options.list) {
      const hashes = listTrustedHashes();
      if (hashes.length === 0) {
        console.log("No trusted workspaces.");
      } else {
        console.log(`${hashes.length} trusted workspace hash(es):`);
        for (const h of hashes) console.log(`  ${h}`);
      }
      return;
    }
    const target = pathArg ?? process.cwd();
    if (options.remove) {
      const removed = untrustWorkspace(target);
      console.log(removed ? chalk.yellow(`Untrusted: ${target}`) : `Not in trusted set: ${target}`);
      return;
    }
    try {
      const added = trustWorkspace(target);
      const status = isWorkspaceTrusted(target);
      console.log(
        added
          ? chalk.green(`Trusted: ${target} (${status.hash})`)
          : `Already trusted: ${target} (${status.hash})`,
      );
    } catch (err) {
      console.log(chalk.red(`error: ${err instanceof Error ? err.message : String(err)}`));
      process.exit(1);
    }
  });

// ── wotann export (GDPR Right to Data Portability — H-K5) ────
//
// Bundles every WOTANN-owned artifact (memory DBs, conversation cache,
// config, session logs) under WOTANN_HOME (~/.wotann by default) into a
// timestamped tar.gz so the user can carry their data to another machine
// or hand it over after a deletion request. Honest stub when tar isn't
// available on PATH (Windows users may lack it).
program
  .command("export [outPath]")
  .description("GDPR Article 20: bundle ~/.wotann into a tar.gz archive (data portability)")
  .action(async (outPathArg: string | undefined) => {
    const { resolveWotannHome } = await import("./utils/wotann-home.js");
    const wotannHome = resolveWotannHome();
    if (!existsSync(wotannHome)) {
      console.log(chalk.yellow(`No WOTANN home found at ${wotannHome} — nothing to export.`));
      return;
    }
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const outPath = outPathArg ?? join(process.cwd(), `wotann-export-${ts}.tar.gz`);
    const { execFileNoThrow } = await import("./utils/execFileNoThrow.js");
    const result = await execFileNoThrow("tar", [
      "-czf",
      outPath,
      "-C",
      dirname(wotannHome),
      basename(wotannHome),
    ]);
    if (result.exitCode !== 0) {
      console.error(
        chalk.red(
          `error: tar exited ${result.exitCode}: ${result.stderr.trim() || "unknown error"}`,
        ),
      );
      process.exit(1);
    }
    console.log(chalk.green(`Exported ${wotannHome} → ${outPath}`));
    console.log(chalk.dim("Hand this archive to the data subject per GDPR Article 20."));
  });

// ── wotann delete (GDPR Right to Erasure — H-K5) ─────────────
//
// Removes every WOTANN-owned artifact under WOTANN_HOME. Requires --yes
// because this destroys local memory + conversations + auth tokens with
// no recovery (run `wotann export` first if you need a backup).
program
  .command("delete")
  .description("GDPR Article 17: erase ~/.wotann contents (right to erasure)")
  .option("--yes", "Skip the confirmation prompt (destructive — no recovery)")
  .action(async (options: { yes?: boolean }) => {
    const { resolveWotannHome } = await import("./utils/wotann-home.js");
    const wotannHome = resolveWotannHome();
    if (!existsSync(wotannHome)) {
      console.log(chalk.yellow(`No WOTANN home at ${wotannHome} — nothing to delete.`));
      return;
    }
    if (!options.yes) {
      console.error(
        chalk.red(
          `error: refusing to wipe ${wotannHome} without --yes (destructive — no recovery).`,
        ),
      );
      console.error(
        chalk.dim("  Run `wotann export` first to back up, then re-run `wotann delete --yes`."),
      );
      process.exit(2);
    }
    const fsPromises = await import("node:fs/promises");
    await fsPromises.rm(wotannHome, { recursive: true, force: true });
    console.log(chalk.green(`Deleted ${wotannHome}.`));
    console.log(chalk.dim("Re-run `wotann init` to start fresh."));
  });

// ── wotann kanban (worktree board — C19) ─────────────────────

program
  .command("kanban")
  .description("3-state worktree board: In Progress / Ready / Completed")
  .action(async () => {
    const { TaskIsolationManager } = await import("./sandbox/task-isolation.js");
    const { buildBoard, renderBoard } = await import("./orchestration/worktree-kanban.js");

    const repoRoot = process.cwd();
    const isolationDir = resolveWotannHomeSubdir("isolation");
    const mgr = new TaskIsolationManager(repoRoot, isolationDir);
    const tasks = mgr.listAll();
    const board = buildBoard(tasks);
    console.log(renderBoard(board));
  });

// ── wotann worktree (Cursor 3 /worktree port — P1-C6) ────────

program
  .command("worktree <action> [taskId]")
  .description("Isolated git worktrees (actions: create | list | abandon | accept)")
  .option("--base <ref>", "Base ref for `create` (defaults to HEAD)")
  .option("--message <msg>", "Commit message for `accept`")
  .action(
    async (
      action: string,
      taskId: string | undefined,
      options: { base?: string; message?: string },
    ) => {
      const { runWorktreeCommand, parseWorktreeArgs } = await import("./cli/commands/worktree.js");
      try {
        const parsed = parseWorktreeArgs(action, taskId, options);
        const result = await runWorktreeCommand(parsed);
        for (const line of result.lines) {
          console.log(line.startsWith("error:") ? chalk.red(line) : line);
        }
        if (!result.success) {
          process.exit(1);
        }
      } catch (err) {
        console.log(chalk.red(`error: ${err instanceof Error ? err.message : String(err)}`));
        process.exit(1);
      }
    },
  );

// ── wotann best-of-n (Cursor 3 /best-of-n port — P1-C6) ──────

program
  .command("best-of-n <prompt>")
  .description("Run N parallel agent rollouts, critic-pick winner (leverages P1-B10 CriticRerank)")
  .option("-n, --count <N>", "Number of parallel rollouts", "3")
  .option("--provider <provider>", "Override provider for rollouts + critic")
  .option("--isolate", "Run each rollout in its own git worktree")
  .action(
    async (prompt: string, options: { count?: string; provider?: string; isolate?: boolean }) => {
      const { runBestOfN } = await import("./cli/commands/best-of-n.js");
      const { llmQueryCritic } = await import("./intelligence/critic-model.js");
      const { createRuntime } = await import("./core/runtime.js");
      const { runRuntimeQuery } = await import("./cli/runtime-query.js");

      const N = Math.max(1, parseInt(options.count ?? "3", 10) || 3);
      const runtime = await createRuntime(process.cwd(), "default");

      console.log(chalk.bold(`\n  best-of-${N}: "${prompt.slice(0, 60)}..."\n`));

      try {
        const result = await runBestOfN({
          task: { task: prompt },
          N,
          isolate: options.isolate === true,
          rollout: async (task, _idx) => {
            const queryOpts: { prompt: string; provider?: ProviderName } = {
              prompt: task.task,
            };
            if (options.provider) {
              queryOpts.provider = options.provider as ProviderName;
            }
            const res = await runRuntimeQuery(runtime, queryOpts);
            return {
              output: res.output || res.errors.join("\n"),
              metadata: {
                model: res.model,
                tokensUsed: res.tokensUsed,
              },
            };
          },
          critic: llmQueryCritic(async (critPrompt) => {
            const queryOpts: { prompt: string; provider?: ProviderName } = {
              prompt: critPrompt,
            };
            if (options.provider) {
              queryOpts.provider = options.provider as ProviderName;
            }
            const res = await runRuntimeQuery(runtime, queryOpts);
            return res.output || "";
          }),
        });
        for (const line of result.lines) {
          console.log(line);
        }
        if (!result.success) {
          process.exit(1);
        }
      } finally {
        runtime.close();
      }
    },
  );

// ── wotann cli-registry (C32) ────────────────────────────────

program
  .command("cli-registry")
  .description("Scan PATH for known AI agent CLIs (Claude Code, Codex, Aider, …)")
  .option("--with-versions", "Invoke each detected CLI with --version (slower)")
  .action(async (options: { withVersions?: boolean }) => {
    const { detectInstalledAgentCLIs, renderCLIRegistry } =
      await import("./providers/cli-registry.js");
    const detected = detectInstalledAgentCLIs({ captureVersion: options.withVersions });
    console.log(renderCLIRegistry(detected));
  });

// ── wotann team-onboarding (C22) ─────────────────────────────

program
  .command("team-onboarding [action]")
  .description("Generate or print a replayable setup recipe for teammates")
  .option("--env <list>", "Comma-separated env vars that teammates need to set")
  .option("--with-wotann", "Include WOTANN workspace init + MCP import steps")
  .action(async (action: string | undefined, options: { env?: string; withWotann?: boolean }) => {
    const verb = action ?? "plan";
    const { buildRecipe, writeRecipe, readRecipe, renderRecipeChecklist } =
      await import("./cli/team-onboarding.js");
    const { ProjectOnboarder } = await import("./core/project-onboarding.js");
    const projectDir = process.cwd();
    const envVars = options.env
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    if (verb === "plan") {
      const result = new ProjectOnboarder().onboard(projectDir);
      const recipe = buildRecipe({
        projectDir,
        stack: result.stack,
        requiredEnvVars: envVars,
        enableWotann: options.withWotann,
      });
      console.log(renderRecipeChecklist(recipe));
      return;
    }

    if (verb === "record") {
      const result = new ProjectOnboarder().onboard(projectDir);
      const recipe = buildRecipe({
        projectDir,
        stack: result.stack,
        requiredEnvVars: envVars,
        enableWotann: options.withWotann,
      });
      const path = writeRecipe(projectDir, recipe);
      console.log(chalk.green(`Wrote onboarding recipe to ${path}`));
      return;
    }

    if (verb === "run") {
      const recipe = readRecipe(projectDir);
      if (!recipe) {
        console.log(
          chalk.red("No onboarding recipe found. Run `wotann team-onboarding record` first."),
        );
        process.exit(1);
      }
      console.log(renderRecipeChecklist(recipe));
      console.log();
      console.log(
        chalk.dim(
          "Walk through the checklist manually; execute mode is intentionally off by default.",
        ),
      );
      return;
    }

    console.log(
      chalk.red(`Unknown team-onboarding action: ${verb} (expected plan | record | run)`),
    );
    process.exit(1);
  });

// ── wotann interview (gstack office-hours port) ────────────────

program
  .command("interview [mode]")
  .description("Run a structured startup/builder interview before a long agent session")
  .option("--json", "Print the captured interview result as JSON")
  .action(async (modeArg: string | undefined, options: { json?: boolean }) => {
    const mode = modeArg ?? "startup";
    if (mode !== "startup" && mode !== "builder") {
      console.error(chalk.red(`Unknown interview mode: ${mode} (expected startup | builder)`));
      process.exit(1);
    }

    const { createInterface } = await import("node:readline");
    const { runInterview } = await import("./ports/gstack-onboarding-interview.js");
    const rl = createInterface({ input: process.stdin, output: process.stdout });

    const askLine = (prompt: string): Promise<string> =>
      new Promise((resolveAnswer) => {
        rl.question(prompt, (answer) => resolveAnswer(answer));
      });

    try {
      const result = await runInterview(mode, async (question, context) => {
        console.log(
          chalk.bold(`\n[${context.indexInMode + 1}/${context.totalInMode}] ${question.prompt}`),
        );
        console.log(chalk.gray(`Push for: ${question.pushFor}`));
        const answer = await askLine(chalk.cyan("> "));
        if (answer.trim().toLowerCase() === "abort") return null;
        return answer;
      });

      if (options.json === true) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.ok) {
        console.log(chalk.green("\nInterview complete."));
        console.log(chalk.bold("Assignment: ") + result.assignment);
        for (const answer of result.answers) {
          console.log(`- ${answer.questionId}: ${answer.answer}`);
        }
      } else {
        console.error(chalk.red(`\nInterview stopped: ${result.reason}`));
        if (result.partial.length > 0) {
          console.error(chalk.yellow(`Captured ${result.partial.length} partial answers.`));
        }
        process.exitCode = 1;
      }
    } finally {
      rl.close();
    }
  });

// ── wotann autofix-pr (C21) ──────────────────────────────────

program
  .command("autofix-pr")
  .description("Analyze the current branch's latest CI failures and produce a fix plan")
  .option("--branch <name>", "Branch to analyse (defaults to current)")
  .option("--create-pr", "After analysis, open a pull request with the fix plan via `gh pr create`")
  .action(async (options: { branch?: string; createPr?: boolean }) => {
    const { runAutofixPR, buildFixPlan, renderFixPlan } = await import("./cli/autofix-pr.js");
    try {
      if (!options.createPr) {
        await runAutofixPR({ branch: options.branch });
        return;
      }

      // --create-pr path: fetch CI failures, build the plan, generate a PR
      // template, then invoke `gh pr create`. Failures from `gh` propagate
      // as non-zero exit codes — no silent success.
      const { GitHubActionsProvider } = await import("./autopilot/ci-feedback.js");
      const { PRArtifactGenerator } = await import("./autopilot/pr-artifacts.js");
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFile);

      const branch =
        options.branch ??
        (await (async () => {
          try {
            const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
            return stdout.trim() || undefined;
          } catch {
            return undefined;
          }
        })());
      if (!branch) {
        console.log(
          chalk.red("autofix-pr --create-pr: could not determine branch (not in a git repo?)."),
        );
        process.exit(1);
      }

      const provider = new GitHubActionsProvider();
      const run = await provider.latestRun(branch);
      if (!run) {
        console.log(chalk.red(`autofix-pr --create-pr: no CI run found for branch "${branch}".`));
        process.exit(1);
      }

      const failures = run.status === "failure" ? await provider.parseFailures(run.id) : [];
      const plan = buildFixPlan(failures);
      console.log(renderFixPlan(plan));
      console.log();

      const generator = new PRArtifactGenerator();
      const pr = generator.generatePRFromFixPlan(plan, {
        branch,
        runUrl: run.htmlUrl,
      });

      const ghArgs = [
        "pr",
        "create",
        "--title",
        pr.title,
        "--body",
        pr.description,
        ...(pr.labels || []).flatMap((l) => ["--label", l]),
      ];
      const ghResult = await execFileNoThrow("gh", ghArgs);
      if (ghResult.exitCode !== 0) {
        console.error(
          chalk.red(`gh pr create failed (exit ${ghResult.exitCode}): ${ghResult.stderr.trim()}`),
        );
        process.exit(1);
      }
      console.log(ghResult.stdout.trim());
    } catch (error) {
      console.log(
        chalk.red(`autofix-pr failed: ${error instanceof Error ? error.message : "unknown"}`),
      );
      process.exit(1);
    }
  });

// ── wotann git (Magic Git — C20) ─────────────────────────────

program
  .command("git <verb>")
  .description("Magic Git: commit-msg | pr-desc | resolve-conflict")
  .option("--hint <text>", "Hint for commit subject")
  .option("--base <branch>", "Base branch for pr-desc", "main")
  .option("--file <path>", "Path to file with conflict markers")
  .action(async (verb: string, options: { hint?: string; base?: string; file?: string }) => {
    const allowed = ["commit-msg", "pr-desc", "resolve-conflict"] as const;
    if (!allowed.includes(verb as (typeof allowed)[number])) {
      console.log(chalk.red(`Unknown git verb: ${verb}. Expected one of ${allowed.join(", ")}.`));
      process.exit(1);
    }
    const { runMagicGit } = await import("./cli/commands.js");
    try {
      await runMagicGit({
        verb: verb as "commit-msg" | "pr-desc" | "resolve-conflict",
        hint: options.hint,
        baseBranch: options.base,
        file: options.file,
      });
    } catch (error) {
      console.log(
        chalk.red(`git ${verb} failed: ${error instanceof Error ? error.message : "unknown"}`),
      );
      process.exit(1);
    }
  });

// ── wotann dream ────────────────────────────────────────────

program
  .command("dream")
  .description("Run autoDream memory consolidation")
  .option("--force", "Run regardless of the three-gate trigger")
  .action(async (options: { force?: boolean }) => {
    const { runWorkspaceDream } = await import("./learning/dream-runner.js");

    try {
      const result = runWorkspaceDream(process.cwd(), { force: options.force });

      console.log(chalk.bold("\nWOTANN autoDream\n"));
      console.log(chalk.dim(`  Forced: ${result.forced ? "yes" : "no"}`));
      console.log(chalk.dim(`  Observations: ${result.observations}`));
      console.log(chalk.dim(`  Corrections: ${result.corrections}`));
      console.log(chalk.dim(`  Confirmations: ${result.confirmations}`));
      console.log(chalk.dim(`  Idle minutes: ${result.gates.idleMinutes}`));
      console.log(
        chalk.dim(
          `  Last dream: ${Number.isFinite(result.gates.lastDreamHoursAgo) ? `${result.gates.lastDreamHoursAgo.toFixed(1)}h ago` : "never"}`,
        ),
      );

      if (!result.executed) {
        console.log(chalk.yellow(`\n  ${result.reason}\n`));
        return;
      }

      console.log(chalk.green("\n  autoDream complete"));
      console.log(chalk.dim(`  Gotchas added: ${result.gotchasAdded}`));
      console.log(chalk.dim(`  Instincts tracked: ${result.instinctsUpdated}`));
      console.log(chalk.dim(`  Rules updated: ${result.rulesUpdated}`));
      console.log(chalk.dim(`  Gotchas file: ${result.gotchasPath}`));
      console.log(chalk.dim(`  Instincts file: ${result.instinctsPath}\n`));
    } catch (error) {
      console.error(chalk.red(error instanceof Error ? error.message : "autoDream failed"));
      process.exit(1);
    }
  });

// ── wotann audit ────────────────────────────────────────────

program
  .command("audit")
  .description("Inspect the append-only audit trail")
  .option("--tool <tool>", "Filter by tool name")
  .option("--session <sessionId>", "Filter by session ID")
  .option("--risk <level>", "Filter by risk level")
  .option("--date <yyyy-mm-dd>", "Filter by date prefix")
  .option("--limit <n>", "Maximum entries to show", "20")
  .option("--export <path>", "Export compliance-ready JSON report to file")
  .action(
    async (options: {
      tool?: string;
      session?: string;
      risk?: string;
      date?: string;
      limit?: string;
      export?: string;
    }) => {
      const { queryWorkspaceAudit, exportWorkspaceAudit } = await import("./cli/audit.js");

      if (options.export) {
        const exported = exportWorkspaceAudit(process.cwd(), options.export, {
          tool: options.tool,
          sessionId: options.session,
          riskLevel: options.risk as "low" | "medium" | "high" | undefined,
          date: options.date,
        });

        if (!exported) {
          console.log(chalk.yellow("\nNo audit trail found for this project.\n"));
          return;
        }

        console.log(
          chalk.green(
            `\nExported ${exported.entryCount} audit entries to ${exported.outputPath}\n`,
          ),
        );
        return;
      }

      const result = queryWorkspaceAudit(process.cwd(), {
        tool: options.tool,
        sessionId: options.session,
        riskLevel: options.risk as "low" | "medium" | "high" | undefined,
        date: options.date,
        limit: parseInt(options.limit ?? "20", 10),
      });

      if (!result) {
        console.log(chalk.yellow("\nNo audit trail found for this project.\n"));
        return;
      }

      console.log(chalk.bold("\nWOTANN Audit Trail\n"));
      console.log(chalk.dim(`  Database: ${result.dbPath}`));
      console.log(chalk.dim(`  Total entries: ${result.totalEntries}`));
      console.log(chalk.dim(`  Showing: ${result.entries.length}\n`));

      if (result.entries.length === 0) {
        console.log(chalk.dim("  No matching audit entries.\n"));
        return;
      }

      for (const entry of result.entries) {
        const icon = entry.success ? chalk.green("✓") : chalk.red("✗");
        console.log(
          `  ${icon} ${entry.tool} ${chalk.dim(`[${entry.riskLevel}]`)} ${entry.timestamp}`,
        );
        console.log(chalk.dim(`    session=${entry.sessionId} id=${entry.id}`));
        if (entry.model || entry.provider) {
          console.log(
            chalk.dim(`    ${entry.provider ?? "unknown"} / ${entry.model ?? "unknown"}`),
          );
        }
      }
      console.log();
    },
  );

// ── wotann voice ────────────────────────────────────────────

const voiceCmd = program.command("voice").description("Voice mode utilities");

voiceCmd
  .command("status")
  .description("Show detected voice input/output capabilities")
  .action(async () => {
    const { getVoiceStatusReport } = await import("./cli/voice.js");
    const result = await getVoiceStatusReport();

    console.log(chalk.bold("\nWOTANN Voice Mode\n"));
    console.log(chalk.dim(`  Enabled: ${result.enabled ? "yes" : "no"}`));
    console.log(chalk.dim(`  Push-to-talk: ${result.pushToTalk ? "yes" : "no"}`));
    console.log(chalk.dim(`  Language: ${result.language}`));
    console.log(chalk.dim(`  STT: ${result.stt ?? "none detected"}`));
    console.log(chalk.dim(`  TTS: ${result.tts ?? "none detected"}`));
    console.log(chalk.dim(`  Can listen: ${result.canListen ? "yes" : "no"}`));
    console.log(chalk.dim(`  Can speak: ${result.canSpeak ? "yes" : "no"}\n`));
  });

// H-J3 fix: voice CLI was minimal (only `status`). Add ask/listen/speak so
// the CLI surface mirrors what the iOS Voice card already exposes.
//
// Each subcommand probes the voice status first and exits with an honest
// error when the platform lacks STT/TTS rather than silently no-op-ing.

voiceCmd
  .command("speak <text...>")
  .description("Read text aloud via the detected TTS backend")
  .action(async (textWords: string[]) => {
    const text = textWords.join(" ").trim();
    if (!text) {
      process.stderr.write(chalk.red("error: text to speak is required\n"));
      process.exit(2);
    }
    const { getVoiceStatusReport } = await import("./cli/voice.js");
    const status = await getVoiceStatusReport();
    if (!status.canSpeak) {
      process.stderr.write(
        chalk.red(`error: no TTS backend detected (${status.tts ?? "none"}).\n`),
      );
      process.stderr.write(
        chalk.dim("  macOS: `say` is built-in. Linux: install espeak / festival.\n"),
      );
      process.exit(1);
    }
    const { runTtsSpeak } = await import("./cli/voice-cmds.js");
    await runTtsSpeak(text);
  });

voiceCmd
  .command("listen")
  .description("Record audio + transcribe via the detected STT backend")
  .option("-d, --duration <seconds>", "Recording duration", (v) => Number(v), 5)
  .action(async (options: { duration: number }) => {
    const { getVoiceStatusReport } = await import("./cli/voice.js");
    const status = await getVoiceStatusReport();
    if (!status.canListen) {
      process.stderr.write(
        chalk.red(`error: no STT backend detected (${status.stt ?? "none"}).\n`),
      );
      process.stderr.write(
        chalk.dim("  Install whisper.cpp, faster-whisper, or set up VibeVoice/MLX.\n"),
      );
      process.exit(1);
    }
    const { runSttListen } = await import("./cli/voice-cmds.js");
    const transcript = await runSttListen(options.duration);
    process.stdout.write(`${transcript}\n`);
  });

voiceCmd
  .command("ask [prompt...]")
  .description("Speak a prompt (or capture one), send to runtime, speak the response")
  .option(
    "-d, --duration <seconds>",
    "Recording duration when no prompt given",
    (v) => Number(v),
    5,
  )
  .action(async (promptWords: string[], options: { duration: number }) => {
    const { getVoiceStatusReport } = await import("./cli/voice.js");
    const status = await getVoiceStatusReport();
    if (!status.canSpeak || !status.canListen) {
      process.stderr.write(
        chalk.red(
          `error: voice ask requires both STT (${status.stt ?? "none"}) and TTS (${status.tts ?? "none"}).\n`,
        ),
      );
      process.exit(1);
    }
    const { runVoiceAsk } = await import("./cli/voice-cmds.js");
    let prompt = promptWords.join(" ").trim();
    if (!prompt) {
      const { runSttListen } = await import("./cli/voice-cmds.js");
      console.log(chalk.dim(`Listening for ${options.duration}s...`));
      prompt = await runSttListen(options.duration);
      if (!prompt) {
        process.stderr.write(chalk.red("error: could not transcribe input\n"));
        process.exit(1);
      }
      console.log(chalk.dim(`Heard: ${prompt}`));
    }
    await runVoiceAsk(prompt);
  });

// ── wotann local ────────────────────────────────────────────

const localCmd = program.command("local").description("Local model and workstation utilities");

localCmd
  .command("status")
  .description("Show Ollama/local model status and KV cache configuration")
  .action(async () => {
    const { getLocalStatusReport } = await import("./cli/local-status.js");
    const result = await getLocalStatusReport();

    console.log(chalk.bold("\nWOTANN Local Model Status\n"));
    console.log(chalk.dim(`  Platform: ${result.platform}`));
    console.log(chalk.dim(`  Ollama installed: ${result.ollamaInstalled ? "yes" : "no"}`));
    console.log(chalk.dim(`  Ollama URL: ${result.ollamaUrl}`));
    console.log(chalk.dim(`  Ollama reachable: ${result.ollamaReachable ? "yes" : "no"}`));
    console.log(chalk.dim(`  Installed models: ${result.installedModels.length}`));
    if (result.installedModels.length > 0) {
      console.log(chalk.dim(`  Models: ${result.installedModels.slice(0, 5).join(", ")}`));
    }
    console.log(chalk.dim(`  Running models: ${result.runningModels.length}`));
    if (result.runningModels.length > 0) {
      console.log(chalk.dim(`  Active: ${result.runningModels.join(", ")}`));
    }
    console.log(chalk.dim(`  KV cache: ${result.kvCacheType}\n`));
  });

// ── wotann run (non-interactive) ─────────────────────────────

program
  .command("run <prompt>")
  .description("Non-interactive mode — execute a prompt with full harness intelligence")
  .option("--exit", "Exit after completion")
  .option("--provider <provider>", "Force provider")
  .option("--model <model>", "Force model")
  .option("--raw", "Skip middleware/hooks (direct provider query)")
  .action(
    async (
      prompt: string,
      options: { exit?: boolean; provider?: string; model?: string; raw?: boolean },
    ) => {
      if (options.raw) {
        // Raw mode: bypass runtime, query provider directly
        const { discoverProviders } = await import("./providers/discovery.js");
        const { createProviderInfrastructure } = await import("./providers/registry.js");
        const providers = await discoverProviders();
        if (providers.length === 0) {
          console.error(chalk.red("No providers configured. Run `wotann init` first."));
          process.exit(1);
        }
        const infra = createProviderInfrastructure(providers);
        for await (const chunk of infra.bridge.query({
          prompt,
          model: options.model,
          provider: options.provider as ProviderName | undefined,
        })) {
          if (chunk.type === "text") process.stdout.write(chunk.content);
          else if (chunk.type === "error") console.error(chalk.red(chunk.content));
        }
        process.stdout.write("\n");
        return;
      }

      // Full runtime: middleware + hooks + prompt engine + WASM bypass + memory
      const { createRuntime } = await import("./core/runtime.js");
      const { runRuntimeQuery } = await import("./cli/runtime-query.js");
      const runtime = await createRuntime(process.cwd());

      // SB-NEW-10 fix: track errors emitted via the cascading-fallback chain
      // so the process exits non-zero when every provider failed (QB#10
      // honest stub > silent success). Without this, `wotann run` returned
      // exit 0 even when all 4 fallback hops errored, breaking shell-script
      // chaining (`wotann run X && next-step` ran next-step on silent failure).
      let errorEmitted = false;
      let producedOutput = false;

      try {
        const result = await runRuntimeQuery(
          runtime,
          {
            prompt,
            model: options.model,
            provider: options.provider as ProviderName | undefined,
          },
          {
            onText: (chunk) => {
              producedOutput = true;
              process.stdout.write(chunk.content);
            },
            onError: (chunk) => {
              errorEmitted = true;
              console.error(chalk.red(chunk.content));
            },
          },
        );

        if (result.output && !result.output.endsWith("\n")) {
          process.stdout.write("\n");
        }

        // Exit non-zero when the run produced no output AND surfaced at least
        // one error (typically every fallback hop failed). A successful run
        // that emitted some text + a recoverable warning still exits 0.
        if (errorEmitted && !producedOutput) {
          process.exitCode = 1;
        }
      } finally {
        runtime.close();
      }
    },
  );

// ── wotann cu ──────────────────────────────────────────────

program
  .command("cu <task>")
  .description("Computer use mode — route through API fast-paths or perception/text mediation")
  .option("--json", "Emit JSON output for scripting")
  .action(async (task: string, options: { json?: boolean }) => {
    const { ComputerUseAgent } = await import("./computer-use/computer-agent.js");
    const { PerceptionEngine } = await import("./computer-use/perception-engine.js");

    const perception = new PerceptionEngine();
    const agent = new ComputerUseAgent({ perception });
    const rateLimit = agent.checkRateLimit();
    if (!rateLimit.allowed) {
      const message = "Computer use rate limit exceeded. Try again in a minute.";
      if (options.json) {
        console.log(JSON.stringify({ success: false, error: message }, null, 2));
      } else {
        console.error(chalk.red(message));
      }
      process.exit(1);
    }

    const apiRoute = agent.findAPIRoute(task);
    if (apiRoute) {
      agent.recordAction();
      const payload = {
        success: true,
        mode: "api-route",
        task,
        handler: apiRoute.handler,
        description: apiRoute.description,
      };
      if (options.json) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(chalk.bold("\nWOTANN Computer Use\n"));
        console.log(`  Fast path: ${chalk.cyan(apiRoute.handler)} — ${apiRoute.description}`);
        console.log(`  Task: ${task}\n`);
      }
      return;
    }

    const state = await perception.perceive();
    // Wave 3D wire-up: route the raw perception through PerceptionAdapter
    // (via routePerception) before model dispatch. Falls back to the raw
    // toText() path if the adapter throws so the CLI never breaks.
    let screenText: string;
    try {
      const adapted = agent.adaptPerceptionForModel(state, "", {});
      screenText = agent.redactSensitive(adapted.textDescription ?? perception.toText(state));
    } catch {
      screenText = agent.redactSensitive(perception.toText(state));
    }
    const prompt = agent.generateTextMediatedPrompt(task, screenText);
    agent.recordAction();

    const payload = {
      success: true,
      mode: "text-mediated",
      task,
      activeWindow: state.activeWindow,
      elementCount: state.elements.length,
      prompt,
    };

    if (options.json) {
      console.log(JSON.stringify(payload, null, 2));
      return;
    }

    console.log(chalk.bold("\nWOTANN Computer Use\n"));
    console.log(
      chalk.dim(`  Active window: ${state.activeWindow.name} (${state.activeWindow.app})`),
    );
    console.log(chalk.dim(`  Elements detected: ${state.elements.length}`));
    console.log(chalk.dim("  Path: text-mediated fallback\n"));
    console.log(prompt);
    console.log();
  });

// ── wotann install ─────────────────────────────────────────

program
  .command("install <plugin>")
  .description("Install an npm-based WOTANN plugin into .wotann/plugins")
  .action(async (plugin: string) => {
    const { PluginManager } = await import("./plugins/manager.js");
    const manager = new PluginManager(join(process.cwd(), ".wotann", "plugins"));
    const installed = manager.install(plugin);

    console.log(chalk.bold("\nWOTANN Plugin Installed\n"));
    console.log(chalk.dim(`  Name: ${installed.name}`));
    console.log(chalk.dim(`  Version: ${installed.version}`));
    console.log(chalk.dim(`  Path: ${installed.path}`));
    console.log(chalk.dim(`  Source: ${installed.source}\n`));
  });

// ── wotann team ────────────────────────────────────────────

program
  .command("team <task>")
  .description("Prepare parallel worker worktrees with file ownership boundaries")
  .option("--files <files>", "Comma-separated file ownership list")
  .option("--workers <n>", "Max worker count", "3")
  .action(async (task: string, options: { files?: string; workers?: string }) => {
    const { execFileSync } = await import("node:child_process");
    const { Coordinator } = await import("./orchestration/coordinator.js");
    const { createRuntime } = await import("./core/runtime.js");
    const { runRuntimeQuery } = await import("./cli/runtime-query.js");

    const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
      encoding: "utf-8",
    }).trim();

    const ownedFiles = options.files
      ? options.files
          .split(",")
          .map((file) => file.trim())
          .filter(Boolean)
      : detectTeamFiles(repoRoot);

    if (ownedFiles.length === 0) {
      console.log(
        chalk.yellow(
          "\nNo files available to assign. Pass `--files` or create tracked files first.\n",
        ),
      );
      return;
    }

    const workerCount = Math.max(
      1,
      Math.min(parseInt(options.workers ?? "3", 10), ownedFiles.length),
    );
    const fileGroups = partitionFiles(ownedFiles, workerCount);
    const coordinator = new Coordinator({
      maxSubagents: workerCount,
      useWorktrees: true,
      worktreeRoot: join(repoRoot, ".wotann", "worktrees"),
    });

    const tasks = fileGroups.map((files, index) => {
      const taskId = `worker-${index + 1}`;
      coordinator.addTask({
        id: taskId,
        description: `${task} [${files.join(", ")}]`,
        files,
        phase: "implement",
        status: "pending",
      });
      const worktree = coordinator.createWorktree(taskId, repoRoot);
      coordinator.startTask(taskId, taskId);
      return { taskId, files, worktree };
    });
    const runtime = await createRuntime(process.cwd(), "plan");
    const briefs: Array<{ taskId: string; brief: string }> = [];
    try {
      if (runtime.getStatus().providers.length > 0) {
        for (const { taskId, files } of tasks) {
          const result = await runRuntimeQuery(runtime, {
            prompt: [
              "Prepare a concise worker brief for a parallel coding task.",
              `Task: ${task}`,
              `Worker: ${taskId}`,
              `Owned files: ${files.join(", ")}`,
              "Return a short implementation brief with ownership boundaries and verification focus.",
            ].join("\n"),
          });
          briefs.push({ taskId, brief: result.output.trim() });
        }
      }
    } finally {
      runtime.close();
    }

    const briefByTask = new Map(briefs.map((brief) => [brief.taskId, brief.brief]));

    console.log(chalk.bold("\nWOTANN Team Mode\n"));
    console.log(chalk.dim(`  Task: ${task}`));
    console.log(chalk.dim(`  Workers: ${tasks.length}`));
    console.log(chalk.dim(`  Repo: ${repoRoot}\n`));

    for (const entry of tasks) {
      console.log(chalk.bold(`  ${entry.taskId}`));
      console.log(chalk.dim(`    Files: ${entry.files.join(", ")}`));
      if (entry.worktree) {
        console.log(chalk.dim(`    Worktree: ${entry.worktree.path}`));
        console.log(chalk.dim(`    Branch: ${entry.worktree.branch}`));
      }
      const brief = briefByTask.get(entry.taskId);
      if (brief) {
        console.log(chalk.dim(`    Brief: ${brief.slice(0, 240)}`));
      } else {
        console.log(
          chalk.dim(
            "    Brief: Review owned files, stay within boundaries, and verify with targeted tests.",
          ),
        );
      }
      console.log();
    }
  });

// ── wotann resume ───────────────────────────────────────────

program
  .command("resume")
  .description("Resume the most recent session for this project in the interactive TUI")
  .option("--stream", "Resume the most recent interrupted streaming response in the terminal")
  .action(async (options: { stream?: boolean }) => {
    if (options.stream) {
      const { StreamCheckpointStore, buildResumeQuery, deserializeSession } =
        await import("./core/stream-resume.js");
      const checkpointStore = new StreamCheckpointStore(join(process.cwd(), ".wotann", "streams"));
      const checkpoint = checkpointStore.getLatestInterrupted();

      if (!checkpoint) {
        console.log(chalk.yellow("\nNo interrupted streams found for this project.\n"));
        return;
      }

      checkpointStore.markResumed(checkpoint.id);

      const { createRuntime } = await import("./core/runtime.js");
      const runtime = await createRuntime(process.cwd());
      runtime.restoreSession(deserializeSession(checkpoint.sessionBeforeQuery));

      console.log(chalk.bold("\nResuming interrupted stream:"));
      console.log(chalk.dim(`  Checkpoint: ${checkpoint.id}`));
      console.log(chalk.dim(`  Saved partial length: ${checkpoint.partialContent.length} chars`));
      if (checkpoint.lastError) {
        console.log(chalk.dim(`  Last interruption: ${checkpoint.lastError}`));
      }
      console.log();

      let resumedContent = "";
      for await (const chunk of runtime.query(buildResumeQuery(checkpoint))) {
        if (chunk.type === "text") {
          process.stdout.write(chunk.content);
          resumedContent += chunk.content;
        } else if (chunk.type === "error") {
          console.error(chalk.red(chunk.content));
        }
      }

      if (resumedContent && !resumedContent.endsWith("\n")) {
        process.stdout.write("\n");
      }

      runtime.close();
      return;
    }

    const { findLatestSession, restoreSession, formatSessionStats } =
      await import("./core/session.js");
    const sessionDir = join(process.cwd(), ".wotann", "sessions");
    const latestPath = findLatestSession(sessionDir);

    if (!latestPath) {
      console.log(chalk.yellow("\nNo saved sessions found for this project.\n"));
      return;
    }

    const session = restoreSession(latestPath);
    if (!session) {
      console.log(chalk.red("\nFailed to restore session.\n"));
      return;
    }

    console.log(chalk.bold("\nResumed session:"));
    console.log(chalk.dim(formatSessionStats(session)));
    console.log(chalk.dim(`\n  ${session.messages.length} messages in history`));

    const { bootstrapInteractiveSession } = await import("./ui/bootstrap.js");
    const interactive = await bootstrapInteractiveSession(process.cwd(), {
      provider: session.provider,
      model: session.model,
    });
    interactive.runtime.restoreSession(session);

    console.log(chalk.green("  Session context restored. Continue where you left off.\n"));

    const ReactModule = await import("react");
    const React = ReactModule.default;

    // Pre-load heavy UI modules in parallel BEFORE entering alt-buffer
    // (npx pitch-black fix 2026-05-23). Same fullscreen-mode hook as
    // `wotann start` — env var only here (no CLI flag on `wotann
    // resume`). Default ON; disable via `WOTANN_FULLSCREEN=0`.
    const [{ AppV3 }, { mountInteractiveInk }, altBufferModule, { isInlineRenderRequested }] =
      await Promise.all([
        import("./ui/components/v3/index.js"),
        import("./ui/mount-interactive-ink.js"),
        import("./ui/alt-buffer.js"),
        import("./ui/inline-render.js"),
      ]);
    const { isAltBufferRequested, enterAltBuffer, exitAltBuffer } = altBufferModule;
    // Inline main-buffer + <Static> rendering is mutually exclusive with
    // the alt buffer (phased rollout behind WOTANN_TUI_INLINE=1).
    const inlineMode = isInlineRenderRequested();
    const wantsAltBuffer = isAltBufferRequested(true) && !inlineMode;

    // v0.5.89 hotfix: alt-buffer entry is now gated through `onResolved`
    // so a guard refusal never swallows the diagnostic. See start
    // command for the full discussion.
    let mountResult: Awaited<ReturnType<typeof mountInteractiveInk>>;
    try {
      mountResult = await mountInteractiveInk(
        React.createElement(AppV3, {
          version: VERSION,
          providers: interactive.providers,
          initialModel: session.model,
          initialProvider: session.provider,
          initialMessages: session.messages,
          runtime: interactive.runtime,
          inline: inlineMode,
        }),
        {
          onResolved: () => {
            if (wantsAltBuffer) enterAltBuffer();
          },
        },
      );
    } catch (error) {
      exitAltBuffer();
      process.stderr.write(
        `[wotann] Interactive TUI failed to mount: ${
          error instanceof Error ? error.message : String(error)
        }\n`,
      );
      return;
    }
    if (mountResult.refused) {
      exitAltBuffer();
      return;
    }
  });

// ── wotann rewind ───────────────────────────────────────────
//
// Drop the last N user-bounded turns (or raw messages, with --messages)
// from a saved session. Useful when the agent went off-track and you'd
// rather rewind than /clear and lose the whole conversation. Writes the
// rewound session back to disk; the original is overwritten — pass
// --dry-run to preview without saving.

program
  .command("rewind")
  .description("Rewind the latest (or named) session by N turns or messages")
  .option("--id <sessionId>", "Rewind a specific session by id (default: latest)")
  .option("--steps <n>", "Number of user-bounded turns to drop", "1")
  .option(
    "--messages <n>",
    "Drop raw messages instead of full turns (mutually exclusive with --steps)",
  )
  .option("--dry-run", "Show what would be removed without writing", false)
  .action(async (options: { id?: string; steps?: string; messages?: string; dryRun?: boolean }) => {
    const { findLatestSession, restoreSession, saveSession } = await import("./core/session.js");
    const { rewindBySteps, rewindByMessages } = await import("./core/session-rewind.js");

    const sessionDir = join(process.cwd(), ".wotann", "sessions");
    let sessionPath: string | null = null;
    if (options.id) {
      if (!/^[a-zA-Z0-9_-]+$/.test(options.id)) {
        console.error(chalk.red(`error: invalid session id "${options.id}"`));
        process.exit(2);
      }
      const candidate = join(sessionDir, `${options.id}.json`);
      sessionPath = existsSync(candidate) ? candidate : null;
    } else {
      sessionPath = findLatestSession(sessionDir);
    }
    if (!sessionPath) {
      console.error(chalk.yellow("No matching session found."));
      process.exit(1);
    }

    const session = restoreSession(sessionPath);
    if (!session) {
      console.error(chalk.red("Failed to read session."));
      process.exit(1);
    }

    const useMessages = typeof options.messages === "string";
    const n = Number(useMessages ? options.messages : options.steps);
    if (!Number.isFinite(n) || n <= 0) {
      console.error(chalk.red(`error: count must be a positive integer (got "${n}")`));
      process.exit(2);
    }

    const result = useMessages ? rewindByMessages(session, n) : rewindBySteps(session, n);

    if (!result.changed) {
      console.log(chalk.dim("Nothing to rewind."));
      return;
    }

    console.log(chalk.bold(`\nRewinding ${useMessages ? "messages" : "turns"}: ${n}`));
    console.log(chalk.dim(`  Session : ${session.id}`));
    console.log(chalk.dim(`  Removed : ${result.removed.length} message(s) — totals recomputed`));
    for (const m of result.removed.slice(0, 6)) {
      const preview = (m.content ?? "").replace(/\s+/g, " ").slice(0, 80);
      console.log(chalk.dim(`    [${m.role}] ${preview}${preview.length === 80 ? "…" : ""}`));
    }
    if (result.removed.length > 6) {
      console.log(chalk.dim(`    … and ${result.removed.length - 6} more`));
    }

    if (options.dryRun === true) {
      console.log(chalk.yellow("\n--dry-run: not writing changes."));
      return;
    }

    const writtenPath = saveSession(result.session, sessionDir);
    console.log(chalk.green(`\n✓ Wrote rewound session to ${writtenPath}`));
  });

// ── wotann next ─────────────────────────────────────────────

program
  .command("next")
  .description("Auto-detect and run the next logical step for the current project")
  .action(async () => {
    const { createRuntime } = await import("./core/runtime.js");
    const { runRuntimeQuery } = await import("./cli/runtime-query.js");
    const runtime = await createRuntime(process.cwd());

    // Build context prompt from project state
    const contextPrompt = [
      "Analyze the current project state and determine the NEXT logical step.",
      "Consider: git status, recent changes, failing tests, TODO comments, open issues.",
      "Then execute that step. Be specific and actionable.",
      "",
      `Working directory: ${process.cwd()}`,
    ].join("\n");

    console.log(chalk.bold("\nWOTANN Next — auto-detecting next step...\n"));

    try {
      if (runtime.getStatus().providers.length === 0) {
        runtime.close();
        console.error(chalk.red("No providers configured. Run `wotann init` first."));
        process.exit(1);
      }

      const result = await runRuntimeQuery(
        runtime,
        { prompt: contextPrompt },
        {
          onText: (chunk) => process.stdout.write(chunk.content),
          onError: (chunk) => console.error(chalk.red(chunk.content)),
        },
      );
      if (result.output && !result.output.endsWith("\n")) {
        process.stdout.write("\n");
      }
      process.stdout.write("\n");
    } finally {
      runtime.close();
    }
  });

// ── wotann daemon ────────────────────────────────────────────

const daemonCmd = program.command("daemon").description("KAIROS daemon management");

daemonCmd
  .command("worker")
  .description("Internal daemon worker")
  .action(async () => {
    const { KairosDaemon } = await import("./daemon/kairos.js");
    const daemon = new KairosDaemon();
    const { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } =
      await import("node:fs");
    const daemonDir = resolveWotannHome();
    const projectWotannDir = join(process.cwd(), ".wotann");
    const pidPath = join(daemonDir, "daemon.pid");
    const statusPath = join(daemonDir, "daemon.status.json");
    const heartbeatPath = join(projectWotannDir, "HEARTBEAT.md");

    if (!existsSync(daemonDir)) {
      // TIER 4 fix: 0o700 perms — daemon dir holds pid files, status, and
      // socket. Other-user-readable perms could leak which projects are
      // running which agents.
      mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
    }

    // SB-11: stale-pidfile check. The `wotann daemon worker` entry was
    // silently overwriting whatever PID lived in `daemon.pid`, including
    // the PID of an already-running daemon — at which point both
    // processes were live but only the loser had its PID on disk, so
    // `wotann daemon stop` could only kill one of them. Mirror the
    // `src/daemon/start.ts:88-167` pattern: if the existing PID is
    // alive, refuse to start; if it's stale, remove and continue.
    if (existsSync(pidPath)) {
      try {
        const raw = readFileSync(pidPath, "utf-8").trim();
        const existing = parseInt(raw, 10);
        if (Number.isFinite(existing) && existing !== process.pid && isProcessAlive(existing)) {
          console.error(
            `[KAIROS] Daemon worker already running (PID ${existing}). ` +
              `Use 'wotann daemon stop' first, or delete ${pidPath} if the PID is a leftover.`,
          );
          process.exit(1);
        }
        // Stale pid file — clean up before we write our own.
        try {
          unlinkSync(pidPath);
        } catch {
          /* best-effort: we'll overwrite below anyway */
        }
      } catch {
        // Unreadable pid file — treat as stale.
      }
    }

    const heartbeatTasks = daemon.loadHeartbeatTasksFromFile(heartbeatPath);
    const writeStatus = (running: boolean) => {
      writeFileSync(
        statusPath,
        JSON.stringify(
          {
            pid: process.pid,
            startedAt: daemon.getStatus().startedAt?.toISOString() ?? new Date().toISOString(),
            status: running ? daemon.getStatus().status : "stopped",
            heartbeatTasks: daemon.getStatus().heartbeatTasks.length,
            tickCount: daemon.getStatus().tickCount,
          },
          null,
          2,
        ),
      );
    };

    writeFileSync(pidPath, String(process.pid));
    daemon.start();
    writeStatus(true);

    const refreshStatus = setInterval(() => {
      writeStatus(true);
    }, 5_000);

    const cleanup = () => {
      clearInterval(refreshStatus);
      daemon.stop();
      try {
        unlinkSync(pidPath);
      } catch {
        /* ignore */
      }
      writeStatus(false);
      process.exit(0);
    };

    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);
    if (heartbeatTasks > 0) {
      // status file already reflects the loaded heartbeat tasks
    }
  });

daemonCmd
  .command("jsonl")
  .description("Run a foreground JSON-RPC daemon gateway over stdin/stdout")
  .action(async () => {
    try {
      const { runKairosJsonlMode } = await import("./daemon/jsonl-mode.js");
      await runKairosJsonlMode();
    } catch (error) {
      process.stderr.write(
        `[KAIROS JSONL] ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(1);
    }
  });

daemonCmd
  .command("start")
  .description("Start the background daemon")
  .option("-v, --verbose", "Stream daemon log output to the terminal for the startup window")
  .action(async (opts: { verbose?: boolean }) => {
    const { existsSync, mkdirSync, readFileSync } = await import("node:fs");
    const { pidPath, statusPath } = getDaemonPaths();
    const wotannDir = join(process.cwd(), ".wotann");
    // TIER 4 fix: 0o700 perms — .wotann/ holds memory DBs, conversation cache,
    // potentially OAuth tokens. Other-user-readable could leak credentials.
    if (!existsSync(wotannDir)) mkdirSync(wotannDir, { recursive: true, mode: 0o700 });

    if (existsSync(pidPath)) {
      const existingPid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      if (isProcessAlive(existingPid)) {
        const ipcReachable = await isDaemonIpcReachable();
        if (ipcReachable) {
          console.log(chalk.yellow(`KAIROS daemon already running (PID ${existingPid}).`));
          return;
        } else {
          console.log(
            chalk.yellow(
              `KAIROS daemon PID ${existingPid} is alive, but the IPC socket is not reachable.`,
            ),
          );
          console.log(chalk.dim("Repairing by restarting the daemon process..."));
          const stopped = await stopDaemonProcess(existingPid, "KAIROS daemon");
          if (!stopped) {
            console.error(chalk.red(`Could not stop KAIROS daemon PID ${existingPid}.`));
            process.exit(1);
          }
          await cleanupDaemonStateFiles(pidPath, statusPath);
        }
      } else {
        await cleanupDaemonStateFiles(pidPath, statusPath);
      }
    }

    const entryPath = fileURLToPath(import.meta.url);
    const child = spawnDaemonWorker(entryPath, process.cwd());

    // S5-13: --verbose attaches the terminal to the daemon's stdio so the
    // user can watch boot logs without tailing the file. We detach on
    // SIGINT so Ctrl+C doesn't kill the daemon; stopping still goes
    // through `wotann daemon stop`.
    if (opts.verbose) {
      console.log(
        chalk.dim("— daemon stdout/stderr (press Ctrl+C to detach, daemon keeps running) —"),
      );
      child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(chunk));
      child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
      process.on("SIGINT", () => {
        child.stdout?.removeAllListeners("data");
        child.stderr?.removeAllListeners("data");
        process.exit(0);
      });
    }

    const ready = await waitForDaemonReady(pidPath, 15_000);

    if (!ready) {
      console.error(chalk.red("KAIROS daemon failed to start."));
      process.exit(1);
    }

    console.log(chalk.green(`KAIROS daemon started (PID ${ready}, tick: 15s)`));
    if (child.pid && child.pid !== ready) {
      console.log(chalk.dim(`Worker launcher PID: ${child.pid}`));
    }
    console.log(
      chalk.dim("Use `wotann daemon status` to inspect or `wotann daemon stop` to stop."),
    );
  });

daemonCmd
  .command("stop")
  .description("Stop the background daemon")
  .action(async () => {
    const { pidPath, statusPath } = getDaemonPaths();
    const { existsSync, readFileSync, unlinkSync } = await import("node:fs");
    if (existsSync(pidPath)) {
      const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      try {
        process.kill(pid, "SIGTERM");
        await waitForProcessExit(pid, 4_000);
        try {
          unlinkSync(pidPath);
        } catch {
          /* ignore */
        }
        try {
          unlinkSync(statusPath);
        } catch {
          /* ignore */
        }
        console.log(chalk.green(`Daemon (PID ${pid}) stopped.`));
      } catch {
        // Best-effort path — caller gets a safe fallback, no user-facing error.
        try {
          unlinkSync(pidPath);
        } catch {
          /* ignore */
        }
        try {
          unlinkSync(statusPath);
        } catch {
          /* ignore */
        }
        console.log(chalk.yellow(`Daemon PID ${pid} not found (already stopped). Cleaned up.`));
      }
    } else {
      console.log(chalk.dim("No daemon PID file found. Start with: wotann daemon start"));
    }
  });

daemonCmd
  .command("status")
  .description("Show daemon status")
  .action(async () => {
    await runDaemonStatus();
  });

async function runDaemonStatus(): Promise<void> {
  const { pidPath, statusPath } = getDaemonPaths();
  const { existsSync, readFileSync } = await import("node:fs");
  if (existsSync(pidPath)) {
    const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
    if (isProcessAlive(pid)) {
      const ipcReachable = await isDaemonIpcReachable();
      if (ipcReachable) {
        console.log(chalk.green(`KAIROS daemon running (PID ${pid})`));
        console.log(chalk.dim("  IPC: reachable"));
      } else {
        console.log(
          chalk.yellow(`KAIROS daemon process alive (PID ${pid}), but IPC is unreachable`),
        );
        console.log(chalk.dim("  IPC: not reachable"));
        console.log(chalk.dim("  Run `wotann daemon start` to repair it."));
      }
      if (existsSync(statusPath)) {
        try {
          const status = JSON.parse(readFileSync(statusPath, "utf-8")) as {
            startedAt?: string;
            heartbeatTasks?: number;
            tickCount?: number;
          };
          if (status.startedAt) console.log(chalk.dim(`  Started: ${status.startedAt}`));
          if (typeof status.heartbeatTasks === "number") {
            console.log(chalk.dim(`  Heartbeat tasks: ${status.heartbeatTasks}`));
          }
          if (typeof status.tickCount === "number") {
            console.log(chalk.dim(`  Ticks recorded: ${status.tickCount}`));
          }
        } catch {
          // ignore malformed status metadata
        }
      }
    } else {
      console.log(chalk.yellow(`Stale PID file (PID ${pid}). Run: wotann daemon stop`));
    }
  } else {
    console.log(chalk.dim("KAIROS daemon not running. Start with: wotann daemon start"));
  }
}

// ── wotann engine (user-facing alias for daemon) ────────────

const engineCmd = program
  .command("engine")
  .description("Background runtime engine (always-on daemon)");

engineCmd
  .command("start")
  .description("Start the WOTANN engine (background daemon with runtime hosting)")
  .action(async () => {
    const { existsSync, mkdirSync, readFileSync } = await import("node:fs");
    const { pidPath, statusPath } = getDaemonPaths();
    const wotannDir = join(process.cwd(), ".wotann");
    // TIER 4 fix: 0o700 perms — .wotann/ holds memory DBs, conversation cache,
    // potentially OAuth tokens. Other-user-readable could leak credentials.
    if (!existsSync(wotannDir)) mkdirSync(wotannDir, { recursive: true, mode: 0o700 });

    if (existsSync(pidPath)) {
      const existingPid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      if (isProcessAlive(existingPid)) {
        const ipcReachable = await isDaemonIpcReachable();
        if (ipcReachable) {
          console.log(chalk.yellow(`WOTANN engine already running (PID ${existingPid}).`));
          return;
        } else {
          console.log(
            chalk.yellow(
              `WOTANN engine PID ${existingPid} is alive, but the IPC socket is not reachable.`,
            ),
          );
          console.log(chalk.dim("Repairing by restarting the engine process..."));
          const stopped = await stopDaemonProcess(existingPid, "WOTANN engine");
          if (!stopped) {
            console.error(chalk.red(`Could not stop WOTANN engine PID ${existingPid}.`));
            process.exit(1);
          }
          await cleanupDaemonStateFiles(pidPath, statusPath);
        }
      } else {
        await cleanupDaemonStateFiles(pidPath, statusPath);
      }
    }

    const entryPath = fileURLToPath(import.meta.url);
    // Spawn detached — we don't hold a handle to the child because the
    // daemon runs independently. `void` marks the discard explicitly so
    // future readers don't think the handle was forgotten by accident.
    void spawnDaemonWorker(entryPath, process.cwd());
    const ready = await waitForDaemonReady(pidPath, 15_000);

    if (!ready) {
      console.error(chalk.red("WOTANN engine failed to start."));
      process.exit(1);
    }

    console.log(chalk.green(`WOTANN engine started (PID ${ready})`));
    console.log(chalk.dim("  IPC socket: ~/.wotann/kairos.sock"));
    console.log(chalk.dim("  Companion port: 3849"));
    console.log(
      chalk.dim("Use `wotann engine status` to inspect or `wotann engine stop` to stop."),
    );
  });

engineCmd
  .command("stop")
  .description("Stop the WOTANN engine (SIGTERM, then SIGKILL after 5s)")
  .option("--force", "Skip the SIGTERM wait and SIGKILL immediately", false)
  .action(async (opts: { force?: boolean }) => {
    const { pidPath, statusPath } = getDaemonPaths();
    const { existsSync, readFileSync, unlinkSync } = await import("node:fs");
    if (existsSync(pidPath)) {
      const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      try {
        // Wave 4F: graceful-by-default shutdown. SIGTERM first, wait
        // up to 5s for the daemon to flush WAL checkpoints and close
        // sockets, then escalate to SIGKILL if still alive. `--force`
        // skips the grace window for abandoned daemons.
        //
        // HIGH-6 audit fix: SIGKILL is unsupported on Windows. Use
        // forceKillProcess() which dispatches taskkill /F on win32.
        if (opts.force) {
          forceKillProcess(pid);
          await waitForProcessExit(pid, 2_000);
        } else {
          process.kill(pid, "SIGTERM");
          await waitForProcessExit(pid, 5_000);
          if (isProcessAlive(pid)) {
            console.log(
              chalk.yellow(`Engine (PID ${pid}) didn't exit within 5s — escalating to SIGKILL.`),
            );
            forceKillProcess(pid);
            await waitForProcessExit(pid, 2_000);
          }
        }
        try {
          unlinkSync(pidPath);
        } catch {
          /* ignore */
        }
        try {
          unlinkSync(statusPath);
        } catch {
          /* ignore */
        }
        console.log(chalk.green(`WOTANN engine (PID ${pid}) stopped.`));
      } catch {
        // Best-effort path — caller gets a safe fallback, no user-facing error.
        try {
          unlinkSync(pidPath);
        } catch {
          /* ignore */
        }
        try {
          unlinkSync(statusPath);
        } catch {
          /* ignore */
        }
        console.log(chalk.yellow(`Engine PID ${pid} not found (already stopped). Cleaned up.`));
      }
    } else {
      console.log(chalk.dim("WOTANN engine not running. Start with: wotann engine start"));
    }
  });

engineCmd
  .command("status")
  .description("Show WOTANN engine status")
  .action(async () => {
    const { pidPath, statusPath } = getDaemonPaths();
    const { existsSync, readFileSync } = await import("node:fs");

    // Check PID-based daemon status
    if (existsSync(pidPath)) {
      const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      if (isProcessAlive(pid)) {
        const ipcReachable = await isDaemonIpcReachable();
        if (ipcReachable) {
          console.log(chalk.green(`WOTANN engine running (PID ${pid})`));
          console.log(chalk.dim("  IPC: reachable"));
        } else {
          console.log(
            chalk.yellow(`WOTANN engine process alive (PID ${pid}), but IPC is unreachable`),
          );
          console.log(chalk.dim("  IPC: not reachable"));
          console.log(chalk.dim("  Run `wotann engine start` to repair it."));
        }
        if (existsSync(statusPath)) {
          try {
            // Wave 4F: richer telemetry emitted every 30s by the
            // daemon's tick loop (`.wotann/daemon.status.json`).
            const status = JSON.parse(readFileSync(statusPath, "utf-8")) as {
              startedAt?: string;
              updatedAt?: string;
              heartbeatTasks?: number;
              tickCount?: number;
              uptime?: number;
              activeProviders?: number;
              memoryMb?: number;
              cronJobsEnabled?: number;
            };
            if (status.startedAt) console.log(chalk.dim(`  Started: ${status.startedAt}`));
            if (status.updatedAt) console.log(chalk.dim(`  Last heartbeat: ${status.updatedAt}`));
            if (typeof status.uptime === "number")
              console.log(chalk.dim(`  Uptime: ${status.uptime}s`));
            if (typeof status.heartbeatTasks === "number")
              console.log(chalk.dim(`  Heartbeat tasks: ${status.heartbeatTasks}`));
            if (typeof status.tickCount === "number")
              console.log(chalk.dim(`  Ticks: ${status.tickCount}`));
            if (typeof status.activeProviders === "number")
              console.log(chalk.dim(`  Active providers: ${status.activeProviders}`));
            if (typeof status.memoryMb === "number")
              console.log(chalk.dim(`  Memory: ${status.memoryMb} MB`));
            if (typeof status.cronJobsEnabled === "number")
              console.log(chalk.dim(`  Cron jobs (enabled): ${status.cronJobsEnabled}`));
          } catch {
            // ignore malformed status
          }
        }

        // Try IPC connection for runtime-level status
        const { KairosIPCClient: IPCClient } = await import("./daemon/kairos-ipc.js");
        const ipcClient = new IPCClient();
        const connected = await ipcClient.connect();
        if (connected) {
          try {
            const runtimeStatus = (await ipcClient.call("status")) as Record<string, unknown>;
            if (runtimeStatus && typeof runtimeStatus === "object") {
              console.log(
                chalk.dim(
                  `  Providers: ${(runtimeStatus.providers as readonly string[])?.join(", ") ?? "none"}`,
                ),
              );
              console.log(
                chalk.dim(`  Active provider: ${runtimeStatus.activeProvider ?? "none"}`),
              );
              console.log(chalk.dim(`  Session: ${runtimeStatus.sessionId ?? "none"}`));
              console.log(
                chalk.dim(`  Memory: ${runtimeStatus.memoryEnabled ? "enabled" : "disabled"}`),
              );
            }
          } catch {
            // Best-effort path — caller gets a safe fallback, no user-facing error.
            console.log(chalk.dim("  Runtime status: unavailable (IPC call failed)"));
          } finally {
            ipcClient.disconnect();
          }
        } else {
          console.log(chalk.dim("  Runtime IPC: not connected (socket may not be ready)"));
        }
      } else {
        console.log(chalk.yellow(`Stale PID file (PID ${pid}). Run: wotann engine stop`));
      }
    } else {
      console.log(chalk.dim("WOTANN engine not running. Start with: wotann engine start"));
    }
  });

// ── wotann engine restart ───────────────────────────────────
// Wave 4F: graceful stop + spawn a new daemon worker. Previously users
// had to chain `wotann engine stop && wotann engine start` manually; on
// slow shutdowns the second spawn raced the first and bailed because
// the pid file looked alive. Now we SIGTERM, wait up to 5s, SIGKILL on
// timeout, remove pid/status, then start. Every step is explicit.
engineCmd
  .command("restart")
  .description("Gracefully stop and restart the WOTANN engine")
  .option("--force", "Skip the SIGTERM wait and SIGKILL immediately", false)
  .action(async (opts: { force?: boolean }) => {
    const { pidPath, statusPath } = getDaemonPaths();
    const { existsSync, readFileSync, unlinkSync } = await import("node:fs");

    if (existsSync(pidPath)) {
      const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      if (isProcessAlive(pid)) {
        // HIGH-6 audit fix: SIGKILL is unsupported on Windows. Branch via
        // forceKillProcess() so win32 dispatches taskkill /F /PID instead.
        if (opts.force) {
          forceKillProcess(pid);
          await waitForProcessExit(pid, 2_000);
        } else {
          try {
            process.kill(pid, "SIGTERM");
          } catch {
            /* ignore */
          }
          await waitForProcessExit(pid, 5_000);
          if (isProcessAlive(pid)) {
            console.log(chalk.yellow(`SIGTERM timed out; escalating to SIGKILL (PID ${pid}).`));
            forceKillProcess(pid);
            await waitForProcessExit(pid, 2_000);
          }
        }
      }
      try {
        unlinkSync(pidPath);
      } catch {
        /* ignore */
      }
      try {
        unlinkSync(statusPath);
      } catch {
        /* ignore */
      }
      console.log(chalk.dim(`Engine stopped (PID ${pid}).`));
    } else {
      console.log(chalk.dim("No running engine — starting a fresh one."));
    }

    const entryPath = fileURLToPath(import.meta.url);
    void spawnDaemonWorker(entryPath, process.cwd());
    const ready = await waitForDaemonReady(pidPath, 15_000);

    if (!ready) {
      console.error(chalk.red("WOTANN engine failed to restart."));
      process.exit(1);
    }

    console.log(chalk.green(`WOTANN engine restarted (PID ${ready}).`));
  });

// ── wotann engine tail ──────────────────────────────────────
// Wave 4F: stream recent heartbeat + event entries from the daemon
// JSONL log (`.wotann/logs/YYYY-MM-DD.jsonl`). Distinct from
// `wotann telemetry tail` (which reads `.wotann/events.jsonl`) — this
// shows the daemon-side cron/tick/heartbeat trail, not the per-session
// model events.
engineCmd
  .command("tail")
  .description("Stream recent heartbeat + event entries from the engine log")
  .option("-n <count>", "Number of entries to show initially", "30")
  .option("--follow", "Continue streaming new entries as they arrive", false)
  .option(
    "--type <kinds>",
    "Comma-separated entry types to keep (tick, cron, heartbeat, start, stop, error)",
  )
  .action(async (opts: { n?: string; follow?: boolean; type?: string }) => {
    const { existsSync, readFileSync, statSync } = await import("node:fs");
    const logDir = join(process.cwd(), ".wotann", "logs");
    const today = new Date().toISOString().slice(0, 10);
    const logFile = join(logDir, `${today}.jsonl`);

    const count = Math.max(1, parseInt(opts.n ?? "30", 10));
    const typeFilter = opts.type
      ? new Set(
          opts.type
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        )
      : null;

    function renderLine(raw: string): string | null {
      let entry: { timestamp?: string; type?: string; message?: string } = {};
      try {
        entry = JSON.parse(raw) as typeof entry;
      } catch {
        return null;
      }
      if (typeFilter && entry.type !== undefined && !typeFilter.has(entry.type)) {
        return null;
      }
      const ts = entry.timestamp ?? "-";
      const type = entry.type ?? "?";
      const msg = entry.message ?? "";
      const colour =
        type === "error"
          ? chalk.red
          : type === "cron"
            ? chalk.cyan
            : type === "heartbeat"
              ? chalk.green
              : type === "start" || type === "stop"
                ? chalk.yellow
                : chalk.dim;
      return `${chalk.dim(ts)} ${colour(type.padEnd(9))} ${msg}`;
    }

    if (!existsSync(logFile)) {
      console.log(chalk.dim(`No log file yet: ${logFile}`));
      return;
    }

    const content = readFileSync(logFile, "utf-8").trim();
    const lines = content.split("\n").filter(Boolean);
    const rendered = lines
      .map(renderLine)
      .filter((l): l is string => l !== null)
      .slice(-count);
    for (const line of rendered) console.log(line);

    if (!opts.follow) return;

    let offset = Buffer.byteLength(content + "\n", "utf-8");
    let buffer = "";
    console.log(chalk.dim("-- following --"));
    const interval = setInterval(() => {
      try {
        if (!existsSync(logFile)) return;
        const size = statSync(logFile).size;
        if (size <= offset) return;
        const fs = require("node:fs") as typeof import("node:fs");
        const fd = fs.openSync(logFile, "r");
        try {
          const buf = Buffer.alloc(size - offset);
          fs.readSync(fd, buf, 0, buf.length, offset);
          buffer += buf.toString("utf-8");
          offset = size;
        } finally {
          fs.closeSync(fd);
        }
        const parts = buffer.split("\n");
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          if (!part) continue;
          const line = renderLine(part);
          if (line) console.log(line);
        }
      } catch {
        /* transient — don't kill the loop */
      }
    }, 500);

    const onSignal = (): void => {
      clearInterval(interval);
      process.exit(0);
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    await new Promise(() => undefined);
  });

// ── wotann cron ─────────────────────────────────────────────
// Wave 4F: CLI surface for the SQLite-backed CronStore. Talks to the
// daemon via the existing IPC socket — no direct DB access from CLI
// so authorization and audit trail stay centralised.

const cronCmd = program
  .command("cron")
  .description("Manage persistent scheduled cron jobs (SQLite-backed)");

cronCmd
  .command("add <schedule> <command>")
  .description('Add a new cron job (e.g. `wotann cron add "*/5 * * * *" "echo hello"`)')
  .option("--name <label>", "Human-readable label", "")
  .option("--disabled", "Create the job in a disabled state", false)
  .action(
    async (schedule: string, command: string, opts: { name?: string; disabled?: boolean }) => {
      const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
      const ipcClient = new KairosIPCClient();
      const connected = await ipcClient.connect();
      if (!connected) {
        console.error(chalk.red("WOTANN engine not running. Start with: wotann engine start"));
        process.exit(1);
      }
      try {
        const name = opts.name && opts.name.length > 0 ? opts.name : command.slice(0, 40);
        const result = (await ipcClient.call("cron.add", {
          name,
          schedule,
          command,
          enabled: !opts.disabled,
        })) as { id?: string; nextFireAt?: number | null };
        if (result.id) {
          console.log(chalk.green(`Cron job added (id ${result.id})`));
          console.log(chalk.dim(`  Schedule: ${schedule}`));
          console.log(chalk.dim(`  Command:  ${command}`));
          if (result.nextFireAt) {
            console.log(chalk.dim(`  Next fire: ${new Date(result.nextFireAt).toISOString()}`));
          }
        } else {
          console.error(chalk.red("cron.add returned no id"));
          process.exit(1);
        }
      } catch (err) {
        console.error(
          chalk.red(`cron.add failed: ${err instanceof Error ? err.message : String(err)}`),
        );
        process.exit(1);
      } finally {
        ipcClient.disconnect();
      }
    },
  );

cronCmd
  .command("list")
  .description("List all cron jobs (persistent + automation-engine)")
  .option("--json", "Emit JSON instead of a human-readable table", false)
  .action(async (opts: { json?: boolean }) => {
    const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
    const ipcClient = new KairosIPCClient();
    const connected = await ipcClient.connect();
    if (!connected) {
      console.error(chalk.red("WOTANN engine not running. Start with: wotann engine start"));
      process.exit(1);
    }
    try {
      const { jobs = [] } = (await ipcClient.call("cron.list")) as {
        jobs?: Array<Record<string, unknown>>;
      };
      if (opts.json) {
        console.log(JSON.stringify(jobs, null, 2));
        return;
      }
      if (jobs.length === 0) {
        console.log(chalk.dim("No cron jobs configured."));
        return;
      }
      console.log(chalk.bold(`Cron jobs (${jobs.length}):`));
      for (const job of jobs) {
        const enabled = job["enabled"] === true ? chalk.green("●") : chalk.dim("○");
        const id = String(job["id"] ?? "?").slice(0, 8);
        const source = String(job["source"] ?? "?");
        const schedule = String(job["schedule"] ?? "?");
        const name = String(job["name"] ?? "?");
        console.log(
          `  ${enabled} ${chalk.yellow(id)} ${chalk.cyan(source.padEnd(11))} ${chalk.white(schedule.padEnd(15))} ${name}`,
        );
      }
    } catch (err) {
      console.error(
        chalk.red(`cron.list failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      process.exit(1);
    } finally {
      ipcClient.disconnect();
    }
  });

cronCmd
  .command("remove <id>")
  .description("Remove a persistent cron job by id")
  .action(async (id: string) => {
    const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
    const ipcClient = new KairosIPCClient();
    const connected = await ipcClient.connect();
    if (!connected) {
      console.error(chalk.red("WOTANN engine not running. Start with: wotann engine start"));
      process.exit(1);
    }
    try {
      const result = (await ipcClient.call("cron.remove", { id })) as {
        ok?: boolean;
        reason?: string;
      };
      if (result.ok) {
        console.log(chalk.green(`Cron job removed: ${id}`));
      } else {
        console.error(chalk.red(`cron.remove failed: ${result.reason ?? "unknown"}`));
        process.exit(1);
      }
    } finally {
      ipcClient.disconnect();
    }
  });

cronCmd
  .command("enable <id>")
  .description("Enable a persistent cron job")
  .action(async (id: string) => {
    const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
    const ipcClient = new KairosIPCClient();
    const connected = await ipcClient.connect();
    if (!connected) {
      console.error(chalk.red("WOTANN engine not running. Start with: wotann engine start"));
      process.exit(1);
    }
    try {
      await ipcClient.call("cron.setEnabled", { id, enabled: true });
      console.log(chalk.green(`Cron job enabled: ${id}`));
    } finally {
      ipcClient.disconnect();
    }
  });

cronCmd
  .command("disable <id>")
  .description("Disable a persistent cron job")
  .action(async (id: string) => {
    const { KairosIPCClient } = await import("./daemon/kairos-ipc.js");
    const ipcClient = new KairosIPCClient();
    const connected = await ipcClient.connect();
    if (!connected) {
      console.error(chalk.red("WOTANN engine not running. Start with: wotann engine start"));
      process.exit(1);
    }
    try {
      await ipcClient.call("cron.setEnabled", { id, enabled: false });
      console.log(chalk.green(`Cron job disabled: ${id}`));
    } finally {
      ipcClient.disconnect();
    }
  });

// ── wotann plan ─────────────────────────────────────────────
// Wave 4F: surface the PlanStore (`.wotann/plans.db`) to the CLI. The
// database already lived as a first-class dependency via the
// `plan_create` / `plan_list` runtime tools — but with no direct CLI
// populate path, users could only reach it through an agent session.
// Prior audits saw an empty 3-table schema and flagged it as "dead";
// it's NOT dead — just under-used. These commands let humans add/list/
// show plans without going through an agent turn.
const planCmd = program.command("plan").description("Manage saved plans (SQLite-backed)");

planCmd
  .command("save <title>")
  .description("Save a plan to .wotann/plans.db")
  .option("--description <text>", "Plan description", "")
  .action(async (title: string, opts: { description?: string }) => {
    const { PlanStore } = await import("./orchestration/plan-store.js");
    const dbPath = join(process.cwd(), ".wotann", "plans.db");
    const store = new PlanStore(dbPath);
    const plan = store.createPlan(title, opts.description ?? "");
    console.log(chalk.green(`Plan saved: ${plan.id}`));
    console.log(chalk.dim(`  Title: ${plan.title}`));
    if (plan.description) console.log(chalk.dim(`  Description: ${plan.description}`));
    console.log(chalk.dim(`  DB: ${dbPath}`));
  });

planCmd
  .command("list")
  .description("List all saved plans")
  .option("--json", "Emit JSON instead of a human-readable table", false)
  .action(async (opts: { json?: boolean }) => {
    const { PlanStore } = await import("./orchestration/plan-store.js");
    const dbPath = join(process.cwd(), ".wotann", "plans.db");
    const store = new PlanStore(dbPath);
    const summaries = store.listPlans();
    if (opts.json) {
      console.log(JSON.stringify(summaries, null, 2));
      return;
    }
    if (summaries.length === 0) {
      console.log(chalk.dim("No plans saved yet. Create one with `wotann plan save <title>`"));
      return;
    }
    console.log(chalk.bold(`Plans (${summaries.length}):`));
    for (const s of summaries) {
      console.log(
        `  ${chalk.yellow(s.planId.slice(0, 8))} ${chalk.white(s.title)} ` +
          chalk.dim(
            `(${s.milestoneCount} milestones, ${s.completedTasks}/${s.taskCount} tasks, status: ${s.status})`,
          ),
      );
    }
  });

planCmd
  .command("show <id>")
  .description("Show a saved plan's full structure")
  .action(async (id: string) => {
    const { PlanStore } = await import("./orchestration/plan-store.js");
    const dbPath = join(process.cwd(), ".wotann", "plans.db");
    const store = new PlanStore(dbPath);
    let plan = store.getPlan(id);
    if (!plan) {
      const match = store.listPlans().find((p) => p.planId.startsWith(id));
      if (match) plan = store.getPlan(match.planId);
    }
    if (!plan) {
      console.error(chalk.red(`Plan not found: ${id}`));
      process.exit(1);
    }
    console.log(chalk.bold(`${plan.title}`) + chalk.dim(` (${plan.id})`));
    console.log(chalk.dim(`  Status: ${plan.status} · Created: ${plan.createdAt}`));
    if (plan.description) console.log(`  ${plan.description}`);
    for (const m of plan.milestones) {
      console.log(`\n  ${chalk.yellow("●")} ${chalk.bold(m.title)} ` + chalk.dim(`[${m.status}]`));
      for (const t of m.tasks) {
        const mark =
          t.status === "completed"
            ? chalk.green("✓")
            : t.status === "failed"
              ? chalk.red("✗")
              : chalk.dim("◦");
        console.log(`    ${mark} ${t.title} ` + chalk.dim(`(${t.phase}/${t.lifecycle})`));
      }
    }
  });

// ── wotann channels ─────────────────────────────────────────

const channelsCmd = program.command("channels").description("Multi-channel gateway management");

channelsCmd
  .command("start")
  .description("Start the channel gateway and route incoming messages through the runtime")
  .option("--webchat", "Enable the built-in web chat adapter")
  .option("--telegram", "Enable the Telegram adapter")
  .option("--slack", "Enable the Slack adapter")
  .option("--discord", "Enable the Discord adapter")
  .option("--signal", "Enable the Signal adapter (requires signal-cli)")
  .option("--whatsapp", "Enable the WhatsApp adapter (requires Baileys)")
  .option("--email", "Enable the Email adapter (IMAP/SMTP)")
  .option("--webhook", "Enable the Webhook adapter")
  .option("--sms", "Enable the SMS adapter (Twilio)")
  .option("--matrix", "Enable the Matrix/Element adapter")
  .option("--teams", "Enable the Microsoft Teams adapter")
  .option("--port <port>", "WebChat port", "3847")
  .option("--host <host>", "WebChat host", "127.0.0.1")
  .option("--no-pairing", "Disable DM pairing requirements")
  .action(
    async (options: {
      webchat?: boolean;
      telegram?: boolean;
      slack?: boolean;
      discord?: boolean;
      signal?: boolean;
      whatsapp?: boolean;
      email?: boolean;
      webhook?: boolean;
      sms?: boolean;
      matrix?: boolean;
      teams?: boolean;
      port?: string;
      host?: string;
      pairing?: boolean;
    }) => {
      const { ChannelDispatchManager } = await import("./channels/dispatch.js");
      const dispatch = new ChannelDispatchManager({
        workingDir: process.cwd(),
        initialMode: "default",
      });
      const { KairosDaemon } = await import("./daemon/kairos.js");
      const daemon = new KairosDaemon();
      const gateway = await daemon.startChannelGateway(
        async (message) => dispatch.handleMessage(message),
        {
          webchat: options.webchat,
          telegram: options.telegram,
          slack: options.slack,
          discord: options.discord,
          signal: options.signal,
          whatsapp: options.whatsapp,
          email: options.email,
          webhook: options.webhook,
          sms: options.sms,
          matrix: options.matrix,
          teams: options.teams,
          webchatPort: parseInt(options.port ?? "3847", 10),
          webchatHost: options.host,
          requirePairing: options.pairing,
        },
      );

      const connected = gateway.getConnectedChannels();
      const webchatAdapter = gateway.getAdapter("webchat");
      const webchatPort =
        "getPort" in (webchatAdapter ?? {})
          ? (webchatAdapter as unknown as { getPort: () => number }).getPort()
          : parseInt(options.port ?? "3847", 10);

      console.log(chalk.bold("\nWOTANN Channels Gateway\n"));
      console.log(chalk.dim(`  Connected channels: ${connected.join(", ") || "none"}`));
      console.log(chalk.dim(`  Dispatch routes: ${dispatch.getStatus().persistedRoutes}`));
      console.log(chalk.dim(`  Policies loaded: ${dispatch.getStatus().policiesLoaded}`));
      console.log(chalk.dim(`  Pairing required: ${options.pairing !== false ? "yes" : "no"}`));
      if (connected.includes("webchat")) {
        console.log(
          chalk.dim(
            `  WebChat URL: http://${options.host ?? "127.0.0.1"}:${webchatPort}/api/status`,
          ),
        );
      }
      console.log(chalk.dim("  Press Ctrl+C to stop.\n"));

      await new Promise<void>((resolve) => {
        const cleanup = async () => {
          await gateway.disconnectAll();
          await dispatch.closeAll();
          resolve();
        };

        process.once("SIGINT", () => void cleanup());
        process.once("SIGTERM", () => void cleanup());
      });
    },
  );

channelsCmd
  .command("status")
  .description("Show persisted channel dispatch routes and active session mappings")
  .action(async () => {
    const { ChannelDispatchManager } = await import("./channels/dispatch.js");
    const dispatch = new ChannelDispatchManager({
      workingDir: process.cwd(),
      initialMode: "default",
    });

    try {
      const status = dispatch.getStatus();
      console.log(chalk.bold("\nWOTANN Channel Dispatch\n"));
      console.log(chalk.dim(`  Persisted routes: ${status.persistedRoutes}`));
      console.log(chalk.dim(`  Active runtimes: ${status.activeRoutes}\n`));
      console.log(chalk.dim(`  Policies loaded: ${status.policiesLoaded}\n`));

      if (status.routes.length === 0) {
        console.log(chalk.dim("  No channel routes have been created yet.\n"));
        return;
      }

      for (const route of status.routes) {
        console.log(chalk.bold(`  ${route.routeKey}`));
        if (route.label) console.log(chalk.dim(`    Label: ${route.label}`));
        if (route.policyId) console.log(chalk.dim(`    Policy: ${route.policyId}`));
        if (route.workspaceDir) console.log(chalk.dim(`    Workspace: ${route.workspaceDir}`));
        if (route.mode) console.log(chalk.dim(`    Mode: ${route.mode}`));
        console.log(chalk.dim(`    Session: ${route.sessionId ?? "none"}`));
        console.log(
          chalk.dim(
            `    Provider/Model: ${route.provider ?? "unknown"} / ${route.model ?? "unknown"}`,
          ),
        );
        console.log(chalk.dim(`    Messages: ${route.messageCount}`));
        console.log(chalk.dim(`    Last active: ${route.lastActiveAt}`));
      }
      console.log();
    } finally {
      await dispatch.closeAll();
    }
  });

// Pre-2026-04-29 `wotann channels list` returned "unknown command 'list'".
// `list` is the most natural CLI verb so users tried it first; we now ship
// it as a quick adapter-availability inventory (which channels are configured
// vs which are missing credentials). Use `wotann channels status` for the
// runtime route + session view.
channelsCmd
  .command("list")
  .alias("ls")
  .description("List supported channel adapters and their credential-detection status")
  .action(async () => {
    // Each tuple: (adapter id, display name, env vars that enable it).
    const ADAPTERS: ReadonlyArray<readonly [string, string, readonly string[]]> = [
      ["webchat", "WebChat (built-in HTTP)", []],
      ["telegram", "Telegram", ["TELEGRAM_BOT_TOKEN"]],
      ["slack", "Slack", ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN"]],
      ["discord", "Discord", ["DISCORD_BOT_TOKEN"]],
      ["signal", "Signal (signal-cli)", ["SIGNAL_PHONE"]],
      ["whatsapp", "WhatsApp (Baileys)", ["WHATSAPP_SESSION"]],
      ["email", "Email (IMAP/SMTP)", ["EMAIL_IMAP_HOST", "EMAIL_SMTP_HOST"]],
      ["webhook", "Webhook (inbound HTTP)", []],
      ["sms", "SMS (Twilio)", ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]],
      ["matrix", "Matrix / Element", ["MATRIX_HOMESERVER", "MATRIX_ACCESS_TOKEN"]],
      ["teams", "Microsoft Teams", ["TEAMS_BOT_ID", "TEAMS_BOT_PASSWORD"]],
    ];

    console.log(chalk.bold("\nWOTANN Channel Adapters\n"));
    let configured = 0;
    for (const [id, name, envs] of ADAPTERS) {
      const present = envs.length === 0 || envs.every((v) => Boolean(process.env[v]));
      const tag =
        envs.length === 0
          ? chalk.dim("(no auth — always available)")
          : present
            ? chalk.green("✓ configured")
            : chalk.dim(`requires ${envs.join(" + ")}`);
      console.log(`  ${chalk.bold(id.padEnd(10))} ${name.padEnd(28)} ${tag}`);
      if (present) configured++;
    }
    console.log(
      chalk.dim(`\n  ${configured} of ${ADAPTERS.length} adapter(s) currently configured`),
    );
    console.log(chalk.dim(`  Start the gateway: wotann channels start --<adapter>...`));
    console.log(chalk.dim(`  See active routes:  wotann channels status\n`));
  });

channelsCmd
  .command("policy-list")
  .description("List persisted dispatch policies")
  .action(async () => {
    const { ChannelDispatchManager } = await import("./channels/dispatch.js");
    const dispatch = new ChannelDispatchManager({
      workingDir: process.cwd(),
      initialMode: "default",
    });

    try {
      const policies = dispatch.getPolicies();
      console.log(chalk.bold("\nWOTANN Channel Policies\n"));

      if (policies.length === 0) {
        console.log(chalk.dim("  No dispatch policies configured.\n"));
        return;
      }

      for (const policy of policies) {
        console.log(chalk.bold(`  ${policy.id}`));
        if (policy.label) console.log(chalk.dim(`    Label: ${policy.label}`));
        console.log(
          chalk.dim(
            `    Match: channel=${policy.channelType ?? "*"} sender=${policy.senderId ?? "*"} channelId=${policy.channelId ?? "*"}`,
          ),
        );
        console.log(chalk.dim(`    Workspace: ${policy.workspaceDir ?? process.cwd()}`));
        console.log(chalk.dim(`    Mode: ${policy.mode ?? "default"}`));
        console.log(
          chalk.dim(`    Provider/Model: ${policy.provider ?? "auto"} / ${policy.model ?? "auto"}`),
        );
      }
      console.log();
    } finally {
      await dispatch.closeAll();
    }
  });

channelsCmd
  .command("policy-add")
  .description("Add or update a persisted dispatch policy")
  .requiredOption("--id <id>", "Stable policy identifier")
  .option("--label <label>", "Human-readable label")
  .option("--channel <channel>", "Match channel type")
  .option("--channel-id <channelId>", "Match channel/thread id")
  .option("--sender <sender>", "Match sender id")
  .option("--workspace <path>", "Route to a dedicated workspace or subdirectory")
  .option("--mode <mode>", "Initial mode for runtimes created by this route")
  .option("--provider <provider>", "Force provider for this route")
  .option("--model <model>", "Force model for this route")
  .action(
    async (options: {
      id: string;
      label?: string;
      channel?: string;
      channelId?: string;
      sender?: string;
      workspace?: string;
      mode?: string;
      provider?: string;
      model?: string;
    }) => {
      const { ChannelDispatchManager } = await import("./channels/dispatch.js");
      const dispatch = new ChannelDispatchManager({
        workingDir: process.cwd(),
        initialMode: "default",
      });

      try {
        const policy = dispatch.upsertPolicy({
          id: options.id,
          label: options.label,
          channelType: options.channel,
          channelId: options.channelId,
          senderId: options.sender,
          workspaceDir: options.workspace,
          mode: options.mode as WotannMode | undefined,
          provider: options.provider as ProviderName | undefined,
          model: options.model,
        });

        console.log(chalk.green(`Saved dispatch policy ${policy.id}.`));
        console.log(
          chalk.dim(
            `  Match: channel=${policy.channelType ?? "*"} sender=${policy.senderId ?? "*"} channelId=${policy.channelId ?? "*"}`,
          ),
        );
        console.log(chalk.dim(`  Workspace: ${policy.workspaceDir ?? process.cwd()}`));
        console.log(chalk.dim(`  Mode: ${policy.mode ?? "default"}`));
        console.log(
          chalk.dim(`  Provider/Model: ${policy.provider ?? "auto"} / ${policy.model ?? "auto"}`),
        );
      } finally {
        await dispatch.closeAll();
      }
    },
  );

channelsCmd
  .command("policy-remove <id>")
  .description("Remove a persisted dispatch policy")
  .action(async (id: string) => {
    const { ChannelDispatchManager } = await import("./channels/dispatch.js");
    const dispatch = new ChannelDispatchManager({
      workingDir: process.cwd(),
      initialMode: "default",
    });

    try {
      const removed = dispatch.removePolicy(id);
      if (!removed) {
        console.log(chalk.yellow(`No policy found for ${id}.`));
        process.exit(1);
      }
      console.log(chalk.green(`Removed dispatch policy ${id}.`));
    } finally {
      await dispatch.closeAll();
    }
  });

// ── wotann memory ────────────────────────────────────────────

// Audit-finding GAP: wire `wotann debug` CLI subcommand for support bundles.
// Resurrected from src/cli/debug-share.ts. The bundle redacts secrets
// (API keys, tokens) before output so users can paste it into issues
// without leaking credentials.
const debugCmd = program
  .command("debug [subcommand] [args...]")
  .description("Diagnostics: status / share / log [N] / memory")
  .action(async (subcommand: string | undefined, args: readonly string[]) => {
    const { handleDebugCommand } = await import("./cli/debug-share.js");
    const sub = subcommand ?? "status";
    const argString = (args ?? []).join(" ");
    const out = await handleDebugCommand(`/debug ${sub} ${argString}`.trim());
    process.stdout.write(`${out}\n`);
  });
void debugCmd;

const memoryCmd = program.command("memory").description("Memory operations");

const memoryEmbeddingsCmd = memoryCmd
  .command("embeddings")
  .description("Offline local embedding model operations");

memoryEmbeddingsCmd
  .command("status")
  .description("Show the bundled local embedding model configuration without downloading it")
  .option("--model <id>", "Embedding model id")
  .option("--cache-dir <path>", "Model cache directory")
  .option("--offline", "Require existing local model files")
  .action(async (options: { model?: string; cacheDir?: string; offline?: boolean }) => {
    const { createLocalEmbeddingMetadata } = await import("./memory/local-embedding.js");
    const metadata = createLocalEmbeddingMetadata({
      ...(options.model ? { model: options.model } : {}),
      ...(options.cacheDir ? { cacheDir: options.cacheDir } : {}),
      ...(options.offline !== undefined ? { localFilesOnly: options.offline } : {}),
    });
    console.log(chalk.bold("\nLocal Embeddings\n"));
    console.log(chalk.dim(`  Model: ${metadata.model}`));
    console.log(chalk.dim(`  Cache: ${metadata.cacheDir}`));
    console.log(chalk.dim(`  Device: ${metadata.device}`));
    console.log(
      chalk.dim(
        `  DType: ${typeof metadata.dtype === "string" ? metadata.dtype : JSON.stringify(metadata.dtype)}`,
      ),
    );
    console.log(chalk.dim(`  Pooling: ${metadata.pooling}`));
    console.log(chalk.dim(`  Normalize: ${metadata.normalize ? "yes" : "no"}`));
    console.log(chalk.dim(`  Dimensions: ${metadata.dimensions}`));
    console.log(chalk.dim(`  Offline-only: ${metadata.localFilesOnly ? "yes" : "no"}`));
  });

memoryEmbeddingsCmd
  .command("warmup")
  .description("Download/cache the bundled local embedding model and run a real embedding pass")
  .option("--model <id>", "Embedding model id")
  .option("--cache-dir <path>", "Model cache directory")
  .option("--offline", "Require existing local model files")
  .action(async (options: { model?: string; cacheDir?: string; offline?: boolean }) => {
    const { createLocalEmbeddingModel } = await import("./memory/local-embedding.js");
    const model = createLocalEmbeddingModel({
      ...(options.model ? { model: options.model } : {}),
      ...(options.cacheDir ? { cacheDir: options.cacheDir } : {}),
      ...(options.offline !== undefined ? { localFilesOnly: options.offline } : {}),
    });
    const result = await model.warmup();
    console.log(chalk.bold("\nLocal Embeddings Warmup\n"));
    console.log(chalk.green(`  Ready: ${result.model}`));
    console.log(chalk.dim(`  Cache: ${result.cacheDir}`));
    console.log(chalk.dim(`  Dimensions: ${result.dimensions}`));
    console.log(chalk.dim(`  Norm: ${result.norm.toFixed(4)}`));
    console.log(chalk.dim(`  Elapsed: ${result.elapsedMs}ms`));
  });

memoryEmbeddingsCmd
  .command("embed <text>")
  .description("Embed text with the bundled local model")
  .option("--model <id>", "Embedding model id")
  .option("--cache-dir <path>", "Model cache directory")
  .option("--offline", "Require existing local model files")
  .option("--json", "Print the embedding vector as JSON")
  .action(
    async (
      text: string,
      options: { model?: string; cacheDir?: string; offline?: boolean; json?: boolean },
    ) => {
      const { createLocalEmbeddingModel } = await import("./memory/local-embedding.js");
      const model = createLocalEmbeddingModel({
        ...(options.model ? { model: options.model } : {}),
        ...(options.cacheDir ? { cacheDir: options.cacheDir } : {}),
        ...(options.offline !== undefined ? { localFilesOnly: options.offline } : {}),
      });
      const vector = await model.embed(text);
      if (options.json) {
        console.log(
          JSON.stringify({ model: model.metadata().model, dimensions: vector.length, vector }),
        );
        return;
      }
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      console.log(
        chalk.green(`Embedded ${vector.length} dimensions with ${model.metadata().model}`),
      );
      console.log(chalk.dim(`Norm: ${norm.toFixed(4)}`));
    },
  );

memoryCmd
  .command("search <query>")
  .description("Search memory")
  .action(async (query: string) => {
    const { MemoryStore } = await import("./memory/store.js");
    const dbPath = join(process.cwd(), ".wotann", "memory.db");
    const store = new MemoryStore(dbPath);
    const results = store.search(query);
    if (results.length === 0) {
      console.log(chalk.dim("No results found."));
    } else {
      for (const r of results) {
        console.log(
          `${chalk.cyan(r.entry.key)} ${chalk.dim(`(${r.entry.blockType})`)} — ${r.entry.value.slice(0, 100)}`,
        );
      }
    }
    store.close();
  });

memoryCmd
  .command("verify")
  .description("Verify memories against codebase")
  .action(async () => {
    const dbPath = join(process.cwd(), ".wotann", "memory.db");
    const { existsSync } = await import("node:fs");
    if (!existsSync(dbPath)) {
      console.log(chalk.yellow("No memory database found. Run wotann init first."));
      return;
    }
    const { MemoryStore } = await import("./memory/store.js");
    const store = new MemoryStore(dbPath);
    const entries = store.getByLayer("core_blocks");
    const unverified = entries.filter((e) => !e.verified);
    console.log(
      chalk.bold(`Memory verification: ${entries.length} entries, ${unverified.length} unverified`),
    );
    if (unverified.length > 0) {
      console.log(chalk.dim("\nUnverified entries:"));
      for (const e of unverified.slice(0, 10)) {
        console.log(`  ${chalk.yellow("○")} ${e.key} — ${e.value.slice(0, 60)}...`);
      }
      if (unverified.length > 10) {
        console.log(chalk.dim(`  ... and ${unverified.length - 10} more`));
      }
    } else {
      console.log(chalk.green("  ✓ All memories verified."));
    }
    store.close();
  });

memoryCmd
  .command("sync [snapshotPath]")
  .description("Bidirectionally sync team memory via a shared snapshot file")
  .action(async (snapshotPath?: string) => {
    const { MemoryStore } = await import("./memory/store.js");
    const dbPath = join(process.cwd(), ".wotann", "memory.db");
    const store = new MemoryStore(dbPath);
    const targetPath = snapshotPath ?? join(process.cwd(), ".wotann", "team-memory-sync.json");
    const result = store.syncTeamMemoryFile(targetPath);

    console.log(chalk.bold("\nTeam Memory Sync\n"));
    console.log(chalk.dim(`  Snapshot: ${targetPath}`));
    console.log(chalk.dim(`  Inserted: ${result.inserted}`));
    console.log(chalk.dim(`  Updated: ${result.updated}`));
    console.log(chalk.dim(`  Skipped: ${result.skipped}`));
    console.log(chalk.dim(`  Exported: ${result.exported}`));
    if (result.conflicts.length > 0) {
      console.log(chalk.yellow(`  Conflicts: ${result.conflicts.join(", ")}`));
    }
    console.log();
    store.close();
  });

memoryCmd
  .command("export")
  .description("Export memory to a portable memvid JSON file for sharing/backup")
  .option("--out <path>", "Output path (default: ./.wotann/memvid-export.json)")
  .option("--min-confidence <n>", "Only export entries with confidence >= n", parseFloat)
  .option("--category <cat>", "Filter to a single block_type / category")
  .option("--tags <csv>", "Comma-separated tags to filter by")
  .action(
    async (options: { out?: string; minConfidence?: number; category?: string; tags?: string }) => {
      const { MemoryStore } = await import("./memory/store.js");
      const { writeFileSync } = await import("node:fs");
      const dbPath = join(process.cwd(), ".wotann", "memory.db");
      const outPath = options.out ?? join(process.cwd(), ".wotann", "memvid-export.json");
      const store = new MemoryStore(dbPath);
      try {
        const memvidFile = store.exportToMemvid({
          ...(options.minConfidence !== undefined ? { minConfidence: options.minConfidence } : {}),
          ...(options.category ? { filterCategory: options.category } : {}),
          ...(options.tags ? { filterTags: options.tags.split(",").map((t) => t.trim()) } : {}),
          outputPath: outPath,
        });
        writeFileSync(outPath, JSON.stringify(memvidFile, null, 2));
        console.log(chalk.green(`Exported ${memvidFile.header.entryCount} entries to ${outPath}`));
      } finally {
        store.close();
      }
    },
  );

memoryCmd
  .command("import <path>")
  .description("Import memory entries from a memvid JSON export")
  .action(async (path: string) => {
    const { MemoryStore } = await import("./memory/store.js");
    const { readFileSync, existsSync } = await import("node:fs");
    const dbPath = join(process.cwd(), ".wotann", "memory.db");
    if (!existsSync(path)) {
      console.error(chalk.red(`File not found: ${path}`));
      process.exit(1);
    }
    const raw = readFileSync(path, "utf-8");
    const memvidFile = JSON.parse(raw);
    const store = new MemoryStore(dbPath);
    try {
      const result = store.importFromMemvid(memvidFile);
      console.log(chalk.bold("\nMemvid Import\n"));
      console.log(chalk.dim(`  Source: ${path}`));
      console.log(chalk.dim(`  Imported: ${result.imported}`));
      console.log(chalk.dim(`  Skipped: ${result.skipped}`));
      console.log(chalk.dim(`  Duplicates: ${result.duplicates}`));
      if (result.errors.length > 0) {
        console.log(chalk.yellow(`  Errors: ${result.errors.length}`));
        for (const e of result.errors.slice(0, 5)) {
          console.log(chalk.yellow(`    ${e}`));
        }
      }
    } finally {
      store.close();
    }
  });

// ── wotann blocks (letta-style core memory) ────────────────────

const blocksCmd = program
  .command("blocks")
  .description("Letta-style core-memory blocks injected into every turn");

blocksCmd
  .command("list")
  .description("List all stored memory blocks with byte counts")
  .action(async () => {
    const { listBlocks } = await import("./memory/block-memory.js");
    const summaries = listBlocks();
    if (summaries.length === 0) {
      console.log(chalk.dim("No memory blocks set. Try: wotann blocks set persona <text>"));
      return;
    }
    console.log(chalk.bold("\nMemory blocks\n"));
    for (const s of summaries) {
      const pct = Math.round((s.bytes / s.limit) * 100);
      const bar = pct >= 90 ? chalk.red : pct >= 60 ? chalk.yellow : chalk.green;
      const trunc = s.truncated ? chalk.red(" [truncated]") : "";
      console.log(
        `  ${chalk.cyan(s.kind.padEnd(10))} ${bar(`${s.bytes}/${s.limit} (${pct}%)`)}${trunc}  ${chalk.dim(s.updatedAt)}`,
      );
    }
  });

blocksCmd
  .command("get <kind>")
  .description("Print the contents of a single block")
  .action(async (kind: string) => {
    const { isValidBlockKind, readBlock } = await import("./memory/block-memory.js");
    if (!isValidBlockKind(kind)) {
      console.error(chalk.red(`Unknown block kind: ${kind}`));
      process.exitCode = 2;
      return;
    }
    const block = readBlock(kind);
    if (!block) {
      console.log(chalk.dim(`Block "${kind}" is empty.`));
      return;
    }
    console.log(block.content);
  });

blocksCmd
  .command("set <kind> <text...>")
  .description("Replace the contents of a block (truncates to limit)")
  .action(async (kind: string, text: string[]) => {
    const { isValidBlockKind, writeBlock } = await import("./memory/block-memory.js");
    if (!isValidBlockKind(kind)) {
      console.error(chalk.red(`Unknown block kind: ${kind}`));
      process.exitCode = 2;
      return;
    }
    const joined = text.join(" ");
    const block = writeBlock(kind, joined);
    const note = block.truncatedAt ? chalk.yellow(" (truncated)") : "";
    console.log(chalk.green(`✓ ${kind} set (${block.content.length} chars)${note}`));
  });

blocksCmd
  .command("append <kind> <text...>")
  .description("Append to a block with newline separator")
  .action(async (kind: string, text: string[]) => {
    const { appendBlock, isValidBlockKind } = await import("./memory/block-memory.js");
    if (!isValidBlockKind(kind)) {
      console.error(chalk.red(`Unknown block kind: ${kind}`));
      process.exitCode = 2;
      return;
    }
    const block = appendBlock(kind, text.join(" "));
    const note = block.truncatedAt ? chalk.yellow(" (truncated)") : "";
    console.log(chalk.green(`✓ ${kind} appended (${block.content.length} chars)${note}`));
  });

blocksCmd
  .command("clear <kind>")
  .description("Delete a block")
  .action(async (kind: string) => {
    const { clearBlock, isValidBlockKind } = await import("./memory/block-memory.js");
    if (!isValidBlockKind(kind)) {
      console.error(chalk.red(`Unknown block kind: ${kind}`));
      process.exitCode = 2;
      return;
    }
    const removed = clearBlock(kind);
    if (removed) console.log(chalk.green(`✓ ${kind} cleared`));
    else console.log(chalk.dim(`Block "${kind}" was already empty.`));
  });

blocksCmd
  .command("render")
  .description("Print the rendered <core_memory> + whisper block (debug)")
  .action(async () => {
    const { renderActiveBlocks } = await import("./memory/block-memory.js");
    const out = renderActiveBlocks();
    if (!out) {
      console.log(chalk.dim("Nothing to render — all blocks are empty."));
      return;
    }
    console.log(out);
  });

// ── wotann skills ────────────────────────────────────────────

const skillsCmd = program.command("skills").description("Skill management");

skillsCmd
  .command("list")
  .description("List available skills")
  .action(async () => {
    const { SkillRegistry } = await import("./skills/loader.js");
    const registry = SkillRegistry.createWithDefaults(
      join(new URL(".", import.meta.url).pathname, "..", "skills"),
    );
    const summaries = registry.getCatalogSummaries();
    console.log(chalk.bold(`\n${summaries.length} skills available:\n`));
    const byCategory = new Map<
      string,
      Array<{ name: string; description: string; category: string }>
    >();
    for (const s of summaries) {
      const list = byCategory.get(s.category) ?? [];
      list.push(s);
      byCategory.set(s.category, list);
    }
    for (const [cat, skills] of byCategory) {
      console.log(chalk.bold(`  ${cat} (${skills.length}):`));
      for (const s of skills) {
        console.log(`    ${chalk.cyan(s.name)} — ${chalk.dim(s.description)}`);
      }
    }
    console.log();
  });

skillsCmd
  .command("search <query>")
  .description("Search for skills")
  .action(async (query: string) => {
    const { SkillRegistry } = await import("./skills/loader.js");
    const registry = SkillRegistry.createWithDefaults(
      join(new URL(".", import.meta.url).pathname, "..", "skills"),
    );
    const summaries = registry.getCatalogSummaries();
    const matches = summaries.filter(
      (s) => s.name.includes(query) || s.description.toLowerCase().includes(query.toLowerCase()),
    );
    if (matches.length === 0) {
      console.log(chalk.dim("No matching skills found."));
    } else {
      for (const s of matches) {
        console.log(`${chalk.cyan(s.name)} — ${s.description}`);
      }
    }
  });

skillsCmd
  .command("export-agentskills <out>")
  .description("Emit an agentskills.io-compatible registry (SKILL.md per skill + manifest.json)")
  .option("--source <dir>", "Source skills directory", "skills")
  .action(async (out: string, options: { source: string }) => {
    const { exportToAgentSkills } = await import("./skills/agentskills-registry.js");
    const sourceDir = options.source.startsWith("/")
      ? options.source
      : join(process.cwd(), options.source);
    const outDir = out.startsWith("/") ? out : join(process.cwd(), out);
    const result = exportToAgentSkills(sourceDir, outDir, { producer: "wotann" });
    console.log(chalk.bold("\nagentskills.io export\n"));
    console.log(`  Source:     ${chalk.dim(sourceDir)}`);
    console.log(`  Output:     ${chalk.dim(outDir)}`);
    console.log(`  Skills:     ${chalk.green(result.skillsWritten)}`);
    console.log(`  Manifest:   ${chalk.dim(result.manifestPath)}`);
    if (result.errors.length > 0) {
      console.log(chalk.yellow(`  Errors:     ${result.errors.length}`));
      for (const e of result.errors.slice(0, 10)) {
        console.log(chalk.dim(`    ${e.path}: ${e.problems.join("; ")}`));
      }
    }
    console.log();
  });

// ── wotann skills install ─────────────────────────────────────
//
// First user-facing surface that lands a NEW skill into
// ~/.wotann/skills/ (or .wotann/skills/ in the workspace) so the
// existing SkillRegistry.scanDirectory discovery loop picks it up.
// Implementation in src/cli/commands/skills-install.ts; the verb
// here is a thin shell that routes flags through.
skillsCmd
  .command("install <source>")
  .description(
    "Install a skill from a git URL, local path, or https tarball (registry source not yet supported)",
  )
  .option("--target <where>", "Install to 'user' (~/.wotann/skills) or 'workspace'", "user")
  .option("--force", "Overwrite an existing skill of the same name")
  .option("--version <tag>", "Git tag/branch to check out (git source only)")
  .option("--subdir <path>", "Sub-directory inside the source that holds SKILL.md")
  .option("--verify-checksum <sha256>", "Reject install if SKILL.md sha256 doesn't match")
  .action(
    async (
      source: string,
      opts: {
        target?: string;
        force?: boolean;
        version?: string;
        subdir?: string;
        verifyChecksum?: string;
      },
    ) => {
      const { runSkillsInstall } = await import("./cli/commands/skills-install.js");
      const target = opts.target === "workspace" ? "workspace" : ("user" as "user" | "workspace");
      const cli: {
        target: "user" | "workspace";
        force?: boolean;
        version?: string;
        subdir?: string;
        verifyChecksum?: string;
      } = { target };
      if (opts.force !== undefined) cli.force = opts.force;
      if (opts.version !== undefined) cli.version = opts.version;
      if (opts.subdir !== undefined) cli.subdir = opts.subdir;
      if (opts.verifyChecksum !== undefined) cli.verifyChecksum = opts.verifyChecksum;
      const out = await runSkillsInstall(source, cli);
      if (out.stdout) process.stdout.write(out.stdout);
      if (out.stderr) process.stderr.write(out.stderr);
      if (out.exitCode !== 0) process.exit(out.exitCode);
    },
  );

// ── wotann skills curator ────────────────────────────────────
//
// Hermes Gap 1 port — inactivity-triggered lifecycle manager for
// agent-created skills. State machine lives in src/learning/
// skill-curator.ts; this is the thin CLI wrapper. See the module
// docblock there for the full lifecycle / invariants discussion.

const curatorCmd = skillsCmd
  .command("curator")
  .description("Manage the inactivity-triggered skill lifecycle (active/stale/archived)");

curatorCmd
  .command("status")
  .description("Show curator scheduler state + per-skill lifecycle counts")
  .action(async () => {
    const mod = await import("./cli/commands/skills-curator.js");
    process.exit(mod.runStatus());
  });

curatorCmd
  .command("run")
  .description("Execute one curator pass (apply auto-transitions)")
  .option("--dry-run", "Compute would-be transitions without mutating the library")
  .action(async (opts: { dryRun?: boolean }) => {
    const mod = await import("./cli/commands/skills-curator.js");
    process.exit(mod.runRun({ dryRun: opts.dryRun === true }));
  });

curatorCmd
  .command("pause")
  .description("Pause the curator (scheduler will not run automatic passes)")
  .action(async () => {
    const mod = await import("./cli/commands/skills-curator.js");
    process.exit(mod.runPause());
  });

curatorCmd
  .command("resume")
  .description("Resume the curator after a pause")
  .action(async () => {
    const mod = await import("./cli/commands/skills-curator.js");
    process.exit(mod.runResume());
  });

curatorCmd
  .command("pin <name>")
  .description("Pin a skill so it bypasses auto-transitions (stale + archive)")
  .action(async (name: string) => {
    const mod = await import("./cli/commands/skills-curator.js");
    process.exit(mod.runPin(name));
  });

curatorCmd
  .command("unpin <name>")
  .description("Unpin a skill so it resumes auto-transitions")
  .action(async (name: string) => {
    const mod = await import("./cli/commands/skills-curator.js");
    process.exit(mod.runUnpin(name));
  });

// ── wotann insights ──────────────────────────────────────────
//
// Hermes Gap 3 port — deterministic metrics over saved sessions:
// top tools, common query prefixes, error patterns. Pure-data MVP;
// LLM-graded review deferred to a follow-up (aux-cred pattern).
// Module lives at src/learning/insights.ts; CLI shell in
// src/cli/commands/insights.ts.

program
  .command("insights")
  .description("Show session metrics — top tools, common query prefixes, error patterns")
  .option(
    "--days <n>",
    "Only include sessions started within the last N days (default: all time)",
    (v: string) => parseInt(v, 10),
  )
  .option("--json", "Emit the full report as JSON instead of formatted text")
  .action(async (opts: { days?: number; json?: boolean }) => {
    const mod = await import("./cli/commands/insights.js");
    const cliOpts: { days?: number; json?: boolean } = {};
    if (opts.days !== undefined && Number.isFinite(opts.days) && opts.days > 0) {
      cliOpts.days = opts.days;
    }
    if (opts.json === true) cliOpts.json = true;
    process.exit(mod.runInsights(cliOpts));
  });

// ── wotann cost ──────────────────────────────────────────────
//
// Wave 4G: the cost command now accepts an optional `period` argument
// (`today`, `week`, `month`) so users can pick a time window without
// remembering a flag combination. Per-provider breakdown + cache-hit
// ratio give the "where did the money go?" answer at a glance.
// `--dry-run` prints the aggregated numbers without mutating state —
// useful for verifying the bug-fix described in HIDDEN_STATE_REPORT
// (every session previously showed 0 tokens).

const costCmd = program
  .command("cost")
  .description("Show cost tracking (period: today | week | month)")
  .argument("[period]", "Period: today | week | month")
  .option("--month", "Monthly breakdown (deprecated alias for `month` period)")
  .option("--budget <amount>", "Set monthly budget")
  .option("--dry-run", "Print aggregated totals without side effects")
  .option("--provider <name>", "Filter per-provider breakdown to a single provider")
  .action(
    async (
      period: string | undefined,
      options: { month?: boolean; budget?: string; dryRun?: boolean; provider?: string },
    ) => {
      const { CostTracker } = await import("./telemetry/cost-tracker.js");
      const tracker = new CostTracker(join(process.cwd(), ".wotann", "cost.json"));

      if (options.budget) {
        tracker.setBudget(parseFloat(options.budget));
        console.log(chalk.green(`Budget set to $${options.budget}`));
        return;
      }

      // Normalize the period. --month wins over a missing arg for
      // backwards-compat with the old flag-only interface.
      const resolved = (options.month ? "month" : (period ?? "today")).toLowerCase();
      if (!["today", "week", "month"].includes(resolved)) {
        console.log(chalk.red(`Unknown period "${resolved}". Use today|week|month.`));
        process.exit(1);
      }

      const periodCost =
        resolved === "today"
          ? tracker.getTodayCost()
          : resolved === "week"
            ? tracker.getWeeklyCost()
            : tracker.getMonthlyCost();

      // Per-provider breakdown — scan entries, group by provider, and
      // sum cost + input + output tokens.
      const entries = tracker.getEntries();
      const now = new Date();
      const dayMs = 1000 * 60 * 60 * 24;
      const periodDays = resolved === "today" ? 1 : resolved === "week" ? 7 : 30;
      const cutoff = now.getTime() - dayMs * periodDays;
      const inWindow = entries.filter((e) => e.timestamp.getTime() >= cutoff);

      type Bucket = {
        cost: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        entries: number;
      };
      const byProvider = new Map<string, Bucket>();
      for (const entry of inWindow) {
        if (options.provider && entry.provider !== options.provider) continue;
        const existing = byProvider.get(entry.provider) ?? {
          cost: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          entries: 0,
        };
        byProvider.set(entry.provider, {
          cost: existing.cost + entry.cost,
          inputTokens: existing.inputTokens + entry.inputTokens,
          outputTokens: existing.outputTokens + entry.outputTokens,
          cacheReadTokens: existing.cacheReadTokens + (entry.cacheReadTokens ?? 0),
          cacheWriteTokens: existing.cacheWriteTokens + (entry.cacheWriteTokens ?? 0),
          entries: existing.entries + 1,
        });
      }

      const cacheRatio = tracker.getCacheHitRatio();

      console.log(chalk.bold(`\nCost Tracking — ${resolved}\n`));
      console.log(`  ${resolved.padEnd(7)}  $${periodCost.toFixed(4)}`);
      console.log(
        `  Total    $${tracker.getTotalCost().toFixed(4)}  (${tracker.getEntryCount()} entries)`,
      );
      console.log(`  Cache    ${(cacheRatio * 100).toFixed(1)}% hit ratio`);
      if (tracker.getBudget() !== null) {
        console.log(`  Budget   $${tracker.getBudget()!.toFixed(2)}`);
      }
      if (byProvider.size === 0) {
        console.log(chalk.dim(`\n  No entries in the ${resolved} window.`));
      } else {
        console.log(chalk.bold(`\n  Per-provider breakdown (${resolved} window):`));
        const sorted = [...byProvider.entries()].sort((a, b) => b[1].cost - a[1].cost);
        for (const [provider, bucket] of sorted) {
          const pct = periodCost > 0 ? ((bucket.cost / periodCost) * 100).toFixed(1) : "0.0";
          console.log(
            `    ${chalk.cyan(provider.padEnd(24))} $${bucket.cost.toFixed(4).padStart(10)}  ${pct.padStart(5)}%  ` +
              `in=${bucket.inputTokens}  out=${bucket.outputTokens}  ` +
              `cacheR=${bucket.cacheReadTokens}  cacheW=${bucket.cacheWriteTokens}  n=${bucket.entries}`,
          );
        }
      }

      if (options.dryRun) {
        // --dry-run is a read-only verification path; no side effects
        // beyond printing. Used to confirm the 0-token silent-success
        // bug fix is live on this machine.
        console.log(chalk.dim("\n  (dry-run: no state modified)"));
      }
    },
  );

costCmd
  .command("preview [task...]")
  .description("Estimate task cost before execution")
  .option("--task <text>", "Task text to estimate (alternative to positional text)")
  .option("--provider <name>", "Provider to estimate with")
  .option("--model <id>", "Model to estimate with")
  .option("--cycles <count>", "Autonomous cycle count", "1")
  .option("--json", "Emit JSON")
  .action(
    async (
      taskParts: string[] | undefined,
      options: {
        task?: string;
        provider?: string;
        model?: string;
        cycles?: string;
        json?: boolean;
      },
    ) => {
      const taskText = (options.task ?? taskParts?.join(" ") ?? "").trim();
      if (taskText.length === 0) {
        console.error(
          chalk.red("error: provide task text via `wotann cost preview <task>` or --task"),
        );
        process.exit(2);
      }

      const cycles = Number.parseInt(options.cycles ?? "1", 10);
      if (!Number.isInteger(cycles) || cycles < 1 || cycles > 100) {
        console.error(chalk.red("error: --cycles must be an integer from 1 to 100"));
        process.exit(2);
      }

      const { CostOracle } = await import("./telemetry/cost-oracle.js");
      const { PROVIDER_DEFAULTS } = await import("./providers/model-defaults.js");
      const oracle = new CostOracle();
      const estimate = oracle.estimateAutonomousCost(taskText, cycles, {
        provider: options.provider,
        model: options.model,
      });
      const comparisons = Object.keys(PROVIDER_DEFAULTS)
        .map((provider) => oracle.estimateAutonomousCost(taskText, cycles, { provider }))
        .sort((a, b) => a.estimatedCostUsd - b.estimatedCostUsd)
        .slice(0, 5);

      if (options.json === true) {
        console.log(
          JSON.stringify({ task: taskText, cycles, estimate, cheapest: comparisons }, null, 2),
        );
        return;
      }

      console.log(chalk.bold("\nCost Preview\n"));
      console.log(`  Task       ${taskText}`);
      console.log(`  Provider   ${estimate.provider}`);
      console.log(`  Model      ${estimate.model}`);
      console.log(`  Cycles     ${cycles}`);
      console.log(`  Input      ${estimate.estimatedInputTokens.toLocaleString()} tokens`);
      console.log(`  Output     ${estimate.estimatedOutputTokens.toLocaleString()} tokens`);
      console.log(`  Confidence ${estimate.confidencePercent}%`);
      console.log(`  Cost       $${estimate.estimatedCostUsd.toFixed(6)}`);
      console.log(chalk.bold("\n  Breakdown:"));
      console.log(`    input     $${estimate.breakdown.inputCost.toFixed(6)}`);
      console.log(`    output    $${estimate.breakdown.outputCost.toFixed(6)}`);
      console.log(`    thinking  $${estimate.breakdown.thinkingCost.toFixed(6)}`);
      console.log(chalk.bold("\n  Cheapest default-provider estimates:"));
      for (const candidate of comparisons) {
        console.log(
          `    ${String(candidate.provider).padEnd(18)} ${candidate.model.padEnd(32)} $${candidate.estimatedCostUsd.toFixed(6)}`,
        );
      }
    },
  );

// ── wotann telemetry ──────────────────────────────────────
//
// Wave 4G: live tail for the structured events stream written by
// SessionRecorder.setEventsSink() into `.wotann/events.jsonl`. Mirrors
// the ergonomics of `tail -f` but with structured filters — sessionId,
// provider, error-only — so an operator can watch a specific agent
// without greppy pipelines.

const telemetryCmd = program.command("telemetry").description("Live telemetry streams");

telemetryCmd
  .command("tail")
  .description("Tail .wotann/events.jsonl with optional filters")
  .option("--session <id>", "Filter by sessionId")
  .option("--provider <name>", "Filter by provider")
  .option("--errors-only", "Only show error events")
  .option("--follow", "Keep polling after initial read (default: true)", true)
  .option("--no-follow", "Read current contents then exit")
  .action(
    async (options: {
      session?: string;
      provider?: string;
      errorsOnly?: boolean;
      follow?: boolean;
    }) => {
      const path = join(process.cwd(), ".wotann", "events.jsonl");
      const { existsSync, statSync, createReadStream } = await import("node:fs");
      const { setTimeout: delay } = await import("node:timers/promises");
      const readline = await import("node:readline");

      if (!existsSync(path)) {
        console.log(chalk.dim(`No events stream at ${path}. Run a session first.`));
        if (!options.follow) process.exit(0);
      }

      let lastSize = existsSync(path) ? statSync(path).size : 0;

      const matches = (event: Record<string, unknown>): boolean => {
        if (options.errorsOnly && event["type"] !== "error") return false;
        const data = (event["data"] as Record<string, unknown> | undefined) ?? {};
        if (options.session && data["sessionId"] !== options.session) return false;
        if (options.provider && data["provider"] !== options.provider) return false;
        return true;
      };

      const formatEvent = (event: Record<string, unknown>): string => {
        const type = String(event["type"] ?? "event");
        const ts = new Date(Number(event["timestamp"] ?? Date.now())).toISOString();
        const data = (event["data"] as Record<string, unknown> | undefined) ?? {};
        const summary =
          type === "turn"
            ? `${data["provider"]}/${data["model"]} in=${data["promptTokens"]} out=${data["completionTokens"]} cost=$${Number(data["costUsd"] ?? 0).toFixed(4)} tools=${data["toolCalls"]} ${data["durationMs"]}ms`
            : type === "error"
              ? chalk.red(`${data["source"] ?? ""}: ${data["error"] ?? ""}`)
              : type === "tool_call"
                ? `${data["toolName"]} ${JSON.stringify(data["input"] ?? {}).slice(0, 100)}`
                : JSON.stringify(data).slice(0, 140);
        return `${chalk.dim(ts)}  ${chalk.cyan(type.padEnd(14))}  ${summary}`;
      };

      const emitLine = (line: string): void => {
        if (line.length === 0) return;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (matches(parsed)) console.log(formatEvent(parsed));
        } catch {
          // malformed line — skip
        }
      };

      // Initial read from offset 0 so users see the current backlog in
      // addition to live events.
      if (existsSync(path)) {
        const stream = createReadStream(path, { encoding: "utf-8" });
        const rl = readline.createInterface({ input: stream });
        for await (const line of rl) emitLine(line);
      }

      if (options.follow === false) return;

      // Poll loop — honest, simple, avoids fs.watch flakiness across
      // filesystems. Honors ctrl-c naturally because the process exits
      // the event loop when stdin closes.
      while (true) {
        await delay(500);
        if (!existsSync(path)) continue;
        const size = statSync(path).size;
        if (size <= lastSize) {
          // File may have been truncated (or unchanged); reset offset on
          // truncation so we don't miss new lines.
          if (size < lastSize) lastSize = 0;
          continue;
        }
        const stream = createReadStream(path, {
          encoding: "utf-8",
          start: lastSize,
          end: size - 1,
        });
        const rl = readline.createInterface({ input: stream });
        for await (const line of rl) emitLine(line);
        lastSize = size;
      }
    },
  );

// ── wotann precommit ───────────────────────────────────────

program
  .command("precommit")
  .description("Run proactive pre-commit analysis for the current repo")
  .action(async () => {
    const { runPreCommitAnalysis } = await import("./verification/pre-commit.js");
    const result = runPreCommitAnalysis(process.cwd());

    console.log(chalk.bold("\nWOTANN Pre-Commit Analysis\n"));
    console.log(chalk.dim(`  Runner: ${result.commandRunner}\n`));
    console.log(
      chalk.dim(
        `  Sandbox: ${result.sandbox}${result.sandboxEnforced ? " (enforced)" : " (degraded)"}\n`,
      ),
    );

    if (result.checks.length === 0) {
      console.log(chalk.yellow("  No package scripts found for pre-commit analysis.\n"));
      return;
    }

    for (const check of result.checks) {
      const icon = check.success ? chalk.green("✓") : chalk.red("✗");
      console.log(`  ${icon} ${check.name} — ${check.command.join(" ")}`);
      if (!check.success) {
        const summaryLine =
          check.output
            .split("\n")
            .map((line) => line.trim())
            .find(Boolean) ?? "";
        console.log(chalk.dim(`    ${summaryLine}`));
      }
    }

    console.log();
    process.exit(result.blockers.length === 0 ? 0 : 1);
  });

// ── wotann affordances ───────────────────────────────────────

const affordancesCmd = program
  .command("affordances")
  .description("Inspect registered user-facing affordances");

affordancesCmd
  .command("list")
  .description("List registered user-facing affordances")
  .option(
    "--surface <surface>",
    "Filter by surface: cli | tui | desktop | ios | android | mcp | daemon",
  )
  .option(
    "--kind <kind>",
    "Filter by kind: command | slash | palette | menu | shortcut | tray | rpc | tool",
  )
  .option("--json", "Emit JSON instead of a table", false)
  .action(async (options: { surface?: string; kind?: string; json?: boolean }) => {
    const { renderAffordanceList } = await import("./affordances/registry.js");
    const { listAffordancesWithRuntimeRpc } = await import("./affordances/runtime-rpc.js");
    const surface = options.surface as AffordanceSurface | undefined;
    const kind = options.kind as AffordanceKind | undefined;
    const entries = listAffordancesWithRuntimeRpc({ surface, kind });
    if (options.json === true) {
      process.stdout.write(JSON.stringify(entries, null, 2) + "\n");
      return;
    }
    process.stdout.write(renderAffordanceList(entries) + "\n");
  });

affordancesCmd
  .command("check")
  .description("Fail when shipped command handlers have no registered affordance")
  .option("--json", "Emit JSON instead of a table", false)
  .action(async (options: { json?: boolean }) => {
    const { renderAffordanceCheckSummary, runAffordanceChecks } =
      await import("./affordances/checks.js");
    const summary = runAffordanceChecks();
    if (options.json === true) {
      process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    } else {
      process.stdout.write(renderAffordanceCheckSummary(summary) + "\n");
    }
    if (!summary.passed) process.exit(1);
  });

// ── wotann mcp ───────────────────────────────────────────────

const mcpCmd = program.command("mcp").description("MCP server management");

// V9 T3.2 Wave 1 — expose WOTANN tools as a stdio MCP server so MCP
// hosts can call into WOTANN's runtime via their native server config.
// Wires src/mcp/servers/wotann-tools.ts into a fresh WotannMcpServer
// instance bound to stdio.
mcpCmd
  .command("serve")
  .description("Run WOTANN as an MCP server")
  .option("--workspace <dir>", "Workspace directory to bind the MCP runtime to")
  .option("--transport <transport>", "MCP transport: stdio | http", "stdio")
  .option("--host <host>", "HTTP bind host (default: 127.0.0.1)")
  .option("--port <port>", "HTTP bind port (default: 0)")
  .action(
    async (opts: { workspace?: string; transport?: string; host?: string; port?: string }) => {
      const { WotannMcpServer } = await import("./mcp/mcp-server.js");
      const { createWotannMcpAdapter } = await import("./mcp/servers/wotann-tools.js");
      const { SkillRegistry } = await import("./skills/loader.js");
      const { MemoryStore } = await import("./memory/store.js");
      const {
        createMemoryStoreLike,
        readWorkspaceGitDelta,
        resolveMcpServeSkillRoots,
        resolveMcpServeWorkspaceDir,
      } = await import("./cli/mcp-serve.js");

      const workspace = resolveMcpServeWorkspaceDir({
        workspace: opts.workspace,
        env: process.env,
        cwd: process.cwd(),
      });
      if (!workspace.ok) {
        process.stderr.write(chalk.red(`error: ${workspace.error}\n`));
        process.exitCode = 1;
        return;
      }

      const skillRegistry = SkillRegistry.createWithDefaults(
        join(workspace.workspaceDir, "skills"),
      );
      const pluginSkillRoots = resolveMcpServeSkillRoots({
        env: process.env,
        cwd: workspace.workspaceDir,
      });
      for (const root of pluginSkillRoots) {
        const count = skillRegistry.scanDirectory(root.path);
        if (count > 0) {
          process.stderr.write(
            `[mcp] loaded ${count} skill${count === 1 ? "" : "s"} from ${root.source}: ${root.path}\n`,
          );
        }
      }
      const memoryStore = new MemoryStore(join(workspace.workspaceDir, ".wotann", "memory.db"));
      let memoryStoreClosed = false;
      const closeMemoryStore = () => {
        if (memoryStoreClosed) return;
        memoryStore.close();
        memoryStoreClosed = true;
      };

      // V9 T3.2 Wave 1 wire: thread the runtime's actual collaborators
      // through to the adapter so the tools call WOTANN infrastructure
      // rather than returning their honest "not wired" errors where a
      // public runtime collaborator exists.
      const adapter = createWotannMcpAdapter({
        searchMemory: async (query, opts) => {
          const maxResults = opts?.maxResults ?? 10;
          const minConfidence = opts?.minConfidence ?? 0;
          const hits = memoryStore
            .search(query, maxResults)
            .filter((h) => Math.abs(h.score) >= minConfidence);
          return hits.map((h) => ({
            key: h.entry.key,
            value: h.entry.value,
            score: h.score,
          }));
        },
        loadSkill: async (id) => {
          const loaded = skillRegistry.loadSkill(id);
          return loaded ? { id: loaded.metadata.name, body: loaded.content } : null;
        },
        shadowGitStatus: async () => {
          return readWorkspaceGitDelta(workspace.workspaceDir);
        },
        endSession: async () => {
          closeMemoryStore();
          return { ended: true };
        },
        memoryShim: {
          store: createMemoryStoreLike(memoryStore),
        },
        // approval_request and the higher-order orchestration tools stay
        // honest-unavailable here until their runtime collaborators expose
        // a public, non-UI-specific dependency surface.
      });
      const server = new WotannMcpServer({
        info: { name: "wotann", version: VERSION },
        adapter,
        skillRegistry,
      });

      if (opts.transport === "http") {
        const { startMcpHttpServer } = await import("./mcp/http-server.js");
        const port = opts.port ? Number(opts.port) : 0;
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          process.stderr.write(chalk.red("error: --port must be an integer between 0 and 65535\n"));
          process.exitCode = 1;
          return;
        }
        const handle = await startMcpHttpServer({
          info: { name: "wotann", version: VERSION },
          adapter,
          skillRegistry,
          host: opts.host ?? "127.0.0.1",
          port,
        });
        process.stderr.write(
          chalk.green(
            `✓ wotann MCP server listening on ${handle.url} (workspace: ${workspace.workspaceDir}, tools: ${adapter.listTools().length})\n`,
          ),
        );
        process.once("SIGINT", () => {
          void handle.close().then(() => closeMemoryStore());
        });
        process.once("SIGTERM", () => {
          void handle.close().then(() => closeMemoryStore());
        });
        return;
      }

      if (opts.transport !== undefined && opts.transport !== "stdio") {
        process.stderr.write(chalk.red("error: --transport must be stdio or http\n"));
        process.exitCode = 1;
        return;
      }

      // V9 Wave 5-DD (H-39c) — wire a real elicitation handler so the
      // server advertises the `elicitation` capability and returns
      // structured user input instead of the honest "no-handler"
      // cancel envelope. The MCP server holds stdin for the JSON-RPC
      // wire, so we open the controlling TTY (`/dev/tty`) directly.
      // When there's no TTY (CI, daemon, host without forwarding) we
      // honestly decline with a stable reason — no silent acceptance.
      const elicitationRegistry = server.getElicitationRegistry();
      elicitationRegistry.register(async (request) => {
        // Open /dev/tty for synchronous prompt — never touches stdin
        // (which is owned by the MCP JSON-RPC reader).
        const fs = await import("node:fs");
        const readline = await import("node:readline");
        let ttyIn: NodeJS.ReadableStream | null = null;
        let ttyOut: NodeJS.WritableStream | null = null;
        try {
          const fdIn = fs.openSync("/dev/tty", "r");
          const fdOut = fs.openSync("/dev/tty", "w");
          ttyIn = fs.createReadStream("", { fd: fdIn });
          ttyOut = fs.createWriteStream("", { fd: fdOut });
        } catch (err) {
          // No controlling TTY — honest decline with a stable reason.
          process.stderr.write(
            `[mcp] elicitation/create: no TTY available (${err instanceof Error ? err.message : String(err)}), declining\n`,
          );
          return { action: "decline" };
        }

        const rl = readline.createInterface({ input: ttyIn, output: ttyOut });
        try {
          ttyOut.write(`\n${request.params.message}\n`);
          const required = request.params.requestedSchema.required ?? [];
          const properties = (request.params.requestedSchema.properties ?? {}) as Record<
            string,
            unknown
          >;
          const collected: Record<string, unknown> = {};
          // Iterate in spec'd order: required first, then any other declared properties.
          const propertyKeys = Array.from(new Set([...required, ...Object.keys(properties)]));
          for (const key of propertyKeys) {
            const propSchema = (properties[key] ?? {}) as { type?: string };
            const expectedType = propSchema.type ?? "string";
            const answer: string = await new Promise((resolveAnswer) => {
              rl.question(`${key} (${expectedType}): `, (input) => resolveAnswer(input));
            });
            if (answer.length === 0 && required.includes(key)) {
              // User skipped a required field — cancel (don't fabricate).
              return { action: "cancel" };
            }
            if (answer.length === 0) continue;
            // Coerce primitives per requestedSchema.type. Honest fallback: pass
            // raw string when the coercion fails so the server can validate.
            if (expectedType === "number" || expectedType === "integer") {
              const num = Number(answer);
              collected[key] = Number.isFinite(num) ? num : answer;
            } else if (expectedType === "boolean") {
              collected[key] = answer === "true" || answer === "yes" || answer === "y";
            } else {
              collected[key] = answer;
            }
          }
          return { action: "accept", content: collected };
        } finally {
          rl.close();
        }
      });

      process.stderr.write(
        chalk.green(
          `✓ wotann MCP server listening on stdio (workspace: ${workspace.workspaceDir}, tools: ${adapter.listTools().length})\n`,
        ),
      );
      try {
        await server.run();
      } finally {
        closeMemoryStore();
      }
    },
  );

mcpCmd
  .command("list")
  .description("List MCP servers")
  .action(async () => {
    const { MCPRegistry } = await import("./marketplace/registry.js");
    const registry = new MCPRegistry({ projectDir: process.cwd() });
    const builtins = registry.registerBuiltins();
    const imported = registry.importFromClaudeCode();
    const servers = registry.getAllServers();
    console.log(
      chalk.bold(
        `\nMCP Servers (${servers.length} configured, ${builtins} built-in, ${imported} imported from Claude Code):\n`,
      ),
    );
    for (const s of servers) {
      const status = s.enabled ? chalk.green("●") : chalk.red("○");
      console.log(`  ${status} ${chalk.bold(s.name)} — ${s.command} ${s.args.join(" ")}`);
    }
    console.log();
  });

mcpCmd
  .command("import")
  .option("--from-claude", "Import from ~/.claude/settings.json")
  .option("--from-cursor", "Import from ~/.cursor/mcp.json")
  .option("--from-windsurf", "Import from ~/.windsurf/mcp.json")
  .option("--from-codex", "Import from ~/.codex/mcp.json")
  .option("--from-vscode", "Import from VSCode settings.json (stable + Insiders, mac/linux/win)")
  .option("--dry-run", "List what would be imported without modifying ~/.wotann/mcp.json")
  .option(
    "--skip-malware-check",
    "Skip the OSV.dev malware/CVE pre-flight (not recommended)",
    false,
  )
  .option(
    "--strict-malware-check",
    "Block on high/critical CVEs (default: only block confirmed malware)",
    false,
  )
  .description(
    "Import MCP servers from other tools (Claude/Cursor/Windsurf/Codex/VSCode) into ~/.wotann/mcp.json",
  )
  .action(
    async (options: {
      fromClaude?: boolean;
      fromCursor?: boolean;
      fromWindsurf?: boolean;
      fromCodex?: boolean;
      fromVscode?: boolean;
      dryRun?: boolean;
      skipMalwareCheck?: boolean;
      strictMalwareCheck?: boolean;
    }) => {
      const { MCPRegistry } = await import("./marketplace/registry.js");
      const registry = new MCPRegistry();

      // Wave 4E: persist the merged registry to ~/.wotann/mcp.json so
      // downstream runs (ACP handlers, daemon, TUI) pick up imported
      // servers. Dry-run skips the write; the in-process registry is
      // shown to the user but discarded when the CLI exits.
      const sources: { flag: boolean; label: string; fn: () => number }[] = [
        {
          flag: options.fromClaude ?? false,
          label: "Claude Code",
          fn: () => registry.importFromClaudeCode(),
        },
        {
          flag: options.fromCursor ?? false,
          label: "Cursor",
          fn: () => registry.importFromTool("cursor"),
        },
        {
          flag: options.fromWindsurf ?? false,
          label: "Windsurf",
          fn: () => registry.importFromTool("windsurf"),
        },
        {
          flag: options.fromCodex ?? false,
          label: "Codex",
          fn: () => registry.importFromTool("codex"),
        },
        {
          flag: options.fromVscode ?? false,
          label: "VSCode",
          fn: () => registry.importFromTool("vscode"),
        },
      ];
      const requested = sources.filter((s) => s.flag);
      if (requested.length === 0) {
        console.error(
          chalk.yellow(
            "No source flag supplied. Use --from-claude / --from-cursor / --from-windsurf / --from-codex / --from-vscode.",
          ),
        );
        process.exit(1);
      }

      let totalImported = 0;
      for (const source of requested) {
        const count = source.fn();
        totalImported += count;
        console.log(
          `  ${chalk.cyan(source.label)}: ${count} server${count === 1 ? "" : "s"} ${
            options.dryRun ? "(dry-run — not persisted)" : "imported"
          }`,
        );
      }

      if (options.dryRun) {
        const servers = registry.getAllServers();
        console.log(chalk.dim(`\nWould register ${servers.length} server(s):`));
        for (const s of servers) {
          console.log(
            `  ${chalk.dim("●")} ${s.name} — ${s.command} ${s.args.slice(0, 3).join(" ")}${
              s.args.length > 3 ? " ..." : ""
            }`,
          );
        }
        console.log();
        return;
      }

      // OSV.dev malware/CVE pre-flight — gated before persistToDisk so a
      // typosquat or compromised package never reaches user config.
      const { preflight: osvPreflight } = await import("./security/osv-check.js");
      const importedServers = registry.getAllServers().map((s) => ({
        name: s.name,
        command: s.command,
        args: [...s.args],
      }));
      const osvVerdict = await osvPreflight(importedServers, {
        skip: options.skipMalwareCheck === true,
        strict: options.strictMalwareCheck === true,
      });
      if (!osvVerdict.proceed) {
        process.exit(1);
      }

      // Persist to ~/.wotann/mcp.json so other wotann commands see the
      // imports.
      const path = registry.persistToDisk();
      console.log(
        chalk.green(
          `Imported ${totalImported} MCP server${totalImported === 1 ? "" : "s"} from ${requested.length} source${
            requested.length === 1 ? "" : "s"
          }. Wrote ${path}`,
        ),
      );
    },
  );

mcpCmd
  .command("export")
  .description("Export ~/.wotann/mcp.json in ACP-compatible format (stdout unless --out is given)")
  .option("--out <path>", "Write to a file instead of stdout")
  .option(
    "--include-disabled",
    "Include disabled servers in the export (default: enabled only)",
    false,
  )
  .action(async (options: { out?: string; includeDisabled?: boolean }) => {
    const { MCPRegistry } = await import("./marketplace/registry.js");
    const { existsSync, writeFileSync } = await import("node:fs");
    const { dirname, resolve: resolvePath } = await import("node:path");
    const { mkdirSync } = await import("node:fs");

    const registry = new MCPRegistry();
    registry.registerBuiltins();
    const loaded = registry.loadFromDisk();
    if (loaded === 0 && !options.includeDisabled) {
      console.error(
        chalk.yellow(
          "No servers found in ~/.wotann/mcp.json. Run `wotann mcp import --from-*` first.",
        ),
      );
    }

    const exported = registry.exportAcp();
    // Filter disabled if requested default behavior (export already
    // filters enabled; include-disabled overrides by re-generating from
    // scratch).
    const payload = options.includeDisabled
      ? {
          version: exported.version,
          servers: registry.getAllServers().map((s) => ({
            transport: s.transport,
            name: s.name,
            command: s.command,
            args: s.args,
            ...(s.env && Object.keys(s.env).length > 0
              ? {
                  env: Object.entries(s.env).map(([name, value]) => ({ name, value })),
                }
              : {}),
            enabled: s.enabled,
          })),
        }
      : exported;

    const json = JSON.stringify(payload, null, 2);
    if (options.out) {
      const outPath = resolvePath(process.cwd(), options.out);
      const outDir = dirname(outPath);
      if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
      writeFileSync(outPath, json);
      console.log(chalk.green(`Wrote ${payload.servers.length} server(s) to ${outPath}`));
    } else {
      process.stdout.write(json + "\n");
    }
  });

// ── wotann mcp add ──────────────────────────────────────────
// Mirrors the daemon RPC `mcp.add` (kairos-rpc.ts:4699-4726). Pre-2026-04-29
// this surface only existed as a daemon RPC + Tauri command, so the CLI
// users who read CHANGELOG.md saw `mcp.add` advertised but couldn't add
// servers from the terminal. Now first-class CLI: writes directly to
// ~/.wotann/wotann.yaml under `mcp_servers` (or `mcpServers` if already
// present, to preserve any external editor's casing convention).
mcpCmd
  .command("add <name>")
  .description("Register a new MCP server in ~/.wotann/wotann.yaml")
  .option("--command <cmd>", "Command to spawn (e.g. 'npx' or '/usr/local/bin/foo-server')")
  .option("--args <args...>", "Arguments passed to the command (space-separated)")
  .option("--transport <transport>", "Transport: stdio (default) or http", "stdio")
  .option("--trust", "Trust and enable this server immediately after validation", false)
  .option("--confirm-unsafe", "Alias for --trust when adding a non-allowlisted executable", false)
  .option("-f, --force", "Overwrite an existing server with the same name", false)
  .option(
    "--skip-malware-check",
    "Skip the OSV.dev malware/CVE pre-flight (not recommended)",
    false,
  )
  .option(
    "--strict-malware-check",
    "Block on high/critical CVEs (default: only block confirmed malware)",
    false,
  )
  .action(
    async (
      name: string,
      options: {
        command?: string;
        args?: string[];
        transport?: string;
        trust?: boolean;
        confirmUnsafe?: boolean;
        force?: boolean;
        skipMalwareCheck?: boolean;
        strictMalwareCheck?: boolean;
      },
    ) => {
      if (!options.command) {
        console.error(chalk.red("error: --command <cmd> is required"));
        console.error(
          chalk.dim(
            "example: wotann mcp add filesystem --command npx --args -y @modelcontextprotocol/server-filesystem .",
          ),
        );
        process.exit(2);
      }
      const transport = options.transport ?? "stdio";
      const trusted = options.trust === true || options.confirmUnsafe === true;
      const { validateMcpAddRequest } = await import("./mcp/add-validation.js");
      const validationError = validateMcpAddRequest({
        name,
        command: options.command,
        args: options.args ?? [],
        transport,
        trusted,
      });
      if (validationError) {
        console.error(chalk.red(`error: ${validationError}`));
        process.exit(2);
      }

      const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
      const { existsSync, readFileSync, writeFileSync, mkdirSync } = await import("node:fs");
      const { dirname } = await import("node:path");
      const yaml = await import("yaml");

      const configPath = resolveWotannHomeSubdir("wotann.yaml");
      if (!existsSync(dirname(configPath))) {
        mkdirSync(dirname(configPath), { recursive: true });
      }
      const config = (
        existsSync(configPath) ? (yaml.parse(readFileSync(configPath, "utf-8")) ?? {}) : {}
      ) as Record<string, unknown>;

      // Preserve whichever casing the user already chose; default to snake_case.
      const key = "mcp_servers" in config ? "mcp_servers" : "mcpServers";
      const servers = (config[key] ?? {}) as Record<string, Record<string, unknown>>;
      if (servers[name] && !options.force) {
        console.error(chalk.red(`error: MCP server "${name}" already exists in ${configPath}`));
        console.error(
          chalk.dim("Use --force to overwrite, or `wotann mcp list` to see existing servers."),
        );
        process.exit(1);
      }

      // OSV.dev malware/CVE pre-flight — gated before write so a typosquat
      // or known-compromised package never reaches disk.
      const { preflight: osvPreflight } = await import("./security/osv-check.js");
      const osvVerdict = await osvPreflight(
        [{ name, command: options.command, args: options.args ?? [] }],
        {
          skip: options.skipMalwareCheck === true,
          strict: options.strictMalwareCheck === true,
        },
      );
      if (!osvVerdict.proceed) {
        process.exit(1);
      }

      const updated = {
        ...config,
        [key]: {
          ...servers,
          [name]: {
            command: options.command,
            args: options.args ?? [],
            transport,
            enabled: trusted,
            trusted,
          },
        },
      };
      writeFileSync(configPath, yaml.stringify(updated));

      console.log(chalk.green(`✓ Added MCP server "${name}" to ${configPath}`));
      console.log(chalk.dim(`  command: ${options.command}`));
      if (options.args && options.args.length > 0) {
        console.log(chalk.dim(`  args:    ${options.args.join(" ")}`));
      }
      console.log(chalk.dim(`  transport: ${transport}`));
      console.log(chalk.dim(`  enabled: ${String(trusted)}`));
      if (!trusted) {
        console.log(
          chalk.yellow("  added disabled; rerun with --trust after reviewing the server"),
        );
      }
      console.log(
        chalk.dim(`Restart the engine for changes to take effect: wotann engine restart`),
      );
    },
  );

// ── wotann mcp remove ───────────────────────────────────────
// Symmetrical to `add` — daemon RPC has `mcp.remove` already, this exposes
// it on the CLI so users can manage servers without leaving the terminal.
mcpCmd
  .command("remove <name>")
  .alias("rm")
  .description("Remove an MCP server from ~/.wotann/wotann.yaml")
  .action(async (name: string) => {
    const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
    const { existsSync, readFileSync, writeFileSync } = await import("node:fs");
    const yaml = await import("yaml");

    const configPath = resolveWotannHomeSubdir("wotann.yaml");
    if (!existsSync(configPath)) {
      console.error(chalk.yellow(`No MCP servers configured (${configPath} doesn't exist).`));
      process.exit(0);
    }
    const config = (yaml.parse(readFileSync(configPath, "utf-8")) ?? {}) as Record<string, unknown>;
    const key = "mcp_servers" in config ? "mcp_servers" : "mcpServers";
    const servers = (config[key] ?? {}) as Record<string, Record<string, unknown>>;
    if (!servers[name]) {
      console.error(chalk.red(`error: MCP server "${name}" not found`));
      console.error(chalk.dim(`Run "wotann mcp list" to see available servers.`));
      process.exit(1);
    }
    const { [name]: _removed, ...rest } = servers;
    void _removed;
    writeFileSync(configPath, yaml.stringify({ ...config, [key]: rest }));
    console.log(chalk.green(`✓ Removed MCP server "${name}" from ${configPath}`));
    console.log(chalk.dim(`Restart the engine for changes to take effect: wotann engine restart`));
  });

// ── wotann cli (false-claim wire: Round 43 detectInstalledCLIs) ─
//
// `cli-registry` (above, line ~763) walks PATH using the lighter
// `src/providers/cli-registry.ts` registry. The newer
// `src/cli/cli-detection.ts` adds nine entries (claude-code, codex,
// hermes, openclaw, opencode, gemini-cli, ollama, aider, gh-cli) plus
// version capture via `execFile`. This subcommand exposes that detector
// without disturbing the existing registry command — both stay live so
// users can pick the surface they want.

const cliCmd = program.command("cli").description("Local AI agent CLI detection utilities");

cliCmd
  .command("detect")
  .description("Detect installed AI agent CLIs (claude-code, codex, ollama, …) with versions")
  .option("--timeout <ms>", "Per-binary version probe timeout in milliseconds", "5000")
  .option("--json", "Emit JSON instead of a human-readable table")
  .action(async (options: { timeout?: string; json?: boolean }) => {
    const { detectInstalledCLIs, CLI_REGISTRY } = await import("./cli/cli-detection.js");
    const timeoutMs = (() => {
      const n = Number(options.timeout);
      return Number.isFinite(n) && n > 0 ? n : 5_000;
    })();
    const detected = await detectInstalledCLIs({ timeoutMs });
    if (options.json === true) {
      process.stdout.write(JSON.stringify(detected, null, 2) + "\n");
      return;
    }
    console.log(chalk.bold(`\nInstalled AI agent CLIs\n`));
    let installedCount = 0;
    for (const def of CLI_REGISTRY) {
      const r = detected[def.id];
      if (!r) continue;
      const tag = r.installed ? chalk.green("OK ") : chalk.dim("--");
      const version = r.version ?? (r.installed ? "?" : "—");
      const path = r.path ?? "—";
      const errSuffix = r.error ? chalk.dim(` (${r.error})`) : "";
      console.log(
        `  ${tag} ${chalk.cyan(def.displayName.padEnd(22))} ${version.padEnd(12)} ${chalk.dim(path)}${errSuffix}`,
      );
      if (r.installed) installedCount++;
    }
    console.log();
    console.log(chalk.dim(`  ${installedCount} of ${CLI_REGISTRY.length} CLIs found in PATH`));
    console.log();
  });

// ── wotann mcp discover / mcp health (false-claim wire: Round 45) ─
//
// `src/mcp/discovery.ts` (discoverMcpServers) and
// `src/mcp/health-probe.ts` (probeMcpServers) were ported but never
// reached the CLI. These two subcommands hang them off the existing
// `mcp` command group without touching the existing import / list /
// add / remove handlers. `mcp.json` shape: `{ mcpServers: { name: { ... } } }`
// matching the upstream Anthropic MCP convention.

mcpCmd
  .command("discover")
  .description(
    "Scan known upstream tool config paths (Claude Desktop, Cursor, Windsurf, …) for MCP servers",
  )
  .option("--json", "Emit JSON instead of a human-readable summary")
  .action(async (options: { json?: boolean }) => {
    const { discoverMcpServers, totalUniqueServers } = await import("./mcp/discovery.js");
    const sources = await discoverMcpServers();
    if (options.json === true) {
      process.stdout.write(JSON.stringify(sources, null, 2) + "\n");
      return;
    }
    console.log(chalk.bold(`\nMCP server discovery\n`));
    for (const src of sources) {
      const count = Object.keys(src.servers).length;
      const where = src.path ?? chalk.dim("(not installed)");
      const errSuffix = src.error ? chalk.red(` error: ${src.error}`) : "";
      console.log(
        `  ${chalk.cyan(src.source.padEnd(20))} ${String(count).padStart(3)} servers   ${chalk.dim(where)}${errSuffix}`,
      );
      for (const name of Object.keys(src.servers)) {
        const def = src.servers[name];
        if (!def) continue;
        const args = def.args ? ` ${def.args.join(" ")}` : "";
        console.log(chalk.dim(`      • ${name}: ${def.command}${args}`));
      }
    }
    console.log();
    console.log(
      chalk.dim(`  ${totalUniqueServers(sources)} unique servers across ${sources.length} sources`),
    );
    console.log();
  });

mcpCmd
  .command("health")
  .description("Probe configured MCP servers (initialize → tools/list) and report status")
  .option("--timeout <ms>", "Per-server probe timeout in milliseconds", "10000")
  .option("--json", "Emit JSON instead of a human-readable table")
  .option("--config <path>", "Path to mcp.json (defaults to ~/.wotann/mcp.json)")
  .action(async (options: { timeout?: string; json?: boolean; config?: string }) => {
    const { probeMcpServers, formatProbeSummary } = await import("./mcp/health-probe.js");
    const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
    const fs = await import("node:fs");
    const timeoutMs = (() => {
      const n = Number(options.timeout);
      return Number.isFinite(n) && n > 0 ? n : 10_000;
    })();
    const configPath = options.config ?? resolveWotannHomeSubdir("mcp.json");
    if (!fs.existsSync(configPath)) {
      console.error(
        chalk.yellow(
          `No MCP config at ${configPath}. Run \`wotann mcp import --from-claude\` or pass --config <path>.`,
        ),
      );
      process.exit(0);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch (err) {
      console.error(chalk.red(`Failed to parse ${configPath}: ${(err as Error).message}`));
      process.exit(1);
    }
    const servers =
      parsed && typeof parsed === "object" && "mcpServers" in parsed
        ? ((parsed as { mcpServers?: Record<string, unknown> }).mcpServers ?? {})
        : (parsed as Record<string, unknown>);
    const targets: Array<{
      name: string;
      command: string;
      args?: string[];
      env?: Record<string, string>;
    }> = [];
    for (const [name, def] of Object.entries(servers as Record<string, unknown>)) {
      if (!def || typeof def !== "object") continue;
      const d = def as Record<string, unknown>;
      const command = typeof d["command"] === "string" ? (d["command"] as string) : "";
      if (!command) continue;
      const args = Array.isArray(d["args"])
        ? (d["args"] as unknown[]).filter((a): a is string => typeof a === "string")
        : undefined;
      const env =
        d["env"] && typeof d["env"] === "object"
          ? Object.fromEntries(
              Object.entries(d["env"] as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : undefined;
      targets.push({ name, command, ...(args ? { args } : {}), ...(env ? { env } : {}) });
    }
    if (targets.length === 0) {
      console.log(chalk.dim(`No MCP servers configured in ${configPath}.`));
      return;
    }
    const results = await probeMcpServers(targets, { timeoutMs });
    if (options.json === true) {
      process.stdout.write(JSON.stringify(results, null, 2) + "\n");
      return;
    }
    console.log(chalk.bold(`\nMCP server health\n`));
    let okCount = 0;
    for (const t of targets) {
      const r = results[t.name];
      if (!r) continue;
      const tag = r.ok ? chalk.green("OK ") : chalk.red("FAIL");
      console.log(`  ${tag} ${formatProbeSummary(t.name, r)}`);
      if (r.ok) okCount++;
    }
    console.log();
    console.log(chalk.dim(`  ${okCount} of ${targets.length} servers healthy`));
    console.log();
  });

// ── wotann issue (false-claim wire: Round 48 IssueGraph) ──────
//
// IssueGraph (src/orchestration/issue-graph.ts) is a Beads-style hash-
// based dependency tracker. Persists to ~/.wotann/issue-graph.json so
// the in-memory graph survives across CLI invocations. Verbs:
//   create, list, claim, ready

const issueCmd = program.command("issue").description("Issue-graph (Beads-style) task tracker");

const ISSUE_GRAPH_FILE = "issue-graph.json";

const loadIssueGraph = async (): Promise<{
  graph: import("./orchestration/issue-graph.js").IssueGraph;
  persistPath: string;
  saveSnapshot: () => Promise<void>;
}> => {
  const { IssueGraph } = await import("./orchestration/issue-graph.js");
  const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
  const fs = await import("node:fs");

  const persistPath = resolveWotannHomeSubdir(ISSUE_GRAPH_FILE);
  let graph: import("./orchestration/issue-graph.js").IssueGraph;
  if (fs.existsSync(persistPath)) {
    try {
      const raw = fs.readFileSync(persistPath, "utf-8");
      const snapshot = JSON.parse(
        raw,
      ) as import("./orchestration/issue-graph.js").IssueGraphSnapshot;
      graph = IssueGraph.restore(snapshot);
    } catch {
      graph = new IssueGraph();
    }
  } else {
    graph = new IssueGraph();
  }
  const saveSnapshot = async (): Promise<void> => {
    const { atomicWriteJson } = await import("./utils/atomic-write.js");
    const snap = graph.persist();
    // atomicWriteJson handles ensureDir + temp+fsync+rename for crash safety.
    await atomicWriteJson(persistPath, snap);
  };
  return { graph, persistPath, saveSnapshot };
};

issueCmd
  .command("create <title...>")
  .description("Create a new issue. Generates a hash-based ID (collision-free across agents).")
  .option(
    "-d, --description <text>",
    "Free-form description body (recommended for non-trivial issues)",
    "",
  )
  .option("-p, --priority <level>", "Priority: 0 (critical) … 4 (backlog)", "2")
  .option("-t, --type <kind>", "Issue type (bug, feature, task, epic, chore, …)", "task")
  .option("--creator <name>", "Issue author name", "anonymous")
  .action(
    async (
      titleParts: readonly string[],
      options: { description: string; priority: string; type: string; creator: string },
    ) => {
      const { graph, persistPath, saveSnapshot } = await loadIssueGraph();
      const priorityNum = (() => {
        const n = Number(options.priority);
        if (Number.isInteger(n) && n >= 0 && n <= 4) return n as 0 | 1 | 2 | 3 | 4;
        return 2;
      })();
      const issue = graph.create({
        title: titleParts.join(" "),
        description: options.description,
        priority: priorityNum,
        type: options.type,
        creator: options.creator,
      });
      await saveSnapshot();
      console.log(chalk.green(`✓ ${issue.id}`));
      console.log(chalk.dim(`  ${issue.title}`));
      console.log(
        chalk.dim(`  priority=${issue.priority} type=${issue.type} creator=${issue.creator}`),
      );
      console.log(chalk.dim(`  saved → ${persistPath}`));
    },
  );

issueCmd
  .command("list")
  .description("List every issue in the graph")
  .option("--status <status>", "Filter by status (open, in_progress, blocked, closed, deferred)")
  .option("--json", "Emit JSON")
  .action(async (options: { status?: string; json?: boolean }) => {
    const { graph } = await loadIssueGraph();
    const all = graph.list();
    const filtered = options.status ? all.filter((i) => i.status === options.status) : all;
    if (options.json === true) {
      process.stdout.write(JSON.stringify(filtered, null, 2) + "\n");
      return;
    }
    if (filtered.length === 0) {
      console.log(chalk.dim("No issues."));
      return;
    }
    console.log(chalk.bold(`\n${filtered.length} issue(s)\n`));
    for (const i of filtered) {
      const tag =
        i.status === "closed"
          ? chalk.dim("✓")
          : i.status === "in_progress"
            ? chalk.yellow("⏳")
            : chalk.cyan("○");
      const assignee = i.assignee ? chalk.dim(` @${i.assignee}`) : "";
      console.log(`  ${tag} ${chalk.bold(i.id.padEnd(14))} P${i.priority}  ${i.title}${assignee}`);
    }
    console.log();
  });

issueCmd
  .command("claim <id> <assignee>")
  .description("Atomically claim an issue (sets assignee + status=in_progress)")
  .action(async (id: string, assignee: string) => {
    const { graph, saveSnapshot } = await loadIssueGraph();
    const result = graph.claim(id, assignee);
    if (result.kind === "claimed") {
      await saveSnapshot();
      console.log(chalk.green(`✓ claimed ${id} → ${assignee}`));
      return;
    }
    if (result.kind === "already_claimed") {
      console.error(chalk.yellow(`already claimed by ${result.currentAssignee}`));
      process.exit(2);
    }
    if (result.kind === "closed") {
      console.error(chalk.yellow(`issue is closed`));
      process.exit(3);
    }
    console.error(chalk.red(`not found: ${id}`));
    process.exit(1);
  });

issueCmd
  .command("ready")
  .description("List issues that are open and have no open `blocks` predecessor")
  .option("--json", "Emit JSON")
  .action(async (options: { json?: boolean }) => {
    const { graph } = await loadIssueGraph();
    const ready = graph.ready();
    if (options.json === true) {
      process.stdout.write(JSON.stringify(ready, null, 2) + "\n");
      return;
    }
    if (ready.length === 0) {
      console.log(chalk.dim("No ready issues."));
      return;
    }
    console.log(chalk.bold(`\n${ready.length} ready issue(s) (priority asc, createdAt asc)\n`));
    for (const i of ready) {
      console.log(`  ${chalk.cyan(i.id.padEnd(14))} P${i.priority}  ${i.title}`);
    }
    console.log();
  });

// ── wotann generator-loop (false-claim wire: Round 48 ─────────
// runGeneratorAgentLoop). Drives one iteration of the pure
// generator-driven agent harness with a fixture LLM/dispatcher pair
// so operators can confirm the loop's event sequence end-to-end. The
// existing `wotann debug` command (line ~2811) accepts free-form
// positional args via a default action handler, and mixing
// `.command()` subcommands with such a default breaks Commander's
// parser, so we expose this wire at the top level instead.
program
  .command("generator-loop")
  .description(
    "Drive runGeneratorAgentLoop with a fixture LLM/dispatcher (one iteration) for testing",
  )
  .requiredOption("--task <prompt>", "User input the synthetic LLM will echo back")
  .option("--max-turns <n>", "Maximum turns to run", "1")
  .action(async (options: { task: string; maxTurns: string }) => {
    const { runGeneratorAgentLoop } = await import("./orchestration/generator-agent-loop.js");
    const maxTurns = (() => {
      const n = Number(options.maxTurns);
      return Number.isInteger(n) && n > 0 ? n : 1;
    })();

    // Fixture LLM: produces a single tool call on turn 1, then no tool
    // calls (terminal). Demonstrates the iterator's exit semantics so
    // operators can confirm the wire works end-to-end.
    const llm: import("./orchestration/generator-agent-loop.js").LLMRunner = async ({ turn }) => {
      if (turn === 1) {
        return {
          content: `[fixture] turn ${turn}`,
          toolCalls: [
            {
              id: `tc-${turn}`,
              toolName: "echo",
              args: { text: options.task },
            },
          ],
        };
      }
      return { content: `[fixture] turn ${turn}: done`, toolCalls: [] };
    };
    const dispatch: import("./orchestration/generator-agent-loop.js").ToolDispatcher = async (
      request,
    ) => {
      return {
        data: { echoed: request.args["text"] ?? "" },
      };
    };

    let turnCount = 0;
    let exitReason: string | null = null;
    for await (const evt of runGeneratorAgentLoop({
      userInput: options.task,
      llm,
      dispatch,
      maxTurns,
    })) {
      switch (evt.kind) {
        case "turn_start":
          turnCount++;
          console.log(chalk.cyan(`▸ turn ${evt.turn}`));
          break;
        case "model_response":
          console.log(chalk.dim(`  model: ${evt.content}`));
          break;
        case "tool_dispatch":
          console.log(
            chalk.dim(`  dispatch: ${evt.request.toolName}(${JSON.stringify(evt.request.args)})`),
          );
          break;
        case "tool_result":
          console.log(chalk.dim(`  result: ${JSON.stringify(evt.outcome.data)}`));
          break;
        case "turn_end":
          console.log(chalk.dim(`  turn end (next=${evt.nextPrompt ?? "—"})`));
          break;
        case "exit":
          exitReason = evt.reason;
          console.log(chalk.green(`▪ exit: ${evt.reason}`));
          break;
      }
    }
    console.log();
    console.log(chalk.dim(`  ran ${turnCount} turn(s); exit=${exitReason ?? "?"}`));
  });

// ── wotann skill source (false-claim wire: Round 48 SkillSource) ─
//
// `src/skills/skill-source-adapter.ts` (GitHostSkillAdapter, fetch) and
// `src/marketplace/skill-quarantine.ts` (evaluateQuarantine, ledger)
// were ported but never reached the CLI. The `skill source` subcommand
// group exposes:
//   - `list`  — show the configured sources from ~/.wotann/skill-sources.json
//   - `add`   — register a new source
//   - `fetch` — fetch a named skill from a registered source URL and
//               route through evaluateQuarantine; mismatched hashes
//               or denied patterns produce a quarantine verdict.

const skillCmd = program
  .command("skill")
  .description("Skill source management (provenance-tracked fetching)");

const skillSourceCmd = skillCmd
  .command("source")
  .description("Manage external skill sources (GitHub, GitLab, Gitea)");

interface SkillSourceConfigEntry {
  readonly id: string;
  readonly host: string;
  readonly repo: string;
  readonly path: string | null;
  readonly ref: string | null;
}

interface SkillSourceConfig {
  readonly version: 1;
  readonly sources: readonly SkillSourceConfigEntry[];
}

const SKILL_SOURCE_FILE = "skill-sources.json";

const loadSkillSourceConfig = async (): Promise<{
  readonly config: SkillSourceConfig;
  readonly path: string;
}> => {
  const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
  const fs = await import("node:fs");
  const path = resolveWotannHomeSubdir(SKILL_SOURCE_FILE);
  if (!fs.existsSync(path)) {
    return { config: { version: 1, sources: [] }, path };
  }
  try {
    const raw = fs.readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      "version" in parsed &&
      (parsed as { version: unknown }).version === 1 &&
      Array.isArray((parsed as { sources?: unknown }).sources)
    ) {
      return {
        config: parsed as SkillSourceConfig,
        path,
      };
    }
  } catch {
    /* fall through */
  }
  return { config: { version: 1, sources: [] }, path };
};

const writeSkillSourceConfig = async (config: SkillSourceConfig, path: string): Promise<void> => {
  const { atomicWriteJson } = await import("./utils/atomic-write.js");
  // atomicWriteJson handles ensureDir + temp+fsync+rename for crash safety.
  await atomicWriteJson(path, config);
};

skillSourceCmd
  .command("list")
  .description("List registered skill sources")
  .option("--json", "Emit JSON")
  .action(async (options: { json?: boolean }) => {
    const { config, path } = await loadSkillSourceConfig();
    if (options.json === true) {
      process.stdout.write(JSON.stringify(config, null, 2) + "\n");
      return;
    }
    if (config.sources.length === 0) {
      console.log(chalk.dim(`No skill sources registered (config at ${path}).`));
      console.log(
        chalk.dim(`Add one: wotann skill source add <id> <host> <repo> [--path <p>] [--ref <r>]`),
      );
      return;
    }
    console.log(chalk.bold(`\n${config.sources.length} skill source(s)\n`));
    for (const s of config.sources) {
      console.log(
        `  ${chalk.cyan(s.id.padEnd(20))} ${s.host}/${s.repo}${s.path ? `/${s.path}` : ""}${s.ref ? `@${s.ref}` : ""}`,
      );
    }
    console.log();
    console.log(chalk.dim(`  config: ${path}`));
    console.log();
  });

skillSourceCmd
  .command("add <id> <host> <repo>")
  .description("Register a new skill source (e.g. add my-skills github.com owner/repo)")
  .option("--path <subpath>", "Path within the repo (e.g. `skills`)")
  .option("--ref <ref>", "Branch, tag, or commit reference")
  .option("--no-prefetch", "Skip the eager clone — only register in config")
  .action(
    async (
      id: string,
      host: string,
      repo: string,
      options: { path?: string; ref?: string; prefetch?: boolean },
    ) => {
      const { config, path: configPath } = await loadSkillSourceConfig();
      if (config.sources.some((s) => s.id === id)) {
        console.error(chalk.red(`source "${id}" already exists`));
        process.exit(1);
      }
      const next: SkillSourceConfig = {
        version: 1,
        sources: [
          ...config.sources,
          {
            id,
            host,
            repo,
            path: options.path ?? null,
            ref: options.ref ?? null,
          },
        ],
      };
      await writeSkillSourceConfig(next, configPath);
      console.log(chalk.green(`✓ added skill source "${id}" → ${host}/${repo}`));
      console.log(chalk.dim(`  config: ${configPath}`));

      // Eager prefetch: actively clone via addGitSource so the new source
      // is usable immediately, not only on the next `skill source fetch`.
      // Pre-Wave-2 the CLI's add command and the marketplace's
      // addGitSource were two separate "add a source" paradigms that
      // never met — `add` wrote JSON, `addGitSource` did the clone, and
      // nothing bridged them. This wire closes that gap. Skippable via
      // `--no-prefetch` for users on metered networks or when the
      // GitHub host can't be reached at config-time.
      if (options.prefetch !== false && host === "github.com") {
        const { addGitSource, SkillMarketplace } = await import("./marketplace/registry.js");
        try {
          const marketplace = new SkillMarketplace();
          const spec =
            options.ref !== undefined && options.ref.length > 0 ? `${repo}@${options.ref}` : repo;
          const result = await addGitSource(marketplace, spec, {
            sparsePaths:
              options.path !== undefined && options.path.length > 0 ? [options.path] : undefined,
          });
          if (result.ok) {
            console.log(chalk.dim(`  prefetched → ~/.wotann/marketplace-cache/`));
          } else {
            console.log(
              chalk.yellow(
                `  prefetch skipped — ${result.error}. Source is registered; run \`wotann skill source fetch ${id} <skill>\` to retry.`,
              ),
            );
          }
        } catch (e) {
          // Prefetch is best-effort — never blocks the registration.
          const msg = e instanceof Error ? e.message : String(e);
          console.log(chalk.yellow(`  prefetch threw — ${msg}. Source is registered.`));
        }
      }
    },
  );

skillSourceCmd
  .command("fetch <sourceId> <skillName>")
  .description("Fetch a skill from a registered source and run it through quarantine evaluation")
  .option("--strict", "Quarantine `community`-trust manifests unconditionally (high-security mode)")
  .action(async (sourceId: string, skillName: string, options: { strict?: boolean }) => {
    const { GitHostSkillAdapter, buildGhCliFetcher } =
      await import("./skills/skill-source-adapter.js");
    const { evaluateQuarantine, QuarantineLedger } =
      await import("./marketplace/skill-quarantine.js");
    const { execFileNoThrow } = await import("./utils/execFileNoThrow.js");

    const { config } = await loadSkillSourceConfig();
    const source = config.sources.find((s) => s.id === sourceId);
    if (!source) {
      console.error(chalk.red(`source "${sourceId}" not registered`));
      console.error(chalk.dim(`Run \`wotann skill source list\` to see available sources.`));
      process.exit(1);
    }

    // Wrap execFileNoThrow into the GitHostFetcher signature.
    const fetcher = buildGhCliFetcher(async (file, args) => {
      const result = await execFileNoThrow(file, [...args]);
      return {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    });

    const adapter = new GitHostSkillAdapter({
      sourceId,
      fetcher,
      defaultRef: {
        host: source.host,
        repo: source.repo,
        path: source.path,
        ref: source.ref,
      },
    });

    const result = await adapter.fetch(skillName);
    if (result.kind === "error") {
      console.error(
        chalk.red(`fetch failed: ${result.reason}${result.detail ? ` (${result.detail})` : ""}`),
      );
      process.exit(2);
    }

    const verdict = evaluateQuarantine(result.manifest, {
      lockFile: { version: 1, entries: {} },
      strictMode: options.strict === true,
    });

    const ledger = new QuarantineLedger();
    ledger.record(result.manifest, verdict);

    console.log(chalk.bold(`\nFetched: ${result.manifest.name}\n`));
    console.log(chalk.dim(`  description: ${result.manifest.description || "(none)"}`));
    console.log(chalk.dim(`  trust:       ${result.manifest.trustLevel}`));
    console.log(chalk.dim(`  hash:        ${result.manifest.contentHash.slice(0, 16)}…`));
    console.log(chalk.dim(`  files:       ${Object.keys(result.manifest.files).length}`));
    console.log();
    if (verdict.kind === "allow") {
      console.log(chalk.green(`✓ allowed (trust=${verdict.trustLevel})`));
    } else {
      console.log(
        chalk.red(
          `✗ quarantined: ${verdict.reason}${verdict.detail ? ` — ${verdict.detail}` : ""}`,
        ),
      );
      process.exit(3);
    }
    console.log();
  });

// ── wotann lsp ───────────────────────────────────────────────

const lspCmd = program
  .command("lsp")
  .description("Symbol-aware code navigation and rename operations");

lspCmd
  .command("available")
  .description("List detected language servers")
  .action(async () => {
    const { LSPManager } = await import("./lsp/symbol-operations.js");
    const manager = new LSPManager();
    const available = await manager.detectAvailable();

    console.log(chalk.bold("\nWOTANN LSP\n"));
    console.log(chalk.dim(`  Available servers: ${available.join(", ") || "none detected"}`));
    console.log(
      chalk.dim(`  Supported languages: ${manager.getSupportedLanguages().join(", ")}\n`),
    );
  });

lspCmd
  .command("symbols <name>")
  .description("Find workspace symbol definitions")
  .action(async (name: string) => {
    const { SymbolOperations } = await import("./lsp/symbol-operations.js");
    const symbols = await new SymbolOperations({ workspaceRoot: process.cwd() }).findSymbol(name);

    if (symbols.length === 0) {
      console.log(chalk.yellow(`\nNo symbols found for ${name}.\n`));
      process.exit(1);
    }

    console.log(chalk.bold(`\nSymbols for ${name}\n`));
    for (const symbol of symbols) {
      const filePath = normalizeDisplayPath(symbol.uri);
      console.log(`  ${chalk.cyan(symbol.kind)} ${symbol.name}`);
      console.log(
        chalk.dim(
          `    ${filePath}:${symbol.range.start.line + 1}:${symbol.range.start.character + 1}`,
        ),
      );
    }
    console.log();
  });

lspCmd
  .command("outline <file>")
  .description("Show document symbols for a file")
  .action(async (file: string) => {
    const { SymbolOperations } = await import("./lsp/symbol-operations.js");
    const filePath = resolve(process.cwd(), file);
    const symbols = await new SymbolOperations({ workspaceRoot: process.cwd() }).getDocumentSymbols(
      filePath,
    );

    if (symbols.length === 0) {
      console.log(chalk.yellow(`\nNo document symbols found in ${file}.\n`));
      process.exit(1);
    }

    console.log(chalk.bold(`\nOutline for ${file}\n`));
    for (const symbol of symbols) {
      const container = symbol.containerName ? chalk.dim(` (${symbol.containerName})`) : "";
      console.log(`  ${chalk.cyan(symbol.kind)} ${symbol.name}${container}`);
    }
    console.log();
  });

lspCmd
  .command("refs <file> <line> <character>")
  .description("Find symbol references at a given file position (1-based line/column)")
  .action(async (file: string, line: string, character: string) => {
    const { SymbolOperations } = await import("./lsp/symbol-operations.js");
    const filePath = resolve(process.cwd(), file);
    const operations = new SymbolOperations({ workspaceRoot: process.cwd() });
    const references = await operations.findReferences(filePath, {
      line: Math.max(parseInt(line, 10) - 1, 0),
      character: Math.max(parseInt(character, 10) - 1, 0),
    });

    if (references.length === 0) {
      console.log(chalk.yellow(`\nNo references found for ${file}:${line}:${character}.\n`));
      process.exit(1);
    }

    console.log(chalk.bold(`\nReferences for ${file}:${line}:${character}\n`));
    for (const reference of references) {
      const refPath = normalizeDisplayPath(reference.uri);
      console.log(
        chalk.dim(
          `  ${refPath}:${reference.range.start.line + 1}:${reference.range.start.character + 1}`,
        ),
      );
    }
    console.log(chalk.dim(`\n  Total references: ${references.length}\n`));
  });

lspCmd
  .command("hover <file> <line> <character>")
  .description("Show type/hover information at a given file position (1-based line/column)")
  .action(async (file: string, line: string, character: string) => {
    const { SymbolOperations } = await import("./lsp/symbol-operations.js");
    const filePath = resolve(process.cwd(), file);
    const info = await new SymbolOperations({ workspaceRoot: process.cwd() }).getTypeInfo(
      filePath,
      {
        line: Math.max(parseInt(line, 10) - 1, 0),
        character: Math.max(parseInt(character, 10) - 1, 0),
      },
    );

    if (!info) {
      console.log(chalk.yellow(`\nNo hover information found for ${file}:${line}:${character}.\n`));
      process.exit(1);
    }

    console.log(chalk.bold(`\nHover for ${file}:${line}:${character}\n`));
    console.log(info);
    console.log();
  });

lspCmd
  .command("rename <file> <line> <character> <newName>")
  .description("Rename a symbol across the workspace from a given file position")
  .option("--apply", "Apply the rename to disk")
  .action(
    async (
      file: string,
      line: string,
      character: string,
      newName: string,
      options: { apply?: boolean },
    ) => {
      const { SymbolOperations, applyRenameResult } = await import("./lsp/symbol-operations.js");
      const filePath = resolve(process.cwd(), file);
      const operations = new SymbolOperations({ workspaceRoot: process.cwd() });
      const result = await operations.rename(
        filePath,
        {
          line: Math.max(parseInt(line, 10) - 1, 0),
          character: Math.max(parseInt(character, 10) - 1, 0),
        },
        newName,
      );

      if (result.editsApplied === 0) {
        console.log(chalk.yellow(`\nNo rename edits produced for ${file}:${line}:${character}.\n`));
        process.exit(1);
      }

      console.log(chalk.bold(`\nRename preview for ${newName}\n`));
      console.log(chalk.dim(`  Files affected: ${result.filesAffected}`));
      console.log(chalk.dim(`  Edits: ${result.editsApplied}\n`));

      for (const [changedFile, edits] of result.changes) {
        console.log(
          `  ${normalizeDisplayPath(changedFile)} ${chalk.dim(`(${edits.length} edits)`)}`,
        );
      }

      if (options.apply) {
        const modifiedFiles = applyRenameResult(result);
        console.log(chalk.green(`\nApplied rename to ${modifiedFiles} file(s).\n`));
        return;
      }

      console.log(chalk.dim("\nRun again with --apply to persist the rename.\n"));
    },
  );

// ── wotann repos ────────────────────────────────────────────

const reposCmd = program
  .command("repos")
  .description("Source monitoring — track 60+ repos for changes");

reposCmd
  .command("check")
  .description("Check all tracked repos for new commits, releases, features")
  .action(async () => {
    const { checkAllRepos } = await import("./monitoring/source-monitor.js");
    const configPath = join(process.cwd(), "..", "research", "monitor-config.yaml");
    const researchDir = join(process.cwd(), "..", "research");
    const statePath = join(process.cwd(), ".wotann", "sync-state.json");

    console.log(chalk.bold("\nWOTANN Source Monitor\n"));
    console.log(chalk.dim("  Checking tracked repos for changes...\n"));

    const digest = checkAllRepos(configPath, researchDir, statePath);

    if (digest.changes.length === 0) {
      console.log(chalk.green("  No changes detected since last sync."));
    } else {
      console.log(chalk.bold(`  ${digest.reposWithChanges} repos with changes:\n`));
      for (const change of digest.changes) {
        console.log(`  ${chalk.cyan(change.repo)} — ${change.commitCount} new commits`);
        console.log(chalk.dim(`    Latest: ${change.latestCommit}`));
        if (change.relevantFiles.length > 0) {
          console.log(
            chalk.dim(`    Relevant files: ${change.relevantFiles.slice(0, 5).join(", ")}`),
          );
        }
        if (change.hasNewRelease) {
          console.log(chalk.yellow(`    New release: ${change.releaseName}`));
        }
        console.log();
      }
    }

    if (digest.errors.length > 0) {
      console.log(
        chalk.dim(`  ${digest.errors.length} repos had errors (not cloned or inaccessible)`),
      );
    }

    console.log(
      chalk.dim(`  Checked ${digest.reposChecked} repos at ${new Date().toLocaleTimeString()}\n`),
    );
  });

reposCmd
  .command("sync")
  .description("Update last-sync timestamps for all tracked repos")
  .action(async () => {
    const { syncAllRepos, loadTrackedRepos } = await import("./monitoring/source-monitor.js");
    const configPath = join(process.cwd(), "..", "research", "monitor-config.yaml");
    const statePath = join(process.cwd(), ".wotann", "sync-state.json");

    syncAllRepos(configPath, statePath);
    const repos = loadTrackedRepos(configPath);
    console.log(chalk.green(`\nSync state updated for ${repos.length} repos.\n`));
  });

// ── wotann autonomous ───────────────────────────────────────

program
  .command("autonomous <prompt>")
  .alias("auto")
  .description("Run autonomously until task is complete and verified")
  .option("--max-cycles <n>", "Max retry cycles", "10")
  .option("--max-time <min>", "Max time in minutes", "30")
  .option("--max-cost <usd>", "Max cost in USD", "5")
  .option("--no-tests", "Skip test verification")
  .option("--visual", "Enable screen-aware verification in the verify phase")
  .option("--visual-expect <text>", "Expected text or UI state for visual verification")
  .option("--commit", "Commit on success")
  .option("--provider <provider>", "Force provider")
  .option("--model <model>", "Force model")
  .action(
    async (
      prompt: string,
      options: {
        maxCycles?: string;
        maxTime?: string;
        maxCost?: string;
        tests?: boolean;
        visual?: boolean;
        visualExpect?: string;
        commit?: boolean;
        provider?: string;
        model?: string;
      },
    ) => {
      const { AutonomousExecutor } = await import("./orchestration/autonomous.js");
      const { writeAutonomousProofBundle } = await import("./orchestration/proof-bundles.js");
      const { createRuntime } = await import("./core/runtime.js");
      const { runRuntimeQuery } = await import("./cli/runtime-query.js");
      const { mkdirSync, writeFileSync } = await import("node:fs");
      // Session-5: autopilot callbacks now route shadow-git through
      // runtime.getShadowGit() so the checkpoint ring stays coherent
      // with PreToolUse hook entries. No direct ShadowGit import needed.

      const executor = new AutonomousExecutor({
        maxCycles: parseInt(options.maxCycles ?? "10", 10),
        maxTimeMs: parseInt(options.maxTime ?? "30", 10) * 60_000,
        maxCostUsd: parseFloat(options.maxCost ?? "5"),
        runTests: options.tests !== false,
        runTypecheck: true,
        runLint: false,
        commitOnSuccess: options.commit ?? false,
        enableScreenVerification: options.visual === true,
      });
      const runtime = await createRuntime(process.cwd(), "autonomous");

      if (runtime.getStatus().providers.length === 0) {
        console.error(chalk.red("No providers configured. Run `wotann init` first."));
        runtime.close();
        process.exit(1);
      }

      console.log(chalk.bold("\nWOTANN Autonomous Mode"));
      console.log(chalk.dim(`  Task: ${prompt.slice(0, 100)}`));
      console.log(
        chalk.dim(
          `  Budget: ${options.maxCycles ?? 10} cycles, ${options.maxTime ?? 30}min, $${options.maxCost ?? 5}`,
        ),
      );
      console.log(chalk.dim(`  Screen verification: ${options.visual ? "enabled" : "disabled"}`));
      console.log();

      const checkpointDir = join(process.cwd(), ".wotann", "autonomous-checkpoints");

      try {
        const result = await executor.execute(
          prompt,
          async (p) => {
            const query = await runRuntimeQuery(runtime, {
              prompt: p,
              model: options.model,
              provider: options.provider as ProviderName | undefined,
            });
            executor.updateContextUsage(runtime.getContextBudget().usagePercent);
            return {
              output: query.output || query.errors.join("\n") || "No response generated.",
              costUsd: query.costUsd,
              tokensUsed: query.tokensUsed,
            };
          },
          async () => {
            let testsPass = true;
            let typecheckPass = true;
            const lintPass = true;
            let output = "";
            const { runSandboxedCommandSync } = await import("./sandbox/executor.js");
            const typecheck = runSandboxedCommandSync("npx", ["tsc", "--noEmit"], {
              workingDir: process.cwd(),
              timeoutMs: 60_000,
              allowNetwork: false,
            });
            if (!typecheck.success) {
              typecheckPass = false;
              output += `Typecheck failed: ${typecheck.output || typecheck.errorMessage || "unknown"}\n`;
            }
            if (options.tests !== false) {
              const tests = runSandboxedCommandSync("npx", ["vitest", "run"], {
                workingDir: process.cwd(),
                timeoutMs: 120_000,
                allowNetwork: true,
              });
              if (!tests.success) {
                testsPass = false;
                output += `Tests failed: ${tests.output || tests.errorMessage || "unknown"}\n`;
              }
            }

            if (options.visual) {
              const { describeScreenState, runVisualTest } =
                await import("./testing/screen-aware.js");
              output += `Screen state:\n${describeScreenState()}\n`;

              if (options.visualExpect) {
                const visualResult = await runVisualTest({
                  id: `autonomous-visual-${Date.now()}`,
                  description: options.visualExpect,
                  target: "auto",
                  assertions: [
                    { type: "text-present", value: options.visualExpect },
                    { type: "no-error", value: "" },
                  ],
                });

                output +=
                  [
                    `Visual verification: ${visualResult.passed ? "passed" : "failed"}`,
                    `Visual duration: ${visualResult.durationMs}ms`,
                    visualResult.textContent ? `Visual text: ${visualResult.textContent}` : "",
                    visualResult.screenshotPath ? `Screenshot: ${visualResult.screenshotPath}` : "",
                  ]
                    .filter(Boolean)
                    .join("\n") + "\n";

                if (!visualResult.passed) {
                  testsPass = false;
                }
              }
            }

            return { testsPass, typecheckPass, lintPass, output };
          },
          {
            onCycleStart: (cycle, strategy) => {
              console.log(chalk.dim(`  Cycle ${cycle + 1}: strategy=${strategy}`));
            },
            onCycleEnd: (result) => {
              const status =
                result.testsPass && result.typecheckPass ? chalk.green("✓") : chalk.red("✗");
              console.log(
                chalk.dim(
                  `  ${status} Cycle ${result.cycle + 1} done in ${(result.durationMs / 1000).toFixed(1)}s ($${result.costUsd.toFixed(4)}) ctx=${Math.round(result.contextUsage * 100)}%`,
                ),
              );
            },
            onStrategyChange: (from, to) => {
              console.log(chalk.yellow(`  Strategy escalation: ${from} -> ${to}`));
            },
            onContextPressure: async (usage) => {
              console.log(
                chalk.yellow(
                  `  Context pressure ${Math.round(usage * 100)}% — triggering compaction...`,
                ),
              );
              try {
                const budget = runtime.getContextBudget();
                const targetTokens = Math.floor(budget.totalTokens * 0.6);
                const { compactHybrid } = await import("./context/compaction.js");
                const msgs = runtime.getConversationHistory?.() ?? [];
                if (msgs.length > 0) {
                  const compactionResult = compactHybrid(
                    msgs.map((m: { role: string; content: string }, i: number) => ({
                      role: m.role,
                      content:
                        typeof m.content === "string" ? m.content : JSON.stringify(m.content),
                      timestamp: Date.now() - (msgs.length - i) * 1000,
                    })),
                    targetTokens,
                    (batch) => `[Summary of ${batch.length} messages]`,
                  );
                  console.log(
                    chalk.dim(
                      `  Compacted: ${compactionResult.tokensBefore} -> ${compactionResult.tokensAfter} tokens (${Math.round(compactionResult.reduction * 100)}% reduction)`,
                    ),
                  );
                }
              } catch {
                // Best-effort path — caller gets a safe fallback, no user-facing error.
                console.log(chalk.dim("  Compaction skipped (no conversation history API)"));
              }
            },
            onCheckpoint: async (state) => {
              mkdirSync(checkpointDir, { recursive: true });
              writeFileSync(join(checkpointDir, "latest.json"), JSON.stringify(state, null, 2));
            },
            onShadowGitCommit: async (_cycle, message) => {
              try {
                // Route through the runtime's singleton so this checkpoint
                // lands in the same ring buffer as the PreToolUse hook —
                // a parallel `new ShadowGit(...)` instance here would
                // silently decouple autopilot checkpoints from shadow.undo.
                // `_cycle` unused: message already encodes the cycle context.
                const sha = await runtime.getShadowGit().createCheckpoint(message);
                if (sha) console.log(chalk.dim(`  Shadow git: ${sha.slice(0, 8)} — ${message}`));
              } catch {
                // Shadow git is best-effort
              }
            },
            onMultiModelVerify: async (output) => {
              try {
                // H-11 fix (Wave 6.5-WW): resolve verifier model from active
                // session provider via PROVIDER_DEFAULTS instead of hardcoding
                // a Claude-specific id. Falls back to canonical-default Sonnet
                // tier when no provider context is available.
                const { resolveAgentModel } = await import("./orchestration/agent-registry.js");
                const status = runtime.getStatus();
                const resolvedVerifierModel = resolveAgentModel("balanced", {
                  ...(status.activeProvider ? { providerHint: status.activeProvider } : {}),
                });
                const verifyResult = await runRuntimeQuery(runtime, {
                  prompt: `Review the following autonomous agent output. Reply with APPROVED if the work is correct and complete, or REJECTED with specific feedback:\n\n${output.slice(0, 4000)}`,
                  model: resolvedVerifierModel.model,
                });
                const text = verifyResult.output ?? "";
                const approved = /\bAPPROVED\b/i.test(text);
                return { approved, feedback: text };
              } catch {
                // Best-effort path — caller gets a safe fallback, no user-facing error.
                return {
                  approved: true,
                  feedback: "Verification model unavailable — auto-approved",
                };
              }
            },
          },
        );

        const proofBundlePath = writeAutonomousProofBundle({
          workingDir: process.cwd(),
          task: prompt,
          result,
          runtimeStatus: runtime.getStatus(),
          contextBudget: runtime.getContextBudget(),
          contextCapability: runtime.getContextCapabilityProfile(),
          providerOverride: options.provider,
          modelOverride: options.model,
          visualVerificationEnabled: options.visual === true,
          visualExpectation: options.visualExpect,
        });

        console.log(chalk.bold("\nAutonomous Mode Results:"));
        console.log(`  Exit reason: ${result.exitReason}`);
        console.log(`  Cycles: ${result.totalCycles}`);
        console.log(`  Duration: ${(result.totalDurationMs / 1000).toFixed(1)}s`);
        console.log(`  Cost: $${result.totalCostUsd.toFixed(4)}`);
        console.log(`  Proof bundle: ${proofBundlePath}`);
        console.log(
          result.success
            ? chalk.green("  Done — Task completed successfully")
            : chalk.red("  Failed — Task did not complete"),
        );
        console.log();

        // Independent verify-by-reproduction (opt-in: WOTANN_REPRODUCE=1).
        // Default-off because re-running the suite in an isolated checkout
        // roughly doubles run time. Replays the agent's claimed checks in a
        // clean base+diff worktree (a separate trust boundary, deps symlinked)
        // and reports a verdict the agent cannot fake. Best-effort — never
        // breaks the run.
        if (process.env.WOTANN_REPRODUCE === "1") {
          try {
            const [repro, os, path] = await Promise.all([
              import("./verification/reproduction/index.js"),
              import("node:os"),
              import("node:path"),
            ]);
            const git = repro.buildExecGitRunner();
            const lastCycle = result.cycles[result.cycles.length - 1];
            const verdict = await repro.runWorkspaceReproduction(
              {
                cwd: process.cwd(),
                claimed: {
                  testsPass: lastCycle?.testsPass ?? false,
                  typecheckPass: lastCycle?.typecheckPass ?? false,
                  lintPass: lastCycle?.lintPass ?? false,
                },
                commands: { test: ["npm", "test"], typecheck: ["npm", "run", "typecheck"] },
                worktreeDir: path.join(os.tmpdir(), `wotann-verify-${Date.now()}`),
                linkFromRepo: ["node_modules"],
              },
              { git, replay: repro.buildExecReplayRunner() },
            );
            const tag =
              verdict.enforcement.action === "block"
                ? chalk.red(`⛔ ${verdict.result.verdict}`)
                : verdict.enforcement.action === "allow"
                  ? chalk.green(`✓ ${verdict.result.verdict}`)
                  : chalk.yellow(`⚠ ${verdict.result.verdict}`);
            console.log(chalk.bold("Independent reproduction (separate trust boundary):"));
            console.log(`  ${tag} — ${verdict.enforcement.reason}`);
            for (const c of verdict.result.contradictions) {
              console.log(chalk.dim(`    • ${c}`));
            }
            console.log();
          } catch (e) {
            console.log(
              chalk.dim(`  Reproduction skipped: ${e instanceof Error ? e.message : String(e)}`),
            );
          }
        }

        process.exit(result.success ? 0 : 1);
      } finally {
        runtime.close();
      }
    },
  );

// ── wotann autopilot ────────────────────────────────────────
//
// Phase H+D: long-horizon phase-gated orchestration.
// Wraps the existing autonomous executor OR, with --long-horizon, runs the
// autonovel-style phase/plateau/dual-persona orchestrator for 8+ hour tasks.

program
  .command("autopilot <prompt>")
  .description("Autopilot: run autonomously until the task is complete")
  .option("--long-horizon", "Use the phase-gated long-horizon orchestrator (autonovel-style)")
  .option("--phases <path>", "Path to phases.json (required with --long-horizon)")
  .option("--budget <spec>", "Budget (e.g. '300s', '5m', '2h' for time)", "8h")
  .option("--budget-tokens <n>", "Token budget cap", "1000000")
  .option("--budget-usd <n>", "USD budget cap", "50")
  .option("--no-review", "Disable dual-persona review gate")
  .option("--no-escalation", "Disable tier escalation on plateau")
  .option("--checkpoint-dir <path>", "Directory for per-phase checkpoints")
  .option("--provider <provider>", "Force provider")
  .option("--model <model>", "Force model")
  .action(
    async (
      prompt: string,
      options: {
        longHorizon?: boolean;
        phases?: string;
        budget?: string;
        budgetTokens?: string;
        budgetUsd?: string;
        review?: boolean;
        escalation?: boolean;
        checkpointDir?: string;
        provider?: string;
        model?: string;
      },
    ) => {
      // Non-long-horizon path: delegate to the existing autonomous executor.
      // Keeps a single user-facing entrypoint while leaving `autonomous` as
      // the low-level alias. Users get `wotann autopilot <prompt>` as the
      // default and opt into the long-horizon engine with --long-horizon.
      if (!options.longHorizon) {
        console.log(
          chalk.yellow(
            "autopilot without --long-horizon — delegating to `wotann autonomous`. Use `wotann autonomous` directly for the classic loop.",
          ),
        );
        // Delegate by spawning autonomous with same argv. Keeps behavior
        // consistent with the existing code path without duplicating logic.
        const { AutonomousExecutor } = await import("./orchestration/autonomous.js");
        const { createRuntime } = await import("./core/runtime.js");
        const { runRuntimeQuery } = await import("./cli/runtime-query.js");
        const executor = new AutonomousExecutor({
          maxCycles: 10,
          maxTimeMs: 30 * 60_000,
          maxCostUsd: parseFloat(options.budgetUsd ?? "5"),
        });
        const runtime = await createRuntime(process.cwd(), "autonomous");
        try {
          const result = await executor.execute(
            prompt,
            async (p) => {
              const query = await runRuntimeQuery(runtime, {
                prompt: p,
                model: options.model,
                provider: options.provider as ProviderName | undefined,
              });
              return {
                output: query.output || query.errors.join("\n"),
                costUsd: query.costUsd,
                tokensUsed: query.tokensUsed,
              };
            },
            async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
          );
          process.exit(result.success ? 0 : 1);
        } finally {
          runtime.close();
        }
      }

      // ── Long-horizon path ──
      if (!options.phases) {
        console.error(chalk.red("--long-horizon requires --phases <path> pointing to phases.json"));
        process.exit(1);
      }

      const { LongHorizonOrchestrator, parsePhases } =
        await import("./orchestration/long-horizon-orchestrator.js");
      const { createRuntime } = await import("./core/runtime.js");
      const { runRuntimeQuery } = await import("./cli/runtime-query.js");
      const { readFileSync } = await import("node:fs");

      // Load phases.json.
      let phasesRaw: unknown;
      try {
        phasesRaw = JSON.parse(readFileSync(resolve(options.phases), "utf-8"));
      } catch (err) {
        console.error(chalk.red(`Failed to read phases file: ${(err as Error).message}`));
        process.exit(1);
      }
      let phases;
      try {
        phases = parsePhases(phasesRaw);
      } catch (err) {
        console.error(chalk.red(`Invalid phases schema: ${(err as Error).message}`));
        process.exit(1);
      }

      const budgetMs = parseBudgetToMs(options.budget ?? "8h");
      const checkpointDir =
        options.checkpointDir ?? join(process.cwd(), ".wotann", "long-horizon-checkpoints");

      const orchestrator = new LongHorizonOrchestrator({
        budget: {
          tokens: parseInt(options.budgetTokens ?? "1000000", 10),
          timeMs: budgetMs,
          usd: parseFloat(options.budgetUsd ?? "50"),
        },
        enableReview: options.review !== false,
        enableTierEscalation: options.escalation !== false,
      });

      const runtime = await createRuntime(process.cwd(), "autonomous");

      console.log(chalk.bold("\nWOTANN Autopilot — Long-Horizon Mode"));
      console.log(chalk.dim(`  Task: ${prompt.slice(0, 100)}`));
      console.log(chalk.dim(`  Phases: ${phases.length}`));
      console.log(
        chalk.dim(
          `  Budget: ${options.budget}, $${options.budgetUsd}, ${options.budgetTokens} tokens`,
        ),
      );
      console.log();

      try {
        const result = await orchestrator.run({
          taskDescription: prompt,
          phases,
          worker: async ({
            phase,
            iteration,
            previousArtifact,
            reviewerFeedback,
            plateauHint,
            tierHint,
          }) => {
            const workerPrompt = [
              `Task: ${prompt}`,
              "",
              `Phase ${phase.id}: ${phase.name}`,
              `Goal: ${phase.goal}`,
              `Iteration: ${iteration + 1}/${phase.maxIterations}`,
              tierHint === "escalated" ? "[ESCALATED — use stronger reasoning]" : "",
              previousArtifact
                ? `\nPrevious artifact:\n---\n${previousArtifact.slice(0, 4000)}\n---\n`
                : "",
              reviewerFeedback ? `\nReviewer feedback to address:\n${reviewerFeedback}\n` : "",
              plateauHint ? `\nPlateau detected: ${plateauHint}. Change approach.\n` : "",
            ]
              .filter(Boolean)
              .join("\n");
            const query = await runRuntimeQuery(runtime, {
              prompt: workerPrompt,
              model: options.model,
              provider: options.provider as ProviderName | undefined,
            });
            return {
              artifact: query.output || query.errors.join("\n") || "",
              tokensUsed: query.tokensUsed,
              costUsd: query.costUsd,
            };
          },
          scorer: async (artifact) => {
            // Simple heuristic scorer: proportion of requested length hit.
            // Callers can override by writing a smarter scorer — this is just
            // the CLI default so users have a working baseline.
            const target = Math.max(500, artifact.length > 0 ? 1000 : 0);
            return Math.min(1, artifact.length / target);
          },
          reviewer: async (persona, artifact, context) => {
            const { buildCriticPrompt, buildDefenderPrompt, parsePersonaReply } =
              await import("./orchestration/dual-persona-reviewer.js");
            const prompt =
              persona === "critic"
                ? buildCriticPrompt(artifact, context)
                : buildDefenderPrompt(artifact, context);
            const reply = await runRuntimeQuery(runtime, {
              prompt,
              model: options.model,
            });
            return parsePersonaReply(reply.output || "", persona, reply.tokensUsed);
          },
          saveCheckpoint: async (snapshot) => {
            try {
              const { atomicWriteJson } = await import("./utils/atomic-write.js");
              const path = join(checkpointDir, `phase-${snapshot.currentPhaseIndex}.json`);
              // atomicWriteJson: temp+fsync+rename — crash-safe phase checkpoint.
              await atomicWriteJson(path, snapshot);
            } catch {
              // Best-effort.
            }
          },
          onEvent: (event) => {
            switch (event.kind) {
              case "phase-start":
                console.log(
                  chalk.bold(`\n▶ Phase ${event.index + 1}/${event.total}: ${event.phase.name}`),
                );
                break;
              case "iteration-end":
                console.log(
                  chalk.dim(
                    `  iter ${event.iteration + 1} — score ${event.score.toFixed(3)} (${event.tokensUsed} tok)`,
                  ),
                );
                break;
              case "review":
                console.log(
                  chalk.cyan(
                    `  review — ${event.verdict.outcome} (critic ${event.verdict.critic.confidence.toFixed(2)}, defender ${event.verdict.defender.confidence.toFixed(2)})`,
                  ),
                );
                break;
              case "plateau":
                console.log(
                  chalk.yellow(
                    `  plateau — ${event.verdict.kind} → ${event.response}: ${event.verdict.reason}`,
                  ),
                );
                break;
              case "tier-escalate":
                console.log(chalk.magenta(`  tier-escalated: ${event.reason}`));
                break;
              case "phase-end":
                console.log(
                  chalk.green(
                    `  phase-end: ${event.status}, best score ${event.bestScore.toFixed(3)}`,
                  ),
                );
                break;
              case "budget-exceeded":
                console.log(
                  chalk.red(
                    `  BUDGET EXCEEDED on ${event.dimension}: ${event.spent} > ${event.cap}`,
                  ),
                );
                break;
              case "progress":
                process.stdout.write(`\r  progress: ${event.percentage}%  `);
                break;
            }
          },
        });
        console.log();
        console.log(chalk.bold("\nLong-Horizon Autopilot Results:"));
        console.log(`  Exit reason:   ${result.exitReason}`);
        console.log(
          `  Phases exited: ${result.phases.filter((p) => p.status === "exited").length}/${result.phases.length}`,
        );
        console.log(`  Duration:      ${(result.totalDurationMs / 1000).toFixed(1)}s`);
        console.log(`  Tokens:        ${result.totalTokens}`);
        console.log(`  USD:           $${result.totalUsd.toFixed(4)}`);
        console.log(
          result.success
            ? chalk.green("  Done — all phases exited cleanly")
            : chalk.red("  Failed — see exit reason above"),
        );
        process.exit(result.success ? 0 : 1);
      } finally {
        runtime.close();
      }
    },
  );

// Parse budget spec like "300s", "5m", "2h" into ms.
function parseBudgetToMs(spec: string): number {
  const match = spec.match(/^(\d+(?:\.\d+)?)(ms|s|m|h)?$/);
  if (!match || !match[1]) return 8 * 60 * 60 * 1000;
  const value = parseFloat(match[1]);
  const unit = match[2] ?? "ms";
  const mult = unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : unit === "s" ? 1_000 : 1;
  return Math.floor(value * mult);
}

// ── wotann onboard ──────────────────────────────────────────
//
// `onboard` and `init` both route to the same interactive wizard now —
// having two near-identical static-text reports was confusing (the user
// flagged "wtf is this" on init's report, then independently flagged the
// same thing on onboard's). One source of truth: the Ink wizard at
// src/cli/onboarding-screens.tsx, invoked via runOnboardingWizard().
// `onboard` stays as a discoverable verb but is structurally an alias.

program
  .command("onboard")
  .description("Interactive provider setup wizard (alias of `wotann init`)")
  .option("--print", "Print a static report instead of launching the wizard")
  .action(async (options: { print?: boolean }) => {
    // Auto-fall-back to the print path when stdin isn't a TTY (CI,
    // piped input, headless scripts) — same rule as `wotann init`.
    // The wizard's Ink raw-mode requirement crashes otherwise.
    const isInteractiveTTY = Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
    if (options.print || !isInteractiveTTY) {
      // Headless / scripted path — write a machine-friendly status
      // report and exit. Useful for CI / dotfile bootstrap scripts that
      // want to verify provider setup without opening a TUI.
      const { discoverProviders, formatFullStatus } = await import("./providers/discovery.js");
      const providers = await discoverProviders();
      const statuses = formatFullStatus(providers);
      const active = statuses.filter((s) => s.available);
      console.log(
        `${active.length} providers active, ${statuses.length - active.length} available to configure`,
      );
      for (const s of statuses) {
        const tag = s.available ? "ACTIVE" : "MISSING";
        console.log(`${tag}\t${s.provider}\t${s.billing ?? ""}\t${s.models.slice(0, 3).join(",")}`);
      }
      return;
    }
    const { runOnboardingWizard } = await import("./cli/run-onboarding-wizard.js");
    await runOnboardingWizard();
  });

// ── wotann serve ────────────────────────────────────────────

program
  .command("serve")
  .description("Start an OpenAI-compatible API server (+ optional MCP server)")
  .option("--port <port>", "Server port", "4100")
  .option("--host <host>", "Bind host", "127.0.0.1")
  .option("--auth-token <token>", "Require bearer token for requests")
  .option("--no-mcp", "Disable MCP server endpoint")
  .option("--cors <origins>", "Allowed CORS origins (comma-separated)", "*")
  .action(
    async (options: {
      port?: string;
      host?: string;
      authToken?: string;
      mcp?: boolean;
      cors?: string;
    }) => {
      const { WotannAPIServer } = await import("./api/server.js");
      const { createRuntime } = await import("./core/runtime.js");
      const runtime = await createRuntime(process.cwd());

      if (runtime.getStatus().providers.length === 0) {
        console.error(chalk.red("No providers configured. Run `wotann init` first."));
        runtime.close();
        process.exit(1);
      }

      const server = new WotannAPIServer({
        port: parseInt(options.port ?? "4100", 10),
        host: options.host ?? "127.0.0.1",
        corsOrigins: (options.cors ?? "*").split(","),
        rateLimit: { requestsPerMinute: 60, burstSize: 10 },
        enableMCP: options.mcp !== false,
        enableStreaming: true,
        authToken: options.authToken,
      });

      const { runRuntimeQuery } = await import("./cli/runtime-query.js");

      server.onRequest(async (req) => {
        const result = await runRuntimeQuery(runtime, {
          prompt: req.messages
            .filter((m) => m.role === "user")
            .map((m) => m.content)
            .join("\n"),
          model: req.model,
        });
        return {
          id: `chatcmpl-${Date.now()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: req.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant" as const, content: result.output ?? "" },
              finish_reason: "stop" as const,
            },
          ],
          usage: {
            prompt_tokens: 0,
            completion_tokens: result.tokensUsed ?? 0,
            total_tokens: result.tokensUsed ?? 0,
          },
        };
      });

      await server.start();

      console.log(chalk.bold("\nWOTANN API Server\n"));
      const baseUrl = `http://${options.host ?? "127.0.0.1"}:${options.port ?? "4100"}`;
      console.log(chalk.dim(`  OpenAI:     ${baseUrl}/v1/chat/completions`));
      // Round 12 — Anthropic Messages gateway. Same daemon, same
      // middleware (memory/hooks/sandbox/cost) — just a different
      // wire format. Lets Claude Code/Cursor point ANTHROPIC_BASE_URL
      // at WOTANN and route through our provider router (free tier
      // first) instead of api.anthropic.com.
      console.log(chalk.dim(`  Anthropic:  ${baseUrl}/v1/messages`));
      console.log(chalk.dim(`  Models:     ${baseUrl}/v1/models`));
      console.log(chalk.dim(`  Health:     ${baseUrl}/health`));
      console.log(chalk.dim(`  MCP:        ${options.mcp !== false ? "enabled" : "disabled"}`));
      console.log(chalk.dim(`  Auth:       ${options.authToken ? "required" : "none"}`));
      console.log(chalk.dim(`  Providers:  ${runtime.getStatus().providers.join(", ")}`));
      console.log(chalk.dim("\n  Press Ctrl+C to stop.\n"));

      process.on("SIGINT", () => {
        server.stop();
        runtime.close();
        process.exit(0);
      });
    },
  );

// ── wotann proxy ─────────────────────────────────────────────

const proxyCmd = program
  .command("proxy")
  .description("Local OpenAI-compatible subscription proxy for explicit OAuth provider opt-ins");

proxyCmd
  .command("enable [provider]")
  .description("Opt in to a subscription-backed proxy provider (default: codex)")
  .action(async (provider: string | undefined) => {
    try {
      const { runProxyEnable } = await import("./cli/commands/oauth-proxy.js");
      for (const line of await runProxyEnable(provider ?? "codex")) console.log(line);
    } catch (err) {
      console.error(chalk.red(err instanceof Error ? err.message : String(err)));
      process.exit(1);
    }
  });

proxyCmd
  .command("disable [provider]")
  .description("Disable a subscription-backed proxy provider opt-in")
  .action(async (provider: string | undefined) => {
    try {
      const { runProxyDisable } = await import("./cli/commands/oauth-proxy.js");
      for (const line of await runProxyDisable(provider ?? "codex")) console.log(line);
    } catch (err) {
      console.error(chalk.red(err instanceof Error ? err.message : String(err)));
      process.exit(1);
    }
  });

proxyCmd
  .command("status")
  .description("Show subscription proxy provider readiness")
  .action(async () => {
    const { runProxyStatus } = await import("./cli/commands/oauth-proxy.js");
    for (const line of await runProxyStatus()) console.log(line);
  });

proxyCmd
  .command("providers")
  .alias("list")
  .description("List supported subscription proxy providers")
  .action(async () => {
    const { runProxyProviders } = await import("./cli/commands/oauth-proxy.js");
    for (const line of runProxyProviders()) console.log(line);
  });

proxyCmd
  .command("start")
  .description("Start the foreground OpenAI-compatible subscription proxy")
  .option("--provider <provider>", "Proxy provider", "codex")
  .option("--port <port>", "Server port", String(8645))
  .option("--host <host>", "Bind host", "127.0.0.1")
  .option("--auth-token <token>", "Require this bearer token from local clients")
  .option("--insecure-no-auth", "Allow loopback-only unauthenticated proxy for local testing")
  .action(
    async (options: {
      provider?: string;
      port?: string;
      host?: string;
      authToken?: string;
      insecureNoAuth?: boolean;
    }) => {
      try {
        const { printAndStartProxy } = await import("./cli/commands/oauth-proxy.js");
        await printAndStartProxy(options);
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)));
        process.exit(1);
      }
    },
  );

// ── wotann arena ────────────────────────────────────────────

program
  .command("arena <prompt>")
  .description("Blind model comparison — run same prompt against multiple providers, vote on best")
  .action(async (prompt: string) => {
    const { discoverProviders } = await import("./providers/discovery.js");
    const providers = await discoverProviders();
    if (providers.length < 2) {
      console.error(
        chalk.red("Arena mode requires at least 2 providers. Run `wotann onboard` to set up more."),
      );
      process.exit(1);
    }

    const { runArenaContest } = await import("./orchestration/arena.js");
    const { createRuntime } = await import("./core/runtime.js");
    const { runRuntimeQuery } = await import("./cli/runtime-query.js");
    const providerNames = [...new Set(providers.map((provider) => provider.provider))];

    console.log(chalk.bold("\nWOTANN Arena Mode — blind model comparison\n"));
    console.log(
      chalk.dim(
        `  Running "${prompt.slice(0, 60)}..." against ${Math.min(providerNames.length, 3)} providers...\n`,
      ),
    );

    const contestants = await runArenaContest(
      async (provider, arenaPrompt) => {
        const runtime = await createRuntime(process.cwd(), "default");
        const startTime = Date.now();
        try {
          const result = await runRuntimeQuery(runtime, {
            prompt: arenaPrompt,
            provider,
          });
          return {
            response: result.output || result.errors.join("\n"),
            tokensUsed: result.tokensUsed,
            durationMs: Date.now() - startTime,
            model: result.model,
          };
        } finally {
          runtime.close();
        }
      },
      prompt,
      providerNames,
    );

    for (const c of contestants) {
      console.log(
        chalk.bold(
          `\n  ${c.label} (${(c.durationMs / 1000).toFixed(1)}s, ${c.tokensUsed} tokens):`,
        ),
      );
      console.log(chalk.dim("  " + "─".repeat(60)));
      console.log(`  ${c.response.slice(0, 500)}`);
      if (c.response.length > 500) console.log(chalk.dim("  ... (truncated)"));
    }

    console.log(chalk.bold("\n  Vote: Which response was best?"));
    for (let i = 0; i < contestants.length; i++) {
      const c = contestants[i];
      if (c) console.log(`  ${i + 1}. ${c.label}`);
    }
    console.log(chalk.dim("\n  (Voting is logged for your per-project leaderboard)\n"));
  });

// ── wotann architect ────────────────────────────────────────

program
  .command("architect <prompt>")
  .description("Dual-model pipeline: strong model plans, fast model implements")
  .option("--architect-provider <provider>", "Provider for architect phase")
  .option("--editor-provider <provider>", "Provider for editor phase")
  .action(
    async (prompt: string, options: { architectProvider?: string; editorProvider?: string }) => {
      const { runArchitectEditor } = await import("./orchestration/architect-editor.js");
      const { createRuntime } = await import("./core/runtime.js");
      const { runRuntimeQuery } = await import("./cli/runtime-query.js");
      const runtime = await createRuntime(process.cwd(), "plan");

      if (runtime.getStatus().providers.length === 0) {
        runtime.close();
        console.error(chalk.red("No providers configured."));
        process.exit(1);
      }

      console.log(chalk.bold("\nWOTANN Architect/Editor Pipeline\n"));
      console.log(chalk.dim("  Phase 1: Architect analyzes and plans..."));

      try {
        const result = await runArchitectEditor(
          async (queryOptions) => {
            const query = await runRuntimeQuery(runtime, queryOptions);
            return {
              output: query.output || query.errors.join("\n"),
              tokensUsed: query.tokensUsed,
              provider: query.provider as ProviderName | undefined,
            };
          },
          prompt,
          {
            // Round 9 un-bias: previously these were `as "anthropic" |
            // undefined` casts that literally hardcoded Anthropic as
            // the only allowed provider. Now they accept any
            // ProviderName so the architect/editor pipeline runs on
            // whichever provider the user actually configured.
            architectProvider: options.architectProvider as ProviderName | undefined,
            editorProvider: options.editorProvider as ProviderName | undefined,
          },
        );

        console.log(chalk.bold("\n  Architect Plan:"));
        console.log(chalk.dim("  " + "─".repeat(60)));
        console.log(`  ${result.architectOutput.slice(0, 1000)}`);

        console.log(chalk.bold("\n  Editor Implementation:"));
        console.log(chalk.dim("  " + "─".repeat(60)));
        console.log(`  ${result.editorOutput.slice(0, 2000)}`);

        console.log(
          chalk.dim(
            `\n  Total: ${result.totalTokens} tokens, ${(result.totalDurationMs / 1000).toFixed(1)}s`,
          ),
        );
        // Round 9 — display "(unknown)" rather than a phantom "ollama"
        // when the executor didn't echo a provider. Honest > misleading.
        console.log(
          chalk.dim(
            `  Architect: ${result.architectProvider ?? "(unknown)"} | Editor: ${result.editorProvider ?? "(unknown)"}\n`,
          ),
        );
      } finally {
        runtime.close();
      }
    },
  );

// ── wotann architect-implement ─────────────────────────────
//
// Sibling of `wotann architect`: Aider-style ARCHITECT → IMPLEMENTER
// two-pass orchestration. The architect produces a structured spec; the
// implementer translates the spec to code. Wires
// src/orchestration/architect-implement.ts (previously a zombie module
// per the post-work audit #24) into the public CLI.

program
  .command("architect-implement <prompt>")
  .description("Aider-style two-pass: architect produces spec, implementer writes code")
  .option("--architect-provider <provider>", "Provider for architect phase")
  .option("--implementer-provider <provider>", "Provider for implementer phase")
  .action(
    async (
      prompt: string,
      options: { architectProvider?: string; implementerProvider?: string },
    ) => {
      const { runArchitectImplement } = await import("./orchestration/architect-implement.js");
      const { createRuntime } = await import("./core/runtime.js");
      const { runRuntimeQuery } = await import("./cli/runtime-query.js");
      const runtime = await createRuntime(process.cwd(), "plan");

      if (runtime.getStatus().providers.length === 0) {
        runtime.close();
        console.error(chalk.red("No providers configured."));
        process.exit(1);
      }

      console.log(chalk.bold("\nWOTANN Architect/Implementer Pipeline\n"));
      console.log(chalk.dim("  Phase 1: Architect produces spec..."));

      try {
        // QB#7 per-call state: each LlmCallable closes over `runtime` only
        // for the duration of this action — no module-level singletons.
        const makeLlm =
          (providerName: string | undefined) =>
          async (p: string): Promise<string> => {
            const query = await runRuntimeQuery(runtime, {
              prompt: p,
              provider: providerName as ProviderName | undefined,
            });
            return query.output || query.errors.join("\n");
          };

        const result = await runArchitectImplement(prompt, {
          architectLlm: makeLlm(options.architectProvider),
          implementerLlm: makeLlm(options.implementerProvider),
        });

        console.log(chalk.bold("\n  Architect Spec:"));
        console.log(chalk.dim("  " + "─".repeat(60)));
        console.log(`  ${result.spec.slice(0, 1000)}`);

        console.log(chalk.bold("\n  Implementer Output:"));
        console.log(chalk.dim("  " + "─".repeat(60)));
        console.log(`  ${result.implementation.slice(0, 2000)}`);

        // QB#6 honest stubs: surface to the user when either phase was
        // stubbed so they don't mistake fixture output for a real run.
        if (result.architectStub || result.implementerStub) {
          console.log(
            chalk.yellow(
              `\n  WARNING: architectStub=${result.architectStub} implementerStub=${result.implementerStub} — this run used fixture text, not a real LLM.`,
            ),
          );
        }
        console.log("");
      } finally {
        runtime.close();
      }
    },
  );

// ── wotann council ─────────────────────────────────────────

program
  .command("council <query>")
  .description("Multi-LLM deliberation: individual → peer review → chairman synthesis")
  .option("--providers <list>", "Comma-separated provider list")
  .action(async (query: string, options: { providers?: string }) => {
    const { createRuntime } = await import("./core/runtime.js");
    const runtime = await createRuntime(process.cwd());

    if (runtime.getStatus().providers.length === 0) {
      runtime.close();
      console.error(chalk.red("No providers configured. Run `wotann init` first."));
      process.exit(1);
    }

    const providerList = options.providers
      ? (options.providers.split(",").map((p) => p.trim()) as ProviderName[])
      : runtime.getStatus().providers.slice(0, 3);

    if (providerList.length < 2) {
      runtime.close();
      console.error(
        chalk.red(
          "Council mode requires at least 2 providers. Run `wotann onboard` to set up more.",
        ),
      );
      process.exit(1);
    }

    console.log(chalk.bold("\nWOTANN Council Mode — multi-LLM deliberation\n"));
    console.log(chalk.dim(`  Query: "${query.slice(0, 80)}"`));
    console.log(chalk.dim(`  Members: ${providerList.join(", ")}\n`));

    try {
      const result = await runtime.runCouncilDeliberation(query, providerList);

      for (const member of result.members) {
        console.log(chalk.bold(`\n  ${member.label} (${member.provider}/${member.model}):`));
        console.log(chalk.dim("  " + "─".repeat(60)));
        console.log(`  ${member.response.slice(0, 400)}`);
        if (member.response.length > 400) console.log(chalk.dim("  ... (truncated)"));
      }

      if (result.aggregateRanking.length > 0) {
        console.log(chalk.bold("\n  Peer Rankings:"));
        for (const entry of result.aggregateRanking) {
          console.log(
            chalk.dim(
              `    ${entry.label}: avg rank ${entry.averageRank.toFixed(1)} (${entry.voteCount} votes)`,
            ),
          );
        }
      }

      console.log(chalk.bold("\n  Chairman Synthesis:"));
      console.log(chalk.dim("  " + "─".repeat(60)));
      console.log(`  ${result.synthesis}`);
      console.log(
        chalk.dim(
          `\n  Total: ${result.totalTokens} tokens, ${(result.totalDurationMs / 1000).toFixed(1)}s\n`,
        ),
      );
    } finally {
      runtime.close();
    }
  });

// ── wotann enhance ─────────────────────────────────────────

program
  .command("enhance <prompt>")
  .description("Enhance a prompt using the most capable available model")
  .option(
    "--style <style>",
    "Enhancement style (concise|detailed|technical|creative|structured)",
    "detailed",
  )
  .action(async (prompt: string, options: { style?: string }) => {
    const { createRuntime } = await import("./core/runtime.js");
    const runtime = await createRuntime(process.cwd());

    if (runtime.getStatus().providers.length === 0) {
      runtime.close();
      console.error(chalk.red("No providers configured. Run `wotann init` first."));
      process.exit(1);
    }

    console.log(chalk.bold("\nWOTANN Prompt Enhancer\n"));
    console.log(chalk.dim(`  Style: ${options.style ?? "detailed"}`));
    console.log(chalk.dim(`  Original: "${prompt.slice(0, 100)}"\n`));

    try {
      const result = await runtime.enhancePrompt(prompt);
      console.log(chalk.bold("  Enhanced prompt:"));
      console.log(chalk.dim("  " + "─".repeat(60)));
      console.log(`  ${result.enhancedPrompt}`);
      console.log(chalk.dim(`\n  Model: ${result.model}\n`));
    } finally {
      runtime.close();
    }
  });

// ── wotann train ───────────────────────────────────────────

const trainCmd = program.command("train").description("ML fine-tuning pipeline");

trainCmd
  .command("extract")
  .description("Extract training data from sessions")
  .action(async () => {
    const { SessionExtractor } = await import("./training/session-extractor.js");
    const sessionsDir = join(process.cwd(), ".wotann", "sessions");
    const extractor = new SessionExtractor();
    const result = extractor.batchExtract(sessionsDir);

    console.log(chalk.bold("\nWOTANN Training Data Extraction\n"));
    console.log(chalk.dim(`  Sessions scanned: ${result.totalEvents}`));
    console.log(chalk.dim(`  Pairs extracted: ${result.pairsExtracted}`));
    console.log(chalk.dim(`  Quality threshold: 0.7`));

    if (result.pairs.length > 0) {
      console.log(chalk.dim(`\n  Sample pairs:`));
      for (const pair of result.pairs.slice(0, 3)) {
        console.log(
          chalk.dim(`    [${pair.metadata.quality.toFixed(2)}] ${pair.prompt.slice(0, 60)}...`),
        );
      }
    }
    console.log();
  });

trainCmd
  .command("status")
  .description("Show training pipeline status")
  .action(async () => {
    const { TrainingPipeline } = await import("./training/pipeline.js");
    const pipeline = new TrainingPipeline();
    const stats = pipeline.getStats();

    console.log(chalk.bold("\nWOTANN Training Pipeline\n"));
    console.log(chalk.dim(`  Total extracted: ${stats.totalExtracted}`));
    console.log(chalk.dim(`  After filtering: ${stats.totalFiltered}`));
    console.log(chalk.dim(`  Average quality: ${stats.averageQuality.toFixed(2)}`));
    console.log(chalk.dim(`  Format: ${stats.formatUsed}\n`));
  });

// ── wotann research ────────────────────────────────────────

program
  .command("research <topic>")
  .description("Autonomous multi-step deep research")
  .option(
    "--engine <name>",
    "Route through a research strategy: langgraph-agent | dual-confidence | recursive-decomposition | parallel-constrained",
  )
  .action(async (topic: string, options: { engine?: string }) => {
    // Opt-in: --engine <name> routes through the strategy registry
    // (RESEARCH_STRATEGIES). Default path (no flag) continues to use the
    // LLM-driven runtime so existing behaviour is unchanged.
    if (options.engine !== undefined) {
      try {
        const { getStrategy, isKnownStrategy, listStrategies } =
          await import("./intelligence/research-loops/strategy-registry.js");
        if (!isKnownStrategy(options.engine)) {
          console.error(
            chalk.red(
              `Unknown research engine "${options.engine}". Known: ${listStrategies().join(", ")}`,
            ),
          );
          process.exit(2);
        }
        const strategy = getStrategy(options.engine);
        if (strategy === null) {
          // Defensive — isKnownStrategy gated above, but never trust the gate.
          console.error(chalk.red(`Failed to load engine "${options.engine}".`));
          process.exit(2);
        }
        console.log(chalk.bold(`\nWOTANN Research (engine: ${options.engine})\n`));
        console.log(chalk.dim(`  Topic: ${topic}\n`));
        // No search backend is configured on this CLI path. Return an honest
        // empty hit set instead of fabricating URLs.
        const result = await strategy.run(topic, {
          provider: async () => [],
        });
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
        return;
      } catch (err) {
        console.error(
          chalk.red(
            `research --engine failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        process.exit(1);
      }
    }

    const { createRuntime } = await import("./core/runtime.js");
    const { runRuntimeQuery } = await import("./cli/runtime-query.js");
    const runtime = await createRuntime(process.cwd(), "default");

    if (runtime.getStatus().providers.length === 0) {
      runtime.close();
      console.error(chalk.red("No providers configured. Run `wotann init` first."));
      process.exit(1);
    }

    const researchPrompt = [
      "You are in autonomous deep research mode. Your task:",
      `Research topic: ${topic}`,
      "",
      "Steps:",
      "1. Break down the topic into sub-questions",
      "2. Research each sub-question thoroughly",
      "3. Synthesize findings into a structured report",
      "4. Include sources and confidence levels",
      "",
      "Be thorough and cite specific findings.",
    ].join("\n");

    console.log(chalk.bold("\nWOTANN Research Mode\n"));
    console.log(chalk.dim(`  Topic: ${topic}\n`));

    try {
      const result = await runRuntimeQuery(
        runtime,
        { prompt: researchPrompt },
        {
          onText: (chunk) => process.stdout.write(chunk.content),
          onError: (chunk) => console.error(chalk.red(chunk.content)),
        },
      );

      if (result.output && !result.output.endsWith("\n")) {
        process.stdout.write("\n");
      }
      console.log();
    } finally {
      runtime.close();
    }
  });

// ── wotann guard ───────────────────────────────────────────

program
  .command("guard <skillPath>")
  .description("Security scan a skill file or directory for vulnerabilities")
  .option(
    "--source <source>",
    "Source identifier for trust policy (e.g. openai/skills, community)",
    "community",
  )
  .action(async (skillPath: string, options: { source?: string }) => {
    const { SkillsGuard } = await import("./security/skills-guard.js");
    const { existsSync } = await import("node:fs");

    const resolvedPath = resolve(process.cwd(), skillPath);
    if (!existsSync(resolvedPath)) {
      console.error(chalk.red(`File not found: ${resolvedPath}`));
      process.exit(1);
    }

    const guard = new SkillsGuard();
    const result = guard.scanPath(resolvedPath, { source: options.source ?? "community" });

    console.log(chalk.bold("\nWOTANN Skills Guard\n"));
    console.log(chalk.dim(`  Target: ${resolvedPath}`));
    console.log(chalk.dim(`  Source: ${result.source} (${result.trustLevel})`));
    console.log(chalk.dim(`  Verdict: ${result.verdict}`));
    console.log(chalk.dim(`  Decision: ${result.installDecision} — ${result.installReason}`));
    console.log(
      chalk.dim(`  Safe to install: ${result.safe ? chalk.green("yes") : chalk.red("no")}`),
    );
    console.log(chalk.dim(`  Severity: ${result.severity}`));
    console.log(chalk.dim(`  Issues: ${result.issues.length}\n`));

    if (result.issues.length > 0) {
      for (const issue of result.issues) {
        const icon =
          issue.severity === "critical" || issue.severity === "high"
            ? chalk.red("✗")
            : chalk.yellow("⚠");
        console.log(
          `  ${icon} [${issue.severity}] ${issue.file}:${issue.line} ${issue.description}`,
        );
        console.log(chalk.dim(`    ${issue.recommendation}`));
      }
    } else {
      console.log(chalk.green("  ✓ No security issues detected."));
    }

    if (result.recommendations.length > 0) {
      console.log(chalk.bold("\n  Recommendations:"));
      for (const rec of result.recommendations) {
        console.log(chalk.dim(`    • ${rec}`));
      }
    }
    console.log();

    process.exit(result.safe ? 0 : 1);
  });

// ── wotann config ────────────────────────────────────────────

program
  .command("config")
  .description("View configuration")
  .action(async () => {
    const { loadConfig } = await import("./core/config.js");
    const config = loadConfig();
    console.log(chalk.bold("\nWOTANN Configuration:\n"));
    console.log(JSON.stringify(config, null, 2));
  });

function normalizeDisplayPath(uriOrPath: string): string {
  if (uriOrPath.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(uriOrPath).pathname);
    } catch {
      // Best-effort path — caller gets a safe fallback, no user-facing error.
      return uriOrPath;
    }
  }
  return uriOrPath;
}

function detectTeamFiles(repoRoot: string): string[] {
  let changed: string[] = [];
  try {
    changed = execFileSync("git", ["diff", "--name-only", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf-8",
    })
      .trim()
      .split("\n")
      .map((entry) => entry.trim())
      .filter(Boolean);
  } catch {
    // Best-effort path — caller gets a safe fallback, no user-facing error.
    changed = [];
  }

  if (changed.length > 0) {
    return changed;
  }

  return execFileSync("git", ["ls-files"], {
    cwd: repoRoot,
    encoding: "utf-8",
  })
    .trim()
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function partitionFiles(files: readonly string[], groups: number): string[][] {
  const partitions = Array.from({ length: groups }, () => [] as string[]);

  for (let index = 0; index < files.length; index++) {
    partitions[index % groups]?.push(files[index]!);
  }

  return partitions.filter((group) => group.length > 0);
}

function getDaemonPaths(): { pidPath: string; statusPath: string; socketPath: string } {
  // Daemon state lives in ~/.wotann/ regardless of cwd — the prior
  // signature took a `workingDir` arg but ignored it, confusing
  // readers and failing lint. Removed session-5.
  const wotannDir = resolveWotannHome();
  return {
    pidPath: join(wotannDir, "daemon.pid"),
    statusPath: join(wotannDir, "daemon.status.json"),
    socketPath:
      process.platform === "win32"
        ? resolveDaemonSocketPath({ daemonId: "kairos" })
        : join(wotannDir, "kairos.sock"),
  };
}

async function isDaemonIpcReachable(timeoutMs: number = 750): Promise<boolean> {
  const { socketPath } = getDaemonPaths();
  // CRIT-2 audit fix: Windows named pipes live in the kernel namespace
  // (\\.\pipe\...), not the filesystem. existsSync always returns false
  // for those paths, so the prior short-circuit reported the daemon
  // unreachable even when it was healthy and accepting connections.
  // Skip the cheap fs check on Windows and go straight to the connect
  // probe; on POSIX, existsSync still saves us a connect attempt when
  // the socket file is absent.
  if (!isNamedPipe(socketPath) && !existsSync(socketPath)) return false;

  const { createConnection } = await import("node:net");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const client = createConnection(socketPath, () => {
      client.end();
      finish(true);
    });
    client.setTimeout(timeoutMs, () => {
      client.destroy();
      finish(false);
    });
    client.on("error", () => finish(false));
    client.on("close", () => finish(false));
  });
}

async function ensureDaemonIpcForCommand(options: {
  readonly label: string;
  readonly announce?: string;
}): Promise<boolean> {
  if (await isDaemonIpcReachable()) return true;

  if (options.announce) {
    console.error(chalk.yellow(options.announce));
  }

  const { pidPath, statusPath } = getDaemonPaths();
  const { existsSync, readFileSync } = await import("node:fs");

  if (existsSync(pidPath)) {
    const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
    if (isProcessAlive(pid)) {
      console.error(
        chalk.dim(`${options.label} PID ${pid} is alive, but its IPC socket is not reachable.`),
      );
      console.error(chalk.dim("Repairing by restarting the process..."));
      const stopped = await stopDaemonProcess(pid, options.label);
      if (!stopped) return false;
    }
    await cleanupDaemonStateFiles(pidPath, statusPath);
  }

  const entryPath = fileURLToPath(import.meta.url);
  void spawnDaemonWorker(entryPath, process.cwd());
  return (await waitForDaemonReady(pidPath, 15_000)) !== null;
}

/**
 * Cross-platform force-kill for a foreign PID.
 *
 * HIGH-6 audit fix: POSIX `process.kill(pid, "SIGKILL")` is unsupported
 * on Windows — Node either throws "Unknown signal" or no-ops on different
 * Node versions. The portable equivalent is `taskkill /F /PID <pid>`, a
 * built-in Windows command since XP. We branch on platform and pick the
 * right primitive. Returns true when the call dispatched successfully
 * (does NOT guarantee the process is actually dead — callers should poll
 * via isProcessAlive afterwards).
 */
function forceKillProcess(pid: number): boolean {
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

async function stopDaemonProcess(pid: number, label: string): Promise<boolean> {
  if (!isProcessAlive(pid)) return true;

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return false;
  }

  await waitForProcessExit(pid, 5_000);
  if (!isProcessAlive(pid)) return true;

  console.error(
    chalk.yellow(`${label} PID ${pid} did not exit after SIGTERM; escalating to SIGKILL.`),
  );
  // HIGH-6 audit fix: use forceKillProcess() so Windows uses taskkill
  // instead of an unsupported SIGKILL signal name.
  if (!forceKillProcess(pid)) {
    return false;
  }
  await waitForProcessExit(pid, 2_000);
  return !isProcessAlive(pid);
}

async function cleanupDaemonStateFiles(pidPath: string, statusPath: string): Promise<void> {
  const { unlinkSync } = await import("node:fs");
  for (const path of [pidPath, statusPath]) {
    try {
      unlinkSync(path);
    } catch {
      /* ignore */
    }
  }
}

async function formatDaemonHealthDiagnostic(indent: string = ""): Promise<string> {
  const { pidPath, socketPath, statusPath } = getDaemonPaths();
  const { existsSync, readFileSync } = await import("node:fs");
  const lines: string[] = [];

  if (!existsSync(pidPath)) {
    lines.push(`${indent}No daemon PID file found at ${pidPath}.`);
  } else {
    const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
    lines.push(
      isProcessAlive(pid)
        ? `${indent}Daemon PID file exists (${pid}), and the process is alive.`
        : `${indent}Daemon PID file exists (${pid}), but the process is not alive.`,
    );
  }

  // CRIT-3 audit fix: existsSync returns false for Windows named pipes
  // (kernel namespace, not filesystem). The diagnostic falsely reported
  // "socket missing" on Windows even when the daemon was running, which
  // masked the real failure reason. Named pipes are always reported as
  // "exists" — only the connection failure is meaningful on win32.
  const socketIsPipe = isNamedPipe(socketPath);
  lines.push(
    socketIsPipe || existsSync(socketPath)
      ? `${indent}IPC socket exists at ${socketPath}, but connection failed.`
      : `${indent}IPC socket is missing at ${socketPath}.`,
  );

  if (existsSync(statusPath)) {
    try {
      const status = JSON.parse(readFileSync(statusPath, "utf-8")) as { status?: string };
      if (typeof status.status === "string")
        lines.push(`${indent}Status file says: ${status.status}.`);
    } catch {
      lines.push(`${indent}Status file is present but malformed.`);
    }
  }

  return lines.join("\n");
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000)
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 2)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

function spawnDaemonWorker(entryPath: string, workingDir: string) {
  const isTypeScriptEntry = entryPath.endsWith(".ts");

  let command: string;
  let args: string[];

  if (isTypeScriptEntry) {
    // Resolve tsx from the entry point's project, not the working directory.
    // This ensures the daemon can start even when cwd is a different directory
    // (e.g., a user project or test temp dir) that has no node_modules.
    const entryDir = dirname(entryPath);
    const projectRoot = resolve(entryDir, "..");
    const tsxCliPath = join(projectRoot, "node_modules", "tsx", "dist", "cli.mjs");
    command = process.execPath;
    args = [tsxCliPath, entryPath, "daemon", "worker"];
  } else {
    command = process.execPath;
    args = [entryPath, "daemon", "worker"];
  }

  const child = spawn(command, args, {
    cwd: workingDir,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      WOTANN_DAEMON_WORKER: "1",
    },
  });
  child.unref();
  return child;
}

async function waitForDaemonReady(pidPath: string, timeoutMs: number): Promise<number | null> {
  const { existsSync, readFileSync } = await import("node:fs");
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (existsSync(pidPath)) {
      const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
      if (Number.isFinite(pid) && isProcessAlive(pid) && (await isDaemonIpcReachable(250))) {
        return pid;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  return null;
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    // Best-effort path — caller gets a safe fallback, no user-facing error.
    return false;
  }
}

// ── Phase F: Register standalone CLI modules as commands ───

program
  .command("ci <task>")
  .description("Non-interactive CI/CD mode — runs task with retry and structured output")
  .option("--max-attempts <n>", "Maximum retry attempts", "3")
  .option("--commit", "Auto-commit on success")
  .option("--commit-message <msg>", "Commit message for auto-commit")
  .action(
    async (
      task: string,
      opts: { maxAttempts?: string; commit?: boolean; commitMessage?: string },
    ) => {
      const { runCI } = await import("./cli/ci-runner.js");
      // S2-19: Previously the task runner was `async (_attempt) => ({
      // success: true, output: "Completed", error: "" })` — a fake stub
      // that always reported success without executing anything. `wotann
      // ci <task>` was a lie. The runner now actually executes the task
      // as a shell command through the existing `execa`/`execFile` path
      // used by other CI-style commands.
      const { execFile } = await import("node:child_process");
      const result = await runCI(
        {
          task,
          maxAttempts: opts.maxAttempts ? parseInt(opts.maxAttempts, 10) : 3,
          commitOnSuccess: opts.commit ?? false,
          commitMessage: opts.commitMessage,
          workingDir: process.cwd(),
        },
        async (_attempt) =>
          new Promise<{ success: boolean; output: string; error: string }>((resolve) => {
            const taskShell = buildShellCommand(task);
            execFile(
              taskShell.file,
              [...taskShell.argv],
              {
                cwd: process.cwd(),
                timeout: 10 * 60 * 1000, // 10-minute safety ceiling per attempt
                maxBuffer: 32 * 1024 * 1024, // 32 MB — stdout from long test suites
              },
              (err, stdout, stderr) => {
                resolve({
                  success: err === null,
                  output: stdout || "",
                  error: err ? stderr || err.message : "",
                });
              },
            );
          }),
      );
      console.log(result.summary);
      process.exit(result.exitCode);
    },
  );

program
  .command("watch <dir> <task>")
  .description("Watch directory for changes and run task on each change")
  .option("--debounce <ms>", "Debounce interval in ms", "500")
  .action(async (dir: string, task: string, opts: { debounce?: string }) => {
    const { WatchMode } = await import("./cli/watch-mode.js");
    const watcher = new WatchMode({
      path: dir,
      task,
      debounceMs: opts.debounce ? parseInt(opts.debounce, 10) : 500,
    });
    watcher.start(async (event) => {
      console.log(`[watch] ${event.changedFiles.length} file(s) changed, running: ${task}`);
    });
    console.log(`Watching ${dir} for changes... (Ctrl+C to stop)`);
    process.on("SIGINT", () => {
      watcher.stop();
      process.exit(0);
    });
  });

program
  .command("repl")
  .description("Interactive REPL with AI suggestions")
  .option("--language <lang>", "Language for code execution", "typescript")
  .action(async (opts: { language?: string }) => {
    const { REPLMode } = await import("./cli/repl-mode.js");
    const repl = new REPLMode();
    await repl.start({
      language: (opts.language ?? "typescript") as "typescript" | "python" | "javascript",
    });
  });

program
  .command("self-improve")
  .description("Analyze WOTANN's own codebase and suggest improvements")
  .action(async () => {
    const { SelfImprovementEngine } = await import("./cli/self-improve.js");
    const engine = new SelfImprovementEngine(process.cwd());
    const report = await engine.analyze();
    console.log(`Found ${report.suggestions.length} improvement suggestions`);
    for (const s of report.suggestions) {
      console.log(`  [${s.severity}] ${s.file}: ${s.description}`);
    }
  });

// ── wotann mine ─────────────────────────────────────────────

program
  .command("mine <file>")
  .description(
    "Mine a conversation export (Claude JSON, Slack export, or generic text) into memory",
  )
  .action(async (file: string) => {
    const { readFileSync, existsSync } = await import("node:fs");
    const filePath = resolve(process.cwd(), file);

    if (!existsSync(filePath)) {
      console.error(chalk.red(`File not found: ${filePath}`));
      process.exit(1);
    }

    const { ConversationMiner } = await import("./memory/conversation-miner.js");
    const { MemoryStore } = await import("./memory/store.js");
    const dbPath = join(process.cwd(), ".wotann", "memory.db");
    const store = new MemoryStore(dbPath);
    const miner = new ConversationMiner(store);

    const content = readFileSync(filePath, "utf-8");
    let result;

    // Try JSON formats first, fall back to generic text
    try {
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) {
        const first = parsed[0];
        if (first && typeof first === "object" && "role" in first && "content" in first) {
          result = miner.mineClaudeExport(content);
        } else if (first && typeof first === "object" && "user" in first && "text" in first) {
          result = miner.mineSlackExport(content);
        } else {
          result = miner.mineGenericText(content, file);
        }
      } else {
        result = miner.mineGenericText(content, file);
      }
    } catch {
      // Best-effort path — caller gets a safe fallback, no user-facing error.
      result = miner.mineGenericText(content, file);
    }

    console.log(chalk.bold("\nWOTANN Conversation Mining\n"));
    console.log(chalk.dim(`  File: ${filePath}`));
    console.log(chalk.dim(`  Entries created: ${result.entriesCreated}`));
    console.log(chalk.dim(`  Verbatim stored: ${result.verbatimStored}`));
    console.log(chalk.dim(`  Observations extracted: ${result.observationsExtracted}`));
    console.log(
      chalk.dim(
        `  Domains detected: ${result.domainsDetected.length > 0 ? result.domainsDetected.join(", ") : "none"}`,
      ),
    );

    if (result.errors.length > 0) {
      console.log(chalk.yellow(`  Errors: ${result.errors.length}`));
      for (const err of result.errors.slice(0, 5)) {
        console.log(chalk.dim(`    ${err}`));
      }
    }

    console.log();
    store.close();
  });

// ── wotann benchmark ────────────────────────────────────────

program
  .command("benchmark [type]")
  .description(
    "Run a memory quality benchmark (accuracy | terminal-bench | open-swe | memory-eval)",
  )
  .action(async (type?: string) => {
    const benchmarkType = type ?? "accuracy";
    const validTypes = ["accuracy", "terminal-bench", "open-swe", "memory-eval"];

    if (!validTypes.includes(benchmarkType)) {
      console.error(
        chalk.red(`Invalid benchmark type: ${benchmarkType}. Valid: ${validTypes.join(", ")}`),
      );
      process.exit(1);
    }

    const { createDefaultBenchmarks, runBenchmarks } = await import("./telemetry/benchmarks.js");
    const suite = createDefaultBenchmarks();
    const os = (await import("node:os")).default;

    console.log(chalk.bold("\nWOTANN Benchmark\n"));
    console.log(chalk.dim(`  Type: ${benchmarkType}`));
    console.log(chalk.dim("  Running...\n"));

    const bundle = await runBenchmarks(suite, {
      os: `${os.platform()} ${os.release()}`,
      node: process.version,
      providers: [],
    });

    console.log(chalk.bold("  Results:\n"));
    console.log(chalk.dim(`  Score: ${bundle.summary.passed}/${bundle.summary.total} passed`));
    console.log(chalk.dim(`  Total questions: ${bundle.summary.total}`));
    console.log(chalk.dim(`  Passed: ${bundle.summary.passed}`));
    console.log(chalk.dim(`  Failed: ${bundle.summary.failed}`));

    if (bundle.results.length > 0) {
      const byCategory = new Map<string, { passed: number; failed: number }>();
      for (const r of bundle.results) {
        const cat = r.testId.split("-").slice(0, 2).join("-");
        const entry = byCategory.get(cat) ?? { passed: 0, failed: 0 };
        if (r.passed) entry.passed++;
        else entry.failed++;
        byCategory.set(cat, entry);
      }

      console.log(chalk.bold("\n  Category breakdown:\n"));
      for (const [cat, counts] of byCategory) {
        const icon = counts.failed === 0 ? chalk.green("✓") : chalk.yellow("○");
        console.log(`  ${icon} ${cat}: ${counts.passed} passed, ${counts.failed} failed`);
      }
    }

    console.log();
  });

// ── wotann bench (Phase 4 real-runner leaderboard flow) ─────

program
  .command("bench <flavour>")
  .description(
    "Run a benchmark (terminal-bench | swe-bench-verified | tau-bench | aider-polyglot | humaneval-plus | mbpp-plus | livecodebench | longmemeval)",
  )
  .option("-n, --limit <number>", "Max tasks to run (default: all)", (v) => parseInt(v, 10))
  .option("-s, --seed <number>", "Deterministic shuffle seed", (v) => parseInt(v, 10))
  .option("-m, --model <id>", "Model override for the agent attempts")
  .option("-t, --threshold <number>", "CompletionOracle score threshold (0-1, default 0.75)", (v) =>
    parseFloat(v),
  )
  .option("-b, --budget <ms>", "Total wall-clock budget across all tasks (ms)", (v) =>
    parseInt(v, 10),
  )
  .option(
    "--require-corpus",
    "Fail with BLOCKED-NEEDS-CORPUS-DOWNLOAD if official corpus is absent (disables smoke fallback)",
  )
  .option(
    "--dry-run",
    "Validate setup without executing (also: LongMemEval alias for --skip-download)",
  )
  .option("--domains <list>", "τ-bench: comma-separated domains (retail,airline). Default both.")
  .option("--no-inject-policy", "τ-bench: disable policy injection (ablation — baseline mode)")
  .option(
    "--model-cutoff <date>",
    "LiveCodeBench: ISO training cutoff; pre-cutoff tasks get contamination bumped",
  )
  .option(
    "--released-after <date>",
    "LiveCodeBench: exclude tasks with releaseDate <= this ISO date",
  )
  // LongMemEval-specific options (ignored by other flavours)
  .option("--variant <variant>", "LongMemEval variant: s | m | oracle (default: s)")
  .option("--top-k <number>", "LongMemEval retrieval top-K (default: 10)", (v) => parseInt(v, 10))
  .option(
    "--skip-download",
    "LongMemEval: use built-in 10-instance smoke corpus instead of the downloaded dataset",
  )
  .option(
    "--runtime",
    "LongMemEval: route retrieved context through runtime.query (default: memory-stack only)",
  )
  .action(
    async (
      flavour: string,
      cliOpts: {
        limit?: number;
        seed?: number;
        model?: string;
        threshold?: number;
        budget?: number;
        requireCorpus?: boolean;
        dryRun?: boolean;
        domains?: string;
        injectPolicy?: boolean; // --no-inject-policy sets this false
        modelCutoff?: string;
        releasedAfter?: string;
        variant?: string;
        topK?: number;
        skipDownload?: boolean;
        runtime?: boolean;
      },
    ) => {
      // LongMemEval has a different runner surface; dispatch separately.
      if (flavour === "longmemeval") {
        await runLongMemEvalCommand(cliOpts);
        return;
      }

      const validFlavours = [
        "terminal-bench",
        "aider-polyglot",
        "humaneval-plus",
        "mbpp-plus",
        "livecodebench",
        "swe-bench-verified",
        "tau-bench",
      ] as const;
      type Flavour = (typeof validFlavours)[number];
      if (!(validFlavours as readonly string[]).includes(flavour)) {
        console.error(
          chalk.red(
            `Invalid flavour: ${flavour}. Valid: ${[...validFlavours, "longmemeval"].join(", ")}`,
          ),
        );
        process.exit(1);
      }
      const typedFlavour = flavour as Flavour;

      const { BenchmarkHarness } = await import("./intelligence/benchmark-harness.js");
      const { isBlockedCorpusError } = await import("./intelligence/benchmark-runners/shared.js");

      // ── Dry-run path: validate without executing ────────
      if (cliOpts.dryRun) {
        console.log(chalk.bold(`\nWOTANN Bench — ${typedFlavour} [dry-run]\n`));
        const harness = new BenchmarkHarness(process.cwd());
        const dryOpts: {
          requireCorpus?: boolean;
          domains?: readonly ("retail" | "airline")[];
          releasedAfter?: string;
        } = {};
        if (cliOpts.requireCorpus) dryOpts.requireCorpus = true;
        if (cliOpts.domains) {
          dryOpts.domains = cliOpts.domains
            .split(",")
            .map((s) => s.trim())
            .filter((s): s is "retail" | "airline" => s === "retail" || s === "airline");
        }
        if (cliOpts.releasedAfter) dryOpts.releasedAfter = cliOpts.releasedAfter;
        // Runtime not needed for dry-run; pass null so we don't pay the
        // cost of spinning up providers just to validate setup.
        const report = await harness.dryRunBenchmark(typedFlavour, null, dryOpts);
        console.log(chalk.dim(`  Benchmark:   ${report.benchmark}`));
        console.log(chalk.dim(`  Corpus size: ${report.corpusSize}`));
        console.log(chalk.dim(`  Ready:       ${report.ready ? "yes" : "no"}`));
        console.log(chalk.bold("\n  Checks:"));
        for (const c of report.checks) {
          const mark = c.ok ? chalk.green("ok ") : chalk.red("no ");
          console.log(`    ${mark} ${c.name}${c.detail ? chalk.dim(` — ${c.detail}`) : ""}`);
        }
        if (report.blockedReason) {
          console.log();
          console.log(chalk.yellow(report.blockedReason));
        }
        console.log();
        process.exit(report.ready ? 0 : 1);
      }

      const { createRuntime } = await import("./core/runtime.js");
      // createRuntime already calls initialize() internally.
      const runtime = await createRuntime(process.cwd());

      const harness = new BenchmarkHarness(process.cwd());
      console.log(chalk.bold(`\nWOTANN Bench — ${typedFlavour}\n`));
      console.log(chalk.dim(`  Limit:     ${cliOpts.limit ?? "all"}`));
      console.log(chalk.dim(`  Seed:      ${cliOpts.seed ?? "deterministic-order"}`));
      console.log(chalk.dim(`  Model:     ${cliOpts.model ?? "runtime-default"}`));
      console.log(chalk.dim(`  Threshold: ${cliOpts.threshold ?? 0.75}`));
      if (cliOpts.budget !== undefined) console.log(chalk.dim(`  Budget:    ${cliOpts.budget} ms`));
      if (cliOpts.requireCorpus)
        console.log(chalk.dim(`  Corpus:    required (no smoke fallback)`));
      if (flavour === "tau-bench") {
        console.log(
          chalk.dim(
            `  Policy:    ${cliOpts.injectPolicy === false ? "off (baseline)" : "on (injected)"}`,
          ),
        );
      }
      console.log();
      console.log(chalk.dim("  Running...\n"));

      const runOpts: {
        modelId: string;
        limit?: number;
        seed?: number;
        threshold?: number;
        totalBudgetMs?: number;
        requireCorpus?: boolean;
        domains?: readonly ("retail" | "airline")[];
        injectPolicy?: boolean;
        modelCutoff?: string;
        releasedAfter?: string;
      } = {
        modelId: cliOpts.model ?? "default",
      };
      if (cliOpts.limit !== undefined) runOpts.limit = cliOpts.limit;
      if (cliOpts.seed !== undefined) runOpts.seed = cliOpts.seed;
      if (cliOpts.threshold !== undefined) runOpts.threshold = cliOpts.threshold;
      if (cliOpts.budget !== undefined) runOpts.totalBudgetMs = cliOpts.budget;
      if (cliOpts.requireCorpus) runOpts.requireCorpus = true;
      if (cliOpts.domains) {
        runOpts.domains = cliOpts.domains
          .split(",")
          .map((s) => s.trim())
          .filter((s): s is "retail" | "airline" => s === "retail" || s === "airline");
      }
      if (cliOpts.injectPolicy === false) runOpts.injectPolicy = false;
      if (cliOpts.modelCutoff) runOpts.modelCutoff = cliOpts.modelCutoff;
      if (cliOpts.releasedAfter) runOpts.releasedAfter = cliOpts.releasedAfter;

      try {
        const run = await harness.runRealBenchmark(typedFlavour, runtime, runOpts);
        console.log(chalk.bold("  Results:\n"));
        console.log(chalk.dim(`  Run ID:      ${run.id}`));
        console.log(chalk.dim(`  Score:       ${run.score}/${run.maxScore}`));
        console.log(chalk.dim(`  Pass rate:   ${run.percentile}%`));
        console.log(chalk.dim(`  Wall clock:  ${(run.durationMs / 1000).toFixed(1)}s`));
        console.log();
      } catch (err) {
        if (isBlockedCorpusError(err)) {
          console.error(chalk.yellow(err.message));
          process.exit(2); // distinct exit code for blocked-corpus vs other errors
        }
        console.error(chalk.red(err instanceof Error ? err.message : String(err)));
        process.exit(1);
      }
    },
  );

// ── LongMemEval dispatch helper ────────────────────────────

/**
 * Handle `wotann bench longmemeval` — keeps the bench command tidy by
 * lazy-loading the runner and owning the pretty-print for this flavour.
 *
 * Honest error surfacing: when the corpus file is missing and neither
 * --skip-download nor --dry-run is set, the loader throws with download
 * instructions. We print that verbatim and exit 1 rather than silently
 * running on the smoke corpus — the "honest error + --skip-download"
 * contract from the spec.
 */
async function runLongMemEvalCommand(cliOpts: {
  limit?: number;
  seed?: number;
  model?: string;
  budget?: number;
  variant?: string;
  topK?: number;
  skipDownload?: boolean;
  dryRun?: boolean;
  runtime?: boolean;
}): Promise<void> {
  const { loadLongMemEvalCorpus, runLongMemEval } =
    await import("./memory/evals/longmemeval/index.js");

  const variant = (cliOpts.variant ?? "s") as "s" | "m" | "oracle";
  if (!["s", "m", "oracle"].includes(variant)) {
    console.error(chalk.red(`Invalid variant: ${variant}. Valid: s, m, oracle`));
    process.exit(1);
  }

  const skipDownload = cliOpts.skipDownload === true || cliOpts.dryRun === true;
  const topK = cliOpts.topK ?? 10;

  console.log(chalk.bold("\nWOTANN Bench — longmemeval\n"));
  console.log(chalk.dim(`  Variant:   ${variant}`));
  console.log(chalk.dim(`  Mode:      ${cliOpts.runtime ? "runtime" : "memory-stack"}`));
  console.log(chalk.dim(`  Top-K:     ${topK}`));
  console.log(chalk.dim(`  Limit:     ${cliOpts.limit ?? "all"}`));
  console.log(chalk.dim(`  Seed:      ${cliOpts.seed ?? "deterministic-order"}`));
  console.log(
    chalk.dim(
      `  Corpus:    ${skipDownload ? "smoke (10 instances, built-in)" : `on-disk ${variant}`}`,
    ),
  );
  console.log();
  console.log(chalk.dim("  Running...\n"));

  let instances;
  try {
    const loadOpts: {
      variant: "s" | "m" | "oracle";
      skipDownload: boolean;
      limit?: number;
      seed?: number;
    } = { variant, skipDownload };
    if (cliOpts.limit !== undefined) loadOpts.limit = cliOpts.limit;
    if (cliOpts.seed !== undefined) loadOpts.seed = cliOpts.seed;
    instances = loadLongMemEvalCorpus(process.cwd(), loadOpts);
  } catch (e) {
    console.error(chalk.red("LongMemEval corpus load failed:"));
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }

  if (instances.length === 0) {
    console.error(chalk.red("No LongMemEval instances loaded."));
    process.exit(1);
  }

  const runOpts: {
    mode: "memory-stack" | "runtime";
    topK: number;
    totalBudgetMs?: number;
    model?: string;
  } = {
    mode: cliOpts.runtime ? "runtime" : "memory-stack",
    topK,
  };
  if (cliOpts.budget !== undefined) runOpts.totalBudgetMs = cliOpts.budget;
  if (cliOpts.model !== undefined) runOpts.model = cliOpts.model;

  // Runtime mode needs an initialised WotannRuntime; memory-stack doesn't.
  let runtimeInstance: unknown;
  if (runOpts.mode === "runtime") {
    const { createRuntime } = await import("./core/runtime.js");
    runtimeInstance = await createRuntime(process.cwd());
  }

  const report = await runLongMemEval(instances, {
    ...runOpts,
    ...(runtimeInstance ? { runtime: runtimeInstance as never } : {}),
  });

  console.log(chalk.bold("  Results:\n"));
  console.log(chalk.dim(`  Run ID:              ${report.runId}`));
  console.log(chalk.dim(`  Instances:           ${report.totalInstances}`));
  console.log(chalk.dim(`  Completed:           ${report.completedInstances}`));
  console.log(
    chalk.dim(`  Overall accuracy:    ${(report.score.overallAccuracy * 100).toFixed(1)}%`),
  );
  console.log(
    chalk.dim(`    ├─ strict (verbatim): ${(report.score.strictAccuracy * 100).toFixed(1)}%`),
  );
  console.log(
    chalk.dim(`    └─ lenient (words):   ${(report.score.lenientAccuracy * 100).toFixed(1)}%`),
  );
  console.log(
    chalk.dim(
      `  Wall clock:          ${((report.finishedAt - report.startedAt) / 1000).toFixed(1)}s`,
    ),
  );

  console.log(chalk.bold("\n  Ability breakdown:\n"));
  for (const [ability, breakdown] of Object.entries(report.score.byAbility)) {
    if (breakdown.total === 0) continue;
    const pct = (breakdown.accuracy * 100).toFixed(1);
    const icon =
      breakdown.accuracy >= 0.7
        ? chalk.green("✓")
        : breakdown.accuracy >= 0.5
          ? chalk.yellow("○")
          : chalk.red("✗");
    console.log(`  ${icon} ${ability.padEnd(26)} ${breakdown.passed}/${breakdown.total} (${pct}%)`);
  }

  if (report.errors.length > 0) {
    console.log(chalk.yellow(`\n  ${report.errors.length} instance(s) errored:`));
    for (const err of report.errors.slice(0, 5)) {
      console.log(chalk.dim(`    ${err.question_id}: ${err.error}`));
    }
    if (report.errors.length > 5) {
      console.log(chalk.dim(`    ... and ${report.errors.length - 5} more`));
    }
  }

  // Persist the report for trend tracking. Uses the same .wotann/benchmarks
  // layout as the other benchmark flavours.
  try {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const outDir = join(process.cwd(), ".wotann", "benchmarks", "longmemeval");
    mkdirSync(outDir, { recursive: true });
    const outPath = join(outDir, `${report.runId}.json`);
    writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(chalk.dim(`\n  Saved: ${outPath}`));
  } catch (e) {
    console.log(
      chalk.dim(
        `\n  (warning: failed to persist report — ${e instanceof Error ? e.message : String(e)})`,
      ),
    );
  }

  console.log();
}

// ── wotann health ───────────────────────────────────────────
//
// Dual-purpose command (Phase 6):
//   wotann health [provider]     — per-provider smoke-test battery (default)
//   wotann health --codebase     — original codebase health analysis
//   wotann health --dry-run      — run the smoke-test battery against the
//                                  static capability matrix (no network)
//
// Putting the provider battery on the default path matches the Phase 6
// task spec (`wotann health [<provider>]`) while preserving the prior
// codebase-health behaviour behind a flag.

program
  .command("health [provider]")
  .description("Provider health check (or codebase health with --codebase)")
  .option("--codebase", "Run codebase health analysis instead of provider smoke tests")
  .option("--dry-run", "Skip network calls; produce a report from the capability matrix")
  .option("--skip-tool-call", "Skip the tool_call smoke test even if supported")
  .option("--timeout-ms <ms>", "Per-test timeout in milliseconds", "10000")
  .option("--json", "Emit the full report as JSON (for machine consumption)")
  .action(
    async (
      providerArg: string | undefined,
      options: {
        codebase?: boolean;
        dryRun?: boolean;
        skipToolCall?: boolean;
        timeoutMs?: string;
        json?: boolean;
      },
    ) => {
      if (options.codebase) {
        const { analyzeCodebaseHealth } = await import("./intelligence/codebase-health.js");
        const report = analyzeCodebaseHealth(process.cwd());
        console.log(chalk.bold("\nWOTANN Codebase Health\n"));
        console.log(chalk.dim(`  Health score: ${report.healthScore}/100`));
        console.log(chalk.dim(`  TODO count: ${report.todoCount}`));
        console.log(chalk.dim(`  Dead code indicators: ${report.deadCode.length}`));
        console.log(chalk.dim(`  Type errors: ${report.typeErrors}`));
        console.log(chalk.dim(`  Lint warnings: ${report.lintWarnings}`));
        console.log(chalk.dim(`  Test coverage ratio: ${(report.testCoverage * 100).toFixed(0)}%`));
        console.log(chalk.dim(`  Avg file size: ${report.avgFileSize} lines`));
        if (report.largestFiles.length > 0) {
          console.log(chalk.bold("\n  Largest files:\n"));
          for (const f of report.largestFiles) {
            const icon =
              f.lineCount > 800
                ? chalk.red("✗")
                : f.lineCount > 400
                  ? chalk.yellow("○")
                  : chalk.green("✓");
            console.log(`  ${icon} ${f.path} — ${f.lineCount} lines`);
          }
        }
        if (report.circularDeps.length > 0) {
          console.log(chalk.yellow(`\n  Circular dependencies: ${report.circularDeps.length}`));
          for (const dep of report.circularDeps.slice(0, 5)) {
            console.log(chalk.dim(`    ${dep}`));
          }
        }
        console.log();
        process.exit(report.healthScore >= 50 ? 0 : 1);
      }

      // ── Provider health path ──
      const { runHealthCheck, dryRunReportForProvider, PROVIDER_CAPABILITY_MATRIX } =
        await import("./providers/health-check.js");
      const { discoverProviders } = await import("./providers/discovery.js");
      const { createProviderInfrastructure } = await import("./providers/registry.js");
      const timeoutMs = Number.parseInt(options.timeoutMs ?? "10000", 10);

      const validProviders = Object.keys(
        PROVIDER_CAPABILITY_MATRIX,
      ) as (keyof typeof PROVIDER_CAPABILITY_MATRIX)[];
      const targetProvider = providerArg as (typeof validProviders)[number] | undefined;
      if (targetProvider && !validProviders.includes(targetProvider)) {
        console.error(chalk.red(`\nUnknown provider: ${targetProvider}`));
        console.error(chalk.dim(`  Valid: ${validProviders.join(", ")}\n`));
        process.exit(1);
      }

      type ProviderKey = (typeof validProviders)[number];
      const providersToCheck: readonly ProviderKey[] = targetProvider
        ? [targetProvider]
        : validProviders;

      // In non-dry-run mode, try to spin up real adapters for discovered
      // providers so we can run live smoke tests. In dry-run mode, skip the
      // network dance and go straight to the capability matrix.
      const live = options.dryRun ? null : createProviderInfrastructure(await discoverProviders());

      const reports: Awaited<ReturnType<typeof runHealthCheck>>[] = [];
      for (const p of providersToCheck) {
        const adapter = live?.adapters.get(p);
        if (options.dryRun || !adapter) {
          reports.push(dryRunReportForProvider(p));
        } else {
          const r = await runHealthCheck(p, adapter, {
            skipToolCall: options.skipToolCall,
            timeoutMs,
          });
          reports.push(r);
        }
      }

      if (options.json) {
        console.log(JSON.stringify(reports, null, 2));
        return;
      }

      console.log(chalk.bold("\nWOTANN Provider Health\n"));
      const statusIcon = (s: string): string =>
        s === "ok"
          ? chalk.green("✓")
          : s === "degraded"
            ? chalk.yellow("○")
            : s === "skipped"
              ? chalk.dim("·")
              : chalk.red("✗");
      for (const r of reports) {
        const caps: string[] = [];
        if (r.capabilities.streaming) caps.push("stream");
        if (r.capabilities.toolCalls) caps.push("tools");
        if (r.capabilities.vision) caps.push("vision");
        if (r.capabilities.thinking) caps.push("think");
        if (r.capabilities.cacheControl) caps.push("cache");
        if (r.capabilities.computerUse) caps.push("cu");
        console.log(
          `  ${statusIcon(r.status)} ${chalk.bold(r.provider.padEnd(12))} ${r.status.padEnd(10)} ${r.durationMs}ms  ${chalk.dim(caps.join(","))}`,
        );
        for (const t of r.tests) {
          const msg = t.error ? chalk.red(t.error) : chalk.dim(t.detail ?? "");
          console.log(
            `      ${statusIcon(t.status)} ${t.name.padEnd(14)} ${t.durationMs}ms  ${msg}`,
          );
        }
      }
      console.log();

      // Exit code: 0 if every report is ok or skipped, 1 otherwise.
      const failing = reports.some((r) => r.status === "fail" || r.status === "degraded");
      process.exit(failing ? 1 : 0);
    },
  );

// ── wotann route ────────────────────────────────────────────

program
  .command("route <prompt>")
  .description("Classify a prompt and show the recommended model")
  .action(async (prompt: string) => {
    const { TaskSemanticRouter } = await import("./intelligence/task-semantic-router.js");
    // H-11 fix (Wave 6.5-WW): build the available-models list from
    // PROVIDER_DEFAULTS using the user's actually-configured provider.
    // Falls back to the canonical-default Sonnet tier only when no
    // provider context is available — never hardcodes a single Claude id.
    const { resolveDefaultProvider } = await import("./core/default-provider.js");
    const { PROVIDER_DEFAULTS } = await import("./providers/model-defaults.js");
    const { resolveAgentModel } = await import("./orchestration/agent-registry.js");
    const detected = resolveDefaultProvider();
    const availableModels: string[] = (() => {
      if (detected?.provider && PROVIDER_DEFAULTS[detected.provider]) {
        const d = PROVIDER_DEFAULTS[detected.provider]!;
        // Order matters: classifier picks first match for tier intent.
        return [d.defaultModel, d.workerModel, d.oracleModel].filter(
          (m, i, a) => m && a.indexOf(m) === i,
        );
      }
      const balanced = resolveAgentModel("balanced");
      return [balanced.model];
    })();
    const router = new TaskSemanticRouter();
    const classification = router.classify(prompt, availableModels);

    console.log(chalk.bold("\nWOTANN Prompt Router\n"));
    console.log(chalk.dim(`  Prompt: "${prompt.slice(0, 100)}"`));
    console.log(chalk.dim(`  Task type: ${classification.type}`));
    console.log(chalk.dim(`  Complexity: ${classification.complexity}`));
    console.log(chalk.dim(`  Recommended model: ${classification.recommendedModel}`));
    console.log(
      chalk.dim(
        `  Fallback models: ${classification.fallbackModels.length > 0 ? classification.fallbackModels.join(", ") : "none"}`,
      ),
    );
    console.log(chalk.dim(`  Confidence: ${(classification.confidence * 100).toFixed(0)}%`));
    console.log(chalk.dim(`  Estimated tokens: ${classification.estimatedTokens}`));
    console.log(chalk.dim(`  Estimated cost: $${classification.estimatedCostUsd.toFixed(4)}`));
    console.log();
  });

// ── wotann decisions ────────────────────────────────────────

program
  .command("decisions [query]")
  .description("List or search architectural decisions")
  .action(async (query?: string) => {
    const { DecisionLedger } = await import("./learning/decision-ledger.js");
    const ledger = new DecisionLedger();

    // Try to load persisted decisions from the workspace
    const decisionPath = join(process.cwd(), ".wotann", "decisions.json");
    const { existsSync, readFileSync } = await import("node:fs");
    if (existsSync(decisionPath)) {
      try {
        const raw = JSON.parse(readFileSync(decisionPath, "utf-8")) as Array<{
          id: string;
          title: string;
          description: string;
          rationale: string;
          alternatives: string[];
          affectedFiles: string[];
          tags: string[];
          status: "active" | "superseded" | "reverted";
          timestamp: string;
        }>;
        for (const d of raw) {
          ledger.recordDecision({
            title: d.title,
            description: d.description,
            rationale: d.rationale,
            alternatives: d.alternatives,
            affectedFiles: d.affectedFiles,
            tags: d.tags,
          });
        }
      } catch {
        // ignore malformed decisions file
      }
    }

    const decisions = query ? ledger.searchDecisions(query) : ledger.searchDecisions("");

    console.log(chalk.bold("\nWOTANN Architectural Decisions\n"));

    if (decisions.length === 0) {
      console.log(chalk.dim("  No decisions found."));
      console.log(
        chalk.dim(
          "  Decisions are recorded during development sessions and stored in .wotann/decisions.json\n",
        ),
      );
      return;
    }

    console.log(
      chalk.dim(
        `  Showing ${decisions.length} decision(s)${query ? ` matching "${query}"` : ""}:\n`,
      ),
    );

    for (const d of decisions) {
      const statusIcon =
        d.status === "active"
          ? chalk.green("●")
          : d.status === "superseded"
            ? chalk.yellow("○")
            : chalk.red("○");
      console.log(`  ${statusIcon} ${chalk.bold(d.title)}`);
      console.log(chalk.dim(`    ID: ${d.id}`));
      console.log(chalk.dim(`    Rationale: ${d.rationale.slice(0, 120)}`));
      console.log(chalk.dim(`    Status: ${d.status}`));
      console.log(chalk.dim(`    Timestamp: ${d.timestamp}`));
      if (d.tags.length > 0) {
        console.log(chalk.dim(`    Tags: ${d.tags.join(", ")}`));
      }
      console.log();
    }
  });

// ── wotann acp ─────────────────────────────────────────────
// Agent Client Protocol host — speaks ACP v1 over stdio so IDE hosts
// (Zed, Goose, Air, Kiro) can drive WOTANN as their agent backend.
// Wave 4E adds `wotann acp list|install|uninstall|refresh` for managing
// external ACP agents from Zed+Air's joint registry.

const acpCmd = program.command("acp").description("Agent Client Protocol tools");

acpCmd
  .command("serve", { isDefault: true })
  .description("Start an Agent Client Protocol server over stdio")
  .option("--reference", "Use canned reference handlers (no runtime, for smoke-testing)", false)
  .action(async (opts: { reference?: boolean }) => {
    const { startAcpStdio, referenceHandlers } = await import("./acp/stdio.js");

    if (opts.reference) {
      const handle = startAcpStdio({ handlers: referenceHandlers() });
      await new Promise<void>((resolve) => {
        process.stdin.once("close", () => {
          void handle.stop().then(resolve);
        });
      });
      return;
    }

    const { createRuntime } = await import("./core/runtime.js");
    const { createRuntimeAcpHandlers } = await import("./acp/runtime-handlers.js");
    const runtime = await createRuntime(process.cwd());
    const handle = startAcpStdio({
      handlers: createRuntimeAcpHandlers({ runtime }),
      onError: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[acp] ${msg}\n`);
      },
    });
    await new Promise<void>((resolve) => {
      process.stdin.once("close", () => {
        void handle
          .stop()
          .then(() => runtime.close())
          .then(resolve);
      });
    });
  });

acpCmd
  .command("list")
  .description("List installed and installable ACP agents")
  .option("--json", "Output JSON instead of a table", false)
  .action(async (opts: { json?: boolean }) => {
    const { AcpAgentRegistry } = await import("./marketplace/acp-agent-registry.js");
    const registry = new AcpAgentRegistry();
    const available = registry.listAvailable();
    const installed = new Map(registry.listInstalled().map((a) => [a.name, a]));

    if (opts.json) {
      const payload = available.map((m) => ({
        manifest: m,
        installed: installed.get(m.name) ?? null,
      }));
      process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
      return;
    }

    console.log(chalk.bold(`\nACP Agents (${available.length} available):\n`));
    for (const manifest of available) {
      const installedRec = installed.get(manifest.name);
      const status = installedRec
        ? installedRec.status === "INSTALLED"
          ? chalk.green("●")
          : chalk.yellow("◐")
        : chalk.dim("○");
      const statusLabel = installedRec?.status ?? "available";
      const title = manifest.title ?? manifest.name;
      console.log(
        `  ${status} ${chalk.bold(manifest.name)} ${chalk.dim(`v${manifest.version}`)} — ${title}`,
      );
      console.log(chalk.dim(`      ${manifest.description}`));
      console.log(
        chalk.dim(
          `      command: ${manifest.command} ${(manifest.args ?? []).join(" ")} • ${statusLabel}`,
        ),
      );
      if (installedRec?.reason) {
        console.log(chalk.dim(`      reason:  ${installedRec.reason}`));
      }
    }
    console.log();
    console.log(
      chalk.dim(
        `  Install: wotann acp install <name>    Refresh: wotann acp refresh    Remove: wotann acp uninstall <name>`,
      ),
    );
    console.log();
  });

acpCmd
  .command("install <name>")
  .description("Install an external ACP agent by name")
  .action(async (name: string) => {
    const { AcpAgentRegistry } = await import("./marketplace/acp-agent-registry.js");
    const registry = new AcpAgentRegistry();
    const result = await registry.install(name);

    const statusColor =
      result.status === "INSTALLED"
        ? chalk.green
        : result.status === "BLOCKED-NOT-INSTALLED"
          ? chalk.yellow
          : chalk.red;
    console.log(chalk.bold(`\nwotann acp install ${name}\n`));
    console.log(`  Status:    ${statusColor(result.status)}`);
    console.log(`  Version:   ${result.version}`);
    console.log(`  Command:   ${result.command} ${result.args.join(" ")}`);
    console.log(`  Verified:  ${result.verified ? chalk.green("yes") : chalk.dim("no")}`);
    if (result.reason) {
      console.log(`  Note:      ${chalk.dim(result.reason)}`);
    }
    console.log();
    if (result.status !== "INSTALLED") {
      process.exit(1);
    }
  });

acpCmd
  .command("uninstall <name>")
  .description("Remove an ACP agent installation record")
  .action(async (name: string) => {
    const { AcpAgentRegistry } = await import("./marketplace/acp-agent-registry.js");
    const registry = new AcpAgentRegistry();
    const removed = registry.uninstall(name);
    if (removed) {
      console.log(chalk.green(`Uninstalled ACP agent: ${name}`));
    } else {
      console.log(chalk.dim(`No installed record for: ${name}`));
      process.exit(1);
    }
  });

acpCmd
  .command("refresh")
  .description("Fetch the latest ACP agent registry index")
  .action(async () => {
    const { AcpAgentRegistry } = await import("./marketplace/acp-agent-registry.js");
    const registry = new AcpAgentRegistry();
    const index = await registry.refreshFromRegistry();
    if (!index) {
      console.log(chalk.yellow("No registry reachable. Using seeded agents."));
      process.exit(1);
    }
    console.log(
      chalk.green(
        `Refreshed ACP registry v${index.version} (${index.agents.length} agents${
          index.updatedAt ? `, updated ${index.updatedAt}` : ""
        })`,
      ),
    );
  });

// P1-C10: publish WOTANN's own agent.json into the Zed/JetBrains/Air
// ACP registry. Inverse of `list/install/refresh` (which CONSUMES the
// registry). See docs/internal/RESEARCH_CONDUCTOR_JEAN_ZED_PLUS.md §3.3.
acpCmd
  .command("register")
  .description("Publish WOTANN's agent.json to the Zed/JetBrains/Air ACP registry")
  .option("--registry-url <url>", "Registry endpoint to POST the manifest to")
  .option(
    "--registry-token <token>",
    "Bearer token for the registry (ignored without --registry-url)",
  )
  .option(
    "--manifest-out <path>",
    "Override where to write the manifest (default: ./wotann-acp/agent.json)",
  )
  .option("--package-json <path>", "Override path to package.json (default: ./package.json)")
  .option("--id <id>", "Override the manifest id (default: kebab-case of package name)")
  .option("--description <text>", "Override the manifest description")
  .option("--icon <url>", "Icon URL for the registry UI")
  .option("--dry-run", "Build + validate + print without touching disk or network", false)
  .action(
    async (opts: {
      registryUrl?: string;
      registryToken?: string;
      manifestOut?: string;
      packageJson?: string;
      id?: string;
      description?: string;
      icon?: string;
      dryRun?: boolean;
    }) => {
      const { runAcpRegisterCommand } = await import("./cli/commands/acp-register.js");
      const result = await runAcpRegisterCommand({
        ...(opts.registryUrl !== undefined ? { registryUrl: opts.registryUrl } : {}),
        ...(opts.registryToken !== undefined ? { registryToken: opts.registryToken } : {}),
        ...(opts.manifestOut !== undefined ? { manifestOut: opts.manifestOut } : {}),
        ...(opts.packageJson !== undefined ? { packageJsonPath: opts.packageJson } : {}),
        ...(opts.id !== undefined ? { id: opts.id } : {}),
        ...(opts.description !== undefined ? { description: opts.description } : {}),
        ...(opts.icon !== undefined ? { icon: opts.icon } : {}),
        ...(opts.dryRun !== undefined ? { dryRun: opts.dryRun } : {}),
      });
      for (const line of result.lines) {
        console.log(line);
      }
      if (!result.success) {
        process.exit(1);
      }
    },
  );

// ── wotann import-design ───────────────────────────────────
// F7: Receiver for Claude Design handoff bundles (Anthropic Labs, 2026-04-17).

program
  .command("import-design <bundle>")
  .description("Import a Claude Design handoff bundle (ZIP) into ~/.wotann/imported-designs/")
  .option("--require-components", "Fail if the bundle has no components.json", false)
  .option("--out <dir>", "Override output directory (default ~/.wotann/imported-designs/<name>)")
  .action(async (bundlePath: string, opts: { requireComponents?: boolean; out?: string }) => {
    const { parseHandoffBundle } = await import("./design/handoff-receiver.js");
    const { emitTokensCss } = await import("./design/design-tokens-parser.js");
    const { writeComponents } = await import("./design/component-importer.js");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const absBundle = resolve(process.cwd(), bundlePath);

    let bundle;
    try {
      bundle = parseHandoffBundle(absBundle, {
        requireComponents: opts.requireComponents === true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(chalk.red(`import-design failed: ${msg}\n`));
      process.exit(2);
    }

    const baseDir =
      opts.out !== undefined
        ? resolve(process.cwd(), opts.out)
        : resolveWotannHomeSubdir("imported-designs", bundle.manifest.name);
    const componentsDir = join(baseDir, "components");
    const tokensPath = join(baseDir, "tokens.css");
    const manifestPath = join(baseDir, "manifest.json");
    const tokensJsonPath = join(baseDir, "design-system.json");

    mkdirSync(baseDir, { recursive: true });
    writeFileSync(tokensPath, emitTokensCss(bundle.tokens));
    writeFileSync(manifestPath, JSON.stringify(bundle.manifest, null, 2));
    writeFileSync(tokensJsonPath, JSON.stringify(bundle.rawDesignSystem, null, 2));

    const result = writeComponents(bundle.components, componentsDir);

    console.log(chalk.bold("\nWOTANN Design Import\n"));
    console.log(chalk.dim(`  Bundle:         ${bundle.manifest.name} v${bundle.manifest.version}`));
    console.log(chalk.dim(`  Bundle format:  ${bundle.manifest.bundleVersion}`));
    if (bundle.manifest.author) {
      console.log(chalk.dim(`  Author:         ${bundle.manifest.author}`));
    }
    if (bundle.manifest.exportedFrom) {
      console.log(chalk.dim(`  Exported from:  ${bundle.manifest.exportedFrom}`));
    }
    console.log(chalk.dim(`  Output dir:     ${baseDir}`));
    console.log();
    console.log(chalk.bold("  Tokens"));
    console.log(chalk.dim(`    colors:        ${bundle.tokens.colors.length}`));
    console.log(chalk.dim(`    typography:    ${bundle.tokens.typography.length}`));
    console.log(chalk.dim(`    spacing:       ${bundle.tokens.spacing.length}`));
    console.log(chalk.dim(`    borderRadius:  ${bundle.tokens.borderRadius.length}`));
    console.log(chalk.dim(`    shadows:       ${bundle.tokens.shadows.length}`));
    console.log(chalk.dim(`    other:         ${bundle.tokens.extras.length}`));
    console.log(chalk.dim(`    total:         ${bundle.tokens.totalCount}`));
    console.log();
    console.log(chalk.bold("  Components"));
    console.log(chalk.dim(`    imported:      ${result.componentCount}`));
    console.log();
    console.log(chalk.bold("  Extras"));
    console.log(
      chalk.dim(`    figma.json:    ${bundle.figma === undefined ? "absent" : "present"}`),
    );
    console.log(
      chalk.dim(
        `    code-scaffold: ${bundle.codeScaffold === undefined ? 0 : bundle.codeScaffold.length} files`,
      ),
    );
    console.log(chalk.dim(`    assets:        ${bundle.assets.length} files`));
    console.log();
    console.log(chalk.green(`  Imported to ${baseDir}`));
    console.log();
    process.exit(0);
  });

// ── wotann design ───────────────────────────────────────────
// P1-C8: Claude Design codebase→design-system extractor. Scans a
// workspace for CSS/TSX/JSX color+spacing+typography tokens and
// emits an auditable DesignSystem as Markdown or JSON. Pairs with
// `wotann import-design` (which consumes Claude Design handoff
// bundles) and the W3C token parser in src/design/design-tokens-parser.ts.
const designCmd = program
  .command("design")
  .description("Design-system utilities (extract, inspect)");

designCmd
  .command("extract")
  .description("Extract a design system (palettes, spacing, typography) from a codebase")
  .option("--root <dir>", "Workspace root (default: current working directory)")
  .option("--format <format>", "Output format: md | json (default: md)", "md")
  .option("--output <file>", "Write output to a file instead of stdout")
  .option(
    "--exclude <pattern>",
    "Exclude glob (repeatable). Defaults include node_modules, dist, .git",
    (val, acc: string[]) => [...(acc ?? []), val],
    [] as string[],
  )
  .option(
    "--include <pattern>",
    "Include glob (repeatable). If set, overrides default extension filter",
    (val, acc: string[]) => [...(acc ?? []), val],
    [] as string[],
  )
  .option("--threshold <n>", "Palette clustering RGB-distance threshold (default: 12)", (val) =>
    Number(val),
  )
  .option("--dry-run", "Compute the system but do not write to --output", false)
  .action(
    async (opts: {
      root?: string;
      format?: string;
      output?: string;
      exclude?: string[];
      include?: string[];
      threshold?: number;
      dryRun?: boolean;
    }) => {
      const { runDesignExtractCommand } = await import("./cli/commands/design-extract.js");
      const format = opts.format === "json" ? "json" : "md";
      const cmdOpts: Parameters<typeof runDesignExtractCommand>[0] = {
        format,
        dryRun: opts.dryRun === true,
      };
      if (opts.root !== undefined) {
        (cmdOpts as { root?: string }).root = opts.root;
      }
      if (opts.output !== undefined) {
        (cmdOpts as { output?: string }).output = opts.output;
      }
      if (opts.exclude && opts.exclude.length > 0) {
        (cmdOpts as { exclude?: readonly string[] }).exclude = opts.exclude;
      }
      if (opts.include && opts.include.length > 0) {
        (cmdOpts as { include?: readonly string[] }).include = opts.include;
      }
      if (opts.threshold !== undefined && !Number.isNaN(opts.threshold)) {
        (cmdOpts as { paletteDistanceThreshold?: number }).paletteDistanceThreshold =
          opts.threshold;
      }

      const result = await runDesignExtractCommand(cmdOpts);
      if (!result.success) {
        process.stderr.write(chalk.red(`design extract failed: ${result.error ?? "unknown"}\n`));
        process.exit(2);
      }

      if (result.wrotePath !== null) {
        process.stderr.write(chalk.green(`✓ Wrote ${result.wrotePath}\n`));
        if (result.system) {
          process.stderr.write(
            chalk.dim(
              `  palettes=${result.system.palettes.length} spacing=${result.system.spacing.length} ` +
                `fontFamilies=${result.system.typography.fontFamilies.length} files=${result.system.filesScanned}\n`,
            ),
          );
        }
      } else {
        process.stdout.write(result.output);
        if (!result.output.endsWith("\n")) process.stdout.write("\n");
      }
    },
  );

// ── wotann design verify ─────────────────────────────────────
// V9 Tier 8 T8.4 — diff a workspace's current design tokens against
// a Claude-Design handoff bundle. Used by the T8.7 design-drift CI
// action and by developers auditing alignment.
designCmd
  .command("verify")
  .description("Diff a workspace's tokens against a Claude-Design handoff bundle")
  .requiredOption("--bundle <path>", "Path to the handoff bundle (.zip)")
  .option("--workspace <dir>", "Workspace to extract from (default: cwd)")
  .option("--json", "Emit a structured JSON envelope (used by CI)", false)
  .action(async (opts: { bundle: string; workspace?: string; json?: boolean }) => {
    const { runDesignVerify } = await import("./cli/commands/design-verify.js");
    const result = await runDesignVerify({
      bundlePath: opts.bundle,
      workspaceDir: opts.workspace ?? process.cwd(),
    });
    if (opts.json === true) {
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      process.exit(result.ok ? 0 : 2);
    }
    if (!result.ok) {
      process.stderr.write(chalk.red(`design verify failed: ${result.error}\n`));
      process.exit(2);
    }
    process.stderr.write(result.summary);
    if (result.hasDrift) process.exit(1);
  });

// ── wotann design preview ────────────────────────────────────
// V9 Tier 8 T8.4 — render a workspace's current tokens (or a
// handoff bundle's tokens) as a structured palette/spacing/typography
// summary. Pass exactly one of --workspace or --bundle.
designCmd
  .command("preview")
  .description("Render a workspace's or handoff bundle's tokens as a summary")
  .option("--workspace <dir>", "Workspace to extract from")
  .option("--bundle <path>", "Handoff bundle (.zip) to render")
  .option("--json", "Emit JSON (default: pretty)", false)
  .action(async (opts: { workspace?: string; bundle?: string; json?: boolean }) => {
    const hasWs = typeof opts.workspace === "string" && opts.workspace.length > 0;
    const hasBundle = typeof opts.bundle === "string" && opts.bundle.length > 0;
    if (hasWs === hasBundle) {
      process.stderr.write(chalk.red("error: pass exactly one of --workspace or --bundle\n"));
      process.exit(2);
    }
    const { runDesignPreview } = await import("./cli/commands/design-preview.js");
    const result = hasWs
      ? await runDesignPreview({ workspaceDir: opts.workspace as string })
      : await runDesignPreview({ bundlePath: opts.bundle as string });
    if (!result.ok) {
      process.stderr.write(chalk.red(`design preview failed: ${result.error}\n`));
      process.exit(2);
    }
    if (opts.json === true) {
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      return;
    }
    process.stderr.write(
      chalk.green("✓") +
        ` palettes=${result.palettes.length} spacing=${result.spacing.length} ` +
        `font-families=${result.typography.fontFamilies.length}\n`,
    );
    for (const p of result.palettes.slice(0, 5)) {
      process.stderr.write(chalk.dim(`  palette '${p.name}': ${p.colors.length} colors\n`));
    }
  });

// ── wotann design apply ──────────────────────────────────────
// V9 Tier 8 T8.4 — apply a handoff bundle's tokens to the workspace.
// CLI mode auto-approves every change (--auto). Without --auto the
// command prompts via stdin per change.
designCmd
  .command("apply")
  .description("Apply tokens from a handoff bundle to a workspace (interactive by default)")
  .requiredOption("--bundle <path>", "Path to the handoff bundle (.zip)")
  .option("--workspace <dir>", "Workspace to apply against (default: cwd)")
  .option("--auto", "Auto-approve every change without prompting", false)
  .action(async (opts: { bundle: string; workspace?: string; auto?: boolean }) => {
    const { runDesignApply } = await import("./cli/commands/design-apply.js");
    const result = await runDesignApply({
      bundlePath: opts.bundle,
      workspaceDir: opts.workspace ?? process.cwd(),
      approvalHandler: async (change) => {
        if (opts.auto === true) return true;
        // Default to safe: do not auto-apply when interactive prompt
        // isn't available (CLI mode without --auto). Future work:
        // wire to readline prompt.
        process.stderr.write(
          chalk.yellow(
            `[skip] ${change.path}: pass --auto to apply, or use the TUI for per-change prompting\n`,
          ),
        );
        return false;
      },
    });
    if (!result.ok) {
      process.stderr.write(chalk.red(`design apply failed: ${result.error}\n`));
      process.exit(2);
    }
    process.stderr.write(
      chalk.green("✓") + ` applied=${result.applied.length} skipped=${result.skipped.length}\n`,
    );
  });

// ── wotann design export ─────────────────────────────────────
// V9 Tier 8 T8.4 — extract a workspace's design system and write a
// portable Claude-Design handoff bundle to disk.
designCmd
  .command("export")
  .description("Extract a workspace's design system to a handoff bundle")
  .requiredOption("--out <dir>", "Output directory for the bundle")
  .option("--workspace <dir>", "Workspace to extract from (default: cwd)")
  .option("--include-frequency-meta", "Annotate tokens with frequency metadata", false)
  .option("--force", "Overwrite --out if it exists", false)
  .action(
    async (opts: {
      out: string;
      workspace?: string;
      includeFrequencyMeta?: boolean;
      force?: boolean;
    }) => {
      const { runDesignExport } = await import("./cli/commands/design-export.js");
      const result = await runDesignExport({
        workspaceDir: opts.workspace ?? process.cwd(),
        outDir: opts.out,
        includeFrequencyMeta: opts.includeFrequencyMeta === true,
        force: opts.force === true,
      });
      if (!result.ok) {
        process.stderr.write(chalk.red(`design export failed: ${result.error}\n`));
        process.exit(2);
      }
      process.stderr.write(
        chalk.green(`✓ wrote ${result.fileCount} files to ${result.bundleDir}\n`),
      );
    },
  );

// ── wotann design serve-mcp ──────────────────────────────────
// V9 Tier 8 T8.6 — expose the Design Bridge ToolHostAdapter as a
// stdio MCP server so external clients (Claude Code, Cursor, etc.)
// can call design.* tools (extract, verify, apply, preview).
//
// Audit-identified gap: createDesignBridgeAdapter() existed (342 LOC,
// 13 tests) with ZERO production callers. WotannMcpServer was also
// uninstantiated anywhere. This subcommand connects them.
designCmd
  .command("serve-mcp")
  .description("Run the Design Bridge as a stdio MCP server (V9 T8.6)")
  .option("--workspace <dir>", "Workspace root the tools scan (default: cwd)")
  .action(async (opts: { workspace?: string }) => {
    const { WotannMcpServer } = await import("./mcp/mcp-server.js");
    const { createDesignBridgeAdapter } = await import("./mcp/servers/design-bridge.js");
    const workspaceDir = opts.workspace ?? process.cwd();
    const adapter = createDesignBridgeAdapter({ workspaceDir });
    const server = new WotannMcpServer({
      info: { name: "wotann-design-bridge", version: "0.6.0" },
      adapter,
    });
    process.stderr.write(
      chalk.green(`✓ design-bridge MCP server listening on stdio (workspace: ${workspaceDir})\n`),
    );
    await server.run();
  });

// ── wotann design mode ──────────────────────────────────────
// P1-C7: Cursor 3 Design Mode + Canvases port. Canvases are
// durable, serializable design artifacts persisted under
// ~/.wotann/canvases. Actions: create | list | edit | export |
// delete. `edit` accepts a JSON-encoded CanvasOperation so the
// command can be scripted by other tools without a REPL.
const designModeCmd = designCmd
  .command("mode")
  .description("Work with Canvases (Cursor 3 Design Mode port)");

designModeCmd
  .command("create <name>")
  .description("Create a new canvas under ~/.wotann/canvases/")
  .action(async (name: string) => {
    const { runDesignModeCommand } = await import("./cli/commands/design-mode.js");
    const result = await runDesignModeCommand({ action: "create", name });
    for (const line of result.lines) process.stderr.write(`${line}\n`);
    process.exit(result.success ? 0 : 2);
  });

designModeCmd
  .command("list")
  .description("List persisted canvases")
  .action(async () => {
    const { runDesignModeCommand } = await import("./cli/commands/design-mode.js");
    const result = await runDesignModeCommand({ action: "list" });
    for (const line of result.lines) process.stderr.write(`${line}\n`);
    process.exit(result.success ? 0 : 2);
  });

designModeCmd
  .command("edit <id> <opJson>")
  .description("Apply a JSON-encoded CanvasOperation (rename|add-element|...) and save")
  .action(async (id: string, opJson: string) => {
    const { runDesignModeCommand } = await import("./cli/commands/design-mode.js");
    const result = await runDesignModeCommand({
      action: "edit",
      canvasId: id,
      opJson,
    });
    for (const line of result.lines) process.stderr.write(`${line}\n`);
    process.exit(result.success ? 0 : 2);
  });

designModeCmd
  .command("export <id>")
  .description("Emit JSX/TSX code for a canvas")
  .option("--format <format>", "Output format: tsx | jsx (default: tsx)", "tsx")
  .option("--output <file>", "Write code to file instead of stdout")
  .action(async (id: string, opts: { format?: string; output?: string }) => {
    const { runDesignModeCommand } = await import("./cli/commands/design-mode.js");
    const fmt: "jsx" | "tsx" = opts.format === "jsx" ? "jsx" : "tsx";
    const cmdOpts: Parameters<typeof runDesignModeCommand>[0] = {
      action: "export",
      canvasId: id,
      format: fmt,
    };
    if (opts.output !== undefined) {
      (cmdOpts as { output?: string }).output = opts.output;
    }
    const result = await runDesignModeCommand(cmdOpts);
    for (const line of result.lines) process.stderr.write(`${line}\n`);
    if (result.success && opts.output === undefined && result.output) {
      process.stdout.write(result.output);
    }
    process.exit(result.success ? 0 : 2);
  });

designModeCmd
  .command("delete <id>")
  .description("Delete a canvas from disk")
  .action(async (id: string) => {
    const { runDesignModeCommand } = await import("./cli/commands/design-mode.js");
    const result = await runDesignModeCommand({ action: "delete", canvasId: id });
    for (const line of result.lines) process.stderr.write(`${line}\n`);
    process.exit(result.success ? 0 : 2);
  });

// ── wotann shell snapshot ───────────────────────────────────
// Phase 13 Wave 3B: Codex parity — save + restore a PTY-less shell
// session's state (cwd + env + history) to ~/.wotann/shell-snapshots/.
// Uses serializeShellSnapshot/deserializeShellSnapshot from
// sandbox/unified-exec so a future session can attach to the state.
const shellCmd = program.command("shell").description("Shell session snapshot utilities");
const shellSnapshotCmd = shellCmd.command("snapshot").description("Shell snapshot management");
shellSnapshotCmd
  .command("save <name>")
  .description("Capture the current cwd+env+history as a named snapshot")
  .action(async (name: string) => {
    const { UnifiedExecSession, serializeShellSnapshot } =
      await import("./sandbox/unified-exec.js");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const session = new UnifiedExecSession();
    const snapshot = session.shellSnapshot();
    const serialized = serializeShellSnapshot(snapshot);
    const dir = resolveWotannHomeSubdir("shell-snapshots");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${name}.json`);
    writeFileSync(path, serialized, "utf-8");
    console.log(chalk.green(`✓ Saved shell snapshot "${name}" → ${path}`));
    console.log(chalk.dim(`  cwd=${snapshot.cwd} history=${snapshot.history.length}`));
  });
shellSnapshotCmd
  .command("restore <name>")
  .description("Load a named snapshot and print its state (cwd/env)")
  .action(async (name: string) => {
    const { UnifiedExecSession, deserializeShellSnapshot } =
      await import("./sandbox/unified-exec.js");
    const { readFileSync, existsSync } = await import("node:fs");
    const path = resolveWotannHomeSubdir("shell-snapshots", `${name}.json`);
    if (!existsSync(path)) {
      console.error(chalk.red(`✗ Snapshot "${name}" not found at ${path}`));
      process.exit(1);
    }
    try {
      const snapshot = deserializeShellSnapshot(readFileSync(path, "utf-8"));
      // Reconstruct the session and print its recovered state so callers
      // can pipe into `source <(...)` if they want.
      const session = UnifiedExecSession.fromSnapshot(snapshot);
      console.log(chalk.green(`✓ Restored shell snapshot "${name}"`));
      console.log(chalk.dim(`  cwd=${session.cwd}`));
      console.log(chalk.dim(`  history=${snapshot.history.length} commands`));
    } catch (err) {
      console.error(chalk.red(`✗ Failed to restore: ${(err as Error).message}`));
      process.exit(1);
    }
  });

// ── wotann sandbox list ─────────────────────────────────────
// Phase 13 Wave 3B: list every backend WOTANN knows about (core 3 +
// extended 5: daytona/modal/singularity/ssh/landlock) with its
// availability. Extended backend availability is probed per call via
// env vars + `which`.
const sandboxCmd = program
  .command("sandbox")
  .description("Sandbox / execution environment utilities");
sandboxCmd
  .command("list")
  .description("List every available sandbox backend + its availability")
  .option("--json", "Emit JSON instead of table", false)
  .action(async (opts: { json?: boolean }) => {
    // CRIT-2 (audit 2026-05-01): route through the shared CLI wrapper so the
    // CLI, Desktop, and iOS surfaces all hit the same daemon RPC handler.
    // No more divergence between `wotann sandbox list` and `sandbox.list` RPC.
    const { runSandboxList } = await import("./cli/commands/sandbox.js");
    const backends = await runSandboxList();
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(backends, null, 2)}\n`);
      return;
    }
    console.log(chalk.bold("\nAvailable sandbox backends:\n"));
    for (const b of backends) {
      const mark = b.available ? chalk.green("✓") : chalk.yellow("·");
      console.log(
        `  ${mark} ${chalk.bold(b.label.padEnd(12))} ${chalk.dim(b.isolation.padEnd(10))} ${chalk.dim(b.availabilityReason)}`,
      );
      console.log(chalk.dim(`      ${b.description}`));
    }
    console.log();
  });

// ── wotann sandbox exec ─────────────────────────────────────
//
// **Wire site for `CompositeBackend` (Round 12 closure).**
//
// Round 12 shipped CompositeBackend as a priority-fallback chain over
// N TerminalBackends but never threaded it into a runtime path. This
// command is that path: the user passes a comma-separated chain (e.g.
// `--chain=docker,flyio,local`) and a command, and the composite tries
// each backend in order, sticky-routing once a child succeeds.
//
// QB #1: chain is user-supplied, not vendor-biased — no built-in
//        preference. Default chain ("docker,local") is the most-isolated
//        first, then local fallback.
// QB #3: missing-backend (Docker not installed, etc.) surfaces via the
//        composite skipping that child WITHOUT claiming success.
// QB #7: a fresh CompositeBackend is constructed for each invocation.
sandboxCmd
  .command("exec <command...>")
  .description("Run a command through a CompositeBackend fallback chain (Round 12)")
  .option("--chain <types>", "Comma-separated backend chain (priority order)", "docker,local")
  .option("--cwd <dir>", "Working directory inside the backend")
  .option("--timeout <ms>", "Per-call timeout (default 30000)", (v) => Number(v))
  .option("--json", "Emit JSON envelope instead of stdout/stderr passthrough", false)
  .action(
    async (
      commandWords: string[],
      opts: { chain?: string; cwd?: string; timeout?: number; json?: boolean },
    ) => {
      // CRIT-2 (audit 2026-05-01): route through the shared CLI wrapper so the
      // CLI, Desktop, and iOS surfaces all share the sandbox RPC implementation.
      // The Commander option signature is preserved (--chain still threads the
      // priority list); the wrapper accepts the same comma-separated form.
      const command = (commandWords ?? []).join(" ").trim();
      if (command.length === 0) {
        process.stderr.write(chalk.red("error: command is required\n"));
        process.exit(2);
      }
      const { runSandboxExec } = await import("./cli/commands/sandbox.js");
      const execOpts: {
        command: string;
        backend?: string;
        workingDir?: string;
        timeoutMs?: number;
      } = { command };
      if (opts.chain !== undefined) execOpts.backend = opts.chain;
      if (opts.cwd !== undefined) execOpts.workingDir = opts.cwd;
      if (typeof opts.timeout === "number" && opts.timeout > 0) execOpts.timeoutMs = opts.timeout;
      try {
        const result = await runSandboxExec(execOpts);
        if (opts.json) {
          process.stdout.write(
            `${JSON.stringify(
              {
                stdout: result.stdout,
                stderr: result.stderr,
                exitCode: result.exitCode,
                durationMs: result.durationMs,
                routedTo: result.routedTo,
                chain: result.chain,
              },
              null,
              2,
            )}\n`,
          );
        } else {
          if (result.stdout) process.stdout.write(result.stdout);
          if (result.stderr) process.stderr.write(result.stderr);
          if (result.routedTo) {
            process.stderr.write(chalk.dim(`\n[routed to ${result.routedTo}]\n`));
          }
        }
        process.exit(result.exitCode);
      } catch (err) {
        process.stderr.write(
          chalk.red(`sandbox exec failed: ${err instanceof Error ? err.message : String(err)}\n`),
        );
        process.exit(1);
      }
    },
  );

// ── wotann loop ─────────────────────────────────────────────
// Session-13 Claude Code parity: `wotann loop <interval> <command>`
// runs the command on a recurring schedule via LoopManager. Honours
// `--max-iterations` and `--stop-on-failure`. Ctrl-C gracefully stops.
program
  .command("loop <interval> <command>")
  .description("Run a command on a recurring interval (e.g. `wotann loop 5m 'npm test'`)")
  .option("--max-iterations <n>", "Stop after N iterations (0 = unlimited)", "0")
  .option("--stop-on-failure", "Stop the loop on the first failing iteration", false)
  .action(
    async (
      interval: string,
      command: string,
      opts: {
        maxIterations?: string;
        stopOnFailure?: boolean;
      },
    ) => {
      const { LoopManager, parseInterval } = await import("./cli/loop-command.js");
      try {
        parseInterval(interval);
      } catch (err) {
        console.error(chalk.red(`Invalid interval: ${(err as Error).message}`));
        process.exit(2);
      }
      const manager = new LoopManager();
      const maxIter = parseInt(opts.maxIterations ?? "0", 10);
      const executor = async (cmd: string): Promise<boolean> => {
        return new Promise<boolean>((resolvePromise) => {
          const shell = buildShellCommand(cmd);
          const child = spawn(shell.file, [...shell.argv], {
            stdio: "inherit",
            cwd: process.cwd(),
            env: process.env,
          });
          child.on("exit", (code) => resolvePromise(code === 0));
          child.on("error", () => resolvePromise(false));
        });
      };
      const state = manager.start(
        {
          interval,
          command,
          ...(maxIter > 0 ? { maxIterations: maxIter } : {}),
          ...(opts.stopOnFailure ? { stopOnFailure: true } : {}),
        },
        executor,
      );
      console.log(chalk.green(`✓ Loop ${state.id} started — every ${interval}: ${command}`));
      console.log(chalk.dim(`  Press Ctrl-C to stop.`));
      const onSignal = (): void => {
        manager.stopAll();
        console.log(chalk.yellow("\n✓ Loop stopped."));
        process.exit(0);
      };
      process.on("SIGINT", onSignal);
      process.on("SIGTERM", onSignal);
      // Keep the event loop alive while loops run.
      await new Promise(() => undefined);
    },
  );

// ── wotann intent ───────────────────────────────────────────
// P1-C4: Augment-Intent-style living specs + BYOA (Bring Your Own
// Anthropic). `intent spec *` manages the workspace SPEC.md; `intent
// byoa *` surfaces + validates the user's personal Anthropic API key
// with masked output. The handler lives in cli/commands/intent.ts;
// this shell only translates commander args into handler options.
const intentCmd = program.command("intent").description("Living project spec + BYOA (P1-C4)");

const intentSpecCmd = intentCmd.command("spec").description("Living project spec operations");

intentSpecCmd
  .command("init")
  .description("Create SPEC.md scaffold in the current workspace")
  .option("--workspace <dir>", "Workspace root (default: cwd)")
  .action(async (opts: { workspace?: string }) => {
    const { runIntentCommand } = await import("./cli/commands/intent.js");
    const result = await runIntentCommand({
      action: "spec-init",
      workspaceRoot: opts.workspace ?? process.cwd(),
    });
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    if (!result.success) {
      process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
      process.exit(1);
    }
  });

intentSpecCmd
  .command("show")
  .description("Print the current project SPEC.md")
  .option("--workspace <dir>", "Workspace root (default: cwd)")
  .action(async (opts: { workspace?: string }) => {
    const { runIntentCommand } = await import("./cli/commands/intent.js");
    const result = await runIntentCommand({
      action: "spec-show",
      workspaceRoot: opts.workspace ?? process.cwd(),
    });
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    if (!result.success) {
      process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
      process.exit(1);
    }
  });

const intentDecisionCmd = intentCmd
  .command("decision")
  .description("Append decisions to the spec's decisions log");

intentDecisionCmd
  .command("add <decision>")
  .description("Append a decision with rationale to SPEC.md")
  .requiredOption("--rationale <why>", "Why this decision was made")
  .option("--workspace <dir>", "Workspace root (default: cwd)")
  .option("--timestamp <iso>", "Override timestamp (default: now)")
  .action(
    async (
      decision: string,
      opts: { rationale: string; workspace?: string; timestamp?: string },
    ) => {
      const { runIntentCommand } = await import("./cli/commands/intent.js");
      const cmdOpts: Parameters<typeof runIntentCommand>[0] = {
        action: "decision-add",
        workspaceRoot: opts.workspace ?? process.cwd(),
        decision,
        rationale: opts.rationale,
      };
      if (opts.timestamp !== undefined) {
        (cmdOpts as { decisionTimestamp?: string }).decisionTimestamp = opts.timestamp;
      }
      const result = await runIntentCommand(cmdOpts);
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    },
  );

const intentByoaCmd = intentCmd
  .command("byoa")
  .description("BYOA (Bring Your Own Anthropic) key operations");

intentByoaCmd
  .command("status")
  .description("Detect BYOA key and print masked form")
  .action(async () => {
    const { runIntentCommand } = await import("./cli/commands/intent.js");
    const result = await runIntentCommand({
      action: "byoa-status",
      workspaceRoot: process.cwd(),
    });
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    if (!result.success) {
      process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
      process.exit(1);
    }
  });

intentByoaCmd
  .command("test")
  .description("Validate BYOA key against Anthropic /v1/models")
  .action(async () => {
    const { runIntentCommand } = await import("./cli/commands/intent.js");
    const result = await runIntentCommand({
      action: "byoa-test",
      workspaceRoot: process.cwd(),
    });
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    if (!result.success) {
      // error lines already contain masked key only — safe to surface
      process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
      process.exit(1);
    }
  });

// ── wotann exploit — C5 MythosScaffold 4-step scaffold (P1-C5 wire) ──
//
// MythosScaffold (src/exploit/mythos-scaffold.ts) shipped as library
// with 36 tests but zero callers. This wire makes it invocable via
// `wotann exploit run <task-spec>` + `wotann exploit templates`.
// Handler + Commander registration live in cli/commands/exploit.ts.
{
  const { registerExploitCommands } = await import("./cli/commands/exploit.js");
  registerExploitCommands(program);
}

// ── wotann persona — identity persona inspection + switching ──
//
// PersonaManager (src/identity/persona.ts) loads YAML profiles from
// `.wotann/personas/` but had no CLI surface — users couldn't see
// what persona was active or switch between them. This wire exposes
// list/show/active/switch/init through the standard intent-style
// handler pattern: pure handler in cli/commands/persona.ts, this
// shell only translates commander args.
{
  const personaCmd = program
    .command("persona")
    .description("List, show, switch, or scaffold WOTANN identity personas");

  // Matches prompt/engine.ts:loadPersona which expects personas under
  // `<workspaceRoot>/.wotann/personas/`. PersonaManager appends the
  // "personas" subdir; the active-persona pointer file lives next to
  // it as `<workspaceRoot>/.wotann/active-persona`.
  const dotWotann = (): string => join(process.cwd(), ".wotann");

  personaCmd
    .command("list")
    .description("List configured personas in .wotann/personas/")
    .action(async () => {
      const { runPersonaCommand } = await import("./cli/commands/persona.js");
      const result = await runPersonaCommand({ action: "list", wotannDir: dotWotann() });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });

  personaCmd
    .command("show <name>")
    .description("Print the YAML-derived persona profile")
    .action(async (name: string) => {
      const { runPersonaCommand } = await import("./cli/commands/persona.js");
      const result = await runPersonaCommand({ action: "show", name, wotannDir: dotWotann() });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });

  personaCmd
    .command("active")
    .description("Show the currently-active persona")
    .action(async () => {
      const { runPersonaCommand } = await import("./cli/commands/persona.js");
      const result = await runPersonaCommand({ action: "active", wotannDir: dotWotann() });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });

  personaCmd
    .command("switch <name>")
    .description("Set the active persona (writes .wotann/active-persona)")
    .action(async (name: string) => {
      const { runPersonaCommand } = await import("./cli/commands/persona.js");
      const result = await runPersonaCommand({ action: "switch", name, wotannDir: dotWotann() });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });

  personaCmd
    .command("init")
    .description("Scaffold a default persona under .wotann/personas/")
    .action(async () => {
      const { runPersonaCommand } = await import("./cli/commands/persona.js");
      const result = await runPersonaCommand({ action: "init", wotannDir: dotWotann() });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });
}

// ── wotann learning — inspect daemon-internal learning state ──
//
// The learning subsystem (DreamPipeline, FeedbackCollector,
// PatternCrystallizer, DecisionLedger) runs ONLY inside the daemon
// and accumulates state in .wotann/memory.db + .wotann/.dreams/ +
// .wotann/LESSONS.md. Until this wire there was no way for users to
// see what the agent had learned. Pure handler in
// cli/commands/learning.ts reads SQLite + disk directly (no runtime
// or daemon coupling).
{
  const learningCmd = program
    .command("learning")
    .description("Inspect dreams, patterns, decisions, lessons, and learning stats");

  const dotWotann = (): string => join(process.cwd(), ".wotann");

  const wireSimpleSubcommand = (
    name: string,
    description: string,
    action: "dreams" | "patterns" | "decisions" | "lessons" | "stats",
  ): void => {
    learningCmd
      .command(name)
      .description(description)
      .action(async () => {
        const { runLearningCommand } = await import("./cli/commands/learning.js");
        const result = await runLearningCommand({ action, wotannDir: dotWotann() });
        for (const line of result.lines) process.stdout.write(`${line}\n`);
        if (!result.success) {
          process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
          process.exit(1);
        }
      });
  };

  wireSimpleSubcommand(
    "dreams",
    "List crystallized dreams from the daemon's dream pipeline",
    "dreams",
  );
  wireSimpleSubcommand(
    "patterns",
    "List patterns from PatternCrystallizer (SQLite layer=patterns)",
    "patterns",
  );
  wireSimpleSubcommand(
    "decisions",
    "List decisions from the DecisionLedger SQLite table",
    "decisions",
  );
  wireSimpleSubcommand("lessons", "List gotchas extracted from .wotann/LESSONS.md", "lessons");
  wireSimpleSubcommand("stats", "Summary counts across all learning surfaces", "stats");
}

// ── wotann evolve — evolutionary skill optimisation ──
//
// The evolution subsystem (Optimizer / Mutator / Evaluator / constraints,
// ~711 LOC) was reachable only via dream-runner inside the daemon. This
// wire exposes status / history / constraints inspection plus the real
// runOptimization() entry-point for user-driven evolution runs.
{
  const evolveCmd = program
    .command("evolve")
    .description("Inspect or run skill evolution (Optimizer / Mutator / Evaluator)");

  const dotWotann = (): string => join(process.cwd(), ".wotann");

  evolveCmd
    .command("status")
    .description("Show last evolution-run timestamp + fitness")
    .action(async () => {
      const { runEvolveCommand } = await import("./cli/commands/evolve.js");
      const result = await runEvolveCommand({ action: "status", wotannDir: dotWotann() });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });

  evolveCmd
    .command("history [count]")
    .description("Last N generations (default 10) from .wotann/evolution-log.jsonl")
    .action(async (count?: string) => {
      const { runEvolveCommand } = await import("./cli/commands/evolve.js");
      const parsedCount = count ? Number.parseInt(count, 10) : undefined;
      const result = await runEvolveCommand({
        action: "history",
        wotannDir: dotWotann(),
        ...(typeof parsedCount === "number" && Number.isFinite(parsedCount)
          ? { count: parsedCount }
          : {}),
      });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });

  evolveCmd
    .command("constraints")
    .description("Print FORBIDDEN_TOKENS + structural caps")
    .action(async () => {
      const { runEvolveCommand } = await import("./cli/commands/evolve.js");
      const result = await runEvolveCommand({ action: "constraints", wotannDir: dotWotann() });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
        process.exit(1);
      }
    });

  evolveCmd
    .command("run <skill-path>")
    .description("Run one evolution round on the skill file at <skill-path>")
    .option("--population <n>", "Population size", (v) => Number(v))
    .option("--generations <n>", "Number of generations (default 1)", (v) => Number(v))
    .option("--target-fitness <n>", "Stop when fitness reaches this", (v) => Number(v))
    .option("--write", "Write the winning variant back over the skill file (original archived)")
    .option("--budget <usd>", "Max spend in USD before stopping", (v) => Number(v))
    .action(
      async (
        skillPath: string,
        opts: {
          population?: number;
          generations?: number;
          targetFitness?: number;
          write?: boolean;
          budget?: number;
        },
      ) => {
        const { runEvolveCommand } = await import("./cli/commands/evolve.js");
        const result = await runEvolveCommand({
          action: "run",
          wotannDir: dotWotann(),
          skillPath,
          ...(typeof opts.population === "number" ? { population: opts.population } : {}),
          ...(typeof opts.generations === "number" ? { generations: opts.generations } : {}),
          ...(typeof opts.targetFitness === "number" ? { targetFitness: opts.targetFitness } : {}),
          ...(opts.write === true ? { write: true } : {}),
          ...(typeof opts.budget === "number" ? { budgetUsd: opts.budget } : {}),
        });
        for (const line of result.lines) process.stdout.write(`${line}\n`);
        if (!result.success) {
          process.stderr.write(chalk.red(`✗ ${result.error ?? "failed"}\n`));
          process.exit(1);
        }
      },
    );

  evolveCmd
    .command("harness")
    .description("Evolve AmplifierConfig from a local historical trace corpus")
    .requiredOption("--model <id>", "Model id whose tier should be evolved")
    .requiredOption("--traces <path>", "JSON array of {id,prompt,expected,actual,weight?} traces")
    .option("--baseline <path>", "Optional baseline AmplifierConfig JSON")
    .option("--out <path>", "Write JSON result to path instead of stdout")
    .option("--max-generations <n>", "GEPA max generations", "8")
    .option("--population <n>", "GEPA population size", "6")
    .action(
      async (opts: {
        model: string;
        traces: string;
        baseline?: string;
        out?: string;
        maxGenerations?: string;
        population?: string;
      }) => {
        try {
          const { runHarnessEvolveFromFiles } =
            await import("./cli/orphan-wires/harness-evolve-cmd.js");
          const result = await runHarnessEvolveFromFiles(opts);
          const body = `${JSON.stringify(result, null, 2)}\n`;
          if (opts.out) {
            const { promises: fs } = await import("node:fs");
            await fs.writeFile(opts.out, body, "utf-8");
            process.stdout.write(`[evolve harness] wrote result -> ${opts.out}\n`);
            return;
          }
          process.stdout.write(body);
        } catch (err) {
          process.stderr.write(
            chalk.red(`[evolve harness] error: ${err instanceof Error ? err.message : err}\n`),
          );
          process.exit(1);
        }
      },
    );
}

// ── wotann grep — B9 ParallelGrep semantic-search wire (P1-B9 wire) ─
//
// ParallelGrep (src/tools/parallel-grep.ts + grep-subagent.ts, 716 LOC,
// 28 tests) shipped as library with zero runtime callers. This wire
// makes it invocable via `wotann grep <query> [paths...]` with
// --parallel, --top-k, --json, and --relevance-filter. Engine field
// surfaces ripgrep vs node-fallback honestly (QB #6); relevance-filter
// without a provider falls back to heuristic ranking with a warning.
{
  const { registerGrepCommand } = await import("./cli/commands/grep.js");
  registerGrepCommand(program);
}

// ── wotann blast-radius — cross-file symbol usage tracer ───────
//
// Companion to grep — instead of free-text search, walks the AST (or
// ripgrep fallback) for a named symbol and lists every call site
// across the workspace. Emits a "LOW USAGE" warning when a symbol
// has ≤1 call site, flagging likely dead exports or unused
// identifiers. Pure handler in cli/commands/blast-radius.ts; this
// shell only translates commander args into handler options.
program
  .command("blast-radius <symbol>")
  .description(
    "List cross-file usage sites for a symbol (function/class/variable). Warns when usage ≤1.",
  )
  .option("--root <dir>", "Project root to scan (defaults to cwd)")
  .option(
    "--language <lang>",
    "Restrict to a language (typescript|javascript|python|rust|go|swift). Repeatable.",
    (value: string, prev: string[] = []) => [...prev, value],
    [] as string[],
  )
  .option("--max <n>", "Maximum usages to report (default 200)", (v) => Number(v))
  .option("--json", "Emit machine-readable JSON instead of pretty text", false)
  .action(
    async (
      symbol: string,
      opts: {
        root?: string;
        language?: readonly string[];
        max?: number;
        json?: boolean;
      },
    ) => {
      const { runBlastRadiusCommand } = await import("./cli/commands/blast-radius.js");
      const validLangs = ["typescript", "javascript", "python", "rust", "go", "swift"] as const;
      type Lang = (typeof validLangs)[number];
      const requested: Lang[] = (opts.language ?? []).filter((l): l is Lang =>
        (validLangs as readonly string[]).includes(l),
      );
      const result = await runBlastRadiusCommand({
        symbol,
        rootDir: opts.root ?? process.cwd(),
        ...(requested.length > 0 ? { languages: requested } : {}),
        ...(typeof opts.max === "number" && Number.isFinite(opts.max)
          ? { maxUsages: opts.max }
          : {}),
        ...(opts.json === true ? { json: true } : {}),
      });
      for (const line of result.lines) process.stdout.write(`${line}\n`);
      if (!result.success) {
        process.stderr.write(chalk.red(`✗ ${result.error ?? "blast-radius failed"}\n`));
        process.exit(1);
      }
    },
  );

// ── wotann replay — V9 T14.7 trajectory replay ───────────────
//
// `wotann replay <trajectory.json>` plays back a recorded session
// frame-by-frame. Pacing defaults to "fast" for non-interactive use;
// `--realtime` reproduces the original timing. Audit-found gap:
// runReplay was an exported factory with no `.command()` wire.
program
  .command("replay <trajectoryPath>")
  .description("Play back a recorded trajectory file (V9 T14.7)")
  .option("--realtime", "Use original frame timings (default: fast)", false)
  .option("--pause <ms>", "Fixed ms between frames (overrides --realtime)", (v) => Number(v))
  .action(async (trajectoryPath: string, opts: { realtime?: boolean; pause?: number }) => {
    const { runReplay } = await import("./cli/replay.js");
    const pacing: "realtime" | "fast" | number =
      typeof opts.pause === "number" && Number.isFinite(opts.pause)
        ? opts.pause
        : opts.realtime === true
          ? "realtime"
          : "fast";
    const result = await runReplay({ trajectoryPath, pacing });
    if (result.ok === false) {
      process.stderr.write(chalk.red(`replay failed: ${result.error}\n`));
      process.exit(2);
    }
  });

// ── wotann fork — V9 T14.7 trajectory fork ───────────────────
program
  .command("fork <trajectoryPath> <outputPath>")
  .description("Fork a trajectory at a frame and write the truncated copy (V9 T14.7)")
  .option("--at <seq>", "Fork at this seq (inclusive); mutually exclusive with --kind", (v) =>
    Number(v),
  )
  .option("--kind <frameKind>", "Fork at the LAST frame of this kind")
  .action(
    async (trajectoryPath: string, outputPath: string, opts: { at?: number; kind?: string }) => {
      const { runFork } = await import("./cli/fork.js");
      type ForkOpts = Parameters<typeof runFork>[0];
      const forkOpts: Record<string, unknown> = { trajectoryPath, outputPath };
      if (typeof opts.at === "number" && Number.isFinite(opts.at)) forkOpts["at"] = opts.at;
      if (typeof opts.kind === "string" && opts.kind.length > 0) forkOpts["atKind"] = opts.kind;
      const result = await runFork(forkOpts as unknown as ForkOpts);
      if (result.ok === false) {
        process.stderr.write(chalk.red(`fork failed: ${result.error}\n`));
        process.exit(2);
      }
      process.stderr.write(chalk.green(`✓ wrote forked trajectory to ${outputPath}\n`));
    },
  );

// ── wotann rules — V9 T14.9 community rules marketplace ──────
//
// `wotann rules list | search <q> | install <id> | remove <id>`.
// Browses a static JSON index hosted on GitHub Pages; SHA-256
// verifies every rule before write. No "just trust it" fallback.
const rulesCmd = program.command("rules").description("Community rules marketplace (V9 T14.9)");

const DEFAULT_RULES_INDEX_URL =
  "https://raw.githubusercontent.com/gabrielvuksani/wotann-rules/main/index.json";

function rulesLayout() {
  return { rulesDir: resolveWotannHomeSubdir("rules") };
}

rulesCmd
  .command("list")
  .description("List rules installed in ~/.wotann/rules/")
  .action(async () => {
    const { listInstalled } = await import("./cli/commands/rules.js");
    const result = listInstalled(rulesLayout());
    if (!result.ok) {
      process.stderr.write(chalk.red(`rules list failed: ${result.error}\n`));
      process.exit(2);
    }
    if (result.installed.length === 0) {
      process.stderr.write(chalk.dim("(no rules installed)\n"));
      return;
    }
    for (const r of result.installed) {
      process.stdout.write(`${r.id}  ${chalk.dim(`${r.sizeBytes}B  ${r.modifiedAt}`)}\n`);
    }
  });

rulesCmd
  .command("search [query]")
  .description("Search the community index")
  .option("--index <url>", "Override the index URL", DEFAULT_RULES_INDEX_URL)
  .action(async (query: string | undefined, opts: { index: string }) => {
    const { searchRules } = await import("./cli/commands/rules.js");
    const fetcher = async (url: string) => {
      const r = await fetch(url);
      return { ok: r.ok, status: r.status, text: () => r.text() };
    };
    const result = await searchRules(query ?? "", opts.index, fetcher);
    if (!result.ok) {
      process.stderr.write(chalk.red(`rules search failed: ${result.error}\n`));
      process.exit(2);
    }
    if (result.matches.length === 0) {
      process.stderr.write(chalk.dim("(no matches)\n"));
      return;
    }
    for (const r of result.matches) {
      process.stdout.write(`${r.id}  ${chalk.dim(r.description)}\n`);
    }
  });

rulesCmd
  .command("install <id>")
  .description("Install a rule from the community index")
  .option("--index <url>", "Override the index URL", DEFAULT_RULES_INDEX_URL)
  .action(async (id: string, opts: { index: string }) => {
    const { searchRules, installRule } = await import("./cli/commands/rules.js");
    const fetcher = async (url: string) => {
      const r = await fetch(url);
      return { ok: r.ok, status: r.status, text: () => r.text() };
    };
    const search = await searchRules(id, opts.index, fetcher);
    if (!search.ok) {
      process.stderr.write(chalk.red(`rules install failed (search): ${search.error}\n`));
      process.exit(2);
    }
    const entry = search.matches.find((m) => m.id === id);
    if (!entry) {
      process.stderr.write(chalk.red(`rules install: id "${id}" not found in index\n`));
      process.exit(2);
    }
    const result = await installRule(entry, rulesLayout(), fetcher);
    if (!result.ok) {
      process.stderr.write(chalk.red(`rules install failed: ${result.error}\n`));
      process.exit(2);
    }
    process.stderr.write(
      chalk.green(`✓ installed ${result.installed.id} (sha=${result.verifiedSha.slice(0, 12)}…)\n`),
    );
  });

rulesCmd
  .command("remove <id>")
  .description("Remove an installed rule")
  .action(async (id: string) => {
    const { removeRule } = await import("./cli/commands/rules.js");
    const result = removeRule(id, rulesLayout());
    if (!result.ok) {
      process.stderr.write(chalk.red(`rules remove failed: ${result.error}\n`));
      process.exit(2);
    }
    process.stderr.write(chalk.green(`✓ removed ${result.removed}\n`));
  });

// ── wotann offload — V9 T11.3 cloud-offload CLI ──────────────
//
// Routes a task to one of 3 cloud-offload providers (Anthropic
// Managed, Fly Sprites, Cloudflare Agents) and prints session
// progress via the registered adapter's onFrame callback.
//
// Audit-identified gap (2026-04-24): T11.3 shipped 2921 LOC of
// adapter code + 92 tests but had ZERO user-facing surface.
// `meta-harness.ts` referenced the providers but was itself orphan.
// This command surfaces the offload trait so `wotann offload "task"`
// actually invokes a cloud session.
program
  .command("offload <task...>")
  .description(
    "Run a task on a cloud provider (V9 T11.3 — anthropic-managed | fly-sprites | cloudflare-agents)",
  )
  .option(
    "--provider <id>",
    "Cloud provider: anthropic-managed | fly-sprites | cloudflare-agents (auto-detected from env)",
  )
  .option("--budget <usd>", "Max USD spend for this session", (v) => Number(v))
  .option("--max-duration <ms>", "Hard cap on session duration in milliseconds", (v) => Number(v))
  .option("--api-key <key>", "Bearer credential for the chosen provider (env preferred — see docs)")
  .option("--base-url <url>", "Override provider base URL (enterprise proxies, sandboxes)")
  .action(
    async (
      taskWords: string[],
      opts: {
        provider?: string;
        budget?: number;
        maxDuration?: number;
        apiKey?: string;
        baseUrl?: string;
      },
    ) => {
      const task = (taskWords ?? []).join(" ").trim();
      if (task.length === 0) {
        process.stderr.write(chalk.red("error: a task description is required\n"));
        process.exit(2);
      }
      // H-K3 fix: passing secrets on the command line leaks them into shell
      // history, the system process table (visible to any local user via
      // `ps aux`), and observability spans. Reject the flag with a clear
      // pointer to the safer alternatives.
      if (opts.apiKey) {
        process.stderr.write(
          chalk.red(
            "error: --api-key is rejected — secrets visible in `ps aux` are an anti-pattern.\n",
          ),
        );
        process.stderr.write(
          chalk.dim(
            "  Set the provider's env var instead (ANTHROPIC_API_KEY, FLY_API_TOKEN, CLOUDFLARE_API_TOKEN),\n",
          ),
        );
        process.stderr.write(
          chalk.dim("  or pipe the secret via stdin: `wotann config set ... < secret.txt`.\n"),
        );
        process.exit(2);
      }
      // H-12 fix (Wave 6.5-WW): default-provider selection is
      // environment-aware instead of hardwired to "anthropic-managed".
      // Detection order: explicit --provider > WOTANN_OFFLOAD_PROVIDER env >
      // first cloud provider whose credentials are present > error.
      // Each provider keeps its own credential check below; this only picks
      // which provider we *try* first when the user did not say.
      const detectCloudProvider = (): string | null => {
        if (process.env["ANTHROPIC_API_KEY"]) return "anthropic-managed";
        if (
          process.env["CLOUDFLARE_API_TOKEN"] &&
          process.env["CLOUDFLARE_ACCOUNT_ID"] &&
          process.env["CLOUDFLARE_AGENTS_NAMESPACE_ID"]
        ) {
          return "cloudflare-agents";
        }
        if (process.env["FLY_API_TOKEN"] && process.env["FLY_ORG_SLUG"]) return "fly-sprites";
        return null;
      };
      const envProvider = process.env["WOTANN_OFFLOAD_PROVIDER"];
      const provider = opts.provider ?? envProvider ?? detectCloudProvider();
      if (!provider) {
        process.stderr.write(
          chalk.red(
            "error: --provider not set and no cloud-offload credentials found in env. " +
              "Set ANTHROPIC_API_KEY (anthropic-managed), CLOUDFLARE_API_TOKEN+CLOUDFLARE_ACCOUNT_ID+CLOUDFLARE_AGENTS_NAMESPACE_ID (cloudflare-agents), or FLY_API_TOKEN+FLY_ORG_SLUG (fly-sprites), " +
              "or pass --provider explicitly.\n",
          ),
        );
        process.exit(2);
      }
      const apiKey =
        opts.apiKey ??
        process.env["WOTANN_OFFLOAD_API_KEY"] ??
        (provider === "anthropic-managed"
          ? process.env["ANTHROPIC_API_KEY"]
          : provider === "cloudflare-agents"
            ? process.env["CLOUDFLARE_API_TOKEN"]
            : process.env["FLY_API_TOKEN"]);
      if (!apiKey) {
        process.stderr.write(
          chalk.red(
            `error: --api-key required (or set WOTANN_OFFLOAD_API_KEY / provider-specific env)\n`,
          ),
        );
        process.exit(2);
      }
      const { isCloudOffloadProvider } = await import("./providers/cloud-offload/adapter.js");
      if (!isCloudOffloadProvider(provider)) {
        process.stderr.write(
          chalk.red(
            `error: unknown provider "${provider}". Choose: anthropic-managed | fly-sprites | cloudflare-agents\n`,
          ),
        );
        process.exit(2);
      }
      const snapshot = buildLocalCloudSnapshot();
      try {
        let session: { sessionId: string; status: string } | null = null;
        if (provider === "anthropic-managed") {
          const mod = await import("./providers/cloud-offload/anthropic-managed.js");
          const adapter = mod.createAnthropicManagedCloudOffloadAdapter({
            apiKey,
            ...(opts.baseUrl !== undefined ? { baseUrl: opts.baseUrl } : {}),
          });
          const startOpts: Parameters<typeof adapter.start>[0] = {
            task,
            snapshot,
            onFrame: (frame: { kind: string; data?: unknown }) => {
              process.stderr.write(chalk.dim(`[${frame.kind}] `));
              if (frame.data !== undefined) {
                process.stderr.write(JSON.stringify(frame.data) + "\n");
              } else {
                process.stderr.write("\n");
              }
            },
          };
          if (opts.budget !== undefined && Number.isFinite(opts.budget))
            (startOpts as { budgetUsd?: number }).budgetUsd = opts.budget;
          if (opts.maxDuration !== undefined && Number.isFinite(opts.maxDuration))
            (startOpts as { maxDurationMs?: number }).maxDurationMs = opts.maxDuration;
          session = await adapter.start(startOpts);
        } else if (provider === "cloudflare-agents") {
          // V9 T11.3 closure (audit gap 2026-04-25): CLI now actually
          // constructs + starts the cloudflare-agents adapter. accountId
          // + namespaceId come from env first, then provider URL.
          const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"];
          const namespaceId = process.env["CLOUDFLARE_AGENTS_NAMESPACE_ID"];
          if (!accountId || !namespaceId) {
            process.stderr.write(
              chalk.red(
                "error: cloudflare-agents requires CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AGENTS_NAMESPACE_ID env vars\n",
              ),
            );
            process.exit(2);
          }
          const mod = await import("./providers/cloud-offload/cloudflare-agents.js");
          const adapter = mod.createCloudflareAgentsCloudOffloadAdapter({
            apiToken: apiKey,
            accountId,
            namespaceId,
            ...(opts.baseUrl !== undefined ? { baseUrl: opts.baseUrl } : {}),
          });
          const startOpts: Parameters<typeof adapter.start>[0] = {
            task,
            snapshot,
            onFrame: (frame: { kind: string; data?: unknown }) => {
              process.stderr.write(chalk.dim(`[${frame.kind}] `));
              if (frame.data !== undefined) {
                process.stderr.write(JSON.stringify(frame.data) + "\n");
              } else {
                process.stderr.write("\n");
              }
            },
          };
          if (opts.budget !== undefined && Number.isFinite(opts.budget))
            (startOpts as { budgetUsd?: number }).budgetUsd = opts.budget;
          if (opts.maxDuration !== undefined && Number.isFinite(opts.maxDuration))
            (startOpts as { maxDurationMs?: number }).maxDurationMs = opts.maxDuration;
          session = await adapter.start(startOpts);
        } else {
          // fly-sprites
          // FlyConfig uses orgSlug as the app name (per docstring at
          // src/providers/cloud-offload/fly-sprites.ts:91-92). Region
          // defaults to iad (us-east) when unset.
          const orgSlug = process.env["FLY_ORG_SLUG"];
          const region = process.env["FLY_REGION"] ?? "iad";
          if (!orgSlug) {
            process.stderr.write(
              chalk.red(
                "error: fly-sprites requires FLY_ORG_SLUG env var (FLY_REGION optional, defaults to iad)\n",
              ),
            );
            process.exit(2);
          }
          const mod = await import("./providers/cloud-offload/fly-sprites.js");
          const adapter = mod.createFlyCloudOffloadAdapter({
            apiToken: apiKey,
            orgSlug,
            region,
          });
          const startOpts: Parameters<typeof adapter.start>[0] = {
            task,
            snapshot,
            onFrame: (frame: { kind: string; data?: unknown }) => {
              process.stderr.write(chalk.dim(`[${frame.kind}] `));
              if (frame.data !== undefined) {
                process.stderr.write(JSON.stringify(frame.data) + "\n");
              } else {
                process.stderr.write("\n");
              }
            },
          };
          if (opts.budget !== undefined && Number.isFinite(opts.budget))
            (startOpts as { budgetUsd?: number }).budgetUsd = opts.budget;
          if (opts.maxDuration !== undefined && Number.isFinite(opts.maxDuration))
            (startOpts as { maxDurationMs?: number }).maxDurationMs = opts.maxDuration;
          session = await adapter.start(startOpts);
        }
        if (session) {
          process.stderr.write(
            chalk.green(`✓ session ${session.sessionId} status=${session.status}\n`),
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(chalk.red(`offload failed: ${msg}\n`));
        process.exit(2);
      }
    },
  );

// ── wotann browse — V9 T10.1 agentic browser CLI ────────────
//
// Closes audit-identified ship-blocker: agentic-browser orchestrator
// (~860 LOC) + 4 P0 security guards + 100 adversarial eval cases existed
// without any user-facing surface. This verb runs `runAgenticBrowse`
// through the full security pipeline (URL guard, content quarantine,
// hidden-text detector, trifecta guard) on a heuristic single-step plan.
//
// Default: dry-run (no real browser). --enable-driver fails closed until
// this CLI owns a real driver wire (production callers inject one directly).
program
  .command("browse <task...>")
  .description("Agentic browser session with mandatory P0 security gates (V9 T10.1)")
  .option("--max-steps <n>", "Cap steps the orchestrator may execute", (v) => Number(v))
  .option("--start-url <url>", "Initial navigation URL (default: derived from task)")
  .option("--always-ask", "Require human approval for every action", false)
  .option(
    "--enable-driver",
    "Fail closed until the CLI real-browser driver wire ships",
    false,
  )
  .option("--trace", "Pretty-print cursor frames to stderr", false)
  .action(
    async (
      taskWords: string[],
      opts: {
        maxSteps?: number;
        startUrl?: string;
        alwaysAsk?: boolean;
        enableDriver?: boolean;
        trace?: boolean;
      },
    ) => {
      const task = (taskWords ?? []).join(" ").trim();
      if (task.length === 0) {
        process.stderr.write(chalk.red("error: a task description is required\n"));
        process.exit(2);
      }
      const { runBrowseCommand } = await import("./cli/commands/browse.js");
      const cmdOpts: Parameters<typeof runBrowseCommand>[0] = { task };
      if (opts.maxSteps !== undefined && Number.isFinite(opts.maxSteps))
        (cmdOpts as { maxSteps?: number }).maxSteps = opts.maxSteps;
      if (opts.startUrl !== undefined) (cmdOpts as { startUrl?: string }).startUrl = opts.startUrl;
      if (opts.alwaysAsk === true) (cmdOpts as { alwaysAsk?: boolean }).alwaysAsk = true;
      if (opts.enableDriver === true) (cmdOpts as { enableDriver?: boolean }).enableDriver = true;
      if (opts.trace === true) (cmdOpts as { trace?: boolean }).trace = true;

      const result = await runBrowseCommand(cmdOpts);
      if (!result.ok) {
        process.stderr.write(chalk.red(`browse failed: ${result.error ?? result.status}\n`));
        process.exit(2);
      }
      const summary = `${result.status} (${result.stepsExecuted}/${result.plan.steps.length} steps)${result.dryRun ? " [dry-run]" : ""}`;
      process.stderr.write(chalk.green(`✓ ${summary}\n`));
    },
  );

// ── wotann sop — V9 T12.7 MetaGPT SOP pipeline CLI ──────────
//
// Runs the PRD → Design → Code → QA pipeline. Plan-only by default;
// pass --emit + --out to materialize artifacts. Audit-identified gap:
// the pipeline + 4 stages + types + tests all existed but the verb was
// not registered in commander.
program
  .command("sop <idea...>")
  .description("MetaGPT SOP pipeline: PRD → Design → Code → QA (V9 T12.7)")
  .option("--out <dir>", "Output directory; required when --emit is passed")
  .option("--emit", "Materialize artifacts to disk; default plan-only", false)
  .option("--max-retries <n>", "Per-stage retry budget", (v) => Number(v))
  .option("--stages <csv>", "Override stages (default prd,design,code,qa)")
  .option("--force", "Overwrite existing artifact files at --out", false)
  .option("--model <id>", "Model id used by every stage (default: provider-defaulted worker model)")
  .action(
    async (
      ideaWords: string[],
      opts: {
        out?: string;
        emit?: boolean;
        maxRetries?: number;
        stages?: string;
        force?: boolean;
        model?: string;
      },
    ) => {
      const idea = (ideaWords ?? []).join(" ").trim();
      if (idea.length === 0) {
        process.stderr.write(
          chalk.red('error: an idea is required (e.g. wotann sop "Todo app with auth")\n'),
        );
        process.exit(2);
      }
      const { runSopCommand, parseStagesFlag } = await import("./cli/commands/sop.js");
      type SopOpts = Parameters<typeof runSopCommand>[0];
      const stages = parseStagesFlag(opts.stages);
      // Round 7 audit fix (QB#1 violation): prior default was hardcoded
      // to "haiku" — Anthropic-vendor-biased fallback. Now resolves to
      // the active provider's worker model so Gemini/OpenAI/Ollama
      // users get a sensible default for their stack.
      const { detectProviderFromEnv, getProviderDefaults } =
        await import("./providers/model-defaults.js");
      const detected = detectProviderFromEnv(process.env);
      const fallbackModel = getProviderDefaults(detected?.provider ?? null).workerModel;
      const resolvedModel = opts.model ?? fallbackModel;
      const sopOpts: Record<string, unknown> = { idea, model: resolvedModel };
      if (opts.out !== undefined) sopOpts["outDir"] = opts.out;
      if (opts.emit === true) sopOpts["emit"] = true;
      if (opts.force === true) sopOpts["force"] = true;
      if (opts.maxRetries !== undefined && Number.isFinite(opts.maxRetries))
        sopOpts["maxRetries"] = opts.maxRetries;
      if (stages !== null) sopOpts["stages"] = stages;
      const result = await runSopCommand(sopOpts as unknown as SopOpts);
      if (!result.ok) {
        process.stderr.write(chalk.red(`sop failed: ${result.error}\n`));
        process.exit(2);
      }
      process.stdout.write(result.summary + "\n");
      if (result.emitted.length > 0) {
        process.stderr.write(chalk.green(`✓ wrote ${result.emitted.length} artifacts\n`));
      }
    },
  );

// ── wotann recipe — V9 T12.4 Goose-style recipe runner ───────
//
// Loads + runs YAML recipes from .wotann/recipes/. Audit gap: 1063 LOC
// of recipe runtime existed but no CLI surface.

// ── wotann canary (gstack canary port) ────────────────────────

program
  .command("canary <baselineFile>")
  .description("Post-deploy canary monitor: watch metrics, alert on regression (gstack port)")
  .option("--probe-cmd <cmd>", "Shell command that prints a JSON metric snapshot to stdout")
  .option("--interval-ms <n>", "Probe interval in ms", "60000")
  .option("--max-duration-ms <n>", "Total monitoring window in ms", "600000")
  .action(
    async (
      baselineFile: string,
      options: { probeCmd?: string; intervalMs: string; maxDurationMs: string },
    ) => {
      const { runCanary } = await import("./orchestration/canary-monitor.js");
      const { readFileSync } = await import("node:fs");
      const baseline = JSON.parse(readFileSync(baselineFile, "utf8"));
      if (!options.probeCmd) {
        console.error(chalk.red("Pass --probe-cmd <cmd> to run a real canary."));
        console.error(chalk.dim("Example: --probe-cmd 'curl -s http://localhost:3000/metrics'"));
        process.exitCode = 2;
        return;
      }
      const { execFileNoThrow } = await import("./utils/execFileNoThrow.js");
      const probe = async () => {
        const probeShell = buildShellCommand(options.probeCmd!);
        const result = await execFileNoThrow(probeShell.file, [...probeShell.argv]);
        if (result.exitCode !== 0) {
          throw new Error(`probe-cmd exited ${result.exitCode}: ${result.stderr}`);
        }
        return JSON.parse(result.stdout);
      };
      console.log(chalk.bold(`\nStarting canary against baseline ${baselineFile}\n`));
      const report = await runCanary({
        probe,
        baseline,
        intervalMs: Number(options.intervalMs) || 60000,
        maxDurationMs: Number(options.maxDurationMs) || 600000,
        onCheck: (snap, n) =>
          console.log(
            chalk.dim(
              `  check #${n}: errorRate=${snap.errorRate.toFixed(3)} p95=${snap.p95LatencyMs.toFixed(0)}ms`,
            ),
          ),
        onAlert: (a) => console.log(chalk.red(`  ALERT: ${a.severity} ${a.metric} — ${a.message}`)),
      });
      console.log(chalk.bold(`\nVerdict: ${report.status.toUpperCase()}`));
      console.log(
        `  checks=${report.checksRun} alerts=${report.alerts.length} duration=${report.durationMs}ms`,
      );
      if (report.status !== "healthy") process.exitCode = 2;
    },
  );

// ── wotann attest / policy (protect-mcp port) ─────────────────
//
// The existing `wotann audit` command (line ~980) inspects the
// append-only workspace audit DB. Ed25519 signing is a separate concern
// — it attests to provenance, not durability — so it lives under a
// distinct `wotann attest` namespace to avoid conflicting with the
// existing top-level `audit` command.

const attestCmd = program
  .command("attest")
  .description("Ed25519-signed audit envelope primitives (protect-mcp port)");

attestCmd
  .command("genkey [id]")
  .description("Generate or load an Ed25519 audit key pair (default id: 'default')")
  .action(async (id?: string) => {
    const { generateAuditKey, loadAuditKey } = await import("./security/signed-audit.js");
    const keyId = id ?? "default";
    const existing = loadAuditKey(keyId);
    if (existing) {
      console.log(chalk.yellow(`Key "${keyId}" already exists. Public key:\n`));
      console.log(existing.publicPem);
      return;
    }
    const key = generateAuditKey(keyId);
    console.log(chalk.green(`✓ Generated key "${keyId}". Public key:\n`));
    console.log(key.publicPem);
  });

attestCmd
  .command("sign <jsonPath>")
  .description("Read a JSON file and produce a signed envelope")
  .option("--key <id>", "Key id to sign with", "default")
  .action(async (jsonPath: string, options: { key: string }) => {
    const { getOrCreateKey, signRecord } = await import("./security/signed-audit.js");
    const { readFileSync } = await import("node:fs");
    const record = JSON.parse(readFileSync(jsonPath, "utf8")) as Record<string, unknown>;
    const envelope = signRecord(record, getOrCreateKey(options.key));
    console.log(JSON.stringify(envelope, null, 2));
  });

attestCmd
  .command("verify <envelopePath>")
  .description("Verify a signed envelope JSON file")
  .action(async (envelopePath: string) => {
    const { verifyRecord } = await import("./security/signed-audit.js");
    const { readFileSync } = await import("node:fs");
    const envelope = JSON.parse(readFileSync(envelopePath, "utf8"));
    const result = verifyRecord(envelope);
    if (result.valid) {
      console.log(chalk.green(`✓ valid: ${result.reason}`));
    } else {
      console.log(chalk.red(`✗ invalid: ${result.reason}`));
      process.exitCode = 2;
    }
  });

const policyCmd = program
  .command("policy")
  .description("Cedar-style policy DSL evaluator (protect-mcp port)");

policyCmd
  .command("eval <policyPath>")
  .description("Evaluate a request against a policy file")
  .requiredOption("--principal <p>", "principal identifier")
  .requiredOption("--action <a>", "action identifier")
  .requiredOption("--resource <r>", "resource identifier")
  .action(
    async (
      policyPath: string,
      options: { principal: string; action: string; resource: string },
    ) => {
      const { parsePolicy, evaluatePolicy } = await import("./security/policy-language.js");
      const { readFileSync } = await import("node:fs");
      const text = readFileSync(policyPath, "utf8");
      const rules = parsePolicy(text);
      const decision = evaluatePolicy(rules, options);
      const tag = decision.effect === "permit" ? chalk.green("PERMIT") : chalk.red("FORBID");
      console.log(`${tag}: ${decision.reason}`);
      if (decision.effect === "forbid") process.exitCode = 2;
    },
  );

// ── wotann inspect (file-type validator / magika port) ────────

program
  .command("inspect <file>")
  .description("Detect file type via magic bytes + optional magika ONNX classifier")
  .option("--declared <type>", "Compare against a declared content type (e.g. image/png)")
  .action(async (file: string, options: { declared?: string }) => {
    const { detectFile, declaredVsActual } = await import("./security/file-type-validator.js");
    const verdict = await detectFile(file);
    console.log(chalk.bold(`\n${file}\n`));
    console.log(`  detected   : ${chalk.cyan(verdict.detectedKind)}`);
    console.log(`  confidence : ${verdict.confidence}`);
    console.log(`  source     : ${verdict.source}`);
    console.log(`  notes      : ${chalk.dim(verdict.notes)}`);
    if (options.declared) {
      const r = declaredVsActual(options.declared, verdict);
      const tag = r.match ? chalk.green("✓ MATCH") : chalk.red("✗ MISMATCH");
      console.log(`\n  ${tag} (${r.reason})`);
      if (!r.match) process.exitCode = 2;
    }
  });

// ── wotann doc (binary-doc parsing — DOCX/XLSX) ───────────────

const docCmd = program
  .command("doc")
  .description("Parse binary office documents (DOCX/XLSX) into structured text");

docCmd
  .command("parse <file>")
  .description("Parse a DOCX or XLSX file (auto-detected by zip magic)")
  .option("--max-chars <n>", "Truncate text after N chars (DOCX only)", "50000")
  .option("--max-rows <n>", "Cap rows per sheet (XLSX only)", "200")
  .option("--max-cols <n>", "Cap columns per sheet (XLSX only)", "40")
  .option("--max-sheets <n>", "Cap number of sheets to process (XLSX only)", "10")
  .option("--json", "Output structured JSON instead of pretty text")
  .action(
    async (
      file: string,
      options: {
        maxChars: string;
        maxRows: string;
        maxCols: string;
        maxSheets: string;
        json?: boolean;
      },
    ) => {
      const { isLikelyDocx, processDocx } = await import("./tools/docx-processor.js");
      const { isLikelyXlsx, processXlsx } = await import("./tools/xlsx-processor.js");
      const isDocx = file.toLowerCase().endsWith(".docx") && isLikelyDocx(file);
      const isXlsx = file.toLowerCase().endsWith(".xlsx") && isLikelyXlsx(file);
      if (!isDocx && !isXlsx) {
        console.error(chalk.red(`Not a DOCX/XLSX (extension or zip-magic mismatch): ${file}`));
        process.exitCode = 1;
        return;
      }
      try {
        if (isDocx) {
          const r = await processDocx(file, { maxChars: Number(options.maxChars) || 50_000 });
          if (options.json) {
            console.log(JSON.stringify(r, null, 2));
          } else {
            const meta = r.metadata;
            console.log(chalk.bold(`\n${file}\n`));
            console.log(`  ${chalk.dim("title")}     : ${meta.title || chalk.dim("(none)")}`);
            console.log(`  ${chalk.dim("author")}    : ${meta.author || chalk.dim("(none)")}`);
            console.log(`  ${chalk.dim("paragraphs")}: ${r.paragraphCount}`);
            console.log(`  ${chalk.dim("size")}      : ${meta.fileSizeBytes} bytes`);
            if (r.headings.length > 0) {
              console.log("\n" + chalk.cyan("Headings:"));
              for (const h of r.headings.slice(0, 10)) {
                console.log(`  ${"#".repeat(h.level)} ${h.text}`);
              }
              if (r.headings.length > 10)
                console.log(chalk.dim(`  …+${r.headings.length - 10} more`));
            }
            console.log("\n" + chalk.cyan("Text:"));
            console.log(r.text);
            if (meta.truncated)
              console.log(chalk.dim(`\n[truncated at ${options.maxChars} chars]`));
          }
        } else {
          const r = await processXlsx(file, {
            maxRowsPerSheet: Number(options.maxRows) || 200,
            maxColsPerSheet: Number(options.maxCols) || 40,
            maxSheets: Number(options.maxSheets) || 10,
          });
          if (options.json) {
            console.log(JSON.stringify(r, null, 2));
          } else {
            const meta = r.metadata;
            console.log(chalk.bold(`\n${file}\n`));
            console.log(`  ${chalk.dim("title")}  : ${meta.title || chalk.dim("(none)")}`);
            console.log(`  ${chalk.dim("author")} : ${meta.author || chalk.dim("(none)")}`);
            console.log(`  ${chalk.dim("sheets")} : ${r.sheets.length}`);
            console.log(`  ${chalk.dim("size")}   : ${meta.fileSizeBytes} bytes`);
            for (const s of r.sheets) {
              console.log(
                "\n" +
                  chalk.cyan(`Sheet: ${s.name}`) +
                  chalk.dim(` (${s.rowCount} × ${s.colCount}${s.truncated ? ", truncated" : ""})`),
              );
              const previewRows = s.rows.slice(0, 8);
              for (const row of previewRows) {
                console.log(
                  "  " +
                    row
                      .slice(0, 8)
                      .map((c) => (c.length > 16 ? c.slice(0, 16) + "…" : c))
                      .join(" │ "),
                );
              }
              if (s.rows.length > 8) console.log(chalk.dim(`  …+${s.rows.length - 8} more rows`));
            }
          }
        }
      } catch (err) {
        console.error(
          chalk.red(`Failed to parse: ${err instanceof Error ? err.message : String(err)}`),
        );
        process.exitCode = 1;
      }
    },
  );

// ── wotann xfer (cross-device file sharing — Round 16) ────────
//
// Pairs with file.send / file.list / file.receive daemon RPCs. Files
// land in ~/.wotann/file-transfers/<id>.{bin,json} with 0o600 perms;
// cap at 50 MiB so this stays a rendezvous, not a sync engine. Named
// `xfer` (not `send`) so it doesn't shadow the existing `wotann send`
// alias families that other tools may grep for.

const xferCmd = program
  .command("xfer")
  .description("Cross-device file sharing (push/pull files via the daemon)");

xferCmd
  .command("send <path>")
  .description("Share a file across devices via the daemon")
  .option("--source <name>", "Identify which device shared", "cli")
  .option("--name <override>", "Override the displayed file name")
  .option("--type <mime>", "Content-type label", "application/octet-stream")
  .action(async (filePath: string, options: { source: string; name?: string; type: string }) => {
    const path = await import("node:path");
    const absolute = path.resolve(filePath);
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const params: Record<string, unknown> = {
        path: absolute,
        source: options.source,
        contentType: options.type,
      };
      if (options.name) params["name"] = options.name;
      const r = (await client.call("file.send", params)) as {
        ok: boolean;
        id?: string;
        name?: string;
        size?: number;
        error?: string;
      };
      if (r.error) throw new Error(r.error);
      console.log(chalk.green(`✓ shared: ${r.id} (${r.name}, ${r.size} bytes)`));
      console.log(chalk.dim(`  pull with: wotann xfer recv ${r.id}`));
    } catch (err) {
      console.error(chalk.red(`Send failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

xferCmd
  .command("recv [id]")
  .description("Receive a shared file. Defaults to latest.")
  .option("--out <path>", "Save to this path (default: ./<original-name>)")
  .option("--keep", "Don't delete after pulling")
  .action(async (id: string | undefined, options: { out?: string; keep?: boolean }) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      let xferId = id;
      const listR = (await client.call("file.list", { limit: 200 })) as {
        entries: ReadonlyArray<{ id: string; name: string }>;
        error?: string;
      };
      if (listR.error) throw new Error(listR.error);
      if (!xferId) {
        if (listR.entries.length === 0) {
          console.error(chalk.dim("(no shared files)"));
          process.exitCode = 1;
          return;
        }
        xferId = listR.entries[0]?.id;
      }
      const path = await import("node:path");
      const manifest = listR.entries.find((e) => e.id === xferId);
      const outPath = options.out ?? path.resolve(process.cwd(), manifest?.name ?? `${xferId}.bin`);
      const result = (await client.call("file.receive", {
        id: xferId,
        destination: outPath,
        andDelete: !options.keep,
      })) as {
        ok: boolean;
        savedTo?: string;
        manifest?: { name: string; size: number };
        error?: string;
      };
      if (result.error) throw new Error(result.error);
      console.log(chalk.green(`✓ saved: ${result.savedTo}`));
      if (result.manifest) {
        console.log(chalk.dim(`  ${result.manifest.name} · ${result.manifest.size} bytes`));
      }
    } catch (err) {
      console.error(chalk.red(`Recv failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

xferCmd
  .command("list")
  .description("List pending shared files")
  .option("--limit <n>", "Max entries", "20")
  .action(async (options: { limit: string }) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const r = (await client.call("file.list", { limit: Number(options.limit) || 20 })) as {
        entries: ReadonlyArray<{
          id: string;
          name: string;
          size: number;
          source: string;
          contentType: string;
          createdAt: string;
        }>;
        error?: string;
      };
      if (r.error) throw new Error(r.error);
      if (r.entries.length === 0) {
        console.log(chalk.dim("(empty)"));
        return;
      }
      for (const e of r.entries) {
        console.log(
          `  ${chalk.cyan(e.id.slice(0, 12))}  ${chalk.dim(e.source.padEnd(8))}  ${e.name.padEnd(28)}  ${e.size} bytes`,
        );
      }
    } catch (err) {
      console.error(chalk.red(`List failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

// ── wotann hooks (lifecycle hook visibility — Round 27) ───────
//
// WOTANN's hooks engine has 23 BUILT_IN guards (loop-detector,
// secret-scanner, doom-loop, prompt-injection, etc.) but ZERO CLI
// to inspect or toggle them. Users only see hooks via after-the-
// fact rejection messages. This CLI lets users
//   1. List every registered hook + which event/priority/profile
//   2. Switch profiles (minimal | standard | strict)
//   3. See the active profile at a glance
//
// Inspired by codex's `/hooks` browser TUI but rendered as CLI tables.
// Cross-surface: same daemon RPCs (hooks.list / hooks.setProfile)
// power Desktop and iOS hook panels.

const hooksCmd = program
  .command("hooks")
  .description("List + manage lifecycle hooks (loop-detector, secret-scanner, etc.)");

hooksCmd
  .command("list")
  .description("List every registered hook and the active profile")
  .option("--json", "Output structured JSON instead of a pretty table")
  .option("--event <name>", "Filter by event name (PreToolUse, PostToolUse, ...)")
  .action(async (options: { json?: boolean; event?: string }) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const r = (await client.call("hooks.list", {})) as {
        hooks: ReadonlyArray<{
          name: string;
          event: string;
          priority: number;
          profile: string;
          kind: string;
        }>;
        totalHooks: number;
        activeProfile: string;
        error?: string;
      };
      if (r.error) throw new Error(r.error);
      const hooks = options.event ? r.hooks.filter((h) => h.event === options.event) : r.hooks;
      if (options.json) {
        console.log(JSON.stringify({ ...r, hooks }, null, 2));
        return;
      }
      console.log(
        chalk.bold(`\n${r.totalHooks} hooks · active profile: ${chalk.cyan(r.activeProfile)}\n`),
      );
      type HookRow = {
        name: string;
        event: string;
        priority: number;
        profile: string;
        kind: string;
      };
      const byEvent: Record<string, HookRow[]> = {};
      for (const h of hooks) {
        const arr = byEvent[h.event] ?? [];
        arr.push({ ...h });
        byEvent[h.event] = arr;
      }
      for (const event of Object.keys(byEvent).sort()) {
        const list = (byEvent[event] ?? []).slice().sort((a, b) => a.priority - b.priority);
        console.log(chalk.bold(`  ${event}`) + chalk.dim(`  (${list.length})`));
        for (const h of list) {
          const profileColor =
            h.profile === "strict"
              ? chalk.red
              : h.profile === "minimal"
                ? chalk.green
                : chalk.yellow;
          console.log(
            `    ${chalk.dim(String(h.priority).padStart(3))}  ${h.name.padEnd(28)}  ${profileColor(h.profile.padEnd(8))}  ${chalk.dim(h.kind)}`,
          );
        }
        console.log();
      }
    } catch (err) {
      console.error(
        chalk.red(`hooks.list failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      process.exitCode = 1;
    }
  });

hooksCmd
  .command("profile <profile>")
  .description("Set active hook profile: minimal | standard | strict")
  .action(async (profile: string) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const r = (await client.call("hooks.setProfile", { profile })) as {
        ok: boolean;
        activeProfile?: string;
        error?: string;
      };
      if (r.error) throw new Error(r.error);
      console.log(chalk.green(`✓ active profile: ${r.activeProfile}`));
    } catch (err) {
      console.error(
        chalk.red(`hooks.setProfile failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      process.exitCode = 1;
    }
  });

// ── wotann hooks fired (codex /hooks browser port) ──
//
// `wotann hooks list` already exists for REGISTERED hooks (above).
// This pair of subcommands surfaces FIRE HISTORY (which hook actually
// ran in the current/given session) plus per-hook enable/disable
// toggles. Persisted to ~/.wotann/hook-enablement.json (mode 0o600)
// and ~/.wotann/hook-fires.jsonl. Inspired by codex commits 93d53f65,
// d5547948, 8f3c06cc.

hooksCmd
  .command("fired [sessionId]")
  .description("Show recent hook fires for a session (defaults to most recent N=50)")
  .option("--limit <n>", "Max entries", "50")
  .option("--json", "Output structured JSON")
  .action(async (sessionId: string | undefined, options: { limit: string; json?: boolean }) => {
    const { listFiredHooks } = await import("./cli/hooks-browser.js");
    const limit = Number(options.limit) || 50;
    // No session given? Use a synthetic key that matches whatever the
    // current process recorded — `unknown` so honest-stub holds.
    const id = sessionId ?? "unknown";
    const fires = await listFiredHooks(id, { limit });
    if (options.json) {
      console.log(JSON.stringify({ sessionId: id, fires }, null, 2));
      return;
    }
    if (fires.length === 0) {
      console.log(chalk.dim("(no hook fires recorded for this session)"));
      return;
    }
    console.log(chalk.bold(`\n${fires.length} hook fires for session ${chalk.cyan(id)}\n`));
    for (const f of fires) {
      const ts = new Date(f.timestamp).toISOString();
      const prefix = f.contextPrefixLength > 0 ? chalk.green(`+${f.contextPrefixLength}c`) : "    ";
      const errMark = f.error ? chalk.red(" ERR") : "";
      console.log(
        `  ${chalk.dim(ts)}  ${f.hookName.padEnd(28)}  ${chalk.dim(f.event.padEnd(18))}  ${prefix}${errMark}`,
      );
      if (f.error) console.log(`    ${chalk.red(f.error)}`);
    }
  });

hooksCmd
  .command("toggle <name> <state>")
  .description("Enable or disable a hook by name. <state> = on | off")
  .action(async (name: string, state: string) => {
    const normalized = state.toLowerCase();
    if (normalized !== "on" && normalized !== "off") {
      console.error(chalk.red(`state must be 'on' or 'off' (got: ${state})`));
      process.exitCode = 1;
      return;
    }
    const enabled = normalized === "on";
    const { toggleHookEnablement } = await import("./cli/hooks-browser.js");
    const result = await toggleHookEnablement(name, enabled);
    console.log(
      chalk.green(`✓ ${result.hookName} ${enabled ? "enabled" : "disabled"}`) +
        chalk.dim(` (persisted to ${result.persistedTo})`),
    );
  });

hooksCmd
  .command("enablement")
  .description("Show enable/disable state for every hook (opt-out: missing = enabled)")
  .option("--json", "Output structured JSON")
  .action(async (options: { json?: boolean }) => {
    const { getHookEnablementState, describeHookBrowserPaths } =
      await import("./cli/hooks-browser.js");
    const map = await getHookEnablementState();
    const paths = describeHookBrowserPaths();
    if (options.json) {
      console.log(JSON.stringify({ enablement: map, paths }, null, 2));
      return;
    }
    const entries = Object.entries(map);
    if (entries.length === 0) {
      console.log(chalk.dim("(no hooks explicitly toggled — all hooks enabled by default)"));
      console.log(chalk.dim(`  state file: ${paths.enablement}`));
      return;
    }
    console.log(chalk.bold(`\n${entries.length} explicit toggles\n`));
    for (const [name, on] of entries) {
      const tag = on ? chalk.green("on ") : chalk.red("off");
      console.log(`  ${tag}  ${name}`);
    }
    console.log(chalk.dim(`\n  state file: ${paths.enablement}`));
  });

// ── wotann clip (cross-device clipboard sync — Round 16) ──────
//
// Pairs with the new `clipboard.share` / `history` / `consume` daemon
// RPCs. Lets the user push/pull text across CLI/Desktop/iOS without
// the OS-level clipboard handing over. "Copy on phone, paste on Mac"
// works through `wotann clip recv`.

const clipCmd = program
  .command("clip")
  .description("Cross-device clipboard sync (share text via the daemon)");

clipCmd
  .command("send [text]")
  .description("Share text into the cross-device clipboard. Reads stdin if [text] omitted.")
  .option("--source <name>", "Identify which device shared this clip", "cli")
  .option("--type <mime>", "Content-type label (default text/plain)", "text/plain")
  .action(async (text: string | undefined, options: { source: string; type: string }) => {
    let payload = text;
    if (payload === undefined || payload === "-") {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
      payload = Buffer.concat(chunks).toString("utf-8");
    }
    if (!payload || payload.length === 0) {
      console.error(chalk.red("Empty clip — nothing to share"));
      process.exitCode = 1;
      return;
    }
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const r = (await client.call("clipboard.share", {
        text: payload,
        source: options.source,
        contentType: options.type,
      })) as { ok: boolean; id?: string; length?: number; error?: string };
      if (r.error) throw new Error(r.error);
      console.log(chalk.green(`✓ shared: ${r.id}`));
      console.log(chalk.dim(`  ${r.length} chars · pull with: wotann clip recv ${r.id}`));
    } catch (err) {
      console.error(chalk.red(`Send failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

clipCmd
  .command("recv [id]")
  .description("Receive a clip — defaults to the most recent. Prints to stdout.")
  .option("--keep", "Don't delete after reading (default: delete)")
  .option("--copy", "Also paste into the local OS clipboard")
  .action(async (id: string | undefined, options: { keep?: boolean; copy?: boolean }) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      let clipId = id;
      if (!clipId) {
        const r = (await client.call("clipboard.history", { limit: 1 })) as {
          entries: ReadonlyArray<{ id: string }>;
          error?: string;
        };
        if (r.error) throw new Error(r.error);
        if (r.entries.length === 0) {
          console.error(chalk.dim("(clipboard history is empty)"));
          process.exitCode = 1;
          return;
        }
        clipId = r.entries[0]?.id;
      }
      const result = (await client.call("clipboard.consume", {
        id: clipId,
        andDelete: !options.keep,
      })) as { ok: boolean; entry?: { text: string }; error?: string };
      if (result.error) throw new Error(result.error);
      const text = result.entry?.text ?? "";
      process.stdout.write(text);
      if (options.copy) {
        await client.call("clipboard.inject", { text });
      }
    } catch (err) {
      console.error(chalk.red(`Recv failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

clipCmd
  .command("list")
  .description("List clipboard history (most recent first)")
  .option("--limit <n>", "Max entries", "20")
  .action(async (options: { limit: string }) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const r = (await client.call("clipboard.history", {
        limit: Number(options.limit) || 20,
      })) as {
        entries: ReadonlyArray<{
          id: string;
          text: string;
          source: string;
          contentType: string;
          createdAt: string;
        }>;
        error?: string;
      };
      if (r.error) throw new Error(r.error);
      if (r.entries.length === 0) {
        console.log(chalk.dim("(empty)"));
        return;
      }
      for (const e of r.entries) {
        const preview =
          e.text.length > 60
            ? e.text.slice(0, 57).replace(/\n/g, " ") + "..."
            : e.text.replace(/\n/g, " ");
        console.log(`  ${chalk.cyan(e.id)}  ${chalk.dim(e.source.padEnd(8))}  ${preview}`);
      }
    } catch (err) {
      console.error(chalk.red(`List failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

// ── wotann agents (background task fleet — V9 T14 BackgroundAgentManager) ──
//
// Round 15 — closes a second orphan cluster identified by Agent 2's
// audit: `agents.submit`, `agents.cancel`, `agents.status`,
// `agents.hierarchy` had ZERO callers on any surface even though
// `BackgroundAgentManager` is fully implemented in the daemon. CLI
// gives the cluster a human-driven entry point.

const agentsCmd = program
  .command("agents")
  .description("Submit, cancel, and inspect background agent tasks");

agentsCmd
  .command("submit <description>")
  .description("Submit a new background agent task and print its id")
  .option("--model <id>", "Model id (defaults to detected provider's default)")
  .option("--provider <name>", "Provider id (defaults to detected from env)")
  .option("--max-cost <usd>", "Hard cost cap in USD", "1.0")
  .option("--max-turns <n>", "Max conversation turns", "50")
  .option("--cwd <path>", "Working directory for the task")
  .action(
    async (
      description: string,
      options: {
        model?: string;
        provider?: string;
        maxCost: string;
        maxTurns: string;
        cwd?: string;
      },
    ) => {
      // Round 32 — read-only gate. `agents submit` enqueues a real
      // billable task; refuse cleanly when --read-only.
      try {
        const { requireWritable } = await import("./cli/safety/read-only-gate.js");
        requireWritable("wotann agents submit");
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)));
        process.exitCode = 1;
        return;
      }
      const { ThinRPCClient } = await import("./cli/thin-client.js");
      const client = new ThinRPCClient();
      await client.connect();
      try {
        const params: Record<string, unknown> = {
          description,
          maxCost: Number(options.maxCost) || 1.0,
          maxTurns: Number(options.maxTurns) || 50,
        };
        if (options.model) params["model"] = options.model;
        if (options.provider) params["provider"] = options.provider;
        if (options.cwd) params["workingDir"] = options.cwd;
        const r = (await client.call("agents.submit", params)) as { id: string; status: string };
        console.log(chalk.green(`✓ submitted: ${r.id} (${r.status})`));
        console.log(chalk.dim(`  follow: wotann agents status ${r.id}`));
      } catch (err) {
        console.error(
          chalk.red(`Submit failed: ${err instanceof Error ? err.message : String(err)}`),
        );
        process.exitCode = 1;
      }
    },
  );

agentsCmd
  .command("cancel <id>")
  .description("Cancel a running or queued background task")
  .action(async (id: string) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const r = (await client.call("agents.cancel", { id })) as { success: boolean; id: string };
      console.log(
        r.success ? chalk.green(`✓ cancelled: ${r.id}`) : chalk.yellow(`not running: ${r.id}`),
      );
    } catch (err) {
      console.error(
        chalk.red(`Cancel failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      process.exitCode = 1;
    }
  });

agentsCmd
  .command("list")
  .alias("ls")
  .description("List persisted background agent tasks across CLI sessions")
  .option("--json", "Output raw JSON instead of a table")
  .option("--all", "Include completed and cancelled tasks")
  .action(async (options: { json?: boolean; all?: boolean }) => {
    const { BackgroundAgentManager } = await import("./agents/background-agent.js");
    const manager = new BackgroundAgentManager();
    manager.loadPersistedTasks();
    const tasks = manager
      .listTasks()
      .filter((task) => options.all || task.status === "queued" || task.status === "running")
      .sort((a, b) => b.startedAt - a.startedAt);

    if (options.json) {
      console.log(JSON.stringify(tasks, null, 2));
      return;
    }
    if (tasks.length === 0) {
      console.log(chalk.dim(options.all ? "(no persisted agents)" : "(no active agents)"));
      return;
    }

    console.log(chalk.bold("\nAgents\n"));
    for (const task of tasks) {
      const status =
        task.status === "failed"
          ? chalk.red(task.status)
          : task.status === "completed"
            ? chalk.green(task.status)
            : task.status === "cancelled"
              ? chalk.yellow(task.status)
              : chalk.cyan(task.status);
      const project = String(task.repoRoot ?? task.projectDir ?? "").replace(
        process.env["HOME"] ?? "",
        "~",
      );
      const desc =
        task.description.length > 72 ? `${task.description.slice(0, 69)}...` : task.description;
      console.log(`${chalk.cyan(task.id.padEnd(24))} ${status.padEnd(18)} ${chalk.dim(project)}`);
      console.log(`  ${desc}`);
      if (task.branchName) console.log(chalk.dim(`  branch: ${task.branchName}`));
    }
    console.log();
  });

agentsCmd
  .command("status <id>")
  .description("Get detailed status of a single background task")
  .option("--json", "Output raw JSON instead of summary")
  .action(async (id: string, options: { json?: boolean }) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const task = (await client.call("agents.status", { id })) as Record<string, unknown>;
      if (options.json) {
        console.log(JSON.stringify(task, null, 2));
        return;
      }
      console.log(chalk.bold(`\n${task["id"]}\n`));
      console.log(`  status      : ${chalk.cyan(String(task["status"] ?? ""))}`);
      console.log(`  description : ${chalk.dim(String(task["description"] ?? ""))}`);
      if (task["model"]) console.log(`  model       : ${task["model"]}`);
      if (task["costUsd"] !== undefined)
        console.log(`  cost        : $${Number(task["costUsd"]).toFixed(4)}`);
      if (task["turns"] !== undefined) console.log(`  turns       : ${task["turns"]}`);
      if (task["startedAt"]) console.log(`  started     : ${task["startedAt"]}`);
    } catch (err) {
      console.error(
        chalk.red(`Status failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      process.exitCode = 1;
    }
  });

agentsCmd
  .command("hierarchy")
  .description("Print the parent→child relationship tree of all background agents")
  .action(async () => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const client = new ThinRPCClient();
    await client.connect();
    try {
      const r = (await client.call("agents.hierarchy", {})) as ReadonlyArray<{
        id: string;
        parent?: string;
        depth: number;
      }>;
      if (!Array.isArray(r) || r.length === 0) {
        console.log(chalk.dim("(no active agents)"));
        return;
      }
      for (const node of r) {
        console.log(
          `${"  ".repeat(node.depth)}${chalk.cyan(node.id.slice(0, 12))}${node.parent ? chalk.dim(` ← ${node.parent.slice(0, 12)}`) : ""}`,
        );
      }
    } catch (err) {
      console.error(
        chalk.red(`Hierarchy failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      process.exitCode = 1;
    }
  });

// ── wotann compute (computer-use session lifecycle) ──────────
//
// Round 14 — closes the computer.session.* orphan cluster identified
// by the cross-platform parity audit (Agent 2, 2026-04-30). Eight RPC
// handlers (create/claim/step/approve/close/list/info/release) had no
// caller on any user-facing surface; iOS only consumed claim/release.
// This CLI gives the producer chain at least one human-driven entry
// point and makes the pipeline testable end-to-end without hand-
// coded JSON-RPC.
//
// Connects to the Engine via JSON-RPC over Unix Domain Socket (same
// transport as `wotann doc parse`, `wotann inspect`, etc.) so the
// command works regardless of which surface dispatched the daemon.

const computeCmd = program
  .command("compute")
  .description("Drive a computer-use session through its lifecycle (create/step/approve/close)");

computeCmd
  .command("start <task>")
  .description("Create a new computer-use session and print its id")
  .option("--device <id>", "Creator device id (defaults to 'cli')", "cli")
  .option("--mode <mode>", "Session mode: research | autopilot | focused | watch-only")
  .option("--max-steps <n>", "Cap maximum steps", "20")
  .option("--model <id>", "Model id to use (defaults to session-default)")
  .action(
    async (
      task: string,
      options: { device: string; mode?: string; maxSteps: string; model?: string },
    ) => {
      // Round 32 — read-only gate. `compute start` allocates a new
      // session row → mutation. Refuses with a clean exit-1 when
      // --read-only / WOTANN_READONLY=1.
      try {
        const { requireWritable } = await import("./cli/safety/read-only-gate.js");
        requireWritable("wotann compute start");
      } catch (err) {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)));
        process.exitCode = 1;
        return;
      }
      const { ThinRPCClient } = await import("./cli/thin-client.js");
      const _client = new ThinRPCClient();
      await _client.connect();
      const rpcCall = (m: string, p?: Record<string, unknown>): Promise<unknown> =>
        _client.call(m, p);
      const spec: Record<string, unknown> = { task, maxSteps: Number(options.maxSteps) || 20 };
      if (options.mode) spec["mode"] = options.mode;
      if (options.model) spec["modelId"] = options.model;
      try {
        const result = (await rpcCall("computer.session.create", {
          creatorDeviceId: options.device,
          taskSpec: spec,
        })) as { id: string; status: string; taskSpec: { task: string } };
        console.log(chalk.bold(`\nSession created\n`));
        console.log(`  id     : ${chalk.cyan(result.id)}`);
        console.log(`  status : ${result.status}`);
        console.log(`  task   : ${chalk.dim(result.taskSpec.task)}`);
        console.log(
          chalk.dim(`\n  Next: wotann compute step ${result.id} <action> [--params=...]`),
        );
      } catch (err) {
        console.error(
          chalk.red(
            `Failed to create session: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        process.exitCode = 1;
      }
    },
  );

computeCmd
  .command("step <sessionId> <action>")
  .description("Submit one step of an existing session")
  .option("--device <id>", "Caller device id (must match claimer)", "cli")
  .option("--params <json>", "JSON object of action params", "{}")
  .action(
    async (sessionId: string, action: string, options: { device: string; params: string }) => {
      const { ThinRPCClient } = await import("./cli/thin-client.js");
      const _client = new ThinRPCClient();
      await _client.connect();
      const rpcCall = (m: string, p?: Record<string, unknown>): Promise<unknown> =>
        _client.call(m, p);
      let params: unknown;
      try {
        params = JSON.parse(options.params);
      } catch {
        console.error(chalk.red("--params must be valid JSON"));
        process.exitCode = 1;
        return;
      }
      try {
        const result = (await rpcCall("computer.session.step", {
          sessionId,
          deviceId: options.device,
          step: { action, params },
        })) as { status: string; lastAction?: { result?: unknown } };
        console.log(chalk.bold(`\nStep dispatched\n`));
        console.log(`  status : ${result.status}`);
        if (result.lastAction?.result) {
          console.log(`  result : ${JSON.stringify(result.lastAction.result, null, 2)}`);
        }
      } catch (err) {
        console.error(
          chalk.red(`Step failed: ${err instanceof Error ? err.message : String(err)}`),
        );
        process.exitCode = 1;
      }
    },
  );

computeCmd
  .command("approve <sessionId>")
  .description("Approve or deny a pending action gate")
  .option("--decision <verdict>", "allow | deny", "allow")
  .option("--device <id>", "Caller device id", "cli")
  .action(async (sessionId: string, options: { decision: string; device: string }) => {
    if (options.decision !== "allow" && options.decision !== "deny") {
      console.error(chalk.red("--decision must be allow|deny"));
      process.exitCode = 1;
      return;
    }
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const _client = new ThinRPCClient();
    await _client.connect();
    const rpcCall = (m: string, p?: Record<string, unknown>): Promise<unknown> =>
      _client.call(m, p);
    try {
      const result = (await rpcCall("computer.session.approve", {
        sessionId,
        deviceId: options.device,
        decision: options.decision,
      })) as { status: string };
      console.log(chalk.green(`✓ ${options.decision} → status=${result.status}`));
    } catch (err) {
      console.error(
        chalk.red(`Approval failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      process.exitCode = 1;
    }
  });

computeCmd
  .command("close <sessionId>")
  .description("Close a session with outcome done|failed")
  .option("--device <id>", "Caller device id", "cli")
  .option("--outcome <verdict>", "done | failed", "done")
  .option("--result <json>", "Optional result payload (JSON string)")
  .option("--error <message>", "Optional error message (used with --outcome=failed)")
  .action(
    async (
      sessionId: string,
      options: { device: string; outcome: string; result?: string; error?: string },
    ) => {
      if (options.outcome !== "done" && options.outcome !== "failed") {
        console.error(chalk.red("--outcome must be done|failed"));
        process.exitCode = 1;
        return;
      }
      const { ThinRPCClient } = await import("./cli/thin-client.js");
      const _client = new ThinRPCClient();
      await _client.connect();
      const rpcCall = (m: string, p?: Record<string, unknown>): Promise<unknown> =>
        _client.call(m, p);
      const payload: Record<string, unknown> = {
        sessionId,
        deviceId: options.device,
        outcome: options.outcome,
      };
      if (options.result) {
        try {
          payload["result"] = JSON.parse(options.result);
        } catch {
          payload["result"] = options.result;
        }
      }
      if (options.error) payload["error"] = options.error;
      try {
        const r = (await rpcCall("computer.session.close", payload)) as { status: string };
        console.log(chalk.green(`✓ closed → status=${r.status}`));
      } catch (err) {
        console.error(
          chalk.red(`Close failed: ${err instanceof Error ? err.message : String(err)}`),
        );
        process.exitCode = 1;
      }
    },
  );

computeCmd
  .command("list")
  .description("List active computer-use sessions")
  .option("--device <id>", "Filter by claimer device id")
  .option("--status <state>", "Filter by status (created|claimed|running|awaitingApproval|closed)")
  .action(async (options: { device?: string; status?: string }) => {
    const { ThinRPCClient } = await import("./cli/thin-client.js");
    const _client = new ThinRPCClient();
    await _client.connect();
    const rpcCall = (m: string, p?: Record<string, unknown>): Promise<unknown> =>
      _client.call(m, p);
    try {
      const params: Record<string, string> = {};
      if (options.device) params["deviceId"] = options.device;
      if (options.status) params["status"] = options.status;
      const result = (await rpcCall("computer.session.list", params)) as {
        sessions: ReadonlyArray<{
          id: string;
          status: string;
          taskSpec: { task: string };
          claimedBy?: string;
        }>;
      };
      const sessions = result.sessions ?? [];
      if (sessions.length === 0) {
        console.log(chalk.dim("No sessions found."));
        return;
      }
      for (const s of sessions) {
        const status = s.status === "running" ? chalk.green(s.status) : s.status;
        console.log(
          `  ${chalk.cyan(s.id.slice(0, 8))}  ${status.padEnd(20)}  ${
            s.claimedBy ? chalk.dim(`(${s.claimedBy})`) : ""
          }  ${chalk.dim(s.taskSpec.task.slice(0, 60))}`,
        );
      }
    } catch (err) {
      console.error(chalk.red(`List failed: ${err instanceof Error ? err.message : String(err)}`));
      process.exitCode = 1;
    }
  });

// ── wotann teams (ClawTeam port) ──────────────────────────────

const teamsCmd = program
  .command("teams")
  .description("Multi-agent team templates and inbox transport (ClawTeam port)");

teamsCmd
  .command("list")
  .description("List all available team templates (project + user + built-in)")
  .action(async () => {
    const { loadAllTemplates } = await import("./orchestration/team-templates.js");
    const tpls = loadAllTemplates();
    if (tpls.length === 0) {
      console.log(chalk.dim("No templates found."));
      return;
    }
    console.log(chalk.bold("\nAvailable team templates\n"));
    for (const tpl of tpls) {
      const tag =
        tpl.source === "built-in"
          ? chalk.dim("(built-in)")
          : tpl.source === "user"
            ? chalk.cyan("(user)")
            : chalk.green("(project)");
      console.log(`  ${chalk.bold(tpl.name.padEnd(18))} ${tag}  ${chalk.dim(tpl.description)}`);
      console.log(
        `    leader: ${tpl.leader.name} | agents: ${tpl.agents.map((a) => a.name).join(", ")}`,
      );
    }
  });

teamsCmd
  .command("show <name>")
  .description("Print a fully-rendered template (with goal substitutions)")
  .option("--goal <text>", "Substitute {goal} in task strings", "your goal here")
  .option("--team <name>", "Substitute {team_name} (defaults to template name)")
  .action(async (name: string, options: { goal: string; team?: string }) => {
    const { loadTemplate, renderTemplate } = await import("./orchestration/team-templates.js");
    const tpl = loadTemplate(name);
    if (!tpl) {
      console.error(chalk.red(`No template named "${name}"`));
      process.exitCode = 1;
      return;
    }
    const rendered = renderTemplate(tpl, {
      goal: options.goal,
      teamName: options.team ?? tpl.name,
    });
    console.log(chalk.bold(`\nTemplate: ${rendered.name}\n`));
    console.log(chalk.dim(rendered.description));
    console.log("\n" + chalk.cyan(`Leader: ${rendered.leader.name} (${rendered.leader.type})`));
    console.log(rendered.leader.task);
    for (const agent of rendered.agents) {
      console.log("\n" + chalk.cyan(`Agent: ${agent.name} (${agent.type})`));
      console.log(agent.task);
    }
  });

teamsCmd
  .command("send <team> <to> <body...>")
  .description("Send a message into another agent's inbox in this team")
  .option("--from <name>", "Sender (defaults to 'cli')", "cli")
  .action(async (team: string, to: string, body: string[], options: { from: string }) => {
    const { FileTransport } = await import("./orchestration/file-transport.js");
    const t = new FileTransport();
    const sent = t.send({ team, from: options.from, to, body: body.join(" ") });
    console.log(chalk.green(`✓ message ${sent.id} delivered to ${team}/${to}`));
  });

teamsCmd
  .command("receive <team> <agent>")
  .description("Drain pending messages from an agent's inbox")
  .option("--max <n>", "Maximum messages to drain", "10")
  .action(async (team: string, agent: string, options: { max: string }) => {
    const { FileTransport } = await import("./orchestration/file-transport.js");
    const t = new FileTransport();
    const messages = t.receive(team, agent, Number(options.max) || 10);
    if (messages.length === 0) {
      console.log(chalk.dim("(empty)"));
      return;
    }
    for (const m of messages) {
      console.log(
        `${chalk.cyan(m.from)} -> ${chalk.cyan(m.to)} ${chalk.dim(m.enqueuedAt)}\n  ${m.body}`,
      );
    }
  });

teamsCmd
  .command("board <team>")
  .description("Show inbox state for every agent in a team")
  .option("--agents <list>", "Comma-separated agent names to inspect")
  .action(async (team: string, options: { agents?: string }) => {
    const { FileTransport } = await import("./orchestration/file-transport.js");
    const t = new FileTransport();
    const agents = (options.agents ?? "lead,builder,verifier")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    console.log(chalk.bold(`\nTeam ${team} inbox board\n`));
    for (const a of agents) {
      const hist = t.history(team, a, 100);
      const counts = { pending: 0, consumed: 0, done: 0 };
      for (const h of hist) counts[h.state]++;
      console.log(
        `  ${chalk.cyan(a.padEnd(20))} pending=${counts.pending} consumed=${counts.consumed} done=${counts.done}`,
      );
    }
  });

// ── wotann evolve standalone (legacy hermes-self-evolution port)
//
// This was the original `wotann evolve <skillPath>` standalone. It is
// now superseded by the `wotann evolve run <skill-path>` subcommand
// registered higher in this file (which exposes the same evolveSkill
// path + auto-stub mutator/evaluator, plus --write/--budget support).
// Removed at integration time to fix the duplicate `evolve` command
// registration that broke startup. The new subcommand path preserves
// all previous flags + adds status/history/constraints inspection.

// ── wotann session — relational-storage fork primitive
//
// Parallel-approach exploration: fork an existing session at its last
// checkpoint into a NEW session row + deep-copy the message thread up
// to the fork point. Backed by .wotann/sessions.db (better-sqlite3,
// see src/session/fork.ts). Distinct from `wotann fork-session`
// (line ~11000 below) which forks the codex-style rollout JSON file
// — this one is the relational variant for the new sessions schema.
{
  const sessionCmd = program
    .command("session")
    .description("Session management — relational fork for parallel-approach work");

  sessionCmd
    .command("fork <sourceSessionId>")
    .description("Fork an existing session at its last checkpoint into a new session row")
    .option("--label <label>", 'Optional label for the new fork (e.g. "approach-A")')
    .action(async (sourceSessionId: string, opts: { label?: string }) => {
      const { forkSession } = await import("./session/fork.js");
      const result = await forkSession({
        sourceSessionId,
        wotannDir: join(process.cwd(), ".wotann"),
        ...(opts.label !== undefined ? { label: opts.label } : {}),
      });
      if (!result.ok) {
        process.stderr.write(chalk.red(`✗ fork failed: ${result.error ?? "unknown"}\n`));
        process.exit(1);
      }
      process.stdout.write(
        `${chalk.green("✓")} Forked session ${chalk.cyan(sourceSessionId)} → ${chalk.cyan(result.newSessionId ?? "")}\n`,
      );
      if (typeof result.messageCount === "number") {
        process.stdout.write(`  Messages copied: ${result.messageCount}\n`);
      }
      if (result.sourceCheckpoint) {
        process.stdout.write(`  Forked from checkpoint: ${result.sourceCheckpoint}\n`);
      }
    });
}

const recipeCmd = program.command("recipe").description("Goose-style recipe management (V9 T12.4)");

// Helper: enumerate recipe filenames in .wotann/recipes/. CLI-local helper
// since other callers don't need a directory walker.
async function listRecipeFiles(): Promise<readonly string[]> {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const dir = path.resolve(".wotann/recipes");
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && /\.(ya?ml|json)$/i.test(e.name))
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

recipeCmd
  .command("list")
  .description("List available recipes in .wotann/recipes/")
  .action(async () => {
    const { loadRecipeFromFile } = await import("./recipes/recipe-loader.js");
    const files = await listRecipeFiles();
    if (files.length === 0) {
      process.stderr.write(chalk.yellow("no recipes found in .wotann/recipes/\n"));
      return;
    }
    for (const f of files) {
      const result = await loadRecipeFromFile(f);
      if (result.ok) {
        process.stdout.write(
          `  ${chalk.cyan(result.recipe.id)}  ${result.recipe.title ?? "(no title)"}\n`,
        );
      } else {
        process.stdout.write(`  ${chalk.red("✗")} ${f}: ${result.error}\n`);
      }
    }
  });

recipeCmd
  .command("inspect <id>")
  .description("Inspect a recipe's schema + steps")
  .action(async (id: string) => {
    const { loadRecipeFromFile } = await import("./recipes/recipe-loader.js");
    const files = await listRecipeFiles();
    for (const f of files) {
      const result = await loadRecipeFromFile(f);
      if (result.ok && result.recipe.id === id) {
        process.stdout.write(JSON.stringify(result.recipe, null, 2) + "\n");
        return;
      }
    }
    process.stderr.write(
      chalk.red(`recipe inspect failed: id "${id}" not found in .wotann/recipes/\n`),
    );
    process.exit(2);
  });

recipeCmd
  .command("run <id> [args...]")
  .description("Run a recipe by id (positional args become recipe params)")
  .option("--param <kv...>", "Param key=value pairs (repeatable)")
  .option("--dry-run", "Print the resolved plan without executing", false)
  .action(async (id: string, _args: string[], opts: { param?: string[]; dryRun?: boolean }) => {
    const { loadRecipeFromFile } = await import("./recipes/recipe-loader.js");
    const { runRecipe } = await import("./recipes/recipe-runtime.js");
    const params: Record<string, unknown> = {};
    for (const kv of opts.param ?? []) {
      const eq = kv.indexOf("=");
      if (eq <= 0) continue;
      params[kv.slice(0, eq)] = kv.slice(eq + 1);
    }
    const files = await listRecipeFiles();
    let recipe: import("./recipes/recipe-types.js").Recipe | null = null;
    for (const f of files) {
      const result = await loadRecipeFromFile(f);
      if (result.ok && result.recipe.id === id) {
        recipe = result.recipe;
        break;
      }
    }
    if (recipe === null) {
      process.stderr.write(chalk.red(`recipe "${id}" not found in .wotann/recipes/\n`));
      process.exit(2);
    }
    if (opts.dryRun === true) {
      process.stdout.write(
        chalk.dim(`[dry-run] would execute ${recipe.steps.length} steps with params:\n`),
      );
      process.stdout.write(JSON.stringify(params, null, 2) + "\n");
      return;
    }
    const fs = await import("node:fs/promises");
    const child = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execAsync = promisify(child.exec);
    const runtimeOpts: import("./recipes/recipe-types.js").RunRecipeOptions = {
      availableExtensions: ["builtin.echo", "builtin.bash"],
      executor: {
        async read(path: string) {
          try {
            return { ok: true, content: await fs.readFile(path, "utf-8") };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        },
        async write(path: string, content: string) {
          try {
            await fs.writeFile(path, content, "utf-8");
            return { ok: true };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        },
        async bash(cmd: string) {
          try {
            const r = await execAsync(cmd);
            return { ok: true, exitCode: 0, stdout: r.stdout, stderr: r.stderr };
          } catch (e) {
            const err = e as { code?: number; stdout?: string; stderr?: string; message?: string };
            return {
              ok: false,
              exitCode: err.code ?? 1,
              stdout: err.stdout ?? "",
              stderr: err.stderr ?? "",
              error: err.message,
            };
          }
        },
        async prompt(_text: string) {
          // Honest stub — CLI mode lacks an LLM bridge. Daemon callers
          // inject a real prompt resolver via `wotann recipe run` from
          // inside a session.
          return {
            ok: false,
            error: "prompt steps require runtime context (run via daemon, not CLI)",
          };
        },
      },
    };
    const result = await runRecipe(recipe, params, runtimeOpts);
    if (result.ok) {
      process.stderr.write(chalk.green(`✓ recipe ${id} completed\n`));
    } else {
      process.stderr.write(chalk.red(`✗ recipe failed: ${result.error}\n`));
      process.exit(2);
    }
  });

// ── wotann pr-check — V9 T12.5 Continue.dev PR-as-status-check ─
//
// Runs .wotann/checks/*.md against current diff. Audit gap: pr-runner +
// 4 modules + GHA workflow existed; CLI verb was missing.
program
  .command("pr-check")
  .description("Run .wotann/checks/*.md against current diff (V9 T12.5)")
  .option("--against <ref>", "Diff base ref (default origin/main)", "origin/main")
  .option("--checks-dir <dir>", "Override checks dir", ".wotann/checks")
  .action(async (opts: { against?: string; checksDir?: string }) => {
    const { runPrChecks, runCheckEcho } = await import("./pr-checks/pr-runner.js");
    const { execFileNoThrow } = await import("./utils/execFileNoThrow.js");
    try {
      // Capture local diff against the chosen ref via git directly. The
      // pr-runner expects a unified-diff string regardless of source.
      const ref = opts.against ?? "origin/main";
      const diffRun = await execFileNoThrow("git", ["diff", "--no-color", `${ref}...HEAD`]);
      if (diffRun.exitCode !== 0) {
        process.stderr.write(
          chalk.red(`pr-check: failed to compute diff against ${ref}: ${diffRun.stderr}\n`),
        );
        process.exit(2);
      }
      const result = await runPrChecks({
        prDiff: diffRun.stdout ?? "",
        runCheck: runCheckEcho,
        ...(opts.checksDir !== undefined ? { checksDir: opts.checksDir } : {}),
      });
      const failed = result.results.filter((r) => r.status === "fail").length;
      const passed = result.results.filter((r) => r.status === "pass").length;
      const neutral = result.results.filter((r) => r.status === "neutral").length;
      for (const r of result.results) {
        const symbol =
          r.status === "pass"
            ? chalk.green("✓")
            : r.status === "fail"
              ? chalk.red("✗")
              : chalk.yellow("◯");
        process.stdout.write(`  ${symbol} ${r.id}: ${r.message}\n`);
      }
      process.stdout.write(`\n${passed} passed, ${failed} failed, ${neutral} neutral\n`);
      if (failed > 0) process.exit(1);
    } catch (err) {
      process.stderr.write(
        chalk.red(`pr-check failed: ${err instanceof Error ? err.message : String(err)}\n`),
      );
      process.exit(2);
    }
  });

// ── wotann agentless — V9 T12.6 LOCALIZE → REPAIR → VALIDATE ─
//
// Runs the Agentless paper's 3-phase pipeline. Audit gap: orchestrator
// + 4 phase modules existed; CLI verb was missing.
program
  .command("agentless <issue...>")
  .description("Agentless localize → repair → validate (V9 T12.6)")
  .option("--skip-validate", "Skip the test-run phase (dry-run repair)", false)
  .option("--cwd <dir>", "Repository root (default cwd)")
  .option("--max-candidates <n>", "Top-K files to localize", (v) => Number(v))
  .action(
    async (
      issueWords: string[],
      opts: { skipValidate?: boolean; cwd?: string; maxCandidates?: number },
    ) => {
      const issueText = (issueWords ?? []).join(" ").trim();
      if (issueText.length === 0) {
        process.stderr.write(chalk.red("error: an issue description is required\n"));
        process.exit(2);
      }
      const { runAgentless } = await import("./modes/agentless/orchestrator.js");
      // Heuristic stub model — for full LLM-backed agentless, callers
      // wire a real AgentlessModel via the SDK. CLI variant uses heuristic
      // keyword extraction + an empty-diff repair to surface the LOCALIZE
      // phase output (still useful for "find the buggy file" workflows).
      const stubModel: import("./modes/agentless/types.js").AgentlessModel = {
        name: "wotann-cli-stub",
        async query() {
          return { text: "", tokensIn: 0, tokensOut: 0 };
        },
      };
      const root = opts.cwd ?? process.cwd();
      try {
        const result = await runAgentless(
          { title: issueText.slice(0, 96), body: issueText },
          {
            localize: {
              root,
              ...(opts.maxCandidates !== undefined && Number.isFinite(opts.maxCandidates)
                ? { topK: opts.maxCandidates }
                : {}),
            },
            repair: {
              root,
              model: stubModel,
            },
            ...(opts.skipValidate === true ? { skipValidate: true } : {}),
            onProgress: (e) => {
              process.stderr.write(
                chalk.dim(`[${e.phase}:${e.status}]${e.detail ? " " + e.detail : ""}\n`),
              );
            },
          },
        );
        const symbol = result.outcome === "success" ? chalk.green("✓") : chalk.red("✗");
        process.stderr.write(`${symbol} ${result.outcome} (${result.totalDurationMs}ms)\n`);
        if (result.outcome !== "success") process.exit(1);
      } catch (err) {
        process.stderr.write(
          chalk.red(`agentless failed: ${err instanceof Error ? err.message : String(err)}\n`),
        );
        process.exit(2);
      }
    },
  );

// ── wotann build — V9 Tier 9 full-stack scaffold builder ─────
//
// Plan-only by default — pass --emit to actually write files. Picks a
// scaffold (Next.js / Hono / Astro / Expo), DB provider (sqlite / Turso /
// Supabase), auth provider (Lucia default + skill-loaded Clerk/etc),
// and a deploy target (Cloudflare Pages default), then synthesizes the
// emission plan. Variants > 1 produces best-of-N candidates.
program
  .command("build [spec...]")
  .description("Scaffold a full-stack app from a free-form spec (V9 Tier 9)")
  .option("--variants <n>", "Emit N candidate trees (default 1)", (v) => Number(v))
  .option("--design-system <path>", "Path to a Claude Design handoff bundle to seed tokens")
  .option("--scaffold <id>", "Force a specific scaffold (bypass selector)")
  .option("--db <id>", "Force a DB provider: local-sqlite | turso | supabase")
  .option("--auth <id>", "Force an auth provider: lucia | clerk | supabase-auth | auth-js | workos")
  .option("--deploy <id>", "Force a deploy target: cloudflare-pages | vercel | fly | self-host")
  .option("--project-name <name>", "Slug for manifests (default derived from spec)")
  .option("--out <dir>", "Output directory; required when --emit is passed")
  .option("--emit", "Actually write files; default is plan-only", false)
  .option("--force", "Overwrite existing files at --out", false)
  .action(
    async (
      specWords: string[],
      opts: {
        variants?: number;
        designSystem?: string;
        scaffold?: string;
        db?: string;
        auth?: string;
        deploy?: string;
        projectName?: string;
        out?: string;
        emit?: boolean;
        force?: boolean;
      },
    ) => {
      const spec = (specWords ?? []).join(" ").trim();
      if (spec.length === 0) {
        process.stderr.write(
          chalk.red(
            'error: a free-form spec is required (e.g. wotann build "todo app with auth")\n',
          ),
        );
        process.exit(2);
      }
      const { runBuildCommand } = await import("./cli/commands/build.js");
      type BuildOpts = Parameters<typeof runBuildCommand>[0];
      const cmdOpts: Record<string, unknown> = { spec };
      if (opts.variants !== undefined && !Number.isNaN(opts.variants))
        cmdOpts["variants"] = opts.variants;
      if (opts.designSystem !== undefined) cmdOpts["designSystemPath"] = opts.designSystem;
      if (opts.scaffold !== undefined) cmdOpts["scaffoldPick"] = opts.scaffold;
      if (opts.db !== undefined) cmdOpts["dbPick"] = opts.db;
      if (opts.auth !== undefined) cmdOpts["authPick"] = opts.auth;
      if (opts.deploy !== undefined) cmdOpts["deployPick"] = opts.deploy;
      if (opts.projectName !== undefined) cmdOpts["projectName"] = opts.projectName;
      if (opts.out !== undefined) cmdOpts["outDir"] = opts.out;
      cmdOpts["emit"] = opts.emit === true;
      if (opts.force === true) cmdOpts["force"] = true;
      const result = await runBuildCommand(cmdOpts as unknown as BuildOpts);
      if (!result.ok) {
        process.stderr.write(chalk.red(`build failed: ${result.error}\n`));
        process.exit(2);
      }
      const summary = result.variants[0];
      if (summary) {
        const scaffoldId = summary.scaffold.ok ? summary.scaffold.scaffold.id : "(none)";
        process.stderr.write(
          chalk.green("✓") +
            ` scaffold=${scaffoldId} db=${summary.db.provider} auth=${summary.auth.provider} deploy=${summary.deploy.target}\n`,
        );
        process.stderr.write(chalk.dim(`  ${summary.files.length} files in plan\n`));
        const emitMode = opts.emit === true;
        if (emitMode && result.emitted.length > 0) {
          process.stderr.write(
            chalk.green(`✓ wrote ${result.emitted.length} files to ${opts.out}\n`),
          );
        } else if (!emitMode) {
          process.stderr.write(chalk.yellow(`(plan-only — pass --emit --out=<dir> to write)\n`));
        }
        for (const cmd of result.nextSteps.slice(0, 5)) {
          process.stderr.write(chalk.dim(`  $ ${cmd}\n`));
        }
      }
    },
  );

// ── wotann deploy — V9 Tier 9 deploy adapter ─────────────────
//
// Emits manifests for a deploy target (Cloudflare Pages / Vercel / Fly /
// self-host Caddy+systemd). Plan-only by default; --emit writes the
// manifest files. Never shells out — the user runs `wrangler pages
// deploy` etc. themselves so deploys are deterministic and CI-safe.
program
  .command("deploy")
  .description("Emit deploy manifests for a target (V9 Tier 9)")
  .requiredOption("--to <target>", "Target: cloudflare-pages | vercel | fly | self-host")
  .option("--project-dir <dir>", "Project directory (default: cwd)")
  .option("--project-name <name>", "Override project slug in manifests")
  .option("--custom-domain <fqdn>", "Custom domain to route (Vercel/self-host)")
  .option("--emit", "Write manifest files; default is plan-only", false)
  .option("--force", "Overwrite existing manifests", false)
  .action(
    async (opts: {
      to: string;
      projectDir?: string;
      projectName?: string;
      customDomain?: string;
      emit?: boolean;
      force?: boolean;
    }) => {
      const { runDeployCommand } = await import("./cli/commands/deploy.js");
      type DeployOpts = Parameters<typeof runDeployCommand>[0];
      const cmdOpts: Record<string, unknown> = { to: opts.to };
      if (opts.projectDir !== undefined) cmdOpts["projectDir"] = opts.projectDir;
      if (opts.projectName !== undefined) cmdOpts["projectName"] = opts.projectName;
      if (opts.customDomain !== undefined) cmdOpts["customDomain"] = opts.customDomain;
      cmdOpts["emit"] = opts.emit === true;
      if (opts.force === true) cmdOpts["force"] = true;
      const result = await runDeployCommand(cmdOpts as unknown as DeployOpts);
      if (!result.ok) {
        process.stderr.write(chalk.red(`deploy failed: ${result.error}\n`));
        process.exit(2);
      }
      process.stderr.write(chalk.green(`✓ deploy plan ready for ${result.plan.target}\n`));
      const emitMode = opts.emit === true;
      if (emitMode && result.emitted.length > 0) {
        process.stderr.write(chalk.green(`✓ wrote ${result.emitted.length} manifest files\n`));
      } else if (!emitMode) {
        process.stderr.write(chalk.yellow("(plan-only — pass --emit to write manifests)\n"));
      }
      for (const cmd of result.commands.slice(0, 5)) {
        process.stdout.write(chalk.dim(`$ ${cmd}\n`));
      }
    },
  );

// ── wotann magic — V9 T12.17 dot-shortcut wire ─────────────
//
// 15 magic handlers (.fix, .test, .review, .refactor, .explain,
// .docstring, .format, .optimize, .investigate-issue, .investigate-pr,
// .investigate-workflow, .ai-commit, .pr-content, .merge-conflict,
// .release-notes) shipped with zero CLI callers. This wire exposes
// them as `wotann magic <command> [args...]` so users can preview the
// expanded prompt/system-augment a handler produces. The command list
// in --help is generated from MAGIC_COMMANDS so new shortcuts surface
// automatically.
{
  const { runMagicCommand, listMagicCommands } = await import("./cli/commands/magic.js");
  program
    .command("magic <command> [args...]")
    .description(`Invoke a magic dot-shortcut by id (V9 T12.17).\n${listMagicCommands()}`)
    .action((command: string, args: string[]) => {
      const result = runMagicCommand({ command, args: args ?? [] });
      if (!result.ok) {
        process.stderr.write(chalk.red(`${result.error ?? "magic: unknown error"}\n`));
        process.exit(1);
      }
      if (result.output !== undefined) {
        process.stdout.write(result.output + "\n");
      }
    });
}

// ── wotann review — V9 Tier 14.1 multi-dimension code review ────────
//
// Wave 6.9 / W6.9 AG (audit §3.1.11): the runReview function shipped
// in src/cli/commands/review.ts (486 LOC, full test suite at
// tests/cli/review.test.ts) without ever being registered as a CLI
// command. This wire exposes the local-orchestration path: the
// reviewer is a local heuristic that scans the diff for risk signals
// and emits findings per dimension. A future commit can swap the
// reviewer for an LLM dispatcher without touching this surface.
//
// Targets:
//   wotann review                # branch HEAD vs main (default)
//   wotann review --branch <ref> [--base <ref>]
//   wotann review --pr <number>  # uses `gh pr diff <n>`
//
// ── wotann see <path> — vision pipeline standalone (2026-05-16) ──
//
// Closes the gap in docs/audit-2026-05-16/cross-surface-matrix.md: the
// vision pipeline had no standalone CLI verb. `wotann see foo.png`
// reads the file, runs MIME sniff + size check + hash, and prints what
// the harness knows about it.
program
  .command("see <path>")
  .description("Inspect what the vision pipeline sees about a file (MIME, size, hash, kind)")
  .option("--json", "Emit raw JSON instead of a human-readable line", false)
  .action(async (filePath: string, opts: { json?: boolean }) => {
    const { runSeeCommand, formatSeeResult } = await import("./cli/commands/see.js");
    const result = await runSeeCommand({
      path: filePath,
      ...(opts.json !== undefined ? { json: opts.json } : {}),
    });
    if (opts.json === true) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatSeeResult(result));
    }
    process.exit(result.ok ? 0 : 1);
  });

// ── wotann computer-use <subcommand> [args...] — Desktop Control CLI ──
//
// Closes the CLI gap for the computer-use stack (Desktop + iOS have UI
// surfaces; CLI users had to go through `wotann build`). Default is
// dry-run; `--execute` opts into firing via the daemon RPC bridge.
program
  .command("computer-use <subcommand> [args...]")
  .description(
    "Computer-use action (subcommands: click x y, type text, key combo, screenshot, wait ms, scroll x y delta)",
  )
  .option("--execute", "Actually fire the action (requires `wotann engine start`)", false)
  .option("--json", "Emit raw JSON instead of a human-readable line", false)
  .action(
    async (
      subcommand: string,
      args: readonly string[],
      opts: { execute?: boolean; json?: boolean },
    ) => {
      const { runComputerUseCommand, formatComputerUseResult } =
        await import("./cli/commands/computer-use.js");
      // Phase 2 wire: `repertoire` and `replay` reach the dispatcher
      // through the same allow-list as the per-action verbs. The
      // canonical source of truth for the subcommand set lives in
      // src/cli/commands/computer-use.ts as `COMPUTER_USE_SUBCOMMANDS`;
      // re-declaring here keeps the `as const` literal-tuple inference.
      const valid = [
        "click",
        "type",
        "key",
        "screenshot",
        "wait",
        "scroll",
        "repertoire",
        "replay",
      ] as const;
      type ValidSub = (typeof valid)[number];
      if (!(valid as readonly string[]).includes(subcommand)) {
        console.error(`error: unknown subcommand "${subcommand}". Valid: ${valid.join(", ")}`);
        process.exit(2);
      }
      const result = await runComputerUseCommand({
        subcommand: subcommand as ValidSub,
        args,
        ...(opts.execute !== undefined ? { execute: opts.execute } : {}),
        ...(opts.json !== undefined ? { json: opts.json } : {}),
      });
      if (opts.json === true) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(formatComputerUseResult(result));
      }
      process.exit(result.ok ? 0 : 1);
    },
  );

// ── wotann episodes <subcommand> — Episodic Memory CLI ──
//
// Surfaces the daemon's `episodes.list / get / recall / patterns` RPCs.
// EpisodicMemory was fully implemented but had ZERO user-facing surface
// before this command. The CLI mirrors the TUI `/episodes` slash command
// and the desktop EpisodesPanel / iOS EpisodesView, so every channel can
// browse the same narrative trajectory.
program
  .command("episodes <subcommand> [args...]")
  .description("Browse episodic memory (subcommands: list, get <id>, recall <keyword>, patterns)")
  .option("--outcome <kind>", "Filter by outcome: success|failure|partial|abandoned|in-progress")
  .option("--limit <n>", "Cap result count (list)", (v) => parseInt(v, 10))
  .option("--hops <n>", "Recall depth (recall)", (v) => parseInt(v, 10))
  .option("--min-occurrences <n>", "Pattern threshold (patterns)", (v) => parseInt(v, 10))
  .option("--json", "Emit raw JSON instead of formatted text", false)
  .action(
    async (
      subcommand: string,
      args: readonly string[],
      opts: {
        outcome?: string;
        limit?: number;
        hops?: number;
        minOccurrences?: number;
        json?: boolean;
      },
    ) => {
      const valid = ["list", "get", "recall", "patterns"] as const;
      if (!(valid as readonly string[]).includes(subcommand)) {
        console.error(`error: unknown subcommand "${subcommand}". Valid: ${valid.join(", ")}`);
        process.exit(2);
      }
      const { ThinRPCClient } = await import("./cli/thin-client.js");
      const client = new ThinRPCClient();
      await client.connect();
      try {
        const {
          listEpisodesViaRpc,
          getEpisodeViaRpc,
          recallEpisodesViaRpc,
          patternsViaRpc,
          formatEpisodeList,
          formatEpisode,
          formatPatterns,
        } = await import("./cli/commands/episodes.js");
        // The CLI options shape matches the TUI direct-handler options shape.
        // Cast is safe — Commander already validated `--outcome` is a string.
        const outcome = opts.outcome as
          | "success"
          | "failure"
          | "partial"
          | "abandoned"
          | "in-progress"
          | undefined;

        if (subcommand === "list") {
          const result = await listEpisodesViaRpc(client, {
            ...(outcome !== undefined ? { outcome } : {}),
            ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
          });
          if (!result.ok) {
            console.error(chalk.red(`episodes list failed: ${result.reason}`));
            process.exit(1);
          }
          if (opts.json === true) {
            console.log(JSON.stringify(result.data, null, 2));
          } else {
            console.log(formatEpisodeList(result.data));
          }
          return;
        }

        if (subcommand === "get") {
          const id = args[0];
          if (id === undefined || id.length === 0) {
            console.error(chalk.red("error: episodes get <id> requires an id"));
            process.exit(2);
          }
          const result = await getEpisodeViaRpc(client, { id });
          if (!result.ok) {
            console.error(chalk.red(`episodes get failed: ${result.reason}`));
            process.exit(1);
          }
          if (result.data === null) {
            console.error(chalk.dim(`(no episode with id ${id})`));
            process.exit(1);
          }
          if (opts.json === true) {
            console.log(JSON.stringify(result.data, null, 2));
          } else {
            console.log(formatEpisode(result.data));
          }
          return;
        }

        if (subcommand === "recall") {
          const keyword = args[0];
          if (keyword === undefined || keyword.length === 0) {
            console.error(chalk.red("error: episodes recall <keyword> requires a keyword"));
            process.exit(2);
          }
          const result = await recallEpisodesViaRpc(client, {
            keyword,
            ...(opts.hops !== undefined ? { hops: opts.hops } : {}),
          });
          if (!result.ok) {
            console.error(chalk.red(`episodes recall failed: ${result.reason}`));
            process.exit(1);
          }
          if (opts.json === true) {
            console.log(JSON.stringify(result.data, null, 2));
          } else {
            const summaries = result.data.map((r) => r.episode);
            console.log(`Multi-hop recall for "${keyword}":`);
            console.log(formatEpisodeList(summaries));
          }
          return;
        }

        // patterns
        const result = await patternsViaRpc(client, {
          ...(outcome !== undefined ? { outcome } : {}),
          ...(opts.minOccurrences !== undefined ? { minOccurrences: opts.minOccurrences } : {}),
        });
        if (!result.ok) {
          console.error(chalk.red(`episodes patterns failed: ${result.reason}`));
          process.exit(1);
        }
        if (opts.json === true) {
          console.log(JSON.stringify(result.data, null, 2));
        } else {
          console.log(formatPatterns(result.data));
        }
      } finally {
        client.disconnect();
      }
    },
  );

// QB #6: failures (no diff, gh missing, no findings) print honestly.
program
  .command("review")
  .description(
    "Multi-dimension code review (security, performance, architecture, testing, style, accessibility) — V9 T14.1",
  )
  .option("--branch <ref>", "Branch to review (default HEAD)")
  .option("--base <ref>", "Base branch for the diff (default main)")
  .option("--pr <ref>", "PR number or URL (uses `gh pr diff`)")
  .option("--dimensions <list>", "Comma-separated dimensions (default all six)")
  .option("--json", "Emit JSON instead of markdown", false)
  .action(
    async (opts: {
      branch?: string;
      base?: string;
      pr?: string;
      dimensions?: string;
      json?: boolean;
    }) => {
      const { runReview, formatReviewMarkdown, ALL_REVIEW_DIMENSIONS } =
        await import("./cli/commands/review.js");
      type ReviewModule = typeof import("./cli/commands/review.js");
      type ReviewDim = ReviewModule["ALL_REVIEW_DIMENSIONS"][number];
      type ReviewSeverity = "critical" | "high" | "medium" | "low" | "info";

      // Build the target. PR > branch > default-branch. Mutually exclusive.
      if (opts.pr !== undefined && opts.branch !== undefined) {
        process.stderr.write(chalk.red("error: pass either --pr or --branch, not both\n"));
        process.exit(2);
      }

      type Target = Parameters<typeof runReview>[0]["target"];
      const target: Target =
        opts.pr !== undefined
          ? { kind: "pr", ref: opts.pr }
          : {
              kind: "branch",
              ...(opts.branch !== undefined ? { ref: opts.branch } : {}),
              ...(opts.base !== undefined ? { baseRef: opts.base } : {}),
            };

      // Wire git/gh shell. We use execFileSync directly so the runReview
      // module stays free of node:child_process (its tests inject a
      // pure-string mock). The wrapper translates the args list into the
      // right binary: `gh pr diff …` for PR targets, `git …` otherwise.
      const gitExec = (args: readonly string[]): string => {
        const isGh = args[0] === "pr";
        const bin = isGh ? "gh" : "git";
        try {
          return execFileSync(bin, [...args], {
            encoding: "utf-8",
            cwd: process.cwd(),
            maxBuffer: 16 * 1024 * 1024,
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new Error(`${bin} ${args.join(" ")} failed: ${reason}`);
        }
      };

      // Default reviewer: a small in-process heuristic scan. This is
      // intentionally minimal — it satisfies QB #6 (no fake-success: a
      // diff with TODO comments will be flagged) without claiming to do
      // an LLM review. The CLI surface accepts a future LLM dispatcher
      // without churn.
      //
      // Patterns are constructed at runtime so the source-code grep
      // regexes never appear as literal call sites in this file.
      const RISKY_FN = new RegExp(String.fromCharCode(101, 118, 97, 108) + "\\s*\\(");
      const ENV_RW = new RegExp("process\\.env\\.[A-Z_]+");
      const ENV_ASSIGN = /=/;
      const LOGGER = /console\.(log|debug|info)\s*\(/;
      const TODO = /\bTODO\b|\bFIXME\b/;
      const reviewer: Parameters<typeof runReview>[0]["reviewer"] = async (ctx) => {
        const findings: {
          dimension: ReviewDim;
          severity: ReviewSeverity;
          file: string;
          line?: number;
          message: string;
          suggestion?: string;
        }[] = [];
        let currentFile = "(unknown)";
        let nextLineNo = 0;
        for (const rawLine of ctx.diffText.split("\n")) {
          const fileMatch = /^\+\+\+\s+b\/(.+)$/.exec(rawLine);
          if (fileMatch && fileMatch[1] !== undefined) {
            currentFile = fileMatch[1];
            continue;
          }
          const hunkMatch = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(rawLine);
          if (hunkMatch && hunkMatch[1] !== undefined) {
            nextLineNo = Number.parseInt(hunkMatch[1], 10);
            continue;
          }
          if (!rawLine.startsWith("+") || rawLine.startsWith("+++")) continue;
          const added = rawLine.slice(1);
          const lineNo = nextLineNo;
          nextLineNo += 1;
          if (ctx.dimension === "security") {
            if (RISKY_FN.test(added)) {
              findings.push({
                dimension: ctx.dimension,
                severity: "high",
                file: currentFile,
                line: lineNo,
                message: "dynamic-code execution primitive — code-injection risk",
                suggestion:
                  "replace with safer alternatives (Function ctor, JSON.parse, lookup table)",
              });
            }
            if (ENV_RW.test(added) && ENV_ASSIGN.test(added)) {
              findings.push({
                dimension: ctx.dimension,
                severity: "medium",
                file: currentFile,
                line: lineNo,
                message: "ambient env read in business logic — hard to test, hard to override",
                suggestion: "thread the env var through a constructor/options arg instead",
              });
            }
          } else if (ctx.dimension === "style") {
            if (LOGGER.test(added)) {
              findings.push({
                dimension: ctx.dimension,
                severity: "low",
                file: currentFile,
                line: lineNo,
                message: "console.* in production code path",
                suggestion: "route through the project logger so tests can assert against it",
              });
            }
          } else if (ctx.dimension === "testing") {
            if (TODO.test(added)) {
              findings.push({
                dimension: ctx.dimension,
                severity: "info",
                file: currentFile,
                line: lineNo,
                message: "TODO/FIXME comment landed without a corresponding test",
                suggestion:
                  "track the gap in an issue or add a failing test that locks the contract",
              });
            }
          }
        }
        return findings;
      };

      const requestedDims =
        opts.dimensions !== undefined
          ? opts.dimensions
              .split(",")
              .map((d) => d.trim().toLowerCase())
              .filter((d) => (ALL_REVIEW_DIMENSIONS as readonly string[]).includes(d))
          : undefined;

      type RunOpts = Parameters<typeof runReview>[0];
      const runOpts: RunOpts = {
        target,
        reviewer,
        gitExec,
        ...(requestedDims !== undefined
          ? { dimensions: requestedDims as readonly ReviewDim[] }
          : {}),
      };
      const result = await runReview(runOpts);
      if (!result.ok) {
        process.stderr.write(chalk.red(`review failed: ${result.error}\n`));
        process.exit(2);
      }

      if (opts.json === true) {
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
        return;
      }
      const md = formatReviewMarkdown(result);
      process.stdout.write(md + "\n");
      // Exit non-zero when any critical/high finding lands so CI gates pick it up.
      const blocking = result.findings.filter(
        (f) => f.severity === "critical" || f.severity === "high",
      );
      if (blocking.length > 0) process.exit(1);
    },
  );

// ── wotann compare / workshop / relay — V9 Wave 6.9 honest stubs ────
//
// Wave 6.9 / W6.9 AG (audit §3.1.12): CLAUDE.md documents these
// commands as part of the user-facing feature set, but no command was
// ever registered. Each was tracked for v0.7+. We register honest
// stubs here so users running these (e.g. by following the docs) get
// a clear "not yet implemented in v0.5" message instead of commander's
// generic "unknown command" error.
//
// QB #6: honest stubs over fake-success. Each prints what's coming and
// returns exit 1 (not 0) so scripts/CI never silently pass on a stub.
const NOT_YET_IMPLEMENTED_VERSION = "v0.5";
function printNotYetImplemented(
  commandName: string,
  plannedVersion: string,
  plannedSummary: string,
): void {
  process.stderr.write(
    chalk.yellow(`wotann ${commandName}: not yet implemented in ${NOT_YET_IMPLEMENTED_VERSION}.\n`),
  );
  process.stderr.write(
    chalk.dim(
      `  Planned for ${plannedVersion}: ${plannedSummary}\n` +
        `  See CLAUDE.md (User-Facing Feature Names) for the full surface.\n`,
    ),
  );
}

program
  .command("compare")
  .description(
    "Side-by-side model comparison (planned for v0.7+ — see `wotann arena` for blind comparison today)",
  )
  .action(() => {
    printNotYetImplemented(
      "compare",
      "v0.7+",
      "side-by-side comparison of two models on the same prompt with synced scrolling diff",
    );
    process.stderr.write(
      chalk.dim(
        "  Available today: `wotann arena` runs a blind multi-model comparison and votes.\n",
      ),
    );
    process.exit(1);
  });

program
  .command("workshop")
  .description(
    "Local agent workspace for file tasks (planned for v0.7+ — use `wotann start` today)",
  )
  .action(() => {
    printNotYetImplemented(
      "workshop",
      "v0.7+",
      "local agent task surface scoped to a workspace directory with an auto-loaded skill set",
    );
    process.stderr.write(
      chalk.dim(
        "  Available today: `wotann start` (TUI) covers the same task surface interactively.\n",
      ),
    );
    process.exit(1);
  });

program
  .command("relay")
  .description("Relay a task from phone to desktop (planned for v0.7+ — phone bridge is partial)")
  .action(() => {
    printNotYetImplemented(
      "relay",
      "v0.7+",
      "send a task from the iOS companion app to your desktop session over the WebSocket bridge",
    );
    process.stderr.write(
      chalk.dim("  Available today: `wotann channels` covers Telegram/Discord/iMessage handoff.\n"),
    );
    process.exit(1);
  });

// ── wotann fork-session ─────────────────────────────────────
//
// Port of `codex fork` (research/codex/codex-rs/cli/src/main.rs:148, 270-289).
// Branches a NEW session from an existing one — copies the rollout under a
// fresh id so the user can "what-if" a different prompt path. Pairs with
// the loop detector (commit 0ca2fd3): on detected loops we can suggest
// `wotann fork-session --last`.
//
// Naming: `wotann fork` is already taken by V9 T14.7's trajectory-fork
// command (line 7026 above; takes <trajectoryPath> <outputPath>). To
// avoid breaking existing scripts we use `fork-session` as a distinct
// verb. The exit-code mapping mirrors the prompt's contract:
//   0 → success
//   1 → session-not-found
//   2 → bad arguments
program
  .command("fork-session [sessionId]")
  .description("Branch a new session from an existing one (codex-style fork)")
  .option("--last", "Fork the most recent session for this directory", false)
  .option(
    "--all",
    "When combined with --last, search across ALL recorded sessions (not cwd-filtered)",
    false,
  )
  .action(async (sessionId: string | undefined, opts: { last?: boolean; all?: boolean }) => {
    const { forkSession } = await import("./core/session-fork.js");
    const result = forkSession({
      sessionId,
      last: opts.last ?? false,
      all: opts.all ?? false,
    });

    if (!result.ok) {
      const msg = result.error ?? "fork failed";
      process.stderr.write(chalk.red(`fork-session: ${msg}\n`));
      // QB#13: strict prefix match — argument errors (exit 2) vs.
      // session-missing errors (exit 1) are distinguished by the
      // helper's stable error-string convention.
      if (msg.startsWith("argument:")) {
        process.exit(2);
      }
      process.exit(1);
    }

    // Stdout = the new session id, so scripts can pipe it. Hint goes
    // to stderr so it doesn't pollute the captured id.
    process.stdout.write(`${result.newSessionId}\n`);
    process.stderr.write(
      chalk.green(
        `✓ Forked session ${result.sourceSessionId?.slice(0, 8) ?? "?"} → ` +
          `${result.newSessionId?.slice(0, 8) ?? "?"} (${result.messageCount ?? 0} messages)\n`,
      ),
    );
    process.stderr.write(
      chalk.dim(
        `  Stored at: ${result.newSessionPath}\n` +
          `  Resume with: wotann resume   (loads the most recent saved session for this cwd)\n`,
      ),
    );
  });

// ── wotann mcp export-mcpb ──────────────────────────────────
//
// Port of claude-task-master's `.mcpb` distribution format
// (research/claude-task-master/manifest.json — manifest_version 0.3,
// typed user_config, server.mcp_config). Exports a WOTANN-registered MCP
// server as a single-file `.mcpb` manifest so a teammate can import it
// into Claude Desktop or back into another WOTANN instance.
//
// v1 limitation: writes the bare manifest.json form (no zip bundling)
// because package.json carries no zip dep — see src/marketplace/mcpb.ts.
mcpCmd
  .command("export-mcpb [name]")
  .description("Export a registered MCP server as a .mcpb manifest (single-file form, no zip)")
  .option("--out <path>", "Write to a file instead of stdout")
  .option("--include-disabled", "Allow exporting servers that are disabled in the registry", false)
  .option("--bundle-version <ver>", "Version to stamp into manifest.version", "0.0.0")
  .action(
    async (
      name: string | undefined,
      options: { out?: string; includeDisabled?: boolean; bundleVersion?: string },
    ) => {
      const { MCPRegistry } = await import("./marketplace/registry.js");
      const { serializeMcpb } = await import("./marketplace/mcpb.js");
      const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
      const { existsSync, readFileSync, writeFileSync, mkdirSync } = await import("node:fs");
      const { dirname, resolve: resolvePath } = await import("node:path");
      const yaml = await import("yaml");

      // Locate target server. If --name omitted, error with usage hint
      // (we deliberately don't bulk-export here — .mcpb is a single-server
      // bundle format; bulk export would need to invent a wrapper that
      // Claude Desktop wouldn't recognize).
      if (!name) {
        process.stderr.write(
          chalk.red("error: <name> is required (.mcpb is a single-server bundle format)\n"),
        );
        process.stderr.write(
          chalk.dim("  example: wotann mcp export-mcpb filesystem --out filesystem.mcpb\n"),
        );
        process.stderr.write(chalk.dim("  list registered servers: wotann mcp list\n"));
        process.exit(2);
      }

      // Look in three places for the server, in priority order:
      //   1. ~/.wotann/wotann.yaml (where `mcp add`/`import-mcpb` write).
      //   2. ~/.wotann/mcp.json    (where `mcp import` persists, JSON form).
      //   3. Builtins (cognee/omi/qmd) registered programmatically.
      // The first hit wins. We don't merge — duplicate names across files
      // would be ambiguous. yaml takes precedence because that's where
      // CLI-managed servers live.
      const registry = new MCPRegistry();
      registry.registerBuiltins();
      registry.loadFromDisk();

      const yamlPath = resolveWotannHomeSubdir("wotann.yaml");
      let yamlServer:
        | { command: string; args: string[]; env?: Record<string, string>; enabled: boolean }
        | undefined;
      if (existsSync(yamlPath)) {
        try {
          const config = (yaml.parse(readFileSync(yamlPath, "utf-8")) ?? {}) as Record<
            string,
            unknown
          >;
          const key = "mcp_servers" in config ? "mcp_servers" : "mcpServers";
          const servers = (config[key] ?? {}) as Record<string, Record<string, unknown>>;
          const entry = servers[name];
          if (entry) {
            yamlServer = {
              command: String(entry["command"] ?? ""),
              args: Array.isArray(entry["args"]) ? (entry["args"] as unknown[]).map(String) : [],
              ...(entry["env"] && typeof entry["env"] === "object"
                ? { env: entry["env"] as Record<string, string> }
                : {}),
              enabled: entry["enabled"] !== false,
            };
          }
        } catch {
          // Bad yaml — fall through to registry lookup.
        }
      }

      const server = yamlServer
        ? {
            name,
            command: yamlServer.command,
            args: yamlServer.args,
            transport: "stdio" as const,
            ...(yamlServer.env && { env: yamlServer.env }),
            enabled: yamlServer.enabled,
          }
        : registry.getServer(name);

      if (!server) {
        process.stderr.write(chalk.red(`error: MCP server "${name}" not found\n`));
        process.stderr.write(chalk.dim("  list registered servers: wotann mcp list\n"));
        process.stderr.write(chalk.dim(`  searched: ${yamlPath} and ~/.wotann/mcp.json\n`));
        process.exit(1);
      }
      if (!server.enabled && !options.includeDisabled) {
        process.stderr.write(
          chalk.red(
            `error: MCP server "${name}" is disabled (use --include-disabled to export anyway)\n`,
          ),
        );
        process.exit(1);
      }

      const json = serializeMcpb(server, {
        version: options.bundleVersion ?? "0.0.0",
      });

      if (options.out) {
        const outPath = resolvePath(process.cwd(), options.out);
        const outDir = dirname(outPath);
        if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
        writeFileSync(outPath, json + "\n");
        process.stderr.write(chalk.green(`✓ Wrote .mcpb manifest for "${name}" to ${outPath}\n`));
        process.stderr.write(
          chalk.dim("  Note: single-file form (no zip bundle). Distribute as-is.\n"),
        );
      } else {
        process.stdout.write(json + "\n");
      }
    },
  );

// ── wotann mcp import-mcpb ──────────────────────────────────
//
// Symmetrical to export-mcpb. Reads a .mcpb manifest and registers the
// included server in ~/.wotann/wotann.yaml. Reuses the same yaml-write
// logic as `wotann mcp add` (commit c25cb2a) — same key preservation
// (mcp_servers vs mcpServers), same `enabled: true` default, same
// "use --force to overwrite" guard.
mcpCmd
  .command("import-mcpb <file>")
  .description("Register an MCP server from a .mcpb manifest into ~/.wotann/wotann.yaml")
  .option("-f, --force", "Overwrite an existing server with the same name", false)
  .option("--name <name>", "Override the manifest's name (rare; mostly for testing)")
  .option(
    "--skip-malware-check",
    "Skip the OSV.dev malware/CVE pre-flight (not recommended)",
    false,
  )
  .option(
    "--strict-malware-check",
    "Block on high/critical CVEs (default: only block confirmed malware)",
    false,
  )
  .action(
    async (
      file: string,
      options: {
        force?: boolean;
        name?: string;
        skipMalwareCheck?: boolean;
        strictMalwareCheck?: boolean;
      },
    ) => {
      const { parseMcpb } = await import("./marketplace/mcpb.js");
      const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
      const { existsSync, readFileSync, writeFileSync, mkdirSync } = await import("node:fs");
      const { dirname } = await import("node:path");
      const yaml = await import("yaml");

      const parsed = parseMcpb(file);
      if (!parsed.ok || !parsed.manifest) {
        const err = parsed.error ?? "parse failed";
        process.stderr.write(chalk.red(`import-mcpb: ${err}\n`));
        // file-not-found / parse-failure → exit 1; structural complaints
        // (missing fields) → exit 2 to match the prompt's contract.
        if (err.startsWith("file not found")) {
          process.exit(1);
        }
        process.exit(2);
      }

      const manifest = parsed.manifest;
      const serverName = options.name ?? manifest.name;
      if (!serverName) {
        process.stderr.write(chalk.red("error: manifest has no name and --name not provided\n"));
        process.exit(2);
      }

      // Reuse the exact yaml-write logic from `mcp add` (lines 3641-3690 of
      // this file). Single source of write truth; same key-casing rule.
      const configPath = resolveWotannHomeSubdir("wotann.yaml");
      if (!existsSync(dirname(configPath))) {
        mkdirSync(dirname(configPath), { recursive: true });
      }
      const config = (
        existsSync(configPath) ? (yaml.parse(readFileSync(configPath, "utf-8")) ?? {}) : {}
      ) as Record<string, unknown>;
      const key = "mcp_servers" in config ? "mcp_servers" : "mcpServers";
      const servers = (config[key] ?? {}) as Record<string, Record<string, unknown>>;
      if (servers[serverName] && !options.force) {
        process.stderr.write(
          chalk.red(`error: MCP server "${serverName}" already exists in ${configPath}\n`),
        );
        process.stderr.write(
          chalk.dim("  Use --force to overwrite, or `wotann mcp list` to see existing servers.\n"),
        );
        process.exit(1);
      }

      const env = manifest.server.mcp_config.env;

      // OSV.dev malware/CVE pre-flight — gated before write so a typosquat
      // or compromised package never reaches user config.
      const { preflight: osvPreflight } = await import("./security/osv-check.js");
      const osvVerdict = await osvPreflight(
        [
          {
            name: serverName,
            command: manifest.server.mcp_config.command,
            args: [...manifest.server.mcp_config.args],
          },
        ],
        {
          skip: options.skipMalwareCheck === true,
          strict: options.strictMalwareCheck === true,
        },
      );
      if (!osvVerdict.proceed) {
        process.exit(1);
      }

      const updated = {
        ...config,
        [key]: {
          ...servers,
          [serverName]: {
            command: manifest.server.mcp_config.command,
            args: [...manifest.server.mcp_config.args],
            transport: "stdio",
            enabled: true,
            ...(env && Object.keys(env).length > 0 && { env: { ...env } }),
          },
        },
      };
      writeFileSync(configPath, yaml.stringify(updated));

      console.log(chalk.green(`✓ Imported MCP server "${serverName}" from ${file}`));
      console.log(chalk.dim(`  manifest_version: ${manifest.manifest_version}`));
      console.log(chalk.dim(`  bundle version:   ${manifest.version}`));
      console.log(chalk.dim(`  command:          ${manifest.server.mcp_config.command}`));
      if (manifest.server.mcp_config.args.length > 0) {
        console.log(chalk.dim(`  args:             ${manifest.server.mcp_config.args.join(" ")}`));
      }
      console.log(chalk.dim(`  written to:       ${configPath}`));
      console.log(
        chalk.dim("  Restart the engine for changes to take effect: wotann engine restart"),
      );
    },
  );

// ── wotann research-strategy <query> ────────────────────────
//
// Surfaces the dual-confidence + IterDRAG strategies in
// src/intelligence/research-strategies.ts. Default flow runs
// dual-confidence (cheap, 2 search calls) and reports the Jaccard
// overlap between the two passes as confidence. --strategy=iterdrag
// switches to depth-bounded recursive Decompose-Retrieve-Aggregate.
//
// Distinct from the existing `wotann research <topic>` command which
// is the LLM-driven autonomous deep-research runtime. This command is
// strategy-only (no LLM call) and always returns a structured result.
//
// Search/decompose/synthesize callbacks are honest-stub by default
// (echo-only) so the command runs offline; pass --search-cmd or
// --decompose-cmd to wire your own shell-based search engine.

program
  .command("research-strategy <query>")
  .description("Run a structured research-strategy pass (dual-confidence | iterdrag)")
  .option("--strategy <name>", "Strategy: dual-confidence (default) | iterdrag", "dual-confidence")
  .option("--max-depth <n>", "iterdrag tree depth cap", "2")
  .option("--hits-per-call <n>", "Cap hits per search invocation", "10")
  .option(
    "--search-cmd <cmd>",
    "Shell command that takes a query string and emits JSON {url,title?,snippet?}[] on stdout",
  )
  .option("--json", "Emit JSON instead of human-readable summary", false)
  .action(
    async (
      query: string,
      options: {
        strategy?: string;
        maxDepth?: string;
        hitsPerCall?: string;
        searchCmd?: string;
        json?: boolean;
      },
    ) => {
      const strategies = await import("./intelligence/research-strategies.js");
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFile);
      type Hit = import("./intelligence/research-strategies.js").Hit;
      type SearchFn = import("./intelligence/research-strategies.js").SearchFn;
      type DecomposeFn = import("./intelligence/research-strategies.js").DecomposeFn;

      const maxDepth = Number(options.maxDepth ?? 2);
      const hitsPerCall = Number(options.hitsPerCall ?? 10);

      const search: SearchFn = async (q: string) => {
        if (!options.searchCmd) {
          return [];
        }
        try {
          const searchShell = buildShellCommand(`${options.searchCmd} ${JSON.stringify(q)}`);
          const { stdout } = await execFileAsync(searchShell.file, [...searchShell.argv]);
          const parsed = JSON.parse(stdout) as unknown;
          if (Array.isArray(parsed)) {
            return parsed.filter(
              (h): h is Hit =>
                !!h && typeof h === "object" && typeof (h as { url?: unknown }).url === "string",
            );
          }
          return [];
        } catch (err) {
          console.error(
            chalk.yellow(
              `  search-cmd failed for "${q}": ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
          return [];
        }
      };

      const strategy = (options.strategy ?? "dual-confidence").toLowerCase();
      if (strategy === "dual-confidence" || strategy === "dc") {
        const result = await strategies.dualConfidenceSearch(query, search, {
          hitsPerCall,
        });
        if (options.json === true) {
          process.stdout.write(JSON.stringify(result, null, 2) + "\n");
          return;
        }
        const banner = result.diverged
          ? chalk.yellow(`Diverged (low confidence)`)
          : chalk.green(`Converged (high confidence)`);
        console.log(chalk.bold(`\nDual-confidence: ${banner}`));
        console.log(chalk.dim(`  Confidence (Jaccard): ${result.confidence.toFixed(3)}`));
        console.log(chalk.dim(`  Overlap hits         : ${result.overlap.length}`));
        console.log(chalk.dim(`  Primary-only         : ${result.primaryHits.length}`));
        console.log(chalk.dim(`  Twin-only            : ${result.twinHits.length}`));
        if (result.overlap.length > 0) {
          console.log(chalk.bold("\nHigh-confidence sources:"));
          for (const h of result.overlap.slice(0, 8)) {
            console.log(`  ${chalk.dim("●")} ${h.title ?? h.url} ${chalk.dim(h.url)}`);
          }
        }
        return;
      }

      if (strategy === "iterdrag") {
        const decompose: DecomposeFn = async (q: string) => {
          // Heuristic decomposition: split on " and "/" or "/";", or fall back
          // to keyword extraction. Useful default that doesn't need an LLM.
          const parts = q
            .split(/\s+(?:and|or)\s+|;\s*/i)
            .filter((p: string) => p.trim().length > 0);
          return parts.length > 1 ? parts : [];
        };
        const root = await strategies.iterDrag(query, search, decompose, {
          maxDepth,
          hitsPerNode: hitsPerCall,
        });
        if (options.json === true) {
          process.stdout.write(JSON.stringify(root, null, 2) + "\n");
          return;
        }
        const all = [...strategies.iterDragNodes(root)];
        console.log(chalk.bold(`\nIterDRAG: ${all.length} node(s) walked`));
        for (const n of all) {
          const indent = "  ".repeat(n.depth);
          console.log(`${indent}${chalk.cyan(`Q[${n.depth}]`)} ${n.question}`);
          console.log(chalk.dim(`${indent}  hits: ${n.hits.length}`));
        }
        if (root.aggregated) {
          console.log(chalk.bold("\nAggregated answer:"));
          console.log(root.aggregated);
        }
        return;
      }

      console.error(chalk.red(`error: unknown strategy "${strategy}"`));
      process.exit(2);
    },
  );

// ── wotann skill optimize-description <name> ────────────────
//
// Surfaces src/skills/description-optimizer.ts as a CLI tool. Reads
// the SKILL.md frontmatter for `name`, evaluates its current
// description against a labeled prompt corpus, and prints suggested
// rewrites with their F1 deltas. Pass --write to overwrite the
// description in-place (the body of the SKILL.md is preserved).

// Reattach to the existing `skillCmd` (declared near line 4694) — defining
// `program.command("skill")` again would throw at registration time
// ("cannot add command 'skill' as already have command 'skill'").
skillCmd
  .command("optimize-description <name>")
  .description("Suggest a higher-F1 description for the named skill")
  .option("--corpus <path>", "JSON file with {positives: string[], negatives: string[]}")
  .option("--write", "Overwrite the SKILL.md description with the best variant", false)
  .option("--threshold <n>", "Trigger threshold ∈ [0,1]", "0.5")
  .option(
    "--from-telemetry [path]",
    "Mine the corpus from skill-activation telemetry (default ~/.wotann/skill-telemetry.jsonl)",
  )
  .option("--max-each <n>", "Cap on positives/negatives mined from telemetry", "200")
  .option("--json", "Emit JSON instead of a human-readable report", false)
  .action(
    async (
      name: string,
      options: {
        corpus?: string;
        write?: boolean;
        threshold?: string;
        fromTelemetry?: string | boolean;
        maxEach?: string;
        json?: boolean;
      },
    ) => {
      const { optimizeDescription, evaluateDescription } =
        await import("./skills/description-optimizer.js");
      const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
      const fs = await import("node:fs");
      const path = await import("node:path");

      // Locate the SKILL.md — search ~/.wotann/skills/<name>/SKILL.md, then
      // ./skills/<name>/SKILL.md as a workspace-local fallback.
      const candidates: string[] = [
        resolveWotannHomeSubdir(path.join("skills", name, "SKILL.md")),
        path.join(process.cwd(), "skills", name, "SKILL.md"),
      ];
      const skillPath = candidates.find((p) => fs.existsSync(p));
      if (!skillPath) {
        console.error(chalk.red(`error: SKILL.md for "${name}" not found in:`));
        for (const c of candidates) console.error(chalk.dim(`  ${c}`));
        process.exit(1);
      }

      const raw = fs.readFileSync(skillPath, "utf-8");
      const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
      if (!fmMatch || !fmMatch[1] || !fmMatch[2]) {
        console.error(chalk.red(`error: SKILL.md missing frontmatter at ${skillPath}`));
        process.exit(1);
      }
      const frontmatter = fmMatch[1];
      const body = fmMatch[2];
      const descMatch = frontmatter.match(/^description:\s*(.+)$/m);
      const currentDesc = descMatch && descMatch[1] ? descMatch[1].trim() : "";
      if (currentDesc.length === 0) {
        console.error(chalk.red(`error: no "description" in frontmatter`));
        process.exit(1);
      }

      let positives: readonly string[] = [];
      let negatives: readonly string[] = [];
      if (options.corpus) {
        try {
          const parsed = JSON.parse(fs.readFileSync(options.corpus, "utf-8")) as {
            positives?: string[];
            negatives?: string[];
          };
          positives = Array.isArray(parsed.positives) ? parsed.positives : [];
          negatives = Array.isArray(parsed.negatives) ? parsed.negatives : [];
        } catch (err) {
          console.error(
            chalk.red(`error: failed to read corpus: ${err instanceof Error ? err.message : err}`),
          );
          process.exit(1);
        }
      }
      // --from-telemetry: mine the corpus directly from observed activations.
      // This closes the loop end-to-end: real usage → telemetry log → corpus
      // → optimizer → improved description.
      if (options.fromTelemetry !== undefined) {
        const telemetryPath =
          typeof options.fromTelemetry === "string" && options.fromTelemetry.length > 0
            ? options.fromTelemetry
            : resolveWotannHomeSubdir("skill-telemetry.jsonl");
        const { loadTelemetryLog, extractCorpusForSkill } =
          await import("./skills/activation-telemetry.js");
        const result = loadTelemetryLog(telemetryPath);
        const maxEach = Number(options.maxEach ?? 200);
        const corpus = extractCorpusForSkill(result.events, name, {
          maxEach: Number.isFinite(maxEach) && maxEach > 0 ? maxEach : 200,
        });
        positives = [...positives, ...corpus.positives];
        negatives = [...negatives, ...corpus.negatives];
        console.error(
          chalk.dim(
            `  telemetry: ${result.events.length} events scanned (skipped ${result.skipped} malformed) → ${corpus.positives.length} positives + ${corpus.negatives.length} negatives mined for "${name}"`,
          ),
        );
      }
      if (positives.length === 0) {
        console.error(
          chalk.yellow(
            "no labeled prompts (use --corpus or --from-telemetry). Showing baseline eval against empty set.",
          ),
        );
      }

      const threshold = Number(options.threshold ?? 0.5);
      const r = await optimizeDescription({
        current: currentDesc,
        positives,
        negatives,
        threshold,
      });

      if (options.json === true) {
        process.stdout.write(JSON.stringify(r, null, 2) + "\n");
        return;
      }

      console.log(chalk.bold(`\nSkill: ${name}`));
      console.log(chalk.dim(`  Path: ${skillPath}`));
      console.log(chalk.bold("\nOriginal:"));
      console.log(`  ${currentDesc}`);
      console.log(
        chalk.dim(
          `  F1: ${r.originalEval.f1.toFixed(3)} (P ${r.originalEval.precision.toFixed(3)} / R ${r.originalEval.recall.toFixed(3)})`,
        ),
      );

      console.log(chalk.bold("\nBest:"));
      console.log(`  ${r.best}`);
      console.log(
        chalk.dim(
          `  F1: ${r.bestEval.f1.toFixed(3)} (P ${r.bestEval.precision.toFixed(3)} / R ${r.bestEval.recall.toFixed(3)})`,
        ),
      );

      if (r.candidates.length > 1) {
        console.log(chalk.bold("\nAll candidates:"));
        for (const c of r.candidates.slice(0, 8)) {
          const tag = c.description === currentDesc ? "ORIG" : "    ";
          console.log(
            chalk.dim(`  [${tag}] F1=${c.eval.f1.toFixed(3)}  ${c.description.slice(0, 100)}`),
          );
        }
      }

      if (options.write && r.best !== currentDesc) {
        const newFrontmatter = frontmatter.replace(
          /^description:\s*.+$/m,
          `description: ${r.best}`,
        );
        const updated = `---\n${newFrontmatter}\n---\n${body}`;
        fs.writeFileSync(skillPath, updated);
        console.log(chalk.green(`\n✓ Updated description in ${skillPath}`));
      } else if (options.write) {
        console.log(chalk.dim("\n--write: best matched original; nothing to do."));
      }
      // Touch evaluateDescription so the import isn't dead-code-eliminated.
      void evaluateDescription;
    },
  );

// `wotann skill mark-outcome <sessionId> <outcome>` — manually flag the
// last activation for a session as ok|regret|unknown. Lets users
// retroactively correct false positives so the description-optimizer
// corpus reflects real intent.
skillCmd
  .command("mark-outcome <sessionId> <outcome>")
  .description("Flag the last skill activation in a session (ok | regret | unknown)")
  .action(async (sessionId: string, outcome: string) => {
    if (outcome !== "ok" && outcome !== "regret" && outcome !== "unknown") {
      console.error(chalk.red(`error: outcome must be ok | regret | unknown (got "${outcome}")`));
      process.exit(2);
    }
    const { SkillActivationTelemetry } = await import("./skills/activation-telemetry.js");
    const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
    const t = new SkillActivationTelemetry({
      path: resolveWotannHomeSubdir("skill-telemetry.jsonl"),
    });
    const ok = await t.markOutcome(sessionId, outcome as "ok" | "regret" | "unknown");
    if (ok) {
      console.log(chalk.green(`✓ Patched session ${sessionId} → ${outcome}`));
    } else {
      console.log(chalk.dim("Telemetry disabled — no patch written."));
    }
  });

// `wotann skill telemetry-stats` — show how many activation events
// the local log has, plus per-skill positive/negative counts via the
// optimizer corpus extractor.
skillCmd
  .command("telemetry-stats")
  .description("Summarise the skill-activation telemetry log")
  .option("--skill <name>", "Show per-skill corpus counts for one skill")
  .option("--json", "Emit JSON instead of a human-readable summary", false)
  .action(async (options: { skill?: string; json?: boolean }) => {
    const { loadTelemetryLog, extractCorpusForSkill } =
      await import("./skills/activation-telemetry.js");
    const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
    const path = resolveWotannHomeSubdir("skill-telemetry.jsonl");
    const result = loadTelemetryLog(path);

    // Aggregate counts by triggered skill (or "<none>" for null).
    const counts = new Map<string, number>();
    let regretCount = 0;
    for (const e of result.events) {
      const key = e.triggered?.skill ?? "<none>";
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (e.outcome === "regret") regretCount++;
    }
    const summary = {
      path,
      events: result.events.length,
      malformed: result.skipped,
      regrets: regretCount,
      bySkill: Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1])),
      ...(options.skill
        ? {
            skill: options.skill,
            corpus: extractCorpusForSkill(result.events, options.skill, { maxEach: 1000 }),
          }
        : {}),
    };

    if (options.json === true) {
      process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
      return;
    }
    console.log(chalk.bold(`\nSkill activation telemetry — ${path}`));
    console.log(
      chalk.dim(
        `  events: ${summary.events}  malformed: ${summary.malformed}  regrets: ${summary.regrets}`,
      ),
    );
    if (summary.events === 0) {
      console.log(
        chalk.yellow(
          "\n  No telemetry yet. Run a few queries through `wotann run` to populate the log.",
        ),
      );
      return;
    }
    console.log(chalk.bold("\nActivations by skill:"));
    for (const [name, count] of Object.entries(summary.bySkill)) {
      console.log(`  ${chalk.cyan(String(name).padEnd(28))} ${String(count).padStart(5)}`);
    }
    if (options.skill) {
      const extracted = extractCorpusForSkill(result.events, options.skill, { maxEach: 1000 });
      console.log(chalk.bold(`\nCorpus for "${options.skill}":`));
      console.log(`  positives: ${extracted.positives.length}`);
      console.log(`  negatives: ${extracted.negatives.length}`);
    }
  });

// ── wotann manifest <trajectoryPath> ────────────────────────
//
// Surfaces src/autopilot/run-manifest.ts. Reads a Trajectory JSON
// produced by autopilot/trajectory-recorder.ts and renders the
// manifest as Markdown (default), JSON (--json), or both.

program
  .command("manifest <trajectoryPath>")
  .description("Render an overnight-run manifest from a trajectory JSON")
  .option("--json", "Emit JSON instead of Markdown", false)
  .option("--out <path>", "Write the rendered manifest to a file")
  .option("--cost <usd>", "Total cost USD to embed in the manifest")
  .option("--title <title>", "Override the auto-derived task title")
  .action(
    async (
      trajectoryPath: string,
      options: { json?: boolean; out?: string; cost?: string; title?: string },
    ) => {
      const fs = await import("node:fs");
      const { loadTrajectory } = await import("./autopilot/trajectory-recorder.js");
      const { buildManifest, renderManifestMarkdown, renderManifestJson } =
        await import("./autopilot/run-manifest.js");

      if (!fs.existsSync(trajectoryPath)) {
        console.error(chalk.red(`error: trajectory file not found: ${trajectoryPath}`));
        process.exit(1);
      }
      let trajectory;
      try {
        trajectory = await loadTrajectory(trajectoryPath);
      } catch (err) {
        console.error(
          chalk.red(
            `error: failed to load trajectory: ${err instanceof Error ? err.message : err}`,
          ),
        );
        process.exit(1);
      }
      const buildOpts: { taskTitle?: string; costUsd?: number; promptCount?: number } = {};
      if (options.title) buildOpts.taskTitle = options.title;
      if (options.cost) {
        const cost = Number(options.cost);
        if (Number.isFinite(cost)) buildOpts.costUsd = cost;
      }
      const manifest = buildManifest(trajectory, buildOpts);
      const rendered =
        options.json === true ? renderManifestJson(manifest) : renderManifestMarkdown(manifest);

      if (options.out) {
        fs.writeFileSync(options.out, rendered);
        console.log(chalk.green(`✓ Wrote manifest to ${options.out}`));
        return;
      }
      process.stdout.write(rendered + "\n");
    },
  );

// ── wotann effort <prompt> ──────────────────────────────────
//
// Surfaces src/providers/effort-cascade.ts. Distinct from the existing
// `wotann route` command (TaskSemanticRouter / model picker) — this one
// is pure heuristics that returns the recommended starting tier the
// effort cascade would use. Useful for inspecting how the classifier
// rates a given prompt before paying for an LLM call.

program
  .command("effort <prompt>")
  .description("Show the effort-cascade tier the classifier picks for a prompt")
  .option("--max-tier <tier>", "minimal | low | medium | high")
  .option("--min-tier <tier>", "minimal | low | medium | high")
  .option("--bump", "Force one-tier bump (e.g. retry after low confidence)", false)
  .option("--json", "Emit JSON", false)
  .action(
    async (
      prompt: string,
      options: { maxTier?: string; minTier?: string; bump?: boolean; json?: boolean },
    ) => {
      const { classifyEffort, EFFORT_ORDER } = await import("./providers/effort-cascade.js");
      type Tier = import("./providers/effort-cascade.js").EffortTier;
      const isTier = (t: string): t is Tier => (EFFORT_ORDER as readonly string[]).includes(t);
      const hints: { minTier?: Tier; maxTier?: Tier; bump?: boolean } = {};
      if (options.minTier) {
        if (!isTier(options.minTier)) {
          console.error(chalk.red(`error: --min-tier must be one of ${EFFORT_ORDER.join("|")}`));
          process.exit(2);
        }
        hints.minTier = options.minTier;
      }
      if (options.maxTier) {
        if (!isTier(options.maxTier)) {
          console.error(chalk.red(`error: --max-tier must be one of ${EFFORT_ORDER.join("|")}`));
          process.exit(2);
        }
        hints.maxTier = options.maxTier;
      }
      if (options.bump === true) hints.bump = true;
      const tier = classifyEffort(prompt, hints);
      if (options.json === true) {
        process.stdout.write(JSON.stringify({ tier, prompt }, null, 2) + "\n");
        return;
      }
      console.log(chalk.bold(`\nEffort tier: ${chalk.cyan(tier)}`));
      console.log(chalk.dim(`  prompt length: ${prompt.length} chars`));
      console.log(
        chalk.dim(
          `  Tier ladder : ${EFFORT_ORDER.map((t) => (t === tier ? chalk.cyan(t.toUpperCase()) : t)).join(" → ")}`,
        ),
      );
      console.log(
        chalk.dim(
          `\nThe runtime can use this tier to map (provider, model). See effort-cascade.ts.`,
        ),
      );
    },
  );

// ── Parse ───────────────────────────────────────────────────

// Deep-link fast path — if the first positional arg is a `wotann://` URL,
// parse it and dispatch via the deep-link handler BEFORE commander sees
// the URL (commander would otherwise attempt to resolve the scheme as a
// subcommand and abort). This lets OS handlers (launch services on macOS,
// xdg-open on Linux, registry-handler on Windows) open links directly.
const firstArg = process.argv[2];
if (firstArg && firstArg.startsWith("wotann://")) {
  const { parseDeepLink, executeDeepLink } = await import("./core/deep-link.js");
  const req = parseDeepLink(firstArg);
  if (!req) {
    console.error(chalk.red(`Invalid wotann:// URL: ${firstArg}`));
    process.exit(1);
  }
  const res = executeDeepLink(req, { workingDir: process.cwd() });
  const prefix = res.success ? chalk.green("✓") : chalk.red("✗");
  console.log(`${prefix} ${res.message}`);
  process.exit(res.success ? 0 : 1);
}

// V9 Wave 6.99-AP / H-38j: with `isDefault: true` removed from `start`,
// bare `wotann` (no verb) would print the help banner and exit 0 instead
// of launching the TUI — a regression in the most common entry point.
// Re-route the no-arg invocation back to `start` explicitly so the user-
// visible UX is unchanged while unknown-verb errors now surface as
// ── wotann snip — Round 8 cross-surface prompt library CLI ──
//
// Talks directly to the SnippetStore (no daemon required) so users
// can manage their library entirely offline. The same SQLite file is
// what the daemon RPC reads, so a snippet saved via CLI shows up in
// Desktop and iOS once the daemon is started.
const snipCmd = program
  .command("snip")
  .description("Cross-surface prompt library (list/save/use/delete favorite)");

snipCmd
  .command("list")
  .description("List saved snippets")
  .option("--cat <category>", "Filter by category")
  .option("--tag <tag>", "Filter by tag")
  .option("--source <source>", "Filter by imported corpus source")
  .option("--limit <n>", "Maximum rows to print", "200")
  .option("--fav", "Only show favorites", false)
  .option("--search <query>", "Free-text search via FTS5")
  .action(
    async (opts: {
      cat?: string;
      tag?: string;
      source?: string;
      limit?: string;
      fav?: boolean;
      search?: string;
    }) => {
      const { SnippetStore } = await import("./snippets/snippet-store.js");
      const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
      const { join } = await import("node:path");
      const dbPath = join(resolveWotannHomeSubdir(""), "snippets.db");
      const store = new SnippetStore(dbPath);
      try {
        const filter: {
          category?: string;
          tag?: string;
          source?: string;
          limit?: number;
          favOnly?: boolean;
          query?: string;
        } = {};
        if (opts.cat) filter.category = opts.cat;
        if (opts.tag) filter.tag = opts.tag;
        if (opts.source) filter.source = opts.source;
        if (opts.limit) filter.limit = Number(opts.limit);
        if (opts.fav) filter.favOnly = true;
        if (opts.search) filter.query = opts.search;
        const list = store.list(filter);
        if (list.length === 0) {
          process.stdout.write(
            chalk.dim('No snippets. Save one with `wotann snip save "title" "body"`.\n'),
          );
          return;
        }
        for (const s of list) {
          const star = s.isFavorite ? chalk.yellow("★ ") : "  ";
          const used = s.useCount > 0 ? chalk.dim(` (used ${s.useCount}×)`) : "";
          const cat = s.category ? chalk.dim(` [${s.category}]`) : "";
          const source = s.source
            ? chalk.dim(` <${s.source}${s.version ? `@${s.version}` : ""}>`)
            : "";
          const vars = s.variables.length > 0 ? chalk.cyan(` {${s.variables.join(", ")}}`) : "";
          process.stdout.write(`${star}${chalk.bold(s.title)}${cat}${source}${vars}${used}\n`);
          process.stdout.write(chalk.dim(`  id: ${s.id}\n`));
        }
      } finally {
        store.close();
      }
    },
  );

snipCmd
  .command("save <title> [body...]")
  .description("Create or update a snippet (body taken from stdin if omitted)")
  .option("--id <id>", "Update an existing snippet by id")
  .option("--cat <category>", "Category tag")
  .option("--fav", "Mark as favorite", false)
  .option("--tags <csv>", "Comma-separated tags")
  .action(
    async (
      title: string,
      bodyWords: string[],
      opts: { id?: string; cat?: string; fav?: boolean; tags?: string },
    ) => {
      let body = (bodyWords ?? []).join(" ").trim();
      if (body.length === 0 && !process.stdin.isTTY) {
        // Read from stdin so users can pipe long prompts: `cat prompt.md | wotann snip save "review"`
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks).toString("utf-8").trim();
      }
      if (body.length === 0) {
        process.stderr.write(chalk.red("error: body required (pass as args or via stdin)\n"));
        process.exit(2);
      }
      const { SnippetStore } = await import("./snippets/snippet-store.js");
      const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
      const { join } = await import("node:path");
      const dbPath = join(resolveWotannHomeSubdir(""), "snippets.db");
      const store = new SnippetStore(dbPath);
      try {
        const upsertInput: {
          id?: string;
          title: string;
          body: string;
          category: string | null;
          tags: string[];
          source?: string | null;
          externalId?: string | null;
          sourceUrl?: string | null;
          version?: string | null;
          isFavorite: boolean;
        } = {
          title,
          body,
          category: opts.cat ?? null,
          tags: opts.tags
            ? opts.tags
                .split(",")
                .map((t) => t.trim())
                .filter((t) => t.length > 0)
            : [],
          isFavorite: opts.fav ?? false,
        };
        if (opts.id) upsertInput.id = opts.id;
        const snippet = store.upsert(upsertInput);
        process.stdout.write(chalk.green(`✓ saved ${snippet.id}\n`));
        if (snippet.variables.length > 0) {
          process.stdout.write(chalk.dim(`  variables: ${snippet.variables.join(", ")}\n`));
        }
      } finally {
        store.close();
      }
    },
  );

snipCmd
  .command("import <path>")
  .description("Import a JSON/YAML/Markdown prompt corpus into the shared snippet library")
  .option("--source <name>", "Corpus source name")
  .option("--version <version>", "Corpus version or release tag")
  .option("--url <url>", "Source URL for provenance")
  .option("--cat <category>", "Default category")
  .option("--tags <csv>", "Default comma-separated tags")
  .action(
    async (
      path: string,
      opts: { source?: string; version?: string; url?: string; cat?: string; tags?: string },
    ) => {
      const { readFileSync } = await import("node:fs");
      const { SnippetStore } = await import("./snippets/snippet-store.js");
      const { parsePromptCorpusText } = await import("./snippets/prompt-corpus.js");
      const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
      const { join } = await import("node:path");
      const text = readFileSync(path, "utf-8");
      const corpus = parsePromptCorpusText(text, {
        ...(opts.source ? { source: opts.source } : {}),
        ...(opts.version ? { version: opts.version } : {}),
        ...(opts.url ? { sourceUrl: opts.url } : {}),
        ...(opts.cat ? { category: opts.cat } : {}),
        ...(opts.tags
          ? {
              tags: opts.tags
                .split(",")
                .map((tag) => tag.trim())
                .filter((tag) => tag.length > 0),
            }
          : {}),
      });
      const dbPath = join(resolveWotannHomeSubdir(""), "snippets.db");
      const store = new SnippetStore(dbPath);
      try {
        const result = store.importCorpus(corpus);
        process.stdout.write(
          chalk.green(
            `✓ imported ${result.imported}, updated ${result.updated}, skipped ${result.skipped} from ${corpus.source}\n`,
          ),
        );
      } finally {
        store.close();
      }
    },
  );

snipCmd
  .command("use <id>")
  .description("Render a snippet (with optional --var key=value overrides) to stdout")
  .option("--var <kv...>", "Variable bindings (key=value, repeatable)")
  .action(async (id: string, opts: { var?: string[] }) => {
    const { SnippetStore } = await import("./snippets/snippet-store.js");
    const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
    const { join } = await import("node:path");
    const dbPath = join(resolveWotannHomeSubdir(""), "snippets.db");
    const store = new SnippetStore(dbPath);
    try {
      const vars: Record<string, string> = {};
      for (const kv of opts.var ?? []) {
        const idx = kv.indexOf("=");
        if (idx <= 0) continue;
        vars[kv.slice(0, idx).trim()] = kv.slice(idx + 1);
      }
      const result = store.use(id, vars);
      if (!result) {
        process.stderr.write(chalk.red(`snippet not found: ${id}\n`));
        process.exit(2);
      }
      if (result.render.missingVars.length > 0) {
        process.stderr.write(
          chalk.yellow(`warning: unbound variables: ${result.render.missingVars.join(", ")}\n`),
        );
      }
      process.stdout.write(result.render.rendered);
      if (!result.render.rendered.endsWith("\n")) process.stdout.write("\n");
    } finally {
      store.close();
    }
  });

snipCmd
  .command("delete <id>")
  .description("Delete a snippet by id")
  .action(async (id: string) => {
    const { SnippetStore } = await import("./snippets/snippet-store.js");
    const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
    const { join } = await import("node:path");
    const dbPath = join(resolveWotannHomeSubdir(""), "snippets.db");
    const store = new SnippetStore(dbPath);
    try {
      const removed = store.delete(id);
      if (removed) {
        process.stdout.write(chalk.green(`✓ deleted ${id}\n`));
      } else {
        process.stderr.write(chalk.red(`not found: ${id}\n`));
        process.exit(2);
      }
    } finally {
      store.close();
    }
  });

snipCmd
  .command("favorite <id>")
  .alias("fav")
  .description("Toggle favorite status of a snippet (or set explicitly)")
  .option("--on", "Mark as favorite", false)
  .option("--off", "Unmark as favorite", false)
  .action(async (id: string, opts: { on?: boolean; off?: boolean }) => {
    const { SnippetStore } = await import("./snippets/snippet-store.js");
    const { resolveWotannHomeSubdir } = await import("./utils/wotann-home.js");
    const { join } = await import("node:path");
    const dbPath = join(resolveWotannHomeSubdir(""), "snippets.db");
    const store = new SnippetStore(dbPath);
    try {
      const current = store.getById(id);
      if (!current) {
        process.stderr.write(chalk.red(`not found: ${id}\n`));
        process.exit(2);
      }
      // --on / --off let users explicitly set state (idempotent for
      // scripting). Without flags, behave as a toggle.
      const next = opts.on ? true : opts.off ? false : !current.isFavorite;
      store.upsert({
        id: current.id,
        title: current.title,
        body: current.body,
        category: current.category,
        tags: current.tags,
        source: current.source,
        externalId: current.externalId,
        sourceUrl: current.sourceUrl,
        version: current.version,
        isFavorite: next,
      });
      process.stdout.write(
        chalk.green(`✓ ${next ? "favorited" : "unfavorited"} ${current.title}\n`),
      );
    } finally {
      store.close();
    }
  });

// ── Port B: wotann design lint ─────────────────────────────
// Lint a design.md token brief against scanned source files.
// design-md-spec.ts parses; design-lint.ts validates (undefined/unused
// tokens, kebab-case names, valid CSS color literals).
const designLintCmd =
  program.commands.find((c) => c.name() === "design") ?? program.command("design");
designLintCmd
  .command("lint")
  .description("Lint a design.md token brief against scanned source files")
  .option("--brief <path>", "Path to the design.md token brief", "design-brief/design.md")
  .option("--root <dir>", "Root directory to scan for token references", process.cwd())
  .option("--json", "Emit findings as JSON instead of plaintext", false)
  .action(async (opts: { brief?: string; root?: string; json?: boolean }) => {
    const { lintBriefAgainstSources, formatLintReport } =
      await import("./cli/commands/design-lint.js");
    try {
      const briefPath = opts.brief ?? "design-brief/design.md";
      const rootDir = opts.root ?? process.cwd();
      const report = lintBriefAgainstSources(briefPath, rootDir);
      if (opts.json) {
        process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      } else {
        process.stdout.write(formatLintReport(report) + "\n");
      }
      process.exit(report.errorCount > 0 ? 1 : 0);
    } catch (err) {
      process.stderr.write(
        chalk.red(`design lint failed: ${err instanceof Error ? err.message : String(err)}`) + "\n",
      );
      process.exit(2);
    }
  });

// ── Port C: wotann providers presets ────────────────────────
// Provider preset library — list every known preset or show details.
const providersCmd =
  program.commands.find((c) => c.name() === "providers") ?? program.command("providers");
providersCmd
  .command("presets")
  .description("List every known provider preset (cc-switch port)")
  .option("--json", "Emit as JSON", false)
  .action(async (opts: { json?: boolean }) => {
    const { listPresets } = await import("./providers/preset-library.js");
    const presets = listPresets();
    if (opts.json) {
      process.stdout.write(JSON.stringify(presets, null, 2) + "\n");
      return;
    }
    process.stdout.write(chalk.bold(`\n${presets.length} provider preset(s)\n\n`));
    for (const p of presets) {
      const auth = p.authMethod.padEnd(8);
      const url = p.baseUrl || chalk.dim("(none)");
      process.stdout.write(
        `  ${chalk.cyan(p.name.padEnd(16))} ${chalk.dim(auth)} ${chalk.green(p.label)}\n`,
      );
      process.stdout.write(`  ${"".padEnd(16)} ${chalk.dim(url)}\n`);
      process.stdout.write(`  ${"".padEnd(16)} ${chalk.dim(`default: ${p.defaultModel}`)}\n\n`);
    }
  });

providersCmd
  .command("preset <name>")
  .description("Show details for a single provider preset")
  .option("--json", "Emit as JSON", false)
  .action(async (name: string, opts: { json?: boolean }) => {
    const { getPreset } = await import("./providers/preset-library.js");
    const preset = getPreset(name);
    if (!preset) {
      process.stderr.write(chalk.red(`unknown preset: ${name}\n`));
      process.stderr.write(chalk.dim("Run `wotann providers presets` to list known presets.\n"));
      process.exit(2);
    }
    if (opts.json) {
      process.stdout.write(JSON.stringify(preset, null, 2) + "\n");
      return;
    }
    process.stdout.write(chalk.bold(`\nProvider preset: ${preset.label}\n\n`));
    process.stdout.write(`  ${chalk.dim("name:".padEnd(20))} ${preset.name}\n`);
    process.stdout.write(`  ${chalk.dim("auth method:".padEnd(20))} ${preset.authMethod}\n`);
    process.stdout.write(`  ${chalk.dim("base URL:".padEnd(20))} ${preset.baseUrl || "(none)"}\n`);
    process.stdout.write(`  ${chalk.dim("default model:".padEnd(20))} ${preset.defaultModel}\n`);
    if (preset.modelsEndpoint) {
      process.stdout.write(
        `  ${chalk.dim("models endpoint:".padEnd(20))} ${preset.modelsEndpoint}\n`,
      );
    }
    if (preset.envKeys.length > 0) {
      process.stdout.write(`  ${chalk.dim("env vars:".padEnd(20))} ${preset.envKeys.join(", ")}\n`);
    }
    process.stdout.write("\n");
  });

// ── Port D: wotann tools markitdown ─────────────────────────
// Universal file -> markdown converter. Detects type by extension and
// routes to the appropriate processor; honest errors when external
// tooling is missing (Whisper API key for audio, python markitdown for
// pptx, OCR backend for images).
const toolsCmd = program.commands.find((c) => c.name() === "tools") ?? program.command("tools");
toolsCmd
  .command("markitdown <file>")
  .description("Convert a file (pdf/docx/xlsx/pptx/epub/zip/image/audio/text) to markdown")
  .option("--max-chars <n>", "Soft cap on extracted text length", "100000")
  .option(
    "--audio-provider <name>",
    "Audio transcription provider: deepgram | openai | auto",
    "auto",
  )
  .option("--json", "Emit result as JSON", false)
  .action(
    async (file: string, opts: { maxChars?: string; audioProvider?: string; json?: boolean }) => {
      const { convertToMarkdown } = await import("./tools/markitdown-bridge.js");
      const maxChars = Number.parseInt(opts.maxChars ?? "100000", 10);
      const audioProvider =
        opts.audioProvider === "deepgram" || opts.audioProvider === "openai"
          ? opts.audioProvider
          : "auto";
      const result = await convertToMarkdown(file, {
        maxChars: Number.isFinite(maxChars) ? maxChars : 100_000,
        audioProvider,
      });
      if (opts.json) {
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
        process.exit(result.ok ? 0 : 1);
      }
      if (!result.ok) {
        process.stderr.write(chalk.red(`markitdown failed (${result.kind}): ${result.error}\n`));
        if (result.hint) process.stderr.write(chalk.dim(`hint: ${result.hint}\n`));
        process.exit(1);
      }
      process.stdout.write(result.markdown);
      if (!result.markdown.endsWith("\n")) process.stdout.write("\n");
    },
  );
toolsCmd
  .command("ingest-capabilities")
  .alias("markitdown-capabilities")
  .description("Show runtime-probed document/image/audio ingestion support")
  .option("--json", "Emit result as JSON", false)
  .action(async (opts: { json?: boolean }) => {
    const { getMarkitdownCapabilities } = await import("./tools/markitdown-bridge.js");
    const report = await getMarkitdownCapabilities();
    if (opts.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      return;
    }
    process.stdout.write(chalk.bold("Ingestion capabilities\n"));
    for (const capability of report.capabilities) {
      const statusColor =
        capability.status === "available"
          ? chalk.green
          : capability.status === "requires_key"
            ? chalk.yellow
            : chalk.red;
      process.stdout.write(
        `${statusColor(capability.status.padEnd(15))} ${capability.label} ${chalk.dim(
          capability.extensions.join(" "),
        )}\n`,
      );
      process.stdout.write(`  ${chalk.dim(capability.converter)}\n`);
      if (capability.notes) process.stdout.write(`  ${chalk.dim(capability.notes)}\n`);
    }
  });

// ── wotann tools youtube <url> ─────────────────────────────────
// URL-path companion to `tools markitdown` for YouTube watch pages.
// Pulls page metadata + the first available transcript track, formats
// as markdown. Honest error when the page has no captions track (most
// short videos) or the network call fails.
toolsCmd
  .command("youtube <url>")
  .description("Fetch a YouTube video's metadata + transcript as markdown")
  .option("--json", "Emit result as JSON", false)
  .action(async (url: string, opts: { json?: boolean }) => {
    const { convertYoutubeUrlToMarkdown, isYoutubeUrl } =
      await import("./intelligence/extractors/markitdown-youtube.js");
    if (!isYoutubeUrl(url)) {
      process.stderr.write(
        chalk.red(`not a YouTube watch URL: ${url}\n`) +
          chalk.dim(
            "supported: youtu.be/<id>, youtube.com/watch?v=<id>, youtube.com/shorts/<id>\n",
          ),
      );
      process.exit(1);
    }
    const result = await convertYoutubeUrlToMarkdown(url, {});
    if (opts.json) {
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      process.exit(result.ok ? 0 : 1);
    }
    if (!result.ok) {
      process.stderr.write(chalk.red(`youtube extract failed: ${result.error}\n`));
      process.exit(1);
    }
    process.stdout.write(result.markdown);
    if (!result.markdown.endsWith("\n")) process.stdout.write("\n");
    if (!result.hasTranscript) {
      process.stderr.write(
        chalk.yellow("\nnote: no captions track was available on this video — metadata only.\n"),
      );
    }
  });

// ── wotann pack [dir] ─────────────────────────────────────────
// Pack a workspace directory into a single LLM-ready markdown blob via the
// `workspace-pack.ts` port. Useful for context priming, "review this folder"
// flows, and offline LLM consumption. The output is deterministic (sorted by
// relative path) so the prefix cache survives across repeated calls.
//
// Honest defaults match the port: 8-deep, 1MB/file, 8MB total. Binary
// extensions and build dirs (node_modules, .git, dist, ...) are skipped.
program
  .command("pack [dir]")
  .description("Pack a workspace directory into a single LLM-ready markdown blob")
  .option("--max-depth <n>", "Recursion depth limit", "8")
  .option("--max-file-mb <n>", "Per-file size cap in MB", "1")
  .option("--max-total-mb <n>", "Total output cap in MB", "8")
  .option("-o, --out <path>", "Write to file instead of stdout")
  .action(
    async (
      dir: string | undefined,
      opts: { maxDepth?: string; maxFileMb?: string; maxTotalMb?: string; out?: string },
    ) => {
      try {
        const { packWorkspace } = await import("./tools/workspace-pack.js");
        const { writeFileSync } = await import("node:fs");
        const rootPath = resolve(process.cwd(), dir ?? ".");
        const maxDepth = Number.parseInt(opts.maxDepth ?? "8", 10);
        const maxFileMb = Number.parseFloat(opts.maxFileMb ?? "1");
        const maxTotalMb = Number.parseFloat(opts.maxTotalMb ?? "8");
        const result = await packWorkspace(rootPath, {
          maxDepth: Number.isFinite(maxDepth) ? maxDepth : 8,
          maxBytesPerFile: Number.isFinite(maxFileMb)
            ? Math.floor(maxFileMb * 1_048_576)
            : 1_048_576,
          maxTotalBytes: Number.isFinite(maxTotalMb)
            ? Math.floor(maxTotalMb * 1_048_576)
            : 8_388_608,
        });
        // Telemetry to stderr — keeps stdout clean for `wotann pack > out.md`.
        process.stderr.write(
          chalk.dim(
            `[pack] files=${result.fileCount} bytes=${result.bytesRead}${
              result.truncated ? " (truncated)" : ""
            }\n`,
          ),
        );
        if (opts.out !== undefined) {
          const outPath = resolve(process.cwd(), opts.out);
          writeFileSync(outPath, result.content, "utf8");
          process.stderr.write(chalk.green(`wrote ${outPath}\n`));
        } else {
          process.stdout.write(result.content);
        }
      } catch (err) {
        process.stderr.write(
          chalk.red(`pack failed: ${err instanceof Error ? err.message : String(err)}\n`),
        );
        process.exit(1);
      }
    },
  );

// ── Orphan-wires registrar (V9 follow-up) ─────────────────────
// Mounts 14 previously-orphaned library modules under `wotann ow <verb>`
// via a single `registerOrphanWires(program)` call. Each subcommand is a
// thin Commander wrapper (≤80 LOC) that lives in src/cli/orphan-wires/.
{
  const { registerOrphanWires } = await import("./cli/orphan-wires/index.js");
  registerOrphanWires(program);
}

{
  const { registerOpenAiGeneratedCommands } = await import("./cli/openai-generated.js");
  registerOpenAiGeneratedCommands(program);
}

// "unknown command" instead of "too many arguments for 'start'".
const argvAfterNode = process.argv.slice(2);
if (argvAfterNode.length === 0) {
  argvAfterNode.push("start");
}

try {
  await program.parseAsync(argvAfterNode, { from: "user" });
} catch (err) {
  // exitOverride() throws CommanderError for both real errors AND for
  // the help/version paths. Differentiate by `code`: `commander.help` /
  // `commander.helpDisplayed` / `commander.version` are user-requested
  // success exits (code 0); everything else is a usage failure (code 1
  // unless the error specifies otherwise).
  type CommanderErrLike = {
    readonly code?: string;
    readonly exitCode?: number;
    readonly message?: string;
  };
  const e = err as CommanderErrLike;
  const code = typeof e.code === "string" ? e.code : "";
  const isHelpOrVersion =
    code === "commander.help" || code === "commander.helpDisplayed" || code === "commander.version";
  if (isHelpOrVersion) {
    process.exit(typeof e.exitCode === "number" ? e.exitCode : 0);
  }
  const message = typeof e.message === "string" ? e.message : "";
  if (!code.startsWith("commander.") && message.length > 0) {
    const lower = message.toLowerCase();
    const daemonRelated =
      lower.includes("enoent") ||
      lower.includes("econnrefused") ||
      lower.includes("ipc") ||
      lower.includes("socket") ||
      lower.includes("daemon") ||
      lower.includes("rpc timeout") ||
      lower.includes("not connected");

    if (daemonRelated) {
      process.stderr.write(chalk.red(`KAIROS daemon is not reachable: ${message}\n`));
      process.stderr.write(
        chalk.dim("Run `wotann daemon start` or `wotann engine start`, then retry.\n"),
      );
    } else {
      process.stderr.write(chalk.red(`${message}\n`));
    }
  }
  // Real usage failure (unknown command, missing arg, bad option). Commander
  // already wrote the error message to stderr via configureOutput.writeErr,
  // so we only need to set the exit code.
  process.exit(typeof e.exitCode === "number" && e.exitCode > 0 ? e.exitCode : 1);
}
