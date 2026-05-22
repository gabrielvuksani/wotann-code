import { describe, expect, it } from "vitest";
import {
  MicrosoftGraphAPIError,
  MicrosoftGraphClient,
  MicrosoftGraphConfigError,
  MicrosoftGraphTokenProvider,
  TeamsGraphPipeline,
  graphCredentialsFromEnv,
} from "../../src/channels/microsoft-graph.js";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    ...init,
  });
}

function tokenProvider(fetchImpl: typeof fetch, now = () => 1_000): MicrosoftGraphTokenProvider {
  return new MicrosoftGraphTokenProvider({
    credentials: {
      tenantId: "tenant",
      clientId: "client",
      clientSecret: "secret",
    },
    fetchImpl,
    now,
    skewMs: 0,
  });
}

describe("Microsoft Graph auth", () => {
  it("normalizes credentials from environment", () => {
    expect(
      graphCredentialsFromEnv({
        MSGRAPH_TENANT_ID: "tenant",
        MSGRAPH_CLIENT_ID: "client",
        MSGRAPH_CLIENT_SECRET: "secret",
      }),
    ).toMatchObject({
      tenantId: "tenant",
      clientId: "client",
      clientSecret: "secret",
      scope: "https://graph.microsoft.com/.default",
      authorityUrl: "https://login.microsoftonline.com",
    });
  });

  it("throws an explicit config error when required credentials are missing", () => {
    expect(() => graphCredentialsFromEnv({ MSGRAPH_TENANT_ID: "tenant" })).toThrow(
      MicrosoftGraphConfigError,
    );
    expect(graphCredentialsFromEnv({}, { required: false })).toBeNull();
  });

  it("fetches and caches an app-only access token", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async (url, init) => {
      calls += 1;
      expect(String(url)).toBe("https://login.microsoftonline.com/tenant/oauth2/v2.0/token");
      expect(String(init?.body)).toContain("grant_type=client_credentials");
      return jsonResponse({ access_token: "token-1", token_type: "Bearer", expires_in: 3600 });
    };
    const provider = tokenProvider(fetchImpl);

    await expect(provider.getAccessToken()).resolves.toBe("token-1");
    await expect(provider.getAccessToken()).resolves.toBe("token-1");
    expect(calls).toBe(1);
  });
});

describe("Microsoft Graph client", () => {
  it("sends bearer-authenticated Graph requests and collects paginated results", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push(String(url));
      if (String(url).includes("oauth2")) {
        return jsonResponse({ access_token: "token-1", token_type: "Bearer", expires_in: 3600 });
      }
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer token-1");
      if (calls.filter((entry) => entry.includes("/me/joinedTeams")).length === 1) {
        return jsonResponse({
          value: [{ id: "team-1" }],
          "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/joinedTeams?page=2",
        });
      }
      return jsonResponse({ value: [{ id: "team-2" }] });
    };
    const client = new MicrosoftGraphClient({
      tokenProvider: tokenProvider(fetchImpl),
      fetchImpl,
      sleep: async () => undefined,
    });

    await expect(client.collectPaginated("/me/joinedTeams")).resolves.toEqual([
      { id: "team-1" },
      { id: "team-2" },
    ]);
  });

  it("retries throttled Graph calls and surfaces API errors", async () => {
    let graphAttempts = 0;
    const fetchImpl: typeof fetch = async (url) => {
      if (String(url).includes("oauth2")) {
        return jsonResponse({ access_token: "token-1", token_type: "Bearer", expires_in: 3600 });
      }
      graphAttempts += 1;
      if (graphAttempts === 1) {
        return jsonResponse(
          { error: { code: "TooManyRequests", message: "slow down" } },
          { status: 429, headers: { "Retry-After": "0" } },
        );
      }
      return jsonResponse(
        { error: { code: "BadRequest", message: "broken" } },
        { status: 400 },
      );
    };
    const client = new MicrosoftGraphClient({
      tokenProvider: tokenProvider(fetchImpl),
      fetchImpl,
      sleep: async () => undefined,
      maxRetries: 1,
    });

    await expect(client.getJson("/me")).rejects.toBeInstanceOf(MicrosoftGraphAPIError);
    expect(graphAttempts).toBe(2);
  });
});

describe("TeamsGraphPipeline", () => {
  it("uses real Graph Teams endpoints for teams, channels, messages, and meetings", async () => {
    const urls: string[] = [];
    const graph = {
      collectPaginated: async (path: string, params?: Record<string, string>) => {
        const suffix = params ? `?${new URLSearchParams(params).toString()}` : "";
        urls.push(`${path}${suffix}`);
        return [{ ok: true }];
      },
      postJson: async (path: string, body: unknown) => {
        urls.push(`${path}:${JSON.stringify(body)}`);
        return { id: "message-1" };
      },
    } as unknown as MicrosoftGraphClient;
    const pipeline = new TeamsGraphPipeline({ graph, userId: "user@example.com" });

    await pipeline.listJoinedTeams();
    await pipeline.listChannels("team 1");
    await pipeline.listChannelMessages("team 1", "channel 1");
    await pipeline.sendChannelMessage("team 1", "channel 1", "<p>Hello</p>");
    await pipeline.listOnlineMeetings("2026-05-01T00:00:00Z", "2026-05-02T00:00:00Z");

    expect(urls).toEqual([
      "/users/user%40example.com/joinedTeams",
      "/teams/team%201/channels",
      "/teams/team%201/channels/channel%201/messages",
      '/teams/team%201/channels/channel%201/messages:{"body":{"contentType":"html","content":"<p>Hello</p>"}}',
      "/users/user%40example.com/onlineMeetings?startDateTime=2026-05-01T00%3A00%3A00Z&endDateTime=2026-05-02T00%3A00%3A00Z",
    ]);
  });
});
