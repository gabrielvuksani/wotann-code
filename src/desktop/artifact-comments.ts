/**
 * Artifact comments — Antigravity-style inline review on artifacts.
 *
 * Round 63 port from Google Antigravity (#2 in the round-63 competitor
 * RE's top-3 strategic recommendations). Antigravity's signature trust
 * pattern: agents publish artifacts (task list, plan, screenshot,
 * browser recording, walkthrough), and users comment on them inline
 * MID-RUN. Agent absorbs feedback without resetting progress.
 *
 * This module pairs with src/desktop/artifacts.ts (the artifact model)
 * to add the threaded-comments dimension. Artifacts stay immutable;
 * comments live in a separate collection so adding/resolving a comment
 * doesn't bump the artifact's version.
 *
 * QB#7 per-call state: callers pass the comment store explicitly. No
 * module-globals. The store is just a plain object map — easy to
 * persist (JSON serializable) and easy to test.
 *
 * QB#3 honest stub: lookups return [] for unknown artifactIds; no
 * silent fallback to a global registry.
 */

export type ArtifactCommentStatus = "open" | "resolved" | "agent-absorbed";

export interface ArtifactComment {
  readonly id: string;
  readonly artifactId: string;
  readonly body: string;
  /** Identity of the commenter — usually a user, but agents can also
   *  comment (e.g. self-review notes). */
  readonly author: string;
  readonly authorKind: "user" | "agent";
  readonly status: ArtifactCommentStatus;
  /** When attached to a SPECIFIC region of the artifact, this carries
   *  a structural pointer. Otherwise the comment is on the artifact
   *  as a whole. */
  readonly anchor?: ArtifactCommentAnchor;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Region pointer. Each artifact type has its own anchor scheme:
 *   - code/diff/document: lineRange { start, end }
 *   - browser-recording: timestamp (ms from start)
 *   - image/svg/canvas: bbox { x, y, w, h } in normalized 0..1 coords
 * Hosts pick the right shape based on artifact.type.
 */
export type ArtifactCommentAnchor =
  | { readonly kind: "lineRange"; readonly start: number; readonly end: number }
  | { readonly kind: "timestamp"; readonly ms: number }
  | {
      readonly kind: "bbox";
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    };

/** Comment store: artifactId → comments. Plain JSON, easy to persist. */
export interface ArtifactCommentStore {
  /** All comment threads, keyed by artifactId. */
  readonly threads: Readonly<Record<string, readonly ArtifactComment[]>>;
}

export function createCommentStore(): ArtifactCommentStore {
  return { threads: {} };
}

function newCommentId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `cmt_${ts}_${rand}`;
}

/**
 * Add a comment to an artifact. Returns a NEW store (immutable
 * pattern matches src/desktop/artifacts.ts). The original store is
 * unmodified.
 */
export function addComment(
  store: ArtifactCommentStore,
  input: {
    readonly artifactId: string;
    readonly body: string;
    readonly author: string;
    readonly authorKind: "user" | "agent";
    readonly anchor?: ArtifactCommentAnchor;
  },
): { readonly store: ArtifactCommentStore; readonly comment: ArtifactComment } {
  const now = new Date().toISOString();
  const comment: ArtifactComment = {
    id: newCommentId(),
    artifactId: input.artifactId,
    body: input.body,
    author: input.author,
    authorKind: input.authorKind,
    status: "open",
    ...(input.anchor !== undefined ? { anchor: input.anchor } : {}),
    createdAt: now,
    updatedAt: now,
  };
  const existing = store.threads[input.artifactId] ?? [];
  return {
    store: {
      threads: { ...store.threads, [input.artifactId]: [...existing, comment] },
    },
    comment,
  };
}

/**
 * Mark a comment resolved. The agent-absorbed flag is for when the
 * agent has read + acted on the comment (so the user knows their
 * feedback was processed, vs just dismissed).
 */
export function setCommentStatus(
  store: ArtifactCommentStore,
  commentId: string,
  status: ArtifactCommentStatus,
): ArtifactCommentStore {
  const out: Record<string, readonly ArtifactComment[]> = {};
  let changed = false;
  for (const [artifactId, comments] of Object.entries(store.threads)) {
    const updated = comments.map((c) => {
      if (c.id !== commentId) return c;
      changed = true;
      return { ...c, status, updatedAt: new Date().toISOString() };
    });
    out[artifactId] = updated;
  }
  if (!changed) return store;
  return { threads: out };
}

/** Get all comments for an artifact. Returns [] when none exist. */
export function getComments(
  store: ArtifactCommentStore,
  artifactId: string,
): readonly ArtifactComment[] {
  return store.threads[artifactId] ?? [];
}

/** Get all open comments across every artifact, oldest first. Useful
 *  for dashboards showing "what does the agent need to address?" */
export function getOpenComments(store: ArtifactCommentStore): readonly ArtifactComment[] {
  const out: ArtifactComment[] = [];
  for (const comments of Object.values(store.threads)) {
    for (const c of comments) {
      if (c.status === "open") out.push(c);
    }
  }
  out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return out;
}

/** Count comments by status across an artifact (for badge counts). */
export function countByStatus(
  store: ArtifactCommentStore,
  artifactId: string,
): Readonly<Record<ArtifactCommentStatus, number>> {
  const counts: Record<ArtifactCommentStatus, number> = {
    open: 0,
    resolved: 0,
    "agent-absorbed": 0,
  };
  for (const c of getComments(store, artifactId)) {
    counts[c.status]++;
  }
  return counts;
}
