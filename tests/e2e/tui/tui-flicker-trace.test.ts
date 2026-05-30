/**
 * PTY byte-trace — the OBJECTIVE acceptance gate for the AppV4 inline
 * flicker fix (docs/phase-0-redesign/phase-1-inline-architecture.md §5).
 *
 * What it proves: in the alt-screen buffer, ANY state change makes Ink's
 * log-update erase-and-rewrite the ENTIRE frame (all transcript rows +
 * chrome) — that whole-frame erase IS the flicker. In inline mode the
 * committed history lives in Ink <Static> (written once to scrollback),
 * so the same state change repaints only the small dynamic frame.
 *
 * Method: boot the real CLI through a pseudo-terminal, build a tall
 * transcript (several listing slash-commands), then fire a burst of
 * keystrokes in the composer and count `ESC[2K` (erase-entire-line)
 * sequences emitted during the burst. log-update's ansi `eraseLines(n)`
 * emits one `ESC[2K` per erased line, so the count ≈ total lines repainted
 * across the burst. Alt-buffer erases the whole history per keystroke;
 * inline erases only the dynamic frame → a large, measurable drop.
 *
 * Skipped on CI (like tui-pty.test.ts): GitHub Actions PTYs emit zero
 * bytes for the spawned TUI. Runs locally / on a real machine, where it is
 * the objective flicker gate the user's physical-terminal check confirms.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn as spawnPty } from "@lydell/node-pty";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const NODE = process.execPath;
const TSX_PATH = join(__dirname, "../../../node_modules/tsx/dist/cli.mjs");
const SRC_CLI = join(__dirname, "../../../src/index.ts");

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function stripAnsi(input: string): string {
  return input
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1B\][^\x07]*(?:\x07|\x1B\\)/g, "")
    .replace(/\x1B[()][A-Za-z0-9]/g, "");
}

/** Count erase-entire-line sequences (the log-update repaint signal). */
function countEraseLines(s: string): number {
  return (s.match(/\x1b\[2K/g) ?? []).length;
}

function cleanEnv(overrides: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  return { ...env, ...overrides };
}

interface TraceResult {
  readonly erasesDuringBurst: number;
  readonly bytesDuringBurst: number;
  readonly booted: boolean;
}

async function traceMode(tempDir: string, inline: boolean): Promise<TraceResult> {
  const env = cleanEnv({
    WOTANN_HOME: join(tempDir, ".wotann"),
    WOTANN_FULLSCREEN: inline ? "0" : "1", // alt-buffer baseline vs inline
    WOTANN_TUI_INLINE: inline ? "1" : "0",
    WOTANN_DISABLE_PUBLIC: "1",
    WOTANN_SKIP_CLI_CHECK: "1",
    ANTHROPIC_API_KEY: "",
    OPENAI_API_KEY: "",
    GEMINI_API_KEY: "",
    OLLAMA_URL: "http://127.0.0.1:9",
  });

  const child = spawnPty(NODE, [TSX_PATH, SRC_CLI, "start"], {
    name: "xterm-256color",
    cols: 100,
    rows: 30,
    cwd: tempDir,
    env,
  });

  let output = "";
  child.onData((chunk) => {
    output += chunk;
  });

  // Boot.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !/Ready\. Type to begin|What can I help you build/.test(stripAnsi(output))) {
    await sleep(50);
  }
  const booted = /Ready\. Type to begin|What can I help you build/.test(stripAnsi(output));
  if (!booted) {
    child.kill();
    return { erasesDuringBurst: 0, bytesDuringBurst: 0, booted: false };
  }

  // Build a tall transcript: listing commands return multi-line cards.
  for (const cmd of ["/theme", "/permission", "/model", "/theme", "/permission"]) {
    child.write(cmd);
    await sleep(150);
    child.write("\r");
    await sleep(450);
  }
  await sleep(600); // settle — let any idle repaints drain

  // Measurement window: type a burst of keystrokes in the composer.
  const burstStart = output.length;
  for (let i = 0; i < 15; i++) {
    child.write("x");
    await sleep(70);
  }
  await sleep(300);
  const burst = output.slice(burstStart);
  child.kill();

  return {
    erasesDuringBurst: countEraseLines(burst),
    bytesDuringBurst: burst.length,
    booted: true,
  };
}

describe("E2E: TUI inline flicker byte-trace", { timeout: 180_000 }, () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = join(tmpdir(), `wotann-flicker-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(tempDir, ".wotann"), { recursive: true });
    writeFileSync(join(tempDir, ".wotann", "ui-state.json"), JSON.stringify({ onboarded: true }));
  });

  afterEach(async () => {
    await sleep(100);
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it.skipIf(Boolean(process.env["CI"]))(
    "inline mode repaints far fewer lines per keystroke than the alt-buffer baseline",
    { timeout: 180_000 },
    async () => {
      const alt = await traceMode(tempDir, false);
      const inline = await traceMode(tempDir, true);

      // Diagnostic — the objective evidence (surfaced in test output).
      // Byte volume per interaction is the mode-agnostic flicker signal:
      // the alt buffer rewrites the whole screen via cursor-addressed
      // overwrites (NO eraseLines — its ESC[2K count is ~0 yet it emits
      // tens of KB per keystroke); inline log-update-repaints only the
      // small dynamic frame. So we compare BYTES, not erase counts.
      // eslint-disable-next-line no-console
      console.log(
        `[flicker-trace] alt-buffer: bytes=${alt.bytesDuringBurst} erases=${alt.erasesDuringBurst} booted=${alt.booted}\n` +
          `[flicker-trace] inline:     bytes=${inline.bytesDuringBurst} erases=${inline.erasesDuringBurst} booted=${inline.booted}\n` +
          `[flicker-trace] byte reduction: ${
            alt.bytesDuringBurst > 0
              ? `${Math.round((1 - inline.bytesDuringBurst / alt.bytesDuringBurst) * 100)}%`
              : "n/a"
          }`,
      );

      expect(alt.booted).toBe(true);
      expect(inline.booted).toBe(true);
      // The alt baseline must show real per-keystroke repaint volume (it
      // rewrites the whole screen each keystroke).
      expect(alt.bytesDuringBurst).toBeGreaterThan(10_000);
      // Inline must emit substantially fewer bytes — committed history is
      // frozen in <Static>, off the repaint path. ≤50% threshold absorbs
      // PTY/timing jitter; observed reduction is ~85% locally.
      expect(inline.bytesDuringBurst).toBeLessThan(alt.bytesDuringBurst * 0.5);
    },
  );
});
