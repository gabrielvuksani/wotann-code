import type { SymphonyIssue, SymphonyProgressUpdate, SymphonyTracker } from "./workflow-orchestrator.js";

export type SymphonyFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface GitHubIssueTrackerConfig {
  readonly owner: string;
  readonly repo: string;
  readonly token: string;
  readonly labels?: readonly string[];
  readonly fetch?: SymphonyFetch;
}

export interface LinearIssueTrackerConfig {
  readonly apiKey: string;
  readonly teamKey?: string;
  readonly fetch?: SymphonyFetch;
}

export interface JiraIssueTrackerConfig {
  readonly baseUrl: string;
  readonly email: string;
  readonly apiToken: string;
  readonly jql: string;
  readonly fetch?: SymphonyFetch;
}

export class GitHubIssueTracker implements SymphonyTracker {
  readonly id = "github";
  private readonly fetcher: SymphonyFetch;

  constructor(private readonly config: GitHubIssueTrackerConfig) {
    this.fetcher = config.fetch ?? fetch;
  }

  async listIssues(): Promise<readonly SymphonyIssue[]> {
    const params = new URLSearchParams({ state: "open", per_page: "100" });
    if (this.config.labels && this.config.labels.length > 0) {
      params.set("labels", this.config.labels.join(","));
    }
    const response = await this.fetcher(
      `https://api.github.com/repos/${this.config.owner}/${this.config.repo}/issues?${params}`,
      { headers: this.headers() },
    );
    const raw = await parseJsonArray(response, "GitHub issues");
    return raw
      .filter((issue) => !isRecord(issue.pull_request))
      .map((issue) => ({
        id: String(issue.id),
        key: `#${String(issue.number)}`,
        tracker: this.id,
        title: String(issue.title ?? ""),
        body: typeof issue.body === "string" ? issue.body : undefined,
        url: typeof issue.html_url === "string" ? issue.html_url : undefined,
        state: labels(issue).includes("wotann:blocked") ? "blocked" : "ready",
        labels: labels(issue),
        priority: priorityFromLabels(labels(issue)),
        updatedAt: Date.parse(String(issue.updated_at ?? issue.created_at ?? Date.now())),
      }));
  }

  async claimIssue(issue: SymphonyIssue): Promise<void> {
    await this.postComment(issue, `WOTANN started autonomous work on ${issue.key}.`);
  }

  async recordProgress(issue: SymphonyIssue, update: SymphonyProgressUpdate): Promise<void> {
    if (update.status === "turn") return;
    await this.postComment(issue, `WOTANN ${update.status}: ${update.message}`);
  }

  private async postComment(issue: SymphonyIssue, body: string): Promise<void> {
    const number = issue.key.replace(/^#/, "");
    const response = await this.fetcher(
      `https://api.github.com/repos/${this.config.owner}/${this.config.repo}/issues/${number}/comments`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ body }),
      },
    );
    await assertOk(response, "GitHub issue comment");
  }

  private headers(): Record<string, string> {
    return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.config.token}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }
}

export class LinearIssueTracker implements SymphonyTracker {
  readonly id = "linear";
  private readonly fetcher: SymphonyFetch;

  constructor(private readonly config: LinearIssueTrackerConfig) {
    this.fetcher = config.fetch ?? fetch;
  }

  async listIssues(): Promise<readonly SymphonyIssue[]> {
    const teamFilter = this.config.teamKey
      ? `, filter: { team: { key: { eq: "${escapeGraphql(this.config.teamKey)}" } } }`
      : "";
    const query = `query { issues(first: 100${teamFilter}) { nodes { id identifier title description url priority updatedAt state { name type } labels { nodes { name } } } } }`;
    const data = await this.graphql(query);
    const nodes = optionalArray(expectRecord(expectRecord(data, "Linear data").issues, "Linear issues").nodes);
    return nodes.map((raw) => {
      const issue = expectRecord(raw, "Linear issue");
      const state = expectRecord(issue.state, "Linear issue state");
      const labelNames = optionalArray(expectRecord(issue.labels, "Linear issue labels").nodes).map((label) =>
        String(expectRecord(label, "Linear issue label").name ?? ""),
      );
      return {
        id: String(issue.id),
        key: String(issue.identifier),
        tracker: this.id,
        title: String(issue.title ?? ""),
        body: typeof issue.description === "string" ? issue.description : undefined,
        url: typeof issue.url === "string" ? issue.url : undefined,
        state: linearState(String(state.type ?? state.name ?? "")),
        labels: labelNames,
        priority: Number(issue.priority ?? 0),
        updatedAt: Date.parse(String(issue.updatedAt ?? Date.now())),
      };
    });
  }

  async claimIssue(issue: SymphonyIssue): Promise<void> {
    await this.comment(issue, `WOTANN started autonomous work on ${issue.key}.`);
  }

  async recordProgress(issue: SymphonyIssue, update: SymphonyProgressUpdate): Promise<void> {
    if (update.status === "turn") return;
    await this.comment(issue, `WOTANN ${update.status}: ${update.message}`);
  }

  private async comment(issue: SymphonyIssue, body: string): Promise<void> {
    await this.graphql(
      `mutation Comment($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }`,
      { issueId: issue.id, body },
    );
  }

  private async graphql(query: string, variables?: Record<string, unknown>): Promise<unknown> {
    const response = await this.fetcher("https://api.linear.app/graphql", {
      method: "POST",
      headers: {
        Authorization: this.config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
    const json = expectRecord(await parseJson(response, "Linear GraphQL"), "Linear GraphQL");
    if (Array.isArray(json.errors) && json.errors.length > 0) {
      throw new Error(`Linear GraphQL error: ${JSON.stringify(json.errors)}`);
    }
    if (!("data" in json)) {
      throw new Error("Linear GraphQL response missing data");
    }
    return json.data;
  }
}

export class JiraIssueTracker implements SymphonyTracker {
  readonly id = "jira";
  private readonly fetcher: SymphonyFetch;

  constructor(private readonly config: JiraIssueTrackerConfig) {
    this.fetcher = config.fetch ?? fetch;
  }

  async listIssues(): Promise<readonly SymphonyIssue[]> {
    const base = this.config.baseUrl.replace(/\/+$/, "");
    const response = await this.fetcher(`${base}/rest/api/3/search`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        jql: this.config.jql,
        maxResults: 100,
        fields: ["summary", "description", "labels", "priority", "status", "updated"],
      }),
    });
    const json = expectRecord(await parseJson(response, "Jira issue search"), "Jira issue search");
    return optionalArray(json.issues).map((raw) => {
      const issue = expectRecord(raw, "Jira issue");
      const fields = expectRecord(issue.fields, "Jira issue fields");
      const status = expectRecord(fields.status, "Jira issue status");
      const priority = optionalRecord(fields.priority);
      return {
        id: String(issue.id),
        key: String(issue.key),
        tracker: this.id,
        title: String(fields.summary ?? ""),
        body: richTextToPlainText(fields.description),
        url: `${base}/browse/${String(issue.key)}`,
        state: jiraState(String(status.name ?? "")),
        labels: optionalArray(fields.labels).map(String),
        priority: Number(priority.id ?? 0),
        updatedAt: Date.parse(String(fields.updated ?? Date.now())),
      };
    });
  }

  async claimIssue(issue: SymphonyIssue): Promise<void> {
    await this.comment(issue, `WOTANN started autonomous work on ${issue.key}.`);
  }

  async recordProgress(issue: SymphonyIssue, update: SymphonyProgressUpdate): Promise<void> {
    if (update.status === "turn") return;
    await this.comment(issue, `WOTANN ${update.status}: ${update.message}`);
  }

  private async comment(issue: SymphonyIssue, body: string): Promise<void> {
    const base = this.config.baseUrl.replace(/\/+$/, "");
    const response = await this.fetcher(`${base}/rest/api/3/issue/${issue.key}/comment`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ body: jiraDoc(body) }),
    });
    await assertOk(response, "Jira issue comment");
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Basic ${Buffer.from(`${this.config.email}:${this.config.apiToken}`).toString("base64")}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    };
  }
}

function labels(issue: Record<string, unknown>): readonly string[] {
  return optionalArray(issue.labels).map((label) =>
    typeof label === "string" ? label : String(expectRecord(label, "GitHub issue label").name ?? ""),
  );
}

function priorityFromLabels(values: readonly string[]): number {
  for (const label of values) {
    const match = /^p([0-4])$/i.exec(label) ?? /^priority[:/-]([0-4])$/i.exec(label);
    if (match?.[1]) return 4 - Number(match[1]);
  }
  return 0;
}

function linearState(value: string): SymphonyIssue["state"] {
  const lower = value.toLowerCase();
  if (lower.includes("completed") || lower.includes("done")) return "done";
  if (lower.includes("started") || lower.includes("progress")) return "in_progress";
  if (lower.includes("blocked") || lower.includes("canceled")) return "blocked";
  return "ready";
}

function jiraState(value: string): SymphonyIssue["state"] {
  const lower = value.toLowerCase();
  if (lower.includes("done") || lower.includes("closed") || lower.includes("resolved")) return "done";
  if (lower.includes("progress")) return "in_progress";
  if (lower.includes("block")) return "blocked";
  return "ready";
}

async function parseJsonArray(response: Response, label: string): Promise<readonly Record<string, unknown>[]> {
  const raw = await parseJson(response, label);
  return expectArray(raw, label).map((entry) => expectRecord(entry, `${label} entry`));
}

async function parseJson(response: Response, label: string): Promise<unknown> {
  await assertOk(response, label);
  return response.json();
}

async function assertOk(response: Response, label: string): Promise<void> {
  if (!response.ok) {
    throw new Error(`${label} failed: HTTP ${response.status} ${await response.text()}`);
  }
}

function optionalArray(value: unknown): readonly unknown[] {
  return value === undefined || value === null ? [] : expectArray(value, "array field");
}

function expectArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  return value;
}

function optionalRecord(value: unknown): Record<string, unknown> {
  return value === undefined || value === null ? {} : expectRecord(value, "object field");
}

function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeGraphql(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function richTextToPlainText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  const parts: string[] = [];
  collectText(value, parts);
  const text = parts.join(" ").replace(/\s+/g, " ").trim();
  return text.length > 0 ? text : undefined;
}

function collectText(value: unknown, parts: string[]): void {
  if (typeof value === "string") return;
  if (Array.isArray(value)) {
    for (const entry of value) collectText(entry, parts);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value.text === "string") {
    parts.push(value.text);
  }
  if ("content" in value) {
    collectText(value.content, parts);
  }
}

function jiraDoc(text: string): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}
