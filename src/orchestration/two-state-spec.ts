/**
 * Two-state spec — Copilot Workspace's "current state -> desired state +
 * deltas" editable specification primitive.
 *
 * Pure data + pure functions. No IO. No clock. The module exports:
 *   - typed `TwoStateSpec` shape
 *   - `parseSpec(markdown)`: deserialize from a 3-section markdown doc
 *   - `renderSpec(spec)`: serialize back to markdown
 *   - `computeDeltas(current, desired)`: line-diff producing `Delta[]`
 *   - `applyEdit(spec, edit)`: immutable edit (returns new spec)
 *
 * Markdown format (intentionally simple — round-trips losslessly):
 *
 *   # Two-State Spec
 *
 *   ## Current State
 *   <free-form text>
 *
 *   ## Desired State
 *   <free-form text>
 *
 *   ## Deltas
 *   - <kind>: <description>
 *
 * Quality bars: pure (no `process.env`, no clock). Immutable: every
 * mutation returns a new object. Honest about being a primitive — the UI
 * layer is responsible for richer editing flows.
 */

// ── Types ──────────────────────────────────────────────────

export type DeltaKind = "add" | "remove" | "modify";

export interface Delta {
  readonly kind: DeltaKind;
  readonly description: string;
}

export interface TwoStateSpec {
  readonly currentState: string;
  readonly desiredState: string;
  readonly deltas: readonly Delta[];
}

export type SpecField = "currentState" | "desiredState";

export interface SpecEdit {
  readonly field: SpecField;
  readonly value: string;
}

// ── Empty + factories ──────────────────────────────────────

export const EMPTY_SPEC: TwoStateSpec = {
  currentState: "",
  desiredState: "",
  deltas: [],
};

// ── Helpers (pure) ─────────────────────────────────────────

const HEADER_CURRENT = "## Current State";
const HEADER_DESIRED = "## Desired State";
const HEADER_DELTAS = "## Deltas";

function trimSection(s: string): string {
  return s.replace(/^\s+|\s+$/g, "");
}

function indexOfHeader(text: string, header: string): number {
  // Match header on its own line — never partial.
  const lines = text.split("\n");
  let offset = 0;
  for (const line of lines) {
    if (line.trim() === header) return offset;
    offset += line.length + 1; // +1 for newline
  }
  return -1;
}

function extractSection(text: string, start: number, end: number): string {
  const slice = text.slice(start, end >= 0 ? end : text.length);
  // Drop the header line (first line of the slice).
  const newlineIdx = slice.indexOf("\n");
  if (newlineIdx === -1) return "";
  return trimSection(slice.slice(newlineIdx + 1));
}

function parseDeltas(section: string): readonly Delta[] {
  const out: Delta[] = [];
  for (const rawLine of section.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    const body = line.slice(2);
    const colonIdx = body.indexOf(":");
    if (colonIdx === -1) continue;
    const kindRaw = body.slice(0, colonIdx).trim().toLowerCase();
    const description = body.slice(colonIdx + 1).trim();
    if (kindRaw === "add" || kindRaw === "remove" || kindRaw === "modify") {
      out.push({ kind: kindRaw, description });
    }
  }
  return out;
}

function renderDeltas(deltas: readonly Delta[]): string {
  if (deltas.length === 0) return "";
  return deltas.map((d) => `- ${d.kind}: ${d.description}`).join("\n");
}

// ── Public API ─────────────────────────────────────────────

/**
 * Parse a markdown spec into a `TwoStateSpec`. Missing sections become
 * empty strings / arrays. Unknown sections are ignored. Order of
 * sections is enforced: Current → Desired → Deltas.
 */
export function parseSpec(markdown: string): TwoStateSpec {
  const idxCurrent = indexOfHeader(markdown, HEADER_CURRENT);
  const idxDesired = indexOfHeader(markdown, HEADER_DESIRED);
  const idxDeltas = indexOfHeader(markdown, HEADER_DELTAS);
  const currentEnd = idxDesired >= 0 ? idxDesired : idxDeltas >= 0 ? idxDeltas : -1;
  const desiredEnd = idxDeltas >= 0 ? idxDeltas : -1;
  const currentState = idxCurrent >= 0 ? extractSection(markdown, idxCurrent, currentEnd) : "";
  const desiredState = idxDesired >= 0 ? extractSection(markdown, idxDesired, desiredEnd) : "";
  const deltasSection = idxDeltas >= 0 ? extractSection(markdown, idxDeltas, -1) : "";
  return { currentState, desiredState, deltas: parseDeltas(deltasSection) };
}

/**
 * Render a `TwoStateSpec` back to markdown. Round-trips with `parseSpec`.
 */
export function renderSpec(spec: TwoStateSpec): string {
  const parts: string[] = ["# Two-State Spec", ""];
  parts.push(HEADER_CURRENT);
  parts.push(spec.currentState.length > 0 ? spec.currentState : "");
  parts.push("");
  parts.push(HEADER_DESIRED);
  parts.push(spec.desiredState.length > 0 ? spec.desiredState : "");
  parts.push("");
  parts.push(HEADER_DELTAS);
  parts.push(renderDeltas(spec.deltas));
  return parts.join("\n");
}

/**
 * Compute deltas between two state strings via line-level diff.
 * Lines unique to `current` → `remove`. Lines unique to `desired` → `add`.
 * No `modify` heuristic — we conservatively avoid pairing similar-looking
 * lines because mismatched pairings are worse than two adjacent
 * remove/add entries that the user can re-pair manually.
 */
export function computeDeltas(current: string, desired: string): readonly Delta[] {
  const currentLines = current.split("\n").filter((l) => l.trim().length > 0);
  const desiredLines = desired.split("\n").filter((l) => l.trim().length > 0);
  const currentSet = new Set(currentLines);
  const desiredSet = new Set(desiredLines);
  const out: Delta[] = [];
  for (const line of currentLines) {
    if (!desiredSet.has(line)) out.push({ kind: "remove", description: line });
  }
  for (const line of desiredLines) {
    if (!currentSet.has(line)) out.push({ kind: "add", description: line });
  }
  return out;
}

/**
 * Immutable edit: produces a new spec with `field` replaced and deltas
 * recomputed against `currentState` / `desiredState`. The caller is
 * responsible for persisting the result.
 */
export function applyEdit(spec: TwoStateSpec, edit: SpecEdit): TwoStateSpec {
  const next: TwoStateSpec = {
    ...spec,
    [edit.field]: edit.value,
    deltas: computeDeltas(
      edit.field === "currentState" ? edit.value : spec.currentState,
      edit.field === "desiredState" ? edit.value : spec.desiredState,
    ),
  };
  return next;
}

/**
 * Recompute deltas from scratch — useful when both states were edited
 * in one tick and the caller doesn't want to chain two `applyEdit`
 * calls.
 */
export function recomputeDeltas(spec: TwoStateSpec): TwoStateSpec {
  return { ...spec, deltas: computeDeltas(spec.currentState, spec.desiredState) };
}
