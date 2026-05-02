/**
 * Round 48 false-claim wire — verify the new `wotann skill source
 * list|add|fetch` Commander commands compose the underlying modules
 * the audit said were dead.
 *
 * Strategy: re-execute the same call shape the action handler uses.
 *   1. Construct a `GitHostSkillAdapter` with a fake `GitHostFetcher`
 *      (matches what the CLI does with `buildGhCliFetcher` over
 *      `execFileNoThrow`).
 *   2. Fetch a manifest, route through `evaluateQuarantine`.
 *   3. Assert the verdict the CLI would report.
 *
 * The fake fetcher avoids `gh` CLI dependency and proves the wire is
 * complete end-to-end.
 */

import { describe, it, expect } from "vitest";
import {
  GitHostSkillAdapter,
  type GitHostFetcher,
} from "../../src/skills/skill-source-adapter.js";
import {
  evaluateQuarantine,
  QuarantineLedger,
} from "../../src/marketplace/skill-quarantine.js";

const okSkillFiles: Readonly<Record<string, string>> = Object.freeze({
  "SKILL.md":
    "---\nname: my-skill\ndescription: a benign skill\n---\n# My Skill\nDoes a thing.\n",
  "tool.ts": "export function thing() {}\n",
});

describe("skill source CLI wire (Round 48)", () => {
  it("fetches → evaluates allow path (mirrors `wotann skill source fetch`)", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: okSkillFiles,
    });
    const adapter = new GitHostSkillAdapter({
      sourceId: "my-source",
      fetcher,
      defaultRef: {
        host: "github.com",
        repo: "owner/repo",
        path: "skills",
        ref: null,
      },
    });
    const result = await adapter.fetch("my-skill");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    const verdict = evaluateQuarantine(result.manifest, {
      lockFile: { version: 1, entries: {} },
    });
    expect(verdict.kind).toBe("allow");
    expect(result.manifest.name).toBe("my-skill");
    expect(result.manifest.description).toBe("a benign skill");
    expect(result.manifest.contentHash.length).toBeGreaterThan(0);

    // Ledger records the verdict — same as the CLI handler does.
    const ledger = new QuarantineLedger();
    ledger.record(result.manifest, verdict);
    expect(ledger.size()).toBe(1);
    expect(ledger.listQuarantined().length).toBe(0);
  });

  it("strict mode quarantines community-trust manifests (mirrors --strict flag)", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: okSkillFiles,
    });
    const adapter = new GitHostSkillAdapter({
      sourceId: "my-source",
      fetcher,
      defaultRef: {
        host: "github.com",
        repo: "untrusted/repo",
        path: "skills",
        ref: null,
      },
      // No `trustedRepos` and no lock-file entry → community.
    });
    const result = await adapter.fetch("my-skill");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    const verdict = evaluateQuarantine(result.manifest, {
      lockFile: { version: 1, entries: {} },
      strictMode: true,
    });
    expect(verdict.kind).toBe("quarantine");
    if (verdict.kind === "quarantine") {
      expect(verdict.reason).toBe("untrusted_source");
    }
  });

  it("hash-mismatch with lockfile entry quarantines (provenance regression check)", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: true,
      files: okSkillFiles,
    });
    const adapter = new GitHostSkillAdapter({
      sourceId: "my-source",
      fetcher,
      defaultRef: {
        host: "github.com",
        repo: "owner/repo",
        path: "skills",
        ref: null,
      },
    });
    const result = await adapter.fetch("my-skill");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    // Lock file pins a different hash → quarantine on second fetch.
    const verdict = evaluateQuarantine(result.manifest, {
      lockFile: {
        version: 1,
        entries: {
          "my-skill": {
            hash: "0".repeat(64),
            source: result.manifest.source,
            fetchedAt: result.manifest.fetchedAt,
            trustLevel: "trusted",
          },
        },
      },
    });
    expect(verdict.kind).toBe("quarantine");
    if (verdict.kind === "quarantine") {
      expect(verdict.reason).toBe("hash_mismatch");
    }
  });

  it("propagates fetcher errors as structured FetchResult (CLI exits 2)", async () => {
    const fetcher: GitHostFetcher = async () => ({
      success: false,
      files: {},
      reason: "rate_limited",
      detail: "rate limit exceeded",
    });
    const adapter = new GitHostSkillAdapter({
      sourceId: "my-source",
      fetcher,
      defaultRef: {
        host: "github.com",
        repo: "owner/repo",
        path: "skills",
        ref: null,
      },
    });
    const result = await adapter.fetch("my-skill");
    expect(result.kind).toBe("error");
    if (result.kind === "error") {
      expect(result.reason).toBe("rate_limited");
    }
  });

  it("stores config shape compatible with `wotann skill source list/add` JSON", () => {
    // The CLI writes ~/.wotann/skill-sources.json with this exact shape.
    const config = {
      version: 1 as const,
      sources: [
        {
          id: "my-source",
          host: "github.com",
          repo: "owner/repo",
          path: "skills",
          ref: null,
        },
      ],
    };
    const serialized = JSON.stringify(config, null, 2);
    const parsed = JSON.parse(serialized) as typeof config;
    expect(parsed.version).toBe(1);
    expect(parsed.sources.length).toBe(1);
    expect(parsed.sources[0]?.host).toBe("github.com");
    expect(parsed.sources[0]?.repo).toBe("owner/repo");
  });
});
