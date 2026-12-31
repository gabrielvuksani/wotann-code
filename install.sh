#!/usr/bin/env bash
# WOTANN — one-command install
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/gabrielvuksani/wotann-code/main/install.sh | bash
#   ./install.sh              # install from npm (when published)
#   ./install.sh --local      # install from current working directory
#
# Idempotent: safe to re-run.

set -euo pipefail

BOLD='\033[1m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
DIM='\033[2m'
NC='\033[0m'

INSTALL_MODE="npm"
for arg in "$@"; do
  case "$arg" in
    --local) INSTALL_MODE="local" ;;
    --help|-h)
      echo "Usage: $0 [--local]"
      echo "  --local  Install from the current directory (use when developing)."
      exit 0
      ;;
  esac
done

OS_NAME="$(uname -s)"
case "$OS_NAME" in
  Darwin) PLATFORM="macos" ;;
  Linux)  PLATFORM="linux" ;;
  *) echo -e "${RED}Unsupported OS: $OS_NAME${NC}"; exit 1 ;;
esac

# Ensure we can find npm-global bin dirs on both platforms. S4-7: Linux +
# nvm'd Node was missing — when `curl … | bash` runs as a subshell, the
# nvm init isn't sourced, so Node ends up off PATH. Cover both platforms.
case "$PLATFORM" in
  macos)
    for p in "/opt/homebrew/bin" "/usr/local/bin" "$HOME/.nvm/versions/node/$(command -v node >/dev/null && node -v | sed 's/v//' || echo NONE)/bin"; do
      case ":$PATH:" in *":$p:"*) ;; *) PATH="$p:$PATH" ;; esac
    done
    ;;
  linux)
    # Source nvm if it's installed so the nvm'd Node becomes available.
    if [ -s "$HOME/.nvm/nvm.sh" ]; then
      # shellcheck disable=SC1091
      . "$HOME/.nvm/nvm.sh"
    fi
    for p in "/usr/local/bin" "$HOME/.local/bin" "$HOME/.npm-global/bin"; do
      case ":$PATH:" in *":$p:"*) ;; *) PATH="$p:$PATH" ;; esac
    done
    ;;
esac
export PATH

echo ""
echo -e "${CYAN}${BOLD} __        _____  _____  _    _   _ _   _ ${NC}"
echo -e "${CYAN}${BOLD} \\ \\      / / _ \\|_   _|/ \\  | \\ | | \\ | |${NC}"
echo -e "${CYAN}${BOLD}  \\ \\ /\\ / / | | | | | / _ \\ |  \\| |  \\| |${NC}"
echo -e "${CYAN}${BOLD}   \\ V  V /| |_| | | |/ ___ \\| |\\  | |\\  |${NC}"
echo -e "${CYAN}${BOLD}    \\_/\\_/  \\___/  |_/_/   \\_\\_| \\_|_| \\_|${NC}"
echo ""
echo -e "${DIM}The All-Father of AI Agent Harnesses${NC}"
echo ""

# ---------------------------------------------------------------- Node check
require_node_version=22

if ! command -v node >/dev/null 2>&1; then
  echo -e "${YELLOW}Node.js not found. Installing Node 22 via nvm...${NC}"
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
  nvm install 22
  nvm use 22
  echo -e "${GREEN}OK: Node.js installed${NC}"
  echo -e "${DIM}  Re-open your terminal for Node to be on PATH in new shells.${NC}"
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt "$require_node_version" ]; then
  echo -e "${RED}Node ${NODE_MAJOR} detected. WOTANN requires Node >= ${require_node_version}.${NC}"
  echo -e "${DIM}  Upgrade via: nvm install ${require_node_version} && nvm use ${require_node_version}${NC}"
  exit 1
fi
echo -e "${GREEN}OK: Node $(node -v)${NC}"

if ! command -v npm >/dev/null 2>&1; then
  echo -e "${RED}npm not found. Install Node with npm bundled.${NC}"
  exit 1
fi

# ---------------------------------------------------------------- Disk-space pre-flight
# Partial installs are the #1 silent-failure class on disk-pressured
# systems: `npm install -g` exits 0, but dist/index.js gets truncated
# during the atomic rename, leaving a wotann binary on PATH that runs
# `node empty.js` → exits 0 with zero output. Refuse install when free
# space is below 5GB so the user notices BEFORE the install pretends
# to succeed. Override with WOTANN_FORCE_INSTALL=1 if you know better.
AVAIL_KB="$(df -k "$HOME" 2>/dev/null | awk 'NR==2 {print $4}')"
if [ -n "${AVAIL_KB:-}" ] && [ "$AVAIL_KB" -lt 5242880 ]; then
  AVAIL_GB="$(( AVAIL_KB / 1048576 ))"
  echo -e "${YELLOW}WARN: Only ${AVAIL_GB}GB free on \$HOME — risky for npm install -g.${NC}"
  echo -e "${DIM}      Below 5GB, partial installs can leave a broken binary on PATH"
  echo -e "${DIM}      (causes 'wotann does nothing'). Free some space or override:${NC}"
  echo -e "${DIM}        WOTANN_FORCE_INSTALL=1 ./install.sh${NC}"
  if [ "${WOTANN_FORCE_INSTALL:-0}" != "1" ]; then
    exit 1
  fi
fi

# ---------------------------------------------------------------- Idempotency
# Broken-install detection: if wotann is on PATH but `--version` doesn't
# print a `\d+\.\d+\.\d+` within 5 seconds, the previous install is
# half-applied. Uninstall before reinstalling so we don't keep the
# broken bin on PATH and shadow the fresh `npm install -g` we're about
# to run. This is the failure mode that masked 3 prior "fixes" — see
# case_npm_install_global_postinstall.md.
if command -v wotann >/dev/null 2>&1; then
  CURRENT="$(perl -e 'alarm 5; exec @ARGV' wotann --version 2>/dev/null || true)"
  if [ -z "$CURRENT" ] || ! printf "%s" "$CURRENT" | grep -qE "^[0-9]+\.[0-9]+\.[0-9]+"; then
    echo -e "${YELLOW}Existing wotann install is broken (no version output).${NC}"
    echo -e "${DIM}Uninstalling before fresh install...${NC}"
    npm uninstall -g wotann >/dev/null 2>&1 || true
    hash -r 2>/dev/null || true
  else
    echo -e "${DIM}Existing install detected: ${CURRENT}. Reinstalling...${NC}"
  fi
fi

# ---------------------------------------------------------------- Install
if [ "$INSTALL_MODE" = "local" ]; then
  if [ ! -f "package.json" ]; then
    echo -e "${RED}--local specified but no package.json in current dir.${NC}"
    exit 1
  fi
  echo -e "${CYAN}Installing WOTANN from local source...${NC}"
  npm install
  npm run build
  npm install -g .
else
  echo -e "${CYAN}Installing WOTANN from npm...${NC}"
  if ! npm install -g wotann 2>/dev/null; then
    # npm registry install failed (likely because wotann isn't published yet
    # — verified 2026-05-02: 404). Two recovery paths:
    #   (1) cwd IS the wotann repo (developer running `./install.sh` locally)
    #   (2) cwd is NOT the wotann repo (user ran `curl … | bash` from $HOME).
    # Detect via a strict check (package.json exists AND its name is wotann)
    # so we don't blindly run `npm run build` in some unrelated package.json
    # the user happens to have at cwd — which is the bug we hit on the first
    # round of this script when an unrelated cwd shadowed the build path.
    LOCAL_REPO=0
    if [ -f "package.json" ] && grep -q '"name"[[:space:]]*:[[:space:]]*"wotann"' package.json 2>/dev/null; then
      LOCAL_REPO=1
    fi
    if [ "$LOCAL_REPO" = "1" ]; then
      echo -e "${DIM}npm registry install failed — building from local wotann repo at cwd.${NC}"
      npm install
      npm run build
      npm install -g .
    else
      # We're being run via `curl … | bash`. Clone wotann into a temp dir
      # and install from there. Requires git on PATH.
      if ! command -v git >/dev/null 2>&1; then
        echo -e "${RED}wotann not on npm yet AND git not found on PATH.${NC}"
        echo -e "${DIM}  Install git first, OR clone the repo manually and re-run with --local:${NC}"
        echo -e "${DIM}    git clone https://github.com/gabrielvuksani/wotann-code.git${NC}"
        echo -e "${DIM}    cd wotann && ./install.sh --local${NC}"
        exit 1
      fi
      echo -e "${DIM}npm registry install failed — cloning repo to temp dir for build.${NC}"
      WOTANN_TMP="$(mktemp -d -t wotann-install.XXXXXX)"
      cleanup() { rm -rf "$WOTANN_TMP"; }
      trap cleanup EXIT
      git clone --depth=1 https://github.com/gabrielvuksani/wotann-code.git "$WOTANN_TMP/repo" \
        || { echo -e "${RED}git clone failed.${NC}"; exit 1; }
      (cd "$WOTANN_TMP/repo" && npm install && npm run build && npm install -g .) \
        || { echo -e "${RED}Build from cloned repo failed.${NC}"; exit 1; }
    fi
  fi
fi

# ---------------------------------------------------------------- Verify
if ! command -v wotann >/dev/null 2>&1; then
  # Account for user-scoped npm prefixes that may not be on PATH.
  NPM_BIN="$(npm bin -g 2>/dev/null || npm prefix -g)/bin"
  case ":$PATH:" in *":$NPM_BIN:"*) ;; *) PATH="$NPM_BIN:$PATH" ;; esac
fi
if command -v wotann >/dev/null 2>&1; then
  # Post-install verification: a successful `npm install -g` doesn't
  # imply a working binary. Time-limit the version probe so a hang
  # from a partially-installed dist/index.js doesn't lock the script.
  VERIFY_OUT="$(perl -e 'alarm 10; exec @ARGV' wotann --version 2>&1 || true)"
  if [ -z "$VERIFY_OUT" ] || ! printf "%s" "$VERIFY_OUT" | grep -qE "^[0-9]+\.[0-9]+\.[0-9]+"; then
    echo -e "${RED}ERROR: wotann installed but \`--version\` returned no version string.${NC}"
    echo -e "${DIM}        Captured output: ${VERIFY_OUT:-<empty>}${NC}"
    echo -e "${DIM}        This is the partial-install class — likely disk pressure or"
    echo -e "${DIM}        a postinstall script that didn't complete. Recovery:${NC}"
    echo -e "${DIM}          npm uninstall -g wotann${NC}"
    echo -e "${DIM}          # free disk space (need ≥5GB), then re-run install.sh${NC}"
    exit 1
  fi
  echo -e "${GREEN}OK: WOTANN ${VERIFY_OUT} installed and verified${NC}"
else
  echo -e "${RED}wotann command still not on PATH. Add npm global bin to PATH:${NC}"
  echo -e "${DIM}  export PATH=\"\$(npm bin -g):\$PATH\"${NC}"
  exit 1
fi

# ---------------------------------------------------------------- Detect providers
# Gap-5 fix: prior implementation only checked 5 of 19 supported providers
# (Anthropic, OpenAI, Codex, Copilot, Ollama). Users with GROQ_API_KEY or
# any other supported key already exported saw "No providers detected"
# and were told to run `wotann init --free` even though they had a working
# free provider. This now covers the full ProviderName union from
# src/core/types.ts so first-run UX matches reality.
echo ""
echo -e "${CYAN}Detecting providers...${NC}"
PROVIDERS_FOUND=0

# ── Frontier providers (subscription / API key) ──
if [ -n "${ANTHROPIC_API_KEY:-}" ] || [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || [ -f "$HOME/.claude/credentials.json" ]; then
  echo -e "${GREEN}  - Anthropic (Claude)${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi
if [ -n "${OPENAI_API_KEY:-}" ]; then
  echo -e "${GREEN}  - OpenAI${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi
if [ -f "$HOME/.codex/auth.json" ] || [ -n "${CODEX_API_KEY:-}" ]; then
  echo -e "${GREEN}  - ChatGPT Codex${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi
if [ -n "${GH_TOKEN:-}" ] || [ -n "${GITHUB_TOKEN:-}" ]; then
  echo -e "${GREEN}  - GitHub Copilot${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi
if [ -n "${GEMINI_API_KEY:-}" ] || [ -n "${GOOGLE_AI_API_KEY:-}" ]; then
  echo -e "${GREEN}  - Google Gemini${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi
# ── Aggregator / cross-provider router ──
# OpenRouter is the escape hatch for the long-tail providers we
# dropped from the first-class set: Mistral, DeepSeek, xAI Grok,
# Perplexity, Together, Fireworks, SambaNova, Groq, Cerebras, AWS
# Bedrock, Azure OpenAI, Google Vertex AI all reachable via
# `<vendor>/<model>` slugs through OPENROUTER_API_KEY.
if [ -n "${OPENROUTER_API_KEY:-}" ]; then
  echo -e "${GREEN}  - OpenRouter${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi

# ── Local + open-model router ──
if command -v ollama >/dev/null 2>&1; then
  echo -e "${GREEN}  - Ollama (local, free)${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi
if [ -n "${HF_TOKEN:-}" ] || [ -n "${HUGGINGFACE_API_KEY:-}" ] || [ -n "${HUGGING_FACE_HUB_TOKEN:-}" ]; then
  echo -e "${GREEN}  - HuggingFace${NC}"
  PROVIDERS_FOUND=$((PROVIDERS_FOUND + 1))
fi

# S4-7 — offer to install Ollama when no providers are detected. Gated behind
# WOTANN_INSTALL_OLLAMA=1 by default so we don't silently pull 700 MB over a
# curl-pipe install; flag discovery gives the user an explicit opt-in.
if [ "$PROVIDERS_FOUND" -eq 0 ]; then
  echo -e "${YELLOW}  No providers detected.${NC}"

  if [ "${WOTANN_INSTALL_OLLAMA:-0}" = "1" ] && ! command -v ollama >/dev/null 2>&1; then
    echo -e "${CYAN}  Installing Ollama (WOTANN_INSTALL_OLLAMA=1)...${NC}"
    if [ "$PLATFORM" = "macos" ]; then
      # The official installer respects sudo prompts; we don't
      # swallow them — the user must opt into elevation.
      curl -fsSL https://ollama.ai/install.sh | sh
    elif [ "$PLATFORM" = "linux" ]; then
      curl -fsSL https://ollama.ai/install.sh | sh
    fi
    if command -v ollama >/dev/null 2>&1; then
      echo -e "${GREEN}  OK: Ollama installed. Start with: ollama serve${NC}"
      echo -e "${DIM}  Pull a model: ollama pull gemma3${NC}"
    else
      echo -e "${YELLOW}  Ollama install failed. Install manually: https://ollama.ai${NC}"
    fi
  else
    echo -e "${DIM}  Run: wotann init --free  (Ollama + free APIs)${NC}"
    echo -e "${DIM}  Or:  wotann init         (guided setup)${NC}"
    if ! command -v ollama >/dev/null 2>&1; then
      echo -e "${DIM}  Install Ollama: WOTANN_INSTALL_OLLAMA=1 re-run this script${NC}"
      echo -e "${DIM}                   or visit https://ollama.ai${NC}"
    fi
  fi
fi

echo ""
echo -e "${GREEN}${BOLD}Next steps:${NC}"
echo -e "  ${CYAN}wotann${NC}              Start the interactive TUI"
echo -e "  ${CYAN}wotann init${NC}         Configure a workspace"
echo -e "  ${CYAN}wotann init --free${NC}  Free-tier setup (Ollama)"
echo -e "  ${CYAN}wotann --help${NC}       See all commands"
echo ""
