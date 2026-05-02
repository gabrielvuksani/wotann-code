/**
 * Coze flow definition — port of coze-studio
 * (https://github.com/coze-dev/coze-studio) flow shape.
 *
 * WHAT
 *   A typed, immutable shape for "flows" in coze-studio: a DAG of
 *   nodes connected by edges, with typed parameters. This module
 *   defines the shape and provides VALIDATION ONLY — no runtime
 *   execution. Execution lives in the existing dag-runner.
 *
 * WHY
 *   coze-studio's flow format is its public API; tools that emit/import
 *   flows need a typed validator. WOTANN's existing dag-runner is fine
 *   for execution but doesn't validate the coze-shaped flow document
 *   (which has different field names and edge semantics).
 *
 * QUALITY BARS
 *   QB #6  honest validation — `validateFlow` returns a structured
 *          report; never throws on a bad flow.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads.
 */

// ── Types ─────────────────────────────────────────────────

export type CozeNodeKind =
  | "start"
  | "end"
  | "llm"
  | "code"
  | "tool"
  | "branch"
  | "loop"
  | "subflow";

export interface CozeNode {
  readonly id: string;
  readonly kind: CozeNodeKind;
  readonly label: string;
  /** Free-form node config — type checked at the consumer, not here. */
  readonly config: Readonly<Record<string, unknown>>;
}

export interface CozeEdge {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  /** Optional condition string; only meaningful when fromNode is `branch`. */
  readonly condition?: string;
}

export interface CozeParam {
  readonly name: string;
  readonly type: "string" | "number" | "boolean" | "object" | "array";
  readonly required: boolean;
}

export interface CozeFlow {
  readonly id: string;
  readonly nodes: readonly CozeNode[];
  readonly edges: readonly CozeEdge[];
  readonly params: readonly CozeParam[];
}

// ── Validation ────────────────────────────────────────────

export interface FlowValidationIssue {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
}

export interface FlowValidationReport {
  readonly ok: boolean;
  readonly issues: readonly FlowValidationIssue[];
}

/**
 * Validate a coze flow's STRUCTURE: unique ids, edges that reference
 * existing nodes, exactly one start node, at least one end node, and
 * branch nodes that supply edge conditions.
 *
 * Does NOT validate node config or runtime semantics — those are
 * consumer concerns.
 */
export function validateFlow(flow: CozeFlow): FlowValidationReport {
  const issues: FlowValidationIssue[] = [];

  // Unique node ids
  const seenNodeIds = new Set<string>();
  for (const n of flow.nodes) {
    if (seenNodeIds.has(n.id)) {
      issues.push({
        severity: "error",
        message: `Duplicate node id: ${n.id}`,
        nodeId: n.id,
      });
    } else {
      seenNodeIds.add(n.id);
    }
  }

  // Unique edge ids
  const seenEdgeIds = new Set<string>();
  for (const e of flow.edges) {
    if (seenEdgeIds.has(e.id)) {
      issues.push({
        severity: "error",
        message: `Duplicate edge id: ${e.id}`,
        edgeId: e.id,
      });
    } else {
      seenEdgeIds.add(e.id);
    }
    if (!seenNodeIds.has(e.fromNodeId)) {
      issues.push({
        severity: "error",
        message: `Edge ${e.id} references unknown fromNodeId ${e.fromNodeId}`,
        edgeId: e.id,
      });
    }
    if (!seenNodeIds.has(e.toNodeId)) {
      issues.push({
        severity: "error",
        message: `Edge ${e.id} references unknown toNodeId ${e.toNodeId}`,
        edgeId: e.id,
      });
    }
  }

  // Exactly one start, at least one end
  const startCount = flow.nodes.filter((n) => n.kind === "start").length;
  const endCount = flow.nodes.filter((n) => n.kind === "end").length;
  if (startCount !== 1) {
    issues.push({
      severity: "error",
      message: `Expected exactly 1 start node, got ${startCount}`,
    });
  }
  if (endCount === 0) {
    issues.push({ severity: "error", message: "No end node found" });
  }

  // Branch nodes need edge conditions
  for (const n of flow.nodes) {
    if (n.kind !== "branch") continue;
    const outgoing = flow.edges.filter((e) => e.fromNodeId === n.id);
    if (outgoing.length === 0) {
      issues.push({
        severity: "warning",
        message: `Branch node ${n.id} has no outgoing edges`,
        nodeId: n.id,
      });
      continue;
    }
    for (const e of outgoing) {
      if (!e.condition || e.condition.length === 0) {
        issues.push({
          severity: "warning",
          message: `Branch edge ${e.id} from ${n.id} has no condition`,
          edgeId: e.id,
        });
      }
    }
  }

  // Param name uniqueness
  const seenParams = new Set<string>();
  for (const p of flow.params) {
    if (seenParams.has(p.name)) {
      issues.push({
        severity: "error",
        message: `Duplicate param name: ${p.name}`,
      });
    } else {
      seenParams.add(p.name);
    }
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  return { ok: !hasErrors, issues };
}
