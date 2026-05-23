export interface GraphCredentialsInput {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scope?: string;
  readonly authorityUrl?: string;
}

export interface CachedGraphAccessToken {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly expiresAt: number;
}

export interface MicrosoftGraphTokenProviderOptions {
  readonly credentials: GraphCredentialsInput;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly skewMs?: number;
  readonly now?: () => number;
}

export interface MicrosoftGraphClientOptions {
  readonly tokenProvider: MicrosoftGraphTokenProvider;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly userAgent?: string;
}

export interface TeamsGraphPipelineOptions {
  readonly graph: MicrosoftGraphClient;
  readonly userId?: string;
}

export class MicrosoftGraphConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MicrosoftGraphConfigError";
  }
}

export class MicrosoftGraphTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MicrosoftGraphTokenError";
  }
}

export class MicrosoftGraphAPIError extends Error {
  readonly status: number;
  readonly method: string;
  readonly url: string;
  readonly retryAfterMs?: number;
  readonly payload?: unknown;

  constructor(
    status: number,
    method: string,
    url: string,
    message: string,
    options: { readonly retryAfterMs?: number; readonly payload?: unknown } = {},
  ) {
    super(`Microsoft Graph API error ${status} for ${method} ${url}: ${message}`);
    this.name = "MicrosoftGraphAPIError";
    this.status = status;
    this.method = method;
    this.url = url;
    this.retryAfterMs = options.retryAfterMs;
    this.payload = options.payload;
  }
}

const DEFAULT_GRAPH_SCOPE = "https://graph.microsoft.com/.default";
const DEFAULT_GRAPH_AUTHORITY_URL = "https://login.microsoftonline.com";
const DEFAULT_GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
const DEFAULT_TOKEN_SKEW_MS = 120_000;

export function graphCredentialsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: { readonly required?: boolean } = {},
): GraphCredentialsInput | null {
  const tenantId = (env.MSGRAPH_TENANT_ID ?? "").trim();
  const clientId = (env.MSGRAPH_CLIENT_ID ?? "").trim();
  const clientSecret = (env.MSGRAPH_CLIENT_SECRET ?? "").trim();
  const entries: ReadonlyArray<readonly [string, string]> = [
    ["MSGRAPH_TENANT_ID", tenantId],
    ["MSGRAPH_CLIENT_ID", clientId],
    ["MSGRAPH_CLIENT_SECRET", clientSecret],
  ];
  const missing = entries.filter(([, value]) => value.length === 0).map(([name]) => name);

  if (missing.length > 0) {
    if (options.required === false) return null;
    throw new MicrosoftGraphConfigError(
      `Missing Microsoft Graph configuration: ${missing.join(", ")}`,
    );
  }

  return {
    tenantId,
    clientId,
    clientSecret,
    scope: (env.MSGRAPH_SCOPE ?? DEFAULT_GRAPH_SCOPE).trim(),
    authorityUrl: (env.MSGRAPH_AUTHORITY_URL ?? DEFAULT_GRAPH_AUTHORITY_URL).trim(),
  };
}

export class MicrosoftGraphTokenProvider {
  private readonly credentials: Required<GraphCredentialsInput>;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly skewMs: number;
  private readonly now: () => number;
  private cached: CachedGraphAccessToken | null = null;
  private inFlight: Promise<string> | null = null;

  constructor(options: MicrosoftGraphTokenProviderOptions) {
    this.credentials = {
      scope: DEFAULT_GRAPH_SCOPE,
      authorityUrl: DEFAULT_GRAPH_AUTHORITY_URL,
      ...options.credentials,
    };
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.skewMs = options.skewMs ?? DEFAULT_TOKEN_SKEW_MS;
    this.now = options.now ?? Date.now;
  }

  static fromEnv(
    env: NodeJS.ProcessEnv = process.env,
    options: Omit<MicrosoftGraphTokenProviderOptions, "credentials"> = {},
  ): MicrosoftGraphTokenProvider {
    const credentials = graphCredentialsFromEnv(env);
    if (!credentials) {
      throw new MicrosoftGraphConfigError("Microsoft Graph credentials are not configured.");
    }
    return new MicrosoftGraphTokenProvider({ ...options, credentials });
  }

  clearCache(): void {
    this.cached = null;
  }

  inspectTokenHealth(): Record<string, unknown> {
    return {
      configured: true,
      tenantId: this.credentials.tenantId,
      clientId: this.credentials.clientId,
      scope: this.credentials.scope,
      authorityUrl: this.credentials.authorityUrl,
      tokenUrl: this.tokenUrl(),
      cached: this.cached !== null,
      expiresInSeconds: this.cached ? Math.max(0, Math.floor((this.cached.expiresAt - this.now()) / 1000)) : null,
      isExpired: this.cached ? this.cached.expiresAt <= this.now() : null,
      refreshSkewMs: this.skewMs,
    };
  }

  async getAccessToken(options: { readonly forceRefresh?: boolean } = {}): Promise<string> {
    if (!options.forceRefresh && this.cached && !this.isExpired(this.cached)) {
      return this.cached.accessToken;
    }
    if (this.inFlight && !options.forceRefresh) return this.inFlight;
    this.inFlight = this.fetchAccessToken().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async fetchAccessToken(): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.credentials.clientId,
      client_secret: this.credentials.clientSecret,
      scope: this.credentials.scope,
    });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(this.tokenUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: ctrl.signal,
      });
      if (!response.ok) {
        throw new MicrosoftGraphTokenError(
          `Microsoft Graph token request failed with HTTP ${response.status}: ${await readGraphError(response)}`,
        );
      }
      const payload = (await response.json()) as Record<string, unknown>;
      const accessToken = typeof payload.access_token === "string" ? payload.access_token.trim() : "";
      const tokenType = typeof payload.token_type === "string" && payload.token_type.trim()
        ? payload.token_type.trim()
        : "Bearer";
      const expiresIn = Number(payload.expires_in);
      if (!accessToken) {
        throw new MicrosoftGraphTokenError(
          "Microsoft Graph token response did not include access_token.",
        );
      }
      if (!Number.isFinite(expiresIn)) {
        throw new MicrosoftGraphTokenError(
          "Microsoft Graph token response did not include a valid expires_in.",
        );
      }
      this.cached = {
        accessToken,
        tokenType,
        expiresAt: this.now() + Math.max(0, expiresIn * 1000),
      };
      return accessToken;
    } finally {
      clearTimeout(timer);
    }
  }

  private tokenUrl(): string {
    return `${this.credentials.authorityUrl.replace(/\/+$/, "")}/${this.credentials.tenantId.replace(/^\/+|\/+$/g, "")}/oauth2/v2.0/token`;
  }

  private isExpired(token: CachedGraphAccessToken): boolean {
    return token.expiresAt <= this.now() + this.skewMs;
  }
}

export class MicrosoftGraphClient {
  private readonly tokenProvider: MicrosoftGraphTokenProvider;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly userAgent: string;

  constructor(options: MicrosoftGraphClientOptions) {
    this.tokenProvider = options.tokenProvider;
    this.baseUrl = (options.baseUrl ?? DEFAULT_GRAPH_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.userAgent = options.userAgent ?? `WOTANN/graph-client`;
  }

  static fromEnv(
    env: NodeJS.ProcessEnv = process.env,
    options: Omit<MicrosoftGraphClientOptions, "tokenProvider"> = {},
  ): MicrosoftGraphClient {
    return new MicrosoftGraphClient({
      ...options,
      tokenProvider: MicrosoftGraphTokenProvider.fromEnv(env, {
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
      }),
    });
  }

  async getJson(path: string, params?: Record<string, string | number | boolean>): Promise<unknown> {
    return this.requestJson("GET", path, { params });
  }

  async postJson(path: string, body?: unknown): Promise<unknown> {
    return this.requestJson("POST", path, { body });
  }

  async patchJson(path: string, body?: unknown): Promise<unknown> {
    return this.requestJson("PATCH", path, { body });
  }

  async delete(path: string): Promise<unknown> {
    return this.requestJson("DELETE", path);
  }

  async collectPaginated(
    path: string,
    params?: Record<string, string | number | boolean>,
  ): Promise<readonly unknown[]> {
    let nextUrl: string | null = this.resolveUrl(path, params);
    const items: unknown[] = [];
    while (nextUrl) {
      const payload = await this.requestJson("GET", nextUrl);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Expected Microsoft Graph paginated response to be an object.");
      }
      const record = payload as Record<string, unknown>;
      if (Array.isArray(record.value)) items.push(...record.value);
      nextUrl = typeof record["@odata.nextLink"] === "string" ? record["@odata.nextLink"] : null;
    }
    return Object.freeze(items);
  }

  private async requestJson(
    method: string,
    pathOrUrl: string,
    options: {
      readonly params?: Record<string, string | number | boolean>;
      readonly body?: unknown;
    } = {},
  ): Promise<unknown> {
    const url = this.resolveUrl(pathOrUrl, options.params);
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const token = await this.tokenProvider.getAccessToken({
        forceRefresh: attempt > 0 && lastError instanceof MicrosoftGraphAPIError && lastError.status === 401,
      });
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        const response = await this.fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
            "User-Agent": this.userAgent,
          },
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: ctrl.signal,
        });
        if (response.ok) {
          if (response.status === 204) return {};
          const text = await response.text();
          return text ? (JSON.parse(text) as unknown) : {};
        }
        const error = new MicrosoftGraphAPIError(
          response.status,
          method,
          url,
          await readGraphError(response),
          { retryAfterMs: readRetryAfterMs(response) },
        );
        lastError = error;
        if ((response.status === 401 || response.status === 429 || response.status >= 500) && attempt < this.maxRetries) {
          if (response.status === 401) this.tokenProvider.clearCache();
          await this.sleep(error.retryAfterMs ?? Math.min(8_000, 500 * 2 ** attempt));
          continue;
        }
        throw error;
      } catch (error) {
        if (attempt >= this.maxRetries || error instanceof MicrosoftGraphAPIError) throw error;
        lastError = error;
        await this.sleep(Math.min(8_000, 500 * 2 ** attempt));
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Microsoft Graph request exhausted retries.");
  }

  private resolveUrl(
    pathOrUrl: string,
    params?: Record<string, string | number | boolean>,
  ): string {
    const url = new URL(
      pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")
        ? pathOrUrl
        : `${this.baseUrl}${pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`}`,
    );
    for (const [key, value] of Object.entries(params ?? {})) {
      url.searchParams.set(key, String(value));
    }
    return url.toString();
  }
}

export class TeamsGraphPipeline {
  private readonly graph: MicrosoftGraphClient;
  private readonly userId?: string;

  constructor(options: TeamsGraphPipelineOptions) {
    this.graph = options.graph;
    this.userId = options.userId;
  }

  async listJoinedTeams(): Promise<readonly unknown[]> {
    return this.graph.collectPaginated(`${this.userBasePath()}/joinedTeams`);
  }

  async listChannels(teamId: string): Promise<readonly unknown[]> {
    requireNonEmpty(teamId, "teamId");
    return this.graph.collectPaginated(`/teams/${encodeURIComponent(teamId)}/channels`);
  }

  async listChannelMessages(teamId: string, channelId: string): Promise<readonly unknown[]> {
    requireNonEmpty(teamId, "teamId");
    requireNonEmpty(channelId, "channelId");
    return this.graph.collectPaginated(
      `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages`,
    );
  }

  async sendChannelMessage(
    teamId: string,
    channelId: string,
    content: string,
  ): Promise<unknown> {
    requireNonEmpty(teamId, "teamId");
    requireNonEmpty(channelId, "channelId");
    requireNonEmpty(content, "content");
    return this.graph.postJson(
      `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages`,
      { body: { contentType: "html", content } },
    );
  }

  async listOnlineMeetings(startDateTime: string, endDateTime: string): Promise<readonly unknown[]> {
    requireNonEmpty(startDateTime, "startDateTime");
    requireNonEmpty(endDateTime, "endDateTime");
    return this.graph.collectPaginated(`${this.userBasePath()}/onlineMeetings`, {
      startDateTime,
      endDateTime,
    });
  }

  private userBasePath(): string {
    return this.userId ? `/users/${encodeURIComponent(this.userId)}` : "/me";
  }
}

async function readGraphError(response: Response): Promise<string> {
  const text = await response.text();
  if (!text.trim()) return "unknown error";
  try {
    const payload = JSON.parse(text) as unknown;
    if (payload && typeof payload === "object") {
      const error = (payload as Record<string, unknown>).error;
      if (error && typeof error === "object") {
        const record = error as Record<string, unknown>;
        const code = typeof record.code === "string" ? record.code : "";
        const message = typeof record.message === "string" ? record.message : "";
        return code && message ? `${code}: ${message}` : message || code || JSON.stringify(error);
      }
      if (typeof error === "string") return error;
    }
  } catch {
    return text.slice(0, 500);
  }
  return text.slice(0, 500);
}

function readRetryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("Retry-After");
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : undefined;
}

function requireNonEmpty(value: string, name: string): void {
  if (!value.trim()) throw new Error(`${name} is required`);
}
