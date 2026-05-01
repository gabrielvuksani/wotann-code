import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ActionRegistry,
  matchDomainGlob,
  type RegisteredAction,
} from "../../src/browser/action-registry.js";

const noopAction: RegisteredAction<{ x: string }> = {
  name: "noop",
  description: "Does nothing",
  paramSchema: z.object({ x: z.string() }),
  run: async () => ({ ok: true }),
};

describe("ActionRegistry", () => {
  it("registers and retrieves actions", () => {
    const r = new ActionRegistry();
    r.register(noopAction);
    expect(r.has("noop")).toBe(true);
    expect(r.size()).toBe(1);
    expect(r.get("noop")?.name).toBe("noop");
  });

  it("throws on duplicate registration (no silent overwrite)", () => {
    const r = new ActionRegistry();
    r.register(noopAction);
    expect(() => r.register(noopAction)).toThrow(/already registered/);
  });

  it("unregister returns true on hit, false on miss", () => {
    const r = new ActionRegistry();
    r.register(noopAction);
    expect(r.unregister("noop")).toBe(true);
    expect(r.unregister("nonexistent")).toBe(false);
    expect(r.has("noop")).toBe(false);
  });

  it("list() returns all when no url is given", () => {
    const r = new ActionRegistry();
    r.register(noopAction);
    expect(r.list().length).toBe(1);
    expect(r.list({}).length).toBe(1);
  });

  it("list({ url }) filters by domain glob", () => {
    const r = new ActionRegistry();
    r.register({
      name: "g_action",
      description: "Google-only",
      paramSchema: z.object({}),
      domains: ["*.google.com"],
      run: async () => ({ ok: true }),
    });
    r.register({
      name: "any_action",
      description: "Universal",
      paramSchema: z.object({}),
      run: async () => ({ ok: true }),
    });
    expect(r.list({ url: "https://docs.google.com/foo" }).map((a) => a.name)).toEqual([
      "g_action",
      "any_action",
    ]);
    expect(r.list({ url: "https://bing.com/" }).map((a) => a.name)).toEqual(["any_action"]);
  });

  it("list() without url skips domain-scoped actions (conservative)", () => {
    const r = new ActionRegistry();
    r.register({
      name: "scoped",
      description: "scoped",
      paramSchema: z.object({}),
      domains: ["*.google.com"],
      run: async () => ({ ok: true }),
    });
    expect(r.list().length).toBe(0);
  });

  it("promptDescription emits one line per visible action", () => {
    const r = new ActionRegistry();
    r.register({
      name: "click",
      description: "Click an element",
      paramSchema: z.object({ selector: z.string(), index: z.number().optional() }),
      run: async () => ({ ok: true }),
    });
    const out = r.promptDescription();
    expect(out).toContain("AVAILABLE ACTIONS:");
    expect(out).toContain("click: Click an element");
    expect(out).toContain("selector=string");
  });

  it("promptDescription handles no-actions case with `(none)`", () => {
    const r = new ActionRegistry();
    expect(r.promptDescription()).toContain("(none)");
  });

  it("matchDomainGlob anchors at start AND end (no substring match)", () => {
    expect(matchDomainGlob("docs.google.com", "*.google.com")).toBe(true);
    expect(matchDomainGlob("google.com", "*.google.com")).toBe(false); // no subdomain
    expect(matchDomainGlob("fakegoogle.com", "google.com")).toBe(false); // exact only
    expect(matchDomainGlob("google.com", "google.com")).toBe(true);
    expect(matchDomainGlob("yahoo.co.uk", "yahoo.*")).toBe(true);
  });

  it("matchDomainGlob is case-insensitive", () => {
    expect(matchDomainGlob("DOCS.GOOGLE.COM", "*.google.com")).toBe(true);
    expect(matchDomainGlob("docs.google.com", "*.GOOGLE.COM")).toBe(true);
  });

  it("matchDomainGlob is DNS-style (matches any subdomain depth)", () => {
    // DNS conventions: *.google.com covers docs.google.com AND a.b.google.com.
    expect(matchDomainGlob("a.b.google.com", "*.google.com")).toBe(true);
    expect(matchDomainGlob("yahoo.co.uk", "yahoo.*")).toBe(true);
  });

  it("registry handles malformed url by falling back to universal-only", () => {
    const r = new ActionRegistry();
    r.register({
      name: "scoped",
      description: "scoped",
      paramSchema: z.object({}),
      domains: ["*.google.com"],
      run: async () => ({ ok: true }),
    });
    r.register(noopAction);
    expect(r.list({ url: "not-a-url" }).map((a) => a.name)).toEqual(["noop"]);
  });

  it("terminatesSequence flag is stored as-is on the action", () => {
    const r = new ActionRegistry();
    r.register({
      name: "navigate",
      description: "Page-changing",
      paramSchema: z.object({ url: z.string() }),
      terminatesSequence: true,
      run: async () => ({ ok: true, sequenceTerminated: true }),
    });
    expect(r.get("navigate")?.terminatesSequence).toBe(true);
  });

  it("preserves registration order in list()", () => {
    const r = new ActionRegistry();
    for (const n of ["a", "b", "c"]) {
      r.register({
        name: n,
        description: n,
        paramSchema: z.object({}),
        run: async () => ({ ok: true }),
      });
    }
    expect(r.list().map((a) => a.name)).toEqual(["a", "b", "c"]);
  });
});
