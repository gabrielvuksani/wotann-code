/**
 * Tests for src/ports/scrapling-adaptive.ts.
 *
 * Builds a tiny in-memory DOM (no JSDOM dependency) and verifies:
 *   - fingerprint() is deterministic
 *   - similarity() handles same/different tags, classes, parents
 *   - createInMemoryFingerprintStore is per-instance (QB#7)
 *   - relocate() finds nodes via original selector when DOM unchanged
 *   - relocate() finds nodes via fingerprint walk when selector breaks
 *   - relocate() returns ok:false honestly when nothing clears threshold
 *   - adaptiveLocate() saves fingerprint on first call, relocates on next
 */

import { describe, it, expect } from "vitest";
import {
  fingerprint,
  similarity,
  relocate,
  adaptiveLocate,
  createInMemoryFingerprintStore,
  type DomAdapter,
} from "../../src/ports/scrapling-adaptive.js";

// Minimal in-memory DOM model for tests

interface FakeNode {
  tag: string;
  classes: string[];
  text: string;
  children: FakeNode[];
  parent: FakeNode | null;
  id?: string;
}

function makeNode(
  tag: string,
  options: { classes?: string[]; text?: string; id?: string } = {},
): FakeNode {
  return {
    tag,
    classes: options.classes ?? [],
    text: options.text ?? "",
    children: [],
    parent: null,
    ...(options.id !== undefined ? { id: options.id } : {}),
  };
}

function appendChild(parent: FakeNode, child: FakeNode): FakeNode {
  parent.children.push(child);
  child.parent = parent;
  return child;
}

function makeAdapter(root: FakeNode): DomAdapter<FakeNode> {
  function flatten(): FakeNode[] {
    const out: FakeNode[] = [];
    const stack: FakeNode[] = [root];
    while (stack.length > 0) {
      const n = stack.pop();
      if (!n) continue;
      out.push(n);
      for (const c of n.children) stack.push(c);
    }
    return out;
  }
  function matches(node: FakeNode, selector: string): boolean {
    // Tiny CSS subset: ".cls", "tag", "tag.cls", "#id"
    if (selector.startsWith("#")) {
      return node.id === selector.slice(1);
    }
    const dotIdx = selector.indexOf(".");
    if (dotIdx === -1) {
      return node.tag === selector;
    }
    const tagPart = selector.slice(0, dotIdx);
    const clsPart = selector.slice(dotIdx + 1);
    if (tagPart !== "" && node.tag !== tagPart) return false;
    return node.classes.includes(clsPart);
  }
  return {
    query(selector) {
      return flatten().filter((n) => matches(n, selector));
    },
    queryFrom(rootNode, selector) {
      const out: FakeNode[] = [];
      const stack: FakeNode[] = [rootNode];
      while (stack.length > 0) {
        const n = stack.pop();
        if (!n) continue;
        out.push(n);
        for (const c of n.children) stack.push(c);
      }
      return out.filter((n) => matches(n, selector));
    },
    getTag(node) {
      return node.tag;
    },
    getClasses(node) {
      return node.classes;
    },
    getText(node) {
      return node.text;
    },
    getParent(node) {
      return node.parent;
    },
    getSiblingIndex(node) {
      if (!node.parent) return 0;
      return node.parent.children.indexOf(node);
    },
    walkAll() {
      return flatten();
    },
  };
}

function buildRefSite(): { root: FakeNode; adapter: DomAdapter<FakeNode>; target: FakeNode } {
  const root = makeNode("body");
  const main = appendChild(root, makeNode("main"));
  appendChild(main, makeNode("h1", { text: "Welcome" }));
  const article = appendChild(main, makeNode("article", { classes: ["post"] }));
  appendChild(article, makeNode("h2", { text: "First post" }));
  const target = appendChild(
    article,
    makeNode("p", { classes: ["price", "highlighted"], text: "$19.99" }),
  );
  return { root, adapter: makeAdapter(root), target };
}

describe("scrapling-adaptive: fingerprint construction", () => {
  it("produces deterministic fingerprint", () => {
    const { adapter, target } = buildRefSite();
    const fp1 = fingerprint(adapter, target, "p.price");
    const fp2 = fingerprint(adapter, target, "p.price");
    expect(fp1.tag).toBe("p");
    expect(fp1.classes).toEqual(["highlighted", "price"]);
    expect(fp1.parentChainHash).toBe(fp2.parentChainHash);
  });

  it("captures parent chain", () => {
    const { adapter, target } = buildRefSite();
    const fp = fingerprint(adapter, target, "p.price");
    const tags = fp.parentChain.map((p) => p.tag);
    expect(tags).toEqual(["p", "article", "main", "body"]);
  });

  it("buckets text length to nearest power of 2", () => {
    const { adapter, target } = buildRefSite();
    const fp = fingerprint(adapter, target, "p.price");
    // "$19.99" length 6 buckets to 4 (1<<2).
    expect(fp.textLengthBucket).toBe(4);
  });
});

describe("scrapling-adaptive: similarity", () => {
  it("identical fingerprints score 1", () => {
    const { adapter, target } = buildRefSite();
    const fp = fingerprint(adapter, target, "p.price");
    expect(similarity(fp, fp)).toBe(1);
  });

  it("different tag scores low", () => {
    const { adapter, target } = buildRefSite();
    const fp1 = fingerprint(adapter, target, "p.price");
    // Synthesize a fake fingerprint with a different tag.
    const fp2 = { ...fp1, tag: "div" };
    expect(similarity(fp1, fp2)).toBeLessThan(0.3);
  });

  it("same tag, similar classes scores high", () => {
    const { adapter, target } = buildRefSite();
    const fp1 = fingerprint(adapter, target, "p.price");
    const fp2 = { ...fp1, classes: ["price"] };
    expect(similarity(fp1, fp2)).toBeGreaterThan(0.7);
  });
});

describe("scrapling-adaptive: createInMemoryFingerprintStore (QB#7)", () => {
  it("instances are independent", () => {
    const a = createInMemoryFingerprintStore();
    const b = createInMemoryFingerprintStore();
    const fp = {
      originalSelector: "x",
      tag: "div",
      classes: [],
      textLengthBucket: 0,
      parentChain: [],
      parentChainHash: 0,
    };
    a.save("k", fp);
    expect(a.load("k")).not.toBeNull();
    expect(b.load("k")).toBeNull();
  });
});

describe("scrapling-adaptive: relocate", () => {
  it("finds element via original selector when DOM unchanged", () => {
    const { adapter, target } = buildRefSite();
    const store = createInMemoryFingerprintStore();
    store.save("price", fingerprint(adapter, target, "p.price"));
    const result = relocate(adapter, store, "price");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.viaOriginalSelector).toBe(true);
    expect(result.node.tag).toBe("p");
  });

  it("falls back to walk when selector breaks", () => {
    // First, build the reference site and save the fingerprint.
    const ref = buildRefSite();
    const store = createInMemoryFingerprintStore();
    store.save("price", fingerprint(ref.adapter, ref.target, "p.price"));

    // Now build a new site where the class was renamed (selector breaks).
    const root = makeNode("body");
    const main = appendChild(root, makeNode("main"));
    appendChild(main, makeNode("h1", { text: "Welcome" }));
    const article = appendChild(main, makeNode("article", { classes: ["post"] }));
    appendChild(article, makeNode("h2", { text: "First post" }));
    appendChild(
      article,
      makeNode("p", { classes: ["amount", "highlighted"], text: "$19.99" }),
    );
    const newAdapter = makeAdapter(root);

    const result = relocate(newAdapter, store, "price");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.viaOriginalSelector).toBe(false);
    expect(result.node.tag).toBe("p");
    expect(result.score).toBeGreaterThan(0.5);
  });

  it("returns ok:false when no node clears the threshold (QB#3)", () => {
    const ref = buildRefSite();
    const store = createInMemoryFingerprintStore();
    store.save("price", fingerprint(ref.adapter, ref.target, "p.price"));

    // Build an utterly different DOM.
    const root = makeNode("body");
    appendChild(root, makeNode("svg"));
    const newAdapter = makeAdapter(root);
    const result = relocate(newAdapter, store, "price", { minScore: 0.9 });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected fail");
    expect(result.reason).toMatch(/below minScore|no nodes available/);
  });

  it("returns ok:false for unknown label", () => {
    const { adapter } = buildRefSite();
    const store = createInMemoryFingerprintStore();
    const result = relocate(adapter, store, "unknown");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected fail");
    expect(result.reason).toContain("no fingerprint saved");
  });
});

describe("scrapling-adaptive: adaptiveLocate", () => {
  it("saves fingerprint on first call and finds via selector", () => {
    const { adapter } = buildRefSite();
    const store = createInMemoryFingerprintStore();
    const r = adaptiveLocate(adapter, store, "price", "p.price");
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    expect(r.viaOriginalSelector).toBe(true);
    expect(store.load("price")).not.toBeNull();
  });

  it("relocates on subsequent calls when fingerprint exists", () => {
    const ref = buildRefSite();
    const store = createInMemoryFingerprintStore();
    adaptiveLocate(ref.adapter, store, "price", "p.price");

    // Build a new DOM where classes changed.
    const root = makeNode("body");
    const main = appendChild(root, makeNode("main"));
    appendChild(main, makeNode("h1", { text: "Welcome" }));
    const article = appendChild(main, makeNode("article", { classes: ["post"] }));
    appendChild(article, makeNode("h2", { text: "First post" }));
    appendChild(article, makeNode("p", { classes: ["cost"], text: "$19.99" }));
    const newAdapter = makeAdapter(root);

    const r = adaptiveLocate(newAdapter, store, "price", "p.price");
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("expected ok");
    // Must have used the walk, since `p.price` no longer exists.
    expect(r.viaOriginalSelector).toBe(false);
  });

  it("returns ok:false when first-time selector matches nothing", () => {
    const { adapter } = buildRefSite();
    const store = createInMemoryFingerprintStore();
    const r = adaptiveLocate(adapter, store, "ghost", "p.does-not-exist");
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected fail");
    expect(r.reason).toContain("matched no nodes");
  });
});
