#!/usr/bin/env bash
# Dice «true» si el commit de merge de la PR (HEAD) solo cambia ficheros Markdown respecto a la base.
# Un renombrado cuenta por sus dos nombres.
set -euo pipefail
changed="$(git -c core.quotePath=false diff --name-only --no-renames HEAD^1 HEAD)"
if grep -qv '\.md$' <<<"$changed"; then
  echo false
else
  echo true
fi
