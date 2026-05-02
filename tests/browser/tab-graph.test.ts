/**
 * Tests for the tab graph primitive.
 *
 * Verifies pure data-flow declarations, cycle detection, type-tag
 * enforcement on pipes, topological order, and `dataFor` resolution
 * from runtime snapshots.
 */

import { describe, it, expect } from "vitest";

import {
  createTabGraph,
  type TabNode,
  type TabPipe,
  type TabSnapshot,
} from "../../src/browser/tab-graph.js";

const tabA: TabNode = {
  tabId: "a",
  url: "https://a.example",
  inputs: [],
  outputs: [{ name: "title", typeTag: "string" }],
};

const tabB: TabNode = {
  tabId: "b",
  url: "https://b.example",
  inputs: [{ name: "headline", typeTag: "string" }],
  outputs: [{ name: "summary", typeTag: "string" }],
};

const tabC: TabNode = {
  tabId: "c",
  inputs: [{ name: "input", typeTag: "string" }],
  outputs: [],
};

describe("createTabGraph", () => {
  it("starts empty and refuses to register the same tab twice", () => {
    const g = createTabGraph();
    expect(g.snapshot()).toEqual({ tabs: [], pipes: [] });
    expect(g.addTab(tabA).ok).toBe(true);
    const dup = g.addTab(tabA);
    expect(dup.ok).toBe(false);
    if (dup.ok) throw new Error("duplicate must fail");
    expect(dup.error).toBe("duplicate-tab-id");
  });

  it("rejects pipes with unknown source / target / fields", () => {
    const g = createTabGraph();
    g.addTab(tabA);
    g.addTab(tabB);
    const missingSrc = g.pipe({
      source: { tabId: "missing", field: "title" },
      target: { tabId: "b", field: "headline" },
    });
    expect(missingSrc.ok).toBe(false);
    if (missingSrc.ok) throw new Error("expected failure");
    expect(missingSrc.error).toBe("unknown-source-tab");

    const missingField = g.pipe({
      source: { tabId: "a", field: "missing" },
      target: { tabId: "b", field: "headline" },
    });
    expect(missingField.ok).toBe(false);
    if (missingField.ok) throw new Error("expected failure");
    expect(missingField.error).toBe("unknown-source-field");
  });

  it("enforces type-tag compatibility on pipes", () => {
    const numTab: TabNode = {
      tabId: "num",
      inputs: [{ name: "n", typeTag: "number" }],
      outputs: [],
    };
    const g = createTabGraph();
    g.addTab(tabA);
    g.addTab(numTab);
    const result = g.pipe({
      source: { tabId: "a", field: "title" },
      target: { tabId: "num", field: "n" },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error).toBe("type-mismatch");
  });

  it("rejects pipes that would create a cycle", () => {
    const looper: TabNode = {
      tabId: "loop",
      inputs: [{ name: "i", typeTag: "string" }],
      outputs: [{ name: "o", typeTag: "string" }],
    };
    const g = createTabGraph();
    g.addTab(tabA);
    g.addTab(looper);
    g.addTab(tabB);
    // a.title -> b.headline (ok)
    g.pipe({
      source: { tabId: "a", field: "title" },
      target: { tabId: "b", field: "headline" },
    });
    // b.summary -> loop.i (ok)
    g.pipe({
      source: { tabId: "b", field: "summary" },
      target: { tabId: "loop", field: "i" },
    });
    // loop.o -> b.headline -> would close the cycle b -> loop -> b
    const cyc = g.pipe({
      source: { tabId: "loop", field: "o" },
      target: { tabId: "b", field: "headline" },
    });
    expect(cyc.ok).toBe(false);
    if (cyc.ok) throw new Error("expected cycle rejection");
    expect(cyc.error).toBe("would-cycle");
  });

  it("returns topological order and resolves dataFor from snapshots", () => {
    const g = createTabGraph();
    g.addTab(tabA);
    g.addTab(tabB);
    g.addTab(tabC);
    const p1: TabPipe = {
      source: { tabId: "a", field: "title" },
      target: { tabId: "b", field: "headline" },
    };
    const p2: TabPipe = {
      source: { tabId: "b", field: "summary" },
      target: { tabId: "c", field: "input" },
    };
    expect(g.pipe(p1).ok).toBe(true);
    expect(g.pipe(p2).ok).toBe(true);

    const order = g.topologicalOrder();
    expect(order).not.toBeNull();
    if (!order) throw new Error("expected order");
    expect(order.indexOf("a")).toBeLessThan(order.indexOf("b"));
    expect(order.indexOf("b")).toBeLessThan(order.indexOf("c"));

    const snapshots = new Map<string, TabSnapshot>([
      ["a", { tabId: "a", outputs: { title: "Headline A" } }],
      ["b", { tabId: "b", outputs: { summary: "Summary B" } }],
    ]);
    expect(g.dataFor("b", snapshots)).toEqual({ headline: "Headline A" });
    expect(g.dataFor("c", snapshots)).toEqual({ input: "Summary B" });
    expect(g.dataFor("a", snapshots)).toEqual({});
  });

  it("removeTab also removes pipes touching the tab", () => {
    const g = createTabGraph();
    g.addTab(tabA);
    g.addTab(tabB);
    g.pipe({
      source: { tabId: "a", field: "title" },
      target: { tabId: "b", field: "headline" },
    });
    expect(g.snapshot().pipes.length).toBe(1);
    expect(g.removeTab("a")).toBe(true);
    expect(g.snapshot().pipes.length).toBe(0);
  });

  it("removePipe returns false when no matching pipe exists", () => {
    const g = createTabGraph();
    g.addTab(tabA);
    g.addTab(tabB);
    const result = g.removePipe({
      source: { tabId: "a", field: "title" },
      target: { tabId: "b", field: "headline" },
    });
    expect(result).toBe(false);
  });
});
