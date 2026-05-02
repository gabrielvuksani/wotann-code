---
name: command-block-replay
description: Warp-style block-based command replay. Treats each shell command as a self-contained block (command + output + status + timestamp) so you can scroll back, replay individual blocks, and export a session as a structured timeline. Use when reviewing a debug session or building a runnable repro from history.
type: workflow
---

# Command Block Replay

Most terminals are append-only character streams. Warp turned that into BLOCKS — each command and its output paired into a single addressable unit. WOTANN ports the data model so the same UX is available for any session.

## What a block is

```
{
  id:        "blk_abc",
  command:   "npm test -- watcher",
  output:    "[PASS] watcher.test.ts (3.2s)",
  status:    "succeeded",
  timestamp: "2026-04-30T17:21:09Z",
  exitCode:  0
}
```

Not every block has an exitCode (cancelled blocks don't). Status is one of:
`pending`, `running`, `succeeded`, `failed`, `cancelled`.

## When to use this skill

- Reviewing a debug session — pick out the exact commands that mattered.
- Building a repro — export only the blocks that produced the failure.
- Sharing a session — paste a serialized list, not raw terminal output.

## How to replay

1. Start a session in WOTANN's daemon. Each command is auto-blocked.
2. After the bug reproduces, run `wotann blocks list --status failed`.
3. Pick the block(s) you want to share. `wotann blocks export blk_abc blk_def`.
4. Hand the export to a teammate. They can `wotann blocks replay <file>` to re-run the same commands in order.

## What replay does NOT do

- Replay does NOT rerun cancelled or pending blocks — you have to re-issue them by hand.
- Replay does NOT re-set environment variables. The runtime keeps env hygiene per block.
- Replay does NOT promise identical output. Many commands depend on time, network, or filesystem state.

## When to skip blocks

- Blocks that ran during exploratory typing — pin only the ones that produced signal.
- Blocks that printed secrets — use `--redact` to mask before exporting.

## Programmatic API

```ts
import { createBlock, startBlock, attachOutput, finalizeBlock } from
  "wotann/lib/orchestration/agent-flows/command-blocks";
```

Each function is pure and returns a new block — never mutates input. See the source for full signatures.
