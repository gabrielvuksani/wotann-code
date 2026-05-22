import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  MemoryBackendRegistry,
  createFileEpisodicMemoryBackend,
  createKgStoreGraphMemoryBackend,
  createMemoryBackend,
  defaultMemoryBackendRegistry,
  listMemoryBackends,
  registerMemoryBackend,
  type VectorMemoryBackend,
} from "../../src/memory/backend-registry.js";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "wotann-memory-backends-"));
  tempRoots.push(root);
  return root;
}

describe("memory backend registry", () => {
  it("exposes real built-in vector, episodic, and graph backend descriptors", () => {
    expect(listMemoryBackends("vector").map((descriptor) => descriptor.id)).toContain("sqlite-vec");
    expect(listMemoryBackends("episodic").map((descriptor) => descriptor.id)).toContain(
      "episodic-files",
    );
    expect(listMemoryBackends("graph").map((descriptor) => descriptor.id)).toContain("kg-store");
  });

  it("creates a functional episodic backend over the existing EpisodicMemory store", () => {
    const root = makeRoot();
    const backend = createFileEpisodicMemoryBackend({ wotannDir: root });
    const id = backend.startEpisode("fix auth refresh bugs", "openai", "gpt-5");
    backend.recordEvent("decision", "reuse existing token refresher");
    const episode = backend.completeEpisode("success");

    expect(episode?.id).toBe(id);
    expect(backend.searchEpisodes({ searchText: "auth" }).map((summary) => summary.id)).toContain(id);
    expect(backend.recallEpisode(id)?.lessonsLearned).toEqual([]);
  });

  it("creates a graph backend adapter over a real KgStore-shaped object", async () => {
    const indexed: string[] = [];
    const backend = createKgStoreGraphMemoryBackend({
      kgStore: {
        async indexWorkspace(workspaceRoot) {
          indexed.push(workspaceRoot);
          return { filesScanned: 1, symbolsInserted: 2, edgesInserted: 3, parseErrors: [] };
        },
        queryKnowledge() {
          return {
            callers: [{ file: "src/a.ts", enclosing: "run" }],
            definitions: [],
            typeUsages: [],
          };
        },
        indexedWorkspaces: () => indexed,
        clear: () => {
          indexed.length = 0;
        },
      },
    });

    await expect(backend.indexWorkspace("/tmp/project")).resolves.toMatchObject({
      filesScanned: 1,
    });
    expect(backend.querySymbol("/tmp/project", "run").callers).toHaveLength(1);
    expect(backend.indexedWorkspaces()).toEqual(["/tmp/project"]);
    await backend.close?.();
    expect(backend.indexedWorkspaces()).toEqual([]);
  });

  it("supports isolated third-party backend registration without mutating the default registry", () => {
    const registry = new MemoryBackendRegistry();
    const backend: VectorMemoryBackend = {
      id: "exact-vector",
      kind: "vector",
      label: "Exact vector",
      upsert: () => undefined,
      delete: () => undefined,
      knn: () => [{ id: "doc", distance: 0 }],
      searchCosine: () => [{ id: "doc", distance: 0 }],
      count: () => 1,
      version: () => "test",
      healthCheck: () => true,
    };

    registerMemoryBackend(
      {
        id: "exact-vector",
        kind: "vector",
        label: "Exact vector",
        description: "Small deterministic vector backend used by this registry test.",
        isAvailable: () => true,
        create: () => backend,
      },
      registry,
    );

    expect(createMemoryBackend<undefined, VectorMemoryBackend>("exact-vector", undefined, registry)).toBe(
      backend,
    );
    expect(defaultMemoryBackendRegistry.get("exact-vector")).toBeNull();
  });

  it("creates the registered episodic backend through the default registry", () => {
    const root = makeRoot();
    mkdirSync(root, { recursive: true });
    const backend = createMemoryBackend<{ readonly wotannDir: string }, ReturnType<typeof createFileEpisodicMemoryBackend>>(
      "episodic-files",
      { wotannDir: root },
    );
    expect(backend.healthCheck()).toBe(true);
  });
});
