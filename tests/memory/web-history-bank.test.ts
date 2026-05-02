/**
 * Tests for Atlas web-history memory bank.
 *
 * Quality bars exercised:
 *   QB #6 — `add` returns structured envelopes; never throws on
 *           non-opted-in domain.
 *   QB #7 — `createWebHistoryBank` returns a fresh closure per call.
 *   QB #13 — clock + persister are injected; tests never read
 *           `process.env`.
 */

import { describe, it, expect } from "vitest";

import {
  createWebHistoryBank,
  type WebHistoryEntry,
  type WebHistoryPersister,
} from "../../src/memory/web-history-bank.js";

function makeClock(start = 1_000_000): () => number {
  let t = start;
  return () => t++;
}

function makeMemoryPersister(): {
  readonly persister: WebHistoryPersister;
  readonly store: Map<string, unknown>;
} {
  const store = new Map<string, unknown>();
  const persister: WebHistoryPersister = {
    write: async (path, data) => {
      store.set(path, data);
    },
    read: async (path) => {
      return store.has(path) ? store.get(path) : null;
    },
  };
  return { persister, store };
}

describe("createWebHistoryBank", () => {
  it("rejects entries from non-opted-in domains with structured envelope", () => {
    const bank = createWebHistoryBank({ now: makeClock() });
    const result = bank.add({
      url: "https://example.com/page",
      domain: "example.com",
      title: "Page",
      content: "body",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.reason).toBe("domain-not-opted-in");
    expect(bank.list()).toEqual([]);
  });

  it("accepts entries from opted-in domains and stamps the timestamp", () => {
    const clock = makeClock(2_000);
    const bank = createWebHistoryBank({ now: clock });
    bank.setDomainOptIn("example.com", true);
    const result = bank.add({
      url: "https://example.com/article",
      domain: "example.com",
      title: "An article",
      content: "Hello world",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.entry?.ts).toBe(2_000);
    expect(result.entry?.domainOptIn).toBe(true);
  });

  it("rejects invalid URLs without crashing", () => {
    const bank = createWebHistoryBank({ now: makeClock() });
    bank.setDomainOptIn("example.com", true);
    const result = bank.add({
      url: "not a url",
      domain: "example.com",
      title: "x",
      content: "y",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.reason).toBe("invalid-url");
  });

  it("ranks search results by keyword overlap, descending by score", () => {
    const bank = createWebHistoryBank({ now: makeClock() });
    bank.setDomainOptIn("example.com", true);
    bank.add({
      url: "https://example.com/a",
      domain: "example.com",
      title: "Cooking pasta",
      content: "boil water and add salt",
    });
    bank.add({
      url: "https://example.com/b",
      domain: "example.com",
      title: "Race cars",
      content: "engineering and design",
    });
    bank.add({
      url: "https://example.com/c",
      domain: "example.com",
      title: "Pasta types",
      content: "pasta varieties from Italy with salt",
    });
    const ranked = bank.searchByQuery("pasta salt");
    expect(ranked.length).toBeGreaterThanOrEqual(2);
    // Entry 'c' has both 'pasta' and 'salt' AND 'pasta' twice, so it
    // should outrank 'a'. Race cars must not show up.
    expect(ranked[0]?.entry.url).toBe("https://example.com/c");
    expect(ranked.find((r) => r.entry.url === "https://example.com/b")).toBeUndefined();
  });

  it("isolates state across two independent banks (QB #7)", () => {
    const a = createWebHistoryBank({ now: makeClock() });
    const b = createWebHistoryBank({ now: makeClock() });
    a.setDomainOptIn("example.com", true);
    a.add({
      url: "https://example.com/x",
      domain: "example.com",
      title: "X",
      content: "x",
    });
    expect(a.list().length).toBe(1);
    expect(b.list().length).toBe(0);
    expect(b.isDomainOptedIn("example.com")).toBe(false);
  });

  it("persists and reloads opt-in flags + entries via injected persister", async () => {
    const { persister } = makeMemoryPersister();
    const bank = createWebHistoryBank({
      now: makeClock(),
      persister,
      storePath: "/virt/web-history.json",
    });
    bank.setDomainOptIn("example.com", true);
    bank.add({
      url: "https://example.com/q",
      domain: "example.com",
      title: "Hello",
      content: "world",
    });
    await bank.persist();

    const fresh = createWebHistoryBank({
      now: makeClock(),
      persister,
      storePath: "/virt/web-history.json",
    });
    await fresh.load();
    const entries: readonly WebHistoryEntry[] = fresh.list();
    expect(entries.length).toBe(1);
    expect(fresh.isDomainOptedIn("example.com")).toBe(true);
    // Opt-in must round-trip — fresh bank should accept new adds.
    const r = fresh.add({
      url: "https://example.com/r",
      domain: "example.com",
      title: "R",
      content: "more",
    });
    expect(r.ok).toBe(true);
  });

  it("filters list and search by domain", () => {
    const bank = createWebHistoryBank({ now: makeClock() });
    bank.setDomainOptIn("example.com", true);
    bank.setDomainOptIn("other.com", true);
    bank.add({
      url: "https://example.com/foo",
      domain: "example.com",
      title: "foo",
      content: "alpha",
    });
    bank.add({
      url: "https://other.com/bar",
      domain: "other.com",
      title: "bar",
      content: "alpha",
    });
    expect(bank.list("example.com").length).toBe(1);
    expect(bank.list("other.com").length).toBe(1);
    const ranked = bank.searchByQuery("alpha", { domain: "other.com" });
    expect(ranked.length).toBe(1);
    expect(ranked[0]?.entry.domain).toBe("other.com");
  });
});
