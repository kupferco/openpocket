#!/usr/bin/env bash
# Fresh-history export of this repo's main (OP #653, plan #650 phase 2).
#
# Builds a one-commit copy of the tree in a new folder: `git archive` of the ref, minus the
# personal overlay and screenshots, committed with the GitHub no-reply identity. Pushes
# nothing unless you pass --push.
#
#   scripts/export-fresh.sh [--ref main] [--out DIR] [--push <remote-url>]
#
# Needs: git, tar, and (to scan) gitleaks 8.30.1 (the version CI pins) on PATH; the scan is skipped with a warning if absent.
set -euo pipefail

REF=main
OUT=""
PUSH=""
NAME="${EXPORT_AUTHOR_NAME:-OpenPocket}"
EMAIL="${EXPORT_AUTHOR_EMAIL:-}"   # the GitHub no-reply address, e.g. 12345+user@users.noreply.github.com

while [ $# -gt 0 ]; do
  case "$1" in
    --ref) REF="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --push) PUSH="$2"; shift 2 ;;
    -h|--help) sed -n 2,12p "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

case "$EMAIL" in
  *@users.noreply.github.com) ;;
  *) echo "Set EXPORT_AUTHOR_EMAIL to the GitHub no-reply address (…@users.noreply.github.com)." >&2; exit 2 ;;
esac

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
git rev-parse --verify --quiet "$REF^{commit}" >/dev/null || { echo "ref not found: $REF" >&2; exit 2; }
SRC_SHA="$(git rev-parse --short "$REF")"

[ -n "$OUT" ] || OUT="$(mktemp -d)/openpocket-export"
if [ -e "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ]; then echo "$OUT exists and is not empty" >&2; exit 2; fi
mkdir -p "$OUT"

# Never part of the copy: the personal overlay and any screenshots (kept outside the repo).
git archive "$REF" | tar -x -C "$OUT" \
  --exclude='CLAUDE.private.md' --exclude='overlay/CLAUDE.private.md' --exclude='docs/screenshots'
rm -rf "$OUT/docs/screenshots" "$OUT/CLAUDE.private.md" "$OUT/overlay/CLAUDE.private.md"
# Secret scan before every commit, from the example next to this script.
if [ ! -f "$OUT/.pre-commit-config.yaml" ] && [ -f "$OUT/scripts/pre-commit-config.example.yaml" ]; then
  cp "$OUT/scripts/pre-commit-config.example.yaml" "$OUT/.pre-commit-config.yaml"
fi

# Two things that must not travel.
for f in .env CLAUDE.private.md; do
  [ ! -e "$OUT/$f" ] || { echo "refusing: $f is in the export" >&2; exit 1; }
done

cd "$OUT"
git init -q -b main
git config user.name "$NAME"
git config user.email "$EMAIL"
git add -A
git commit -q -m "Initial commit" -m "Fresh copy of the project tree. History is not carried over."
# One commit only; make the author and committer the no-reply identity explicitly.
test "$(git rev-list --count HEAD)" = 1
echo "Export ready: $OUT (1 commit, from $REF at $SRC_SHA, $(git ls-files | wc -l | tr -d ' ') files)"

if command -v gitleaks >/dev/null 2>&1; then
  gitleaks detect --source . --config .gitleaks.toml --redact --exit-code 1
  echo "gitleaks: clean"
else
  echo "WARNING: gitleaks not installed, scan skipped. Run it before making the repo public." >&2
fi

if [ -n "$PUSH" ]; then
  git remote add origin "$PUSH"
  git push origin main
  echo "Pushed to $PUSH"
else
  echo "Not pushed. To publish: cd $OUT && git remote add origin <url> && git push -u origin main"
fi
