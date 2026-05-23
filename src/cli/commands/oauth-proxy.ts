import chalk from "chalk";

import { WotannAPIServer } from "../../api/server.js";
import {
  DEFAULT_OAUTH_PROXY_HOST,
  DEFAULT_OAUTH_PROXY_PORT,
  createOAuthProxyAdapter,
  createOAuthProxyHandlers,
  listOAuthProxyProviders,
  persistOAuthProxyProviderOptIn,
  type OAuthProxyAdapter,
} from "../../api/oauth-provider-proxy.js";

export interface ProxyStartOptions {
  readonly provider?: string;
  readonly host?: string;
  readonly port?: string;
  readonly authToken?: string;
  readonly insecureNoAuth?: boolean;
}

export async function runProxyEnable(provider = "codex"): Promise<readonly string[]> {
  if (provider !== "codex") {
    throw new Error(`OAuth proxy opt-in is only available for codex; ${provider} is unsupported.`);
  }
  const result = await persistOAuthProxyProviderOptIn(provider, true);
  return [
    `Enabled ${provider} subscription proxy opt-in.`,
    `State file: ${result.path}`,
    "Next: ensure `codex login` and `wotann login codex` have imported credentials, then run `wotann proxy start --auth-token <token>`.",
  ];
}

export async function runProxyDisable(provider = "codex"): Promise<readonly string[]> {
  const result = await persistOAuthProxyProviderOptIn(provider, false);
  return [`Disabled ${provider} subscription proxy opt-in.`, `State file: ${result.path}`];
}

export async function runProxyStatus(): Promise<readonly string[]> {
  const lines = ["WOTANN subscription proxy providers", ""];
  for (const provider of listOAuthProxyProviders()) {
    if (!provider.supported) {
      lines.push(
        `[${provider.name}] ${provider.displayName} — unsupported${provider.note ? ` (${provider.note})` : ""}`,
      );
      continue;
    }
    const adapter = createOAuthProxyAdapter(provider.name);
    const authenticated = await adapter.isAuthenticated();
    lines.push(
      `[${provider.name}] ${provider.displayName} — ${provider.optedIn ? (authenticated ? "ready" : "opted in, auth required") : "disabled"}`,
    );
  }
  return lines;
}

export function runProxyProviders(): readonly string[] {
  return listOAuthProxyProviders().map((provider) =>
    [
      provider.name,
      provider.displayName,
      provider.supported ? (provider.optedIn ? "enabled" : "available") : "unsupported",
      provider.note,
    ]
      .filter(Boolean)
      .join("\t"),
  );
}

export async function startProxyServer(options: ProxyStartOptions = {}): Promise<{
  readonly server: WotannAPIServer;
  readonly adapter: OAuthProxyAdapter;
  readonly baseUrl: string;
}> {
  const provider = options.provider ?? "codex";
  const host = options.host ?? DEFAULT_OAUTH_PROXY_HOST;
  const port = parseInt(options.port ?? String(DEFAULT_OAUTH_PROXY_PORT), 10);
  const adapter = createOAuthProxyAdapter(provider);
  const handlers = createOAuthProxyHandlers(adapter);
  const authToken = options.authToken;

  if (!authToken && options.insecureNoAuth !== true) {
    throw new Error(
      "Refusing to start an unauthenticated subscription proxy. Pass --auth-token <token>, or explicitly pass --insecure-no-auth for loopback-only local testing.",
    );
  }
  if (host !== "127.0.0.1" && host !== "localhost" && !authToken) {
    throw new Error("Refusing to bind a subscription proxy outside loopback without --auth-token.");
  }

  const health = await handlers.health();
  if (health.status === "opt_in_required") {
    throw new Error(`${adapter.displayName} proxy is disabled. Run: wotann proxy enable ${adapter.name}`);
  }
  if (health.status === "auth_required") {
    throw new Error(`${adapter.displayName} is not authenticated. ${adapter.authHint}`);
  }

  const server = new WotannAPIServer({
    port,
    host,
    corsOrigins: [],
    rateLimit: { requestsPerMinute: 60, burstSize: 10 },
    enableMCP: false,
    enableStreaming: true,
    authToken,
    rejectBrowserOrigins: true,
  });
  server.onRequest(handlers.request);
  server.onStream(handlers.stream);
  server.onModels(handlers.models);
  server.onHealth(handlers.health);
  await server.start();
  return { server, adapter, baseUrl: `http://${host}:${port}/v1` };
}

export async function printAndStartProxy(options: ProxyStartOptions = {}): Promise<void> {
  const { server, adapter, baseUrl } = await startProxyServer(options);
  console.error(chalk.bold("\nWOTANN Subscription Proxy\n"));
  console.error(chalk.dim(`  Provider:   ${adapter.displayName}`));
  console.error(chalk.dim(`  Base URL:   ${baseUrl}`));
  console.error(chalk.dim(`  Models:     ${baseUrl}/models`));
  console.error(chalk.dim(`  Auth:       ${options.authToken ? "required" : "explicitly disabled"}`));
  console.error(chalk.dim("\n  Press Ctrl+C to stop.\n"));

  const stop = async (): Promise<void> => {
    await server.stop();
    process.exit(0);
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
}
