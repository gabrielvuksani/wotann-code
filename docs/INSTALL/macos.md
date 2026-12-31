# Installing WOTANN on macOS

This page documents what actually works today on macOS, grounded in the
real install artifacts in this repo (`install.sh`, `Formula/wotann.rb`,
`desktop-app/src-tauri/tauri.conf.json`, `package.json`, and the published
GitHub release assets for the latest tag).

## What ships for macOS today

The release pipeline (`.github/workflows/release.yml`) produces a fixed
8-asset set. The macOS-relevant ones, confirmed present on the latest
GitHub release (`v0.5.53`):

| Asset | What it is |
|---|---|
| `wotann-<ver>-macos-arm64.dmg` | Tauri 2 desktop GUI — drag-to-Applications |
| `wotann-<ver>-macos-arm64.dmg.sha256` | Checksum for the DMG |
| `wotann-<ver>-macos-arm64.tar.gz` | CLI single-executable (SEA) tarball |
| `wotann-<ver>-macos-arm64.tar.gz.sha256` | Checksum for the CLI tarball |

> **Apple Silicon only.** Per the comments in `Formula/wotann.rb` and
> the release workflow, **no `macos-x64` (Intel) artifact is built**.
> Intel Macs must use the npm path below (Node is cross-arch) or build
> from source. The DMG and SEA tarball are arm64-only.

The DMG GUI is **ad-hoc signed**, not Apple-notarized
(`tauri.conf.json` → `bundle.macOS.signingIdentity: null`). macOS
Gatekeeper will warn on first launch; see Troubleshooting.

---

## Prerequisites

- macOS 13 (Ventura) or newer. The Tauri bundle declares
  `minimumSystemVersion: "13.0"` in `tauri.conf.json`.
- For the npm/CLI path: **Node.js >= 22.13.0** (enforced by the
  `engines` field in `package.json`; `install.sh` hard-requires Node
  major >= 22).
- npm (bundled with Node).

Install Node if you don't have it:

```bash
brew install node@22
# or let install.sh bootstrap Node 22 via nvm (it does this automatically
# if `node` is missing — see install.sh lines 74-84)
```

---

## Option 1 — npm (recommended, works on Intel + Apple Silicon)

This is the canonical, always-current path. `wotann` is published to npm.

```bash
npm install -g wotann
```

One-shot, no global install:

```bash
npx wotann@latest
```

## Option 2 — one-line installer script

`install.sh` is a POSIX bootstrapper. It checks/installs Node 22 via
nvm if missing, then runs `npm install -g wotann`. If the npm registry
install fails it falls back to cloning + building from source.

```bash
curl -fsSL https://raw.githubusercontent.com/gabrielvuksani/wotann-code/main/install.sh | bash
```

From a local checkout (developers):

```bash
./install.sh --local
```

## Option 3 — Homebrew (Apple Silicon only)

The formula lives at `Formula/wotann.rb`. There is **no published tap
repo yet**, so the only working invocation today is direct-from-repo:

```bash
brew install --build-from-source gabrielvuksani/wotann/wotann
```

`brew tap gabrielvuksani/wotann && brew install wotann` is documented in
the formula header but will not work until the tap repo exists. The
formula pulls the `macos-arm64.tar.gz` release asset and installs the
single `wotann` binary.

## Option 4 — desktop GUI (DMG)

Download `wotann-<ver>-macos-arm64.dmg` from the
[GitHub Releases page](https://github.com/gabrielvuksani/wotann-code/releases),
verify it, mount it, and drag **WOTANN.app** to `/Applications`.

```bash
shasum -a 256 -c wotann-<ver>-macos-arm64.dmg.sha256
```

The desktop app embeds and auto-starts the KAIROS daemon (it bundles
`wotann-runtime/**` as a Tauri resource — see `tauri.conf.json`
`bundle.resources`).

---

## Verify the install

```bash
wotann --version
```

The Homebrew formula's own smoke test asserts `wotann --version` exits 0
and prints a version string, so this is the canonical health check.

First-run setup:

```bash
wotann init          # guided workspace setup
wotann init --free   # local-only setup (Ollama + free tiers)
wotann               # launches the interactive TUI
```

---

## Troubleshooting

**`wotann: command not found` after npm install** — the npm global bin
dir is not on PATH. `install.sh` (lines 158-168) handles this; manually:

```bash
export PATH="$(npm bin -g):$PATH"
```

Add that to `~/.zshrc` to persist it.

**`EACCES` during `npm install -g`** — your npm prefix is not
user-writable. Either prefix to a user dir or use the script which sets
up PATH for `/opt/homebrew/bin` and `/usr/local/bin` automatically.

**DMG "damaged / cannot be opened" / Gatekeeper block** — the DMG is
ad-hoc signed, not notarized (`signingIdentity: null` in
`tauri.conf.json`). The release pipeline never ad-hoc-signs the DMG
itself (Sequoia rejects ad-hoc-signed DMGs); the signature is on the
`.app` inside. After copying WOTANN.app to /Applications:

```bash
xattr -dr com.apple.quarantine /Applications/WOTANN.app
```

or right-click the app → Open → Open.

**Intel Mac, no DMG/Homebrew bottle** — expected. Intel is not a built
target. Use `npm install -g wotann`.

**Node too old** — `install.sh` exits with a clear message if Node
major < 22. Upgrade: `nvm install 22 && nvm use 22` or
`brew upgrade node@22`.

---

## Honest status

**Shippable today.** CLI via npm (Intel + Apple Silicon) and the
Apple-Silicon DMG are both built and published on the latest GitHub
release (`v0.5.53`). Caveats grounded in repo artifacts: the DMG is
ad-hoc signed (not notarized), and there is no Intel/`x64` binary or
Homebrew tap repo — Homebrew works only via `--build-from-source` on
Apple Silicon.
