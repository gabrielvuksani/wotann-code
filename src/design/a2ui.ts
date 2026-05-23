/**
 * A2UI Live Canvas — shared Agent-to-User Interface protocol.
 *
 * Agents emit structured surface updates; hosts render the sanitized surface in
 * a sandboxed iframe/webview and route data-model patches without privileged
 * API access. This is intentionally host-neutral: CLI/TUI can inspect the same
 * envelope, desktop can iframe it, and MCP clients can read it as an app
 * resource.
 */

import DOMPurify from "isomorphic-dompurify";

export const A2UI_PROTOCOL_VERSION = "wotann.a2ui.v1";
export const A2UI_LIVE_CANVAS_TYPE = "a2ui-live";

const MAX_HTML_BYTES = 120_000;
const MAX_CSS_BYTES = 80_000;
const MAX_SCRIPT_BYTES = 80_000;
const MAX_DATA_MODEL_BYTES = 120_000;
const SURFACE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

export type A2UIAction = "surfaceUpdate" | "dataModelPatch" | "surfaceRemove";

export interface A2UISurface {
  readonly id: string;
  readonly html: string;
  readonly css: string;
  readonly scripts: string;
  readonly dataModel: Readonly<Record<string, unknown>>;
  readonly updatedAt: number;
  readonly title?: string;
  readonly capabilities?: readonly string[];
}

export type A2UIMessage =
  | {
      readonly protocol: typeof A2UI_PROTOCOL_VERSION;
      readonly action: "surfaceUpdate";
      readonly surface: A2UISurface;
    }
  | {
      readonly protocol: typeof A2UI_PROTOCOL_VERSION;
      readonly action: "dataModelPatch";
      readonly surfaceId: string;
      readonly patch: Readonly<Record<string, unknown>>;
      readonly updatedAt: number;
    }
  | {
      readonly protocol: typeof A2UI_PROTOCOL_VERSION;
      readonly action: "surfaceRemove";
      readonly surfaceId: string;
      readonly updatedAt: number;
    };

export type A2UISurfaceUpdateMessage = Extract<A2UIMessage, { readonly action: "surfaceUpdate" }>;

export interface A2UIIssue {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
}

export type A2UIParseResult =
  | { readonly ok: true; readonly message: A2UIMessage; readonly issues: readonly A2UIIssue[] }
  | { readonly ok: false; readonly issues: readonly A2UIIssue[] };

export type A2UISurfaceUpdateParseResult =
  | {
      readonly ok: true;
      readonly message: A2UISurfaceUpdateMessage;
      readonly issues: readonly A2UIIssue[];
    }
  | { readonly ok: false; readonly issues: readonly A2UIIssue[] };

export interface A2UIParseOptions {
  readonly now?: () => number;
}

export function parseA2UIMessage(input: unknown, options: A2UIParseOptions = {}): A2UIParseResult {
  const now = options.now ?? (() => Date.now());
  const issues: A2UIIssue[] = [];

  if (!isRecord(input)) {
    return fail("INVALID_MESSAGE", "A2UI message must be an object");
  }

  const action = input.action;
  if (action !== "surfaceUpdate" && action !== "dataModelPatch" && action !== "surfaceRemove") {
    return fail("INVALID_ACTION", "A2UI message action must be surfaceUpdate, dataModelPatch, or surfaceRemove");
  }

  if (
    input.protocol !== undefined &&
    input.protocol !== A2UI_PROTOCOL_VERSION
  ) {
    return fail(
      "INVALID_PROTOCOL",
      `A2UI protocol must be ${A2UI_PROTOCOL_VERSION} when provided`,
    );
  }

  if (action === "surfaceUpdate") {
    const parsed = parseSurface(input.surface, now, issues);
    if (!parsed.ok) return { ok: false, issues };
    return {
      ok: true,
      issues,
      message: {
        protocol: A2UI_PROTOCOL_VERSION,
        action,
        surface: parsed.surface,
      },
    };
  }

  const surfaceId = parseSurfaceId(input.surfaceId);
  if (surfaceId === null) {
    return fail("INVALID_SURFACE_ID", "A2UI surfaceId must match /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/");
  }
  const updatedAt = parseTimestamp(input.updatedAt, now);

  if (action === "dataModelPatch") {
    const patch = parseDataModel(input.patch);
    if (patch === null) {
      return fail("INVALID_PATCH", "A2UI dataModelPatch.patch must be a JSON object under 120KB");
    }
    return {
      ok: true,
      issues,
      message: {
        protocol: A2UI_PROTOCOL_VERSION,
        action,
        surfaceId,
        patch,
        updatedAt,
      },
    };
  }

  return {
    ok: true,
    issues,
    message: {
      protocol: A2UI_PROTOCOL_VERSION,
      action,
      surfaceId,
      updatedAt,
    },
  };

  function fail(code: string, message: string): A2UIParseResult {
    return { ok: false, issues: [{ severity: "error", code, message }] };
  }
}

export function parseA2UISurfaceUpdate(
  input: unknown,
  options: A2UIParseOptions = {},
): A2UISurfaceUpdateParseResult {
  const result = parseA2UIMessage(input, options);
  if (!result.ok) return result;
  if (result.message.action !== "surfaceUpdate") {
    return {
      ok: false,
      issues: [
        {
          severity: "error",
          code: "EXPECTED_SURFACE_UPDATE",
          message: "A2UI payload must be a surfaceUpdate message",
        },
      ],
    };
  }
  return result as A2UISurfaceUpdateParseResult;
}

export function buildA2UISandboxHtml(surface: A2UISurface): string {
  const dataModel = safeJsonForScript(surface.dataModel);
  const title = escapeHtml(surface.title ?? surface.id);
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    '  <meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; connect-src \'none\'; frame-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'" />',
    `  <title>${title}</title>`,
    "  <style>",
    "    *, *::before, *::after { box-sizing: border-box; }",
    "    html, body { min-height: 100%; margin: 0; }",
    "    body { font: 14px/1.5 system-ui, -apple-system, BlinkMacSystemFont, sans-serif; color: #f4f4f5; background: #09090b; }",
    surface.css,
    "  </style>",
    "</head>",
    "<body>",
    surface.html,
    "  <script>",
    `    window.__wotannA2UI = { surfaceId: ${JSON.stringify(surface.id)}, dataModel: ${dataModel} };`,
    "    window.wotannCanvas = {",
    "      emit: (type, payload) => window.parent.postMessage({ type: 'wotann:a2ui:event', surfaceId: window.__wotannA2UI.surfaceId, eventType: type, payload }, '*'),",
    "      data: () => window.__wotannA2UI.dataModel,",
    "    };",
    "    window.addEventListener('message', (event) => {",
    "      const msg = event.data;",
    "      if (!msg || msg.type !== 'wotann:a2ui:dataModelPatch' || msg.surfaceId !== window.__wotannA2UI.surfaceId) return;",
    "      window.__wotannA2UI.dataModel = { ...window.__wotannA2UI.dataModel, ...msg.patch };",
    "      window.dispatchEvent(new CustomEvent('wotann:a2ui:data', { detail: window.__wotannA2UI.dataModel }));",
    "    });",
    surface.scripts,
    "  </script>",
    "</body>",
    "</html>",
  ].join("\n");
}

export function canvasBlockFromA2UIMessage(message: A2UIMessage): {
  readonly type: typeof A2UI_LIVE_CANVAS_TYPE;
  readonly data: A2UIMessage;
} {
  return { type: A2UI_LIVE_CANVAS_TYPE, data: message };
}

function parseSurface(
  input: unknown,
  now: () => number,
  issues: A2UIIssue[],
): { readonly ok: true; readonly surface: A2UISurface } | { readonly ok: false } {
  if (!isRecord(input)) {
    issues.push({ severity: "error", code: "INVALID_SURFACE", message: "A2UI surface must be an object" });
    return { ok: false };
  }

  const id = parseSurfaceId(input.id);
  if (id === null) {
    issues.push({
      severity: "error",
      code: "INVALID_SURFACE_ID",
      message: "A2UI surface.id must match /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/",
    });
    return { ok: false };
  }

  if (typeof input.html !== "string") {
    issues.push({ severity: "error", code: "INVALID_HTML", message: "A2UI surface.html must be a string" });
    return { ok: false };
  }
  if (byteLength(input.html) > MAX_HTML_BYTES) {
    issues.push({ severity: "error", code: "HTML_TOO_LARGE", message: "A2UI surface.html exceeds 120KB" });
    return { ok: false };
  }

  const rawCss = typeof input.css === "string" ? input.css : "";
  if (byteLength(rawCss) > MAX_CSS_BYTES) {
    issues.push({ severity: "error", code: "CSS_TOO_LARGE", message: "A2UI surface.css exceeds 80KB" });
    return { ok: false };
  }

  const rawScripts = typeof input.scripts === "string" ? input.scripts : "";
  if (byteLength(rawScripts) > MAX_SCRIPT_BYTES) {
    issues.push({ severity: "error", code: "SCRIPT_TOO_LARGE", message: "A2UI surface.scripts exceeds 80KB" });
    return { ok: false };
  }

  const scriptIssue = validateScript(rawScripts);
  if (scriptIssue !== null) {
    issues.push(scriptIssue);
    return { ok: false };
  }

  const dataModel = input.dataModel === undefined ? {} : parseDataModel(input.dataModel);
  if (dataModel === null) {
    issues.push({
      severity: "error",
      code: "INVALID_DATA_MODEL",
      message: "A2UI surface.dataModel must be a JSON object under 120KB",
    });
    return { ok: false };
  }

  const html = sanitizeHtml(input.html);
  if (html !== input.html) {
    issues.push({
      severity: "warning",
      code: "HTML_SANITIZED",
      message: "A2UI surface.html contained unsafe markup or attributes and was sanitized",
    });
  }

  const css = sanitizeCss(rawCss);
  if (css !== rawCss) {
    issues.push({
      severity: "warning",
      code: "CSS_SANITIZED",
      message: "A2UI surface.css contained forbidden network or import directives and was sanitized",
    });
  }

  const title = typeof input.title === "string" && input.title.trim() !== ""
    ? input.title.slice(0, 120)
    : undefined;
  const capabilities = Array.isArray(input.capabilities)
    ? input.capabilities.filter((v): v is string => typeof v === "string").slice(0, 20)
    : undefined;

  return {
    ok: true,
    surface: {
      id,
      html,
      css,
      scripts: rawScripts,
      dataModel,
      updatedAt: parseTimestamp(input.updatedAt, now),
      ...(title !== undefined ? { title } : {}),
      ...(capabilities !== undefined ? { capabilities } : {}),
    },
  };
}

function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["aria-label", "aria-live", "role", "data-*"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "link", "meta", "base"],
    FORBID_ATTR: ["srcdoc"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
  });
}

function sanitizeCss(css: string): string {
  return css
    .replace(/@import\b[^;]*(?:;|$)/gi, "")
    .replace(/url\s*\(\s*(['"]?)(?!data:image\/)[^)]+\1\s*\)/gi, "none")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/behavior\s*:\s*[^;]+;?/gi, "");
}

function validateScript(script: string): A2UIIssue | null {
  if (script.trim() === "") return null;
  const denied: readonly [RegExp, string][] = [
    [/\bfetch\s*\(/, "fetch is not allowed inside A2UI surface scripts"],
    [/\bXMLHttpRequest\b/, "XMLHttpRequest is not allowed inside A2UI surface scripts"],
    [/\bWebSocket\b/, "WebSocket is not allowed inside A2UI surface scripts"],
    [/\bEventSource\b/, "EventSource is not allowed inside A2UI surface scripts"],
    [/\bnavigator\.sendBeacon\b/, "sendBeacon is not allowed inside A2UI surface scripts"],
    [/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/, "browser storage is not allowed inside A2UI surface scripts"],
    [/\bdocument\.cookie\b/, "document.cookie is not allowed inside A2UI surface scripts"],
    [/\bwindow\.open\s*\(/, "window.open is not allowed inside A2UI surface scripts"],
    [/\bimport\s*\(/, "dynamic import is not allowed inside A2UI surface scripts"],
    [/\b(?:top|parent)\s*\./, "surface scripts may not reach parent/top directly; use window.wotannCanvas.emit"],
  ];
  for (const [pattern, message] of denied) {
    if (pattern.test(script)) {
      return { severity: "error", code: "UNSAFE_SCRIPT", message };
    }
  }
  return null;
}

function parseSurfaceId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return SURFACE_ID_RE.test(trimmed) ? trimmed : null;
}

function parseTimestamp(value: unknown, now: () => number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : now();
}

function parseDataModel(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!isRecord(value)) return null;
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined || byteLength(encoded) > MAX_DATA_MODEL_BYTES) return null;
    return JSON.parse(encoded) as Readonly<Record<string, unknown>>;
  } catch {
    return null;
  }
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
