/**
 * `wotann ow n8n <verb>` — surfaces the n8n-style template loader.
 * Verbs: list | describe <name> | validate <path>. Read-only.
 */

import type { Command } from "commander";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { findTemplate, loadTemplates, validateTemplate } from "../../automation/n8n-templates.js";

function trig(t: { readonly kind: string } & Record<string, unknown>): string {
  if (t.kind === "cron") return `cron(${String(t.cron)})`;
  if (t.kind === "webhook") return `webhook(${String(t.path)})`;
  if (t.kind === "channel") return `channel(${String(t.channel)})`;
  return "manual";
}

export function registerN8nTemplateWire(parent: Command): void {
  const cmd = parent.command("n8n").description("n8n-style automation workflow templates");
  cmd
    .command("list")
    .description("List bundled n8n templates")
    .option("--json", "Emit as JSON", false)
    .action((opts: { json?: boolean }) => {
      const { templates, errors } = loadTemplates();
      if (opts.json) process.stdout.write(`${JSON.stringify({ templates, errors }, null, 2)}\n`);
      else {
        process.stdout.write(`n8n templates (${templates.length}):\n`);
        for (const t of templates) {
          const tag = t.tags.length > 0 ? ` tags=[${t.tags.join(",")}]` : "";
          process.stdout.write(
            `  - ${t.id}: ${t.name} [${trig(t.trigger as never)}, ${t.nodes.length} nodes]${tag}\n`,
          );
        }
        if (errors.length > 0) process.stderr.write(`\nErrors:\n  - ${errors.join("\n  - ")}\n`);
      }
      process.exit(0);
    });
  cmd
    .command("describe <name>")
    .description("Pretty-print a bundled template's trigger + nodes")
    .action((name: string) => {
      const t = findTemplate(name);
      if (!t) {
        process.stderr.write(`n8n describe: template "${name}" not found\n`);
        process.exit(1);
        return;
      }
      process.stdout.write(
        `# ${t.name} (${t.id})\n${t.description}\n\nTrigger: ${trig(t.trigger as never)}\nNodes (${t.nodes.length}):\n`,
      );
      for (const n of t.nodes) {
        const next = n.next?.length ? ` → [${n.next.join(", ")}]` : "";
        process.stdout.write(`  - ${n.id} :: ${n.tool}${next}\n`);
      }
      if (t.tags.length > 0) process.stdout.write(`Tags: ${t.tags.join(", ")}\n`);
      process.exit(0);
    });
  cmd
    .command("validate <path>")
    .description("Validate a custom n8n template JSON file")
    .option("--json", "Emit as JSON", false)
    .action((path: string, opts: { json?: boolean }) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(resolve(path), "utf8"));
      } catch (err) {
        process.stderr.write(`n8n validate: ${(err as Error).message}\n`);
        process.exit(1);
        return;
      }
      const r = validateTemplate(parsed);
      if (opts.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
      else if (r.ok) process.stdout.write(`OK\n`);
      else process.stderr.write(`INVALID:\n  - ${r.errors.join("\n  - ")}\n`);
      process.exit(r.ok ? 0 : 1);
    });
}
