/**
 * The worktrunk panel (src/panel.ts, src/tui.ts) painted by pi-tui's test terminal, and the box and the report cards
 * drawn the same way: tabs, the keys on each tab, what the panel hands back as it closes, and that no painted row is
 * wider than the terminal.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { JSXNode, UiNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { PANEL_HELP, type WidgetSettingsStore, wtUiSettingsModel } from "../src/extension";
import {
	type PanelActions,
	type PanelData,
	type PanelRequest,
	type PanelTab,
	panelWorktrees,
	tabLabels,
	worktreeActions,
} from "../src/panel";
import { createWidget, panelNode, renderOutputMessage } from "../src/tui";
import { DEFAULT_WIDGET_SETTINGS, type WidgetSettings } from "../src/ui-settings";
import type { WtWorktreeEntry } from "../src/wt/types";

const original = currentTheme();
beforeEach(() => setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" })));
afterEach(() => setCurrentTheme(original));

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const ago = (seconds: number) => Math.floor(NOW / 1000) - seconds;

function worktree(branch: string, extra: Partial<WtWorktreeEntry> = {}): WtWorktreeEntry {
	return {
		kind: "worktree",
		branch,
		path: `/repo/${branch}`,
		commit: { sha: "abc1234", short_sha: "abc1234", message: `Work on ${branch}`, timestamp: ago(3600) },
		working_tree: {
			staged: false,
			modified: false,
			untracked: false,
			renamed: false,
			deleted: false,
			diff: { added: 0, deleted: 0 },
		},
		main_state: "ahead",
		worktree: { detached: false },
		is_main: false,
		is_current: false,
		is_previous: false,
		symbols: "",
		...extra,
	};
}

const main = worktree("main", { is_main: true, main_state: "is_main", path: "/repo" });
const feat = worktree("feat-x", { is_current: true, main: { ahead: 2, behind: 0 } });
const fix = worktree("fix-y");

/** A panel over fixed worktrees and settings kept in memory; `calls` and `asked` record what it did. */
function rig(over: Partial<PanelData> = {}) {
	let settings: WidgetSettings = { ...DEFAULT_WIDGET_SETTINGS };
	const store: WidgetSettingsStore = {
		get: () => settings,
		async update(next) {
			settings = next;
		},
		file: "~/.omp/agent/worktrunk-extension.json",
	};
	const model = wtUiSettingsModel(store);
	const calls: string[] = [];
	const asked: PanelRequest[] = [];
	const data = (): PanelData => ({
		state: { kind: "entries", entries: [main, feat, fix] },
		hooks: [{ source: "project", hook: "pre-merge", name: "test", requiresApproval: true }],
		version: "wt v0.85.1",
		widget: settings,
		settings: model.settings(),
		at: NOW,
		...over,
	});
	const actions: PanelActions = {
		load: async () => data(),
		async set(key, value) {
			calls.push(`set ${key} ${String(value)}`);
			return model.set(key, value);
		},
		async reset(key) {
			calls.push(`reset ${key}`);
			return model.reset(key);
		},
		request: request => void asked.push(request),
		settingsFile: store.file!,
	};
	return { actions, data, calls, asked, settings: () => settings };
}

function open(r: ReturnType<typeof rig>, options: { tab?: PanelTab; columns?: number; rows?: number } = {}) {
	const columns = options.columns ?? 100;
	const rows = options.rows ?? 30;
	let closed = 0;
	const node = panelNode(
		r.actions,
		r.data(),
		{ help: PANEL_HELP, size: () => ({ columns, rows }), ...(options.tab ? { tab: options.tab } : {}) },
		() => closed++,
	) as UiNode;
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows, theme: currentTheme() });
	term.focus(node);
	const screen = () => {
		term.render();
		for (const row of term.rows()) expect(visibleWidth(row)).toBeLessThanOrEqual(columns);
		return term
			.screen()
			.filter(row => row.trim().length > 0)
			.map(row => row.replaceAll("\u00a0", " "))
			.join("\n");
	};
	return { term, screen, closed: () => closed };
}

const settle = () => Bun.sleep(1);

function paint(node: JSXNode, columns: number): string[] {
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows: 20, theme: currentTheme() });
	try {
		term.render();
		for (const row of term.rows()) expect(visibleWidth(row)).toBeLessThanOrEqual(columns);
		return term.screen().filter(row => row.trim().length > 0);
	} finally {
		term.dispose();
	}
}

describe("the overview", () => {
	test("shows the current worktree, the repository and the widget, with a cursor on the rows enter acts on", () => {
		const panel = open(rig());
		const screen = panel.screen();
		for (const tab of ["Overview", "Worktrees", "Settings", "Help"]) expect(screen).toContain(tab);
		expect(screen).toContain("❯ branch    feat-x");
		expect(screen).toContain("state     ✓ clean");
		expect(screen).toContain("main      ↑2  vs main");
		expect(screen).toContain("worktrees 3 worktrees · default main");
		expect(screen).toContain("hooks     ▲ 1 hook · 1 needs approval");
		expect(screen).toContain("widget    full · below the prompt");
		expect(screen).toContain("worktrunk v0.85.1");
		expect(screen).toContain("saved in ~/.omp/agent/worktrunk-extension.json");
		expect(screen).toContain("⏎ diff vs main");
		panel.term.dispose();
	});

	test("enter on the widget row steps its detail level and the panel stays open", async () => {
		const r = rig();
		const panel = open(r);
		for (let i = 0; i < 4; i++) panel.term.press("down");
		expect(panel.screen()).toContain("⏎ next detail");
		panel.term.press("enter");
		await settle();
		expect(r.calls).toEqual(["set detail off"]);
		expect(r.settings().detail).toBe("off");
		expect(panel.screen()).toContain("Worktrunk widget detail set to 'off'.");
		expect(panel.screen()).toContain("widget    off · below the prompt");
		expect(panel.closed()).toBe(0);
		panel.term.dispose();
	});

	test("the diff, prune and hooks rows close the panel and ask for their report, or for the approval", () => {
		const approved = [{ source: "project" as const, hook: "pre-merge", requiresApproval: false }];
		for (const [downs, report, label, over] of [
			[0, "diff", "diff vs main", {}],
			[2, "prune", "preview prune", {}],
			[3, "approve", "read and approve", {}],
			[3, "hooks", "show hooks", { hooks: approved }],
		] as const) {
			const r = rig(over as Partial<PanelData>);
			const panel = open(r);
			for (let i = 0; i < downs; i++) panel.term.press("down");
			expect(panel.screen()).toContain(`⏎ ${label}`);
			panel.term.press("enter");
			expect(r.asked).toEqual([{ kind: "report", report }]);
			expect(panel.closed()).toBe(1);
			panel.term.dispose();
		}
	});

	test("the worktrees row opens the Worktrees tab", () => {
		const r = rig();
		const panel = open(r);
		panel.term.press("down");
		expect(panel.screen()).toContain("⏎ browse");
		panel.term.press("enter");
		expect(panel.screen()).toMatch(/❯ ● feat-x/);
		expect(r.asked).toEqual([]);
		panel.term.dispose();
	});

	test("outside a repository, or when wt fails, it says so and still offers the widget", () => {
		const outside = open(rig({ state: undefined, hooks: undefined }));
		expect(outside.screen()).toContain("worktree  ⦸ not in a git repository");
		expect(outside.screen()).toContain("❯ widget");
		outside.term.dispose();
		const failed = open(rig({ state: { kind: "error", message: "wt list timed out" }, version: undefined }));
		expect(failed.screen()).toContain("worktree  ✘ wt list timed out");
		expect(failed.screen()).toContain("worktrunk ✘ not installed · uv tool install worktrunk");
		failed.term.dispose();
	});
});

describe("the Worktrees tab", () => {
	test("lists the worktrees, the current one first; enter and the letters ask for the selected one's actions", () => {
		const r = rig();
		const panel = open(r, { tab: "worktrees" });
		const screen = panel.screen();
		expect(screen).toMatch(/❯ ● feat-x/);
		expect(screen).toContain("this session");
		expect(screen).toContain("⏎ diff · m merge");
		panel.term.press("down");
		panel.term.press("down");
		expect(panel.screen()).toContain("⏎ move here · d diff · m merge · x remove");
		panel.term.press("x");
		expect(r.asked).toEqual([{ kind: "worktree", entry: fix, action: "remove" }]);
		expect(panel.closed()).toBe(1);
		panel.term.dispose();

		const again = rig();
		const other = open(again, { tab: "worktrees" });
		other.term.press("down");
		other.term.press("enter");
		expect(again.asked).toEqual([{ kind: "worktree", entry: main, action: "move" }]);
		other.term.dispose();
	});

	test("a letter for an action the worktree does not offer says so and keeps the panel open", () => {
		const r = rig();
		const panel = open(r, { tab: "worktrees" });
		panel.term.press("x");
		expect(panel.screen()).toContain("remove is not offered for this worktree");
		expect(r.asked).toEqual([]);
		expect(panel.closed()).toBe(0);
		panel.term.dispose();
	});

	test("what each worktree offers: no move to the current one, no merge or remove of the main one", () => {
		expect(worktreeActions(feat)).toEqual(["diff", "merge"]);
		expect(worktreeActions(main)).toEqual(["move", "diff"]);
		expect(worktreeActions(fix)).toEqual(["move", "diff", "merge", "remove"]);
		expect(worktreeActions({ ...fix, branch: "" })).toEqual(["move"]);
		expect(panelWorktrees(rig().data()).map(e => e.branch)).toEqual(["feat-x", "main", "fix-y"]);
	});
});

describe("settings and help", () => {
	test("the Settings tab steps a choice with enter and space and resets it with r", async () => {
		const r = rig();
		const panel = open(r, { tab: "settings" });
		expect(panel.screen()).toContain("How much of the worktree tree the widget shows");
		panel.term.press("enter");
		await settle();
		expect(r.calls.at(-1)).toBe("set detail off");
		expect(panel.screen()).toContain("r reset");
		panel.term.press("r");
		await settle();
		expect(r.calls.at(-1)).toBe("reset detail");
		panel.term.press("down");
		panel.term.press("space");
		await settle();
		expect(r.calls.at(-1)).toBe("set position above");
		expect(r.settings()).toEqual({ detail: "full", position: "above" });
		panel.term.press("left");
		expect(panel.screen()).toContain("❯ ● feat-x");
		panel.term.dispose();
	});

	test("help lists the commands and the keys, and scrolls", () => {
		const panel = open(rig(), { tab: "help" });
		expect(panel.screen()).toContain("/wt-manage list [--branches] [--remotes]");
		expect(panel.screen()).toContain("↑↓ scroll");
		panel.term.dispose();
	});

	test("every tab fits a narrow, short terminal; the strip shortens the tabs farthest from the active one", () => {
		for (const tab of ["overview", "worktrees", "settings", "help"] as const) {
			const panel = open(rig(), { tab, columns: 36, rows: 14 });
			panel.screen();
			panel.term.dispose();
		}
		expect(tabLabels("overview", 30).labels.map(t => t.label)).toEqual(["Overview", "Wt", "Set", "?"]);
		expect(tabLabels("overview", 80).labels.map(t => t.label)).toEqual(["Overview", "Worktrees", "Settings", "Help"]);
	});
});

describe("the box and the cards", () => {
	test("the box has the facts in its top edge and a row per worktree, at every width", () => {
		for (const columns of [120, 60, 30]) {
			const widget = createWidget(() => NOW);
			widget.update({ state: { kind: "entries", entries: [main, feat, fix] }, detail: "full", gap: true });
			const rows = paint(widget.factory(), columns);
			expect(rows).toHaveLength(5);
			expect(rows[0]).toStartWith("╭─ wt · feat-x · 3 🌳");
			expect(rows[4]).toStartWith("╰");
		}
		const widget = createWidget(() => NOW);
		widget.update({ state: { kind: "entries", entries: [main, feat, fix] }, detail: "compact", gap: false });
		const rows = paint(widget.factory(), 100);
		expect(rows[0]).toContain("wt · feat-x · 3 🌳");
		expect(rows).toHaveLength(3);
		expect(rows[1]).toContain("● feat-x  ↑2  1h  abc1234 Work on feat-x");
	});

	test("reports are cards titled wt; unknown details fall back to omp's own card", () => {
		const card = paint(renderOutputMessage({ kind: "list", entries: [main, feat], at: NOW })!, 100);
		expect(card[0]).toContain("╭─ wt · list · 2 🌳");
		expect(card.join("\n")).toContain("/repo/feat-x");
		expect(renderOutputMessage(undefined)).toBeUndefined();
		expect(renderOutputMessage({ kind: "other" })).toBeUndefined();
	});
});
