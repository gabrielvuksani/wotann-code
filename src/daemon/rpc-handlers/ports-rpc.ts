/**
 * ports-rpc — daemon JSON-RPC handlers wiring 4 zombie ports (audit
 * finding #8 closure) into the agent's tool surface.
 *
 * Each handler delegates to a bridge function from
 * `src/orchestration/ports-bridge.ts`. The bridges construct the
 * dependency-injected primitive (ConverseFn, ResearchPipeline,
 * GraphStore, DomAdapter) from the business-level RPC payload — JSON
 * cannot transport callbacks, so the bridge is the seam.
 *
 * Methods registered:
 *   - ports.chatdev.run     — runs a ChatDev waterfall (default 5-phase
 *                             or a caller-supplied phase override).
 *   - ports.research.run    — runs the deer-flow research pipeline
 *                             (planner -> parallel researchers -> reporter).
 *   - ports.memgraph.ingest — ingests text into a mem0-style graph
 *                             memory; returns triples + 2-hop neighborhoods.
 *   - ports.scrapling.locate — adaptively locates a DOM node within a
 *                              caller-supplied snapshot.
 *
 * Quality bars honored:
 *   QB #3  honest stub — every handler reports an `ok:false` envelope
 *          when the bridge can't reach a real dependency (e.g. research
 *          with no search provider). No silent success.
 *   QB #5  structured failure envelopes for missing/invalid params.
 *   QB #6  invalid-params throws `-32602` (JSON-RPC standard).
 *   QB #7  zero module-level mutable state — each `registerPortsHandlers`
 *          call instantiates its own handler-set; runtime ref is closed
 *          over lazily.
 *   QB #14 real-code-path tests in `tests/daemon/rpc-handlers/ports-rpc.test.ts`
 *          register a fresh map and exercise every handler.
 *
 * The runtime ref is plumbed through `getRuntime` (same pattern as
 * intelligence-rpc.ts). When the runtime is unreachable, handlers that
 * benefit from LLM augmentation (chatdev runtime mode, research planner)
 * fall back to honest envelopes — they never invent LLM output.
 */

import {
  runChatDevWaterfall,
  runDeerFlowResearch,
  ingestTextToMemGraph,
  adaptiveLocateOnDom,
  type ChatDevWaterfallSpec,
  type DeerFlowResearchOptions,
  type DomSnapshot,
  type DomSnapshotNode,
  type RuntimeConverseRef,
  type ScraplingLocateOptions,
} from "../../orchestration/ports-bridge.js";

import { createDefaultWebSearchProvider } from "../../intelligence/search-providers.js";

import type { SearchProvider } from "../../intelligence/research-loops/strategies/base-strategy.js";
import type { WotannRuntime } from "../../core/runtime.js";

// ── Types ────────────────────────────────────────────────

export type Handler = (params: Record<string, unknown>) => Promise<unknown>;

const RPC_INVALID_PARAMS = -32602;

function rpcInvalidParams(message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code: RPC_INVALID_PARAMS });
}

/**
 * Narrow runtime ref the handlers need: just the streaming text-in /
 * text-out callable. We adapt the full WotannRuntime to this shape so
 * tests can pass a tiny mock.
 */
export interface PortsRuntimeRef {
  /** Adapt the full runtime into the bridge's converse shape. */
  toConverseRef(): RuntimeConverseRef;
}

export interface PortsHandlersOptions {
  /**
   * Resolve the live runtime. Same lazy-getter pattern as
   * intelligence-rpc.ts so a not-yet-wired runtime returns null
   * gracefully without throwing during registration.
   */
  readonly getRuntime?: () => WotannRuntime | null;
  /**
   * Optional explicit converse ref — used by tests to inject a stub
   * without constructing a WotannRuntime. If supplied, this takes
   * precedence over `getRuntime`.
   */
  readonly getConverseRef?: () => RuntimeConverseRef | null;
  /**
   * Optional explicit search provider — used by tests and by deployments
   * that don't want to read the WOTANN_SEARCH_PROVIDER env. When absent
   * the handlers call `createDefaultWebSearchProvider()` which reads
   * BRAVE_API_KEY / TAVILY_API_KEY from the environment. If no keys are
   * set, the search provider is null and the research handler returns
   * an honest ok:false envelope.
   */
  readonly getSearchProvider?: () => SearchProvider | null;
}

// ── Helpers ──────────────────────────────────────────────

function asString(x: unknown): string | undefined {
  return typeof x === "string" && x.length > 0 ? x : undefined;
}

function requireString(x: unknown, field: string, method: string): string {
  const v = asString(x);
  if (v === undefined) {
    throw rpcInvalidParams(`${method}: '${field}' is required (non-empty string)`);
  }
  return v;
}

function asObject(x: unknown): Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : {};
}

function asArray(x: unknown): readonly unknown[] {
  return Array.isArray(x) ? x : [];
}

function asBoolean(x: unknown, fallback: boolean): boolean {
  return typeof x === "boolean" ? x : fallback;
}

function asPositiveInt(x: unknown): number | undefined {
  return typeof x === "number" && Number.isFinite(x) && Number.isInteger(x) && x > 0
    ? x
    : undefined;
}

function asNumber(x: unknown): number | undefined {
  return typeof x === "number" && Number.isFinite(x) ? x : undefined;
}

/**
 * Build a {@link RuntimeConverseRef} that drives the WotannRuntime's
 * `query()` async generator. Streams text chunks; concatenates and
 * returns one string. Throws on any error chunk (the bridge catches
 * and stamps it onto the phase outcome per QB#10).
 */
function adaptRuntime(runtime: WotannRuntime): RuntimeConverseRef {
  return {
    complete: async (prompt, systemPrompt) => {
      let out = "";
      let firstError: string | null = null;
      for await (const chunk of runtime.query({ prompt, systemPrompt })) {
        if (chunk.type === "text") {
          out += chunk.content;
        } else if (chunk.type === "error") {
          firstError = chunk.content;
          break;
        }
      }
      if (firstError !== null) {
        throw new Error(firstError);
      }
      return out;
    },
  };
}

// ── DomSnapshot validation ───────────────────────────────

function asDomSnapshotNode(x: unknown, path: string): DomSnapshotNode {
  const obj = asObject(x);
  const tag = asString(obj["tag"]);
  if (!tag) {
    throw rpcInvalidParams(`ports.scrapling.locate: ${path}.tag is required`);
  }
  const classesRaw = asArray(obj["classes"]);
  const classes = classesRaw.filter((c): c is string => typeof c === "string");
  const text = asString(obj["text"]) ?? "";
  const childrenRaw = asArray(obj["children"]);
  const children = childrenRaw.map((c, i) => asDomSnapshotNode(c, `${path}.children[${i}]`));
  const id = asString(obj["id"]);
  return {
    tag,
    classes,
    text,
    children,
    ...(id !== undefined ? { id } : {}),
  };
}

function asDomSnapshot(x: unknown): DomSnapshot {
  const obj = asObject(x);
  if (!obj["root"]) {
    throw rpcInvalidParams("ports.scrapling.locate: 'domSnapshot.root' is required");
  }
  const root = asDomSnapshotNode(obj["root"], "domSnapshot.root");
  const seedsRaw = asArray(obj["seeds"]);
  const seeds = seedsRaw
    .map((s) => asObject(s))
    .map((s) => ({
      label: asString(s["label"]) ?? "",
      selector: asString(s["selector"]) ?? "",
    }))
    .filter((s) => s.label.length > 0 && s.selector.length > 0);
  return seeds.length > 0 ? { root, seeds } : { root };
}

// ── Handler factory ──────────────────────────────────────

export function createPortsHandlers(options: PortsHandlersOptions = {}): {
  readonly handlers: Readonly<Record<string, Handler>>;
} {
  // Per-instance: resolve the converse ref lazily so a not-yet-wired
  // runtime can become available between handler-set creation and the
  // first dispatch.
  function resolveConverseRef(): RuntimeConverseRef | null {
    if (options.getConverseRef) {
      const explicit = options.getConverseRef();
      if (explicit) return explicit;
    }
    if (options.getRuntime) {
      const runtime = options.getRuntime();
      if (runtime) return adaptRuntime(runtime);
    }
    return null;
  }

  function resolveSearchProvider(): SearchProvider | null {
    if (options.getSearchProvider) {
      return options.getSearchProvider();
    }
    const webProvider = createDefaultWebSearchProvider();
    if (!webProvider) return null;
    // Adapt the WebSearchProvider shape (returns SearchHit[]) into the
    // strategy SearchProvider shape (callback). Both already use the
    // same SearchHit type re-exported from deep-research.
    return async (query: string) => {
      try {
        return await webProvider.search(query);
      } catch (err) {
        throw err instanceof Error ? err : new Error(String(err));
      }
    };
  }

  const handleChatDevRun: Handler = async (params) => {
    const query = requireString(params["query"], "query", "ports.chatdev.run");
    const specRaw = params["spec"];
    let spec: ChatDevWaterfallSpec | undefined;
    if (specRaw !== undefined) {
      const specObj = asObject(specRaw);
      const phasesRaw = asArray(specObj["phases"]);
      const phases = phasesRaw
        .map((p, i) => {
          const o = asObject(p);
          return {
            id: asString(o["id"]) ?? `phase-${i}`,
            description: asString(o["description"]) ?? "",
            initiatorId: asString(o["initiatorId"]) ?? "",
            responderId: asString(o["responderId"]) ?? "",
          };
        })
        .filter((p) => p.initiatorId.length > 0 && p.responderId.length > 0);
      const globalCharter = asString(specObj["globalCharter"]);
      spec = {
        ...(phases.length > 0 ? { phases } : {}),
        ...(globalCharter !== undefined ? { globalCharter } : {}),
      };
    }
    const forceFixture = asBoolean(params["forceFixture"], false);
    // When forceFixture is false (default) we use the runtime if reachable;
    // otherwise we silently fall back to fixture mode. The result envelope
    // tells the caller WHICH mode was used so they can decide whether to
    // re-issue with a real runtime attached.
    const converseRef = forceFixture ? null : resolveConverseRef();
    const result = await runChatDevWaterfall(spec, query, {
      forceFixture,
      ...(converseRef ? { runtime: converseRef } : {}),
    });
    return result;
  };

  const handleResearchRun: Handler = async (params) => {
    const query = requireString(params["query"], "query", "ports.research.run");
    const forceFixture = asBoolean(params["forceFixture"], false);
    const maxSubQuestions = asPositiveInt(params["maxSubQuestions"]);
    const converseRef = forceFixture ? null : resolveConverseRef();
    const searchProvider = forceFixture ? null : resolveSearchProvider();
    const bridgeOptions: DeerFlowResearchOptions = {
      forceFixture,
      ...(converseRef ? { runtime: converseRef } : {}),
      ...(searchProvider ? { searchProvider } : {}),
      ...(maxSubQuestions !== undefined ? { maxSubQuestions } : {}),
    };
    return await runDeerFlowResearch(query, bridgeOptions);
  };

  const handleMemGraphIngest: Handler = async (params) => {
    const text = requireString(params["text"], "text", "ports.memgraph.ingest");
    const persist = asBoolean(params["persist"], false);
    const turnId = asString(params["turnId"]);
    const persistencePath = asString(params["persistencePath"]);
    return await ingestTextToMemGraph(text, {
      persist,
      ...(turnId !== undefined ? { turnId } : {}),
      ...(persistencePath !== undefined ? { persistencePath } : {}),
    });
  };

  const handleScraplingLocate: Handler = async (params) => {
    const snapshotRaw = params["domSnapshot"];
    if (snapshotRaw === undefined || snapshotRaw === null) {
      throw rpcInvalidParams("ports.scrapling.locate: 'domSnapshot' is required");
    }
    const snapshot = asDomSnapshot(snapshotRaw);
    const queryRaw = asObject(params["query"]);
    const label = requireString(queryRaw["label"], "query.label", "ports.scrapling.locate");
    const selector = asString(queryRaw["selector"]);
    const minScore = asNumber(params["minScore"]);
    const opts: ScraplingLocateOptions = minScore !== undefined ? { minScore } : {};
    return await adaptiveLocateOnDom(
      snapshot,
      selector !== undefined ? { label, selector } : { label },
      opts,
    );
  };

  const handlers: Record<string, Handler> = {
    "ports.chatdev.run": handleChatDevRun,
    "ports.research.run": handleResearchRun,
    "ports.memgraph.ingest": handleMemGraphIngest,
    "ports.scrapling.locate": handleScraplingLocate,
  };

  return { handlers };
}

// ── Registration ────────────────────────────────────────

/**
 * Register the 4 ports.* handlers onto the given handler map. Mirrors
 * the {@link registerIntelligenceHandlers} shape — a single import +
 * a single call from kairos-rpc.ts.
 *
 * Idempotent: re-registering overwrites the existing entries with the
 * new handler-set's bound closures.
 */
export function registerPortsHandlers(
  handlers: Map<string, Handler>,
  options: PortsHandlersOptions = {},
): void {
  const { handlers: built } = createPortsHandlers(options);
  for (const [method, handler] of Object.entries(built)) {
    handlers.set(method, handler);
  }
}

// ── Test-only exports ───────────────────────────────────

export const _testOnly = {
  adaptRuntime,
  asDomSnapshot,
  createPortsHandlers,
} as const;
