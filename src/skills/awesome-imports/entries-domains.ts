/**
 * Second half of the awesome-imports catalog: framework / domain
 * reference repos. Pure data; no side effects. Imported by `entries.ts`
 * which concatenates with `entries-skills.ts` to form the full registry.
 *
 * Split exists to keep each file under the 250-LOC ceiling.
 */

import type { AwesomeEntry } from "./types.js";

export const ENTRIES_DOMAINS: readonly AwesomeEntry[] = [
  // ── react ─────────────────────────────────────────────────────
  {
    repo: "reactjs/react.dev",
    category: "react",
    description: "React docs source — canonical reference for hooks, server components, suspense",
    url: "https://github.com/reactjs/react.dev",
    license: "CC-BY-4.0",
    lastChecked: "2026-05-01",
  },
  {
    repo: "vercel/next.js",
    category: "react",
    description: "Next.js framework — App Router, server actions, edge runtime patterns",
    url: "https://github.com/vercel/next.js",
    license: "MIT",
    lastChecked: "2026-05-01",
  },

  // ── ml ────────────────────────────────────────────────────────
  {
    repo: "huggingface/transformers",
    category: "ml",
    description: "Transformers library — model architectures, tokenizers, training utilities",
    url: "https://github.com/huggingface/transformers",
    license: "Apache-2.0",
    lastChecked: "2026-05-01",
  },
  {
    repo: "openai/openai-cookbook",
    category: "ml",
    description: "OpenAI cookbook — production patterns for embeddings, fine-tuning, RAG",
    url: "https://github.com/openai/openai-cookbook",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "ggerganov/llama.cpp",
    category: "ml",
    description: "Local-first LLM inference — quantization, GGUF, on-device models",
    url: "https://github.com/ggerganov/llama.cpp",
    license: "MIT",
    lastChecked: "2026-05-01",
  },

  // ── finance ───────────────────────────────────────────────────
  {
    repo: "ccxt/ccxt",
    category: "finance",
    description: "Cryptocurrency trading API library — 100+ exchanges, unified interface",
    url: "https://github.com/ccxt/ccxt",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "ranaroussi/yfinance",
    category: "finance",
    description: "Yahoo Finance market data downloader for Python",
    url: "https://github.com/ranaroussi/yfinance",
    license: "Apache-2.0",
    lastChecked: "2026-05-01",
  },

  // ── devops ────────────────────────────────────────────────────
  {
    repo: "kubernetes/kubernetes",
    category: "devops",
    description: "Kubernetes container orchestration — canonical YAML patterns and CRDs",
    url: "https://github.com/kubernetes/kubernetes",
    license: "Apache-2.0",
    lastChecked: "2026-05-01",
  },
  {
    repo: "hashicorp/terraform",
    category: "devops",
    description: "Terraform IaC — provider patterns, module composition, state management",
    url: "https://github.com/hashicorp/terraform",
    license: "BUSL-1.1",
    lastChecked: "2026-05-01",
  },

  // ── security ──────────────────────────────────────────────────
  {
    repo: "OWASP/CheatSheetSeries",
    category: "security",
    description: "OWASP cheat sheets — auth, crypto, injection, secrets, supply chain",
    url: "https://github.com/OWASP/CheatSheetSeries",
    license: "CC-BY-SA-4.0",
    lastChecked: "2026-05-01",
  },
  {
    repo: "trailofbits/algo",
    category: "security",
    description: "Personal VPN setup — battle-tested security defaults",
    url: "https://github.com/trailofbits/algo",
    license: "AGPL-3.0",
    lastChecked: "2026-05-01",
  },

  // ── productivity ──────────────────────────────────────────────
  {
    repo: "obsidianmd/obsidian-releases",
    category: "productivity",
    description: "Obsidian markdown PKM — graph view, plugins, knowledge graphs",
    url: "https://github.com/obsidianmd/obsidian-releases",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "logseq/logseq",
    category: "productivity",
    description: "Logseq outliner with bidirectional links and block-level references",
    url: "https://github.com/logseq/logseq",
    license: "AGPL-3.0",
    lastChecked: "2026-05-01",
  },

  // ── frontend ──────────────────────────────────────────────────
  {
    repo: "shadcn-ui/ui",
    category: "frontend",
    description: "shadcn/ui — copy-pasteable React+Tailwind component patterns",
    url: "https://github.com/shadcn-ui/ui",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "tailwindlabs/tailwindcss",
    category: "frontend",
    description: "Tailwind CSS — utility-first CSS framework",
    url: "https://github.com/tailwindlabs/tailwindcss",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
];
