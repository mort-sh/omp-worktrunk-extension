/**
 * TUI rendering for worktrunk state, laid out like the swarm extension's progress block:
 * a titled rule, then one aligned row per worktree.
 *
 * Entry points share one layout:
 * - `createWorktreeWidget()` — live component factory for `ui.setWidget`.
 * - `renderWorktrunkCall()` / `renderWorktrunkResult()` — tool call/result components.
 * - `renderWorktreeLines()` without a theme — unstyled lines for `/wt-manage` notifications.
 */
import type { ExtensionUiComponentFactory, Theme, ThemeColor } from "@oh-my-pi/pi-coding-agent";
import type { Component } from "@oh-my-pi/pi-tui";
import { truncateToWidth, visibleWidth } from "@oh-my-pi/pi-tui";
import type { WtListEntry, WtMergeResult, WtRemoveResult, WtSwitchResult } from "./wt/types";

/** `details` payload of the `worktrunk` tool; drives `renderWorktrunkResult`. */
export type WorktrunkToolDetails =
	| { action: "list"; entries: WtListEntry[] }
	| { action: "switch"; result: WtSwitchResult }
	| { action: "merge"; result: WtMergeResult }
	| { action: "remove"; removed: WtRemoveResult }
	| { action: "error"; error: string };

type RowKind = "current" | "worktree" | "branch";

/** Painter over an optional theme, so styled and unstyled output share one layout. */
interface Paint {
	fg(color: ThemeColor, text: string): string;
	bold(text: string): string;
	marker(kind: RowKind): string;
	ok: string;
	fail: string;
	dot: string;
	rule: string;
}

function paintWith(theme?: Theme): Paint {
	if (!theme) {
		const markers: Record<RowKind, string> = { current: "*", worktree: " ", branch: "-" };
		return {
			fg: (_color, text) => text,
			bold: text => text,
			marker: kind => markers[kind],
			ok: "[ok]",
			fail: "[!!]",
			dot: " - ",
			rule: "-",
		};
	}
	return {
		fg: (color, text) => theme.fg(color, text),
		bold: text => theme.bold(text),
		marker: kind => {
			switch (kind) {
				case "current":
					return theme.fg("accent", theme.status.enabled);
				case "worktree":
					return theme.fg("muted", theme.status.pending);
				default:
					return theme.fg("dim", theme.status.disabled);
			}
		},
		ok: theme.fg("success", theme.status.success),
		fail: theme.fg("error", theme.status.error),
		dot: theme.sep.dot,
		rule: theme.boxSharp.horizontal,
	};
}

function rowKind(entry: WtListEntry): RowKind {
	if (entry.is_current) return "current";
	return entry.kind === "worktree" ? "worktree" : "branch";
}

function isDirty(entry: WtListEntry): boolean {
	if (entry.kind !== "worktree" || !entry.working_tree) return false;
	const tree = entry.working_tree;
	return tree.staged || tree.modified || tree.untracked || tree.renamed || tree.deleted;
}

/** Ahead/behind vs the default branch, empty when in sync. */
function formatSync(entry: WtListEntry, paint: Paint): string {
	const parts: string[] = [];
	if (entry.main && entry.main.ahead > 0) parts.push(paint.fg("success", `↑${entry.main.ahead}`));
	if (entry.main && entry.main.behind > 0) parts.push(paint.fg("warning", `↓${entry.main.behind}`));
	return parts.join(" ");
}

/** Uncommitted line counts, empty when the tree has no diff. */
function formatDiff(entry: WtListEntry, paint: Paint): string {
	if (entry.kind !== "worktree" || !entry.working_tree) return "";
	const { added, deleted } = entry.working_tree.diff;
	const parts: string[] = [];
	if (added > 0) parts.push(paint.fg("success", `+${added}`));
	if (deleted > 0) parts.push(paint.fg("error", `-${deleted}`));
	return parts.join(" ");
}

function padVisible(text: string, width: number): string {
	return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

export interface WorktreeLinesOptions {
	/** Show each row's worktree path instead of its last commit. */
	showPath?: boolean;
	/** Render the header (full counts) but only the current entry's row. */
	onlyCurrent?: boolean;
}

/** Titled rule plus one aligned row per entry; every entry always gets a row. */
export function renderWorktreeLines(
	entries: WtListEntry[],
	width: number,
	theme?: Theme,
	options: WorktreeLinesOptions = {},
): string[] {
	const paint = paintWith(theme);
	const lines = [renderHeader(entries, width, paint)];
	if (entries.length === 0) {
		lines.push(paint.fg("dim", " (no worktrees)"));
		return lines;
	}

	const rowEntries = options.onlyCurrent ? entries.filter(e => e.is_current) : entries;
	const cells = rowEntries.map(entry => ({
		entry,
		kind: rowKind(entry),
		sync: formatSync(entry, paint),
		diff: formatDiff(entry, paint),
	}));
	const branchWidth = Math.max(...rowEntries.map(e => visibleWidth(e.branch)));
	const symbolsWidth = Math.max(...rowEntries.map(e => visibleWidth(e.symbols)));
	const syncWidth = Math.max(...cells.map(c => visibleWidth(c.sync)));
	const diffWidth = Math.max(...cells.map(c => visibleWidth(c.diff)));

	for (const { entry, kind, sync, diff } of cells) {
		const branchColor: ThemeColor = kind === "current" ? "accent" : kind === "worktree" ? "text" : "muted";
		const branch = paint.fg(branchColor, entry.branch.padEnd(branchWidth));
		const columns = [
			` ${paint.marker(kind)} ${kind === "current" ? paint.bold(branch) : branch}`,
			paint.fg(isDirty(entry) ? "warning" : "muted", entry.symbols.padEnd(symbolsWidth)),
		];
		if (syncWidth > 0) columns.push(padVisible(sync, syncWidth));
		if (diffWidth > 0) columns.push(padVisible(diff, diffWidth));

		let tail: string;
		if (entry.kind === "branch") tail = paint.fg("dim", "no worktree");
		else if (options.showPath) tail = paint.fg("dim", entry.path);
		else tail = `${paint.fg("muted", entry.commit.short_sha)} ${paint.fg("dim", firstLine(entry.commit.message))}`;
		columns.push(tail);

		lines.push(truncateToWidth(columns.join("  ").trimEnd(), width));
	}
	return lines;
}

function renderHeader(entries: WtListEntry[], width: number, paint: Paint): string {
	const worktrees = entries.filter(e => e.kind === "worktree").length;
	const branches = entries.length - worktrees;
	const dirty = entries.filter(isDirty).length;

	const parts = [paint.fg("muted", `${worktrees} worktree${worktrees === 1 ? "" : "s"}`)];
	if (branches > 0) parts.push(paint.fg("muted", `${branches} branch${branches === 1 ? "" : "es"}`));
	if (dirty > 0) parts.push(paint.fg("warning", `${dirty} dirty`));

	const label = ` ${paint.bold("worktrunk")} `;
	const hint = ` ${parts.join(paint.dot)} `;
	const fill = Math.max(0, width - visibleWidth(label) - visibleWidth(hint));
	return truncateToWidth(paint.fg("accent", label) + paint.fg("borderMuted", paint.rule.repeat(fill)) + hint, width);
}

function firstLine(text: string): string {
	return text.split(/\r?\n/, 1)[0] ?? "";
}

/** One line: current worktree's branch, dirty/status symbols, and ahead/behind — for the
 *  `minimal` detail level. */
export function renderMinimalLine(entries: WtListEntry[], theme?: Theme): string[] {
	const paint = paintWith(theme);
	const current = entries.find(e => e.is_current);
	if (!current) return [paint.fg("dim", "worktrunk: no worktree info")];
	const parts = [
		paint.bold(paint.fg("accent", current.branch)),
		paint.fg(isDirty(current) ? "warning" : "muted", current.symbols),
	];
	const sync = formatSync(current, paint);
	if (sync) parts.push(sync);
	return [`${paint.fg("muted", "worktrunk")} ${parts.join(" ")}`];
}

/** Width-aware component re-rendered from scratch on every frame. */
class LinesComponent implements Component {
	constructor(private readonly renderLines: (width: number) => string[]) {}

	render(width: number): string[] {
		return this.renderLines(width);
	}

	invalidate(): void {
		// Rendered fresh each frame; nothing cached.
	}
}

/**
 * Live worktree block for `ui.setWidget`; `getDetail` picks how much of the tree renders.
 * `getPadTop` adds a blank line above the block (used when it sits below omp's status line).
 */
export function createWorktreeWidget(
	getEntries: () => WtListEntry[],
	getDetail: () => "minimal" | "compact" | "full",
	getPadTop: () => boolean = () => false,
): ExtensionUiComponentFactory {
	return (_tui, theme) =>
		new LinesComponent(width => {
			const entries = getEntries();
			let lines: string[];
			switch (getDetail()) {
				case "minimal":
					lines = renderMinimalLine(entries, theme);
					break;
				case "compact":
					lines = renderWorktreeLines(entries, width, theme, { onlyCurrent: true });
					break;
				case "full":
					lines = renderWorktreeLines(entries, width, theme);
					break;
			}
			return getPadTop() && lines.length > 0 ? ["", ...lines] : lines;
		});
}

export interface WorktrunkCallArgs {
	action: string;
	branch?: string;
	branches?: string[];
	base?: string;
	create?: boolean;
}

export function renderWorktrunkCall(args: WorktrunkCallArgs, theme: Theme): Component {
	return new LinesComponent(width => {
		const targets = args.branches?.length ? args.branches.join(" ") : args.branch;
		let line = `${theme.bold(theme.fg("text", "Worktrunk"))} ${theme.fg("accent", args.action)}`;
		if (targets) line += ` ${theme.fg("text", targets)}`;
		if (args.create) line += theme.fg("dim", ` (new${args.base ? ` from ${args.base}` : ""})`);
		return [truncateToWidth(line, width)];
	});
}

export function renderWorktrunkResult(details: WorktrunkToolDetails | undefined, theme: Theme): Component {
	return new LinesComponent(width => {
		if (!details) return [];
		const paint = paintWith(theme);
		const lines = resultLines(details, width, theme, paint);
		return lines.map(line => truncateToWidth(line, width));
	});
}

function resultLines(details: WorktrunkToolDetails, width: number, theme: Theme, paint: Paint): string[] {
	switch (details.action) {
		case "error":
			return [`${paint.fail} ${paint.fg("error", firstLine(details.error))}`];
		case "list":
			return renderWorktreeLines(details.entries, width, theme, { showPath: true });
		case "switch": {
			const { result } = details;
			const verb = result.action === "created" ? "Created worktree" : "Switched to";
			const base = result.base_branch ? paint.fg("dim", ` from ${result.base_branch}`) : "";
			return [
				`${paint.ok} ${verb} ${paint.fg("accent", paint.bold(result.branch))}${base}`,
				`   ${paint.fg("dim", result.path)}`,
				`   ${paint.fg("muted", "run")} ${paint.fg("accent", `/move ${result.path}`)} ${paint.fg("muted", "to relocate this session")}`,
			];
		}
		case "merge": {
			const { result } = details;
			const flags = [
				result.squashed && "squashed",
				result.rebased && "rebased",
				result.committed && "committed",
				result.removed ? "worktree removed" : "worktree kept",
			].filter((flag): flag is string => typeof flag === "string");
			return [
				`${paint.ok} Merged ${paint.fg("accent", paint.bold(result.branch))} ${paint.fg("muted", "→")} ${paint.fg("accent", result.target)}`,
				`   ${paint.fg("dim", flags.join(paint.dot))}`,
			];
		}
		case "remove":
			if (details.removed.length === 0) return [paint.fg("dim", " (nothing removed)")];
			return details.removed.flatMap(entry => [
				`${paint.ok} Removed ${paint.fg("accent", paint.bold(entry.branch))} ${paint.fg("dim", entry.branch_deleted ? "branch deleted" : "branch kept")}`,
				`   ${paint.fg("dim", entry.path)}`,
			]);
	}
}
