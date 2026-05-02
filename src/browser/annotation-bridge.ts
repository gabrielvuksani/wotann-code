/**
 * Browser annotation bridge — Codex / Antigravity / Cursor 3 Design Mode
 * convergent pattern. Round-63 competitor RE recommendation #1.
 *
 * The user points at a UI element in a live preview (iframe / tab /
 * remote browser) and types a free-form instruction like "move this
 * up" or "make this bolder". The annotation captures three things:
 *   1. WHERE — a CSS selector or bounding box pinning the element
 *   2. WHAT — the user's natural-language instruction
 *   3. CONTEXT — optional screenshot snippet (base64) + timestamp
 *
 * The agent consumes the annotated stream as actionable instructions:
 * `formatAnnotationsForAgent` renders the bag into a markdown block
 * that the runtime tool dispatcher can splice into the next prompt.
 *
 * QB#7 per-call state: AnnotationSession is per-instance, never
 * module-global. Tests construct fresh sessions; production code
 * threads them through.
 *
 * QB#3 honest stub: removeAnnotation returns false on unknown id;
 * no silent success. listAnnotations(unknownTab) returns [].
 *
 * QB#10 fail loud: addAnnotation rejects empty instruction text and
 * empty target — these are programmer errors, not data errors.
 *
 * QB#13 no process.env: timestamps come from Date.now()/toISOString,
 * id generation uses Math.random + ts (matches artifact-comments.ts
 * sibling-style).
 */

/**
 * Element pointer. Two flavors mirror how front-ends actually capture
 * a click:
 *   - selector: when the iframe DOM is same-origin so the host can
 *     compute a stable CSS path
 *   - bbox: when the iframe is cross-origin or rendered from a remote
 *     browser, the host falls back to absolute pixel coordinates of
 *     the click point + the rendered element's bounding rect.
 */
export type AnnotationTarget =
  | { readonly kind: "selector"; readonly selector: string }
  | {
      readonly kind: "bbox";
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    };

export interface BrowserAnnotation {
  readonly id: string;
  readonly tabId: string;
  readonly target: AnnotationTarget;
  /** Free-form user instruction. "move this up" / "bolder" / "more
   *  contrast" etc. Must be non-empty. */
  readonly instruction: string;
  /** Optional base64 PNG/JPEG of the element region. Hosts that don't
   *  capture screenshots leave this undefined. */
  readonly screenshot?: string;
  /** ISO 8601 string. */
  readonly timestamp: string;
}

/** Internal mutable bag — only the AnnotationSession touches it. The
 *  external surface returns frozen views (`readonly` arrays). */
interface SessionState {
  readonly annotationsByTab: Map<string, BrowserAnnotation[]>;
  readonly idIndex: Map<string, BrowserAnnotation>;
}

function newAnnotationId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `ann_${ts}_${rand}`;
}

/**
 * Per-tab annotation tracker. Each desktop window / agent session
 * constructs its own AnnotationSession instance. NEVER use a singleton
 * — that breaks QB#7 and the wave-tab isolation invariant.
 */
export class AnnotationSession {
  // QB#7: state is per-instance. Constructor returns a fresh bag.
  // No static fields, no module-level state.
  private readonly state: SessionState;

  constructor() {
    this.state = {
      annotationsByTab: new Map(),
      idIndex: new Map(),
    };
  }

  /**
   * Add an annotation. Returns the created annotation (with a fresh
   * id and timestamp). Throws on empty instruction or empty target —
   * those are programming errors, not user errors (QB#10 fail loud).
   */
  addAnnotation(input: {
    readonly tabId: string;
    readonly target: AnnotationTarget;
    readonly instruction: string;
    readonly screenshot?: string;
  }): BrowserAnnotation {
    if (input.tabId.length === 0) {
      throw new Error("annotation-bridge: tabId must be non-empty");
    }
    if (input.instruction.trim().length === 0) {
      throw new Error("annotation-bridge: instruction must be non-empty");
    }
    if (input.target.kind === "selector" && input.target.selector.length === 0) {
      throw new Error("annotation-bridge: selector target must be non-empty");
    }

    const annotation: BrowserAnnotation = {
      id: newAnnotationId(),
      tabId: input.tabId,
      target: input.target,
      instruction: input.instruction,
      ...(input.screenshot !== undefined ? { screenshot: input.screenshot } : {}),
      timestamp: new Date().toISOString(),
    };

    const existing = this.state.annotationsByTab.get(input.tabId) ?? [];
    this.state.annotationsByTab.set(input.tabId, [...existing, annotation]);
    this.state.idIndex.set(annotation.id, annotation);
    return annotation;
  }

  /**
   * Remove an annotation by id. Returns true on success, false if the
   * id is unknown. QB#3 honest stub: never silently succeed.
   */
  removeAnnotation(id: string): boolean {
    const found = this.state.idIndex.get(id);
    if (!found) return false;

    this.state.idIndex.delete(id);
    const tab = this.state.annotationsByTab.get(found.tabId);
    if (tab) {
      const next = tab.filter((a) => a.id !== id);
      if (next.length === 0) {
        this.state.annotationsByTab.delete(found.tabId);
      } else {
        this.state.annotationsByTab.set(found.tabId, next);
      }
    }
    return true;
  }

  /**
   * List all annotations on a tab, oldest first. Returns [] for
   * unknown tabs (QB#3 honest stub — no silent fallback).
   */
  listAnnotations(tabId: string): readonly BrowserAnnotation[] {
    const list = this.state.annotationsByTab.get(tabId) ?? [];
    return Object.freeze([...list]);
  }

  /** All annotations across every tab, oldest first. */
  listAll(): readonly BrowserAnnotation[] {
    const out: BrowserAnnotation[] = [];
    for (const list of this.state.annotationsByTab.values()) {
      for (const a of list) out.push(a);
    }
    out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return Object.freeze(out);
  }

  /**
   * Serialize to a JSON-safe snapshot. Hosts persist this to disk so
   * annotations survive process restart. The shape is intentionally
   * a plain object (no class instances) — round-trip via JSON.stringify
   * + JSON.parse works without a custom reviver.
   */
  serialize(): {
    readonly version: 1;
    readonly tabs: Readonly<Record<string, readonly BrowserAnnotation[]>>;
  } {
    const tabs: Record<string, readonly BrowserAnnotation[]> = {};
    for (const [tabId, list] of this.state.annotationsByTab.entries()) {
      tabs[tabId] = Object.freeze([...list]);
    }
    return { version: 1, tabs: Object.freeze(tabs) };
  }
}

/** Factory matching the chrome-bridge sibling pattern. */
export function createAnnotationSession(): AnnotationSession {
  return new AnnotationSession();
}

/**
 * Render annotations into a markdown block the agent can consume as
 * tool input. The format is intentionally compact — one bullet per
 * annotation, target rendered as the most-precise pointer available
 * (selector preferred over bbox).
 *
 * Empty input produces an empty string (not a header with no items)
 * so callers can splice safely without wrapping it in an `if` first.
 */
export function formatAnnotationsForAgent(annotations: readonly BrowserAnnotation[]): string {
  if (annotations.length === 0) return "";

  const lines: string[] = ["## User Annotations"];
  for (const a of annotations) {
    const targetStr =
      a.target.kind === "selector"
        ? `\`${a.target.selector}\``
        : `bbox(${a.target.x},${a.target.y},${a.target.w}x${a.target.h})`;
    lines.push(`- On element ${targetStr} (tab ${a.tabId}), user said: "${a.instruction}"`);
  }
  return lines.join("\n");
}
