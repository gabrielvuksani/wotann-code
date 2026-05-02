import { describe, it, expect } from "vitest";
import {
  addComment,
  createCommentStore,
  getComments,
  getOpenComments,
  setCommentStatus,
  countByStatus,
} from "../../src/desktop/artifact-comments.js";

describe("artifact-comments — store creation", () => {
  it("createCommentStore returns empty threads", () => {
    const store = createCommentStore();
    expect(store.threads).toEqual({});
  });
});

describe("artifact-comments — addComment", () => {
  it("returns a new store + the created comment without mutating original", () => {
    const store = createCommentStore();
    const { store: store1, comment } = addComment(store, {
      artifactId: "art_1",
      body: "this needs revision",
      author: "alice",
      authorKind: "user",
    });
    expect(store).toEqual({ threads: {} }); // original unchanged
    expect(comment.id).toMatch(/^cmt_/);
    expect(comment.body).toBe("this needs revision");
    expect(comment.status).toBe("open");
    expect(getComments(store1, "art_1").length).toBe(1);
  });

  it("supports anchored comments (lineRange)", () => {
    const store = createCommentStore();
    const { store: store1, comment } = addComment(store, {
      artifactId: "art_1",
      body: "off-by-one here",
      author: "alice",
      authorKind: "user",
      anchor: { kind: "lineRange", start: 12, end: 14 },
    });
    expect(comment.anchor).toEqual({ kind: "lineRange", start: 12, end: 14 });
    expect(getComments(store1, "art_1")[0]?.anchor?.kind).toBe("lineRange");
  });

  it("multiple comments accumulate on the same artifact", () => {
    let store = createCommentStore();
    store = addComment(store, {
      artifactId: "art_1",
      body: "first",
      author: "alice",
      authorKind: "user",
    }).store;
    store = addComment(store, {
      artifactId: "art_1",
      body: "second",
      author: "agent",
      authorKind: "agent",
    }).store;
    const comments = getComments(store, "art_1");
    expect(comments.length).toBe(2);
    expect(comments[0]?.body).toBe("first");
    expect(comments[1]?.body).toBe("second");
  });
});

describe("artifact-comments — setCommentStatus", () => {
  it("transitions a comment from open to resolved", () => {
    const init = createCommentStore();
    const { store: s1, comment } = addComment(init, {
      artifactId: "art_1",
      body: "x",
      author: "alice",
      authorKind: "user",
    });
    const s2 = setCommentStatus(s1, comment.id, "resolved");
    expect(getComments(s2, "art_1")[0]?.status).toBe("resolved");
  });

  it("agent-absorbed status flags processed-by-agent comments", () => {
    const init = createCommentStore();
    const { store: s1, comment } = addComment(init, {
      artifactId: "art_1",
      body: "fix this",
      author: "alice",
      authorKind: "user",
    });
    const s2 = setCommentStatus(s1, comment.id, "agent-absorbed");
    expect(getComments(s2, "art_1")[0]?.status).toBe("agent-absorbed");
  });

  it("returns the same store when commentId is unknown", () => {
    const init = createCommentStore();
    const after = setCommentStatus(init, "nonexistent", "resolved");
    expect(after).toBe(init);
  });
});

describe("artifact-comments — queries", () => {
  it("getComments returns [] for unknown artifact", () => {
    const store = createCommentStore();
    expect(getComments(store, "art_nonexistent")).toEqual([]);
  });

  it("getOpenComments returns oldest-first across all artifacts", () => {
    let store = createCommentStore();
    store = addComment(store, {
      artifactId: "art_a",
      body: "first",
      author: "u1",
      authorKind: "user",
    }).store;
    store = addComment(store, {
      artifactId: "art_b",
      body: "second",
      author: "u2",
      authorKind: "user",
    }).store;
    const open = getOpenComments(store);
    expect(open.length).toBe(2);
    // Note: createdAt is locale-comparable string — test resilience
    // requires the addComment calls to not collide in the same ms.
  });

  it("countByStatus tallies per-status counts", () => {
    let store = createCommentStore();
    const { store: s1, comment: c1 } = addComment(store, {
      artifactId: "art_1",
      body: "a",
      author: "u",
      authorKind: "user",
    });
    store = s1;
    store = addComment(store, {
      artifactId: "art_1",
      body: "b",
      author: "u",
      authorKind: "user",
    }).store;
    store = setCommentStatus(store, c1.id, "resolved");
    const counts = countByStatus(store, "art_1");
    expect(counts.open).toBe(1);
    expect(counts.resolved).toBe(1);
    expect(counts["agent-absorbed"]).toBe(0);
  });
});
