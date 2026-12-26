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

/**
 * One row from `wt list --format=json`: either a live worktree or a bare branch (`--branches`). `parseListOutput`
 * normalizes every row to these types: a value worktrunk leaves null or out is an empty string, zero or `false`.
 */
export interface WtWorktreeEntry {
	kind: "worktree";
	/** Empty on a detached HEAD. */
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
	/** Empty on a detached HEAD. */
	branch: string;
	branch_deleted: boolean;
	/** From 0.72: `deleted`, `not_attempted`, or why the branch was kept (`retained_unmerged`, ...). */
	branch_outcome?: string;
	/** "worktree", or "branch_only" for a branch without a worktree. */
	kind: string;
	/** Absent when only a branch was removed. */
	path?: string;
}

export type WtRemoveResult = WtRemoveResultEntry[];

/** One row of `step prune --format=json`. `reason`/`target` appear on dry-run rows only. `kind` is "worktree" (a linked
 *  worktree), "current" (the worktree the command runs in; prune would delete it, and its dry-run row does carry
 *  `path`), or "branch_only" for a merged branch without a worktree. */
export interface WtPruneEntry {
	/** Empty on a detached HEAD. */
	branch: string;
	kind: string;
	/** Absent for a branch without a worktree. */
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
