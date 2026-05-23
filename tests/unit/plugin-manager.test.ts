import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { PluginManager, validateZipEntries } from "../../src/plugins/manager.js";

describe("PluginManager", () => {
  it("installs a local npm-style plugin directory", () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "wotann-plugin-source-"));
    const pluginsDir = mkdtempSync(join(tmpdir(), "wotann-plugin-target-"));

    try {
      mkdirSync(join(sourceDir, "dist"), { recursive: true });
      writeFileSync(join(sourceDir, "package.json"), JSON.stringify({
        name: "@wotann/example-plugin",
        version: "1.2.3",
      }, null, 2));
      writeFileSync(join(sourceDir, "dist", "index.js"), "export const plugin = true;\n");

      const manager = new PluginManager(pluginsDir);
      const installed = manager.install(sourceDir);

      expect(installed.name).toBe("@wotann/example-plugin");
      expect(existsSync(installed.path)).toBe(true);
      expect(manager.listInstalled()).toHaveLength(1);
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(pluginsDir, { recursive: true, force: true });
    }
  });

  it("loads installed plugin hooks and panels", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "wotann-plugin-source-"));
    const pluginsDir = mkdtempSync(join(tmpdir(), "wotann-plugin-target-"));

    try {
      mkdirSync(join(sourceDir, "dist"), { recursive: true });
      writeFileSync(join(sourceDir, "package.json"), JSON.stringify({
        name: "@wotann/runtime-plugin",
        version: "0.1.0",
        main: "dist/index.js",
        wotann: { panels: ["review"] },
      }, null, 2));
      writeFileSync(join(sourceDir, "dist", "index.js"), [
        "export const wotannPlugin = {",
        "  hooks: [{",
        "    name: 'PluginHook',",
        "    event: 'SessionStart',",
        "    profile: 'standard',",
        "    handler() { return { action: 'allow' }; }",
        "  }],",
        "  panels: ['review']",
        "};",
      ].join("\n"));

      const manager = new PluginManager(pluginsDir);
      manager.install(sourceDir);
      const loaded = await manager.loadInstalled();

      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.hooks[0]?.name).toBe("PluginHook");
      expect(loaded[0]?.panels).toContain("review");
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(pluginsDir, { recursive: true, force: true });
    }
  });

  it("loads manifest-first service plugins without auto-spawning commands", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "wotann-plugin-source-"));
    const pluginsDir = mkdtempSync(join(tmpdir(), "wotann-plugin-target-"));

    try {
      writeFileSync(join(sourceDir, "wotann.service.json"), JSON.stringify({
        schemaVersion: 1,
        id: "local-search-service",
        name: "Local Search Service",
        version: "2.0.0",
        command: "node",
        args: ["server.js"],
        transport: "stdio",
        capabilities: ["search"],
      }, null, 2));
      writeFileSync(join(sourceDir, "server.js"), "process.exit(42);\n");

      const manager = new PluginManager(pluginsDir);
      const installed = manager.install(sourceDir);
      const loaded = await manager.loadInstalled();

      expect(installed.name).toBe("local-search-service");
      expect(installed.version).toBe("2.0.0");
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.serviceManifest).toMatchObject({
        id: "local-search-service",
        command: "node",
        args: ["server.js"],
        transport: "stdio",
        capabilities: ["search"],
      });
      expect(loaded[0]?.hooks).toEqual([]);
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(pluginsDir, { recursive: true, force: true });
    }
  });

  it("keeps package hooks when an optional service manifest is invalid", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "wotann-plugin-source-"));
    const pluginsDir = mkdtempSync(join(tmpdir(), "wotann-plugin-target-"));

    try {
      mkdirSync(join(sourceDir, "dist"), { recursive: true });
      writeFileSync(join(sourceDir, "wotann.service.json"), "{not-json");
      writeFileSync(join(sourceDir, "package.json"), JSON.stringify({
        name: "hook-plugin",
        version: "1.0.0",
        main: "dist/index.js",
      }, null, 2));
      writeFileSync(join(sourceDir, "dist", "index.js"), [
        "export default {",
        "  hooks: [{",
        "    name: 'FallbackHook',",
        "    event: 'SessionStart',",
        "    profile: 'minimal',",
        "    handler() { return { action: 'allow' }; }",
        "  }]",
        "};",
      ].join("\n"));

      const manager = new PluginManager(pluginsDir);
      manager.install(sourceDir);
      const loaded = await manager.loadInstalled();

      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.hooks[0]?.name).toBe("FallbackHook");
      expect(loaded[0]?.serviceManifest).toBeUndefined();
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(pluginsDir, { recursive: true, force: true });
    }
  });

  it("rejects zip entries that escape the plugin root", () => {
    expect(validateZipEntries(["plugin/package.json", "plugin/dist/index.js"])).toEqual({
      ok: true,
    });
    expect(validateZipEntries(["../evil/package.json"])).toMatchObject({
      ok: false,
    });
    expect(validateZipEntries(["/tmp/evil.js"])).toMatchObject({
      ok: false,
    });
    expect(validateZipEntries(["C:\\temp\\evil.js"])).toMatchObject({
      ok: false,
    });
  });

  it("installs a zip-packaged plugin directory", () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "wotann-plugin-zip-source-"));
    const zipWorkDir = mkdtempSync(join(tmpdir(), "wotann-plugin-zip-work-"));
    const pluginsDir = mkdtempSync(join(tmpdir(), "wotann-plugin-target-"));

    try {
      mkdirSync(join(sourceDir, "dist"), { recursive: true });
      writeFileSync(join(sourceDir, "package.json"), JSON.stringify({
        name: "zip-plugin",
        version: "1.0.1",
        main: "dist/index.js",
      }, null, 2));
      writeFileSync(join(sourceDir, "dist", "index.js"), "export default { hooks: [] };\n");

      const zipPath = join(zipWorkDir, "zip-plugin.zip");
      execFileSync("zip", ["-qr", zipPath, "."], { cwd: sourceDir, stdio: "ignore" });

      const manager = new PluginManager(pluginsDir);
      const installed = manager.install(zipPath);

      expect(installed.name).toBe("zip-plugin");
      expect(installed.version).toBe("1.0.1");
      expect(existsSync(join(installed.path, "package.json"))).toBe(true);
      expect(manager.listInstalled()[0]?.source).toBe(zipPath);
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(zipWorkDir, { recursive: true, force: true });
      rmSync(pluginsDir, { recursive: true, force: true });
    }
  });
});
