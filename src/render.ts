/**
 * TUI rendering for worktrunk state, laid out like the swarm extension's progress block:
 * a titled rule, then one aligned row per worktree.
 *
 * Entry points share one layout:
 * - `renderWidgetLines()` — the widget block at a detail level; `createWorktreeWidget()` wraps it
 *   as a live component factory for `ui.setWidget`.
 * - `renderWorktrunkCall()` / `renderWorktrunkResult()` — tool call/result components.
 * - `renderWorktreeLines()` without a theme and with `headerRule: false` — unstyled lines for the
 *   `/wt-manage list` notification.
 */
import type { ExtensionRows, ExtensionUiFactory, Theme } from "@oh-my-pi/pi-coding-agent";
import { truncate, visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { WidgetLevel } from "./ui-settings";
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
	fg(color: string, text: string): string;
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
		bold: text => theme.style("strong", text),
		marker: kind => {
			switch (kind) {
				case "current":
					return theme.fg("accent", theme.symbols.symbol("status.enabled"));
				case "worktree":
					// Hollow circle: pairs with the filled `status.enabled` dot of the current row.
					return theme.fg("muted", theme.symbols.symbol("status.shadowed"));
				default:
					return theme.fg("dim", theme.symbols.symbol("status.disabled"));
			}
		},
		ok: theme.fg("success", theme.symbols.symbol("status.success")),
		fail: theme.fg("error", theme.symbols.symbol("status.error")),
		dot: theme.symbols.symbol("sep.dot"),
		rule: theme.symbols.sharp.horizontal,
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
	/** Fill the header with a horizontal rule up to `width` (default `true`). Notifications turn it off. */
	headerRule?: boolean;
}

/** Titled rule plus one aligned row per entry; every entry always gets a row. */
export function renderWorktreeLines(
	entries: WtListEntry[],
	width: number,
	theme?: Theme,
	options: WorktreeLinesOptions = {},
): string[] {
	const paint = paintWith(theme);
	const lines = [renderHeader(entries, width, paint, options.headerRule ?? true)];
	if (entries.length === 0) {
		lines.push(paint.fg("dim", " (no worktrees)"));
		return lines;
	}

	const rowEntries = options.onlyCurrent ? entries.filter(e => e.is_current) : entries;
	const cells = rowEntries.map(entry => {
		const kind = rowKind(entry);
		return {
			entry,
			kind,
			marker: paint.marker(kind),
			sync: formatSync(entry, paint),
			diff: formatDiff(entry, paint),
		};
	});
	// Theme glyphs differ in cell width (some presets use emoji), so pad markers to keep the branch column aligned.
	const markerWidth = Math.max(...cells.map(c => visibleWidth(c.marker)));
	const branchWidth = Math.max(...rowEntries.map(e => visibleWidth(e.branch)));
	const symbolsWidth = Math.max(...rowEntries.map(e => visibleWidth(e.symbols)));
	const syncWidth = Math.max(...cells.map(c => visibleWidth(c.sync)));
	const diffWidth = Math.max(...cells.map(c => visibleWidth(c.diff)));

	for (const { entry, kind, marker, sync, diff } of cells) {
		const branchColor = kind === "current" ? "accent" : kind === "worktree" ? "text" : "muted";
		const branch = paint.fg(branchColor, entry.branch.padEnd(branchWidth));
		const columns = [
			` ${padVisible(marker, markerWidth)} ${kind === "current" ? paint.bold(branch) : branch}`,
			paint.fg(isDirty(entry) ? "warning" : "muted", entry.symbols.padEnd(symbolsWidth)),
		];
		if (syncWidth > 0) columns.push(padVisible(sync, syncWidth));
		if (diffWidth > 0) columns.push(padVisible(diff, diffWidth));

		let tail: string;
		if (entry.kind === "branch") tail = paint.fg("dim", "no worktree");
		else if (options.showPath) tail = paint.fg("dim", entry.path);
		else tail = `${paint.fg("muted", entry.commit.short_sha)} ${paint.fg("dim", firstLine(entry.commit.message))}`;
		columns.push(tail);

		lines.push(truncate(columns.join("  ").trimEnd(), width));
	}
	return lines;
}

function renderHeader(entries: WtListEntry[], width: number, paint: Paint, rule: boolean): string {
	const worktrees = entries.filter(e => e.kind === "worktree").length;
	const branches = entries.length - worktrees;
	const dirty = entries.filter(isDirty).length;

	const parts = [paint.fg("muted", `${worktrees} worktree${worktrees === 1 ? "" : "s"}`)];
	if (branches > 0) parts.push(paint.fg("muted", `${branches} branch${branches === 1 ? "" : "es"}`));
	if (dirty > 0) parts.push(paint.fg("warning", `${dirty} dirty`));

	const label = ` ${paint.bold("worktrunk")} `;
	if (!rule) return truncate(paint.fg("accent", label) + parts.join(paint.dot), width);
	const hint = ` ${parts.join(paint.dot)} `;
	const fill = Math.max(0, width - visibleWidth(label) - visibleWidth(hint));
	return truncate(paint.fg("accent", label) + paint.fg("borderMuted", paint.rule.repeat(fill)) + hint, width);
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

/** Rows re-rendered from scratch on every frame. */
function linesRows(renderLines: (width: number) => string[]): ExtensionRows {
	return { render: renderLines };
}

/**
 * The widget block at `detail`: `minimal` is one status line, `compact` the header plus the current row, `full` the
 * header plus every row. `padTop` adds a blank line above the block (used when it sits below the prompt, next to omp's
 * status line).
 */
export function renderWidgetLines(
	entries: WtListEntry[],
	detail: WidgetLevel,
	width: number,
	theme?: Theme,
	padTop = false,
): string[] {
	let lines: string[];
	switch (detail) {
		case "minimal":
			lines = renderMinimalLine(entries, theme).map(line => truncate(line, width));
			break;
		case "compact":
			lines = renderWorktreeLines(entries, width, theme, { onlyCurrent: true });
			break;
		case "full":
			lines = renderWorktreeLines(entries, width, theme);
			break;
	}
	return padTop && lines.length > 0 ? ["", ...lines] : lines;
}

/** Live worktree block for `ui.setWidget`: `renderWidgetLines` over the getters' current values on every frame. */
export function createWorktreeWidget(
	getEntries: () => WtListEntry[],
	getDetail: () => WidgetLevel,
	getPadTop: () => boolean = () => false,
): ExtensionUiFactory {
	return (_tui, theme) => linesRows(width => renderWidgetLines(getEntries(), getDetail(), width, theme, getPadTop()));
}

export interface WorktrunkCallArgs {
	action: string;
	branch?: string;
	branches?: string[];
	base?: string;
	create?: boolean;
}

export function renderWorktrunkCall(args: WorktrunkCallArgs, theme: Theme): ExtensionRows {
	return linesRows(width => {
		const targets = args.branches?.length ? args.branches.join(" ") : args.branch;
		let line = `${theme.style("strong", theme.fg("text", "Worktrunk"))} ${theme.fg("accent", args.action)}`;
		if (targets) line += ` ${theme.fg("text", targets)}`;
		if (args.create) line += theme.fg("dim", ` (new${args.base ? ` from ${args.base}` : ""})`);
		return [truncate(line, width)];
	});
}

export function renderWorktrunkResult(details: WorktrunkToolDetails | undefined, theme: Theme): ExtensionRows {
	return linesRows(width => {
		if (!details) return [];
		const paint = paintWith(theme);
		const lines = resultLines(details, width, theme, paint);
		return lines.map(line => truncate(line, width));
	});
}

function resultLines(details: WorktrunkToolDetails, width: number, theme: Theme, paint: Paint): string[] {
	switch (details.action) {
		case "error":
			return renderErrorLines(details.error, width, paint);
		case "list":
			return renderWorktreeLines(details.entries, width, theme, { showPath: true });
		case "switch":
			return switchLines(details.result, paint);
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

/** `created` names its base and `existing` points at `/move`; `already_at` needs no move. */
function switchLines(result: WtSwitchResult, paint: Paint): string[] {
	const branch = paint.fg("accent", paint.bold(result.branch));
	switch (result.action) {
		case "created":
			return [
				`${paint.ok} Created worktree ${branch}${paint.fg("dim", ` from ${result.base_branch}`)}`,
				`   ${paint.fg("dim", result.path)}`,
				moveHint(result.path, paint),
			];
		case "existing":
			return [
				`${paint.ok} Switched to ${branch}`,
				`   ${paint.fg("dim", result.path)}`,
				moveHint(result.path, paint),
			];
		case "already_at":
			return [`${paint.ok} Already at ${branch}`, `   ${paint.fg("dim", result.path)}`];
	}
}

function moveHint(path: string, paint: Paint): string {
	return `   ${paint.fg("muted", "run")} ${paint.fg("accent", `/move ${path}`)} ${paint.fg("muted", "to relocate this session")}`;
}

/** Most rows an error result may take; a longer message (e.g. a stderr dump) ends in an ellipsis. */
export const MAX_ERROR_LINES = 8;

/**
 * The full error message word-wrapped to `width`: the first row after the fail marker, continuation rows indented
 * under the text. Capped at `MAX_ERROR_LINES` rows so a long stderr dump cannot flood the transcript.
 */
function renderErrorLines(message: string, width: number, paint: Paint): string[] {
	const prefix = `${paint.fail} `;
	const indent = " ".repeat(visibleWidth(prefix));
	const textWidth = Math.max(1, width - indent.length);
	const rows = message
		.trim()
		.split(/\r?\n/)
		.flatMap(line => (line.trim() === "" ? [] : wrap(line.trim(), textWidth)))
		.map(row => row.trimEnd());
	if (rows.length === 0) rows.push("unknown error");
	if (rows.length > MAX_ERROR_LINES) {
		rows.length = MAX_ERROR_LINES;
		rows[MAX_ERROR_LINES - 1] = truncate(`${rows[MAX_ERROR_LINES - 1]}…`, textWidth);
	}
	return rows.map((row, i) => `${i === 0 ? prefix : indent}${paint.fg("error", row)}`);
}
