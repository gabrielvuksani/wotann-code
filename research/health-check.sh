#!/usr/bin/env bash
# health-check.sh — one-shot WOTANN repo health gate.
#
# Runs five non-fatal checks and prints a single PASS / WARN / FAIL summary.
# Every check is wrapped so one failure never aborts the rest — you always
# get the full picture in one run.
#
#   1. npm audit                 (vulnerability severities)
#   2. npm run typecheck         (tsc --noEmit)
#   3. vitest smoke              (one fast, network-free core test)
#   4. git status --porcelain    (working-tree cleanliness)
#   5. node --version            (>= engines.node)
#
# Design constraints (intentional, do not "fix"):
#   - macOS bash 3.2 compatible: no associative arrays, no `mapfile`,
#     no `${var^^}`, no process substitution for the summary.
#   - NO `timeout` / `gtimeout` — neither exists on stock macOS.
#   - NO `set -e` — a failing check must NOT kill the script. Every
#     fallible command is followed by `|| true` and its exit code is
#     captured explicitly via `$?`.
#
# Exit code: 0 if overall PASS or WARN, 1 if overall FAIL. (Advisory —
# this is a human/CI signal, not a hard gate that hides other results.)

set -u

# --- locate repo root (script lives in research/) -------------------------
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
ROOT="$(cd "${HERE}/.." && pwd)"
cd "${ROOT}" || { echo "FATAL: cannot cd to repo root ${ROOT}"; exit 1; }

# --- tiny presentation helpers (no color dependency) ----------------------
SMOKE_TEST="tests/core/runtime-agent-loop.test.ts"
SECTION_NUM=0

section() {
  SECTION_NUM=$((SECTION_NUM + 1))
  echo ""
  echo "============================================================"
  echo "[${SECTION_NUM}] $1"
  echo "============================================================"
}

# Per-check verdicts (PASS / WARN / FAIL) — plain strings, bash 3.2 safe.
V_AUDIT="UNKNOWN"
V_TYPECHECK="UNKNOWN"
V_SMOKE="UNKNOWN"
V_GIT="UNKNOWN"
V_NODE="UNKNOWN"

DETAIL_AUDIT=""
DETAIL_TYPECHECK=""
DETAIL_SMOKE=""
DETAIL_GIT=""
DETAIL_NODE=""

echo "WOTANN repo health gate"
echo "repo : ${ROOT}"
echo "date : $(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo unknown)"

# =========================================================================
# 1. npm audit
# =========================================================================
section "npm audit — dependency vulnerabilities"
AUDIT_JSON="$(npm audit --json 2>/dev/null || true)"
if [ -z "${AUDIT_JSON}" ]; then
  V_AUDIT="WARN"
  DETAIL_AUDIT="npm audit produced no output (offline? registry down?)"
  echo "${DETAIL_AUDIT}"
else
  # Pull severity counts via node (already a dependency; jq may be absent).
  AUDIT_SUMMARY="$(printf '%s' "${AUDIT_JSON}" | node -e '
    let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{
      try{
        const j=JSON.parse(s);
        const m=(j.metadata&&j.metadata.vulnerabilities)||{};
        const c=n=>Number(m[n]||0);
        const crit=c("critical"),high=c("high"),mod=c("moderate"),low=c("low"),info=c("info");
        const total=c("total")||(crit+high+mod+low+info);
        console.log(`crit=${crit} high=${high} moderate=${mod} low=${low} info=${info} total=${total}`);
      }catch(e){console.log("PARSE_ERROR");}
    });
  ' 2>/dev/null || echo "PARSE_ERROR")"

  if [ "${AUDIT_SUMMARY}" = "PARSE_ERROR" ] || [ -z "${AUDIT_SUMMARY}" ]; then
    V_AUDIT="WARN"
    DETAIL_AUDIT="could not parse npm audit JSON"
    echo "${DETAIL_AUDIT}"
  else
    echo "severities: ${AUDIT_SUMMARY}"
    A_CRIT="$(printf '%s' "${AUDIT_SUMMARY}" | sed -n 's/.*crit=\([0-9][0-9]*\).*/\1/p')"
    A_HIGH="$(printf '%s' "${AUDIT_SUMMARY}" | sed -n 's/.*high=\([0-9][0-9]*\).*/\1/p')"
    A_MOD="$(printf '%s' "${AUDIT_SUMMARY}" | sed -n 's/.*moderate=\([0-9][0-9]*\).*/\1/p')"
    A_CRIT="${A_CRIT:-0}"; A_HIGH="${A_HIGH:-0}"; A_MOD="${A_MOD:-0}"
    if [ "${A_CRIT}" -gt 0 ] || [ "${A_HIGH}" -gt 0 ]; then
      V_AUDIT="FAIL"
      DETAIL_AUDIT="${A_CRIT} critical / ${A_HIGH} high vulnerabilities"
    elif [ "${A_MOD}" -gt 0 ]; then
      V_AUDIT="WARN"
      DETAIL_AUDIT="${A_MOD} moderate vulnerabilities (no critical/high)"
    else
      V_AUDIT="PASS"
      DETAIL_AUDIT="no critical/high/moderate vulnerabilities"
    fi
    echo "verdict: ${V_AUDIT} — ${DETAIL_AUDIT}"
  fi
fi

# =========================================================================
# 2. npm run typecheck  (tsc --noEmit)
# =========================================================================
section "npm run typecheck — tsc --noEmit"
TC_OUT="$(npm run --silent typecheck 2>&1 || true)"
TC_RC=$?
if [ ${TC_RC} -eq 0 ]; then
  V_TYPECHECK="PASS"
  DETAIL_TYPECHECK="tsc --noEmit clean"
  echo "tsc --noEmit: PASS (no type errors)"
else
  V_TYPECHECK="FAIL"
  # Count TS error lines for a quick magnitude signal.
  TC_ERRS="$(printf '%s\n' "${TC_OUT}" | grep -c 'error TS' 2>/dev/null || true)"
  TC_ERRS="${TC_ERRS:-0}"
  DETAIL_TYPECHECK="tsc reported ~${TC_ERRS} error line(s)"
  echo "tsc --noEmit: FAIL (~${TC_ERRS} 'error TS' lines)"
  echo "--- first 25 lines of typecheck output ---"
  printf '%s\n' "${TC_OUT}" | head -25
fi

# =========================================================================
# 3. vitest smoke — one fast, network-free core test
# =========================================================================
section "vitest smoke — ${SMOKE_TEST}"
if [ ! -f "${SMOKE_TEST}" ]; then
  V_SMOKE="WARN"
  DETAIL_SMOKE="smoke test file not found: ${SMOKE_TEST}"
  echo "${DETAIL_SMOKE}"
else
  SMOKE_OUT="$(npx vitest run "${SMOKE_TEST}" --no-color 2>&1 || true)"
  SMOKE_RC=$?
  if [ ${SMOKE_RC} -eq 0 ]; then
    V_SMOKE="PASS"
    SMOKE_LINE="$(printf '%s\n' "${SMOKE_OUT}" | grep -E 'Tests[[:space:]]+[0-9]' | tail -1 2>/dev/null || true)"
    DETAIL_SMOKE="${SMOKE_LINE:-vitest exited 0}"
    echo "smoke: PASS — ${DETAIL_SMOKE}"
  else
    V_SMOKE="FAIL"
    DETAIL_SMOKE="vitest exited ${SMOKE_RC}"
    echo "smoke: FAIL (vitest exit ${SMOKE_RC})"
    echo "--- last 25 lines of vitest output ---"
    printf '%s\n' "${SMOKE_OUT}" | tail -25
  fi
fi

# =========================================================================
# 4. git status --porcelain
# =========================================================================
section "git status --porcelain — working tree"
GIT_OUT="$(git status --porcelain 2>/dev/null || true)"
if [ -z "${GIT_OUT}" ]; then
  V_GIT="PASS"
  DETAIL_GIT="working tree clean"
  echo "working tree: CLEAN"
else
  GIT_COUNT="$(printf '%s\n' "${GIT_OUT}" | grep -c . 2>/dev/null || true)"
  GIT_COUNT="${GIT_COUNT:-0}"
  V_GIT="WARN"
  DETAIL_GIT="${GIT_COUNT} uncommitted path(s)"
  echo "working tree: ${GIT_COUNT} uncommitted path(s)"
  printf '%s\n' "${GIT_OUT}" | head -20
fi

# =========================================================================
# 5. node --version  (>= engines.node)
# =========================================================================
section "node --version — runtime"
NODE_VER="$(node --version 2>/dev/null || true)"
if [ -z "${NODE_VER}" ]; then
  V_NODE="FAIL"
  DETAIL_NODE="node not found on PATH"
  echo "${DETAIL_NODE}"
else
  echo "node: ${NODE_VER}"
  # Required major from package.json engines.node (e.g. ">=22.13.0").
  REQ_RAW="$(node -e 'try{const p=require("./package.json");process.stdout.write((p.engines&&p.engines.node)||"")}catch(e){}' 2>/dev/null || true)"
  REQ_MAJOR="$(printf '%s' "${REQ_RAW}" | sed -n 's/[^0-9]*\([0-9][0-9]*\).*/\1/p')"
  CUR_MAJOR="$(printf '%s' "${NODE_VER}" | sed -n 's/^v\{0,1\}\([0-9][0-9]*\).*/\1/p')"
  REQ_MAJOR="${REQ_MAJOR:-0}"; CUR_MAJOR="${CUR_MAJOR:-0}"
  if [ "${CUR_MAJOR}" -ge "${REQ_MAJOR}" ] 2>/dev/null; then
    V_NODE="PASS"
    DETAIL_NODE="${NODE_VER} satisfies engines '${REQ_RAW:-unspecified}'"
    echo "verdict: PASS — major ${CUR_MAJOR} >= required ${REQ_MAJOR}"
  else
    V_NODE="FAIL"
    DETAIL_NODE="${NODE_VER} below engines '${REQ_RAW}'"
    echo "verdict: FAIL — major ${CUR_MAJOR} < required ${REQ_MAJOR}"
  fi
fi

# =========================================================================
# Final summary
# =========================================================================
echo ""
echo "============================================================"
echo "SUMMARY"
echo "============================================================"
printf '  %-12s %-6s %s\n' "audit"     "${V_AUDIT}"     "${DETAIL_AUDIT}"
printf '  %-12s %-6s %s\n' "typecheck" "${V_TYPECHECK}" "${DETAIL_TYPECHECK}"
printf '  %-12s %-6s %s\n' "smoke"     "${V_SMOKE}"     "${DETAIL_SMOKE}"
printf '  %-12s %-6s %s\n' "git"       "${V_GIT}"       "${DETAIL_GIT}"
printf '  %-12s %-6s %s\n' "node"      "${V_NODE}"      "${DETAIL_NODE}"
echo "------------------------------------------------------------"

# Roll up: any FAIL -> FAIL; else any WARN/UNKNOWN -> WARN; else PASS.
OVERALL="PASS"
for v in "${V_AUDIT}" "${V_TYPECHECK}" "${V_SMOKE}" "${V_GIT}" "${V_NODE}"; do
  case "${v}" in
    FAIL) OVERALL="FAIL" ;;
    WARN|UNKNOWN) if [ "${OVERALL}" != "FAIL" ]; then OVERALL="WARN"; fi ;;
  esac
done

echo "OVERALL: ${OVERALL}"
echo "============================================================"

if [ "${OVERALL}" = "FAIL" ]; then
  exit 1
fi
exit 0
