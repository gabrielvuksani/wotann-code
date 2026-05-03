/**
 * Tests for src/ports/chatdev-waterfall.ts.
 *
 * Verifies:
 *   - DEFAULT_ROLES are well-formed
 *   - fixtureConverse produces deterministic output (QB#3)
 *   - defaultWaterfall returns a 5-phase sequence
 *   - runWaterfall composes phases and threads artifact
 *   - runWaterfall aborts on phase failure
 *   - runWaterfall surfaces converse throws verbatim (QB#10)
 *   - empty phase list -> ok:false
 *   - flattenTranscripts collects all turns
 */

import { describe, it, expect } from "vitest";
import {
  DEFAULT_ROLES,
  fixtureConverse,
  defaultWaterfall,
  runWaterfall,
  flattenTranscripts,
  type Phase,
  type Role,
  type ConverseFn,
} from "../../src/ports/chatdev-waterfall.js";

describe("chatdev-waterfall: DEFAULT_ROLES", () => {
  it("has the expected 7 roles", () => {
    expect(Object.keys(DEFAULT_ROLES).sort()).toEqual([
      "ceo",
      "cpo",
      "cto",
      "designer",
      "programmer",
      "reviewer",
      "tester",
    ]);
  });

  it("each role has id, name, charter", () => {
    for (const role of Object.values(DEFAULT_ROLES)) {
      expect(role.id).toBeTruthy();
      expect(role.name).toBeTruthy();
      expect(role.charter).toBeTruthy();
    }
  });
});

describe("chatdev-waterfall: fixtureConverse (QB#3)", () => {
  it("returns deterministic phase outcome", async () => {
    const cv = fixtureConverse();
    const ceo = DEFAULT_ROLES.ceo;
    const cpo = DEFAULT_ROLES.cpo;
    if (!ceo || !cpo) throw new Error("roles missing");
    const out = await cv({ initiator: ceo, responder: cpo }, "build a todo app", "charter");
    expect(out.ok).toBe(true);
    expect(out.transcript).toHaveLength(2);
    expect(out.transcript[0]?.speakerRoleId).toBe("ceo");
    expect(out.transcript[1]?.speakerRoleId).toBe("cpo");
    expect(out.artifact).toContain("build a todo app");
    expect(out.artifact).toContain("[cpo refinement]");
  });
});

describe("chatdev-waterfall: defaultWaterfall", () => {
  it("returns 5 phases in expected order", () => {
    const phases = defaultWaterfall();
    expect(phases.map((p) => p.id)).toEqual([
      "demand-analysis",
      "design",
      "implement",
      "review",
      "test",
    ]);
  });

  it("each phase has a role pair and converse callback", () => {
    const phases = defaultWaterfall();
    for (const p of phases) {
      expect(p.initiator).toBeDefined();
      expect(p.responder).toBeDefined();
      expect(typeof p.converse).toBe("function");
    }
  });
});

describe("chatdev-waterfall: runWaterfall", () => {
  it("runs all phases, threading artifact through", async () => {
    const phases = defaultWaterfall();
    const out = await runWaterfall(phases, { seed: "spec: build a todo app" });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.phases).toHaveLength(5);
    expect(out.finalArtifact).toContain("spec: build a todo app");
    // Each phase appended a refinement marker.
    expect(out.finalArtifact).toContain("refinement");
  });

  it("returns ok:false on empty phase list", async () => {
    const out = await runWaterfall([], { seed: "x" });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected fail");
    expect(out.reason).toContain("empty phase list");
  });

  it("aborts on phase reporting ok:false", async () => {
    const ceo = DEFAULT_ROLES.ceo;
    const cpo = DEFAULT_ROLES.cpo;
    if (!ceo || !cpo) throw new Error("roles missing");
    const failingConverse: ConverseFn = () => ({
      phaseId: "demand-analysis",
      ok: false,
      reason: "rejected by reviewer",
      transcript: [],
      artifact: "",
    });
    const phases: Phase[] = [
      {
        id: "demand-analysis",
        description: "x",
        initiator: ceo,
        responder: cpo,
        converse: failingConverse,
      },
      {
        id: "design",
        description: "x",
        initiator: cpo,
        responder: ceo,
        converse: fixtureConverse(),
      },
    ];
    const out = await runWaterfall(phases, { seed: "x" });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected fail");
    expect(out.failedPhaseId).toBe("demand-analysis");
    expect(out.reason).toBe("rejected by reviewer");
    // Only the failing phase is in the list.
    expect(out.phases).toHaveLength(1);
  });

  it("surfaces converse throws verbatim (QB#10)", async () => {
    const ceo = DEFAULT_ROLES.ceo;
    const cpo = DEFAULT_ROLES.cpo;
    if (!ceo || !cpo) throw new Error("roles missing");
    const phases: Phase[] = [
      {
        id: "demand-analysis",
        description: "x",
        initiator: ceo,
        responder: cpo,
        converse: () => {
          throw new Error("model offline");
        },
      },
    ];
    const out = await runWaterfall(phases, { seed: "x" });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected fail");
    expect(out.failedPhaseId).toBe("demand-analysis");
    expect(out.reason).toContain("model offline");
  });

  it("respects globalCharter prefix", async () => {
    const ceo = DEFAULT_ROLES.ceo;
    const cpo = DEFAULT_ROLES.cpo;
    if (!ceo || !cpo) throw new Error("roles missing");
    let receivedCharter = "";
    const captureConverse: ConverseFn = (_pair, input, charter) => {
      receivedCharter = charter;
      return {
        phaseId: "demand-analysis",
        ok: true,
        reason: null,
        transcript: [],
        artifact: input,
      };
    };
    const phases: Phase[] = [
      {
        id: "demand-analysis",
        description: "x",
        initiator: ceo,
        responder: cpo,
        converse: captureConverse,
      },
    ];
    await runWaterfall(phases, { seed: "x", globalCharter: "GLOBAL_CHARTER" });
    expect(receivedCharter).toContain("GLOBAL_CHARTER");
    expect(receivedCharter).toContain(ceo.charter);
    expect(receivedCharter).toContain(cpo.charter);
  });

  it("threads artifact: each phase sees previous phase's output", async () => {
    const ceo = DEFAULT_ROLES.ceo;
    const cpo = DEFAULT_ROLES.cpo;
    if (!ceo || !cpo) throw new Error("roles missing");
    const seenInputs: string[] = [];
    const tracingConverse = (id: string): ConverseFn => {
      return (_pair, input) => {
        seenInputs.push(input);
        return {
          phaseId: id,
          ok: true,
          reason: null,
          transcript: [],
          artifact: input + ` [${id}]`,
        };
      };
    };
    const phases: Phase[] = [
      {
        id: "p1",
        description: "x",
        initiator: ceo,
        responder: cpo,
        converse: tracingConverse("p1"),
      },
      {
        id: "p2",
        description: "x",
        initiator: cpo,
        responder: ceo,
        converse: tracingConverse("p2"),
      },
      {
        id: "p3",
        description: "x",
        initiator: ceo,
        responder: cpo,
        converse: tracingConverse("p3"),
      },
    ];
    const out = await runWaterfall(phases, { seed: "seed" });
    expect(out.ok).toBe(true);
    expect(seenInputs).toEqual(["seed", "seed [p1]", "seed [p1] [p2]"]);
  });
});

describe("chatdev-waterfall: flattenTranscripts", () => {
  it("collects all turns from all phases", async () => {
    const phases = defaultWaterfall();
    const out = await runWaterfall(phases, { seed: "x" });
    const all = flattenTranscripts(out);
    // 5 phases × 2 turns each = 10.
    expect(all).toHaveLength(10);
  });

  it("works on failed waterfall (returns turns from completed phases)", async () => {
    const ceo = DEFAULT_ROLES.ceo;
    const cpo = DEFAULT_ROLES.cpo;
    if (!ceo || !cpo) throw new Error("roles missing");
    const failingConverse: ConverseFn = () => ({
      phaseId: "p1",
      ok: false,
      reason: "x",
      transcript: [],
      artifact: "",
    });
    const phases: Phase[] = [
      {
        id: "p1",
        description: "",
        initiator: ceo,
        responder: cpo,
        converse: failingConverse,
      },
    ];
    const out = await runWaterfall(phases, { seed: "x" });
    expect(flattenTranscripts(out)).toHaveLength(0);
  });
});

describe("chatdev-waterfall: caller can supply custom roles", () => {
  it("works with arbitrary role objects", async () => {
    const auditor: Role = {
      id: "auditor",
      name: "Auditor",
      charter: "Trace state changes, surface invariants violated.",
    };
    const fixer: Role = {
      id: "fixer",
      name: "Fixer",
      charter: "Patch issues raised by auditor.",
    };
    const phases: Phase[] = [
      {
        id: "audit-fix",
        description: "x",
        initiator: auditor,
        responder: fixer,
        converse: fixtureConverse(),
      },
    ];
    const out = await runWaterfall(phases, { seed: "code" });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.phases[0]?.transcript[0]?.speakerRoleId).toBe("auditor");
    expect(out.phases[0]?.transcript[1]?.speakerRoleId).toBe("fixer");
  });
});
