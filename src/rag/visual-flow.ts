/**
 * visual-flow — port of langflow + Flowise's visual-flow definition.
 *
 * Pure logic only — NO UI, NO React. We expose:
 *   - Typed `FlowDefinition` (nodes + edges).
 *   - `validateFlow(def)` — returns structural errors (cycles, dangling edges,
 *     unknown node types, duplicate ids).
 *   - `topologicalOrder(def)` — Kahn's algorithm; deterministic by node id.
 *   - `runFlow(def, registry, input)` — executes nodes in topo order, threading
 *     each node's output through downstream edges into the next node's input.
 *
 * `NodeRegistry` is caller-supplied: a map from `node.type` → an async
 * `(params, inputs) => output` function. Inputs are keyed by source node id;
 * outputs are stored under each node's id and returned in `outputs`.
 *
 * Quality bars: pure functions (`runFlow` aside, which is async), immutable
 * inputs, ≤300 LOC, no external deps.
 */

// ── Types ──────────────────────────────────────────────────────

export interface FlowNode {
  readonly id: string;
  readonly type: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface FlowEdge {
  readonly from: string;
  readonly to: string;
  /** Optional named port on the destination side (e.g. "context" vs "query"). */
  readonly port?: string;
}

export interface FlowDefinition {
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
}

export interface FlowValidationError {
  readonly code: "duplicate-id" | "unknown-node-ref" | "cycle" | "unknown-node-type";
  readonly message: string;
  readonly nodeId?: string;
}

export interface FlowValidationResult {
  readonly ok: boolean;
  readonly errors: readonly FlowValidationError[];
}

// ── Node registry ──────────────────────────────────────────────

export interface NodeContext {
  /** Inputs keyed by source node id (or "<sourceId>:<port>" for ported edges). */
  readonly inputs: Readonly<Record<string, unknown>>;
  /** Top-level flow input (passed to entry nodes too). */
  readonly flowInput: unknown;
}

export type NodeRunner = (
  params: Readonly<Record<string, unknown>>,
  ctx: NodeContext,
) => Promise<unknown> | unknown;

export type NodeRegistry = Readonly<Record<string, NodeRunner>>;

// ── Validation ─────────────────────────────────────────────────

export function validateFlow(def: FlowDefinition, registry?: NodeRegistry): FlowValidationResult {
  const errors: FlowValidationError[] = [];
  const ids = new Set<string>();
  for (const node of def.nodes) {
    if (ids.has(node.id)) {
      errors.push({
        code: "duplicate-id",
        message: `duplicate node id: ${node.id}`,
        nodeId: node.id,
      });
    } else {
      ids.add(node.id);
    }
    if (registry && !(node.type in registry)) {
      errors.push({
        code: "unknown-node-type",
        message: `node ${node.id} has unknown type: ${node.type}`,
        nodeId: node.id,
      });
    }
  }
  for (const edge of def.edges) {
    if (!ids.has(edge.from)) {
      errors.push({
        code: "unknown-node-ref",
        message: `edge.from references unknown node: ${edge.from}`,
      });
    }
    if (!ids.has(edge.to)) {
      errors.push({
        code: "unknown-node-ref",
        message: `edge.to references unknown node: ${edge.to}`,
      });
    }
  }
  if (errors.length === 0) {
    const cycle = detectCycle(def);
    if (cycle.length > 0) {
      errors.push({
        code: "cycle",
        message: `cycle detected: ${cycle.join(" -> ")}`,
      });
    }
  }
  return { ok: errors.length === 0, errors };
}

function buildAdjacency(def: FlowDefinition): {
  readonly outgoing: Map<string, string[]>;
  readonly indegree: Map<string, number>;
} {
  const outgoing = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const n of def.nodes) {
    outgoing.set(n.id, []);
    indegree.set(n.id, 0);
  }
  for (const e of def.edges) {
    if (!outgoing.has(e.from) || !indegree.has(e.to)) continue;
    outgoing.get(e.from)?.push(e.to);
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  }
  // Sort outgoing for determinism.
  for (const list of outgoing.values()) list.sort();
  return { outgoing, indegree };
}

function detectCycle(def: FlowDefinition): readonly string[] {
  const { outgoing } = buildAdjacency(def);
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const n of def.nodes) color.set(n.id, WHITE);
  const stack: string[] = [];

  function dfs(id: string): readonly string[] {
    color.set(id, GRAY);
    stack.push(id);
    const next = outgoing.get(id) ?? [];
    for (const nxt of next) {
      const c = color.get(nxt) ?? WHITE;
      if (c === GRAY) {
        const idx = stack.indexOf(nxt);
        return stack.slice(idx).concat(nxt);
      }
      if (c === WHITE) {
        const found = dfs(nxt);
        if (found.length > 0) return found;
      }
    }
    color.set(id, BLACK);
    stack.pop();
    return [];
  }

  for (const n of def.nodes) {
    if ((color.get(n.id) ?? WHITE) === WHITE) {
      const found = dfs(n.id);
      if (found.length > 0) return found;
    }
  }
  return [];
}

// ── Topological order ──────────────────────────────────────────

export function topologicalOrder(def: FlowDefinition): readonly string[] {
  const { outgoing, indegree } = buildAdjacency(def);
  const queue: string[] = [];
  for (const [id, deg] of indegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort();
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined) break;
    order.push(id);
    for (const next of outgoing.get(id) ?? []) {
      const d = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, d);
      if (d === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }
  return order;
}

// ── Runner ─────────────────────────────────────────────────────

export interface FlowRunOk {
  readonly ok: true;
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly order: readonly string[];
}

export interface FlowRunErr {
  readonly ok: false;
  readonly stage: "validation" | "node";
  readonly error: string;
  readonly nodeId?: string;
}

export type FlowRunResult = FlowRunOk | FlowRunErr;

export async function runFlow(
  def: FlowDefinition,
  registry: NodeRegistry,
  flowInput: unknown,
): Promise<FlowRunResult> {
  const v = validateFlow(def, registry);
  if (!v.ok) {
    return {
      ok: false,
      stage: "validation",
      error: v.errors.map((e) => `[${e.code}] ${e.message}`).join("; "),
    };
  }
  const order = topologicalOrder(def);
  const incoming = new Map<string, FlowEdge[]>();
  for (const n of def.nodes) incoming.set(n.id, []);
  for (const e of def.edges) incoming.get(e.to)?.push(e);

  const outputs = new Map<string, unknown>();
  const byId = new Map(def.nodes.map((n) => [n.id, n] as const));
  for (const id of order) {
    const node = byId.get(id);
    if (!node) continue;
    const inputs: Record<string, unknown> = {};
    for (const e of incoming.get(id) ?? []) {
      const key = e.port ? `${e.from}:${e.port}` : e.from;
      inputs[key] = outputs.get(e.from);
    }
    const runner = registry[node.type];
    if (!runner) {
      return {
        ok: false,
        stage: "node",
        error: `no runner for node type: ${node.type}`,
        nodeId: id,
      };
    }
    try {
      const out = await runner(node.params ?? {}, { inputs, flowInput });
      outputs.set(id, out);
    } catch (err) {
      return {
        ok: false,
        stage: "node",
        error: err instanceof Error ? err.message : String(err),
        nodeId: id,
      };
    }
  }
  return {
    ok: true,
    outputs: Object.fromEntries(outputs),
    order,
  };
}
