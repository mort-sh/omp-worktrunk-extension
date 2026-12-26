<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">worktrunk for omp</h1>

<p align="center">
  Git worktree management inside <a href="https://omp.sh">omp</a>, powered by
  <a href="https://worktrunk.dev">worktrunk</a> (<code>wt</code> / <code>git-wt</code>).
</p>

<p align="center">
  <img src="docs/images/widget-full.svg" alt="The worktrunk box below the omp prompt: the current branch and counts in its top edge, one row per worktree with its status" width="809">
</p>

One extension, three surfaces, all backed by the same `git-wt` calls:

| Surface | What it does |
|---|---|
| **Box under the prompt** | A live worktree overview, refreshed on session start and after every turn; or a one-line status. |
| **`worktrunk` tool** | Lets the assistant list, create, switch, merge, remove, diff and prune worktrees and check hook approvals on its own. |
| **`/wt-ui`, `/wt-manage`** | A tabbed panel (Overview, Worktrees, Settings, Help) and the same actions for you, with reports as cards. |

The box, the status line, the panel and the cards are drawn like
[omp-software-factory](https://github.com/mort-sh/omp-software-factory)'s, so the mort-sh extensions look alike.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Install

Requires [Bun](https://bun.sh) 1.3.7 or newer, omp 19, and worktrunk on `PATH`.

```bash
git clone https://github.com/mort-sh/omp-worktrunk-extension
cd omp-worktrunk-extension
bun install
bun run install-extension
```

`install-extension` adds this directory to the `extensions:` list in `~/.omp/agent/config.yml`, so every omp
session loads it. It is safe to run again. To try the extension once without installing it:

```bash
omp --extension path/to/omp-worktrunk-extension/src/extension.ts
```

> [!NOTE]
> On Windows, install worktrunk's `git-wt` binary. The extension looks for `git-wt` first and falls back to `wt`,
> because `wt.exe` is also the name of Windows Terminal.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## The box and the status line

The box's top edge reads `wt · <branch>`, then counts the worktrees, the branches without one and the dirty trees,
each with omp's own icon for it: `wt · feat-x · 3 🌳 · 1 ⑂ · 1 ±` with the unicode symbol preset, Nerd Font icons with
the nerd preset, and words (`3 worktrees · 1 branch · 1 dirty`) with the ascii preset or in plain text.
Each row is one worktree, the current one first. From left to right: a marker for the current worktree, the branch,
worktrunk's own status symbols (exactly as `git-wt list` prints them), commits ahead of (`↑`) and behind (`↓`) the
default branch, commits not yet pushed (`⇡`) or pulled (`⇣`) against the upstream, uncommitted lines added and
removed, the age of the last commit (`now`, `5m`, `2h`, `3d`, `6w`, `1y`), and the last commit. A column with nothing
to show is left out, and on a narrow terminal the commit message is cut first. After eight worktrees one row counts
the rest. A detached HEAD shows as `(detached)`. Outside a git repository nothing is drawn; when listing fails
(worktrunk not installed, a timeout, output it cannot read) the box gets a red border and one row with the error.

<table>
<tr>
<td width="50%"><img src="docs/images/widget-compact.svg" alt="Compact box above the prompt: the top edge and only the current worktree's row"></td>
<td width="50%"><img src="docs/images/widget-minimal.svg" alt="Minimal: a status line under the prompt with the current branch, its state and the worktree count"></td>
</tr>
<tr>
<td align="center"><code>/wt-ui detail compact</code> with <code>/wt-ui position above</code></td>
<td align="center"><code>/wt-ui detail minimal</code></td>
</tr>
</table>

| Command | Effect |
|---|---|
| `/wt-ui detail <off\|minimal\|compact\|full>` | `full` (default) shows every worktree, `compact` only the current one, `minimal` swaps the box for a status line such as `✓ worktrunk: main · clean · 3 worktrees`, `off` hides it. |
| `/wt-ui cycle-detail` | Steps to the next detail level. |
| `/wt-ui position <above\|below>` | Puts the box above or below (default) the prompt. |
| `/wt-ui toggle-position` | Flips the side. |
| `/wt-ui status` | Shows the current settings. |

Settings are saved in `~/.omp/agent/worktrunk-extension.json`.

## The panel

`/wt-ui` opens the worktrunk panel over the prompt, laid out like `/factory`. ←→ (or Tab) switch tabs, ↑↓ select a
row, Enter acts on it and Esc closes. The hint row at the bottom always says what each key does on the selected row.

- **Overview:** the current worktree (branch, state, ahead and behind, upstream, last commit, path), how many
  worktrees there are, the hooks and how many still need approval, the box's detail level and worktrunk's version.
  Enter on a row diffs the current worktree, opens the Worktrees tab, previews a prune, lists the hooks (or, when some
  need approval, shows their commands for you to approve) or steps the detail level.
- **Worktrees** (also `/wt-manage` with no arguments, or `/wt-manage pick`): every worktree, its path and last commit
  under the list. Enter runs the first action offered, or press `o` to move the session there, `d` for its diff, `m`
  to merge it into the default branch, `x` to remove it.
- **Settings:** `detail` and `position`. Enter or Space steps a value, `r` resets it. Every change is saved at once and
  the box redraws. `/wt-ui settings` opens the panel here.
- **Help:** every command and key.

<p align="center">
  <img src="docs/images/panel.svg" alt="The worktrunk panel's Overview tab: the current worktree's facts, worktrees, prune, hooks, widget and worktrunk rows, with the hint row at the bottom" width="809">
</p>

Merge and remove ask for confirmation first; the panel never forces a removal and refuses to remove the worktree the
session is running in (`/wt-manage remove` and the tool still do it when you name it, with `@` or its branch). Where
omp has no TUI, `/wt-ui` shows the settings and `/wt-manage` falls back to a two-step select picker.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## The `worktrunk` tool

The tool is always available to the assistant, in the interactive TUI and in print mode (`omp -p`). Ask for what you
want in plain words ("make a worktree for the status line work", "list worktrees in `../other repo`") and the assistant
calls it. Every action takes an optional `repo` directory, absolute or relative to the session's directory. This
works even when the session is outside Git. Branch defaults and hook checks use that repository's worktree, but the
session stays where it is. Omit `repo` to work from the session's directory. `/wt-manage` and the widget still use the
session's directory.

<p align="center">
  <img src="docs/images/tool-list.svg" alt="Tool call 'Worktrunk list' and its result: a table of worktrees with their paths" width="809">
</p>

<p align="center">
  <img src="docs/images/tool-actions.svg" alt="Tool results for switch, merge and remove, each with a success line and the affected path" width="809">
</p>

<p align="center">
  <img src="docs/images/tool-diff.svg" alt="Tool results for diff (a diffstat capped at eight rows) and a prune dry run listing two merged worktrees" width="809">
</p>

| `action` | Parameters | Runs |
|---|---|---|
| `list` | `includeBranches`, `includeRemotes` | `git-wt list` |
| `switch` | `branch` (required), `create`, `base` | `git-wt switch <branch> --no-cd` |
| `merge` | `branch` (the branch to land; default the current worktree's), `target` (where it lands; default the default branch), `noSquash`, `noRemove` | `git-wt merge [target]` in that branch's worktree |
| `remove` | `branch` or `branches` (at least one), `force`, `forceDeleteBranch`, `keepBranch` | `git-wt remove --foreground` |
| `diff` | `branch` (default the current worktree), `target` (default the default branch), `stat` (default `true`; `false` for the full patch) | `git-wt step diff` in that branch's worktree |
| `prune` | `apply` (default `false`: a dry run), `minAge` (e.g. `7d`) | `git-wt step prune` |
| `hooks` | none | `git-wt hook show` |

`merge` lands `branch` in `target`: "merge feature-x" lands feature-x, it does not merge into it. `prune` is a preview
until called with `apply: true`, and the assistant is told to show you the list first. `hooks` reports which project
and user hooks still need your approval (never their commands) and opens the approval dialog for them; the assistant
runs it before a switch with create, a merge or a remove, so you are asked before anything acts.

<p align="center">
  <img src="docs/images/tool-hooks.svg" alt="Tool result for hooks: three hooks, one of them a project pre-merge hook that needs approval" width="809">
</p>

Branch arguments accept worktrunk's shortcuts: `^` (default branch), `@` (current), `-` (previous), `pr:<N>`.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Slash commands

```text
/wt-manage list [--branches] [--remotes]
/wt-manage switch <branch> [--create] [--base <b>]
/wt-manage merge [target] [--branch <b>] [--no-squash] [--no-remove]
/wt-manage remove <branch...> [--force] [--force-delete] [--no-delete-branch]
/wt-manage diff [branch] [--target <b>] [--patch]
/wt-manage prune [--apply] [--min-age <d>]
/wt-manage hooks
/wt-manage approve
/wt-manage status
/wt-manage pick
```

- **Reports are cards.** `list`, `status`, `diff`, `prune` and `hooks` post a card titled `wt · <subcommand>`
  in the transcript, kept out of the assistant's context.
- **Picker.** `/wt-manage` with no arguments (or `/wt-manage pick`) opens the panel's Worktrees tab.
- **Tab completion.** Subcommands, each subcommand's flags, and worktree branch names (after `switch`, `diff`,
  `merge`, `remove`, `--base`, `--target` and `--branch`) complete with Tab.
- **`/move` ready to go.** After `switch` (or the picker's "Move session here"), when the editor is empty it is
  filled with `/move <path>`, so one Enter moves the session. A draft you are typing is never replaced; you get the
  `/move <path>` line in the notification instead. The same happens when a `merge` or `remove` (including the
  picker's merge of the current worktree) deletes the worktree the session is in: you get `/move <main worktree>`.
- `prune` without `--apply` only previews and tags the session's own worktree `(this session)`; `prune --apply`
  refuses while it would remove that worktree, so `/move` elsewhere first. `hooks` opens the approval dialog first when
  some hook still needs approval.
- `approve` shows every hook and alias command of the repo that waits for approval, whole, and approves them if you say
  yes. When all are approved already, it shows them again so you can keep or withdraw the approval (worktrunk 0.72 or
  later).

Slash commands run only in the interactive TUI. The tool covers print mode.

<p align="center">
  <img src="docs/images/reports.svg" alt="Report cards: /wt-manage list with a row per worktree and branch, and /wt-manage hooks with the one hook that needs approval" width="809">
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## What it will not do

**It never approves project hooks without asking you.** Hooks in a repo's `.config/wt.toml` run only after you
approve them, and the extension never passes worktrunk's auto-approve flag. When a `switch`, `merge`, `remove` or
`prune` (from the tool or `/wt-manage`) is blocked on unapproved project commands and you are at the interactive UI,
a confirm dialog lists every command worktrunk would approve for that repo, verbatim. Yes runs
`git-wt config approvals add` for that repo and retries the action once; No cancels it. In print mode, on Windows (where Bun
supports a pseudo-terminal via ConPTY, but this flow is not enabled or tested), or when you decline, the action stops with an `approval_required` error that names the repo and the hooks; approve
them yourself with `git-wt config approvals add`, then retry. `list`, `status`, `diff` and `hooks` never run hooks.

The same dialog opens by itself in two more places: when a check of the hooks finds some you have not approved, and
when the assistant runs `git-wt` or `wt` in its shell and worktrunk stops for approval. After a Yes there, the
assistant is told to run its command again. A command that omp moved to the background does not open it. To read the
commands at any other time, run `/wt-manage approve`.

The extension shows the commands only to you, never to the assistant: when an approved hook runs and fails, the error
names the hook but leaves out its command lines. (Worktrunk itself prints them when the assistant runs it in a shell.)

<p align="center">
  <img src="docs/images/tool-approval.svg" alt="A merge blocked because the repo's pre-merge hook has not been approved by the user" width="809">
</p>

**It never moves your session.** Extensions cannot change a running session's working directory. `switch` creates
or finds the worktree and reports its path; run `/move <path>` to go there (`/wt-manage` puts it in an empty editor
for you). omp's built-in `/worktree` creates a
worktree and moves into it in one step, so use that to start fresh work and this extension to inspect, merge and
clean up.

**It never guesses a destructive target.** `remove` needs an explicit branch (`@` for the current worktree), because
a bare `git-wt remove` deletes the worktree the session is running in. Branch names that start with `-` are rejected
before anything runs, so a branch argument can never be read as a flag.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Development

```bash
bun run verify        # tsc --noEmit, biome check, bun test
bun run fix           # biome check --write
bun run screenshots   # regenerate docs/images/*.svg
```

```text
src/
  extension.ts      omp entry point: tool, slash commands, box and status line wiring
  ui.ts             what the box, the status line and the report cards say (pure)
  panel.ts          the panel's tabs, rows and hint row (pure)
  tui.ts            pi-tui nodes over ui.ts and panel.ts: the box, the panel, the cards
  render.ts         tool-result rendering and the plain text of reports
  ui-settings.ts    widget settings persistence
  settings-panel.ts the shared settings panel, whose views back the Settings tab
  command-args.ts   slash-command argument parsing
  wt/               git-wt runner, typed actions, JSON shapes
scripts/            installer and screenshot generator
test/               unit tests, plus live git-wt runs against throwaway repos
```

The live tests run only when `git-wt` or `wt` is on `PATH`. They use temporary repos with worktrunk's config and
approvals pointed at a temp directory, so they never read or change yours.

The pictures in this README are not hand-drawn: `scripts/screenshots.ts` paints the box, the panel and the cards with
pi-tui's real terminal backend, calls the tool's render functions, uses omp's built-in `dark` theme and converts the
output to SVG. Only the window frame, the prompt box and the tool-block background are added by the script.

Contributor and agent guidelines are in [AGENTS.md](AGENTS.md). Licensed under [MIT](LICENSE).

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
