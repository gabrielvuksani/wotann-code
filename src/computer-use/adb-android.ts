/**
 * ADB Android Backend — port of UI-TARS-desktop's
 * `gui-agent/operator-adb` operator.
 *
 * Fills a genuine gap in WOTANN's computer-use surface: every existing
 * backend in `platform-bindings.ts` targets desktop OSes (macOS, Linux,
 * Windows). Android phones and tablets are an entirely different control
 * domain that uses ADB (Android Debug Bridge) over USB or TCP.
 *
 * Capabilities exposed:
 *   - listDevices: parse `adb devices` output into typed records
 *   - tap / swipe / inputText: drive UI via `adb shell input`
 *   - screenshot: pull PNG via `adb shell screencap` + `adb pull`
 *   - shell: escape hatch for any other `adb shell` invocation
 *
 * Security posture:
 *   - We spawn `adb` via `execFile` with an argv ARRAY, NEVER via shell.
 *     This is the single most-important difference vs running an `adb
 *     shell` string through `sh -c` — the argv form does not re-interpret
 *     metacharacters in the user's input.
 *   - `inputText` is the one method that does pass user input through
 *     `adb shell input text`, which itself runs a sh on the device side.
 *     We validate the text against a denylist (control chars, newlines,
 *     non-printable) before forwarding to keep injection surface minimal.
 *     Callers that need to send arbitrary keystrokes should use the shell
 *     escape hatch with the correct keyevent code.
 *   - `commandExists("adb")` at construction throws AdbNotInstalledError
 *     rather than silently degrading.
 *
 * Quality bars:
 *   - QB#6: never silently no-ops on missing adb; constructor throws.
 *   - QB#7: per-instance state — the constructed path is held on the
 *     instance, no module-level cache.
 *   - QB#20: every shell call validates its input before spawn.
 */

import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

import { whichBinary } from "../utils/platform.js";

const execFileAsync = promisify(execFile);

// ── Errors ────────────────────────────────────────────────

export class AdbNotInstalledError extends Error {
  override readonly name = "AdbNotInstalledError" as const;
  constructor() {
    super(
      "adb not found on PATH. Install the Android Platform Tools " +
        "(https://developer.android.com/tools/releases/platform-tools) and ensure `adb` is in your PATH.",
    );
  }
}

export class AdbInputValidationError extends Error {
  override readonly name = "AdbInputValidationError" as const;
  constructor(reason: string) {
    super(`AdbAndroid: ${reason}`);
  }
}

// ── Types ─────────────────────────────────────────────────

export type AdbDeviceState = "device" | "offline" | "unauthorized";

export interface AndroidDevice {
  readonly serial: string;
  readonly state: AdbDeviceState;
}

export interface AdbShellResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

// ── Constants ─────────────────────────────────────────────

/** Operation timeout (ms). Generous — `adb pull` of a large screencap on
 *  a slow USB cable can take several seconds. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Per-coordinate cap. Real screens top out around 3840 (8K UHD landscape).
 *  Beyond this is almost certainly a bug, not a real coordinate. */
const MAX_COORDINATE = 10_000;

// ── Helpers ──────────────────────────────────────────────

function commandExists(cmd: string): boolean {
  if (!cmd) return false;
  try {
    execFileSync(whichBinary(), [cmd], { stdio: "ignore", timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function assertSerial(serial: string): void {
  if (typeof serial !== "string" || serial.length === 0) {
    throw new AdbInputValidationError("serial must be a non-empty string");
  }
  // adb serials are typically alphanumeric plus `:.-_`. Reject any
  // whitespace, control char, or shell-meta. This is defense in depth —
  // execFile with argv array is already safe — but reduces ambiguity.
  if (!/^[A-Za-z0-9:._-]+$/.test(serial)) {
    throw new AdbInputValidationError(
      `serial must match [A-Za-z0-9:._-]+, got ${JSON.stringify(serial)}`,
    );
  }
}

function assertCoordinate(name: string, n: number): void {
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new AdbInputValidationError(`${name} must be a finite integer, got ${String(n)}`);
  }
  if (n < 0 || n > MAX_COORDINATE) {
    throw new AdbInputValidationError(
      `${name} must be in [0, ${MAX_COORDINATE}], got ${String(n)}`,
    );
  }
}

function validateInputText(text: string): void {
  if (typeof text !== "string") {
    throw new AdbInputValidationError("inputText: text must be a string");
  }
  if (text.length === 0) {
    throw new AdbInputValidationError("inputText: text must not be empty");
  }
  if (text.length > 4096) {
    throw new AdbInputValidationError(`inputText: text exceeds 4096 chars (${text.length})`);
  }
  // Newlines and control chars are NOT safe through `adb shell input text`:
  // newline is the command terminator on the device's shell. Tab can be
  // re-interpreted as a field separator. Disallow the full ASCII control
  // range plus DEL.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(text)) {
    throw new AdbInputValidationError(
      "inputText: text contains control characters; use shell() with a specific keyevent instead",
    );
  }
  // Reject shell metacharacters even though argv is array-form: the device
  // side runs sh which will re-interpret them when they reach `input text`.
  // Specifically reject ;`$()&|<>"'\\ and backtick.
  if (/[;`$()&|<>"'\\]/.test(text)) {
    throw new AdbInputValidationError(
      "inputText: text contains shell metacharacters (;`$()&|<>\"'\\\\); reject for safety",
    );
  }
}

// ── Adapter ───────────────────────────────────────────────

export class AdbAndroid {
  private readonly adbPath: string;
  private readonly timeoutMs: number;

  /**
   * Construct an ADB facade. Throws AdbNotInstalledError if adb is not on
   * PATH (or, when an override is given, if the override doesn't exist).
   *
   * @param adbPathOverride - Absolute path to adb. Used by tests; in normal
   *   operation we resolve via PATH so `adb` upgrades just work.
   * @param timeoutMs - Per-call timeout. Defaults to 30s.
   */
  constructor(adbPathOverride?: string, timeoutMs: number = DEFAULT_TIMEOUT_MS) {
    const candidate = adbPathOverride ?? "adb";
    if (!commandExists(candidate)) {
      throw new AdbNotInstalledError();
    }
    this.adbPath = candidate;
    this.timeoutMs = timeoutMs;
  }

  /** Path that this adapter uses to invoke adb. */
  get binaryPath(): string {
    return this.adbPath;
  }

  // ── Public ops ──────────────────────────────────────────

  async listDevices(): Promise<readonly AndroidDevice[]> {
    const { stdout } = await this.runAdb(["devices"]);
    return Object.freeze(parseAdbDevicesOutput(stdout));
  }

  async tap(serial: string, x: number, y: number): Promise<void> {
    assertSerial(serial);
    assertCoordinate("x", x);
    assertCoordinate("y", y);
    await this.runAdb(["-s", serial, "shell", "input", "tap", String(x), String(y)]);
  }

  async swipe(
    serial: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs?: number,
  ): Promise<void> {
    assertSerial(serial);
    assertCoordinate("x1", x1);
    assertCoordinate("y1", y1);
    assertCoordinate("x2", x2);
    assertCoordinate("y2", y2);
    const argv = [
      "-s",
      serial,
      "shell",
      "input",
      "swipe",
      String(x1),
      String(y1),
      String(x2),
      String(y2),
    ];
    if (durationMs !== undefined) {
      if (
        !Number.isFinite(durationMs) ||
        !Number.isInteger(durationMs) ||
        durationMs < 0 ||
        durationMs > 60_000
      ) {
        throw new AdbInputValidationError(
          `swipe: durationMs must be an integer in [0, 60000], got ${String(durationMs)}`,
        );
      }
      argv.push(String(durationMs));
    }
    await this.runAdb(argv);
  }

  async inputText(serial: string, text: string): Promise<void> {
    assertSerial(serial);
    validateInputText(text);
    await this.runAdb(["-s", serial, "shell", "input", "text", text]);
  }

  async screenshot(serial: string, outPath: string): Promise<void> {
    assertSerial(serial);
    if (typeof outPath !== "string" || outPath.length === 0) {
      throw new AdbInputValidationError("screenshot: outPath must be a non-empty string");
    }
    if (outPath.length > 4096) {
      throw new AdbInputValidationError(`screenshot: outPath too long (${outPath.length})`);
    }
    // Capture in the device's tmp first, then pull. Two-step is the
    // canonical idiom and survives older adb (pre exec-out) and shells
    // that don't pipe binary cleanly.
    const devicePath = "/data/local/tmp/wotann-screenshot.png";
    await this.runAdb(["-s", serial, "shell", "screencap", "-p", devicePath]);
    await this.runAdb(["-s", serial, "pull", devicePath, outPath]);
    // Best-effort cleanup. Failure is non-fatal.
    try {
      await this.runAdb(["-s", serial, "shell", "rm", "-f", devicePath]);
    } catch {
      /* best-effort */
    }
  }

  async shell(serial: string, command: string): Promise<AdbShellResult> {
    assertSerial(serial);
    if (typeof command !== "string" || command.length === 0) {
      throw new AdbInputValidationError("shell: command must be a non-empty string");
    }
    if (command.length > 8192) {
      throw new AdbInputValidationError(`shell: command too long (${command.length})`);
    }
    // The shell op is the explicit escape hatch — the caller is opting into
    // sending an arbitrary string to the device's sh. We do NOT validate
    // metacharacters here (that would defeat the purpose) but we do still
    // reject NUL since it terminates argv parsing on the receiving side.
    if (command.includes(" ")) {
      throw new AdbInputValidationError("shell: command must not contain NUL bytes");
    }
    try {
      const { stdout, stderr } = await execFileAsync(
        this.adbPath,
        ["-s", serial, "shell", command],
        {
          timeout: this.timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
        },
      );
      return Object.freeze({ stdout, stderr, code: 0 });
    } catch (err) {
      const e = err as NodeJS.ErrnoException & {
        stdout?: string;
        stderr?: string;
        code?: number | string;
      };
      return Object.freeze({
        stdout: e.stdout ?? "",
        stderr: e.stderr ?? e.message ?? "",
        code: typeof e.code === "number" ? e.code : 1,
      });
    }
  }

  // ── Internal: adb invocation ────────────────────────────

  private async runAdb(argv: readonly string[]): Promise<{ stdout: string; stderr: string }> {
    const { stdout, stderr } = await execFileAsync(this.adbPath, [...argv], {
      timeout: this.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { stdout, stderr };
  }
}

// ── Output parser (exported for tests) ───────────────────

/**
 * Parse the output of `adb devices`. Lines look like:
 *
 *   List of devices attached
 *   emulator-5554	device
 *   abcd1234	unauthorized
 *
 * Tabs separate serial from state. Header line is skipped.
 */
export function parseAdbDevicesOutput(stdout: string): AndroidDevice[] {
  if (typeof stdout !== "string" || stdout.length === 0) return [];
  const out: AndroidDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (line.startsWith("List of devices")) continue;
    if (line.startsWith("*")) continue; // daemon startup messages
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0] ?? "";
    const stateRaw = parts[1] ?? "";
    if (!serial) continue;
    if (stateRaw === "device" || stateRaw === "offline" || stateRaw === "unauthorized") {
      out.push(Object.freeze({ serial, state: stateRaw }));
    }
  }
  return out;
}

// ── Registration helper for platform-bindings ────────────

/**
 * Helper retained so `platform-bindings.ts` can wire the AdbAndroid
 * backend with a single import + call. Implemented as a thin factory so
 * the platform-bindings file stays surgical (the audit specifically
 * forbids heavy edits to platform-bindings.ts).
 *
 * Returns null when adb is not installed — caller decides whether to
 * surface a warning. NEVER throws.
 */
export function registerAdbAndroidBackend(): AdbAndroid | null {
  try {
    return new AdbAndroid();
  } catch {
    return null;
  }
}
