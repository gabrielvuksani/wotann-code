/**
 * data-loaders/registry — port of llama_index's `BaseReader` registry.
 *
 * Typed `DataLoader` interface plus a small in-memory registry. Loaders are
 * pure async functions that turn a path or buffer into `LoadedDoc[]`.
 *
 * No state outside the registry instance. Callers register loaders during
 * setup and consume them via the registry's `load()` dispatch.
 *
 * Stdlib-only built-ins: markdown, json, csv, jsonl. Each is its own file
 * (≤300 LOC). This module is the wiring + types.
 */

// ── Public types ───────────────────────────────────────────────

export interface LoadedDoc {
  /** Stable identifier (typically `path` + offset for multi-doc files). */
  readonly id: string;
  readonly text: string;
  /** Absolute path (or virtual key for buffer loads). */
  readonly source: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface LoadOk {
  readonly ok: true;
  readonly docs: readonly LoadedDoc[];
}

export interface LoadErr {
  readonly ok: false;
  readonly error: string;
  readonly hint?: string;
}

export type LoadResult = LoadOk | LoadErr;

export interface LoadOptions {
  /** When loading from a file path, override the auto-detected MIME / kind. */
  readonly kind?: string;
  /** Caller-supplied buffer; if provided, `path` is treated as a virtual id. */
  readonly buffer?: string;
}

export interface DataLoader {
  /** Stable kind tag (e.g. "markdown", "json"). Used for dispatch. */
  readonly kind: string;
  /** Lower-case extensions this loader claims (with leading dot). */
  readonly extensions: readonly string[];
  /** Load from a path (or a buffer if `opts.buffer` provided). */
  readonly load: (path: string, opts?: LoadOptions) => Promise<LoadResult>;
}

// ── Registry ───────────────────────────────────────────────────

export class DataLoaderRegistry {
  private readonly byKind: Map<string, DataLoader>;
  private readonly byExt: Map<string, DataLoader>;

  constructor(initial: readonly DataLoader[] = []) {
    this.byKind = new Map();
    this.byExt = new Map();
    for (const l of initial) this.register(l);
  }

  register(loader: DataLoader): void {
    this.byKind.set(loader.kind, loader);
    for (const ext of loader.extensions) {
      this.byExt.set(ext.toLowerCase(), loader);
    }
  }

  has(kind: string): boolean {
    return this.byKind.has(kind);
  }

  list(): readonly DataLoader[] {
    return Array.from(this.byKind.values());
  }

  resolve(pathOrKind: string, opts?: LoadOptions): DataLoader | undefined {
    if (opts?.kind) {
      return this.byKind.get(opts.kind);
    }
    // First try as a kind exact match.
    const direct = this.byKind.get(pathOrKind);
    if (direct) return direct;
    // Otherwise treat as a path and look at the extension.
    const idx = pathOrKind.lastIndexOf(".");
    if (idx === -1) return undefined;
    const ext = pathOrKind.slice(idx).toLowerCase();
    return this.byExt.get(ext);
  }

  async load(path: string, opts?: LoadOptions): Promise<LoadResult> {
    const loader = this.resolve(path, opts);
    if (!loader) {
      return {
        ok: false,
        error: `no DataLoader registered for ${opts?.kind ? `kind=${opts.kind}` : `path=${path}`}`,
        hint: "register a loader via DataLoaderRegistry.register() before calling load()",
      };
    }
    return loader.load(path, opts);
  }
}

/** Build a registry pre-loaded with the four stdlib loaders. */
export async function defaultRegistry(): Promise<DataLoaderRegistry> {
  const [markdown, json, csv, jsonl] = await Promise.all([
    import("./markdown.js").then((m) => m.markdownLoader),
    import("./json.js").then((m) => m.jsonLoader),
    import("./csv.js").then((m) => m.csvLoader),
    import("./jsonl.js").then((m) => m.jsonlLoader),
  ]);
  return new DataLoaderRegistry([markdown, json, csv, jsonl]);
}
