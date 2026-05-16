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

// ── Dify / Langflow / Coze wires (round-75) ──────────────
// QB #6 honest validation; QB #7 per-call state; QB #11 only call site
// is parseVisualBuilder below.
// prettier-ignore
import { validateApp, type DifyApp, type DifyNodeKind } from "../dify-flow/builder.js";
// prettier-ignore
import { validateLangflow, type LangflowDoc } from "../dify-flow/langflow-engine.js";
// prettier-ignore
import { validateFlow as validateCozeFlow, type CozeFlow, type CozeNodeKind } from "../coze-flow/flow.js";

// prettier-ignore
const DIFY_TO_CANONICAL: Readonly<Record<DifyNodeKind, CanonicalNodeKind>> = Object.freeze({ start: "input", end: "output", llm: "llm", "knowledge-retrieval": "subflow", classifier: "branch", code: "tool", "http-request": "tool", "template-transform": "tool" });
// prettier-ignore
const COZE_TO_CANONICAL: Readonly<Record<CozeNodeKind, CanonicalNodeKind>> = Object.freeze({ start: "input", end: "output", llm: "llm", code: "tool", tool: "tool", branch: "branch", loop: "loop", subflow: "subflow" });

function langflowKindToCanonical(t: string): CanonicalNodeKind {
  const s = t.toLowerCase();
  if (s.includes("chatinput") || s === "input" || s === "start") return "input";
  if (s.includes("chatoutput") || s === "output" || s === "end") return "output";
  if (s.includes("llm") || s.includes("chatmodel")) return "llm";
  if (s.includes("tool") || s.includes("agent")) return "tool";
  if (s.includes("router") || s.includes("if") || s.includes("switch")) return "branch";
  if (s.includes("loop")) return "loop";
  return "subflow";
}

function configFromUnknown(
  raw: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string | number | boolean>> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw))
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
  return out;
}

// HONEST STUB: DifyApp validator does not model edges (they live in
// workflow graph metadata not on this shape). Emit empty edges.
export function fromDify(app: DifyApp): CanonicalFlow {
  // prettier-ignore
  const nodes: CanonicalNode[] = app.nodes.map((n) => ({ id: n.id, kind: DIFY_TO_CANONICAL[n.kind], label: n.title, config: configFromUnknown(n.config) }));
  // prettier-ignore
  return Object.freeze({ version: 1 as const, nodes: Object.freeze(nodes), edges: Object.freeze([] as readonly CanonicalEdge[]), meta: Object.freeze({ name: app.name, sourceBuilder: "dify" }) });
}

export function fromLangflow(doc: LangflowDoc): CanonicalFlow {
  // prettier-ignore
  const nodes: CanonicalNode[] = doc.nodes.map((n) => ({ id: n.id, kind: langflowKindToCanonical(n.typeName), label: n.typeName, config: configFromUnknown(n.data) }));
  // prettier-ignore
  const edges: CanonicalEdge[] = doc.edges.map((e) => ({ id: e.id, from: e.sourceNode, to: e.targetNode, port: e.sourceHandle }));
  // prettier-ignore
  return Object.freeze({ version: 1 as const, nodes: Object.freeze(nodes), edges: Object.freeze(edges), meta: Object.freeze({ name: doc.id, sourceBuilder: "langflow" }) });
}

export function fromCoze(flow: CozeFlow): CanonicalFlow {
  // prettier-ignore
  const nodes: CanonicalNode[] = flow.nodes.map((n) => ({ id: n.id, kind: COZE_TO_CANONICAL[n.kind], label: n.label, config: configFromUnknown(n.config) }));
  // prettier-ignore
  const edges: CanonicalEdge[] = flow.edges.map((e) => e.condition !== undefined ? ({ id: e.id, from: e.fromNodeId, to: e.toNodeId, port: e.condition }) : ({ id: e.id, from: e.fromNodeId, to: e.toNodeId }));
  // prettier-ignore
  return Object.freeze({ version: 1 as const, nodes: Object.freeze(nodes), edges: Object.freeze(edges), meta: Object.freeze({ name: flow.id, sourceBuilder: "coze-flow" }) });
}

// prettier-ignore
export type VisualBuilderParseInput = { kind: "sim"; input: SimGraph } | { kind: "flowise"; input: FlowiseGraph } | { kind: "dify"; input: DifyApp } | { kind: "langflow"; input: LangflowDoc } | { kind: "coze-flow"; input: CozeFlow };
// prettier-ignore
export type VisualBuilderParseResult = { readonly ok: true; readonly flow: CanonicalFlow } | { readonly ok: false; readonly reason: string; readonly issues?: readonly string[] };

/** Unified dispatcher. QB #6 honest failures, QB #7 per-call state. */
export function parseVisualBuilder(req: VisualBuilderParseInput): VisualBuilderParseResult {
  if (req.kind === "sim") return { ok: true, flow: fromSim(req.input) };
  if (req.kind === "flowise") return { ok: true, flow: fromFlowise(req.input) };
  // prettier-ignore
  if (req.kind === "dify") { const r = validateApp(req.input); return r.ok ? { ok: true, flow: fromDify(req.input) } : { ok: false, reason: "invalid dify app", issues: r.issues.map((i) => i.message) }; }
  // prettier-ignore
  if (req.kind === "langflow") { const r = validateLangflow(req.input); return r.ok ? { ok: true, flow: fromLangflow(req.input) } : { ok: false, reason: "invalid langflow doc", issues: r.issues.map((i) => i.message) }; }
  // prettier-ignore
  if (req.kind === "coze-flow") { const r = validateCozeFlow(req.input); return r.ok ? { ok: true, flow: fromCoze(req.input) } : { ok: false, reason: "invalid coze flow", issues: r.issues.map((i) => i.message) }; }
  const exhaustive: never = req;
  // prettier-ignore
  return { ok: false, reason: `unsupported builder kind: ${String((exhaustive as { kind?: unknown }).kind ?? "unknown")}` };
}
