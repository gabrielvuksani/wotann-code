/**
 * sop-template — canonical 4-section SOP shape (启动/选择/执行/收尾).
 *
 * Ported from GenericAgent's `memory/autonomous_operation_sop.md` and
 * its siblings (`plan_sop.md`, `supervisor_sop.md`, `verify_sop.md`).
 * Every upstream SOP follows the same four-act structure:
 *
 *   启动 (start)     — open the SOP, set the initial checkpoint
 *   选择 (choose)    — pick the next task from todo / history
 *   执行 (execute)   — do the work, ≤30 turns, small steps
 *   收尾 (finalize)  — write the report, complete_task, set_todo
 *
 * WOTANN's `sop-crystallizer.ts` currently emits a free-form procedure
 * block. This template provides the SHAPE that crystallizer should
 * eventually adopt: the same 4-section structure as the GenericAgent
 * memory bank, so SOPs written by WOTANN are interchangeable with the
 * upstream skill library.
 *
 * The template is intentionally:
 *   - English-first (no Chinese in the public surface)
 *   - Markdown only (no YAML frontmatter — the caller wraps it)
 *   - Token-frugal (each section is a short prompt-ready chunk)
 *
 * Quality bars honoured:
 *   - QB #7  per-call state: `renderSOPTemplate` is a pure function.
 *     No I/O, no globals, no caches.
 *   - QB #6  honest stubs: every field is required-and-rendered or
 *     gracefully defaulted; we never silently drop the `steps` array.
 *   - QB #14 commit-claim verification: the template string and the
 *     renderer are both covered by real-code-path tests.
 *
 * No I/O. Pure string assembly.
 */

/**
 * The canonical 4-section SOP template, as a raw string. The four
 * sections are emitted as `## Start`, `## Choose`, `## Execute`, and
 * `## Finalize` headers, with placeholder bullets explaining the
 * intent of each section.
 *
 * Use `renderSOPTemplate(...)` to fill in a concrete trajectory.
 * Use this constant directly when you want a blank template (e.g. for
 * a user to fill in by hand).
 *
 * The template is exported so callers can:
 *   - inline it in tests as a baseline
 *   - prepend it to a system prompt for skill authoring
 *   - render it verbatim into a "blank SOP" placeholder file
 */
export const SOP_TEMPLATE = [
  "# {task}",
  "",
  "## Start",
  "",
  "- Read this SOP end-to-end before acting.",
  "- Set the initial working checkpoint: task name + constraints + entry point.",
  "",
  "## Choose",
  "",
  "- Inspect history and TODO list to avoid duplicate work.",
  "- Pick ONE concrete subtask; do not chain in this section.",
  "",
  "## Execute",
  "",
  "- {steps}",
  "",
  "## Finalize",
  "",
  "- Re-read this SOP to verify closeout coverage.",
  "- Write the report and append memory-update suggestions.",
  "- Run `complete_task` with the outcome line.",
  "- Run `set_todo` to mark this entry done and queue the next one.",
  "- Outcome: {outcome}",
  "",
].join("\n");

/**
 * Input shape for `renderSOPTemplate`. The three fields cover the
 * three placeholders in `SOP_TEMPLATE`.
 */
export interface SOPTrajectory {
  /** Free-form task title, used as the document's H1 heading. */
  readonly task: string;
  /**
   * The concrete steps that fill the Execute section, in order. Each
   * step is rendered as a markdown bullet. The array is `readonly` to
   * signal that the renderer never mutates it.
   */
  readonly steps: readonly string[];
  /** One-line outcome of the trajectory ("succeeded", "wrote 3 files", …). */
  readonly outcome: string;
}

/**
 * Render the template with a concrete trajectory. Returns a complete
 * Markdown document with all four section headings populated.
 *
 * Behaviour contract:
 *   - `task` is rendered verbatim into the H1. An empty `task` is
 *     replaced with "Untitled task" so the H1 is never literally "# ".
 *   - `steps` is rendered as a list of markdown bullets. An empty
 *     `steps` array produces a single placeholder bullet
 *     "- (no steps recorded)" — silent omission would let a malformed
 *     trajectory produce a malformed SOP.
 *   - `outcome` is rendered verbatim. Empty `outcome` becomes
 *     "(no outcome recorded)" for the same reason.
 *
 * The function does NOT escape markdown special characters in the
 * inputs; callers feeding untrusted text should sanitize beforehand.
 * This matches the existing `sop-crystallizer.ts` behaviour.
 */
export function renderSOPTemplate(trajectory: SOPTrajectory): string {
  const task =
    typeof trajectory.task === "string" && trajectory.task.trim().length > 0
      ? trajectory.task.trim()
      : "Untitled task";

  const stepsArr = Array.isArray(trajectory.steps) ? trajectory.steps : [];
  const stepLines =
    stepsArr.length === 0 ? "(no steps recorded)" : stepsArr.map((s) => String(s)).join("\n- ");

  const outcome =
    typeof trajectory.outcome === "string" && trajectory.outcome.length > 0
      ? trajectory.outcome
      : "(no outcome recorded)";

  return SOP_TEMPLATE.replace("{task}", task)
    .replace("{steps}", stepLines)
    .replace("{outcome}", outcome);
}
