/**
 * Issue-Graph — Beads-style hash-based dependency tracker.
 *
 * Ported from gastownhall/beads (Steve Yegge): a content-addressed issue
 * tracker with hierarchical IDs, atomic claim, and "ready" detection from
 * a dependency graph. This port keeps the surface tight: in-memory only
 * for now (persist/restore JSON for a future SQLite/Dolt wire), no CLI,
 * no distributed sync. Round 36-style: pure new file, no modifications.
 *
 * Why hash-based IDs?
 *   Multi-agent / multi-branch creation produces "bd-001" collisions when
 *   two agents create issues in parallel. Beads uses a deterministic
 *   sha256 hash of (title, description, creator, timestamp, nonce) to
 *   produce IDs like `bd-a1b2c3` that are collision-free across agents.
 *   We use the same algorithm (with djb2 nonce-driven retry on the rare
 *   collision) so two WOTANN sub-agents writing to the same store never
 *   stomp each other.
 *
 * Hierarchical IDs:
 *   `bd-a1b2c3.1.2` is the 2nd child of the 1st child of `bd-a1b2c3`.
 *   Beads caps depth at 3 to prevent over-decomposition; we mirror that.
 *
 * Quality bars:
 *   - QB#7: every state lives on the {@link IssueGraph} instance, never
 *     module-global. Two graphs in the same process do not share Maps.
 *   - QB#1: prefix is configurable (`bd-` is the default, but `wt-`,
 *     `nx-`, etc. all work — no vendor bias).
 *   - QB#3: claim() returns a tagged result, never throws on already-
 *     claimed; callers can branch without try/catch.
 *   - All public types are `readonly`.
 */

import { createHash } from "node:crypto";

/** Issue lifecycle states. Matches beads' five-state model. */
export type IssueStatus = "open" | "in_progress" | "blocked" | "closed" | "deferred";

/** Issue priority — 0 = critical, 4 = backlog. */
export type IssuePriority = 0 | 1 | 2 | 3 | 4;

/** Issue category. Free-form to allow project-specific extensions. */
export type IssueType = "bug" | "feature" | "task" | "epic" | "chore" | (string & {});

/**
 * Dependency relations between issues. `blocks` is the only relation
 * that affects the {@link IssueGraph.ready} computation — others are
 * informational only. Mirrors beads' relation taxonomy.
 */
export type IssueRelationKind =
  | "blocks"
  | "relates_to"
  | "duplicates"
  | "supersedes"
  | "replies_to"
  | "discovered_from";

/** A single edge in the dependency graph. */
export interface IssueRelation {
  readonly fromId: string;
  readonly toId: string;
  readonly kind: IssueRelationKind;
}

/** A tracked issue. All fields readonly to enforce immutable updates. */
export interface Issue {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: IssueStatus;
  readonly priority: IssuePriority;
  readonly type: IssueType;
  readonly creator: string;
  readonly assignee: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Input for {@link IssueGraph.create}. Hash inputs only — no ID. */
export interface IssueDraft {
  readonly title: string;
  readonly description?: string;
  readonly priority?: IssuePriority;
  readonly type?: IssueType;
  readonly creator?: string;
  readonly status?: IssueStatus;
}

/** Output of {@link IssueGraph.claim} — never throws, always tagged. */
export type ClaimResult =
  | { readonly kind: "claimed"; readonly issue: Issue }
  | { readonly kind: "already_claimed"; readonly currentAssignee: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "closed" };

/** JSON shape used by {@link IssueGraph.persist} / {@link IssueGraph.restore}. */
export interface IssueGraphSnapshot {
  readonly version: 1;
  readonly prefix: string;
  readonly issues: readonly Issue[];
  readonly relations: readonly IssueRelation[];
}

/** Maximum hierarchy depth — beads' default. */
export const MAX_HIERARCHY_DEPTH = 3;

/**
 * Generate a base36-encoded short hash for an issue. Deterministic given
 * the same inputs and nonce — beads uses sha256 truncated to N bytes,
 * we keep the same approach.
 */
function generateHashID(
  prefix: string,
  title: string,
  description: string,
  creator: string,
  timestampMs: number,
  nonce: number,
  length: number,
): string {
  const content = `${title}|${description}|${creator}|${timestampMs}|${nonce}`;
  const hash = createHash("sha256").update(content).digest("hex");
  // Take 8 hex chars and convert to base36 lowercase, pad/truncate to length.
  const truncatedHex = hash.slice(0, 12);
  const big = BigInt(`0x${truncatedHex}`);
  const base36 = big.toString(36);
  const padded = base36.padStart(length, "0");
  const shortHash = padded.length > length ? padded.slice(-length) : padded;
  return `${prefix}-${shortHash}`;
}

/**
 * Parse a hierarchical ID into its parts. `bd-a1b2.1.2` →
 * `{ rootId: "bd-a1b2", parentId: "bd-a1b2.1", depth: 2 }`.
 */
export function parseHierarchicalID(id: string): {
  readonly rootId: string;
  readonly parentId: string | null;
  readonly depth: number;
} {
  const firstDot = id.indexOf(".");
  if (firstDot < 0) return { rootId: id, parentId: null, depth: 0 };
  const rootId = id.slice(0, firstDot);
  const lastDot = id.lastIndexOf(".");
  const parentId = id.slice(0, lastDot);
  let depth = 0;
  for (const ch of id) if (ch === ".") depth++;
  return { rootId, parentId, depth };
}

/**
 * In-memory issue graph. Atomic claim, ready-detection, and relation
 * traversal — all data lives in instance Maps for thread-of-control
 * safety (single-threaded JS). For multi-process use, persist() the
 * snapshot to JSON between operations.
 */
export class IssueGraph {
  private readonly issues: Map<string, Issue> = new Map();
  private readonly relations: Set<string> = new Set();
  private readonly relationsByFrom: Map<string, IssueRelation[]> = new Map();
  private readonly relationsByTo: Map<string, IssueRelation[]> = new Map();
  private readonly childCounts: Map<string, number> = new Map();
  private readonly prefix: string;
  /** Pluggable clock — overrideable for deterministic tests. */
  private readonly nowMs: () => number;

  constructor(options: { readonly prefix?: string; readonly nowMs?: () => number } = {}) {
    this.prefix = options.prefix ?? "bd";
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  /** Get an issue by ID. Returns undefined if not found. */
  get(id: string): Issue | undefined {
    return this.issues.get(id);
  }

  /** All issues in stable insertion order. */
  list(): readonly Issue[] {
    return Array.from(this.issues.values());
  }

  /**
   * Create a new top-level issue. Generates a collision-free hash ID by
   * incrementing nonce until the resulting ID is unused. Length grows
   * progressively (4, 5, 6, ... chars) if collisions persist — matches
   * beads' progressive-extension strategy.
   */
  create(draft: IssueDraft): Issue {
    const description = draft.description ?? "";
    const creator = draft.creator ?? "anonymous";
    const timestampMs = this.nowMs();
    const isoTimestamp = new Date(timestampMs).toISOString();

    let id = "";
    let length = 4;
    let nonce = 0;
    // Progressive: try 4 chars × 100 nonces, then bump to 5, etc. Caps at 8.
    while (length <= 8) {
      id = generateHashID(
        this.prefix,
        draft.title,
        description,
        creator,
        timestampMs,
        nonce,
        length,
      );
      if (!this.issues.has(id)) break;
      nonce++;
      if (nonce >= 100) {
        length++;
        nonce = 0;
      }
    }
    if (this.issues.has(id)) {
      throw new Error(`issue-graph: failed to generate unique ID after exhaustion`);
    }

    const issue: Issue = {
      id,
      title: draft.title,
      description,
      status: draft.status ?? "open",
      priority: draft.priority ?? 2,
      type: draft.type ?? "task",
      creator,
      assignee: null,
      createdAt: isoTimestamp,
      updatedAt: isoTimestamp,
    };
    this.issues.set(id, issue);
    return issue;
  }

  /**
   * Create a hierarchical child of an existing issue. Returns null if
   * the parent doesn't exist or hierarchy depth would exceed
   * {@link MAX_HIERARCHY_DEPTH}. Beads parity.
   */
  createChild(parentId: string, draft: IssueDraft): Issue | null {
    const parent = this.issues.get(parentId);
    if (!parent) return null;
    const { depth } = parseHierarchicalID(parentId);
    if (depth >= MAX_HIERARCHY_DEPTH) return null;
    const nextChildIndex = (this.childCounts.get(parentId) ?? 0) + 1;
    this.childCounts.set(parentId, nextChildIndex);
    const childId = `${parentId}.${nextChildIndex}`;
    const description = draft.description ?? "";
    const creator = draft.creator ?? "anonymous";
    const isoTimestamp = new Date(this.nowMs()).toISOString();
    const child: Issue = {
      id: childId,
      title: draft.title,
      description,
      status: draft.status ?? "open",
      priority: draft.priority ?? 2,
      type: draft.type ?? "task",
      creator,
      assignee: null,
      createdAt: isoTimestamp,
      updatedAt: isoTimestamp,
    };
    this.issues.set(childId, child);
    return child;
  }

  /** Update fields on an existing issue. Returns the new immutable copy. */
  update(
    id: string,
    patch: Partial<
      Pick<Issue, "title" | "description" | "status" | "priority" | "type" | "assignee">
    >,
  ): Issue | null {
    const existing = this.issues.get(id);
    if (!existing) return null;
    const updated: Issue = {
      ...existing,
      ...patch,
      updatedAt: new Date(this.nowMs()).toISOString(),
    };
    this.issues.set(id, updated);
    return updated;
  }

  /**
   * Atomic claim — sets assignee + status=in_progress in one operation.
   * Beads' compare-and-swap. Returns a tagged result so callers can
   * distinguish first-claim vs. lost-race vs. invalid-id without
   * try/catch (QB#3 — honest stubs over silent success).
   */
  claim(id: string, assignee: string): ClaimResult {
    const issue = this.issues.get(id);
    if (!issue) return { kind: "not_found" };
    if (issue.status === "closed") return { kind: "closed" };
    if (issue.assignee !== null && issue.assignee !== assignee) {
      return { kind: "already_claimed", currentAssignee: issue.assignee };
    }
    const updated: Issue = {
      ...issue,
      assignee,
      status: "in_progress",
      updatedAt: new Date(this.nowMs()).toISOString(),
    };
    this.issues.set(id, updated);
    return { kind: "claimed", issue: updated };
  }

  /** Close an issue. No-op if already closed. */
  close(id: string): Issue | null {
    return this.update(id, { status: "closed" });
  }

  /**
   * Add a relation between two issues. Returns false if either issue
   * is missing or the same edge already exists.
   */
  addRelation(fromId: string, toId: string, kind: IssueRelationKind): boolean {
    if (!this.issues.has(fromId) || !this.issues.has(toId)) return false;
    if (fromId === toId) return false;
    const key = `${fromId}|${toId}|${kind}`;
    if (this.relations.has(key)) return false;
    this.relations.add(key);
    const relation: IssueRelation = { fromId, toId, kind };
    const fromList = this.relationsByFrom.get(fromId) ?? [];
    this.relationsByFrom.set(fromId, [...fromList, relation]);
    const toList = this.relationsByTo.get(toId) ?? [];
    this.relationsByTo.set(toId, [...toList, relation]);
    return true;
  }

  /** Get all outgoing relations for an issue. */
  relationsFrom(id: string): readonly IssueRelation[] {
    return this.relationsByFrom.get(id) ?? [];
  }

  /** Get all incoming relations for an issue. */
  relationsTo(id: string): readonly IssueRelation[] {
    return this.relationsByTo.get(id) ?? [];
  }

  /**
   * Compute "ready" issues: status=open with no open `blocks` relation
   * pointing AT them. Beads' core scheduling primitive — answers "what
   * can an agent pick up right now?".
   */
  ready(): readonly Issue[] {
    const result: Issue[] = [];
    for (const issue of this.issues.values()) {
      if (issue.status !== "open") continue;
      const blockers = (this.relationsByTo.get(issue.id) ?? []).filter((r) => r.kind === "blocks");
      const hasOpenBlocker = blockers.some((r) => {
        const blocker = this.issues.get(r.fromId);
        return blocker && blocker.status !== "closed";
      });
      if (!hasOpenBlocker) result.push(issue);
    }
    // Stable ordering: priority asc (0 first), then createdAt asc.
    return result.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }

  /** Count issues matching status. Convenience for stats commands. */
  countByStatus(status: IssueStatus): number {
    let n = 0;
    for (const issue of this.issues.values()) if (issue.status === status) n++;
    return n;
  }

  /** Serialize to a plain JSON object (snapshot). Round-trip safe. */
  persist(): IssueGraphSnapshot {
    const relations: IssueRelation[] = [];
    for (const list of this.relationsByFrom.values()) relations.push(...list);
    return {
      version: 1,
      prefix: this.prefix,
      issues: Array.from(this.issues.values()),
      relations,
    };
  }

  /**
   * Hydrate a graph from a snapshot. Static factory rather than ctor
   * so the constructor signature stays simple. Validates `version`.
   */
  static restore(
    snapshot: IssueGraphSnapshot,
    options: { readonly nowMs?: () => number } = {},
  ): IssueGraph {
    if (snapshot.version !== 1) {
      throw new Error(`issue-graph: unsupported snapshot version ${snapshot.version}`);
    }
    const graph = new IssueGraph({ prefix: snapshot.prefix, nowMs: options.nowMs });
    for (const issue of snapshot.issues) {
      graph.issues.set(issue.id, issue);
      // Reconstruct child counts from existing hierarchical IDs so a
      // restored graph can append new children correctly.
      const { parentId } = parseHierarchicalID(issue.id);
      if (parentId !== null) {
        const lastSegment = issue.id.slice(parentId.length + 1);
        const idx = parseInt(lastSegment.split(".")[0] ?? "0", 10);
        const prev = graph.childCounts.get(parentId) ?? 0;
        if (idx > prev) graph.childCounts.set(parentId, idx);
      }
    }
    for (const r of snapshot.relations) {
      graph.addRelation(r.fromId, r.toId, r.kind);
    }
    return graph;
  }
}
