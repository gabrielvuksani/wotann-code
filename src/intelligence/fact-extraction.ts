/**
 * fact-extraction — port of mem0ai/mem0's atomic-fact extractor.
 *
 * Mem0's central insight is that conversations should be persisted as
 * normalized SUBJECT-PREDICATE-OBJECT atoms rather than raw turn text.
 * Atoms are easier to deduplicate, retrieve, and refute later. mem0 v3
 * also gives agent-emitted facts user-equal priority — the WOTANN port
 * captures both halves of a turn so a later store layer can tag them.
 *
 * Design (single file, ≤300 LOC):
 *   - Provider-agnostic: callers supply a `LlmCall` function. The
 *     module never imports a provider SDK. Tests pass a fake.
 *   - Honest stubs: when no LLM is supplied, we fall back to a regex
 *     extractor that handles the most common patterns ("X is Y", "I
 *     prefer Y", "we decided X"). The result is always typed; callers
 *     can inspect `extractedBy` to know which path produced the facts.
 *   - Immutable types: AtomicFact is `readonly`, returned arrays are
 *     fresh copies. Callers can safely keep references.
 *   - JSON-shaped LLM contract: the prompt asks the model to return a
 *     compact JSON array of `{subject, predicate, object}` triples.
 *     Parse errors are reported, never silently swallowed.
 *
 * Quality bars (CLAUDE.md feedback_wotann_quality_bars*):
 *   - Bar #6 honest stubs: no silent empty-success on LLM failure.
 *   - Bar #7 stateless: no module-globals; every call independent.
 *   - Bar #11 reuse: no duplicate regex with observation-extractor —
 *     this module focuses on subject-predicate-object normalization,
 *     which the existing extractor does NOT do.
 *   - Bar #14 grep-verifiable: callers can grep for `extractFacts(`.
 */

// ── Public types ──────────────────────────────────────────────

/**
 * A single atomic fact in subject-predicate-object form. Source ties
 * the fact back to the conversation turn that produced it so callers
 * can reconstruct provenance later.
 */
export interface AtomicFact {
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly source: string;
  /** Which extraction path produced this fact. */
  readonly extractedBy: "llm" | "heuristic";
  /** Confidence 0..1; LLM path = 0.85 default, heuristic = 0.6 default. */
  readonly confidence: number;
}

/** A single conversation turn passed into the extractor. */
export interface ConversationTurn {
  /** Stable id for this turn (used as `source` on emitted facts). */
  readonly turnId: string;
  /** Optional user half of the turn. */
  readonly user?: string;
  /** Optional assistant/agent half of the turn. */
  readonly assistant?: string;
}

/**
 * Caller-supplied LLM function. Provider-agnostic on purpose: WOTANN
 * already has 11 provider adapters and we don't want to bind to one.
 */
export type LlmCall = (prompt: string) => Promise<string>;

export interface ExtractOptions {
  /** Optional LLM. When absent, falls back to heuristic regex pass. */
  readonly llm?: LlmCall;
  /** Hard cap on facts returned per turn (default 16). */
  readonly maxFacts?: number;
}

export interface ExtractOk {
  readonly ok: true;
  readonly turnId: string;
  readonly facts: readonly AtomicFact[];
}
export interface ExtractErr {
  readonly ok: false;
  readonly turnId: string;
  readonly error: string;
  readonly hint?: string;
}
export type ExtractResult = ExtractOk | ExtractErr;

// ── Heuristic patterns ────────────────────────────────────────

type Triple = Omit<AtomicFact, "source" | "extractedBy" | "confidence">;

/**
 * Patterns that produce subject-predicate-object atoms without an LLM.
 * Each pattern has a function returning the triple. We keep these
 * conservative — high precision, low recall — so the LLM path can
 * pick up the rest.
 */
const HEURISTIC_PATTERNS: readonly {
  readonly regex: RegExp;
  readonly toFact: (match: RegExpMatchArray) => Triple | null;
}[] = [
  {
    // "X is Y" / "X are Y"
    regex:
      /\b([A-Z][a-zA-Z]+(?:\s+[A-Z]?[a-zA-Z]+)?)\s+(is|are)\s+([a-z][\w\s'-]{2,80}?)(?:[.!?]|$)/g,
    toFact: (m) => ({ subject: m[1] ?? "", predicate: m[2] ?? "is", object: (m[3] ?? "").trim() }),
  },
  {
    // "I prefer X" / "I like X" — the speaker is anonymized as `user`
    regex: /\bI\s+(prefer|like|love|use|chose|choose)\s+([\w][\w\s'-]{1,80}?)(?:[.!?]|$)/gi,
    toFact: (m) => ({
      subject: "user",
      predicate: (m[1] ?? "prefer").toLowerCase(),
      object: (m[2] ?? "").trim(),
    }),
  },
  {
    // "we decided to X" / "we use X"
    regex:
      /\bwe\s+(decided to use|decided on|use|are using|chose)\s+([\w][\w\s'-]{1,80}?)(?:[.!?]|$)/gi,
    toFact: (m) => ({ subject: "team", predicate: "decided", object: (m[2] ?? "").trim() }),
  },
];

function extractHeuristic(text: string): readonly Triple[] {
  const out: Triple[] = [];
  const seen = new Set<string>();
  for (const { regex, toFact } of HEURISTIC_PATTERNS) {
    // matchAll returns a fresh iterator and is safe with /g regexes.
    for (const match of text.matchAll(regex)) {
      const fact = toFact(match);
      if (!fact || fact.subject.length === 0 || fact.object.length === 0) continue;
      const key = `${fact.subject}|${fact.predicate}|${fact.object}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(fact);
    }
  }
  return out;
}

// ── LLM contract ──────────────────────────────────────────────

/** The prompt template used when an LLM is supplied. */
export function buildExtractionPrompt(text: string): string {
  return [
    "Extract atomic facts from the following text as a JSON array.",
    "Each fact MUST be an object with EXACTLY these keys: subject, predicate, object.",
    "Output ONLY the JSON array — no prose, no markdown fences, no commentary.",
    "If no facts can be extracted, output [].",
    "",
    "Text:",
    text,
  ].join("\n");
}

interface RawTriple {
  readonly subject?: unknown;
  readonly predicate?: unknown;
  readonly object?: unknown;
}

function parseLlmOutput(raw: string): readonly RawTriple[] | { error: string } {
  // Tolerate code fences or stray prose by extracting the first JSON array.
  const trimmed = raw.trim();
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) {
    return { error: "no JSON array found in LLM output" };
  }
  const payload = trimmed.slice(start, end + 1);
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!Array.isArray(parsed)) return { error: "JSON root is not an array" };
    return parsed as readonly RawTriple[];
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

function normalizeTriple(t: RawTriple): Triple | null {
  const subject = typeof t.subject === "string" ? t.subject.trim() : "";
  const predicate = typeof t.predicate === "string" ? t.predicate.trim() : "";
  const object = typeof t.object === "string" ? t.object.trim() : "";
  if (!subject || !predicate || !object) return null;
  return { subject, predicate, object };
}

// ── Public API ─────────────────────────────────────────────────

/**
 * Extract atomic facts from a single conversation turn. Concatenates
 * user and assistant halves (when present) and runs them through either
 * the supplied LLM or the heuristic fallback.
 */
export async function extractFacts(
  turn: ConversationTurn,
  options: ExtractOptions = {},
): Promise<ExtractResult> {
  const maxFacts = options.maxFacts ?? 16;
  const parts: string[] = [];
  if (turn.user && turn.user.trim()) parts.push(turn.user.trim());
  if (turn.assistant && turn.assistant.trim()) parts.push(turn.assistant.trim());
  if (parts.length === 0) {
    return { ok: true, turnId: turn.turnId, facts: [] };
  }
  const text = parts.join("\n");

  if (options.llm) {
    let raw: string;
    try {
      raw = await options.llm(buildExtractionPrompt(text));
    } catch (err) {
      return {
        ok: false,
        turnId: turn.turnId,
        error: err instanceof Error ? err.message : String(err),
        hint: "LLM call threw; consider running without `llm` for the heuristic fallback.",
      };
    }
    const parsed = parseLlmOutput(raw);
    if ("error" in parsed) {
      return {
        ok: false,
        turnId: turn.turnId,
        error: `LLM output parse failed: ${parsed.error}`,
        hint: "Ensure the model returns a JSON array of {subject, predicate, object}.",
      };
    }
    const facts: AtomicFact[] = [];
    for (const t of parsed) {
      const norm = normalizeTriple(t);
      if (!norm) continue;
      facts.push({
        ...norm,
        source: turn.turnId,
        extractedBy: "llm",
        confidence: 0.85,
      });
      if (facts.length >= maxFacts) break;
    }
    return { ok: true, turnId: turn.turnId, facts };
  }

  // Heuristic fallback path
  const triples = extractHeuristic(text);
  const facts: AtomicFact[] = [];
  for (const t of triples) {
    facts.push({
      ...t,
      source: turn.turnId,
      extractedBy: "heuristic",
      confidence: 0.6,
    });
    if (facts.length >= maxFacts) break;
  }
  return { ok: true, turnId: turn.turnId, facts };
}

/**
 * Deduplicate facts by their (subject, predicate, object) tuple. Keeps
 * the first occurrence (which preserves source-turn ordering when
 * callers have aggregated multiple turns).
 */
export function dedupeFacts(facts: readonly AtomicFact[]): readonly AtomicFact[] {
  const seen = new Set<string>();
  const out: AtomicFact[] = [];
  for (const f of facts) {
    const key = `${f.subject}|${f.predicate}|${f.object}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}
