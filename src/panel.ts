/**
 * The worktrunk panel without the terminal, modelled on omp-software-factory's `/factory` panel: tabs (Overview,
 * Worktrees, Settings, Help) over one frame, what each tab shows, which keys act where and what the hint row says. Pure
 * and host-free like ui.ts; tui.ts wires it to signals and pi-tui nodes, and what an action does lives behind
 * {@link PanelActions} (extension.ts). The Settings tab is the shared settings panel's view (settings-panel.ts).
 */
import {
	codePoints,
	type Glyphs,
	type Measure,
	noGlyphs,
	type PanelKeys,
	type PanelLine,
	type PanelSetting,
	type PanelView,
	type Row,
	type Span,
	settingsView,
} from "./settings-panel";
import {
	commitValue,
	currentRows,
	factRow,
	firstLine,
	padCells,
	plural,
	sep,
	tally,
	toneMark,
	type WorktreeState,
	worktreeRows,
} from "./ui";
import type { WidgetSettings } from "./ui-settings";
import { branchLabel } from "./wt/status";
import type { WtHookInfo, WtWorktreeEntry } from "./wt/types";

export type PanelTab = "overview" | "worktrees" | "settings" | "help";

/** The tabs, with the short forms the strip shrinks to on a narrow terminal (the active tab keeps its label). */
export const PANEL_TABS: readonly { id: PanelTab; label: string; short: string; tiny?: string }[] = [
	{ id: "overview", label: "Overview", short: "Ovw" },
	{ id: "worktrees", label: "Worktrees", short: "Wt" },
	{ id: "settings", label: "Settings", short: "Set" },
	{ id: "help", label: "Help", short: "Help", tiny: "?" },
];

/**
 * The tab labels for a strip `width` cells wide: full labels when they fit, else the tabs farthest from the active one
 * shrink to their short form first, and to a tiny form only if that is still too wide. `fits`: the strip is one row.
 */
export function tabLabels(
	active: PanelTab,
	width: number,
	measure: Measure = codePoints,
): { labels: { id: PanelTab; label: string }[]; fits: boolean } {
	const labels = PANEL_TABS.map(t => t.label);
	// ` label ` per tab, two cells between tabs.
	const total = () => labels.reduce((n, label) => n + measure(label) + 2, 0) + 2 * (labels.length - 1);
	const at = PANEL_TABS.findIndex(t => t.id === active);
	const order = PANEL_TABS.map((_, i) => i)
		.filter(i => i !== at)
		.sort((a, b) => Math.abs(b - at) - Math.abs(a - at));
	for (const tier of ["short", "tiny"] as const) {
		for (const i of order) {
			if (total() <= width) break;
			labels[i] = PANEL_TABS[i]![tier] ?? labels[i]!;
		}
	}
	return { labels: PANEL_TABS.map((t, i) => ({ id: t.id, label: labels[i] ?? t.label })), fits: total() <= width };
}

// ---------------------------------------------------------------------------
// What a worktree offers
// ---------------------------------------------------------------------------

export type WorktreeAction = "move" | "diff" | "merge" | "remove";

/**
 * The actions a worktree offers, in the order the panel and the picker list them: move this session there (not for
 * the one it is in), its diff, merging it (not the main worktree) and removing it (neither the main worktree nor the
 * current one). diff, merge and remove address the worktree by branch, so a detached one only offers the move.
 */
export function worktreeActions(entry: WtWorktreeEntry): WorktreeAction[] {
	const out: WorktreeAction[] = [];
	if (!entry.is_current) out.push("move");
	if (entry.branch === "") return out;
	out.push("diff");
	if (!entry.is_main) out.push("merge");
	if (!entry.is_main && !entry.is_current) out.push("remove");
	return out;
}

/** The key that runs each worktree action on the Worktrees tab (⏎ runs the first one offered). */
export const ACTION_KEYS: Readonly<Record<WorktreeAction, string>> = { move: "o", diff: "d", merge: "m", remove: "x" };

/** The hint row's word for each worktree action. */
export const ACTION_WORDS: Readonly<Record<WorktreeAction, string>> = {
	move: "move here",
	diff: "diff",
	merge: "merge",
	remove: "remove",
};

// ---------------------------------------------------------------------------
// What the panel shows and does
// ---------------------------------------------------------------------------

/** A snapshot of everything the panel shows; taken again after every change. */
export interface PanelData {
	/** The worktrees, or what `wt list` failed with; undefined outside a git repository. */
	state?: WorktreeState;
	/** The repository's hooks; undefined when `hook show` could not be asked. */
	hooks?: WtHookInfo[];
	/** worktrunk's `--version` line; undefined when it is not installed. */
	version?: string;
	widget: WidgetSettings;
	settings: readonly PanelSetting[];
	/** When the snapshot was taken (ms), the clock for commit ages. */
	at: number;
}

/** What ⏎ does on an overview row. */
export type OverviewAction = "diff" | "worktrees" | "hooks" | "approve" | "prune" | "detail";

/** What the panel hands back as it closes: a report to post or a dialog to open, or an action on a worktree. */
export type PanelRequest =
	| { kind: "report"; report: "diff" | "hooks" | "approve" | "prune" }
	| { kind: "worktree"; entry: WtWorktreeEntry; action: WorktreeAction };

/** What the panel can do. */
export interface PanelActions {
	/** Everything the panel shows, gathered again (runs `wt list`, `hook show` and `--version`). */
	load(): Promise<PanelData>;
	/** Change a setting; saved at once. Returns what it did, for the notice row. */
	set(key: string, value: string | number | boolean | readonly string[]): Promise<string | undefined>;
	reset(key: string): Promise<string | undefined>;
	/** Run `request` once the panel has closed (it needs the transcript, a confirm dialog or the editor). */
	request(request: PanelRequest): void;
	/** The settings file, as people read it. */
	settingsFile: string;
}

export const INSTALL_COMMAND = "uv tool install worktrunk";

const line = (row: Row, fit?: PanelLine["fit"], optional?: boolean): PanelLine => ({
	row,
	...(fit ? { fit } : {}),
	...(optional ? { optional } : {}),
});
const blank: PanelLine = { row: [{ t: " " }], optional: true };

/** The selection cursor (`nav.cursor`, accent) or blanks as wide, so rows stay aligned. */
function cursor(selected: boolean | undefined, glyphs: Glyphs, measure: Measure): Span[] {
	if (selected === undefined) return [];
	const glyph = glyphs("nav.cursor") || ">";
	return selected ? [{ t: glyph, s: "accent strong" }, { t: " " }] : [{ t: " ".repeat(measure(glyph) + 1) }];
}

/** The worktrees of the snapshot, the current one first; none outside a repository or after an error. */
export function panelWorktrees(data: PanelData): WtWorktreeEntry[] {
	if (data.state?.kind !== "entries") return [];
	const worktrees = data.state.entries.filter((e): e is WtWorktreeEntry => e.kind === "worktree");
	return [...worktrees.filter(e => e.is_current), ...worktrees.filter(e => !e.is_current)];
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

/** One overview row and, for the rows ⏎ acts on, what it does and the hint row's word for it. */
export interface OverviewItem {
	row: Row;
	action?: { id: OverviewAction; label: string };
}

/** The overview's rows, top to bottom: the worktree this session is in, then the repository, then the extension. */
export function overviewItems(
	data: PanelData,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): OverviewItem[] {
	const dot = sep(glyphs);
	const items: OverviewItem[] = [];
	const { state } = data;
	if (!state) {
		items.push({
			row: factRow(
				"worktree",
				[...toneMark(glyphs, "disabled"), { t: "not in a git repository", s: "muted" }],
				measure,
			),
		});
	} else if (state.kind === "error") {
		items.push({
			row: factRow("worktree", [...toneMark(glyphs, "error"), { t: firstLine(state.message), s: "error" }], measure),
		});
	} else {
		const entries = state.entries;
		const current = entries.find(e => e.is_current);
		const defaultBranch = entries.find(e => e.is_main)?.branch;
		for (const [i, row] of currentRows(entries, glyphs, measure, data.at).entries()) {
			// The branch row is where the current worktree's diff starts.
			const offersDiff = i === 0 && current?.kind === "worktree" && current.branch !== "" && !current.is_main;
			items.push({
				row,
				...(offersDiff ? { action: { id: "diff" as const, label: `diff vs ${defaultBranch ?? "default"}` } } : {}),
			});
		}
		const t = tally(entries);
		items.push({
			row: factRow(
				"worktrees",
				[
					{ t: plural(t.worktrees, "worktree"), s: "text" },
					...(t.dirty > 0 ? [{ t: `${dot}${t.dirty} dirty`, s: "warning" }] : []),
					...(defaultBranch ? [{ t: `${dot}default ${defaultBranch}`, s: "dim" }] : []),
				],
				measure,
			),
			action: { id: "worktrees", label: "browse" },
		});
		items.push({
			row: factRow("prune", [{ t: "worktrees merged into the default branch", s: "muted" }], measure),
			action: { id: "prune", label: "preview prune" },
		});
	}
	if (data.hooks) {
		const pending = data.hooks.filter(h => h.requiresApproval).length;
		items.push({
			row: factRow(
				"hooks",
				data.hooks.length === 0
					? [{ t: "none configured", s: "muted" }]
					: [
							...toneMark(glyphs, pending > 0 ? "warning" : "success"),
							{ t: plural(data.hooks.length, "hook"), s: "text" },
							...(pending > 0
								? [{ t: `${dot}${pending} need${pending === 1 ? "s" : ""} approval`, s: "warning" }]
								: [{ t: `${dot}all approved`, s: "dim" }]),
						],
				measure,
			),
			...(pending > 0
				? { action: { id: "approve" as const, label: "read and approve" } }
				: data.hooks.length > 0
					? { action: { id: "hooks" as const, label: "show hooks" } }
					: {}),
		});
	}
	items.push({
		row: factRow(
			"widget",
			[
				{ t: data.widget.detail, s: data.widget.detail === "off" ? "dim" : "accent" },
				{
					t: `${dot}${data.widget.detail === "minimal" ? "status line" : `${data.widget.position} the prompt`}`,
					s: "muted",
				},
			],
			measure,
		),
		action: { id: "detail", label: "next detail" },
	});
	items.push({
		row: factRow(
			"worktrunk",
			data.version
				? [{ t: data.version.replace(/^(wt|git-wt|worktrunk)\s+/i, ""), s: "text" }]
				: [
						...toneMark(glyphs, "error"),
						{ t: "not installed", s: "error" },
						{ t: `${dot}${INSTALL_COMMAND}`, s: "dim" },
					],
			measure,
		),
	});
	return items;
}

/** The overview: every row, a cursor on the rows ⏎ acts on. `selected` counts only those rows. */
export function overviewView(
	data: PanelData,
	selected: number,
	settingsFile: string,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	const items = overviewItems(data, glyphs, measure);
	let n = -1;
	let at: number | undefined;
	const pick = items.some(item => item.action);
	const body = items.map((item, i) => {
		const chosen = item.action ? ++n === selected : false;
		if (chosen) at = i;
		return line([...cursor(pick ? chosen : undefined, glyphs, measure), ...item.row]);
	});
	const foot: PanelLine[] = [
		blank,
		line(
			[
				{ t: "saved in ", s: "dim" },
				{ t: settingsFile, s: "muted" },
			],
			undefined,
			true,
		),
	];
	return { head: [], body, ...(at === undefined ? {} : { cursor: at }), foot };
}

/** The rows ⏎ acts on, in order. */
export const overviewActions = (data: PanelData): { id: OverviewAction; label: string }[] =>
	overviewItems(data).flatMap(item => (item.action ? [item.action] : []));

// ---------------------------------------------------------------------------
// Worktrees
// ---------------------------------------------------------------------------

/** Every worktree, the current one first, a cursor on the selected one; under them its path and last commit. */
export function worktreesView(
	data: PanelData,
	selected: number,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	if (data.state?.kind !== "entries") {
		const why =
			data.state?.kind === "error" ? `wt list failed: ${firstLine(data.state.message)}` : "Not in a git repository.";
		return { head: [], body: [line([{ t: why, s: "muted" }], "wrap")], foot: [] };
	}
	const worktrees = panelWorktrees(data);
	if (worktrees.length === 0) return { head: [], body: [line([{ t: "No worktrees.", s: "muted" }])], foot: [] };
	const rows = worktreeRows(worktrees, { glyphs, measure, now: data.at });
	const body = rows.map((row, i) => line([...cursor(i === selected, glyphs, measure), ...row]));
	const entry = worktrees[selected];
	const foot: PanelLine[] = entry
		? [
				blank,
				line(
					[
						{ t: branchLabel(entry), s: "strong" },
						...(entry.is_current ? [{ t: `${sep(glyphs)}this session`, s: "accent" }] : []),
						...(entry.is_main ? [{ t: `${sep(glyphs)}main worktree`, s: "muted" }] : []),
					],
					undefined,
					true,
				),
				line([{ t: entry.path, s: "muted" }], undefined, true),
				line(commitValue(entry, glyphs, data.at), undefined, true),
			]
		: [];
	return { head: [], body, cursor: selected, foot };
}

// ---------------------------------------------------------------------------
// Settings and help
// ---------------------------------------------------------------------------

export function settingsTabView(
	data: PanelData,
	selected: number,
	file: string,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	return settingsView({ file }, data.settings, selected, glyphs, measure);
}

/** Help: the commands, one per row with what they do under them, then the panel's keys. Scrolls; nothing is selected. */
export function helpView(help: string, keys: PanelKeys, glyphs: Glyphs = noGlyphs): PanelView {
	const dot = sep(glyphs);
	const body: PanelLine[] = [];
	for (const raw of help.split("\n")) {
		const entry = raw.trim();
		if (entry === "") {
			body.push(blank);
			continue;
		}
		const match = /^(\/\S.*?)\s{2,}(.*)$/.exec(entry);
		if (!match) {
			body.push(line([{ t: entry, s: "strong" }], "wrap"));
			continue;
		}
		// The command on its own row, what it does under it, so a narrow panel wraps prose and not the command.
		body.push(line([{ t: match[1]!, s: "accent" }]), line([{ t: `  ${match[2]}`, s: "muted" }], "wrap"));
	}
	body.push(blank, line([{ t: "keys", s: "strong" }]));
	const keyRows: [string, string][] = [
		[`${keys.left}${keys.right}`, "switch tabs"],
		[`${keys.up}${keys.down}`, "move, or scroll this page"],
		[keys.confirm, "act on the selected row: diff, browse, prune, hooks, widget; a worktree's first action"],
		[
			`${ACTION_KEYS.move} ${ACTION_KEYS.diff} ${ACTION_KEYS.merge} ${ACTION_KEYS.remove}`,
			`move here${dot}diff${dot}merge${dot}remove the selected worktree (Worktrees)`,
		],
		["r", "reset a setting (Settings)"],
		[keys.cancel, "close"],
	];
	for (const [key, what] of keyRows)
		body.push(
			line(
				[
					{ t: padCells(key, 8), s: "accent" },
					{ t: what, s: "muted" },
				],
				"wrap",
			),
		);
	return { head: [], body, foot: [] };
}

/** Number of selectable rows (the panel clamps its cursors with this). */
export function selectableCount(tab: PanelTab, data: PanelData): number {
	switch (tab) {
		case "overview":
			return overviewActions(data).length;
		case "worktrees":
			return panelWorktrees(data).length;
		case "settings":
			return data.settings.length;
		case "help":
			return 0;
	}
}

// ---------------------------------------------------------------------------
// Hints
// ---------------------------------------------------------------------------

/** What ⏎ does on a setting, in the hint row's words. */
function changeLabel(setting: PanelSetting | undefined): string {
	switch (setting?.kind) {
		case "toggle":
			return "flip";
		case "choice":
			return "next";
		case "list":
			return "open";
		default:
			return "edit";
	}
}

/** The hint row's pairs for a tab and its selected row, as `/factory` shows them: the act first, close last. */
export function tabHints(
	tab: PanelTab,
	data: PanelData,
	selected: number,
	keys: PanelKeys,
): (readonly [string, string])[] {
	const pairs: (readonly [string, string])[] = [];
	const move: readonly [string, string] = [`${keys.up}${keys.down}`, tab === "help" ? "scroll" : "select"];
	switch (tab) {
		case "overview": {
			const action = overviewActions(data)[selected];
			if (action) pairs.push([keys.confirm, action.label]);
			break;
		}
		case "worktrees": {
			const entry = panelWorktrees(data)[selected];
			const actions = entry ? worktreeActions(entry) : [];
			const [first, ...rest] = actions;
			if (first) pairs.push([keys.confirm, ACTION_WORDS[first]]);
			for (const action of rest) pairs.push([ACTION_KEYS[action], ACTION_WORDS[action]]);
			break;
		}
		case "settings": {
			const setting = data.settings[selected];
			if (setting) pairs.push([keys.confirm, changeLabel(setting)]);
			if (setting?.kind === "choice" || setting?.kind === "toggle") pairs.push([keys.space, "step"]);
			if (setting && JSON.stringify(setting.value) !== JSON.stringify(setting.fallback)) pairs.push(["r", "reset"]);
			break;
		}
		case "help":
			break;
	}
	pairs.push(move, [`${keys.left}/${keys.right}`, "tabs"], [keys.cancel, "close"]);
	return pairs;
}
