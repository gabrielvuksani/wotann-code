#!/usr/bin/env bash
# regen-icons.sh — convenience wrapper around scripts/regen-icons.mjs
# Re-derives every WOTANN surface icon from branding/wotann-logo-mark.svg.
# See scripts/regen-icons.mjs for the actual implementation.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "${HERE}/regen-icons.mjs" "$@"
