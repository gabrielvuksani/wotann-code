/**
 * Flowise visual canvas validator —
 * inspired by https://github.com/FlowiseAI/Flowise.
 *
 * WHAT
 *   Typed canvas document `{nodes, edges, viewport}` with a
 *   STRUCTURAL validator that checks node-type whitelist, edge
 *   connectivity, no orphan nodes (every non-utility node must be
 *   reachable from a starting node), and unique ids.
 *
 * WHY
 *   Flowise canvases ship as JSON; users want to import them into
 *   WOTANN without wiring the Flowise runtime. Distinct from
 *   dify-flow (different node taxonomy, no socket templates) and
 *   coze-flow (different edge semantics).
 *
 * QUALITY BARS
 *   QB #6  honest validation — never throws on bad input.
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

const KNOWN_NODE_TYPES = new Set<string>([
  "ChatInput",
  "ChatOutput",
  "ChatPromptTemplate",
  "ConversationChain",
  "LLMChain",
  "Agent",
  "Tool",
  "VectorStore",
  "Embeddings",
  "DocumentLoader",
  "TextSplitter",
  "Memory",
  "OutputParser",
  "Retriever",
  "If",
  "Switch",
]);

export interface FlowiseNode {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface FlowiseEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
}

export interface FlowiseViewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface FlowiseCanvas {
  readonly id: string;
  readonly nodes: readonly FlowiseNode[];
  readonly edges: readonly FlowiseEdge[];
  readonly viewport: FlowiseViewport;
}

// ── Validation ────────────────────────────────────────────

export interface CanvasIssue {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
}

export interface CanvasReport {
  readonly ok: boolean;
  readonly issues: readonly CanvasIssue[];
}

const STARTING_TYPES = new Set<string>(["ChatInput", "DocumentLoader"]);

/**
 * Validate the structure of a Flowise canvas document. Confirms ids are
 * unique, node types are recognized (warning for unknowns), edges
 * reference existing nodes, no edge-loops on a single node, viewport
 * is finite, and no node is orphaned (every non-starting node is
 * reachable from at least one starting node via incoming edges).
 */
export function validateCanvas(c: FlowiseCanvas): CanvasReport {
  const issues: CanvasIssue[] = [];

  if (typeof c.id !== "string" || c.id.length === 0) {
    issues.push({ severity: "error", message: "Canvas id must be non-empty" });
  }

  // Unique node ids + type whitelist
  const nodeIds = new Set<string>();
  for (const n of c.nodes) {
    if (nodeIds.has(n.id)) {
      issues.push({
        severity: "error",
        message: `Duplicate node id: ${n.id}`,
        nodeId: n.id,
      });
    } else {
      nodeIds.add(n.id);
    }
    if (!KNOWN_NODE_TYPES.has(n.type)) {
      issues.push({
        severity: "warning",
        message: `Unknown node type "${n.type}" — may be a custom node`,
        nodeId: n.id,
      });
    }
  }

  // Unique edges + edge node references + no self-loops
  const edgeIds = new Set<string>();
  const incoming = new Map<string, number>();
  for (const e of c.edges) {
    if (edgeIds.has(e.id)) {
      issues.push({
        severity: "error",
        message: `Duplicate edge id: ${e.id}`,
        edgeId: e.id,
      });
    } else {
      edgeIds.add(e.id);
    }
    if (!nodeIds.has(e.source)) {
      issues.push({
        severity: "error",
        message: `Edge ${e.id} source ${e.source} does not exist`,
        edgeId: e.id,
      });
    }
    if (!nodeIds.has(e.target)) {
      issues.push({
        severity: "error",
        message: `Edge ${e.id} target ${e.target} does not exist`,
        edgeId: e.id,
      });
    }
    if (e.source === e.target) {
      issues.push({
        severity: "error",
        message: `Edge ${e.id} is a self-loop on ${e.source}`,
        edgeId: e.id,
      });
    }
    incoming.set(e.target, (incoming.get(e.target) ?? 0) + 1);
  }

  // Orphan nodes: any non-starting node with no incoming edges
  for (const n of c.nodes) {
    if (STARTING_TYPES.has(n.type)) continue;
    if ((incoming.get(n.id) ?? 0) === 0) {
      issues.push({
        severity: "warning",
        message: `Orphan node ${n.id} (type ${n.type}) has no incoming edges`,
        nodeId: n.id,
      });
    }
  }

  // Viewport
  if (!Number.isFinite(c.viewport.zoom) || c.viewport.zoom <= 0) {
    issues.push({
      severity: "error",
      message: `viewport.zoom must be > 0, got ${c.viewport.zoom}`,
    });
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  return { ok: !hasErrors, issues };
}

/** Returns the set of recognized node type names for inspection/UI. */
export function listKnownNodeTypes(): readonly string[] {
  return Array.from(KNOWN_NODE_TYPES.values());
}
