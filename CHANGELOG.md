# Changelog

## Unreleased

## 0.7.0 - 2026-12-26

- The approval dialog now opens by itself as soon as missing approval turns up: when the assistant runs `wt` or `git-wt` in its shell and worktrunk stops for approval, and when the assistant or `/wt-manage hooks` checks the hooks and finds some you have not approved. Before, only a blocked action of the `worktrunk` tool or `/wt-manage` opened it. Calls blocked at the same time ask you once.
- `/wt-manage approve` opens a dialog with every hook and alias command of the repo that waits for approval, so you can read and approve them before an action needs them. When all are approved already, it shows them in full and you can keep or withdraw the approval: use it to check what an earlier version approved. Enter on the panel's hooks row opens the same dialog when some hook needs approval.

## 0.6.1 - 2026-12-26

- Works with current worktrunk again (tested with 0.44 and 0.82 to 0.85): approving a repo's hooks from omp no longer stops with `could not read the commands it asks to approve`, a removed worktree says whether its branch was deleted or kept, and a hook that fails is reported as a failed hook.
- The approval dialog now shows a command with a blank line in it whole. Before, it stopped at the blank line, and when that command was the last one listed, Yes approved lines you had not seen.
- `prune` no longer fails when a merged branch has no worktree or a merged worktree has a detached HEAD, and `remove` no longer reports an error after removing a branch that has no worktree.
- A failing hook's command lines are left out of the error the assistant sees in two more cases: after a blank line in the command, and when worktrunk cannot fill in the command's template.

## 0.6.0 - 2026-12-20

- The box, the report cards and the `worktrunk` tool's list now read `wt · 3 🌳 · 1 ±` in place of `worktrunk · 3 worktrees · 1 dirty`: the counts carry omp's worktree, branch and diff icons from your symbol preset (Nerd Font icons with the nerd preset), and fall back to words with the ascii preset or in plain text.

## 0.5.0 - 2026-12-20

- The worktree widget is now a box drawn like omp-software-factory's: the current branch, the worktree count and the dirty trees in its top edge, one row per worktree inside (the current one first, at most eight before a `… N more` row), and a red border with the error when `wt list` fails.
- `/wt-ui detail minimal` swaps the box for a status line, such as `✓ worktrunk: main · clean · 3 worktrees` or `▲ worktrunk: feat-x · dirty +12 -3 · ↑2 ⇡1 · 3 worktrees`.
- `/wt-ui` opens a panel with Overview, Worktrees, Settings and Help tabs: see the current worktree, its hooks and the box's settings, diff it, preview a prune, and move to, diff, merge or remove any worktree with one key. `/wt-ui settings` opens it on the Settings tab.
- `/wt-manage` with no arguments (or `pick`) opens the panel's Worktrees tab in place of the two-step picker, which stays for hosts without the TUI.
- `/wt-manage list`, `status`, `diff`, `prune` and `hooks` post a card titled `worktrunk · <subcommand>` in the transcript instead of a notification; it is kept out of the assistant's context.

## 0.4.0 - 2026-12-18

- `/wt-ui` on its own opens a settings panel: pick `detail` or `position` with the arrow keys, step it with Enter or ←→ and reset it with `r`. Every change is saved at once and the widget redraws. `/wt-ui detail`, `/wt-ui position` and the other subcommands still work from the prompt.

## 0.3.0 - 2026-12-17

- The mort-sh catalog is now called mort-mart: install with `omp plugin install omp-worktrunk-extension@mort-mart` after `omp plugin marketplace add mort-sh/mort-mart`.
- On Windows without `git-wt`, the extension no longer runs Windows Terminal's `wt.exe` in its place (which could open terminal windows at session start and after every turn); it reports that worktrunk is missing instead.
- When worktrunk asks to approve more project commands than the extension could read and show you (a command with a blank line in it), the action now stops with an error instead of asking, so you never approve commands you did not see. You can still approve them with `git-wt config approvals add`.
- The assistant can target another repository with `repo` on any `worktrunk` action, even from a session outside Git, without moving the session.

## 0.2.2 - 2026-12-14

- The worktrunk widget's header now has the layout of omp's own labelled rules (`─── worktrunk · 2 worktrees ───`), so it lines up with other widgets stacked beside it, such as omp-software-factory's.
- The widget announces when it is added above or below the prompt, so omp-software-factory's widget can stay the last one. It also comes back right after `/new` and `/resume` instead of at the end of the next turn.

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
