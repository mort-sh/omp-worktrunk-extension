/**
 * Typed action wrappers over `runWt`/`runWtJson`. Each function maps one-to-one
 * onto a `wt` subcommand; callers (the tool, the slash command, the status
 * widget) share this layer instead of building CLI args themselves.
 */

import { parseHookShow } from "./hooks";
import { type RunWtOptions, runWt, runWtJson, stripAnsi, timeoutFor, type WtAction, WtError } from "./runner";
import type {
	WtHookInfo,
	WtListEntry,
	WtListEnvelopeV2,
	WtListItemV2,
	WtMergeResult,
	WtPruneEntry,
	WtPruneResult,
	WtRemoveResult,
	WtSwitchResult,
} from "./types";

/** Apply the per-action default timeout unless the caller supplied one. */
function withTimeout<T extends RunWtOptions>(options: T, action: WtAction): T {
	return { ...options, timeoutMs: options.timeoutMs ?? timeoutFor(action) };
}

/**
 * Branch-like arguments go straight into argv, so a value starting with `-` would be parsed by worktrunk as a flag
 * (`--yes` would auto-approve hooks, `-x` runs a command). Reject those; the lone `-` ("previous branch") is a valid
 * shortcut. A `--` separator is not an option: on `switch`, args after it belong to `--execute`.
 */
function assertBranchArg(value: string, label: string): void {
	if (value === "-") return;
	if (value === "" || value.startsWith("-")) {
		throw new WtError(
			`Invalid ${label} ${JSON.stringify(value)}: must be non-empty and must not start with "-" (except "-" alone).`,
			"invalid_argument",
		);
	}
}

export interface ListWorktreesOptions extends RunWtOptions {
	branches?: boolean;
	remotes?: boolean;
}

export async function listWorktrees(options: ListWorktreesOptions): Promise<WtListEntry[]> {
	const args = ["list"];
	if (options.branches) args.push("--branches");
	if (options.remotes) args.push("--remotes");
	return parseListOutput(await runWtJson<unknown>(args, withTimeout(options, "list")));
}

/**
 * `wt list --format=json` output as `WtListEntry[]`, whichever schema the user's `[list] json-schema` selects: schema 1
 * is a bare array, schema 2 an envelope `{schema: 2, items}` whose items are mapped back to schema 1's row shape.
 * Anything else is a `bad_output` WtError rather than a non-array handed to the widget and the tool.
 */
export function parseListOutput(output: unknown): WtListEntry[] {
	if (Array.isArray(output)) return output as WtListEntry[];
	if (isListEnvelopeV2(output)) return output.items.map(listItemFromV2);
	const schema = output !== null && typeof output === "object" && "schema" in output ? output.schema : undefined;
	throw new WtError(
		schema === undefined
			? "wt list --format=json returned neither a schema 1 array nor a schema 2 envelope."
			: `wt list --format=json returned an unsupported JSON envelope (schema ${JSON.stringify(schema)}).`,
		"bad_output",
	);
}

function isListEnvelopeV2(output: unknown): output is WtListEnvelopeV2 {
	return (
		output !== null &&
		typeof output === "object" &&
		"schema" in output &&
		output.schema === 2 &&
		"items" in output &&
		Array.isArray(output.items)
	);
}

/** Schema 1's names for a schema 2 item (worktrunk's `wt list --help` documents the mapping). */
function listItemFromV2(item: WtListItemV2): WtListEntry {
	const { head, worktree, display } = item;
	const shared = {
		// Schema 1 also carries null here for a detached HEAD; remote-only rows were `<remote>/<branch>`.
		branch: (item.remote ? `${item.remote}/${item.branch}` : item.branch) as string,
		// Schema 1 gave an unborn branch an empty commit with timestamp 0.
		commit: head
			? {
					sha: head.sha,
					short_sha: head.short_sha,
					message: head.subject,
					timestamp: Math.floor(Date.parse(head.committed_at) / 1000),
				}
			: { sha: "", short_sha: "", message: "", timestamp: 0 },
		main_state: display.state,
		...(item.default_branch && { main: { ahead: item.default_branch.ahead, behind: item.default_branch.behind } }),
		...(item.upstream && {
			remote: {
				name: item.upstream.remote,
				branch: item.upstream.branch,
				ahead: item.upstream.ahead,
				behind: item.upstream.behind,
			},
		}),
		symbols: display.symbols,
	};
	if (!worktree) return { kind: "branch", ...shared, is_main: false, is_current: false, is_previous: false };
	const changes = worktree.changes;
	return {
		kind: "worktree",
		...shared,
		path: worktree.path,
		...(changes && {
			working_tree: {
				staged: changes.staged,
				modified: changes.modified,
				untracked: changes.untracked,
				renamed: changes.renamed,
				deleted: changes.deleted,
				diff: changes.diff,
			},
		}),
		worktree: { detached: worktree.detached },
		is_main: worktree.main,
		is_current: worktree.current,
		is_previous: worktree.previous,
		...(display.statusline !== undefined && { statusline: display.statusline }),
	};
}

export interface SwitchWorktreeOptions extends RunWtOptions {
	create?: boolean;
	base?: string;
}

/** Switch to (or create) a worktree. Never changes the calling process's cwd — the
 *  returned `path` is the worktree location for the caller to act on (e.g. `/move`). */
export async function switchWorktree(branch: string, options: SwitchWorktreeOptions): Promise<WtSwitchResult> {
	assertBranchArg(branch, "branch");
	if (options.base !== undefined) assertBranchArg(options.base, "base");
	const args = ["switch", branch, "--no-cd"];
	if (options.create) args.push("--create");
	if (options.base) args.push("--base", options.base);
	return runWtJson<WtSwitchResult>(args, withTimeout(options, "switch"));
}

export interface MergeBranchOptions extends RunWtOptions {
	/** Worktree branch to merge (default: the worktree at `cwd`). "@" means the same as unset. */
	branch?: string;
	noSquash?: boolean;
	noRemove?: boolean;
}

/**
 * Resolve a branch to the path of its worktree. Unset or "@" means the current worktree (`options.cwd`). Throws
 * `invalid_argument` when the branch has no worktree.
 */
export async function resolveWorktreePath(branch: string | undefined, options: RunWtOptions): Promise<string> {
	if (branch === undefined || branch === "@") return options.cwd;
	assertBranchArg(branch, "branch");
	const entries = await listWorktrees(options);
	const match = entries.find(e => e.kind === "worktree" && e.branch === branch);
	if (match?.kind !== "worktree") {
		throw new WtError(
			`Branch ${JSON.stringify(branch)} has no worktree; create one with switch first.`,
			"invalid_argument",
		);
	}
	return match.path;
}

/** Merge a worktree's branch into TARGET (default: the default branch). Set `options.branch` to merge another worktree. */
export async function mergeBranch(target: string | undefined, options: MergeBranchOptions): Promise<WtMergeResult> {
	if (target !== undefined) assertBranchArg(target, "merge target");
	if (options.branch !== undefined) assertBranchArg(options.branch, "branch");
	const args = ["merge"];
	if (target) args.push(target);
	if (options.noSquash) args.push("--no-squash");
	if (options.noRemove) args.push("--no-remove");
	const cwd = await resolveWorktreePath(options.branch, options);
	return runWtJson<WtMergeResult>(args, withTimeout({ ...options, cwd }, "merge"));
}

export interface RemoveWorktreesOptions extends RunWtOptions {
	forceDeleteBranch?: boolean;
	force?: boolean;
	keepBranch?: boolean;
}

export async function removeWorktrees(branches: string[], options: RemoveWorktreesOptions): Promise<WtRemoveResult> {
	if (branches.length === 0) {
		throw new WtError(
			'remove needs at least one branch; a bare remove would delete the current worktree. Pass "@" to name the current worktree explicitly.',
			"invalid_argument",
		);
	}
	for (const branch of branches) assertBranchArg(branch, "branch");
	const args = ["remove", ...branches, "--foreground"];
	if (options.forceDeleteBranch) args.push("--force-delete");
	if (options.force) args.push("--force");
	if (options.keepBranch) args.push("--no-delete-branch");
	return runWtJson<WtRemoveResult>(args, withTimeout(options, "remove"));
}

/** Max diff text returned to callers. */
export const MAX_DIFF_CHARS = 40_000;

/** Cut `text` to at most `max` chars at a line boundary. */
export function truncateAtLine(text: string, max: number): { text: string; truncated: boolean } {
	if (text.length <= max) return { text, truncated: false };
	const cut = text.slice(0, max);
	const nl = cut.lastIndexOf("\n");
	return { text: nl > 0 ? cut.slice(0, nl + 1) : cut, truncated: true };
}

export interface DiffWorktreeOptions extends RunWtOptions {
	/** Worktree to diff (default: current). */
	branch?: string;
	/** Branch to diff against (default: the default branch). */
	target?: string;
	/** Diffstat instead of a full patch. */
	stat?: boolean;
}

export interface WtDiffResult {
	branch: string;
	target?: string;
	stat: boolean;
	text: string;
	truncated: boolean;
}

/**
 * `git-wt step diff [target] -- --no-color [--stat]`: all changes since branching from the target, run in the chosen
 * worktree. Verified on 0.44.0: it includes committed changes AND uncommitted tracked and untracked files; output is
 * not paged and not coloured when piped (`--no-color` is passed anyway). Git may print CRLF warnings on stderr (ignored).
 * Caller-supplied extra git args are never forwarded.
 */
export async function diffWorktree(options: DiffWorktreeOptions): Promise<WtDiffResult> {
	if (options.target !== undefined) assertBranchArg(options.target, "diff target");
	const cwd = await resolveWorktreePath(options.branch, options);
	const args = ["step", "diff"];
	if (options.target) args.push(options.target);
	args.push("--", "--no-color");
	if (options.stat) args.push("--stat");
	const { stdout } = await runWt(args, withTimeout({ ...options, cwd }, "diff"));
	const { text, truncated } = truncateAtLine(stripAnsi(stdout), MAX_DIFF_CHARS);
	return {
		branch: options.branch && options.branch !== "@" ? options.branch : "@",
		target: options.target,
		stat: options.stat === true,
		text,
		truncated,
	};
}

/** Durations accepted by `step prune --min-age` (a count plus a unit; worktrunk also takes longer unit names). */
const MIN_AGE_PATTERN = /^\d+(ns|us|µs|ms|s|sec|secs|m|min|mins|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/i;

export interface PruneWorktreesOptions extends RunWtOptions {
	/** Actually remove (default false: dry-run). */
	apply?: boolean;
	/** Skip worktrees younger than this, e.g. "1h", "0s". Worktrunk's default is 1h. */
	minAge?: string;
}

/**
 * `git-wt step prune --format=json`: remove worktrees merged into the default branch. Dry-run rows carry
 * `reason`/`target`; applied rows carry only branch/kind/path (0.44.0). Dirty worktrees are skipped (empty result).
 */
export async function pruneWorktrees(options: PruneWorktreesOptions): Promise<WtPruneResult> {
	if (options.minAge !== undefined && !MIN_AGE_PATTERN.test(options.minAge)) {
		throw new WtError(
			`Invalid minAge ${JSON.stringify(options.minAge)}: use a number plus a unit, e.g. "1h", "30min", "0s", "2d".`,
			"invalid_argument",
		);
	}
	const applied = options.apply === true;
	const base = ["step", "prune"];
	if (options.minAge) base.push("--min-age", options.minAge);
	if (applied) {
		// Prune would delete the worktree this session runs in (kind "current"); refuse before removing anything.
		const dry = await runWtJson<WtPruneEntry[]>([...base, "--dry-run"], withTimeout(options, "prune"));
		const cwd = options.cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
		const here = dry.find(
			e =>
				e.kind === "current" ||
				(e.path !== undefined && e.path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === cwd),
		);
		if (here) {
			throw new WtError(
				`prune would remove the worktree this session is in (branch ${JSON.stringify(here.branch)}). Nothing was removed. ` +
					"Move the session to another worktree (or handle that worktree explicitly) first.",
				"invalid_argument",
			);
		}
	}
	const args = [...base, applied ? "--foreground" : "--dry-run"];
	const entries = await runWtJson<WtPruneEntry[]>(args, withTimeout(options, "prune"));
	return { applied, entries };
}

/** Hook types each action may trigger (from `git-wt hook --help`; the merge order is documented there). */
export const ACTION_HOOKS = {
	"switch-create": ["pre-switch", "post-switch", "pre-start", "post-start"],
	switch: ["pre-switch", "post-switch"],
	merge: ["pre-commit", "post-commit", "pre-merge", "post-merge", "pre-remove", "post-remove"],
	remove: ["pre-remove", "post-remove"],
} as const;

/** `git-wt hook show`, parsed (text only; no JSON flag exists). Command bodies are not returned. */
export async function showHooks(options: RunWtOptions): Promise<WtHookInfo[]> {
	const { stdout } = await runWt(["hook", "show"], withTimeout(options, "hookShow"));
	return parseHookShow(stdout);
}
