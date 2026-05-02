/**
 * Langflow visual flow-engine shape —
 * inspired by https://github.com/langflow-ai/langflow.
 *
 * WHAT
 *   A typed flow document with `nodes`, `edges`, and `viewport`. Each
 *   node has `data` and a `template` of typed input slots; edges
 *   carry source/target socket coordinates. Provides a STRUCTURAL
 *   validator that detects orphan slots, dangling edges, and
 *   missing required slots.
 *
 * WHY
 *   Langflow's serialized format is a de-facto standard among visual
 *   LLM-flow tools. WOTANN tooling that imports/exports such files
 *   needs a typed shape and validator. Sits in `dify-flow/` to share
 *   types with the Dify builder; the two formats are conceptually
 *   close but use different node taxonomies.
 *
 * QUALITY BARS
 *   QB #6  honest validation — never throws.
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

export interface LangflowSlot {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  /** True when bound by an incoming edge. */
  readonly bound?: boolean;
}

export interface LangflowNode {
  readonly id: string;
  readonly typeName: string;
  readonly template: readonly LangflowSlot[];
  readonly data: Readonly<Record<string, unknown>>;
}

export interface LangflowEdge {
  readonly id: string;
  readonly sourceNode: string;
  readonly sourceHandle: string;
  readonly targetNode: string;
  readonly targetHandle: string;
}

export interface LangflowViewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface LangflowDoc {
  readonly id: string;
  readonly nodes: readonly LangflowNode[];
  readonly edges: readonly LangflowEdge[];
  readonly viewport: LangflowViewport;
}

// ── Validation ────────────────────────────────────────────

export interface LangflowIssue {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
}

export interface LangflowReport {
  readonly ok: boolean;
  readonly issues: readonly LangflowIssue[];
}

/**
 * Validate the shape of a Langflow document. Checks unique node/edge
 * ids, edges resolve to existing nodes + sockets, required slots are
 * either edge-bound or have data, and viewport.zoom is a positive
 * finite number.
 */
export function validateLangflow(doc: LangflowDoc): LangflowReport {
  const issues: LangflowIssue[] = [];

  if (typeof doc.id !== "string" || doc.id.length === 0) {
    issues.push({ severity: "error", message: "Doc id must be non-empty" });
  }

  // Nodes
  const nodeMap = new Map<string, LangflowNode>();
  for (const n of doc.nodes) {
    if (nodeMap.has(n.id)) {
      issues.push({
        severity: "error",
        message: `Duplicate node id: ${n.id}`,
        nodeId: n.id,
      });
    } else {
      nodeMap.set(n.id, n);
    }
    // Slot name uniqueness within a node
    const slotNames = new Set<string>();
    for (const s of n.template) {
      if (slotNames.has(s.name)) {
        issues.push({
          severity: "error",
          message: `Node ${n.id} has duplicate slot ${s.name}`,
          nodeId: n.id,
        });
      } else {
        slotNames.add(s.name);
      }
    }
  }

  // Edges
  const edgeIds = new Set<string>();
  const incomingByNodeSlot = new Map<string, number>();
  for (const e of doc.edges) {
    if (edgeIds.has(e.id)) {
      issues.push({
        severity: "error",
        message: `Duplicate edge id: ${e.id}`,
        edgeId: e.id,
      });
    } else {
      edgeIds.add(e.id);
    }
    const src = nodeMap.get(e.sourceNode);
    const tgt = nodeMap.get(e.targetNode);
    if (src === undefined) {
      issues.push({
        severity: "error",
        message: `Edge ${e.id} references unknown sourceNode ${e.sourceNode}`,
        edgeId: e.id,
      });
    }
    if (tgt === undefined) {
      issues.push({
        severity: "error",
        message: `Edge ${e.id} references unknown targetNode ${e.targetNode}`,
        edgeId: e.id,
      });
    } else {
      const slot = tgt.template.find((s) => s.name === e.targetHandle);
      if (slot === undefined) {
        issues.push({
          severity: "error",
          message: `Edge ${e.id} targets unknown slot ${e.targetNode}.${e.targetHandle}`,
          edgeId: e.id,
        });
      } else {
        const key = `${e.targetNode}.${e.targetHandle}`;
        incomingByNodeSlot.set(key, (incomingByNodeSlot.get(key) ?? 0) + 1);
      }
    }
  }

  // Required slots: must be either bound by incoming edge OR have data
  for (const n of doc.nodes) {
    for (const s of n.template) {
      if (!s.required) continue;
      const hasIncoming = (incomingByNodeSlot.get(`${n.id}.${s.name}`) ?? 0) > 0;
      const hasData = Object.prototype.hasOwnProperty.call(n.data, s.name);
      if (!hasIncoming && !hasData) {
        issues.push({
          severity: "error",
          message: `Required slot ${n.id}.${s.name} is unbound (no edge, no data)`,
          nodeId: n.id,
        });
      }
    }
  }

  // Viewport
  if (!Number.isFinite(doc.viewport.zoom) || doc.viewport.zoom <= 0) {
    issues.push({
      severity: "error",
      message: `viewport.zoom must be > 0, got ${doc.viewport.zoom}`,
    });
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  return { ok: !hasErrors, issues };
}
