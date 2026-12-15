#!/usr/bin/env bash
# `bun run pr:base`: la rama contra la que va la PR de la rama actual. Una rama que salió de una
# épica (o de otra rama aún sin mezclar) comparte con ella commits que main no tiene: su PR va
# contra esa rama, no contra main. Los agentes se equivocaban de base o preguntaban cada vez.
# Elige, entre las ramas remotas con commits propios que esta rama contiene, la más cercana.
set -euo pipefail
git fetch -q origin 2>/dev/null || true
head="$(git rev-parse HEAD)"
current="$(git branch --show-current)"
best="main"
best_distance=""
while IFS= read -r ref; do
  branch="${ref#origin/}"
  [[ "$branch" == "main" || "$branch" == "HEAD" || "$branch" == "$current" ]] && continue
  base="$(git merge-base "$head" "$ref" 2>/dev/null)" || continue
  # Sin commits propios compartidos: la rama no es un punto de partida de esta.
  git merge-base --is-ancestor "$base" origin/main && continue
  distance="$(git rev-list --count "$base..$head")"
  if [[ -z "$best_distance" || "$distance" -lt "$best_distance" ]]; then
    best="$branch"
    best_distance="$distance"
  fi
done < <(git for-each-ref --format='%(refname:short)' refs/remotes/origin)
echo "$best"
