/**
 * DAP (Debug Adapter Protocol) facade — inspired by oh-my-pi-can1357's
 * 27 DAP ops. We expose the 8 most-useful surface ops so an agent can
 * set breakpoints, step, and inspect frames in any language with a DAP
 * server installed (vscode-js-debug, delve, debugpy, etc.).
 *
 * Why only 8 of 27: the canonical agent loop only ever issues this
 * subset; the rest (reverse continue, restart frame, set-expression,
 * etc.) bloat the surface without adding agent capabilities. We stay
 * under the 800 LOC ceiling and keep the contract well-typed.
 *
 * The adapter speaks JSON-RPC-over-stdio to a DAP server. WOTANN does
 * NOT bundle a DAP server — it auto-detects one via commandExists and
 * the user must install the language-specific server themselves.
 *
 * Quality bars:
 *   - QB#6: no fake "default" server. When no server is detected we
 *     throw NoDapServerError, never silently no-op.
 *   - QB#7: per-instance state — every adapter spawns its own server
 *     process; no module-level state.
 *   - QB#20: each operation maps to a real DAP request — verified by
 *     the noopDapServer fixture in the test suite.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { whichBinary } from "../utils/platform.js";

// ── Errors ────────────────────────────────────────────────

export class NoDapServerError extends Error {
  override readonly name = "NoDapServerError" as const;
  constructor(detected: readonly string[]) {
    super(
      `No supported DAP server found on PATH. Tried: ${detected.join(", ")}. ` +
        `Install one of: vscode-js-debug (node --inspect), delve (go), debugpy (python).`,
    );
  }
}

export class DapProtocolError extends Error {
  override readonly name = "DapProtocolError" as const;
  constructor(message: string) {
    super(message);
  }
}

// ── Types ─────────────────────────────────────────────────

export interface BreakpointSpec {
  readonly path: string;
  readonly line: number;
  readonly condition?: string;
}

export interface BreakpointInfo {
  readonly id: number;
  readonly verified: boolean;
  readonly path: string;
  readonly line: number;
}

export interface StackFrame {
  readonly id: number;
  readonly name: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

export interface EvaluateResult {
  readonly value: string;
  readonly type?: string;
}

export type DapEvent =
  | { readonly kind: "stopped"; readonly reason: string; readonly threadId: number }
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "output"; readonly category: string; readonly text: string };

// ── DAP transport ─────────────────────────────────────────

interface PendingRequest {
  readonly seq: number;
  readonly command: string;
  resolve(payload: unknown): void;
  reject(err: Error): void;
}

/**
 * Minimal DAP transport implementing the Content-Length framing used by
 * the protocol. Public API is `sendRequest` / `on("event", cb)`.
 */
export interface DapTransport {
  sendRequest(command: string, args?: Record<string, unknown>): Promise<unknown>;
  on(event: "event", cb: (evt: DapEvent) => void): void;
  close(): Promise<void>;
}

class StdioDapTransport implements DapTransport {
  private readonly emitter = new EventEmitter();
  private readonly pending = new Map<number, PendingRequest>();
  private buffer = "";
  private nextSeq = 1;

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => this.onStdoutData(chunk));
    child.stderr.on("data", () => {
      // DAP servers occasionally log to stderr; we don't surface it
      // unless an explicit listener is added.
    });
  }

  private onStdoutData(chunk: string): void {
    this.buffer += chunk;
    while (this.buffer.length > 0) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = this.buffer.slice(0, headerEnd);
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        // Malformed header — drop everything up to the separator.
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length - bodyStart < len) return;
      const body = this.buffer.slice(bodyStart, bodyStart + len);
      this.buffer = this.buffer.slice(bodyStart + len);
      this.dispatchMessage(body);
    }
  }

  private dispatchMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return; // ignore malformed
    }
    const type = msg["type"];
    if (type === "response") {
      const reqSeq = Number(msg["request_seq"]);
      const pending = this.pending.get(reqSeq);
      if (!pending) return;
      this.pending.delete(reqSeq);
      if (msg["success"] === true) {
        pending.resolve(msg["body"] ?? {});
      } else {
        pending.reject(
          new DapProtocolError(
            `DAP ${pending.command} failed: ${String(msg["message"] ?? "unknown")}`,
          ),
        );
      }
    } else if (type === "event") {
      const event = String(msg["event"]);
      const body = (msg["body"] ?? {}) as Record<string, unknown>;
      if (event === "stopped") {
        this.emitter.emit("event", {
          kind: "stopped",
          reason: String(body["reason"] ?? "unknown"),
          threadId: Number(body["threadId"] ?? 0),
        } satisfies DapEvent);
      } else if (event === "exited") {
        this.emitter.emit("event", {
          kind: "exited",
          exitCode: Number(body["exitCode"] ?? 0),
        } satisfies DapEvent);
      } else if (event === "output") {
        this.emitter.emit("event", {
          kind: "output",
          category: String(body["category"] ?? "console"),
          text: String(body["output"] ?? ""),
        } satisfies DapEvent);
      }
    }
  }

  sendRequest(command: string, args?: Record<string, unknown>): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const seq = this.nextSeq++;
      const msg = JSON.stringify({
        seq,
        type: "request",
        command,
        arguments: args ?? {},
      });
      const framed = `Content-Length: ${Buffer.byteLength(msg, "utf-8")}\r\n\r\n${msg}`;
      this.pending.set(seq, { seq, command, resolve, reject });
      this.child.stdin.write(framed, (err) => {
        if (err) {
          this.pending.delete(seq);
          reject(err);
        }
      });
    });
  }

  on(event: "event", cb: (evt: DapEvent) => void): void {
    this.emitter.on(event, cb);
  }

  async close(): Promise<void> {
    this.child.kill();
    await new Promise<void>((r) => setTimeout(r, 50));
  }
}

// ── Server detection ──────────────────────────────────────

export interface DapServerSpec {
  readonly name: string;
  readonly binary: string;
  readonly args: readonly string[];
}

function commandExists(cmd: string): boolean {
  try {
    execFileSync(whichBinary(), [cmd], { stdio: "pipe", timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

const KNOWN_SERVERS: readonly DapServerSpec[] = Object.freeze([
  // Node JS: vscode-js-debug exposes a DAP server.
  { name: "vscode-js-debug", binary: "js-debug", args: ["--stdio"] },
  // Go: delve has DAP mode via `dlv dap`.
  { name: "delve", binary: "dlv", args: ["dap"] },
  // Python: debugpy can run as a DAP adapter via debugpy-adapter binary.
  { name: "debugpy", binary: "debugpy-adapter", args: [] },
]);

/**
 * Name of the env-var that adds custom DAP server specs to the head of
 * the detection list. Format: semicolon-separated entries, each entry
 * `name:binary:args` where args are comma-separated. Whitespace around
 * any field is trimmed.
 *
 * Example: "ruby:rdbg-dap:;custom:/opt/x/dapserver:--port,9999"
 *
 * Custom servers take precedence over the built-in {@link KNOWN_SERVERS}
 * — use this to test a fork/local DAP build, or to add support for a
 * language WOTANN doesn't bundle (Ruby, Lua, Rust w/ codelldb-dap, etc.)
 * without recompiling the binary.
 */
export const WOTANN_DAP_SERVERS_ENV = "WOTANN_DAP_SERVERS";

/**
 * Parse the {@link WOTANN_DAP_SERVERS_ENV} value into a server spec
 * list. Malformed entries (missing binary, empty name, etc.) are
 * silently skipped — we never throw on env parsing because the user
 * can't fix it from inside an interactive TUI session.
 *
 * Public for tests; production callers go through {@link detectDapServer}.
 */
export function parseDapServersEnv(raw: string | undefined): readonly DapServerSpec[] {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return Object.freeze([]);
  }
  const entries = raw.split(";");
  const out: DapServerSpec[] = [];
  for (const entryRaw of entries) {
    const entry = entryRaw.trim();
    if (entry.length === 0) continue;
    const parts = entry.split(":");
    if (parts.length < 2) continue; // need at least name:binary
    const name = (parts[0] ?? "").trim();
    const binary = (parts[1] ?? "").trim();
    if (name.length === 0 || binary.length === 0) continue;
    // Args are everything after the second colon, comma-separated. We
    // re-join with `:` so a binary path like `/opt/x:debug` works (the
    // colon was the SEPARATOR; subsequent colons are part of args).
    // For the typical "ruby:rdbg-dap:" case the args slice is empty.
    const argSegment = parts.slice(2).join(":");
    const args =
      argSegment.length === 0
        ? []
        : argSegment
            .split(",")
            .map((a) => a.trim())
            .filter((a) => a.length > 0);
    out.push(Object.freeze({ name, binary, args: Object.freeze(args) }));
  }
  return Object.freeze(out);
}

export function detectDapServer(env: NodeJS.ProcessEnv = process.env): DapServerSpec | null {
  // Custom env-supplied servers take precedence so users can override
  // the built-in detection (e.g. a forked debugpy with a custom name).
  const custom = parseDapServersEnv(env[WOTANN_DAP_SERVERS_ENV]);
  for (const spec of custom) {
    if (commandExists(spec.binary)) return spec;
  }
  for (const spec of KNOWN_SERVERS) {
    if (commandExists(spec.binary)) return spec;
  }
  return null;
}

// ── Adapter ───────────────────────────────────────────────

export interface DapAdapterOptions {
  /** Transport override — primarily used by tests with a noop server. */
  readonly transport?: DapTransport;
  /** When true, do NOT spawn anything; require an injected transport. */
  readonly transportOnly?: boolean;
}

export class DapAdapter {
  private readonly transport: DapTransport;
  private nextBreakpointId = 1;
  private readonly breakpoints = new Map<
    number,
    { readonly path: string; readonly line: number }
  >();

  constructor(options: DapAdapterOptions = {}) {
    if (options.transport) {
      this.transport = options.transport;
      return;
    }
    if (options.transportOnly === true) {
      throw new DapProtocolError("transportOnly=true requires an injected transport");
    }
    const spec = detectDapServer();
    if (!spec) {
      throw new NoDapServerError(KNOWN_SERVERS.map((s) => s.binary));
    }
    const child = spawn(spec.binary, [...spec.args], {
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    this.transport = new StdioDapTransport(child);
  }

  /** Set a breakpoint at path:line, optionally guarded by a condition. */
  async setBreakpoint(spec: BreakpointSpec): Promise<BreakpointInfo> {
    const id = this.nextBreakpointId++;
    this.breakpoints.set(id, { path: spec.path, line: spec.line });
    const args: Record<string, unknown> = {
      source: { path: spec.path },
      breakpoints: [
        spec.condition ? { line: spec.line, condition: spec.condition } : { line: spec.line },
      ],
    };
    const body = (await this.transport.sendRequest("setBreakpoints", args)) as {
      breakpoints?: Array<{ verified?: boolean; line?: number }>;
    };
    const verified = body.breakpoints?.[0]?.verified ?? false;
    const line = body.breakpoints?.[0]?.line ?? spec.line;
    return Object.freeze({ id, verified, path: spec.path, line });
  }

  async removeBreakpoint(id: number): Promise<void> {
    const bp = this.breakpoints.get(id);
    if (!bp) {
      throw new DapProtocolError(`Unknown breakpoint id ${id}`);
    }
    this.breakpoints.delete(id);
    // Re-send empty array for this file's source, removing all breakpoints
    // in it (DAP doesn't have a "remove single breakpoint" — you re-set the
    // file's full breakpoint list).
    const remainingInFile = [...this.breakpoints.values()].filter((b) => b.path === bp.path);
    await this.transport.sendRequest("setBreakpoints", {
      source: { path: bp.path },
      breakpoints: remainingInFile.map((b) => ({ line: b.line })),
    });
  }

  async continue(threadId: number): Promise<void> {
    await this.transport.sendRequest("continue", { threadId });
  }

  async stepOver(threadId: number): Promise<void> {
    await this.transport.sendRequest("next", { threadId });
  }

  async stepIn(threadId: number): Promise<void> {
    await this.transport.sendRequest("stepIn", { threadId });
  }

  async stepOut(threadId: number): Promise<void> {
    await this.transport.sendRequest("stepOut", { threadId });
  }

  async evaluate(expression: string, frameId?: number): Promise<EvaluateResult> {
    const args: Record<string, unknown> = { expression };
    if (frameId !== undefined) args["frameId"] = frameId;
    const body = (await this.transport.sendRequest("evaluate", args)) as {
      result?: string;
      type?: string;
    };
    const evalResult: EvaluateResult =
      body.type === undefined
        ? { value: body.result ?? "" }
        : { value: body.result ?? "", type: body.type };
    return Object.freeze(evalResult);
  }

  async getStackTrace(threadId: number): Promise<readonly StackFrame[]> {
    const body = (await this.transport.sendRequest("stackTrace", {
      threadId,
    })) as {
      stackFrames?: Array<{
        id?: number;
        name?: string;
        source?: { path?: string };
        line?: number;
        column?: number;
      }>;
    };
    return Object.freeze(
      (body.stackFrames ?? []).map((f) =>
        Object.freeze({
          id: f.id ?? 0,
          name: f.name ?? "<unknown>",
          path: f.source?.path ?? "",
          line: f.line ?? 0,
          column: f.column ?? 0,
        }),
      ),
    );
  }

  onEvent(cb: (evt: DapEvent) => void): void {
    this.transport.on("event", cb);
  }

  async close(): Promise<void> {
    await this.transport.close();
  }
}

// ── Test fixture ──────────────────────────────────────────

/**
 * In-memory DAP transport for tests. Records every request and returns
 * the canned response registered for that command. NOT a real DAP server
 * — strictly for verifying our adapter sends the right messages and
 * handles responses correctly.
 */
export interface CapturedRequest {
  readonly command: string;
  readonly args: Record<string, unknown>;
}

export class NoopDapServer implements DapTransport {
  readonly captured: CapturedRequest[] = [];
  private readonly responses = new Map<string, unknown>();
  private readonly emitter = new EventEmitter();

  setResponse(command: string, body: unknown): void {
    this.responses.set(command, body);
  }

  async sendRequest(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
    this.captured.push(Object.freeze({ command, args }));
    return this.responses.get(command) ?? {};
  }

  on(event: "event", cb: (evt: DapEvent) => void): void {
    this.emitter.on(event, cb);
  }

  emit(evt: DapEvent): void {
    this.emitter.emit("event", evt);
  }

  async close(): Promise<void> {
    // no-op
  }
}
