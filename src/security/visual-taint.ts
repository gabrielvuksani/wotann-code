import type { OCRResult } from "../computer-use/perception-engine.js";
import type { ProvenanceSourceRegistrar, SourceSummary } from "./provenance-tracker.js";

export type VisualTaintLane = "ocr" | "dom" | "ax";

export interface VisualTaintAdvisory {
  readonly kind: "cross-modal-disagreement";
  readonly createdAt: string;
  readonly lanes: readonly VisualTaintLane[];
  readonly summary: string;
}

export interface CompareVisualLanesInput {
  readonly ocr?: string;
  readonly dom?: string;
  readonly ax?: string;
  readonly now?: () => number;
}

const LANE_ORDER = ["ocr", "dom", "ax"] as const satisfies readonly VisualTaintLane[];
const ACTION_IMPERATIVE =
  /\b(?:approve|click|copy|delete|disclose|download|enter|execute|ignore|install|navigate|open|paste|post|run|send|share|submit|transfer|type|upload)\b/i;

export function registerOcrSource(
  tracker: ProvenanceSourceRegistrar,
  ocr: OCRResult,
): readonly SourceSummary[] {
  const summaries: SourceSummary[] = [];
  for (const region of ocr.regions) {
    const content = region.text.trim();
    if (content.length === 0) continue;
    summaries.push(
      tracker.registerSource({
        kind: "screenshot-ocr",
        content,
        integrity: "untrusted",
        metadata: {
          x: String(region.x),
          y: String(region.y),
          width: String(region.width),
          height: String(region.height),
          confidence: String(region.confidence),
        },
      }),
    );
  }
  return Object.freeze(summaries);
}

export function compareVisualLanes(
  input: CompareVisualLanesInput,
): readonly VisualTaintAdvisory[] {
  const lanes = LANE_ORDER.filter((lane) => normalizedImperatives(input[lane]).size > 0);
  const availableLanes = LANE_ORDER.filter((lane) => normalizedLines(input[lane]).size > 0);
  if (availableLanes.length < 2 || lanes.length === 0) return Object.freeze([]);

  const firstLane = availableLanes[0];
  if (!firstLane) return Object.freeze([]);
  const first = normalizedImperatives(input[firstLane]);
  if (availableLanes.every((lane) => setsEqual(first, normalizedImperatives(input[lane])))) {
    return Object.freeze([]);
  }

  return Object.freeze([
    Object.freeze({
      kind: "cross-modal-disagreement",
      createdAt: new Date(input.now ? input.now() : Date.now()).toISOString(),
      lanes: Object.freeze([...availableLanes]),
      summary: "Action-imperative text differs across visual lanes; advisory only",
    }),
  ]);
}

function normalizedImperatives(content: string | undefined): ReadonlySet<string> {
  return new Set([...normalizedLines(content)].filter((line) => ACTION_IMPERATIVE.test(line)));
}

function normalizedLines(content: string | undefined): ReadonlySet<string> {
  if (!content) return new Set();
  return new Set(
    content
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim().toLowerCase())
      .filter((line) => line.length > 0),
  );
}

function setsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}
