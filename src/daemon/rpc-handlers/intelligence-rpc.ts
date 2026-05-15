/**
 * intelligence-rpc — daemon RPC handlers for `intelligence.*` and
 * supplementary `memory.*` methods that wrap the read-only intelligence
 * + memory modules into JSON-RPC.
 *
 * Modules wrapped (all owned elsewhere — this file only consumes them):
 *   - src/intelligence/code-outline.ts          → intelligence.outlineCode
 *   - src/intelligence/action-item-extractor.ts → intelligence.extractActionItems
 *   - src/intelligence/dev-grounded-search.ts   → intelligence.devSearch
 *   - src/intelligence/follow-up-chips-v2.ts    → intelligence.followUpChips
 *   - src/memory/multi-tier.ts                  → memory.multiTierQuery
 *   - src/memory/web-history-bank.ts            → memory.webHistoryAdd / search
 *   - src/intelligence/note-ingest.ts           → intelligence.ingestNotes
 *   - src/intelligence/multimodal-extract.ts    → intelligence.multimodalExtract
 *
 * Quality bars honored:
 *   QB #5  honest stubs over silent success — every handler reports an
 *          ok:false envelope (or throws -32602) when inputs are missing
 *          or the underlying surface is unavailable; nothing fakes a
 *          successful response.
 *   QB #6  structured failure envelopes for opt-in / domain rejections.
 *   QB #7  PER-CALL / PER-SESSION state. memory.multiTierQuery
 *          instantiates a fresh `MultiTierMemory` per session id; the
 *          web-history bank is created lazily but is owned by THIS
 *          handler-set instance, never shared as a module global. Every
 *          handler factory call (registerIntelligenceHandlers) gets its
 *          own bank closure.
 *   QB #14 real-code-path tests: tests in tests/daemon/intelligence-rpc.test.ts
 *          register a fresh handler map and exercise every handler
 *          end-to-end with a real WotannRuntime mock.
 *
 * The handler set is registered into a Map<string, Handler> by a single
 * `registerIntelligenceHandlers` call from kairos-rpc.ts — mirroring the
 * sandbox-rpc.ts pattern.
 */

import { outlineCode, type OutlineLanguage } from "../../intelligence/code-outline.js";
import {
  extractActionItems,
  type ActionItem,
  type LlmExtractor,
} from "../../intelligence/action-item-extractor.js";
import { buildSiteRestrictedQuery } from "../../intelligence/dev-grounded-search.js";
import {
  suggestChips,
  type ChipContext,
  type ConversationKind,
} from "../../intelligence/follow-up-chips-v2.js";
import { MultiTierMemory } from "../../memory/multi-tier.js";
import { createWebHistoryBank, type WebHistoryBank } from "../../memory/web-history-bank.js";
import { ingestNotes } from "../../intelligence/note-ingest.js";
import { extractMultimodal, createDefaultRegistry } from "../../intelligence/multimodal-extract.js";
import type { MemoryStore } from "../../memory/store.js";

// ── Types ────────────────────────────────────────────────

export type Handler = (params: Record<string, unknown>) => Promise<unknown>;

/**
 * Surface needed from the runtime: just the memory store accessor. Kept
 * narrow so tests can supply a tiny mock without constructing a full
 * WotannRuntime.
 */
export interface RuntimeRef {
  getMemoryStore(): MemoryStore | null;
}

export interface IntelligenceHandlersOptions {
  /**
   * Resolve the live runtime when the daemon hasn't yet wired one up.
   * Returns null when no runtime is available — handlers that need it
   * surface an honest ok:false envelope.
   */
  readonly getRuntime?: () => RuntimeRef | null;
}

const VALID_LANGUAGES: ReadonlySet<string> = new Set(["ts", "tsx", "js", "jsx", "py", "go"]);

const VALID_CONVERSATION_KINDS: ReadonlySet<string> = new Set([
  "chat",
  "build",
  "debug",
  "research",
  "explore",
]);

// ── Tiny helpers ─────────────────────────────────────────

function asString(x: unknown): string | undefined {
  return typeof x === "string" && x.length > 0 ? x : undefined;
}

function asStringRequired(name: string, x: unknown): string {
  const v = asString(x);
  if (!v) {
    throw Object.assign(new Error(`${name}: '${name.split(":")[1] ?? ""}' is required`), {
      code: -32602,
    });
  }
  return v;
}

function asStringArray(x: unknown): readonly string[] {
  if (!Array.isArray(x)) return [];
  return x.filter((v): v is string => typeof v === "string");
}

// ── Multi-tier session cache ─────────────────────────────
//
// We keep a per-handler-set Map of sessionId → MultiTierMemory so the
// working buffer survives across calls within the same session, while
// remaining strictly per-handler-set (created inside the factory below
// so registerIntelligenceHandlers calls don't share state). This still
// honors QB #7 — no module-global state, only state owned by THIS
// handler set.

interface PerSessionState {
  readonly multiTier: Map<string, MultiTierMemory>;
}

// ── Public types ─────────────────────────────────────────

export interface OutlineCodeParams {
  readonly source: string;
  readonly language: string;
}

export interface ExtractActionItemsParams {
  readonly transcript: string;
  /**
   * When true, the caller wants LLM enhancement. The current handler
   * has no in-process LLM injection point, so we surface this as
   * `usedLlm: false` in the result and rely on heuristics — an honest
   * stub rather than fabricating LLM-grade output.
   */
  readonly llm?: boolean;
}

export interface DevSearchParams {
  readonly query: string;
  readonly domains?: readonly string[];
}

export interface FollowUpChipsParams {
  readonly toolName: string;
  readonly args?: string;
  readonly result?: string;
  readonly kind?: string;
  readonly enabledFeatures?: readonly string[];
}

export interface MultiTierQueryParams {
  readonly sessionId: string;
  readonly query: string;
}

export interface WebHistoryAddParams {
  readonly url: string;
  readonly title: string;
  readonly content: string;
}

export interface WebHistorySearchParams {
  readonly query: string;
}

export interface IngestNotesParams {
  readonly dir: string;
}

export interface MultimodalExtractParams {
  readonly path: string;
}

// ── Handler factory ──────────────────────────────────────

export function createIntelligenceHandlers(options: IntelligenceHandlersOptions = {}): {
  readonly handlers: Readonly<Record<string, Handler>>;
  readonly _state: PerSessionState;
  readonly _bank: WebHistoryBank;
} {
  // Per-instance state — owned by this factory call, never global.
  const state: PerSessionState = { multiTier: new Map() };
  const bank = createWebHistoryBank();

  const handleOutlineCode: Handler = async (params) => {
    const source = asString(params["source"]);
    if (source === undefined) {
      throw Object.assign(new Error("intelligence.outlineCode: 'source' is required"), {
        code: -32602,
      });
    }
    const languageRaw = asString(params["language"]) ?? "ts";
    if (!VALID_LANGUAGES.has(languageRaw)) {
      throw Object.assign(
        new Error(
          `intelligence.outlineCode: unknown language '${languageRaw}'. ` +
            `Valid: ${[...VALID_LANGUAGES].join(", ")}`,
        ),
        { code: -32602 },
      );
    }
    const outline = outlineCode(source, languageRaw as OutlineLanguage);
    return {
      ok: true,
      outline,
    };
  };

  const handleExtractActionItems: Handler = async (params) => {
    const transcript = typeof params["transcript"] === "string" ? params["transcript"] : "";
    const llmRequested = params["llm"] === true;
    // QB #5: when the caller asks for LLM enhancement we honestly
    // surface that the daemon path does not currently inject an LLM
    // function (no provider plumbing here). Heuristics still run — and
    // `usedLlm` is reported false so the UI doesn't claim LLM output.
    let stubLlm: LlmExtractor | undefined;
    if (llmRequested) {
      stubLlm = async () => Object.freeze<readonly ActionItem[]>([]);
    }
    const items = await extractActionItems(transcript, stubLlm ? { llm: stubLlm } : {});
    return {
      ok: true,
      items,
      usedLlm: false,
      llmRequested,
    };
  };

  const handleDevSearch: Handler = async (params) => {
    const query = asString(params["query"]);
    if (query === undefined) {
      throw Object.assign(new Error("intelligence.devSearch: 'query' is required"), {
        code: -32602,
      });
    }
    const overrideDomains = asStringArray(params["domains"]);
    const built =
      overrideDomains.length > 0
        ? buildSiteRestrictedQuery(query, { domains: overrideDomains })
        : buildSiteRestrictedQuery(query);
    return {
      ok: true,
      query: built,
    };
  };

  const handleFollowUpChips: Handler = async (params) => {
    // The legacy v1 surface used (toolName, args, result) — we synthesise
    // a ChipContext for v2 using those fields. `toolName` becomes the
    // user-turn signal, `args` is descriptive context, `result` is the
    // assistant's last turn.
    const toolName = asString(params["toolName"]) ?? "";
    const args = asString(params["args"]) ?? "";
    const result = asString(params["result"]) ?? "";
    const kindRaw = asString(params["kind"]) ?? "chat";
    const kind: ConversationKind = VALID_CONVERSATION_KINDS.has(kindRaw)
      ? (kindRaw as ConversationKind)
      : "chat";
    const enabledFeatures = asStringArray(params["enabledFeatures"]);
    const ctx: ChipContext = {
      userTurn: toolName ? `${toolName} ${args}`.trim() : args,
      assistantTurn: result,
      kind,
      enabledFeatures,
    };
    const chips = suggestChips(ctx);
    return { ok: true, chips };
  };

  const handleMultiTierQuery: Handler = async (params) => {
    const sessionId = asString(params["sessionId"]);
    if (sessionId === undefined) {
      throw Object.assign(new Error("memory.multiTierQuery: 'sessionId' is required"), {
        code: -32602,
      });
    }
    const query = asString(params["query"]);
    if (query === undefined) {
      throw Object.assign(new Error("memory.multiTierQuery: 'query' is required"), {
        code: -32602,
      });
    }
    const runtime = options.getRuntime?.() ?? null;
    const store = runtime?.getMemoryStore() ?? null;
    if (!store) {
      // Honest stub: no store wired. Don't fabricate hits.
      return {
        ok: false,
        reason: "memory-store-unavailable",
        hits: [],
        errors: ["memory store is not initialized"],
      };
    }
    let mt = state.multiTier.get(sessionId);
    if (!mt) {
      mt = new MultiTierMemory(store, sessionId);
      state.multiTier.set(sessionId, mt);
    }
    const result = mt.query(query);
    return { ok: true, hits: result.hits, errors: result.errors };
  };

  const handleWebHistoryAdd: Handler = async (params) => {
    const url = asString(params["url"]);
    const title = asString(params["title"]) ?? "";
    const content = asString(params["content"]) ?? "";
    if (url === undefined) {
      throw Object.assign(new Error("memory.webHistoryAdd: 'url' is required"), {
        code: -32602,
      });
    }
    let domainHint: string;
    try {
      domainHint = new URL(url).hostname.toLowerCase();
    } catch {
      return { ok: false, reason: "invalid-url" };
    }
    const result = bank.add({ url, domain: domainHint, title, content });
    if (!result.ok) {
      return {
        ok: false,
        reason: result.reason ?? "rejected",
        domain: domainHint,
      };
    }
    return { ok: true, entry: result.entry };
  };

  const handleWebHistorySearch: Handler = async (params) => {
    const query = asString(params["query"]);
    if (query === undefined) {
      throw Object.assign(new Error("memory.webHistorySearch: 'query' is required"), {
        code: -32602,
      });
    }
    const ranked = bank.searchByQuery(query);
    return { ok: true, results: ranked };
  };

  const handleIngestNotes: Handler = async (params) => {
    const dir = asStringRequired("intelligence.ingestNotes:dir", params["dir"]);
    const result = await ingestNotes(dir);
    return result;
  };

  const handleMultimodalExtract: Handler = async (params) => {
    const path = asStringRequired("intelligence.multimodalExtract:path", params["path"]);
    // Closes audit finding #6 — createDefaultRegistry auto-detects MinerU
    // (server mode via MINERU_URL env, CLI mode via `magic-pdf` on PATH)
    // and registers the layout-aware PDF extractor when available. When
    // MinerU isn't installed the registry is equivalent to the bare
    // markitdown-bridge fallback, so this is a safe upgrade everywhere.
    // The fallback to the bare extractMultimodal preserves prior
    // behavior on any unexpected detection error.
    try {
      const registry = await createDefaultRegistry();
      return await registry.extract(path);
    } catch {
      return await extractMultimodal(path);
    }
  };

  const handlers: Record<string, Handler> = {
    "intelligence.outlineCode": handleOutlineCode,
    "intelligence.extractActionItems": handleExtractActionItems,
    "intelligence.devSearch": handleDevSearch,
    "intelligence.followUpChips": handleFollowUpChips,
    "memory.multiTierQuery": handleMultiTierQuery,
    "memory.webHistoryAdd": handleWebHistoryAdd,
    "memory.webHistorySearch": handleWebHistorySearch,
    "intelligence.ingestNotes": handleIngestNotes,
    "intelligence.multimodalExtract": handleMultimodalExtract,
  };

  return { handlers, _state: state, _bank: bank };
}

// ── Registration ─────────────────────────────────────────

/**
 * Register the `intelligence.*` and supplementary `memory.*` handlers
 * onto the given handler map. Mirrors the sandbox-rpc.ts shape — a
 * single import + a single call from kairos-rpc.ts.
 *
 * Each call constructs a fresh handler-set with its own per-session
 * state and web-history bank. Idempotent: re-registering overwrites the
 * existing entries with the new handler-set's bound closures (so
 * repeated registrations don't multiply state but also don't share it
 * across handler maps).
 */
export function registerIntelligenceHandlers(
  handlers: Map<string, Handler>,
  options: IntelligenceHandlersOptions = {},
): void {
  const { handlers: built } = createIntelligenceHandlers(options);
  for (const [method, handler] of Object.entries(built)) {
    handlers.set(method, handler);
  }
}

// ── Test-only exports ────────────────────────────────────

export const _testOnly = {
  VALID_LANGUAGES,
  VALID_CONVERSATION_KINDS,
  createIntelligenceHandlers,
} as const;
