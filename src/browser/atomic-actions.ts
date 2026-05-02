/**
 * Atomic browser actions — the smallest typed primitives an agent can
 * compose into a browse loop. Modeled on browser-use's atomic-action
 * vocabulary so a planner / agentic loop can emit shape-stable steps
 * regardless of which driver runs underneath (CDP, Playwright, etc.).
 *
 * Stand-alone for testing: this module owns the AtomicAction union +
 * a runner that defers every actual side effect to an injected driver.
 * The existing src/browser/agentic-browser.ts can plug this in by
 * mapping its `BrowsePlanStep` to `AtomicAction` and reusing
 * `runAtomicAction` for dispatch.
 *
 * QUALITY BARS
 *   - QB#1 immutable value types: every union variant + result is `readonly`
 *   - QB#6 honest stub: `runAtomicAction` always returns
 *     `{ ok: false, error }` rather than throwing or silently
 *     succeeding. Driver errors are caught and folded into `error`.
 *   - QB#7 per-call state: no module-level state. The driver is passed
 *     per call.
 *   - QB#11 sibling-site scan: this module ONLY defines the action
 *     vocabulary + dispatch. It does not duplicate driver logic — that
 *     stays in chrome-bridge / agentic-browser.
 *   - QB#13 env guard: zero `process.env` reads.
 *
 * SECURITY: this file does not navigate or click — it only dispatches
 * to the injected driver. URL guards, content quarantine, and trifecta
 * gates remain the agentic-browser orchestrator's responsibility.
 */

// ── Action variants ──────────────────────────────────────────────────────

export interface ClickElementAction {
  readonly type: "click_element";
  readonly selector: string;
}

export interface InputTextAction {
  readonly type: "input_text";
  readonly selector: string;
  readonly text: string;
  readonly clear?: boolean;
}

export interface ScrollAction {
  readonly type: "scroll";
  readonly direction: "up" | "down" | "top" | "bottom";
  readonly pixels?: number;
}

export interface HoverAction {
  readonly type: "hover";
  readonly selector: string;
}

export interface SubmitAction {
  readonly type: "submit";
  readonly selector: string;
}

export interface NavigateAction {
  readonly type: "navigate";
  readonly url: string;
}

export interface ExtractTextAction {
  readonly type: "extract_text";
  readonly selector?: string;
}

export type BrowserAction =
  | ClickElementAction
  | InputTextAction
  | ScrollAction
  | HoverAction
  | SubmitAction
  | NavigateAction
  | ExtractTextAction;

/**
 * Round 63 merge from deleted src/browser/action-registry.ts: the
 * `terminatesSequence` flag marks actions that change the page out
 * from under a multi-step plan. Multi-tab orchestrators should abort
 * queued steps in the same plan after a terminating action lands.
 *
 * Built-in policy:
 *   - navigate: ALWAYS terminates (it loads a new document)
 *   - submit:   USUALLY terminates (form submit triggers nav)
 *   - others:   non-terminating by default, but callers can override
 *               via the optional `terminatesSequence` field on any
 *               variant when a click is known to navigate (e.g.
 *               clicking a link).
 */
export function actionTerminatesSequence(action: BrowserAction): boolean {
  if (action.type === "navigate") return true;
  if (action.type === "submit") return true;
  // Allow per-action override (e.g. a click that's known to cause nav).
  const ext = action as BrowserAction & { readonly terminatesSequence?: boolean };
  return ext.terminatesSequence === true;
}

/**
 * Round 63 merge from deleted src/browser/action-registry.ts: optional
 * domain glob list scoping when an action is suggested to the LLM.
 *
 * Returns true if `currentUrl` matches at least one glob, OR if the
 * action declares no globs (default scope = all domains). Glob syntax
 * is minimal: `*` matches any sequence, anchored to the URL host. So
 * `*.github.com` matches `https://api.github.com/...` but NOT
 * `https://example.com/`.
 */
export function actionAppliesToUrl(action: BrowserAction, currentUrl: string): boolean {
  const ext = action as BrowserAction & { readonly domainGlobs?: readonly string[] };
  if (!ext.domainGlobs || ext.domainGlobs.length === 0) return true;
  let host: string;
  try {
    host = new URL(currentUrl).hostname;
  } catch {
    return false; // unparseable URL — refuse rather than allow
  }
  for (const glob of ext.domainGlobs) {
    const re = new RegExp(
      "^" + glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$",
    );
    if (re.test(host)) return true;
  }
  return false;
}

// ── Result shape (uniform across all variants) ───────────────────────────

export interface BrowserActionOk {
  readonly ok: true;
  readonly screenshot?: string;
  readonly dom?: string;
  readonly text?: string;
}

export interface BrowserActionErr {
  readonly ok: false;
  readonly error: string;
}

export type BrowserActionResult = BrowserActionOk | BrowserActionErr;

// ── Driver contract ──────────────────────────────────────────────────────

/**
 * Structural driver interface. Each method maps 1:1 to an action
 * variant. Drivers may also report a screenshot/DOM after each action;
 * these are surfaced into the result when present.
 */
export interface AtomicActionDriver {
  readonly clickElement: (selector: string) => Promise<DriverEffect>;
  readonly inputText: (selector: string, text: string, clear: boolean) => Promise<DriverEffect>;
  readonly scroll: (
    direction: ScrollAction["direction"],
    pixels: number | undefined,
  ) => Promise<DriverEffect>;
  readonly hover: (selector: string) => Promise<DriverEffect>;
  readonly submit: (selector: string) => Promise<DriverEffect>;
  readonly navigate: (url: string) => Promise<DriverEffect>;
  readonly extractText: (selector: string | undefined) => Promise<DriverEffect>;
}

export interface DriverEffect {
  readonly screenshot?: string;
  readonly dom?: string;
  readonly text?: string;
}

// ── Validation ──────────────────────────────────────────────────────────

function validate(action: BrowserAction): string | null {
  switch (action.type) {
    case "click_element":
    case "hover":
    case "submit":
      return action.selector.trim() === "" ? `${action.type}:empty-selector` : null;
    case "input_text":
      if (action.selector.trim() === "") return "input_text:empty-selector";
      return null;
    case "navigate":
      try {
        const u = new URL(action.url);
        if (u.protocol !== "http:" && u.protocol !== "https:") {
          return `navigate:invalid-protocol:${u.protocol}`;
        }
      } catch {
        return "navigate:invalid-url";
      }
      return null;
    case "scroll":
      if (action.pixels !== undefined && action.pixels < 0) {
        return "scroll:negative-pixels";
      }
      return null;
    case "extract_text":
      return null;
  }
}

// ── Dispatcher ──────────────────────────────────────────────────────────

const okResult = (effect: DriverEffect): BrowserActionOk => {
  const r: { -readonly [K in keyof BrowserActionOk]: BrowserActionOk[K] } = { ok: true };
  if (effect.screenshot !== undefined) r.screenshot = effect.screenshot;
  if (effect.dom !== undefined) r.dom = effect.dom;
  if (effect.text !== undefined) r.text = effect.text;
  return r as BrowserActionOk;
};

const errResult = (error: string): BrowserActionErr => ({ ok: false, error });

/**
 * Run a single atomic action through the driver. Catches every driver
 * error and folds it into a structured `BrowserActionErr` — callers
 * never need a try/catch.
 */
export async function runAtomicAction(
  driver: AtomicActionDriver,
  action: BrowserAction,
): Promise<BrowserActionResult> {
  const reason = validate(action);
  if (reason) return errResult(reason);

  try {
    switch (action.type) {
      case "click_element":
        return okResult(await driver.clickElement(action.selector));
      case "input_text":
        return okResult(
          await driver.inputText(action.selector, action.text, action.clear ?? false),
        );
      case "scroll":
        return okResult(await driver.scroll(action.direction, action.pixels));
      case "hover":
        return okResult(await driver.hover(action.selector));
      case "submit":
        return okResult(await driver.submit(action.selector));
      case "navigate":
        return okResult(await driver.navigate(action.url));
      case "extract_text":
        return okResult(await driver.extractText(action.selector));
    }
  } catch (e) {
    return errResult(`driver-error:${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Run a sequence of actions, halting on the first failure. Returns the
 * collected results in order. Caller decides whether to retry.
 */
export async function runAtomicSequence(
  driver: AtomicActionDriver,
  actions: readonly BrowserAction[],
): Promise<readonly BrowserActionResult[]> {
  const results: BrowserActionResult[] = [];
  for (const a of actions) {
    const r = await runAtomicAction(driver, a);
    results.push(r);
    if (!r.ok) break;
  }
  return Object.freeze(results);
}

/** Enumerator of every supported action type. */
export const allBrowserActionTypes: readonly BrowserAction["type"][] = Object.freeze([
  "click_element",
  "input_text",
  "scroll",
  "hover",
  "submit",
  "navigate",
  "extract_text",
]);
