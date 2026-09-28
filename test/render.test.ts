import { describe, expect, test } from "bun:test";
import { renderMinimalLine, renderWorktreeLines } from "../src/render";
import type { WtBranchEntry, WtWorktreeEntry } from "../src/wt/types";

const current: WtWorktreeEntry = {
	kind: "worktree",
	branch: "master",
	path: "C:/repo",
	commit: { sha: "1318ea5", short_sha: "1318ea5", message: "Render UI", timestamp: 0 },
	working_tree: {
		staged: false,
		modified: false,
		untracked: false,
		renamed: false,
		deleted: false,
		diff: { added: 0, deleted: 0 },
	},
	main_state: "is_main",
	worktree: { detached: false },
	is_main: true,
	is_current: true,
	is_previous: false,
	symbols: "^",
};

const other: WtWorktreeEntry = {
	...current,
	branch: "feat",
	path: "C:/repo.feat",
	main_state: "ahead",
	main: { ahead: 2, behind: 0 },
	is_main: false,
	is_current: false,
	symbols: "↑",
};

const branchOnly: WtBranchEntry = {
	kind: "branch",
	branch: "lonely",
	commit: { sha: "38e2703", short_sha: "38e2703", message: "a", timestamp: 0 },
	main_state: "empty",
	main: { ahead: 0, behind: 0 },
	is_main: false,
	is_current: false,
	is_previous: false,
	symbols: "_/",
};

describe("renderWorktreeLines onlyCurrent", () => {
	test("full detail renders one row per entry", () => {
		const lines = renderWorktreeLines([current, other, branchOnly], 80);
		expect(lines).toHaveLength(4); // header + 3 rows
	});

	test("onlyCurrent renders the header plus just the current entry's row", () => {
		const lines = renderWorktreeLines([current, other, branchOnly], 80, undefined, { onlyCurrent: true });
		expect(lines).toHaveLength(2); // header + 1 row
		expect(lines[1]).toContain("master");
		expect(lines[1]).not.toContain("feat");
	});

	test("onlyCurrent still summarizes the full list in the header", () => {
		const lines = renderWorktreeLines([current, other, branchOnly], 80, undefined, { onlyCurrent: true });
		expect(lines[0]).toContain("2 worktrees");
		expect(lines[0]).toContain("1 branch");
	});
});

describe("renderMinimalLine", () => {
	test("shows the current entry's branch and symbols", () => {
		expect(renderMinimalLine([current, other])).toEqual(["worktrunk master ^"]);
	});

	test("reports no worktree info when nothing is current", () => {
		expect(renderMinimalLine([branchOnly])).toEqual(["worktrunk: no worktree info"]);
	});

	test("includes ahead/behind when present", () => {
		expect(renderMinimalLine([{ ...other, is_current: true }])).toEqual(["worktrunk feat ↑ ↑2"]);
	});
});

describe("renderWorktreeLines with a prunable worktree", () => {
	// Captured from `git-wt list --format=json` when a worktree's directory was deleted:
	// kind is "worktree" but there is no `working_tree` key.
	const prunable = {
		kind: "worktree",
		branch: "gone",
		path: "C:/repo-gone",
		commit: { sha: "1318ea5", short_sha: "1318ea5", message: "", timestamp: 0 },
		main_state: "unknown",
		worktree: { state: "prunable", reason: "gitdir file points to non-existent location", detached: false },
		is_main: false,
		is_current: false,
		is_previous: false,
		symbols: "⊟",
	} as unknown as WtWorktreeEntry;

	test("renders a row instead of throwing, and does not count it as dirty", () => {
		const lines = renderWorktreeLines([current, prunable], 80);
		expect(lines).toHaveLength(3); // header + 2 rows
		expect(lines[0]).not.toContain("dirty");
		expect(lines[2]).toContain("gone");
	});
});
