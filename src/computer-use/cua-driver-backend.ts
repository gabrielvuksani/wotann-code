import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { platform } from "node:os";
import type { Readable, Writable } from "node:stream";
import {
  buildObservationFrame,
  desktopActionFromComputerAction,
  type ComputerAction,
  type ComputerActionResult,
  type ComputerBounds,
  type ComputerDriver,
  type ObservationFrame,
} from "./driver-contract.js";
import {
  executeDesktopAction as defaultExecuteDesktopAction,
  type DesktopAction,
  type RouteResult,
} from "./platform-bindings.js";

export const CUA_DRIVER_PROTOCOL_VERSION = "2024-11-05";
export const DEFAULT_CUA_DRIVER_COMMAND = "cua-driver";
export const DEFAULT_CUA_DRIVER_ARGS: readonly string[] = Object.freeze(["mcp"]);

type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

interface JsonRpcResponse {
  readonly id?: number | string | null;
  readonly result?: unknown;
  readonly error?: { readonly code?: number; readonly message?: string; readonly data?: unknown };
}

export interface CuaToolResult {
  readonly data: unknown;
  readonly images: readonly string[];
  readonly structuredContent: Readonly<Record<string, unknown>> | null;
  readonly isError: boolean;
}

export interface CuaDriverProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr?: Readable;
  readonly killed?: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "exit" | "error", listener: (...args: readonly unknown[]) => void): this;
  on(event: "exit" | "error", listener: (...args: readonly unknown[]) => void): this;
}

export type CuaDriverSpawn = (
  command: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv },
) => CuaDriverProcess;

export interface CuaDriverClientOptions {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly spawnProcess?: CuaDriverSpawn;
  readonly requestTimeoutMs?: number;
  readonly initializeTimeoutMs?: number;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
}

interface CuaWindow {
  readonly appName: string;
  readonly pid: number;
  readonly windowId: number;
  readonly title: string;
  readonly offScreen: boolean;
  readonly zIndex: number;
  readonly bounds: ComputerBounds | null;
}

export function isCuaDriverAvailable(command = process.env["WOTANN_CUA_DRIVER_CMD"] ?? DEFAULT_CUA_DRIVER_COMMAND): boolean {
  if (platform() !== "darwin") return false;
  if (command.includes("/") && existsSync(command)) return true;
  const pathEntries = (process.env["PATH"] ?? "").split(":").filter(Boolean);
  return pathEntries.some((entry) => existsSync(`${entry}/${command}`));
}

export function cuaDriverInstallHint(): string {
  const version = process.env["WOTANN_CUA_DRIVER_VERSION"] ?? "0.5.0";
  return [
    "cua-driver is not installed or not on PATH.",
    "Install it with:",
    '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/scripts/install.sh)"',
    `Pin with WOTANN_CUA_DRIVER_VERSION=${version} when reproducing macOS-private-API issues.`,
  ].join("\n");
}

function defaultSpawnProcess(
  command: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv },
): CuaDriverProcess {
  return spawn(command, [...args], {
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  }) as CuaDriverProcess;
}

function jsonRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function textFromUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export class CuaDriverClient {
  private readonly command: string;
  private readonly args: readonly string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly spawnProcess: CuaDriverSpawn;
  private readonly requestTimeoutMs: number;
  private readonly initializeTimeoutMs: number;
  private child: CuaDriverProcess | null = null;
  private nextId = 1;
  private stdoutBuffer = "";
  private stderrBuffer = "";
  private readonly pending = new Map<number | string, PendingRequest>();
  private startPromise: Promise<void> | null = null;

  constructor(options: CuaDriverClientOptions = {}) {
    this.command = options.command ?? process.env["WOTANN_CUA_DRIVER_CMD"] ?? DEFAULT_CUA_DRIVER_COMMAND;
    this.args = options.args ?? DEFAULT_CUA_DRIVER_ARGS;
    this.env = options.env ?? process.env;
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.initializeTimeoutMs = options.initializeTimeoutMs ?? 15_000;
  }

  async start(): Promise<void> {
    if (this.startPromise !== null) return this.startPromise;
    this.startPromise = this.startFresh();
    return this.startPromise;
  }

  private async startFresh(): Promise<void> {
    const child = this.spawnProcess(this.command, this.args, { env: this.env });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string | Buffer) => this.handleStdout(String(chunk)));
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string | Buffer) => {
      this.stderrBuffer += String(chunk);
    });
    child.once("exit", (code, signal) => {
      const reason = `cua-driver exited${code !== null ? ` with code ${String(code)}` : ""}${
        signal !== null && signal !== undefined ? ` (${String(signal)})` : ""
      }`;
      this.rejectAll(new Error(reason));
      this.child = null;
      this.startPromise = null;
    });
    child.once("error", (err) => {
      this.rejectAll(err instanceof Error ? err : new Error(String(err)));
      this.child = null;
      this.startPromise = null;
    });

    await this.request(
      "initialize",
      {
        protocolVersion: CUA_DRIVER_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "wotann", version: "0.5.73" },
      },
      this.initializeTimeoutMs,
    );
    this.notify("notifications/initialized", {});
  }

  async close(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.startPromise = null;
    this.rejectAll(new Error("cua-driver client closed"));
    if (child !== null && child.killed !== true) {
      child.kill("SIGTERM");
    }
  }

  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<CuaToolResult> {
    await this.start();
    const result = await this.request(
      "tools/call",
      { name, arguments: args as Readonly<Record<string, JsonValue>> },
      timeoutMs,
    );
    return flattenToolResult(result);
  }

  private request(method: string, params: JsonValue, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`cua-driver ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.writePayload(payload);
    });
  }

  private notify(method: string, params: JsonValue): void {
    this.writePayload({ jsonrpc: "2.0", method, params });
  }

  private writePayload(payload: Readonly<Record<string, unknown>>): void {
    if (this.child === null) {
      throw new Error("cua-driver process is not running");
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline === -1) return;
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.length === 0) continue;
      this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let parsed: JsonRpcResponse;
    try {
      parsed = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }
    if (parsed.id === undefined || parsed.id === null) return;
    const pending = this.pending.get(parsed.id);
    if (pending === undefined) return;
    this.pending.delete(parsed.id);
    clearTimeout(pending.timer);
    if (parsed.error !== undefined) {
      pending.reject(
        new Error(
          parsed.error.message ??
            `cua-driver JSON-RPC error${parsed.error.code !== undefined ? ` ${parsed.error.code}` : ""}`,
        ),
      );
      return;
    }
    pending.resolve(parsed.result);
  }

  private rejectAll(err: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pending.delete(id);
    }
  }

  getCapturedStderr(): string {
    return this.stderrBuffer;
  }
}

function flattenToolResult(result: unknown): CuaToolResult {
  const record = jsonRecord(result);
  const content = Array.isArray(record?.["content"]) ? record["content"] : [];
  const images: string[] = [];
  const textChunks: string[] = [];
  for (const part of content) {
    const item = jsonRecord(part);
    if (item === null) continue;
    const type = item?.["type"];
    if (type === "text") {
      const text = item["text"];
      if (typeof text === "string" && text.length > 0) textChunks.push(text);
    } else if (type === "image") {
      const data = item["data"];
      if (typeof data === "string" && data.length > 0) images.push(data);
    }
  }
  const joined = textChunks.join("\n");
  let data: unknown = joined;
  if (joined.trim().startsWith("{") || joined.trim().startsWith("[")) {
    try {
      data = JSON.parse(joined) as unknown;
    } catch {
      data = joined;
    }
  }
  return Object.freeze({
    data,
    images: Object.freeze(images),
    structuredContent: jsonRecord(record?.["structuredContent"]),
    isError: record?.["isError"] === true,
  });
}

function getNumber(record: Readonly<Record<string, unknown>>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim().length > 0) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function parseBounds(value: unknown): ComputerBounds | null {
  const record = jsonRecord(value);
  if (record !== null) {
    const x = getNumber(record, ["x", "X", "left"]);
    const y = getNumber(record, ["y", "Y", "top"]);
    const width = getNumber(record, ["width", "w"]);
    const height = getNumber(record, ["height", "h"]);
    if (x !== null && y !== null && width !== null && height !== null) {
      return Object.freeze({ x, y, width, height });
    }
  }
  if (Array.isArray(value) && value.length >= 4) {
    const [x, y, width, height] = value.map((part) =>
      typeof part === "number" ? part : Number(part),
    );
    if ([x, y, width, height].every((part) => Number.isFinite(part))) {
      return Object.freeze({ x: x!, y: y!, width: width!, height: height! });
    }
  }
  return null;
}

function parseWindowsFromStructured(raw: unknown): readonly CuaWindow[] {
  if (!Array.isArray(raw)) return [];
  return Object.freeze(
    raw
      .map((item) => {
        const record = jsonRecord(item);
        if (record === null) return null;
        const pid = getNumber(record, ["pid"]);
        const windowId = getNumber(record, ["window_id", "windowId", "id"]);
        if (pid === null || windowId === null) return null;
        return Object.freeze({
          appName: textFromUnknown(record["app_name"] ?? record["appName"] ?? record["app"] ?? ""),
          pid,
          windowId,
          title: textFromUnknown(record["title"] ?? ""),
          offScreen: record["is_on_screen"] === false || record["off_screen"] === true,
          zIndex: getNumber(record, ["z_index", "zIndex"]) ?? 0,
          bounds: parseBounds(record["bounds"] ?? record["frame"]),
        });
      })
      .filter((item): item is CuaWindow => item !== null)
      .sort((a, b) => a.zIndex - b.zIndex),
  );
}

const WINDOW_LINE_RE = /^-\s+(.+?)\s+\(pid\s+(\d+)\).*?\[window_id:\s+(\d+)\]/gm;

function parseWindowsFromText(text: string): readonly CuaWindow[] {
  const windows: CuaWindow[] = [];
  for (const match of text.matchAll(WINDOW_LINE_RE)) {
    const appName = match[1]?.trim();
    const pid = Number(match[2]);
    const windowId = Number(match[3]);
    if (!appName || !Number.isFinite(pid) || !Number.isFinite(windowId)) continue;
    windows.push(
      Object.freeze({
        appName,
        pid,
        windowId,
        title: "",
        offScreen: match[0].includes("[off-screen]"),
        zIndex: windows.length,
        bounds: null,
      }),
    );
  }
  return Object.freeze(windows);
}

const ELEMENT_LINE_RE = /^\s*-\s+\[(\d+)]\s+(\w+)(?:\s+"([^"]*)")?/gm;

function parseElementsFromTree(tree: string): readonly { readonly index: number; readonly role: string; readonly label: string }[] {
  const elements: { readonly index: number; readonly role: string; readonly label: string }[] = [];
  for (const match of tree.matchAll(ELEMENT_LINE_RE)) {
    const index = Number(match[1]);
    const role = match[2] ?? "";
    if (!Number.isFinite(index) || role.length === 0) continue;
    elements.push(Object.freeze({ index, role, label: match[3] ?? "" }));
  }
  return Object.freeze(elements);
}

function splitTreeText(text: string): { readonly summary: string; readonly tree: string } {
  const newline = text.indexOf("\n");
  if (newline === -1) return { summary: text, tree: "" };
  return { summary: text.slice(0, newline), tree: text.slice(newline + 1) };
}

function imageDimensions(base64: string): { readonly width: number; readonly height: number; readonly format: "png" | "jpg" } | null {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length >= 24 && bytes.toString("ascii", 1, 4) === "PNG") {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), format: "png" };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1];
      const length = bytes.readUInt16BE(offset + 2);
      if (marker !== undefined && marker >= 0xc0 && marker <= 0xc3) {
        return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7), format: "jpg" };
      }
      offset += 2 + length;
    }
  }
  return null;
}

function parseJsonOutput(output: string): Readonly<Record<string, unknown>> | null {
  try {
    return jsonRecord(JSON.parse(output) as unknown);
  } catch {
    return null;
  }
}

function toolMessage(result: CuaToolResult): string {
  if (typeof result.data === "string" && result.data.trim().length > 0) return result.data;
  if (result.data !== undefined && result.data !== null) return textFromUnknown(result.data);
  return result.isError ? "cua-driver returned an error" : "ok";
}

function routeResultToComputerResult(
  action: ComputerAction,
  route: DesktopAction | null,
  result: RouteResult | null,
  started: number,
  now: () => number,
): ComputerActionResult {
  if (result === null) {
    return {
      ok: false,
      action,
      route,
      error: route === null ? `unsupported computer action: ${action.type}` : "desktop route returned no result",
      durationMs: now() - started,
      changed: false,
    };
  }
  return {
    ok: result.success,
    action,
    route,
    ...(result.success ? { output: result.output } : { error: result.output }),
    durationMs: now() - started,
    changed: result.success,
  };
}

function parseKeyCombo(keys: readonly string[]): { readonly tool: "press_key" | "hotkey"; readonly args: readonly string[] } | null {
  const aliases: Record<string, string> = {
    command: "cmd",
    meta: "cmd",
    control: "ctrl",
    alt: "option",
    return: "enter",
  };
  const normalized = keys.map((key) => aliases[key.toLowerCase()] ?? key.toLowerCase()).filter(Boolean);
  if (normalized.length === 0) return null;
  if (normalized.length === 1) return { tool: "press_key", args: normalized };
  return { tool: "hotkey", args: normalized };
}

export interface CuaDriverComputerDriverOptions {
  readonly client?: CuaDriverClient;
  readonly executeDesktopAction?: (action: DesktopAction) => RouteResult | null;
  readonly now?: () => number;
}

export class CuaDriverComputerDriver implements ComputerDriver {
  readonly id = "cua-driver";
  readonly environment = "macos";
  private readonly client: CuaDriverClient;
  private readonly executeDesktopAction: (action: DesktopAction) => RouteResult | null;
  private readonly now: () => number;
  private activeWindow: CuaWindow | null = null;

  constructor(options: CuaDriverComputerDriverOptions = {}) {
    this.client = options.client ?? new CuaDriverClient();
    this.executeDesktopAction = options.executeDesktopAction ?? defaultExecuteDesktopAction;
    this.now = options.now ?? Date.now;
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async observe(options: { readonly sequence?: number } = {}): Promise<ObservationFrame> {
    const window = await this.selectWindow();
    const state = await this.client.callTool("get_window_state", {
      pid: window.pid,
      window_id: window.windowId,
    });
    const text = typeof state.data === "string" ? state.data : "";
    const { tree } = splitTreeText(text);
    const image = state.images[0];
    const dimensions = image !== undefined ? imageDimensions(image) : null;
    const displayWidth = dimensions?.width ?? window.bounds?.width ?? this.screenSize().width;
    const displayHeight = dimensions?.height ?? window.bounds?.height ?? this.screenSize().height;
    return buildObservationFrame({
      image,
      environment: "macos",
      sequence: options.sequence,
      now: this.now,
      display: {
        width: displayWidth,
        height: displayHeight,
        bounds: window.bounds ?? { x: 0, y: 0, width: displayWidth, height: displayHeight },
        sourceCoordinateSpace: "global",
      },
    });
  }

  async execute(action: ComputerAction): Promise<ComputerActionResult> {
    const started = this.now();
    const fallbackRoute = desktopActionFromComputerAction(action);
    if (this.shouldUseDesktopFallback(action)) {
      return routeResultToComputerResult(
        action,
        fallbackRoute,
        fallbackRoute === null ? null : this.executeDesktopAction(fallbackRoute),
        started,
        this.now,
      );
    }
    try {
      const result = await this.executeViaCua(action);
      return {
        ok: !result.isError,
        action,
        route: fallbackRoute,
        ...(result.isError ? { error: toolMessage(result) } : { output: toolMessage(result) }),
        durationMs: this.now() - started,
        changed: !result.isError && action.type !== "screenshot" && action.type !== "screen_size",
        ...(action.type === "screenshot" && !result.isError
          ? { observationAfter: await this.observationFromScreenshotResult(result) }
          : {}),
      };
    } catch (err) {
      return {
        ok: false,
        action,
        route: fallbackRoute,
        error: err instanceof Error ? err.message : String(err),
        durationMs: this.now() - started,
        changed: false,
      };
    }
  }

  private shouldUseDesktopFallback(action: ComputerAction): boolean {
    return (
      action.type === "open_url" ||
      action.type === "open_path" ||
      action.type === "open_app" ||
      action.type === "get_active_window" ||
      action.type === "screen_size" ||
      action.type === "clipboard" ||
      action.type === "move" ||
      action.type === "mouse_down" ||
      action.type === "mouse_up"
    );
  }

  private async executeViaCua(action: ComputerAction): Promise<CuaToolResult> {
    switch (action.type) {
      case "screenshot": {
        const window = await this.selectWindow();
        const result = await this.client.callTool("screenshot", {
          window_id: window.windowId,
          format: "jpeg",
          quality: 85,
        });
        if (action.path !== undefined && result.images[0] !== undefined && !result.isError) {
          await writeFile(action.path, Buffer.from(result.images[0], "base64"));
        }
        return result;
      }
      case "click":
      case "double_click": {
        const window = await this.selectWindow();
        const local = this.toWindowCoordinates(window, action.x, action.y);
        return this.client.callTool(action.type === "double_click" || action.clicks === 2 ? "double_click" : "click", {
          pid: window.pid,
          x: local.x,
          y: local.y,
          ...(action.button !== undefined ? { button: action.button } : {}),
        });
      }
      case "scroll_at": {
        const window = await this.selectWindow();
        const local =
          action.x !== undefined && action.y !== undefined
            ? this.toWindowCoordinates(window, action.x, action.y)
            : null;
        return this.client.callTool("scroll", {
          pid: window.pid,
          direction: action.direction,
          amount: Math.max(1, Math.min(50, Math.round(action.amount))),
          ...(local !== null ? { x: local.x, y: local.y } : {}),
        });
      }
      case "type": {
        const window = await this.selectWindow();
        return this.client.callTool("type_text_chars", { pid: window.pid, text: action.text });
      }
      case "keypress": {
        const window = await this.selectWindow();
        const parsed = parseKeyCombo(action.keys);
        if (parsed === null) throw new Error("keypress requires at least one key");
        return parsed.tool === "hotkey"
          ? this.client.callTool("hotkey", { pid: window.pid, keys: parsed.args })
          : this.client.callTool("press_key", { pid: window.pid, key: parsed.args[0] });
      }
      case "wait":
        await new Promise((resolve) => setTimeout(resolve, action.ms));
        return { data: `Waited ${action.ms}ms`, images: [], structuredContent: null, isError: false };
      case "drag":
      case "drag_path":
        throw new Error("drag is not supported by the cua-driver backend");
      default:
        throw new Error(`unsupported cua-driver computer action: ${action.type}`);
    }
  }

  private async observationFromScreenshotResult(result: CuaToolResult): Promise<ObservationFrame> {
    const image = result.images[0];
    const dimensions = image !== undefined ? imageDimensions(image) : null;
    const screen = this.screenSize();
    return buildObservationFrame({
      image,
      environment: "macos",
      now: this.now,
      display: {
        width: dimensions?.width ?? screen.width,
        height: dimensions?.height ?? screen.height,
        bounds: { x: 0, y: 0, width: dimensions?.width ?? screen.width, height: dimensions?.height ?? screen.height },
        sourceCoordinateSpace: "global",
      },
    });
  }

  private async selectWindow(app?: string): Promise<CuaWindow> {
    const windows = await this.listWindows();
    const candidates = app
      ? windows.filter((window) => window.appName.toLowerCase().includes(app.toLowerCase()))
      : windows;
    const selected = candidates.find((window) => !window.offScreen) ?? candidates[0] ?? windows[0];
    if (selected === undefined) throw new Error("No on-screen window available for cua-driver");
    this.activeWindow = selected;
    return selected;
  }

  private async listWindows(): Promise<readonly CuaWindow[]> {
    const result = await this.client.callTool("list_windows", { on_screen_only: true });
    const structuredWindows = parseWindowsFromStructured(result.structuredContent?.["windows"]);
    if (structuredWindows.length > 0) return structuredWindows;
    return parseWindowsFromText(typeof result.data === "string" ? result.data : "");
  }

  private toWindowCoordinates(
    window: CuaWindow,
    x: number,
    y: number,
  ): { readonly x: number; readonly y: number } {
    if (window.bounds === null) return { x, y };
    return {
      x: Math.max(0, Math.round(x - window.bounds.x)),
      y: Math.max(0, Math.round(y - window.bounds.y)),
    };
  }

  private screenSize(): { readonly width: number; readonly height: number } {
    const result = this.executeDesktopAction({ action: "screen-size", params: {} });
    const parsed = result?.success === true ? parseJsonOutput(result.output) : null;
    const width = parsed !== null ? getNumber(parsed, ["width"]) : null;
    const height = parsed !== null ? getNumber(parsed, ["height"]) : null;
    return { width: width ?? 0, height: height ?? 0 };
  }
}
