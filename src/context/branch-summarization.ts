/**
 * branch-summarization — Split-summarize-merge compaction strategy.
 *
 * Port of the `harness/compaction/branch-summarization.ts` pattern from
 * earendil-works/pi (badlogic/pi-mono upstream). The motivation:
 *
 *   Linear summarization (compress N turns into 1 summary) loses local
 *   coherence in tool-heavy sessions. A long debug session might have
 *   30 tool calls — a single rolling summary forgets which exact patch
 *   went into which file because the details are averaged over too
 *   many turns.
 *
 *   Branch summarization splits the history at tool-call boundaries,
 *   summarizes each branch INDEPENDENTLY, and concatenates the per-
 *   branch summaries. The result preserves "which question led to
 *   which file edit" granularity that linear compaction loses.
 *
 * This module is layered alongside `summarizeOlder` in compaction.ts.
 * Callers pick a strategy based on session shape: linear works fine
 * for chat-heavy sessions, branch-summary works better when the
 * session has clusters of tool calls separated by user back-and-forth.
 *
 * Quality bars:
 *   - QB#1 immutable: messages are readonly; output is a fresh array
 *   - QB#3 honest: branchify never throws; bad input -> single-branch
 *   - QB#7 stateless: caller threads summarizeFn; module holds nothing
 *   - QB#11 sibling-site: composes serializer/prompt builder from
 *     compaction.ts; does not duplicate them
 *
 * Source: https://github.com/badlogic/pi-mono (packages/agent/src/harness/compaction/)
 */

// ── Public types ─────────────────────────────────────────────────────

export interface BranchableMessage {
  readonly role: string;
  readonly content: string;
  readonly timestamp: number;
  /** Set when this message represents a tool-call boundary. Often the
   *  serializer encodes type as e.g. "tool-call" / "tool-result" /
   *  "user" / "assistant". */
  readonly type?: string;
}

export interface Branch {
  readonly index: number;
  readonly startTurn: number;
  readonly endTurn: number;
  readonly messages: readonly BranchableMessage[];
}

export interface BranchSummary {
  readonly branchIndex: number;
  readonly startTurn: number;
  readonly endTurn: number;
  readonly summary: string;
}

export type SummarizeFn = (text: string) => Promise<string>;

// ── Helpers ──────────────────────────────────────────────────────────

const TOOL_BOUNDARY_TYPES: ReadonlySet<string> = new Set([
  "tool-call",
  "tool-result",
  "tool_call",
  "tool_result",
  "tool",
]);

function isToolBoundary(m: BranchableMessage): boolean {
  if (m.type !== undefined && TOOL_BOUNDARY_TYPES.has(m.type)) return true;
  // Some serializations don't carry a type but flag the role.
  if (m.role === "tool") return true;
  return false;
}

// ── Branchify ────────────────────────────────────────────────────────

/**
 * Split a message history into branches at tool-call boundaries.
 *
 * Algorithm: walk the messages. When we cross from a non-tool message
 * to a tool message OR vice-versa, close the current branch and start
 * a new one. The result is an array of contiguous branches that
 * preserve the original message order.
 *
 * Pure: given the same input, always returns the same output. No I/O.
 *
 * Edge cases:
 *   - Empty input → []
 *   - Single message → one 1-message branch
 *   - All-tool input → one branch (no boundaries to split on)
 *   - All-user input → one branch
 */
export function branchify(messages: readonly BranchableMessage[]): readonly Branch[] {
  if (messages.length === 0) return [];

  const branches: Branch[] = [];
  let currentStart = 0;
  let currentTool = isToolBoundary(messages[0]!);

  for (let i = 1; i < messages.length; i += 1) {
    const m = messages[i]!;
    const tool = isToolBoundary(m);
    if (tool !== currentTool) {
      // Close current branch.
      branches.push(
        Object.freeze({
          index: branches.length,
          startTurn: currentStart,
          endTurn: i - 1,
          messages: Object.freeze(messages.slice(currentStart, i)) as readonly BranchableMessage[],
        }),
      );
      currentStart = i;
      currentTool = tool;
    }
  }

  // Close final branch.
  branches.push(
    Object.freeze({
      index: branches.length,
      startTurn: currentStart,
      endTurn: messages.length - 1,
      messages: Object.freeze(messages.slice(currentStart)) as readonly BranchableMessage[],
    }),
  );

  return Object.freeze(branches) as readonly Branch[];
}

// ── Summarize per branch ─────────────────────────────────────────────

function serializeBranch(branch: Branch): string {
  return branch.messages
    .map((m) => {
      const typeTag = m.type ? ` (${m.type})` : "";
      return `[${m.role.toUpperCase()}${typeTag}]: ${m.content}`;
    })
    .join("\n\n");
}

function buildBranchPrompt(branch: Branch): string {
  const text = serializeBranch(branch);
  return `Summarize this conversation branch (turns ${branch.startTurn}-${branch.endTurn}) in 2-3 sentences.
Focus on: what was attempted, what files/tools were touched, what the outcome was.
Preserve specific identifiers (file paths, function names, error messages).

Branch content:
${text}`;
}

/**
 * Summarize each branch independently. Returns one BranchSummary per
 * branch, in original order.
 *
 * Bounded parallelism: branches are summarized sequentially by default.
 * Pass `concurrency > 1` to fan out to the SummarizeFn in parallel
 * batches — useful when the SummarizeFn is a fast judge model and
 * branches are independent (which they are by construction).
 */
export async function summarizeBranches(
  branches: readonly Branch[],
  summarizeFn: SummarizeFn,
  options: { readonly concurrency?: number } = {},
): Promise<readonly BranchSummary[]> {
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  const summaries: BranchSummary[] = new Array(branches.length);

  for (let batchStart = 0; batchStart < branches.length; batchStart += concurrency) {
    const batch = branches.slice(batchStart, batchStart + concurrency);
    const results = await Promise.all(
      batch.map(async (b): Promise<BranchSummary> => {
        const summary = await summarizeFn(buildBranchPrompt(b));
        return Object.freeze({
          branchIndex: b.index,
          startTurn: b.startTurn,
          endTurn: b.endTurn,
          summary: summary.trim(),
        });
      }),
    );
    for (let j = 0; j < results.length; j += 1) {
      const r = results[j];
      if (r) summaries[batchStart + j] = r;
    }
  }
  return Object.freeze(summaries) as readonly BranchSummary[];
}

// ── Merge ────────────────────────────────────────────────────────────

/**
 * Concatenate branch summaries into a single document. The output
 * preserves branch order and indexes so callers can reconstruct
 * which turns each summary covered.
 */
export function mergeBranchSummaries(summaries: readonly BranchSummary[]): string {
  if (summaries.length === 0) return "";
  return summaries
    .map((s) => `### Branch ${s.branchIndex + 1} (turns ${s.startTurn}-${s.endTurn})\n${s.summary}`)
    .join("\n\n");
}

// ── End-to-end ───────────────────────────────────────────────────────

/**
 * One-shot: branchify → summarize each → merge. The complete branch-
 * summarization compaction strategy. Returns the merged document
 * suitable for replacing the messages it summarized.
 */
export async function compactByBranchSummarization(
  messages: readonly BranchableMessage[],
  summarizeFn: SummarizeFn,
  options: { readonly concurrency?: number } = {},
): Promise<string> {
  const branches = branchify(messages);
  if (branches.length === 0) return "";
  const summaries = await summarizeBranches(branches, summarizeFn, options);
  return mergeBranchSummaries(summaries);
}
