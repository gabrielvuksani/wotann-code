#!/usr/bin/env bash
set -u

# Research repository health check.
#
# Safe for cron: read-only scans, no Terminal spawning, no mutation except the
# origin baseline file under ~/.wotann. Findings are printed as a punch-list.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename "$0")"
DEFAULT_RESEARCH_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)/research"
RESEARCH_DIR="${RESEARCH_DIR:-$DEFAULT_RESEARCH_DIR}"
STATE_DIR="${WOTANN_STATE_DIR:-$HOME/.wotann}"
ORIGIN_BASELINE="${ORIGIN_BASELINE:-$STATE_DIR/research-origins.tsv}"
LOG_FILE="${LOG_FILE:-$STATE_DIR/research-health.log}"
FSCK_TIMEOUT_SECONDS="${FSCK_TIMEOUT_SECONDS:-45}"

usage() {
  cat <<EOF
Usage: $(basename "$0") [--cron-line] [--write-cron-snippet]

Environment:
  RESEARCH_DIR      Research clone directory (default: $DEFAULT_RESEARCH_DIR)
  WOTANN_STATE_DIR  State/log directory (default: ~/.wotann)
  ORIGIN_BASELINE   Origin baseline TSV (default: ~/.wotann/research-origins.tsv)
  LOG_FILE          Cron log file (default: ~/.wotann/research-health.log)
  FSCK_TIMEOUT_SECONDS
                    Per-repo git fsck timeout; 0 disables fsck (default: 45)

Checks:
  1. Finder-duplicate ref files under */.git/refs/heads containing spaces.
  2. git fsck output containing error/fatal.
  3. origin URL drift against a persisted baseline.
EOF
}

cron_line() {
  printf '0 9 * * 1 RESEARCH_DIR=%q LOG_FILE=%q %q >> %q 2>&1\n' \
    "$RESEARCH_DIR" "$LOG_FILE" "$SCRIPT_PATH" "$LOG_FILE"
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

if [[ "${1:-}" == "--cron-line" ]]; then
  cron_line
  exit 0
fi

mkdir -p "$STATE_DIR"

if [[ "${1:-}" == "--write-cron-snippet" ]]; then
  cron_line > "$STATE_DIR/research-health.cron"
  printf 'wrote cron snippet: %s\n' "$STATE_DIR/research-health.cron"
  exit 0
fi

if [[ ! -d "$RESEARCH_DIR" ]]; then
  printf 'FAIL research directory not found: %s\n' "$RESEARCH_DIR"
  exit 2
fi

expected_origin_for() {
  repo="$1"
  [[ -f "$ORIGIN_BASELINE" ]] || return 0
  awk -F '\t' -v repo="$repo" '$1 == repo { print $2; exit }' "$ORIGIN_BASELINE"
}

run_git_fsck() {
  repo_dir="$1"
  if [[ "$FSCK_TIMEOUT_SECONDS" == "0" ]]; then
    return 0
  fi

  output_file="$(mktemp)"
  timeout_file="$(mktemp)"

  git -C "$repo_dir" fsck --connectivity-only --no-dangling --no-progress > "$output_file" 2>&1 &
  fsck_pid=$!

  (
    sleep "$FSCK_TIMEOUT_SECONDS"
    if kill -0 "$fsck_pid" 2>/dev/null; then
      printf 'timed out\n' > "$timeout_file"
      kill "$fsck_pid" 2>/dev/null
      sleep 1
      kill -9 "$fsck_pid" 2>/dev/null
    fi
  ) >/dev/null 2>&1 &
  watchdog_pid=$!

  wait "$fsck_pid" 2>/dev/null || true
  kill "$watchdog_pid" 2>/dev/null || true

  cat "$output_file"
  if [[ -s "$timeout_file" ]]; then
    printf 'fatal: git fsck timed out after %s seconds\n' "$FSCK_TIMEOUT_SECONDS"
  fi

  rm -f "$output_file" "$timeout_file"
}

issues=()
checked=0
baseline_tmp="$ORIGIN_BASELINE.tmp"
{
  printf '# WOTANN research origin baseline\n'
  printf '# repo\torigin\n'
} > "$baseline_tmp"

while IFS= read -r -d '' git_dir; do
  repo_dir="$(dirname "$git_dir")"
  repo_name="$(basename "$repo_dir")"
  checked=$((checked + 1))

  refs_dir="$git_dir/refs/heads"
  if [[ -d "$refs_dir" ]]; then
    while IFS= read -r duplicate_ref; do
      issues+=("$repo_name: duplicate ref file with spaces: ${duplicate_ref#$git_dir/}")
    done < <(find "$refs_dir" -type f -name '* *' -print 2>/dev/null)
  fi

  fsck_output="$(run_git_fsck "$repo_dir")"
  if printf '%s\n' "$fsck_output" | grep -Eiq '(^|[[:space:]])(error|fatal)(:|[[:space:]])'; then
    summary="$(printf '%s\n' "$fsck_output" | grep -Ei 'error|fatal' | head -5 | paste -sd ' ' -)"
    issues+=("$repo_name: git fsck reported corruption: $summary")
  fi

  origin_url="$(git config --file "$git_dir/config" --get remote.origin.url 2>/dev/null || true)"
  if [[ -z "$origin_url" ]]; then
    issues+=("$repo_name: missing origin remote")
  else
    expected_origin="$(expected_origin_for "$repo_name")"
    if [[ -n "$expected_origin" && "$expected_origin" != "$origin_url" ]]; then
      issues+=("$repo_name: origin drifted: expected $expected_origin got $origin_url")
    else
      printf '%s\t%s\n' "$repo_name" "$origin_url" >> "$baseline_tmp"
    fi
  fi
done < <(find "$RESEARCH_DIR" -mindepth 2 -maxdepth 2 -type d -name .git -print0 2>/dev/null)

sort -o "$baseline_tmp" "$baseline_tmp"
mv "$baseline_tmp" "$ORIGIN_BASELINE"

timestamp="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
printf '[%s] checked=%d research_dir=%s\n' "$timestamp" "$checked" "$RESEARCH_DIR"

if [[ "${#issues[@]}" -eq 0 ]]; then
  printf 'PASS no research clone corruption detected\n'
  exit 0
fi

printf 'FAIL %d issue(s) detected. Punch-list:\n' "${#issues[@]}"
for issue in "${issues[@]}"; do
  printf -- '- %s\n' "$issue"
done
printf '\nRecommended recovery: back up local changes, remove the damaged clone, and reclone from the recorded origin.\n'
exit 1
