/**
 * buildAgentToolContext — one place that assembles the full
 * AgentToolContext (workingDir + permissionMode + the optional
 * webSearch / spawnTask backends) from a runtime.
 *
 * Why a shared builder: the agent loop is consumed by 4 surfaces
 * (TUI App.tsx, daemon chat.send, companion query, companion
 * streaming). Inlining the webSearch/spawnTask closures at each
 * site would be 4× duplication and 4× the chance of a subtle
 * divergence. This is the single correct implementation; callers
 * pass their runtime + base context and get a complete one.
 *
 * Layering: deliberately uses a structural runtime type (just
 * `query`) and inlines the sub-query accumulation rather than
 * importing src/cli/runtime-query — core must not depend on cli.
 */
import type { AgentToolContext } from "../tools/agent-tools.js";
import { createDefaultWebSearchProvider } from "../intelligence/search-providers.js";
import type { StreamChunk } from "../providers/types.js";
import type { WotannQueryOptions } from "./types.js";

export interface AgentToolContextBase {
  readonly workingDir: string;
  readonly permissionMode?: "ask-always" | "smart" | "auto-approve" | "autonomous";
}

/** Only the surface buildAgentToolContext needs from a runtime. */
interface ToolContextRuntime {
  query(options: WotannQueryOptions): AsyncGenerator<StreamChunk>;
}

export function buildAgentToolContext(
  rt: ToolContextRuntime,
  base: AgentToolContextBase,
): AgentToolContext {
  return {
    workingDir: base.workingDir,
    permissionMode: base.permissionMode,
    webSearch: async (query: string): Promise<string> => {
      const provider = createDefaultWebSearchProvider();
      if (!provider) {
        return "[Error] WebSearch: no search API key configured (set BRAVE_API_KEY or TAVILY_API_KEY)";
      }
      try {
        const hits = await provider.search(query, 5);
        if (hits.length === 0) return `[Error] WebSearch: no results for "${query}"`;
        return hits.map((h) => `${h.title}\n${h.url}\n${h.snippet}`).join("\n\n");
      } catch (e) {
        return `[Error] WebSearch failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
    spawnTask: async (prompt: string): Promise<string> => {
      // One-shot sub-query (honest minimal Task — NOT a nested
      // agentic sub-loop; that is a deliberate, documented scope
      // choice, not a stub). The sub-agent sees a fresh context.
      let out = "";
      for await (const chunk of rt.query({ prompt })) {
        if (chunk.type === "text") out += chunk.content;
        else if (chunk.type === "error") return `[Error] Task sub-agent: ${chunk.content}`;
      }
      return out;
    },
  };
}
