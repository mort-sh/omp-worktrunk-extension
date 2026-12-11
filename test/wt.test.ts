import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	ACTION_HOOKS,
	diffWorktree,
	listWorktrees,
	MAX_DIFF_CHARS,
	mergeBranch,
	parseListOutput,
	pruneWorktrees,
	removeWorktrees,
	showHooks,
	switchWorktree,
	truncateAtLine,
} from "../src/wt/actions";
import { CAN_APPROVE, type PendingApproval, parseApprovalPrompt, withHookApproval } from "../src/wt/approvals";
import { needsApproval, parseHookShow } from "../src/wt/hooks";
import {
	ACTION_TIMEOUTS_MS,
	approvalRequiredError,
	cleanOutput,
	isHookFailure,
	MAX_ERROR_OUTPUT_CHARS,
	redactHookOutput,
	runWt,
	runWtJson,
	stripAnsi,
	timeoutFor,
	WtError,
} from "../src/wt/runner";
import { findCurrentEntry, formatStatusLine, summarizeEntries } from "../src/wt/status";
import type { WtBranchEntry, WtListEntry, WtWorktreeEntry } from "../src/wt/types";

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

// Captured from worktrunk 0.44.0 (a failing pre-merge hook), with the hook printing its own output.
const HOOK_FAIL_STDERR = [
	"\u001b[36m◎\u001b[0m Running pre-merge project:check",
	"  echo SECRET_BODY_TOKEN_xyz; exit 1",
	"  second body line",
	"2 tests failed: foo.test.ts",
	"✗ pre-merge command failed: check: exit status: 1",
	"↳ To skip pre-merge hooks, re-run with --no-hooks",
	"",
].join("\n");

describe("hook output redaction", () => {
	test("drops command bodies and bypass hints, keeps header and hook output", () => {
		const out = redactHookOutput(HOOK_FAIL_STDERR);
		expect(out).toContain("Running pre-merge project:check");
		expect(out).toContain("2 tests failed: foo.test.ts");
		expect(out).toContain("pre-merge command failed");
		expect(out).not.toContain("SECRET_BODY_TOKEN_xyz");
		expect(out).not.toContain("second body line");
		expect(out).not.toContain("--no-hooks");
		expect(redactHookOutput("hint: add --yes\nuse -y to approve\nkept")).toBe("kept");
		expect(redactHookOutput("a-yb and x--yesterday")).toBe("a-yb and x--yesterday");
	});

	test("detects hook failures only", () => {
		expect(isHookFailure(HOOK_FAIL_STDERR)).toBe(true);
		expect(isHookFailure("✗ fatal: not a git repository")).toBe(false);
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

	test("merge another worktree's branch via options.branch", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		const created = await switchWorktree("feat", { cwd: repo, create: true });
		await Bun.write(`${created.path}/a.txt`, "hi\n");
		await Bun.$`git -C ${created.path} add a.txt`.quiet();
		await Bun.$`git -C ${created.path} commit -q -m add-a`.quiet();

		const missing = await mergeBranch(undefined, { cwd: repo, branch: "nope" }).catch(e => e);
		expect(missing.code).toBe("invalid_argument");

		const result = await mergeBranch(undefined, { cwd: repo, branch: "feat" });
		expect(result.branch).toBe("feat");
		const files = (await Bun.$`git -C ${repo} ls-tree --name-only main`.text()).split(/\r?\n/);
		expect(files).toContain("a.txt");
	}, 60_000);

	test("diffWorktree shows committed and uncommitted changes, stat and patch", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		const created = await switchWorktree("feat", { cwd: repo, create: true });
		await Bun.write(`${created.path}/a.txt`, "hi\n");
		await Bun.$`git -C ${created.path} add a.txt`.quiet();
		await Bun.$`git -C ${created.path} commit -q -m add-a`.quiet();
		await Bun.write(`${created.path}/untracked.txt`, "u\n");

		const stat = await diffWorktree({ cwd: repo, branch: "feat", stat: true });
		expect(stat.stat).toBe(true);
		expect(stat.text).toContain("a.txt");
		expect(stat.text).toContain("untracked.txt");
		const patch = await diffWorktree({ cwd: repo, branch: "feat", target: "main" });
		expect(patch.text).toContain("+hi");
		expect(patch.text).not.toContain("\u001b");
		expect(patch.truncated).toBe(false);
		const bad = await diffWorktree({ cwd: repo, target: "--output=x" }).catch(e => e);
		expect(bad.code).toBe("invalid_argument");
	}, 60_000);

	test("pruneWorktrees dry-run reports, apply removes; bad minAge rejected", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		const created = await switchWorktree("feat", { cwd: repo, create: true });
		await Bun.write(`${created.path}/a.txt`, "hi\n");
		await Bun.$`git -C ${created.path} add a.txt`.quiet();
		await Bun.$`git -C ${created.path} commit -q -m add-a`.quiet();
		await Bun.$`git -C ${repo} merge -q feat`.quiet();

		expect((await pruneWorktrees({ cwd: repo, minAge: "5x" }).catch(e => e)).code).toBe("invalid_argument");

		const dry = await pruneWorktrees({ cwd: repo, minAge: "0s" });
		expect(dry.applied).toBe(false);
		expect(dry.entries.map(e => e.branch)).toEqual(["feat"]);
		expect(dry.entries[0]?.reason).toBeDefined();
		expect((await listWorktrees({ cwd: repo })).some(e => e.branch === "feat")).toBe(true);

		const real = await pruneWorktrees({ cwd: repo, minAge: "0s", apply: true });
		expect(real.applied).toBe(true);
		expect(real.entries.map(e => e.branch)).toEqual(["feat"]);
		expect((await listWorktrees({ cwd: repo })).some(e => e.branch === "feat")).toBe(false);
	}, 60_000);

	test("a failing approved hook gives hook_failed without leaking the body or bypass hints", async () => {
		if (!(await hasWt())) return;
		const cmd = "echo SECRET_BODY_TOKEN_xyz >/dev/null; echo hook-own-output; exit 1";
		const repo = await makeRepo({
			wtToml: `[pre-merge]\ncheck = ${JSON.stringify(cmd)}\n`,
			remote: "https://example.test/acme/hookfail.git",
		});
		await Bun.write(
			isolation.approvalsPath,
			`[projects."example.test/acme/hookfail"]\napproved-commands = [${JSON.stringify(cmd)}]\n`,
		);
		const created = await switchWorktree("feat", { cwd: repo, create: true });
		await Bun.$`git -C ${created.path} commit -q --allow-empty -m c`.quiet();
		const err = await mergeBranch(undefined, { cwd: repo, branch: "feat" }).catch(e => e);
		expect(err).toBeInstanceOf(WtError);
		expect(err.code).toBe("hook_failed");
		expect(err.message).toContain("hook-own-output");
		expect(err.message).toContain("Running pre-merge");
		expect(err.message).not.toContain("SECRET_BODY_TOKEN_xyz");
		expect(err.message).not.toContain("--no-hooks");
		expect(err.message).toContain("do not skip");
	}, 60_000);

	test("prune apply refuses from inside a prunable worktree, succeeds from the main one", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo();
		const created = await switchWorktree("feat", { cwd: repo, create: true });
		await Bun.write(`${created.path}/a.txt`, "hi\n");
		await Bun.$`git -C ${created.path} add a.txt`.quiet();
		await Bun.$`git -C ${created.path} commit -q -m add-a`.quiet();
		await Bun.$`git -C ${repo} merge -q feat`.quiet();

		const dry = await pruneWorktrees({ cwd: created.path, minAge: "0s" });
		expect(dry.entries.find(e => e.branch === "feat")?.kind).toBe("current");
		const err = await pruneWorktrees({ cwd: created.path, minAge: "0s", apply: true }).catch(e => e);
		expect(err).toBeInstanceOf(WtError);
		expect(err.code).toBe("invalid_argument");
		expect(err.message).toContain("feat");
		expect((await listWorktrees({ cwd: repo })).some(e => e.branch === "feat")).toBe(true);

		const real = await pruneWorktrees({ cwd: repo, minAge: "0s", apply: true });
		expect(real.entries.map(e => e.branch)).toEqual(["feat"]);
	}, 60_000);

	describe("withHookApproval", () => {
		const wtToml = '[pre-start]\nsetup = "echo hi > started.txt"\n\n[aliases]\nhello = "echo hello"\n';

		test("confirm yes approves exactly the listed commands, then the retry runs the action", async () => {
			if (!(await hasWt()) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/confirm-yes.git" });
			const shown: PendingApproval[] = [];
			const created = await withHookApproval(
				() => switchWorktree("feature", { cwd: repo, create: true }),
				async pending => {
					shown.push(pending);
					return true;
				},
			);
			expect(created.action).toBe("created");
			expect(await Bun.file(join(created.path, "started.txt")).text()).toBe("hi\n");

			expect(shown).toHaveLength(1);
			expect(shown[0]?.cwd).toBe(repo);
			expect(shown[0]?.commands).toEqual([
				{ label: "pre-start setup", command: "echo hi > started.txt" },
				{ label: "alias hello", command: "echo hello" },
			]);
			const approvals = await Bun.file(isolation.approvalsPath).text();
			expect(approvals).toContain("example.test/acme/confirm-yes");
			expect(approvals).toContain("echo hi > started.txt");
		}, 60_000);

		test("confirm no keeps approval_required, stores nothing and runs nothing", async () => {
			if (!(await hasWt()) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/confirm-no.git" });
			let asked = 0;
			const err = await withHookApproval(
				() => switchWorktree("feature", { cwd: repo, create: true }),
				async () => {
					asked++;
					return false;
				},
			).catch(e => e);
			expect(asked).toBe(1);
			expect(err).toBeInstanceOf(WtError);
			expect(err.code).toBe("approval_required");
			expect(err.message).toContain("declined");
			expect(err.message).toContain("git-wt config approvals add");
			const approvals = Bun.file(isolation.approvalsPath);
			if (await approvals.exists()) expect(await approvals.text()).not.toContain("acme/confirm-no");
			expect((await listWorktrees({ cwd: repo, branches: true })).some(e => e.branch === "feature")).toBe(false);
		}, 60_000);

		test("without a UI (no confirm) the approval error stands", async () => {
			if (!(await hasWt())) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/no-ui.git" });
			const err = await withHookApproval(
				() => switchWorktree("feature", { cwd: repo, create: true }),
				undefined,
			).catch(e => e);
			expect(err).toBeInstanceOf(WtError);
			expect(err.code).toBe("approval_required");
			expect(err.message).not.toContain("declined");
			expect((await listWorktrees({ cwd: repo, branches: true })).some(e => e.branch === "feature")).toBe(false);
		}, 30_000);
	});

	test("showHooks reports pending vs approved hooks without bodies", async () => {
		if (!(await hasWt())) return;
		const repo = await makeRepo({
			wtToml: 'pre-start = "echo secret-body"\n[pre-merge]\ncheck = "echo c"\n',
			remote: "https://example.test/acme/hooks.git",
		});
		const pending = await showHooks({ cwd: repo });
		expect(pending).toContainEqual({ source: "project", hook: "pre-start", requiresApproval: true });
		expect(pending).toContainEqual({ source: "project", hook: "pre-merge", name: "check", requiresApproval: true });
		expect(JSON.stringify(pending)).not.toContain("secret-body");
		expect(needsApproval(pending, ACTION_HOOKS["switch-create"]).map(h => h.hook)).toEqual(["pre-start"]);

		await Bun.write(
			isolation.approvalsPath,
			'[projects."example.test/acme/hooks"]\napproved-commands = ["echo secret-body"]\n',
		);
		const after = await showHooks({ cwd: repo });
		expect(after.find(h => h.hook === "pre-start")?.requiresApproval).toBe(false);
		expect(after.find(h => h.hook === "pre-merge")?.requiresApproval).toBe(true);
	}, 30_000);

	test("list rows carry remote tracking info when an upstream exists", async () => {
		if (!(await hasWt())) return;
		const bare = join(root, `bare-${Math.random().toString(36).slice(2)}.git`);
		await Bun.$`git init -q --bare -b main ${bare}`.quiet();
		const repo = await makeRepo({ remote: bare });
		await Bun.$`git -C ${repo} push -q -u origin main`.quiet();
		await Bun.$`git -C ${repo} commit -q --allow-empty -m local`.quiet();
		const entries = await listWorktrees({ cwd: repo });
		expect(entries.find(e => e.branch === "main")?.remote).toMatchObject({ name: "origin", ahead: 1, behind: 0 });
	}, 30_000);

	test("listWorktrees gives the same rows whichever [list] json-schema the user config selects", async () => {
		if (!(await hasWt())) return;
		const bare = join(root, `bare-${Math.random().toString(36).slice(2)}.git`);
		await Bun.$`git init -q --bare -b main ${bare}`.quiet();
		const repo = await makeRepo({ remote: bare });
		await Bun.$`git -C ${repo} branch remote-only`.quiet();
		await Bun.$`git -C ${repo} push -q -u origin main remote-only`.quiet();
		await Bun.$`git -C ${repo} branch -D remote-only`.quiet();
		await Bun.$`git -C ${repo} branch lonely`.quiet();
		await Bun.$`git -C ${repo} commit -q --allow-empty -m local`.quiet();
		await Bun.write(join(repo, "untracked.txt"), "x\n");
		await switchWorktree("feature", { cwd: repo, create: true });

		// Worktrunk reads `[list] json-schema` from WORKTRUNK_LIST__JSON_SCHEMA too; versions before the schema 2
		// migration ignore it and print schema 1 both times, which this comparison also accepts.
		const listWith = async (schema: string): Promise<WtListEntry[]> => {
			process.env.WORKTRUNK_LIST__JSON_SCHEMA = schema;
			try {
				return await listWorktrees({ cwd: repo, branches: true, remotes: true });
			} finally {
				delete process.env.WORKTRUNK_LIST__JSON_SCHEMA;
			}
		};
		// Only the fields the extension reads; schema 1 rows carry extras (main.diff, statusline links, repo_url).
		const project = (e: WtListEntry) => ({
			kind: e.kind,
			branch: e.branch,
			path: e.kind === "worktree" ? e.path : undefined,
			commit: e.commit,
			working_tree: e.kind === "worktree" ? e.working_tree : undefined,
			main_state: e.main_state,
			main: e.main && { ahead: e.main.ahead, behind: e.main.behind },
			remote: e.remote,
			is_main: e.is_main,
			is_current: e.is_current,
			is_previous: e.is_previous,
			symbols: e.symbols,
		});
		const v1 = (await listWith("1")).map(project);
		const v2 = (await listWith("2")).map(project);
		expect(v2).toEqual(v1);
		expect(v2.map(e => [e.kind, e.branch])).toEqual([
			["worktree", "main"],
			["worktree", "feature"],
			["branch", "lonely"],
			["branch", "origin/remote-only"],
		]);
		expect(v2[0]?.working_tree?.untracked).toBe(true);
	}, 30_000);
});

describe("parseListOutput", () => {
	// Captured from worktrunk 0.71.0 with `[list] json-schema = 2` (`wt list --format=json --branches --remotes`).
	const envelope = {
		schema: 2,
		repo: { default_branch: "main" },
		collected: { ci: false, summary: false },
		items: [
			{
				branch: "main",
				head: {
					sha: "1584b264149672e2ee552e490e272f9fbfc186c5",
					short_sha: "1584b26",
					subject: "init",
					committed_at: "2026-12-11T18:50:30Z",
				},
				worktree: {
					path: "/tmp/r",
					main: true,
					current: true,
					previous: false,
					detached: false,
					branch_mismatch: false,
					duplicate_branch: false,
					changes: {
						staged: false,
						modified: false,
						untracked: true,
						renamed: false,
						deleted: false,
						conflicted: false,
						diff: { added: 1, deleted: 0 },
					},
				},
				upstream: { remote: "origin", branch: "main", ahead: 1, behind: 0 },
				display: { state: "is_main", symbols: "?^", statusline: "main  ?^" },
			},
			{
				branch: "feat",
				head: {
					sha: "1584b264149672e2ee552e490e272f9fbfc186c5",
					short_sha: "1584b26",
					subject: "init",
					committed_at: "2026-12-11T18:50:30Z",
				},
				default_branch: {
					ahead: 0,
					behind: 2,
					diff: { added: 0, deleted: 0 },
					orphan: false,
					integration: { reason: "same_commit" },
					merge_conflicts: false,
				},
				display: { state: "empty", symbols: "_/", statusline: "feat  /_" },
			},
			{ branch: "rfeat", remote: "origin", head: null, display: { state: "empty", symbols: "⇣" } },
		],
	};

	test("maps a schema 2 envelope onto schema 1 rows, so the widget gets an array", () => {
		const entries = parseListOutput(envelope);
		expect(entries).toEqual([
			{
				kind: "worktree",
				branch: "main",
				path: "/tmp/r",
				commit: {
					sha: "1584b264149672e2ee552e490e272f9fbfc186c5",
					short_sha: "1584b26",
					message: "init",
					timestamp: 1797015030,
				},
				working_tree: {
					staged: false,
					modified: false,
					untracked: true,
					renamed: false,
					deleted: false,
					diff: { added: 1, deleted: 0 },
				},
				main_state: "is_main",
				remote: { name: "origin", branch: "main", ahead: 1, behind: 0 },
				worktree: { detached: false },
				is_main: true,
				is_current: true,
				is_previous: false,
				statusline: "main  ?^",
				symbols: "?^",
			},
			{
				kind: "branch",
				branch: "feat",
				commit: {
					sha: "1584b264149672e2ee552e490e272f9fbfc186c5",
					short_sha: "1584b26",
					message: "init",
					timestamp: 1797015030,
				},
				main_state: "empty",
				main: { ahead: 0, behind: 2 },
				is_main: false,
				is_current: false,
				is_previous: false,
				symbols: "_/",
			},
			{
				kind: "branch",
				branch: "origin/rfeat",
				commit: { sha: "", short_sha: "", message: "", timestamp: 0 },
				main_state: "empty",
				is_main: false,
				is_current: false,
				is_previous: false,
				symbols: "⇣",
			},
		]);
		expect(summarizeEntries(entries)[1]).toMatchObject({ branch: "feat", behind: 2 });
	});

	test("passes a schema 1 array through", () => {
		expect(parseListOutput([mainEntry, branchEntry])).toEqual([mainEntry, branchEntry]);
	});

	test.each([
		[{ schema: 3, items: [] }, "schema 3"],
		[{ schema: 2, items: null }, "schema 2"],
		[{ worktrees: [] }, "neither"],
		[null, "neither"],
	])("rejects %p as bad_output", (output, message) => {
		const err = (() => {
			try {
				parseListOutput(output);
			} catch (e) {
				return e;
			}
		})();
		expect(err).toBeInstanceOf(WtError);
		expect(err).toMatchObject({ code: "bad_output" });
		expect(String(err)).toContain(message);
	});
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

describe("per-action timeouts", () => {
	test("defaults per action", () => {
		expect(ACTION_TIMEOUTS_MS).toEqual({
			list: 15_000,
			switch: 300_000,
			remove: 120_000,
			merge: 900_000,
			prune: 300_000,
			diff: 30_000,
			hookShow: 15_000,
		});
		expect(timeoutFor("merge")).toBe(900_000);
	});
});

describe("ANSI stripping and error output", () => {
	test("stripAnsi removes SGR, other CSI and OSC 8 hyperlinks", () => {
		const input =
			"\u001b[31mred\u001b[0m \u001b[2K\u001b[1;5H\u001b]8;;https://x.test\u0007link\u001b]8;;\u0007 \u001b]8;;u\u001b\\t\u001b]8;;\u001b\\";
		expect(stripAnsi(input)).toBe("red link t");
	});

	test("cleanOutput keeps the tail with a leading ellipsis", () => {
		const out = cleanOutput(`${"a".repeat(5000)}END`);
		expect(out.length).toBe(MAX_ERROR_OUTPUT_CHARS + 1);
		expect(out.startsWith("…")).toBe(true);
		expect(out.endsWith("END")).toBe(true);
		expect(cleanOutput("\u001b[31mshort\u001b[0m\n")).toBe("short");
	});
});

describe("summarizeEntries", () => {
	test("compacts worktree and branch rows", () => {
		const rows = summarizeEntries([
			{ ...worktreeEntry, statusline: "x", remote: { name: "origin", branch: "feat", ahead: 2, behind: 0 } },
			mainEntry,
			branchEntry,
		]);
		expect(rows[0]).toEqual({
			branch: "feat",
			kind: "worktree",
			path: "C:/tmp/repo.feat",
			current: true,
			symbols: "↑",
			dirty: false,
			ahead: 1,
			unpushed: 2,
			commit: "134586a x",
		});
		expect(rows[1]).toEqual({
			branch: "main",
			kind: "worktree",
			path: "C:/tmp/repo",
			main: true,
			symbols: "^",
			dirty: false,
			commit: "38e2703 a",
		});
		expect(rows[2]).toEqual({ branch: "lonely", kind: "branch", symbols: "_/", commit: "38e2703 a" });
	});

	test("dirty is true with working tree changes", () => {
		const dirty = { ...worktreeEntry, working_tree: { ...worktreeEntry.working_tree!, modified: true } };
		expect(summarizeEntries([dirty])[0]?.dirty).toBe(true);
	});
});

describe("diff truncation", () => {
	test("cuts at a line boundary", () => {
		expect(truncateAtLine("ab\ncd\nef", 100)).toEqual({ text: "ab\ncd\nef", truncated: false });
		expect(truncateAtLine("ab\ncd\nef", 7)).toEqual({ text: "ab\ncd\n", truncated: true });
		expect(MAX_DIFF_CHARS).toBe(40_000);
	});
});

describe("parseHookShow", () => {
	const SAMPLE = [
		"USER HOOKS @ ~/AppData/Roaming/worktrunk/config.toml",
		"↳ (none configured)",
		"",
		"PROJECT HOOKS @ ~/projects/x/.config/wt.toml",
		"❯ pre-start: (requires approval)",
		"  bun install --frozen-lockfile",
		"❯ pre-merge check: (requires approval)",
		"  bun run check",
		"○ post-start:",
		"  echo ok",
		"❯ post-merge:",
		"  cbm index_repository",
		"something unknown: here",
	].join("\n");

	test("parses source, hook, name and approval; drops bodies", () => {
		const hooks = parseHookShow(`\u001b[1m${SAMPLE}\u001b[0m`);
		expect(hooks).toEqual([
			{ source: "project", hook: "pre-start", requiresApproval: true },
			{ source: "project", hook: "pre-merge", name: "check", requiresApproval: true },
			{ source: "project", hook: "post-start", requiresApproval: false },
			{ source: "project", hook: "post-merge", requiresApproval: false },
		]);
	});

	test("parseApprovalPrompt reads the approvals add prompt: multi-line bodies, no control characters", () => {
		const prompt = [
			"\u001b[33m▲\u001b[0m demo needs approval to execute 3 commands:",
			"○ pre-start setup:",
			"  bun install",
			"  echo \u0007done",
			"○ pre-merge check:",
			"  true",
			"○ alias hello:",
			"  echo hello",
			"",
			"❯ Allow and remember? [y/N] ",
		].join("\r\n");
		expect(parseApprovalPrompt(prompt)).toEqual({
			project: "demo",
			commands: [
				{ label: "pre-start setup", command: "bun install\necho done" },
				{ label: "pre-merge check", command: "true" },
				{ label: "alias hello", command: "echo hello" },
			],
		});
		expect(parseApprovalPrompt("○ All commands already approved\r\n")).toBeUndefined();
	});

	test("needsApproval filters by hook type", () => {
		const hooks = parseHookShow(SAMPLE);
		expect(needsApproval(hooks, ACTION_HOOKS.merge).map(h => h.hook)).toEqual(["pre-merge"]);
		expect(needsApproval(hooks, ACTION_HOOKS.remove)).toEqual([]);
	});
});
