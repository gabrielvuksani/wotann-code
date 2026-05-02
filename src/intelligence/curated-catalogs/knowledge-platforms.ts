/**
 * knowledge-platforms — curated catalog of knowledge / learning / docs
 * platforms whose patterns inform WOTANN's tutor and reference surfaces.
 *
 * Includes:
 *   - Personalized tutoring (DeepTutor)
 *   - Design systems / component docs (Ant Design, Storybook)
 *   - Diagram syntax (Mermaid)
 *   - Prompt corpora (prompts.chat)
 *   - System-prompt catalogs (x1xhlol)
 *   - LLM apps catalogs (awesome-llm-apps)
 *
 * Pure metadata. WOTANN does NOT vendor any of this content into the
 * binary — entries are pointers.
 */
export type KnowledgeKind =
  | "tutor"
  | "design-system"
  | "component-docs"
  | "diagram-dsl"
  | "prompt-corpus"
  | "system-prompts"
  | "apps-catalog"
  | "agents-spec"
  | "intern-project";

export interface KnowledgePlatformEntry {
  readonly id: string;
  readonly repoUrl: string;
  readonly kind: KnowledgeKind;
  readonly novelPattern: string;
  readonly licenseSpdx: string;
}

export const KNOWLEDGE_PLATFORMS: readonly KnowledgePlatformEntry[] = [
  {
    id: "agents-md",
    repoUrl: "https://github.com/agentsmd/agents.md",
    kind: "agents-spec",
    novelPattern: "AGENTS.md spec — repo-level manifest for AI agents",
    licenseSpdx: "MIT",
  },
  {
    id: "ant-design",
    repoUrl: "https://github.com/ant-design/ant-design",
    kind: "design-system",
    novelPattern: "Enterprise React design system with token-based theming",
    licenseSpdx: "MIT",
  },
  {
    id: "awesome-copilot",
    repoUrl: "https://github.com/github/awesome-copilot",
    kind: "apps-catalog",
    novelPattern: "Curated GitHub Copilot integrations and patterns",
    licenseSpdx: "CC-BY-4.0",
  },
  {
    id: "awesome-llm-apps",
    repoUrl: "https://github.com/Shubhamsaboo/awesome-llm-apps",
    kind: "apps-catalog",
    novelPattern: "Curated catalog of LLM-app implementations by domain",
    licenseSpdx: "MIT",
  },
  {
    id: "deeptutor",
    repoUrl: "https://github.com/HKUDS/DeepTutor",
    kind: "tutor",
    novelPattern: "Personalized RAG tutor with adaptive Q&A pacing",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "ml-intern",
    repoUrl: "https://github.com/huggingface/ml-intern",
    kind: "intern-project",
    novelPattern: "HuggingFace ML internship walkthroughs and rubrics",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "mermaid",
    repoUrl: "https://github.com/mermaid-js/mermaid",
    kind: "diagram-dsl",
    novelPattern: "Text-to-diagram DSL parsed at render time",
    licenseSpdx: "MIT",
  },
  {
    id: "prompts-chat",
    repoUrl: "https://github.com/f/prompts.chat",
    kind: "prompt-corpus",
    novelPattern: "Curated, role-tagged prompt corpus",
    licenseSpdx: "CC0-1.0",
  },
  {
    id: "storybook",
    repoUrl: "https://github.com/storybookjs/storybook",
    kind: "component-docs",
    novelPattern: "Component-doc workshop with stories + addons",
    licenseSpdx: "MIT",
  },
  {
    id: "system-prompts-catalog",
    repoUrl: "https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools",
    kind: "system-prompts",
    novelPattern: "Reverse-engineered system prompts of popular AI tools",
    licenseSpdx: "GPL-3.0",
  },
  {
    id: "wshobson-agents",
    repoUrl: "https://github.com/wshobson/agents",
    kind: "apps-catalog",
    novelPattern: "Sub-agent collection with role specialisation",
    licenseSpdx: "MIT",
  },
];

export function findKnowledgePlatform(id: string): KnowledgePlatformEntry | null {
  for (const p of KNOWLEDGE_PLATFORMS) {
    if (p.id === id) return p;
  }
  return null;
}

export function platformsByKind(kind: KnowledgeKind): readonly KnowledgePlatformEntry[] {
  const out: KnowledgePlatformEntry[] = [];
  for (const p of KNOWLEDGE_PLATFORMS) {
    if (p.kind === kind) out.push(p);
  }
  return out;
}

export const KNOWLEDGE_PLATFORM_COUNT: number = KNOWLEDGE_PLATFORMS.length;
