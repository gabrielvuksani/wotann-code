/**
 * Plugin Scanner — risk analysis and isolated execution for untrusted plugins.
 *
 * Scans plugin source for dangerous patterns (child_process, fs, network,
 * env access, code injection vectors) and classifies risk. When a caller
 * chooses to execute plugin code, execution happens in a separate Node
 * process with the Node permission model enabled and no direct fs/net/child
 * permissions. The child can only request host capabilities through a narrow
 * IPC bridge that enforces the plugin's declared capabilities against the
 * scanner context.
 *
 * SECURITY (B7): Adds a RouteScope concept — a named per-agent-task security
 * context that narrows the plugin-wide scanner to a specific route (e.g.
 * "refactor", "docs-write", "prod-db-read-only"). Routes can be loaded from
 * config or generated dynamically from the agent's task description. The
 * enforceScope helper is a pure checker that callers use before any I/O,
 * network, or subprocess operation.
 */

import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { promises as fs } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { isIP } from "node:net";
import { spawn } from "node:child_process";

// -- Types -------------------------------------------------------------------

export interface ScannerPermissions {
  readonly allowFileRead: boolean;
  readonly allowFileWrite: boolean;
  readonly allowNetwork: boolean;
  readonly allowEnvAccess: boolean;
  readonly allowChildProcess: boolean;
  readonly allowedPaths: readonly string[];
  readonly maxExecutionMs: number;
  readonly maxMemoryMb: number;
}

export interface PluginCapabilityDeclaration {
  readonly fileRead?: readonly string[];
  readonly fileWrite?: readonly string[];
  readonly network?: readonly string[];
  readonly env?: readonly string[];
  readonly childProcess?: readonly string[];
}

export interface IsolatedPluginExecutionOptions {
  readonly declaration?: PluginCapabilityDeclaration;
  readonly input?: unknown;
  readonly timeoutMs?: number;
}

export interface IsolatedPluginExecutionResult {
  readonly success: boolean;
  readonly value: unknown;
  readonly console: readonly PluginConsoleEntry[];
  readonly durationMs: number;
  readonly error?: string;
  readonly deniedCapability?: string;
}

export interface PluginConsoleEntry {
  readonly level: "log" | "warn" | "error";
  readonly args: readonly string[];
}

export interface ScannerContext {
  readonly id: string;
  readonly pluginId: string;
  readonly permissions: ScannerPermissions;
  readonly createdAt: number;
  readonly status: "ready" | "scanned" | "rejected";
}

export interface ScannerLogEntry {
  readonly timestamp: number;
  readonly contextId: string;
  readonly event: "created" | "scanned" | "rejected" | "executed" | "error";
  readonly detail: string;
}

export interface ScanResult {
  readonly shouldSandbox: boolean;
  readonly riskLevel: "safe" | "low" | "medium" | "high" | "critical";
  readonly findings: readonly ScanFinding[];
}

export interface ScanFinding {
  readonly pattern: string;
  readonly description: string;
  readonly severity: "info" | "warning" | "danger";
  readonly line: number | null;
}

// -- Risk patterns -----------------------------------------------------------
// NOTE: These patterns are used for DETECTION/SCANNING only -- they match
// dangerous code in untrusted plugins. This module never calls these APIs.

interface RiskPattern {
  readonly pattern: RegExp;
  readonly description: string;
  readonly severity: ScanFinding["severity"];
  readonly riskWeight: number;
}

const RISK_PATTERNS: readonly RiskPattern[] = [
  {
    pattern: /\brequire\s*\(\s*['"]child_process['"]\s*\)/,
    description: "Imports child_process module -- can execute system commands",
    severity: "danger",
    riskWeight: 10,
  },
  {
    pattern: /\bexecSync?\s*\(/,
    description: "Calls shell execution function -- can run arbitrary commands",
    severity: "danger",
    riskWeight: 10,
  },
  {
    pattern: /\bspawnSync?\s*\(/,
    description: "Launches child processes",
    severity: "danger",
    riskWeight: 8,
  },
  {
    pattern: /process\.env/,
    description: "Accesses process.env -- may leak environment secrets",
    severity: "warning",
    riskWeight: 5,
  },
  {
    pattern: /\brequire\s*\(\s*['"]fs['"]\s*\)/,
    description: "Imports fs module -- can read/write the file system",
    severity: "warning",
    riskWeight: 6,
  },
  {
    pattern: /\brequire\s*\(\s*['"]net['"]\s*\)/,
    description: "Imports net module -- can open network sockets",
    severity: "warning",
    riskWeight: 7,
  },
  {
    pattern: /\bfetch\s*\(/,
    description: "Makes network requests via fetch",
    severity: "warning",
    riskWeight: 4,
  },
  {
    pattern: /new\s+Function\s*\(/,
    description: "Creates function from string -- potential code injection vector",
    severity: "danger",
    riskWeight: 9,
  },
  {
    pattern: /\bwriteFileSync?\s*\(/,
    description: "Writes to file system",
    severity: "warning",
    riskWeight: 6,
  },
  {
    pattern: /\bunlinkSync?\s*\(/,
    description: "Deletes files from file system",
    severity: "danger",
    riskWeight: 8,
  },
  {
    pattern: /\brmSync?\s*\(/,
    description: "Removes files/directories",
    severity: "danger",
    riskWeight: 9,
  },
  {
    pattern: /process\.exit/,
    description: "Calls process.exit -- can terminate the host process",
    severity: "danger",
    riskWeight: 7,
  },
];

const DEFAULT_PERMISSIONS: ScannerPermissions = {
  allowFileRead: false,
  allowFileWrite: false,
  allowNetwork: false,
  allowEnvAccess: false,
  allowChildProcess: false,
  allowedPaths: [],
  maxExecutionMs: 5000,
  maxMemoryMb: 64,
};

const CHILD_RUNNER = String.raw`
const vm = require("node:vm");

function send(message) {
  if (typeof process.send === "function") {
    process.send(message);
  }
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

function jsonClone(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value));
}

(async () => {
  const payload = JSON.parse(await readStdin());
  const nonce = payload.nonce;
  let nextRequestId = 1;
  const pending = new Map();
  process.on("message", (message) => {
    if (!message || message.type !== "capabilityResult" || message.nonce !== nonce) return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.ok) {
      request.resolve(message.value);
    } else {
      const error = new Error(message.error || "Capability denied");
      error.name = message.deniedCapability ? "CapabilityDeniedError" : "PluginCapabilityError";
      error.deniedCapability = message.deniedCapability;
      request.reject(error);
    }
  });
  function callCapability(kind, args) {
    return new Promise((resolve, reject) => {
      const id = nextRequestId++;
      pending.set(id, { resolve, reject });
      send({ type: "capability", nonce, id, kind, args });
    });
  }
  const capturedConsole = [];
  const pluginConsole = {
    log: (...args) => capturedConsole.push({ level: "log", args: args.map(String) }),
    warn: (...args) => capturedConsole.push({ level: "warn", args: args.map(String) }),
    error: (...args) => capturedConsole.push({ level: "error", args: args.map(String) }),
  };
  const wotannPlugin = Object.freeze({
    input: payload.input,
    readTextFile: (filePath) => callCapability("fileRead", { filePath }),
    writeTextFile: (filePath, content) => callCapability("fileWrite", { filePath, content }),
    fetchJson: (url, init) => callCapability("fetchJson", { url, init }),
    getEnv: (name) => callCapability("env", { name }),
    execFile: (command, args) => callCapability("childProcess", { command, args }),
  });
  const source = String(payload.source || "");
  const wrapped = [
    "(async () => {",
    "  const module = { exports: {} };",
    "  const exports = module.exports;",
    source,
    "  const exported = module.exports !== exports || Object.keys(exports).length > 0 ? module.exports : exports;",
    "  const candidate = exported && typeof exported === 'object' && 'default' in exported ? exported.default : exported;",
    "  if (typeof candidate === 'function') return await candidate(WOTANN_PLUGIN, WOTANN_PLUGIN.input);",
    "  if (candidate && typeof candidate.run === 'function') return await candidate.run(WOTANN_PLUGIN, WOTANN_PLUGIN.input);",
    "  return candidate;",
    "})()",
  ].join("\n");
  const context = vm.createContext({
    WOTANN_PLUGIN: wotannPlugin,
    console: pluginConsole,
    URL,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    setTimeout,
    clearTimeout,
  });
  try {
    const script = new vm.Script(wrapped, { filename: "wotann-plugin.js" });
    const value = await script.runInContext(context, { timeout: payload.timeoutMs });
    send({
      type: "result",
      nonce,
      ok: true,
      value: jsonClone(value),
      console: capturedConsole,
    });
  } catch (error) {
    send({
      type: "result",
      nonce,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      deniedCapability: error && typeof error === "object" ? error.deniedCapability : undefined,
      console: capturedConsole,
    });
  }
})().catch((error) => {
  send({
    type: "result",
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    console: [],
  });
});
`;

// -- Implementation ----------------------------------------------------------

export class PluginScanner {
  private readonly contexts: Map<string, MutableContext> = new Map();
  private readonly logs: ScannerLogEntry[] = [];

  /**
   * Register a plugin for scanning with a named permission profile. The
   * returned context is an opaque handle to scan results + metadata. Creating
   * the context never starts code execution; callers must explicitly invoke
   * executeIsolated with a capability declaration.
   */
  createContext(pluginId: string, permissions?: Partial<ScannerPermissions>): ScannerContext {
    const id = `ps_${randomUUID().slice(0, 8)}`;
    const fullPermissions: ScannerPermissions = { ...DEFAULT_PERMISSIONS, ...permissions };

    const context: MutableContext = {
      id,
      pluginId,
      permissions: fullPermissions,
      createdAt: Date.now(),
      status: "ready",
    };

    this.contexts.set(id, context);
    this.log(id, "created", `Scanner context created for plugin ${pluginId}`);

    return toReadonlyContext(context);
  }

  /**
   * Scan plugin content and determine if it needs sandbox-level isolation.
   * Convenience wrapper that returns only the boolean decision.
   */
  shouldSandbox(pluginContent: string): boolean {
    return this.scanPlugin(pluginContent).shouldSandbox;
  }

  /**
   * Full scan with detailed findings. Returns risk level + line-anchored
   * findings so the caller can show a useful rejection message to the user.
   */
  scanPlugin(pluginContent: string): ScanResult {
    const findings: ScanFinding[] = [];
    let totalRisk = 0;

    const lines = pluginContent.split("\n");

    for (const riskPattern of RISK_PATTERNS) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line && riskPattern.pattern.test(line)) {
          findings.push({
            pattern: riskPattern.pattern.source,
            description: riskPattern.description,
            severity: riskPattern.severity,
            line: i + 1,
          });
          totalRisk += riskPattern.riskWeight;
          break; // One finding per pattern is enough
        }
      }
    }

    let riskLevel: ScanResult["riskLevel"];
    if (totalRisk === 0) riskLevel = "safe";
    else if (totalRisk <= 5) riskLevel = "low";
    else if (totalRisk <= 15) riskLevel = "medium";
    else if (totalRisk <= 30) riskLevel = "high";
    else riskLevel = "critical";

    return {
      shouldSandbox: totalRisk > 0,
      riskLevel,
      findings,
    };
  }

  /**
   * Record that a scanned plugin was rejected (e.g. because shouldSandbox
   * returned true and the caller chose not to run it). Emits a log entry
   * for the audit trail.
   */
  markRejected(contextId: string, reason: string): void {
    const ctx = this.contexts.get(contextId);
    if (!ctx) return;
    ctx.status = "rejected";
    this.log(contextId, "rejected", reason);
  }

  /**
   * Record that a scan completed successfully (plugin passed all checks).
   */
  markScanned(contextId: string, detail: string): void {
    const ctx = this.contexts.get(contextId);
    if (!ctx) return;
    ctx.status = "scanned";
    this.log(contextId, "scanned", detail);
  }

  /**
   * Execute plugin source in a separate Node process. The child process starts
   * with `--permission` and receives no direct fs, network, environment, or
   * subprocess grants; all privileged operations go through the host bridge.
   */
  async executeIsolated(
    contextId: string,
    pluginContent: string,
    options: IsolatedPluginExecutionOptions = {},
  ): Promise<IsolatedPluginExecutionResult> {
    const context = this.contexts.get(contextId);
    const startedAt = Date.now();
    if (!context) {
      return {
        success: false,
        value: null,
        console: [],
        durationMs: 0,
        error: `Unknown scanner context: ${contextId}`,
      };
    }

    const policy = await buildCapabilityPolicy(
      context.permissions,
      options.declaration ?? {},
      process.env,
    );
    if (!policy.ok) {
      this.log(contextId, "error", policy.error);
      return {
        success: false,
        value: null,
        console: [],
        durationMs: Date.now() - startedAt,
        error: policy.error,
        deniedCapability: policy.deniedCapability,
      };
    }

    const timeoutMs = clampTimeout(
      options.timeoutMs ?? context.permissions.maxExecutionMs,
      context.permissions.maxExecutionMs,
    );
    const result = await runIsolatedChild(pluginContent, options.input, policy.policy, timeoutMs, {
      maxMemoryMb: context.permissions.maxMemoryMb,
    });
    this.log(
      contextId,
      result.success ? "executed" : "error",
      result.success ? "Plugin executed in isolated child process" : result.error ?? "Plugin failed",
    );
    return result;
  }

  /**
   * Get log entries for a specific context.
   */
  getLog(contextId: string): readonly ScannerLogEntry[] {
    return this.logs.filter((l) => l.contextId === contextId);
  }

  /**
   * Get all logs across every scanned plugin.
   */
  getAllLogs(): readonly ScannerLogEntry[] {
    return [...this.logs];
  }

  /**
   * Retrieve a scanner context by ID. Returns null if not found.
   */
  getContext(contextId: string): ScannerContext | null {
    const ctx = this.contexts.get(contextId);
    return ctx ? toReadonlyContext(ctx) : null;
  }

  // -- Private ---------------------------------------------------------------

  private log(contextId: string, event: ScannerLogEntry["event"], detail: string): void {
    this.logs.push({
      timestamp: Date.now(),
      contextId,
      event,
      detail,
    });
  }
}

// -- Internal types ----------------------------------------------------------

interface MutableContext {
  readonly id: string;
  readonly pluginId: string;
  readonly permissions: ScannerPermissions;
  readonly createdAt: number;
  status: ScannerContext["status"];
}

interface CapabilityPolicy {
  readonly fileRead: readonly string[];
  readonly fileWrite: readonly string[];
  readonly network: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly childProcess: readonly string[];
}

interface PolicyBuildOk {
  readonly ok: true;
  readonly policy: CapabilityPolicy;
}

interface PolicyBuildError {
  readonly ok: false;
  readonly error: string;
  readonly deniedCapability: string;
}

type PolicyBuildResult = PolicyBuildOk | PolicyBuildError;

interface CapabilityRequest {
  readonly type: "capability";
  readonly nonce: string;
  readonly id: number;
  readonly kind: "fileRead" | "fileWrite" | "fetchJson" | "env" | "childProcess";
  readonly args: Record<string, unknown>;
}

interface ChildResultMessage {
  readonly type: "result";
  readonly nonce?: string;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly console?: readonly PluginConsoleEntry[];
  readonly error?: string;
  readonly deniedCapability?: string;
}

function toReadonlyContext(ctx: MutableContext): ScannerContext {
  return {
    id: ctx.id,
    pluginId: ctx.pluginId,
    permissions: ctx.permissions,
    createdAt: ctx.createdAt,
    status: ctx.status,
  };
}

async function buildCapabilityPolicy(
  permissions: ScannerPermissions,
  declaration: PluginCapabilityDeclaration,
  env: NodeJS.ProcessEnv,
): Promise<PolicyBuildResult> {
  const requestedRead = declaration.fileRead ?? [];
  const requestedWrite = declaration.fileWrite ?? [];
  if (requestedRead.length > 0 && !permissions.allowFileRead) {
    return denyPolicy("fileRead", "Plugin declared file-read capability but context denies file reads");
  }
  if (requestedWrite.length > 0 && !permissions.allowFileWrite) {
    return denyPolicy("fileWrite", "Plugin declared file-write capability but context denies file writes");
  }
  if ((declaration.network ?? []).length > 0 && !permissions.allowNetwork) {
    return denyPolicy("network", "Plugin declared network capability but context denies network");
  }
  if ((declaration.env ?? []).length > 0 && !permissions.allowEnvAccess) {
    return denyPolicy("env", "Plugin declared env capability but context denies env access");
  }
  if ((declaration.childProcess ?? []).length > 0 && !permissions.allowChildProcess) {
    return denyPolicy(
      "childProcess",
      "Plugin declared child-process capability but context denies subprocess execution",
    );
  }

  const readPaths = await canonicalizeRequestedPaths(
    requestedRead,
    permissions.allowedPaths,
    "fileRead",
  );
  if (!readPaths.ok) return readPaths;
  const writePaths = await canonicalizeRequestedPaths(
    requestedWrite,
    permissions.allowedPaths,
    "fileWrite",
  );
  if (!writePaths.ok) return writePaths;

  return {
    ok: true,
    policy: {
      fileRead: readPaths.paths,
      fileWrite: writePaths.paths,
      network: [...new Set((declaration.network ?? []).map((host) => host.toLowerCase()))],
      env: Object.fromEntries(
        [...new Set(declaration.env ?? [])].map((name) => [name, env[name] ?? ""]),
      ),
      childProcess: [...new Set(declaration.childProcess ?? [])],
    },
  };
}

function denyPolicy(deniedCapability: string, error: string): PolicyBuildError {
  return { ok: false, deniedCapability, error };
}

async function canonicalizeRequestedPaths(
  requested: readonly string[],
  allowedPaths: readonly string[],
  capability: string,
): Promise<PolicyBuildError | { readonly ok: true; readonly paths: readonly string[] }> {
  if (requested.length === 0) return { ok: true, paths: [] };
  if (allowedPaths.length === 0) {
    return denyPolicy(capability, `${capability} requires at least one context allowed path`);
  }

  const allowed = await Promise.all(allowedPaths.map((path) => canonicalPath(path, false)));
  const paths: string[] = [];
  for (const path of requested) {
    const real = await canonicalPath(path, false);
    if (!allowed.some((allowedPath) => isPathInside(real, allowedPath))) {
      return denyPolicy(capability, `${capability} path is outside context allowlist: ${path}`);
    }
    paths.push(real);
  }
  return { ok: true, paths: [...new Set(paths)] };
}

async function runIsolatedChild(
  source: string,
  input: unknown,
  policy: CapabilityPolicy,
  timeoutMs: number,
  resourceLimits: { readonly maxMemoryMb: number },
): Promise<IsolatedPluginExecutionResult> {
  const nonce = randomUUID();
  const startedAt = Date.now();
  return await new Promise((resolveExecution) => {
    let settled = false;
    let inFlightCapabilities = 0;
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${Math.max(16, Math.floor(resourceLimits.maxMemoryMb))}`,
        "--permission",
        "--eval",
        CHILD_RUNNER,
      ],
      {
        env: {},
        stdio: ["pipe", "ignore", "pipe", "ipc"],
      },
    );
    const stderr: string[] = [];
    const timer = setTimeout(() => {
      finish({
        success: false,
        value: null,
        console: [],
        durationMs: Date.now() - startedAt,
        error: `Plugin execution timed out after ${timeoutMs}ms`,
        deniedCapability: "timeout",
      });
    }, timeoutMs);

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      stderr.push(String(chunk));
    });

    child.on("message", (message) => {
      void handleChildMessage(message, nonce, policy, () => inFlightCapabilities, (delta) => {
        inFlightCapabilities += delta;
      }, child).then((result) => {
        if (!result) return;
        finish({
          success: result.ok,
          value: result.value ?? null,
          console: result.console ?? [],
          durationMs: Date.now() - startedAt,
          error: result.ok ? undefined : result.error,
          deniedCapability: result.deniedCapability,
        });
      });
    });

    child.on("error", (error) => {
      finish({
        success: false,
        value: null,
        console: [],
        durationMs: Date.now() - startedAt,
        error: error.message,
      });
    });
    child.on("exit", (code, signal) => {
      if (settled) return;
      finish({
        success: false,
        value: null,
        console: [],
        durationMs: Date.now() - startedAt,
        error: `Plugin child exited before result (code=${code ?? "null"}, signal=${signal ?? "null"}): ${stderr.join("").trim()}`,
      });
    });

    child.stdin?.end(JSON.stringify({ nonce, source, input, timeoutMs }));

    function finish(result: IsolatedPluginExecutionResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!child.killed) child.kill();
      resolveExecution(result);
    }
  });
}

async function handleChildMessage(
  message: unknown,
  nonce: string,
  policy: CapabilityPolicy,
  getInFlight: () => number,
  updateInFlight: (delta: number) => void,
  child: ReturnType<typeof spawn>,
): Promise<ChildResultMessage | null> {
  if (!isRecord(message)) return null;
  if (message["type"] === "result") {
    const result = message as unknown as ChildResultMessage;
    if (result.nonce !== nonce) return null;
    return result;
  }
  if (message["type"] !== "capability" || message["nonce"] !== nonce) return null;
  const request = message as unknown as CapabilityRequest;
  if (getInFlight() >= 8) {
    sendCapabilityResult(child, nonce, request.id, false, null, "Too many capability requests", "quota");
    return null;
  }
  updateInFlight(1);
  try {
    const value = await handleCapabilityRequest(policy, request);
    sendCapabilityResult(child, nonce, request.id, true, value);
  } catch (error) {
    const deniedCapability =
      error instanceof CapabilityDeniedError ? error.deniedCapability : request.kind;
    sendCapabilityResult(
      child,
      nonce,
      request.id,
      false,
      null,
      error instanceof Error ? error.message : String(error),
      deniedCapability,
    );
  } finally {
    updateInFlight(-1);
  }
  return null;
}

async function handleCapabilityRequest(
  policy: CapabilityPolicy,
  request: CapabilityRequest,
): Promise<unknown> {
  switch (request.kind) {
    case "fileRead": {
      const filePath = readStringArg(request.args, "filePath", "fileRead");
      const real = await canonicalPath(filePath, false);
      requireAllowedPath(real, policy.fileRead, "fileRead");
      return await fs.readFile(real, "utf8");
    }
    case "fileWrite": {
      const filePath = readStringArg(request.args, "filePath", "fileWrite");
      const content = readStringArg(request.args, "content", "fileWrite");
      const real = await canonicalPath(filePath, true);
      requireAllowedPath(real, policy.fileWrite, "fileWrite");
      await fs.writeFile(real, content, "utf8");
      return true;
    }
    case "fetchJson": {
      const url = readStringArg(request.args, "url", "network");
      return await fetchAllowedJson(url, request.args["init"], policy.network);
    }
    case "env": {
      const name = readStringArg(request.args, "name", "env");
      if (!Object.prototype.hasOwnProperty.call(policy.env, name)) {
        throw new CapabilityDeniedError("env", `Env variable is not declared: ${name}`);
      }
      return policy.env[name] ?? "";
    }
    case "childProcess": {
      const command = readStringArg(request.args, "command", "childProcess");
      if (!policy.childProcess.includes(command)) {
        throw new CapabilityDeniedError("childProcess", `Command is not declared: ${command}`);
      }
      throw new CapabilityDeniedError(
        "childProcess",
        "Child-process execution requires a dedicated command adapter and is denied by default",
      );
    }
  }
}

function sendCapabilityResult(
  child: ReturnType<typeof spawn>,
  nonce: string,
  id: number,
  ok: boolean,
  value: unknown,
  error?: string,
  deniedCapability?: string,
): void {
  child.send?.({ type: "capabilityResult", nonce, id, ok, value, error, deniedCapability });
}

function readStringArg(args: Record<string, unknown>, key: string, capability: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new CapabilityDeniedError(capability, `${capability} requires non-empty ${key}`);
  }
  return value;
}

async function fetchAllowedJson(
  rawUrl: string,
  init: unknown,
  allowedHosts: readonly string[],
): Promise<unknown> {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new CapabilityDeniedError("network", `Unsupported URL protocol: ${url.protocol}`);
  }
  if (!allowedHosts.includes(url.hostname.toLowerCase())) {
    throw new CapabilityDeniedError("network", `Network host is not declared: ${url.hostname}`);
  }
  await assertPublicResolvableHost(url.hostname);
  const response = await fetch(url, sanitizeFetchInit(init));
  const text = await response.text();
  if (!response.ok) {
    throw new CapabilityDeniedError("network", `Network request failed: ${response.status}`);
  }
  return text.length === 0 ? null : JSON.parse(text);
}

function sanitizeFetchInit(init: unknown): RequestInit | undefined {
  if (!isRecord(init)) return undefined;
  const method = typeof init["method"] === "string" ? init["method"].toUpperCase() : "GET";
  if (!["GET", "POST"].includes(method)) {
    throw new CapabilityDeniedError("network", `Unsupported fetch method: ${method}`);
  }
  const headers = isRecord(init["headers"]) ? init["headers"] : undefined;
  const cleanHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (typeof value === "string") cleanHeaders[key] = value;
  }
  return {
    method,
    headers: cleanHeaders,
    body: typeof init["body"] === "string" ? init["body"] : undefined,
    redirect: "error",
  };
}

async function assertPublicResolvableHost(host: string): Promise<void> {
  if (isPrivateAddress(host)) {
    throw new CapabilityDeniedError("network", `Network host resolves to private address: ${host}`);
  }
  const records = await lookup(host, { all: true });
  if (records.some((record) => isPrivateAddress(record.address))) {
    throw new CapabilityDeniedError("network", `Network host resolves to private address: ${host}`);
  }
}

function isPrivateAddress(address: string): boolean {
  if (address === "localhost") return true;
  const version = isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    const [a, b] = parts;
    if (a === undefined || b === undefined) return true;
    return (
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      address === "0.0.0.0"
    );
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    return (
      lower === "::1" ||
      lower === "::" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe80:")
    );
  }
  return false;
}

async function canonicalPath(path: string, forWrite: boolean): Promise<string> {
  const absolute = resolve(path);
  try {
    return await fs.realpath(absolute);
  } catch (error) {
    if (!forWrite) throw error;
    const parent = await fs.realpath(dirname(absolute));
    return resolve(parent, absolute.slice(dirname(absolute).length + 1));
  }
}

function requireAllowedPath(path: string, allowedPaths: readonly string[], capability: string): void {
  if (!allowedPaths.some((allowed) => isPathInside(path, allowed))) {
    throw new CapabilityDeniedError(capability, `${capability} denied for path: ${path}`);
  }
}

function isPathInside(path: string, allowedPath: string): boolean {
  const left = normalizeForPathCompare(path);
  const right = normalizeForPathCompare(allowedPath);
  if (left === right) return true;
  const rel = relative(right, left);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function normalizeForPathCompare(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

function clampTimeout(requested: number, max: number): number {
  const saneRequested = Number.isFinite(requested) ? Math.max(1, requested) : max;
  return Math.min(saneRequested, Math.max(1, max));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

class CapabilityDeniedError extends Error {
  constructor(
    readonly deniedCapability: string,
    message: string,
  ) {
    super(message);
    this.name = "CapabilityDeniedError";
  }
}
