import { describe, expect, it } from "vitest";
import {
  AgentYamlManifest,
  buildSteeringPrompt,
  diffManifests,
  mergeManifests,
  parseAgentYaml,
  rankExamplesByQuery,
  serializeAgentYaml,
  validateManifest,
} from "../../src/agents/yaml-manifest.js";

const EXAMPLE_YAML = `name: pitch-agent
version: 1
model: claude-sonnet-4-6
system_prompt: |
  You are a pitch deck reviewer.
  Score from 1-10.
tools:
  - agent_toolset_20260401
mcp_servers:
  - name: company-data
    transport: stdio
    command: company-data-mcp
callable_agents:
  - earnings-reviewer
  - market-researcher
skills:
  - from_plugin: financial-services/dcf-modeling
steering_examples:
  - input: "Review this pitch for X"
    output: "Strong revenue narrative; weak unit economics. Score: 7/10"
  - input: "Score this Series A deck"
    output: "Solid TAM, weak GTM. 6/10"
`;

describe("parseAgentYaml — happy path", () => {
  it("parses the example agent.yaml", () => {
    const r = parseAgentYaml(EXAMPLE_YAML);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const m = r.manifest;
    expect(m.name).toBe("pitch-agent");
    expect(m.version).toBe(1);
    expect(m.model).toBe("claude-sonnet-4-6");
    expect(m.systemPrompt).toBe("You are a pitch deck reviewer.\nScore from 1-10.\n");
    expect(m.tools).toEqual(["agent_toolset_20260401"]);
    expect(m.mcpServers).toHaveLength(1);
    expect(m.mcpServers?.[0]).toEqual({
      name: "company-data",
      transport: "stdio",
      command: "company-data-mcp",
    });
    expect(m.callableAgents).toEqual(["earnings-reviewer", "market-researcher"]);
    expect(m.skills).toEqual([{ fromPlugin: "financial-services/dcf-modeling" }]);
    expect(m.steeringExamples).toHaveLength(2);
    expect(m.steeringExamples?.[0]?.input).toBe("Review this pitch for X");
  });

  it("freezes the returned manifest deeply", () => {
    const r = parseAgentYaml(EXAMPLE_YAML);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.isFrozen(r.manifest)).toBe(true);
    expect(Object.isFrozen(r.manifest.tools)).toBe(true);
    expect(Object.isFrozen(r.manifest.mcpServers)).toBe(true);
    expect(Object.isFrozen(r.manifest.mcpServers?.[0])).toBe(true);
  });

  it("supports flow lists and HTTP transport", () => {
    const r = parseAgentYaml(`name: a
version: 1
tools: [t1, t2, t3]
mcp_servers:
  - name: remote
    transport: http
    url: https://example.com/mcp
`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.tools).toEqual(["t1", "t2", "t3"]);
    expect(r.manifest.mcpServers?.[0]?.url).toBe("https://example.com/mcp");
  });

  it("supports inline skill strings", () => {
    const r = parseAgentYaml(`name: a
version: 1
skills:
  - just-a-name
  - inline: another
`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.skills).toEqual([{ inline: "just-a-name" }, { inline: "another" }]);
  });

  it("supports comments and blank lines", () => {
    const r = parseAgentYaml(`# top comment
name: a   # inline comment
version: 1

# another
model: foo
`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.model).toBe("foo");
  });
});

describe("parseAgentYaml — rejection", () => {
  it("rejects missing name", () => {
    const r = parseAgentYaml("version: 1\n");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("name");
  });

  it("rejects missing version", () => {
    const r = parseAgentYaml("name: foo\n");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("version");
  });

  it("rejects version != 1", () => {
    const r = parseAgentYaml("name: foo\nversion: 2\n");
    expect(r.ok).toBe(false);
  });

  it("rejects YAML anchors", () => {
    const src = `name: foo
version: 1
defaults: &defs
  model: claude
`;
    const r = parseAgentYaml(src);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("anchors");
    expect(r.line).toBe(3);
  });

  it("rejects YAML aliases", () => {
    const src = `name: foo
version: 1
copy: *defs
`;
    const r = parseAgentYaml(src);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("aliases");
  });

  it("rejects YAML merge keys", () => {
    const src = `name: foo
version: 1
<<: *defs
`;
    // The alias check fires first; either rejection is acceptable.
    const r = parseAgentYaml(src);
    expect(r.ok).toBe(false);
  });

  it("rejects tabs in indentation", () => {
    const src = "name: foo\nversion: 1\ntools:\n\t- t1\n";
    const r = parseAgentYaml(src);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("tabs");
  });

  it("rejects YAML tags", () => {
    const src = "name: !!str foo\nversion: 1\n";
    const r = parseAgentYaml(src);
    expect(r.ok).toBe(false);
  });

  it("rejects multi-document streams", () => {
    const src = "name: a\nversion: 1\n---\nname: b\nversion: 1\n";
    const r = parseAgentYaml(src);
    expect(r.ok).toBe(false);
  });

  it("rejects malformed name regex", () => {
    const r = parseAgentYaml("name: 'has space'\nversion: 1\n");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/name/);
  });

  it("accepts dashes and underscores in name", () => {
    const r = parseAgentYaml("name: a_b-c\nversion: 1\n");
    expect(r.ok).toBe(true);
  });

  it("rejects non-string source", () => {
    // Defensive guard; not normal flow.
    const r = parseAgentYaml(undefined as unknown as string);
    expect(r.ok).toBe(false);
  });
});

describe("validateManifest", () => {
  const base: AgentYamlManifest = Object.freeze({
    name: "agent",
    version: 1,
  }) as AgentYamlManifest;

  it("passes minimal manifest", () => {
    expect(validateManifest(base).ok).toBe(true);
  });

  it("rejects bad name regex", () => {
    const m = { ...base, name: "has space" };
    const r = validateManifest(m as AgentYamlManifest);
    expect(r.ok).toBe(false);
  });

  it("requires command for stdio MCP", () => {
    const m: AgentYamlManifest = {
      ...base,
      mcpServers: [{ name: "x", transport: "stdio" }],
    };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join(";")).toContain("command");
  });

  it("requires url for http MCP", () => {
    const m: AgentYamlManifest = {
      ...base,
      mcpServers: [{ name: "x", transport: "http" }],
    };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
  });

  it("rejects skill with neither fromPlugin nor inline", () => {
    const m: AgentYamlManifest = { ...base, skills: [{}] };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
  });

  it("rejects callable_agents with self-reference", () => {
    const m: AgentYamlManifest = { ...base, callableAgents: ["agent"] };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
  });

  it("rejects duplicate callable_agents", () => {
    const m: AgentYamlManifest = { ...base, callableAgents: ["a", "a"] };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
  });

  it("rejects null/undefined input", () => {
    const r = validateManifest(null as unknown as AgentYamlManifest);
    expect(r.ok).toBe(false);
  });
});

describe("steering", () => {
  const m: AgentYamlManifest = Object.freeze({
    name: "agent",
    version: 1,
    systemPrompt: "You help with code.",
    steeringExamples: Object.freeze([
      Object.freeze({
        input: "How do I write a Python web server",
        output: "Use FastAPI with uvicorn",
      }),
      Object.freeze({
        input: "Explain Rust ownership rules",
        output: "Borrow checker enforces single mutable reference",
      }),
      Object.freeze({
        input: "What is a Python decorator",
        output: "A function that modifies another function",
      }),
    ]),
  }) as AgentYamlManifest;

  it("ranks Python query above Rust example", () => {
    const ranked = rankExamplesByQuery(
      m.steeringExamples ?? [],
      "How do I make a Python decorator pattern",
    );
    // Python decorator example should outrank Rust ownership.
    const inputs = ranked.map((r) => r.example.input);
    const idxPyDecor = inputs.indexOf("What is a Python decorator");
    const idxRust = inputs.indexOf("Explain Rust ownership rules");
    expect(idxPyDecor).toBeLessThan(idxRust);
  });

  it("buildSteeringPrompt injects top-k examples", () => {
    const prompt = buildSteeringPrompt(m, "Python decorator question", { k: 1 });
    expect(prompt).toContain("You help with code.");
    expect(prompt).toContain("Examples:");
    expect(prompt).toContain("Python decorator");
    // With k=1 we should NOT see the Rust example.
    expect(prompt).not.toContain("Borrow checker");
    expect(prompt).toContain("User: Python decorator question");
  });

  it("buildSteeringPrompt respects minScore filter", () => {
    const prompt = buildSteeringPrompt(m, "totally unrelated query about football", {
      minScore: 0.5,
    });
    // No example should clear 0.5 — output is just system prompt + user.
    expect(prompt).not.toContain("Examples:");
  });

  it("buildSteeringPrompt handles manifest with no examples", () => {
    const bare: AgentYamlManifest = { name: "x", version: 1 };
    const prompt = buildSteeringPrompt(bare, "hi");
    expect(prompt).toBe("User: hi");
  });
});

describe("serializeAgentYaml — round-trip", () => {
  it("round-trips the example", () => {
    const r = parseAgentYaml(EXAMPLE_YAML);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ser = serializeAgentYaml(r.manifest);
    const r2 = parseAgentYaml(ser);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.manifest).toEqual(r.manifest);
  });

  it("round-trips minimal manifest", () => {
    const m: AgentYamlManifest = { name: "x", version: 1 };
    const ser = serializeAgentYaml(m);
    const r = parseAgentYaml(ser);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.name).toBe("x");
    expect(r.manifest.version).toBe(1);
  });

  it("round-trips multi-line system_prompt as block scalar", () => {
    const m: AgentYamlManifest = {
      name: "x",
      version: 1,
      systemPrompt: "line one\nline two\nline three",
    };
    const ser = serializeAgentYaml(m);
    expect(ser).toContain("system_prompt: |");
    const r = parseAgentYaml(ser);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.systemPrompt?.replace(/\n+$/, "")).toBe("line one\nline two\nline three");
  });

  it("round-trips http MCP with args", () => {
    const m: AgentYamlManifest = {
      name: "x",
      version: 1,
      mcpServers: [
        {
          name: "remote",
          transport: "http",
          url: "https://example.com",
          args: ["--verbose"],
        },
      ],
    };
    const r = parseAgentYaml(serializeAgentYaml(m));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.mcpServers?.[0]).toEqual(m.mcpServers?.[0]);
  });
});

describe("diffManifests", () => {
  const a: AgentYamlManifest = {
    name: "a",
    version: 1,
    model: "claude-sonnet-4-6",
    tools: ["t1", "t2"],
  };
  const b: AgentYamlManifest = {
    name: "a",
    version: 1,
    model: "claude-opus-4-7",
    tools: ["t1", "t2"],
    callableAgents: ["sub"],
  };

  it("detects added field", () => {
    expect(diffManifests(a, b).added).toContain("callableAgents");
  });

  it("detects changed field", () => {
    expect(diffManifests(a, b).changed).toContain("model");
  });

  it("detects removed field", () => {
    expect(diffManifests(b, a).removed).toContain("callableAgents");
  });

  it("ignores fields with deep-equal arrays", () => {
    const d = diffManifests(a, b);
    expect(d.changed).not.toContain("tools");
  });

  it("returns empty diff for identical manifests", () => {
    const d = diffManifests(a, a);
    expect(d.added).toHaveLength(0);
    expect(d.removed).toHaveLength(0);
    expect(d.changed).toHaveLength(0);
  });
});

describe("mergeManifests", () => {
  it("override wins for scalars", () => {
    const base: AgentYamlManifest = { name: "a", version: 1, model: "old" };
    const ovr: AgentYamlManifest = { name: "a", version: 1, model: "new" };
    expect(mergeManifests(base, ovr).model).toBe("new");
  });

  it("falls through to base when override scalar absent", () => {
    const base: AgentYamlManifest = { name: "a", version: 1, model: "kept" };
    const ovr: AgentYamlManifest = { name: "a", version: 1 };
    expect(mergeManifests(base, ovr).model).toBe("kept");
  });

  it("concatenates string arrays with de-dup", () => {
    const base: AgentYamlManifest = { name: "a", version: 1, tools: ["t1", "t2"] };
    const ovr: AgentYamlManifest = { name: "a", version: 1, tools: ["t2", "t3"] };
    expect(mergeManifests(base, ovr).tools).toEqual(["t1", "t2", "t3"]);
  });

  it("merges mcpServers by name (override replaces)", () => {
    const base: AgentYamlManifest = {
      name: "a",
      version: 1,
      mcpServers: [
        { name: "shared", transport: "stdio", command: "old-cmd" },
        { name: "base-only", transport: "stdio", command: "x" },
      ],
    };
    const ovr: AgentYamlManifest = {
      name: "a",
      version: 1,
      mcpServers: [
        { name: "shared", transport: "stdio", command: "new-cmd" },
        { name: "ovr-only", transport: "stdio", command: "y" },
      ],
    };
    const out = mergeManifests(base, ovr);
    const names = out.mcpServers?.map((s) => s.name);
    expect(names).toEqual(["shared", "base-only", "ovr-only"]);
    expect(out.mcpServers?.find((s) => s.name === "shared")?.command).toBe("new-cmd");
  });

  it("merges callableAgents", () => {
    const base: AgentYamlManifest = {
      name: "a",
      version: 1,
      callableAgents: ["x"],
    };
    const ovr: AgentYamlManifest = {
      name: "a",
      version: 1,
      callableAgents: ["y"],
    };
    expect(mergeManifests(base, ovr).callableAgents).toEqual(["x", "y"]);
  });

  it("merges skills + steeringExamples by JSON shape", () => {
    const base: AgentYamlManifest = {
      name: "a",
      version: 1,
      skills: [{ fromPlugin: "p/q" }],
      steeringExamples: [{ input: "i1", output: "o1" }],
    };
    const ovr: AgentYamlManifest = {
      name: "a",
      version: 1,
      skills: [{ fromPlugin: "p/q" }, { inline: "extra" }],
      steeringExamples: [{ input: "i2", output: "o2" }],
    };
    const out = mergeManifests(base, ovr);
    expect(out.skills).toHaveLength(2);
    expect(out.steeringExamples).toHaveLength(2);
  });

  it("freezes the merged result", () => {
    const a: AgentYamlManifest = { name: "a", version: 1 };
    const out = mergeManifests(a, a);
    expect(Object.isFrozen(out)).toBe(true);
  });
});
