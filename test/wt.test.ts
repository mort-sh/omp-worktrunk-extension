import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as zod from "@oh-my-pi/omptype/zod";
import type { ExtensionAPI, ExtensionUIContext, Theme } from "@oh-my-pi/pi-coding-agent";
import { getThemeByName } from "@oh-my-pi/pi-coding-agent/ui/theme/service";
import worktrunkExtension, {
	APPROVAL_DECLINED_NOTE,
	APPROVE_NEEDS_UI,
	buildWorktreePickerItems,
	KEEP_APPROVED,
	loadWidgetState,
	runApprove,
	WITHDRAW_APPROVAL,
	wtManageCompletions,
} from "../src/extension";
import { renderWorktrunkResult, type WidgetState } from "../src/render";
import { statusText, widgetLines } from "../src/ui";
import {
	ACTION_HOOKS,
	diffWorktree,
	type ListWorktreesOptions,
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
	isNotGitRepositoryError,
	isWindowsTerminal,
	MAX_ERROR_OUTPUT_CHARS,
	redactHookOutput,
	runWt,
	runWtJson,
	stripAnsi,
	timeoutFor,
	WtError,
	wtBinary,
} from "../src/wt/runner";
import { branchLabel, findCurrentEntry, formatStatusLine, summarizeEntries } from "../src/wt/status";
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

// Captured from worktrunk 0.85.1: a failing named and unnamed hook (the latter with a blank line in its command), and
// a hook whose template cannot be filled in.
const HOOK_FAILS_085 = {
	named: [
		"\u001b[36m◎\u001b[0m Running pre-merge project:check @ /r/repo.feat",
		"  echo SECRET_BODY_TOKEN_xyz; exit 1",
		"own-output",
		"✗ pre-merge project:check failed (exit code 1)",
		"↳ To skip pre-merge hooks, re-run with --no-hooks",
		"",
	].join("\n"),
	unnamed: [
		"◎ Running pre-start project hook @ /r/repo.feat",
		"  if true; then",
		"    echo own-output",
		"  ",
		"    echo SECRET_BODY_TOKEN_xyz >/dev/null",
		"  fi; exit 3",
		"own-output",
		"✗ pre-start project hook failed (exit code 3)",
		"↳ To retry setup, run wt -C /r/repo.feat hook pre-start",
		"",
	].join("\n"),
	template: [
		"✗ Failed to expand pre-start project hook: undefined variable nope",
		"  echo SECRET_BODY_TOKEN_xyz {{ nope }}",
		"↳ Available variables: args, base, branch",
		"",
	].join("\n"),
};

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
		expect(isHookFailure(HOOK_FAILS_085.named)).toBe(true);
		expect(isHookFailure(HOOK_FAILS_085.unnamed)).toBe(true);
		expect(isHookFailure("✗ fatal: not a git repository")).toBe(false);
		expect(isHookFailure("✗ git worktree list failed (exit code 128)")).toBe(false);
	});

	test("drops command bodies in worktrunk 0.85's failures", () => {
		for (const stderr of Object.values(HOOK_FAILS_085)) {
			expect(redactHookOutput(stderr)).not.toContain("SECRET_BODY_TOKEN_xyz");
		}
		expect(redactHookOutput(HOOK_FAILS_085.unnamed)).toContain("\nown-output\n✗ pre-start project hook failed");
		expect(redactHookOutput(HOOK_FAILS_085.template)).toContain("undefined variable nope\n↳ Available variables");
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
	const restore = setEnv({
		WORKTRUNK_CONFIG_PATH: `${dir}/config.toml`,
		WORKTRUNK_APPROVALS_PATH: approvalsPath,
		APPDATA: `${dir}/appdata`,
		XDG_CONFIG_HOME: `${dir}/xdg`,
	});
	return { approvalsPath, restore };
}

/** Set (or, for undefined, delete) environment variables; the returned function puts the old values back. */
function setEnv(overrides: Record<string, string | undefined>): () => void {
	const saved = Object.keys(overrides).map(k => [k, process.env[k]] as const);
	const apply = (values: Iterable<readonly [string, string | undefined]>) => {
		for (const [k, v] of values) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	};
	apply(Object.entries(overrides));
	return () => apply(saved);
}

const wtChecks = new Map<string, Promise<boolean>>();

/**
 * True when a worktrunk binary is present. Proves the child really uses the isolated config under `root` first (Bun
 * does not forward runtime `process.env` changes unless passed explicitly) and throws otherwise: a live test must
 * fail loudly rather than touch the user's real worktrunk config or approvals. `wt config show` takes over a second,
 * so it runs once per root.
 */
function hasWt(root: string): Promise<boolean> {
	let check = wtChecks.get(root);
	if (!check) {
		check = (async () => {
			if (!(Bun.which("git-wt") ?? Bun.which("wt"))) return false;
			const { stdout, stderr } = await runWt(["config", "show"], { cwd: root, timeoutMs: 20_000 });
			if (!`${stdout}\n${stderr}`.includes(basename(root))) {
				throw new Error("worktrunk is not using the isolated test config; refusing to run live tests");
			}
			return true;
		})();
		wtChecks.set(root, check);
	}
	return check;
}

/**
 * `listWorktrees` with worktrunk's `[list] json-schema` set through WORKTRUNK_LIST__JSON_SCHEMA; versions before the
 * schema 2 migration ignore it and print schema 1.
 */
async function listWith(schema: "1" | "2", options: ListWorktreesOptions): Promise<WtListEntry[]> {
	const restore = setEnv({ WORKTRUNK_LIST__JSON_SCHEMA: schema });
	try {
		return await listWorktrees(options);
	} finally {
		restore();
	}
}

/**
 * The fields the extension reads from a row, to compare schema 1 and schema 2 output (schema 1 rows carry extras:
 * main.diff, statusline links, repo_url). Schema 1 gives the default branch's own row ahead/behind counts of 0 where
 * schema 2 leaves them out; both show nothing, so zero counts compare as absent.
 */
function listedFields(e: WtListEntry) {
	return {
		kind: e.kind,
		branch: e.branch,
		path: e.kind === "worktree" ? e.path : undefined,
		commit: e.commit,
		working_tree: e.kind === "worktree" ? e.working_tree : undefined,
		main_state: e.main_state,
		main: e.main?.ahead || e.main?.behind ? e.main : undefined,
		remote: e.remote,
		is_main: e.is_main,
		is_current: e.is_current,
		is_previous: e.is_previous,
		symbols: e.symbols,
	};
}

/** `main*` for the current row, `feat[b]` for a branch without a worktree, `(detached)` for a detached HEAD. */
function rowLabel(entry: WtListEntry): string {
	return `${branchLabel(entry)}${entry.is_current ? "*" : ""}${entry.kind === "branch" ? "[b]" : ""}`;
}

const darkTheme = await getThemeByName("dark");
if (!darkTheme) throw new Error("omp's dark theme is not available");
const theme: Theme = darkTheme;

/**
 * What the widget, the tool's list result, the LLM summary, the picker and branch completion make of `entries`: at
 * every detail level and width each line fits, every row shows (a detached HEAD as `(detached)`), the minimal line
 * names the current worktree, the tool result every worktree path, and completion offers every named branch.
 */
function expectRendered(entries: WtListEntry[]): void {
	const state: WidgetState = { kind: "entries", entries };
	const full = widgetLines(state, "full");
	expect(full).toHaveLength(Math.max(entries.length, 1) + 1);
	for (const entry of entries) expect(full.join("\n")).toContain(branchLabel(entry));
	const current = findCurrentEntry(entries);
	const compact = entries.length === 0 ? "no worktrees" : current ? branchLabel(current) : "not in a worktree";
	expect(widgetLines(state, "compact").join("\n")).toContain(compact);
	expect(statusText(state)).toContain(current ? branchLabel(current) : "not in a worktree");
	expect(formatStatusLine(current)).toContain(current ? branchLabel(current) : "no worktree info");

	const worktrees = entries.filter((e): e is WtWorktreeEntry => e.kind === "worktree");
	const result = renderWorktrunkResult({ action: "list", entries }, theme).render(400).map(stripAnsi).join("\n");
	for (const worktree of worktrees) expect(result).toContain(worktree.path);
	expect(summarizeEntries(entries)).toHaveLength(entries.length);
	expect(buildWorktreePickerItems(entries).items).toHaveLength(worktrees.length);
	const named = entries.map(e => e.branch).filter(Boolean);
	expect(wtManageCompletions("switch ", entries)?.map(c => c.label) ?? []).toEqual(named);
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
	}, 60_000);

	async function makeRepo(options: { wtToml?: string; remote?: string; name?: string } = {}): Promise<string> {
		const dir = join(root, `${options.name ?? "repo"}-${Math.random().toString(36).slice(2)}`);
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

	describe("registered tool repository targeting", () => {
		function toolAt(cwd: string, confirm?: ExtensionUIContext["confirm"], toolHasUI = confirm !== undefined) {
			type RegisteredTool = Pick<Parameters<ExtensionAPI["registerTool"]>[0], "name" | "parameters" | "execute">;
			const tools: RegisteredTool[] = [];
			const api: Pick<ExtensionAPI, "zod" | "setLabel" | "on" | "registerTool" | "registerCommand"> = {
				zod,
				setLabel() {},
				on() {},
				registerTool(tool) {
					tools.push(tool);
				},
				registerCommand() {},
			};
			worktrunkExtension(api as ExtensionAPI);
			const tool = tools.find(tool => tool.name === "worktrunk");
			if (!tool) throw new Error("worktrunk tool was not registered");
			const ui = confirm && { confirm };
			const ctx = { cwd, ui, hasUI: ui !== undefined, toolContext: { ui, hasUI: toolHasUI } };
			return async (args: Record<string, unknown>) => {
				const { content, details } = await tool.execute(
					"repo-targeting",
					(tool.parameters as zod.ZodLikeSchema<unknown>).parse(args),
					undefined,
					undefined,
					ctx as Parameters<RegisteredTool["execute"]>[4],
				);
				return { details, text: content.map(part => (part.type === "text" ? part.text : "")).join("\n") };
			};
		}

		test("routes list, diff, hooks, prune and switch from a non-Git parent to a repo with spaces", async () => {
			if (!(await hasWt(root))) return;
			const repo = await makeRepo({ name: "target repo", wtToml: 'pre-start = "echo fixture-only"\n' });
			const tool = toolAt(root);
			const listed = await tool({ action: "list", repo: basename(repo) });
			expect(listed.details).toMatchObject({
				action: "list",
				entries: [{ branch: "main", path: await realpath(repo) }],
			});
			expect((await tool({ action: "list" })).text).toContain("not a git repository");
			expect((await toolAt(repo)({ action: "list" })).details).toMatchObject({ action: "list" });

			await Bun.write(join(repo, "target-only.txt"), "target file\n");
			expect((await tool({ action: "diff", repo, stat: false })).text).toContain("+target file");
			const hooks = await tool({ action: "hooks", repo });
			expect(hooks.details).toMatchObject({
				action: "hooks",
				hooks: [{ hook: "pre-start", source: "project", requiresApproval: true }],
			});
			expect(hooks.text).not.toContain("fixture-only");
			expect((await tool({ action: "prune", repo, minAge: "0s" })).details).toMatchObject({ action: "prune" });

			const switched = await tool({ action: "switch", repo, branch: "main" });
			expect(switched.details).toMatchObject({ action: "switch", result: { action: "already_at" } });
			expect(switched.text).toContain(`/move ${await realpath(repo)}`);
			expect(switched.text).not.toContain("The session is already in this worktree");
			expect((await toolAt(repo)({ action: "switch", repo: ".", branch: "main" })).text).not.toContain("/move");
		}, 10_000);

		test("an invalid repo never falls back to a valid session repository", async () => {
			if (!(await hasWt(root))) return;
			const repo = await makeRepo();
			const tool = toolAt(repo);
			for (const [target, message] of [
				["", "non-empty"],
				[join(root, "missing repo"), "missing repo"],
				["..", "not a git repository"],
			] as const) {
				const result = await tool({ action: "list", repo: target });
				expect(result.details).toMatchObject({ action: "error" });
				expect(result.text).toContain(message);
			}
		}, 10_000);

		test("blocked targeted create stays blocked without UI or on decline, and retries after fixture approval", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const command = "echo fixture-started > started.txt";
			const repo = await makeRepo({ name: "approval repo", wtToml: `[pre-start]\nsetup = "${command}"\n` });
			const args = { action: "switch", repo: basename(repo), branch: "target-feature", create: true };
			const approvals = Bun.file(isolation.approvalsPath);
			const prior = (await approvals.exists()) ? await approvals.text() : undefined;
			const headless = await toolAt(
				root,
				async () => {
					throw new Error("plain RPC must not ask through the session UI");
				},
				false,
			)(args);
			expect(headless.text).toContain("user has not approved");
			const prompts: string[] = [];
			const declined = await toolAt(root, async (_title, message) => {
				prompts.push(message);
				return false;
			})(args);
			expect(declined.text).toContain("declined");
			expect(declined.text).not.toContain(command);
			expect(prompts).toEqual([expect.stringContaining(`(${repo})`)]);
			expect(prompts[0]).toContain(`pre-start setup:\n  ${command}`);
			const afterDecline = Bun.file(isolation.approvalsPath);
			expect((await afterDecline.exists()) ? await afterDecline.text() : undefined).toBe(prior);
			expect(await listWorktrees({ cwd: repo, branches: true })).not.toContainEqual(
				expect.objectContaining({ branch: "target-feature" }),
			);

			const confirmed = await toolAt(root, async (_title, message) => {
				expect(message).toBe(prompts[0]);
				return true;
			})(args);
			expect(confirmed.details).toMatchObject({ action: "switch", result: { action: "created" } });
			const feature = (await listWorktrees({ cwd: repo })).find(e => e.branch === "target-feature");
			if (feature?.kind !== "worktree") throw new Error("the target feature has no worktree");
			expect(await Bun.file(join(feature.path, "started.txt")).text()).toBe("fixture-started\n");
			expect(await Bun.file(isolation.approvalsPath).text()).toContain(command);
		}, 10_000);

		test("merge and remove distinguish the targeted worktree from the actual session", async () => {
			if (!(await hasWt(root))) return;
			const repo = await makeRepo({ name: "removal repo" });
			const remote = await switchWorktree("remove-target", { cwd: repo, create: true });
			const removed = await toolAt(root)({ action: "remove", repo: remote.path, branch: "@" });
			expect(removed.details).toMatchObject({ action: "remove", removed: [{ branch: "remove-target" }] });
			expect(removed.text).not.toContain("this session runs in was removed");

			const landing = await switchWorktree("merge-target", { cwd: repo, create: true });
			const landed = await toolAt(root)({ action: "merge", repo: landing.path });
			expect(landed.details).toMatchObject({ action: "merge", result: { branch: landing.branch, removed: true } });
			expect(landed.text).not.toContain("this session runs in was removed");

			const live = await switchWorktree("merge-session", { cwd: repo, create: true });
			const nested = join(live.path, "subdir");
			await mkdir(nested);
			const merged = await toolAt(nested)({ action: "merge", repo, branch: live.branch });
			expect(merged.details).toMatchObject({ action: "merge", result: { branch: live.branch, removed: true } });
			expect(merged.text).toContain(`Tell the user to run \`/move ${await realpath(repo)}\``);
		}, 10_000);

		test("targeted prune protects the session even when its worktree is not the command's current one", async () => {
			if (!(await hasWt(root))) return;
			const repo = await makeRepo({ name: "prune repo" });
			const live = await switchWorktree("keep-session", { cwd: repo, create: true });
			const nested = join(live.path, "subdir");
			await mkdir(nested);
			const args = { action: "prune", minAge: "0s", repo };
			const preview = await toolAt(nested)(args);
			expect(preview.details).toMatchObject({
				action: "prune",
				result: { entries: [{ branch: live.branch, kind: "current" }] },
			});
			expect((await toolAt(nested)({ ...args, apply: true })).text).toContain(
				"would remove the worktree this session is in",
			);
			const remote = await toolAt(root)({ ...args, repo: live.path });
			expect(remote.details).toMatchObject({
				action: "prune",
				result: { entries: [{ branch: live.branch, kind: "worktree" }] },
			});
			expect((await toolAt(root)({ ...args, repo: live.path, apply: true })).details).toMatchObject({
				action: "prune",
				result: { applied: true, entries: [{ branch: live.branch }] },
			});
		}, 10_000);
	});

	test("list/switch/merge/remove round-trip against a real repo", async () => {
		if (!(await hasWt(root))) return; // wt not installed in this environment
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

	test("remove says what happened to each branch, with or without a worktree", async () => {
		if (!(await hasWt(root))) return;
		const repo = await makeRepo();
		await Bun.$`git -C ${repo} branch lone`.quiet();
		await switchWorktree("merged", { cwd: repo, create: true });
		const detached = await switchWorktree("detached", { cwd: repo, create: true });
		await Bun.$`git -C ${detached.path} checkout -q --detach`.quiet();

		const [merged] = await removeWorktrees(["merged"], { cwd: repo });
		expect(merged).toMatchObject({ kind: "worktree", branch: "merged", branch_deleted: true });
		const [lone] = await removeWorktrees(["lone"], { cwd: repo });
		expect(lone).toMatchObject({ kind: "branch_only", branch: "lone", branch_deleted: true });
		expect(lone?.path).toBeUndefined();
		const [gone] = await removeWorktrees(["@"], { cwd: detached.path });
		expect(gone).toMatchObject({ kind: "worktree", branch: "", path: detached.path });
	}, 30_000);

	test("prune lists and removes a merged branch without a worktree and a detached worktree", async () => {
		if (!(await hasWt(root))) return;
		const repo = await makeRepo();
		const { path } = await switchWorktree("detached", { cwd: repo, create: true });
		await Bun.$`git -C ${path} checkout -q --detach`.quiet();
		await Bun.$`git -C ${repo} branch -m detached lone`.quiet();
		const rows = [
			{ kind: "worktree", branch: "", path },
			{ kind: "branch_only", branch: "lone", path: undefined },
		];
		for (const apply of [false, true]) {
			const { entries } = await pruneWorktrees({ cwd: repo, minAge: "0s", apply });
			const found = entries.map(({ kind, branch, path }) => ({ kind, branch, path }));
			expect(found.toSorted((a, b) => a.branch.localeCompare(b.branch))).toEqual(rows);
		}
		expect(await listWorktrees({ cwd: repo, branches: true })).toHaveLength(1);
	}, 30_000);

	test("switch onto an existing branch reports action existing", async () => {
		if (!(await hasWt(root))) return;
		const repo = await makeRepo();
		await switchWorktree("feature", { cwd: repo, create: true });
		const again = await switchWorktree("feature", { cwd: repo });
		expect(again.action).toBe("existing");
	}, 30_000);

	test("a real timeout gives code timeout and a caller abort gives aborted", async () => {
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
		const repo = await makeRepo();
		const err = await mergeBranch("no-such-target-branch", { cwd: repo }).catch(e => e);
		expect(err).toBeInstanceOf(WtError);
		expect(err.code).toBe("nonzero_exit");
	}, 15_000);

	test("unapproved project hooks fail as approval_required and nothing runs (no -y bypass)", async () => {
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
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
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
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

		test("a command with a blank line in it is shown whole", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const command = "echo a > started.txt\n\necho b >> started.txt";
			const repo = await makeRepo({
				wtToml: `[pre-start]\nsetup = ${JSON.stringify(command)}\n`,
				remote: "https://example.test/acme/blank-line.git",
			});
			const shown: PendingApproval[] = [];
			const created = await withHookApproval(
				() => switchWorktree("feature", { cwd: repo, create: true }),
				async pending => {
					shown.push(pending);
					return true;
				},
			);
			expect(shown.map(p => p.commands)).toEqual([[{ label: "pre-start setup", command }]]);
			expect(await Bun.file(join(created.path, "started.txt")).text()).toBe("a\nb\n");
		}, 60_000);

		test("confirm no keeps approval_required, stores nothing and runs nothing", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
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
			if (!(await hasWt(root))) return;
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

	describe("/wt-manage approve", () => {
		const command = "echo a\n\necho b";
		const wtToml = `pre-start = ${JSON.stringify(command)}\n\n[aliases]\nhello = "echo hello"\n`;
		const shownText = "pre-start:\n  echo a\n  \n  echo b\nalias hello:\n  echo hello";

		/** Run it at `cwd` with a user who answers the dialogs like this; returns what they were shown and told. */
		async function approve(cwd: string, answers: { confirm?: boolean; select?: string } = {}, hasUI = true) {
			const shown: string[] = [];
			const told: string[] = [];
			await runApprove({
				cwd,
				hasUI,
				ui: {
					confirm: async (_title, message) => {
						shown.push(`confirm ${message}`);
						return answers.confirm ?? false;
					},
					select: async title => {
						shown.push(`select ${title}`);
						return answers.select;
					},
					notify: message => void told.push(message),
				},
			});
			return { shown, told: told.join("\n") };
		}
		const pending = async (cwd: string) => (await showHooks({ cwd })).some(h => h.requiresApproval);

		test("shows every waiting command whole; only yes approves", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/approve.git" });
			const declined = await approve(repo, { confirm: false });
			expect(declined.shown).toEqual([expect.stringMatching(/^confirm /)]);
			expect(declined.shown[0]).toContain(shownText);
			expect(declined.shown[0]).not.toContain("retries the action");
			expect(declined.told).toBe("Nothing was approved.");
			expect(await pending(repo)).toBe(true);

			expect((await approve(repo, { confirm: true })).told).toStartWith("Approved.");
			expect(await pending(repo)).toBe(false);
			expect((await switchWorktree("feature", { cwd: repo, create: true })).action).toBe("created");
		}, 60_000);

		test("shows approved commands whole; only withdrawing takes the approval back", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/review.git" });
			await approve(repo, { confirm: true });
			for (const select of [undefined, KEEP_APPROVED]) {
				const kept = await approve(repo, { select });
				expect(kept.shown).toEqual([expect.stringMatching(/^select /)]);
				expect(kept.shown[0]).toContain(shownText);
				expect(await pending(repo)).toBe(false);
			}
			expect((await approve(repo, { select: WITHDRAW_APPROVAL })).told).toStartWith("Approval withdrawn.");
			expect(await pending(repo)).toBe(true);
		}, 60_000);

		test("without commands or without a UI it says so and asks nothing", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const plain = await makeRepo();
			expect(await approve(plain)).toEqual({ shown: [], told: "This repository has no commands to approve." });
			expect(await approve(plain, {}, false)).toEqual({ shown: [], told: APPROVE_NEEDS_UI });
		}, 30_000);
	});

	describe("the dialog opens where approval is found missing", () => {
		const command = "echo a\n\necho b";
		const wtToml = `pre-start = ${JSON.stringify(command)}\n`;
		const shownText = "pre-start:\n  echo a\n  \n  echo b";

		/** The extension in a session at `cwd` whose user answers `answer`; `shown` collects what they were asked. */
		function session(cwd: string, answer: boolean, mode: "tui" | "rpc" = "tui") {
			const shown: string[] = [];
			const reports: string[] = [];
			let onResult:
				| ((event: unknown, ctx: unknown) => Promise<{ content: { text: string }[] } | undefined>)
				| undefined;
			let hooksTool: Parameters<ExtensionAPI["registerTool"]>[0]["execute"] | undefined;
			let manage: ((args: string, ctx: unknown) => Promise<void>) | undefined;
			worktrunkExtension({
				zod,
				setLabel() {},
				on(name: string, handler: typeof onResult) {
					if (name === "tool_result") onResult = handler;
				},
				registerTool(tool: { execute: typeof hooksTool }) {
					hooksTool = tool.execute;
				},
				registerCommand(name: string, options: { handler: typeof manage }) {
					if (name === "wt-manage") manage = options.handler;
				},
				sendMessage: (message: { content: string }) => void reports.push(message.content),
			} as unknown as ExtensionAPI);
			const ui = {
				confirm: async (_title: string, message: string) => {
					shown.push(message);
					return answer;
				},
				notify() {},
			};
			const ctx = { cwd, hasUI: true, mode, ui };
			return {
				shown,
				reports,
				/** Run `script` as omp's bash tool does, without a terminal; what the assistant then reads. */
				async bash(script: string, toolName = "bash") {
					const run = Bun.spawn(["sh", "-c", `exec 2>&1; ${script}`], {
						cwd,
						env: { ...process.env },
						stdin: "ignore",
					});
					const content = [{ type: "text", text: await new Response(run.stdout).text() }];
					const input = toolName === "bash" ? { command: script } : { code: `sh(${JSON.stringify(script)})` };
					const changed = await onResult?.({ toolName, input, content, details: undefined, isError: true }, ctx);
					return (changed?.content ?? content).map(part => part.text).join("\n");
				},
				async hooks() {
					const result = await hooksTool?.("id", { action: "hooks" }, undefined, undefined, ctx as never);
					return result?.content.map(part => (part.type === "text" ? part.text : "")).join("\n") ?? "";
				},
				manage: (args: string) => manage?.(args, ctx),
			};
		}
		const pending = async (cwd: string) => (await showHooks({ cwd })).some(h => h.requiresApproval);
		const wt = () => JSON.stringify(wtBinary());

		test("a blocked wt in the assistant's shell asks at once; after yes the same command runs", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/shell.git" });
			const { shown, bash } = session(repo, true);
			const blocked = await bash(`${wt()} switch --create feature`);
			expect(shown).toEqual([expect.stringContaining(shownText)]);
			expect(blocked).toContain("The user read and approved");
			expect(await bash(`${wt()} switch --create feature`)).not.toContain("needs approval");
			expect((await listWorktrees({ cwd: repo })).map(e => e.branch)).toContain("feature");
			expect(shown).toHaveLength(1);
		}, 60_000);

		test("no in the shell's dialog approves nothing and tells the assistant to stop", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/shell-no.git" });
			const { shown, bash } = session(repo, false);
			expect(await bash(`${wt()} switch --create feature`)).toContain(APPROVAL_DECLINED_NOTE);
			expect(shown).toHaveLength(1);
			expect(await pending(repo)).toBe(true);
		}, 60_000);

		test("the shell's dialog is about the repo that was blocked, not the session's", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const own = await makeRepo({
				wtToml: 'pre-start = "echo own"\n',
				remote: "https://example.test/acme/own.git",
			});
			for (const [i, script] of [
				(dir: string) => `${wt()} -C "${dir}" switch --create feature`,
				(dir: string) => `cd .. && cd '${basename(dir)}' && ${wt()} switch --create feature`,
			].entries()) {
				const other = await makeRepo({
					name: "other repo",
					wtToml,
					remote: `https://example.test/acme/other${i}.git`,
				});
				const { shown, bash } = session(own, true);
				await bash(script(other));
				expect(shown).toEqual([expect.stringContaining(shownText)]);
				expect(await pending(other)).toBe(false);
			}
			const { shown, bash } = session(own, true);
			const lost = await makeRepo({ wtToml, remote: "https://example.test/acme/lost.git" });
			expect(await bash(`D=${lost}; ${wt()} -C $D switch --create feature`)).toContain('action "hooks"');
			expect(shown).toEqual([]);
			expect(await pending(own)).toBe(true);
		}, 60_000);

		test("a shell call in eval asks too; printed source, a handled result and a session without the TUI do not", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/eval.git" });
			const headless = session(repo, true, "rpc");
			expect(await headless.bash(`${wt()} switch --create feature`)).toContain("Cannot prompt for approval");
			const evaluated = session(repo, false);
			const handled = await evaluated.bash(`${wt()} switch --create feature`, "eval");
			expect(evaluated.shown).toHaveLength(1);
			await Bun.write(join(root, "handled.txt"), handled);
			await evaluated.bash(`cat ${join(root, "handled.txt")}`, "eval");
			await evaluated.bash(`cat ${join(import.meta.dir, "../src/wt/runner.ts")}`);
			expect(evaluated.shown).toHaveLength(1);
			expect(headless.shown).toEqual([]);
		}, 60_000);

		test("calls blocked together ask once", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/together.git" });
			const { shown, bash } = session(repo, true);
			await Promise.all(["one", "two"].map(b => bash(`${wt()} switch --create ${b}`)));
			expect(shown).toHaveLength(1);
		}, 60_000);

		test("the hooks check asks, then reports the hooks as the answer left them", async () => {
			if (!(await hasWt(root)) || !CAN_APPROVE) return;
			const repo = await makeRepo({ wtToml, remote: "https://example.test/acme/check.git" });
			const declined = session(repo, false);
			const text = await declined.hooks();
			expect(declined.shown).toEqual([expect.stringContaining(shownText)]);
			expect(text).toContain(APPROVAL_DECLINED_NOTE);
			expect(text).not.toContain("echo a");
			await declined.manage("hooks");
			expect(declined.shown).toHaveLength(2);
			expect(declined.reports.at(-1)).toMatch(/approval/);

			const approved = session(repo, true);
			expect(await approved.hooks()).toContain('"requiresApproval": false');
			await approved.manage("hooks");
			expect(approved.shown).toHaveLength(1);
		}, 60_000);
	});

	test("showHooks reports pending vs approved hooks without bodies", async () => {
		if (!(await hasWt(root))) return;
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
		if (!(await hasWt(root))) return;
		const bare = join(root, `bare-${Math.random().toString(36).slice(2)}.git`);
		await Bun.$`git init -q --bare -b main ${bare}`.quiet();
		const repo = await makeRepo({ remote: bare });
		await Bun.$`git -C ${repo} push -q -u origin main`.quiet();
		await Bun.$`git -C ${repo} commit -q --allow-empty -m local`.quiet();
		const entries = await listWorktrees({ cwd: repo });
		expect(entries.find(e => e.branch === "main")?.remote).toMatchObject({ name: "origin", ahead: 1, behind: 0 });
	}, 30_000);

	test("listWorktrees gives the same rows whichever [list] json-schema the user config selects", async () => {
		if (!(await hasWt(root))) return;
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

		const options = { cwd: repo, branches: true, remotes: true };
		const v1 = (await listWith("1", options)).map(listedFields);
		const v2 = (await listWith("2", options)).map(listedFields);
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

describe("every git and worktrunk state lists and renders (live wt)", () => {
	// Each case builds one real repository state in a throwaway root and lists it with the real worktrunk binary under
	// both JSON schemas, with and without --branches --remotes; the widget, the tool result, the summary, the picker
	// and completion then render what was parsed. Skipped without the binary, never faked.
	let root: string;
	let isolation: IsolatedWorktrunkConfig;
	let restoreGit: () => void;
	let made = 0;
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "wt-ext-matrix-"));
		isolation = isolateWorktrunkConfig(join(root, "config"));
		const gitConfig = join(root, "gitconfig");
		await Bun.write(
			gitConfig,
			"[user]\n\tname = Test\n\temail = test@example.test\n[advice]\n\tdetachedHead = false\n" +
				'[protocol "file"]\n\tallow = always\n',
		);
		// These git commands and worktrunk's own read only this git config, never the user's global or system one.
		restoreGit = setEnv({ GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" });
	});
	afterAll(async () => {
		restoreGit();
		isolation.restore();
		await rm(root, { recursive: true, force: true, maxRetries: 5 });
	}, 60_000);

	async function git(cwd: string, args: string[], check = true): Promise<void> {
		const proc = Bun.spawn(["git", ...args], { cwd, env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
		const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
		if (check && code !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${stderr}`);
	}

	async function freshDir(): Promise<string> {
		const dir = join(root, `case-${++made}`);
		await mkdir(dir, { recursive: true });
		return dir;
	}

	async function commit(dir: string, file: string, message: string): Promise<void> {
		await Bun.write(join(dir, file), `${message}\n`);
		await git(dir, ["add", file]);
		await git(dir, ["commit", "-q", "-m", message]);
	}

	/** A repository on `branch` (default `main`) with one commit, unless `commit` is false. */
	async function repo(options: { branch?: string; commit?: boolean } = {}): Promise<string> {
		const dir = join(await freshDir(), "repo");
		await git(root, ["init", "-q", "-b", options.branch ?? "main", dir]);
		if (options.commit !== false) await commit(dir, "a.txt", "init");
		return dir;
	}

	/** A repository with a linked worktree on `branch` beside it (detached when `branch` is undefined). */
	async function withWorktree(branch: string | undefined): Promise<{ main: string; linked: string }> {
		const main = await repo();
		const linked = join(dirname(main), branch ?? "detached");
		await git(main, ["worktree", "add", "-q", ...(branch ? ["-b", branch] : ["--detach"]), linked]);
		return { main, linked };
	}

	/** On `main`, which conflicts with `other` in `a.txt`. */
	async function conflicting(): Promise<string> {
		const dir = await repo();
		await git(dir, ["checkout", "-q", "-b", "other"]);
		await commit(dir, "a.txt", "theirs");
		await git(dir, ["checkout", "-q", "main"]);
		await commit(dir, "a.txt", "ours");
		return dir;
	}

	/** `<project>/.bare` (a bare clone) with `.git` pointing at it and worktrees `<project>/main`, `<project>/feat`. */
	async function bareWithWorktrees(): Promise<string> {
		const source = await repo();
		const project = join(await freshDir(), "project");
		await git(root, ["clone", "-q", "--bare", source, join(project, ".bare")]);
		await Bun.write(join(project, ".git"), "gitdir: ./.bare\n");
		await git(project, ["worktree", "add", "-q", join(project, "main"), "main"]);
		await git(project, ["worktree", "add", "-q", "-b", "feat", join(project, "feat")]);
		return project;
	}

	/**
	 * A clone of `origin` (whose HEAD is `head`) checked out on `checkout`, after `seed` pushed `pushed`. Returns the
	 * clone and the seed repository.
	 */
	async function cloned(head: string, pushed: string[], checkout: string): Promise<{ clone: string; seed: string }> {
		const origin = join(await freshDir(), "origin.git");
		await git(root, ["init", "-q", "--bare", "-b", head, origin]);
		const seed = await repo({ branch: pushed[0] });
		for (const branch of pushed.slice(1)) await git(seed, ["branch", branch]);
		await git(seed, ["remote", "add", "origin", origin]);
		await git(seed, ["push", "-q", "origin", ...pushed]);
		const clone = join(dirname(origin), "clone");
		await git(root, ["clone", "-q", "-b", checkout, origin, clone]);
		return { clone, seed };
	}

	interface ListedCase {
		name: string;
		/** Builds the state; returns the directory the session runs in. */
		setup: () => Promise<string>;
		/** `wt list` rows (see `rowLabel`), in any order. */
		rows: string[];
		/** `wt list --branches --remotes` rows; default `rows`. */
		allRows?: string[];
	}

	const listed: ListedCase[] = [
		{ name: "unborn HEAD (no commits)", setup: () => repo({ commit: false }), rows: ["main*"] },
		{
			name: "unborn HEAD with untracked files",
			setup: async () => {
				const dir = await repo({ commit: false });
				await Bun.write(join(dir, "untracked.txt"), "x\n");
				return dir;
			},
			rows: ["main*"],
		},
		{ name: "one commit, no other worktrees or branches", setup: () => repo(), rows: ["main*"] },
		{
			name: "local branches without worktrees",
			setup: async () => {
				const dir = await repo();
				await git(dir, ["branch", "feat-a"]);
				await git(dir, ["branch", "feat-b"]);
				return dir;
			},
			rows: ["main*"],
			allRows: ["main*", "feat-a[b]", "feat-b[b]"],
		},
		{
			name: "several worktrees",
			setup: async () => {
				const { main } = await withWorktree("w1");
				await git(main, ["worktree", "add", "-q", "-b", "w2", join(dirname(main), "w2")]);
				return main;
			},
			rows: ["main*", "w1", "w2"],
		},
		{
			name: "a worktree whose directory was deleted (prunable)",
			setup: async () => {
				const { main, linked } = await withWorktree("gone");
				await rm(linked, { recursive: true, force: true });
				return main;
			},
			rows: ["main*", "gone"],
		},
		{
			name: "a locked worktree",
			setup: async () => {
				const { main, linked } = await withWorktree("locked");
				await git(main, ["worktree", "lock", "--reason", "test", linked]);
				return main;
			},
			rows: ["main*", "locked"],
		},
		{
			name: "detached HEAD in the main worktree",
			setup: async () => {
				const dir = await repo();
				await commit(dir, "b.txt", "second");
				await git(dir, ["checkout", "-q", "--detach", "HEAD~1"]);
				return dir;
			},
			rows: ["(detached)*"],
			allRows: ["(detached)*", "main[b]"],
		},
		{
			name: "detached HEAD in a linked worktree",
			setup: async () => (await withWorktree(undefined)).main,
			rows: ["main*", "(detached)"],
		},
		{
			name: "cwd in a detached linked worktree",
			setup: async () => (await withWorktree(undefined)).linked,
			rows: ["(detached)*", "main"],
		},
		{
			name: "modified, staged and untracked changes",
			setup: async () => {
				const dir = await repo();
				await Bun.write(join(dir, "a.txt"), "changed\n");
				await Bun.write(join(dir, "staged.txt"), "s\n");
				await git(dir, ["add", "staged.txt"]);
				await Bun.write(join(dir, "untracked.txt"), "u\n");
				return dir;
			},
			rows: ["main*"],
		},
		{
			name: "mid-merge with a conflict",
			setup: async () => {
				const dir = await conflicting();
				await git(dir, ["merge", "other"], false);
				return dir;
			},
			rows: ["main*"],
			allRows: ["main*", "other[b]"],
		},
		{
			name: "mid-rebase with a conflict",
			setup: async () => {
				const dir = await conflicting();
				await git(dir, ["rebase", "other"], false);
				return dir;
			},
			rows: ["main*"],
			allRows: ["main*", "other[b]"],
		},
		{
			// Older versions (0.44) print nothing at all here, even with --branches.
			name: "bare repository without worktrees",
			setup: async () => {
				const source = await repo();
				const bare = join(await freshDir(), "repo.git");
				await git(root, ["clone", "-q", "--bare", source, bare]);
				return bare;
			},
			rows: [],
			allRows: ["main[b]"],
		},
		{
			name: "bare repository + worktrees, cwd in the project root",
			setup: bareWithWorktrees,
			rows: ["main", "feat"],
		},
		{
			name: "bare repository + worktrees, cwd in the bare directory",
			setup: async () => join(await bareWithWorktrees(), ".bare"),
			rows: ["main", "feat"],
		},
		{
			name: "bare repository + worktrees, cwd in a linked worktree",
			setup: async () => join(await bareWithWorktrees(), "feat"),
			rows: ["feat*", "main"],
		},
		{
			name: "inside a submodule",
			setup: async () => {
				const source = await repo();
				const superproject = await repo();
				await git(superproject, ["submodule", "add", "-q", source, "sub"]);
				await git(superproject, ["commit", "-q", "-m", "add sub"]);
				return join(superproject, "sub");
			},
			rows: ["main*"],
		},
		{
			name: "nested repository, cwd in the inner one",
			setup: async () => {
				const inner = join(await repo(), "inner");
				await git(root, ["init", "-q", "-b", "inner-main", inner]);
				await commit(inner, "x.txt", "inner");
				return inner;
			},
			rows: ["inner-main*"],
		},
		{
			name: "cwd in a subdirectory",
			setup: async () => {
				const dir = join(await repo(), "deep", "er");
				await mkdir(dir, { recursive: true });
				return dir;
			},
			rows: ["main*"],
		},
		{
			name: "cwd in a linked worktree",
			setup: async () => (await withWorktree("linked")).linked,
			rows: ["linked*", "main"],
		},
		{ name: "cwd inside .git", setup: async () => join(await repo(), ".git"), rows: ["main"] },
		{
			name: "remotes: an upstream ahead, no upstream, a gone upstream and a remote-only branch",
			setup: async () => {
				const { clone, seed } = await cloned("main", ["main", "remote-only", "gone-up"], "main");
				await git(clone, ["branch", "gone-up", "origin/gone-up"]);
				await git(clone, ["branch", "no-upstream"]);
				await git(seed, ["push", "-q", "origin", "--delete", "gone-up"]);
				await git(clone, ["fetch", "-q", "--prune"]);
				await commit(clone, "z.txt", "local");
				return clone;
			},
			rows: ["main*"],
			allRows: ["main*", "gone-up[b]", "no-upstream[b]", "origin/remote-only[b]"],
		},
		{
			name: "default branch not named main",
			setup: async () => {
				const dir = await repo({ branch: "trunk" });
				await git(dir, ["branch", "side"]);
				return dir;
			},
			rows: ["trunk*"],
			allRows: ["trunk*", "side[b]"],
		},
		{
			name: "no resolvable default branch (origin's HEAD names a branch that does not exist)",
			setup: async () => {
				const { clone } = await cloned("zeta", ["alpha", "beta"], "beta");
				await git(clone, ["remote", "set-head", "origin", "-d"], false);
				await git(clone, ["branch", "gamma"]);
				return clone;
			},
			rows: ["beta*"],
			allRows: ["beta*", "gamma[b]", "origin/alpha[b]"],
		},
	];

	test.each(listed)(
		"$name",
		async ({ setup, rows, allRows }) => {
			if (!(await hasWt(root))) return;
			const cwd = await setup();
			const state = await loadWidgetState(cwd);
			if (state?.kind !== "entries") throw new Error(`expected listed worktrees, got ${JSON.stringify(state)}`);
			expect(state.entries.map(rowLabel).toSorted()).toEqual(rows.toSorted());
			expectRendered(state.entries);
			for (const options of [{ cwd }, { cwd, branches: true, remotes: true }]) {
				const v1 = await listWith("1", options);
				const v2 = await listWith("2", options);
				expect(v1.map(rowLabel).toSorted()).toEqual((options.branches ? (allRows ?? rows) : rows).toSorted());
				expect(v2.map(listedFields)).toEqual(v1.map(listedFields));
				expectRendered(v1);
				expectRendered(v2);
			}
		},
		60_000,
	);

	test("state-specific values survive parsing: unborn, detached, prunable, dirty, upstream", async () => {
		if (!(await hasWt(root))) return;
		for (const schema of ["1", "2"] as const) {
			const [unborn] = await listWith(schema, { cwd: await repo({ commit: false }) });
			expect(unborn?.commit).toEqual({ sha: "", short_sha: "", message: "", timestamp: 0 });

			const { linked } = await withWorktree(undefined);
			const detached = (await listWith(schema, { cwd: linked })).find(e => e.is_current);
			expect(detached).toMatchObject({ kind: "worktree", branch: "", path: expect.stringContaining("detached") });

			const pruned = await withWorktree("gone");
			await rm(pruned.linked, { recursive: true, force: true });
			const gone = (await listWith(schema, { cwd: pruned.main })).find(e => e.branch === "gone");
			expect(gone).toMatchObject({ kind: "worktree", commit: { message: "", timestamp: 0 }, symbols: "⊟" });
			expect(gone?.kind === "worktree" && gone.working_tree).toBeFalsy();

			const dirty = await repo();
			await Bun.write(join(dirty, "a.txt"), "changed\n");
			await Bun.write(join(dirty, "untracked.txt"), "u\n");
			const [row] = await listWith(schema, { cwd: dirty });
			expect(row?.kind === "worktree" && row.working_tree).toMatchObject({ modified: true, untracked: true });
			expect(widgetLines({ kind: "entries", entries: row ? [row] : [] }, "full")[0]).toContain("1 dirty");
		}
	}, 60_000);

	test.each([
		["not a git repository", true],
		["an empty directory", false],
	])("%s: the widget is hidden, and listing says it is not a git repository", async (_name, withFile) => {
		if (!(await hasWt(root))) return;
		const cwd = await freshDir();
		if (withFile) await Bun.write(join(cwd, "notes.txt"), "x\n");
		expect(await loadWidgetState(cwd)).toBeUndefined();
		const err = await listWorktrees({ cwd }).catch(e => e);
		expect(isNotGitRepositoryError(err)).toBe(true);
		expect(String(err)).toContain("not a git repository");
	});

	test("the session's worktree directory was deleted: the widget names the missing directory", async () => {
		if (!(await hasWt(root))) return;
		const { linked } = await withWorktree("removed");
		await rm(linked, { recursive: true, force: true });
		const state = await loadWidgetState(linked);
		expect(state).toEqual({
			kind: "error",
			message: `wt list --format=json failed: directory ${linked} does not exist`,
		});
		if (state?.kind === "error") {
			expect(statusText(state)).toBe(`worktrunk: ${state.message}`);
			expect(widgetLines(state, "full")).toEqual(["wt · list failed", `  ${state.message}`]);
		}
	});

	test("[list] settings in the user config and WORKTRUNK_LIST__* variables that change the output", async () => {
		if (!(await hasWt(root))) return;
		const { clone, seed } = await cloned("main", ["main", "remote-only"], "main");
		await git(clone, ["branch", "lonely"]);
		await git(seed, ["commit", "-q", "--allow-empty", "-m", "ahead"]);
		await git(seed, ["push", "-q", "origin", "main"]);
		await git(clone, ["fetch", "-q"]);
		const everything = ["main*", "lonely[b]", "origin/remote-only[b]"].toSorted();
		const configPath = process.env.WORKTRUNK_CONFIG_PATH as string;
		const listedWith = async (config: string, env: Record<string, string> = {}): Promise<WtListEntry[]> => {
			await Bun.write(configPath, config);
			const restore = setEnv(env);
			try {
				const state = await loadWidgetState(clone);
				if (state?.kind !== "entries") throw new Error(`expected listed worktrees, got ${JSON.stringify(state)}`);
				expectRendered(state.entries);
				return state.entries;
			} finally {
				restore();
			}
		};
		try {
			for (const schema of ["1", "2"]) {
				const config = `[list]\njson-schema = ${schema}\nfull = true\nbranches = true\nremotes = true\n`;
				const entries = await listedWith(config);
				expect(entries.map(rowLabel).toSorted()).toEqual(everything);
				expect(entries.find(e => e.is_current)?.remote).toMatchObject({ name: "origin", behind: 1 });
				const columns = await listedWith(
					`[list]\njson-schema = ${schema}\ncolumns = ["branch"]\nbranches = true\n`,
				);
				expect(columns.map(rowLabel).toSorted()).toEqual(["main*", "lonely[b]"].toSorted());
				// A 1ms budget for the whole collect phase: worktrunk returns the rows with what it could not determine.
				const timed = await listedWith(`[list]\njson-schema = ${schema}\ntimeout-ms = 1\n`);
				expect(timed.map(rowLabel)).toEqual(["main*"]);
			}
			const fromEnv = await listedWith("", {
				WORKTRUNK_LIST__JSON_SCHEMA: "2",
				WORKTRUNK_LIST__BRANCHES: "true",
				WORKTRUNK_LIST__REMOTES: "true",
			});
			expect(fromEnv.map(rowLabel).toSorted()).toEqual(everything);
		} finally {
			await rm(configPath, { force: true });
		}
	}, 60_000);
});

describe("misbehaving wt output reaches the widget as one error line, never a crash", () => {
	// A stand-in `git-wt` script prints what a broken, crashed or future worktrunk could: output the real binary
	// cannot be made to produce. POSIX shell scripts, so not run on Windows.
	const posix = process.platform !== "win32";
	let root: string;
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "wt-ext-stub-"));
	});
	afterAll(async () => {
		await rm(root, { recursive: true, force: true, maxRetries: 5 });
	});

	/** Make a `git-wt` script running `body` the only program on PATH; the returned function restores PATH. */
	async function stubWt(body: string): Promise<() => void> {
		const dir = await mkdtemp(join(root, "bin-"));
		const script = join(dir, "git-wt");
		await Bun.write(script, `#!/bin/sh\n${body}\n`);
		await chmod(script, 0o755);
		return setEnv({ PATH: dir });
	}

	async function stateWith(body: string, cwd = root, timeoutMs?: number): Promise<WidgetState | undefined> {
		const restore = await stubWt(body);
		try {
			return await loadWidgetState(cwd, timeoutMs);
		} finally {
			restore();
		}
	}

	/** An error state is the status line's one line, and in the box one error row under its header, at every detail. */
	function expectErrorLine(state: WidgetState | undefined, message: RegExp): void {
		if (state?.kind !== "error") throw new Error(`expected an error state, got ${JSON.stringify(state)}`);
		expect(state.message).toMatch(message);
		expect(statusText(state)).toStartWith("worktrunk: ");
		expect(statusText(state)).toMatch(message);
		for (const detail of ["compact", "full"] as const) {
			const lines = widgetLines(state, detail);
			expect(lines).toHaveLength(2);
			expect(lines[1]).toMatch(message);
		}
	}

	test.each([
		["exits non-zero", "printf 'boom\\n' >&2; exit 3", /exited with code 3: boom/],
		["prints text that is not JSON", "printf 'thread main panicked\\n'", /non-JSON output: thread main panicked/],
		["prints null", "printf 'null'", /neither a schema 1 array nor a schema 2 envelope/],
		["prints {}", "printf '{}'", /neither a schema 1 array nor a schema 2 envelope/],
		["prints a JSON string", "printf '\"main\"'", /neither a schema 1 array nor a schema 2 envelope/],
		["prints a number", "printf '42'", /neither a schema 1 array nor a schema 2 envelope/],
		["prints an unknown schema", 'printf \'{"schema":3,"items":[]}\'', /unsupported JSON envelope \(schema 3\)/],
		["prints a schema 2 envelope without items", 'printf \'{"schema":2,"items":{}}\'', /without an items array/],
		["prints a row that is not an object", "printf '[1]'", /row 0 is not an object: 1/],
	])("%s", async (_name, body, message) => {
		if (!posix) return;
		expectErrorLine(await stateWith(body), message);
	});

	test("hangs: the widget reports the timeout", async () => {
		if (!posix) return;
		expectErrorLine(await stateWith("exec /bin/sleep 10", root, 300), /timed out after 300ms/);
	});

	test("prints nothing and exits 0: an empty list", async () => {
		if (!posix) return;
		const state = await stateWith("exit 0");
		expect(state).toEqual({ kind: "entries", entries: [] });
		if (state?.kind === "entries") expectRendered(state.entries);
	});

	test.each([
		["0.44", '"branch_deleted":true', true],
		["0.44", '"branch_deleted":false', false],
		["0.72 and later", '"branch_outcome":"deleted"', true],
		["0.72 and later", '"branch_outcome":"retained_unmerged"', false],
	])("remove reads whether the branch went from worktrunk %s: %s", async (_version, field, deleted) => {
		if (!posix) return;
		const restore = await stubWt(`printf '[{"kind":"worktree","branch":"b","path":"/r/b",${field}}]'`);
		try {
			expect(await removeWorktrees(["b"], { cwd: root })).toMatchObject([{ branch: "b", branch_deleted: deleted }]);
		} finally {
			restore();
		}
	});

	test.each([
		["schema 1", '[{"kind":"worktree","branch":null,"path":null,"commit":null,"symbols":null,"is_current":true}]'],
		[
			"schema 2",
			'{"schema":2,"items":[{"branch":null,"head":null,"worktree":{"path":null,"current":true,"changes":null},' +
				'"default_branch":null,"upstream":null,"display":null}]}',
		],
	])("%s rows of nothing but nulls list as one detached worktree", async (_name, json) => {
		if (!posix) return;
		const state = await stateWith(`printf '%s' '${json}'`);
		if (state?.kind !== "entries") throw new Error(`expected listed worktrees, got ${JSON.stringify(state)}`);
		expect(state.entries.map(rowLabel)).toEqual(["(detached)*"]);
		expectRendered(state.entries);
	});

	test("no wt or git-wt on PATH: the widget says so", async () => {
		if (!posix) return;
		const restore = setEnv({ PATH: await mkdtemp(join(root, "empty-")) });
		try {
			expectErrorLine(await loadWidgetState(root), /executable not found on PATH/);
		} finally {
			restore();
		}
	});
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

	// Captured from worktrunk 0.71.0 with `[list] json-schema = 1` (paths shortened).
	test("fills what schema 1 leaves null or out: detached HEAD, prunable worktree, failed status checks", () => {
		const detached = {
			branch: null,
			path: "/tmp/r",
			kind: "worktree",
			commit: { sha: "67c535f", short_sha: "67c535f", message: "init", timestamp: 1797028026 },
			working_tree: {
				staged: false,
				modified: false,
				untracked: false,
				renamed: false,
				deleted: false,
				diff: { added: 0, deleted: 0 },
			},
			main_state: "is_main",
			worktree: { state: "branch_worktree_mismatch", detached: true },
			is_main: true,
			is_current: true,
			is_previous: false,
			symbols: "^⚑",
		};
		const prunable = {
			branch: "gone",
			path: "/tmp/gone",
			kind: "worktree",
			commit: { sha: "67c535f", short_sha: "67c535f", message: "", timestamp: 0 },
			worktree: { state: "prunable", reason: "gitdir file points to non-existent location", detached: false },
			is_main: false,
			is_current: false,
			is_previous: false,
			symbols: "⊟",
		};
		// `wt list` warned "4 tasks failed" (the worktree's gitdir was gone): no symbols, main_state or working_tree.
		const failedChecks = {
			branch: "codex/zoom",
			path: "/tmp/zoom",
			kind: "worktree",
			commit: { sha: "d13c89b", short_sha: "d13c89b", message: "feat: zoom", timestamp: 1776018063 },
			main: { ahead: 0, behind: 2, diff: { added: 0, deleted: 0 } },
			worktree: { state: "branch_worktree_mismatch", detached: false },
			is_main: false,
			is_current: false,
			is_previous: false,
		};
		const [d, p, f] = parseListOutput([detached, prunable, failedChecks]);
		expect(d).toMatchObject({
			branch: "",
			symbols: "^⚑",
			worktree: { state: "branch_worktree_mismatch", detached: true },
		});
		expect(p).toEqual({
			kind: "worktree",
			branch: "gone",
			path: "/tmp/gone",
			commit: { sha: "67c535f", short_sha: "67c535f", message: "", timestamp: 0 },
			main_state: "",
			worktree: { state: "prunable", detached: false },
			is_main: false,
			is_current: false,
			is_previous: false,
			symbols: "⊟",
		});
		expect(f).toMatchObject({ branch: "codex/zoom", main_state: "", symbols: "", main: { ahead: 0, behind: 2 } });
		expect(f?.kind === "worktree" && f.working_tree).toBeUndefined();
	});

	// Captured from worktrunk 0.71.0 with `[list] json-schema = 2`: a prunable worktree and an unborn branch.
	test("fills what schema 2 leaves null: a prunable worktree's head and counts, an unborn branch's head", () => {
		const prunable = {
			branch: "gone",
			head: { sha: "67c535f", short_sha: "67c535f", subject: null, committed_at: null },
			worktree: {
				path: "/tmp/gone",
				main: false,
				current: false,
				previous: false,
				detached: false,
				prunable: { reason: "gitdir file points to non-existent location" },
				branch_mismatch: true,
				duplicate_branch: false,
				operation: null,
				changes: null,
			},
			default_branch: {
				ahead: null,
				behind: null,
				diff: null,
				orphan: null,
				integration: null,
				merge_conflicts: null,
			},
			upstream: null,
			display: { symbols: "⊟", statusline: "gone  ⊟" },
		};
		const unborn = {
			branch: "main",
			head: null,
			worktree: { path: "/tmp/r", main: true, current: true, previous: false, detached: false, changes: null },
			upstream: null,
			display: { state: "is_main", symbols: "^" },
		};
		expect(parseListOutput({ schema: 2, items: [prunable, unborn] })).toEqual([
			{
				kind: "worktree",
				branch: "gone",
				path: "/tmp/gone",
				commit: { sha: "67c535f", short_sha: "67c535f", message: "", timestamp: 0 },
				main_state: "",
				worktree: { detached: false },
				is_main: false,
				is_current: false,
				is_previous: false,
				statusline: "gone  ⊟",
				symbols: "⊟",
			},
			{
				kind: "worktree",
				branch: "main",
				path: "/tmp/r",
				commit: { sha: "", short_sha: "", message: "", timestamp: 0 },
				main_state: "is_main",
				worktree: { detached: false },
				is_main: true,
				is_current: true,
				is_previous: false,
				symbols: "^",
			},
		]);
	});

	test.each([
		[{ schema: 3, items: [] }, "schema 3"],
		[{ schema: 2, items: null }, "schema 2 envelope without an items array"],
		[{ schema: 2 }, "schema 2 envelope without an items array"],
		[{ worktrees: [] }, "neither"],
		[{}, "neither"],
		[null, "neither"],
		["main", "neither"],
		[42, "neither"],
		[[mainEntry, null], "row 1 is not an object: null"],
		[["main"], 'row 0 is not an object: "main"'],
		[{ schema: 2, items: [[]] }, "row 0 is not an object: []"],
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

describe("binary resolution", () => {
	test("Windows Terminal's wt.exe alias is never taken for worktrunk", () => {
		expect(isWindowsTerminal("C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe")).toBe(true);
		expect(isWindowsTerminal("C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\WT.EXE")).toBe(true);
		expect(isWindowsTerminal("C:\\Users\\me\\.cargo\\bin\\wt.exe")).toBe(false);
		expect(isWindowsTerminal("/usr/local/bin/wt")).toBe(false);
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
		"  echo done",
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
			expected: 3,
			commands: [
				{ label: "pre-start setup", command: "bun install\necho done" },
				{ label: "pre-merge check", command: "true" },
				{ label: "alias hello", command: "echo hello" },
			],
		});
		expect(parseApprovalPrompt("○ All commands already approved\r\n")).toBeUndefined();
	});

	test("parseApprovalPrompt reads worktrunk 0.76's review header, and a blank line inside the last command", () => {
		const prompt = [
			"Review \u001b[1m2\u001b[22m commands for \u001b[1mdemo\u001b[22m:",
			"○ pre-start:",
			"  true",
			"○ pre-merge check:",
			"  echo a",
			"  ",
			"  echo b",
			"",
			"❯ Allow and remember? [y/N] ",
		].join("\r\n");
		expect(parseApprovalPrompt(prompt)).toEqual({
			project: "demo",
			expected: 2,
			commands: [
				{ label: "pre-start", command: "true" },
				{ label: "pre-merge check", command: "echo a\n\necho b" },
			],
		});
	});

	test("parseApprovalPrompt reports fewer commands than announced when the list breaks off", () => {
		const prompt = [
			"▲ demo needs approval to execute 2 commands:",
			"○ pre-start setup:",
			"  bun install",
			"",
			"  echo hidden",
			"○ pre-merge check:",
			"  true",
			"",
			"❯ Allow and remember? [y/N] ",
		].join("\r\n");
		const parsed = parseApprovalPrompt(prompt);
		expect(parsed?.expected).toBe(2);
		// The list stops at the blank line, so the second command is never shown: approval must refuse this.
		expect(parsed?.commands.length).toBeLessThan(parsed?.expected ?? 0);
	});

	test("needsApproval filters by hook type", () => {
		const hooks = parseHookShow(SAMPLE);
		expect(needsApproval(hooks, ACTION_HOOKS.merge).map(h => h.hook)).toEqual(["pre-merge"]);
		expect(needsApproval(hooks, ACTION_HOOKS.remove)).toEqual([]);
	});
});
