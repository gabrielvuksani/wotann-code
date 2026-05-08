import type { DesktopAction, RouteResult, ScreenshotResult } from "./platform-bindings.js";

export type ComputerEnvironment =
  | "macos"
  | "linux"
  | "windows"
  | "browser"
  | "ios-simulator"
  | "sandbox"
  | "unknown";

export interface ComputerPoint {
  readonly x: number;
  readonly y: number;
}

export interface ComputerBounds extends ComputerPoint {
  readonly width: number;
  readonly height: number;
}

export interface DisplayMetadata {
  readonly width: number;
  readonly height: number;
  readonly scaleFactor: number;
  readonly displayId: string;
  readonly bounds: ComputerBounds;
  readonly sourceCoordinateSpace: "global" | "display" | "image" | "browser-viewport";
}

export interface ObservationFrame {
  readonly sequence: number;
  readonly environment: ComputerEnvironment;
  readonly display: DisplayMetadata;
  readonly screenshot?: {
    readonly path?: string;
    readonly image?: string;
    readonly format: "png" | "jpg";
    readonly width: number;
    readonly height: number;
  };
  readonly timestamp: number;
}

export type ComputerAction =
  | { readonly type: "screenshot"; readonly path?: string }
  | {
      readonly type: "click";
      readonly x: number;
      readonly y: number;
      readonly button?: "left" | "right" | "middle";
      readonly clicks?: number;
    }
  | {
      readonly type: "double_click";
      readonly x: number;
      readonly y: number;
      readonly button?: "left" | "right" | "middle";
    }
  | { readonly type: "move"; readonly x: number; readonly y: number }
  | {
      readonly type: "mouse_down";
      readonly x?: number;
      readonly y?: number;
      readonly button?: "left" | "right";
    }
  | {
      readonly type: "mouse_up";
      readonly x?: number;
      readonly y?: number;
      readonly button?: "left" | "right";
    }
  | { readonly type: "drag"; readonly start: ComputerPoint; readonly end: ComputerPoint }
  | { readonly type: "drag_path"; readonly path: readonly ComputerPoint[] }
  | {
      readonly type: "scroll_at";
      readonly x?: number;
      readonly y?: number;
      readonly direction: "up" | "down" | "left" | "right";
      readonly amount: number;
    }
  | { readonly type: "type"; readonly text: string; readonly delay?: number }
  | { readonly type: "keypress"; readonly keys: readonly string[] }
  | { readonly type: "wait"; readonly ms: number }
  | { readonly type: "clipboard"; readonly operation: "get" | "set"; readonly text?: string }
  | { readonly type: "open_url"; readonly url: string }
  | { readonly type: "open_path"; readonly path: string }
  | { readonly type: "open_app"; readonly app: string }
  | { readonly type: "get_active_window" }
  | { readonly type: "screen_size" };

export interface NormalizedComputerAction {
  readonly ok: true;
  readonly action: ComputerAction;
  readonly route: DesktopAction | null;
}

export interface InvalidComputerAction {
  readonly ok: false;
  readonly error: string;
}

export type ComputerActionNormalization = NormalizedComputerAction | InvalidComputerAction;

export interface ComputerActionResult {
  readonly ok: boolean;
  readonly action: ComputerAction;
  readonly route: DesktopAction | null;
  readonly output?: string;
  readonly error?: string;
  readonly durationMs: number;
  readonly changed: boolean;
  readonly safetyChecks?: readonly string[];
  readonly observationAfter?: ObservationFrame;
}

export interface ComputerDriver {
  readonly id: string;
  readonly environment: ComputerEnvironment;
  observe(options?: { readonly sequence?: number }): Promise<ObservationFrame>;
  execute(action: ComputerAction): Promise<ComputerActionResult>;
}

export function defaultDisplayMetadata(
  input: Partial<DisplayMetadata> & { readonly width?: number; readonly height?: number } = {},
): DisplayMetadata {
  const width = finiteNonNegative(input.width) ?? 0;
  const height = finiteNonNegative(input.height) ?? 0;
  return {
    width,
    height,
    scaleFactor: finitePositive(input.scaleFactor) ?? 1,
    displayId: input.displayId ?? "primary",
    bounds: input.bounds ?? { x: 0, y: 0, width, height },
    sourceCoordinateSpace: input.sourceCoordinateSpace ?? "global",
  };
}

export function buildObservationFrame(input: {
  readonly screenshot?: ScreenshotResult;
  readonly image?: string;
  readonly environment?: ComputerEnvironment;
  readonly display?: Partial<DisplayMetadata> & { readonly width?: number; readonly height?: number };
  readonly sequence?: number;
  readonly now?: () => number;
}): ObservationFrame {
  const screenshotWidth = finiteNonNegative(input.screenshot?.width) ?? input.display?.width ?? 0;
  const screenshotHeight = finiteNonNegative(input.screenshot?.height) ?? input.display?.height ?? 0;
  const display = defaultDisplayMetadata({
    ...input.display,
    width: input.display?.width ?? screenshotWidth,
    height: input.display?.height ?? screenshotHeight,
  });
  const screenshot =
    input.screenshot || input.image
      ? {
          ...(input.screenshot?.path ? { path: input.screenshot.path } : {}),
          ...(input.image ? { image: input.image } : {}),
          format: input.screenshot?.format ?? "png",
          width: screenshotWidth,
          height: screenshotHeight,
        }
      : undefined;
  return {
    sequence: input.sequence ?? 0,
    environment: input.environment ?? "unknown",
    display,
    ...(screenshot ? { screenshot } : {}),
    timestamp: input.now ? input.now() : Date.now(),
  };
}

export function normalizeComputerAction(input: {
  readonly action: unknown;
  readonly params?: unknown;
}): ComputerActionNormalization {
  if (typeof input.action !== "string" || input.action.trim() === "") {
    return { ok: false, error: "action must be a non-empty string" };
  }
  const params = toParamRecord(input.params);
  const name = normalizeActionName(input.action);
  const action = actionFromParams(name, params);
  if (!action.ok) return action;
  const problems = validateComputerAction(action.action);
  if (problems.length > 0) return { ok: false, error: problems.join("; ") };
  return { ok: true, action: action.action, route: desktopActionFromComputerAction(action.action) };
}

export function desktopActionFromComputerAction(action: ComputerAction): DesktopAction | null {
  switch (action.type) {
    case "screenshot":
      return { action: "screenshot", params: action.path ? { path: action.path } : {} };
    case "click":
      return {
        action: "click",
        params: stringifyParams({
          x: action.x,
          y: action.y,
          button: action.button,
          clicks: action.clicks,
        }),
      };
    case "double_click":
      return {
        action: "click",
        params: stringifyParams({ x: action.x, y: action.y, button: action.button, clicks: 2 }),
      };
    case "move":
      return { action: "move", params: stringifyParams({ x: action.x, y: action.y }) };
    case "mouse_down":
      return {
        action: "mouse-down",
        params: stringifyParams({ x: action.x, y: action.y, button: action.button }),
      };
    case "mouse_up":
      return {
        action: "mouse-up",
        params: stringifyParams({ x: action.x, y: action.y, button: action.button }),
      };
    case "drag":
      return {
        action: "drag",
        params: stringifyParams({
          x: action.start.x,
          y: action.start.y,
          endX: action.end.x,
          endY: action.end.y,
        }),
      };
    case "drag_path": {
      const start = action.path[0];
      const end = action.path[action.path.length - 1];
      if (!start || !end) return null;
      return {
        action: "drag",
        params: stringifyParams({ x: start.x, y: start.y, endX: end.x, endY: end.y }),
      };
    }
    case "scroll_at":
      return {
        action: "scroll",
        params: stringifyParams({
          x: action.x,
          y: action.y,
          direction: action.direction,
          amount: action.amount,
        }),
      };
    case "type":
      return { action: "type", params: stringifyParams({ text: action.text, delay: action.delay }) };
    case "keypress":
      return { action: "key", params: { key: action.keys.join("+") } };
    case "clipboard":
      return action.operation === "get"
        ? { action: "get-clipboard", params: {} }
        : { action: "set-clipboard", params: stringifyParams({ text: action.text ?? "" }) };
    case "open_url":
      return { action: "open-url", params: { url: action.url } };
    case "open_path":
      return { action: "open-path", params: { path: action.path } };
    case "open_app":
      return { action: "open-app", params: { app: action.app } };
    case "get_active_window":
      return { action: "get-active-window", params: {} };
    case "screen_size":
      return { action: "screen-size", params: {} };
    case "wait":
      return null;
  }
}

export async function executeComputerAction(input: {
  readonly action: ComputerAction;
  readonly executeDesktopAction: (action: DesktopAction) => RouteResult | null;
  readonly observe?: () => Promise<ObservationFrame>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}): Promise<ComputerActionResult> {
  const started = input.now ? input.now() : Date.now();
  const route = desktopActionFromComputerAction(input.action);
  if (input.action.type === "wait") {
    await (input.sleep ?? defaultSleep)(input.action.ms);
    return {
      ok: true,
      action: input.action,
      route: null,
      output: `Waited ${input.action.ms}ms`,
      durationMs: elapsed(started, input.now),
      changed: false,
      ...(input.observe ? { observationAfter: await input.observe() } : {}),
    };
  }
  if (!route) {
    return {
      ok: false,
      action: input.action,
      route,
      error: `unsupported computer action: ${input.action.type}`,
      durationMs: elapsed(started, input.now),
      changed: false,
    };
  }
  const result = input.executeDesktopAction(route);
  if (!result) {
    return {
      ok: false,
      action: input.action,
      route,
      error: "desktop route returned no result",
      durationMs: elapsed(started, input.now),
      changed: false,
    };
  }
  const ok = result?.success === true;
  return {
    ok,
    action: input.action,
    route,
    ...(result?.output ? (ok ? { output: result.output } : { error: result.output }) : {}),
    durationMs: elapsed(started, input.now),
    changed: ok && input.action.type !== "screenshot" && input.action.type !== "screen_size",
    ...(input.observe && ok ? { observationAfter: await input.observe() } : {}),
  };
}

export function validateComputerAction(
  action: ComputerAction,
  display?: DisplayMetadata,
): readonly string[] {
  const problems: string[] = [];
  const checkPoint = (point: ComputerPoint, label: string): void => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      problems.push(`${label} coordinates must be finite`);
      return;
    }
    if (point.x < 0 || point.y < 0) problems.push(`${label} coordinates must be non-negative`);
    if (display && display.width > 0 && point.x > display.width) {
      problems.push(`${label}.x exceeds display width`);
    }
    if (display && display.height > 0 && point.y > display.height) {
      problems.push(`${label}.y exceeds display height`);
    }
  };

  switch (action.type) {
    case "click":
    case "double_click":
    case "move":
      checkPoint(action, action.type);
      if ("clicks" in action && action.clicks !== undefined && action.clicks < 1) {
        problems.push("clicks must be >= 1");
      }
      break;
    case "mouse_down":
    case "mouse_up":
      if (action.x !== undefined || action.y !== undefined) {
        if (action.x === undefined || action.y === undefined) {
          problems.push(`${action.type} requires both x and y when either is provided`);
        } else {
          checkPoint({ x: action.x, y: action.y }, action.type);
        }
      }
      break;
    case "drag":
      checkPoint(action.start, "drag.start");
      checkPoint(action.end, "drag.end");
      break;
    case "drag_path":
      if (action.path.length < 2) problems.push("drag_path requires at least two points");
      action.path.forEach((point, index) => checkPoint(point, `drag_path[${index}]`));
      break;
    case "scroll_at":
      if (action.x !== undefined || action.y !== undefined) {
        if (action.x === undefined || action.y === undefined) {
          problems.push("scroll_at requires both x and y when either is provided");
        } else {
          checkPoint({ x: action.x, y: action.y }, "scroll_at");
        }
      }
      if (!Number.isFinite(action.amount) || action.amount < 1) {
        problems.push("scroll_at amount must be >= 1");
      }
      break;
    case "type":
      if (action.text.length === 0) problems.push("type text must be non-empty");
      break;
    case "keypress":
      if (action.keys.length === 0) problems.push("keypress keys must be non-empty");
      break;
    case "wait":
      if (!Number.isFinite(action.ms) || action.ms < 0) problems.push("wait ms must be non-negative");
      break;
    case "clipboard":
      if (action.operation === "set" && action.text === undefined) {
        problems.push("clipboard set requires text");
      }
      break;
    case "open_url":
      if (!/^https?:\/\//i.test(action.url)) problems.push("open_url requires http(s) URL");
      break;
    case "open_path":
      if (action.path.trim().length === 0) problems.push("open_path path must be non-empty");
      break;
    case "open_app":
      if (action.app.trim().length === 0) problems.push("open_app app must be non-empty");
      break;
    case "screenshot":
    case "get_active_window":
    case "screen_size":
      break;
  }
  return problems;
}

function actionFromParams(
  name: string,
  params: Readonly<Record<string, unknown>>,
): { readonly ok: true; readonly action: ComputerAction } | InvalidComputerAction {
  switch (name) {
    case "screenshot":
      return { ok: true, action: { type: "screenshot", ...stringProp(params, "path") } };
    case "click":
      return {
        ok: true,
        action: {
          type: "click",
          x: numberProp(params, "x"),
          y: numberProp(params, "y"),
          ...buttonProp(params),
          ...numberPropOptional(params, "clicks"),
        },
      };
    case "double_click":
      return {
        ok: true,
        action: {
          type: "double_click",
          x: numberProp(params, "x"),
          y: numberProp(params, "y"),
          ...buttonProp(params),
        },
      };
    case "move":
      return { ok: true, action: { type: "move", x: numberProp(params, "x"), y: numberProp(params, "y") } };
    case "mouse_down":
      return {
        ok: true,
        action: {
          type: "mouse_down",
          ...numberPropOptional(params, "x"),
          ...numberPropOptional(params, "y"),
          ...leftRightButtonProp(params),
        },
      };
    case "mouse_up":
      return {
        ok: true,
        action: {
          type: "mouse_up",
          ...numberPropOptional(params, "x"),
          ...numberPropOptional(params, "y"),
          ...leftRightButtonProp(params),
        },
      };
    case "drag":
      return {
        ok: true,
        action: {
          type: "drag",
          start: { x: numberProp(params, "x"), y: numberProp(params, "y") },
          end: { x: numberProp(params, "endX", "end_x"), y: numberProp(params, "endY", "end_y") },
        },
      };
    case "scroll_at":
      return {
        ok: true,
        action: {
          type: "scroll_at",
          ...numberPropOptional(params, "x"),
          ...numberPropOptional(params, "y"),
          direction: directionProp(params),
          amount: numberProp(params, "amount", "delta", "deltaY") || 1,
        },
      };
    case "type":
      return { ok: true, action: { type: "type", text: stringValue(params, "text") ?? "" } };
    case "keypress":
      return { ok: true, action: { type: "keypress", keys: keyList(params) } };
    case "wait":
      return { ok: true, action: { type: "wait", ms: numberProp(params, "ms", "durationMs") } };
    case "clipboard_get":
      return { ok: true, action: { type: "clipboard", operation: "get" } };
    case "clipboard_set":
      return {
        ok: true,
        action: { type: "clipboard", operation: "set", text: stringValue(params, "text") ?? "" },
      };
    case "open_url":
      return { ok: true, action: { type: "open_url", url: stringValue(params, "url") ?? "" } };
    case "open_path":
      return { ok: true, action: { type: "open_path", path: stringValue(params, "path") ?? "" } };
    case "open_app":
      return { ok: true, action: { type: "open_app", app: stringValue(params, "app") ?? "" } };
    case "get_active_window":
      return { ok: true, action: { type: "get_active_window" } };
    case "screen_size":
      return { ok: true, action: { type: "screen_size" } };
    default:
      return { ok: false, error: `unknown computer action: ${name}` };
  }
}

function normalizeActionName(action: string): string {
  const key = action.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const aliases: Readonly<Record<string, string>> = {
    doubleclick: "double_click",
    double_click: "double_click",
    dc: "double_click",
    move_mouse: "move",
    mouse_move: "move",
    mousedown: "mouse_down",
    mouseup: "mouse_up",
    scroll: "scroll_at",
    key: "keypress",
    press_key: "keypress",
    get_clipboard: "clipboard_get",
    clipboard_get: "clipboard_get",
    set_clipboard: "clipboard_set",
    clipboard_set: "clipboard_set",
    open_url: "open_url",
    open_path: "open_path",
    open_app: "open_app",
    get_active_window: "get_active_window",
    active_window: "get_active_window",
    screen_size: "screen_size",
    dimensions: "screen_size",
  };
  return aliases[key] ?? key;
}

function toParamRecord(params: unknown): Readonly<Record<string, unknown>> {
  return params && typeof params === "object" && !Array.isArray(params)
    ? (params as Readonly<Record<string, unknown>>)
    : {};
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function numberProp(params: Readonly<Record<string, unknown>>, ...keys: readonly string[]): number {
  for (const key of keys) {
    const value = params[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

function numberPropOptional(
  params: Readonly<Record<string, unknown>>,
  ...keys: readonly string[]
): Record<string, number> {
  const key = keys[0];
  if (!key) return {};
  const value = numberProp(params, ...keys);
  return Number.isFinite(value) ? { [key]: value } : {};
}

function stringValue(params: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = params[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function stringProp(
  params: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, string> {
  const value = stringValue(params, key);
  return value ? { [key]: value } : {};
}

function buttonProp(params: Readonly<Record<string, unknown>>): {
  readonly button?: "left" | "right" | "middle";
} {
  const button = stringValue(params, "button");
  return button === "left" || button === "right" || button === "middle" ? { button } : {};
}

function leftRightButtonProp(params: Readonly<Record<string, unknown>>): {
  readonly button?: "left" | "right";
} {
  const button = stringValue(params, "button");
  return button === "left" || button === "right" ? { button } : {};
}

function directionProp(params: Readonly<Record<string, unknown>>): "up" | "down" | "left" | "right" {
  const direction = stringValue(params, "direction");
  return direction === "up" || direction === "left" || direction === "right" ? direction : "down";
}

function keyList(params: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = params["keys"];
  if (Array.isArray(keys)) {
    return keys.filter((key): key is string => typeof key === "string" && key.trim().length > 0);
  }
  const key = stringValue(params, "key") ?? stringValue(params, "combo");
  return key ? key.split("+").map((part) => part.trim()).filter(Boolean) : [];
}

function stringifyParams(params: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    out[key] = String(value);
  }
  return out;
}

function elapsed(started: number, now?: () => number): number {
  return Math.max(0, (now ? now() : Date.now()) - started);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
