/**
 * transcript-actionable — extract action items, decisions, attendees
 * from a meeting transcript.
 *
 * Pattern source: Granola-style meeting note tools, mediated through a
 * caller-supplied LLM. WOTANN is provider-agnostic, so the LLM call is
 * an interface (`TranscriptLlm`) — callers pick Sonnet / GPT-4 / Gemma
 * etc. We do NOT bake in a vendor.
 *
 * The module is a PURE FUNCTION: input transcript + LLM caller →
 * structured extraction. No fs reads, no env reads, no module-global
 * state.
 */
export interface TranscriptLlmCallArgs {
  readonly system: string;
  readonly user: string;
}
export type TranscriptLlm = (args: TranscriptLlmCallArgs) => Promise<string>;

export interface ActionItem {
  readonly owner: string;
  readonly task: string;
  readonly dueHint?: string;
}

export interface DecisionRecord {
  readonly summary: string;
  readonly madeBy?: string;
}

export interface TranscriptExtraction {
  readonly attendees: readonly string[];
  readonly actionItems: readonly ActionItem[];
  readonly decisions: readonly DecisionRecord[];
}

const SYSTEM_PROMPT = [
  "You read meeting transcripts and extract structured notes.",
  "Output a JSON object with exactly these keys:",
  '  "attendees": array of strings (people who spoke at least once),',
  '  "action_items": array of { "owner": string, "task": string, "due_hint": string? },',
  '  "decisions": array of { "summary": string, "made_by": string? }.',
  "Do not include any text outside the JSON. No markdown fences.",
].join("\n");

/**
 * Heuristic shallow attendee extractor — used when the LLM returns
 * no attendees field. Looks for `Name: ...` line patterns. This is a
 * fallback so the function never returns an empty attendees list when
 * a transcript clearly contains speakers.
 */
function extractAttendeesHeuristic(transcript: string): readonly string[] {
  const seen = new Set<string>();
  const lines = transcript.split("\n");
  for (const line of lines) {
    const m = /^([A-Z][A-Za-z .'-]{0,40}):\s*\S/.exec(line);
    if (m && m[1] !== undefined) seen.add(m[1].trim());
  }
  return [...seen];
}

interface RawExtraction {
  readonly attendees?: readonly string[];
  readonly action_items?: ReadonlyArray<{
    readonly owner?: string;
    readonly task?: string;
    readonly due_hint?: string;
  }>;
  readonly decisions?: ReadonlyArray<{
    readonly summary?: string;
    readonly made_by?: string;
  }>;
}

function safeJsonParse(text: string): RawExtraction | null {
  // Tolerate models that wrap the answer in fences despite instructions.
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (parsed !== null && typeof parsed === "object") return parsed as RawExtraction;
    return null;
  } catch {
    return null;
  }
}

function normaliseExtraction(raw: RawExtraction | null, transcript: string): TranscriptExtraction {
  const attendees =
    raw?.attendees && raw.attendees.length > 0
      ? [...raw.attendees]
      : extractAttendeesHeuristic(transcript);

  const actionItems: ActionItem[] = [];
  for (const a of raw?.action_items ?? []) {
    if (typeof a.owner === "string" && typeof a.task === "string") {
      actionItems.push(
        a.due_hint !== undefined
          ? { owner: a.owner, task: a.task, dueHint: a.due_hint }
          : { owner: a.owner, task: a.task },
      );
    }
  }

  const decisions: DecisionRecord[] = [];
  for (const d of raw?.decisions ?? []) {
    if (typeof d.summary === "string") {
      decisions.push(
        d.made_by !== undefined
          ? { summary: d.summary, madeBy: d.made_by }
          : { summary: d.summary },
      );
    }
  }

  return { attendees, actionItems, decisions };
}

/** Main entry point. Returns honest empty extraction if the LLM result is unparseable. */
export async function extractActionable(
  transcript: string,
  llm: TranscriptLlm,
): Promise<TranscriptExtraction> {
  if (transcript.trim().length === 0) {
    return { attendees: [], actionItems: [], decisions: [] };
  }
  const raw = await llm({ system: SYSTEM_PROMPT, user: transcript });
  return normaliseExtraction(safeJsonParse(raw), transcript);
}

export const TRANSCRIPT_SYSTEM_PROMPT: string = SYSTEM_PROMPT;
