import { readFileSync } from "node:fs";
import { Command } from "commander";

export interface OpenAiGeneratedEndpoint {
  readonly command: string;
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly hasBody?: boolean;
}

export interface OpenAiCommandOptions {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly json?: string;
  readonly input?: string;
  readonly param?: readonly string[];
  readonly pretty?: boolean;
}

export interface OpenAiCommandResult {
  readonly url: string;
  readonly method: string;
  readonly status: number;
  readonly body: unknown;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function ep(command: string, method: OpenAiGeneratedEndpoint["method"], path: string, hasBody = false) {
  return { command, method, path, ...(hasBody ? { hasBody } : {}) } satisfies OpenAiGeneratedEndpoint;
}

export const OPENAI_GENERATED_ENDPOINTS: readonly OpenAiGeneratedEndpoint[] = Object.freeze([
  ep("models.list", "GET", "/models"),
  ep("models.retrieve", "GET", "/models/{model}"),
  ep("models.delete", "DELETE", "/models/{model}"),
  ep("responses.create", "POST", "/responses", true),
  ep("responses.retrieve", "GET", "/responses/{response_id}"),
  ep("responses.delete", "DELETE", "/responses/{response_id}"),
  ep("responses.cancel", "POST", "/responses/{response_id}/cancel"),
  ep("responses.input_items.list", "GET", "/responses/{response_id}/input_items"),
  ep("chat.completions.create", "POST", "/chat/completions", true),
  ep("completions.create", "POST", "/completions", true),
  ep("embeddings.create", "POST", "/embeddings", true),
  ep("moderations.create", "POST", "/moderations", true),
  ep("images.generate", "POST", "/images/generations", true),
  ep("images.edit", "POST", "/images/edits", true),
  ep("images.variations", "POST", "/images/variations", true),
  ep("audio.speech.create", "POST", "/audio/speech", true),
  ep("audio.transcriptions.create", "POST", "/audio/transcriptions", true),
  ep("audio.translations.create", "POST", "/audio/translations", true),
  ep("realtime.sessions.create", "POST", "/realtime/sessions", true),
  ep("realtime.transcription_sessions.create", "POST", "/realtime/transcription_sessions", true),
  ep("files.list", "GET", "/files"),
  ep("files.create", "POST", "/files", true),
  ep("files.retrieve", "GET", "/files/{file_id}"),
  ep("files.delete", "DELETE", "/files/{file_id}"),
  ep("files.content", "GET", "/files/{file_id}/content"),
  ep("uploads.create", "POST", "/uploads", true),
  ep("uploads.parts.add", "POST", "/uploads/{upload_id}/parts", true),
  ep("uploads.complete", "POST", "/uploads/{upload_id}/complete", true),
  ep("uploads.cancel", "POST", "/uploads/{upload_id}/cancel"),
  ep("batches.create", "POST", "/batches", true),
  ep("batches.list", "GET", "/batches"),
  ep("batches.retrieve", "GET", "/batches/{batch_id}"),
  ep("batches.cancel", "POST", "/batches/{batch_id}/cancel"),
  ep("fine_tuning.jobs.create", "POST", "/fine_tuning/jobs", true),
  ep("fine_tuning.jobs.list", "GET", "/fine_tuning/jobs"),
  ep("fine_tuning.jobs.retrieve", "GET", "/fine_tuning/jobs/{fine_tuning_job_id}"),
  ep("fine_tuning.jobs.cancel", "POST", "/fine_tuning/jobs/{fine_tuning_job_id}/cancel"),
  ep("fine_tuning.jobs.events.list", "GET", "/fine_tuning/jobs/{fine_tuning_job_id}/events"),
  ep("fine_tuning.jobs.checkpoints.list", "GET", "/fine_tuning/jobs/{fine_tuning_job_id}/checkpoints"),
  ep("fine_tuning.checkpoints.permissions.create", "POST", "/fine_tuning/checkpoints/{fine_tuned_model_checkpoint}/permissions", true),
  ep("fine_tuning.checkpoints.permissions.list", "GET", "/fine_tuning/checkpoints/{fine_tuned_model_checkpoint}/permissions"),
  ep("fine_tuning.checkpoints.permissions.delete", "DELETE", "/fine_tuning/checkpoints/{fine_tuned_model_checkpoint}/permissions/{permission_id}"),
  ep("assistants.create", "POST", "/assistants", true),
  ep("assistants.list", "GET", "/assistants"),
  ep("assistants.retrieve", "GET", "/assistants/{assistant_id}"),
  ep("assistants.update", "POST", "/assistants/{assistant_id}", true),
  ep("assistants.delete", "DELETE", "/assistants/{assistant_id}"),
  ep("threads.create", "POST", "/threads", true),
  ep("threads.retrieve", "GET", "/threads/{thread_id}"),
  ep("threads.update", "POST", "/threads/{thread_id}", true),
  ep("threads.delete", "DELETE", "/threads/{thread_id}"),
  ep("threads.messages.create", "POST", "/threads/{thread_id}/messages", true),
  ep("threads.messages.list", "GET", "/threads/{thread_id}/messages"),
  ep("threads.messages.retrieve", "GET", "/threads/{thread_id}/messages/{message_id}"),
  ep("threads.messages.update", "POST", "/threads/{thread_id}/messages/{message_id}", true),
  ep("threads.messages.delete", "DELETE", "/threads/{thread_id}/messages/{message_id}"),
  ep("threads.runs.create", "POST", "/threads/{thread_id}/runs", true),
  ep("threads.runs.list", "GET", "/threads/{thread_id}/runs"),
  ep("threads.runs.retrieve", "GET", "/threads/{thread_id}/runs/{run_id}"),
  ep("threads.runs.update", "POST", "/threads/{thread_id}/runs/{run_id}", true),
  ep("threads.runs.cancel", "POST", "/threads/{thread_id}/runs/{run_id}/cancel"),
  ep("threads.runs.submit_tool_outputs", "POST", "/threads/{thread_id}/runs/{run_id}/submit_tool_outputs", true),
  ep("threads.runs.steps.list", "GET", "/threads/{thread_id}/runs/{run_id}/steps"),
  ep("threads.runs.steps.retrieve", "GET", "/threads/{thread_id}/runs/{run_id}/steps/{step_id}"),
  ep("vector_stores.create", "POST", "/vector_stores", true),
  ep("vector_stores.list", "GET", "/vector_stores"),
  ep("vector_stores.retrieve", "GET", "/vector_stores/{vector_store_id}"),
  ep("vector_stores.update", "POST", "/vector_stores/{vector_store_id}", true),
  ep("vector_stores.delete", "DELETE", "/vector_stores/{vector_store_id}"),
  ep("vector_stores.search", "POST", "/vector_stores/{vector_store_id}/search", true),
  ep("vector_stores.files.create", "POST", "/vector_stores/{vector_store_id}/files", true),
  ep("vector_stores.files.list", "GET", "/vector_stores/{vector_store_id}/files"),
  ep("vector_stores.files.retrieve", "GET", "/vector_stores/{vector_store_id}/files/{file_id}"),
  ep("vector_stores.files.delete", "DELETE", "/vector_stores/{vector_store_id}/files/{file_id}"),
  ep("vector_stores.files.content", "GET", "/vector_stores/{vector_store_id}/files/{file_id}/content"),
  ep("vector_stores.file_batches.create", "POST", "/vector_stores/{vector_store_id}/file_batches", true),
  ep("vector_stores.file_batches.retrieve", "GET", "/vector_stores/{vector_store_id}/file_batches/{batch_id}"),
  ep("vector_stores.file_batches.cancel", "POST", "/vector_stores/{vector_store_id}/file_batches/{batch_id}/cancel"),
  ep("vector_stores.file_batches.files.list", "GET", "/vector_stores/{vector_store_id}/file_batches/{batch_id}/files"),
  ep("containers.create", "POST", "/containers", true),
  ep("containers.list", "GET", "/containers"),
  ep("containers.retrieve", "GET", "/containers/{container_id}"),
  ep("containers.delete", "DELETE", "/containers/{container_id}"),
  ep("containers.files.create", "POST", "/containers/{container_id}/files", true),
  ep("containers.files.list", "GET", "/containers/{container_id}/files"),
  ep("containers.files.retrieve", "GET", "/containers/{container_id}/files/{file_id}"),
  ep("containers.files.delete", "DELETE", "/containers/{container_id}/files/{file_id}"),
  ep("containers.files.content", "GET", "/containers/{container_id}/files/{file_id}/content"),
  ep("evals.create", "POST", "/evals", true),
  ep("evals.list", "GET", "/evals"),
  ep("evals.retrieve", "GET", "/evals/{eval_id}"),
  ep("evals.update", "POST", "/evals/{eval_id}", true),
  ep("evals.delete", "DELETE", "/evals/{eval_id}"),
  ep("evals.runs.create", "POST", "/evals/{eval_id}/runs", true),
  ep("evals.runs.list", "GET", "/evals/{eval_id}/runs"),
  ep("evals.runs.retrieve", "GET", "/evals/{eval_id}/runs/{run_id}"),
  ep("evals.runs.delete", "DELETE", "/evals/{eval_id}/runs/{run_id}"),
  ep("evals.runs.cancel", "POST", "/evals/{eval_id}/runs/{run_id}/cancel"),
  ep("evals.runs.output_items.list", "GET", "/evals/{eval_id}/runs/{run_id}/output_items"),
  ep("organization.projects.create", "POST", "/organization/projects", true),
  ep("organization.projects.list", "GET", "/organization/projects"),
  ep("organization.projects.retrieve", "GET", "/organization/projects/{project_id}"),
  ep("organization.projects.update", "POST", "/organization/projects/{project_id}", true),
  ep("organization.projects.archive", "POST", "/organization/projects/{project_id}/archive"),
  ep("organization.projects.users.list", "GET", "/organization/projects/{project_id}/users"),
  ep("organization.projects.users.create", "POST", "/organization/projects/{project_id}/users", true),
  ep("organization.projects.users.retrieve", "GET", "/organization/projects/{project_id}/users/{user_id}"),
  ep("organization.projects.users.delete", "DELETE", "/organization/projects/{project_id}/users/{user_id}"),
  ep("organization.projects.service_accounts.list", "GET", "/organization/projects/{project_id}/service_accounts"),
  ep("organization.projects.service_accounts.create", "POST", "/organization/projects/{project_id}/service_accounts", true),
  ep("organization.projects.service_accounts.retrieve", "GET", "/organization/projects/{project_id}/service_accounts/{service_account_id}"),
  ep("organization.projects.service_accounts.delete", "DELETE", "/organization/projects/{project_id}/service_accounts/{service_account_id}"),
  ep("organization.projects.api_keys.list", "GET", "/organization/projects/{project_id}/api_keys"),
  ep("organization.projects.api_keys.retrieve", "GET", "/organization/projects/{project_id}/api_keys/{key_id}"),
  ep("organization.projects.api_keys.delete", "DELETE", "/organization/projects/{project_id}/api_keys/{key_id}"),
  ep("organization.users.list", "GET", "/organization/users"),
  ep("organization.users.retrieve", "GET", "/organization/users/{user_id}"),
  ep("organization.users.modify", "POST", "/organization/users/{user_id}", true),
  ep("organization.users.delete", "DELETE", "/organization/users/{user_id}"),
  ep("organization.costs.list", "GET", "/organization/costs"),
  ep("organization.usage.completions", "GET", "/organization/usage/completions"),
  ep("organization.usage.embeddings", "GET", "/organization/usage/embeddings"),
  ep("organization.usage.moderations", "GET", "/organization/usage/moderations"),
  ep("organization.usage.images", "GET", "/organization/usage/images"),
  ep("organization.usage.audio_speeches", "GET", "/organization/usage/audio_speeches"),
  ep("organization.usage.audio_transcriptions", "GET", "/organization/usage/audio_transcriptions"),
  ep("certificates.list", "GET", "/organization/certificates"),
  ep("certificates.retrieve", "GET", "/organization/certificates/{certificate_id}"),
  ep("certificates.upload", "POST", "/organization/certificates", true),
  ep("certificates.activate", "POST", "/organization/certificates/{certificate_id}/activate"),
  ep("certificates.deactivate", "POST", "/organization/certificates/{certificate_id}/deactivate"),
  ep("certificates.delete", "DELETE", "/organization/certificates/{certificate_id}"),
]);

export function registerOpenAiGeneratedCommands(parent: Command): void {
  const group = parent
    .command("openai")
    .description("Generated OpenAI-compatible REST command surface");

  for (const endpoint of OPENAI_GENERATED_ENDPOINTS) {
    group
      .command(endpoint.command)
      .description(`${endpoint.method} ${endpoint.path}`)
      .option("--api-key <key>", "OpenAI API key. Defaults to OPENAI_API_KEY")
      .option("--base-url <url>", "API base URL. Defaults to https://api.openai.com/v1")
      .option("--json <json>", "JSON request body for POST endpoints")
      .option("--input <file>", "Read JSON request body from a file")
      .option("--param <key=value>", "Path/query parameter. Repeatable.", collect, [])
      .option("--pretty", "Pretty-print JSON response", false)
      .action(async (opts: OpenAiCommandOptions) => {
        try {
          const result = await executeOpenAiCommand(endpoint, opts);
          const output =
            typeof result.body === "string"
              ? result.body
              : opts.pretty
                ? JSON.stringify(result.body, null, 2)
                : JSON.stringify(result.body);
          process.stdout.write(`${output}\n`);
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 1;
        }
      });
  }
}

export async function executeOpenAiCommand(
  endpoint: OpenAiGeneratedEndpoint,
  options: OpenAiCommandOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OpenAiCommandResult> {
  const apiKey = options.apiKey ?? process.env["OPENAI_API_KEY"];
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is required (or pass --api-key)");
  }
  const params = parseParams(options.param ?? []);
  const baseUrl = (options.baseUrl ?? process.env["OPENAI_BASE_URL"] ?? "https://api.openai.com/v1").replace(
    /\/+$/,
    "",
  );
  const path = endpoint.path.replace(/\{([^}]+)\}/g, (_, key: string) => {
    const value = params[key];
    if (value === undefined || value.length === 0) {
      throw new Error(`Missing --param ${key}=... for ${endpoint.command}`);
    }
    delete params[key];
    return encodeURIComponent(value);
  });
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (endpoint.method === "GET" || endpoint.method === "DELETE") {
      url.searchParams.set(key, value);
    }
  }

  const init: RequestInit = {
    method: endpoint.method,
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
  };
  if (endpoint.hasBody) {
    init.body = JSON.stringify(readBody(options));
  }

  const response = await fetchImpl(url.toString(), init);
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    throw new Error(`OpenAI ${endpoint.command} failed (${response.status}): ${formatBody(body)}`);
  }
  return { url: url.toString(), method: endpoint.method, status: response.status, body };
}

function collect(value: string, previous: readonly string[]): readonly string[] {
  return [...previous, value];
}

function parseParams(raw: readonly string[]): Record<string, string> {
  const params: Record<string, string> = {};
  for (const pair of raw) {
    const index = pair.indexOf("=");
    if (index <= 0) throw new Error(`Invalid --param ${pair}; expected key=value`);
    params[pair.slice(0, index)] = pair.slice(index + 1);
  }
  return params;
}

function readBody(options: OpenAiCommandOptions): unknown {
  if (options.input) return JSON.parse(readFileSync(options.input, "utf8"));
  if (options.json) return JSON.parse(options.json);
  return {};
}

function formatBody(body: unknown): string {
  return typeof body === "string" ? body : JSON.stringify(body);
}
