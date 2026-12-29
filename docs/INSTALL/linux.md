# Installing WOTANN on Linux

What actually works today on Linux, grounded in `install.sh`,
`Formula/wotann.rb`, `package.json`, and the published GitHub release
assets for the latest tag (`v0.5.53`).

## What ships for Linux today

The release pipeline (`.github/workflows/release.yml`) ships a fixed
8-asset set. The Linux-relevant ones, confirmed present on the latest
GitHub release:

| Asset | What it is |
|---|---|
| `wotann-<ver>-linux-x64.tar.gz` | CLI single-executable (SEA) tarball |
| `wotann-<ver>-linux-x64.tar.gz.sha256` | Checksum |

> **There is no AppImage, no `.deb`, and no `.rpm`.** Searched the repo
> and the release asset list — none are produced. The only Linux
> artifacts are the npm package, the `linux-x64` SEA tarball, and the
> Homebrew (Linuxbrew) formula. There is **no GUI desktop build for
> Linux** — the Tauri DMG/MSI targets are macOS/Windows only.

> **x64 only.** Per `Formula/wotann.rb` comments and the release
> workflow, `linux-arm64` is **not built** (the SEA fuse sentinel is
> only reliable in the official statically-linked Node for x64 — see
> `docs/SEA_BUILD_ENVIRONMENTAL_GATE.md`). ARM64 Linux must use the npm
> path (Node is cross-arch).

---

## Prerequisites

- A 64-bit Linux distro.
- **Node.js >= 22.13.0** for the npm path (the `engines` field in
  `package.json`; `install.sh` hard-requires Node major >= 22).
- `npm` (bundled with Node).
- `git` only if you use the script's clone-and-build fallback path
  (`install.sh` lines 138-152).

Install Node (example, distro-dependent):

```bash
# nvm is the path install.sh itself uses on Linux
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
. "$HOME/.nvm/nvm.sh"
nvm install 22 && nvm use 22
```

---

## Option 1 — npm (recommended, all architectures)

Canonical, always-current path:

```bash
npm install -g wotann
```

One-shot without installing:

```bash
npx wotann@latest
```

## Option 2 — one-line installer script

`install.sh` detects Linux (`uname -s` → `Linux`), sources `nvm` if
present so an nvm'd Node is on PATH (this was a real bug fixed in the
script — see comment "S4-7"), then runs `npm install -g wotann`. If the
registry install fails and `git` is present, it clones the repo to a
temp dir and builds from source.

```bash
curl -fsSL https://raw.githubusercontent.com/gabrielvuksani/wotann-code/main/install.sh | bash
```

From a local checkout:

```bash
./install.sh --local
```

Optional: set `WOTANN_INSTALL_OLLAMA=1` before running to have the
script also install Ollama (off by default so a curl-pipe install does
not silently pull ~700 MB — see `install.sh` lines 224-253):

```bash
WOTANN_INSTALL_OLLAMA=1 curl -fsSL https://raw.githubusercontent.com/gabrielvuksani/wotann-code/main/install.sh | bash
```

## Option 3 — Homebrew on Linux (x64 only)

The formula `Formula/wotann.rb` has a `linux-x64` URL. No tap repo
exists yet, so only direct-from-repo works:

```bash
brew install --build-from-source gabrielvuksani/wotann/wotann
```

It downloads `wotann-<ver>-linux-x64.tar.gz` and installs the single
`wotann` binary.

## Option 4 — raw SEA tarball

For a no-Node, no-npm install on x64:

```bash
curl -fsSL -O https://github.com/gabrielvuksani/wotann-code/releases/download/v<ver>/wotann-<ver>-linux-x64.tar.gz
curl -fsSL -O https://github.com/gabrielvuksani/wotann-code/releases/download/v<ver>/wotann-<ver>-linux-x64.tar.gz.sha256
sha256sum -c wotann-<ver>-linux-x64.tar.gz.sha256
tar -xzf wotann-<ver>-linux-x64.tar.gz
sudo install -m 0755 wotann /usr/local/bin/wotann
```

---

## Verify the install

```bash
wotann --version
```

This is the same smoke test the Homebrew formula runs (must exit 0 and
print a version string).

First run:

```bash
wotann init          # guided setup
wotann init --free   # Ollama + free tiers, fully local
wotann               # interactive TUI
```

---

## Troubleshooting

**`wotann: command not found`** — npm global bin not on PATH. The
script adds `/usr/local/bin`, `$HOME/.local/bin`, and
`$HOME/.npm-global/bin` (see `install.sh` lines 54-56). Manually:

```bash
export PATH="$(npm bin -g):$PATH"
```

**Node found by your shell but not by `curl … | bash`** — when piped to
bash, nvm init in `~/.bashrc` is not sourced. The script handles this by
sourcing `$HOME/.nvm/nvm.sh` itself; if you call npm manually, run
`. "$HOME/.nvm/nvm.sh"` first.

**`EACCES` on `npm install -g`** — set a user-writable npm prefix:

```bash
npm config set prefix "$HOME/.npm-global"
export PATH="$HOME/.npm-global/bin:$PATH"
```

**ARM64 box, Homebrew/tarball fails** — expected; `linux-arm64` is not
a built target. Use `npm install -g wotann`.

**No GUI** — there is intentionally no Linux desktop app. Use the
CLI/TUI (`wotann`).

---

## Honest status

**Shippable today (CLI/TUI only).** The npm package works on every
architecture; the `linux-x64` SEA tarball and Linuxbrew formula work on
x64. Grounded caveats: **no AppImage/DEB/RPM, no Linux GUI desktop
build, and no `arm64` binary** — ARM64 Linux is npm-only, and Homebrew
requires `--build-from-source` (no tap repo published).
