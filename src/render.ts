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
import { parseListOutput, type WtDiffResult } from "./wt/actions";
import { stripAnsi } from "./wt/runner";
import { branchLabel } from "./wt/status";
import type { WtHookInfo, WtListEntry, WtMergeResult, WtPruneResult, WtRemoveResult, WtSwitchResult } from "./wt/types";

/** What the widget shows: the worktrees `wt list` gave, or the error it failed with. */
export type WidgetState = { kind: "entries"; entries: WtListEntry[] } | { kind: "error"; message: string };

/** `details` payload of the `worktrunk` tool; drives `renderWorktrunkResult`. */
export type WorktrunkToolDetails =
	| { action: "list"; entries: WtListEntry[] }
	| { action: "switch"; result: WtSwitchResult; needsMove?: boolean }
	| { action: "merge"; result: WtMergeResult }
	| { action: "remove"; removed: WtRemoveResult }
	| { action: "diff"; result: WtDiffResult }
	| { action: "prune"; result: WtPruneResult }
	| { action: "hooks"; hooks: WtHookInfo[] }
	| { action: "error"; error: string };

type RowKind = "current" | "worktree" | "branch";

/** Painter over an optional theme, so styled and unstyled output share one layout. */
interface Paint {
	fg(color: string, text: string): string;
	bold(text: string): string;
	marker(kind: RowKind): string;
	ok: string;
	fail: string;
	/** Marker for something that has not happened yet (a dry-run preview). */
	pending: string;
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
			pending: "[..]",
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
		pending: theme.fg("muted", theme.symbols.symbol("status.shadowed")),
		dot: theme.symbols.symbol("sep.dot"),
		rule: theme.symbols.box.horizontal,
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
function syncCell(entry: WtListEntry, paint: Paint): string {
	const parts: string[] = [];
	if (entry.main && entry.main.ahead > 0) parts.push(paint.fg("success", `↑${entry.main.ahead}`));
	if (entry.main && entry.main.behind > 0) parts.push(paint.fg("warning", `↓${entry.main.behind}`));
	return parts.join(" ");
}

/** Unpushed (`⇡n`) and unpulled (`⇣n`) commits vs the upstream, empty when in sync or without an upstream. */
function upstreamCell(entry: WtListEntry, paint: Paint): string {
	const parts: string[] = [];
	if (entry.remote && entry.remote.ahead > 0) parts.push(paint.fg("accent", `⇡${entry.remote.ahead}`));
	if (entry.remote && entry.remote.behind > 0) parts.push(paint.fg("warning", `⇣${entry.remote.behind}`));
	return parts.join(" ");
}

/** Ahead/behind vs the default branch (`↑n ↓n`); unstyled without a theme. */
export function formatSync(entry: WtListEntry, theme?: Theme): string {
	return syncCell(entry, paintWith(theme));
}

/** Upstream state (`⇡n` unpushed in accent, `⇣n` unpulled in warning); unstyled without a theme. */
export function formatUpstream(entry: WtListEntry, theme?: Theme): string {
	return upstreamCell(entry, paintWith(theme));
}

/**
 * Compact age of a commit: `now` under a minute, then `Nm`, `Nh`, `Nd` (under a week), `Nw` (under 52 weeks), `Ny`,
 * floored at every step. A missing timestamp (`<= 0`) gives `""`; a timestamp in the future counts as `now`.
 * `timestampSec` is in seconds (as `wt list` reports it), `nowMs` in milliseconds.
 */
export function formatAge(timestampSec: number, nowMs: number): string {
	if (!(timestampSec > 0)) return "";
	const seconds = Math.floor(nowMs / 1000 - timestampSec);
	if (seconds < 60) return "now";
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d`;
	const weeks = Math.floor(days / 7);
	if (weeks < 52) return `${weeks}w`;
	return `${Math.max(1, Math.floor(days / 365))}y`;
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
	/** Clock for the commit-age column, in milliseconds (default `Date.now()`). */
	now?: number;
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
	const now = options.now ?? Date.now();
	const cells = rowEntries.map(entry => {
		const kind = rowKind(entry);
		return {
			entry,
			kind,
			marker: paint.marker(kind),
			sync: syncCell(entry, paint),
			upstream: upstreamCell(entry, paint),
			diff: formatDiff(entry, paint),
			age: formatAge(entry.commit.timestamp, now),
		};
	});
	// Theme glyphs differ in cell width (some presets use emoji), so pad markers to keep the branch column aligned.
	const markerWidth = Math.max(...cells.map(c => visibleWidth(c.marker)));
	const branchWidth = Math.max(...rowEntries.map(e => visibleWidth(branchLabel(e))));
	const symbolsWidth = Math.max(...rowEntries.map(e => visibleWidth(e.symbols)));
	const syncWidth = Math.max(...cells.map(c => visibleWidth(c.sync)));
	const upstreamWidth = Math.max(...cells.map(c => visibleWidth(c.upstream)));
	const diffWidth = Math.max(...cells.map(c => visibleWidth(c.diff)));
	const ageWidth = Math.max(...cells.map(c => visibleWidth(c.age)));

	for (const { entry, kind, marker, sync, upstream, diff, age } of cells) {
		const branchColor = kind === "current" ? "accent" : kind === "worktree" ? "text" : "muted";
		const branch = paint.fg(branchColor, padVisible(branchLabel(entry), branchWidth));
		const columns = [
			` ${padVisible(marker, markerWidth)} ${kind === "current" ? paint.bold(branch) : branch}`,
			paint.fg(isDirty(entry) ? "warning" : "muted", padVisible(entry.symbols, symbolsWidth)),
		];
		if (syncWidth > 0) columns.push(padVisible(sync, syncWidth));
		if (upstreamWidth > 0) columns.push(padVisible(upstream, upstreamWidth));
		if (diffWidth > 0) columns.push(padVisible(diff, diffWidth));
		if (ageWidth > 0) columns.push(paint.fg("dim", padVisible(age, ageWidth)));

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

	const parts = [paint.fg("dim", `${worktrees} worktree${worktrees === 1 ? "" : "s"}`)];
	if (branches > 0) parts.push(paint.fg("dim", `${branches} branch${branches === 1 ? "" : "es"}`));
	if (dirty > 0) parts.push(paint.fg("warning", `${dirty} dirty`));
	const dot = paint.fg("dim", paint.dot);

	const label = paint.fg("accent", paint.bold("worktrunk"));
	if (!rule) return truncate(` ${label} ${parts.join(dot)}`, width);
	// The layout of omp's own labelled rule (three rule cells, the label, the rule to the edge), so this header lines
	// up with the headers of other widgets stacked in the same place.
	const line = (cells: number) => paint.fg("border", paint.rule.repeat(Math.max(0, cells)));
	if (width < RULE_LEAD + 3) return line(width);
	const text = ` ${truncate([label, ...parts].join(dot), width - RULE_LEAD - 2)} `;
	return line(RULE_LEAD) + text + line(width - RULE_LEAD - visibleWidth(text));
}

/** Rule cells before a header's label. */
const RULE_LEAD = 3;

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
		paint.bold(paint.fg("accent", branchLabel(current))),
		paint.fg(isDirty(current) ? "warning" : "muted", current.symbols),
	];
	const sync = syncCell(current, paint);
	if (sync) parts.push(sync);
	const upstream = upstreamCell(current, paint);
	if (upstream) parts.push(upstream);
	return [`${paint.fg("muted", "worktrunk")} ${parts.join(" ")}`];
}

/** Rows re-rendered from scratch on every frame. */
function linesRows(renderLines: (width: number) => string[]): ExtensionRows {
	return { render: renderLines };
}

/**
 * The widget block at `detail`: `minimal` is one status line, `compact` the header plus the current row, `full` the
 * header plus every row. `padTop` adds a blank line above the block (used when it sits below the prompt, next to omp's
 * status line). `now` (ms, default `Date.now()`) is the clock for the commit-age column.
 */
export function renderWidgetLines(
	entries: WtListEntry[],
	detail: WidgetLevel,
	width: number,
	theme?: Theme,
	padTop = false,
	now?: number,
): string[] {
	let lines: string[];
	switch (detail) {
		case "minimal":
			lines = renderMinimalLine(entries, theme).map(line => truncate(line, width));
			break;
		case "compact":
			lines = renderWorktreeLines(entries, width, theme, { onlyCurrent: true, now });
			break;
		case "full":
			lines = renderWorktreeLines(entries, width, theme, { now });
			break;
	}
	return padTop && lines.length > 0 ? ["", ...lines] : lines;
}

/**
 * The widget block for `state`: `renderWidgetLines` over its entries, or for an error one muted
 * `worktrunk: <first line of the error>` line at every detail level.
 */
export function renderWidgetState(
	state: WidgetState,
	detail: WidgetLevel,
	width: number,
	theme?: Theme,
	padTop = false,
	now?: number,
): string[] {
	if (state.kind === "entries") return renderWidgetLines(state.entries, detail, width, theme, padTop, now);
	const line = truncate(paintWith(theme).fg("muted", `worktrunk: ${firstLine(state.message.trim())}`), width);
	return padTop ? ["", line] : [line];
}

/** Live worktree block for `ui.setWidget`: `renderWidgetState` over the getters' current values on every frame. */
export function createWorktreeWidget(
	getState: () => WidgetState,
	getDetail: () => WidgetLevel,
	getPadTop: () => boolean = () => false,
): ExtensionUiFactory {
	return (_tui, theme) => linesRows(width => renderWidgetState(getState(), getDetail(), width, theme, getPadTop()));
}

export interface WorktrunkCallArgs {
	action: string;
	repo?: string;
	branch?: string;
	branches?: string[];
	base?: string;
	create?: boolean;
	target?: string;
	stat?: boolean;
	apply?: boolean;
}

/** `Worktrunk <action> …`: `merge feat-x → main`, `diff feat-x (patch)`, `prune (dry run)`/`prune (apply)`. */
export function renderWorktrunkCall(args: WorktrunkCallArgs, theme: Theme): ExtensionRows {
	return linesRows(width => {
		const targets = args.branches?.length ? args.branches.join(" ") : args.branch;
		let line = `${theme.style("strong", theme.fg("text", "Worktrunk"))} ${theme.fg("accent", args.action)}`;
		if (targets) line += ` ${theme.fg("text", targets)}`;
		if ((args.action === "merge" || args.action === "diff") && args.target) {
			line += ` ${theme.fg("muted", "→")} ${theme.fg("text", args.target)}`;
		}
		if (args.action === "diff" && args.stat === false) line += theme.fg("dim", " (patch)");
		if (args.action === "prune") line += theme.fg("dim", args.apply ? " (apply)" : " (dry run)");
		if (args.create) line += theme.fg("dim", ` (new${args.base ? ` from ${args.base}` : ""})`);
		if (args.repo) line += theme.fg("muted", ` in ${stripAnsi(args.repo).replace(/[\r\n\t]/g, " ")}`);
		return [truncate(line, width)];
	});
}

/** Tool result rows; `now` (ms, default `Date.now()`) is the clock for the list's commit-age column. */
export function renderWorktrunkResult(
	details: WorktrunkToolDetails | undefined,
	theme: Theme,
	now?: number,
): ExtensionRows {
	const shown = details?.action === "list" ? listDetails(details.entries) : details;
	return linesRows(width => {
		if (!shown) return [];
		const paint = paintWith(theme);
		const lines = resultLines(shown, width, theme, paint, now);
		return lines.map(line => truncate(line, width));
	});
}

/**
 * A list result's entries normalized as `listWorktrees` does: sessions saved by earlier versions hold `wt list`'s
 * JSON as it came (a schema 2 envelope, rows with null fields). An unreadable value becomes an error result.
 */
function listDetails(entries: unknown): WorktrunkToolDetails {
	try {
		return { action: "list", entries: parseListOutput(entries) };
	} catch (err) {
		return { action: "error", error: err instanceof Error ? err.message : String(err) };
	}
}

function resultLines(
	details: WorktrunkToolDetails,
	width: number,
	theme: Theme,
	paint: Paint,
	now: number | undefined,
): string[] {
	switch (details.action) {
		case "error":
			return renderErrorLines(details.error, width, paint);
		case "list":
			return renderWorktreeLines(details.entries, width, theme, { showPath: true, now });
		case "switch":
			return switchLines(details.result, paint, details.needsMove);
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
		case "diff":
			return diffLines(details.result, paint, MAX_DIFF_ROWS);
		case "prune":
			return pruneLines(details.result, paint);
		case "hooks":
			return hooksLines(details.hooks, paint);
	}
}

/** Most diff rows a tool result shows; the rest is summarized as `… N more lines`. */
export const MAX_DIFF_ROWS = 8;

export interface DiffLinesOptions {
	/** Most body rows before `… N more lines` (default `MAX_DIFF_ROWS`). */
	maxRows?: number;
}

/**
 * Header (`Diff <branch> → <target>  stat|patch`, plus `· truncated` when the CLI output was cut) and the diff body,
 * capped at `maxRows` rows. Unstyled without a theme (for notifications).
 */
export function renderDiffLines(result: WtDiffResult, theme?: Theme, opts: DiffLinesOptions = {}): string[] {
	return diffLines(result, paintWith(theme), opts.maxRows ?? MAX_DIFF_ROWS);
}

/** Plain text rows of CLI output: ANSI stripped, tabs expanded, trailing blank lines dropped. */
function textRows(text: string): string[] {
	const rows = stripAnsi(text)
		.replaceAll("\t", "   ")
		.split(/\r?\n/)
		.map(row => row.trimEnd());
	while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
	return rows;
}

function diffRow(row: string, stat: boolean, paint: Paint): string {
	if (stat) {
		// ` path | 40 ++++----`: colour the histogram, keep the rest plain.
		const match = /^(.*\|\s*\d+\s)(\+*)(-*)$/.exec(row);
		if (!match) return paint.fg("muted", row);
		return `${match[1]}${paint.fg("success", match[2] ?? "")}${paint.fg("error", match[3] ?? "")}`;
	}
	if (row.startsWith("+++") || row.startsWith("---")) return paint.fg("muted", row);
	if (row.startsWith("+")) return paint.fg("success", row);
	if (row.startsWith("-")) return paint.fg("error", row);
	if (row.startsWith("@@")) return paint.fg("accent", row);
	if (row.startsWith("diff ") || row.startsWith("index ")) return paint.fg("muted", row);
	return row;
}

function diffLines(result: WtDiffResult, paint: Paint, maxRows: number): string[] {
	const branch = result.branch === "@" ? "current worktree" : result.branch;
	let header = `${paint.ok} Diff ${paint.fg("accent", paint.bold(branch))} ${paint.fg("muted", "→")} ${paint.fg("accent", result.target ?? "default branch")}  ${paint.fg("dim", result.stat ? "stat" : "patch")}`;
	if (result.truncated) header += paint.fg("dim", `${paint.dot}truncated`);
	const rows = textRows(result.text);
	if (rows.length === 0) return [header, `   ${paint.fg("dim", "(no changes)")}`];
	const cap = Math.max(1, maxRows);
	const shown = rows.slice(0, cap).map(row => `   ${diffRow(row, result.stat, paint)}`);
	if (rows.length > cap) shown.push(`   ${paint.fg("dim", `… ${rows.length - cap} more lines`)}`);
	return [header, ...shown];
}

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Tag on the prune row of the worktree this session runs in (`kind === "current"`). */
export const PRUNE_THIS_SESSION = "(this session)";

/** Line a dry run adds when it lists the session's own worktree: applying is refused until the session moves. */
export const PRUNE_REFUSES_CURRENT =
	"Applying will refuse while this session's worktree is listed; /move to another worktree first.";

/** Whether a prune result lists the worktree this session runs in. */
export function pruneIncludesCurrent(result: WtPruneResult): boolean {
	return result.entries.some(e => e.kind === "current");
}

/**
 * `Prune preview: N worktrees would be removed (dry run)` or `Pruned N worktrees`, then one row per worktree; the
 * session's own worktree is tagged `(this session)`, and a dry run listing it ends with `PRUNE_REFUSES_CURRENT`.
 */
export function renderPruneLines(result: WtPruneResult, theme?: Theme): string[] {
	return pruneLines(result, paintWith(theme));
}

function pruneLines(result: WtPruneResult, paint: Paint): string[] {
	const { entries } = result;
	if (entries.length === 0) return [`${paint.ok} Nothing to prune`];
	const header = result.applied
		? `${paint.ok} Pruned ${plural(entries.length, "worktree")}`
		: `${paint.pending} Prune preview: ${plural(entries.length, "worktree")} would be removed ${paint.fg("dim", "(dry run)")}`;
	const branchWidth = Math.max(...entries.map(e => visibleWidth(e.branch)));
	const rows = entries.map(entry => {
		const branch = paint.fg(result.applied ? "muted" : "text", padVisible(entry.branch, branchWidth));
		const where = entry.path ?? (entry.kind === "branch" ? "branch only" : "");
		const tag = entry.kind === "current" ? `  ${paint.fg("warning", PRUNE_THIS_SESSION)}` : "";
		return `   ${branch}  ${paint.fg("dim", where)}${tag}`.trimEnd();
	});
	if (!result.applied && pruneIncludesCurrent(result))
		rows.push(`${paint.fail} ${paint.fg("warning", PRUNE_REFUSES_CURRENT)}`);
	return [header, ...rows];
}

/** One row per hook (`✓`/`✗`, hook, source, name, `needs approval`), plus the approval hint when any needs it. */
export function renderHooksLines(hooks: WtHookInfo[], theme?: Theme): string[] {
	return hooksLines(hooks, paintWith(theme));
}

function hooksLines(hooks: WtHookInfo[], paint: Paint): string[] {
	if (hooks.length === 0) return [`   ${paint.fg("dim", "(no hooks configured)")}`];
	const hookWidth = Math.max(...hooks.map(h => visibleWidth(h.hook)));
	const sourceWidth = Math.max(...hooks.map(h => visibleWidth(h.source)));
	const nameWidth = Math.max(...hooks.map(h => visibleWidth(h.name ?? "")));
	const lines = hooks.map(h => {
		const columns = [
			`${h.requiresApproval ? paint.fail : paint.ok} ${paint.fg("text", padVisible(h.hook, hookWidth))}`,
			paint.fg("muted", padVisible(h.source, sourceWidth)),
		];
		// Pad the name only when the approval tag follows it, so no row ends in styled padding.
		const name = h.requiresApproval ? padVisible(h.name ?? "", nameWidth) : (h.name ?? "");
		if (nameWidth > 0 && name) columns.push(paint.fg("dim", name));
		if (h.requiresApproval) columns.push(paint.fg("warning", "needs approval"));
		return columns.join("  ").trimEnd();
	});
	if (hooks.some(h => h.requiresApproval)) {
		lines.push(
			`   ${paint.fg("muted", "run")} ${paint.fg("accent", "git-wt config approvals add")} ${paint.fg("muted", "to approve project hooks")}`,
		);
	}
	return lines;
}

/** `created` names its base; the session's location determines whether to show `/move`. */
function switchLines(result: WtSwitchResult, paint: Paint, needsMove = result.action !== "already_at"): string[] {
	const branch = paint.fg("accent", paint.bold(result.branch));
	const path = `   ${paint.fg("dim", result.path)}`;
	if (!needsMove) return [`${paint.ok} Already at ${branch}`, path];
	switch (result.action) {
		case "created":
			return [
				`${paint.ok} Created worktree ${branch}${paint.fg("dim", ` from ${result.base_branch}`)}`,
				path,
				moveHint(result.path, paint),
			];
		case "existing":
			return [`${paint.ok} Switched to ${branch}`, path, moveHint(result.path, paint)];
		case "already_at":
			return [`${paint.ok} Found worktree ${branch}`, path, moveHint(result.path, paint)];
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
