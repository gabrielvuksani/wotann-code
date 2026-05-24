/**
 * A2UI Live Canvas — shared Agent-to-User Interface protocol.
 *
 * Agents emit structured surface updates; hosts render the sanitized surface in
 * a sandboxed iframe/webview and route data-model patches without privileged
 * API access. This is intentionally host-neutral: CLI/TUI can inspect the same
 * envelope, desktop can iframe it, and MCP clients can read it as an app
 * resource.
 */

import sanitizeHtmlLib from "sanitize-html";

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
    return fail(
      "INVALID_ACTION",
      "A2UI message action must be surfaceUpdate, dataModelPatch, or surfaceRemove",
    );
  }

  if (input.protocol !== undefined && input.protocol !== A2UI_PROTOCOL_VERSION) {
    return fail("INVALID_PROTOCOL", `A2UI protocol must be ${A2UI_PROTOCOL_VERSION} when provided`);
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
    return fail(
      "INVALID_SURFACE_ID",
      "A2UI surfaceId must match /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/",
    );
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
    "  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\" />",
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
    issues.push({
      severity: "error",
      code: "INVALID_SURFACE",
      message: "A2UI surface must be an object",
    });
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
    issues.push({
      severity: "error",
      code: "INVALID_HTML",
      message: "A2UI surface.html must be a string",
    });
    return { ok: false };
  }
  if (byteLength(input.html) > MAX_HTML_BYTES) {
    issues.push({
      severity: "error",
      code: "HTML_TOO_LARGE",
      message: "A2UI surface.html exceeds 120KB",
    });
    return { ok: false };
  }

  const rawCss = typeof input.css === "string" ? input.css : "";
  if (byteLength(rawCss) > MAX_CSS_BYTES) {
    issues.push({
      severity: "error",
      code: "CSS_TOO_LARGE",
      message: "A2UI surface.css exceeds 80KB",
    });
    return { ok: false };
  }

  const rawScripts = typeof input.scripts === "string" ? input.scripts : "";
  if (byteLength(rawScripts) > MAX_SCRIPT_BYTES) {
    issues.push({
      severity: "error",
      code: "SCRIPT_TOO_LARGE",
      message: "A2UI surface.scripts exceeds 80KB",
    });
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
      message:
        "A2UI surface.css contained forbidden network or import directives and was sanitized",
    });
  }

  const title =
    typeof input.title === "string" && input.title.trim() !== ""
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

/**
 * Sanitize HTML for an A2UI surface. Uses `sanitize-html` (pure JS, no jsdom)
 * so the SEA binary can bundle without pulling jsdom's CSS loader.
 *
 * Equivalent posture to the previous DOMPurify config:
 *   - Strips <script>, <iframe>, <object>, <embed>, <link>, <meta>, <base>,
 *     <style> (all excluded from allowedTags).
 *   - Strips event-handler attributes (onclick, onload, ...) and `srcdoc`
 *     (none of them appear in allowedAttributes).
 *   - Drops `javascript:` and other unsafe URI schemes
 *     (allowedSchemes default = http/https/ftp/mailto/tel).
 *   - Allows aria-*, role, data-*, plus the typical UI-element attributes
 *     callers send through the surface envelope.
 */
function sanitizeHtml(html: string): string {
  return sanitizeHtmlLib(html, A2UI_SANITIZE_OPTIONS);
}

const A2UI_COMMON_ATTRS: readonly string[] = [
  "class",
  "id",
  "title",
  "lang",
  "dir",
  "role",
  "tabindex",
  "aria-label",
  "aria-labelledby",
  "aria-describedby",
  "aria-hidden",
  "aria-live",
  "aria-atomic",
  "aria-relevant",
  "aria-expanded",
  "aria-controls",
  "aria-current",
  "aria-disabled",
  "aria-selected",
  "aria-pressed",
  "data-*",
];

const A2UI_SANITIZE_OPTIONS: sanitizeHtmlLib.IOptions = {
  // Default safe HTML5 content tags, plus the UI primitives an A2UI surface
  // commonly needs. NOTE: <script>, <style>, <iframe>, <object>, <embed>,
  // <link>, <meta>, <base> are intentionally absent — they remain stripped.
  allowedTags: [
    "address",
    "article",
    "aside",
    "footer",
    "header",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hgroup",
    "main",
    "nav",
    "section",
    "blockquote",
    "dd",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "hr",
    "li",
    "menu",
    "ol",
    "p",
    "pre",
    "ul",
    "a",
    "abbr",
    "b",
    "bdi",
    "bdo",
    "br",
    "cite",
    "code",
    "data",
    "dfn",
    "em",
    "i",
    "kbd",
    "mark",
    "q",
    "rb",
    "rp",
    "rt",
    "rtc",
    "ruby",
    "s",
    "samp",
    "small",
    "span",
    "strong",
    "sub",
    "sup",
    "time",
    "u",
    "var",
    "wbr",
    "caption",
    "col",
    "colgroup",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "button",
    "fieldset",
    "form",
    "input",
    "label",
    "legend",
    "meter",
    "optgroup",
    "option",
    "output",
    "progress",
    "select",
    "textarea",
    "img",
    "picture",
    "source",
    "svg",
    "g",
    "path",
    "circle",
    "rect",
    "line",
    "polyline",
    "polygon",
    "ellipse",
    "text",
    "tspan",
    "defs",
    "use",
    "symbol",
    "title",
    "details",
    "summary",
  ],
  allowedAttributes: {
    "*": [...A2UI_COMMON_ATTRS],
    a: [...A2UI_COMMON_ATTRS, "href", "name", "target", "rel", "download"],
    img: [...A2UI_COMMON_ATTRS, "src", "alt", "width", "height", "loading", "decoding"],
    source: [...A2UI_COMMON_ATTRS, "src", "srcset", "type", "media", "sizes"],
    input: [
      ...A2UI_COMMON_ATTRS,
      "type",
      "name",
      "value",
      "placeholder",
      "checked",
      "disabled",
      "readonly",
      "required",
      "min",
      "max",
      "step",
      "pattern",
      "minlength",
      "maxlength",
      "autocomplete",
      "form",
    ],
    button: [...A2UI_COMMON_ATTRS, "type", "name", "value", "disabled", "form"],
    select: [
      ...A2UI_COMMON_ATTRS,
      "name",
      "value",
      "disabled",
      "multiple",
      "required",
      "size",
      "form",
    ],
    option: [...A2UI_COMMON_ATTRS, "value", "selected", "disabled", "label"],
    optgroup: [...A2UI_COMMON_ATTRS, "label", "disabled"],
    textarea: [
      ...A2UI_COMMON_ATTRS,
      "name",
      "rows",
      "cols",
      "placeholder",
      "disabled",
      "readonly",
      "required",
      "minlength",
      "maxlength",
      "wrap",
      "form",
    ],
    label: [...A2UI_COMMON_ATTRS, "for", "form"],
    form: [...A2UI_COMMON_ATTRS, "name", "method", "autocomplete", "novalidate"],
    fieldset: [...A2UI_COMMON_ATTRS, "name", "disabled", "form"],
    meter: [...A2UI_COMMON_ATTRS, "value", "min", "max", "low", "high", "optimum", "form"],
    progress: [...A2UI_COMMON_ATTRS, "value", "max"],
    output: [...A2UI_COMMON_ATTRS, "for", "form", "name"],
    table: [...A2UI_COMMON_ATTRS, "summary"],
    td: [...A2UI_COMMON_ATTRS, "colspan", "rowspan", "headers"],
    th: [...A2UI_COMMON_ATTRS, "colspan", "rowspan", "headers", "scope"],
    col: [...A2UI_COMMON_ATTRS, "span"],
    colgroup: [...A2UI_COMMON_ATTRS, "span"],
    details: [...A2UI_COMMON_ATTRS, "open"],
    svg: [...A2UI_COMMON_ATTRS, "viewBox", "xmlns", "width", "height", "fill", "stroke"],
    path: [
      ...A2UI_COMMON_ATTRS,
      "d",
      "fill",
      "stroke",
      "stroke-width",
      "stroke-linecap",
      "stroke-linejoin",
      "fill-rule",
      "clip-rule",
      "transform",
    ],
    g: [...A2UI_COMMON_ATTRS, "fill", "stroke", "transform"],
    circle: [...A2UI_COMMON_ATTRS, "cx", "cy", "r", "fill", "stroke", "stroke-width"],
    rect: [
      ...A2UI_COMMON_ATTRS,
      "x",
      "y",
      "width",
      "height",
      "rx",
      "ry",
      "fill",
      "stroke",
      "stroke-width",
    ],
    line: [...A2UI_COMMON_ATTRS, "x1", "y1", "x2", "y2", "stroke", "stroke-width"],
    polyline: [...A2UI_COMMON_ATTRS, "points", "fill", "stroke", "stroke-width"],
    polygon: [...A2UI_COMMON_ATTRS, "points", "fill", "stroke", "stroke-width"],
    ellipse: [...A2UI_COMMON_ATTRS, "cx", "cy", "rx", "ry", "fill", "stroke", "stroke-width"],
    text: [...A2UI_COMMON_ATTRS, "x", "y", "dx", "dy", "fill", "text-anchor"],
    tspan: [...A2UI_COMMON_ATTRS, "x", "y", "dx", "dy", "fill", "text-anchor"],
    use: [...A2UI_COMMON_ATTRS, "href", "x", "y", "width", "height"],
    symbol: [...A2UI_COMMON_ATTRS, "viewBox", "preserveAspectRatio"],
  },
  // Default sanitize-html allowedSchemes excludes "javascript:", which means
  // <a href="javascript:..."> gets its href dropped automatically.
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesAppliedToAttributes: ["href", "src", "cite"],
  allowProtocolRelative: true,
  // Drop disallowed tags entirely (no escaped passthrough).
  disallowedTagsMode: "discard",
};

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
    [
      /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/,
      "browser storage is not allowed inside A2UI surface scripts",
    ],
    [/\bdocument\.cookie\b/, "document.cookie is not allowed inside A2UI surface scripts"],
    [/\bwindow\.open\s*\(/, "window.open is not allowed inside A2UI surface scripts"],
    [/\bimport\s*\(/, "dynamic import is not allowed inside A2UI surface scripts"],
    [
      /\b(?:top|parent)\s*\./,
      "surface scripts may not reach parent/top directly; use window.wotannCanvas.emit",
    ],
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
