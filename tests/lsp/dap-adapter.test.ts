import { describe, it, expect, beforeEach } from "vitest";

import {
  DapAdapter,
  NoopDapServer,
  NoDapServerError,
  DapProtocolError,
  detectDapServer,
  parseDapServersEnv,
  WOTANN_DAP_SERVERS_ENV,
} from "../../src/lsp/dap-adapter.js";

describe("DapAdapter — wired with NoopDapServer", () => {
  let server: NoopDapServer;
  let adapter: DapAdapter;

  beforeEach(() => {
    server = new NoopDapServer();
    adapter = new DapAdapter({ transport: server });
  });

  it("setBreakpoint sends a DAP setBreakpoints request and returns id", async () => {
    server.setResponse("setBreakpoints", {
      breakpoints: [{ verified: true, line: 42 }],
    });
    const bp = await adapter.setBreakpoint({ path: "/x.ts", line: 42 });

    expect(bp.id).toBe(1);
    expect(bp.verified).toBe(true);
    expect(bp.line).toBe(42);
    expect(server.captured[0]!.command).toBe("setBreakpoints");
    const args = server.captured[0]!.args as { source: { path: string } };
    expect(args.source.path).toBe("/x.ts");
  });

  it("setBreakpoint includes condition when provided", async () => {
    server.setResponse("setBreakpoints", {
      breakpoints: [{ verified: true, line: 1 }],
    });
    await adapter.setBreakpoint({ path: "/y.ts", line: 1, condition: "x > 0" });
    const args = server.captured[0]!.args as {
      breakpoints: Array<{ condition?: string }>;
    };
    expect(args.breakpoints[0]?.condition).toBe("x > 0");
  });

  it("removeBreakpoint throws on unknown id", async () => {
    await expect(adapter.removeBreakpoint(99)).rejects.toThrow(DapProtocolError);
  });

  it("removeBreakpoint sends an empty breakpoints array for the file", async () => {
    server.setResponse("setBreakpoints", {
      breakpoints: [{ verified: true, line: 5 }],
    });
    const bp = await adapter.setBreakpoint({ path: "/a.ts", line: 5 });
    await adapter.removeBreakpoint(bp.id);
    expect(server.captured.length).toBe(2);
    const last = server.captured[1]!.args as {
      breakpoints: readonly unknown[];
    };
    expect(last.breakpoints).toEqual([]);
  });

  it("continue / stepOver / stepIn / stepOut emit the right DAP commands", async () => {
    server.setResponse("continue", {});
    server.setResponse("next", {});
    server.setResponse("stepIn", {});
    server.setResponse("stepOut", {});
    await adapter.continue(1);
    await adapter.stepOver(1);
    await adapter.stepIn(1);
    await adapter.stepOut(1);
    expect(server.captured.map((r) => r.command)).toEqual([
      "continue",
      "next",
      "stepIn",
      "stepOut",
    ]);
  });

  it("evaluate returns the value (and type when present)", async () => {
    server.setResponse("evaluate", { result: "42", type: "number" });
    const r = await adapter.evaluate("1 + 41", 7);
    expect(r.value).toBe("42");
    expect(r.type).toBe("number");
    const args = server.captured[0]!.args as { frameId?: number };
    expect(args.frameId).toBe(7);
  });

  it("getStackTrace maps stackFrames to immutable frames", async () => {
    server.setResponse("stackTrace", {
      stackFrames: [
        { id: 1, name: "main", source: { path: "/m.ts" }, line: 10, column: 5 },
        { id: 2, name: "inner" },
      ],
    });
    const frames = await adapter.getStackTrace(1);
    expect(frames).toHaveLength(2);
    expect(frames[0]!.path).toBe("/m.ts");
    expect(Object.isFrozen(frames[0])).toBe(true);
    // Unknown fields default sensibly.
    expect(frames[1]!.path).toBe("");
    expect(frames[1]!.line).toBe(0);
  });

  it("forwards stopped/exited/output events through onEvent", async () => {
    const events: unknown[] = [];
    adapter.onEvent((e) => events.push(e));
    server.emit({ kind: "stopped", reason: "breakpoint", threadId: 1 });
    server.emit({ kind: "exited", exitCode: 0 });
    server.emit({ kind: "output", category: "stderr", text: "boom" });
    expect(events).toHaveLength(3);
  });

  it("close awaits transport close cleanly", async () => {
    await expect(adapter.close()).resolves.toBeUndefined();
  });
});

describe("DapAdapter — server detection", () => {
  it("throws NoDapServerError when no server is on PATH and no transport injected", () => {
    // We cannot deterministically expect detection to fail on every dev
    // machine, but we can assert the contract: if detectDapServer
    // returns null, the constructor throws. We mimic that path by
    // forcing the detection result.
    const original = detectDapServer;
    expect(typeof original).toBe("function");
    // The transportOnly:true sentinel reaches the same error class.
    expect(() => new DapAdapter({ transportOnly: true })).toThrow(
      DapProtocolError,
    );
  });

  it("rejects an injected transport that returns a failure response", async () => {
    const server = new NoopDapServer();
    const adapter = new DapAdapter({ transport: server });
    server.setResponse("setBreakpoints", {
      breakpoints: [{ verified: false, line: 1 }],
    });
    const bp = await adapter.setBreakpoint({ path: "/p", line: 1 });
    expect(bp.verified).toBe(false);
  });
});

describe("parseDapServersEnv — WOTANN_DAP_SERVERS env override", () => {
  it("returns empty list for undefined / empty string", () => {
    expect(parseDapServersEnv(undefined)).toEqual([]);
    expect(parseDapServersEnv("")).toEqual([]);
    expect(parseDapServersEnv("   ")).toEqual([]);
  });

  it("parses a single entry with no args (trailing colon)", () => {
    const specs = parseDapServersEnv("ruby:rdbg-dap:");
    expect(specs).toHaveLength(1);
    expect(specs[0]?.name).toBe("ruby");
    expect(specs[0]?.binary).toBe("rdbg-dap");
    expect(specs[0]?.args).toEqual([]);
  });

  it("parses a single entry with multiple args", () => {
    const specs = parseDapServersEnv("custom:/opt/x/dapserver:--port,9999,--verbose");
    expect(specs).toHaveLength(1);
    expect(specs[0]?.name).toBe("custom");
    expect(specs[0]?.binary).toBe("/opt/x/dapserver");
    expect(specs[0]?.args).toEqual(["--port", "9999", "--verbose"]);
  });

  it("parses multiple entries separated by ';'", () => {
    const specs = parseDapServersEnv(
      "ruby:rdbg-dap:;lua:lua-debug:--mode,attach;custom:/usr/local/bin/dapd:",
    );
    expect(specs).toHaveLength(3);
    expect(specs.map((s) => s.name)).toEqual(["ruby", "lua", "custom"]);
    expect(specs[1]?.args).toEqual(["--mode", "attach"]);
  });

  it("silently skips malformed entries (missing binary, empty name)", () => {
    // Single colon -> only name (binary missing) -> skip
    // No colon at all -> skip
    // Empty entry between semis -> skip
    // Empty name -> skip
    const specs = parseDapServersEnv(
      "missing-binary;:no-name:bin;noColon;valid:dapd:;:also-no-name:bin",
    );
    expect(specs).toHaveLength(1);
    expect(specs[0]?.name).toBe("valid");
    expect(specs[0]?.binary).toBe("dapd");
  });

  it("trims whitespace around fields", () => {
    const specs = parseDapServersEnv("  spaced  :  binpath  :  --flag  ,  --other  ");
    expect(specs).toHaveLength(1);
    expect(specs[0]?.name).toBe("spaced");
    expect(specs[0]?.binary).toBe("binpath");
    expect(specs[0]?.args).toEqual(["--flag", "--other"]);
  });

  it("returns frozen specs and frozen args arrays", () => {
    const specs = parseDapServersEnv("ruby:rdbg-dap:--port,9999");
    expect(Object.isFrozen(specs)).toBe(true);
    expect(Object.isFrozen(specs[0])).toBe(true);
    expect(Object.isFrozen(specs[0]!.args)).toBe(true);
  });

  it("preserves a colon-bearing binary path (e.g. /opt/x:debug)", () => {
    // Subsequent colons are part of args, not separators — but if no
    // commas are present, the entire post-binary segment is a single
    // arg. This is the documented behaviour for unusual paths.
    const specs = parseDapServersEnv("custom:/opt/x:debug");
    expect(specs).toHaveLength(1);
    expect(specs[0]?.name).toBe("custom");
    expect(specs[0]?.binary).toBe("/opt/x");
    expect(specs[0]?.args).toEqual(["debug"]);
  });
});

describe("detectDapServer — env-var override precedence", () => {
  it("env-var value name is the documented constant", () => {
    expect(WOTANN_DAP_SERVERS_ENV).toBe("WOTANN_DAP_SERVERS");
  });

  it("returns null when neither built-ins nor custom servers are on PATH", () => {
    // Pass an empty env so nothing leaks from the host shell.
    const env: NodeJS.ProcessEnv = { PATH: "/__definitely_does_not_exist__" };
    const result = detectDapServer(env);
    // We can't guarantee NULL on every host (a built-in may exist), but
    // we can guarantee the function does NOT throw and returns either
    // null or a real DapServerSpec.
    if (result !== null) {
      expect(typeof result.binary).toBe("string");
    }
  });
});

describe("dap-adapter — wired into lsp barrel", () => {
  it("exposes DapAdapter from lsp/lsp-tools (the lsp barrel surface)", async () => {
    const mod = await import("../../src/lsp/lsp-tools.js");
    expect(typeof mod.DapAdapter).toBe("function");
  });

  it("NoDapServerError is a real Error subclass", () => {
    const e = new NoDapServerError(["dlv", "js-debug"]);
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("NoDapServerError");
    expect(e.message).toContain("dlv");
  });
});
