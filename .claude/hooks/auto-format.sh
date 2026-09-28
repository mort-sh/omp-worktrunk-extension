#!/usr/bin/env bash
# PostToolUse Write|Edit
# Run biome check --write on a modified .ts file (src/, test/, scripts/).
# Always exits 0 — PostToolUse is non-blocking.
set -uo pipefail

INPUT=$(cat)

# Extract file_path from stdin JSON
FILE_PATH=$(printf '%s\n' "$INPUT" | grep -o '"file_path":"[^"]*"' | head -1 | sed 's/^"file_path":"//;s/"$//')

# Normalize JSON-escaped backslashes (\\) to forward slashes
FILE_PATH=$(printf '%s\n' "$FILE_PATH" | sed 's/\\\\/\//g')

[ -z "$FILE_PATH" ] && exit 0

# Only act on .ts files
case "$FILE_PATH" in
  *.ts) ;;
  *) exit 0 ;;
esac

# Only act on files inside src/, test/, or scripts/
case "$FILE_PATH" in
  */src/*|*/test/*|*/scripts/*) ;;
  *) exit 0 ;;
esac

# Run biome check --write on the single file
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
bunx biome check --write "$FILE_PATH" >/dev/null 2>&1 || true

exit 0
