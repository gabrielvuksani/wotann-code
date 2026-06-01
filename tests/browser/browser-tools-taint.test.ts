import { describe, expect, it, vi } from "vitest";
import type { ChromeBridge } from "../../src/browser/chrome-bridge.js";
import { dispatchBrowserTool, type BrowserDep } from "../../src/browser/browser-tools.js";
import { ApprovalBinder } from "../../src/security/approval-binding.js";
import { HashAuditChain } from "../../src/security/hash-audit-chain.js";
import { ProvenanceTracker } from "../../src/security/provenance-tracker.js";
import { TaintApprovalCoordinator } from "../../src/security/taint-approval-coordinator.js";

function makeChrome(execute = vi.fn(async () => ({ success: true }))) {
  const chrome = {
    isAvailable: async () => true,
    execute,
    domToText: vi.fn(() => ""),
  } as unknown as ChromeBridge;
  return { chrome, execute };
}

function makeTaint() {
  const tracker = new ProvenanceTracker();
  const coordinator = new TaintApprovalCoordinator({
    tracker,
    binder: new ApprovalBinder("browser-tools-taint-secret"),
    auditChain: new HashAuditChain(),
  });
  return {
    tracker,
    coordinator,
    dep: { coordinator, sessionId: "browser-tools-session", cwd: "/work" },
  };
}

describe("dispatchBrowserTool taint mutation gate", () => {
  it("denies page-bound mutations when the taint policy is not wired", async () => {
    const { chrome, execute } = makeChrome();

    const result = await dispatchBrowserTool("browser.type", { selector: "#token", text: "hello" }, { chrome });

    expect(result).toEqual({
      ok: false,
      error: "not_configured",
      detail: "browser mutation taint policy is unavailable",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("blocks tracked private text before it reaches the browser backend", async () => {
    const { chrome, execute } = makeChrome();
    const taint = makeTaint();
    const secret = "sk-abcdefghijklmnopqrstuvwxyz12345678";
    taint.tracker.registerSource({
      kind: "workspace-file",
      content: secret,
      integrity: "trusted",
    });

    const result = await dispatchBrowserTool(
      "browser.type",
      { selector: "#token", text: secret },
      { chrome, taint: taint.dep },
    );

    expect(result.ok).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("allows trusted browser typing and invokes the backend once", async () => {
    const { chrome, execute } = makeChrome();
    const taint = makeTaint();
    taint.tracker.registerSource({
      kind: "user-input",
      content: "visible-user-value-42",
      integrity: "trusted",
    });
    const dep: BrowserDep = { chrome, taint: taint.dep };

    const result = await dispatchBrowserTool(
      "browser.type",
      { selector: "#search", text: "visible-user-value-42" },
      dep,
    );

    expect(result.ok).toBe(true);
    expect(execute).toHaveBeenCalledWith({
      type: "type",
      selector: "#search",
      value: "visible-user-value-42",
    });
  });
});

describe("dispatchBrowserTool taint provenance", () => {
  it("registers direct browser.read_page DOM text as untrusted browser content", async () => {
    const value = "untrusted-browser-value-42";
    const { chrome } = makeChrome(vi.fn(async () => ({ success: true, domTree: {} })));
    vi.mocked(chrome.domToText).mockReturnValue(value);
    const taint = makeTaint();

    const result = await dispatchBrowserTool("browser.read_page", {}, { chrome, taint: taint.dep });

    expect(result).toEqual({ ok: true, data: { text: value, backend: "chrome" } });
    expect(taint.tracker.traceArguments({ text: value }).sources).toEqual([
      expect.objectContaining({
        kind: "browser-dom",
        label: expect.objectContaining({ integrity: "untrusted" }),
      }),
    ]);
  });
});
