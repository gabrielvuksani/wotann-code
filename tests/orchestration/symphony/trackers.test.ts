import { describe, expect, it } from "vitest";
import {
  GitHubIssueTracker,
  JiraIssueTracker,
  LinearIssueTracker,
  type SymphonyFetch,
} from "../../../src/orchestration/symphony/trackers.js";
import type { SymphonyIssue } from "../../../src/orchestration/symphony/workflow-orchestrator.js";

const jsonResponse = (body: unknown, init?: ResponseInit): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });

const textResponse = (body: string, init?: ResponseInit): Response =>
  new Response(body, {
    status: 500,
    ...init,
  });

describe("Symphony tracker adapters", () => {
  it("maps GitHub issues and posts progress comments through the GitHub API", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: SymphonyFetch = async (url, init) => {
      calls.push({ url, init });
      if (url.includes("/comments")) return jsonResponse({ id: 1 });
      return jsonResponse([
        {
          id: 101,
          number: 7,
          title: "Fix provider routing",
          body: "Route through registry",
          html_url: "https://github.com/acme/wotann/issues/7",
          labels: [{ name: "p0" }, { name: "backend" }],
          updated_at: "2026-05-19T00:00:00.000Z",
        },
        {
          id: 102,
          number: 8,
          title: "Pull request must be ignored",
          labels: [],
          pull_request: {},
        },
      ]);
    };

    const tracker = new GitHubIssueTracker({
      owner: "acme",
      repo: "wotann",
      token: "gh-token",
      labels: ["wotann"],
      fetch: fetcher,
    });
    const issues = await tracker.listIssues();
    await tracker.claimIssue(issues[0] as SymphonyIssue);
    await tracker.recordProgress(issues[0] as SymphonyIssue, {
      status: "done",
      message: "merged",
      turn: 1,
      workspacePath: "/tmp/w",
    });

    expect(issues).toEqual([
      expect.objectContaining({
        id: "101",
        key: "#7",
        tracker: "github",
        title: "Fix provider routing",
        labels: ["p0", "backend"],
        priority: 4,
        state: "ready",
      }),
    ]);
    expect(calls[0]?.url).toContain("/repos/acme/wotann/issues?state=open&per_page=100&labels=wotann");
    expect(calls[1]?.url).toBe("https://api.github.com/repos/acme/wotann/issues/7/comments");
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ body: "WOTANN done: merged" });
  });

  it("maps Linear issues and fails on GraphQL errors", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: SymphonyFetch = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        data: {
          issues: {
            nodes: [
              {
                id: "lin-id",
                identifier: "LIN-1",
                title: "Ship orchestration",
                description: "Use continuation turns",
                url: "https://linear.app/acme/issue/LIN-1",
                priority: 3,
                updatedAt: "2026-05-19T00:00:00.000Z",
                state: { name: "Started", type: "started" },
                labels: { nodes: [{ name: "agent" }] },
              },
            ],
          },
        },
      });
    };

    const tracker = new LinearIssueTracker({ apiKey: "lin-token", teamKey: "ENG", fetch: fetcher });
    const issues = await tracker.listIssues();

    expect(issues[0]).toEqual(
      expect.objectContaining({
        id: "lin-id",
        key: "LIN-1",
        tracker: "linear",
        state: "in_progress",
        labels: ["agent"],
        priority: 3,
      }),
    );
    expect(JSON.parse(String(calls[0]?.init?.body)).query).toContain('team: { key: { eq: "ENG" } }');

    const failing = new LinearIssueTracker({
      apiKey: "lin-token",
      fetch: async () => jsonResponse({ errors: [{ message: "bad query" }] }),
    });
    await expect(failing.listIssues()).rejects.toThrow(/Linear GraphQL error/);
  });

  it("uses Jira Cloud v3 search/comment shapes, including ADF text conversion", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: SymphonyFetch = async (url, init) => {
      calls.push({ url, init });
      if (url.includes("/comment")) return jsonResponse({ id: "comment-1" });
      return jsonResponse({
        issues: [
          {
            id: "10001",
            key: "WOT-9",
            fields: {
              summary: "Wire Jira",
              description: {
                type: "doc",
                content: [{ type: "paragraph", content: [{ type: "text", text: "ADF body" }] }],
              },
              labels: ["p1", "tracker"],
              priority: { id: "2" },
              status: { name: "In Progress" },
              updated: "2026-05-19T00:00:00.000Z",
            },
          },
        ],
      });
    };

    const tracker = new JiraIssueTracker({
      baseUrl: "https://acme.atlassian.net/",
      email: "bot@example.com",
      apiToken: "jira-token",
      jql: "project = WOT",
      fetch: fetcher,
    });
    const issues = await tracker.listIssues();
    await tracker.recordProgress(issues[0] as SymphonyIssue, {
      status: "blocked",
      message: "needs credentials",
      turn: 1,
      workspacePath: "/tmp/w",
    });

    expect(calls[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/search");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      jql: "project = WOT",
      maxResults: 100,
      fields: ["summary", "description", "labels", "priority", "status", "updated"],
    });
    expect(issues[0]).toEqual(
      expect.objectContaining({
        id: "10001",
        key: "WOT-9",
        tracker: "jira",
        title: "Wire Jira",
        body: "ADF body",
        state: "in_progress",
        labels: ["p1", "tracker"],
        priority: 2,
      }),
    );
    expect(calls[1]?.url).toBe("https://acme.atlassian.net/rest/api/3/issue/WOT-9/comment");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      body: {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "WOTANN blocked: needs credentials" }],
          },
        ],
      },
    });
  });

  it("surfaces tracker HTTP and payload-shape failures", async () => {
    const github = new GitHubIssueTracker({
      owner: "acme",
      repo: "wotann",
      token: "gh-token",
      fetch: async () => textResponse("rate limited", { status: 429 }),
    });
    await expect(github.listIssues()).rejects.toThrow(/GitHub issues failed: HTTP 429 rate limited/);

    const jira = new JiraIssueTracker({
      baseUrl: "https://acme.atlassian.net",
      email: "bot@example.com",
      apiToken: "jira-token",
      jql: "project = WOT",
      fetch: async () => jsonResponse({ issues: "not an array" }),
    });
    await expect(jira.listIssues()).rejects.toThrow(/array field must be an array/);
  });
});
