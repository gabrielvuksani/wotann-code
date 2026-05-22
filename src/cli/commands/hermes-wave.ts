import chalk from "chalk";

import {
  createShadowCheckpoint,
  listShadowCheckpoints,
  rollbackShadowCheckpoint,
} from "../../session/shadow-checkpoints.js";
import { writeHermesSnapshot } from "../../session/hermes-snapshot.js";

export async function runCheckpointCommand(
  actionOrLabel: string | undefined,
  options: { readonly limit?: string },
): Promise<void> {
  if (actionOrLabel === "list") {
    const limit = Math.max(1, parseInt(options.limit ?? "20", 10) || 20);
    const records = await listShadowCheckpoints({ workspaceRoot: process.cwd(), limit });
    if (records.length === 0) {
      console.log("No WOTANN shadow checkpoints found.");
      return;
    }
    for (const record of records) {
      console.log(
        [
          record.id,
          record.createdAt,
          `${record.fileCount} file(s)`,
          record.label,
        ].join("  "),
      );
    }
    return;
  }

  const record = await createShadowCheckpoint({
    workspaceRoot: process.cwd(),
    label: actionOrLabel,
  });
  console.log(chalk.green(`Checkpoint ${record.id} created.`));
  console.log(chalk.dim(`  Commit: ${record.commit}`));
  console.log(chalk.dim(`  Files:  ${record.fileCount}`));
  console.log(chalk.dim(`  Label:  ${record.label}`));
}

export async function runRollbackCommand(
  checkpoint: string,
  options: {
    readonly yes?: boolean;
    readonly dryRun?: boolean;
    readonly deleteExtra?: boolean;
    readonly force?: boolean;
  },
): Promise<void> {
  if (options.yes !== true && options.dryRun !== true) {
    console.error(chalk.red("rollback requires --yes, or use --dry-run to inspect changes first"));
    process.exit(2);
  }
  const result = await rollbackShadowCheckpoint({
    workspaceRoot: process.cwd(),
    checkpoint,
    confirmed: options.yes === true || options.dryRun === true,
    dryRun: options.dryRun === true,
    deleteExtra: options.deleteExtra === true,
    force: options.force === true,
  });
  console.log(
    result.dryRun
      ? chalk.yellow(`Rollback dry-run for ${checkpoint}`)
      : chalk.green(`Rolled back to ${checkpoint}`),
  );
  console.log(chalk.dim(`  Safety checkpoint: ${result.safetyCheckpoint.id}`));
  console.log(chalk.dim(`  Changed paths:      ${result.changed.length}`));
  for (const change of result.changed.slice(0, 40)) {
    console.log(chalk.dim(`    ${change.status} ${change.path}`));
  }
  if (result.changed.length > 40) {
    console.log(chalk.dim(`    ... ${result.changed.length - 40} more`));
  }
  if (result.deleted.length > 0) {
    console.log(chalk.dim(`  Deleted managed paths: ${result.deleted.length}`));
    for (const path of result.deleted.slice(0, 40)) console.log(chalk.dim(`    D ${path}`));
  }
}

export async function runSnapshotCommand(outPath: string | undefined): Promise<void> {
  const result = await writeHermesSnapshot({
    workspaceRoot: process.cwd(),
    outPath,
  });
  console.log(chalk.green(`Snapshot written: ${result.path}`));
  console.log(chalk.dim(`  Digest: ${result.snapshot.digest}`));
  console.log(
    chalk.dim(
      `  Bootstrap git: ${
        result.snapshot.bootstrap.git.captured
          ? result.snapshot.bootstrap.git.value.head.slice(0, 12)
          : result.snapshot.bootstrap.git.reason
      }`,
    ),
  );
}
