---
name: codebase-recon
description: Reconnaissance pass through git history and structure before reading code — finds hotspots, bug magnets, and bus-factor risks
context: fork
paths: []
---

# Codebase Reconnaissance

Use this BEFORE you read code in a project you're new to (or haven't touched in months). Reduces blind exploration; gets you to the right files in 5 minutes instead of 30.

## When to use

- You just `git clone`d an unfamiliar repo and need to make a non-trivial change.
- You're picking up a feature in a part of the codebase you haven't touched in 3+ months.
- You're auditing a codebase for security/quality and need to know "where do I look first."
- A teammate asks "why does X behave this way?" and you don't already know.

## Workflow

### 1. Project shape (60 seconds)

```bash
# Top-level layout
ls -la
cat README.md 2>/dev/null | head -80
cat CLAUDE.md AGENTS.md GEMINI.md 2>/dev/null | head -80

# Languages and ratio
find . -type f -name "*.ts" -o -name "*.tsx" -o -name "*.py" -o -name "*.swift" -o -name "*.rs" -o -name "*.go" \
  | xargs wc -l 2>/dev/null | tail -1
```

### 2. Bug-magnet hotspots (60 seconds)

```bash
# Files with the most commits — these are where the action happens
git log --pretty=format: --name-only --since="6.months.ago" \
  | grep -v '^$' | sort | uniq -c | sort -rn | head -20

# Files with the most BUG-FIX commits — these are where bugs live
git log --pretty=format: --name-only --grep='fix\|bug' \
  --since="6.months.ago" | grep -v '^$' | sort | uniq -c | sort -rn | head -10

# Files with the most authors — these are where contention/coordination happens
git log --pretty=format:"%an %P" --since="1.year.ago" --name-only \
  | awk '/^[a-zA-Z]/{a=$1} /^[^a-zA-Z]/&&NF{print a, $0}' \
  | sort -u -k2 | awk '{print $2}' | sort | uniq -c | sort -rn | head -10
```

### 3. Recent activity (30 seconds)

```bash
# Last 20 commits with stat
git log --oneline --stat --no-merges -n 20 | head -100

# Currently uncommitted work (am I about to step on someone's branch?)
git status -s
git diff --stat HEAD..origin/main 2>/dev/null
```

### 4. Bus-factor signals (30 seconds)

```bash
# Single-author files — high bus-factor risk
git log --pretty=format:"%an" --name-only \
  | awk 'BEGIN{RS=""} {n=split($0,lines,"\n"); a=lines[1]; for(i=2;i<=n;i++) if(lines[i]) print a"|"lines[i]}' \
  | sort | uniq -c | sort -rn \
  | awk '$1==1{print}' | head -10
```

### 5. Test density check

```bash
# Ratio of test files to source files in directories you'll touch
find src/<target-dir> -name "*.ts" | wc -l
find tests/ -name "*<target>*" -o -name "<target>*.test.*" | wc -l
```

### 6. Synthesize

After running 1–5, write a 5-bullet summary BEFORE opening any source file:

- **Project shape**: language, monolith vs multi-package, top-level dirs of interest
- **Hotspots**: 3 files I should read first because they change a lot
- **Bug magnets**: 2 files with the most fix-commits
- **Bus-factor risks**: 1 file with one author who isn't around
- **Test coverage signal**: do my target dirs have tests?

Then start reading code.

## Anti-patterns (do NOT do these)

- Open a random file because the name looks promising. Use the hotspot list.
- Read files with 0 recent commits — they're stable; you don't need them yet.
- Skip the `git log --grep='fix'` step; bug-magnets are the highest-information files in any codebase.
- Read the full README; skim for architecture diagrams and skip prose.

## Why this works

The Pareto principle for codebases: 80% of the value lives in 20% of the files. Git history is the highest-signal heuristic for finding those 20% — better than directory size, line count, or filename keywords. A file with 50 commits in 6 months is *where the work is happening*; a file with 0 commits is *out of scope*.
