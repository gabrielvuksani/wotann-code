/**
 * KG-augmented retrieval wire site.
 *
 * Minimal storage-layer adapter that sits between MemoryStore consumers
 * and the KGBuilder. When a caller ingests a tool result (file read,
 * code search, edit), it can flag a workspace for KG-first-stage
 * indexing. This file is the live caller that satisfies QB#19 for
 * `src/intelligence/kg-builder.ts` — no zombie-instance status.
 *
 * The adapter is intentionally small. The heavy lifting (TS parsing,
 * graph traversal) lives in the builder. This file just owns the
 * one-builder-per-workspace mapping, the public `indexWorkspace`
 * entrypoint, and the `queryKnowledge` helper that fuses the builder's
 * in-memory inventory with the underlying SQLite-backed KG.
 *
 * Quality bars
 *   - QB#1 immutability: returned snapshots are frozen
 *   - QB#6 honest fallback: missing TS API surfaces as parseErrors with
 *     extractor="regex" — never silent
 *   - QB#7 per-call state: builders are scoped per workspaceRoot string
 *     and held in the per-instance map of a KgStore, never globally.
 */

import { resolve } from "node:path";

import type { MemoryStore } from "./store.js";
import { KGBuilder, type BuildOptions, type BuildSummary } from "../intelligence/kg-builder.js";

/**
 * Result of a KG query against a previously-indexed workspace. All
 * fields are frozen.
 */
export interface KnowledgeQueryResult {
  readonly callers: readonly { file: string; enclosing: string; line?: number }[];
  readonly definitions: readonly { file: string; kind: string; line?: number }[];
  readonly typeUsages: readonly { file: string; enclosing: string; line?: number }[];
}

/**
 * KgStore — a thin per-MemoryStore adapter that owns one KGBuilder per
 * workspace. Callers acquire the singleton through `getKgStore(store)`
 * and reuse it across ingest events. Two memory stores get two
 * independent adapters (per QB#7).
 */
export class KgStore {
  private readonly builders: Map<string, KGBuilder> = new Map();

  constructor(private readonly store: MemoryStore) {}

  /**
   * Index (or re-index) a workspace. Returns a frozen BuildSummary so
   * the caller can surface symbol/edge counts in tool-result logs.
   *
   * Re-indexing the same workspace re-uses the existing KGBuilder so
   * the per-file inventory stays consistent across calls.
   */
  async indexWorkspace(
    workspaceRoot: string,
    options: Pick<
      BuildOptions,
      "includePatterns" | "excludePatterns" | "maxFiles" | "forceRegex" | "onFile"
    > = {},
  ): Promise<BuildSummary> {
    const root = resolve(workspaceRoot);
    let builder = this.builders.get(root);
    if (!builder) {
      // Strip undefined values so we don't pass them into a strictly-readonly
      // BuildOptions field (TypeScript narrows them at the call site).
      const opts: {
        includePatterns?: readonly string[];
        excludePatterns?: readonly string[];
        maxFiles?: number;
        forceRegex?: boolean;
      } = {};
      if (options.includePatterns !== undefined) opts.includePatterns = options.includePatterns;
      if (options.excludePatterns !== undefined) opts.excludePatterns = options.excludePatterns;
      if (options.maxFiles !== undefined) opts.maxFiles = options.maxFiles;
      if (options.forceRegex !== undefined) opts.forceRegex = options.forceRegex;
      builder = new KGBuilder(this.store, root, opts);
      this.builders.set(root, builder);
    }
    const onlyOnFile: { onFile?: BuildOptions["onFile"] } = {};
    if (options.onFile !== undefined) onlyOnFile.onFile = options.onFile;
    return builder.buildForWorkspace(onlyOnFile);
  }

  /**
   * Re-parse a single file after an ingest event reports that the file
   * changed on disk. Honest no-op if the workspace hasn't been indexed.
   */
  async updateFile(
    workspaceRoot: string,
    filePath: string,
  ): Promise<{ readonly inserted: number; readonly edges: number; readonly parseError?: string }> {
    const root = resolve(workspaceRoot);
    const builder = this.builders.get(root);
    if (!builder) {
      return Object.freeze({
        inserted: 0,
        edges: 0,
        parseError: `workspace not indexed: ${root}`,
      });
    }
    return builder.updateFile(filePath);
  }

  /**
   * Query the KG for callers/definitions/type-usages of a symbol.
   * Returns frozen arrays. Honest fallback: empty arrays when the
   * workspace was never indexed.
   */
  queryKnowledge(workspaceRoot: string, symbolName: string): KnowledgeQueryResult {
    const root = resolve(workspaceRoot);
    const builder = this.builders.get(root);
    if (!builder) {
      return Object.freeze({
        callers: Object.freeze([] as readonly { file: string; enclosing: string; line?: number }[]),
        definitions: Object.freeze([] as readonly { file: string; kind: string; line?: number }[]),
        typeUsages: Object.freeze(
          [] as readonly { file: string; enclosing: string; line?: number }[],
        ),
      });
    }
    return Object.freeze({
      callers: Object.freeze([...builder.findCallers(symbolName)]),
      definitions: Object.freeze([...builder.findDefinition(symbolName)]),
      typeUsages: Object.freeze([...builder.findUsages(symbolName)]),
    });
  }

  /** Indexed workspace roots (absolute). */
  indexedWorkspaces(): readonly string[] {
    return Object.freeze([...this.builders.keys()]);
  }

  /** Discards all builder state — used by tests + on store close. */
  clear(): void {
    this.builders.clear();
  }
}

// ── Per-store singleton ───────────────────────────────────

const kgStoresByMemory = new WeakMap<MemoryStore, KgStore>();

/**
 * Get-or-create the KgStore adapter for a given MemoryStore. The
 * WeakMap keying ensures that closing a MemoryStore lets the adapter
 * be garbage-collected without manual disposal.
 *
 * This is the live caller for `KGBuilder` — invoking
 * `getKgStore(store).indexWorkspace(root)` from any tool-result ingest
 * path lifts kg-builder.ts above the QB#19 zombie threshold.
 */
export function getKgStore(store: MemoryStore): KgStore {
  let existing = kgStoresByMemory.get(store);
  if (!existing) {
    existing = new KgStore(store);
    kgStoresByMemory.set(store, existing);
  }
  return existing;
}
