/**
 * `wotann ow demo` — composability showcase.
 *
 * Runs through 8 shipped subsystems in sequence to demonstrate that
 * they actually work end-to-end. Useful for:
 *   - Smoke-testing a fresh installation
 *   - Reviewer demos (one command shows the harness power)
 *   - Regression checking after upgrades
 *
 * What runs (each step independently, all errors captured + reported):
 *   1. harness-introspect  — show the install state
 *   2. apply-patch parse   — round-trip a tiny patch through the DSL
 *   3. integration-manifest — validate the bundled GitHub example
 *   4. theme-presets       — list all 10 themes
 *   5. invisible-text-sanitizer — defang a known smuggling payload
 *   6. multi-model-arena   — fan-out a trivial query through 3 fakes
 *   7. credential-broker   — mint + audit (no real keys touched)
 *   8. unified-state-thread — round-trip an event through serialize/deserialize
 *
 * Each step prints PASS/FAIL + a one-line evidence string. Final
 * exit code = 0 if all pass, 1 if any fail.
 */

import type { Command } from "commander";
import { introspect } from "../../intelligence/harness-introspect.js";
import { parsePatch, countOperations } from "../../intelligence/apply-patch-dsl.js";
import {
  EXAMPLE_GITHUB_MANIFEST,
  validateManifest as validateIntegrationManifest,
} from "../../integrations/integration-manifest.js";
import { THEME_PRESETS, listPresetNames } from "../../design/theme-presets.js";
import {
  decodeTagSmuggling,
  sanitize as sanitizeInvisibleText,
} from "../../security/invisible-text-sanitizer.js";
import { runArena } from "../../orchestration/multi-model-arena.js";
import { createCredentialBroker } from "../../security/credential-broker.js";
import {
  appendEvent,
  createThread,
  serializeThread,
  deserializeThread,
} from "../../orchestration/unified-state-thread.js";

interface StepResult {
  readonly name: string;
  readonly status: "pass" | "fail";
  readonly evidence: string;
  readonly durationMs: number;
}

async function step(name: string, fn: () => Promise<string>): Promise<StepResult> {
  const t0 = Date.now();
  try {
    const evidence = await fn();
    return Object.freeze({
      name,
      status: "pass",
      evidence,
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    return Object.freeze({
      name,
      status: "fail",
      evidence: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }
}

async function runDemo(): Promise<void> {
  const results: StepResult[] = [];

  results.push(
    await step("harness-introspect", async () => {
      const r = await introspect({ workspaceRoot: process.cwd() });
      return `${Object.values(r.capabilities).filter(Boolean).length} capabilities present`;
    }),
  );

  results.push(
    await step("apply-patch parse", async () => {
      const src = `*** Begin Patch
*** Add File: /tmp/demo.txt
+hello
*** End Patch`;
      const r = parsePatch(src);
      if (!r.ok) throw new Error(r.error);
      const counts = countOperations(r.patch);
      return `parsed ${counts.total} ops (${counts.add} add)`;
    }),
  );

  results.push(
    await step("integration-manifest validate", async () => {
      const v = validateIntegrationManifest(EXAMPLE_GITHUB_MANIFEST);
      if (!v.ok) throw new Error(v.errors.join("; "));
      return `${EXAMPLE_GITHUB_MANIFEST.name} (${EXAMPLE_GITHUB_MANIFEST.actions.length} actions) valid`;
    }),
  );

  results.push(
    await step("theme-presets list", async () => {
      const names = listPresetNames();
      const keys = Object.keys(THEME_PRESETS);
      if (names.length !== 10 || keys.length !== 10) {
        throw new Error(`expected 10 themes, got ${names.length} listed / ${keys.length} keyed`);
      }
      return `10 themes: ${names.slice(0, 3).join(", ")}, ...`;
    }),
  );

  results.push(
    await step("invisible-text-sanitizer", async () => {
      // Synthesize a known tag-smuggling payload and decode it
      const hidden = "EVIL"
        .split("")
        .map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0)))
        .join("");
      const dirty = `Hello ${hidden}World`;
      const decoded = decodeTagSmuggling(dirty);
      if (decoded !== "EVIL") throw new Error(`decoded=${decoded}, expected EVIL`);
      const cleaned = sanitizeInvisibleText(dirty);
      if (cleaned.includes(hidden)) throw new Error("sanitize did not strip tag chars");
      return `decoded "EVIL"; cleaned to ${cleaned.length} chars`;
    }),
  );

  results.push(
    await step("multi-model-arena", async () => {
      const arena = await runArena({
        query: "what is 2+2?",
        contestants: [
          { id: "fake-a", fn: async () => "4" },
          { id: "fake-b", fn: async () => "the answer is 4" },
          { id: "fake-c", fn: async () => "four" },
        ],
        voting: "longest",
      });
      if (!arena.winnerId) throw new Error("no winner");
      return `winner=${arena.winnerId} via longest voting`;
    }),
  );

  results.push(
    await step("credential-broker", async () => {
      const b = createCredentialBroker();
      const r = b.mintBearer({ id: "demo", token: "fake-token-NEVER-LEAK" });
      if (!r.ok) throw new Error(r.error);
      const audit = b.audit();
      const json = JSON.stringify(audit);
      if (json.includes("fake-token-NEVER-LEAK")) throw new Error("token leaked into audit");
      return `minted demo credential; audit shape=${audit.length} entries`;
    }),
  );

  results.push(
    await step("unified-state-thread", async () => {
      const t0 = createThread({ threadId: "demo" });
      const t1 = appendEvent(t0, {
        kind: "decision",
        ts: Date.now(),
        turnId: "turn-1",
        what: "use unified state thread",
        why: "12-factor #5",
      });
      const json = serializeThread(t1);
      const back = deserializeThread(json);
      if (!back.ok) throw new Error(back.error);
      if (back.thread.events.length !== t1.events.length) {
        throw new Error(
          `round-trip lost events: ${back.thread.events.length} != ${t1.events.length}`,
        );
      }
      return `round-tripped ${back.thread.events.length} events`;
    }),
  );

  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;

  process.stdout.write(`# WOTANN harness demo — ${passed}/${results.length} passed\n\n`);
  for (const r of results) {
    const symbol = r.status === "pass" ? "✓" : "✗";
    process.stdout.write(
      `${symbol} ${r.name.padEnd(34)} ${r.durationMs.toString().padStart(5)}ms — ${r.evidence}\n`,
    );
  }
  process.stdout.write("\n");
  process.exit(failed > 0 ? 1 : 0);
}

export function registerDemoWire(parent: Command): void {
  parent
    .command("demo")
    .description("Composability showcase — runs 8 shipped subsystems end-to-end")
    .action(async () => {
      try {
        await runDemo();
      } catch (err) {
        process.stderr.write(`demo failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });
}
