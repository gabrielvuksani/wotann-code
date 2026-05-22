import { describe, expect, it } from "vitest";
import {
  buildXSearchToolDefinition,
  isXSearchConfigured,
  parseXSearchToolInput,
  xSearch,
} from "../../src/tools/x-search.js";

function response(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

describe("x_search tool", () => {
  it("advertises a real runtime tool schema", () => {
    const schema = buildXSearchToolDefinition();
    expect(schema.name).toBe("x_search");
    expect(schema.description).toContain("xAI");
    expect(schema.inputSchema.required).toEqual(["query"]);
  });

  it("detects XAI_API_KEY configuration without exposing the key", () => {
    expect(isXSearchConfigured({ XAI_API_KEY: "  " })).toBe(false);
    expect(isXSearchConfigured({ XAI_API_KEY: "xai-test" })).toBe(true);
  });

  it("maps runtime tool input to the typed x_search request", () => {
    expect(
      parseXSearchToolInput({
        query: "what is happening",
        allowed_x_handles: ["@wotann"],
        excluded_x_handles: [123, "spam"],
        from_date: "2026-01-01",
        enable_image_understanding: true,
      }),
    ).toEqual({
      query: "what is happening",
      allowedXHandles: ["@wotann"],
      excludedXHandles: ["spam"],
      fromDate: "2026-01-01",
      toDate: undefined,
      enableImageUnderstanding: true,
      enableVideoUnderstanding: false,
    });
  });

  it("posts to the xAI Responses API with the native x_search tool", async () => {
    const calls: Array<{ readonly url: string; readonly body: unknown; readonly auth: string | undefined }> =
      [];
    const fetchImpl: typeof fetch = async (url, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? "{}")) as unknown,
        auth: headers?.Authorization,
      });
      return response({
        output_text: "Two notable posts were found.",
        citations: ["https://x.com/wotann/status/1"],
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "Two notable posts were found.",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://x.com/wotann/status/1",
                    title: "WOTANN post",
                    start_index: 0,
                    end_index: 3,
                  },
                ],
              },
            ],
          },
        ],
      });
    };

    const result = await xSearch(
      {
        query: "WOTANN launch",
        allowedXHandles: ["@wotann"],
        fromDate: "2026-05-01",
      },
      {
        apiKey: "xai-test-key",
        baseUrl: "https://api.x.ai/v1/",
        model: "grok-test",
        retries: 0,
        fetchImpl,
      },
    );

    expect(result.success).toBe(true);
    expect(result.answer).toBe("Two notable posts were found.");
    expect(result.inlineCitations?.[0]).toEqual({
      url: "https://x.com/wotann/status/1",
      title: "WOTANN post",
      startIndex: 0,
      endIndex: 3,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.x.ai/v1/responses");
    expect(calls[0]?.auth).toBe("Bearer xai-test-key");
    expect(calls[0]?.body).toMatchObject({
      model: "grok-test",
      input: [{ role: "user", content: "WOTANN launch" }],
      tools: [{ type: "x_search", allowed_x_handles: ["wotann"], from_date: "2026-05-01" }],
      store: false,
    });
  });

  it("returns honest validation errors instead of calling the network", async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => {
      called = true;
      return response({});
    };

    const result = await xSearch(
      {
        query: "query",
        allowedXHandles: ["a"],
        excludedXHandles: ["b"],
      },
      { apiKey: "xai-test-key", fetchImpl },
    );

    expect(result).toMatchObject({
      success: false,
      errorType: "ValidationError",
    });
    expect(called).toBe(false);
  });

  it("returns an explicit missing-credentials error", async () => {
    const result = await xSearch({ query: "hello" }, { apiKey: "" });
    expect(result).toMatchObject({
      success: false,
      errorType: "MissingCredentials",
    });
  });
});
