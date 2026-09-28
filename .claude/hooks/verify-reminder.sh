#!/usr/bin/env bash
# SubagentStop
# When the implementer subagent stops, print a one-line verify reminder.
# Cheap: pure bash, no external processes.
set -uo pipefail

INPUT=$(cat)

AGENT_TYPE=$(printf '%s\n' "$INPUT" | grep -o '"agent_type":"[^"]*"' | head -1 | sed 's/^"agent_type":"//;s/"$//')

case "$AGENT_TYPE" in
  implementer)
    echo "verify-reminder: implementer stopped — verify sequence: bun run check && bun run lint && bun test" >&2
    ;;
esac

exit 0
