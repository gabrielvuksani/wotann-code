/**
 * reflective-dialog tests — turn order, cadence, scoring, fixture honesty.
 */

import { describe, it, expect } from "vitest";
import {
  ReflectiveDialog,
  type Reflector,
} from "../../../src/intelligence/research-loops/reflective-dialog.js";

describe("ReflectiveDialog construction", () => {
  it("rejects non-positive cadence", () => {
    expect(() => new ReflectiveDialog({ reflectionCadence: 0 })).toThrow(/positive integer/);
  });
});

describe("ReflectiveDialog turn ordering", () => {
  it("addUser/addAssistant produce alternating turns; cadence=2 inserts reflect after 2nd assistant", async () => {
    const d = new ReflectiveDialog({ reflectionCadence: 2 });
    d.addUser("hi");
    const r1 = await d.addAssistant("hello");
    expect(r1.reflectTurn).toBe(null);
    d.addUser("again");
    const r2 = await d.addAssistant("hi again");
    expect(r2.reflectTurn).not.toBe(null);
    expect(d.cycleNumber).toBe(1);
    const roles = d.turns.map((t) => t.role);
    expect(roles).toEqual(["user", "assistant", "user", "assistant", "reflect"]);
  });

  it("rejects empty content", () => {
    const d = new ReflectiveDialog({ reflectionCadence: 1 });
    expect(() => d.addUser("")).toThrow(/non-empty/);
  });
});

describe("ReflectiveDialog reflector contract", () => {
  it("default fixture reflector returns score=0.5 + marker text", async () => {
    const d = new ReflectiveDialog({ reflectionCadence: 1 });
    d.addUser("ping");
    const out = await d.addAssistant("pong");
    if (!out.reflectTurn) throw new Error("expected reflect turn");
    expect(out.reflectTurn.score).toBe(0.5);
    expect(out.reflectTurn.strategy).toMatch(/fixture-reflector/);
  });

  it("custom reflector receives priorTurns + cycleNumber", async () => {
    let saw: { count: number; cycle: number } | null = null;
    const reflector: Reflector = async (input) => {
      saw = { count: input.priorTurns.length, cycle: input.cycleNumber };
      return { score: 0.8, strategy: "go-deeper" };
    };
    const d = new ReflectiveDialog({ reflectionCadence: 2, reflector });
    d.addUser("a");
    await d.addAssistant("b");
    d.addUser("c");
    await d.addAssistant("d");
    expect(saw).not.toBe(null);
    if (!saw) throw new Error("expected saw");
    const observed = saw as { count: number; cycle: number };
    expect(observed.count).toBe(4);
    expect(observed.cycle).toBe(1);
  });

  it("rejects out-of-range scores", async () => {
    const reflector: Reflector = async () => ({ score: 1.5, strategy: "x" });
    const d = new ReflectiveDialog({ reflectionCadence: 1, reflector });
    d.addUser("a");
    await expect(d.addAssistant("b")).rejects.toThrow(/score must be in/);
  });

  it("rejects empty strategy", async () => {
    const reflector: Reflector = async () => ({ score: 0.5, strategy: "" });
    const d = new ReflectiveDialog({ reflectionCadence: 1, reflector });
    d.addUser("a");
    await expect(d.addAssistant("b")).rejects.toThrow(/strategy must be non-empty/);
  });
});

describe("ReflectiveDialog reflections() + averageScore()", () => {
  it("averageScore is 0 with no reflections", () => {
    const d = new ReflectiveDialog({ reflectionCadence: 5 });
    expect(d.averageScore()).toBe(0);
  });

  it("averageScore averages all reflect-turn scores", async () => {
    const scores = [0.4, 0.6, 0.8];
    let i = 0;
    const reflector: Reflector = async () => {
      const score = scores[i++] ?? 0.5;
      return { score, strategy: `s${i}` };
    };
    const d = new ReflectiveDialog({ reflectionCadence: 1, reflector });
    for (let k = 0; k < 3; k++) {
      d.addUser(`u${k}`);
      await d.addAssistant(`a${k}`);
    }
    expect(d.reflections()).toHaveLength(3);
    expect(d.averageScore()).toBeCloseTo(0.6, 5);
  });

  it("snapshot includes turns + cycleNumber + averageScore", async () => {
    const d = new ReflectiveDialog({ reflectionCadence: 1 });
    d.addUser("a");
    await d.addAssistant("b");
    const snap = d.snapshot();
    expect(snap.cycleNumber).toBe(1);
    expect(snap.averageScore).toBe(0.5);
    expect(snap.turns).toHaveLength(3);
  });
});
