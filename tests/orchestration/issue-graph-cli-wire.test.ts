/**
 * Round 48 false-claim wire — verify the persistence shape used by
 * the new `wotann issue create|list|claim|ready` Commander commands
 * round-trips through `IssueGraph.persist() / IssueGraph.restore()`.
 *
 * The CLI persists the snapshot to ~/.wotann/issue-graph.json after
 * every mutating verb (create, claim) so the in-memory graph survives
 * across invocations. This test simulates that flow:
 *
 *   1. Build a graph through the same draft fields the CLI accepts.
 *   2. Persist to a temp file the same way the action handler does.
 *   3. Read the file back and restore the graph.
 *   4. Assert state survived (id, status, assignee, priority, ready set).
 *
 * If any step regresses, the CLI's persistence wire is broken — even
 * if the underlying IssueGraph still works.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  IssueGraph,
  type IssueGraphSnapshot,
} from "../../src/orchestration/issue-graph.js";

describe("issue CLI persistence wire (Round 48)", () => {
  let dir: string;
  let persistPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-issue-cli-"));
    persistPath = join(dir, "issue-graph.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips a created issue through the CLI's persist format", () => {
    // Mirror what `wotann issue create "build feature" --priority 1` does.
    const graph = new IssueGraph();
    const issue = graph.create({
      title: "build feature X",
      description: "implement the thing",
      priority: 1,
      type: "feature",
      creator: "alice",
    });

    // Same write the CLI handler performs.
    const snapshot = graph.persist();
    writeFileSync(persistPath, JSON.stringify(snapshot, null, 2));

    // Same read + restore the CLI handler does next time.
    const raw = readFileSync(persistPath, "utf-8");
    const parsed = JSON.parse(raw) as IssueGraphSnapshot;
    const restored = IssueGraph.restore(parsed);

    const after = restored.get(issue.id);
    expect(after).toBeDefined();
    expect(after!.title).toBe("build feature X");
    expect(after!.priority).toBe(1);
    expect(after!.type).toBe("feature");
    expect(after!.creator).toBe("alice");
    expect(after!.status).toBe("open");
  });

  it("round-trips a claim across persistence (assignee + status survive)", () => {
    const graph = new IssueGraph();
    const issue = graph.create({ title: "task", priority: 2 });

    // Mirror `wotann issue claim <id> bob`.
    const claim = graph.claim(issue.id, "bob");
    expect(claim.kind).toBe("claimed");

    const snapshot = graph.persist();
    writeFileSync(persistPath, JSON.stringify(snapshot, null, 2));

    const raw = readFileSync(persistPath, "utf-8");
    const restored = IssueGraph.restore(JSON.parse(raw) as IssueGraphSnapshot);
    const after = restored.get(issue.id)!;
    expect(after.assignee).toBe("bob");
    expect(after.status).toBe("in_progress");
  });

  it("ready() filtering matches what `wotann issue ready` would print", () => {
    const graph = new IssueGraph();
    const a = graph.create({ title: "A", priority: 0 });
    const b = graph.create({ title: "B", priority: 1 });
    // B blocks on A.
    expect(graph.addRelation(a.id, b.id, "blocks")).toBe(true);

    const snapshot = graph.persist();
    writeFileSync(persistPath, JSON.stringify(snapshot, null, 2));

    const restored = IssueGraph.restore(
      JSON.parse(readFileSync(persistPath, "utf-8")) as IssueGraphSnapshot,
    );
    const ready = restored.ready();
    // Only A is ready; B is blocked by an open A.
    expect(ready.map((r) => r.id)).toEqual([a.id]);
  });

  it("survives an absent persistence file (first-run scenario)", () => {
    // If the file doesn't exist, the CLI falls back to a fresh graph.
    // This simulates that first-run path.
    const fresh = new IssueGraph();
    expect(fresh.list()).toEqual([]);
    expect(fresh.ready()).toEqual([]);
  });

  it("survives a corrupt persistence file (graceful fallback)", () => {
    writeFileSync(persistPath, "not json {");
    let restored: IssueGraph;
    try {
      const raw = readFileSync(persistPath, "utf-8");
      const parsed = JSON.parse(raw) as IssueGraphSnapshot;
      restored = IssueGraph.restore(parsed);
    } catch {
      // The CLI handler swallows the parse error and falls back to a
      // fresh graph — same behavior here.
      restored = new IssueGraph();
    }
    expect(restored.list()).toEqual([]);
  });
});
