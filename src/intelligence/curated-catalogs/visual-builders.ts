/**
 * visual-builders — curated catalog of visual workflow builders.
 *
 * Sim, Flowise, Langflow, n8n, Conductor, and Coze share a common pattern:
 * a node graph rendered in a canvas UI, persisted as JSON, executed by a
 * runtime. WOTANN doesn't ship a canvas — but the canonical-schema module
 * (see ../../orchestration/visual-builders/canonical-schema.ts) lets users
 * import flows authored in any of these tools.
 *
 * This catalog is the discovery surface for that import path. Pure data.
 */
export type VisualBuilderRuntime = "self-hosted" | "cloud" | "embedded";

export interface VisualBuilderEntry {
  readonly id: string;
  readonly repoUrl: string;
  readonly runtime: VisualBuilderRuntime;
  readonly schemaSlug: string;
  readonly licenseSpdx: string;
}

export const VISUAL_BUILDERS: readonly VisualBuilderEntry[] = [
  {
    id: "conductor",
    repoUrl: "https://github.com/conductor-oss/conductor",
    runtime: "self-hosted",
    schemaSlug: "conductor-workflow-dsl",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "coze-flow",
    repoUrl: "https://github.com/coze-dev/coze-loop",
    runtime: "cloud",
    schemaSlug: "coze-flow-canvas",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "dify",
    repoUrl: "https://github.com/langgenius/dify",
    runtime: "self-hosted",
    schemaSlug: "dify-workflow",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "flowise",
    repoUrl: "https://github.com/FlowiseAI/Flowise",
    runtime: "self-hosted",
    schemaSlug: "flowise-canvas",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "n8n",
    repoUrl: "https://github.com/n8n-io/n8n",
    runtime: "self-hosted",
    schemaSlug: "n8n-workflow",
    licenseSpdx: "Sustainable-Use-1.0",
  },
  {
    id: "sim",
    repoUrl: "https://github.com/simstudioai/sim",
    runtime: "self-hosted",
    schemaSlug: "sim-graph",
    licenseSpdx: "Apache-2.0",
  },
];

export function findVisualBuilder(id: string): VisualBuilderEntry | null {
  for (const b of VISUAL_BUILDERS) {
    if (b.id === id) return b;
  }
  return null;
}

export function buildersByRuntime(runtime: VisualBuilderRuntime): readonly VisualBuilderEntry[] {
  const out: VisualBuilderEntry[] = [];
  for (const b of VISUAL_BUILDERS) {
    if (b.runtime === runtime) out.push(b);
  }
  return out;
}

export const VISUAL_BUILDER_COUNT: number = VISUAL_BUILDERS.length;
