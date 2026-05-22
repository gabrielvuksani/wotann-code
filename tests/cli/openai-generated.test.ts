import { Command } from "commander";
import { describe, expect, it } from "vitest";
import {
  executeOpenAiCommand,
  OPENAI_GENERATED_ENDPOINTS,
  registerOpenAiGeneratedCommands,
} from "../../src/cli/openai-generated.js";

describe("generated OpenAI CLI surface", () => {
  it("registers a full 90+ command OpenAI-compatible surface", () => {
    const program = new Command();
    registerOpenAiGeneratedCommands(program);
    const openai = program.commands.find((command) => command.name() === "openai");

    expect(OPENAI_GENERATED_ENDPOINTS.length).toBeGreaterThanOrEqual(90);
    expect(openai?.commands.length).toBe(OPENAI_GENERATED_ENDPOINTS.length);
    expect(openai?.commands.some((command) => command.name() === "responses.create")).toBe(true);
    expect(openai?.commands.some((command) => command.name() === "vector_stores.search")).toBe(true);
  });

  it("executes real REST requests with path and query params", async () => {
    const calls: { input: string; init: RequestInit }[] = [];
    const response = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const result = await executeOpenAiCommand(
      {
        command: "threads.messages.retrieve",
        method: "GET",
        path: "/threads/{thread_id}/messages/{message_id}",
      },
      {
        apiKey: "test-key",
        baseUrl: "https://api.example.test/v1",
        param: ["thread_id=thread 1", "message_id=msg/2", "limit=20"],
      },
      async (input, init) => {
        calls.push({ input, init });
        return response;
      },
    );

    expect(result.body).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe(
      "https://api.example.test/v1/threads/thread%201/messages/msg%2F2?limit=20",
    );
    expect(calls[0]?.init.headers).toMatchObject({
      authorization: "Bearer test-key",
      "content-type": "application/json",
    });
  });

  it("sends JSON bodies for generated POST commands", async () => {
    let body: string | undefined;
    await executeOpenAiCommand(
      {
        command: "responses.create",
        method: "POST",
        path: "/responses",
        hasBody: true,
      },
      {
        apiKey: "test-key",
        json: JSON.stringify({ model: "gpt-test", input: "hello" }),
      },
      async (_input, init) => {
        body = String(init.body);
        return new Response(JSON.stringify({ id: "resp_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );

    expect(JSON.parse(body ?? "")).toEqual({ model: "gpt-test", input: "hello" });
  });
});
