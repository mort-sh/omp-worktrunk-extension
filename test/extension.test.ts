import { describe, expect, test } from "bun:test";
import {
	createLatestWins,
	errorMessage,
	formatSwitchNotification,
	NOTIFY_WIDTH,
	parseWtManageArgs,
	subcommandCompletions,
	WT_MANAGE_HELP,
	WT_MANAGE_USAGE,
	WT_UI_HELP,
	wtUiHelpNotice,
} from "../src/extension";
import { renderWorktreeLines } from "../src/render";
import { WtError } from "../src/wt/runner";
import type { WtListEntry } from "../src/wt/types";

describe("parseWtManageArgs", () => {
	test("no subcommand, help, or an unknown subcommand shows help", () => {
		expect(parseWtManageArgs("")).toEqual({ kind: "help" });
		expect(parseWtManageArgs("help")).toEqual({ kind: "help" });
		expect(parseWtManageArgs("frobnicate")).toEqual({ kind: "help" });
	});

	test("switch takes the branch after flags, not the flag itself", () => {
		expect(parseWtManageArgs("switch --create foo")).toEqual({
			kind: "switch",
			branch: "foo",
			create: true,
			base: undefined,
		});
		expect(parseWtManageArgs("switch foo --create --base main")).toEqual({
			kind: "switch",
			branch: "foo",
			create: true,
			base: "main",
		});
		expect(parseWtManageArgs("switch --base=main foo")).toEqual({
			kind: "switch",
			branch: "foo",
			create: false,
			base: "main",
		});
	});

	test("switch without a branch is a usage error", () => {
		const usage = { kind: "usage" as const, message: `Usage: ${WT_MANAGE_USAGE.switch}` };
		expect(parseWtManageArgs("switch")).toEqual(usage);
		expect(parseWtManageArgs("switch --create")).toEqual(usage);
		expect(parseWtManageArgs("switch --base main")).toEqual(usage);
	});

	test("switch with --base but no value, or two branches, is a usage error", () => {
		expect(parseWtManageArgs("switch foo --base").kind).toBe("usage");
		expect(parseWtManageArgs("switch foo bar").kind).toBe("usage");
	});

	test("remove collects every branch and its flags", () => {
		expect(parseWtManageArgs("remove a --force b --no-delete-branch")).toEqual({
			kind: "remove",
			branches: ["a", "b"],
			force: true,
			forceDelete: false,
			keepBranch: true,
		});
	});

	test("remove without a branch is a usage error", () => {
		const usage = { kind: "usage" as const, message: `Usage: ${WT_MANAGE_USAGE.remove}` };
		expect(parseWtManageArgs("remove")).toEqual(usage);
		expect(parseWtManageArgs("remove --force")).toEqual(usage);
	});

	test("unknown flags are usage errors instead of being ignored", () => {
		expect(parseWtManageArgs("remove a --yes")).toEqual({
			kind: "usage",
			message: `Usage: ${WT_MANAGE_USAGE.remove}`,
		});
		expect(parseWtManageArgs("list --frob").kind).toBe("usage");
		expect(parseWtManageArgs("merge --base main").kind).toBe("usage");
		expect(parseWtManageArgs("switch foo --force").kind).toBe("usage");
	});

	test("merge has an optional target", () => {
		expect(parseWtManageArgs("merge")).toEqual({
			kind: "merge",
			target: undefined,
			noSquash: false,
			noRemove: false,
		});
		expect(parseWtManageArgs("merge main --no-squash --no-remove")).toEqual({
			kind: "merge",
			target: "main",
			noSquash: true,
			noRemove: true,
		});
		expect(parseWtManageArgs("merge a b").kind).toBe("usage");
	});

	test("list and status", () => {
		expect(parseWtManageArgs("list --branches")).toEqual({ kind: "list", branches: true, remotes: false });
		expect(parseWtManageArgs("status")).toEqual({ kind: "status" });
		expect(parseWtManageArgs("status extra").kind).toBe("usage");
	});

	test("the help text lists every usage line", () => {
		for (const line of Object.values(WT_MANAGE_USAGE)) expect(WT_MANAGE_HELP).toContain(line);
	});
});

describe("formatSwitchNotification", () => {
	test("created names the base and suggests /move", () => {
		const text = formatSwitchNotification({
			action: "created",
			branch: "feat",
			path: "C:/r.feat",
			created_branch: true,
			base_branch: "main",
		});
		expect(text).toStartWith("Created worktree 'feat' from 'main'");
		expect(text).toContain("/move C:/r.feat");
	});

	test("existing says Switched and suggests /move", () => {
		const text = formatSwitchNotification({ action: "existing", branch: "feat", path: "C:/r.feat" });
		expect(text).toStartWith("Switched to worktree 'feat'");
		expect(text).toContain("/move C:/r.feat");
	});

	test("already_at does not suggest /move", () => {
		const text = formatSwitchNotification({ action: "already_at", branch: "feat", path: "C:/r.feat" });
		expect(text).toStartWith("Already at worktree 'feat'");
		expect(text).not.toContain("/move");
	});
});

describe("subcommandCompletions", () => {
	const complete = subcommandCompletions(["detail", "position", "status", "help"]);

	test("an empty prefix offers everything", () => {
		expect(complete("").map(c => c.value)).toEqual(["detail", "position", "status", "help"]);
	});

	test("a prefix filters", () => {
		expect(complete("he")).toEqual([{ label: "help", value: "help" }]);
	});
});

describe("errorMessage", () => {
	test("uses the message of any Error, WtError included", () => {
		expect(errorMessage(new WtError("boom", "nonzero_exit"))).toBe("boom");
		expect(errorMessage(new Error("bad"))).toBe("bad");
		expect(errorMessage("plain")).toBe("plain");
	});
});

describe("createLatestWins", () => {
	function deferred<T>() {
		let resolve!: (value: T) => void;
		const promise = new Promise<T>(r => {
			resolve = r;
		});
		return { promise, resolve };
	}

	test("a slow earlier load does not overwrite a newer result", async () => {
		const run = createLatestWins();
		const applied: string[] = [];
		const slow = deferred<string>();
		const fast = deferred<string>();
		const first = run(
			() => slow.promise,
			v => applied.push(v),
		);
		const second = run(
			() => fast.promise,
			v => applied.push(v),
		);
		fast.resolve("new");
		await second;
		slow.resolve("old");
		await first;
		expect(applied).toEqual(["new"]);
	});

	test("in-order completions all apply", async () => {
		const run = createLatestWins();
		const applied: number[] = [];
		await run(
			async () => 1,
			v => applied.push(v),
		);
		await run(
			async () => 2,
			v => applied.push(v),
		);
		expect(applied).toEqual([1, 2]);
	});

	test("an earlier load still applies when the later one has not finished", async () => {
		const run = createLatestWins();
		const applied: string[] = [];
		const earlier = deferred<string>();
		const later = deferred<string>();
		const pendingEarlier = run(
			() => earlier.promise,
			v => applied.push(v),
		);
		const pendingLater = run(
			() => later.promise,
			v => applied.push(v),
		);
		earlier.resolve("earlier");
		await pendingEarlier;
		later.resolve("later");
		await pendingLater;
		expect(applied).toEqual(["earlier", "later"]);
	});

	test("a failed load rejects and applies nothing", async () => {
		const run = createLatestWins();
		const applied: string[] = [];
		await expect(
			run(
				() => Promise.reject(new Error("wt missing")),
				v => applied.push(v),
			),
		).rejects.toThrow("wt missing");
		expect(applied).toEqual([]);
	});
});

describe("/wt-ui help and unknown subcommands", () => {
	test("help is informational", () => {
		expect(wtUiHelpNotice("help")).toEqual({ text: WT_UI_HELP, level: "info" });
	});

	test("an unknown subcommand is an error that names it and still shows the help", () => {
		const notice = wtUiHelpNotice("foo");
		expect(notice.level).toBe("error");
		expect(notice.text).toContain("Unknown /wt-ui subcommand 'foo'");
		expect(notice.text).toContain(WT_UI_HELP);
	});
});

describe("/wt-manage list width", () => {
	test("a very long worktree path is never truncated", () => {
		const path = `C:/${"deep/".repeat(80)}repo`;
		const entry: WtListEntry = {
			kind: "worktree",
			branch: "feat",
			path,
			commit: { sha: "1318ea5", short_sha: "1318ea5", message: "x", timestamp: 0 },
			main_state: "ahead",
			worktree: { detached: false },
			is_main: false,
			is_current: true,
			is_previous: false,
			symbols: "",
		};
		const lines = renderWorktreeLines([entry], NOTIFY_WIDTH, undefined, { showPath: true, headerRule: false });
		expect(lines[1]?.endsWith(path)).toBe(true);
	});
});
