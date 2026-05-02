import { describe, expect, it } from "vitest";

import {
  IssueGraph,
  parseHierarchicalID,
  MAX_HIERARCHY_DEPTH,
  type Issue,
  type IssueGraphSnapshot,
} from "../../src/orchestration/issue-graph.js";

describe("issue-graph", () => {
  describe("parseHierarchicalID", () => {
    it("parses a top-level ID", () => {
      const r = parseHierarchicalID("bd-a1b2");
      expect(r.rootId).toBe("bd-a1b2");
      expect(r.parentId).toBeNull();
      expect(r.depth).toBe(0);
    });

    it("parses one level of hierarchy", () => {
      const r = parseHierarchicalID("bd-a1b2.1");
      expect(r.rootId).toBe("bd-a1b2");
      expect(r.parentId).toBe("bd-a1b2");
      expect(r.depth).toBe(1);
    });

    it("parses two levels of hierarchy", () => {
      const r = parseHierarchicalID("bd-a1b2.1.2");
      expect(r.rootId).toBe("bd-a1b2");
      expect(r.parentId).toBe("bd-a1b2.1");
      expect(r.depth).toBe(2);
    });
  });

  describe("create + hash IDs", () => {
    it("generates a deterministic hash ID with the configured prefix", () => {
      const graph = new IssueGraph({ prefix: "wt", nowMs: () => 1700000000000 });
      const issue = graph.create({ title: "Fix race in auth" });
      expect(issue.id).toMatch(/^wt-[0-9a-z]{4,8}$/);
      expect(issue.title).toBe("Fix race in auth");
      expect(issue.status).toBe("open");
      expect(issue.priority).toBe(2);
      expect(issue.type).toBe("task");
      expect(issue.assignee).toBeNull();
    });

    it("defaults prefix to bd", () => {
      const graph = new IssueGraph({ nowMs: () => 1700000000000 });
      const issue = graph.create({ title: "Test" });
      expect(issue.id.startsWith("bd-")).toBe(true);
    });

    it("creates collision-free IDs across rapid agent writes", () => {
      // Same nowMs and same title — only nonce differs in beads. Verify
      // that 50 issues with identical titles all get unique IDs.
      const graph = new IssueGraph({ nowMs: () => 1700000000000 });
      const ids = new Set<string>();
      for (let i = 0; i < 50; i++) {
        const issue = graph.create({ title: "Same title", description: "Same desc" });
        expect(ids.has(issue.id)).toBe(false);
        ids.add(issue.id);
      }
      expect(ids.size).toBe(50);
    });

    it("respects priority and type", () => {
      const graph = new IssueGraph({ nowMs: () => 1700000000000 });
      const issue = graph.create({ title: "Critical bug", priority: 0, type: "bug" });
      expect(issue.priority).toBe(0);
      expect(issue.type).toBe("bug");
    });
  });

  describe("createChild", () => {
    it("creates hierarchical children with .1 .2 .3 indices", () => {
      const graph = new IssueGraph({ nowMs: () => 1700000000000 });
      const parent = graph.create({ title: "Epic" });
      const c1 = graph.createChild(parent.id, { title: "Sub 1" });
      const c2 = graph.createChild(parent.id, { title: "Sub 2" });
      expect(c1).not.toBeNull();
      expect(c2).not.toBeNull();
      expect(c1!.id).toBe(`${parent.id}.1`);
      expect(c2!.id).toBe(`${parent.id}.2`);
    });

    it("returns null for missing parent", () => {
      const graph = new IssueGraph();
      const child = graph.createChild("bd-missing", { title: "Orphan" });
      expect(child).toBeNull();
    });

    it("rejects children that would exceed MAX_HIERARCHY_DEPTH", () => {
      const graph = new IssueGraph({ nowMs: () => 1700000000000 });
      const root = graph.create({ title: "Root" });
      let current: Issue = root;
      for (let i = 0; i < MAX_HIERARCHY_DEPTH; i++) {
        const child = graph.createChild(current.id, { title: `Level ${i + 1}` });
        expect(child).not.toBeNull();
        current = child!;
      }
      // Next child should be rejected.
      const tooDeep = graph.createChild(current.id, { title: "Too deep" });
      expect(tooDeep).toBeNull();
    });
  });

  describe("update + close", () => {
    it("immutably updates fields and bumps updatedAt", () => {
      let now = 1700000000000;
      const graph = new IssueGraph({ nowMs: () => now });
      const original = graph.create({ title: "Old" });
      now = 1700000060000;
      const updated = graph.update(original.id, { title: "New" });
      expect(updated).not.toBeNull();
      expect(updated!.title).toBe("New");
      expect(updated!.updatedAt).not.toBe(original.updatedAt);
      // Original returned object is not mutated.
      expect(original.title).toBe("Old");
    });

    it("close transitions status to closed", () => {
      const graph = new IssueGraph();
      const issue = graph.create({ title: "Done" });
      const closed = graph.close(issue.id);
      expect(closed?.status).toBe("closed");
    });

    it("update returns null for missing IDs", () => {
      const graph = new IssueGraph();
      expect(graph.update("bd-nope", { status: "closed" })).toBeNull();
    });
  });

  describe("claim — atomic compare-and-swap", () => {
    it("claims an open issue and sets status=in_progress", () => {
      const graph = new IssueGraph();
      const issue = graph.create({ title: "Work" });
      const result = graph.claim(issue.id, "agent-A");
      expect(result.kind).toBe("claimed");
      if (result.kind === "claimed") {
        expect(result.issue.assignee).toBe("agent-A");
        expect(result.issue.status).toBe("in_progress");
      }
    });

    it("rejects a second claimant with already_claimed", () => {
      const graph = new IssueGraph();
      const issue = graph.create({ title: "Work" });
      graph.claim(issue.id, "agent-A");
      const result = graph.claim(issue.id, "agent-B");
      expect(result.kind).toBe("already_claimed");
      if (result.kind === "already_claimed") {
        expect(result.currentAssignee).toBe("agent-A");
      }
    });

    it("idempotent: same agent re-claiming returns claimed", () => {
      const graph = new IssueGraph();
      const issue = graph.create({ title: "Work" });
      graph.claim(issue.id, "agent-A");
      const result = graph.claim(issue.id, "agent-A");
      expect(result.kind).toBe("claimed");
    });

    it("returns not_found for missing IDs", () => {
      const graph = new IssueGraph();
      expect(graph.claim("bd-missing", "agent-A").kind).toBe("not_found");
    });

    it("returns closed for closed issues", () => {
      const graph = new IssueGraph();
      const issue = graph.create({ title: "Done" });
      graph.close(issue.id);
      expect(graph.claim(issue.id, "agent-A").kind).toBe("closed");
    });
  });

  describe("relations", () => {
    it("adds relations and dedupes identical edges", () => {
      const graph = new IssueGraph();
      const a = graph.create({ title: "A" });
      const b = graph.create({ title: "B" });
      expect(graph.addRelation(a.id, b.id, "blocks")).toBe(true);
      expect(graph.addRelation(a.id, b.id, "blocks")).toBe(false);
      // Different relation kind is still allowed.
      expect(graph.addRelation(a.id, b.id, "relates_to")).toBe(true);
    });

    it("rejects self-references and missing endpoints", () => {
      const graph = new IssueGraph();
      const a = graph.create({ title: "A" });
      expect(graph.addRelation(a.id, a.id, "blocks")).toBe(false);
      expect(graph.addRelation(a.id, "bd-nope", "blocks")).toBe(false);
    });

    it("queries relations by direction", () => {
      const graph = new IssueGraph();
      const a = graph.create({ title: "A" });
      const b = graph.create({ title: "B" });
      const c = graph.create({ title: "C" });
      graph.addRelation(a.id, b.id, "blocks");
      graph.addRelation(a.id, c.id, "relates_to");
      expect(graph.relationsFrom(a.id)).toHaveLength(2);
      expect(graph.relationsTo(b.id)).toHaveLength(1);
      expect(graph.relationsTo(c.id)).toHaveLength(1);
    });
  });

  describe("ready — bd ready equivalent", () => {
    it("returns open issues with no blockers, sorted by priority then time", () => {
      let now = 1700000000000;
      const graph = new IssueGraph({ nowMs: () => now });
      const a = graph.create({ title: "A", priority: 2 });
      now = 1700000001000;
      const b = graph.create({ title: "B", priority: 0 });
      now = 1700000002000;
      const c = graph.create({ title: "C", priority: 1 });
      const ready = graph.ready();
      // Priority order: B (0), C (1), A (2)
      expect(ready.map((i) => i.id)).toEqual([b.id, c.id, a.id]);
    });

    it("excludes issues with an open `blocks` predecessor", () => {
      const graph = new IssueGraph();
      const blocker = graph.create({ title: "Blocker" });
      const blocked = graph.create({ title: "Blocked" });
      graph.addRelation(blocker.id, blocked.id, "blocks");
      const ready = graph.ready();
      expect(ready.find((i) => i.id === blocked.id)).toBeUndefined();
      expect(ready.find((i) => i.id === blocker.id)).toBeDefined();
    });

    it("includes issues whose blockers are closed", () => {
      const graph = new IssueGraph();
      const blocker = graph.create({ title: "Blocker" });
      const blocked = graph.create({ title: "Blocked" });
      graph.addRelation(blocker.id, blocked.id, "blocks");
      graph.close(blocker.id);
      const ready = graph.ready();
      expect(ready.find((i) => i.id === blocked.id)).toBeDefined();
    });

    it("ignores non-blocks relations", () => {
      const graph = new IssueGraph();
      const a = graph.create({ title: "A" });
      const b = graph.create({ title: "B" });
      graph.addRelation(a.id, b.id, "relates_to");
      graph.addRelation(a.id, b.id, "duplicates");
      const ready = graph.ready();
      // Both are still "ready" — relates_to/duplicates don't block.
      expect(ready).toHaveLength(2);
    });

    it("excludes in_progress issues", () => {
      const graph = new IssueGraph();
      const a = graph.create({ title: "A" });
      graph.claim(a.id, "agent-A");
      expect(graph.ready()).toHaveLength(0);
    });
  });

  describe("countByStatus", () => {
    it("counts issues per status", () => {
      const graph = new IssueGraph();
      const a = graph.create({ title: "A" });
      graph.create({ title: "B" });
      graph.claim(a.id, "agent-A");
      expect(graph.countByStatus("open")).toBe(1);
      expect(graph.countByStatus("in_progress")).toBe(1);
      expect(graph.countByStatus("closed")).toBe(0);
    });
  });

  describe("persist + restore — round-trip", () => {
    it("preserves issues, relations, and child counters", () => {
      const graph = new IssueGraph({ prefix: "wt", nowMs: () => 1700000000000 });
      const epic = graph.create({ title: "Epic" });
      const sub1 = graph.createChild(epic.id, { title: "Sub 1" });
      graph.createChild(epic.id, { title: "Sub 2" });
      graph.claim(sub1!.id, "agent-A");
      const other = graph.create({ title: "Other" });
      graph.addRelation(other.id, epic.id, "blocks");

      const snapshot = graph.persist();
      expect(snapshot.version).toBe(1);
      expect(snapshot.prefix).toBe("wt");
      expect(snapshot.issues).toHaveLength(4);
      expect(snapshot.relations).toHaveLength(1);

      const restored = IssueGraph.restore(snapshot);
      expect(restored.list()).toHaveLength(4);
      expect(restored.get(sub1!.id)?.assignee).toBe("agent-A");
      expect(restored.relationsTo(epic.id)).toHaveLength(1);

      // Child counter survived: next createChild yields .3
      const sub3 = restored.createChild(epic.id, { title: "Sub 3" });
      expect(sub3?.id).toBe(`${epic.id}.3`);
    });

    it("rejects unsupported snapshot versions", () => {
      const bogus = { version: 2, prefix: "bd", issues: [], relations: [] };
      expect(() => IssueGraph.restore(bogus as unknown as IssueGraphSnapshot)).toThrow();
    });
  });

  describe("QB#7 — instances do not share state", () => {
    it("two graphs have independent issues and relations", () => {
      const a = new IssueGraph({ prefix: "a" });
      const b = new IssueGraph({ prefix: "b" });
      a.create({ title: "X" });
      expect(a.list()).toHaveLength(1);
      expect(b.list()).toHaveLength(0);
    });
  });
});
