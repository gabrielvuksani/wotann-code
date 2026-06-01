import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentToolContext } from "../../src/core/agent-tool-context.js";
import type { WotannQueryOptions } from "../../src/core/types.js";
import type { StreamChunk } from "../../src/providers/types.js";
import type { TaintApprovalCoordinator, TaintAuthorizationInput } from "../../src/security/taint-approval-coordinator.js";
import type { RegisterSourceInput } from "../../src/security/provenance-tracker.js";

describe("buildAgentToolContext taint inheritance", () => {
  it("passes the same session-scoped coordinator into nested Task execution", async () => {
    const root = mkdtempSync(join(tmpdir(), "wotann-agent-context-taint-"));
    const path = join(root, "nested.txt");
    writeFileSync(path, "nested tool output");
    const authorized: TaintAuthorizationInput[] = [];
    const sources: RegisterSourceInput[] = [];
    const coordinator = {
      authorize: async (input: TaintAuthorizationInput) => {
        authorized.push(input);
        return { authorized: true, receipt: {} as never };
      },
      verifyExecution: () => ({ ok: true }),
      registerSource: (input: RegisterSourceInput) => {
        sources.push(input);
        return {} as never;
      },
    } as unknown as TaintApprovalCoordinator;
    let turn = 0;
    const runtime = {
      async *query(_options: WotannQueryOptions): AsyncGenerator<StreamChunk> {
        turn++;
        if (turn === 1) {
          yield {
            type: "tool_use",
            content: "",
            toolName: "Read",
            toolInput: { file_path: path },
          };
        }
        yield { type: "done", content: "" };
      },
    };

    try {
      const ctx = buildAgentToolContext(runtime, {
        workingDir: root,
        taintCoordinator: coordinator,
        taintSessionId: "session-nested",
      });

      await ctx.spawnTask!({ prompt: "read nested file", isolation: "none" });

      expect(authorized).toHaveLength(1);
      expect(authorized[0]?.sessionId).toBe("session-nested");
      expect(authorized[0]?.action.tool).toBe("Read");
      expect(sources).toMatchObject([
        {
          kind: "workspace-file",
          integrity: "untrusted",
          metadata: { filePath: path },
        },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
