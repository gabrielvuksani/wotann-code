import { describe, expect, it } from "vitest";
import { buildModelCatalogRows, detectUpgradePlan } from "../../src/cli/commands.js";
import { resolveAttachSessionId } from "../../src/cli/thin-client.js";

describe("MEGA-3 CLI command surface", () => {
  it("resolveAttachSessionId uses an explicit session id without daemon lookup", async () => {
    const calls: string[] = [];
    const sessionId = await resolveAttachSessionId(
      { call: async (method: string) => {
        calls.push(method);
        return {};
      } },
      { sessionId: "sess-explicit" },
    );

    expect(sessionId).toBe("sess-explicit");
    expect(calls).toEqual([]);
  });

  it("resolveAttachSessionId selects the newest daemon session for --last", async () => {
    const sessionId = await resolveAttachSessionId(
      {
        call: async () => ({
          sessions: [
            { sessionId: "older", updatedAt: 10 },
            { id: "newer", updatedAt: 20 },
          ],
        }),
      },
      { last: true },
    );

    expect(sessionId).toBe("newer");
  });

  it("buildModelCatalogRows includes inactive providers from provider defaults", () => {
    const rows = buildModelCatalogRows(
      {
        openai: { defaultModel: "gpt-default", oracleModel: "gpt-oracle", workerModel: "gpt-worker" },
        ollama: { defaultModel: "gemma", oracleModel: "qwen-big", workerModel: "qwen-small" },
      },
      [
        {
          provider: "openai",
          available: true,
          authMethod: "api-key",
          billing: "api-key",
          models: ["gpt-default"],
          label: "OpenAI",
        },
      ],
    );

    expect(rows.map((r) => r.provider)).toEqual(["openai", "ollama"]);
    expect(rows[0]?.active).toBe(true);
    expect(rows[1]?.active).toBe(false);
    expect(rows[1]?.models.map((m) => `${m.tier}:${m.model}`)).toEqual([
      "oracle:qwen-big",
      "default:gemma",
      "worker:qwen-small",
    ]);
  });

  it("detectUpgradePlan detects npm and brew installs", () => {
    expect(
      detectUpgradePlan({
        binPath: "/usr/local/lib/node_modules/wotann/dist/index.js",
        platform: "darwin",
        env: {},
      }).command,
    ).toEqual(["npm", "install", "-g", "wotann@latest"]);

    expect(
      detectUpgradePlan({
        binPath: "/opt/homebrew/Cellar/wotann/0.5.73/bin/wotann",
        platform: "darwin",
        env: {},
      }).command,
    ).toEqual(["brew", "upgrade", "wotann"]);
  });
});
