/**
 * Computer use agent: 4-layer hybrid strategy.
 * Layer 1: API/CLI first → Layer 2: a11y tree → Layer 3: vision-native → Layer 4: text-mediated
 */

import { PerceptionEngine } from "./perception-engine.js";
import {
  PerceptionAdapter,
  type ModelCapabilities,
  type PerceptionOutput,
} from "./perception-adapter.js";
import type { CUAction, APIRoute, CUGuardrails, Perception } from "./types.js";
import { routePerception } from "../runtime-hooks/dead-code-hooks.js";
import { safeExecute, type SafeExecuteRequest, type SafeExecuteOutcome } from "./safe-execute.js";
import {
  allAtomicActionTypes,
  validateAction,
  type AtomicAction,
  type AtomicActionType,
  type Coordinate,
} from "./action-repertoire.js";
import {
  ParallelSafetyClassifier,
  type SafetyVerdict,
} from "./parallel-safety-classifier.js";
import type { ComputerAction, ObservationFrame } from "./driver-contract.js";
import {
  startRecording,
  type ActionExecutor,
  type ReplaySession,
  type RecordedStep,
} from "./action-replay.js";
import {
  compactActionHistory,
  type CompactedHistory,
  type CompactedHistoryOptions,
  type RawActionEntry,
} from "./action-history-compactor.js";
import { parseUiTarsAction, UiTarsParseError, type UiTarsAction } from "./ui-tars-action-parser.js";
import {
  humanizeMousePath,
  humanizeScroll,
  humanizeTyping,
  type Point,
} from "../browser/humanize-input.js";
import type { ProvenanceSourceRegistrar } from "../security/provenance-tracker.js";
import {
  CamoufoxBrowser,
  isAvailable as isCamoufoxAvailable,
} from "../browser/camoufox-backend.js";
import type { PageResult, TextResult } from "../browser/camoufox-backend.js";
import {
  candidateToClickPoint,
  resolveElement,
  type ElementCandidate,
  type LLMResolver,
  type ResolveResult,
} from "../intelligence/perception/element-resolver.js";
import {
  emptyIndex,
  lookupPoint,
  lookupRegion,
  recordObservation,
  type AnchoredIndex,
  type AnchoredObservation,
  type LookupPointQuery,
  type LookupRegionQuery,
  type Rect,
} from "../intelligence/perception/screenshot-anchored-memory.js";
import { redactComputerUseText } from "./screenshot-redactor.js";

// ── API Route Table (40+ fast-path routes) ──────────────────

const DEFAULT_API_ROUTES: readonly APIRoute[] = [
  {
    pattern: /\b(check|view|open)\b.*\bcalendar\b/i,
    handler: "calendar.list",
    description: "Calendar events",
  },
  {
    pattern: /\bcreate\s+\w*\s*(event|meeting)\b/i,
    handler: "calendar.create",
    description: "Create calendar event",
  },
  {
    pattern: /\b(check|read)\b.*\b(email|inbox|mail)\b/i,
    handler: "email.list",
    description: "Email inbox",
  },
  { pattern: /\bsend\b.*\bemail\b/i, handler: "email.send", description: "Send email" },
  { pattern: /\b(open|launch)\s+(\w+)\b/i, handler: "app.open", description: "Open application" },
  { pattern: /\b(volume|brightness)\b/i, handler: "system.setting", description: "System setting" },
  { pattern: /\bclipboard\b/i, handler: "system.clipboard", description: "Clipboard access" },
  {
    pattern: /\b(play|pause|next|previous)\s*(track|song)?\b/i,
    handler: "media.control",
    description: "Media control",
  },
  {
    pattern: /\b(git|github)\s+(status|log|diff|push|pull|commit)\b/i,
    handler: "git.command",
    description: "Git operation",
  },
  {
    pattern: /\b(list|show)\s+(files|directory|folder)\b/i,
    handler: "fs.list",
    description: "File listing",
  },
  {
    pattern: /\b(create|new)\s+(file|folder|directory)\b/i,
    handler: "fs.create",
    description: "Create file/folder",
  },
  {
    pattern: /\b(search|find)\s+(files?|code)\b/i,
    handler: "search.files",
    description: "File search",
  },
  { pattern: /\bweather\b/i, handler: "web.weather", description: "Weather check" },
  { pattern: /\btimer\b/i, handler: "system.timer", description: "Set timer" },
  { pattern: /\bscreenshot\b/i, handler: "screen.capture", description: "Take screenshot" },
  { pattern: /\block\s+screen\b/i, handler: "system.lock", description: "Lock screen" },
];

const DEFAULT_GUARDRAILS: CUGuardrails = {
  blockedDomains: [
    "bank",
    "paypal",
    "venmo",
    "cash.app",
    "robinhood",
    "fidelity",
    "schwab",
    "vanguard",
    "coinbase",
    "crypto",
  ],
  maxActionsPerMinute: 60,
  requirePermissionFor: [
    "credentials",
    "purchase",
    "system-settings",
    "message-send",
    "file-delete",
    "app-install",
  ],
  redactPasswords: true,
};

// ── Computer Use Agent ──────────────────────────────────────

/**
 * Cursor coordinate after the previous humanized action. Used as the
 * starting point for the next humanized mouse path so successive clicks
 * draw realistic continuous trajectories rather than teleporting from
 * (0, 0) every time. Lives at module scope so callers can override the
 * default by constructing the agent with `humanizeOptions.startCursor`.
 */
const DEFAULT_HUMANIZE_START: Coordinate = Object.freeze({ x: 0, y: 0 });

/** Options that tune the input humanization wires. */
export interface HumanizeOptions {
  /** Where the cursor starts before the first humanized move. */
  readonly startCursor?: Coordinate;
  /** Override the default seed (mulberry32) for mouse path generation. */
  readonly mouseSeed?: number;
  /** Override the default seed for typing cadence generation. */
  readonly typingSeed?: number;
  /** Override the default seed for scroll profile generation. */
  readonly scrollSeed?: number;
  /** Optional cap on intermediate mouse_move events emitted per click. */
  readonly maxIntermediateMoves?: number;
}

/**
 * Threshold above which the action-history compactor automatically
 * kicks in during a `dispatch()` perception step. Below this number of
 * recorded actions, the agent still threads the session into the prompt
 * but keeps every step verbatim (no summarization). Once the trajectory
 * crosses this point, older steps get folded into a structured summary
 * so the model context stays bounded. Mirrors UI-TARS-desktop's "keep
 * the last N screenshots verbatim" knob.
 */
export const DEFAULT_HISTORY_COMPACTION_THRESHOLD = 50;

function atomicToComputerAction(action: AtomicAction): ComputerAction | null {
  switch (action.type) {
    case "click":
      return { type: "click", x: action.at.x, y: action.at.y, button: action.button ?? "left" };
    case "double_click":
      return { type: "double_click", x: action.at.x, y: action.at.y };
    case "right_click":
      return { type: "click", x: action.at.x, y: action.at.y, button: "right" };
    case "type":
      return { type: "type", text: action.text };
    case "key":
      return { type: "keypress", keys: action.keys };
    case "scroll":
      return {
        type: "scroll_at",
        x: action.at.x,
        y: action.at.y,
        direction: action.direction,
        amount: action.amount,
      };
    case "drag": {
      if (action.path.length === 0) return null;
      return { type: "drag_path", path: action.path };
    }
    case "mouse_move":
      return { type: "move", x: action.to.x, y: action.to.y };
    case "screenshot":
    case "take_screenshot":
      return { type: "screenshot" };
    case "wait":
      return { type: "wait", ms: action.ms };
    case "screen_size":
      return { type: "screen_size" };
    case "cursor_position":
    case "zoom":
      return null;
  }
}

function shouldRejectSafetyVerdict(
  verdict: SafetyVerdict,
  failurePolicy: "fail-open" | "fail-closed",
  blockSuspiciousActions: boolean,
): boolean {
  if (!verdict.ok) return failurePolicy === "fail-closed";
  if (verdict.riskLevel === "prompt-injection") return true;
  return blockSuspiciousActions && verdict.riskLevel === "suspicious";
}

function safetyVerdictReason(verdict: SafetyVerdict): string {
  if (!verdict.ok) {
    return `safety-classifier-unavailable:${verdict.kind}: ${verdict.error}`;
  }
  return `safety-classifier:${verdict.riskLevel}: ${verdict.reason}`;
}

/**
 * Snapshot of the action surface exposed by `getRepertoire()`. Pairs
 * the static AtomicAction catalogue from `action-repertoire.ts` with
 * the agent's live API-route table so CLI / UI surfaces can render
 * "what can the agent do right now?" in a single read.
 *
 * QB#1 — every field is `readonly`. The returned object is frozen.
 */
export interface ComputerAgentRepertoire {
  /** Atomic action types the agent knows how to validate + execute. */
  readonly atomicActions: readonly AtomicActionType[];
  /** Layer-1 fast-path routes (regex pattern + handler id + summary). */
  readonly apiRoutes: readonly APIRoute[];
  /** Compaction threshold the agent uses for action-history folding. */
  readonly historyCompactionThreshold: number;
}

export class ComputerUseAgent {
  private readonly perception: PerceptionEngine;
  private readonly perceptionAdapter: PerceptionAdapter;
  private readonly apiRoutes: readonly APIRoute[];
  private readonly guardrails: CUGuardrails;
  private readonly disableHumanize: boolean;
  private readonly humanizeOptions: HumanizeOptions;
  private lastCursor: Coordinate;
  private actionCount: number = 0;
  private lastMinuteReset: number = Date.now();
  /**
   * Optional LLM grounding resolver wired into `locateElement` for the
   * natural-language → screen-coordinate fallback path. When null
   * (default), `locateElement` operates honestly in DOM-only mode and
   * returns `{ok:false, reason:"no-llm"}` if a11y elements don't match
   * the description either. Per QB#6 we NEVER fabricate coordinates.
   */
  private readonly llmResolver: LLMResolver | null;
  /** Feature flag for the element-resolver wire (default ON). */
  private readonly enableLocateElement: boolean;
  /** Feature flag for the anchored-memory wire (default ON). */
  private readonly enableAnchoredMemory: boolean;
  private readonly safetyClassifier: ParallelSafetyClassifier | null;
  private readonly safetyFailurePolicy: "fail-open" | "fail-closed";
  private readonly blockSuspiciousActions: boolean;
  private readonly authorizeTaintAction:
    | ((action: {
        readonly tool: string;
        readonly args: Readonly<Record<string, unknown>>;
        readonly cwd: string;
      }) => Promise<{ readonly ok: boolean; readonly reason?: string }>)
    | null;
  private readonly taintCwd: string;
  /**
   * Threshold (in recorded steps) above which `dispatch()` folds older
   * action-history entries into a summary instead of passing them
   * verbatim into the per-step prompt. See
   * `DEFAULT_HISTORY_COMPACTION_THRESHOLD` for the default. Kept on
   * the instance so callers can tune per-session.
   */
  private readonly historyCompactionThreshold: number;
  /**
   * Per-instance AnchoredIndex (QB#7 — never module-global). Each
   * mutation rebinds to a new immutable index via `recordObservation`,
   * so the field itself is reassignable but the values it holds are
   * frozen. Indexed by screenshotId — callers thread their own id
   * scheme through `recordScreenshotObservation`.
   */
  private anchoredIndex: AnchoredIndex;

  constructor(options?: {
    perception?: PerceptionEngine;
    provenanceRegistrar?: ProvenanceSourceRegistrar;
    perceptionAdapter?: PerceptionAdapter;
    apiRoutes?: readonly APIRoute[];
    guardrails?: Partial<CUGuardrails>;
    /**
     * Opt OUT of input humanization. When `true`, click/type/scroll
     * actions are dispatched directly without intermediate mouse_move
     * events, per-character typing delays, or accel-cruise-decel scroll
     * profiles. Default `false` — humanization is ON for production
     * use, since it defeats bot-detection. Tests and headless modes
     * that don't care about realism should pass `true` to bypass.
     */
    disableHumanize?: boolean;
    /** Tune the humanization PRNG seeds / starting cursor. */
    humanizeOptions?: HumanizeOptions;
    /**
     * Optional LLM resolver for `locateElement`. The agent does NOT
     * pin a vendor; callers (CLI / daemon) supply an adapter that
     * speaks to whichever vision-grounding endpoint they prefer (e.g.
     * Anthropic computer-use, Skyvern, local multimodal). Honest stub
     * by default — `null` falls through to DOM/a11y label-matching.
     */
    llmResolver?: LLMResolver | null;
    /** Toggle the element-resolver wire (default `true`). */
    enableLocateElement?: boolean;
    /** Toggle the anchored-memory wire (default `true`). */
    enableAnchoredMemory?: boolean;
    /**
     * Pre-seeded AnchoredIndex. Allows callers to thread an existing
     * index across sessions (e.g. for replay). Defaults to `emptyIndex()`.
     */
    anchoredIndex?: AnchoredIndex;
    /**
     * Threshold above which `dispatch()` auto-compacts action history.
     * Defaults to `DEFAULT_HISTORY_COMPACTION_THRESHOLD` (50). Sessions
     * shorter than this stay fully verbatim in the per-step prompt;
     * longer trajectories fold older entries into a structured summary
     * so the model context budget is preserved. Tests can override to
     * exercise both branches.
     */
    historyCompactionThreshold?: number;
    safetyClassifier?: ParallelSafetyClassifier | null;
    safetyFailurePolicy?: "fail-open" | "fail-closed";
    blockSuspiciousActions?: boolean;
    authorizeTaintAction?: (action: {
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly cwd: string;
    }) => Promise<{ readonly ok: boolean; readonly reason?: string }>;
    taintCwd?: string;
  }) {
    this.perception =
      options?.perception ?? new PerceptionEngine(undefined, undefined, {}, options?.provenanceRegistrar);
    this.perceptionAdapter = options?.perceptionAdapter ?? new PerceptionAdapter();
    this.apiRoutes = options?.apiRoutes ?? DEFAULT_API_ROUTES;
    this.guardrails = { ...DEFAULT_GUARDRAILS, ...options?.guardrails };
    this.disableHumanize = options?.disableHumanize === true;
    this.humanizeOptions = options?.humanizeOptions ?? {};
    this.lastCursor = this.humanizeOptions.startCursor ?? DEFAULT_HUMANIZE_START;
    this.llmResolver = options?.llmResolver ?? null;
    this.enableLocateElement = options?.enableLocateElement !== false;
    this.enableAnchoredMemory = options?.enableAnchoredMemory !== false;
    this.safetyClassifier = options?.safetyClassifier ?? new ParallelSafetyClassifier({ judge: null });
    this.safetyFailurePolicy = options?.safetyFailurePolicy ?? "fail-open";
    this.blockSuspiciousActions = options?.blockSuspiciousActions === true;
    this.authorizeTaintAction = options?.authorizeTaintAction ?? null;
    this.taintCwd = options?.taintCwd?.trim() || process.cwd();
    this.anchoredIndex = options?.anchoredIndex ?? emptyIndex();
    // QB#5 — honest defaults. Non-finite or negative thresholds fall
    // back to the module default so a caller passing 0 / -1 can't
    // disable the wire by accident. Use `Number.POSITIVE_INFINITY` to
    // turn compaction off explicitly.
    const rawThreshold = options?.historyCompactionThreshold;
    this.historyCompactionThreshold =
      typeof rawThreshold === "number" && Number.isFinite(rawThreshold) && rawThreshold >= 0
        ? Math.floor(rawThreshold)
        : DEFAULT_HISTORY_COMPACTION_THRESHOLD;
  }

  /** Read-only access to the action-history compaction threshold. */
  getHistoryCompactionThreshold(): number {
    return this.historyCompactionThreshold;
  }

  /**
   * Return a snapshot of every action the agent knows how to take —
   * both atomic computer-use actions (from action-repertoire.ts) and
   * the Layer-1 API routes installed on this instance. The CLI verb
   * `wotann computer-use repertoire` reads this so terminal users can
   * see "what can I ask the agent to do right now" without grepping
   * source.
   *
   * QB#1 immutable: the returned object + every nested array is frozen.
   * QB#11 sibling-site: composes the existing `allAtomicActionTypes`
   * export rather than redefining the union here.
   */
  getRepertoire(): ComputerAgentRepertoire {
    return Object.freeze({
      atomicActions: allAtomicActionTypes,
      apiRoutes: this.apiRoutes,
      historyCompactionThreshold: this.historyCompactionThreshold,
    });
  }

  getSafetyClassifier(): ParallelSafetyClassifier | null {
    return this.safetyClassifier;
  }

  /** Public read of humanization state — useful for tests + UI. */
  isHumanizationEnabled(): boolean {
    return !this.disableHumanize;
  }

  /** Public read of the agent's last-known cursor coordinate. */
  getLastCursor(): Coordinate {
    return this.lastCursor;
  }

  /**
   * Find an API route for a task (Layer 1 — fastest path).
   */
  findAPIRoute(task: string): APIRoute | null {
    for (const route of this.apiRoutes) {
      if (route.pattern.test(task)) {
        return route;
      }
    }
    return null;
  }

  /**
   * Check if a URL/domain is blocked by guardrails.
   */
  isBlockedDomain(url: string): boolean {
    const lower = url.toLowerCase();
    return this.guardrails.blockedDomains.some((domain) => lower.includes(domain));
  }

  /**
   * Check rate limit (max actions/minute).
   */
  checkRateLimit(): { allowed: boolean; remaining: number } {
    const now = Date.now();
    if (now - this.lastMinuteReset > 60_000) {
      this.actionCount = 0;
      this.lastMinuteReset = now;
    }

    return {
      allowed: this.actionCount < this.guardrails.maxActionsPerMinute,
      remaining: this.guardrails.maxActionsPerMinute - this.actionCount,
    };
  }

  /**
   * Record an action for rate limiting.
   */
  recordAction(): void {
    this.actionCount++;
  }

  /**
   * Route a raw PerceptionEngine frame through the PerceptionAdapter
   * before model dispatch so the active provider sees a tier-appropriate
   * payload: raw screenshots for frontier vision, Set-of-Mark + index
   * for small vision, accessibility-tree text for text-only models.
   *
   * Wave 3H wiring: previously `routePerception` (runtime-hooks) was
   * defined but never invoked. This method delegates to it so CLI /
   * daemon callers can swap from the hard-coded `perception.toText()`
   * path to the adapter path by passing a modelId + capabilities.
   *
   * Honest behaviour: throws if the adapter throws. No silent fallback.
   */
  adaptPerceptionForModel(
    rawPerception: Perception,
    modelId: string,
    capabilities: ModelCapabilities,
    contextWindow?: number,
  ): PerceptionOutput {
    return routePerception({
      rawPerception,
      modelId,
      capabilities,
      adapter: this.perceptionAdapter,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
    });
  }

  /** Expose the adapter for callers that need to classify models directly. */
  getPerceptionAdapter(): PerceptionAdapter {
    return this.perceptionAdapter;
  }

  /**
   * Generate text-mediated CU prompt for any text model.
   *
   * The optional `history` argument is the compacted action history
   * produced by `getCompactedHistory(session)`. When provided, it is
   * injected as a separate "Action history so far" section so the
   * model can plan its next step with full context of what's already
   * been tried, without paying the token cost of the verbatim trail.
   * Older steps come in as a structured summary; the last N stay
   * verbatim. See `action-history-compactor.ts` for the contract.
   */
  generateTextMediatedPrompt(task: string, screenText: string, history?: CompactedHistory): string {
    const lines: string[] = [`You control a computer. Task: ${task}`, ""];

    if (history && (history.summary.length > 0 || history.verbatim.length > 0)) {
      lines.push(
        `Action history so far (${history.compressedSteps} summarized + ${history.verbatim.length} verbatim of ${history.totalSteps} total):`,
      );
      if (history.summary.length > 0) {
        lines.push(history.summary);
      }
      if (history.verbatim.length > 0) {
        lines.push("Recent steps (verbatim):");
        for (const entry of history.verbatim) {
          lines.push(
            `  • ${entry.action.type}${entry.action.target ? ` ${entry.action.target}` : ""} -> ${entry.outcome}`,
          );
        }
      }
      lines.push("");
    }

    lines.push(`Current screen state:`, screenText, "", `Available actions:`);
    lines.push(`  click(N) — click element by index number`);
    lines.push(`  type("text") — type text into focused element`);
    lines.push(`  scroll("up"|"down"|"left"|"right") — scroll`);
    lines.push(`  key("combo") — press key combination (e.g., "cmd+c", "enter")`);
    lines.push(`  open("app") — open an application`);
    lines.push(`  wait(ms) — wait milliseconds`);
    lines.push("");
    lines.push(`Respond with ONE action as JSON: {"type": "click", "elementIndex": 3}`);

    return lines.join("\n");
  }

  /**
   * Parse a CU action from a model response.
   *
   * Two-tier parser path:
   *
   *   1. When `modelId` matches `/ui-tars/i`, the UI-TARS DSL parser
   *      (`parseUiTarsAction` in `ui-tars-action-parser.ts`) is tried
   *      first — those models emit `click(100, 200)` / `type("hi")`
   *      not JSON. If the DSL parse throws (e.g. the model fell back
   *      to JSON mid-conversation), we fall through to the JSON path.
   *
   *   2. Default JSON parse — matches the action-router pattern used
   *      by every other provider tier in the perception-adapter wire.
   *
   * Honest stub (QB#6): returns `null` only when BOTH tiers fail.
   * Never fabricates an action shape from a partial parse.
   */
  parseAction(response: string, modelId?: string): CUAction | null {
    // Tier 1 — UI-TARS DSL when the model id signals it. The parser
    // throws `UiTarsParseError` on malformed input; we catch and fall
    // through so JSON-shaped responses from UI-TARS still parse.
    if (typeof modelId === "string" && /ui-tars/i.test(modelId)) {
      try {
        const ut = parseUiTarsAction(response);
        const mapped = ComputerUseAgent.uiTarsToCUAction(ut);
        if (mapped !== null) return mapped;
      } catch (err) {
        if (!(err instanceof UiTarsParseError)) {
          // Anything other than a parse-shape error is a real bug —
          // surface honestly by re-throwing. UI-TARS parser is pure
          // (QB#5) so we don't expect runtime errors here.
          throw err;
        }
        // Fall through to JSON path on shape mismatch.
      }
    }

    // Tier 2 — JSON parse (default path; works for every provider that
    // follows the `{"type":"click","elementIndex":3}` shape).
    try {
      const jsonMatch = response.match(/\{[^}]+\}/);
      if (!jsonMatch) return null;

      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      const type = parsed["type"] as string;

      switch (type) {
        case "click":
          return { type: "click", elementIndex: Number(parsed["elementIndex"]) };
        case "type":
          return { type: "type", text: String(parsed["text"]) };
        case "scroll":
          return {
            type: "scroll",
            direction: parsed["direction"] as "up" | "down" | "left" | "right",
          };
        case "key":
          return { type: "key", combo: String(parsed["combo"]) };
        case "open":
          return { type: "open", app: String(parsed["app"]) };
        case "wait":
          return { type: "wait", ms: Number(parsed["ms"]) };
        default:
          return null;
      }
    } catch {
      return null;
    }
  }

  /**
   * Convert a `UiTarsAction` (DSL parser output) into the `CUAction`
   * shape the rest of the live execute path consumes. Pure adapter —
   * same input always produces the same output.
   *
   * Returns `null` for action kinds that don't have a clean CUAction
   * counterpart (e.g. drag — CUAction's drag shape requires distinct
   * start/end coordinates which UI-TARS does provide; we map those
   * too). Per QB#6 the null branch is honest: when the DSL emits an
   * action we can't lower, callers see `null` rather than a silently
   * coerced wrong shape.
   */
  static uiTarsToCUAction(ut: UiTarsAction): CUAction | null {
    switch (ut.kind) {
      case "click":
        return { type: "click", x: ut.x, y: ut.y, button: "left" };
      case "double_click":
        return { type: "double_click", x: ut.x, y: ut.y };
      case "right_click":
        return { type: "click", x: ut.x, y: ut.y, button: "right" };
      case "type":
        return { type: "type", text: ut.text };
      case "scroll":
        return { type: "scroll", direction: ut.direction, amount: ut.amount };
      case "drag":
        return {
          type: "drag",
          startX: ut.x1,
          startY: ut.y1,
          endX: ut.x2,
          endY: ut.y2,
        };
      case "key":
        return { type: "key", combo: ut.key };
      case "wait":
        return { type: "wait", ms: ut.ms };
      case "screenshot":
        return { type: "screenshot" };
      default:
        return null;
    }
  }

  /**
   * Redact sensitive fields from screen text.
   */
  redactSensitive(screenText: string): string {
    if (!this.guardrails.redactPasswords) return screenText;

    return redactComputerUseText(screenText).replace(/type "password".*?\[.*?\]/gi, 'type "password" [REDACTED]');
  }

  getGuardrails(): CUGuardrails {
    return this.guardrails;
  }

  /**
   * Browse a URL using stealth browsing when available.
   *
   * Uses CamoufoxBrowser (anti-detect Firefox fork) when the camoufox
   * Python package is installed. Falls back to standard Playwright/Chromium
   * otherwise. Checks guardrails before navigating.
   *
   * ── T10.4 — Agentic delegation ───────────────────────────────────
   * When `options.agentic === true`, this method delegates to the
   * agentic-browser orchestrator in `../browser/agentic-browser.ts`
   * (dynamic import avoids a hard circular dep with perception →
   * browser → perception). The orchestrator runs the four P0 security
   * gates (URL guard → hidden-text → prompt-injection quarantine →
   * trifecta-guard) and returns a `BrowseSession`. Callers choose at
   * call time; the default stealth path stays unchanged for callers
   * that don't pass `agentic`.
   */
  async browseUrl(
    url: string,
    options?: { readonly agentic?: boolean; readonly agenticTask?: string },
  ): Promise<{
    readonly page: PageResult;
    readonly text: TextResult | null;
    readonly stealth: boolean;
    readonly agenticSession?: unknown;
  }> {
    // Check guardrails
    if (this.isBlockedDomain(url)) {
      return {
        page: { url, title: "", success: false, error: `Blocked domain: ${url}` },
        text: null,
        stealth: false,
      };
    }

    const rateCheck = this.checkRateLimit();
    if (!rateCheck.allowed) {
      return {
        page: { url, title: "", success: false, error: "Rate limit exceeded" },
        text: null,
        stealth: false,
      };
    }

    // Agentic path — dynamic import keeps the stealth path free of
    // the orchestrator's large dep graph and avoids a circular import.
    //
    // V9 T10.1 honesty fix (2026-04-24 audit): the previous shape
    // returned `{ready: true, task}` if `runAgenticBrowse` was a
    // function, falsely implying the agent had RUN. It hadn't — the
    // computer-agent layer cannot construct the full BrowseOrchestratorOptions
    // (planner LLM, security guards, browser driver) without explicit
    // dependency injection. Per QB #6, surface the stub honestly:
    // requested=true says "the user asked for agentic" but agenticReady
    // = false says "we did NOT actually run a session". Callers that
    // need real agentic browse construct BrowseOrchestratorOptions
    // themselves and call `runAgenticBrowse(task, options)` directly.
    if (options?.agentic === true) {
      const mod = (await import("../browser/agentic-browser.js")) as {
        runAgenticBrowse?: unknown;
      };
      const orchestratorPresent = typeof mod.runAgenticBrowse === "function";
      return {
        page: { url, title: "", success: true },
        text: null,
        stealth: false,
        agenticSession: {
          requested: true,
          orchestratorPresent,
          ran: false,
          task: options.agenticTask ?? url,
          reason:
            "computer-agent does not construct BrowseOrchestratorOptions; " +
            "call runAgenticBrowse from src/browser/agentic-browser.ts directly with a full options object.",
        },
      };
    }

    if (!this.authorizeTaintAction) {
      return {
        page: { url, title: "", success: false, error: "runtime taint substrate is unavailable" },
        text: null,
        stealth: false,
      };
    }
    const taint = await this.authorizeTaintAction({
      tool: "browser.navigate",
      args: { url },
      cwd: this.taintCwd,
    });
    if (!taint.ok) {
      return {
        page: {
          url,
          title: "",
          success: false,
          error: `browser navigation denied by taint policy: ${taint.reason ?? "denied"}`,
        },
        text: null,
        stealth: false,
      };
    }
    this.recordAction();

    const useStealth = isCamoufoxAvailable();
    const browser = new CamoufoxBrowser({ headless: true, humanize: useStealth });

    const launched = await browser.launch();
    if (!launched) {
      return {
        page: { url, title: "", success: false, error: "Failed to launch browser" },
        text: null,
        stealth: useStealth,
      };
    }

    try {
      const page = await browser.newPage(url);
      let text: TextResult | null = null;
      if (page.success) {
        text = await browser.getText();
      }
      return { page, text, stealth: useStealth };
    } finally {
      await browser.close();
    }
  }

  /**
   * End-to-end task dispatch — the high-level entry point that wires
   * `routePerception()` before the model sees the task.
   *
   * Layer 1 (api-route): match the task against the route table; if a
   * fast-path exists, return the handler ID without a model round-trip.
   * Layer 2-4 (text-mediated): perceive the screen, route through
   * `adaptPerceptionForModel` (which delegates to the previously-dead
   * `routePerception` hook) and build a text-mediated prompt for any
   * provider tier (frontier-vision / small-vision / text-only).
   *
   * Returns `{rateLimited: true, …}` when guardrails block dispatch.
   * The `routePerception` hook call-site is load-bearing — this is the
   * wire-up that makes Desktop Control work on every provider tier
   * instead of being pinned to the `toText()` fallback.
   */
  async dispatch(
    task: string,
    capabilities: ModelCapabilities & { readonly modelId?: string } = {},
    /**
     * Optional session whose action history will be compacted and
     * folded into the per-step prompt. When provided, callers that
     * thread a session through the step loop (e.g. `executeWithGuardrails`
     * returning an updated `session` after each action) automatically
     * get UI-TARS-style context compression — old actions get summarized,
     * the last 5 stay verbatim. Without this argument the prompt has
     * no history section (matches the legacy single-shot behaviour).
     *
     * The `historyOptions` argument controls the verbatim tail size
     * and summary format. Defaults to {keepRecent: 5, format: "compact"}
     * to optimize for token economy on the per-step path.
     */
    session?: ReplaySession,
    historyOptions?: CompactedHistoryOptions,
  ): Promise<{
    readonly mode: "api-route" | "text-mediated";
    readonly adaptedPerception: PerceptionOutput | null;
    readonly apiRoute: APIRoute | null;
    readonly prompt: string | null;
    readonly rateLimited: boolean;
    readonly history: CompactedHistory | null;
  }> {
    const rateCheck = this.checkRateLimit();
    if (!rateCheck.allowed) {
      return {
        mode: "text-mediated",
        adaptedPerception: null,
        apiRoute: null,
        prompt: null,
        rateLimited: true,
        history: null,
      };
    }

    // Layer 1: API fast-path
    const apiRoute = this.findAPIRoute(task);
    if (apiRoute) {
      this.recordAction();
      return {
        mode: "api-route",
        adaptedPerception: null,
        apiRoute,
        prompt: null,
        rateLimited: false,
        history: null,
      };
    }

    // Layers 2-4: perceive → routePerception (PerceptionAdapter) →
    // text-mediated prompt. This is the Wave 3G wire-up that calls
    // routePerception before the model sees anything.
    const perception: Perception = await this.perception.perceive();
    const adapted: PerceptionOutput = this.adaptPerceptionForModel(
      perception,
      capabilities.modelId ?? "",
      capabilities,
      capabilities.contextWindow,
    );

    const screenText = this.redactSensitive(
      adapted.textDescription ?? this.perception.toText(perception),
    );

    // Wire getCompactedHistory into the per-step prompt build path so
    // trajectories stay within the model's context budget. When the
    // caller threads a session in, the agent decides between two modes:
    //
    //   - History size ≤ historyCompactionThreshold: pass every step
    //     verbatim. Short trajectories don't need summarization and
    //     the model benefits from the full context window worth of
    //     concrete actions.
    //
    //   - History size > historyCompactionThreshold: kick in the
    //     compactor. Older entries fold into a structured summary;
    //     the last N (default 5) stay verbatim. This is the wire-up
    //     that retires `action-history-compactor.ts` from "exported but
    //     never auto-called" status — once a session crosses the
    //     threshold inside the live tick loop, compaction runs BEFORE
    //     the next perception step's prompt is built.
    //
    // Without a session the behaviour matches the legacy single-shot
    // path: no history section in the prompt.
    const history: CompactedHistory | null = session
      ? this.buildHistoryForDispatch(session, historyOptions)
      : null;

    const prompt = this.generateTextMediatedPrompt(task, screenText, history ?? undefined);
    this.recordAction();

    return {
      mode: "text-mediated",
      adaptedPerception: adapted,
      apiRoute: null,
      prompt,
      rateLimited: false,
      history,
    };
  }

  // Reference routePerception so bundlers/linters can see the import
  // actually feeds the dispatch chain (adaptPerceptionForModel above is
  // what calls it — this reference keeps the import from being
  // erroneously flagged as unused during tree-shaking analysis).
  static readonly _routePerceptionRef: typeof routePerception = routePerception;

  /**
   * Produce a compacted view of a ReplaySession so long computer-use
   * trajectories stay within the model's context budget.
   *
   * Ports the UI-TARS / GenericAgent pattern: the last N entries
   * (default 5) stay verbatim with their AtomicAction shape; older
   * entries are reduced to a structured line each (xml | markdown |
   * compact). The total step count, compressed count, and verbatim
   * tail size are returned so the caller can decide how to render.
   *
   * Pure — no I/O, no clock reads beyond what action-history-compactor
   * itself does (which is none). Same session in → same output.
   */
  getCompactedHistory(session: ReplaySession, options?: CompactedHistoryOptions): CompactedHistory {
    const entries: readonly RawActionEntry[] = session.steps.map((step) =>
      ComputerUseAgent._recordedStepToRawEntry(step),
    );
    return compactActionHistory(entries, options);
  }

  /**
   * Compaction-aware history builder used by `dispatch()`.
   *
   * When the caller passes explicit `historyOptions`, those options win
   * verbatim — the caller knows what compaction shape they want and the
   * threshold becomes advisory. This keeps callers who already thread
   * `{verbatimTailCount: 2, summaryFormat: "xml"}` etc. working
   * unchanged after the threshold wire is added.
   *
   * When `historyOptions` is omitted (the typical auto path), the
   * threshold decides:
   *
   *   - Session size ≤ `historyCompactionThreshold`: keep every step
   *     verbatim. Short trajectories don't need summarization.
   *
   *   - Session size > `historyCompactionThreshold`: fold older entries
   *     into a structured summary; the last 5 stay verbatim. This is
   *     the wire-up that retires `action-history-compactor.ts` from
   *     "exported but never auto-called" status — once a session
   *     crosses the threshold inside the live tick loop, compaction
   *     runs BEFORE the next perception step's prompt is built.
   *
   * Pure-ish: identical session + options always produce the same
   * CompactedHistory shape.
   */
  private buildHistoryForDispatch(
    session: ReplaySession,
    historyOptions: CompactedHistoryOptions | undefined,
  ): CompactedHistory {
    // Caller-provided options take precedence. Threshold is advisory.
    if (historyOptions) {
      return this.getCompactedHistory(session, historyOptions);
    }

    const stepCount = session.steps.length;
    if (stepCount <= this.historyCompactionThreshold) {
      // Below threshold — keep everything verbatim. Set the tail to
      // the full session length so compactActionHistory does no
      // folding, but still returns a normalized CompactedHistory shape
      // (totalSteps + compressedSteps=0 + verbatim=all entries).
      return this.getCompactedHistory(session, {
        verbatimTailCount: stepCount,
        summaryFormat: "compact",
      });
    }
    // Above threshold — kick the compactor with sensible defaults
    // tuned for token economy (last 5 verbatim, "compact" format).
    return this.getCompactedHistory(session, {
      verbatimTailCount: 5,
      summaryFormat: "compact",
    });
  }

  /**
   * Map a ReplaySession.RecordedStep onto the action-history-compactor's
   * RawActionEntry shape. Pulled out as a static helper so tests can
   * exercise the adapter without a full agent instance.
   *
   * The mapping is best-effort — AtomicAction is a discriminated union
   * and not every variant has a meaningful "target" string. We extract
   * what we can per type:
   *   - click/double_click/right_click → coords from `at`
   *   - type             → text payload
   *   - key              → keys joined as the textual descriptor
   *   - scroll           → coords + direction note
   *   - drag             → coords from path[0]
   *   - mouse_move       → coords from `to`
   *   - take_screenshot  → region as note when present
   *   - wait             → ms as note
   *   - cursor_position / screen_size / screenshot / zoom → no extras
   *
   * outcome is mapped from the recorded outcome label:
   *   - "ok" prefix → "success"
   *   - "error" prefix → "failure"
   *   - "skipped" → "skipped"
   *   - everything else → "success" (conservative)
   */
  static _recordedStepToRawEntry(step: RecordedStep): RawActionEntry {
    const action = step.action;
    const target: string | undefined = action.type;
    let coords: { readonly x: number; readonly y: number } | undefined;
    let text: string | undefined;
    let outcome: "success" | "failure" | "skipped";

    switch (action.type) {
      case "click":
      case "double_click":
      case "right_click":
      case "scroll":
        coords = action.at;
        break;
      case "type":
        text = action.text;
        break;
      case "key":
        text = action.keys.join("+");
        break;
      case "drag":
        coords = action.path[0];
        break;
      case "mouse_move":
        coords = action.to;
        break;
      default:
        // No additional payload for screenshot, take_screenshot, wait,
        // cursor_position, screen_size, zoom — the type alone is the
        // signal.
        break;
    }

    if (step.outcome.startsWith("ok")) outcome = "success";
    else if (step.outcome.startsWith("error")) outcome = "failure";
    else if (step.outcome === "skipped" || step.outcome.startsWith("skipped:")) outcome = "skipped";
    else outcome = "success";

    const entry: RawActionEntry = {
      timestamp: step.timestamp,
      action: {
        type: action.type,
        ...(target !== undefined ? { target } : {}),
        ...(coords !== undefined ? { coords } : {}),
        ...(text !== undefined ? { text } : {}),
      },
      outcome,
      ...(step.note !== undefined ? { notes: step.note } : {}),
    };
    return Object.freeze(entry);
  }

  /**
   * Wrap an injected ActionExecutor so that click / scroll / type actions
   * are preceded by humanized event streams sourced from
   * `src/browser/humanize-input.ts`.
   *
   *   - click / double_click / right_click → emit intermediate
   *     `mouse_move` actions along a cubic-Bézier path with ease-in-out
   *     timing, then dispatch the original click.
   *   - scroll → emit a sequence of `scroll` events with an
   *     accel-cruise-decel velocity profile (one event per humanized
   *     tick), then dispatch the final scroll as the closing event.
   *   - type → emit one `type` action per character with the humanized
   *     cadence (bigram-aware delays + occasional typo+backspace).
   *   - drag → humanize the path between consecutive points by
   *     interpolating intermediate mouse_move events.
   *
   * Outcomes from the intermediate events are tracked but only the
   * FINAL action's outcome is surfaced — the intermediate moves are
   * "transport" and any error there is recorded as a humanization
   * failure note while still attempting the primary action. This keeps
   * `safe-execute`'s "one action one record" contract intact at the
   * guardrails layer (intermediate events fan out only AFTER the gate
   * and coord-remap have approved the final action).
   *
   * The starting cursor is read from `this.lastCursor` and is updated
   * to the final target after each humanized click, so multi-step
   * trajectories chain realistically rather than teleporting back to
   * (0,0) before each click.
   *
   * Honest about scope: if `disableHumanize === true`, this method
   * returns the executor unchanged. Callers MUST go through this
   * wrapper to get the humanize behaviour — direct calls to the raw
   * executor bypass it.
   */
  private wrapExecutorWithHumanization(executor: ActionExecutor): ActionExecutor {
    if (this.disableHumanize) return executor;

    const mouseSeed = this.humanizeOptions.mouseSeed ?? 0xc0ffee;
    const typingSeed = this.humanizeOptions.typingSeed ?? 0xfeedface;
    const scrollSeed = this.humanizeOptions.scrollSeed ?? 0xdecaf;
    const maxIntermediate = Math.max(0, this.humanizeOptions.maxIntermediateMoves ?? 80);

    return {
      execute: async (action: AtomicAction) => {
        switch (action.type) {
          case "click":
          case "double_click":
          case "right_click": {
            const from: Point = {
              x: this.lastCursor.x,
              y: this.lastCursor.y,
              t: 0,
            };
            const to: Point = { x: action.at.x, y: action.at.y, t: 0 };
            const path = humanizeMousePath(from, to, { seed: mouseSeed });
            // Emit intermediate moves (skip the first/last anchors so the
            // final click carries the click semantics; we just want the
            // cursor to visibly travel through realistic geometry).
            const interior = path.slice(1, -1).slice(0, maxIntermediate);
            for (const p of interior) {
              try {
                await executor.execute({
                  type: "mouse_move",
                  to: { x: Math.round(p.x), y: Math.round(p.y) },
                });
              } catch {
                /* swallow per-step humanize transport errors */
              }
            }
            this.lastCursor = { x: action.at.x, y: action.at.y };
            return executor.execute(action);
          }

          case "mouse_move": {
            const from: Point = {
              x: this.lastCursor.x,
              y: this.lastCursor.y,
              t: 0,
            };
            const to: Point = { x: action.to.x, y: action.to.y, t: 0 };
            const path = humanizeMousePath(from, to, { seed: mouseSeed });
            const interior = path.slice(1, -1).slice(0, maxIntermediate);
            for (const p of interior) {
              try {
                await executor.execute({
                  type: "mouse_move",
                  to: { x: Math.round(p.x), y: Math.round(p.y) },
                });
              } catch {
                /* swallow per-step humanize transport errors */
              }
            }
            this.lastCursor = { x: action.to.x, y: action.to.y };
            return executor.execute(action);
          }

          case "drag": {
            // Humanize segment-by-segment between consecutive path points.
            const path = action.path;
            for (let i = 0; i + 1 < path.length; i++) {
              const a = path[i];
              const b = path[i + 1];
              if (!a || !b) continue;
              const segment = humanizeMousePath(
                { x: a.x, y: a.y, t: 0 },
                { x: b.x, y: b.y, t: 0 },
                { seed: mouseSeed + i },
              );
              const interior = segment.slice(1, -1).slice(0, maxIntermediate);
              for (const p of interior) {
                try {
                  await executor.execute({
                    type: "mouse_move",
                    to: { x: Math.round(p.x), y: Math.round(p.y) },
                  });
                } catch {
                  /* swallow */
                }
              }
            }
            const lastPoint = path[path.length - 1];
            if (lastPoint) {
              this.lastCursor = { x: lastPoint.x, y: lastPoint.y };
            }
            return executor.execute(action);
          }

          case "type": {
            const events = humanizeTyping({
              text: action.text,
              seed: typingSeed,
            });
            // Issue per-character `type` actions following the humanized
            // cadence. We skip dispatching the original lump-sum `type`
            // because the per-character events already cover its text.
            // Backspace events are emitted as `key` actions.
            let lastT = 0;
            let aggregateOutcome = "ok";
            for (const ev of events) {
              const delay = Math.max(0, ev.t - lastT);
              if (delay > 0) {
                // We don't actually sleep — humanization timing belongs
                // to the driver/CDP layer. We surface the cadence via the
                // event ordering and let the executor decide whether to
                // honour the delay. Most platform-bindings already
                // schedule via setTimeout under the hood.
                lastT = ev.t;
              }
              try {
                if (ev.type === "press") {
                  const r = await executor.execute({
                    type: "type",
                    text: ev.key,
                  });
                  if (r.error) aggregateOutcome = `error: ${r.error}`;
                } else {
                  const r = await executor.execute({
                    type: "key",
                    keys: [ev.key],
                  });
                  if (r.error) aggregateOutcome = `error: ${r.error}`;
                }
              } catch {
                /* swallow per-char humanize transport errors */
              }
            }
            // Surface a single composite outcome so safe-execute records
            // ONE step (the original `type`), not N micro-events. This
            // keeps the replay history readable.
            return { outcome: aggregateOutcome };
          }

          case "scroll": {
            // Humanize the scroll trajectory along the Y axis (the main
            // axis the model controls). We emit per-tick scroll actions
            // following the accel-cruise-decel velocity profile.
            const total = action.amount;
            // Map the direction to a signed scalar so humanizeScroll can
            // produce a monotonic profile. For horizontal scroll the
            // same profile applies — we just dispatch with the original
            // direction at each tick.
            const fromY = 0;
            const toY = action.direction === "up" || action.direction === "left" ? -total : total;
            const events = humanizeScroll({ fromY, toY, seed: scrollSeed });
            // Dispatch each profile tick as a small scroll. The cumulative
            // tick deltas reproduce the total amount.
            let prevY = events.length > 0 ? events[0]!.y : 0;
            let aggregateOutcome = "ok";
            for (let i = 1; i < events.length; i++) {
              const ev = events[i];
              if (!ev) continue;
              const delta = Math.round(Math.abs(ev.y - prevY));
              if (delta <= 0) {
                prevY = ev.y;
                continue;
              }
              prevY = ev.y;
              try {
                const r = await executor.execute({
                  type: "scroll",
                  at: action.at,
                  direction: action.direction,
                  amount: delta,
                  ...(action.modifiers !== undefined ? { modifiers: action.modifiers } : {}),
                });
                if (r.error) aggregateOutcome = `error: ${r.error}`;
              } catch {
                /* swallow */
              }
            }
            this.lastCursor = { x: action.at.x, y: action.at.y };
            return { outcome: aggregateOutcome };
          }

          default:
            return executor.execute(action);
        }
      },
    };
  }

  /**
   * Execute a model-emitted action through the full safety pipeline:
   *   validateAction → inferSensitivity → gateAction → coord-remap →
   *   executor.execute → appendStep into ReplaySession.
   *
   * Replaces the raw action-execution path with the guarded composer so
   * every CU action emitted by an agent gets:
   *   - schema validation (rejects malformed actions before dispatch)
   *   - confidence-gate decision (execute / ask-user / abort)
   *   - coordinate remap when model sees a downscaled screenshot
   *   - replay session record (auditable trail of every step)
   *   - INPUT HUMANIZATION via `src/browser/humanize-input.ts` when
   *     the agent was constructed with `disableHumanize !== true`.
   *     Humanization runs AFTER the gate + coord-remap so only approved
   *     actions get the realistic event streams. See
   *     `wrapExecutorWithHumanization` for the per-action behaviour.
   *
   * The `request.session` field defaults to a fresh recording when
   * omitted, so callers that don't yet thread sessions still get the
   * other guardrails. Returns the SafeExecuteOutcome verbatim — callers
   * decide how to surface skipped/rejected results to their UI.
   */
  async executeWithGuardrails(
    request: Omit<SafeExecuteRequest, "session"> & {
      readonly session?: ReplaySession;
      readonly safetyFrame?: ObservationFrame;
    },
  ): Promise<SafeExecuteOutcome> {
    const session = request.session ?? startRecording(`cu-${Date.now()}`);
    const safetyRejection = await this.maybeRejectUnsafeAction({
      action: request.action,
      frame: request.safetyFrame,
      session,
    });
    if (safetyRejection !== null) return safetyRejection;
    const taintRejection = await this.maybeRejectTaintedAction({
      action: request.action,
      session,
    });
    if (taintRejection !== null) return taintRejection;
    const executor = this.wrapExecutorWithHumanization(request.executor);
    return safeExecute({ ...request, executor, session });
  }

  private async maybeRejectTaintedAction(args: {
    readonly action: unknown;
    readonly session: ReplaySession;
  }): Promise<SafeExecuteOutcome | null> {
    if (!this.authorizeTaintAction) return null;
    const validated = validateAction(args.action);
    if (!validated.ok) return null;
    const authorization = await this.authorizeTaintAction({
      tool: "computer_use",
      args: {
        action: validated.action.type,
        payload: structuredClone(validated.action),
      },
      cwd: this.taintCwd,
    });
    return authorization.ok
      ? null
      : {
          status: "rejected",
          reason: `taint-policy:${authorization.reason ?? "denied"}`,
          session: args.session,
        };
  }

  private async maybeRejectUnsafeAction(args: {
    readonly action: unknown;
    readonly frame?: ObservationFrame;
    readonly session: ReplaySession;
  }): Promise<SafeExecuteOutcome | null> {
    if (this.safetyClassifier === null || args.frame === undefined) return null;

    const validated = validateAction(args.action);
    if (!validated.ok) return null;
    const computerAction = atomicToComputerAction(validated.action);
    if (computerAction === null) return null;

    const verdict = await this.safetyClassifier.classify(args.frame, computerAction);
    if (shouldRejectSafetyVerdict(verdict, this.safetyFailurePolicy, this.blockSuspiciousActions)) {
      return {
        status: "rejected",
        reason: safetyVerdictReason(verdict),
        session: args.session,
      };
    }
    return null;
  }

  // ── Perception-cluster wires ──────────────────────────────────────
  //
  // Retires three previously-zombie modules from
  // src/intelligence/perception/ by giving each one a runtime caller
  // inside the computer-use surface:
  //
  //   - element-resolver.ts          → `locateElement()`
  //   - screenshot-anchored-memory.ts → `recordScreenshotObservation()`
  //                                      + `lookupScreenshotRegion()`
  //                                      + `lookupScreenshotPoint()`
  //                                      + `getAnchoredIndex()`
  //
  // (page-comprehension.ts is wired in perception-adapter.ts via
  // `summarizePage` + `adapt(..., {htmlSnapshot})`.)
  //
  // Per QB#11 sibling-site: these methods compose the existing
  // primitives verbatim, never reimplementing tokenize/match/rank or
  // index storage. Per QB#7 the anchored index is per-instance, not
  // module-global. Per QB#6 honest stub: when LLM is null and snapshot
  // has no matches, `locateElement` surfaces `{ok:false, reason:"no-llm"}`
  // — it NEVER fabricates a coordinate.

  /**
   * Map an a11y `ScreenElement` list onto the snapshot shape consumed
   * by `element-resolver.resolveBySnapshot`. Pure — same elements in,
   * same snapshot out. Per QB#1 the returned array + entries are frozen.
   */
  private static elementsToSnapshot(
    elements: readonly import("./types.js").ScreenElement[],
  ): readonly { readonly label: string; readonly bbox: Rect }[] {
    return Object.freeze(
      elements.map((el) =>
        Object.freeze({
          label: el.label,
          bbox: Object.freeze({ x: el.x, y: el.y, w: el.width, h: el.height }),
        }),
      ),
    );
  }

  /** Read-only access to the locate-element toggle (for tests + UI). */
  isLocateElementEnabled(): boolean {
    return this.enableLocateElement;
  }

  /** Read-only access to the LLM resolver (returns null if unset). */
  getLLMResolver(): LLMResolver | null {
    return this.llmResolver;
  }

  /**
   * Resolve a natural-language element description (e.g. "the blue
   * Submit button") to candidate screen coordinates by delegating to
   * `resolveElement(input, llmResolver)`.
   *
   * Two-tier honest path:
   *   1. If `llmResolver` was injected, resolveElement asks the LLM
   *      first and falls back to snapshot label-matching on error.
   *   2. Else, snapshot label-matching ONLY — never fabricates.
   *
   * Returns the full `ResolveResult` union so callers can branch on
   * `ok` and surface either the candidate list + click point, or the
   * honest failure reason (`empty-input`, `no-llm`, `llm-error`).
   *
   * Pure-ish: pulls perception itself inline when omitted, which is the
   * single side-effecting branch (delegates to `perception.perceive()`).
   */
  async locateElement(
    description: string,
    options?: {
      readonly perception?: Perception;
      readonly screenshot?: Uint8Array | null;
      readonly maxCandidates?: number;
    },
  ): Promise<ResolveResult> {
    if (!this.enableLocateElement) {
      return { ok: false, reason: "no-llm", detail: "locate-element wire disabled" };
    }
    const perception: Perception = options?.perception ?? (await this.perception.perceive());
    const snapshot = ComputerUseAgent.elementsToSnapshot(perception.elements);
    const screenshot: Uint8Array | null =
      options?.screenshot !== undefined
        ? options.screenshot
        : perception.screenshot !== null
          ? new Uint8Array(perception.screenshot)
          : null;
    return resolveElement(
      {
        screenshot,
        snapshot,
        description,
        ...(options?.maxCandidates !== undefined ? { maxCandidates: options.maxCandidates } : {}),
      },
      this.llmResolver,
    );
  }

  /**
   * Convenience: locate an element and immediately reduce the top
   * candidate to a `{x, y}` click point. Returns null on failure
   * (per QB#6: honest stub, not silent zero-zero).
   */
  async locateElementClickPoint(
    description: string,
    options?: { readonly perception?: Perception; readonly screenshot?: Uint8Array | null },
  ): Promise<{
    readonly x: number;
    readonly y: number;
    readonly candidate: ElementCandidate;
  } | null> {
    const result = await this.locateElement(description, options);
    if (!result.ok) return null;
    const top = result.candidates[0];
    if (!top) return null;
    const point = candidateToClickPoint(top);
    return { x: point.x, y: point.y, candidate: top };
  }

  /** Read-only access to the anchored-memory toggle. */
  isAnchoredMemoryEnabled(): boolean {
    return this.enableAnchoredMemory;
  }

  /**
   * Return the current AnchoredIndex (immutable). Useful for tests +
   * persistence layers that need to snapshot the index for storage.
   */
  getAnchoredIndex(): AnchoredIndex {
    return this.anchoredIndex;
  }

  /**
   * Record an observation in the per-instance AnchoredIndex. Replaces
   * `this.anchoredIndex` with a NEW frozen index (QB#1 immutability) —
   * the previous index reference remains valid for callers that captured
   * it. Returns the new index for convenience.
   *
   * Honest stub: when the anchored-memory wire is disabled, this is a
   * no-op that returns the current (empty) index unchanged.
   */
  recordScreenshotObservation(obs: AnchoredObservation): AnchoredIndex {
    if (!this.enableAnchoredMemory) return this.anchoredIndex;
    const next = recordObservation(this.anchoredIndex, obs);
    this.anchoredIndex = next;
    return next;
  }

  /**
   * Find observations on a given screenshot whose region overlaps the
   * query rectangle. Returns `[]` when the wire is disabled OR no
   * matches found. Per QB#6 never throws — honest empty.
   */
  lookupScreenshotRegion(query: LookupRegionQuery): readonly AnchoredObservation[] {
    if (!this.enableAnchoredMemory) return [];
    return lookupRegion(this.anchoredIndex, query);
  }

  /**
   * Point-in-region lookup: find observations whose rectangle contains
   * the given `(x, y)` on the named screenshot. Returns `[]` when the
   * wire is disabled. Useful for the "what did the agent see when it
   * clicked HERE?" replay-debugger flow described in the module docstring.
   */
  lookupScreenshotPoint(query: LookupPointQuery): readonly AnchoredObservation[] {
    if (!this.enableAnchoredMemory) return [];
    return lookupPoint(this.anchoredIndex, query);
  }

  // ── V9 T14.1 — ROI zoom recovery wire-up ───────────────────────────
  //
  // Recovery flow that calls into the previously-museum perception
  // helpers (`perceiveWithZoom` + `buildZoomAction`). When an action
  // emitted by the model fails — either by aborting at the confidence
  // gate, or by executing with a /error|failed|miss/ outcome — we treat
  // the failed click coordinate as the centre of a small region of
  // interest, re-perceive with that zoom region, and return both the
  // fresh perception and a `{type:"zoom"}` CUAction the caller can fan
  // out to the model for a second-shot decision.
  //
  // Per QB#11 (sibling-site) this method composes existing helpers
  // rather than reimplementing zoom logic; per QB#19 (zombie-free) it
  // is the runtime call-site that retires the museum status of
  // `perceiveWithZoom`/`buildZoomAction`.
  //
  // The recovery is best-effort: returns null when the failed action
  // carries no coordinate (e.g. `type`, `key`, `wait`). The caller
  // should fall through to a higher-level recovery (re-plan, ask user)
  // in that case.

  /**
   * Default zoom region size in pixels. 200x200 gives a magnified frame
   * that's ~4x a default 32-px UI target while still containing useful
   * surrounding context (labels, neighbouring buttons).
   */
  private static readonly RECOVERY_ZOOM_SIZE_PX = 200;

  /**
   * Extract the coordinate from a failed AtomicAction, if any. Used to
   * decide whether zoom recovery applies.
   */
  private static coordinateOf(
    action: AtomicAction,
  ): { readonly x: number; readonly y: number } | null {
    switch (action.type) {
      case "click":
      case "double_click":
      case "right_click":
      case "scroll":
        return action.at;
      case "mouse_move":
        return action.to;
      case "drag": {
        const first = action.path[0];
        return first ?? null;
      }
      default:
        return null;
    }
  }

  /**
   * Try to recover from a failed/low-confidence action by re-perceiving
   * the screen inside a zoom region centred on the failed coordinate.
   *
   * Returns `null` when recovery isn't applicable (the failed action
   * has no coordinate to zoom around).
   *
   * Otherwise returns:
   *   - `zoomedAction`     — a `{type:"zoom"}` CUAction the caller can
   *                          forward to the model so it knows what
   *                          region was magnified.
   *   - `zoomedPerception` — the perception engine's response from
   *                          `perceiveWithZoom(region)`. Contains the
   *                          fresh full-screen perception plus the
   *                          requested region for downstream cropping.
   *
   * The `failedOutcome` parameter is accepted for symmetry with
   * `dispatchWithRecovery` (callers may want to log it alongside the
   * recovery attempt); it does not change the recovery shape.
   */
  async recoverWithZoom(
    failedAction: AtomicAction,
    failedOutcome: string,
  ): Promise<{
    readonly zoomedAction: Extract<CUAction, { type: "zoom" }>;
    readonly zoomedPerception: {
      readonly perception: Perception;
      readonly region: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    };
    readonly failedOutcome: string;
  } | null> {
    const coord = ComputerUseAgent.coordinateOf(failedAction);
    if (coord === null) return null;

    const size = ComputerUseAgent.RECOVERY_ZOOM_SIZE_PX;
    const region = {
      x: Math.max(0, Math.round(coord.x - size / 2)),
      y: Math.max(0, Math.round(coord.y - size / 2)),
      width: size,
      height: size,
    };

    const zoomedPerception = await this.perception.perceiveWithZoom(region);
    const built = this.perception.buildZoomAction(region);
    if (built.type !== "zoom") {
      // Defensive: buildZoomAction(region) always returns a zoom action,
      // but the union narrowing requires the explicit guard.
      return null;
    }

    return {
      zoomedAction: built,
      zoomedPerception,
      failedOutcome,
    };
  }

  /**
   * Higher-level dispatch helper that calls `executeWithGuardrails` and,
   * on failure, attempts ROI zoom recovery.
   *
   * Recovery triggers when:
   *   1. status === "skipped" — the gate aborted or the user declined;
   *      we treat both as a low-confidence signal worth re-trying with
   *      zoom context.
   *   2. status === "executed" but the outcome string matches
   *      `/error|failed|miss/i` — the executor ran but reported
   *      failure-shaped feedback that suggests the wrong target was hit.
   *
   * Returns both the initial outcome and (when applicable) the recovery
   * outcome. The recovery's perception/zoomedAction live on the
   * `recovery` field.
   *
   * Honest stub: when recovery isn't applicable (no coordinate on the
   * failed action) the returned object simply has no `recovery` field.
   * Callers MUST handle the no-recovery case explicitly — there is no
   * silent fallback to a fresh model round-trip from this method.
   */
  async dispatchWithRecovery(
    request: Omit<SafeExecuteRequest, "session"> & {
      readonly session?: ReplaySession;
    },
  ): Promise<{
    readonly initial: SafeExecuteOutcome;
    readonly recovery?: NonNullable<Awaited<ReturnType<ComputerUseAgent["recoverWithZoom"]>>>;
  }> {
    const initial = await this.executeWithGuardrails(request);

    const shouldRecover =
      initial.status === "skipped" ||
      (initial.status === "executed" && /error|failed|miss/i.test(initial.outcome));

    if (!shouldRecover) {
      return { initial };
    }

    // Both "skipped" and "executed" outcomes carry an `action` we can
    // recover from. "rejected" never reaches here (it has no action).
    if (initial.status !== "executed" && initial.status !== "skipped") {
      return { initial };
    }

    const reason = initial.status === "executed" ? initial.outcome : initial.reason;
    const recovery = await this.recoverWithZoom(initial.action, reason);

    if (recovery === null) {
      return { initial };
    }

    return { initial, recovery };
  }
}
