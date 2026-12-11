/**
 * Typed shapes for `git-wt ... --format=json` output, captured from a live
 * worktrunk 0.44.0 install. The CLI does not publish a JSON schema, so these
 * are reverse-engineered and kept intentionally permissive (optional fields)
 * where a shape only appears in some states.
 */

export interface WtCommitInfo {
	sha: string;
	short_sha: string;
	message: string;
	timestamp: number;
}

export interface WtWorkingTree {
	staged: boolean;
	modified: boolean;
	untracked: boolean;
	renamed: boolean;
	deleted: boolean;
	diff: { added: number; deleted: number };
}

export interface WtAheadBehind {
	ahead: number;
	behind: number;
}

/** Upstream tracking info; absent when the branch has no upstream. */
export interface WtRemoteInfo {
	name: string;
	branch: string;
	ahead: number;
	behind: number;
}

/** One row from `wt list --format=json`: either a live worktree or a bare branch (`--branches`). */
export interface WtWorktreeEntry {
	kind: "worktree";
	branch: string;
	path: string;
	commit: WtCommitInfo;
	/** Absent when the worktree is prunable (e.g. its directory was deleted). */
	working_tree?: WtWorkingTree;
	main_state: string;
	main?: WtAheadBehind;
	worktree: { state?: string; detached: boolean };
	is_main: boolean;
	is_current: boolean;
	is_previous: boolean;
	remote?: WtRemoteInfo;
	/** ANSI-colored one-liner; prefer `symbols` for plain-text rendering. */
	statusline?: string;
	symbols: string;
}

export interface WtBranchEntry {
	kind: "branch";
	branch: string;
	commit: WtCommitInfo;
	main_state: string;
	main?: WtAheadBehind;
	is_main: boolean;
	is_current: boolean;
	is_previous: boolean;
	remote?: WtRemoteInfo;
	symbols: string;
}

export type WtListEntry = WtWorktreeEntry | WtBranchEntry;

/**
 * `wt list --format=json` with `[list] json-schema = 2` (worktrunk 0.71+; `wt config update` adopts it, and a future
 * release makes it the default): one envelope object instead of schema 1's bare array. Only the fields
 * `listWorktrees` maps onto `WtListEntry` are typed. Per worktrunk's docs a field is absent when not applicable and
 * `null` when requested but not determined (a timed-out task, a branch too stale for the expensive checks).
 */
export interface WtListEnvelopeV2 {
	schema: 2;
	items: WtListItemV2[];
}

export interface WtListItemV2 {
	/** Null for a detached HEAD. Remote-only rows carry the bare name, with the remote in `remote`. */
	branch: string | null;
	remote?: string;
	/** Null for an unborn branch. */
	head?: { sha: string; short_sha: string; subject: string; committed_at: string } | null;
	/** Absent on branch-only rows. */
	worktree?: {
		path: string;
		main: boolean;
		current: boolean;
		previous: boolean;
		detached: boolean;
		changes?: (WtWorkingTree & { conflicted: boolean }) | null;
	};
	/** Absent on the default branch itself. */
	default_branch?: WtAheadBehind | null;
	upstream?: { remote: string; branch: string; ahead: number; behind: number } | null;
	display: { state: string; symbols: string; statusline?: string };
}

/** Result of `wt switch --create --format=json` when a new worktree is created. */
export interface WtSwitchCreatedResult {
	action: "created";
	branch: string;
	path: string;
	created_branch: boolean;
	base_branch: string;
}

/** Result of `wt switch` onto an existing worktree. */
export interface WtSwitchExistingResult {
	action: "existing";
	branch: string;
	path: string;
}

/** Result of `wt switch` when the target is already the current worktree. */
export interface WtSwitchAlreadyAtResult {
	action: "already_at";
	branch: string;
	path: string;
}

export type WtSwitchResult = WtSwitchCreatedResult | WtSwitchExistingResult | WtSwitchAlreadyAtResult;

export interface WtMergeResult {
	branch: string;
	committed: boolean;
	rebased: boolean;
	removed: boolean;
	squashed: boolean;
	target: string;
}

export interface WtRemoveResultEntry {
	branch: string;
	branch_deleted: boolean;
	kind: string;
	path: string;
}

export type WtRemoveResult = WtRemoveResultEntry[];

/** One row of `step prune --format=json`. `reason`/`target` appear on dry-run rows only; applied rows carry just
 *  branch/kind/path (captured on 0.44.0). `kind` is "worktree" (a linked worktree), "current" (the worktree the command
 *  runs in; prune would delete it, and its dry-run row does carry `path`), or a bare-branch kind such as "branch" for
 *  merged branches without a worktree (not reproduced here). */
export interface WtPruneEntry {
	branch: string;
	kind: string;
	path?: string;
	reason?: string;
	target?: string;
}

export interface WtPruneResult {
	applied: boolean;
	entries: WtPruneEntry[];
}

/** Parsed `hook show` row. Command bodies are deliberately not carried (arbitrary repo text). */
export interface WtHookInfo {
	source: "user" | "project";
	hook: string;
	name?: string;
	requiresApproval: boolean;
}
