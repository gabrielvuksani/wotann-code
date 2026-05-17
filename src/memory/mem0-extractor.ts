/**
 * Mem0 v3 single-pass ADD-only fact extractor (LongMemEval / LoCoMo variant).
 *
 * The Mem0 v3 paper reports LoCoMo 91.6% and LongMemEval 93.4% from a
 * single-pass ADD-only pipeline:
 *
 *   one turn  →  one LLM call  →  N candidate fact-sentences  →  ADD them
 *
 * No UPDATE, no DELETE, no two-pass reconciliation. Newer facts coexist
 * with older facts; the retriever ranks them at query time.
 *
 * This module is COMPLEMENTARY to `mem0-add-only.ts`. That module ports
 * the pattern-based variant (no LLM dependency), suited for the Observer
 * hot path. THIS module ports the LLM-call variant for the fact-corpus
 * described by Agent D's synthesis — useful when callers have a Bridge
 * available and want richer extraction.
 *
 * Honest fallback (QB#6): if no LLM is configured, the call returns
 * `{ok:false, error:"no provider configured"}` — NEVER a silent empty
 * array.
 *
 * Per-call state (QB#7): the LLM is injected via constructor. Tests
 * inject deterministic stubs; production wires `pickVerifierModel` plus
 * AgentBridge.query() to pick a cheap extraction model.
 *
 * Immutability (QB#1): every returned fact is `Object.freeze`d.
 */

import { randomUUID } from "node:crypto";
import type { Mem0V3Fact } from "./mem0-store.js";

/** Inputs to a single extraction call. */
export interface Mem0ExtractInput {
  readonly assistantMessage: string;
  readonly userMessage: string;
  readonly currentFacts: readonly Mem0V3Fact[];
  readonly sourceTurn: number;
  readonly now?: () => number;
}

export interface Mem0ExtractOk {
  readonly ok: true;
  readonly facts: readonly Mem0V3Fact[];
}

export interface Mem0ExtractErr {
  readonly ok: false;
  readonly error: string;
}

export type Mem0ExtractResult = Mem0ExtractOk | Mem0ExtractErr;

/**
 * The LLM dependency. Callers wire one of:
 *   - production: `pickVerifierModel` + AgentBridge.query() (concatenated
 *     stream → final string).
 *   - tests: a deterministic stub that returns canned JSON.
 *
 * The contract: the function returns a string containing a JSON array
 * of fact-sentences. The extractor parses + validates this.
 */
export type Mem0LlmExtractor = (prompt: string) => Promise<string>;

export interface Mem0ExtractorOptions {
  readonly llm?: Mem0LlmExtractor;
  readonly maxFactsPerTurn?: number;
  readonly attachEntities?: boolean;
}

const SYSTEM_PROMPT = [
  "You are an information-extraction worker for a long-term memory system.",
  "Given a conversation turn (user + assistant) and a list of existing facts,",
  "emit ONLY NEW, ATOMIC, GROUND-TRUTH FACTS as a JSON array of short strings.",
  "Each string must be a single self-contained sentence. No prose, no preamble,",
  'no commentary outside the JSON array. Output strictly: ["fact 1", "fact 2"].',
  "If there are no new facts, output [].",
].join(" ");

function buildPrompt(input: Mem0ExtractInput): string {
  const factsLine =
    input.currentFacts.length === 0
      ? "(no existing facts)"
      : input.currentFacts
          .slice(0, 32)
          .map((f, i) => `${i + 1}. ${f.text}`)
          .join("\n");
  return [
    SYSTEM_PROMPT,
    "",
    "EXISTING FACTS:",
    factsLine,
    "",
    "USER:",
    input.userMessage,
    "",
    "ASSISTANT:",
    input.assistantMessage,
    "",
    "Emit the JSON array of NEW facts now:",
  ].join("\n");
}

/**
 * Parse the LLM output into a list of fact strings. Accepts:
 *   - a pure JSON array of strings
 *   - JSON wrapped in ```json fences
 *   - JSON with trailing prose
 *
 * Returns `null` on unrecoverable parse error.
 */
function parseFactStrings(raw: string): readonly string[] | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  const body = fence !== null ? (fence[1] ?? "").trim() : trimmed;
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  const slice = body.slice(start, end + 1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(slice);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return Object.freeze(out);
}

/**
 * Naive entity extractor — capitalised tokens + bareword versions.
 * Sufficient as a default signal for the retriever; callers can replace
 * with a stronger NER pass.
 */
function extractEntities(text: string): readonly string[] {
  const set = new Set<string>();
  const matches = text.match(/\b[A-Z][A-Za-z0-9]{1,}(?:[\s-][A-Z][A-Za-z0-9]+)*\b/g) ?? [];
  for (const m of matches) set.add(m.trim());
  const verMatches = text.match(/\bv?\d+(?:\.\d+){1,3}\b/g) ?? [];
  for (const m of verMatches) set.add(m.trim());
  return Object.freeze([...set]);
}

/**
 * Mem0 v3 single-pass ADD-only extractor (LLM variant). Per-call state
 * via constructor; no module-globals.
 */
export class Mem0Extractor {
  private readonly llm: Mem0LlmExtractor | undefined;
  private readonly maxFactsPerTurn: number;
  private readonly attachEntities: boolean;

  constructor(options: Mem0ExtractorOptions = {}) {
    this.llm = options.llm;
    this.maxFactsPerTurn =
      options.maxFactsPerTurn !== undefined && options.maxFactsPerTurn > 0
        ? Math.floor(options.maxFactsPerTurn)
        : 10;
    this.attachEntities = options.attachEntities !== false;
  }

  /**
   * Single-pass extraction. ADD-only: never mutates `currentFacts`,
   * never emits UPDATE/DELETE directives.
   */
  async extract(input: Mem0ExtractInput): Promise<Mem0ExtractResult> {
    if (this.llm === undefined) {
      return { ok: false, error: "no provider configured" };
    }
    if (typeof input.assistantMessage !== "string" || typeof input.userMessage !== "string") {
      return { ok: false, error: "assistantMessage/userMessage must be strings" };
    }
    if (!Number.isFinite(input.sourceTurn)) {
      return { ok: false, error: "sourceTurn must be a finite number" };
    }

    const prompt = buildPrompt(input);
    let raw: string;
    try {
      raw = await this.llm(prompt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `llm extraction failed: ${msg}` };
    }
    const parsed = parseFactStrings(raw);
    if (parsed === null) {
      return { ok: false, error: "llm output not parseable as JSON array of strings" };
    }
    const now = (input.now ?? Date.now)();
    const facts: Mem0V3Fact[] = [];
    for (const text of parsed) {
      if (facts.length >= this.maxFactsPerTurn) break;
      const fact: Mem0V3Fact = Object.freeze({
        id: randomUUID(),
        text,
        sourceTurn: input.sourceTurn,
        entities: this.attachEntities ? extractEntities(text) : Object.freeze([]),
        timestamp: now,
      });
      facts.push(fact);
    }
    return { ok: true, facts: Object.freeze(facts) };
  }
}

/** Factory helper. */
export function createMem0Extractor(options: Mem0ExtractorOptions = {}): Mem0Extractor {
  return new Mem0Extractor(options);
}

/**
 * One-shot convenience. Builds a fresh extractor, runs extract, and
 * returns the result. Mirrors `mem0Extract(...)` in the public lib.ts.
 */
export async function mem0Extract(
  input: Mem0ExtractInput,
  options: Mem0ExtractorOptions = {},
): Promise<Mem0ExtractResult> {
  return new Mem0Extractor(options).extract(input);
}
