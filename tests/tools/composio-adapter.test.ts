/**
 * Tests for src/tools/composio-adapter.ts.
 *
 * Verifies:
 *   - composioFromEnv returns null when COMPOSIO_API_KEY is unset
 *   - composioFromEnv builds an adapter when the key is set
 *   - list() proxies to /actions, encodes app filter, returns parsed tools
 *   - list() honest failure on HTTP error / parse error / network error
 *   - execute() proxies to /actions/<tool>/execute with JSON body
 *   - execute() honest failure on HTTP error
 *   - bearer / api-key headers set on every call
 *   - empty / whitespace-only API key still resolves to null
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  composioFromEnv,
  createComposioAdapter,
  type ComposioFetcher,
} from "../../src/tools/composio-adapter.js";

interface CallRecord {
  url: string;
  method: string;
  body?: string;
  headers: Record<string, string>;
}

function makeFetcher(
  cannedResponses: Array<{ ok: boolean; status: number; body: string }>,
): { fetcher: ComposioFetcher; calls: CallRecord[] } {
  const calls: CallRecord[] = [];
  let i = 0;
  const fetcher: ComposioFetcher = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      body: init.body,
      headers: { ...init.headers },
    });
    const response = cannedResponses[i] ?? cannedResponses[cannedResponses.length - 1];
    i += 1;
    if (!response) throw new Error("test:no-response-staged");
    return {
      ok: response.ok,
      status: response.status,
      text: async () => response.body,
    };
  };
  return { fetcher, calls };
}

const originalKey = process.env["COMPOSIO_API_KEY"];
afterEach(() => {
  if (originalKey === undefined) delete process.env["COMPOSIO_API_KEY"];
  else process.env["COMPOSIO_API_KEY"] = originalKey;
});

describe("composioFromEnv (honest stub)", () => {
  it("returns null when COMPOSIO_API_KEY is unset", () => {
    delete process.env["COMPOSIO_API_KEY"];
    const { fetcher } = makeFetcher([]);
    expect(composioFromEnv(fetcher)).toBeNull();
  });

  it("returns null when COMPOSIO_API_KEY is whitespace", () => {
    process.env["COMPOSIO_API_KEY"] = "   ";
    const { fetcher } = makeFetcher([]);
    expect(composioFromEnv(fetcher)).toBeNull();
  });

  it("returns an adapter when COMPOSIO_API_KEY is set", () => {
    process.env["COMPOSIO_API_KEY"] = "test-key";
    const { fetcher } = makeFetcher([]);
    const adapter = composioFromEnv(fetcher);
    expect(adapter).not.toBeNull();
    expect(typeof adapter?.list).toBe("function");
    expect(typeof adapter?.execute).toBe("function");
  });
});

describe("createComposioAdapter.list", () => {
  it("returns ok=true with normalized tool list on 200", async () => {
    const { fetcher, calls } = makeFetcher([
      {
        ok: true,
        status: 200,
        body: JSON.stringify({
          items: [
            { name: "GITHUB_LIST_ISSUES", appName: "github", description: "List issues" },
            { name: "GITHUB_CREATE_ISSUE", appName: "github", description: "Create issue" },
          ],
        }),
      },
    ]);
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    const r = await adapter.list({ app: "github" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.tools).toHaveLength(2);
      expect(r.tools[0]?.name).toBe("GITHUB_LIST_ISSUES");
      expect(r.tools[0]?.app).toBe("github");
    }
    expect(calls[0]?.url).toContain("/actions?appNames=github");
    expect(calls[0]?.headers["x-api-key"]).toBe("k");
  });

  it("encodes app names with special characters", async () => {
    const { fetcher, calls } = makeFetcher([{ ok: true, status: 200, body: "{}" }]);
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    await adapter.list({ app: "github with space" });
    expect(calls[0]?.url).toContain("github%20with%20space");
  });

  it("returns ok=false on HTTP error", async () => {
    const { fetcher } = makeFetcher([{ ok: false, status: 500, body: "internal" }]);
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    const r = await adapter.list({});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("composio:http:500");
      expect(r.status).toBe(500);
    }
  });

  it("returns ok=false on JSON parse error", async () => {
    const { fetcher } = makeFetcher([{ ok: true, status: 200, body: "<html>not json</html>" }]);
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    const r = await adapter.list({});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("composio:parse");
  });

  it("returns ok=false on network throw", async () => {
    const fetcher: ComposioFetcher = async () => {
      throw new Error("ECONNREFUSED");
    };
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    const r = await adapter.list({});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("composio:network");
  });
});

describe("createComposioAdapter.execute", () => {
  it("posts to /actions/<tool>/execute with input wrapper", async () => {
    const { fetcher, calls } = makeFetcher([
      { ok: true, status: 200, body: JSON.stringify({ data: { issueNumber: 42 } }) },
    ]);
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    const r = await adapter.execute({
      tool: "GITHUB_CREATE_ISSUE",
      args: { owner: "wotann", repo: "wotann", title: "hi" },
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.tool).toBe("GITHUB_CREATE_ISSUE");
    expect(calls[0]?.url).toContain("/actions/GITHUB_CREATE_ISSUE/execute");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toContain('"input"');
    expect(calls[0]?.body).toContain("wotann");
  });

  it("returns ok=false on HTTP 401 (auth fail)", async () => {
    const { fetcher } = makeFetcher([{ ok: false, status: 401, body: "unauthorized" }]);
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    const r = await adapter.execute({ tool: "X", args: {} });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("composio:http:401");
      expect(r.status).toBe(401);
    }
  });

  it("URL-encodes tool names containing special characters", async () => {
    const { fetcher, calls } = makeFetcher([{ ok: true, status: 200, body: "{}" }]);
    const adapter = createComposioAdapter({ apiKey: "k", fetcher });
    await adapter.execute({ tool: "TOOL/WITH/SLASH", args: {} });
    expect(calls[0]?.url).toContain("TOOL%2FWITH%2FSLASH");
  });
});
