#!/usr/bin/env bash
# PreToolUse Write|Edit
# - Hard-blocks writes to sensitive paths for every caller (exit 2).
# - Soft ownership guard: when a subagent writes outside its declared "Write scope:",
#   emits a warning as hook JSON (shown to the user and fed back to the agent) and allows the write.
#   Scopes mirror the "Write scope:" line in each .claude/agents/*.md; keep them in sync.
set -uo pipefail

INPUT=$(cat)

# Extract a top-level string field from the hook JSON (tolerates whitespace after the colon).
field() {
	printf '%s\n' "$INPUT" | grep -o "\"$1\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" | head -1 |
		sed "s/^\"$1\"[[:space:]]*:[[:space:]]*\"//;s/\"\$//"
}

# JSON-escaped backslashes (\\) and plain backslashes -> forward slashes
FILE_PATH=$(field file_path | sed 's/\\\\/\//g;s/\\/\//g')
[ -z "$FILE_PATH" ] && exit 0

# --- Sensitive path gate (all callers) ---
case "$FILE_PATH" in
	*.env | *.env.* | */.env | */.env.* | */.git/* | */secrets/* | */credentials/* | */private-keys/*)
		echo "ownership-guard: denied write to sensitive path: $FILE_PATH" >&2
		exit 2
		;;
esac

# agent_type is supplied by the runtime for subagents only; absent = main session (no restriction)
AGENT_TYPE=$(field agent_type)
[ -z "$AGENT_TYPE" ] && exit 0

PROJECT=$(printf '%s\n' "${CLAUDE_PROJECT_DIR:-$PWD}" | sed 's/\\/\//g')
REL="${FILE_PATH#"$PROJECT"/}"
# Case-insensitive drive letter mismatch (c:/ vs C:/) on Windows
if [ "$REL" = "$FILE_PATH" ]; then
	lower_path=$(printf '%s' "$FILE_PATH" | tr '[:upper:]' '[:lower:]')
	lower_proj=$(printf '%s' "$PROJECT" | tr '[:upper:]' '[:lower:]')
	case "$lower_path" in "$lower_proj"/*) REL="${FILE_PATH:${#PROJECT}+1}" ;; esac
fi

TUI_SURFACE='src/render.ts, src/ui-settings.ts, src/extension.ts'
MSG=""
case "$AGENT_TYPE" in
	plan-architect)
		case "$REL" in
			docs/plans/*) ;;
			*) MSG="allowed: docs/plans/" ;;
		esac
		;;
	implementer)
		case "$REL" in
			src/render.ts | src/ui-settings.ts | src/extension.ts) MSG="TUI surface belongs to tui-designer ($TUI_SURFACE)" ;;
			src/* | test/* | scripts/*) ;;
			*) MSG="allowed: src/, test/, scripts/ excluding the TUI surface" ;;
		esac
		;;
	tui-designer)
		case "$REL" in
			src/wt/*) MSG="src/wt/* belongs to implementer" ;;
			src/render.ts | src/ui-settings.ts | src/extension.ts | test/*) ;;
			*) MSG="allowed: $TUI_SURFACE and their tests" ;;
		esac
		;;
	tui-ux-reviewer | code-researcher)
		MSG="read-only agent"
		;;
esac

[ -z "$MSG" ] && exit 0

TEXT="ownership-guard: agent '$AGENT_TYPE' is writing '$REL' outside its scope ($MSG). Hand back to the orchestrator if this is not intended."
TEXT=${TEXT//\\/\\\\}
TEXT=${TEXT//\"/\\\"}
printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"%s"}}\n' "$TEXT" "$TEXT"
exit 0
