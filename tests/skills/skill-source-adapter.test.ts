import { describe, expect, it } from "vitest";

import {
  GitHostSkillAdapter,
  computeManifestHash,
  parseLockFile,
  serializeLockFile,
  buildGhCliFetcher,
  type GitHostFetcher,
  type AuditSink,
  type SkillLockFile,
  type SkillSourceRef,
} from "../../src/skills/skill-source-adapter.js";

const FIXED_NOW = "2026-05-01T00:00:00.000Z";

function makeAdapter(options: {
  readonly fetcher: GitHostFetcher;
  readonly defaultRef?: SkillSourceRef;
  readonly lockFile?: SkillLockFile;
  readonly trustedRepos?: readonly string[];
  readonly audit?: AuditSink;
}) {
  return new GitHostSkillAdapter({
    sourceId: "test-host",
    fetcher: options.fetcher,
    defaultRef: options.defaultRef ?? {
      host: "github.com",
      repo: "wotann/skills",
      path: "skills",
      ref: null,
    },
    lockFile: options.lockFile,
    trustedRepos: options.trustedRepos,
    audit: options.audit,
    nowIso: () => FIXED_NOW,
  });
}

describe("computeManifestHash", () => {
  it("is stable across insertion order", () => {
    const a = computeManifestHash({ "a.md": "1", "b.md": "2" });
    const b = computeManifestHash({ "b.md": "2", "a.md": "1" });
    expect(a).toBe(b);
  });

  it("changes when content changes", () => {
    const a = computeManifestHash({ "a.md": "1" });
    const b = computeManifestHash({ "a.md": "2" });
    expect(a).not.toBe(b);
  });
});

describe("GitHostSkillAdapter.fetch — happy path", () => {
  it("returns ok with parsed name and description from SKILL.md", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: {
        "SKILL.md": "---\nname: my-skill\ndescription: Does a thing\n---\nBody here.",
        "extra.md": "more content",
      },
    });
    const adapter = makeAdapter({ fetcher });
    const result = await adapter.fetch("my-skill");
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.manifest.name).toBe("my-skill");
      expect(result.manifest.description).toBe("Does a thing");
      expect(result.manifest.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(result.manifest.fetchedAt).toBe(FIXED_NOW);
      expect(result.manifest.source.path).toBe("skills/my-skill");
    }
  });

  it("preserves rich agentskills metadata from fetched SKILL.md", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: {
        "SKILL.md": [
          "---",
          "name: rich-skill",
          "description: Does a rich thing",
          "version: 2.0.0",
          "tags: [research, multimodal]",
          "allowed_tools: [Read, Bash]",
          "input_modes: [text, image]",
          "output_modes: [markdown]",
          "mcp_servers: [filesystem]",
          "providers: [openai]",
          "compatibility:",
          "  surfaces: [tui, ios]",
          "---",
          "Body here.",
        ].join("\n"),
      },
    });
    const adapter = makeAdapter({ fetcher });
    const result = await adapter.fetch("rich-skill");
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.manifest.version).toBe("2.0.0");
      expect(result.manifest.tags).toEqual(["research", "multimodal"]);
      expect(result.manifest.allowedTools).toEqual(["Read", "Bash"]);
      expect(result.manifest.inputModes).toEqual(["text", "image"]);
      expect(result.manifest.outputModes).toEqual(["markdown"]);
      expect(result.manifest.mcpServers).toEqual(["filesystem"]);
      expect(result.manifest.providers).toEqual(["openai"]);
      expect(result.manifest.compatibility?.surfaces).toEqual(["tui", "ios"]);
    }
  });

  it("falls back to the requested name when SKILL.md has no name", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: { "SKILL.md": "Body without frontmatter." },
    });
    const adapter = makeAdapter({ fetcher });
    const result = await adapter.fetch("requested-name");
    if (result.kind === "ok") {
      expect(result.manifest.name).toBe("requested-name");
    } else {
      throw new Error("expected ok");
    }
  });
});

describe("GitHostSkillAdapter.fetch — failure paths (QB#3)", () => {
  it("returns error/missing_skill_md when SKILL.md is absent", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: { "README.md": "no SKILL.md here" },
    });
    const adapter = makeAdapter({ fetcher });
    const result = await adapter.fetch("nope");
    expect(result.kind).toBe("error");
    if (result.kind === "error") expect(result.reason).toBe("missing_skill_md");
  });

  it("returns error/network_error on fetcher failure", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: false,
      files: {},
      reason: "network_error",
      detail: "ECONNREFUSED",
    });
    const adapter = makeAdapter({ fetcher });
    const result = await adapter.fetch("anything");
    expect(result.kind).toBe("error");
    if (result.kind === "error") {
      expect(result.reason).toBe("network_error");
      expect(result.detail).toBe("ECONNREFUSED");
    }
  });

  it("returns error/rate_limited when fetcher signals it", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: false,
      files: {},
      reason: "rate_limited",
    });
    const adapter = makeAdapter({ fetcher });
    const result = await adapter.fetch("x");
    if (result.kind === "error") expect(result.reason).toBe("rate_limited");
  });
});

describe("GitHostSkillAdapter — trust level resolution", () => {
  it("returns trusted when lock file entry hash matches", async () => {
    const files = { "SKILL.md": "---\nname: locked\ndescription: pinned\n---\n" };
    const expectedHash = computeManifestHash(files);
    const fetcher: GitHostFetcher = async () => ({ success: true, files });
    const adapter = makeAdapter({
      fetcher,
      lockFile: {
        version: 1,
        entries: {
          locked: {
            hash: expectedHash,
            source: { host: "github.com", repo: "x/y", path: null, ref: null },
            fetchedAt: FIXED_NOW,
            trustLevel: "trusted",
          },
        },
      },
    });
    const result = await adapter.fetch("locked");
    if (result.kind === "ok") expect(result.manifest.trustLevel).toBe("trusted");
  });

  it("returns trusted when source repo is in trustedRepos", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: { "SKILL.md": "---\nname: trusted-by-repo\n---\n" },
    });
    const adapter = makeAdapter({
      fetcher,
      trustedRepos: ["github.com/wotann/skills"],
    });
    const result = await adapter.fetch("trusted-by-repo");
    if (result.kind === "ok") expect(result.manifest.trustLevel).toBe("trusted");
  });

  it("returns community otherwise", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: { "SKILL.md": "---\nname: anon\n---\n" },
    });
    const adapter = makeAdapter({ fetcher });
    const result = await adapter.fetch("anon");
    if (result.kind === "ok") expect(result.manifest.trustLevel).toBe("community");
  });
});

describe("GitHostSkillAdapter — audit sink", () => {
  it("calls audit.recordFetch on success", async () => {
    const calls: unknown[] = [];
    const audit: AuditSink = { recordFetch: (input) => calls.push(input) };
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: { "SKILL.md": "---\nname: audited\n---\n" },
    });
    const adapter = makeAdapter({ fetcher, audit });
    await adapter.fetch("audited");
    expect(calls).toHaveLength(1);
  });

  it("calls audit.recordFetch on failure with reason", async () => {
    const calls: { success: boolean; reason: string | null }[] = [];
    const audit: AuditSink = {
      recordFetch: (input) => calls.push({ success: input.success, reason: input.reason }),
    };
    const fetcher: GitHostFetcher = async () => ({
      success: false,
      files: {},
      reason: "not_found",
    });
    const adapter = makeAdapter({ fetcher, audit });
    await adapter.fetch("missing");
    expect(calls).toEqual([{ success: false, reason: "not_found" }]);
  });
});

describe("GitHostSkillAdapter — QB#1 vendor neutrality", () => {
  it("works with non-GitHub hosts when fetcher is provided", async () => {
    const seen: string[] = [];
    const fetcher: GitHostFetcher = async ({ host }) => {
      seen.push(host);
      return {
        success: true,
        files: { "SKILL.md": "---\nname: gitlab-skill\n---\n" },
      };
    };
    const adapter = makeAdapter({
      fetcher,
      defaultRef: {
        host: "gitlab.com",
        repo: "team/skills",
        path: "skills",
        ref: "main",
      },
    });
    const result = await adapter.fetch("gitlab-skill");
    expect(seen).toEqual(["gitlab.com"]);
    expect(result.kind).toBe("ok");
  });
});

describe("parseLockFile + serializeLockFile", () => {
  it("round-trips a valid lock file", () => {
    const lock: SkillLockFile = {
      version: 1,
      entries: {
        b: {
          hash: "abc",
          source: { host: "github.com", repo: "x/y", path: null, ref: null },
          fetchedAt: FIXED_NOW,
          trustLevel: "trusted",
        },
        a: {
          hash: "def",
          source: { host: "github.com", repo: "x/z", path: null, ref: null },
          fetchedAt: FIXED_NOW,
          trustLevel: "community",
        },
      },
    };
    const serialized = serializeLockFile(lock);
    const parsed = parseLockFile(serialized);
    expect(parsed).toEqual(lock);
    // Stable key ordering: "a" before "b" in serialized output.
    expect(serialized.indexOf('"a"')).toBeLessThan(serialized.indexOf('"b"'));
  });

  it("returns empty default on malformed JSON", () => {
    expect(parseLockFile("{not valid json}")).toEqual({ version: 1, entries: {} });
    expect(parseLockFile("[]")).toEqual({ version: 1, entries: {} });
    expect(parseLockFile('{"version": 99}')).toEqual({ version: 1, entries: {} });
  });
});

describe("buildGhCliFetcher — vendor scoping", () => {
  it("returns unsupported_host for non-github hosts", async () => {
    const fakeExec = async () => ({ exitCode: 0, stdout: "[]", stderr: "" });
    const fetcher = buildGhCliFetcher(fakeExec);
    const result = await fetcher({
      host: "gitlab.com",
      repo: "x/y",
      path: "skills",
      ref: null,
    });
    expect(result.success).toBe(false);
    expect(result.reason).toBe("unsupported_host");
  });

  it("flags rate_limited when stderr mentions rate limit", async () => {
    const fakeExec = async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "API rate limit exceeded for user",
    });
    const fetcher = buildGhCliFetcher(fakeExec);
    const result = await fetcher({
      host: "github.com",
      repo: "x/y",
      path: "skills",
      ref: null,
    });
    expect(result.reason).toBe("rate_limited");
  });

  it("returns network_error on other gh failures", async () => {
    const fakeExec = async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "gh: command not found",
    });
    const fetcher = buildGhCliFetcher(fakeExec);
    const result = await fetcher({
      host: "github.com",
      repo: "x/y",
      path: "skills",
      ref: null,
    });
    expect(result.reason).toBe("network_error");
  });

  it("returns parse_error on malformed JSON", async () => {
    const fakeExec = async () => ({
      exitCode: 0,
      stdout: "<<not json>>",
      stderr: "",
    });
    const fetcher = buildGhCliFetcher(fakeExec);
    const result = await fetcher({
      host: "github.com",
      repo: "x/y",
      path: "skills",
      ref: null,
    });
    expect(result.reason).toBe("parse_error");
  });
});

describe("QB#7 — adapter instances do not share state", () => {
  it("two adapters with different lock files give different trust levels", async () => {
    const files = { "SKILL.md": "---\nname: shared\n---\n" };
    const hash = computeManifestHash(files);
    const fetcher: GitHostFetcher = async () => ({ success: true, files });
    const adapterA = makeAdapter({
      fetcher,
      lockFile: {
        version: 1,
        entries: {
          shared: {
            hash,
            source: { host: "github.com", repo: "x/y", path: null, ref: null },
            fetchedAt: FIXED_NOW,
            trustLevel: "trusted",
          },
        },
      },
    });
    const adapterB = makeAdapter({ fetcher });
    const a = await adapterA.fetch("shared");
    const b = await adapterB.fetch("shared");
    if (a.kind === "ok") expect(a.manifest.trustLevel).toBe("trusted");
    if (b.kind === "ok") expect(b.manifest.trustLevel).toBe("community");
  });
});
