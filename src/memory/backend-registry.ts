import type { Episode, EpisodeEvent, EpisodeQuery, EpisodeSummary } from "./episodic-memory.js";
import { EpisodicMemory } from "./episodic-memory.js";
import {
  createSqliteVecBackend,
  isSqliteVecAvailable,
  type SqliteVecBackend,
  type SqliteVecBackendConfig,
} from "./sqlite-vec-backend.js";
import type { BuildOptions, BuildSummary } from "../intelligence/kg-builder.js";

export type MemoryBackendKind = "vector" | "episodic" | "graph";

export interface MemoryBackend {
  readonly id: string;
  readonly kind: MemoryBackendKind;
  readonly label: string;
  healthCheck(): boolean | Promise<boolean>;
  close?(): void | Promise<void>;
}

export interface VectorMemoryBackend extends MemoryBackend, SqliteVecBackend {
  readonly kind: "vector";
}

export interface EpisodicMemoryBackend extends MemoryBackend {
  readonly kind: "episodic";
  startEpisode(taskDescription: string, provider: string, model: string): string;
  recordEvent(
    type: EpisodeEvent["type"],
    description: string,
    metadata?: {
      file?: string;
      tokensUsed?: number;
      cost?: number;
      extra?: Record<string, unknown>;
    },
  ): void;
  completeEpisode(outcome: Episode["outcome"]): Episode | null;
  searchEpisodes(query: EpisodeQuery): readonly EpisodeSummary[];
  recallEpisode(episodeId: string): Episode | null;
}

export interface KgStoreLike {
  indexWorkspace(
    workspaceRoot: string,
    options?: Pick<
      BuildOptions,
      "includePatterns" | "excludePatterns" | "maxFiles" | "forceRegex" | "onFile"
    >,
  ): Promise<BuildSummary>;
  queryKnowledge(
    workspaceRoot: string,
    symbolName: string,
  ): {
    readonly callers: readonly { file: string; enclosing: string; line?: number }[];
    readonly definitions: readonly { file: string; kind: string; line?: number }[];
    readonly typeUsages: readonly { file: string; enclosing: string; line?: number }[];
  };
  indexedWorkspaces(): readonly string[];
  clear(): void;
}

export interface GraphMemoryBackend extends MemoryBackend {
  readonly kind: "graph";
  indexWorkspace(
    workspaceRoot: string,
    options?: Pick<
      BuildOptions,
      "includePatterns" | "excludePatterns" | "maxFiles" | "forceRegex" | "onFile"
    >,
  ): Promise<BuildSummary>;
  querySymbol(workspaceRoot: string, symbolName: string): ReturnType<KgStoreLike["queryKnowledge"]>;
  indexedWorkspaces(): readonly string[];
}

export interface MemoryBackendDescriptor<TConfig = unknown, TBackend extends MemoryBackend = MemoryBackend> {
  readonly id: string;
  readonly kind: MemoryBackendKind;
  readonly label: string;
  readonly description: string;
  isAvailable(): boolean | Promise<boolean>;
  create(config: TConfig): TBackend;
}

export class MemoryBackendRegistry {
  private readonly descriptors = new Map<string, MemoryBackendDescriptor<unknown, MemoryBackend>>();

  register<TConfig, TBackend extends MemoryBackend>(
    descriptor: MemoryBackendDescriptor<TConfig, TBackend>,
  ): void {
    if (!/^[a-z][a-z0-9_-]*$/.test(descriptor.id)) {
      throw new Error(`Invalid memory backend id: ${descriptor.id}`);
    }
    this.descriptors.set(
      descriptor.id,
      descriptor as MemoryBackendDescriptor<unknown, MemoryBackend>,
    );
  }

  get<TConfig, TBackend extends MemoryBackend>(
    id: string,
  ): MemoryBackendDescriptor<TConfig, TBackend> | null {
    return (this.descriptors.get(id) as MemoryBackendDescriptor<TConfig, TBackend> | undefined) ?? null;
  }

  list(kind?: MemoryBackendKind): readonly MemoryBackendDescriptor<unknown, MemoryBackend>[] {
    const descriptors = [...this.descriptors.values()];
    return Object.freeze(kind ? descriptors.filter((descriptor) => descriptor.kind === kind) : descriptors);
  }

  create<TConfig, TBackend extends MemoryBackend>(id: string, config: TConfig): TBackend {
    const descriptor = this.get<TConfig, TBackend>(id);
    if (!descriptor) {
      throw new Error(`Unknown memory backend: ${id}`);
    }
    return descriptor.create(config);
  }
}

export const defaultMemoryBackendRegistry = new MemoryBackendRegistry();

export function registerMemoryBackend<TConfig, TBackend extends MemoryBackend>(
  descriptor: MemoryBackendDescriptor<TConfig, TBackend>,
  registry: MemoryBackendRegistry = defaultMemoryBackendRegistry,
): void {
  registry.register(descriptor);
}

export function listMemoryBackends(
  kind?: MemoryBackendKind,
  registry: MemoryBackendRegistry = defaultMemoryBackendRegistry,
): readonly MemoryBackendDescriptor<unknown, MemoryBackend>[] {
  return registry.list(kind);
}

export function createMemoryBackend<TConfig, TBackend extends MemoryBackend>(
  id: string,
  config: TConfig,
  registry: MemoryBackendRegistry = defaultMemoryBackendRegistry,
): TBackend {
  return registry.create<TConfig, TBackend>(id, config);
}

export function createSqliteVecMemoryBackend(config: SqliteVecBackendConfig): VectorMemoryBackend {
  const backend = createSqliteVecBackend(config);
  return {
    ...backend,
    id: "sqlite-vec",
    kind: "vector",
    label: "SQLite vec0",
    healthCheck: () => isSqliteVecAvailable(),
  };
}

export function createFileEpisodicMemoryBackend(config: {
  readonly wotannDir: string;
}): EpisodicMemoryBackend {
  const episodic = new EpisodicMemory(config.wotannDir);
  return {
    id: "episodic-files",
    kind: "episodic",
    label: "File episodic memory",
    healthCheck: () => true,
    startEpisode: (taskDescription, provider, model) =>
      episodic.startEpisode(taskDescription, provider, model),
    recordEvent: (type, description, metadata) => episodic.recordEvent(type, description, metadata),
    completeEpisode: (outcome) => episodic.completeEpisode(outcome),
    searchEpisodes: (query) => episodic.search(query),
    recallEpisode: (episodeId) => episodic.recall(episodeId),
  };
}

export function createKgStoreGraphMemoryBackend(config: {
  readonly kgStore: KgStoreLike;
}): GraphMemoryBackend {
  return {
    id: "kg-store",
    kind: "graph",
    label: "Knowledge graph store",
    healthCheck: () => true,
    close: () => config.kgStore.clear(),
    indexWorkspace: (workspaceRoot, options) => config.kgStore.indexWorkspace(workspaceRoot, options),
    querySymbol: (workspaceRoot, symbolName) => config.kgStore.queryKnowledge(workspaceRoot, symbolName),
    indexedWorkspaces: () => config.kgStore.indexedWorkspaces(),
  };
}

registerMemoryBackend<SqliteVecBackendConfig, VectorMemoryBackend>({
  id: "sqlite-vec",
  kind: "vector",
  label: "SQLite vec0",
  description: "Native sqlite-vec dense vector backend for local semantic memory.",
  isAvailable: () => isSqliteVecAvailable(),
  create: createSqliteVecMemoryBackend,
});

registerMemoryBackend<{ readonly wotannDir: string }, EpisodicMemoryBackend>({
  id: "episodic-files",
  kind: "episodic",
  label: "File episodic memory",
  description: "Filesystem-backed episodic task narrative backend.",
  isAvailable: () => true,
  create: createFileEpisodicMemoryBackend,
});

registerMemoryBackend<{ readonly kgStore: KgStoreLike }, GraphMemoryBackend>({
  id: "kg-store",
  kind: "graph",
  label: "Knowledge graph store",
  description: "Adapter over WOTANN's live KG workspace index.",
  isAvailable: () => true,
  create: createKgStoreGraphMemoryBackend,
});
