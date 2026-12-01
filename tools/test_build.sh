#!/usr/bin/env bash
# End-to-end test of BUILD.md: runs every SQL block in order against a Snowflake
# connection, under a renamed prefix so an existing IA_LAB is not touched.
#
#   tools/test_build.sh <snow-connection> [prefix=IA_LAB_T] [--keep]
#
# Rebuilds the generated files first, then: preflight → setup → ex1..ex6b → compare → teardown.
# Stops at the first failing block. --keep skips teardown so you can inspect objects.
set -euo pipefail
CONN="${1:?usage: test_build.sh <connection> [prefix] [--keep]}"
PREFIX="${2:-IA_LAB_T}"
KEEP="${3:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d -t ia_test)"

python3 "$ROOT/tools/build.py" >/dev/null
BLOCKS=(00_preflight 01_setup ex1_baseline ex2_zero_copy ex3_interactive_table compare
        ex4_governance ex5_materialized_view ex6a_freshness ex6b_fallback compare)
[[ "$KEEP" == "--keep" ]] || BLOCKS+=(99_teardown)

for b in "${BLOCKS[@]}"; do
  sed "s/IA_LAB/${PREFIX}/g" "$ROOT/sql/$b.sql" > "$WORK/$b.sql"
  t0=$(date +%s)
  if ! snow sql --connection "$CONN" -f "$WORK/$b.sql" > "$WORK/$b.log" 2>&1 \
       || grep -q "╭─ Error" "$WORK/$b.log"; then
    echo "FAIL  $b  ($(( $(date +%s) - t0 ))s)  log: $WORK/$b.log"
    grep -A6 "╭─ Error" "$WORK/$b.log" | head -12
    exit 1
  fi
  echo "ok    $b  ($(( $(date +%s) - t0 ))s)"
  # print the last result table of the blocks whose output matters
  case "$b" in 01_setup|compare|ex4_governance|ex6a_freshness|ex6b_fallback|00_preflight)
    awk '/^\+[-+]+\+$/{t=""} {t=t $0 "\n"} END{printf "%s", t}' "$WORK/$b.log" | tail -n 12 | sed 's/^/      /';;
  esac
done
echo "all blocks passed  (logs: $WORK)"
