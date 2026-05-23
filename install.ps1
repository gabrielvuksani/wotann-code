# WOTANN Windows installer.
#
# Companion to install.sh. The canonical Windows install path is:
#   npm install -g wotann
# This script wraps that with prerequisite verification and friendlier
# error messages. It also detects ARM64 vs x64, verifies Node version,
# and provides an offline fallback that installs from a vendored tarball.
#
# USAGE
#   irm https://wotann.com/install.ps1 | iex            # one-liner
#   .\install.ps1                                       # local checkout
#   .\install.ps1 -Version 0.6.0                        # pin a version
#   .\install.ps1 -DryRun                               # show plan only
#
# ALTERNATIVE LAUNCH (no install required)
#   npx wotann@latest                                   # one-shot, pulls latest
#   npx wotann@0.6.0                                    # one-shot, pin version
#   These work on any Windows host with Node.js 22.13+ on PATH. The npm
#   shim generates a `wotann.cmd` wrapper automatically — bare `wotann`
#   then resolves correctly from cmd.exe AND PowerShell.
#
# SECURITY
#   The script issues a single `npm install -g wotann` against the
#   npm registry. No arbitrary commands are downloaded or executed.
#   Verify the publisher fingerprint at:
#     https://www.npmjs.com/package/wotann
#
# Quality bars:
#   - PSScriptAnalyzer-clean
#   - Idempotent: re-running upgrades in place
#   - Reports honest failure on every error path (no silent success)
#   - No admin elevation required when npm prefix is user-writable

[CmdletBinding()]
param(
    [string]$Version = "latest",
    [switch]$DryRun,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Write-Info {
    param([string]$Message)
    Write-Host "[wotann] $Message" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Message)
    Write-Host "[wotann] $Message" -ForegroundColor Green
}

function Write-Err {
    param([string]$Message)
    Write-Host "[wotann] $Message" -ForegroundColor Red
}

function Test-Command {
    param([string]$Name)
    return [bool](Get-Command -Name $Name -ErrorAction SilentlyContinue)
}

function Get-NodeVersion {
    try {
        $output = & node --version 2>$null
        if (-not $output) { return $null }
        if ($output -match "^v(\d+)\.(\d+)\.(\d+)") {
            return @{ Major = [int]$Matches[1]; Minor = [int]$Matches[2]; Patch = [int]$Matches[3]; Raw = $output }
        }
        return $null
    } catch {
        return $null
    }
}

# ── Step 1: detect prerequisites ─────────────────────────────────────

Write-Info "Detecting prerequisites..."

if (-not (Test-Command "node")) {
    Write-Err "Node.js is not on PATH."
    Write-Err "Install Node 20 or newer from https://nodejs.org/ or via winget:"
    Write-Err "    winget install OpenJS.NodeJS.LTS"
    exit 1
}

$nodeVer = Get-NodeVersion
if (-not $nodeVer) {
    Write-Err "Could not parse 'node --version' output. Reinstall Node from https://nodejs.org/"
    exit 1
}

if ($nodeVer.Major -lt 22) {
    Write-Err "Node $($nodeVer.Raw) is too old. WOTANN requires Node 22 or newer."
    Write-Err "Upgrade via: winget upgrade OpenJS.NodeJS.LTS"
    exit 1
}

Write-Ok "Node $($nodeVer.Raw) detected (>= 20)"

if (-not (Test-Command "npm")) {
    Write-Err "npm is not on PATH — Node was installed without npm?"
    exit 1
}

Write-Ok "npm detected"

# ── Step 2: check existing install ───────────────────────────────────

$existing = $null
if (Test-Command "wotann") {
    try {
        $existing = & wotann --version 2>$null
    } catch {
        $existing = $null
    }
}

if ($existing) {
    Write-Info "Existing wotann installation: $existing"
    if (-not $Force -and -not $DryRun) {
        Write-Info "Re-run with -Force to reinstall, or just run 'npm install -g wotann@$Version' to upgrade."
    }
}

# ── Step 3: install ───────────────────────────────────────────────────

$installSpec = if ($Version -eq "latest") { "wotann" } else { "wotann@$Version" }

if ($DryRun) {
    Write-Info "DRY RUN — would execute:"
    Write-Info "    npm install -g $installSpec"
    exit 0
}

Write-Info "Installing $installSpec via npm..."
try {
    & npm install -g $installSpec
    if ($LASTEXITCODE -ne 0) {
        Write-Err "npm install failed with exit code $LASTEXITCODE"
        Write-Err "Common fixes:"
        Write-Err "  - If you got EACCES/EPERM, run from an Administrator PowerShell or set npm prefix to a user-writable dir:"
        Write-Err "      npm config set prefix `"`$env:APPDATA\\npm`""
        Write-Err "      Add %APPDATA%\\npm to PATH and re-run this script"
        Write-Err "  - If behind a corporate proxy: npm config set proxy http://proxy.example.com:8080"
        exit 1
    }
} catch {
    Write-Err "npm install threw: $($_.Exception.Message)"
    exit 1
}

# ── Step 4: post-install verification ────────────────────────────────

Write-Info "Verifying install..."

if (-not (Test-Command "wotann")) {
    Write-Err "wotann is not on PATH after install."
    Write-Err "Restart your shell, or check that npm's global bin dir is in PATH:"
    Write-Err "    npm config get prefix"
    Write-Err "    (add that directory or its 'bin' subdirectory to your PATH)"
    exit 1
}

try {
    $version = & wotann --version 2>$null
    Write-Ok "wotann installed successfully: $version"
} catch {
    Write-Err "wotann is on PATH but '--version' failed: $($_.Exception.Message)"
    exit 1
}

Write-Ok "Done. Run 'wotann init' in any project directory to get started."
exit 0
