/**
 * mount-interactive-ink — the single guarded gate EVERY interactive Ink
 * mount must pass through.
 *
 * Root cause of "npx wotann just hangs": only the bare-AppV3 mount
 * (index.ts:359) was raw-mode-guarded. A first-run user with no
 * providers hits `runOnboardingWizard()` FIRST, which called Ink
 * `render()` with NO stdin guard → Ink's internal ctrl-c `useInput`
 * tried `process.stdin.setRawMode` on a degraded npx/pipe stdin →
 * "Raw mode is not supported" → error-render-loop → hang forever.
 *
 * The fix is to centralize: viewport guard + raw-mode resolution +
 * refuse-cleanly-instead-of-hang, then Ink render — and route ALL
 * interactive mounts (bare, resume, onboarding wizard, thin-client)
 * through this one helper so the bug class cannot regress.
 */

import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { mountInteractiveInk } from "../../src/ui/mount-interactive-ink.js";

const ELEMENT = { type: "fake", props: {}, key: null } as unknown as ReactElement;

function fakeRawStream(): NodeJS.ReadStream {
  return { isTTY: true, setRawMode: () => undefined } as unknown as NodeJS.ReadStream;
}

describe("mountInteractiveInk", () => {
  it("refuses WITHOUT calling Ink render when no raw-capable stdin (no hang)", async () => {
    const inkRender = vi.fn();
    const writes: string[] = [];
    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => null,
      inkRender: inkRender as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
    });

    expect(inkRender).not.toHaveBeenCalled();
    expect(result.refused).toBe(true);
    expect(result.instance).toBeNull();
    expect(writes.join("")).toMatch(/raw-mode-capable terminal/i);
  });

  it("renders with the resolved raw-capable stdin and returns the Ink instance", async () => {
    const stream = fakeRawStream();
    const sentinel = { unmount: () => undefined } as never;
    const calls: Array<{ el: unknown; opts: unknown }> = [];
    const inkRender = (el: unknown, opts: unknown) => {
      calls.push({ el, opts });
      return sentinel;
    };
    const writes: string[] = [];

    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => stream,
      inkRender: inkRender as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.el).toBe(ELEMENT);
    expect(calls[0]?.opts).toEqual({ stdin: stream });
    expect(result.refused).toBe(false);
    expect(result.instance).toBe(sentinel);
    expect(writes.join("")).toBe("");
  });

  it("writes a custom refusal message when one is provided", async () => {
    const writes: string[] = [];
    await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => null,
      inkRender: vi.fn() as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
      refusalMessage: "CUSTOM-REFUSAL\n",
    });
    expect(writes.join("")).toBe("CUSTOM-REFUSAL\n");
  });

  it("ensures a renderable viewport for stdout AND stderr BEFORE resolving stdin", async () => {
    const order: string[] = [];
    const seen: unknown[] = [];
    await mountInteractiveInk(ELEMENT, {
      ensureViewport: (stream: unknown) => {
        order.push("viewport");
        seen.push(stream);
      },
      resolveStdin: () => {
        order.push("resolve");
        return fakeRawStream();
      },
      inkRender: (() => ({ unmount: () => undefined })) as never,
      stderr: { write: () => undefined },
    });

    expect(seen).toContain(process.stdout);
    expect(seen).toContain(process.stderr);
    // Every viewport repair must happen before stdin is resolved.
    expect(order.indexOf("resolve")).toBe(order.length - 1);
    expect(order.filter((s) => s === "viewport").length).toBeGreaterThanOrEqual(2);
  });

  // ── Ink-render-throws backstop (P0 pitch-black mount fix 2026-05-23) ──
  //
  // Reproduces the symptom users reported: Ink mounts but its first
  // useInput commit throws (the raw-mode-guard PROBE caught most of
  // these, but the backstop here catches the residual class where the
  // probe call succeeds yet Ink's specific (true) call fails). The
  // expected outcome is `refused: true` + a diagnostic written to the
  // stderr sink — so the caller exits the alt-buffer instead of
  // leaving the terminal stuck on a frozen black screen.
  it("returns refused: true with a diagnostic when Ink render throws", async () => {
    const stream = fakeRawStream();
    const writes: string[] = [];
    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => stream,
      inkRender: (() => {
        throw new Error("Raw mode is not supported on the current process.stdin");
      }) as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
    });

    expect(result.refused).toBe(true);
    expect(result.instance).toBeNull();
    const joined = writes.join("");
    expect(joined).toMatch(/Interactive TUI failed to mount/);
    expect(joined).toMatch(/Raw mode is not supported/);
  });

  it("returns refused: true even when Ink render throws a non-Error value", async () => {
    const stream = fakeRawStream();
    const writes: string[] = [];
    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => stream,
      inkRender: (() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw "plain string failure"; // non-Error throw — must not crash the wrapper
      }) as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
    });

    expect(result.refused).toBe(true);
    expect(result.instance).toBeNull();
    expect(writes.join("")).toMatch(/plain string failure/);
  });

  // ── onResolved gating (v0.5.89 hotfix) ───────────────────────────
  //
  // Locks in the contract that `onResolved` fires ONLY when stdin
  // resolution succeeds AND BEFORE Ink renders. The bug it fixes:
  // v0.5.85–v0.5.88 entered alt-buffer eagerly in src/index.ts; when
  // the guard refused, the diagnostic was written into the alt-buffer
  // and immediately torn down → user saw nothing → "npx wotann exits
  // silently" regression. With this gating, callers can move their
  // alt-buffer entry into `onResolved` and the diagnostic stays
  // visible in the main buffer on refusal.

  it("does NOT fire onResolved when stdin resolution refuses", async () => {
    const calls: string[] = [];
    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => null,
      inkRender: vi.fn() as never,
      ensureViewport: () => undefined,
      stderr: { write: () => undefined },
      onResolved: () => {
        calls.push("onResolved");
      },
    });
    expect(result.refused).toBe(true);
    expect(calls).toEqual([]); // onResolved never fired
  });

  it("fires onResolved AFTER stdin resolves and BEFORE inkRender is called", async () => {
    const stream = fakeRawStream();
    const order: string[] = [];
    const inkRender = (() => {
      order.push("inkRender");
      return { unmount: () => undefined };
    }) as never;
    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => {
        order.push("resolveStdin");
        return stream;
      },
      inkRender,
      ensureViewport: () => undefined,
      stderr: { write: () => undefined },
      onResolved: () => {
        order.push("onResolved");
      },
    });
    expect(result.refused).toBe(false);
    expect(order).toEqual(["resolveStdin", "onResolved", "inkRender"]);
  });

  // ── Per-step diagnosis appended to DEFAULT refusal (2026-05-28) ──
  //
  // When the guard refuses with no custom message, the user sees not
  // just "no raw-mode-capable terminal" but ALSO a per-step diagnosis
  // (stdin probe result, /dev/tty open result, /dev/tty probe result).
  // Future "refusal under apparently-raw-capable stdin" reports
  // include the evidence without shipping a custom diag build.

  it("appends a per-step diagnosis when refusing with the DEFAULT message", async () => {
    const writes: string[] = [];
    await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => null,
      inkRender: vi.fn() as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
      diagnoseStdinFn: () => ({
        stdinIsTTY: false,
        stdinHasSetRawMode: false,
        stdinProbeResult: "missing",
        ttyOpenResult: "ENXIO no controlling tty",
      }),
    });
    const joined = writes.join("");
    expect(joined).toMatch(/raw-mode-capable terminal/i);
    expect(joined).toContain("Diagnostic:");
    expect(joined).toContain("stdin: isTTY=false setRawMode=no probe=missing");
    expect(joined).toContain("/dev/tty: open=ENXIO no controlling tty");
  });

  it("does NOT append the diagnosis when a custom refusal message is provided", async () => {
    const writes: string[] = [];
    const diagnoseCalled = vi.fn();
    await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => null,
      inkRender: vi.fn() as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
      refusalMessage: "JUST-THIS\n",
      diagnoseStdinFn: () => {
        diagnoseCalled();
        return {
          stdinIsTTY: false,
          stdinHasSetRawMode: false,
          stdinProbeResult: "missing",
          ttyOpenResult: "not-attempted",
        };
      },
    });
    expect(writes.join("")).toBe("JUST-THIS\n");
    expect(diagnoseCalled).not.toHaveBeenCalled();
  });

  it("never crashes the refusal when the diagnostic walker throws", async () => {
    const writes: string[] = [];
    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => null,
      inkRender: vi.fn() as never,
      ensureViewport: () => undefined,
      stderr: { write: (s: string) => writes.push(s) },
      diagnoseStdinFn: () => {
        throw new Error("diagnostic walker exploded");
      },
    });
    expect(result.refused).toBe(true);
    // The default refusal was still written, even though the diagnostic threw
    expect(writes.join("")).toMatch(/raw-mode-capable terminal/i);
  });

  it("fires onResolved BEFORE inkRender even when inkRender will throw", async () => {
    const stream = fakeRawStream();
    const order: string[] = [];
    const inkRender = (() => {
      order.push("inkRender");
      throw new Error("setRawMode failed");
    }) as never;
    const result = await mountInteractiveInk(ELEMENT, {
      resolveStdin: () => stream,
      inkRender,
      ensureViewport: () => undefined,
      stderr: { write: () => undefined },
      onResolved: () => {
        order.push("onResolved");
      },
    });
    // onResolved fired BEFORE the throwing inkRender, so any caller
    // side-effect (alt-buffer entry) needs the caller's catch path
    // to roll it back.
    expect(order).toEqual(["onResolved", "inkRender"]);
    expect(result.refused).toBe(true);
  });
});
