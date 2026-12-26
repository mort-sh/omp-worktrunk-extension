/**
 * Typed action wrappers over `runWt`/`runWtJson`. Each function maps one-to-one
 * onto a `wt` subcommand; callers (the tool, the slash command, the status
 * widget) share this layer instead of building CLI args themselves.
 */

import { parseHookShow } from "./hooks";
import { isSameOrInside } from "./paths";
import {
	parseJsonOutput,
	type RunWtOptions,
	runWt,
	runWtJson,
	stripAnsi,
	timeoutFor,
	type WtAction,
	WtError,
} from "./runner";
import { branchLabel } from "./status";
import type {
	WtAheadBehind,
	WtHookInfo,
	WtListEntry,
	WtMergeResult,
	WtPruneEntry,
	WtPruneResult,
	WtRemoveResult,
	WtSwitchResult,
	WtWorkingTree,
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
	const result = await runWt([...args, "--format=json"], withTimeout(options, "list"));
	// With nothing to list (a bare repository without worktrees) older versions print nothing at all, not `[]`, and
	// exit 0.
	if (result.stdout.trim() === "") return [];
	return parseListOutput(parseJsonOutput(args, result));
}

/**
 * `wt list --format=json` output as well-formed `WtListEntry[]`, whichever schema the user's `[list] json-schema`
 * selects: schema 1 is a bare array of rows, schema 2 an envelope `{schema: 2, items}` whose items are mapped onto
 * schema 1's row shape. Values worktrunk leaves null or out (a detached HEAD's branch, an unborn branch's commit, a
 * prunable worktree's commit, the fields of a task that failed) become empty strings, zeros and `false`, so every
 * caller can rely on the types. Any other output, or a row that is not an object, is a `bad_output` WtError.
 */
export function parseListOutput(output: unknown): WtListEntry[] {
	const envelope = Array.isArray(output) ? undefined : fieldsOf(output);
	const rows = Array.isArray(output) ? output : envelope?.schema === 2 ? envelope.items : undefined;
	if (!Array.isArray(rows)) {
		let problem = "neither a schema 1 array nor a schema 2 envelope";
		if (envelope?.schema === 2) problem = "a schema 2 envelope without an items array";
		else if (envelope?.schema !== undefined)
			problem = `an unsupported JSON envelope (schema ${JSON.stringify(envelope.schema)})`;
		throw new WtError(`wt list --format=json returned ${problem}.`, "bad_output");
	}
	const fromRow = Array.isArray(output) ? listEntryFromV1 : listEntryFromV2;
	return rows.map((row, index) => {
		const fields = fieldsOf(row);
		if (!fields) {
			throw new WtError(`wt list --format=json row ${index} is not an object: ${JSON.stringify(row)}`, "bad_output");
		}
		return fromRow(fields);
	});
}

type Fields = Record<string, unknown>;

function fieldsOf(value: unknown): Fields | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : undefined;
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function flag(value: unknown): boolean {
	return value === true;
}

/** Ahead/behind counts, absent unless worktrunk determined at least one (schema 1 then leaves `main` out). */
function aheadBehind(value: unknown): WtAheadBehind | undefined {
	const fields = fieldsOf(value);
	if (!fields || (typeof fields.ahead !== "number" && typeof fields.behind !== "number")) return undefined;
	return { ahead: count(fields.ahead), behind: count(fields.behind) };
}

/** Absent for a prunable worktree, an unborn branch (schema 2) or a worktree whose status check failed. */
function workingTree(value: unknown): WtWorkingTree | undefined {
	const fields = fieldsOf(value);
	if (!fields) return undefined;
	const diff = fieldsOf(fields.diff);
	return {
		staged: flag(fields.staged),
		modified: flag(fields.modified),
		untracked: flag(fields.untracked),
		renamed: flag(fields.renamed),
		deleted: flag(fields.deleted),
		diff: { added: count(diff?.added), deleted: count(diff?.deleted) },
	};
}

function listEntryFromV1(row: Fields): WtListEntry {
	const commit = fieldsOf(row.commit);
	const main = aheadBehind(row.main);
	const remote = fieldsOf(row.remote);
	const shared = {
		// null on a detached HEAD.
		branch: text(row.branch),
		commit: {
			sha: text(commit?.sha),
			short_sha: text(commit?.short_sha),
			message: text(commit?.message),
			timestamp: count(commit?.timestamp),
		},
		main_state: text(row.main_state),
		...(main && { main }),
		...(remote && {
			remote: {
				name: text(remote.name),
				branch: text(remote.branch),
				ahead: count(remote.ahead),
				behind: count(remote.behind),
			},
		}),
		is_main: flag(row.is_main),
		is_current: flag(row.is_current),
		is_previous: flag(row.is_previous),
		symbols: text(row.symbols),
	};
	if (row.kind !== "worktree") return { kind: "branch", ...shared };
	const worktree = fieldsOf(row.worktree);
	const tree = workingTree(row.working_tree);
	return {
		kind: "worktree",
		...shared,
		path: text(row.path),
		...(tree && { working_tree: tree }),
		worktree: {
			...(typeof worktree?.state === "string" && { state: worktree.state }),
			detached: flag(worktree?.detached),
		},
		...(typeof row.statusline === "string" && { statusline: row.statusline }),
	};
}

/**
 * Schema 1's names for a schema 2 item (worktrunk's `wt list --help` documents the mapping): `head` is the commit
 * (null for an unborn branch), `worktree` is absent on branch-only rows, `default_branch` holds main's ahead/behind,
 * `upstream` the remote's, `display` the state and symbols. Per worktrunk's docs a field is absent when not applicable
 * and null when it was not determined (a timed-out task, a branch too stale for the expensive checks).
 */
function listEntryFromV2(item: Fields): WtListEntry {
	const head = fieldsOf(item.head);
	const display = fieldsOf(item.display);
	const main = aheadBehind(item.default_branch);
	const upstream = fieldsOf(item.upstream);
	const branch = text(item.branch);
	const remote = text(item.remote);
	const committedAt = Date.parse(text(head?.committed_at));
	const shared = {
		// Schema 1 named remote-only rows `<remote>/<branch>`.
		branch: remote ? `${remote}/${branch}` : branch,
		// Schema 1 gave an unborn branch an empty commit with timestamp 0.
		commit: {
			sha: text(head?.sha),
			short_sha: text(head?.short_sha),
			message: text(head?.subject),
			timestamp: Number.isFinite(committedAt) ? Math.floor(committedAt / 1000) : 0,
		},
		main_state: text(display?.state),
		...(main && { main }),
		...(upstream && {
			remote: {
				name: text(upstream.remote),
				branch: text(upstream.branch),
				ahead: count(upstream.ahead),
				behind: count(upstream.behind),
			},
		}),
		symbols: text(display?.symbols),
	};
	const worktree = fieldsOf(item.worktree);
	if (!worktree) return { kind: "branch", ...shared, is_main: false, is_current: false, is_previous: false };
	const tree = workingTree(worktree.changes);
	return {
		kind: "worktree",
		...shared,
		path: text(worktree.path),
		...(tree && { working_tree: tree }),
		worktree: { detached: flag(worktree.detached) },
		is_main: flag(worktree.main),
		is_current: flag(worktree.current),
		is_previous: flag(worktree.previous),
		...(typeof display?.statusline === "string" && { statusline: display.statusline }),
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

/** A `remove` or `step prune` row without worktrunk's nulls: a detached HEAD's branch, a path where no worktree was. */
function removalRow<T extends { branch: string; path?: string }>(row: T): T {
	return { ...row, branch: text(row.branch), path: text(row.path) || undefined };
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
	const rows = await runWtJson<WtRemoveResult>(args, withTimeout(options, "remove"));
	return rows.map(row => ({
		...removalRow(row),
		// 0.72 replaced `branch_deleted` with `branch_outcome`.
		branch_deleted: row.branch_outcome === undefined ? flag(row.branch_deleted) : row.branch_outcome === "deleted",
	}));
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
	/** Live session directory, when the command runs from a separate target. */
	sessionCwd?: string;
	/** Actually remove (default false: dry-run). */
	apply?: boolean;
	/** Skip worktrees younger than this, e.g. "1h", "0s". Worktrunk's default is 1h. */
	minAge?: string;
}

/**
 * `git-wt step prune --format=json`: remove worktrees merged into the default branch, and merged branches without a
 * worktree. Only dry-run rows carry `reason`/`target`. Dirty worktrees are skipped (empty result).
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
	const runOptions = withTimeout(options, "prune");
	const preview = (await runWtJson<WtPruneEntry[]>([...base, "--dry-run"], runOptions)).map(removalRow);
	const sessionCwd = options.sessionCwd ?? options.cwd;
	for (const entry of preview) {
		// Worktrunk's "current" describes the command cwd, not necessarily where the session runs.
		const inSession =
			(options.sessionCwd === undefined && entry.kind === "current") ||
			(entry.path !== undefined && isSameOrInside(sessionCwd, entry.path));
		if (inSession && applied) {
			throw new WtError(
				`prune would remove the worktree this session is in (branch ${JSON.stringify(branchLabel(entry))}). Nothing was removed. ` +
					"Move the session to another worktree (or handle that worktree explicitly) first.",
				"invalid_argument",
			);
		}
		if (inSession) entry.kind = "current";
		else if (entry.kind === "current") entry.kind = "worktree";
	}
	const entries = applied
		? (await runWtJson<WtPruneEntry[]>([...base, "--foreground"], runOptions)).map(removalRow)
		: preview;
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
