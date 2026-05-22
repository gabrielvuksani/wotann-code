import { describe, expect, it } from "vitest";
import { parseMarketplaceManifest, pluginGitSource } from "../../src/marketplace/manifest.js";

describe("marketplace manifest", () => {
  it("parses plugin source metadata from marketplace.json", () => {
    const manifest = parseMarketplaceManifest(
      JSON.stringify({
        version: "1.0.0",
        lastUpdated: "2026-05-18T00:00:00.000Z",
        plugins: [
          {
            id: "git-plugin",
            name: "Git Plugin",
            description: "Plugin from a git subdirectory",
            version: "2.0.0",
            author: { name: "WOTANN" },
            tags: ["agent"],
            source: "owner/repo",
            "git-subdir": "plugins/git-plugin",
            ref: "v2.0.0",
          },
          {
            id: "zip-plugin",
            name: "Zip Plugin",
            zip: "https://example.com/plugin.zip",
          },
        ],
        skills: [],
      }),
    );

    expect(manifest).not.toBeNull();
    expect(manifest!.plugins[0]).toMatchObject({
      id: "git-plugin",
      source: "owner/repo",
      gitSubdir: "plugins/git-plugin",
      ref: "v2.0.0",
    });
    expect(manifest!.plugins[1]).toMatchObject({
      id: "zip-plugin",
      zip: "https://example.com/plugin.zip",
      installCommand: "wotann plugins install https://example.com/plugin.zip",
    });
  });

  it("maps manifest git ref and subdir into the git marketplace fetch source", () => {
    const manifest = parseMarketplaceManifest(
      JSON.stringify({
        version: "1.0.0",
        plugins: [
          {
            id: "git-plugin",
            name: "Git Plugin",
            source: "owner/repo",
            "git-subdir": "plugins/git-plugin",
            sha: "abc1234",
          },
        ],
        skills: [],
      }),
    );

    expect(manifest).not.toBeNull();
    const source = pluginGitSource(manifest!.plugins[0]!);
    expect("error" in source).toBe(false);
    if ("error" in source) return;
    expect(source).toEqual({
      owner: "owner",
      repo: "repo",
      ref: "abc1234",
      sparsePaths: ["plugins/git-plugin"],
    });
  });
});
