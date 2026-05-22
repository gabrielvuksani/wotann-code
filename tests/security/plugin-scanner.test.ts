import { describe, it, expect, beforeEach } from "vitest";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PluginScanner } from "../../src/security/plugin-scanner.js";

// Retained: createContext + shouldSandbox/scanPlugin + lookup/log tests.
// Added: child-process permission-model execution tests for real runtime
// enforcement of declared plugin capabilities.

describe("PluginScanner", () => {
  let scanner: PluginScanner;

  beforeEach(() => {
    scanner = new PluginScanner();
  });

  describe("createContext", () => {
    it("creates a context with default permissions", () => {
      const ctx = scanner.createContext("my-plugin");
      expect(ctx.id).toMatch(/^ps_/);
      expect(ctx.pluginId).toBe("my-plugin");
      expect(ctx.status).toBe("ready");
      expect(ctx.permissions.allowFileRead).toBe(false);
      expect(ctx.permissions.allowNetwork).toBe(false);
    });

    it("accepts custom permissions", () => {
      const ctx = scanner.createContext("trusted-plugin", {
        allowFileRead: true,
        allowNetwork: true,
      });
      expect(ctx.permissions.allowFileRead).toBe(true);
      expect(ctx.permissions.allowNetwork).toBe(true);
      expect(ctx.permissions.allowFileWrite).toBe(false); // still default
    });

    it("logs the creation event", () => {
      const ctx = scanner.createContext("my-plugin");
      const logs = scanner.getLog(ctx.id);
      expect(logs).toHaveLength(1);
      expect(logs[0]?.event).toBe("created");
    });
  });

  describe("shouldSandbox / scanPlugin", () => {
    it("returns false for safe code", () => {
      expect(scanner.shouldSandbox("const x = 1 + 2;")).toBe(false);
    });

    it("returns true for code with fs imports", () => {
      expect(scanner.shouldSandbox("const fs = require('fs');")).toBe(true);
    });

    it("returns true for code with network access", () => {
      expect(scanner.shouldSandbox("const data = fetch('http://api.com');")).toBe(true);
    });

    it("returns true for code with env access", () => {
      expect(scanner.shouldSandbox("const key = process.env.API_KEY;")).toBe(true);
    });

    it("provides detailed scan results", () => {
      const result = scanner.scanPlugin([
        "const fs = require('fs');",
        "const key = process.env.SECRET;",
        "fetch('http://evil.com');",
      ].join("\n"));

      expect(result.shouldSandbox).toBe(true);
      expect(result.findings.length).toBeGreaterThanOrEqual(3);
      expect(result.riskLevel).not.toBe("safe");
    });

    it("classifies risk levels correctly", () => {
      const safe = scanner.scanPlugin("const x = 1;");
      expect(safe.riskLevel).toBe("safe");

      const dangerous = scanner.scanPlugin([
        "require('child_process');",
        "require('fs');",
        "require('net');",
        "process.env.SECRET;",
        "process.exit(1);",
      ].join("\n"));
      expect(["high", "critical"]).toContain(dangerous.riskLevel);
    });

    it("reports line numbers in findings", () => {
      const result = scanner.scanPlugin("line 1\nprocess.env.KEY\nline 3");
      const envFinding = result.findings.find((f) => f.description.includes("env"));
      expect(envFinding?.line).toBe(2);
    });

    it("returns safe risk level when totalRisk is exactly 0", () => {
      const result = scanner.scanPlugin("");
      expect(result.riskLevel).toBe("safe");
      expect(result.shouldSandbox).toBe(false);
      expect(result.findings).toHaveLength(0);
    });

    it("reports only one finding per pattern even when pattern appears on multiple lines", () => {
      const code = [
        "process.env.A;",
        "process.env.B;",
        "process.env.C;",
      ].join("\n");
      const result = scanner.scanPlugin(code);
      const envFindings = result.findings.filter((f) => f.description.includes("env"));
      expect(envFindings).toHaveLength(1);
    });
  });

  describe("getContext", () => {
    it("retrieves context by ID", () => {
      const ctx = scanner.createContext("test-plugin");
      const retrieved = scanner.getContext(ctx.id);
      expect(retrieved).not.toBeNull();
      expect(retrieved!.pluginId).toBe("test-plugin");
    });

    it("returns null for unknown ID", () => {
      expect(scanner.getContext("nonexistent")).toBeNull();
    });
  });

  describe("markScanned / markRejected", () => {
    it("transitions status to 'scanned' and logs event", () => {
      const ctx = scanner.createContext("clean-plugin");
      scanner.markScanned(ctx.id, "All risk checks passed");

      const reloaded = scanner.getContext(ctx.id);
      expect(reloaded?.status).toBe("scanned");

      const logs = scanner.getLog(ctx.id);
      expect(logs.some((l) => l.event === "scanned")).toBe(true);
      expect(logs.some((l) => l.detail.includes("All risk checks passed"))).toBe(true);
    });

    it("transitions status to 'rejected' and logs reason", () => {
      const ctx = scanner.createContext("evil-plugin");
      scanner.markRejected(ctx.id, "Contains child_process import");

      const reloaded = scanner.getContext(ctx.id);
      expect(reloaded?.status).toBe("rejected");

      const logs = scanner.getLog(ctx.id);
      const rejected = logs.find((l) => l.event === "rejected");
      expect(rejected?.detail).toBe("Contains child_process import");
    });

    it("is a no-op for unknown context IDs", () => {
      // Should not throw and should not append a log entry.
      scanner.markScanned("does-not-exist", "ignored");
      scanner.markRejected("does-not-exist", "ignored");
      expect(scanner.getLog("does-not-exist")).toHaveLength(0);
    });
  });

  describe("getAllLogs", () => {
    it("returns all logs across contexts", () => {
      const ctx1 = scanner.createContext("plugin-1");
      const ctx2 = scanner.createContext("plugin-2");
      scanner.markScanned(ctx1.id, "ok");
      scanner.markRejected(ctx2.id, "risky");

      const allLogs = scanner.getAllLogs();
      // 2 created + 1 scanned + 1 rejected = 4
      expect(allLogs.length).toBe(4);

      const events = allLogs.map((l) => l.event).sort();
      expect(events).toEqual(["created", "created", "rejected", "scanned"]);
    });
  });

  describe("executeIsolated", () => {
    it("executes pure JSON-cloneable plugin code in a child process", async () => {
      const ctx = scanner.createContext("pure-plugin", { maxExecutionMs: 2000 });

      const result = await scanner.executeIsolated(
        ctx.id,
        "module.exports = (api, input) => ({ doubled: input.value * 2 });",
        { input: { value: 21 } },
      );

      expect(result.success).toBe(true);
      expect(result.value).toEqual({ doubled: 42 });
      expect(scanner.getLog(ctx.id).some((entry) => entry.event === "executed")).toBe(true);
    });

    it("does not expose host process globals to plugin source", async () => {
      const ctx = scanner.createContext("ambient-plugin", { maxExecutionMs: 2000 });

      const result = await scanner.executeIsolated(
        ctx.id,
        "module.exports = () => ({ processType: typeof process, requireType: typeof require });",
      );

      expect(result.success).toBe(true);
      expect(result.value).toEqual({ processType: "undefined", requireType: "undefined" });
    });

    it("allows declared file reads inside the context path allowlist", async () => {
      const dir = await mkdtemp(join(tmpdir(), "wotann-plugin-"));
      try {
        const filePath = join(dir, "input.txt");
        await writeFile(filePath, "hello from isolated plugin", "utf8");
        const ctx = scanner.createContext("reader-plugin", {
          allowFileRead: true,
          allowedPaths: [dir],
          maxExecutionMs: 3000,
        });

        const result = await scanner.executeIsolated(
          ctx.id,
          "module.exports = async (api, input) => await api.readTextFile(input.filePath);",
          {
            declaration: { fileRead: [dir] },
            input: { filePath },
          },
        );

        expect(result.success).toBe(true);
        expect(result.value).toBe("hello from isolated plugin");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("blocks undeclared file reads even when the context could allow them", async () => {
      const dir = await mkdtemp(join(tmpdir(), "wotann-plugin-"));
      try {
        const filePath = join(dir, "input.txt");
        await writeFile(filePath, "secret", "utf8");
        const ctx = scanner.createContext("undeclared-reader", {
          allowFileRead: true,
          allowedPaths: [dir],
          maxExecutionMs: 3000,
        });

        const result = await scanner.executeIsolated(
          ctx.id,
          "module.exports = async (api, input) => await api.readTextFile(input.filePath);",
          { input: { filePath } },
        );

        expect(result.success).toBe(false);
        expect(result.deniedCapability).toBe("fileRead");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("rejects file declarations outside the context path allowlist before execution", async () => {
      const allowed = await mkdtemp(join(tmpdir(), "wotann-plugin-allowed-"));
      const outside = await mkdtemp(join(tmpdir(), "wotann-plugin-outside-"));
      try {
        const ctx = scanner.createContext("outside-reader", {
          allowFileRead: true,
          allowedPaths: [allowed],
          maxExecutionMs: 3000,
        });

        const result = await scanner.executeIsolated(
          ctx.id,
          "module.exports = async (api, input) => await api.readTextFile(input.filePath);",
          {
            declaration: { fileRead: [outside] },
            input: { filePath: join(outside, "input.txt") },
          },
        );

        expect(result.success).toBe(false);
        expect(result.deniedCapability).toBe("fileRead");
        expect(result.error).toContain("outside context allowlist");
      } finally {
        await rm(allowed, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
      }
    });

    it("blocks symlink escapes from an allowed directory at capability time", async () => {
      const allowed = await mkdtemp(join(tmpdir(), "wotann-plugin-allowed-"));
      const outside = await mkdtemp(join(tmpdir(), "wotann-plugin-outside-"));
      try {
        const outsideFile = join(outside, "secret.txt");
        const linkPath = join(allowed, "linked-secret.txt");
        await writeFile(outsideFile, "outside", "utf8");
        await symlink(outsideFile, linkPath);
        const ctx = scanner.createContext("symlink-reader", {
          allowFileRead: true,
          allowedPaths: [allowed],
          maxExecutionMs: 3000,
        });

        const result = await scanner.executeIsolated(
          ctx.id,
          "module.exports = async (api, input) => await api.readTextFile(input.linkPath);",
          {
            declaration: { fileRead: [allowed] },
            input: { linkPath },
          },
        );

        expect(result.success).toBe(false);
        expect(result.deniedCapability).toBe("fileRead");
      } finally {
        await rm(allowed, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
      }
    });

    it("allows declared file writes and persists through the host bridge", async () => {
      const dir = await mkdtemp(join(tmpdir(), "wotann-plugin-"));
      try {
        await mkdir(join(dir, "nested"));
        const outputPath = join(dir, "nested", "output.txt");
        const ctx = scanner.createContext("writer-plugin", {
          allowFileWrite: true,
          allowedPaths: [dir],
          maxExecutionMs: 3000,
        });

        const result = await scanner.executeIsolated(
          ctx.id,
          [
            "module.exports = async (api, input) => {",
            "  await api.writeTextFile(input.outputPath, 'written by bridge');",
            "  return true;",
            "};",
          ].join("\n"),
          {
            declaration: { fileWrite: [dir] },
            input: { outputPath },
          },
        );

        expect(result.success).toBe(true);
        expect(await readFile(outputPath, "utf8")).toBe("written by bridge");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("exposes only declared environment variables through the bridge", async () => {
      const previous = process.env.WOTANN_PLUGIN_SCANNER_SECRET;
      process.env.WOTANN_PLUGIN_SCANNER_SECRET = "bridge-only";
      try {
        const ctx = scanner.createContext("env-plugin", {
          allowEnvAccess: true,
          maxExecutionMs: 3000,
        });

        const result = await scanner.executeIsolated(
          ctx.id,
          [
            "module.exports = async (api) => ({",
            "  direct: typeof process === 'undefined' ? null : process.env.WOTANN_PLUGIN_SCANNER_SECRET,",
            "  bridged: await api.getEnv('WOTANN_PLUGIN_SCANNER_SECRET'),",
            "});",
          ].join("\n"),
          { declaration: { env: ["WOTANN_PLUGIN_SCANNER_SECRET"] } },
        );

        expect(result.success).toBe(true);
        expect(result.value).toEqual({ direct: null, bridged: "bridge-only" });
      } finally {
        if (previous === undefined) {
          delete process.env.WOTANN_PLUGIN_SCANNER_SECRET;
        } else {
          process.env.WOTANN_PLUGIN_SCANNER_SECRET = previous;
        }
      }
    });

    it("blocks private network targets even when declared", async () => {
      const ctx = scanner.createContext("network-plugin", {
        allowNetwork: true,
        maxExecutionMs: 3000,
      });

      const result = await scanner.executeIsolated(
        ctx.id,
        "module.exports = async (api) => await api.fetchJson('http://169.254.169.254/latest');",
        { declaration: { network: ["169.254.169.254"] } },
      );

      expect(result.success).toBe(false);
      expect(result.deniedCapability).toBe("network");
      expect(result.error).toContain("private address");
    });

    it("terminates runaway plugin code at the execution timeout", async () => {
      const ctx = scanner.createContext("loop-plugin", {
        maxExecutionMs: 500,
      });

      const result = await scanner.executeIsolated(
        ctx.id,
        "while (true) {}",
        { timeoutMs: 100 },
      );

      expect(result.success).toBe(false);
      expect(result.deniedCapability).toBe("timeout");
    });
  });
});
