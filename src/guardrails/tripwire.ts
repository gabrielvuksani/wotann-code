/**
 * Agents SDK-style guardrail tripwires.
 *
 * Guardrails are provider-agnostic policy checks that run before a model turn
 * or tool call proceeds. A guardrail can run in the blocking phase (strict
 * ordering, fail fast) or the parallel phase (all checks race together and the
 * first tripped result blocks). This mirrors agents-python's tripwire pattern
 * without binding WOTANN to any provider SDK.
 */

export type GuardrailScope = "input" | "tool";
export type GuardrailMode = "blocking" | "parallel";

export interface GuardrailContext {
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface InputGuardrailTarget {
  readonly scope: "input";
  readonly prompt: string;
}

export interface ToolGuardrailTarget {
  readonly scope: "tool";
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export type GuardrailTarget = InputGuardrailTarget | ToolGuardrailTarget;

export interface GuardrailTripwire {
  readonly tripwireTriggered: boolean;
  readonly message?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface GuardrailCheck {
  readonly name: string;
  readonly scope: GuardrailScope;
  readonly mode?: GuardrailMode;
  readonly evaluate: (
    target: GuardrailTarget,
    context: GuardrailContext,
  ) => GuardrailTripwire | Promise<GuardrailTripwire>;
}

export type GuardrailEvaluation =
  | {
      readonly ok: true;
      readonly checked: readonly string[];
    }
  | {
      readonly ok: false;
      readonly guardrail: string;
      readonly mode: GuardrailMode;
      readonly message: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
      readonly checked: readonly string[];
    };

export async function evaluateGuardrails(
  guardrails: readonly GuardrailCheck[],
  target: GuardrailTarget,
  context: GuardrailContext = {},
): Promise<GuardrailEvaluation> {
  const scoped = guardrails.filter((guardrail) => guardrail.scope === target.scope);
  const checked: string[] = [];

  for (const guardrail of scoped.filter((g) => (g.mode ?? "blocking") === "blocking")) {
    checked.push(guardrail.name);
    const result = await guardrail.evaluate(target, context);
    if (result.tripwireTriggered) {
      return tripped(guardrail.name, "blocking", result, checked);
    }
  }

  const parallel = scoped.filter((g) => g.mode === "parallel");
  const results = await Promise.all(
    parallel.map(async (guardrail) => ({
      guardrail,
      result: await guardrail.evaluate(target, context),
    })),
  );
  for (const { guardrail, result } of results) {
    checked.push(guardrail.name);
    if (result.tripwireTriggered) {
      return tripped(guardrail.name, "parallel", result, checked);
    }
  }

  return { ok: true, checked };
}

export function defineInputGuardrail(
  input: Omit<GuardrailCheck, "scope">,
): GuardrailCheck {
  return { ...input, scope: "input" };
}

export function defineToolGuardrail(input: Omit<GuardrailCheck, "scope">): GuardrailCheck {
  return { ...input, scope: "tool" };
}

function tripped(
  guardrail: string,
  mode: GuardrailMode,
  result: GuardrailTripwire,
  checked: readonly string[],
): GuardrailEvaluation {
  return {
    ok: false,
    guardrail,
    mode,
    message: result.message ?? `Guardrail "${guardrail}" tripped`,
    ...(result.metadata ? { metadata: result.metadata } : {}),
    checked,
  };
}
