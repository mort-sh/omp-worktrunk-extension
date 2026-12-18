<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">worktrunk for omp</h1>

<p align="center">
  Git worktree management inside <a href="https://omp.sh">omp</a>, powered by
  <a href="https://worktrunk.dev">worktrunk</a> (<code>wt</code> / <code>git-wt</code>).
</p>

<p align="center">
  <img src="docs/images/widget-full.svg" alt="The worktrunk widget below the omp prompt, listing four worktrees and branches with their status" width="809">
</p>

One extension, three surfaces, all backed by the same `git-wt` calls:

| Surface | What it does |
|---|---|
| **Widget** | A live worktree overview next to the prompt, refreshed on session start and after every turn. |
| **`worktrunk` tool** | Lets the assistant list, create, switch, merge, remove, diff and prune worktrees and check hook approvals on its own. |
| **`/wt-manage`, `/wt-ui`** | The same actions for you, an interactive worktree picker, plus widget settings. |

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

## The widget

Each row is one worktree. From left to right: a marker for the current worktree, the branch, worktrunk's own status
symbols (exactly as `git-wt list` prints them), commits ahead of (`↑`) and behind (`↓`) the default branch, commits
not yet pushed (`⇡`) or pulled (`⇣`) against the upstream, uncommitted lines added and removed, the age of the last
commit (`now`, `5m`, `2h`, `3d`, `6w`, `1y`), and the last commit. A column with nothing to show is left out, and on a
narrow terminal the commit message is cut first. The title rule counts worktrees, branches and dirty trees. A detached
HEAD shows as `(detached)`. Outside a git repository the widget stays hidden; when listing fails (worktrunk not
installed, a timeout, output it cannot read) it shows one muted `worktrunk: <error>` line instead.

`/wt-ui` picks how much of it you see and where it sits. On its own it opens a settings panel: ↑↓ pick a setting, Enter
or → steps it to the next value and ← to the one before, `r` resets it to its default and Esc closes. Every change is
saved at once and the widget redraws. The subcommands below do the same from the prompt. Settings are saved in
`~/.omp/agent/worktrunk-extension.json`.

<table>
<tr>
<td width="50%"><img src="docs/images/widget-compact.svg" alt="Compact widget: the title rule and only the current worktree's row"></td>
<td width="50%"><img src="docs/images/widget-minimal.svg" alt="Minimal widget: one line above the prompt with the current branch and its status"></td>
</tr>
<tr>
<td align="center"><code>/wt-ui detail compact</code></td>
<td align="center"><code>/wt-ui detail minimal</code> with <code>/wt-ui position above</code></td>
</tr>
</table>

| Command | Effect |
|---|---|
| `/wt-ui` | Opens the settings panel for `detail` and `position` (without a TUI, shows the current settings like `status`). |
| `/wt-ui detail <off\|minimal\|compact\|full>` | `full` (default) shows every worktree, `compact` only the current one under the title rule, `minimal` a single line, `off` hides the widget. |
| `/wt-ui cycle-detail` | Steps to the next detail level. |
| `/wt-ui position <above\|below>` | Puts the widget above or below (default) the prompt. |
| `/wt-ui toggle-position` | Flips the side. |
| `/wt-ui status` | Shows the current settings. |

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
and user hooks still need your approval (never their commands); the assistant runs it before a switch with create, a
merge or a remove, so an approval problem shows up before anything acts.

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
/wt-manage status
/wt-manage pick
```

- **Picker.** `/wt-manage` with no arguments (or `/wt-manage pick`) lists your worktrees, the current one first, then
  offers what to do with the one you choose: move the session there, show its diff, merge it into the default branch,
  or remove it. Merge and remove ask for confirmation first; the picker never forces a removal and refuses to remove
  the worktree the session is running in (`/wt-manage remove` and the tool still do it when you name it, with `@` or
  its branch).
- **Tab completion.** Subcommands, each subcommand's flags, and worktree branch names (after `switch`, `diff`,
  `merge`, `remove`, `--base`, `--target` and `--branch`) complete with Tab.
- **`/move` ready to go.** After `switch` (or the picker's "Move session here"), when the editor is empty it is
  filled with `/move <path>`, so one Enter moves the session. A draft you are typing is never replaced; you get the
  `/move <path>` line in the notification instead. The same happens when a `merge` or `remove` (including the
  picker's merge of the current worktree) deletes the worktree the session is in: you get `/move <main worktree>`.
- `prune` without `--apply` only previews and tags the session's own worktree `(this session)`; `prune --apply`
  refuses while it would remove that worktree, so `/move` elsewhere first. `hooks` shows a warning when some hook
  still needs approval.

Slash commands run only in the interactive TUI. The tool covers print mode.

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
The commands are shown only to you, never to the assistant: when an approved hook runs and fails, the error names
the hook but leaves out its command lines.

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
  extension.ts      omp entry point: tool, slash commands, widget wiring
  render.ts         widget and tool-result rendering
  ui-settings.ts    widget settings persistence
  settings-panel.ts the settings panel /wt-ui opens (shared by the mort-sh extensions)
  command-args.ts   slash-command argument parsing
  wt/               git-wt runner, typed actions, JSON shapes
scripts/            installer and screenshot generator
test/               unit tests, plus live git-wt runs against throwaway repos
```

The live tests run only when `git-wt` or `wt` is on `PATH`. They use temporary repos with worktrunk's config and
approvals pointed at a temp directory, so they never read or change yours.

The pictures in this README are not hand-drawn: `scripts/screenshots.ts` calls the extension's render functions
with omp's built-in `dark` theme and converts the output to SVG. Only the window frame, the prompt box and the
tool-block background are added by the script.

Contributor and agent guidelines are in [AGENTS.md](AGENTS.md). Licensed under [MIT](LICENSE).

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
