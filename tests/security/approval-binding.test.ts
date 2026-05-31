import { describe, it, expect } from "vitest";
import {
  ApprovalBinder,
  canonicalizeAction,
  type CanonicalAction,
} from "../../src/security/approval-binding.js";

const action: CanonicalAction = { tool: "bash", args: ["rm", "-rf", "/tmp/x"], cwd: "/work" };

describe("ApprovalBinder", () => {
  it("verifies a binding against the exact same action", () => {
    const binder = new ApprovalBinder("secret", { now: () => 1000 });
    const b = binder.bind(action);
    expect(binder.verify(b, action)).toEqual({ ok: true });
  });

  it("rejects hash drift (the action changed between approval and execution — TOCTOU)", () => {
    const binder = new ApprovalBinder("secret", { now: () => 1000 });
    const b = binder.bind(action);
    const drifted: CanonicalAction = { ...action, args: ["rm", "-rf", "/etc"] };
    const r = binder.verify(b, drifted);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/drift/i);
  });

  it("rejects replay (single-use nonce consumed on first success)", () => {
    const binder = new ApprovalBinder("secret", { now: () => 1000 });
    const b = binder.bind(action);
    expect(binder.verify(b, action).ok).toBe(true);
    const r2 = binder.verify(b, action);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toMatch(/replay/i);
  });

  it("rejects an expired binding", () => {
    let t = 1000;
    const binder = new ApprovalBinder("secret", { ttlMs: 100, now: () => t });
    const b = binder.bind(action); // expiresAt = 1100
    t = 1200; // past expiry
    const r = binder.verify(b, action);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/expired/i);
  });

  it("canonicalizeAction is deterministic for an equal action", () => {
    expect(canonicalizeAction(action)).toBe(canonicalizeAction({ ...action }));
  });
});
