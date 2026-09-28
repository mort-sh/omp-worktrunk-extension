#!/usr/bin/env bash
# PostToolUse Write|Edit
# Run the project's local biome (check --write) on a modified .ts file in src/, test/, or scripts/.
# Always exits 0: PostToolUse is non-blocking.
set -uo pipefail

INPUT=$(cat)

# Extract file_path (tolerates whitespace after the colon), then normalize backslashes to forward slashes
FILE_PATH=$(printf '%s\n' "$INPUT" | grep -o '"file_path"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1 |
	sed 's/^"file_path"[[:space:]]*:[[:space:]]*"//;s/"$//' | sed 's/\\\\/\//g;s/\\/\//g')

[ -z "$FILE_PATH" ] && exit 0

case "$FILE_PATH" in
	*.ts) ;;
	*) exit 0 ;;
esac

case "$FILE_PATH" in
	*/src/* | */test/* | */scripts/* | src/* | test/* | scripts/*) ;;
	*) exit 0 ;;
esac

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
BIOME=node_modules/.bin/biome
[ -x "$BIOME" ] || exit 0
"$BIOME" check --write "$FILE_PATH" >/dev/null 2>&1 || true

exit 0
