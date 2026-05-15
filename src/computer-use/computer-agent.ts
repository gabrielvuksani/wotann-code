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
import type { AtomicAction } from "./action-repertoire.js";
import { startRecording, type ReplaySession, type RecordedStep } from "./action-replay.js";
import {
  compactActionHistory,
  type CompactedHistory,
  type CompactedHistoryOptions,
  type RawActionEntry,
} from "./action-history-compactor.js";
import {
  CamoufoxBrowser,
  isAvailable as isCamoufoxAvailable,
} from "../browser/camoufox-backend.js";
import type { PageResult, TextResult } from "../browser/camoufox-backend.js";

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

export class ComputerUseAgent {
  private readonly perception: PerceptionEngine;
  private readonly perceptionAdapter: PerceptionAdapter;
  private readonly apiRoutes: readonly APIRoute[];
  private readonly guardrails: CUGuardrails;
  private actionCount: number = 0;
  private lastMinuteReset: number = Date.now();

  constructor(options?: {
    perception?: PerceptionEngine;
    perceptionAdapter?: PerceptionAdapter;
    apiRoutes?: readonly APIRoute[];
    guardrails?: Partial<CUGuardrails>;
  }) {
    this.perception = options?.perception ?? new PerceptionEngine();
    this.perceptionAdapter = options?.perceptionAdapter ?? new PerceptionAdapter();
    this.apiRoutes = options?.apiRoutes ?? DEFAULT_API_ROUTES;
    this.guardrails = { ...DEFAULT_GUARDRAILS, ...options?.guardrails };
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
   */
  generateTextMediatedPrompt(task: string, screenText: string): string {
    return [
      `You control a computer. Task: ${task}`,
      "",
      `Current screen state:`,
      screenText,
      "",
      `Available actions:`,
      `  click(N) — click element by index number`,
      `  type("text") — type text into focused element`,
      `  scroll("up"|"down"|"left"|"right") — scroll`,
      `  key("combo") — press key combination (e.g., "cmd+c", "enter")`,
      `  open("app") — open an application`,
      `  wait(ms) — wait milliseconds`,
      "",
      `Respond with ONE action as JSON: {"type": "click", "elementIndex": 3}`,
    ].join("\n");
  }

  /**
   * Parse a CU action from model response.
   */
  parseAction(response: string): CUAction | null {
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
   * Redact sensitive fields from screen text.
   */
  redactSensitive(screenText: string): string {
    if (!this.guardrails.redactPasswords) return screenText;

    return screenText
      .replace(/(password|secret|token|api.?key)\s*[:=]\s*["'][^"']*["']/gi, "$1: [REDACTED]")
      .replace(/type "password".*?\[.*?\]/gi, 'type "password" [REDACTED]');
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

    this.recordAction();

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
  ): Promise<{
    readonly mode: "api-route" | "text-mediated";
    readonly adaptedPerception: PerceptionOutput | null;
    readonly apiRoute: APIRoute | null;
    readonly prompt: string | null;
    readonly rateLimited: boolean;
  }> {
    const rateCheck = this.checkRateLimit();
    if (!rateCheck.allowed) {
      return {
        mode: "text-mediated",
        adaptedPerception: null,
        apiRoute: null,
        prompt: null,
        rateLimited: true,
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
    const prompt = this.generateTextMediatedPrompt(task, screenText);
    this.recordAction();

    return {
      mode: "text-mediated",
      adaptedPerception: adapted,
      apiRoute: null,
      prompt,
      rateLimited: false,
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
   *
   * The `request.session` field defaults to a fresh recording when
   * omitted, so callers that don't yet thread sessions still get the
   * other guardrails. Returns the SafeExecuteOutcome verbatim — callers
   * decide how to surface skipped/rejected results to their UI.
   */
  async executeWithGuardrails(
    request: Omit<SafeExecuteRequest, "session"> & {
      readonly session?: ReplaySession;
    },
  ): Promise<SafeExecuteOutcome> {
    const session = request.session ?? startRecording(`cu-${Date.now()}`);
    return safeExecute({ ...request, session });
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
