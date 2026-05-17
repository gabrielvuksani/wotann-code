/**
 * ComposerPanel — Desktop mirror of the iOS Composer panel.
 *
 * Why this exists
 * ───────────────
 * The daemon serves `composer.plan` (dry-run) and `composer.apply`
 * (writes) at src/daemon/kairos-rpc.ts:6060 / 5253. iOS Composer
 * uses both; Desktop's existing `MultiFileComposer.tsx` calls
 * `invoke("composer.plan")` and `invoke("composer_apply")` with no
 * typing seam, no plan/apply review UI between the two calls, and
 * silent error handling.
 *
 * This panel is the *typed*, *check-box-staged* alternative — a
 * prompt textarea + "Plan" button -> a per-step plan with checkboxes
 * -> an "Apply" button that fires `composer.apply` for each accepted
 * step -> the resulting diff inline. It uses the typed `composerPlan`
 * / `composerApply` clients in `lib/rpc/composer.ts`.
 *
 * Visual language mirrors SkillsTab (inline `style={{}}`, dark-mode
 * compatible). Per-mount state (QB#7).
 *
 * Important: in the parity-first pass the panel's "Plan" button
 * captures the textarea contents into a single proposed edit. A
 * follow-up wave will replace this with a model-driven multi-step
 * planner; today the surface is the seam, not the planner itself.
 *
 * Quality bars
 *   - QB#1 immutability: edits/steps stored as readonly arrays.
 *   - QB#6 honest fallback: failed RPCs render a structured error
 *     pill, never a silent empty diff.
 *   - QB#7 per-mount: no module-globals.
 */

import {
  useCallback,
  useMemo,
  useState,
  type ReactElement,
} from "react";
import {
  composerApply,
  composerPlan,
  type ComposerEdit,
  type ComposerPlanEntry,
} from "../../lib/rpc/composer";

// ── Public step model ──────────────────────────────────────────────────────

/**
 * One "step" in the composer plan UI. Each step maps 1:1 to one
 * proposed edit. The checkbox toggles `accepted`; the user can
 * uncheck steps before clicking Apply.
 */
export interface ComposerStep {
  readonly id: string;
  readonly path: string;
  readonly newContent: string;
  readonly accepted: boolean;
  readonly preview?: ComposerPlanEntry;
}

/** Per-step apply outcome surfaced after `composer.apply`. */
export interface StepOutcome {
  readonly stepId: string;
  readonly status: "applied" | "failed";
  readonly message: string;
}

// ── Pure helpers (exported for tests) ───────────────────────────────────────

/**
 * Stable id generator for steps — based on path + insertion index.
 * Pure so the test suite can assert on it directly.
 */
export function stepId(path: string, index: number): string {
  return `step:${path}:${index}`;
}

/**
 * Toggle the `accepted` flag on the step with the matching id.
 * Returns a new array — never mutates the input (QB#1).
 */
export function toggleStep(
  steps: readonly ComposerStep[],
  id: string,
): readonly ComposerStep[] {
  return steps.map((s) =>
    s.id === id ? { ...s, accepted: !s.accepted } : s,
  );
}

/**
 * Attach plan-preview rows to the matching steps. Steps without a
 * plan entry keep `preview: undefined`.
 */
export function applyPreviewToSteps(
  steps: readonly ComposerStep[],
  plan: readonly ComposerPlanEntry[],
): readonly ComposerStep[] {
  const byPath: ReadonlyMap<string, ComposerPlanEntry> = new Map(
    plan.map((p) => [p.path, p]),
  );
  return steps.map((s) => {
    const preview = byPath.get(s.path);
    return preview !== undefined ? { ...s, preview } : s;
  });
}

/**
 * Parse a user prompt into a flat list of `<path>\n---\n<content>`
 * blocks, separated by `===` lines. Each block becomes one step.
 * This is the parity-first input format — keeps the seam typed
 * without pulling in a planner LLM.
 *
 * Returns at least one step; falls back to a single placeholder
 * when the prompt isn't shaped like a block list.
 */
export function parsePromptToSteps(prompt: string): readonly ComposerStep[] {
  if (typeof prompt !== "string") return [];
  const trimmed = prompt.trim();
  if (trimmed.length === 0) return [];
  const blocks = trimmed.split(/^===+\s*$/m).map((b) => b.trim()).filter((b) => b.length > 0);
  const steps: ComposerStep[] = [];
  blocks.forEach((block, idx) => {
    const sepIdx = block.indexOf("\n---\n");
    if (sepIdx === -1) {
      // Whole block is body, path defaults to a placeholder.
      steps.push({
        id: stepId("composer-step.txt", idx),
        path: "composer-step.txt",
        newContent: block,
        accepted: true,
      });
      return;
    }
    const path = block.slice(0, sepIdx).trim();
    const body = block.slice(sepIdx + 5);
    steps.push({
      id: stepId(path.length > 0 ? path : "composer-step.txt", idx),
      path: path.length > 0 ? path : "composer-step.txt",
      newContent: body,
      accepted: true,
    });
  });
  return steps;
}

/** Convert accepted steps into the wire shape `composer.plan` expects. */
export function stepsToEdits(
  steps: readonly ComposerStep[],
  onlyAccepted: boolean = true,
): readonly ComposerEdit[] {
  return steps
    .filter((s) => (onlyAccepted ? s.accepted : true))
    .map((s) => ({
      path: s.path,
      newContent: s.newContent,
    }));
}

// ── Component state machine ────────────────────────────────────────────────

type PanelState =
  | { readonly kind: "idle" }
  | { readonly kind: "planning" }
  | { readonly kind: "reviewing" }
  | { readonly kind: "applying" }
  | { readonly kind: "applied"; readonly outcomes: readonly StepOutcome[] }
  | { readonly kind: "error"; readonly message: string };

// ── Component ───────────────────────────────────────────────────────────────

export function ComposerPanel(): ReactElement {
  const [prompt, setPrompt] = useState("");
  const [steps, setSteps] = useState<readonly ComposerStep[]>([]);
  const [state, setState] = useState<PanelState>({ kind: "idle" });

  const acceptedCount = useMemo(
    () => steps.filter((s) => s.accepted).length,
    [steps],
  );

  const isBusy = state.kind === "planning" || state.kind === "applying";

  const runPlan = useCallback(async () => {
    const parsed = parsePromptToSteps(prompt);
    if (parsed.length === 0) {
      setState({ kind: "error", message: "Prompt is empty" });
      return;
    }
    setSteps(parsed);
    setState({ kind: "planning" });
    const edits = stepsToEdits(parsed, false);
    const r = await composerPlan(edits);
    if (!r.ok) {
      setState({ kind: "error", message: r.error });
      return;
    }
    setSteps((prev) => applyPreviewToSteps(prev, r.value.plan));
    setState({ kind: "reviewing" });
  }, [prompt]);

  const runApply = useCallback(async () => {
    if (state.kind !== "reviewing") return;
    const edits = stepsToEdits(steps, true);
    if (edits.length === 0) {
      setState({ kind: "error", message: "No accepted steps" });
      return;
    }
    setState({ kind: "applying" });
    const r = await composerApply(edits);
    if (!r.ok) {
      setState({ kind: "error", message: r.error });
      return;
    }
    const outcomes: StepOutcome[] = [];
    const failureByPath = new Map(r.value.failures.map((f) => [f.path, f.error]));
    for (const s of steps) {
      if (!s.accepted) continue;
      const fail = failureByPath.get(s.path);
      outcomes.push({
        stepId: s.id,
        status: fail !== undefined ? "failed" : "applied",
        message: fail ?? "ok",
      });
    }
    setState({ kind: "applied", outcomes: Object.freeze(outcomes) });
  }, [state.kind, steps]);

  const reset = useCallback(() => {
    setPrompt("");
    setSteps([]);
    setState({ kind: "idle" });
  }, []);

  const toggleStepHandler = useCallback((id: string) => {
    setSteps((prev) => toggleStep(prev, id));
  }, []);

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "rgba(20, 20, 24, 0.95)",
        color: "rgba(255, 255, 255, 0.92)",
        fontFamily:
          "ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif",
        overflow: "hidden",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "12px 16px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          <strong style={{ flex: 1, fontSize: 13 }}>Composer</strong>
          <Status state={state} acceptedCount={acceptedCount} total={steps.length} />
        </div>
      </div>

      {/* Prompt */}
      <div style={{ padding: "12px 16px", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={isBusy}
          rows={4}
          placeholder={
            "Describe a multi-step edit, optionally formatted as:\n\n" +
            "path/to/file.ts\n---\n<new content>\n===\nother/file.ts\n---\n<new content>"
          }
          style={{
            width: "100%",
            padding: "10px 12px",
            fontSize: 13,
            fontFamily: "ui-monospace, Menlo, monospace",
            background: "rgba(0,0,0,0.25)",
            border: "1px solid rgba(255,255,255,0.08)",
            borderRadius: 6,
            color: "inherit",
            outline: "none",
            resize: "vertical",
          }}
          spellCheck={false}
        />
        <div
          style={{
            display: "flex",
            gap: 8,
            marginTop: 10,
            alignItems: "center",
          }}
        >
          <button
            onClick={() => void runPlan()}
            disabled={isBusy || prompt.trim().length === 0}
            style={primaryButtonStyle(isBusy || prompt.trim().length === 0)}
          >
            {state.kind === "planning" ? "Planning…" : "Plan"}
          </button>
          <button
            onClick={() => void runApply()}
            disabled={state.kind !== "reviewing" || acceptedCount === 0}
            style={primaryButtonStyle(
              state.kind !== "reviewing" || acceptedCount === 0,
              true,
            )}
          >
            {state.kind === "applying" ? "Applying…" : `Apply (${acceptedCount})`}
          </button>
          {(state.kind === "applied" || state.kind === "error") && (
            <button onClick={reset} style={ghostButtonStyle()}>
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Steps + diff */}
      <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px" }}>
        {state.kind === "error" && <ErrorBlock message={state.message} />}
        {steps.length === 0 && state.kind !== "error" && (
          <Hint>No steps yet. Describe a multi-step edit above and click Plan.</Hint>
        )}
        {steps.map((step) => {
          const outcome =
            state.kind === "applied"
              ? state.outcomes.find((o) => o.stepId === step.id) ?? null
              : null;
          return (
            <StepRow
              key={step.id}
              step={step}
              outcome={outcome}
              onToggle={toggleStepHandler}
              disabled={isBusy || state.kind === "applied"}
            />
          );
        })}
      </div>
    </div>
  );
}

// ── Subcomponents ───────────────────────────────────────────────────────────

function Status({
  state,
  acceptedCount,
  total,
}: {
  readonly state: PanelState;
  readonly acceptedCount: number;
  readonly total: number;
}): ReactElement {
  let label = "idle";
  let color = "rgba(255,255,255,0.5)";
  switch (state.kind) {
    case "planning":
      label = "planning…";
      color = "rgba(165,180,252,0.9)";
      break;
    case "reviewing":
      label = `${acceptedCount}/${total} accepted`;
      color = "rgba(255,255,255,0.7)";
      break;
    case "applying":
      label = "applying…";
      color = "rgba(165,180,252,0.9)";
      break;
    case "applied":
      label = `applied ${state.outcomes.filter((o) => o.status === "applied").length}/${state.outcomes.length}`;
      color = "rgba(74,222,128,0.9)";
      break;
    case "error":
      label = "error";
      color = "#fca5a5";
      break;
  }
  return (
    <span style={{ fontSize: 11, color }}>
      {label}
    </span>
  );
}

function StepRow({
  step,
  outcome,
  onToggle,
  disabled,
}: {
  readonly step: ComposerStep;
  readonly outcome: StepOutcome | null;
  readonly onToggle: (id: string) => void;
  readonly disabled: boolean;
}): ReactElement {
  return (
    <div
      style={{
        marginBottom: 12,
        padding: 12,
        background: "rgba(255,255,255,0.03)",
        border: "1px solid rgba(255,255,255,0.08)",
        borderRadius: 8,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input
          type="checkbox"
          checked={step.accepted}
          onChange={() => onToggle(step.id)}
          disabled={disabled}
          aria-label={`accept ${step.path}`}
        />
        <code style={{ flex: 1, fontSize: 12, color: "rgba(165,180,252,0.9)" }}>
          {step.path}
        </code>
        {step.preview !== undefined && (
          <span style={{ fontSize: 11, color: "rgba(74,222,128,0.85)" }}>
            +{step.preview.additions}
          </span>
        )}
        {step.preview !== undefined && (
          <span style={{ fontSize: 11, color: "#fca5a5" }}>
            −{step.preview.deletions}
          </span>
        )}
        {outcome !== null && (
          <OutcomeChip outcome={outcome} />
        )}
      </div>
      {step.preview !== undefined && step.preview.diff.length > 0 && (
        <pre
          style={{
            marginTop: 8,
            padding: "8px 10px",
            background: "rgba(0,0,0,0.35)",
            border: "1px solid rgba(255,255,255,0.06)",
            borderRadius: 6,
            fontSize: 11,
            fontFamily: "ui-monospace, Menlo, monospace",
            whiteSpace: "pre",
            overflow: "auto",
            maxHeight: 200,
            color: "rgba(255,255,255,0.85)",
          }}
        >
          {step.preview.diff}
        </pre>
      )}
    </div>
  );
}

function OutcomeChip({ outcome }: { readonly outcome: StepOutcome }): ReactElement {
  const isOk = outcome.status === "applied";
  return (
    <span
      role={isOk ? undefined : "alert"}
      title={outcome.message}
      style={{
        padding: "2px 8px",
        fontSize: 10,
        fontWeight: 700,
        borderRadius: 4,
        background: isOk ? "rgba(74,222,128,0.18)" : "rgba(239,68,68,0.18)",
        color: isOk ? "#86efac" : "#fca5a5",
        textTransform: "uppercase",
        letterSpacing: "0.04em",
      }}
    >
      {isOk ? "ok" : "fail"}
    </span>
  );
}

function ErrorBlock({ message }: { readonly message: string }): ReactElement {
  return (
    <div
      role="alert"
      style={{
        marginBottom: 12,
        padding: 12,
        background: "rgba(239,68,68,0.1)",
        border: "1px solid rgba(239,68,68,0.3)",
        borderRadius: 6,
        color: "#fca5a5",
        fontSize: 12,
      }}
    >
      Composer error: {message}
    </div>
  );
}

function primaryButtonStyle(disabled: boolean, accent: boolean = false): React.CSSProperties {
  const bg = disabled
    ? "rgba(255,255,255,0.04)"
    : accent
      ? "rgba(74,222,128,0.18)"
      : "rgba(99,102,241,0.2)";
  const fg = disabled
    ? "rgba(255,255,255,0.3)"
    : accent
      ? "#86efac"
      : "rgba(165,180,252,0.95)";
  return {
    padding: "6px 14px",
    fontSize: 12,
    fontWeight: 600,
    borderRadius: 6,
    border: "1px solid rgba(255,255,255,0.12)",
    background: bg,
    color: fg,
    cursor: disabled ? "not-allowed" : "pointer",
    transition: "background 120ms ease",
  };
}

function ghostButtonStyle(): React.CSSProperties {
  return {
    padding: "6px 14px",
    fontSize: 12,
    fontWeight: 600,
    borderRadius: 6,
    border: "1px solid rgba(255,255,255,0.12)",
    background: "transparent",
    color: "rgba(255,255,255,0.7)",
    cursor: "pointer",
    transition: "background 120ms ease",
  };
}

function Hint({ children }: { readonly children: React.ReactNode }): ReactElement {
  return (
    <div
      style={{
        padding: "32px 16px",
        textAlign: "center",
        fontSize: 12,
        color: "rgba(255,255,255,0.4)",
      }}
    >
      {children}
    </div>
  );
}

// ── Internal helpers exported for tests ─────────────────────────────────────

export const __internal__ = Object.freeze({
  stepId,
  toggleStep,
  applyPreviewToSteps,
  parsePromptToSteps,
  stepsToEdits,
});
