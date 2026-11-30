// The sync-with-main step (OP #513): merge the default branch in, resolve mechanical conflicts, re-run the checks.
// ONE script for both places a coding run happens: the GitHub workflow (onboard.ts writes it into openpocket.yml)
// and the local machine agent (apps/agent, which gets it from GET /runner/sync-script). Inputs are environment
// variables, results go to the file in GITHUB_OUTPUT as key=value lines (status, note, risky, files, pre, msg, round).
//   TASK_ID, BASE (default branch), BRANCH, MERGE_START (head after the start merge), AI_RESOLVE ("false" skips the AI
//   hand-off), OP_TEMP (scratch folder), GITHUB_OUTPUT. Run inside the task's checkout.
import { RESOLVER_SCRIPT } from './resolver-script.js';

export const SYNC_SCRIPT = `#!/usr/bin/env bash
git config user.name  >/dev/null || git config user.name  "OpenPocket"
git config user.email >/dev/null || git config user.email "openpocket@users.noreply.github.com"
out() { echo "status=$1" >> "$GITHUB_OUTPUT"; echo "note=$2" >> "$GITHUB_OUTPUT"; echo "risky=\${3:-false}" >> "$GITHUB_OUTPUT"; echo "files=\${4:-}" >> "$GITHUB_OUTPUT"; echo "$2"; }
if [ -n "$(git status --porcelain)" ]; then
  git add -A
  git commit -m "OpenPocket #$TASK_ID: uncommitted work"
fi
# Nothing to offer when the session changed nothing since the merge of main (post-merge mark; a merge-only run is already current).
[ "$(git rev-parse HEAD)" != "$MERGE_START" ] || exit 0
git fetch origin "$BASE" || exit 0
if git merge-base --is-ancestor "origin/$BASE" HEAD; then out current "Up to date with $BASE"; exit 0; fi
PRE="$(git rev-parse HEAD)"
MSG="OpenPocket #$TASK_ID: merge $BASE into $BRANCH"
if git merge --no-edit -m "$MSG" "origin/$BASE"; then out synced "Synced with $BASE, no conflicts"; exit 0; fi
git merge --abort 2>/dev/null || true
if git merge --no-edit -Xignore-space-change -m "$MSG" "origin/$BASE"; then out synced "Synced with $BASE, ignoring whitespace differences"; exit 0; fi
R="$OP_TEMP/openpocket-resolver.mjs"
cat > "$R" <<'RESOLVER'
${RESOLVER_SCRIPT}
RESOLVER
if RESULT="$(node "$R")"; then
  FILES="$(printf '%s' "$RESULT" | jq -r '.resolved | join(", ")')"
  git commit --no-edit -m "$MSG"
  CHECKS=ok
  if [ -f package.json ]; then
    if [ ! -d node_modules ]; then npm ci --no-audit --no-fund || CHECKS=failed; fi
    for S in typecheck test build; do
      [ "$CHECKS" = ok ] || break
      if jq -e --arg s "$S" '.scripts[$s]' package.json >/dev/null; then npm run -s "$S" || CHECKS=failed; fi
    done
  fi
  if [ "$CHECKS" = ok ]; then out resolved "Synced with $BASE, fixed a conflict in $FILES (by script)" false "$FILES"; exit 0; fi
  git reset --hard "$PRE"
  out failed "Could not sync with $BASE: the checks failed after resolving a conflict in $FILES, so the merge was dropped" false "$FILES"
  exit 0
fi
FILES="$(printf '%s' "$RESULT" | jq -r '[.unresolved[].file] | join(", ")')"
RISKY="$(printf '%s' "$RESULT" | jq -r 'if (.risky | length) > 0 then "true" else "false" end')"
# Real logic conflicts go to a small AI session, once per run, at most 2 rounds in total
# (earlier resolutions on this branch count), never with risky files in the mix.
ROUNDS="$(git log --format=%s "$PRE" | grep -c "resolve conflicts with $BASE" || true)"
if [ "$RISKY" = false ] && [ "$ROUNDS" -lt 2 ] && [ "$AI_RESOLVE" != "false" ]; then
  LIST="$(echo "$FILES" | tr -d ',')"
  snap() { { git status --porcelain -uall | grep -v '^UU\\|^AA\\|^DU\\|^UD\\|^AU\\|^UA\\|^DD' | awk '{print $2}' | grep -vxF -f <(printf '%s\\n' $LIST) | while read -r P; do [ -f "$P" ] && printf '%s %s\\n' "$(git hash-object "$P")" "$P"; done; } | sort; }
  snap > "$OP_TEMP/openpocket-snap.txt"
  echo "pre=$PRE" >> "$GITHUB_OUTPUT"
  echo "msg=$MSG" >> "$GITHUB_OUTPUT"
  echo "round=$((ROUNDS + 1))" >> "$GITHUB_OUTPUT"
  out needs_ai "Conflict in $FILES, handed to a focused AI session" false "$FILES"
  exit 0
fi
git merge --abort 2>/dev/null || git reset --hard "$PRE"
out failed "Could not sync with $BASE: $FILES conflict and need a person or a coding session" "$RISKY" "$FILES"
`;
