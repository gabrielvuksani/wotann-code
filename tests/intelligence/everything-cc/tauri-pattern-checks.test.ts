import { describe, it, expect } from "vitest";
import {
  findUnregisteredCmds,
  findMissingCmds,
  findOrphanCmds,
  findMissingSidecars,
  findIpcDrift,
  auditTauriApp,
  type TauriAuditInput,
} from "../../../src/intelligence/everything-cc/tauri-pattern-checks.js";

const baseInput: TauriAuditInput = {
  definedCmds: ["ping", "save_file", "load_file"],
  registeredCmds: ["ping", "save_file"],
  invokedCmds: ["ping", "save_file"],
  declaredSidecars: ["wotann-engine"],
  shippedSidecars: ["wotann-engine"],
  tsIpcKeys: ["a", "b"],
  rustIpcKeys: ["a", "b"],
};

describe("tauri-pattern-checks", () => {
  it("flags defined-but-unregistered cmds", () => {
    const r = findUnregisteredCmds(baseInput);
    expect(r.length).toBe(1);
    expect(r[0]?.symbol).toBe("load_file");
    expect(r[0]?.severity).toBe("error");
  });

  it("flags invoked-but-undefined cmds", () => {
    const r = findMissingCmds({ ...baseInput, invokedCmds: ["ping", "ghost"] });
    expect(r.length).toBe(1);
    expect(r[0]?.symbol).toBe("ghost");
  });

  it("flags orphan cmds (defined but never invoked)", () => {
    const r = findOrphanCmds({ ...baseInput, invokedCmds: ["ping"] });
    expect(r.some((f) => f.symbol === "save_file")).toBe(true);
    expect(r.every((f) => f.severity === "warning")).toBe(true);
  });

  it("flags declared-but-not-shipped sidecars", () => {
    const r = findMissingSidecars({
      ...baseInput,
      shippedSidecars: [],
    });
    expect(r.length).toBe(1);
    expect(r[0]?.severity).toBe("error");
  });

  it("flags IPC schema drift", () => {
    const r = findIpcDrift({
      ...baseInput,
      tsIpcKeys: ["a", "c"],
      rustIpcKeys: ["a", "b"],
    });
    expect(r.some((f) => f.message.includes("TS but not Rust: c"))).toBe(true);
    expect(r.some((f) => f.message.includes("Rust but not TS: b"))).toBe(true);
  });

  it("auditTauriApp aggregates all check results", () => {
    const r = auditTauriApp(baseInput);
    expect(r.length).toBeGreaterThanOrEqual(1); // load_file unregistered
  });

  it("clean input produces only orphan warnings", () => {
    const cleanInput: TauriAuditInput = {
      definedCmds: ["ping"],
      registeredCmds: ["ping"],
      invokedCmds: ["ping"],
      declaredSidecars: [],
      shippedSidecars: [],
      tsIpcKeys: [],
      rustIpcKeys: [],
    };
    const r = auditTauriApp(cleanInput);
    expect(r.length).toBe(0);
  });
});
