# wt harness features: TUI and registration half (L-tier)

Goal: expose the new `src/wt/*` capabilities (diff, prune, hooks, merge-by-branch, upstream sync) through the
`worktrunk` tool, `/wt-manage` (subcommands, tab completion, picker, `/move` prefill), the widget rows and the
tool-result renderers. The `src/wt/*` layer is out of scope: it is being built in parallel. Names below follow its
announced API (`summarizeEntries`, `mergeBranch`, `diffWorktree`, `pruneWorktrees`, `showHooks`, `needsApproval`,
`stripAnsi`, `entry.remote`). Its report fixes the exact types: `WtDiffResult`, `WtPruneResult`, `WtHookInfo`.

## Files touched

- `src/extension.ts`: tool schema, description and execute; `/wt-manage` parser, help, completions, picker, prefill
- `src/render.ts`: age and upstream columns, new result renderers, `WorktrunkToolDetails`, `WorktrunkCallArgs`
- `test/extension.test.ts`, `test/render.test.ts`
- `scripts/screenshots.ts`, `docs/images/*.svg` (regenerated), `README.md`

No new modules and no new dependencies. Pure helpers live next to the existing ones in `extension.ts`, so the
current test imports keep working.

## Confirmed omp APIs (installed source)

- `ui.select(title, ExtensionUISelectItem[])` returns the selected **label**: `extensibility/extensions/types.ts:422-427`.
  The option shape is `{ label, description? }` (`types.ts:182-187`).
- `ui.confirm(title, message): Promise<boolean>` (`types.ts:430`), `ui.setEditorText` (`:533`), `ui.getEditorText`
  (`:544`), `ctx.hasUI` (`:999`).
- `getArgumentCompletions` for an extension command is **synchronous**: `(argumentPrefix) => AutocompleteItem[] | null`
  (`types.ts:2082`). It receives the whole argument text, and the chosen `value` replaces all of it
  (`autocomplete/autocomplete.ts:613-630`). The built-in `/mcp` does the same and returns
  `value: \`${sub} ${name} \`` (`slash-commands/builtin-completions.ts:135`).
- `/move` takes the raw argument string as the path, so paths with spaces need no quoting
  (`slash-commands/builtin-lifecycle.ts:728-731`).

**Not confirmed:** (1) that interactive mode keeps text set by `setEditorText` from inside a slash-command handler
instead of clearing the editor afterwards (`handleTui` path at `builtin-lifecycle.ts:747` not traced). Check this by
hand in omp before shipping D. (2) Whether `commit.timestamp` is in seconds. Assume seconds and assert it in the live
`wt.test.ts` round trip (value within 1 day of `Date.now()/1000`).

## A. Tool `worktrunk`

Schema (`z.object`):

| param | type | describe() text |
|---|---|---|
| `action` | `enum list,switch,merge,remove,diff,prune,hooks` | |
| `branch` | string? | `switch: branch to switch to/create. merge/diff: branch whose work to land/inspect (default: current worktree). remove: one branch` |
| `target` | string? | `merge/diff: branch to merge into / compare against (default: the default branch)` |
| `stat` | boolean? | `diff: true (default) = diffstat only; false = full patch` |
| `apply` | boolean? | `prune: false (default) = dry run listing what would go; true = actually remove` |
| `minAge` | string? | `prune: only worktrees older than this (worktrunk duration, e.g. 7d)` |
| existing | unchanged | `branches, create, base, includeBranches, includeRemotes, noSquash, noRemove, force, forceDeleteBranch, keepBranch` |

Description (exact):
> Manage git worktrees via worktrunk (wt/git-wt). Actions: list; switch (optionally create); merge (`branch` = the
> branch to land, default the current worktree's; `target` = where it lands, default the default branch, so "merge
> feature-x" lands feature-x, it does not merge into it); remove; diff (a branch's changes vs `target`, a diffstat by
> default, `stat: false` for the patch); prune (removes merged worktrees; a dry run unless `apply: true`, so show the
> user the preview first); hooks (lists project/user hooks and which need approval: run it as a preflight before
> switch with create, merge or remove so approval problems surface before acting). Never relocates the session: report
> the path and tell the user to run /move <path>. Never approves hooks: on an approval error, stop and tell the user to
> run `git-wt config approvals add`; do not retry or work around it.

Execute, per action (content is text for the LLM, `details` drives rendering):
- `list`: content = `summarizeEntries(entries).map(s => JSON.stringify(s)).join("\n")`; details keeps full `entries`.
- `merge`: `mergeBranch(params.target, { branch: params.branch, noSquash, noRemove })`.
- `diff`: `diffWorktree({ branch, target, stat: params.stat ?? true })`. Content = `stripAnsi(result.text)`, plus
  `\n(truncated)` when `result.truncated`.
- `prune`: `pruneWorktrees({ apply: params.apply ?? false, minAge })`. Content = JSON plus either
  `Dry run: nothing was removed. Show the user this list; call again with apply: true to remove.` or nothing.
- `hooks`: `showHooks()`. Content = JSON plus, when any hook has `requiresApproval`:
  `Some hooks need approval. Ask the user to run \`git-wt config approvals add\` before switch --create, merge or remove.`

## B. `/wt-manage` syntax

```ts
export const WT_MANAGE_USAGE = {
	list:   "/wt-manage list [--branches] [--remotes]",
	switch: "/wt-manage switch <branch> [--create] [--base <b>]",
	merge:  "/wt-manage merge [target] [--branch <b>] [--no-squash] [--no-remove]",
	remove: "/wt-manage remove <branch...> [--force] [--force-delete] [--no-delete-branch]",
	diff:   "/wt-manage diff [branch] [--target <b>] [--patch]",
	prune:  "/wt-manage prune [--apply] [--min-age <d>]",
	hooks:  "/wt-manage hooks",
	status: "/wt-manage status",
	pick:   "/wt-manage pick",
} as const;
```

- Replace the inline `allowedValues` with `WT_MANAGE_VALUE_FLAGS: Record<Sub, readonly string[]>` (switch `base`,
  merge `branch`, diff `target`, prune `min-age`). Call `parseCommandArgs(args, ["base","target","branch","min-age"])`.
- New `WtManageCommand` variants: `merge` gains `branch?`; `{ kind:"diff"; branch?; target?; patch: boolean }`,
  `{ kind:"prune"; apply: boolean; minAge?: string }`, `{ kind:"hooks" }`, `{ kind:"pick"; explicit: boolean }`.
- Empty args parse to `{ kind:"pick", explicit:false }`; `pick` gives `explicit:true`; `help` and unknown subcommands
  still give `help`. Handler: `pick` without `ctx.hasUI` shows help when not explicit, and otherwise reports the error
  `The worktree picker needs the interactive UI; use /wt-manage list.`
- Move the handler's `switch` into an inner `runWtManage(command, ctx)`, so the picker reuses the same code.
- Notifications: diff uses `renderDiffLines(result, undefined, { maxRows: 40 })`. Prune uses `renderPruneLines`; on a
  dry run it adds `Run /wt-manage prune --apply to remove them.` Hooks uses `renderHooksLines`, at level `warning`
  when any hook needs approval. Merge: `Merged '<branch>' into '<target>' (removed: <bool>)` (unchanged).
- Help gains the new usage lines, plus `Run /wt-manage with no arguments to pick a worktree interactively.`

## C. Tab completion

```ts
export function wtManageCompletions(argumentText: string, entries: readonly WtListEntry[])
	: { label: string; value: string; description?: string }[] | null
```
- No whitespace yet: filter subcommands (`list switch merge remove diff prune hooks status pick help`).
  `value = sub`.
- Otherwise `head` = the text up to the last token being typed and `partial` = that token (`""` after a trailing
  space).
  - When `partial` starts with `-`: offer the subcommand's `--flags` and `--valueflags`, leaving out the ones already
    typed. `value = head + "--flag "`.
  - When the previous token is `--base`/`--target`/`--branch`: offer branch names.
  - When the subcommand is `switch`/`diff`/`merge` and no positional is filled yet, or it is `remove`: offer branch
    names starting with `partial`. `remove` leaves out the branches already listed. `value = head + branch + " "`,
    `description = entry.symbols` (plus `current` for `is_current`).
  - Anything else gives `null`.
- Registration: `getArgumentCompletions: prefix => wtManageCompletions(prefix, lastEntries)`, which is sync and reads
  the cache. The cache comes from plain `wt list`, so it holds worktrees only: switch completion does not offer bare
  branches. Accept that.

## D. `/move` prefill

```ts
export function prefillMove(ui: Pick<ExtensionUIContext,"getEditorText"|"setEditorText">, path: string): boolean
```
This fills the editor with `/move <path>` only when `getEditorText().trim() === ""`, and returns whether it did.
Call it only when `ctx.hasUI` and the action is `created`/`existing`.
`formatSwitchNotification(result, prefilled = false)`: when prefilled, the second line becomes
`Press Enter to move this session there.`; otherwise it stays `Run /move <path> to switch this session there.`

## E. Picker (pure parts, plus one async driver tested with a fake ui)

```ts
export function buildWorktreePickerItems(entries): { items: ExtensionUISelectOption[]; byLabel: Map<string, WtWorktreeEntry> }
export type PickerAction = "move" | "diff" | "merge" | "remove";
export const PICKER_ACTION_LABELS: Record<PickerAction, string>;
export function buildPickerActionItems(entry, defaultBranch?: string): ExtensionUISelectOption[]
export function pickerCommand(entry, action: PickerAction): WtManageCommand | { kind: "prefill"; text: string }
export async function runWorktreePicker(ui: Pick<ExtensionUIContext,"select"|"confirm">, entries)
	: Promise<WtManageCommand | { kind: "prefill"; text: string } | undefined>
```
- Items: worktree entries only. `label = branch`. A duplicate or empty label (detached) gets ` (<path basename>)`
  appended so labels stay unique. `description = [symbols, ↑/↓, ⇡/⇣, age, path].filter(Boolean).join("  ")`,
  unstyled. The current worktree is listed first.
- Action labels: `Move session here` (left out when current), `Show diff`,
  `Merge into <defaultBranch ?? "default branch">` (left out when `is_main`), `Remove worktree` (left out when
  `is_main` or current). The default branch is taken from the `is_main` entry.
- Titles: `Worktrees` and `Worktree '<branch>'`. Remove asks `confirm("Remove worktree?", "Remove '<b>' at <path>?
  Its branch is deleted if merged.")`. Cancelling at any step returns `undefined`, and nothing happens.
- `move` gives a prefill with `/move <path>`. When the editor is not empty the handler notifies
  `Run /move <path> to move this session there.` instead. `merge` gives `{ kind:"merge", branch, noSquash:false,
  noRemove:false }`. `diff` gives `{ kind:"diff", branch, patch:false }`. `remove` gives the usual remove defaults.
- The handler refreshes the entries with `listWorktrees` before calling select (and updates `lastEntries`).
  With no worktrees it notifies `No worktrees.`

## F. Widget and list rows

New column order: `marker branch symbols sync(↑↓) upstream(⇡⇣) diff age tail`. As today, a column whose cells are all
empty is left out. `truncate` cuts from the right, so the commit message goes first at narrow widths. The minimal line
appends upstream after sync.
- `formatAge(timestampSec: number, nowMs: number): string`: `≤0` gives `""`, under 60s gives `now`, then `Nm`, `Nh`,
  `Nd` (under 7d), `Nw` (under 52w), `Ny`. Floor at every step.
- `formatUpstream(entry, paint)`: `⇡n` in `accent` (unpushed), `⇣n` in `warning` (unpulled), empty when in sync or
  absent.
- `WorktreeLinesOptions.now?: number` (default `Date.now()`). `renderWidgetLines(..., padTop, now?)` passes it through.

```
100 cols
 worktrunk ──────────────────────────────────────────────────── 3 worktrees · 1 branch · 1 dirty
 ○ main                 ^                       3d  4c1d9aa Release 0.4.0
 ● feat/widget-columns  !↑  ↑2     ⇡1  +48 -12  5m  9f2e7b3 Align sync and diff columns
 ○ fix/list-timeout     ↕   ↑1 ↓4  ⇣2           2h  1a6c0d4 Bound wt list with a timeout
 - spike/json-schema    ↓/     ↓3               6w  no worktree
60 cols
 worktrunk ──────────── 3 worktrees · 1 branch · 1 dirty
 ○ main                 ^                       3d  4c1d9…
 ● feat/widget-columns  !↑  ↑2     ⇡1  +48 -12  5m  9f2e…
 ○ fix/list-timeout     ↕   ↑1 ↓4  ⇣2           2h  1a6c…
 - spike/json-schema    ↓/     ↓3               6w  no w…
```

## G. Result rendering

```ts
export type WorktrunkToolDetails = ...existing
	| { action: "diff"; result: WtDiffResult }
	| { action: "prune"; result: WtPruneResult }
	| { action: "hooks"; hooks: WtHookInfo[] };
export const MAX_DIFF_ROWS = 8;
export function renderDiffLines(result, theme?, opts?: { maxRows?: number }): string[]
export function renderPruneLines(result, theme?): string[]
export function renderHooksLines(hooks, theme?): string[]
```
Without a theme they return unstyled lines, as `renderWorktreeLines` does. Every text line goes through `stripAnsi`
first. `WorktrunkCallArgs` gains `target`, `stat`, `apply`. The call line shows `merge feat-x → main`, `diff feat-x
(patch)` and `prune (dry run)`/`prune (apply)`.

```
100 cols                                              60 cols
✓ Diff feat/widget-columns → main  stat               ✓ Diff feat/widget-columns → main  stat
   src/render.ts           | 40 ++++++++++------       src/render.ts           | 40 ++++++++…
   src/ui-settings.ts      | 12 ++++--                 src/ui-settings.ts      | 12 ++++--
   … 3 more lines                                       … 3 more lines
(empty text: "   (no changes)"; truncated: dim " · truncated" after "stat"/"patch")

◦ Prune preview: 2 worktrees would be removed (dry run)      applied: "✓ Pruned 2 worktrees"
   fix/list-timeout   ~/code/acme/.worktrees/fix-list-timeout   none: "✓ Nothing to prune"
   spike/old          ~/code/acme/.worktrees/spike-old

✓ post-start  user     index                          (paint.ok when approved)
✗ pre-merge   project  test     needs approval        (paint.fail plus a warning-colored tag)
   run git-wt config approvals add to approve project hooks   (only when any hook needs approval)
(no hooks: "   (no hooks configured)")
```
At 60 cols only the path/name tails are cut. The hook, source and name columns are padded to the widest value, as
the branch column is.

## Test list

`test/extension.test.ts`:
- Parser: `merge main --branch feat-x` gives `{target:"main", branch:"feat-x"}`. `diff`, `diff feat-x --target main
  --patch`, `prune`, `prune --apply --min-age 7d` and `hooks` parse correctly. Errors give usage: `--branch` on
  diff, `--target` on merge, `hooks x`, two positionals on diff. `""` gives `pick` (not explicit) and `pick` gives
  explicit. Update the existing "no subcommand shows help" test for the new empty-args result.
- Help contains every `WT_MANAGE_USAGE` line (extend the existing test).
- `wtManageCompletions`: completes subcommands; `switch fe` gives `value "switch feat-x "`; `remove a ` leaves out
  `a`; `diff --t` gives `diff --target `; `merge --branch ` offers branches; `list x` gives null; every value starts
  with the full argument head.
- `prefillMove`: sets `/move <p>` and returns true on an empty or whitespace editor; leaves `draft` alone and returns
  false. `formatSwitchNotification(created, true)` says `Press Enter`, and with `false` it keeps `Run /move`.
- Picker: labels are unique (duplicate/detached case) and the current entry comes first. Action items leave out
  move/remove for current and merge/remove for main. Fake `ui` (`select` reading a scripted queue, `confirm`
  returning scripted booleans): move gives a prefill; merge gives a merge command with `branch`; remove with confirm
  false gives `undefined`; cancel at the first select gives `undefined` and `confirm` is never called.

`test/render.test.ts`:
- `formatAge` boundaries: 0 → `""`, 59s → `now`, 60s → `1m`, 3h, 2d, 6d23h → `6d`, 7d → `1w`, 400d → `1y`.
- Rows with a fixed `now` show age and `⇡1`/`⇣2`. Branch, upstream and age columns start at the same visible column
  on every row (theme). No line exceeds width 40/60/100. An entry without `remote` renders as before (no
  upstream column).
- Diff: rows are capped at `MAX_DIFF_ROWS` with `… N more lines`; no `+N more` line when it fits; `(no changes)`;
  ANSI in the text is stripped.
- Prune: preview vs applied headers and the empty state.
- Hooks: approval marker and hint only when some hook needs approval; `(no hooks configured)`.
- `renderWorktrunkResult` dispatches `diff`/`prune`/`hooks` without throwing.

## Build sequence

1. Wait for the `src/wt/*` report and align the names and types above with it.
2. render.ts: `formatAge`, `formatUpstream`, the `now` option and the columns, then their tests.
3. render.ts: diff, prune and hooks renderers, the union, the call args, then their tests.
4. extension.ts: usage, value flags, parser and help, then the parser tests.
5. extension.ts: tool schema, description and execute (the merge re-purpose).
6. extension.ts: `runWtManage` extraction, the new subcommands, `prefillMove` and the notification.
7. extension.ts: `wtManageCompletions` and registration, then tests.
8. extension.ts: picker functions and the handler wiring, then fake-ui tests. Hand-check D/E in omp
   (the unconfirmed item 1 above).
9. screenshots.ts: give the fixtures real timestamps and `remote`, pass a **fixed `now`** (otherwise every regen
   changes the SVGs), and add the `tool-diff.svg` and `tool-hooks.svg` scenes. Then `bun run screenshots`.
10. README: tool actions table (diff/prune/hooks, the merge semantics), `/wt-manage` usage, the picker, completion,
    the prefill, and the widget columns. Then `bun run fix && bun run verify`. Then `tui-ux-reviewer`.

## Risks and rollback

- **Breaking:** the tool's `merge.branch` changes from target to branch-to-land. This is intended. The description
  says so, and the old meaning moves to `target`. Old transcripts still render, because the merge details shape is
  unchanged.
- An empty `/wt-manage` now opens the picker instead of showing help (only with UI).
- The prefill depends on unconfirmed editor behaviour after a handler returns. If omp clears the editor, drop
  `prefillMove` and keep the `Run /move` text; the change stays local.
- Completion only knows the cached worktrees, not bare branches.
- Rollback: everything is additive in three source files plus regenerated SVGs, so reverting the commit restores it.
  It writes no persisted state (ui-settings untouched).
