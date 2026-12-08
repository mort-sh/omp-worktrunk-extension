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
	branch: string;
	branch_deleted: boolean;
	kind: string;
	path: string;
}

export type WtRemoveResult = WtRemoveResultEntry[];
