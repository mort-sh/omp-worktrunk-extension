#!/usr/bin/env bash
# PreToolUse Write|Edit
# Soft ownership guard: warns when a subagent writes outside its declared scope.
# Blocks writes to sensitive paths for all callers.
# Exit 0 = pass (or warn), Exit 2 = hard block.
set -uo pipefail

INPUT=$(cat)

# Extract file_path
FILE_PATH=$(printf '%s\n' "$INPUT" | grep -o '"file_path":"[^"]*"' | head -1 | sed 's/^"file_path":"//;s/"$//')
# Normalize JSON-escaped backslashes (\\) to forward slashes
FILE_PATH=$(printf '%s\n' "$FILE_PATH" | sed 's/\\\\/\//g')

[ -z "$FILE_PATH" ] && exit 0

# --- Sensitive path gate (blocks for ALL callers, agent or orchestrator) ---
case "$FILE_PATH" in
  *.env|*.env.*|*/.env|*/.env.*|*/.git/*|*/secrets/*|*/credentials/*|*/private-keys/*)
    echo "ownership-guard: denied write to sensitive path: $FILE_PATH" >&2
    exit 2
    ;;
esac

# --- Determine identity (agent_type is set by runtime for subagents only; absent = orchestrator) ---
AGENT_TYPE=$(printf '%s\n' "$INPUT" | grep -o '"agent_type":"[^"]*"' | head -1 | sed 's/^"agent_type":"//;s/"$//')

# Main session / orchestrator: no restriction
[ -z "$AGENT_TYPE" ] && exit 0

# Normalize project dir separators and derive relative path
PROJECT=$(printf '%s\n' "${CLAUDE_PROJECT_DIR:-.}" | sed 's/\\\\/\//g;s/\\/\//g')
REL="${FILE_PATH#"$PROJECT/"}"
# If stripping project prefix had no effect the path may already be relative
[ "$REL" = "$FILE_PATH" ] && REL="$FILE_PATH"

warn() {
  echo "ownership-guard: [WARN] agent '$AGENT_TYPE' wrote to '$REL' (allowed scope: $1)" >&2
}

# --- Per-agent scope check (soft: warn, do not block) ---
case "$AGENT_TYPE" in
  plan-architect)
    case "$REL" in
      docs/plans/*) ;;
      *) warn "docs/plans/" ;;
    esac
    ;;
  implementer)
    case "$REL" in
      src/*|test/*|scripts/*) ;;
      *) warn "src/, test/, scripts/" ;;
    esac
    ;;
  tui-designer)
    case "$REL" in
      src/*|test/*) ;;
      *) warn "src/, test/" ;;
    esac
    ;;
  tui-ux-reviewer|code-researcher)
    # Read-only agents; any write attempt is a scope violation
    warn "none (read-only agent)"
    ;;
  *)
    echo "ownership-guard: [WARN] unknown agent_type '$AGENT_TYPE' writing to '$REL'" >&2
    ;;
esac

# Soft guard: warn only — never block scope violations
exit 0
