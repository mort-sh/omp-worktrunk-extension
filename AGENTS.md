# worktrunk-extension

Harness-neutral guide: Claude Code, Oh My Pi (omp), Codex and Hermes all read this file. `CLAUDE.md` imports it and
adds only Claude Code specifics (orchestrator routing, agent roster, review gate).

Worktrunk (`wt` / `git-wt`) worktree management integrated into omp. An omp coding-agent extension providing an
LLM-callable tool (`worktrunk`), `/wt-manage` and `/wt-ui` slash commands, a tabbed panel, report cards and a box (or
status line) under the prompt, all backed by the `worktrunk` CLI. This repo wraps `wt`/`git-wt`: it is a client of the same tool that manages its own worktrees.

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
  extension.ts      # omp entry point (package.json omp.extensions): registers tools, slash commands, the box, the
                    # status line, the panel and the report cards
  ui.ts             # pure: what the status line, the box and the report cards say, as theme-token spans
  panel.ts          # pure: the panel's tabs (Overview, Worktrees, Settings, Help), rows, keys and hint row
  tui.ts            # pi-tui nodes over ui.ts and panel.ts: the box, the panel overlay, the transcript cards
  render.ts         # tool call/result rendering and the plain text of reports (notifications without a TUI)
  ui-settings.ts    # widget config persistence
  settings-panel.ts # the shared settings panel (byte for byte; CONTRIBUTING.md); its views back the Settings tab
  command-args.ts   # slash-command argument parsing (positionals, flags, --flag value)
  wt/
    actions.ts      # wt CLI invocation wrappers (list/switch/merge/remove/diff/prune/hook show); validates branch
                    # arguments (nothing starting with `-`)
    approvals.ts    # withHookApproval: on approval_required, confirm with the user, `config approvals add` in a PTY,
                    # retry once; approveBlockedProject: the same confirm for a project a shell run was blocked on
    hooks.ts        # `hook show` parsing (no command bodies) and needsApproval
    runner.ts       # child-process runner (resolves git-wt, falls back to wt; passes -C <cwd>, never -y)
    status.ts       # status parsing, compact list summaries for the LLM
    types.ts        # shared types
scripts/
  install.ts        # bun run install-extension
  screenshots.ts    # bun run screenshots: README pictures from the real render functions
  test.ts           # bun run test: `bun test`, with `--isolate=modules` on Bun 1.5 and later
  release.ts        # release gate and releases: check | prepare | publish | notes (shared; CONTRIBUTING.md)
  release.test.ts   # its tests (shared)
  omp-integration.ts # real omp sessions with the installed extension, locally or --docker (shared; CONTRIBUTING.md)
  omp-integration.test.ts # its tests (shared)
test/
  command-args.test.ts
  extension.test.ts # /wt-manage parsing, completion, picker, /move prefill, tool text, /wt-ui
  panel.test.ts     # the panel, the box and the cards painted by pi-tui's test terminal
  ui.test.ts        # the status line, the box and the cards without a terminal
  render.test.ts
  settings-panel.test.ts # the shared panel's own tests (shared)
  ui-settings.test.ts
  wt.test.ts        # pure parsing + real git-wt against throwaway repos (skipped when no binary on PATH)
docs/images/                      # generated README pictures (do not edit by hand)
.config/release.json              # release settings: catalog name, package dir, version files, gate checks
.config/omp-integration.json      # what the omp integration checks: tools, commands, steps, image setup
.github/                          # CI (gate, Conventional Commits, release, omp integration + its Dockerfile),
                                  # issue and pull request templates (shared)
CHANGELOG.md                      # `## Unreleased`, then one section per release; the release notes
playbooks/                        # agent playbooks (Claude Code agents)
```

## Commands

| Command | Purpose |
|---------|---------|
| `bun install` | Install (use `bun add <pkg>`; never hand-edit dependencies in `package.json`) |
| `bun run check` | TypeScript type check (`tsc --noEmit`) |
| `bun run lint` | `biome check src test scripts` (lint + format check) |
| `bun run fix` | `biome check --write src test scripts` |
| `bun run test` | `bun test` through `scripts/test.ts`, which isolates test files on Bun 1.5+ (omp's shim breaks a second import there) |
| `bun run verify` | check + lint + test. **"Done" means you ran this and it passed.** |
| `bun run install-extension` | Register extension in omp user config |
| `bun run screenshots` | Regenerate `docs/images/*.svg`; run it after changing `src/render.ts` output |
| `bun scripts/release.ts check` | The release gate: the checks in `.config/release.json` |
| `make ci` | Every CI job on the last commit; `git push` runs most of them first (CONTRIBUTING.md, "Checks") |
| `bun scripts/omp-integration.ts [--docker]` | Real omp sessions with the installed extension (`--docker`: newest omp in a container, as CI runs it daily) |
| `bun scripts/release.ts prepare <patch\|minor\|major\|x.y.z>` | Open the release pull request (`--dry-run` previews); see CONTRIBUTING.md |

## Conventions

- Bun >=1.3.7, TypeScript strict, Biome 2.x. Formatting: tabs (width 3), 120 columns, LF, double quotes, trailing
  commas (all), semicolons (always). Claude Code formats after every edit (`PostToolUse` hook running Biome). omp does
  not: a project `.omp/config.yml` cannot enable `lsp.formatOnWrite` (tested; only the user config or a `--config`
  overlay does), so run `bun run fix` before `bun run verify`.
- Peer dependency: `@oh-my-pi/pi-coding-agent ^19` (also in devDependencies). Re-check the API surface against the
  installed version after an upgrade.
- The UI follows omp-software-factory's: rounded `card` boxes with the facts in the top edge, glyphs from the live
  theme's symbol preset (`status.success`, `status.warning`, ...), a hint row of `key label` pairs, and a status line
  that carries meaning in words and glyphs because omp strips its styling. What is drawn comes from the pure `ui.ts`
  and `panel.ts`, which tests check without a terminal; only `tui.ts` and `settings-panel.ts` build pi-tui nodes.
- Registration happens in the factory body; anything that acts (`pi.sendMessage`, `ctx.ui`) runs inside `pi.on(...)` /
  `execute(...)` / command callbacks. Calling an action method during factory execution throws
  `ExtensionRuntimeNotInitializedError`.
- This extension wraps `wt`/`git-wt`. `runner.ts` prefers `git-wt` over `wt` (on Windows `wt` collides with Windows
  Terminal) and invokes the binary with `-C <cwd>` only: it never passes `-y`/`--yes`, so hooks in the target repo run
  only if the user approved them. A non-interactive spawn that needs approval fails, and `runner.ts` maps that to
  `WtError` code `approval_required` (carrying the `cwd` it ran in). Mutating actions (switch, merge, remove, prune)
  from the `worktrunk` tool and `/wt-manage` go through `withHookApproval` (`src/wt/approvals.ts`): with an
  interactive UI it runs `config approvals add` for that `cwd` in a pseudo-terminal (never with `--yes`, which stores
  everything unasked), shows the user every command its prompt lists in a confirm dialog, answers the prompt with their choice, and on
  yes retries the action once. On no, without a UI (print mode, a tool call with no UI) or on Windows (Bun supports a PTY there via ConPTY, but this flow is not enabled or tested on it), the
  `approval_required` error stands and tells the user to run `git-wt config approvals add`. The same confirm opens
  when the `hooks` action or `/wt-manage hooks` finds unapproved hooks, and on `tool_result` when a `bash` or `eval`
  run of the assistant holds worktrunk's approval failure (`askAboutBlockedShell`; TUI only, the run is not repeated,
  the assistant is told the answer). Confirms wait for each other. `/wt-manage approve`
  (`runApprove`) opens it on request, and shows approved commands to keep or withdraw. Approval only ever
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
- Commits, pull requests, the changelog and releases follow `CONTRIBUTING.md`, shared by the four mort-sh omp
  extensions: one-line Conventional Commits with no trailers, squash-merged pull requests with Conventional titles, a
  `## Unreleased` changelog line for every user-visible change. Commit when a task is done; never `--no-verify`.

## GitHub Actions

GitHub Actions minutes are limited, so GitHub runs the heavy checks only for a release. Yours run on this machine.

- Run `make ci` before you push. The pre-push hook (`make setup` turns it on) runs the checks too; never skip it.
- Merge with `make ship PR=<number>`, only when asked to. It checks the pull request here first.
- Never add a workflow that starts on a push, a pull request or a schedule. Add new checks to `make ci`.
- Start a hosted run only to cut a release.

## Release

[mort-mart](https://github.com/mort-sh/mort-mart) is the omp catalog users install this extension from
(`omp plugin install omp-worktrunk-extension@mort-mart`); it pins each release's commit. Releasing follows
`CONTRIBUTING.md`: `bun scripts/release.ts prepare <patch|minor|major|x.y.z>` opens the release pull request (changelog,
version, gate); merging it makes CI tag `vX.Y.Z`, publish the GitHub release and start mort-mart's sync, which pins the
release in the catalog (it also runs daily). Never tag, bump the version or move mort-mart's pin by hand.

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
