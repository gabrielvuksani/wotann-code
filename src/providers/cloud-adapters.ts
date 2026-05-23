import { createHash, createHmac, createSign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { ProviderAdapter, ProviderCapabilities, StreamChunk, UnifiedQueryOptions } from "./types.js";
import { createOpenAICompatAdapter } from "./openai-compat-adapter.js";
import { PROVIDER_DEFAULTS } from "./model-defaults.js";
import { decodeEventStreamFrames } from "./bedrock-eventstream.js";

const AZURE_API_VERSION = "2024-10-21";
const VERTEX_LOCATION = "us-central1";
const BEDROCK_REGION = "us-east-1";

const TEXT_CLOUD_CAPABILITIES: ProviderCapabilities = {
  supportsComputerUse: false,
  supportsToolCalling: true,
  supportsVision: false,
  supportsStreaming: true,
  supportsThinking: false,
  maxContextWindow: 128_000,
};

interface GoogleServiceAccount {
  readonly client_email: string;
  readonly private_key: string;
  readonly token_uri?: string;
}

interface GoogleTokenResponse {
  readonly access_token?: string;
  readonly expires_in?: number;
  readonly error?: string;
  readonly error_description?: string;
}

interface BedrockUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
}

interface BedrockPayload {
  readonly contentBlockDelta?: {
    readonly delta?: {
      readonly text?: string;
    };
  };
  readonly messageStop?: {
    readonly stopReason?: string;
  };
  readonly metadata?: {
    readonly usage?: BedrockUsage;
  };
}

export function createAzureOpenAIAdapter(apiKey: string, models: readonly string[]): ProviderAdapter {
  const endpoint = trimTrailingSlash(
    process.env["AZURE_OPENAI_ENDPOINT"] ?? process.env["AZURE_OPENAI_BASE_URL"] ?? "",
  );
  const defaults = PROVIDER_DEFAULTS["azure"]!;
  const deployment = firstModel(models, defaults.defaultModel);
  if (!endpoint) {
    return createConfigurationErrorAdapter(
      "azure",
      "Azure OpenAI is configured with AZURE_OPENAI_API_KEY but no endpoint. Set AZURE_OPENAI_ENDPOINT to your resource URL, for example https://my-resource.openai.azure.com.",
      models,
    );
  }

  const apiVersion = process.env["AZURE_OPENAI_API_VERSION"] ?? AZURE_API_VERSION;
  return createOpenAICompatAdapter({
    provider: "azure",
    baseUrl: `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}?api-version=${encodeURIComponent(apiVersion)}`,
    apiKey,
    defaultModel: deployment,
    models: models.length > 0 ? models : [deployment],
    capabilities: {
      ...TEXT_CLOUD_CAPABILITIES,
      supportsVision: true,
      supportsThinking: true,
      maxContextWindow: 1_000_000,
    },
    authHeader: { name: "api-key" },
  });
}

export function createVertexOpenAIAdapter(tokenOrCredentialPath: string, models: readonly string[]): ProviderAdapter {
  const project =
    process.env["GOOGLE_CLOUD_PROJECT"] ??
    process.env["GCLOUD_PROJECT"] ??
    process.env["VERTEX_PROJECT"] ??
    "";
  const location =
    process.env["GOOGLE_CLOUD_LOCATION"] ??
    process.env["VERTEX_LOCATION"] ??
    process.env["GOOGLE_VERTEX_LOCATION"] ??
    VERTEX_LOCATION;
  const defaults = PROVIDER_DEFAULTS["vertex"]!;
  const model = firstModel(models, defaults.defaultModel);

  if (!project) {
    return createConfigurationErrorAdapter(
      "vertex",
      "Vertex AI is configured but no project was supplied. Set GOOGLE_CLOUD_PROJECT or VERTEX_PROJECT so WOTANN can address the Vertex OpenAI-compatible endpoint.",
      models,
    );
  }

  const tokenProvider = createGoogleAccessTokenProvider(tokenOrCredentialPath);
  return createOpenAICompatAdapter({
    provider: "vertex",
    baseUrl: `https://${location}-aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/endpoints/openapi`,
    apiKey: "",
    defaultModel: model,
    models: models.length > 0 ? models : [model],
    capabilities: {
      ...TEXT_CLOUD_CAPABILITIES,
      supportsVision: true,
      supportsThinking: true,
      maxContextWindow: 1_000_000,
    },
    resolveAuthToken: tokenProvider,
  });
}

export function createBedrockAdapter(accessKeyId: string, models: readonly string[]): ProviderAdapter {
  const region = process.env["AWS_REGION"] ?? process.env["AWS_DEFAULT_REGION"] ?? BEDROCK_REGION;
  const secretAccessKey = process.env["AWS_SECRET_ACCESS_KEY"] ?? "";
  const sessionToken = process.env["AWS_SESSION_TOKEN"];
  const defaults = PROVIDER_DEFAULTS["bedrock"]!;
  const defaultModel = firstModel(models, defaults.defaultModel);

  if (!secretAccessKey) {
    return createConfigurationErrorAdapter(
      "bedrock",
      "AWS Bedrock is configured with AWS_ACCESS_KEY_ID but no AWS_SECRET_ACCESS_KEY. Set AWS_SECRET_ACCESS_KEY and AWS_REGION before selecting bedrock.",
      models,
    );
  }

  return {
    id: "bedrock",
    name: "bedrock",
    transport: "chat_completions",
    capabilities: {
      ...TEXT_CLOUD_CAPABILITIES,
      supportsVision: true,
      supportsThinking: true,
      maxContextWindow: 200_000,
    },
    async *query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
      const model = options.model ?? defaultModel;
      const body = JSON.stringify(buildBedrockConverseBody(options, model));
      const url = new URL(
        `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(model)}/converse-stream`,
      );
      const headers = signAwsJsonRequest({
        method: "POST",
        url,
        body,
        region,
        accessKeyId,
        secretAccessKey,
        sessionToken,
      });

      try {
        const response = await fetch(url, { method: "POST", headers, body });
        if (!response.ok) {
          const errorText = await response.text();
          yield {
            type: "error",
            content: `bedrock API error (${response.status}): ${errorText}`,
            model,
            provider: "bedrock",
            stopReason: "error",
          };
          return;
        }

        const reader = response.body?.getReader();
        if (!reader) {
          yield {
            type: "error",
            content: "bedrock error: no response body",
            model,
            provider: "bedrock",
            stopReason: "error",
          };
          return;
        }

        let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
        let inputTokens = 0;
        let outputTokens = 0;
        let stopReason: "stop" | "tool_calls" | "max_tokens" | "content_filter" = "stop";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer = Buffer.concat([buffer, Buffer.from(value)]);
          const decoded = decodeEventStreamFrames(buffer);
          buffer = decoded.remaining;
          for (const message of decoded.messages) {
            const payload = parseBedrockPayload(message.payload);
            const text = payload?.contentBlockDelta?.delta?.text;
            if (text) {
              yield { type: "text", content: text, model, provider: "bedrock" };
            }
            const usage = payload?.metadata?.usage;
            if (usage) {
              inputTokens = usage.inputTokens ?? inputTokens;
              outputTokens = usage.outputTokens ?? outputTokens;
            }
            stopReason = mapBedrockStopReason(payload?.messageStop?.stopReason) ?? stopReason;
          }
        }

        yield {
          type: "done",
          content: "",
          model,
          provider: "bedrock",
          tokensUsed: inputTokens + outputTokens,
          usage: { inputTokens, outputTokens },
          stopReason,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "unknown error";
        yield {
          type: "error",
          content: `bedrock error: ${message}`,
          model,
          provider: "bedrock",
          stopReason: "error",
        };
      }
    },
    async listModels() {
      return models.length > 0 ? models : [defaultModel];
    },
    async isAvailable() {
      return Boolean(accessKeyId && secretAccessKey && region);
    },
  };
}

function createConfigurationErrorAdapter(
  provider: "azure" | "vertex" | "bedrock",
  message: string,
  models: readonly string[],
): ProviderAdapter {
  const defaults = PROVIDER_DEFAULTS[provider]!;
  return {
    id: provider,
    name: provider,
    transport: "chat_completions",
    capabilities: TEXT_CLOUD_CAPABILITIES,
    async *query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
      yield {
        type: "error",
        content: message,
        model: options.model ?? defaults.defaultModel,
        provider,
        stopReason: "error",
      };
    },
    async listModels() {
      return models.length > 0 ? models : [defaults.defaultModel];
    },
    async isAvailable() {
      return false;
    },
  };
}

function firstModel(models: readonly string[], fallback: string): string {
  return models.find((model) => model.trim().length > 0) ?? fallback;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function createGoogleAccessTokenProvider(tokenOrCredentialPath: string): () => Promise<string> {
  let cached: { readonly token: string; readonly expiresAtMs: number } | null = null;
  return async () => {
    if (cached && cached.expiresAtMs - Date.now() > 60_000) return cached.token;
    if (tokenOrCredentialPath.startsWith("ya29.")) return tokenOrCredentialPath;
    const account = loadGoogleServiceAccount(tokenOrCredentialPath);
    if (!account) {
      throw new Error(
        "Vertex AI requires a Google access token or a service-account JSON file via GOOGLE_APPLICATION_CREDENTIALS.",
      );
    }
    const tokenUri = account.token_uri ?? "https://oauth2.googleapis.com/token";
    const now = Math.floor(Date.now() / 1000);
    const assertion = signGoogleJwt(account, tokenUri, now);
    const response = await fetch(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    const data = (await response.json()) as GoogleTokenResponse;
    if (!response.ok || !data.access_token) {
      const reason = data.error_description ?? data.error ?? response.statusText;
      throw new Error(`Vertex AI token exchange failed: ${reason}`);
    }
    cached = {
      token: data.access_token,
      expiresAtMs: Date.now() + Math.max(1, data.expires_in ?? 3600) * 1000,
    };
    return cached.token;
  };
}

function loadGoogleServiceAccount(tokenOrCredentialPath: string): GoogleServiceAccount | null {
  const source = tokenOrCredentialPath.trim();
  const raw = source.startsWith("{")
    ? source
    : existsSync(source)
      ? readFileSync(source, "utf8")
      : null;
  if (!raw) return null;
  const parsed = JSON.parse(raw) as Partial<GoogleServiceAccount>;
  if (!parsed.client_email || !parsed.private_key) return null;
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    ...(parsed.token_uri ? { token_uri: parsed.token_uri } : {}),
  };
}

function signGoogleJwt(account: GoogleServiceAccount, tokenUri: string, now: number): string {
  const header = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const claims = base64UrlJson({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  });
  const payload = `${header}.${claims}`;
  const signer = createSign("RSA-SHA256");
  signer.update(payload);
  signer.end();
  return `${payload}.${base64Url(signer.sign(account.private_key))}`;
}

function buildBedrockConverseBody(options: UnifiedQueryOptions, model: string): Record<string, unknown> {
  const messages = [
    ...(options.messages ?? [])
      .filter((message) => message.role === "user" || message.role === "assistant")
      .map((message) => ({
        role: message.role,
        content: [{ text: message.content }],
      })),
    {
      role: "user",
      content: [{ text: options.prompt }],
    },
  ];
  return {
    modelId: model,
    messages,
    ...(options.systemPrompt ? { system: [{ text: options.systemPrompt }] } : {}),
    inferenceConfig: {
      maxTokens: options.maxTokens ?? 4096,
      temperature: options.temperature ?? 0.7,
    },
  };
}

function parseBedrockPayload(payload: Buffer): BedrockPayload | null {
  if (payload.length === 0) return null;
  return JSON.parse(payload.toString("utf8")) as BedrockPayload;
}

function mapBedrockStopReason(
  reason: string | undefined,
): "stop" | "tool_calls" | "max_tokens" | "content_filter" | null {
  switch (reason) {
    case "tool_use":
      return "tool_calls";
    case "max_tokens":
      return "max_tokens";
    case "guardrail_intervened":
    case "content_filtered":
      return "content_filter";
    case "end_turn":
    case "stop_sequence":
      return "stop";
    default:
      return null;
  }
}

function signAwsJsonRequest(args: {
  readonly method: "POST";
  readonly url: URL;
  readonly body: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
}): Record<string, string> {
  const now = new Date();
  const amzDate = toAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(args.body);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host: args.url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (args.sessionToken) headers["x-amz-security-token"] = args.sessionToken;
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((key) => `${key}:${headers[key]}\n`)
    .join("");
  const canonicalRequest = [
    args.method,
    args.url.pathname,
    args.url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const credentialScope = `${dateStamp}/${args.region}/bedrock/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signingKey = awsSigningKey(args.secretAccessKey, dateStamp, args.region, "bedrock");
  const signature = hmacHex(signingKey, stringToSign);
  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${args.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function awsSigningKey(secret: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmacBuffer(Buffer.from(`AWS4${secret}`, "utf8"), dateStamp);
  const kRegion = hmacBuffer(kDate, region);
  const kService = hmacBuffer(kRegion, service);
  return hmacBuffer(kService, "aws4_request");
}

function hmacBuffer(key: Buffer, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

function hmacHex(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value).digest("hex");
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function toAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

function base64UrlJson(value: unknown): string {
  return base64Url(Buffer.from(JSON.stringify(value), "utf8"));
}

function base64Url(value: Buffer): string {
  return value
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
