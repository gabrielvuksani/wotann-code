/**
 * DAG Runner — conductor-oss-style typed JSON DAG with parallel scheduling.
 *
 * Inspired by Netflix Conductor (https://github.com/conductor-oss/conductor)
 * which describes workflows as JSON DAGs of tasks. Tasks have explicit
 * dependencies (`deps: [taskId]`); the runner topologically sorts and
 * executes independent tasks in parallel, respecting the partial order.
 *
 * Design:
 *   - Pure planner (computeExecutionPlan) — given the DAG, return the topo-
 *     ordered list of "waves" where every task in a wave can run in
 *     parallel.
 *   - Executor (runDag) — iterates the waves, calls a caller-supplied
 *     `taskRunner` for each task, awaits the wave, then advances. Per-task
 *     results are immutable and are accumulated into a frozen map.
 *   - Cycles are rejected at planning time with a precise error pointing
 *     at the offending task IDs.
 *
 * Quality bars:
 *   - QB #6  honest failures: unsupported task types return {ok:false,error}
 *     instead of pretending success. Built-in runner only handles pure,
 *     deterministic DAG primitives.
 *   - QB #7  per-call state: Run state is built per `runDag` call; no globals.
 *   - QB #13 env guard: zero env reads.
 *   - QB #14 verification: tests cover happy path, cycle rejection, parallel
 *     scheduling assertion, and unknown-dep rejection.
 */

// ── Public types ────────────────────────────────────────────

export interface DagTask {
  readonly id: string;
  readonly type: string;
  readonly deps: readonly string[];
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface Dag {
  readonly tasks: readonly DagTask[];
}

export type TaskRunner = (input: TaskRunInput) => Promise<TaskRunOutput>;

export interface TaskRunInput {
  readonly task: DagTask;
  readonly priorResults: ReadonlyMap<string, TaskRunOutput>;
}

export interface TaskRunOutput {
  readonly ok: boolean;
  readonly output: unknown;
  readonly error?: string;
}

export interface ExecutionPlan {
  readonly waves: readonly (readonly string[])[];
}

export type PlanResult =
  | { readonly ok: true; readonly plan: ExecutionPlan }
  | { readonly ok: false; readonly error: string };

export interface RunDagOptions {
  readonly runner?: TaskRunner;
  /** Stop after the first failure in any wave (default true). */
  readonly stopOnFirstFailure?: boolean;
}

export interface DagRunResult {
  readonly ok: boolean;
  readonly results: ReadonlyMap<string, TaskRunOutput>;
  readonly executedWaves: readonly (readonly string[])[];
  readonly error?: string;
}

// ── Public API ──────────────────────────────────────────────

/**
 * Compute the topologically-ordered waves for a DAG. Each wave is a list of
 * task IDs that have all of their deps satisfied by prior waves. Pure.
 */
export function computeExecutionPlan(dag: Dag): PlanResult {
  if (!Array.isArray(dag.tasks)) {
    return { ok: false, error: "dag-runner: tasks must be an array" };
  }
  const ids = new Set<string>();
  for (const t of dag.tasks) {
    if (typeof t.id !== "string" || t.id.length === 0) {
      return { ok: false, error: "dag-runner: task.id must be a non-empty string" };
    }
    if (ids.has(t.id)) {
      return { ok: false, error: `dag-runner: duplicate task id "${t.id}"` };
    }
    ids.add(t.id);
  }
  // Validate deps reference known IDs.
  for (const t of dag.tasks) {
    for (const d of t.deps) {
      if (!ids.has(d)) {
        return { ok: false, error: `dag-runner: task "${t.id}" deps unknown task "${d}"` };
      }
      if (d === t.id) {
        return { ok: false, error: `dag-runner: task "${t.id}" cannot depend on itself` };
      }
    }
  }
  // Kahn's algorithm — produces topo order partitioned into waves.
  const indegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const t of dag.tasks) {
    indegree.set(t.id, t.deps.length);
    adj.set(t.id, []);
  }
  for (const t of dag.tasks) {
    for (const d of t.deps) {
      adj.get(d)?.push(t.id);
    }
  }
  const waves: string[][] = [];
  let frontier: string[] = [];
  for (const t of dag.tasks) {
    if ((indegree.get(t.id) ?? 0) === 0) frontier.push(t.id);
  }
  let processed = 0;
  while (frontier.length > 0) {
    waves.push([...frontier].sort());
    const nextFrontier: string[] = [];
    for (const id of frontier) {
      processed += 1;
      for (const child of adj.get(id) ?? []) {
        const newDeg = (indegree.get(child) ?? 0) - 1;
        indegree.set(child, newDeg);
        if (newDeg === 0) nextFrontier.push(child);
      }
    }
    frontier = nextFrontier;
  }
  if (processed !== dag.tasks.length) {
    const remaining = dag.tasks.filter((t) => (indegree.get(t.id) ?? 0) > 0).map((t) => t.id);
    return {
      ok: false,
      error: `dag-runner: cycle detected involving tasks [${remaining.join(", ")}]`,
    };
  }
  return { ok: true, plan: { waves: Object.freeze(waves.map((w) => Object.freeze(w))) } };
}

/**
 * Run a DAG. Topologically schedules tasks into parallel waves. Returns the
 * per-task results. If a task fails and stopOnFirstFailure is true (default),
 * downstream waves are skipped and remaining tasks do NOT run.
 */
export async function runDag(dag: Dag, options: RunDagOptions = {}): Promise<DagRunResult> {
  const planResult = computeExecutionPlan(dag);
  if (!planResult.ok) {
    return {
      ok: false,
      results: new Map(),
      executedWaves: [],
      error: planResult.error,
    };
  }
  const runner = options.runner ?? builtInPureRunner;
  const stopOnFirstFailure = options.stopOnFirstFailure !== false;
  const taskById = new Map<string, DagTask>();
  for (const t of dag.tasks) taskById.set(t.id, t);
  const results = new Map<string, TaskRunOutput>();
  const executedWaves: string[][] = [];
  let aborted = false;
  for (const wave of planResult.plan.waves) {
    if (aborted) break;
    const promises = wave.map((id) => runOne(id, taskById, results, runner));
    const settled = await Promise.all(promises);
    executedWaves.push([...wave]);
    let waveHasFailure = false;
    for (let i = 0; i < wave.length; i += 1) {
      const id = wave[i];
      const out = settled[i];
      if (id === undefined || out === undefined) continue;
      results.set(id, out);
      if (!out.ok) waveHasFailure = true;
    }
    if (waveHasFailure && stopOnFirstFailure) {
      aborted = true;
    }
  }
  const allOk = !aborted && [...results.values()].every((r) => r.ok);
  return {
    ok: allOk,
    results,
    executedWaves: Object.freeze(executedWaves.map((w) => Object.freeze(w))),
  };
}

// ── Internals ───────────────────────────────────────────────

async function runOne(
  id: string,
  taskById: Map<string, DagTask>,
  prior: Map<string, TaskRunOutput>,
  runner: TaskRunner,
): Promise<TaskRunOutput> {
  const task = taskById.get(id);
  if (!task) {
    return { ok: false, output: null, error: `dag-runner: missing task "${id}"` };
  }
  try {
    return await runner({ task, priorResults: prior });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, output: null, error: reason };
  }
}

// ── Built-in pure runner ────────────────────────────────────

async function builtInPureRunner(input: TaskRunInput): Promise<TaskRunOutput> {
  switch (input.task.type) {
    case "noop":
      return { ok: true, output: null };
    case "constant":
    case "value":
      return { ok: true, output: input.task.params?.["value"] ?? null };
    case "join": {
      const joined = Object.fromEntries(
        input.task.deps.map((dep) => [dep, input.priorResults.get(dep)?.output ?? null]),
      );
      return { ok: true, output: joined };
    }
    default:
      return {
        ok: false,
        output: null,
        error: `dag-runner: unsupported task type "${input.task.type}" without a supplied runner`,
      };
  }
}
