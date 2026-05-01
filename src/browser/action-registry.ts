/**
 * ActionRegistry — typed, domain-filtered action catalog for the
 * browser agent.
 *
 * Port of research/browser-use/browser_use/tools/registry/views.py:13
 * (RegisteredAction). Adds two pieces of leverage WOTANN's existing
 * agentic-browser.ts doesn't have today:
 *
 *   1. domain glob filtering — actions can declare which sites they
 *      apply to (e.g. ["*.google.com", "www.bing.com"]). The registry's
 *      list({ url }) returns only actions whose domain matches the
 *      current page, so the LLM never sees inapplicable actions in its
 *      prompt and can't accidentally invoke them.
 *
 *   2. terminates_sequence flag — actions known to change the page
 *      (navigate, click-link, submit-form) abort any remaining queued
 *      actions in a multi-step plan. This prevents the model from
 *      fire-and-forgetting an entire batch when only the first item
 *      was meant to be tried.
 *
 * USAGE
 *
 *   const registry = new ActionRegistry();
 *   registry.register({
 *     name: "click_link",
 *     description: "Click a link by visible text or selector",
 *     paramSchema: z.object({ selector: z.string() }),
 *     terminatesSequence: true,
 *     run: async (params, ctx) => { ... }
 *   });
 *
 *   const actions = registry.list({ url: "https://docs.google.com/foo" });
 *   const promptText = registry.promptDescription({ url });
 *
 * QUALITY BARS
 *   - QB#3 — every Action has a typed paramSchema; no untyped any
 *   - QB#7 — registry instances are independent (no module-global)
 *   - Pure functions where possible; side effects only inside run()
 */

import type { ZodType } from "zod";

// ── Types ───────────────────────────────────────────────────

/**
 * A registered browser action. The agent picks one from registry.list()
 * and the runtime invokes its run() with params validated against
 * paramSchema.
 */
export interface RegisteredAction<TParams = unknown> {
  /** Action name as the LLM will reference it. Must be unique per registry. */
  readonly name: string;

  /**
   * One-sentence description for the LLM prompt. Should describe WHAT
   * the action does, not HOW (the prompt builder appends params).
   */
  readonly description: string;

  /** Zod schema for the action's parameters. */
  readonly paramSchema: ZodType<TParams>;

  /**
   * When true, the runtime aborts any remaining queued actions in the
   * current plan after this one completes — used for actions that
   * change the page state (navigate, click-link, submit-form).
   * Default: false.
   */
  readonly terminatesSequence?: boolean;

  /**
   * Optional domain glob list. When set, list({ url }) only returns
   * this action if the URL's hostname matches at least one glob.
   * Glob format: "*.google.com", "www.bing.com", "yahoo.*".
   * When omitted, the action is universal.
   */
  readonly domains?: readonly string[];

  /** The action implementation. Runtime is responsible for context. */
  readonly run: (params: TParams, ctx: ActionContext) => Promise<ActionResult>;
}

/**
 * Per-call execution context. Runtime fills these in; actions read
 * what they need.
 */
export interface ActionContext {
  /** Current page URL, if available. */
  readonly url?: string;
  /**
   * Open-ended bag for runtime-injected services (browser session,
   * file system, page-extraction LLM, etc.). Each action documents
   * its required ctx keys.
   */
  readonly services?: Readonly<Record<string, unknown>>;
}

/** Outcome of a single action execution. */
export interface ActionResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
  /**
   * Set by the runtime when terminatesSequence ran — informs the
   * planner to drop remaining queued actions.
   */
  readonly sequenceTerminated?: boolean;
}

export interface ListOptions {
  /**
   * Current page URL. When set, only actions whose domain glob matches
   * the URL's hostname are returned. When omitted, returns everything.
   */
  readonly url?: string;
}

export interface PromptOptions extends ListOptions {
  /** Header line for the prompt section. Defaults to "AVAILABLE ACTIONS:". */
  readonly header?: string;
}

// ── Implementation ──────────────────────────────────────────

export class ActionRegistry {
  private readonly actions = new Map<string, RegisteredAction<unknown>>();

  /**
   * Register an action. Throws if the name is already registered (no
   * silent overwrite — callers explicitly call unregister() if they
   * mean to replace).
   */
  register<TParams>(action: RegisteredAction<TParams>): void {
    if (this.actions.has(action.name)) {
      throw new Error(`ActionRegistry: action "${action.name}" already registered`);
    }
    this.actions.set(action.name, action as RegisteredAction<unknown>);
  }

  unregister(name: string): boolean {
    return this.actions.delete(name);
  }

  has(name: string): boolean {
    return this.actions.has(name);
  }

  get(name: string): RegisteredAction<unknown> | undefined {
    return this.actions.get(name);
  }

  /**
   * Number of registered actions (regardless of domain filtering).
   */
  size(): number {
    return this.actions.size;
  }

  /**
   * Return actions visible at the given URL. When `url` is omitted,
   * returns ALL registered actions (universal + domain-scoped).
   * Iteration order matches registration order.
   */
  list(options: ListOptions = {}): readonly RegisteredAction<unknown>[] {
    const url = options.url;
    const out: RegisteredAction<unknown>[] = [];
    for (const action of this.actions.values()) {
      if (!action.domains || action.domains.length === 0 || url === undefined) {
        if (action.domains && action.domains.length > 0 && url === undefined) {
          // Domain-scoped action without a URL context: skip — this is
          // the correct conservative answer per QB#3, since we can't
          // verify the action is applicable.
          continue;
        }
        out.push(action);
        continue;
      }
      const host = extractHost(url);
      if (host && action.domains.some((g) => matchDomainGlob(host, g))) {
        out.push(action);
      }
    }
    return out;
  }

  /**
   * Format the visible actions as an unstructured prompt block. The
   * format mirrors browser-use's prompt_description():
   *   "<name>: <description>. (param1=type, param2=type, ...)"
   * One action per line. Header configurable.
   */
  promptDescription(options: PromptOptions = {}): string {
    const header = options.header ?? "AVAILABLE ACTIONS:";
    const visible = this.list({ url: options.url });
    if (visible.length === 0) return `${header}\n  (none)`;
    const lines = [header];
    for (const action of visible) {
      lines.push(`  ${formatAction(action)}`);
    }
    return lines.join("\n");
  }
}

// ── Helpers ─────────────────────────────────────────────────

/**
 * Extract the hostname from a URL string. Returns null on parse error
 * so the caller can fall back to a universal-actions-only result.
 */
function extractHost(url: string): string | null {
  if (typeof url !== "string" || url.length === 0) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Match a hostname against a glob like "*.google.com", "www.bing.com",
 * "yahoo.*". Anchored at both ends — substring matches do not count
 * (e.g. "google.com" does NOT match "fakegoogle.com").
 */
export function matchDomainGlob(host: string, glob: string): boolean {
  if (typeof host !== "string" || typeof glob !== "string") return false;
  const h = host.toLowerCase();
  const g = glob.toLowerCase();
  if (!g.includes("*")) return h === g;
  // Convert glob to a strict-anchor regex. `*` -> `.+` (one or more
  // characters) — DNS-style wildcard, so "*.google.com" matches both
  // "docs.google.com" AND "a.b.google.com" (any subdomain depth).
  // "yahoo.*" matches "yahoo.co.uk" the same way. The leading/trailing
  // anchors prevent substring matches: "google.com" never matches
  // "fakegoogle.com" or "google.com.evil".
  const re = new RegExp(
    "^" +
      g
        .split(/(\*)/g)
        .map((part) => (part === "*" ? ".+" : escapeRegex(part)))
        .join("") +
      "$",
  );
  return re.test(h);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Render one action as a single prompt line. Inspects the Zod schema's
 * shape to enumerate top-level params with their inferred types.
 */
function formatAction(action: RegisteredAction<unknown>): string {
  const params = inspectZodTopLevel(action.paramSchema);
  if (params.length === 0) {
    return `${action.name}: ${action.description}`;
  }
  return `${action.name}: ${action.description}. (${params.join(", ")})`;
}

/**
 * Best-effort extraction of top-level keys from a Zod schema. Reads
 * the internal `_def` (Zod 4 layout: `_def.type === "object"`,
 * `_def.shape` is a property, child schemas have `_def.type` as a
 * lowercase string). Falls back to empty list for non-object schemas
 * or unrecognized internal layouts — never throws.
 */
function inspectZodTopLevel(schema: ZodType<unknown>): string[] {
  const def = (schema as { readonly _def?: { readonly type?: string; readonly shape?: unknown } })
    ._def;
  if (!def || typeof def !== "object") return [];
  if (def.type !== "object") return [];
  const shape = def.shape;
  if (!shape || typeof shape !== "object") return [];
  const out: string[] = [];
  for (const [key, val] of Object.entries(shape as Record<string, unknown>)) {
    out.push(`${key}=${inferZodTypeName(val)}`);
  }
  return out;
}

function inferZodTypeName(node: unknown): string {
  const def = (node as { readonly _def?: { readonly type?: string; readonly typeName?: string } })
    ._def;
  if (!def) return "unknown";
  // Zod 4 uses lowercase `type`; Zod 3 used `typeName` like "ZodString".
  const tn = def.type ?? def.typeName ?? "";
  switch (tn) {
    case "string":
    case "ZodString":
      return "string";
    case "number":
    case "ZodNumber":
      return "number";
    case "boolean":
    case "ZodBoolean":
      return "boolean";
    case "array":
    case "ZodArray":
      return "array";
    case "object":
    case "ZodObject":
      return "object";
    case "optional":
    case "default":
    case "ZodOptional":
    case "ZodDefault":
      return "optional";
    default:
      return "value";
  }
}
