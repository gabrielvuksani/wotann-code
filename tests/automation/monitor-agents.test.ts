/**
 * Huginn-style MonitorAgent tests — fetch is mocked end-to-end.
 */

import { describe, it, expect, vi } from "vitest";
import {
  PREBUILT_MONITORS,
  MonitorAgentRunner,
  pollSource,
  parseRSSItems,
  type MonitorAgent,
  type MonitorEvent,
  type MonitorTask,
  type Fetcher,
} from "../../src/automation/monitor-agents.js";

function mkResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "Content-Type": "application/json" } });
}

function mkFetcher(map: Map<string, Response>): Fetcher {
  return async (input) => {
    const url = typeof input === "string" ? input : input.url;
    const r = map.get(url);
    if (!r) throw new Error(`unmocked fetch: ${url}`);
    return r;
  };
}

describe("pollSource — WebFetch", () => {
  it("returns one event per poll, dedupable by body hash", async () => {
    const map = new Map<string, Response>();
    map.set("https://x", mkResponse("hello world"));
    const r = await pollSource({ kind: "WebFetch", url: "https://x" }, { fetcher: mkFetcher(map) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.events.length).toBe(1);
    expect(r.events[0]?.id).toContain("https://x#");
  });

  it("returns ok=false on HTTP error", async () => {
    const map = new Map<string, Response>();
    map.set("https://x", mkResponse("nope", 500));
    const r = await pollSource({ kind: "WebFetch", url: "https://x" }, { fetcher: mkFetcher(map) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("500");
  });

  it("returns ok=false when fetcher throws", async () => {
    const fetcher: Fetcher = async () => {
      throw new Error("network down");
    };
    const r = await pollSource({ kind: "WebFetch", url: "https://x" }, { fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("network down");
  });
});

describe("pollSource — RSS", () => {
  it("parses items from a small RSS feed", async () => {
    const xml = `<?xml version="1.0"?>
<rss><channel>
  <item><title>A</title><link>http://a/1</link><guid>g1</guid></item>
  <item><title><![CDATA[B with cdata]]></title><link>http://a/2</link><guid>g2</guid></item>
</channel></rss>`;
    const map = new Map<string, Response>([
      ["https://feed", new Response(xml, { status: 200 })],
    ]);
    const r = await pollSource(
      { kind: "RSSFeed", url: "https://feed" },
      { fetcher: mkFetcher(map) },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.events.length).toBe(2);
    expect(r.events[0]?.title).toBe("A");
    expect(r.events[1]?.title).toBe("B with cdata");
  });

  it("parseRSSItems returns empty on garbage", () => {
    expect(parseRSSItems("not xml").length).toBe(0);
  });
});

describe("pollSource — GitHubRepo", () => {
  it("filters out PRs from /issues endpoint", async () => {
    const body = JSON.stringify([
      { number: 1, title: "real issue", html_url: "u1", state: "open", user: { login: "x" } },
      {
        number: 2,
        title: "PR disguised",
        html_url: "u2",
        state: "open",
        pull_request: { url: "..." },
      },
    ]);
    const map = new Map<string, Response>([
      [
        "https://api.github.com/repos/o/r/issues?state=open&sort=created&direction=desc&per_page=50",
        new Response(body, { status: 200 }),
      ],
    ]);
    const r = await pollSource(
      { kind: "GitHubRepo", owner: "o", repo: "r" },
      { fetcher: mkFetcher(map) },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.events.length).toBe(1);
    expect(r.events[0]?.title).toBe("real issue");
  });

  it("includes auth header when token provided", async () => {
    const seen: string[] = [];
    const fetcher: Fetcher = async (input) => {
      const req = typeof input === "string" ? new Request(input) : input;
      const auth = req.headers.get("Authorization");
      if (auth) seen.push(auth);
      return new Response("[]", { status: 200 });
    };
    const r = await pollSource(
      { kind: "GitHubRepo", owner: "o", repo: "r" },
      { fetcher, githubToken: "secret-token" },
    );
    expect(r.ok).toBe(true);
    expect(seen).toEqual(["Bearer secret-token"]);
  });
});

describe("pollSource — GitHubPR", () => {
  it("returns a frozen event per PR", async () => {
    const body = JSON.stringify([
      { number: 10, title: "feat: x", html_url: "u10", draft: false, user: { login: "u" } },
    ]);
    const map = new Map<string, Response>([
      [
        "https://api.github.com/repos/o/r/pulls?state=open&sort=created&direction=desc&per_page=50",
        new Response(body, { status: 200 }),
      ],
    ]);
    const r = await pollSource(
      { kind: "GitHubPR", owner: "o", repo: "r" },
      { fetcher: mkFetcher(map) },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.events[0]?.id).toBe("gh-pr:o/r#10");
    expect(Object.isFrozen(r.events[0])).toBe(true);
  });
});

describe("MonitorAgentRunner", () => {
  it("emits one task per fresh event then dedupes on second poll", async () => {
    const body = JSON.stringify([
      { number: 1, title: "issue 1", html_url: "u1", state: "open", user: { login: "x" } },
    ]);
    const map = new Map<string, Response>([
      [
        "https://api.github.com/repos/o/r/issues?state=open&sort=created&direction=desc&per_page=50",
        new Response(body, { status: 200 }),
      ],
    ]);
    // Map only allows one read; rebuild fresh per call:
    const fetcher: Fetcher = async (input) => {
      const url = typeof input === "string" ? input : input.url;
      const r = map.get(url);
      return r ? r.clone() : new Response("[]", { status: 200 });
    };
    const runner = new MonitorAgentRunner({ fetcher });

    const action = (event: MonitorEvent): MonitorTask => ({
      id: `t:${event.id}`,
      agent: "demo",
      event,
      action: "skills.x",
      inputs: { url: event.url },
    });

    const agent: MonitorAgent = {
      name: "demo",
      source: { kind: "GitHubRepo", owner: "o", repo: "r" },
      schedule: "* * * * *",
      action,
    };

    const first = await runner.runOnce(agent);
    expect(first.length).toBe(1);

    const second = await runner.runOnce(agent);
    expect(second.length).toBe(0);
  });

  it("prime() pre-fills the seen set so primed events are skipped", async () => {
    const body = JSON.stringify([
      { number: 1, title: "issue 1", html_url: "u1", state: "open", user: { login: "x" } },
    ]);
    const fetcher: Fetcher = async () => new Response(body, { status: 200 });
    const runner = new MonitorAgentRunner({ fetcher });
    runner.prime("demo", ["gh-issue:o/r#1"]);

    const agent: MonitorAgent = {
      name: "demo",
      source: { kind: "GitHubRepo", owner: "o", repo: "r" },
      schedule: "* * * * *",
      action: (e: MonitorEvent) => ({
        id: e.id,
        agent: "demo",
        event: e,
        action: "x",
        inputs: {},
      }),
    };

    const tasks = await runner.runOnce(agent);
    expect(tasks.length).toBe(0);
  });

  it("returns empty array on poll failure (does not throw)", async () => {
    const fetcher: Fetcher = async () => {
      throw new Error("nope");
    };
    const runner = new MonitorAgentRunner({ fetcher });
    const tasks = await runner.runOnce({
      name: "x",
      source: { kind: "WebFetch", url: "https://x" },
      schedule: "* * * * *",
      action: (e) => ({ id: e.id, agent: "x", event: e, action: "y", inputs: {} }),
    });
    expect(tasks.length).toBe(0);
  });
});

describe("PREBUILT_MONITORS", () => {
  it("ships exactly the 3 prebuilt monitors", () => {
    expect(PREBUILT_MONITORS.length).toBe(3);
    const names = PREBUILT_MONITORS.map((m) => m.name).sort();
    expect(names).toEqual(["dep-cve-scan", "new-github-issues", "pr-review-needed"]);
  });

  it("each prebuilt monitor produces a task envelope from a sample event", () => {
    for (const agent of PREBUILT_MONITORS) {
      const ev: MonitorEvent = {
        id: "evt-1",
        source: agent.source,
        title: "x",
        url: "https://x",
        raw: {},
        seenAt: 1,
      };
      const task = agent.action(ev);
      expect(task.agent).toBe(agent.name);
      expect(task.event).toBe(ev);
      expect(typeof task.action).toBe("string");
    }
  });
});
