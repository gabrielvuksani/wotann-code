import { describe, expect, it } from "vitest";
import {
  checkSkillToolCall,
  filterToolsForSkillCapabilities,
  formatSkillCapabilityPolicyPrompt,
} from "../../src/skills/runtime-capabilities.js";
import type { ToolDefinition } from "../../src/core/types.js";

const tools: readonly ToolDefinition[] = [
  { name: "read_file", description: "read", inputSchema: {} },
  { name: "hash_anchored_edit", description: "edit", inputSchema: {} },
  { name: "web_fetch", description: "fetch", inputSchema: {} },
  { name: "computer_use", description: "desktop", inputSchema: {} },
];

describe("skill runtime capability policy", () => {
  it("filters the runtime tool surface to declared allowed-tools aliases", () => {
    const result = filterToolsForSkillCapabilities(tools, [
      { name: "docs-skill", allowedTools: ["Read", "Edit"] },
    ]);

    expect(result.tools.map((tool) => tool.name)).toEqual(["read_file", "hash_anchored_edit"]);
    expect(result.blockedTools).toEqual(["web_fetch", "computer_use"]);
    expect(result.policy.toolConstrained).toBe(true);
  });

  it("allows unconstrained skills to keep the existing runtime tool surface", () => {
    const result = filterToolsForSkillCapabilities(tools, [{ name: "legacy-skill" }]);

    expect(result.tools.map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
    expect(result.blockedTools).toEqual([]);
    expect(result.policy.toolConstrained).toBe(false);
  });

  it("blocks direct tool calls outside an active skill's declared tool set", () => {
    const result = filterToolsForSkillCapabilities(tools, [
      { name: "docs-skill", allowedTools: ["Read"] },
    ]);

    const check = checkSkillToolCall(
      "web_fetch",
      { url: "https://example.com" },
      result.policy,
      "/repo",
    );
    expect(check.allowed).toBe(false);
    expect(check.reason).toContain("requested \"web_fetch\"");
  });

  it("enforces declared read paths and write paths at the tool-call boundary", () => {
    const result = filterToolsForSkillCapabilities(tools, [
      {
        name: "repo-skill",
        allowedTools: ["Read", "Edit"],
        pathsRead: ["docs"],
        pathsWrite: ["src"],
      },
    ]);

    expect(
      checkSkillToolCall("read_file", { file_path: "docs/guide.md" }, result.policy, "/repo")
        .allowed,
    ).toBe(true);
    expect(
      checkSkillToolCall("read_file", { file_path: "secrets.env" }, result.policy, "/repo")
        .allowed,
    ).toBe(false);
    expect(
      checkSkillToolCall("hash_anchored_edit", { file_path: "src/index.ts" }, result.policy, "/repo")
        .allowed,
    ).toBe(true);
    expect(
      checkSkillToolCall("hash_anchored_edit", { file_path: "README.md" }, result.policy, "/repo")
        .allowed,
    ).toBe(false);
  });

  it("enforces declared network endpoints for fetch-capable skills", () => {
    const result = filterToolsForSkillCapabilities(tools, [
      {
        name: "research-skill",
        allowedTools: ["WebFetch"],
        networkEndpoints: ["docs.example.com"],
      },
    ]);

    expect(
      checkSkillToolCall(
        "web_fetch",
        { url: "https://docs.example.com/reference" },
        result.policy,
        "/repo",
      ).allowed,
    ).toBe(true);
    expect(
      checkSkillToolCall(
        "web_fetch",
        { url: "https://evil.example.com/reference" },
        result.policy,
        "/repo",
      ).allowed,
    ).toBe(false);
  });

  it("formats a prompt fragment that makes withheld capabilities explicit", () => {
    const result = filterToolsForSkillCapabilities(tools, [
      {
        name: "docs-skill",
        allowedTools: ["Read"],
        pathsRead: ["docs"],
        networkEndpoints: ["docs.example.com"],
      },
    ]);

    const prompt = formatSkillCapabilityPolicyPrompt(result);
    expect(prompt).toContain("Active skills: docs-skill");
    expect(prompt).toContain("Runtime withheld undeclared tools");
    expect(prompt).toContain("Declared read paths: docs");
    expect(prompt).toContain("Declared network endpoints: docs.example.com");
  });
});
