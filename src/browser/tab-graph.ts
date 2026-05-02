/**
 * Tab graph — Comet-style cross-tab field piping primitive.
 *
 * Models browser tabs as nodes with named output fields, and lets the
 * caller declare typed pipes that read a value from one tab's field and
 * inject it as input to another tab's field. Distinct from
 * `tab-registry.ts` (which is the per-target ownership map) — tab-graph
 * is the data-flow layer ON TOP of the registry.
 *
 * Pure data + pure validation:
 *   - `createTabGraph()` returns a fresh graph closure
 *   - `addTab(graph, node)` registers a tab with declared field schema
 *   - `pipe(graph, source, target)` declares a pipe; rejects when fields
 *     don't exist or the resulting graph would have a cycle
 *   - `topologicalOrder(graph)` returns nodes in dependency order
 *   - `dataFor(graph, tabId, snapshots)` resolves the inbound piped
 *     values for a given tab from a snapshot map
 *
 * Quality bars: pure, immutable per call, no env reads. `pipe` returns a
 * structured envelope on failure.
 */

// ── Types ──────────────────────────────────────────────────

export interface TabFieldSchema {
  /** Field name. Caller-supplied; we treat it opaquely. */
  readonly name: string;
  /** Type tag — used purely for compatibility checks during piping. */
  readonly typeTag: string;
}

export interface TabNode {
  readonly tabId: string;
  /** URL is informational; the graph keys on `tabId`. */
  readonly url?: string;
  readonly inputs: readonly TabFieldSchema[];
  readonly outputs: readonly TabFieldSchema[];
}

export interface TabPipe {
  readonly source: { readonly tabId: string; readonly field: string };
  readonly target: { readonly tabId: string; readonly field: string };
}

export interface TabSnapshot {
  readonly tabId: string;
  readonly outputs: Readonly<Record<string, unknown>>;
}

export type AddTabResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: "duplicate-tab-id" };

export type PipeResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error:
        | "unknown-source-tab"
        | "unknown-target-tab"
        | "unknown-source-field"
        | "unknown-target-field"
        | "type-mismatch"
        | "would-cycle";
    };

export interface TabGraphSnapshot {
  readonly tabs: readonly TabNode[];
  readonly pipes: readonly TabPipe[];
}

export interface TabGraph {
  readonly addTab: (node: TabNode) => AddTabResult;
  readonly removeTab: (tabId: string) => boolean;
  readonly pipe: (pipe: TabPipe) => PipeResult;
  readonly removePipe: (pipe: TabPipe) => boolean;
  readonly snapshot: () => TabGraphSnapshot;
  readonly topologicalOrder: () => readonly string[] | null;
  readonly dataFor: (
    tabId: string,
    snapshots: ReadonlyMap<string, TabSnapshot>,
  ) => Readonly<Record<string, unknown>>;
}

// ── Helpers (pure) ─────────────────────────────────────────

function findField(fields: readonly TabFieldSchema[], name: string): TabFieldSchema | null {
  for (const f of fields) {
    if (f.name === name) return f;
  }
  return null;
}

/**
 * Detect a cycle in the directed graph implied by `pipes` extended by
 * `candidate`. Standard DFS with three-color marking.
 */
function wouldCycle(pipes: readonly TabPipe[], candidate: TabPipe): boolean {
  const adj = new Map<string, string[]>();
  for (const p of [...pipes, candidate]) {
    const list = adj.get(p.source.tabId) ?? [];
    list.push(p.target.tabId);
    adj.set(p.source.tabId, list);
  }
  const color = new Map<string, "white" | "gray" | "black">();
  function dfs(node: string): boolean {
    color.set(node, "gray");
    for (const next of adj.get(node) ?? []) {
      const c = color.get(next) ?? "white";
      if (c === "gray") return true;
      if (c === "white" && dfs(next)) return true;
    }
    color.set(node, "black");
    return false;
  }
  for (const node of adj.keys()) {
    if ((color.get(node) ?? "white") === "white") {
      if (dfs(node)) return true;
    }
  }
  return false;
}

function topoSort(tabIds: readonly string[], pipes: readonly TabPipe[]): readonly string[] | null {
  const inDeg = new Map<string, number>();
  for (const id of tabIds) inDeg.set(id, 0);
  const adj = new Map<string, string[]>();
  for (const p of pipes) {
    inDeg.set(p.target.tabId, (inDeg.get(p.target.tabId) ?? 0) + 1);
    const list = adj.get(p.source.tabId) ?? [];
    list.push(p.target.tabId);
    adj.set(p.source.tabId, list);
  }
  const ready: string[] = [];
  for (const [id, n] of inDeg) {
    if (n === 0) ready.push(id);
  }
  ready.sort();
  const out: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift();
    if (id === undefined) break;
    out.push(id);
    for (const nxt of adj.get(id) ?? []) {
      const cur = (inDeg.get(nxt) ?? 0) - 1;
      inDeg.set(nxt, cur);
      if (cur === 0) ready.push(nxt);
    }
    ready.sort();
  }
  return out.length === tabIds.length ? out : null;
}

// ── Factory ────────────────────────────────────────────────

export function createTabGraph(): TabGraph {
  const tabs = new Map<string, TabNode>();
  let pipes: TabPipe[] = [];

  function addTab(node: TabNode): AddTabResult {
    if (tabs.has(node.tabId)) return { ok: false, error: "duplicate-tab-id" };
    tabs.set(node.tabId, node);
    return { ok: true };
  }

  function removeTab(tabId: string): boolean {
    if (!tabs.delete(tabId)) return false;
    pipes = pipes.filter((p) => p.source.tabId !== tabId && p.target.tabId !== tabId);
    return true;
  }

  function pipe(p: TabPipe): PipeResult {
    const src = tabs.get(p.source.tabId);
    if (!src) return { ok: false, error: "unknown-source-tab" };
    const tgt = tabs.get(p.target.tabId);
    if (!tgt) return { ok: false, error: "unknown-target-tab" };
    const sField = findField(src.outputs, p.source.field);
    if (!sField) return { ok: false, error: "unknown-source-field" };
    const tField = findField(tgt.inputs, p.target.field);
    if (!tField) return { ok: false, error: "unknown-target-field" };
    if (sField.typeTag !== tField.typeTag) {
      return { ok: false, error: "type-mismatch" };
    }
    if (wouldCycle(pipes, p)) return { ok: false, error: "would-cycle" };
    pipes.push(p);
    return { ok: true };
  }

  function removePipe(target: TabPipe): boolean {
    const before = pipes.length;
    pipes = pipes.filter(
      (p) =>
        !(
          p.source.tabId === target.source.tabId &&
          p.source.field === target.source.field &&
          p.target.tabId === target.target.tabId &&
          p.target.field === target.target.field
        ),
    );
    return pipes.length < before;
  }

  function snapshot(): TabGraphSnapshot {
    return { tabs: Array.from(tabs.values()), pipes: pipes.slice() };
  }

  function topologicalOrder(): readonly string[] | null {
    return topoSort(Array.from(tabs.keys()), pipes);
  }

  function dataFor(
    tabId: string,
    snapshots: ReadonlyMap<string, TabSnapshot>,
  ): Readonly<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const p of pipes) {
      if (p.target.tabId !== tabId) continue;
      const srcSnap = snapshots.get(p.source.tabId);
      if (!srcSnap) continue;
      const value = srcSnap.outputs[p.source.field];
      if (value !== undefined) out[p.target.field] = value;
    }
    return out;
  }

  return {
    addTab,
    removeTab,
    pipe,
    removePipe,
    snapshot,
    topologicalOrder,
    dataFor,
  };
}
