/**
 * RAPTOR-style hierarchical tree summarization.
 *
 * The algorithm is intentionally dependency-injected:
 * - callers provide embeddings, so this can use local BGE, provider embeddings,
 *   or test vectors without fabricating model outputs;
 * - callers provide abstractive summarization, so the memory layer never emits
 *   pretend summaries from a hardcoded template;
 * - callers may provide a clusterer. The default is a deterministic centroid
 *   agglomerator that keeps the feature real without adding a native UMAP/GMM
 *   dependency to every install.
 */

export interface RaptorDocument {
  readonly id: string;
  readonly text: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type RaptorNodeKind = "leaf" | "summary";

export interface RaptorNode {
  readonly id: string;
  readonly kind: RaptorNodeKind;
  readonly level: number;
  readonly text: string;
  readonly embedding: readonly number[];
  readonly childIds: readonly string[];
  readonly parentIds: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RaptorTree {
  readonly nodes: ReadonlyMap<string, RaptorNode>;
  readonly leafIds: readonly string[];
  readonly rootIds: readonly string[];
  readonly maxLevel: number;
}

export interface RaptorSummaryInput {
  readonly level: number;
  readonly childIds: readonly string[];
  readonly texts: readonly string[];
}

export interface RaptorBuildOptions {
  readonly embed: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>;
  readonly summarize: (input: RaptorSummaryInput) => Promise<string>;
  readonly cluster?: RaptorClusterer;
  readonly maxChildrenPerCluster?: number;
  readonly maxLevels?: number;
  readonly similarityThreshold?: number;
}

export type RaptorClusterer = (
  nodes: readonly RaptorNode[],
  options: Required<Pick<RaptorBuildOptions, "maxChildrenPerCluster" | "similarityThreshold">>,
) => readonly (readonly string[])[];

export interface RaptorSearchOptions {
  readonly embedQuery: (query: string) => Promise<readonly number[]>;
  readonly topK?: number;
  readonly branchFactor?: number;
  readonly includeSummaries?: boolean;
  readonly includeLeaves?: boolean;
}

export interface RaptorHit {
  readonly node: RaptorNode;
  readonly score: number;
  readonly path: readonly string[];
}

export async function buildRaptorTree(
  documents: readonly RaptorDocument[],
  options: RaptorBuildOptions,
): Promise<RaptorTree> {
  validateDocuments(documents);
  validateBuildOptions(options);
  const maxChildrenPerCluster = options.maxChildrenPerCluster ?? 4;
  const maxLevels = options.maxLevels ?? 6;
  const similarityThreshold = options.similarityThreshold ?? 0.72;
  const cluster = options.cluster ?? defaultRaptorClusterer;

  const leafEmbeddings = await embedTexts(options.embed, documents.map((doc) => doc.text));
  const nodes = new Map<string, RaptorNode>();
  let currentLevelIds: readonly string[] = documents.map((doc, index) => {
    const node: RaptorNode = freezeNode({
      id: doc.id,
      kind: "leaf",
      level: 0,
      text: doc.text,
      embedding: leafEmbeddings[index] ?? [],
      childIds: [],
      parentIds: [],
      ...(doc.metadata ? { metadata: doc.metadata } : {}),
    });
    nodes.set(node.id, node);
    return node.id;
  });

  let maxLevel = 0;
  for (let level = 1; level <= maxLevels && currentLevelIds.length > 1; level++) {
    const currentNodes = currentLevelIds.map((id) => mustGet(nodes, id));
    const clustered = normalizeClusters(
      cluster(currentNodes, { maxChildrenPerCluster, similarityThreshold }),
      currentLevelIds,
      maxChildrenPerCluster,
    );
    if (clustered.length === currentLevelIds.length && clustered.every((ids) => ids.length === 1)) {
      break;
    }

    const summaries = await Promise.all(
      clustered.map((childIds) =>
        options.summarize({
          level,
          childIds,
          texts: childIds.map((id) => mustGet(nodes, id).text),
        }),
      ),
    );
    const summaryEmbeddings = await embedTexts(options.embed, summaries);
    const nextIds: string[] = [];

    clustered.forEach((childIds, index) => {
      const id = `raptor:L${level}:${index}:${stableClusterSuffix(childIds)}`;
      const summary = summaries[index]?.trim() ?? "";
      if (summary.length === 0) {
        throw new Error(`RAPTOR summarizer returned empty summary for cluster ${id}`);
      }
      const parent: RaptorNode = freezeNode({
        id,
        kind: "summary",
        level,
        text: summary,
        embedding: summaryEmbeddings[index] ?? [],
        childIds,
        parentIds: [],
      });
      nodes.set(parent.id, parent);
      nextIds.push(parent.id);
      for (const childId of childIds) {
        const child = mustGet(nodes, childId);
        nodes.set(childId, freezeNode({ ...child, parentIds: [...child.parentIds, parent.id] }));
      }
    });

    currentLevelIds = nextIds;
    maxLevel = level;
  }

  return freezeTree({
    nodes,
    leafIds: documents.map((doc) => doc.id),
    rootIds: currentLevelIds,
    maxLevel,
  });
}

export async function searchRaptorTree(
  tree: RaptorTree,
  query: string,
  options: RaptorSearchOptions,
): Promise<readonly RaptorHit[]> {
  if (query.trim().length === 0) throw new Error("RAPTOR query must be non-empty");
  const topK = Math.max(1, options.topK ?? 8);
  const branchFactor = Math.max(1, options.branchFactor ?? 3);
  const includeSummaries = options.includeSummaries ?? true;
  const includeLeaves = options.includeLeaves ?? true;
  const queryEmbedding = await options.embedQuery(query);
  validateEmbedding(queryEmbedding, "query");

  const hits: RaptorHit[] = [];
  let frontier = scoreNodes(tree, tree.rootIds, queryEmbedding, []);
  while (frontier.length > 0 && hits.length < topK) {
    const selected = frontier.sort((a, b) => b.score - a.score).slice(0, branchFactor);
    frontier = [];
    for (const hit of selected) {
      const include =
        (hit.node.kind === "summary" && includeSummaries) || (hit.node.kind === "leaf" && includeLeaves);
      if (include) hits.push(hit);
      if (hit.node.childIds.length > 0) {
        frontier.push(...scoreNodes(tree, hit.node.childIds, queryEmbedding, [...hit.path, hit.node.id]));
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, topK);
}

export const defaultRaptorClusterer: RaptorClusterer = (nodes, options) => {
  const remaining = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const clusters: string[][] = [];
  while (remaining.length > 0) {
    const seed = remaining.shift();
    if (!seed) break;
    const scored = remaining
      .map((candidate) => ({ candidate, score: cosine(seed.embedding, candidate.embedding) }))
      .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));
    const cluster = [seed.id];
    for (const { candidate, score } of scored) {
      if (cluster.length >= options.maxChildrenPerCluster) break;
      if (score < options.similarityThreshold) continue;
      cluster.push(candidate.id);
    }
    for (const id of cluster.slice(1)) {
      const index = remaining.findIndex((node) => node.id === id);
      if (index !== -1) remaining.splice(index, 1);
    }
    clusters.push(cluster);
  }
  return clusters;
};

function scoreNodes(
  tree: RaptorTree,
  ids: readonly string[],
  queryEmbedding: readonly number[],
  path: readonly string[],
): RaptorHit[] {
  return ids.map((id) => {
    const node = mustGet(tree.nodes, id);
    return { node, score: cosine(queryEmbedding, node.embedding), path };
  });
}

async function embedTexts(
  embed: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>,
  texts: readonly string[],
): Promise<readonly (readonly number[])[]> {
  const embeddings = await embed(texts);
  if (embeddings.length !== texts.length) {
    throw new Error(`RAPTOR embedder returned ${embeddings.length} vectors for ${texts.length} texts`);
  }
  embeddings.forEach((embedding, index) => validateEmbedding(embedding, `embedding[${index}]`));
  return embeddings;
}

function normalizeClusters(
  clusters: readonly (readonly string[])[],
  expectedIds: readonly string[],
  maxChildrenPerCluster: number,
): readonly (readonly string[])[] {
  const expected = new Set(expectedIds);
  const seen = new Set<string>();
  const normalized: string[][] = [];
  for (const cluster of clusters) {
    if (cluster.length === 0) continue;
    if (cluster.length > maxChildrenPerCluster) {
      throw new Error(`RAPTOR cluster size ${cluster.length} exceeds maxChildrenPerCluster ${maxChildrenPerCluster}`);
    }
    const ids: string[] = [];
    for (const id of cluster) {
      if (!expected.has(id)) throw new Error(`RAPTOR cluster references unknown node: ${id}`);
      if (seen.has(id)) throw new Error(`RAPTOR cluster references duplicate node: ${id}`);
      seen.add(id);
      ids.push(id);
    }
    normalized.push(ids);
  }
  for (const id of expectedIds) {
    if (!seen.has(id)) normalized.push([id]);
  }
  return normalized;
}

function validateDocuments(documents: readonly RaptorDocument[]): void {
  if (documents.length === 0) throw new Error("RAPTOR requires at least one document");
  const seen = new Set<string>();
  for (const doc of documents) {
    if (!doc.id.trim()) throw new Error("RAPTOR document id must be non-empty");
    if (seen.has(doc.id)) throw new Error(`RAPTOR duplicate document id: ${doc.id}`);
    if (!doc.text.trim()) throw new Error(`RAPTOR document ${doc.id} text must be non-empty`);
    seen.add(doc.id);
  }
}

function validateBuildOptions(options: RaptorBuildOptions): void {
  if (typeof options.embed !== "function") throw new Error("RAPTOR embed function is required");
  if (typeof options.summarize !== "function") throw new Error("RAPTOR summarize function is required");
  if ((options.maxChildrenPerCluster ?? 4) < 2) {
    throw new Error("RAPTOR maxChildrenPerCluster must be at least 2");
  }
  if ((options.maxLevels ?? 6) < 1) throw new Error("RAPTOR maxLevels must be at least 1");
}

function validateEmbedding(embedding: readonly number[], label: string): void {
  if (!Array.isArray(embedding) || embedding.length === 0) {
    throw new Error(`RAPTOR ${label} must be a non-empty numeric vector`);
  }
  for (const value of embedding) {
    if (!Number.isFinite(value)) throw new Error(`RAPTOR ${label} contains non-finite value`);
  }
}

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new Error(`RAPTOR vector dimension mismatch: ${a.length} != ${b.length}`);
  let dot = 0;
  let an = 0;
  let bn = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    an += av * av;
    bn += bv * bv;
  }
  if (an === 0 || bn === 0) return 0;
  return dot / (Math.sqrt(an) * Math.sqrt(bn));
}

function stableClusterSuffix(ids: readonly string[]): string {
  return ids.map((id) => id.replace(/[^a-zA-Z0-9._-]+/g, "-")).join("+").slice(0, 80);
}

function mustGet<T>(map: ReadonlyMap<string, T>, id: string): T {
  const value = map.get(id);
  if (!value) throw new Error(`RAPTOR node not found: ${id}`);
  return value;
}

function freezeNode(node: RaptorNode): RaptorNode {
  return Object.freeze({
    ...node,
    embedding: Object.freeze([...node.embedding]),
    childIds: Object.freeze([...node.childIds]),
    parentIds: Object.freeze([...node.parentIds]),
  });
}

function freezeTree(tree: {
  readonly nodes: Map<string, RaptorNode>;
  readonly leafIds: readonly string[];
  readonly rootIds: readonly string[];
  readonly maxLevel: number;
}): RaptorTree {
  return Object.freeze({
    nodes: new Map(tree.nodes),
    leafIds: Object.freeze([...tree.leafIds]),
    rootIds: Object.freeze([...tree.rootIds]),
    maxLevel: tree.maxLevel,
  });
}
