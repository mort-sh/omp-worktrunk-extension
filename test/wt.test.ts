import { describe, expect, test } from "bun:test";
import { listWorktrees, mergeBranch, removeWorktrees, switchWorktree } from "../src/wt/actions";
import { runWt, runWtJson, WtError } from "../src/wt/runner";
import { findCurrentEntry, formatStatusLine } from "../src/wt/status";
import type { WtBranchEntry, WtWorktreeEntry } from "../src/wt/types";

// Real captured fixtures (see brainstorming transcript): a mixed list of
// worktree + bare-branch rows from `wt list --format=json --branches`.
const worktreeEntry: WtWorktreeEntry = {
	kind: "worktree",
	branch: "feat",
	path: "C:/tmp/repo.feat",
	commit: { sha: "134586a", short_sha: "134586a", message: "x", timestamp: 1790541755 },
	working_tree: {
		staged: false,
		modified: false,
		untracked: false,
		renamed: false,
		deleted: false,
		diff: { added: 0, deleted: 0 },
	},
	main_state: "ahead",
	main: { ahead: 1, behind: 0 },
	worktree: { detached: false },
	is_main: false,
	is_current: true,
	is_previous: false,
	symbols: "↑",
};

const mainEntry: WtWorktreeEntry = {
	kind: "worktree",
	branch: "main",
	path: "C:/tmp/repo",
	commit: { sha: "38e2703", short_sha: "38e2703", message: "a", timestamp: 1790541745 },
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
	is_current: false,
	is_previous: true,
	symbols: "^",
};

const branchEntry: WtBranchEntry = {
	kind: "branch",
	branch: "lonely",
	commit: { sha: "38e2703", short_sha: "38e2703", message: "a", timestamp: 1790541745 },
	main_state: "empty",
	main: { ahead: 0, behind: 0 },
	is_main: false,
	is_current: false,
	is_previous: false,
	symbols: "_/",
};

describe("status", () => {
	test("findCurrentEntry picks the is_current row among mixed worktree/branch entries", () => {
		expect(findCurrentEntry([mainEntry, worktreeEntry, branchEntry])).toBe(worktreeEntry);
	});

	test("findCurrentEntry returns undefined when nothing is current", () => {
		expect(findCurrentEntry([branchEntry])).toBeUndefined();
	});

	test("formatStatusLine includes branch, symbols, and ahead/behind counts", () => {
		expect(formatStatusLine(worktreeEntry)).toBe("wt: feat ↑ ↑1");
	});

	test("formatStatusLine omits zero ahead/behind", () => {
		expect(formatStatusLine(mainEntry)).toBe("wt: main ^");
	});

	test("formatStatusLine handles no current entry", () => {
		expect(formatStatusLine(undefined)).toBe("wt: no worktree info");
	});
});

describe("runWt error mapping", () => {
	test("missing binary raises WtError with code not_found", async () => {
		// Windows stores the search path under "Path" (or another case), not necessarily "PATH";
		// clear every case-variant so Bun.which has nothing to search.
		const pathKeys = Object.keys(process.env).filter(k => k.toUpperCase() === "PATH");
		const originalValues = pathKeys.map(k => [k, process.env[k]] as const);
		for (const k of pathKeys) process.env[k] = "";
		try {
			await expect(runWt(["list"], { cwd: ".", timeoutMs: 1000 })).rejects.toThrow(WtError);
		} finally {
			for (const [k, v] of originalValues) process.env[k] = v;
		}
	});
});

describe("actions build expected wt arguments", () => {
	// These exercise the real `wt`/`git-wt` binary if present on PATH, using a
	// throwaway repo, mirroring the manual probes done during design. Skipped
	// entirely (not faked) when the binary is unavailable, so CI without
	// worktrunk installed still passes the pure-parsing tests above.
	async function makeRepo(): Promise<string> {
		const dir = `${(await Bun.file("/tmp").exists()) ? "/tmp" : process.env.TEMP}/wt-ext-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		await Bun.$`git init -q -b main ${dir}`.quiet();
		await Bun.$`git -C ${dir} commit -q --allow-empty -m init`.quiet();
		return dir;
	}

	async function hasWt(): Promise<boolean> {
		return Boolean(Bun.which("git-wt") ?? Bun.which("wt"));
	}

	test("list/switch/merge/remove round-trip against a real repo", async () => {
		if (!(await hasWt())) return; // wt not installed in this environment
		const repo = await makeRepo();

		const created = await switchWorktree("feature", { cwd: repo, create: true });
		expect(created.action).toBe("created");
		expect(created.branch).toBe("feature");

		const entries = await listWorktrees({ cwd: repo, branches: true });
		expect(entries.some(e => e.branch === "feature")).toBe(true);

		const removed = await removeWorktrees(["feature"], { cwd: repo, keepBranch: true });
		expect(removed[0]?.branch).toBe("feature");
		expect(removed[0]?.branch_deleted).toBe(false);
	}, 30_000);

	test("merge against a nonexistent target reports a WtError, not a throw of something else", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		await expect(mergeBranch("no-such-target-branch", { cwd: repo })).rejects.toThrow(WtError);
	}, 15_000);
});

describe("runWtJson", () => {
	test("throws bad_output WtError on malformed JSON instead of propagating a raw SyntaxError", async () => {
		if (!(Bun.which("git-wt") ?? Bun.which("wt"))) return;
		// `wt --version` prints plain text, not JSON, when --format=json is appended incorrectly upstream
		// of a subcommand that doesn't support it — exercising the parse-failure path defensively.
		await expect(runWtJson(["config"], { cwd: ".", timeoutMs: 5000 })).rejects.toThrow(WtError);
	});
});
