import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createSquad,
  updateSquad,
  routeToSquad,
  SquadStore,
  SquadValidationError,
  EmptySquadError,
  defaultSquadsPath,
} from "../../src/orchestration/squads.js";

describe("squads — createSquad", () => {
  it("freezes the returned squad and its members array", () => {
    const s = createSquad({
      id: "front",
      name: "Frontend Team",
      leaderId: "alice",
      members: ["alice", "bob", "carol"],
    });

    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.members)).toBe(true);
    expect(s.members).toEqual(["alice", "bob", "carol"]);
    expect(s.leaderId).toBe("alice");
    expect(typeof s.createdAt).toBe("string");
  });

  it("rejects empty id / name / leaderId", () => {
    expect(() =>
      createSquad({ id: "", name: "n", leaderId: "x", members: ["x"] }),
    ).toThrow(SquadValidationError);
    expect(() =>
      createSquad({ id: "i", name: "", leaderId: "x", members: ["x"] }),
    ).toThrow(SquadValidationError);
    expect(() =>
      createSquad({ id: "i", name: "n", leaderId: "", members: ["x"] }),
    ).toThrow(SquadValidationError);
  });

  it("rejects duplicate members", () => {
    expect(() =>
      createSquad({
        id: "i",
        name: "n",
        leaderId: "a",
        members: ["a", "b", "b"],
      }),
    ).toThrow(/duplicate/);
  });
});

describe("squads — updateSquad", () => {
  it("returns a new instance without mutating the original", () => {
    const a = createSquad({
      id: "team",
      name: "Old",
      leaderId: "alice",
      members: ["alice", "bob"],
    });
    const b = updateSquad(a, { name: "New" });

    expect(a.name).toBe("Old");
    expect(b.name).toBe("New");
    expect(a).not.toBe(b);
    // Frozen + same id/createdAt.
    expect(b.id).toBe(a.id);
    expect(b.createdAt).toBe(a.createdAt);
  });
});

describe("squads — routeToSquad", () => {
  const squad = createSquad({
    id: "back",
    name: "Backend",
    leaderId: "lead",
    members: ["lead", "m1", "m2", "m3"],
  });

  it("uses leader's pick when valid", () => {
    const leader = vi.fn((_t: string, members: readonly string[]) => members[1]!);
    const d = routeToSquad(squad, "ship api", { leader });

    expect(d.chosenMember).toBe("m2"); // routableMembers excludes leader: [m1,m2,m3] -> index 1 is m2
    expect(d.reason).toBe("leader-pick");
    expect(leader).toHaveBeenCalledOnce();
  });

  it("falls back to round-robin when leader returns null", () => {
    const leader = () => null;
    const state = { squadId: squad.id, lastIdx: -1 };
    const d1 = routeToSquad(squad, "t1", { leader, state });
    const d2 = routeToSquad(squad, "t2", { leader, state });
    const d3 = routeToSquad(squad, "t3", { leader, state });
    const d4 = routeToSquad(squad, "t4", { leader, state });

    expect([d1, d2, d3, d4].map((d) => d.chosenMember)).toEqual([
      "m1",
      "m2",
      "m3",
      "m1",
    ]);
    expect(d1.reason).toBe("round-robin-fallback");
  });

  it("falls back when leader returns a non-member", () => {
    const leader = () => "not-a-member";
    const d = routeToSquad(squad, "x", { leader });
    expect(d.reason).toBe("round-robin-fallback");
    expect(["m1", "m2", "m3"]).toContain(d.chosenMember);
  });

  it("falls back when leader throws", () => {
    const leader = () => {
      throw new Error("LLM offline");
    };
    const d = routeToSquad(squad, "x", { leader });
    expect(d.reason).toBe("round-robin-fallback");
  });

  it("throws EmptySquadError when all members are the leader", () => {
    const degenerate = createSquad({
      id: "solo",
      name: "Solo",
      leaderId: "only",
      members: ["only"],
    });
    expect(() => routeToSquad(degenerate, "x")).toThrow(EmptySquadError);
  });
});

describe("squads — SquadStore persistence", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-squads-test-"));
    path = join(dir, "squads.json");
  });

  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("persists squads and router state to disk", () => {
    const store = new SquadStore(path);
    store.upsert(
      createSquad({
        id: "team",
        name: "Team",
        leaderId: "lead",
        members: ["lead", "a", "b"],
      }),
    );
    const d1 = store.route("team", "t1");
    expect(existsSync(path)).toBe(true);
    expect(d1.chosenMember).toBe("a");

    // Re-open the store and verify state survives.
    const store2 = new SquadStore(path);
    const d2 = store2.route("team", "t2");
    expect(d2.chosenMember).toBe("b"); // lastIdx survived
  });

  it("upsert + remove + get + list work as expected", () => {
    const store = new SquadStore(path);
    store.upsert(
      createSquad({
        id: "x",
        name: "X",
        leaderId: "l",
        members: ["l", "m"],
      }),
    );
    expect(store.get("x")?.name).toBe("X");
    expect(store.list().length).toBe(1);
    expect(store.remove("x")).toBe(true);
    expect(store.get("x")).toBeNull();
    expect(store.list().length).toBe(0);
  });

  it("route throws SquadValidationError on missing squad", () => {
    const store = new SquadStore(path);
    expect(() => store.route("missing", "task")).toThrow(SquadValidationError);
  });

  it("survives a corrupt squads.json gracefully", () => {
    // Write garbage.
    const fs = require("node:fs") as typeof import("node:fs");
    fs.writeFileSync(path, "{not json", "utf-8");
    const store = new SquadStore(path);
    expect(store.list()).toEqual([]);
  });

  it("writes valid JSON that parses back identically", () => {
    const store = new SquadStore(path);
    const s = createSquad({
      id: "i",
      name: "I",
      leaderId: "l",
      members: ["l", "a"],
    });
    store.upsert(s);
    store.route("i", "t");
    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.squads).toHaveLength(1);
    expect(parsed.routerState[0].lastIdx).toBe(0);
  });
});

describe("squads — defaultSquadsPath", () => {
  // The default path lives at $WOTANN_HOME/squads.json. We verify two
  // things: (1) the path ends with squads.json (no spurious `/.` from
  // the prior `resolveWotannHomeSubdir(".")` idiom), and (2) it tracks
  // the WOTANN_HOME env override.
  let originalHome: string | undefined;

  beforeEach(() => {
    originalHome = process.env.WOTANN_HOME;
  });

  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env.WOTANN_HOME;
    } else {
      process.env.WOTANN_HOME = originalHome;
    }
  });

  it("ends with /squads.json (no trailing /.)", () => {
    const p = defaultSquadsPath();
    expect(p.endsWith("/squads.json") || p.endsWith("\\squads.json")).toBe(true);
    // Specifically guard against the old bug where the path collapsed to
    // `~/.wotann/./squads.json` — `path.normalize` would clean that up,
    // but the literal string from join would NOT.
    expect(p).not.toContain("/./");
    expect(p).not.toContain("\\.\\");
  });

  it("honours the WOTANN_HOME env override", () => {
    process.env.WOTANN_HOME = "/tmp/wotann-override";
    expect(defaultSquadsPath()).toBe(join("/tmp/wotann-override", "squads.json"));
  });

  it("falls back to ~/.wotann/squads.json when WOTANN_HOME is unset", () => {
    delete process.env.WOTANN_HOME;
    const p = defaultSquadsPath();
    expect(p.endsWith(join(".wotann", "squads.json"))).toBe(true);
  });
});

describe("squads — wired into agent-hierarchy", () => {
  it("exposes routeToSquad from agent-hierarchy module", async () => {
    // The wire-in adds a re-export from agent-hierarchy. This test
    // proves the import line was added without textually grepping the
    // file: if the export is missing the dynamic import shape changes.
    const mod = await import("../../src/orchestration/agent-hierarchy.js");
    expect(typeof mod.routeToSquad).toBe("function");
  });
});
