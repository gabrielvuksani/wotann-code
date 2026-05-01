---
name: think-in-code
description: Replace bulk reads/scans with one sandboxed script — only the console.log result enters context, achieving 10-100x token reduction on aggregate ops
context: fork
paths: []
---

# Think in Code

The default agent loop reads files, then makes a decision. For aggregate operations — "count failures across 200 logs," "find all callers of `foo`," "diff two configs," "summarize 50 markdown files" — that's the wrong loop.

The right loop: write one sandbox script, run it, read only the script's output. The 200 files never enter your context. The 50 markdown blobs never enter your context. Just the answer.

## When to use

If your next action is one of these, switch to think-in-code:

- "Read these 20 files and tell me which ones contain X."
- "Aggregate the cost over the last 100 sessions."
- "Find all functions that call `foo` and summarize their callers."
- "Compare these two JSON configs."
- "Sum the line counts for every TypeScript file under src/."
- "Build a frequency table of error messages from these logs."
- "Scan tests/ and tell me which test files have the longest setup."

## When NOT to use

If your next action requires understanding context — refactoring code, writing a new function, making a design decision — read the files normally. Think-in-code only helps for *aggregation*, not *comprehension*.

## Workflow

### 1. State the question precisely

Bad: "What's the deal with our cost tracker?"  
Good: "Across the last 1000 records in `~/.wotann/cost-events.jsonl`, what's the median cost-per-call by provider?"

### 2. Write a script that prints only the answer

```js
// sandbox.run("aggregate.js")
import { readFileSync } from 'node:fs';
const lines = readFileSync(`${process.env.HOME}/.wotann/cost-events.jsonl`, 'utf8').trim().split('\n');
const recent = lines.slice(-1000).map(l => JSON.parse(l));
const byProvider = {};
for (const r of recent) (byProvider[r.provider] ??= []).push(r.cost);
const median = arr => { const s = [...arr].sort((a,b) => a-b); return s[Math.floor(s.length/2)]; };
const result = Object.fromEntries(Object.entries(byProvider).map(([p, costs]) => [p, median(costs).toFixed(4)]));
console.log(JSON.stringify(result, null, 2));
```

The agent reads ONLY the JSON output (~150 chars). Without this skill, the agent would have grep'd, read each match, then aggregated in-context — burning ~50,000 tokens on the same answer.

### 3. Run via sandbox

`sandbox.run` (TypeScript daemon RPC) or `wotann sandbox run script.js` (CLI) — same sandbox, same outputs.

### 4. Iterate on the script, not your context

If the answer is wrong/incomplete, fix the script. Each iteration costs ~150 chars of round-trip — not 50K of file content. You can iterate 10 times for the cost of one full-context read.

## Output discipline

The script's `console.log` is the *only* thing that enters context. Therefore:

- Print structured JSON, not free-form text. The agent re-parses it cleaner than prose.
- Print *only* the answer; no debug, no progress.
- If you need progress for the user, print it to stderr (`console.error`) — by default, sandboxes don't stream stderr to the agent.

## Patterns

### Pattern 1: Aggregate over many files

```js
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
function* walk(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}
let total = 0;
for (const p of walk('src')) if (p.endsWith('.ts')) total += readFileSync(p, 'utf8').split('\n').length;
console.log(JSON.stringify({ totalLines: total }));
```

### Pattern 2: Find callers of a function (better than grep+read)

Use `execFileNoThrow` from the WOTANN utils to safely run git from the sandbox script:

```js
import { execFileNoThrow } from '../utils/execFileNoThrow.js';
const r = await execFileNoThrow('git', ['grep', '-nE', String.raw`\bfoo\(`, '--break', '--heading']);
const byFile = {};
for (const line of r.stdout.split('\n').slice(0, 200)) {
  const m = line.match(/^([^:]+):(\d+):/);
  if (m) (byFile[m[1]] ??= []).push(parseInt(m[2]));
}
console.log(JSON.stringify(byFile, null, 2));
```

### Pattern 3: Compare two large objects

```js
import { readFileSync } from 'node:fs';
const a = JSON.parse(readFileSync('configA.json'));
const b = JSON.parse(readFileSync('configB.json'));
function diff(a, b, path = '') {
  const out = [];
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  for (const k of keys) {
    const pa = a?.[k], pb = b?.[k];
    if (typeof pa === 'object' && typeof pb === 'object') out.push(...diff(pa, pb, `${path}.${k}`));
    else if (pa !== pb) out.push({ path: `${path}.${k}`, a: pa, b: pb });
  }
  return out;
}
console.log(JSON.stringify(diff(a, b), null, 2));
```

### Pattern 4: Process logs into a frequency table

```js
import { readFileSync } from 'node:fs';
const lines = readFileSync('app.log', 'utf8').split('\n');
const errors = {};
for (const l of lines) {
  const m = l.match(/ERROR (\w+):/);
  if (m) errors[m[1]] = (errors[m[1]] ?? 0) + 1;
}
const top10 = Object.entries(errors).sort((a, b) => b[1] - a[1]).slice(0, 10);
console.log(JSON.stringify(Object.fromEntries(top10), null, 2));
```

## Telemetry

WOTANN's telemetry tracks `tokensSavedByThinkInCode` per session. After a session, run `wotann context report` to see the savings — typical aggregation tasks hit 50-95% reduction.

## Anti-patterns

- **Don't think-in-code for tasks requiring synthesis.** "Refactor this function" requires understanding the code, not aggregating it.
- **Don't print the entire dataset.** That defeats the purpose.
- **Don't write a 500-line script when 10 lines work.** This skill is about minimizing the agent's *input*, not minimizing the script's elegance.
- **Don't stop at the first run.** If the answer is wrong, iterate the script — each iteration is cheap.
- **Don't switch back to in-context reads after the script returns.** That re-loses what you saved.
- **Always use `execFileNoThrow` from `src/utils/execFileNoThrow.ts` for shelling out.** `child_process.exec` shell-escapes user input poorly and is a command-injection risk on untrusted input. The WOTANN sandbox blocks raw `exec`.
