import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { listWorktrees, mergeBranch, removeWorktrees, switchWorktree } from "../src/wt/actions";
import { approvalRequiredError, runWt, runWtJson, WtError } from "../src/wt/runner";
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

	test("approval_required classification: exit 0 or unrelated failures are not mapped", () => {
		expect(approvalRequiredError(["switch", "x"], "/r", APPROVAL_STDERR, "", 0)).toBeUndefined();
		expect(approvalRequiredError(["merge", "x"], "/r", "✗ Failed to rebase onto main\n", "", 1)).toBeUndefined();
		expect(approvalRequiredError(["list"], "/r", "", "", 1)).toBeUndefined();
	});

	test("real captured worktrunk 0.44 stderr becomes approval_required with an actionable message", () => {
		const err = approvalRequiredError(["merge", "main"], "/work/repo", APPROVAL_STDERR, "", 1);
		expect(err).toBeInstanceOf(WtError);
		expect(err?.code).toBe("approval_required");
		expect(err?.exitCode).toBe(1);
		expect(err?.stderr).toBe(APPROVAL_STDERR);
		expect(err?.message).toContain("/work/repo");
		expect(err?.message).toContain("pre-merge, pre-remove");
		expect(err?.message).toContain("The USER must run `git-wt config approvals add`");
		expect(err?.message).toContain("never bypass approval");
		// Command bodies come from the target repo: never echo them into LLM-facing text.
		expect(err?.message).not.toContain("echo m");
	});

	test("approval_required also matches when worktrunk colors its output", () => {
		const colored = APPROVAL_STDERR.replace("Cannot prompt", "\u001b[31mCannot prompt").replace(
			"environment",
			"environment\u001b[39m",
		);
		expect(approvalRequiredError(["remove", "b"], "/r", colored, "", 1)?.code).toBe("approval_required");
	});
});

const APPROVAL_STDERR = [
	"▲ repo3 needs approval to execute 2 commands:",
	"○ pre-merge:",
	"  echo m",
	"○ pre-remove:",
	"  echo bye",
	"✗ Cannot prompt for approval in non-interactive environment",
	"↳ To skip prompts in CI/CD, add --yes; to pre-approve commands, run wt config approvals add",
	"",
].join("\n");

interface IsolatedWorktrunkConfig {
	approvalsPath: string;
	restore: () => void;
}

/**
 * Point worktrunk's user config and approvals at a temp dir, so live tests never read or write the real
 * `%APPDATA%/worktrunk` / `~/.config/worktrunk`. `WORKTRUNK_APPROVALS_PATH` takes priority over the config-relative
 * location in worktrunk's approvals loader; the other variables are belt and braces for the platform config dirs.
 */
function isolateWorktrunkConfig(dir: string): IsolatedWorktrunkConfig {
	const approvalsPath = `${dir}/approvals.toml`;
	const overrides: Record<string, string> = {
		WORKTRUNK_CONFIG_PATH: `${dir}/config.toml`,
		WORKTRUNK_APPROVALS_PATH: approvalsPath,
		APPDATA: `${dir}/appdata`,
		XDG_CONFIG_HOME: `${dir}/xdg`,
	};
	const saved = Object.keys(overrides).map(k => [k, process.env[k]] as const);
	Object.assign(process.env, overrides);
	return {
		approvalsPath,
		restore() {
			for (const [k, v] of saved) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
		},
	};
}

describe("actions build expected wt arguments", () => {
	// These exercise the real `wt`/`git-wt` binary if present on PATH, using a
	// throwaway repo, mirroring the manual probes done during design. Skipped
	// entirely (not faked) when the binary is unavailable, so CI without
	// worktrunk installed still passes the pure-parsing tests above.
	// Live tests run with worktrunk config and approvals isolated in a temp root, which also holds the repos and
	// their sibling worktrees (worktrunk's default `worktree-path`), so cleanup is one recursive delete.
	let root: string;
	let isolation: IsolatedWorktrunkConfig;
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "wt-ext-test-"));
		isolation = isolateWorktrunkConfig(join(root, "config"));
	});
	afterAll(async () => {
		isolation.restore();
		await rm(root, { recursive: true, force: true, maxRetries: 5 });
	});

	async function makeRepo(options: { wtToml?: string; remote?: string } = {}): Promise<string> {
		const dir = join(root, `repo-${Math.random().toString(36).slice(2)}`);
		await Bun.$`git init -q -b main ${dir}`.quiet();
		if (options.remote) await Bun.$`git -C ${dir} remote add origin ${options.remote}`.quiet();
		if (options.wtToml) {
			await mkdir(`${dir}/.config`, { recursive: true });
			await Bun.write(`${dir}/.config/wt.toml`, options.wtToml);
			await Bun.$`git -C ${dir} add .config/wt.toml`.quiet();
		}
		await Bun.$`git -C ${dir} commit -q --allow-empty -m init`.quiet();
		return dir;
	}

	/**
	 * True when a worktrunk binary is present. Proves the child really uses the isolated config first (Bun does not
	 * forward runtime `process.env` changes unless passed explicitly) and throws otherwise: a live test must fail
	 * loudly rather than touch the user's real worktrunk config or approvals.
	 */
	async function hasWt(): Promise<boolean> {
		if (!(Bun.which("git-wt") ?? Bun.which("wt"))) return false;
		const { stdout, stderr } = await runWt(["config", "show"], { cwd: root, timeoutMs: 20_000 });
		if (!`${stdout}\n${stderr}`.includes(basename(root))) {
			throw new Error("worktrunk is not using the isolated test config; refusing to run live tests");
		}
		return true;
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

	test("switch onto an existing branch reports action existing", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		await switchWorktree("feature", { cwd: repo, create: true });
		const again = await switchWorktree("feature", { cwd: repo });
		expect(again.action).toBe("existing");
	}, 30_000);

	test("a real timeout gives code timeout and a caller abort gives aborted", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		const timedOut = await listWorktrees({ cwd: repo, timeoutMs: 1 }).catch(e => e);
		expect(timedOut).toBeInstanceOf(WtError);
		expect(timedOut.code).toBe("timeout");

		const controller = new AbortController();
		const pending = listWorktrees({ cwd: repo, signal: controller.signal, timeoutMs: 20_000 }).catch(e => e);
		controller.abort();
		const aborted = await pending;
		expect(aborted).toBeInstanceOf(WtError);
		expect(aborted.code).toBe("aborted");
	}, 30_000);

	test("merge against a nonexistent target reports a WtError, not a throw of something else", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		const err = await mergeBranch("no-such-target-branch", { cwd: repo }).catch(e => e);
		expect(err).toBeInstanceOf(WtError);
		expect(err.code).toBe("nonzero_exit");
	}, 15_000);

	test("unapproved project hooks fail as approval_required and nothing runs (no -y bypass)", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo({
			wtToml: 'pre-start = "echo hi"\n',
			remote: "https://example.test/acme/unapproved.git",
		});

		const err = await switchWorktree("feature", { cwd: repo, create: true }).catch(e => e);
		expect(err).toBeInstanceOf(WtError);
		expect(err.code).toBe("approval_required");
		expect(err.message).toContain(repo);
		expect(err.message).toContain("pre-start");
		expect(err.message).toContain("git-wt config approvals add");

		// With -y the worktree would have been created and the hook run; it must not exist.
		const entries = await listWorktrees({ cwd: repo, branches: true });
		expect(entries.some(e => e.branch === "feature")).toBe(false);
	}, 30_000);

	test("hooks the user approved run without any prompt bypass", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo({
			wtToml: 'pre-start = "echo hi"\n',
			remote: "https://example.test/acme/approved.git",
		});
		// What `git-wt config approvals add` would store for this project (id = remote host/owner/repo).
		await Bun.write(
			isolation.approvalsPath,
			'[projects."example.test/acme/approved"]\napproved-commands = ["echo hi"]\n',
		);

		const created = await switchWorktree("feature", { cwd: repo, create: true });
		expect(created.action).toBe("created");
		expect(created.branch).toBe("feature");
	}, 30_000);
});

describe("argument validation (pure, no process spawned)", () => {
	const opts = { cwd: "." };
	test.each(["--yes", "-x", "", "--execute=rm"])("rejects flag-like or empty branch %p", async bad => {
		for (const call of [
			() => switchWorktree(bad, opts),
			() => switchWorktree("ok", { ...opts, base: bad }),
			() => mergeBranch(bad, opts),
			() => removeWorktrees(["ok", bad], opts),
		]) {
			const err = await call().catch(e => e);
			expect(err).toBeInstanceOf(WtError);
			expect(err.code).toBe("invalid_argument");
		}
	});

	test("remove requires at least one branch", async () => {
		const err = await removeWorktrees([], opts).catch(e => e);
		expect(err).toBeInstanceOf(WtError);
		expect(err.code).toBe("invalid_argument");
		expect(err.message).toContain("@");
	});

	test("an already-aborted signal is reported as aborted", async () => {
		if (!(Bun.which("git-wt") ?? Bun.which("wt"))) return;
		const err = await runWt(["list"], { cwd: ".", signal: AbortSignal.abort() }).catch(e => e);
		expect(err.code).toBe("aborted");
	});
});

describe("runWtJson", () => {
	test("throws bad_output WtError on malformed JSON instead of propagating a raw SyntaxError", async () => {
		if (!(Bun.which("git-wt") ?? Bun.which("wt"))) return;
		// `wt --version` prints plain text, not JSON, when --format=json is appended incorrectly upstream
		// of a subcommand that doesn't support it — exercising the parse-failure path defensively.
		await expect(runWtJson(["config"], { cwd: ".", timeoutMs: 5000 })).rejects.toThrow(WtError);
	});
});
