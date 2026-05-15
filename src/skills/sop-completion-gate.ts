/**
 * sop-completion-gate — verifier hook that forces SOP closeout.
 *
 * Ported from GenericAgent's autonomous_operation_sop.md, the "收尾" /
 * finalize section (lines 32-37). The upstream rule reads:
 *
 *   **收尾（4件事缺一不可）**:
 *   0. 重读本sop
 *   1. 写报告
 *   2. complete_task(...)
 *   3. set_todo() 标记完成
 *
 * The KEY insight is the COMPLETION GATE — a hard verifier that fails
 * the task verifier until all closeout steps have actually run. Without
 * it, the model declares victory after the productive work and drifts
 * off, leaving memory/TODOs stale.
 *
 * WOTANN composition: WOTANN's `sop-crystallizer.ts` writes the SOP
 * markdown after a successful trajectory; this gate enforces that the
 * SAME trajectory also runs the three required closeout calls before
 * the agent's verifier signs off. The order matters (a checkpoint that
 * names a task before `complete_task` runs is incoherent), so this
 * primitive enforces a strict sequence.
 *
 * Required order:
 *   1. update_working_checkpoint  (record the about-to-close state)
 *   2. complete_task              (the actual closure action)
 *   3. set_todo                   (mark the next item, if any)
 *
 * Out-of-order recording resets the gate — the caller must redo the
 * sequence cleanly. This is intentional: a sloppy "complete_task,
 * checkpoint, set_todo" sequence is a different (and worse) protocol
 * than the SOP defines, and silently accepting it would let the
 * model's drift slip past the verifier.
 *
 * Quality bars honoured:
 *   - QB #6  honest stubs: `isComplete()` and `recordStep()` return
 *     plain booleans; no silent error states.
 *   - QB #7  per-call state: each gate instance owns its sequence.
 *     Two concurrent sessions don't bleed into each other.
 *   - QB #14 commit-claim verification: every transition (correct
 *     order, out-of-order, repeated step, reset) has a real-code-path
 *     test.
 *
 * No I/O. No timers. The caller drives the state.
 */

/**
 * The three closeout steps, in the order the SOP requires them.
 *
 * The tuple type lets TypeScript reject typos at compile time; runtime
 * callers writing `gate.recordStep("complete-task")` (wrong hyphen) get
 * a type error rather than a silent miss.
 */
export type SOPStep = "update_working_checkpoint" | "complete_task" | "set_todo";

/**
 * Canonical sequence. The gate accepts steps only in this exact order;
 * out-of-order recording resets progress to zero. Exposed as a readonly
 * tuple so callers (e.g. UIs that display the gate's progress) can read
 * the schedule without instantiating a gate.
 */
export const SOP_CLOSEOUT_SEQUENCE: readonly SOPStep[] = [
  "update_working_checkpoint",
  "complete_task",
  "set_todo",
] as const;

/**
 * Tracks the closeout sequence for a single SOP session. The gate is
 * "complete" only when all three steps have been recorded in the
 * canonical order.
 *
 * Usage shape:
 *
 *   const gate = new SOPCompletionGate();
 *   ... // productive work
 *   gate.recordStep("update_working_checkpoint");
 *   gate.recordStep("complete_task");
 *   gate.recordStep("set_todo");
 *   if (!gate.isComplete()) throw new Error("verifier: SOP closeout missing");
 *
 * Reset for the next task:
 *
 *   gate.reset();
 */
export class SOPCompletionGate {
  /**
   * Index of the NEXT expected step in `SOP_CLOSEOUT_SEQUENCE`. Starts
   * at 0; reaches `SOP_CLOSEOUT_SEQUENCE.length` exactly when the
   * sequence is satisfied. Out-of-order calls snap this back to 0.
   */
  private nextIndex: number;

  /**
   * Total number of step-recordings observed in this session (for
   * telemetry and debugging — the gate's correctness is determined by
   * `nextIndex`, not by this count).
   */
  private observations: number;

  constructor() {
    this.nextIndex = 0;
    this.observations = 0;
  }

  /**
   * Record that a closeout step has just run. Returns `true` if the
   * step was the next expected one (and progress advanced) or `false`
   * if it was out of order (and the sequence was reset).
   *
   * A duplicate of the most recently recorded step also counts as
   * out-of-order — the SOP's three steps are each "once per task".
   * Repeating `update_working_checkpoint` after it has already been
   * recorded snaps the gate back to zero, because it signals the model
   * is repeating itself rather than progressing.
   */
  recordStep(step: SOPStep): boolean {
    this.observations += 1;
    const expected = SOP_CLOSEOUT_SEQUENCE[this.nextIndex];
    if (expected === step) {
      this.nextIndex += 1;
      return true;
    }
    // Out-of-order or duplicate-of-prior. Reset to allow a clean retry.
    this.nextIndex = 0;
    return false;
  }

  /**
   * `true` exactly when every step in `SOP_CLOSEOUT_SEQUENCE` has been
   * recorded in order. This is what the agent's verifier should check
   * before signing off on the task.
   */
  isComplete(): boolean {
    return this.nextIndex >= SOP_CLOSEOUT_SEQUENCE.length;
  }

  /**
   * The step the gate expects next, or `null` if the sequence is
   * already complete. Useful for telling the agent loop what to call
   * (e.g. injecting a `next_prompt` like "you still need to run
   * `set_todo`").
   */
  nextExpected(): SOPStep | null {
    if (this.nextIndex >= SOP_CLOSEOUT_SEQUENCE.length) return null;
    return SOP_CLOSEOUT_SEQUENCE[this.nextIndex] ?? null;
  }

  /**
   * How many steps have been correctly recorded so far. Always in
   * `[0, SOP_CLOSEOUT_SEQUENCE.length]`.
   */
  progress(): number {
    return this.nextIndex;
  }

  /**
   * Total `recordStep` calls observed in this session (correct +
   * incorrect). Helps telemetry surface "the model thrashed" patterns
   * where many recordings produce little progress.
   */
  observed(): number {
    return this.observations;
  }

  /**
   * Reset the gate for a new task. Called between tasks in a multi-task
   * session — the gate is single-task-scoped by design (the SOP's
   * closeout is per task, not per session).
   */
  reset(): void {
    this.nextIndex = 0;
    this.observations = 0;
  }
}
