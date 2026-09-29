# Worktrunk Extension

Git worktree management for omp, wrapping [worktrunk](https://worktrunk.dev) (`wt` /
`git-wt`): list worktrees and their status, switch to (or create) one, merge a
branch into its target, and remove worktrees — as an LLM-callable tool, a
`/wt-manage` slash command, and a configurable widget above (or below) the prompt.

## Setup

```bash
cd worktrunk-extension
bun install
bun run install-extension
```

`install-extension` adds this repo's absolute path to omp's user-level
`~/.omp/agent/config.yml` under `extensions:`, so every future omp session
auto-discovers it (idempotent — safe to re-run). Alternatively, load it for a
single invocation without installing:

```bash
omp --extension path/to/worktrunk-extension/src/extension.ts
```

Requires `wt`/`git-wt` (worktrunk) on `PATH`. On Windows, install the
dedicated `git-wt` binary — this extension prefers it over `wt.exe`, which
collides with Windows Terminal's own binary of the same name.

### Hook approval

Project hooks in a repo's `.config/wt.toml` only run once the user has approved them, and the extension never
approves on your behalf (it does not pass `--yes`). Run `git-wt config approvals add` in the repo yourself. Until then,
a `switch`/`merge`/`remove` that would run unapproved hooks fails with an `approval_required` error naming the repo
and hooks; the tool and `/wt-manage` show it and stop. `list` and `status` never run hooks.

## Usage

### As a tool (LLM-callable)

The `worktrunk` tool is registered as `essential` (always active). Ask the
assistant to list, switch to, merge, or remove worktrees, and it calls the
tool directly — no manual invocation needed.

### As a slash command (interactive TUI)

```
/wt-manage list [--branches] [--remotes]
/wt-manage switch <branch> [--create] [--base <b>]
/wt-manage merge [target] [--no-squash] [--no-remove]
/wt-manage remove <branch...> [--force] [--force-delete] [--no-delete-branch]
/wt-manage status
```

Slash-command handlers registered by extensions only run inside the
interactive TUI (not `omp -p` print mode); the `worktrunk` tool works in both.

### Widget above the prompt

A titled worktree tree renders above the prompt by default, refreshed on session
start and after each turn. Configure how much detail it shows and which side of the
prompt it sits on with `/wt-ui`:

```
/wt-ui detail <off|minimal|compact|full>   Set how much of the tree renders
/wt-ui cycle-detail                        Cycle through detail levels
/wt-ui position <above|below>              Place the widget above or below the prompt
/wt-ui toggle-position                     Flip the widget's side of the prompt
/wt-ui status                              Show current settings
```

- `off` — no widget.
- `minimal` — one line: current branch, dirty/status symbols, ahead/behind.
- `compact` — the titled summary rule plus only the current worktree's row.
- `full` (default) — the titled summary rule plus one row per worktree/branch.

Settings persist across sessions in `~/.omp/agent/worktrunk-extension.json`.

## Important: this extension never relocates your session

Extensions have no API to change the running session's working directory —
that's owned by omp's built-in `/move` and `/worktree` (`/wt`) commands. So
`switch`/`merge`/`remove` here always operate against the target worktree via
`wt -C <path>` without touching the calling session's cwd. Every `switch`
result includes the worktree's path; run `/move <path>` yourself to actually
relocate the session there.

This also means the built-in `/worktree` (alias `/wt`) command — which
creates a worktree *and* relocates the session into it in one step — is a
different, complementary tool. Use `/worktree` to start fresh work in a new
worktree; use this extension to inspect, switch between, merge, or clean up
worktrees that already exist.

## Development

```bash
bun run check   # tsc --noEmit
bun run lint    # biome check
bun run test    # bun test
```

`test/wt.test.ts` covers JSON-parsing/status-formatting against real captured
fixtures, `WtError` mapping (missing binary, timeout, hook approval required), and — when a `wt`/
`git-wt` binary is present on `PATH` — live runs against throwaway git repos with isolated worktrunk
config and approvals (switch/create → list → remove, an error-path merge, and the approval gate).
