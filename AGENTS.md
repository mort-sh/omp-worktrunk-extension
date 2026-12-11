# worktrunk-extension

Harness-neutral guide: Claude Code, Oh My Pi (omp), Codex and Hermes all read this file. `CLAUDE.md` imports it and
adds only Claude Code specifics (orchestrator routing, agent roster, review gate).

Worktrunk (`wt` / `git-wt`) worktree management integrated into omp. An omp coding-agent extension providing an
LLM-callable tool (`worktrunk`), `/wt-manage` and `/wt-ui` slash commands, and a configurable TUI widget, all backed by
the `worktrunk` CLI. This repo wraps `wt`/`git-wt`: it is a client of the same tool that manages its own worktrees.

## Tech stack

| Layer | Tool |
|-------|------|
| Runtime | Bun >=1.3.7 |
| Language | TypeScript (strict, ESNext, Bundler resolution) |
| Linter/Formatter | Biome 2.x (`check src test scripts`) |
| Type check | `tsc --noEmit` via `bun run check` |
| Test | `bun test` |
| Install | `bun run install-extension` (idempotent; edits omp's user config `~/.omp/agent/config.yml`) |
| Peer env | `@oh-my-pi/pi-coding-agent ^19` (peer, also in devDependencies), `@oh-my-pi/pi-tui 19` (dev) |

## Layout

```
src/
  extension.ts      # omp entry point (package.json omp.extensions): registers tools, slash commands, widgets
  render.ts         # TUI widget rendering
  ui-settings.ts    # widget config persistence
  command-args.ts   # slash-command argument parsing (positionals, flags, --flag value)
  wt/
    actions.ts      # wt CLI invocation wrappers (list/switch/merge/remove/diff/prune/hook show); validates branch
                    # arguments (nothing starting with `-`)
    approvals.ts    # withHookApproval: on approval_required, confirm with the user, `config approvals add` in a PTY,
                    # retry once
    hooks.ts        # `hook show` parsing (no command bodies) and needsApproval
    runner.ts       # child-process runner (resolves git-wt, falls back to wt; passes -C <cwd>, never -y)
    status.ts       # status parsing, compact list summaries for the LLM
    types.ts        # shared types
scripts/
  install.ts        # bun run install-extension
  screenshots.ts    # bun run screenshots: README pictures from the real render functions
  update-market.ts  # bun run update-market: pin the current release in mort-market
test/
  command-args.test.ts
  extension.test.ts # /wt-manage parsing, completion, picker, /move prefill, tool text
  render.test.ts
  ui-settings.test.ts
  update-market.test.ts # mort-market catalog/README edits, tag resolution
  wt.test.ts        # pure parsing + real git-wt against throwaway repos (skipped when no binary on PATH)
docs/images/                      # generated README pictures (do not edit by hand)
playbooks/                        # agent playbooks (Claude Code agents)
```

## Commands

| Command | Purpose |
|---------|---------|
| `bun install` | Install (use `bun add <pkg>`; never hand-edit dependencies in `package.json`) |
| `bun run check` | TypeScript type check (`tsc --noEmit`) |
| `bun run lint` | `biome check src test scripts` (lint + format check) |
| `bun run fix` | `biome check --write src test scripts` |
| `bun run test` | `bun test` |
| `bun run verify` | check + lint + test. **"Done" means you ran this and it passed.** |
| `bun run install-extension` | Register extension in omp user config |
| `bun run screenshots` | Regenerate `docs/images/*.svg`; run it after changing `src/render.ts` output |
| `bun run update-market [--dry-run]` | Pin the package.json release (`v<version>` on origin) in mort-market and push it; `--dry-run` prints the diff only |

## Conventions

- Bun >=1.3.7, TypeScript strict, Biome 2.x. Formatting: tabs (width 3), 120 columns, LF, double quotes, trailing
  commas (all), semicolons (always). Claude Code formats after every edit (`PostToolUse` hook running Biome). omp does
  not: a project `.omp/config.yml` cannot enable `lsp.formatOnWrite` (tested; only the user config or a `--config`
  overlay does), so run `bun run fix` before `bun run verify`.
- Peer dependency: `@oh-my-pi/pi-coding-agent ^19` (also in devDependencies). Re-check the API surface against the
  installed version after an upgrade.
- Registration happens in the factory body; anything that acts (`pi.sendMessage`, `ctx.ui`) runs inside `pi.on(...)` /
  `execute(...)` / command callbacks. Calling an action method during factory execution throws
  `ExtensionRuntimeNotInitializedError`.
- This extension wraps `wt`/`git-wt`. `runner.ts` prefers `git-wt` over `wt` (on Windows `wt` collides with Windows
  Terminal) and invokes the binary with `-C <cwd>` only: it never passes `-y`/`--yes`, so hooks in the target repo run
  only if the user approved them. A non-interactive spawn that needs approval fails, and `runner.ts` maps that to
  `WtError` code `approval_required` (carrying the `cwd` it ran in). Mutating actions (switch, merge, remove, prune)
  from the `worktrunk` tool and `/wt-manage` go through `withHookApproval` (`src/wt/approvals.ts`): with an
  interactive UI it runs `config approvals add` for that `cwd` in a pseudo-terminal (it ignores `--yes` and needs a
  TTY), shows the user every command its prompt lists in a confirm dialog, answers the prompt with their choice, and on
  yes retries the action once. On no, without a UI (print mode, a tool call with no UI) or on Windows (Bun supports a PTY there via ConPTY, but this flow is not enabled or tested on it), the
  `approval_required` error stands and tells the user to run `git-wt config approvals add`. Approval only ever
  happens through that confirm: do not add any other path (an auto-approve flag, env var, `-y` on an action, or
  approving without showing the commands). Ensure `git-wt` is on `PATH` on Windows.
- Tests must never depend on the user's real worktrunk config, real worktrees, or this checkout's own state: use
  throwaway repos (`git init` in a temp dir) and skip, never fake, when the binary is unavailable. Do not point tests at
  `cwd: "."` for anything that mutates. Live `git-wt` tests point `WORKTRUNK_CONFIG_PATH` and
  `WORKTRUNK_APPROVALS_PATH` at a temp dir (see `isolateWorktrunkConfig` in `test/wt.test.ts`) so the user's config and
  approvals are never read or written.
- Every behavior change ships with `bun test` coverage (test-first not required). Prefer real behavior over mocking
  `ExtensionAPI`.
- Extension API reference: `../docs/omp-extension-kb/` in the meta-repo (optional; index in its `README.md`):
  `01-extension-api.md`, `02-tui-conventions.md`, `03-testing-packaging.md`. Read it when present.
- Commits: Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`). Commit when a task is done;
  never `--no-verify`.

## Release

[mort-market](https://github.com/mort-sh/mort-market) is the omp catalog users install this extension from
(`omp plugin install omp-worktrunk-extension@mort-market`). It pins the extension to a commit, so a release reaches
users only once mort-market moves the pin. From an up-to-date `main`:

1. Bump `version` in `package.json`, commit `chore: release vX.Y.Z`, `git push origin main`.
2. `git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z`, then `gh release create vX.Y.Z --title vX.Y.Z --notes ...`.
3. `bun run update-market --dry-run`, check the diff, then `bun run update-market`.

`update-market` refuses to run unless `v<package.json version>` is on origin and its `package.json` carries that
version. It clones mort-market into a temp dir; points the catalog entry (`.omp-plugin/marketplace.json`: `sha`,
`version`), the `plugins/omp-worktrunk-extension` submodule and the README's pinned-commit row at the tagged commit;
regenerates mort-market's README pictures; runs mort-market's checks (`scripts/check-pins.sh`,
`scripts/screenshots.ts --check`); then commits as mort-market's identity-scrub identity and pushes straight to its
`main`. It needs `omp` on `PATH` (the pictures come from `omp plugin discover`) and push access to mort-market through
your normal git credentials. Re-running it for a release mort-market already pins does nothing. It runs from a
maintainer's machine, not CI: mort-market's checks need the omp CLI, and pushing from Actions would need a cross-repo
token.

## Worktrees (worktrunk)

Feature work happens in a worktree, not on `main`. On Windows the CLI is `git-wt` (`wt` is Windows Terminal). Worktrees
land in `.claude/worktrees/<branch>` (`worktree-path` in the user config; gitignored here). Project hooks are in
`.config/wt.toml`:

- `pre-start` runs `bun install --frozen-lockfile`.
- `pre-commit` runs `bun run lint`; `pre-merge` runs check + lint + test together (`git-wt check` runs that gate on
  demand).

```bash
git-wt switch --create <branch>   # work there
git-wt merge                      # squash, rebase, gate, fast-forward main, remove worktree
```

If `git-wt` (run from a shell) stops on hook approval, **stop and tell the user to run `git-wt config approvals
add`**. Never pass `--yes`. The extension's own `worktrunk` tool and `/wt-manage` instead show the user the commands in
a confirm dialog and approve them only on yes; an approval error from the tool means the user declined or had no UI,
so stop and tell them. Sub-agents get a pre-made worktree: `git-wt switch --create <b> --no-cd --no-hooks` (then
`bun install` there), with the absolute path in their prompt.
