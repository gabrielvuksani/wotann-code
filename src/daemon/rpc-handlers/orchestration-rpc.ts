/**
 * orchestration-rpc — daemon JSON-RPC handlers wiring 11 orchestration
 * primitives (handoffs/flow/persistence/paused/replan/spec/crew/dag) to
 * Desktop + iOS + MCP. Each module is a pure-data primitive, so one RPC
 * file covers all eleven with one registration call.
 * QB #6 honest fallback (no-llm-supplied envelope, never silent success).
 * QB #7 per-call state (no module globals).
 * QB #14 tests share the same registerOrchestrationHandlers code path.
 */
import {
  createRegistry,
  executeHandoff,
  type HandoffAgent,
  type HandoffMessage,
  type HandoffReason,
  type HandoffRequest,
} from "../../orchestration/handoffs.js";
import { runSequential, runParallel, runLoop } from "../../orchestration/flow-primitives.js";
import {
  nextStrategy,
  type LastTaskAttempt,
  type PersistencePolicy,
} from "../../orchestration/persistence-policy.js";
import {
  pauseAwaiting,
  resumeWithInput,
  cancelPause,
  type AgentState,
  type AgentStatus,
} from "../../orchestration/paused-state.js";
import {
  maybeReplan,
  type ReplanPlan,
  type TaskFailure,
} from "../../orchestration/dynamic-replan.js";
import { parseSpec, computeDeltas } from "../../orchestration/two-state-spec.js";
import { assembleCrew, type RoleId } from "../../orchestration/crew.js";
import { runDag, type Dag } from "../../orchestration/dag-runner.js";

export type Handler = (params: Record<string, unknown>) => Promise<unknown>;
const RPC_INVALID_PARAMS = -32602;
function rpcInvalidParams(message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code: RPC_INVALID_PARAMS });
}

// Validation helpers — pure, no logic, no module state.
const asString = (x: unknown): string | undefined =>
  typeof x === "string" && x.length > 0 ? x : undefined;
function requireString(x: unknown, field: string, method: string): string {
  const v = asString(x);
  if (v === undefined)
    throw rpcInvalidParams(`${method}: '${field}' is required (non-empty string)`);
  return v;
}
const asPositiveInt = (x: unknown): number | undefined =>
  typeof x === "number" && Number.isFinite(x) && Number.isInteger(x) && x > 0 ? x : undefined;
const asNumber = (x: unknown, fallback: number): number =>
  typeof x === "number" && Number.isFinite(x) ? x : fallback;
const asObject = (x: unknown): Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const asArray = (x: unknown): readonly unknown[] => (Array.isArray(x) ? x : []);
const noLlmEnvelope = (method: string, hint: string) => ({
  ok: false as const,
  error: "no-llm-supplied",
  hint,
  method,
});

// handoffs.execute — registers an ack agent so executeHandoff exercises the
// real path (target lookup, self-handoff guard, history filter, observer).
const handleHandoffsExecute: Handler = async (params) => {
  const fromAgentId = requireString(params["fromAgent"], "fromAgent", "handoffs.execute");
  const toAgentId = requireString(params["toAgent"], "toAgent", "handoffs.execute");
  const ctx = asObject(params["context"]);
  const reasonRaw = asObject(ctx["reason"]);
  const summary = asString(reasonRaw["summary"]) ?? "rpc-handoff";
  const cats = ["specialist", "fallback", "escalation", "router"] as const;
  const catRaw = asString(reasonRaw["category"]) ?? "router";
  const category = (cats as readonly string[]).includes(catRaw)
    ? (catRaw as HandoffReason["category"])
    : "router";
  const ackAgent: HandoffAgent<unknown, { acknowledged: boolean; payload: unknown }> = {
    id: toAgentId,
    description: "rpc-ack",
    handler: (payload) => ({ acknowledged: true, payload }),
  };
  const registry = createRegistry([ackAgent as HandoffAgent]);
  const history: HandoffMessage[] = [];
  for (const m of asArray(ctx["history"])) {
    const obj = asObject(m);
    const role = asString(obj["role"]);
    const content = asString(obj["content"]);
    if (
      content &&
      (role === "user" || role === "assistant" || role === "system" || role === "tool")
    ) {
      history.push({ role, content });
    }
  }
  const request: HandoffRequest = {
    fromAgentId,
    toAgentId,
    reason: { category, summary },
    payload: ctx["payload"] ?? null,
    history,
    correlationId: asString(ctx["correlationId"]) ?? `rpc-${Date.now()}`,
  };
  return await executeHandoff(registry, request);
};

// flow.* — JSON can't transport a function. Empty steps → real call (honest
// zero-step outcome). Non-empty steps → no-llm-supplied envelope (QB #6).
const NO_FLOW_HINT =
  "flow.* requires in-process step functions. Call from a daemon-side module instead of JSON-RPC.";
const handleFlowSequential: Handler = async (params) => {
  if (asArray(params["steps"]).length === 0) return await runSequential({}, []);
  return noLlmEnvelope("flow.runSequential", NO_FLOW_HINT);
};
const handleFlowParallel: Handler = async (params) => {
  if (asArray(params["steps"]).length === 0) return await runParallel({}, []);
  return noLlmEnvelope("flow.runParallel", NO_FLOW_HINT);
};
const handleFlowLoop: Handler = async (params) => {
  const max = asPositiveInt(params["maxIterations"]);
  if (max === undefined) {
    throw rpcInvalidParams("flow.runLoop: 'maxIterations' must be a positive integer");
  }
  if (params["step"] === undefined) {
    return await runLoop({}, () => null, { maxIterations: max, until: () => true });
  }
  return noLlmEnvelope("flow.runLoop", NO_FLOW_HINT);
};

// persistence.nextStrategy — pure data, no LLM.
const handlePersistenceNextStrategy: Handler = async (params) => {
  const failures = asPositiveInt(params["failures"]);
  if (failures === undefined) {
    throw rpcInvalidParams("persistence.nextStrategy: 'failures' must be a positive integer");
  }
  const lastRaw = asObject(params["lastTask"]);
  const lastTask: LastTaskAttempt = {
    prompt: asString(lastRaw["prompt"]) ?? "",
    error: asString(lastRaw["error"]) ?? "",
    contextTokens: asNumber(lastRaw["contextTokens"], 0),
  };
  const policyRaw = asObject(params["policy"]);
  const policy: PersistencePolicy | undefined =
    Object.keys(policyRaw).length > 0
      ? {
          maxReframes: asNumber(policyRaw["maxReframes"], 3),
          escalateContext:
            typeof policyRaw["escalateContext"] === "boolean" ? policyRaw["escalateContext"] : true,
          contextScalePerReframe: asNumber(policyRaw["contextScalePerReframe"], 1.5),
        }
      : undefined;
  return policy ? nextStrategy(failures, lastTask, policy) : nextStrategy(failures, lastTask);
};

// paused.transition — three pure transitions, plus an unknown-action error.
const VALID_STATUS = ["running", "paused", "paused_awaiting_input", "completed", "failed"] as const;
const handlePausedTransition: Handler = async (params) => {
  const action = requireString(params["action"], "action", "paused.transition");
  const stateRaw = asObject(params["state"]);
  const statusRaw = asString(stateRaw["status"]) ?? "running";
  const status = (VALID_STATUS as readonly string[]).includes(statusRaw)
    ? (statusRaw as AgentStatus)
    : "running";
  const state: AgentState = {
    status,
    pauseReason: asString(stateRaw["pauseReason"]) ?? null,
    lastInput: asString(stateRaw["lastInput"]) ?? null,
    transitionCount: asNumber(stateRaw["transitionCount"], 0),
  };
  if (action === "pauseAwaiting") return pauseAwaiting(state, asString(params["reason"]) ?? "");
  if (action === "resumeWithInput") return resumeWithInput(state, asString(params["input"]) ?? "");
  if (action === "cancelPause") return cancelPause(state);
  throw rpcInvalidParams(
    `paused.transition: unknown action '${action}'. Valid: pauseAwaiting, resumeWithInput, cancelPause`,
  );
};

// replan.maybe — fixture-skip-failed when no LLM supplied (deterministic).
const REPLAN_STATUSES = ["pending", "active", "completed", "failed", "skipped"] as const;
type ReplanStatus = (typeof REPLAN_STATUSES)[number];
function asReplanStatus(x: unknown): ReplanStatus {
  const s = asString(x) ?? "pending";
  return (REPLAN_STATUSES as readonly string[]).includes(s) ? (s as ReplanStatus) : "pending";
}
const handleReplanMaybe: Handler = async (params) => {
  const threshold = asPositiveInt(params["threshold"]) ?? 3;
  const planRaw = asObject(params["plan"]);
  const plan: ReplanPlan = {
    id: asString(planRaw["id"]) ?? "rpc-plan",
    tasks: asArray(planRaw["tasks"])
      .map((t) => asObject(t))
      .map((t) => ({
        id: asString(t["id"]) ?? "",
        description: asString(t["description"]) ?? "",
        status: asReplanStatus(t["status"]),
      }))
      .filter((t) => t.id.length > 0),
  };
  const failures: TaskFailure[] = asArray(params["failures"])
    .map((f) => asObject(f))
    .map((f) => ({
      taskId: asString(f["taskId"]) ?? "",
      reason: asString(f["reason"]) ?? "",
      ts: asNumber(f["ts"], 0),
    }))
    .filter((f) => f.taskId.length > 0);
  const result = maybeReplan(failures, plan, threshold);
  return result === null ? { replanned: false, plan } : { replanned: true, ...result };
};

// spec.parse + spec.computeDeltas — pure markdown <-> object.
const handleSpecParse: Handler = async (params) => {
  const markdown = asString(params["markdown"]);
  if (markdown === undefined) {
    throw rpcInvalidParams("spec.parse: 'markdown' is required (non-empty string)");
  }
  return parseSpec(markdown);
};
const handleSpecComputeDeltas: Handler = async (params) => {
  const current = asString(params["current"]) ?? "";
  const desired = asString(params["desired"]) ?? "";
  return { deltas: computeDeltas(current, desired) };
};

// crew.assemble — registry lookup; deterministic-fixture executor remains
// inside crew.ts so callers can preview the role chain without an LLM.
const VALID_ROLES = ["Researcher", "Engineer", "Reviewer", "PM"] as const;
const handleCrewAssemble: Handler = async (params) => {
  const roles = asArray(params["roles"])
    .map((r) => asString(r))
    .filter((r): r is string => r !== undefined);
  if (roles.length === 0) {
    throw rpcInvalidParams("crew.assemble: 'roles' must be a non-empty array of role ids");
  }
  const invalid = roles.filter((r) => !(VALID_ROLES as readonly string[]).includes(r));
  if (invalid.length > 0) {
    throw rpcInvalidParams(
      `crew.assemble: unknown roles: ${invalid.join(", ")}. Valid: ${VALID_ROLES.join(", ")}`,
    );
  }
  const crew = assembleCrew(roles as readonly RoleId[]);
  return {
    roles: crew.roles.map((r) => ({
      id: r.id,
      title: r.title,
      systemPromptTemplate: r.systemPromptTemplate,
      toolAffinity: [...r.toolAffinity],
    })),
  };
};

// dag.runDag — uses the built-in pure runner when no external runner is
// supplied: noop/constant/join execute; unsupported task types fail honestly.
const handleDagRun: Handler = async (params) => {
  const dagRaw = asObject(params["dag"]);
  const dag: Dag = {
    tasks: asArray(dagRaw["tasks"])
      .map((t) => asObject(t))
      .map((t) => ({
        id: asString(t["id"]) ?? "",
        type: asString(t["type"]) ?? "noop",
        deps: asArray(t["deps"])
          .map((d) => asString(d))
          .filter((d): d is string => d !== undefined),
        ...(t["params"] !== undefined ? { params: asObject(t["params"]) } : {}),
      }))
      .filter((t) => t.id.length > 0),
  };
  const runResult = await runDag(dag);
  return {
    ok: runResult.ok,
    executedWaves: runResult.executedWaves.map((w) => [...w]),
    results: Object.fromEntries(runResult.results),
    ...(runResult.error !== undefined ? { error: runResult.error } : {}),
  };
};

/**
 * Register all 11 orchestration RPC methods. Idempotent: later
 * registrations overwrite earlier ones. Called from kairos-rpc.ts so
 * Desktop, iOS, MCP, and CLI all dispatch through one code path.
 */
export function registerOrchestrationHandlers(handlers: Map<string, Handler>): void {
  handlers.set("handoffs.execute", handleHandoffsExecute);
  handlers.set("flow.runSequential", handleFlowSequential);
  handlers.set("flow.runParallel", handleFlowParallel);
  handlers.set("flow.runLoop", handleFlowLoop);
  handlers.set("persistence.nextStrategy", handlePersistenceNextStrategy);
  handlers.set("paused.transition", handlePausedTransition);
  handlers.set("replan.maybe", handleReplanMaybe);
  handlers.set("spec.parse", handleSpecParse);
  handlers.set("spec.computeDeltas", handleSpecComputeDeltas);
  handlers.set("crew.assemble", handleCrewAssemble);
  handlers.set("dag.runDag", handleDagRun);
}
