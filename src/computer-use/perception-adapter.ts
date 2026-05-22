/**
 * Model-Universal Perception Adapter
 *
 * Adapts Computer Use perception output based on model capabilities:
 * - Frontier vision models (Claude, GPT, Gemini): raw screenshots + pixel coordinates
 * - Mid/small vision models (Gemma vision, Phi vision): Set-of-Mark screenshots + element indices
 * - Text-only models (Gemma 8B, Llama): accessibility tree text + element indices
 *
 * Every model gets the same action space. Only the perception format changes.
 */

import type { ScreenElement, Perception, ElementRef } from "./types.js";
import { comprehendPage, type PageSummary } from "../intelligence/perception/page-comprehension.js";
import { sanitizePerceptionForModelSync } from "./screenshot-redactor.js";

// ── Types ───────────────────────────────────────────────

export type ModelCapabilityTier = "frontier-vision" | "small-vision" | "text-only";

export interface ModelCapabilities {
  readonly vision?: boolean;
  readonly contextWindow?: number;
}

export interface PerceptionOutput {
  /** For vision models: screenshot buffer */
  readonly screenshot?: Buffer;
  /** For SoM models: screenshot with numbered labels overlaid */
  readonly annotatedScreenshot?: Buffer;
  /** For text models: structured text description */
  readonly textDescription?: string;
  /** Element list (always provided) */
  readonly elements: readonly ScreenElement[];
  /** Maximum elements to include (budget by context window) */
  readonly maxElements: number;
  /** How the model should reference elements */
  readonly referenceMode: "coordinate" | "index" | "label";
  /**
   * Structured browser/DOM summary derived from an HTML snapshot passed
   * via `adapt(perception, tier, ctx, { htmlSnapshot })`. Present only
   * when a snapshot was provided AND the page-comprehension wire is
   * enabled (see `PerceptionAdapterOptions.enablePageComprehension`).
   *
   * Honest stub: undefined when no snapshot was provided, never `null`
   * for "wired but empty" — empty pages still return a PageSummary with
   * zeroed counts so callers can distinguish "no input" from "no content".
   */
  readonly pageSummary?: PageSummary;
}

/** Tuning options for the PerceptionAdapter wire-ups. */
export interface PerceptionAdapterOptions {
  /**
   * Toggle the page-comprehension wire (default `true`). When `false`,
   * any `htmlSnapshot` passed to `adapt()` is ignored and `pageSummary`
   * is never populated. Use to disable for regression tests or callers
   * that pre-summarize externally.
   */
  readonly enablePageComprehension?: boolean;
}

/** Per-call inputs that augment the base perception payload. */
export interface AdaptExtras {
  /**
   * Raw HTML/DOM snapshot of the current page. When provided AND the
   * page-comprehension wire is enabled, the adapter calls
   * `comprehendPage(snapshot)` and attaches the typed `PageSummary` to
   * the output so the model gets a structured digest (title, nav, CTAs,
   * forms) alongside the a11y element list. Pure — never throws.
   */
  readonly htmlSnapshot?: string;
}

// ── Element Budget Thresholds ───────────────────────────

const ELEMENT_BUDGET_TIERS: readonly { readonly minContext: number; readonly budget: number }[] = [
  { minContext: 128_000, budget: 200 },
  { minContext: 32_000, budget: 100 },
  { minContext: 16_000, budget: 50 },
  { minContext: 8_000, budget: 30 },
  { minContext: 0, budget: 15 },
];

// ── Frontier Model Identifiers ──────────────────────────

const FRONTIER_VISION_MODELS: readonly string[] = [
  "claude-opus",
  "claude-sonnet",
  "gpt-5",
  "gpt-4",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
];

// ── Interactive Element Types (higher priority in pruning) ──

const INTERACTIVE_TYPES: ReadonlySet<string> = new Set([
  "button",
  "input",
  "link",
  "select",
  "checkbox",
]);

// ── Scoring Constants ───────────────────────────────────

const SCORE_FOCUSED = 100;
const SCORE_INTERACTIVE = 50;
const SCORE_ENABLED = 20;
const SCORE_HAS_LABEL = 10;

// ── Screen Region Thresholds ────────────────────────────

const REGION_TOP_Y = 200;
const REGION_BOTTOM_Y = 600;
const REGION_LEFT_X = 400;
const REGION_RIGHT_X = 800;

// ── Adapter ─────────────────────────────────────────────

export class PerceptionAdapter {
  /** Per-instance flag (QB#7) — module-level toggle would alias across
   *  adapters. Default ON since wire is additive + falsy snapshot is a
   *  no-op. */
  private readonly pageComprehensionEnabled: boolean;

  constructor(options: PerceptionAdapterOptions = {}) {
    this.pageComprehensionEnabled = options.enablePageComprehension !== false;
  }

  /** Read-only access to the page-comprehension toggle. Useful for
   *  tests + UI that want to render adapter capability. */
  isPageComprehensionEnabled(): boolean {
    return this.pageComprehensionEnabled;
  }

  /**
   * Summarize a raw HTML/DOM snapshot via the page-comprehension wire.
   * Returns `null` when the wire is disabled OR the snapshot is empty.
   * Honest stub: never throws — `comprehendPage` is pure and tolerates
   * malformed HTML, returning zeroed counts for empty input.
   */
  summarizePage(snapshot: string | undefined): PageSummary | null {
    if (!this.pageComprehensionEnabled) return null;
    if (!snapshot || snapshot.length === 0) return null;
    return comprehendPage(snapshot);
  }

  /**
   * Classify a model into a capability tier based on its known capabilities.
   */
  classifyModel(modelId: string, capabilities: ModelCapabilities): ModelCapabilityTier {
    if (capabilities.vision && isFrontierVisionModel(modelId)) {
      return "frontier-vision";
    }

    if (capabilities.vision) {
      return "small-vision";
    }

    return "text-only";
  }

  /**
   * Determine max elements based on context window size.
   * Larger context windows can handle more elements without crowding the prompt.
   */
  getElementBudget(contextWindow: number): number {
    const tier = ELEMENT_BUDGET_TIERS.find((t) => contextWindow >= t.minContext);
    return tier?.budget ?? 15;
  }

  /**
   * Adapt perception output for the target model.
   * This is the main entry point: given raw perception and a model tier,
   * produce the right format for that model class.
   *
   * When `extras.htmlSnapshot` is provided AND the page-comprehension
   * wire is enabled (default), the returned PerceptionOutput carries a
   * structured `pageSummary` so downstream prompts can prepend a
   * "Current page" digest before the element list. Per QB#11 we route
   * the summarization through the existing `summarizePage` helper
   * rather than re-inlining `comprehendPage` here.
   */
  adapt(
    perception: Perception,
    tier: ModelCapabilityTier,
    contextWindow: number = 200_000,
    extras: AdaptExtras = {},
  ): PerceptionOutput {
    const safePerception = sanitizePerceptionForModelSync(perception);
    const maxElements = this.getElementBudget(contextWindow);
    const elements = pruneElements(safePerception.elements, maxElements);
    const pageSummary = this.summarizePage(extras.htmlSnapshot);

    let base: PerceptionOutput;
    switch (tier) {
      case "frontier-vision":
        base = adaptForFrontierVision(safePerception, elements, maxElements);
        break;

      case "small-vision":
        base = adaptForSmallVision(safePerception, elements, maxElements);
        break;

      case "text-only":
        base = adaptForTextOnly(safePerception, elements, maxElements);
        break;
    }

    if (pageSummary === null) return base;

    // For text-only models, prepend a compact page summary to the text
    // description so the model gets a high-signal digest before the
    // verbose element list. Per QB#1 we build a new object — never
    // mutate `base`.
    if (tier === "text-only" && base.textDescription) {
      return Object.freeze({
        ...base,
        pageSummary,
        textDescription: formatPageSummaryHeader(pageSummary) + "\n\n" + base.textDescription,
      });
    }

    return Object.freeze({ ...base, pageSummary });
  }

  /**
   * Resolve a model-agnostic ElementRef to screen coordinates.
   * Works regardless of how the model referenced the element (coordinate, index, label, role).
   */
  resolveElementRef(
    ref: ElementRef,
    elements: readonly ScreenElement[],
  ): { readonly x: number; readonly y: number } | null {
    switch (ref.by) {
      case "coordinate":
        return { x: ref.x, y: ref.y };

      case "index":
        return centerOf(elements[ref.index]);

      case "label":
        return centerOf(
          elements.find((e) => e.label.toLowerCase().includes(ref.text.toLowerCase())),
        );

      case "role": {
        const matches = elements.filter((e) => e.type === ref.role);
        return centerOf(matches[ref.nth ?? 0]);
      }
    }
  }
}

// ── Tier-Specific Adapters ──────────────────────────────

function adaptForFrontierVision(
  perception: Perception,
  elements: readonly ScreenElement[],
  maxElements: number,
): PerceptionOutput {
  return {
    screenshot: perception.screenshot ?? undefined,
    elements,
    maxElements,
    referenceMode: "coordinate",
  };
}

function adaptForSmallVision(
  perception: Perception,
  elements: readonly ScreenElement[],
  maxElements: number,
): PerceptionOutput {
  return {
    annotatedScreenshot: generateSetOfMark(perception.screenshot),
    elements,
    maxElements,
    referenceMode: "index",
    textDescription: generateElementIndex(elements),
  };
}

function adaptForTextOnly(
  perception: Perception,
  elements: readonly ScreenElement[],
  maxElements: number,
): PerceptionOutput {
  return {
    textDescription: generateDetailedTextDescription(perception, elements),
    elements,
    maxElements,
    referenceMode: "index",
  };
}

// ── Element Pruning ─────────────────────────────────────

/**
 * Prune elements to fit within budget, prioritizing:
 * 1. Focused elements
 * 2. Interactive elements (buttons, inputs, links)
 * 3. Enabled (non-disabled) elements
 * 4. Elements with non-empty labels
 */
function pruneElements(
  elements: readonly ScreenElement[],
  maxElements: number,
): readonly ScreenElement[] {
  if (elements.length <= maxElements) return elements;

  const scored = elements.map((el) => ({
    element: el,
    score: scoreElement(el),
  }));

  const sorted = [...scored].sort((a, b) => b.score - a.score);
  return sorted.slice(0, maxElements).map((s) => s.element);
}

function scoreElement(el: ScreenElement): number {
  return (
    (el.focused ? SCORE_FOCUSED : 0) +
    (INTERACTIVE_TYPES.has(el.type) ? SCORE_INTERACTIVE : 0) +
    (!el.disabled ? SCORE_ENABLED : 0) +
    (el.label.length > 0 ? SCORE_HAS_LABEL : 0)
  );
}

// ── Set-of-Mark Generation ──────────────────────────────

/**
 * Generate Set-of-Mark annotation data.
 *
 * A full SoM implementation overlays numbered labels on the screenshot
 * using an image manipulation library (sharp). At adapt() time we don't
 * have an async opportunity, so the synchronous path returns the raw
 * screenshot — call `renderPixelLabels()` directly from an async wire
 * (the perception engine) to draw the boxes once the elements are known.
 *
 * The accompanying text index from generateElementIndex serves as the
 * "mark" reference for models even when the labels haven't been baked
 * into the image — small-vision models match on the index list.
 */
function generateSetOfMark(screenshot: Buffer | null): Buffer | undefined {
  return screenshot ?? undefined;
}

// ── Pixel Label Overlay (sharp wire) ─────────────────────

/**
 * One labeled bounding box for `renderPixelLabels`.
 */
export interface PixelLabel {
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly text: string;
  /** Optional rgba fill for the label background. Default: yellow translucent. */
  readonly fill?: string;
  /** Optional rgba color for the box stroke. Default: red opaque. */
  readonly stroke?: string;
}

export interface RenderPixelLabelsResult {
  readonly ok: true;
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
  /** True when sharp drew labels, false when fallback returned input unchanged. */
  readonly labeled: boolean;
  readonly skippedReason?: string;
}

interface SharpInstanceLike {
  metadata(): Promise<{
    readonly width?: number;
    readonly height?: number;
    readonly format?: string;
  }>;
  composite(
    layers: ReadonlyArray<{ readonly input: Buffer; readonly top: number; readonly left: number }>,
  ): SharpInstanceLike;
  png(): SharpInstanceLike;
  toBuffer(opts: { readonly resolveWithObject: true }): Promise<{
    readonly data: Buffer;
    readonly info: { readonly width: number; readonly height: number };
  }>;
}
type SharpFactory = (input: Buffer) => SharpInstanceLike;
interface SharpModuleLike {
  readonly default?: SharpFactory;
}

let _sharpProbe: Promise<(SharpFactory & SharpModuleLike) | null> | null = null;

/**
 * Dynamic-import probe for sharp. Cached so we only pay the resolution
 * cost once per process. Per QB#7 the cache is module-scoped here
 * (matching `src/vision/resize.ts`); test helper resets it.
 */
function probeSharp(): Promise<(SharpFactory & SharpModuleLike) | null> {
  if (_sharpProbe === null) {
    _sharpProbe = (import("sharp" as string) as Promise<unknown>)
      .then((mod) => mod as SharpFactory & SharpModuleLike)
      .catch(() => null);
  }
  return _sharpProbe;
}

/** Reset the cached sharp probe — testing only. */
export function resetSharpProbeForPerceptionTesting(): void {
  _sharpProbe = null;
}

/**
 * Whether sharp is available in the current runtime. UIs can use this
 * to render "pixel labels: enabled/disabled" hints. Mirrors
 * `isSharpAvailable()` in `src/vision/resize.ts`.
 */
export async function isPixelLabelRendererAvailable(): Promise<boolean> {
  return (await probeSharp()) !== null;
}

/**
 * Draw labeled bounding boxes onto a screenshot Buffer for VLM grounding
 * feedback. Composites a per-label SVG layer on top of the source PNG.
 *
 * Honest fallback (QB#6): when sharp isn't installed OR the source is
 * empty OR the labels array is empty, returns the original buffer
 * unchanged with `labeled: false` + a `skippedReason` hint. NEVER
 * silently pretends to have drawn labels.
 *
 * QB#1 immutability: the input buffer is never mutated; a fresh Buffer
 * is returned on success.
 */
export async function renderPixelLabels(
  source: Buffer,
  labels: readonly PixelLabel[],
): Promise<RenderPixelLabelsResult> {
  if (source.length === 0) {
    return {
      ok: true,
      bytes: source,
      width: 0,
      height: 0,
      labeled: false,
      skippedReason: "input buffer empty — nothing to label",
    };
  }
  if (labels.length === 0) {
    // Return the source unchanged; honest stub — we DID NOT draw labels.
    // Caller may still want the original bytes back.
    return {
      ok: true,
      bytes: source,
      width: 0,
      height: 0,
      labeled: false,
      skippedReason: "no labels provided — returning source unchanged",
    };
  }

  const sharpModule = await probeSharp();
  if (!sharpModule) {
    return {
      ok: true,
      bytes: source,
      width: 0,
      height: 0,
      labeled: false,
      skippedReason:
        "sharp is not installed — run `npm i sharp` to enable pixel label overlays. " +
        "Until then, models will see the unlabeled screenshot + the text index list.",
    };
  }

  const sharp = sharpModule.default ?? sharpModule;
  const img = sharp(source);
  const meta = await img.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width === 0 || height === 0) {
    return {
      ok: true,
      bytes: source,
      width,
      height,
      labeled: false,
      skippedReason: "sharp reported zero-dim metadata — source likely not an image",
    };
  }

  const svg = buildLabelOverlaySvg(width, height, labels);
  const overlayBuffer = Buffer.from(svg, "utf8");

  const out = await img
    .composite([{ input: overlayBuffer, top: 0, left: 0 }])
    .png()
    .toBuffer({ resolveWithObject: true });

  return {
    ok: true,
    bytes: out.data,
    width: out.info.width,
    height: out.info.height,
    labeled: true,
  };
}

/**
 * Build an SVG layer that draws one rect + label per PixelLabel. Sharp
 * composites the SVG onto the source PNG. SVG is the right tool here:
 * sharp renders it via librsvg, so we get crisp text + box strokes
 * without bundling a font.
 *
 * Defensive escaping: label text goes through XML-escape so a label of
 * `<script>` doesn't break the SVG.
 */
function buildLabelOverlaySvg(
  width: number,
  height: number,
  labels: readonly PixelLabel[],
): string {
  const rects = labels
    .map((label, i) => {
      const stroke = label.stroke ?? "rgb(220,40,40)";
      const fill = label.fill ?? "rgba(255,220,40,0.78)";
      const x = Math.max(0, Math.floor(label.box.x));
      const y = Math.max(0, Math.floor(label.box.y));
      const w = Math.max(1, Math.floor(label.box.width));
      const h = Math.max(1, Math.floor(label.box.height));
      const txtW = Math.max(20, label.text.length * 8 + 8);
      const txtH = 18;
      const txtX = x;
      const txtY = Math.max(0, y - txtH);
      const safeText = escapeXml(label.text);
      const id = String(i);
      return [
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${stroke}" stroke-width="2" data-label-id="${id}"/>`,
        `<rect x="${txtX}" y="${txtY}" width="${txtW}" height="${txtH}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`,
        `<text x="${txtX + 4}" y="${txtY + 13}" font-family="Helvetica,Arial,sans-serif" font-size="12" fill="rgb(20,20,20)">${safeText}</text>`,
      ].join("");
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${rects}</svg>`;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ── Page Summary Header (page-comprehension wire) ───────

/**
 * Compose a compact one-paragraph header for a PageSummary so a
 * text-only model gets the high-signal digest before the verbose
 * element list. Truncates main content to 240 chars + tops nav and
 * CTAs at 5 each. Honest stub: returns "" for a zeroed summary.
 */
function formatPageSummaryHeader(s: PageSummary): string {
  const lines: string[] = [];
  if (s.title) lines.push(`Page: "${s.title}"`);
  if (s.wordCount > 0) {
    const trimmed = s.mainContent.length > 240 ? s.mainContent.slice(0, 240) + "…" : s.mainContent;
    lines.push(`Summary (${s.wordCount} words): ${trimmed}`);
  }
  if (s.navItems.length > 0) {
    const top = s.navItems
      .slice(0, 5)
      .map((n) => n.text)
      .join(" | ");
    lines.push(`Nav: ${top}`);
  }
  if (s.callToActions.length > 0) {
    const top = s.callToActions
      .slice(0, 5)
      .map((c) => `${c.kind}:${c.text}`)
      .join(" | ");
    lines.push(`CTAs: ${top}`);
  }
  if (s.forms.length > 0) {
    lines.push(
      `Forms: ${s.forms.length} (${s.forms
        .flatMap((f) => f.fields.map((x) => x.name))
        .slice(0, 8)
        .join(", ")})`,
    );
  }
  return lines.join("\n");
}

// ── Text Generation ─────────────────────────────────────

/**
 * Generate a numbered element index for SoM/text-only models.
 * Each line maps an index number to an element's type, label, and state.
 */
function generateElementIndex(elements: readonly ScreenElement[]): string {
  return elements.map((el, i) => formatIndexedElement(el, i)).join("\n");
}

function formatIndexedElement(el: ScreenElement, index: number): string {
  const focused = el.focused ? " (FOCUSED)" : "";
  const disabled = el.disabled ? " (disabled)" : "";
  const value = el.value ? ` value="${el.value}"` : "";
  return `[${index}] ${el.type} "${el.label}"${focused}${disabled}${value}`;
}

/**
 * Generate a detailed text description for text-only models.
 * Includes spatial layout information so the model can reason about
 * where elements are on screen (top/middle/bottom, left/center/right).
 */
function generateDetailedTextDescription(
  perception: Perception,
  elements: readonly ScreenElement[],
): string {
  const lines: string[] = [
    `Active window: "${perception.activeWindow.name}" (${perception.activeWindow.app})`,
    `Screen elements (${elements.length}):`,
    "",
  ];

  // Sort by spatial position: top-to-bottom, then left-to-right
  const sorted = [...elements].sort((a, b) => a.y - b.y || a.x - b.x);

  for (const [i, el] of sorted.entries()) {
    lines.push(formatSpatialElement(el, i));
  }

  return lines.join("\n");
}

function formatSpatialElement(el: ScreenElement, index: number): string {
  const position = el.y < REGION_TOP_Y ? "top" : el.y > REGION_BOTTOM_Y ? "bottom" : "middle";
  const side = el.x < REGION_LEFT_X ? "left" : el.x > REGION_RIGHT_X ? "right" : "center";
  const focused = el.focused ? " *FOCUSED" : "";
  const disabled = el.disabled ? " -disabled" : "";
  const value = el.value ? ` = "${el.value}"` : "";

  return `  [${index}] ${el.type} "${el.label}" at ${position}-${side}${focused}${disabled}${value}`;
}

// ── Utilities ───────────────────────────────────────────

function isFrontierVisionModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return FRONTIER_VISION_MODELS.some((f) => lower.includes(f));
}

function centerOf(
  el: ScreenElement | undefined,
): { readonly x: number; readonly y: number } | null {
  if (!el) return null;
  return { x: el.x + el.width / 2, y: el.y + el.height / 2 };
}
