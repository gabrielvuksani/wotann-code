import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockedServers,
  checkServer,
  checkServers,
  classifySeverity,
  extractPackage,
  formatReport,
  preflight,
  stripVersionSpec,
  warningServers,
  type OsvVulnerability,
} from "../../src/security/osv-check.js";

describe("osv-check / extractPackage", () => {
  it("extracts an unscoped npm package from npx -y form", () => {
    expect(
      extractPackage({ command: "npx", args: ["-y", "server-filesystem"] }),
    ).toEqual({ ecosystem: "npm", name: "server-filesystem" });
  });

  it("extracts a scoped npm package from npx -y form", () => {
    expect(
      extractPackage({
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem"],
      }),
    ).toEqual({
      ecosystem: "npm",
      name: "@modelcontextprotocol/server-filesystem",
    });
  });

  it("extracts via --package= flag form", () => {
    expect(
      extractPackage({
        command: "npx",
        args: ["--package=cool-mcp", "cli", "--port", "1234"],
      }),
    ).toEqual({ ecosystem: "npm", name: "cool-mcp" });
  });

  it("extracts via --package <name> flag form", () => {
    expect(
      extractPackage({
        command: "npx",
        args: ["--package", "cool-mcp", "cli"],
      }),
    ).toEqual({ ecosystem: "npm", name: "cool-mcp" });
  });

  it("strips version specifier from npm scoped name", () => {
    expect(
      extractPackage({
        command: "npx",
        args: ["-y", "@scope/foo@1.2.3"],
      }),
    ).toEqual({ ecosystem: "npm", name: "@scope/foo" });
  });

  it("strips version specifier from npm unscoped name", () => {
    expect(
      extractPackage({ command: "npx", args: ["-y", "foo@^2.0.0"] }),
    ).toEqual({ ecosystem: "npm", name: "foo" });
  });

  it("treats bunx the same as npx", () => {
    expect(
      extractPackage({ command: "bunx", args: ["-y", "@scope/pkg"] }),
    ).toEqual({ ecosystem: "npm", name: "@scope/pkg" });
  });

  it("extracts a PyPI package from uvx", () => {
    expect(
      extractPackage({ command: "uvx", args: ["mcp-server-fs"] }),
    ).toEqual({ ecosystem: "PyPI", name: "mcp-server-fs" });
  });

  it("handles pip install form", () => {
    expect(
      extractPackage({ command: "pip", args: ["install", "mcp-pkg==1.0.2"] }),
    ).toEqual({ ecosystem: "PyPI", name: "mcp-pkg" });
  });

  it("returns null for local script invocations", () => {
    expect(
      extractPackage({ command: "node", args: ["./server.js"] }),
    ).toBeNull();
    expect(
      extractPackage({ command: "npx", args: ["-y", "./local.js"] }),
    ).toBeNull();
  });

  it("returns null for unknown runners", () => {
    expect(extractPackage({ command: "myserver", args: [] })).toBeNull();
  });

  it("handles full path runners (e.g. /usr/local/bin/npx)", () => {
    expect(
      extractPackage({
        command: "/usr/local/bin/npx",
        args: ["-y", "@scope/pkg"],
      }),
    ).toEqual({ ecosystem: "npm", name: "@scope/pkg" });
  });
});

describe("osv-check / stripVersionSpec", () => {
  it("preserves scope on @scope/name", () => {
    expect(stripVersionSpec("@scope/name")).toBe("@scope/name");
  });

  it("strips trailing version on scoped name", () => {
    expect(stripVersionSpec("@scope/name@1.0.0")).toBe("@scope/name");
  });

  it("strips python version operators", () => {
    expect(stripVersionSpec("foo==1.0")).toBe("foo");
    expect(stripVersionSpec("foo>=2.0")).toBe("foo");
    expect(stripVersionSpec("foo<3,!=2.5")).toBe("foo");
    expect(stripVersionSpec("foo~=1.0")).toBe("foo");
  });
});

describe("osv-check / classifySeverity", () => {
  it("ranks MAL- ids as critical", () => {
    expect(classifySeverity({ id: "MAL-2024-1234" })).toBe("critical");
  });

  it("ranks MALICIOUS db_specific severity as critical", () => {
    expect(
      classifySeverity({
        id: "GHSA-xxxx",
        database_specific: { severity: "MALICIOUS" },
      }),
    ).toBe("critical");
  });

  it("maps CVSS 9.x → critical", () => {
    expect(
      classifySeverity({
        id: "GHSA-aaaa",
        severity: [{ type: "CVSS_V3", score: "9.5" }],
      }),
    ).toBe("critical");
  });

  it("maps CVSS 7.x → high", () => {
    expect(
      classifySeverity({
        id: "GHSA-bbbb",
        severity: [{ type: "CVSS_V3", score: "7.5" }],
      }),
    ).toBe("high");
  });

  it("maps CVSS 4.x → medium", () => {
    expect(
      classifySeverity({
        id: "GHSA-cccc",
        severity: [{ type: "CVSS_V3", score: "4.0" }],
      }),
    ).toBe("medium");
  });

  it("falls back to db_specific severity when CVSS is missing", () => {
    expect(
      classifySeverity({
        id: "GHSA-eeee",
        database_specific: { severity: "HIGH" },
      }),
    ).toBe("high");
  });

  it("returns none when no severity info present", () => {
    expect(classifySeverity({ id: "GHSA-ffff" })).toBe("none");
  });
});

describe("osv-check / checkServer (mocked fetch)", () => {
  const mockFetch =
    (vulns: OsvVulnerability[]): typeof fetch =>
    async () =>
      new Response(JSON.stringify({ vulns }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

  beforeEach(() => {
    delete process.env["WOTANN_OSV_OFFLINE"];
  });

  it("returns hasMalware=true when MAL- record present", async () => {
    const result = await checkServer(
      { command: "npx", args: ["-y", "evil-pkg"] },
      {
        fetchImpl: mockFetch([
          { id: "MAL-2025-0001", summary: "Confirmed malware" },
        ]),
      },
    );
    expect(result.hasMalware).toBe(true);
    expect(result.highestSeverity).toBe("critical");
    expect(result.packageRef?.name).toBe("evil-pkg");
  });

  it("returns hasMalware=false when only CVE advisories", async () => {
    const result = await checkServer(
      { command: "npx", args: ["-y", "vulnerable-pkg"] },
      {
        fetchImpl: mockFetch([
          {
            id: "GHSA-aaaa",
            severity: [{ type: "CVSS_V3", score: "8.0" }],
          },
        ]),
      },
    );
    expect(result.hasMalware).toBe(false);
    expect(result.highestSeverity).toBe("high");
  });

  it("returns no findings when OSV reply is empty", async () => {
    const result = await checkServer(
      { command: "npx", args: ["-y", "clean-pkg"] },
      { fetchImpl: mockFetch([]) },
    );
    expect(result.hasMalware).toBe(false);
    expect(result.highestSeverity).toBe("none");
    expect(result.error).toBeNull();
  });

  it("skips when WOTANN_OSV_OFFLINE=1", async () => {
    process.env["WOTANN_OSV_OFFLINE"] = "1";
    const fetchSpy = vi.fn();
    const result = await checkServer(
      { command: "npx", args: ["-y", "anything"] },
      { fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(result.skipped?.reason).toMatch(/WOTANN_OSV_OFFLINE/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("skips with reason when runner is unknown", async () => {
    const result = await checkServer(
      { command: "myserver", args: [] },
      { fetchImpl: mockFetch([]) },
    );
    expect(result.skipped?.reason).toMatch(/not a known package runner/);
    expect(result.error).toBeNull();
  });

  it("reports error when network fails", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error("network down");
    };
    const result = await checkServer(
      { command: "npx", args: ["-y", "anything"] },
      { fetchImpl: failingFetch },
    );
    expect(result.error).toBe("network down");
    expect(result.hasMalware).toBe(false);
  });

  it("reports HTTP failure as error", async () => {
    const errFetch: typeof fetch = async () =>
      new Response("rate limit", { status: 429 });
    const result = await checkServer(
      { command: "npx", args: ["-y", "anything"] },
      { fetchImpl: errFetch },
    );
    expect(result.error).toContain("HTTP 429");
  });
});

describe("osv-check / checkServers + reporting", () => {
  const mockFetch =
    (perPackage: Record<string, OsvVulnerability[]>): typeof fetch =>
    async (_url, init) => {
      const body = JSON.parse(String((init as RequestInit).body));
      const name = body.package.name as string;
      const vulns = perPackage[name] ?? [];
      return new Response(JSON.stringify({ vulns }), { status: 200 });
    };

  afterEach(() => {
    delete process.env["WOTANN_OSV_OFFLINE"];
  });

  it("groups results by server name and lists blocked + warning sets", async () => {
    const results = await checkServers(
      [
        { name: "evil", command: "npx", args: ["-y", "evil-pkg"] },
        { name: "shaky", command: "npx", args: ["-y", "shaky-pkg"] },
        { name: "ok", command: "npx", args: ["-y", "clean-pkg"] },
      ],
      {
        fetchImpl: mockFetch({
          "evil-pkg": [{ id: "MAL-2025-1111" }],
          "shaky-pkg": [
            {
              id: "GHSA-shaky",
              severity: [{ type: "CVSS_V3", score: "9.2" }],
            },
          ],
          "clean-pkg": [],
        }),
      },
    );
    expect(blockedServers(results)).toEqual(["evil"]);
    expect(warningServers(results)).toEqual(["shaky"]);
    const report = formatReport(results);
    expect(report).toContain("[MALWARE] evil");
    expect(report).toContain("MAL-2025-1111");
    expect(report).toContain("[CRITICAL] shaky");
  });
});

describe("osv-check / preflight", () => {
  const captureLogger = () => {
    const lines: { level: string; msg: string }[] = [];
    return {
      lines,
      logger: {
        info: (m: string) => lines.push({ level: "info", msg: m }),
        warn: (m: string) => lines.push({ level: "warn", msg: m }),
        error: (m: string) => lines.push({ level: "error", msg: m }),
      },
    };
  };

  const fetchPerPackage =
    (perPackage: Record<string, OsvVulnerability[]>): typeof fetch =>
    async (_url, init) => {
      const body = JSON.parse(String((init as RequestInit).body));
      return new Response(
        JSON.stringify({ vulns: perPackage[body.package.name] ?? [] }),
        { status: 200 },
      );
    };

  beforeEach(() => {
    delete process.env["WOTANN_OSV_OFFLINE"];
  });

  it("returns proceed:true with no servers", async () => {
    const verdict = await preflight([]);
    expect(verdict.proceed).toBe(true);
    expect(verdict.blocked).toEqual([]);
  });

  it("returns proceed:true when skip is set, never calls fetch", async () => {
    const fetchSpy = vi.fn();
    const verdict = await preflight(
      [{ name: "x", command: "npx", args: ["-y", "anything"] }],
      { skip: true, fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(verdict.proceed).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks when malware is found and emits report", async () => {
    const cap = captureLogger();
    const verdict = await preflight(
      [{ name: "evil", command: "npx", args: ["-y", "evil-pkg"] }],
      {
        fetchImpl: fetchPerPackage({ "evil-pkg": [{ id: "MAL-2025-9999" }] }),
        logger: cap.logger,
      },
    );
    expect(verdict.proceed).toBe(false);
    expect(verdict.blocked).toEqual(["evil"]);
    const errMsg = cap.lines.find((l) => l.level === "error" && l.msg.includes("Aborting"));
    expect(errMsg).toBeTruthy();
    expect(cap.lines.some((l) => l.msg.includes("MAL-2025-9999"))).toBe(true);
  });

  it("warns but proceeds on high/critical CVE in default mode", async () => {
    const cap = captureLogger();
    const verdict = await preflight(
      [{ name: "shaky", command: "npx", args: ["-y", "shaky-pkg"] }],
      {
        fetchImpl: fetchPerPackage({
          "shaky-pkg": [
            { id: "GHSA-shaky", severity: [{ type: "CVSS_V3", score: "9.0" }] },
          ],
        }),
        logger: cap.logger,
      },
    );
    expect(verdict.proceed).toBe(true);
    expect(verdict.warnings).toEqual(["shaky"]);
    expect(cap.lines.some((l) => l.level === "warn" && l.msg.includes("warnings"))).toBe(true);
  });

  it("blocks on high/critical CVE in strict mode", async () => {
    const cap = captureLogger();
    const verdict = await preflight(
      [{ name: "shaky", command: "npx", args: ["-y", "shaky-pkg"] }],
      {
        strict: true,
        fetchImpl: fetchPerPackage({
          "shaky-pkg": [
            { id: "GHSA-shaky", severity: [{ type: "CVSS_V3", score: "9.0" }] },
          ],
        }),
        logger: cap.logger,
      },
    );
    expect(verdict.proceed).toBe(false);
    expect(verdict.blocked).toEqual(["shaky"]);
  });

  it("logs unsupported-runner skips at info level without blocking", async () => {
    const cap = captureLogger();
    const verdict = await preflight(
      [{ name: "local", command: "node", args: ["./local.js"] }],
      { fetchImpl: fetchPerPackage({}), logger: cap.logger },
    );
    expect(verdict.proceed).toBe(true);
    expect(cap.lines.some((l) => l.level === "info" && l.msg.includes("[skipped]"))).toBe(true);
  });

  it("does not block when network errors occur", async () => {
    const cap = captureLogger();
    const failingFetch: typeof fetch = async () => {
      throw new Error("net err");
    };
    const verdict = await preflight(
      [{ name: "x", command: "npx", args: ["-y", "anything"] }],
      { fetchImpl: failingFetch, logger: cap.logger },
    );
    expect(verdict.proceed).toBe(true);
    expect(cap.lines.some((l) => l.level === "warn" && l.msg.includes("OSV lookup failed"))).toBe(
      true,
    );
  });
});
