import { describe, expect, it, vi } from "vitest";
import { runRecipe } from "../../src/recipes/recipe-runtime.js";
import type {
  Recipe,
  RecipeStepExecutor,
} from "../../src/recipes/recipe-types.js";

function makeExecutor(): RecipeStepExecutor {
  return {
    read: vi.fn(async () => ({ ok: true, content: "" })),
    write: vi.fn(async () => ({ ok: true })),
    bash: vi.fn(async () => ({ ok: true, exitCode: 0, stdout: "", stderr: "" })),
    prompt: vi.fn(async () => ({ ok: true, response: '{"name":"ada","age":30}' })),
  };
}

describe("runRecipe — finalOutput contract", () => {
  it("returns ok with finalOutput when validation passes", async () => {
    const recipe: Recipe = {
      version: 1,
      id: "user-summary",
      title: "User summary",
      instructions: "ignored",
      parameters: [],
      steps: [
        {
          type: "prompt",
          text: "summarize the user",
          into: "user",
        },
      ],
      finalOutput: {
        source: "user",
        schema: {
          type: "string",
          minLength: 1,
        },
      },
    };

    const result = await runRecipe(
      recipe,
      {},
      { executor: makeExecutor() },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.finalOutput).toBe('{"name":"ada","age":30}');
    }
  });

  it("returns ok:false with finalOutputErrors when validation fails", async () => {
    const recipe: Recipe = {
      version: 1,
      id: "score-out",
      title: "Score",
      instructions: "ignored",
      parameters: [],
      steps: [
        {
          type: "prompt",
          text: "give a score",
          into: "score",
        },
      ],
      finalOutput: {
        source: "score",
        schema: {
          type: "number",
          minimum: 0,
          maximum: 1,
        },
      },
    };

    const result = await runRecipe(
      recipe,
      {},
      { executor: makeExecutor() },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/final output schema violation/);
      expect(result.finalOutputErrors).toBeDefined();
      expect(result.finalOutputErrors?.length).toBeGreaterThan(0);
    }
  });

  it("returns ok:false when source variable is missing", async () => {
    const recipe: Recipe = {
      version: 1,
      id: "missing-src",
      title: "Missing",
      instructions: "ignored",
      parameters: [],
      steps: [],
      finalOutput: {
        source: "result",
        schema: { type: "string" },
      },
    };

    const result = await runRecipe(
      recipe,
      {},
      { executor: makeExecutor() },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/finalOutput.source variable "result" not present/);
    }
  });

  it("uses parameters as variables for finalOutput resolution", async () => {
    const recipe: Recipe = {
      version: 1,
      id: "param-source",
      title: "Param-sourced finalOutput",
      instructions: "ignored",
      parameters: [
        { name: "result", type: "string", required: true },
      ],
      steps: [],
      finalOutput: {
        source: "result",
        schema: { type: "string", pattern: "^v\\d+$" },
      },
    };

    const passing = await runRecipe(
      recipe,
      { result: "v42" },
      { executor: makeExecutor() },
    );
    expect(passing.ok).toBe(true);
    if (passing.ok) expect(passing.finalOutput).toBe("v42");

    const failing = await runRecipe(
      recipe,
      { result: "not-a-version" },
      { executor: makeExecutor() },
    );
    expect(failing.ok).toBe(false);
    if (!failing.ok) {
      expect(failing.error).toMatch(/pattern/);
    }
  });

  it("recipe without finalOutput preserves existing happy-path shape", async () => {
    const recipe: Recipe = {
      version: 1,
      id: "no-final",
      title: "No final output",
      instructions: "ignored",
      parameters: [],
      steps: [],
    };
    const result = await runRecipe(
      recipe,
      {},
      { executor: makeExecutor() },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect((result as { finalOutput?: unknown }).finalOutput).toBeUndefined();
    }
  });
});
