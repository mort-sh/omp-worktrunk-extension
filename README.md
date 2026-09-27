# Worktrunk Extension

Git worktree management for omp, wrapping [worktrunk](https://worktrunk.dev) (`wt` /
`git-wt`): list worktrees and their status, switch to (or create) one, merge a
branch into its target, and remove worktrees — as an LLM-callable tool, a
`/wt-manage` slash command, and a footer status line.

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

### Status line

The footer shows the current worktree's branch, status symbols
(`wt: feat ↑ ↑1`), refreshed on session start and after each turn.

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
fixtures, `WtError` mapping (missing binary, timeout), and — when a `wt`/
`git-wt` binary is present on `PATH` — a live round-trip against a throwaway
git repo (switch/create → list → remove, and an error-path merge).
