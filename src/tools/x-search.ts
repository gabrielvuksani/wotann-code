import type { ToolDefinition } from "../core/types.js";

export interface XSearchOptions {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly fetchImpl?: typeof fetch;
  readonly userAgent?: string;
}

export interface XSearchRequest {
  readonly query: string;
  readonly allowedXHandles?: readonly string[];
  readonly excludedXHandles?: readonly string[];
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly enableImageUnderstanding?: boolean;
  readonly enableVideoUnderstanding?: boolean;
}

export interface XSearchCitation {
  readonly url: string;
  readonly title?: string;
  readonly startIndex?: number;
  readonly endIndex?: number;
}

export interface XSearchResult {
  readonly success: boolean;
  readonly provider: "xai";
  readonly tool: "x_search";
  readonly credentialSource?: "api-key";
  readonly model?: string;
  readonly query?: string;
  readonly answer?: string;
  readonly citations?: readonly unknown[];
  readonly inlineCitations?: readonly XSearchCitation[];
  readonly error?: string;
  readonly errorType?: string;
}

const DEFAULT_XAI_BASE_URL = "https://api.x.ai/v1";
const DEFAULT_X_SEARCH_MODEL = "grok-4.20-reasoning";
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_RETRIES = 2;
const MAX_HANDLES = 10;

export function isXSearchConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return typeof env.XAI_API_KEY === "string" && env.XAI_API_KEY.trim().length > 0;
}

export function buildXSearchToolDefinition(): ToolDefinition {
  return {
    name: "x_search",
    description:
      "Search X/Twitter posts, profiles, and threads using xAI's native x_search Responses API tool. Use for current discussion, reactions, or claims on X instead of general web pages.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look up on X." },
        allowed_x_handles: {
          type: "array",
          items: { type: "string" },
          description: "Optional X handles to include exclusively, without @. Max 10.",
        },
        excluded_x_handles: {
          type: "array",
          items: { type: "string" },
          description: "Optional X handles to exclude, without @. Max 10.",
        },
        from_date: { type: "string", description: "Optional start date in YYYY-MM-DD format." },
        to_date: { type: "string", description: "Optional end date in YYYY-MM-DD format." },
        enable_image_understanding: {
          type: "boolean",
          description: "Ask xAI to understand images attached to matching X posts.",
          default: false,
        },
        enable_video_understanding: {
          type: "boolean",
          description: "Ask xAI to understand videos attached to matching X posts.",
          default: false,
        },
      },
      required: ["query"],
    },
  };
}

export async function xSearch(
  request: XSearchRequest,
  options: XSearchOptions = {},
): Promise<XSearchResult> {
  const query = request.query.trim();
  if (!query) {
    return errorResult("query is required for x_search", "ValidationError");
  }

  const apiKey = (options.apiKey ?? process.env.XAI_API_KEY ?? "").trim();
  if (!apiKey) {
    return errorResult(
      "No xAI credentials available. Set XAI_API_KEY to use the native x_search tool.",
      "MissingCredentials",
    );
  }

  let allowed: readonly string[];
  let excluded: readonly string[];
  try {
    allowed = normalizeHandles(request.allowedXHandles, "allowed_x_handles");
    excluded = normalizeHandles(request.excludedXHandles, "excluded_x_handles");
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error), "ValidationError");
  }
  if (allowed.length > 0 && excluded.length > 0) {
    return errorResult(
      "allowed_x_handles and excluded_x_handles cannot be used together",
      "ValidationError",
    );
  }

  const baseUrl = (options.baseUrl ?? process.env.XAI_BASE_URL ?? DEFAULT_XAI_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const model = (options.model ?? process.env.WOTANN_X_SEARCH_MODEL ?? DEFAULT_X_SEARCH_MODEL).trim();
  const timeoutMs = options.timeoutMs ?? readPositiveInt(process.env.WOTANN_X_SEARCH_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const retries = options.retries ?? readNonNegativeInt(process.env.WOTANN_X_SEARCH_RETRIES, DEFAULT_RETRIES);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const toolDef: Record<string, unknown> = { type: "x_search" };
  if (allowed.length > 0) toolDef.allowed_x_handles = allowed;
  if (excluded.length > 0) toolDef.excluded_x_handles = excluded;
  if (request.fromDate?.trim()) toolDef.from_date = request.fromDate.trim();
  if (request.toDate?.trim()) toolDef.to_date = request.toDate.trim();
  if (request.enableImageUnderstanding) toolDef.enable_image_understanding = true;
  if (request.enableVideoUnderstanding) toolDef.enable_video_understanding = true;

  const payload = {
    model,
    input: [{ role: "user", content: query }],
    tools: [toolDef],
    store: false,
  };

  try {
    const responsePayload = await postWithRetries(
      `${baseUrl}/responses`,
      payload,
      {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": options.userAgent ?? `wotann-x-search/${process.env.npm_package_version ?? "dev"}`,
      },
      fetchImpl,
      timeoutMs,
      retries,
    );
    return {
      success: true,
      provider: "xai",
      credentialSource: "api-key",
      tool: "x_search",
      model,
      query,
      answer: extractResponseText(responsePayload),
      citations: Array.isArray(responsePayload.citations) ? responsePayload.citations : [],
      inlineCitations: extractInlineCitations(responsePayload),
    };
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error), errorName(error));
  }
}

export function parseXSearchToolInput(input: Record<string, unknown>): XSearchRequest {
  return {
    query: typeof input["query"] === "string" ? input["query"] : "",
    allowedXHandles: readStringArray(input["allowed_x_handles"]),
    excludedXHandles: readStringArray(input["excluded_x_handles"]),
    fromDate: typeof input["from_date"] === "string" ? input["from_date"] : undefined,
    toDate: typeof input["to_date"] === "string" ? input["to_date"] : undefined,
    enableImageUnderstanding: input["enable_image_understanding"] === true,
    enableVideoUnderstanding: input["enable_video_understanding"] === true,
  };
}

function normalizeHandles(handles: readonly string[] | undefined, fieldName: string): readonly string[] {
  const cleaned = (handles ?? [])
    .map((handle) => handle.trim().replace(/^@+/, ""))
    .filter((handle) => handle.length > 0);
  if (cleaned.length > MAX_HANDLES) {
    throw new Error(`${fieldName} supports at most ${MAX_HANDLES} handles`);
  }
  return Object.freeze(cleaned);
}

async function postWithRetries(
  url: string,
  payload: unknown,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  retries: number,
): Promise<Record<string, unknown>> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!response.ok) {
        const message = await readErrorResponse(response);
        const error = new Error(message || `xAI x_search returned HTTP ${response.status}`);
        error.name = `HTTP${response.status}`;
        if (response.status < 500 || attempt >= retries) throw error;
        lastError = error;
      } else {
        const json = (await response.json()) as unknown;
        if (!json || typeof json !== "object" || Array.isArray(json)) {
          throw new Error("xAI x_search returned a non-object JSON response");
        }
        return json as Record<string, unknown>;
      }
    } catch (error) {
      if (attempt >= retries || !isRetryableError(error)) throw error;
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
    await sleep(Math.min(5_000, 1_500 * (attempt + 1)));
  }
  throw lastError instanceof Error ? lastError : new Error("x_search request did not return a response");
}

async function readErrorResponse(response: Response): Promise<string> {
  const text = await response.text();
  if (!text.trim()) return `xAI x_search returned HTTP ${response.status}`;
  try {
    const payload = JSON.parse(text) as unknown;
    if (payload && typeof payload === "object") {
      const record = payload as Record<string, unknown>;
      const code = typeof record.code === "string" ? record.code : "";
      const error = typeof record.error === "string" ? record.error : "";
      const message = error || JSON.stringify(record);
      return code && !message.includes(code) ? `${code}: ${message}` : message;
    }
  } catch {
    return text.slice(0, 500);
  }
  return text.slice(0, 500);
}

function extractResponseText(payload: Record<string, unknown>): string {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const parts: string[] = [];
  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object" || (item as Record<string, unknown>).type !== "message") {
      continue;
    }
    const content = (item as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const entry of content) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if ((record.type === "output_text" || record.type === "text") && typeof record.text === "string") {
        parts.push(record.text.trim());
      }
    }
  }
  return parts.filter(Boolean).join("\n\n");
}

function extractInlineCitations(payload: Record<string, unknown>): readonly XSearchCitation[] {
  const citations: XSearchCitation[] = [];
  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object" || (item as Record<string, unknown>).type !== "message") {
      continue;
    }
    const content = (item as Record<string, unknown>).content;
    if (!Array.isArray(content)) continue;
    for (const entry of content) {
      if (!entry || typeof entry !== "object") continue;
      const annotations = (entry as Record<string, unknown>).annotations;
      if (!Array.isArray(annotations)) continue;
      for (const annotation of annotations) {
        if (
          !annotation ||
          typeof annotation !== "object" ||
          (annotation as Record<string, unknown>).type !== "url_citation"
        ) {
          continue;
        }
        const record = annotation as Record<string, unknown>;
        citations.push({
          url: typeof record.url === "string" ? record.url : "",
          title: typeof record.title === "string" ? record.title : undefined,
          startIndex: typeof record.start_index === "number" ? record.start_index : undefined,
          endIndex: typeof record.end_index === "number" ? record.end_index : undefined,
        });
      }
    }
  }
  return Object.freeze(citations);
}

function readStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((entry): entry is string => typeof entry === "string");
  return strings.length > 0 ? strings : undefined;
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readNonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function isRetryableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return true;
  const match = error.name.match(/^HTTP(\d{3})$/);
  return match ? Number.parseInt(match[1]!, 10) >= 500 : false;
}

function errorResult(error: string, errorType: string): XSearchResult {
  return {
    success: false,
    provider: "xai",
    tool: "x_search",
    error,
    errorType,
  };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "Error";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
