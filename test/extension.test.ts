import { describe, expect, test } from "bun:test";
import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import {
	APPROVAL_CONFIRM_TITLE,
	approvalConfirmMessage,
	buildPickerActionItems,
	buildWorktreePickerItems,
	createLatestWins,
	createWidgetSeat,
	detailSetText,
	errorMessage,
	formatSessionRemovedNotice,
	formatSwitchNotification,
	HOOKS_APPROVAL_NOTE,
	homeRelative,
	hookApprovalConfirm,
	mergeRemovedPaths,
	moveInstruction,
	NOTIFY_WIDTH,
	PICKER_ACTION_LABELS,
	PRUNE_CURRENT_TOOL_NOTE,
	parseWtManageArgs,
	pickerCommand,
	positionSetText,
	prefillMove,
	pruneNote,
	runWorktreePicker,
	runWtUi,
	SESSION_WORKTREE_REMOVED,
	sessionRemovedToolHint,
	sessionWorktreeRemoved,
	subcommandCompletions,
	type WidgetSettingsStore,
	WORKTRUNK_TOOL_DESCRIPTION,
	WT_MANAGE_HELP,
	WT_MANAGE_USAGE,
	WT_UI_HELP,
	wtManageCompletions,
	wtUiHelpNotice,
	wtUiSettingsModel,
} from "../src/extension";
import { renderWorktreeLines } from "../src/render";
import { DEFAULT_WIDGET_SETTINGS, type WidgetSettings } from "../src/ui-settings";
import { isSameOrInside, normalizePath } from "../src/wt/paths";
import { WtError } from "../src/wt/runner";
import type { WtListEntry, WtWorktreeEntry } from "../src/wt/types";

describe("createWidgetSeat", () => {
	test("announces arriving in a placement, not being replaced where it was", () => {
		const announced: string[] = [];
		const seat = createWidgetSeat(placement => announced.push(placement));
		seat.seat("belowEditor");
		seat.seat("belowEditor");
		expect(announced).toEqual(["belowEditor"]);
		seat.seat("aboveEditor");
		expect(announced).toEqual(["belowEditor", "aboveEditor"]);
	});

	test("announces again after the widget was removed or the host dropped it", () => {
		const announced: string[] = [];
		const seat = createWidgetSeat(placement => announced.push(placement));
		seat.seat("belowEditor");
		seat.seat(undefined);
		expect(announced).toEqual(["belowEditor"]);
		seat.seat("belowEditor");
		expect(announced).toEqual(["belowEditor", "belowEditor"]);
	});
});

describe("parseWtManageArgs", () => {
	test("no arguments open the picker (not explicit); pick is explicit", () => {
		expect(parseWtManageArgs("")).toEqual({ kind: "pick", explicit: false });
		expect(parseWtManageArgs("   ")).toEqual({ kind: "pick", explicit: false });
		expect(parseWtManageArgs("pick")).toEqual({ kind: "pick", explicit: true });
		expect(parseWtManageArgs("pick x").kind).toBe("usage");
	});

	test("help or an unknown subcommand shows help", () => {
		expect(parseWtManageArgs("help")).toEqual({ kind: "help" });
		expect(parseWtManageArgs("frobnicate")).toEqual({ kind: "help" });
	});

	test("merge takes the branch to land from --branch and the target positionally", () => {
		expect(parseWtManageArgs("merge main --branch feat-x")).toEqual({
			kind: "merge",
			target: "main",
			branch: "feat-x",
			noSquash: false,
			noRemove: false,
		});
		expect(parseWtManageArgs("merge --branch=feat-x")).toMatchObject({ kind: "merge", branch: "feat-x" });
	});

	test("diff, prune and hooks parse", () => {
		expect(parseWtManageArgs("diff")).toEqual({ kind: "diff", patch: false });
		expect(parseWtManageArgs("diff feat-x --target main --patch")).toEqual({
			kind: "diff",
			branch: "feat-x",
			target: "main",
			patch: true,
		});
		expect(parseWtManageArgs("prune")).toEqual({ kind: "prune", apply: false });
		expect(parseWtManageArgs("prune --apply --min-age 7d")).toEqual({ kind: "prune", apply: true, minAge: "7d" });
		expect(parseWtManageArgs("hooks")).toEqual({ kind: "hooks" });
	});

	test("flags of another subcommand and extra positionals are usage errors", () => {
		expect(parseWtManageArgs("diff --branch x")).toEqual({
			kind: "usage",
			message: `Usage: ${WT_MANAGE_USAGE.diff}`,
		});
		expect(parseWtManageArgs("merge --target main")).toEqual({
			kind: "usage",
			message: `Usage: ${WT_MANAGE_USAGE.merge}`,
		});
		expect(parseWtManageArgs("hooks x")).toEqual({ kind: "usage", message: `Usage: ${WT_MANAGE_USAGE.hooks}` });
		expect(parseWtManageArgs("approve")).toEqual({ kind: "approve" });
		expect(parseWtManageArgs("approve x")).toEqual({ kind: "usage", message: `Usage: ${WT_MANAGE_USAGE.approve}` });
		expect(parseWtManageArgs("diff a b").kind).toBe("usage");
		expect(parseWtManageArgs("prune x").kind).toBe("usage");
		expect(parseWtManageArgs("prune --min-age").kind).toBe("usage");
		expect(parseWtManageArgs("diff --target").kind).toBe("usage");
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

	test("the help text lists every usage line and mentions the picker", () => {
		for (const line of Object.values(WT_MANAGE_USAGE)) expect(WT_MANAGE_HELP).toContain(line);
		expect(WT_MANAGE_HELP).toContain("Run /wt-manage with no arguments to pick a worktree interactively.");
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

describe("/wt-ui settings panel", () => {
	/** Settings kept in memory; `saved` lists every update, as the extension saves and redraws on each. */
	function fakeStore(initial: WidgetSettings = DEFAULT_WIDGET_SETTINGS) {
		let current = { ...initial };
		const saved: WidgetSettings[] = [];
		const store: WidgetSettingsStore = {
			get: () => current,
			async update(next) {
				current = next;
				saved.push(next);
			},
			file: "~/.omp/agent/worktrunk-extension.json",
		};
		return { store, saved };
	}

	/** A command context whose `ui.custom` records the panels opened (or rejects, like a host without overlays). */
	function fakeCommandContext(hasUI: boolean, rejectCustom = false) {
		const notices: { text: string; level: string }[] = [];
		const panels: unknown[] = [];
		const ctx = {
			hasUI,
			ui: {
				notify: (text: string, level = "info") => notices.push({ text, level }),
				custom: async (_factory: unknown, options: unknown) => {
					if (rejectCustom) throw new Error("no overlays here");
					panels.push(options);
				},
			},
		} as unknown as ExtensionCommandContext;
		return { ctx, notices, panels };
	}

	test("no arguments open the settings panel as an overlay, and nothing is saved or said", async () => {
		for (const args of ["", "   "]) {
			const { store, saved } = fakeStore();
			const { ctx, notices, panels } = fakeCommandContext(true);
			await runWtUi(args, ctx, store);
			expect(panels).toEqual([{ overlay: true }]);
			expect(notices).toEqual([]);
			expect(saved).toEqual([]);
		}
	});

	test("without a TUI, or on a host without overlays, no arguments show the settings as before", async () => {
		for (const [hasUI, reject] of [
			[false, false],
			[true, true],
		] as const) {
			const { store } = fakeStore({ detail: "compact", position: "above" });
			const { ctx, notices, panels } = fakeCommandContext(hasUI, reject);
			await runWtUi("", ctx, store);
			expect(panels).toEqual([]);
			expect(notices).toEqual([{ text: "Worktrunk widget: detail=compact, position=above", level: "info" }]);
		}
	});

	test("the argument forms still set the settings from the prompt without opening the panel", async () => {
		const { store, saved } = fakeStore();
		const { ctx, notices, panels } = fakeCommandContext(true);
		await runWtUi("detail compact", ctx, store);
		await runWtUi("toggle-position", ctx, store);
		await runWtUi("status", ctx, store);
		expect(panels).toEqual([]);
		expect(saved).toEqual([
			{ detail: "compact", position: "below" },
			{ detail: "compact", position: "above" },
		]);
		expect(notices.map(n => n.text)).toEqual([
			detailSetText("compact"),
			positionSetText("above"),
			"Worktrunk widget: detail=compact, position=above",
		]);
	});

	test("with the worktrunk panel, no arguments open it on Overview and settings on its Settings tab", async () => {
		const opened: string[] = [];
		const { store, saved } = fakeStore();
		const { ctx, notices } = fakeCommandContext(true);
		const openPanel = async (tab: string) => {
			opened.push(tab);
			return true;
		};
		await runWtUi("", ctx, store, openPanel);
		await runWtUi("settings", ctx, store, openPanel);
		expect(opened).toEqual(["overview", "settings"]);
		expect(notices).toEqual([]);
		expect(saved).toEqual([]);
		// Where the panel cannot open, `settings` shows the settings as `status` does.
		await runWtUi("settings", ctx, store, async () => false);
		expect(notices).toEqual([{ text: "Worktrunk widget: detail=full, position=below", level: "info" }]);
	});

	test("the panel lists detail and position as choices, with their defaults and the settings file", () => {
		const { store } = fakeStore({ detail: "minimal", position: "below" });
		const model = wtUiSettingsModel(store);
		expect(model.file).toBe("~/.omp/agent/worktrunk-extension.json");
		expect(
			model.settings().map(({ key, kind, value, fallback, choices }) => ({ key, kind, value, fallback, choices })),
		).toEqual([
			{
				key: "detail",
				kind: "choice",
				value: "minimal",
				fallback: "full",
				choices: ["off", "minimal", "compact", "full"],
			},
			{ key: "position", kind: "choice", value: "below", fallback: "below", choices: ["above", "below"] },
		]);
	});

	test("a change in the panel saves and updates the settings like the argument form", async () => {
		for (const [key, value, args] of [
			["detail", "minimal", "detail minimal"],
			["position", "above", "position above"],
		] as const) {
			const byPanel = fakeStore();
			const byPrompt = fakeStore();
			const { ctx, notices } = fakeCommandContext(true);
			const outcome = await wtUiSettingsModel(byPanel.store).set(key, value);
			await runWtUi(args, ctx, byPrompt.store);
			expect(byPanel.saved).toEqual(byPrompt.saved);
			expect(byPanel.store.get()).toEqual(byPrompt.store.get());
			expect(outcome).toBe(notices[0]?.text);
		}
	});

	test("reset in the panel saves the default; a value the setting does not take is refused unsaved", async () => {
		const { store, saved } = fakeStore({ detail: "off", position: "above" });
		const model = wtUiSettingsModel(store);
		expect(await model.reset("detail")).toBe(detailSetText("full"));
		expect(await model.reset("position")).toBe(positionSetText("below"));
		expect(saved).toEqual([
			{ detail: "full", position: "above" },
			{ detail: "full", position: "below" },
		]);
		expect(model.settings().map(s => s.value)).toEqual(["full", "below"]);
		await expect(Promise.resolve(model.set("detail", "huge"))).rejects.toThrow("detail must be one of");
		await expect(Promise.resolve(model.set("colour", "red"))).rejects.toThrow("Unknown setting 'colour'");
		expect(saved).toHaveLength(2);
	});

	test("the settings file is shown with the home directory as ~", () => {
		expect(homeRelative("/home/me/.omp/agent/worktrunk-extension.json", "/home/me")).toBe(
			"~/.omp/agent/worktrunk-extension.json",
		);
		expect(homeRelative("C:\\Users\\me\\.omp\\agent\\w.json", "C:\\Users\\me")).toBe("~\\.omp\\agent\\w.json");
		expect(homeRelative("/home/meow/w.json", "/home/me")).toBe("/home/meow/w.json");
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

function wtEntry(branch: string, extra: Partial<WtWorktreeEntry> = {}): WtWorktreeEntry {
	return {
		kind: "worktree",
		branch,
		path: `C:/repo/.worktrees/${branch || "detached"}`,
		commit: { sha: "1318ea5", short_sha: "1318ea5", message: "x", timestamp: 0 },
		main_state: "ahead",
		worktree: { detached: branch === "" },
		is_main: false,
		is_current: false,
		is_previous: false,
		symbols: "",
		...extra,
	};
}

const mainEntry = wtEntry("main", { path: "C:/repo", is_main: true, symbols: "^" });
const featEntry = wtEntry("feat-x", { is_current: true, symbols: "!" });
const fixEntry = wtEntry("fix-y");

describe("prefillMove", () => {
	function fakeEditor(initial: string, accepts = true) {
		let text = initial;
		return {
			getEditorText: () => text,
			setEditorText: (value: string) => {
				if (accepts) text = value;
			},
			get text() {
				return text;
			},
		};
	}

	test("fills an empty or whitespace-only editor and reports it", () => {
		for (const initial of ["", "   \n"]) {
			const ui = fakeEditor(initial);
			expect(prefillMove(ui, "C:/r feat")).toBe(true);
			expect(ui.text).toBe("/move C:/r feat");
		}
	});

	test("leaves a draft alone", () => {
		const ui = fakeEditor("draft");
		expect(prefillMove(ui, "C:/r")).toBe(false);
		expect(ui.text).toBe("draft");
	});

	test("reports false when the host's editor ignores setEditorText", () => {
		expect(prefillMove(fakeEditor("", false), "C:/r")).toBe(false);
	});
});

describe("formatSwitchNotification prefill", () => {
	const created = {
		action: "created" as const,
		branch: "feat",
		path: "C:/r.feat",
		created_branch: true,
		base_branch: "main",
	};

	test("prefilled says Press Enter and still names /move <path>", () => {
		const text = formatSwitchNotification(created, true);
		expect(text).toContain("Press Enter");
		expect(text).toContain("/move C:/r.feat");
	});

	test("not prefilled keeps Run /move", () => {
		const text = formatSwitchNotification(created, false);
		expect(text).toContain("Run /move C:/r.feat");
		expect(text).not.toContain("Press Enter");
	});

	test("moveInstruction always carries the literal command", () => {
		expect(moveInstruction("C:/x", true)).toContain("/move C:/x");
		expect(moveInstruction("C:/x", false)).toBe("Run /move C:/x to move this session there.");
	});
});

describe("wtManageCompletions", () => {
	const entries: WtListEntry[] = [mainEntry, featEntry, fixEntry];

	test("completes subcommands without whitespace", () => {
		expect(wtManageCompletions("pr", entries)?.map(c => c.value)).toEqual(["prune"]);
		expect(wtManageCompletions("", entries)?.map(c => c.value)).toContain("pick");
		expect(wtManageCompletions("zzz", entries)).toBeNull();
	});

	test("completes the branch positional of switch", () => {
		const items = wtManageCompletions("switch fe", entries);
		expect(items?.map(c => c.value)).toEqual(["switch feat-x "]);
		expect(items?.[0]?.description).toContain("current");
	});

	test("remove leaves out branches already listed", () => {
		const other = wtEntry("other");
		const values = wtManageCompletions("remove fix-y ", [...entries, other])?.map(c => c.value);
		expect(values).toEqual(["remove fix-y other "]);
	});

	test("completes flags, leaving out typed ones", () => {
		expect(wtManageCompletions("diff --t", entries)?.map(c => c.value)).toEqual(["diff --target "]);
		const flags = wtManageCompletions("prune --apply --", entries)?.map(c => c.value);
		expect(flags).toEqual(["prune --apply --min-age "]);
	});

	test("offers branches after a branch-valued flag", () => {
		const values = wtManageCompletions("merge --branch ", entries)?.map(c => c.value);
		expect(values).toEqual(["merge --branch main ", "merge --branch feat-x ", "merge --branch fix-y "]);
	});

	test("leading whitespace still completes", () => {
		expect(wtManageCompletions(" sw", entries)?.map(c => c.value)).toEqual([" switch"]);
		expect(wtManageCompletions(" switch ", entries)?.map(c => c.value)).toEqual([
			" switch main ",
			" switch feat-x ",
			" switch fix-y ",
		]);
	});

	test("remove does not offer the main or the current worktree", () => {
		expect(wtManageCompletions("remove ", entries)?.map(c => c.value)).toEqual(["remove fix-y "]);
		expect(wtManageCompletions("remove fix-y ", entries)).toBeNull();
	});

	test("anything else gives null", () => {
		expect(wtManageCompletions("list x", entries)).toBeNull();
		expect(wtManageCompletions("switch feat-x ", entries)).toBeNull();
		expect(wtManageCompletions("prune --min-age ", entries)).toBeNull();
	});

	test("every value starts with the full argument head", () => {
		for (const text of ["switch fe", "remove fix-y ", "diff --t", "merge --branch ", "diff  f"]) {
			const head = text.slice(0, text.lastIndexOf(" ") + 1);
			for (const item of wtManageCompletions(text, entries) ?? []) expect(item.value.startsWith(head)).toBe(true);
		}
	});
});

describe("worktree picker", () => {
	test("labels are unique and the current entry comes first", () => {
		const twin = wtEntry("feat-x", { path: "C:/elsewhere/feat-x-2" });
		const detached = wtEntry("", { path: "C:/repo/.worktrees/scratch" });
		const { items, byLabel } = buildWorktreePickerItems([mainEntry, featEntry, twin, detached], 0);
		const labels = items.map(i => i.label);
		expect(new Set(labels).size).toBe(labels.length);
		expect(labels[0]).toStartWith("feat-x (");
		expect(labels).toContain("main");
		expect(labels).toContain("(detached) (scratch)");
		expect(byLabel.get(labels[0] as string)).toBe(featEntry);
	});

	test("bare branches are not listed", () => {
		const branch: WtListEntry = {
			kind: "branch",
			branch: "lonely",
			commit: { sha: "1", short_sha: "1", message: "a", timestamp: 0 },
			main_state: "empty",
			is_main: false,
			is_current: false,
			is_previous: false,
			symbols: "",
		};
		expect(buildWorktreePickerItems([mainEntry, branch]).items.map(i => i.label)).toEqual(["main"]);
	});

	test("action items leave out move/remove for the current entry and merge/remove for main", () => {
		const current = buildPickerActionItems(featEntry, "main").map(i => i.label);
		expect(current).toEqual([PICKER_ACTION_LABELS.diff, "Merge into main"]);
		const main = buildPickerActionItems(mainEntry, "main").map(i => i.label);
		expect(main).toEqual([PICKER_ACTION_LABELS.move, PICKER_ACTION_LABELS.diff]);
		const other = buildPickerActionItems(fixEntry).map(i => i.label);
		expect(other).toEqual([
			PICKER_ACTION_LABELS.move,
			PICKER_ACTION_LABELS.diff,
			"Merge into default branch",
			PICKER_ACTION_LABELS.remove,
		]);
	});

	test("pickerCommand never forces", () => {
		expect(pickerCommand(fixEntry, "remove")).toEqual({
			kind: "remove",
			branches: ["fix-y"],
			force: false,
			forceDelete: false,
			keepBranch: false,
		});
		expect(pickerCommand(fixEntry, "diff")).toEqual({ kind: "diff", branch: "fix-y", patch: false });
	});

	function fakeUi(selections: (string | undefined)[], confirms: boolean[] = []) {
		const calls = { select: [] as string[], confirm: [] as string[] };
		return {
			calls,
			ui: {
				select: async (title: string) => {
					calls.select.push(title);
					return selections.shift();
				},
				confirm: async (title: string) => {
					calls.confirm.push(title);
					return confirms.shift() ?? false;
				},
			},
		};
	}

	const entries: WtListEntry[] = [mainEntry, featEntry, fixEntry];

	test("move gives a prefill of /move <path>", async () => {
		const { ui } = fakeUi(["fix-y", PICKER_ACTION_LABELS.move]);
		expect(await runWorktreePicker(ui, entries)).toEqual({ kind: "prefill", text: `/move ${fixEntry.path}` });
	});

	test("merge confirms, then gives a merge command for that branch", async () => {
		const { ui, calls } = fakeUi(["fix-y", "Merge into main"], [true]);
		expect(await runWorktreePicker(ui, entries)).toEqual({
			kind: "merge",
			branch: "fix-y",
			noSquash: false,
			noRemove: false,
		});
		expect(calls.confirm).toEqual(["Merge worktree?"]);
		expect(calls.select).toEqual(["Worktrees", "Worktree 'fix-y'"]);
	});

	test("merge declined does nothing", async () => {
		const { ui } = fakeUi(["fix-y", "Merge into main"], [false]);
		expect(await runWorktreePicker(ui, entries)).toBeUndefined();
	});

	test("remove with confirm false gives undefined", async () => {
		const { ui, calls } = fakeUi(["fix-y", PICKER_ACTION_LABELS.remove], [false]);
		expect(await runWorktreePicker(ui, entries)).toBeUndefined();
		expect(calls.confirm).toEqual(["Remove worktree?"]);
	});

	test("remove confirmed gives the unforced remove", async () => {
		const { ui } = fakeUi(["fix-y", PICKER_ACTION_LABELS.remove], [true]);
		expect(await runWorktreePicker(ui, entries)).toMatchObject({ kind: "remove", branches: ["fix-y"], force: false });
	});

	test("the current worktree cannot be removed from the picker", async () => {
		const { ui, calls } = fakeUi(["feat-x", PICKER_ACTION_LABELS.remove]);
		expect(await runWorktreePicker(ui, entries)).toBeUndefined();
		expect(calls.select[1]).toBe("Worktree 'feat-x' (this session)");
		expect(calls.confirm).toEqual([]);
	});

	test("cancel at the first select gives undefined and never confirms", async () => {
		const { ui, calls } = fakeUi([undefined]);
		expect(await runWorktreePicker(ui, entries)).toBeUndefined();
		expect(calls.select).toHaveLength(1);
		expect(calls.confirm).toEqual([]);
	});
});

describe("worktrunk tool text", () => {
	test("the description explains merge's branch/target and the preflight", () => {
		expect(WORKTRUNK_TOOL_DESCRIPTION).toContain('"merge feature-x" lands feature-x');
		expect(WORKTRUNK_TOOL_DESCRIPTION).toContain("git-wt config approvals add");
	});

	test("prune notes say whether anything was removed, without overclaiming", () => {
		const two = [
			{ branch: "a", kind: "worktree", path: "C:/r/a" },
			{ branch: "b", kind: "worktree", path: "C:/r/b" },
		];
		expect(pruneNote({ applied: false, entries: two })).toBe(
			"Dry run (preview): nothing was removed. Show the user this list; call again with apply: true to remove.",
		);
		expect(pruneNote({ applied: false, entries: [] })).toBe("Dry run (preview): nothing would be removed.");
		expect(pruneNote({ applied: true, entries: two })).toBe(
			"Applied: removed the worktrees listed above. Merged worktrees that are dirty or newer than the minimum age " +
				"are skipped and may remain.",
		);
		expect(pruneNote({ applied: true, entries: [] })).toBe(
			"Applied: nothing was removed (merged worktrees that are dirty or newer than the minimum age are skipped).",
		);
	});

	test("a dry-run note flags the session's own worktree", () => {
		const entries = [
			{ branch: "a", kind: "worktree", path: "C:/r/a" },
			{ branch: "b", kind: "current", path: "C:/r/b" },
		];
		const note = pruneNote({ applied: false, entries });
		expect(note).toEndWith(PRUNE_CURRENT_TOOL_NOTE);
		expect(note).toContain("apply: true will refuse");
		expect(pruneNote({ applied: false, entries: entries.slice(0, 1) })).not.toContain(PRUNE_CURRENT_TOOL_NOTE);
	});

	test("the hooks approval note puts the approval on the user", () => {
		expect(HOOKS_APPROVAL_NOTE).toContain("the USER must run `git-wt config approvals add`");
		expect(HOOKS_APPROVAL_NOTE).toContain("Do not bypass");
	});
});

describe("hook approval prompt", () => {
	const pending = {
		cwd: "/work/demo",
		project: "demo",
		commands: [
			{ label: "pre-start setup", command: "bun install\necho done" },
			{ label: "alias hello", command: "echo hello" },
		],
	};

	test("the message names the project and shows every command verbatim", () => {
		const message = approvalConfirmMessage(pending);
		expect(message).toContain("demo (/work/demo)");
		expect(message).toContain("pre-start setup:\n  bun install\n  echo done\nalias hello:\n  echo hello");
		expect(message).toContain("wt config approvals add");
	});

	test("asks through the UI with the user's answer; no UI gives no prompt", async () => {
		const asked: { title: string; message: string }[] = [];
		const ui = {
			confirm: async (title: string, message: string) => {
				asked.push({ title, message });
				return true;
			},
		};
		const confirm = hookApprovalConfirm({ hasUI: true, ui });
		expect(await confirm?.(pending)).toBe(true);
		expect(asked).toEqual([{ title: APPROVAL_CONFIRM_TITLE, message: approvalConfirmMessage(pending) }]);
		expect(hookApprovalConfirm({ hasUI: false, ui })).toBeUndefined();
		expect(hookApprovalConfirm({ hasUI: true })).toBeUndefined();
	});
});

describe("session worktree removed", () => {
	const before: WtListEntry[] = [mainEntry, featEntry, fixEntry];

	test("normalizePath unifies separators and trailing slashes; case only on Windows", () => {
		expect(normalizePath("C:\\Repo\\.worktrees\\Feat\\", true)).toBe("c:/repo/.worktrees/feat");
		expect(normalizePath("C:\\", true)).toBe("c:/");
		expect(normalizePath("/home/U/repo/", false)).toBe("/home/U/repo");
		expect(isSameOrInside(String.raw`C:\repo\.worktrees\feat-x\src`, "c:/REPO/.worktrees/feat-x", true)).toBe(true);
		expect(isSameOrInside("C:/repo/.worktrees/feat-xy", "C:/repo/.worktrees/feat-x", true)).toBe(false);
		expect(isSameOrInside("/r/A", "/r/a", false)).toBe(false);
	});

	test("removing the session's worktree points at the main worktree", () => {
		expect(
			sessionWorktreeRemoved(String.raw`C:\repo\.worktrees\feat-x`, [featEntry.path], before, { windows: true }),
		).toEqual({
			mainPath: "C:/repo",
		});
		// cwd in a subdirectory, path reported with backslashes and other case; no is_current entry to lean on
		expect(
			sessionWorktreeRemoved("C:/repo/.worktrees/feat-x/src", [String.raw`C:\Repo\.worktrees\feat-x`], [mainEntry], {
				windows: true,
			}),
		).toEqual({ mainPath: "C:/repo" });
	});

	test("the is_current entry counts even when cwd does not match textually", () => {
		expect(sessionWorktreeRemoved("D:/elsewhere", [featEntry.path], before, { windows: true })).toEqual({
			mainPath: "C:/repo",
		});
	});

	test("removing another worktree is not a session removal", () => {
		expect(sessionWorktreeRemoved(featEntry.path, [fixEntry.path], before, { windows: true })).toBeUndefined();
		expect(sessionWorktreeRemoved(featEntry.path, [], before, { windows: true })).toBeUndefined();
	});

	test("without a main entry the removal has no destination", () => {
		expect(sessionWorktreeRemoved(featEntry.path, [featEntry.path], [], { windows: true })).toEqual({});
	});

	test("merge decides from the landed branch, not the parameter spelling", () => {
		const merged = {
			branch: "feat-x",
			target: "main",
			committed: false,
			rebased: true,
			removed: true,
			squashed: true,
		};
		// "merge feat-x" by name removes the session's worktree just like "@"
		expect(mergeRemovedPaths(merged, "feat-x", featEntry.path, before)).toEqual([featEntry.path]);
		expect(mergeRemovedPaths(merged, "@", featEntry.path, before)).toEqual([featEntry.path]);
		expect(mergeRemovedPaths({ ...merged, removed: false }, undefined, featEntry.path, before)).toEqual([]);
		const other = { ...merged, branch: "fix-y" };
		expect(mergeRemovedPaths(other, "fix-y", featEntry.path, before)).toEqual([fixEntry.path]);
		// no pre-merge list: fall back to the parameter
		expect(mergeRemovedPaths(merged, undefined, "C:/cwd", [])).toEqual(["C:/cwd"]);
		expect(mergeRemovedPaths(merged, "feat-x", "C:/cwd", [])).toEqual([]);
	});

	test("the user notice carries the literal /move <main path> and never claims a prefill that did not happen", () => {
		expect(formatSessionRemovedNotice({ mainPath: "C:/repo" })).toBe(
			`${SESSION_WORKTREE_REMOVED}\nRun /move C:/repo to continue in the main worktree.`,
		);
		expect(formatSessionRemovedNotice({ mainPath: "C:/repo" }, true)).toBe(
			`${SESSION_WORKTREE_REMOVED}\nPress Enter to run /move C:/repo (ready in the editor) and continue in the main worktree.`,
		);
		expect(formatSessionRemovedNotice({})).toBe(
			`${SESSION_WORKTREE_REMOVED}\nRun /move <path> with another worktree's path (/wt-manage list shows them).`,
		);
	});

	test("the tool hint names the main worktree path when known", () => {
		expect(sessionRemovedToolHint({ mainPath: "C:/repo" })).toContain("`/move C:/repo`");
		expect(sessionRemovedToolHint({})).toContain("`/move <path>` to another worktree");
	});
});
