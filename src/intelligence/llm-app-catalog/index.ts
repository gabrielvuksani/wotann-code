/**
 * LLM apps catalog —
 * inspired by Shubhamsaboo/awesome-llm-apps and
 * hesreallyhim/awesome-claude-code curated lists. Metadata only;
 * this module is NOT a runtime.
 *
 * WHAT
 *   30+ entries describing notable LLM applications with category,
 *   short description, repo URL, and tag list. Used by WOTANN's
 *   skill-discovery + onboarding flows to surface neighboring tools
 *   without bundling them.
 *
 * WHY
 *   Users frequently ask "is there a tool for X?". An indexed catalog
 *   lets WOTANN answer with the upstream link instead of reimplementing.
 *
 * QUALITY BARS
 *   QB #6  honest stubs — search returns `[]` when no match; never
 *          a fake "closest" guess.
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

export type AppCategory =
  | "chat-ui"
  | "agent-platform"
  | "rag"
  | "code-assistant"
  | "voice"
  | "automation"
  | "research"
  | "fine-tuning"
  | "evaluation"
  | "skill-collection";

export interface LlmApp {
  readonly name: string;
  readonly category: AppCategory;
  readonly description: string;
  readonly repoUrl: string;
  readonly tags: readonly string[];
}

// ── Catalog (32 entries) ──────────────────────────────────

type AppTuple = readonly [string, AppCategory, string, string, readonly string[]];

// prettier-ignore
const RAW: readonly AppTuple[] = [
  ["LibreChat", "chat-ui", "Multi-provider chat UI with presets.", "https://github.com/danny-avila/LibreChat", ["multi-provider", "self-host"]],
  ["OpenWebUI", "chat-ui", "Self-host web UI for OpenAI-compatible servers.", "https://github.com/open-webui/open-webui", ["self-host", "ollama"]],
  ["Big-AGI", "chat-ui", "Open-source ChatGPT alternative.", "https://github.com/enricoros/big-AGI", ["chat", "self-host"]],
  ["Dify", "agent-platform", "LLM app development platform with visual flow.", "https://github.com/langgenius/dify", ["flow", "self-host"]],
  ["Langflow", "agent-platform", "Visual builder on top of LangChain.", "https://github.com/langflow-ai/langflow", ["flow", "low-code"]],
  ["Flowise", "agent-platform", "Drag-and-drop LLM flow builder.", "https://github.com/FlowiseAI/Flowise", ["flow", "low-code"]],
  ["BettaFish", "agent-platform", "Agent platform from 666ghj.", "https://github.com/666ghj/BettaFish", ["agent"]],
  ["LangChain", "agent-platform", "Composable framework for LLM apps.", "https://github.com/langchain-ai/langchain", ["framework"]],
  ["Haystack", "rag", "End-to-end RAG framework.", "https://github.com/deepset-ai/haystack", ["rag", "search"]],
  ["LlamaIndex", "rag", "Data framework for LLM RAG.", "https://github.com/run-llama/llama_index", ["rag"]],
  ["RAGFlow", "rag", "OSS RAG engine with deep document understanding.", "https://github.com/infiniflow/ragflow", ["rag", "ocr"]],
  ["Verba", "rag", "Modular RAG chatbot from Weaviate.", "https://github.com/weaviate/Verba", ["rag", "vectordb"]],
  ["Continue", "code-assistant", "Open-source IDE coding assistant.", "https://github.com/continuedev/continue", ["ide", "vscode"]],
  ["Aider", "code-assistant", "AI pair programming in the terminal.", "https://github.com/Aider-AI/aider", ["cli", "git"]],
  ["Cline", "code-assistant", "Autonomous coding agent for VS Code.", "https://github.com/cline/cline", ["vscode", "agent"]],
  ["Roo-Code", "code-assistant", "Cline fork with custom modes.", "https://github.com/RooCodeInc/Roo-Code", ["vscode", "modes"]],
  ["OpenHands", "code-assistant", "OpenDevin-style coding agent.", "https://github.com/All-Hands-AI/OpenHands", ["agent", "sandbox"]],
  ["Open-WebUI Pipelines", "automation", "Plugin framework for OpenWebUI.", "https://github.com/open-webui/pipelines", ["plugin"]],
  ["AutoGPT", "agent-platform", "Goal-driven autonomous agent.", "https://github.com/Significant-Gravitas/AutoGPT", ["agent", "autonomous"]],
  ["CrewAI", "agent-platform", "Role-based multi-agent framework.", "https://github.com/joaomdmoura/crewAI", ["multi-agent"]],
  ["AutoGen", "agent-platform", "Microsoft's multi-agent framework.", "https://github.com/microsoft/autogen", ["multi-agent"]],
  ["MetaGPT", "agent-platform", "Multi-role software-team simulator.", "https://github.com/geekan/MetaGPT", ["multi-agent", "swe"]],
  ["STORM", "research", "Stanford's wiki-style research agent.", "https://github.com/stanford-oval/storm", ["research", "long-form"]],
  ["GPT-Researcher", "research", "Autonomous research agent.", "https://github.com/assafelovic/gpt-researcher", ["research"]],
  ["Khoj", "research", "Personal AI memory + search.", "https://github.com/khoj-ai/khoj", ["personal", "search"]],
  ["Perplexica", "research", "Self-host Perplexity-style search.", "https://github.com/ItzCrazyKns/Perplexica", ["search"]],
  ["Generative Agents", "research", "Smallville simulation reference.", "https://github.com/joonspk-research/generative_agents", ["sim"]],
  ["hello-agents", "research", "Agent tutorials repo.", "https://github.com/datawhalechina/hello-agents", ["tutorial"]],
  ["Awesome Claude Code", "skill-collection", "Curated CC skills + commands.", "https://github.com/hesreallyhim/awesome-claude-code", ["skills", "claude"]],
  ["GenAI Agents", "skill-collection", "Agent pattern catalog.", "https://github.com/NirDiamant/GenAI_Agents", ["patterns"]],
  ["oh-my-codex", "code-assistant", "Codex variant from Yeachan-Heo.", "https://github.com/Yeachan-Heo/oh-my-codex", ["codex"]],
  ["Anthropic Courses", "skill-collection", "Anthropic's official courses.", "https://github.com/anthropics/courses", ["courses", "education"]],
];

export const LLM_APPS: readonly LlmApp[] = RAW.map(
  ([name, category, description, repoUrl, tags]): LlmApp =>
    Object.freeze({
      name,
      category,
      description,
      repoUrl,
      tags: Object.freeze([...tags]),
    }),
);

// ── Lookups ───────────────────────────────────────────────

/** Find apps whose name, description, or tags contain the query (case-insensitive). */
export function searchApps(query: string): readonly LlmApp[] {
  if (typeof query !== "string" || query.length === 0) return [];
  const q = query.toLowerCase();
  return LLM_APPS.filter((a) => {
    if (a.name.toLowerCase().includes(q)) return true;
    if (a.description.toLowerCase().includes(q)) return true;
    return a.tags.some((t) => t.toLowerCase().includes(q));
  });
}

/** List all apps in a category. */
export function appsByCategory(c: AppCategory): readonly LlmApp[] {
  return LLM_APPS.filter((a) => a.category === c);
}
