# Changelog

## Unreleased

## 0.2.1 - 2026-12-11

- The worktrunk widget no longer crashes on rows `wt list` leaves incomplete: a detached HEAD (null branch, now shown as `(detached)`), null fields, worktrees whose status checks failed, and prunable worktrees.
- `wt list` failures (worktrunk missing, timeouts, unreadable output) now show as one muted `worktrunk: <error>` line instead of being silently dropped; outside a git repository the widget is hidden.
- A bare repository without worktrees lists as empty instead of failing.
- List tool results saved by older versions (raw schema 2 envelopes, null fields) render instead of crashing.
- Running in a deleted worktree directory now names the missing directory instead of a misleading spawn error.

## 0.2.0 - 2026-12-11

- Confirm and approve project hooks from the UI, then retry the action.
- New diff, prune and hooks actions, a worktree picker, and a hardened wt layer.
- Configurable widget detail level and position; the widget defaults to below the editor.
- Migrated to omp 19.
- `wt list` JSON schema 2 envelopes are accepted (fixes the `entries.filter is not a function` widget crash).
- Prunable worktrees missing `working_tree` no longer break the widget.
- `/wt-manage` list rows are never truncated; an unknown `/wt-ui` subcommand is an error.
- Project hooks are no longer auto-approved; the action reports `approval_required` instead.
- Hardened wt arguments and TUI output.
