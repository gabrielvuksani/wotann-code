/**
 * Huginn-style monitor agents.
 *
 * A MonitorAgent watches an external SOURCE (HTTP fetch, RSS feed,
 * GitHub repo issues/PRs) on a CRON SCHEDULE and emits a TASK
 * envelope for each new event.
 *
 * SCOPE: this module owns the typed contract, the de-duplication
 * layer ("only fire once per event id"), and three prebuilt
 * monitors. It does NOT own the cron loop — that's
 * `src/scheduler/cron-scheduler.ts`. Wiring a MonitorAgent to the
 * scheduler is one register() call away (see `attachToScheduler`).
 *
 * IMMUTABLE: agents are frozen after creation; emitted Tasks are
 * frozen at construction.
 *
 * HONEST: when the source fetch fails, `poll()` returns a
 * `{ ok:false, error }` envelope rather than throwing through the
 * scheduler.
 */

import type { CronScheduler, ScheduleHandler } from "../scheduler/cron-scheduler.js";
import { hashString, parseRSSItems } from "./rss-parser.js";

export { parseRSSItems } from "./rss-parser.js";

// Source types

export type MonitorSource =
  | { readonly kind: "WebFetch"; readonly url: string; readonly selector?: string }
  | { readonly kind: "RSSFeed"; readonly url: string }
  | { readonly kind: "GitHubRepo"; readonly owner: string; readonly repo: string }
  | { readonly kind: "GitHubPR"; readonly owner: string; readonly repo: string };

export interface MonitorEvent {
  readonly id: string;
  readonly source: MonitorSource;
  readonly title: string;
  readonly url?: string;
  readonly raw: Readonly<Record<string, unknown>>;
  readonly seenAt: number;
}

export interface MonitorTask {
  readonly id: string;
  readonly agent: string;
  readonly event: MonitorEvent;
  readonly action: string;
  readonly inputs: Readonly<Record<string, unknown>>;
}

export type MonitorAction = (event: MonitorEvent) => MonitorTask;

export interface MonitorAgent {
  readonly name: string;
  readonly source: MonitorSource;
  readonly schedule: string;
  readonly action: MonitorAction;
}

// Polling

export type PollResult =
  | { readonly ok: true; readonly events: readonly MonitorEvent[] }
  | { readonly ok: false; readonly error: string };

export type Fetcher = (input: string | Request) => Promise<Response>;

const DEFAULT_FETCHER: Fetcher = async (input: string | Request) =>
  typeof input === "string" ? fetch(input) : fetch(input);

export interface PollerOptions {
  readonly fetcher?: Fetcher;
  readonly githubToken?: string;
  readonly userAgent?: string;
}

export async function pollSource(
  source: MonitorSource,
  opts: PollerOptions = {},
): Promise<PollResult> {
  const fetcher = opts.fetcher ?? DEFAULT_FETCHER;
  const ua = opts.userAgent ?? "wotann-monitor/0.5";
  try {
    if (source.kind === "WebFetch") return await pollWebFetch(source, fetcher, ua);
    if (source.kind === "RSSFeed") return await pollRSS(source, fetcher, ua);
    if (source.kind === "GitHubRepo")
      return await pollGitHubRepo(source, fetcher, ua, opts.githubToken);
    if (source.kind === "GitHubPR")
      return await pollGitHubPR(source, fetcher, ua, opts.githubToken);
    return { ok: false, error: `unknown source kind: ${(source as { kind: string }).kind}` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

async function pollWebFetch(
  source: { readonly kind: "WebFetch"; readonly url: string; readonly selector?: string },
  fetcher: Fetcher,
  ua: string,
): Promise<PollResult> {
  const res = await fetcher(source.url);
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const body = await res.text();
  const id = `${source.url}#${hashString(body)}`;
  const ev: MonitorEvent = Object.freeze({
    id,
    source,
    title: source.url,
    url: source.url,
    raw: Object.freeze({ status: res.status, length: body.length, ua }),
    seenAt: Date.now(),
  });
  return { ok: true, events: Object.freeze([ev]) };
}

async function pollRSS(
  source: { readonly kind: "RSSFeed"; readonly url: string },
  fetcher: Fetcher,
  ua: string,
): Promise<PollResult> {
  const res = await fetcher(source.url);
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const xml = await res.text();
  const items = parseRSSItems(xml).map<MonitorEvent>((item) =>
    Object.freeze({
      id: item.id,
      source,
      title: item.title,
      url: item.link,
      raw: Object.freeze({ ...item, ua }),
      seenAt: Date.now(),
    }),
  );
  return { ok: true, events: Object.freeze(items) };
}

async function pollGitHubRepo(
  source: { readonly kind: "GitHubRepo"; readonly owner: string; readonly repo: string },
  fetcher: Fetcher,
  ua: string,
  token: string | undefined,
): Promise<PollResult> {
  const url = `https://api.github.com/repos/${source.owner}/${source.repo}/issues?state=open&sort=created&direction=desc&per_page=50`;
  const res = await fetcher(buildGitHubRequest(url, ua, token));
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const data = (await res.json()) as readonly Record<string, unknown>[];
  const events = data
    .filter((row) => !row["pull_request"])
    .map<MonitorEvent>((row) =>
      Object.freeze({
        id: `gh-issue:${source.owner}/${source.repo}#${String(row["number"])}`,
        source,
        title: String(row["title"] ?? ""),
        url: typeof row["html_url"] === "string" ? row["html_url"] : undefined,
        raw: Object.freeze({ number: row["number"], state: row["state"], user: row["user"] }),
        seenAt: Date.now(),
      }),
    );
  return { ok: true, events: Object.freeze(events) };
}

async function pollGitHubPR(
  source: { readonly kind: "GitHubPR"; readonly owner: string; readonly repo: string },
  fetcher: Fetcher,
  ua: string,
  token: string | undefined,
): Promise<PollResult> {
  const url = `https://api.github.com/repos/${source.owner}/${source.repo}/pulls?state=open&sort=created&direction=desc&per_page=50`;
  const res = await fetcher(buildGitHubRequest(url, ua, token));
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const data = (await res.json()) as readonly Record<string, unknown>[];
  const events = data.map<MonitorEvent>((row) =>
    Object.freeze({
      id: `gh-pr:${source.owner}/${source.repo}#${String(row["number"])}`,
      source,
      title: String(row["title"] ?? ""),
      url: typeof row["html_url"] === "string" ? row["html_url"] : undefined,
      raw: Object.freeze({
        number: row["number"],
        draft: row["draft"],
        user: row["user"],
        labels: row["labels"],
      }),
      seenAt: Date.now(),
    }),
  );
  return { ok: true, events: Object.freeze(events) };
}

function buildGitHubRequest(url: string, ua: string, token: string | undefined): Request {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": ua,
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return new Request(url, { headers });
}

// Runner: per-agent dedupe + scheduler glue

export class MonitorAgentRunner {
  private readonly seen: Map<string, Set<string>> = new Map();
  private readonly options: PollerOptions;

  constructor(opts: PollerOptions = {}) {
    this.options = opts;
  }

  async runOnce(agent: MonitorAgent): Promise<readonly MonitorTask[]> {
    const result = await pollSource(agent.source, this.options);
    if (!result.ok) return Object.freeze([]);
    const seenSet = this.seen.get(agent.name) ?? new Set<string>();
    const fresh: MonitorTask[] = [];
    for (const ev of result.events) {
      if (seenSet.has(ev.id)) continue;
      seenSet.add(ev.id);
      fresh.push(Object.freeze({ ...agent.action(ev) }));
    }
    this.seen.set(agent.name, seenSet);
    return Object.freeze(fresh);
  }

  prime(agentName: string, ids: readonly string[]): void {
    const set = this.seen.get(agentName) ?? new Set<string>();
    for (const id of ids) set.add(id);
    this.seen.set(agentName, set);
  }
}

export function attachToScheduler(
  scheduler: CronScheduler,
  agent: MonitorAgent,
  runner: MonitorAgentRunner,
  onTask: (task: MonitorTask) => void | Promise<void>,
): { readonly taskId: string } {
  const handler: ScheduleHandler = async () => {
    const tasks = await runner.runOnce(agent);
    for (const t of tasks) await onTask(t);
  };
  const record = scheduler.register(agent.schedule, handler, { taskId: `monitor:${agent.name}` });
  return { taskId: record.taskId };
}

// Prebuilt monitors

export const PREBUILT_MONITORS: readonly MonitorAgent[] = Object.freeze([
  Object.freeze({
    name: "new-github-issues",
    source: Object.freeze({
      kind: "GitHubRepo" as const,
      owner: "{{config.gh_owner}}",
      repo: "{{config.gh_repo}}",
    }),
    schedule: "*/10 * * * *",
    action: (event: MonitorEvent): MonitorTask =>
      Object.freeze({
        id: `new-github-issues:${event.id}`,
        agent: "new-github-issues",
        event,
        action: "skills.triage-issue",
        inputs: Object.freeze({ url: event.url, title: event.title }),
      }),
  }),
  Object.freeze({
    name: "pr-review-needed",
    source: Object.freeze({
      kind: "GitHubPR" as const,
      owner: "{{config.gh_owner}}",
      repo: "{{config.gh_repo}}",
    }),
    schedule: "*/15 * * * *",
    action: (event: MonitorEvent): MonitorTask =>
      Object.freeze({
        id: `pr-review-needed:${event.id}`,
        agent: "pr-review-needed",
        event,
        action: "skills.code-review",
        inputs: Object.freeze({ url: event.url, title: event.title }),
      }),
  }),
  Object.freeze({
    name: "dep-cve-scan",
    source: Object.freeze({
      kind: "RSSFeed" as const,
      url: "https://nvd.nist.gov/feeds/xml/cve/misc/nvd-rss.xml",
    }),
    schedule: "0 */6 * * *",
    action: (event: MonitorEvent): MonitorTask =>
      Object.freeze({
        id: `dep-cve-scan:${event.id}`,
        agent: "dep-cve-scan",
        event,
        action: "skills.dependency-auditor",
        inputs: Object.freeze({ cve: event.title, url: event.url }),
      }),
  }),
]);
