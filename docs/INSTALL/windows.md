# Installing WOTANN on Windows

What actually works today on Windows, grounded in `install.ps1`,
`package.json`, `desktop-app/src-tauri/tauri.conf.json`, and the
published GitHub release assets for the latest tag (`v0.5.53`).

## What ships for Windows today

The release pipeline (`.github/workflows/release.yml`) ships a fixed
8-asset set. The Windows-relevant one, confirmed present on the latest
GitHub release:

| Asset | What it is |
|---|---|
| `wotann-<ver>-windows-x64.exe` | CLI single-file SEA executable |
| `wotann-<ver>-windows-x64.exe.sha256` | Checksum |

> **There is no MSI installer and no Windows GUI desktop build.**
> Searched the repo and the release asset list — the Tauri bundle
> targets are `["dmg", "app"]` (macOS only, per `tauri.conf.json`).
> The supported Windows paths are: npm, `npx`, the raw `windows-x64.exe`
> SEA binary, and the `install.ps1` wrapper around npm.

> **x64 only.** The only Windows release binary is `windows-x64.exe`.
> ARM64 Windows must use the npm/`npx` path (Node is cross-arch).

---

## Prerequisites

- Windows 10 or 11.
- **Node.js >= 22.13.0** (the `engines` field in `package.json`;
  `install.ps1` hard-fails if Node major < 22 — see lines 94-98).
- npm (bundled with Node).

Install Node:

```powershell
winget install OpenJS.NodeJS.LTS
```

---

## Option 1 — npm (recommended)

Canonical path, works in cmd.exe and PowerShell (npm generates a
`wotann.cmd` shim so bare `wotann` resolves from both):

```powershell
npm install -g wotann
```

One-shot, no install:

```powershell
npx wotann@latest
npx wotann@0.6.0   # pin a version
```

## Option 2 — PowerShell installer script

`install.ps1` is a thin, security-conscious wrapper. It verifies Node
>= 22, checks for an existing install, then runs a single
`npm install -g wotann`. It downloads no arbitrary code — only the npm
package (see the SECURITY block at the top of `install.ps1`).

```powershell
irm https://wotann.com/install.ps1 | iex
```

Or via the raw GitHub URL (equivalent — used in the README):

```powershell
irm https://raw.githubusercontent.com/gabrielvuksani/wotann-code/main/install.ps1 | iex
```

From a local checkout, with options the script actually supports:

```powershell
.\install.ps1                 # install latest
.\install.ps1 -Version 0.6.0  # pin a version
.\install.ps1 -DryRun         # print the plan, change nothing
.\install.ps1 -Force          # reinstall over an existing install
```

`-DryRun` prints exactly `npm install -g <spec>` and exits 0 without
changing anything (verified in `install.ps1` lines 131-135).

## Option 3 — raw SEA executable (no Node required)

Download `wotann-<ver>-windows-x64.exe` from the
[Releases page](https://github.com/gabrielvuksani/wotann-code/releases),
verify it, rename to `wotann.exe`, and put it on your PATH.

```powershell
$ver = "<ver>"
Invoke-WebRequest "https://github.com/gabrielvuksani/wotann-code/releases/download/v$ver/wotann-$ver-windows-x64.exe" -OutFile wotann.exe
# Compare against the published .sha256:
Get-FileHash wotann.exe -Algorithm SHA256
```

---

## Verify the install

```powershell
wotann --version
```

If it does not resolve, restart your shell (PATH changes need a new
session) and re-check.

First run:

```powershell
wotann init          # guided setup
wotann init --free   # local-only (Ollama + free tiers)
wotann               # interactive TUI
```

---

## Troubleshooting

These are the exact failure paths `install.ps1` handles (lines 140-164):

**`EACCES` / `EPERM` during `npm install -g`** — npm prefix is not
user-writable. Either run from an Administrator PowerShell, or:

```powershell
npm config set prefix "$env:APPDATA\npm"
# then add %APPDATA%\npm to your PATH and re-run
```

**Behind a corporate proxy:**

```powershell
npm config set proxy http://proxy.example.com:8080
```

**`wotann` not on PATH after install** — `install.ps1` reports this
explicitly. Find the global bin dir and add it to PATH:

```powershell
npm config get prefix
# add that directory (or its 'bin' subdir) to PATH, then restart the shell
```

**Node too old** — `install.ps1` exits with a clear message if Node
major < 22. Upgrade:

```powershell
winget upgrade OpenJS.NodeJS.LTS
```

**ARM64 Windows** — no `windows-arm64` binary is built. Use
`npm install -g wotann` or `npx wotann@latest`.

---

## Honest status

**Shippable today (CLI/TUI only).** npm/`npx` work on all
architectures; the `windows-x64.exe` SEA binary and the `install.ps1`
wrapper work on x64. Grounded caveats: **no MSI installer and no
Windows GUI desktop app** (Tauri bundle targets are macOS-only in
`tauri.conf.json`), and **no `arm64` binary** — ARM64 Windows is
npm/`npx`-only.
