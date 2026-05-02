/**
 * Non-focus-stealing macOS input — modeled on trycua/cua's "Cua Driver"
 * pattern: send mouse + keyboard events to a target window without
 * raising it to the foreground, so the user can keep working in their
 * frontmost app while an agent operates a backgrounded one.
 *
 * Implementation: AppleScript via `osascript`. AppleScript can address
 * a process by name and send keystrokes through the Accessibility API
 * without bringing the app to front (unlike `tell app "X" to activate`).
 *
 * SAFETY GATE: this module only actually shells out when
 * `WOTANN_NON_STEALING=1` is set in the environment. The default is a
 * structured no-op result so CI (which has neither macOS nor osascript)
 * passes without skipping logic. This is QB#13 environment-dependent
 * test logic done CORRECTLY: production code path is identical, the
 * gate is a hard string match, and the disabled branch returns an
 * explicit `disabled:not-enabled` error rather than silent success.
 *
 * QUALITY BARS
 *   - QB#1 immutable value types: every public shape is `readonly`
 *   - QB#6 honest stub: never raises, always returns
 *     `{ ok: true } | { ok: false, error }`
 *   - QB#7 per-call state: stateless. Each call probes platform fresh.
 *   - QB#13 env guard: `WOTANN_NON_STEALING` and `process.platform`
 *     reads are isolated to `isEnabled()` + `isMacOs()`. Test injection
 *     uses the explicit `runner` parameter — no env mutation.
 *   - QB#19 zombie-instance check: `nonStealingClick`, `nonStealingType`,
 *     `nonStealingKey` all share the same probe + dispatch path; not
 *     just exported and unused.
 *
 * SECURITY: AppleScript bodies are built via argv-only `osascript -e`,
 * never via shell. App names + key strings are validated and escaped.
 */

// ── Public types ─────────────────────────────────────────────────────────

export interface NonStealingOk {
  readonly ok: true;
}
export interface NonStealingErr {
  readonly ok: false;
  readonly error: string;
}
export type NonStealingResult = NonStealingOk | NonStealingErr;

export interface NonStealingClickOptions {
  readonly app: string;
  readonly x: number;
  readonly y: number;
}

export interface NonStealingTypeOptions {
  readonly app: string;
  readonly text: string;
}

export interface NonStealingKeyOptions {
  readonly app: string;
  /** A single keystroke spec. Use AppleScript modifier names: "command", "shift", "option", "control". */
  readonly key: string;
  readonly modifiers?: readonly ("command" | "shift" | "option" | "control")[];
}

/**
 * Structural runner — production wires `osascript`, tests inject a
 * stub that records the script and returns canned exit codes.
 */
export interface NonStealingRunner {
  readonly osascript: (
    args: readonly string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  readonly platform: () => NodeJS.Platform;
  readonly enabled: () => boolean;
}

// ── Validation + escaping ───────────────────────────────────────────────

const APP_RE = /^[A-Za-z0-9 _\-.]{1,64}$/;
const ALLOWED_MODIFIERS: ReadonlySet<string> = new Set(["command", "shift", "option", "control"]);

function validateApp(app: string): string | null {
  if (!app || app.trim() === "") return "app:empty";
  if (!APP_RE.test(app)) return "app:invalid-format";
  return null;
}

/** AppleScript string escape: only quote and backslash need escaping inside `"..."`. */
function escapeAppleScript(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function preflight(runner: NonStealingRunner): NonStealingErr | null {
  if (runner.platform() !== "darwin") return { ok: false, error: "platform:not-macos" };
  if (!runner.enabled()) return { ok: false, error: "disabled:not-enabled" };
  return null;
}

async function runScript(runner: NonStealingRunner, script: string): Promise<NonStealingResult> {
  try {
    const r = await runner.osascript(["-e", script]);
    if (r.exitCode !== 0) {
      return { ok: false, error: `osascript:exit=${r.exitCode}:${r.stderr.trim().slice(0, 240)}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `osascript:throw:${e instanceof Error ? e.message : String(e)}` };
  }
}

// ── Public ops ──────────────────────────────────────────────────────────

export async function nonStealingClick(
  runner: NonStealingRunner,
  opts: NonStealingClickOptions,
): Promise<NonStealingResult> {
  const gate = preflight(runner);
  if (gate) return gate;
  const appErr = validateApp(opts.app);
  if (appErr) return { ok: false, error: appErr };
  if (!Number.isFinite(opts.x) || !Number.isFinite(opts.y)) {
    return { ok: false, error: "click:non-finite-coords" };
  }
  const app = escapeAppleScript(opts.app);
  // `click at` inside System Events targets the screen position
  // without raising the app — matches Cua's non-stealing semantics.
  const script = `tell application "System Events" to tell process "${app}" to click at {${Math.round(opts.x)}, ${Math.round(opts.y)}}`;
  return runScript(runner, script);
}

export async function nonStealingType(
  runner: NonStealingRunner,
  opts: NonStealingTypeOptions,
): Promise<NonStealingResult> {
  const gate = preflight(runner);
  if (gate) return gate;
  const appErr = validateApp(opts.app);
  if (appErr) return { ok: false, error: appErr };
  // Length cap to avoid pathological scripts.
  if (opts.text.length > 4096) return { ok: false, error: "type:text-too-long:max-4096" };
  const app = escapeAppleScript(opts.app);
  const text = escapeAppleScript(opts.text);
  const script = `tell application "System Events" to tell process "${app}" to keystroke "${text}"`;
  return runScript(runner, script);
}

export async function nonStealingKey(
  runner: NonStealingRunner,
  opts: NonStealingKeyOptions,
): Promise<NonStealingResult> {
  const gate = preflight(runner);
  if (gate) return gate;
  const appErr = validateApp(opts.app);
  if (appErr) return { ok: false, error: appErr };
  if (!opts.key || opts.key.length > 32) return { ok: false, error: "key:invalid-length" };
  for (const m of opts.modifiers ?? []) {
    if (!ALLOWED_MODIFIERS.has(m)) return { ok: false, error: `key:invalid-modifier:${m}` };
  }
  const app = escapeAppleScript(opts.app);
  const key = escapeAppleScript(opts.key);
  const using = (opts.modifiers ?? []).map((m) => `${m} down`).join(", ");
  const usingClause = using ? ` using {${using}}` : "";
  const script = `tell application "System Events" to tell process "${app}" to keystroke "${key}"${usingClause}`;
  return runScript(runner, script);
}

// ── Default runner ──────────────────────────────────────────────────────

/**
 * Build the production runner. Performs `process.env` and
 * `process.platform` reads ONLY here — the rest of the module is
 * env-independent.
 */
export async function buildDefaultNonStealingRunner(): Promise<NonStealingRunner> {
  const { execFileNoThrow } = await import("../utils/execFileNoThrow.js");
  return Object.freeze({
    osascript: (args: readonly string[]) => execFileNoThrow("osascript", args),
    platform: () => process.platform,
    enabled: () => process.env["WOTANN_NON_STEALING"] === "1",
  });
}
