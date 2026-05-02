/**
 * `wotann ow private-mode show` — drives validatePrivateMode (Brave Leo
 * port). Inspects the live provider list and reports whether private-mode
 * (no cloud egress) would be valid right now.
 */

import type { Command } from "commander";
import {
  defaultPrivateMode,
  validatePrivateMode,
  KNOWN_CLOUD_PROVIDERS,
} from "../../security/private-mode.js";

async function discoverActiveProviders(): Promise<readonly string[]> {
  // Best-effort: pull from the runtime discovery layer. discoverProviders()
  // only returns providers it could actually authenticate, so the resulting
  // list is exactly the "active" set. Falls back to an empty array on any
  // error so the CLI still prints the policy view.
  try {
    const { discoverProviders } = await import("../../providers/discovery.js");
    const providers = await discoverProviders();
    return providers.map((p) => p.provider);
  } catch {
    return [];
  }
}

export function registerPrivateModeWire(parent: Command): void {
  const cmd = parent
    .command("private-mode")
    .description("Brave Leo-style private-mode validator (no cloud egress)");
  cmd
    .command("show")
    .description("Validate private-mode against the currently active providers")
    .option("--json", "Emit the result as JSON", false)
    .action(async (opts: { json?: boolean }) => {
      const active = await discoverActiveProviders();
      const result = validatePrivateMode({
        mode: defaultPrivateMode(),
        activeProviders: active,
        cloudProviders: KNOWN_CLOUD_PROVIDERS,
      });
      if (opts.json) {
        process.stdout.write(
          `${JSON.stringify({ active, ok: result.ok, violations: result.violations }, null, 2)}\n`,
        );
      } else {
        process.stdout.write(`Private-mode validation: ${result.ok ? "ok" : "violations"}\n`);
        process.stdout.write(`  active providers: ${active.join(", ") || "(none)"}\n`);
        if (result.violations.length > 0) {
          process.stdout.write(`  violations:\n`);
          for (const v of result.violations) process.stdout.write(`    - ${v}\n`);
        }
      }
      process.exit(result.ok ? 0 : 1);
    });
}
