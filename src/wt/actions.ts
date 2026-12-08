/**
 * Typed action wrappers over `runWt`/`runWtJson`. Each function maps one-to-one
 * onto a `wt` subcommand; callers (the tool, the slash command, the status
 * widget) share this layer instead of building CLI args themselves.
 */
import { type RunWtOptions, runWtJson, WtError } from "./runner";
import type { WtListEntry, WtMergeResult, WtRemoveResult, WtSwitchResult } from "./types";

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
	return runWtJson<WtListEntry[]>(args, options);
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
	return runWtJson<WtSwitchResult>(args, options);
}

export interface MergeBranchOptions extends RunWtOptions {
	noSquash?: boolean;
	noRemove?: boolean;
}

export async function mergeBranch(target: string | undefined, options: MergeBranchOptions): Promise<WtMergeResult> {
	if (target !== undefined) assertBranchArg(target, "merge target");
	const args = ["merge"];
	if (target) args.push(target);
	if (options.noSquash) args.push("--no-squash");
	if (options.noRemove) args.push("--no-remove");
	return runWtJson<WtMergeResult>(args, options);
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
	return runWtJson<WtRemoveResult>(args, options);
}
