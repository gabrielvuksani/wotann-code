/**
 * repo-knowledge/graph — package-level repository knowledge graph.
 *
 * Distinct from `intelligence/code-graph.ts`: code-graph models intra-file
 * SYMBOLS (functions, classes, calls). This module models intra-repo
 * PACKAGES (npm/cargo/go modules), the manifest dependencies between
 * them, the build graph (which package builds before which), and version
 * pin metadata.
 *
 * This is a PURE DATA LAYER. The caller supplies discovered package
 * manifests; we structure them. We do NOT walk the filesystem here so
 * the data layer stays deterministic and testable (QB#7).
 *
 * Build-graph parsing: callers can pass a manifest that has explicit
 * "buildBefore" or "dependsOn" arrays; we wire those into the graph.
 * If absent, we infer from the dependency edges.
 *
 * Pattern source: GitNexus / Nx-graph / dependency-graph CLI tools.
 */
export type RepoEcosystem = "npm" | "cargo" | "gomod" | "pip" | "maven" | "generic";

export interface PackageManifest {
  readonly name: string;
  readonly version: string;
  readonly ecosystem: RepoEcosystem;
  readonly path: string;
  /** Direct dependencies (name -> version specifier). */
  readonly deps: Readonly<Record<string, string>>;
  /** Optional explicit build-order hints. */
  readonly buildBefore?: readonly string[];
}

export interface PackageNode {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly ecosystem: RepoEcosystem;
  readonly path: string;
}

export type DependencyEdgeKind = "depends-on" | "builds-before";

export interface DependencyEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: DependencyEdgeKind;
  /** Version specifier from the manifest (e.g. "^1.2.3"). Empty for build edges. */
  readonly versionSpec: string;
}

export interface RepoGraph {
  readonly nodes: readonly PackageNode[];
  readonly edges: readonly DependencyEdge[];
  readonly stats: Readonly<{
    packages: number;
    dependencyEdges: number;
    buildEdges: number;
    builtAt: string;
  }>;
}

/**
 * Build the graph from a list of manifests. Pure transform.
 * Caller supplies `now` (ISO-8601 string) so tests are deterministic.
 */
export function buildRepoGraph(manifests: readonly PackageManifest[], now: string): RepoGraph {
  const nodes: PackageNode[] = manifests.map((m) => ({
    id: m.name,
    name: m.name,
    version: m.version,
    ecosystem: m.ecosystem,
    path: m.path,
  }));

  const idSet = new Set<string>(nodes.map((n) => n.id));
  const edges: DependencyEdge[] = [];

  for (const m of manifests) {
    for (const [depName, spec] of Object.entries(m.deps)) {
      if (idSet.has(depName)) {
        edges.push({
          from: m.name,
          to: depName,
          kind: "depends-on",
          versionSpec: spec,
        });
      }
    }
    for (const before of m.buildBefore ?? []) {
      if (idSet.has(before)) {
        edges.push({
          from: m.name,
          to: before,
          kind: "builds-before",
          versionSpec: "",
        });
      }
    }
  }

  const dependencyEdges = edges.filter((e) => e.kind === "depends-on").length;
  const buildEdges = edges.filter((e) => e.kind === "builds-before").length;

  return {
    nodes,
    edges,
    stats: {
      packages: nodes.length,
      dependencyEdges,
      buildEdges,
      builtAt: now,
    },
  };
}

/** Topologically order package ids by dependency edges. Returns null on cycle. */
export function topologicalOrder(graph: RepoGraph): readonly string[] | null {
  const inDegree = new Map<string, number>();
  for (const n of graph.nodes) inDegree.set(n.id, 0);
  for (const e of graph.edges) {
    if (e.kind === "depends-on") {
      inDegree.set(e.from, (inDegree.get(e.from) ?? 0) + 1);
    }
  }
  const queue: string[] = [];
  for (const [id, d] of inDegree) if (d === 0) queue.push(id);

  const order: string[] = [];
  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined) break;
    order.push(next);
    for (const e of graph.edges) {
      if (e.kind === "depends-on" && e.to === next) {
        const d = (inDegree.get(e.from) ?? 0) - 1;
        inDegree.set(e.from, d);
        if (d === 0) queue.push(e.from);
      }
    }
  }
  return order.length === graph.nodes.length ? order : null;
}

/** Filter edges that belong to a specific from-package. */
export function depsOf(graph: RepoGraph, packageId: string): readonly DependencyEdge[] {
  const out: DependencyEdge[] = [];
  for (const e of graph.edges) {
    if (e.from === packageId && e.kind === "depends-on") out.push(e);
  }
  return out;
}

/** Filter packages that DEPEND on a given package id (reverse edges). */
export function reverseDepsOf(graph: RepoGraph, packageId: string): readonly DependencyEdge[] {
  const out: DependencyEdge[] = [];
  for (const e of graph.edges) {
    if (e.to === packageId && e.kind === "depends-on") out.push(e);
  }
  return out;
}
