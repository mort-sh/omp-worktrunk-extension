/**
 * Typed action wrappers over `runWt`/`runWtJson`. Each function maps one-to-one
 * onto a `wt` subcommand; callers (the tool, the slash command, the status
 * widget) share this layer instead of building CLI args themselves.
 */
import { type RunWtOptions, runWt, runWtJson } from "./runner";
import type { WtListEntry, WtMergeResult, WtRemoveResult, WtSwitchResult } from "./types";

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
	const args = ["remove", ...branches, "--foreground"];
	if (options.forceDeleteBranch) args.push("--force-delete");
	if (options.force) args.push("--force");
	if (options.keepBranch) args.push("--no-delete-branch");
	return runWtJson<WtRemoveResult>(args, options);
}

/** True when a `wt`/`git-wt` binary is reachable on PATH. Used to guard status-widget polling. */
export async function isWtAvailable(cwd: string): Promise<boolean> {
	try {
		await runWt(["--version"], { cwd, timeoutMs: 5_000 });
		return true;
	} catch {
		return false;
	}
}
