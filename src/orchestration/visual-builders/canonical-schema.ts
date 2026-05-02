/**
 * canonical-schema — union schema for visual-builder flows.
 *
 * Sim, Flowise, Langflow, n8n, and Coze each persist node-graph flows in
 * different JSON shapes. This module defines a CANONICAL schema and
 * provides translation helpers in both directions for two of the most
 * common builders (sim, flowise). Adding a third builder requires only
 * a `from` + `to` pair.
 *
 * Pure transformation layer — no IO, no env reads. Callers handle
 * persistence.
 *
 * Pattern source: simstudioai/sim, FlowiseAI/Flowise, n8n-io/n8n.
 */
export type CanonicalNodeKind = "input" | "output" | "llm" | "tool" | "branch" | "loop" | "subflow";

export interface CanonicalNode {
  readonly id: string;
  readonly kind: CanonicalNodeKind;
  readonly label: string;
  readonly config: Readonly<Record<string, string | number | boolean>>;
}

export interface CanonicalEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** Optional named port — supports branch nodes with multiple outputs. */
  readonly port?: string;
}

export interface CanonicalFlow {
  readonly version: 1;
  readonly nodes: readonly CanonicalNode[];
  readonly edges: readonly CanonicalEdge[];
  readonly meta: Readonly<{
    name: string;
    description?: string;
    sourceBuilder?: string;
  }>;
}

// ── Visual Builder Registry (round-63 merge) ─────────────
//
// Closes the audit's "visual-builders catalog → canonical-schema.ts"
// finding from round 63: the deleted curated-catalog had a registry
// that the schema importer needed for `meta.sourceBuilder` validation
// + a "supported builders" listing for `wotann import-flow --list`.
//
// Registry merged inline so the canonical-schema module is the single
// source of truth: when a new fromX/toX pair is added, register the
// builder here so imports can validate its sourceBuilder slug.

export type VisualBuilderRuntime = "self-hosted" | "cloud" | "embedded";

export interface VisualBuilderEntry {
  readonly id: string;
  readonly repoUrl: string;
  readonly runtime: VisualBuilderRuntime;
  readonly schemaSlug: string;
  readonly licenseSpdx: string;
}

export const VISUAL_BUILDERS: readonly VisualBuilderEntry[] = Object.freeze([
  {
    id: "conductor",
    repoUrl: "https://github.com/conductor-oss/conductor",
    runtime: "self-hosted" as const,
    schemaSlug: "conductor-workflow-dsl",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "coze-flow",
    repoUrl: "https://github.com/coze-dev/coze-loop",
    runtime: "cloud" as const,
    schemaSlug: "coze-flow-canvas",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "dify",
    repoUrl: "https://github.com/langgenius/dify",
    runtime: "self-hosted" as const,
    schemaSlug: "dify-workflow",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "flowise",
    repoUrl: "https://github.com/FlowiseAI/Flowise",
    runtime: "self-hosted" as const,
    schemaSlug: "flowise-canvas",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "n8n",
    repoUrl: "https://github.com/n8n-io/n8n",
    runtime: "self-hosted" as const,
    schemaSlug: "n8n-workflow",
    licenseSpdx: "Sustainable-Use-1.0",
  },
  {
    id: "sim",
    repoUrl: "https://github.com/simstudioai/sim",
    runtime: "self-hosted" as const,
    schemaSlug: "sim-graph",
    licenseSpdx: "Apache-2.0",
  },
]);

export const VISUAL_BUILDER_IDS: readonly string[] = Object.freeze(
  VISUAL_BUILDERS.map((b) => b.id),
);

/** Look up a builder by id; returns null when the id isn't registered. */
export function findVisualBuilder(id: string): VisualBuilderEntry | null {
  for (const b of VISUAL_BUILDERS) if (b.id === id) return b;
  return null;
}

/** True when `id` is a registered builder slug — used for sourceBuilder
 *  validation when ingesting an external CanonicalFlow. */
export function isRegisteredVisualBuilder(id: string): boolean {
  return findVisualBuilder(id) !== null;
}

/** All builders matching a runtime. Useful for `--list-builders --runtime=self-hosted`. */
export function buildersByRuntime(runtime: VisualBuilderRuntime): readonly VisualBuilderEntry[] {
  const out: VisualBuilderEntry[] = [];
  for (const b of VISUAL_BUILDERS) if (b.runtime === runtime) out.push(b);
  return out;
}

// ── Sim ────────────────────────────────────────────────────

export interface SimGraph {
  readonly graph: {
    readonly id: string;
    readonly name: string;
    readonly nodes: ReadonlyArray<{
      readonly id: string;
      readonly type: string;
      readonly label?: string;
      readonly data?: Record<string, string | number | boolean>;
    }>;
    readonly edges: ReadonlyArray<{
      readonly id: string;
      readonly source: string;
      readonly target: string;
      readonly sourceHandle?: string;
    }>;
  };
}

function simKindToCanonical(simType: string): CanonicalNodeKind {
  if (simType === "input" || simType === "start") return "input";
  if (simType === "output" || simType === "end") return "output";
  if (simType.startsWith("llm")) return "llm";
  if (simType.startsWith("tool") || simType.startsWith("function")) return "tool";
  if (simType === "branch" || simType === "router") return "branch";
  if (simType === "loop" || simType === "while") return "loop";
  return "subflow";
}

export function fromSim(sim: SimGraph): CanonicalFlow {
  const nodes: CanonicalNode[] = sim.graph.nodes.map((n) => ({
    id: n.id,
    kind: simKindToCanonical(n.type),
    label: n.label ?? n.type,
    config: n.data ?? {},
  }));
  const edges: CanonicalEdge[] = sim.graph.edges.map((e) =>
    e.sourceHandle !== undefined
      ? { id: e.id, from: e.source, to: e.target, port: e.sourceHandle }
      : { id: e.id, from: e.source, to: e.target },
  );
  return {
    version: 1,
    nodes,
    edges,
    meta: { name: sim.graph.name, sourceBuilder: "sim" },
  };
}

export function toSim(flow: CanonicalFlow, id: string): SimGraph {
  return {
    graph: {
      id,
      name: flow.meta.name,
      nodes: flow.nodes.map((n) => ({
        id: n.id,
        type: n.kind,
        label: n.label,
        data: { ...n.config },
      })),
      edges: flow.edges.map((e) =>
        e.port !== undefined
          ? { id: e.id, source: e.from, target: e.to, sourceHandle: e.port }
          : { id: e.id, source: e.from, target: e.to },
      ),
    },
  };
}

// ── Flowise ────────────────────────────────────────────────

export interface FlowiseGraph {
  readonly chatflowId: string;
  readonly name: string;
  readonly flowData: {
    readonly nodes: ReadonlyArray<{
      readonly id: string;
      readonly data: { readonly type: string; readonly label?: string };
      readonly inputs?: Record<string, string | number | boolean>;
    }>;
    readonly edges: ReadonlyArray<{
      readonly id: string;
      readonly source: string;
      readonly target: string;
    }>;
  };
}

function flowiseKindToCanonical(t: string): CanonicalNodeKind {
  if (t === "ChatInput") return "input";
  if (t === "ChatOutput") return "output";
  if (t.startsWith("ChatModel") || t.startsWith("LLM")) return "llm";
  if (t.startsWith("Tool")) return "tool";
  return "subflow";
}

export function fromFlowise(g: FlowiseGraph): CanonicalFlow {
  const nodes: CanonicalNode[] = g.flowData.nodes.map((n) => ({
    id: n.id,
    kind: flowiseKindToCanonical(n.data.type),
    label: n.data.label ?? n.data.type,
    config: n.inputs ?? {},
  }));
  const edges: CanonicalEdge[] = g.flowData.edges.map((e) => ({
    id: e.id,
    from: e.source,
    to: e.target,
  }));
  return {
    version: 1,
    nodes,
    edges,
    meta: { name: g.name, sourceBuilder: "flowise" },
  };
}

/** Validate canonical flow: edges must reference known node ids. */
export function validateFlow(flow: CanonicalFlow): readonly string[] {
  const ids = new Set<string>(flow.nodes.map((n) => n.id));
  const issues: string[] = [];
  for (const e of flow.edges) {
    if (!ids.has(e.from)) issues.push(`edge ${e.id}: unknown 'from' node ${e.from}`);
    if (!ids.has(e.to)) issues.push(`edge ${e.id}: unknown 'to' node ${e.to}`);
  }
  return issues;
}
