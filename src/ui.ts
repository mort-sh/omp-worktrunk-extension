/**
 * What the status line, the box under the prompt and the `/wt-manage` cards say, drawn like omp-software-factory's.
 * Pure and host-free: rows are spans of theme style tokens (painted by omp against the live theme), glyphs come from a
 * lookup (the live theme's symbol preset in a UI, none elsewhere), widths from a measure, and the status line is plain
 * text with glyphs because omp strips styling from it. `tui.ts` paints these rows; `render.ts` keeps the tool cards and
 * the plain text of notifications.
 */
import { codePoints, type Glyphs, type Measure, noGlyphs, type PanelLine, type Row, type Span } from "./settings-panel";
import type { WidgetLevel } from "./ui-settings";
import type { WtDiffResult } from "./wt/actions";
import { stripAnsi } from "./wt/runner";
import { branchLabel } from "./wt/status";
import type { WtHookInfo, WtListEntry, WtPruneResult } from "./wt/types";

export { codePoints, type Glyphs, type Measure, noGlyphs, type PanelLine, type Row, type Span };

/** What the box and the status line show: the worktrees `wt list` gave, or the error it failed with. */
export type WorktreeState = { kind: "entries"; entries: WtListEntry[] } | { kind: "error"; message: string };

export const sep = (glyphs: Glyphs): string => glyphs("sep.dot") || " · ";

export const count = (n: number): string => n.toLocaleString("en-US");

/** `1 worktree`, `3 worktrees`; `many` for a word whose plural is not `word` + s. */
export const plural = (n: number, word: string, many = `${word}s`): string => `${count(n)} ${n === 1 ? word : many}`;

/** The short name in the top edge of the box and of every card. */
export const TITLE = "wt";

/** Theme symbol keys for the counts in a title: omp's own worktree, branch and diff icons. */
export const COUNT_ICONS = { worktree: "icon.worktree", branch: "icon.branch", dirty: "mention.diff" } as const;

/**
 * A count with its icon, `3 <tree>`, or in words, `3 worktrees`, when the glyph set has no icon for it. An ASCII
 * stand-in such as `[wt]` counts as no icon, because words read better than it.
 */
export function iconCount(glyphs: Glyphs, n: number, key: string, words: string): string {
	const icon = glyphs(key);
	return icon && /[^\x20-\x7e]/.test(icon) ? `${count(n)} ${icon}` : words;
}

export const padCells = (text: string, width: number, measure: Measure = codePoints): string =>
	text + " ".repeat(Math.max(0, width - measure(text)));

/** `glyph ` in `style`, or nothing when the preset has no glyph for `key`. */
export function mark(glyphs: Glyphs, key: string, style: string): Span[] {
	const glyph = glyphs(key);
	return glyph ? [{ t: glyph, s: style }, { t: " " }] : [];
}

/** Glyph key and style of each tone, as omp-software-factory draws them. */
export const TONE_MARK: Readonly<Record<string, readonly [key: string, style: string]>> = {
	success: ["status.success", "success"],
	info: ["status.info", "accent"],
	warning: ["status.warning", "warning"],
	error: ["status.error", "error"],
	running: ["status.running", "warning"],
	pending: ["status.pending", "muted"],
	disabled: ["status.disabled", "dim"],
};

export function toneMark(glyphs: Glyphs, tone: string): Span[] {
	const [key, style] = TONE_MARK[tone] ?? TONE_MARK.info!;
	return mark(glyphs, key, style);
}

/** First line of a message, trimmed. */
export const firstLine = (text: string): string => text.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";

// ---------------------------------------------------------------------------
// One worktree
// ---------------------------------------------------------------------------

export function isDirty(entry: WtListEntry): boolean {
	if (entry.kind !== "worktree" || !entry.working_tree) return false;
	const tree = entry.working_tree;
	return tree.staged || tree.modified || tree.untracked || tree.renamed || tree.deleted;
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

/** Ahead/behind the default branch (`↑2 ↓1`) as spans; none when in sync. */
export function syncSpans(entry: WtListEntry): Span[] {
	const out: Span[] = [];
	if (entry.main && entry.main.ahead > 0) out.push({ t: `↑${entry.main.ahead}`, s: "success" });
	if (entry.main && entry.main.behind > 0)
		out.push({ t: `${out.length ? " " : ""}↓${entry.main.behind}`, s: "warning" });
	return out;
}

/** Unpushed (`⇡n`) and unpulled (`⇣n`) commits against the upstream; none when in sync or without one. */
export function upstreamSpans(entry: WtListEntry): Span[] {
	const out: Span[] = [];
	if (entry.remote && entry.remote.ahead > 0) out.push({ t: `⇡${entry.remote.ahead}`, s: "accent" });
	if (entry.remote && entry.remote.behind > 0)
		out.push({ t: `${out.length ? " " : ""}⇣${entry.remote.behind}`, s: "warning" });
	return out;
}

/** Uncommitted line counts (`+12 -3`); none when the tree has no diff. */
export function diffSpans(entry: WtListEntry): Span[] {
	if (entry.kind !== "worktree" || !entry.working_tree) return [];
	const { added, deleted } = entry.working_tree.diff;
	const out: Span[] = [];
	if (added > 0) out.push({ t: `+${added}`, s: "success" });
	if (deleted > 0) out.push({ t: `${out.length ? " " : ""}-${deleted}`, s: "error" });
	return out;
}

const textOf = (spans: readonly Span[]): string => spans.map(span => span.t).join("");

/** The marker of a row: the current worktree filled, the others hollow, a branch without a worktree dim. */
function rowMarker(entry: WtListEntry, glyphs: Glyphs): Span {
	if (entry.is_current) return { t: glyphs("status.enabled") || "*", s: "accent" };
	if (entry.kind === "worktree") return { t: glyphs("status.shadowed") || " ", s: "muted" };
	return { t: glyphs("status.disabled") || "-", s: "dim" };
}

export interface WorktreeRowOptions {
	glyphs?: Glyphs;
	measure?: Measure;
	/** Clock for the commit-age column, in milliseconds (default `Date.now()`). */
	now?: number;
	/** End each row with the worktree's path instead of its last commit. */
	showPath?: boolean;
}

/**
 * One aligned row per entry: marker, branch, worktrunk's status symbols, ahead/behind the default branch, the
 * upstream, uncommitted lines, the commit's age, then the last commit (or the path). Columns nobody fills are left out.
 */
export function worktreeRows(entries: readonly WtListEntry[], options: WorktreeRowOptions = {}): Row[] {
	const glyphs = options.glyphs ?? noGlyphs;
	const measure = options.measure ?? codePoints;
	const now = options.now ?? Date.now();
	const cells = entries.map(entry => ({
		entry,
		marker: rowMarker(entry, glyphs),
		sync: syncSpans(entry),
		upstream: upstreamSpans(entry),
		diff: diffSpans(entry),
		age: formatAge(entry.commit.timestamp, now),
	}));
	const widest = (pick: (c: (typeof cells)[number]) => string) => Math.max(0, ...cells.map(c => measure(pick(c))));
	const markerWidth = widest(c => c.marker.t);
	const branchWidth = widest(c => branchLabel(c.entry));
	const symbolsWidth = widest(c => c.entry.symbols);
	const syncWidth = widest(c => textOf(c.sync));
	const upstreamWidth = widest(c => textOf(c.upstream));
	const diffWidth = widest(c => textOf(c.diff));
	const ageWidth = widest(c => c.age);
	const pad = (spans: Span[], width: number): Span[] => [...spans, { t: " ".repeat(width - measure(textOf(spans))) }];

	return cells.map(({ entry, marker, sync, upstream, diff, age }) => {
		const branchStyle = entry.is_current ? "accent strong" : entry.kind === "worktree" ? "text" : "muted";
		const row: Span[] = [
			{ t: padCells(marker.t, markerWidth, measure), ...(marker.s ? { s: marker.s } : {}) },
			{ t: " " },
			{ t: padCells(branchLabel(entry), branchWidth, measure), s: branchStyle },
		];
		if (symbolsWidth > 0)
			row.push(
				{ t: "  " },
				{ t: padCells(entry.symbols, symbolsWidth, measure), s: isDirty(entry) ? "warning" : "muted" },
			);
		if (syncWidth > 0) row.push({ t: "  " }, ...pad(sync, syncWidth));
		if (upstreamWidth > 0) row.push({ t: "  " }, ...pad(upstream, upstreamWidth));
		if (diffWidth > 0) row.push({ t: "  " }, ...pad(diff, diffWidth));
		if (ageWidth > 0) row.push({ t: "  " }, { t: padCells(age, ageWidth, measure), s: "dim" });
		row.push({ t: "  " });
		if (entry.kind === "branch") row.push({ t: "no worktree", s: "dim" });
		else if (options.showPath) row.push({ t: entry.path, s: "dim" });
		else row.push({ t: entry.commit.short_sha, s: "muted" }, { t: ` ${firstLine(entry.commit.message)}`, s: "dim" });
		return trimRow(row);
	});
}

/** A row without trailing blank spans, so no row ends in padding. */
function trimRow(row: Span[]): Row {
	const out = [...row];
	while (out.length > 0 && out[out.length - 1]!.t.trim() === "") out.pop();
	return out;
}

/** The facts of a set of worktrees: how many, how many have uncommitted changes, which one this session is in. */
export function tally(entries: readonly WtListEntry[]) {
	const worktrees = entries.filter(e => e.kind === "worktree");
	return {
		worktrees: worktrees.length,
		branches: entries.length - worktrees.length,
		dirty: worktrees.filter(isDirty).length,
		current: entries.find(e => e.is_current),
	};
}

/**
 * The counts after a title, each with its icon: `3 <worktree> · 1 <branch> · 1 <diff>` for worktrees, branches
 * without a worktree (only when there are any) and dirty worktrees. Without icons: `3 worktrees · 1 branch · 1 dirty`.
 */
export function tallyParts(entries: readonly WtListEntry[], glyphs: Glyphs): Span[] {
	const t = tally(entries);
	const out: Span[] = [
		{ t: iconCount(glyphs, t.worktrees, COUNT_ICONS.worktree, plural(t.worktrees, "worktree")), s: "dim" },
	];
	if (t.branches > 0) {
		const words = plural(t.branches, "branch", "branches");
		out.push({ t: iconCount(glyphs, t.branches, COUNT_ICONS.branch, words), s: "dim" });
	}
	if (t.dirty > 0)
		out.push({ t: iconCount(glyphs, t.dirty, COUNT_ICONS.dirty, `${count(t.dirty)} dirty`), s: "warning" });
	return out;
}

/** `tallyParts`, each after a separator, to follow a title. */
function tallySpans(entries: readonly WtListEntry[], glyphs: Glyphs): Span[] {
	const dot = sep(glyphs);
	return tallyParts(entries, glyphs).map(part => ({ ...part, t: `${dot}${part.t}` }));
}

// ---------------------------------------------------------------------------
// Status line
// ---------------------------------------------------------------------------

/** The current worktree's state in words for the status line: `clean`, or `dirty +12 -3`. */
function treeWords(entry: WtListEntry): string {
	if (!isDirty(entry)) return "clean";
	const diff = textOf(diffSpans(entry));
	return diff ? `dirty ${diff}` : "dirty";
}

/**
 * One line for omp's status row, which strips styling, so the meaning rides on words and glyphs:
 * `✓ worktrunk: main · clean · 3 worktrees`, `⚠ worktrunk: feat-x · dirty +12 -3 · ↑2 ⇡1 · 3 worktrees`, or
 * `✗ worktrunk: <the error>`. The `minimal` detail level shows only this.
 */
export function statusText(state: WorktreeState, glyphs: Glyphs = noGlyphs): string {
	const dot = sep(glyphs);
	const lead = (tone: string) => {
		const glyph = glyphs((TONE_MARK[tone] ?? TONE_MARK.info!)[0]);
		return glyph ? `${glyph} ` : "";
	};
	if (state.kind === "error") return `${lead("error")}worktrunk: ${firstLine(state.message)}`;
	const t = tally(state.entries);
	if (!t.current) return `${lead("disabled")}worktrunk: not in a worktree${dot}${plural(t.worktrees, "worktree")}`;
	const parts = [`worktrunk: ${branchLabel(t.current)}`, treeWords(t.current)];
	const moves = [textOf(syncSpans(t.current)), textOf(upstreamSpans(t.current))].filter(Boolean).join(" ");
	if (moves) parts.push(moves);
	parts.push(plural(t.worktrees, "worktree"));
	return `${lead(isDirty(t.current) ? "warning" : "success")}${parts.join(dot)}`;
}

// ---------------------------------------------------------------------------
// The box under the prompt
// ---------------------------------------------------------------------------

export interface WidgetContent {
	header: Row;
	rows: Row[];
	/** The box's border tone when `wt list` failed. */
	tone?: "error";
}

/** Most worktree rows the `full` box shows; the rest is one `… N more` row. */
export const MAX_WIDGET_ROWS = 8;

/**
 * omp's rounded box: `wt · <current branch> · 3 <worktree> · 1 <diff>` in the top edge, then a row for every
 * worktree (`full`, the current one first) or for the current one alone (`compact`). A failed `wt list` gives one
 * error row and an error border.
 */
export function widgetContent(
	state: WorktreeState,
	detail: Exclude<WidgetLevel, "minimal">,
	options: Omit<WorktreeRowOptions, "showPath"> = {},
): WidgetContent {
	const glyphs = options.glyphs ?? noGlyphs;
	const dot = sep(glyphs);
	if (state.kind === "error") {
		return {
			header: [
				{ t: TITLE, s: "accent strong" },
				{ t: `${dot}list failed`, s: "error" },
			],
			rows: [[...toneMark(glyphs, "error"), { t: firstLine(state.message), s: "muted" }]],
			tone: "error",
		};
	}
	const { entries } = state;
	const current = entries.find(e => e.is_current);
	const header: Span[] = [
		{ t: TITLE, s: "accent strong" },
		...(current ? [{ t: `${dot}${branchLabel(current)}`, s: "text" }] : []),
		...tallySpans(entries, glyphs),
	];
	if (entries.length === 0) return { header, rows: [[{ t: "no worktrees", s: "muted" }]] };
	const ordered = detail === "compact" ? (current ? [current] : []) : [...entries].sort(currentFirst);
	if (ordered.length === 0)
		return { header, rows: [[...toneMark(glyphs, "disabled"), { t: "not in a worktree", s: "muted" }]] };
	const shown = ordered.slice(0, MAX_WIDGET_ROWS);
	const rows = worktreeRows(shown, options);
	const hidden = ordered.length - shown.length;
	if (hidden > 0) {
		const ellipsis = glyphs("ellipsis") || "…";
		rows.push([
			{ t: `${ellipsis} ${plural(hidden, "more worktree")}`, s: "dim" },
			{ t: `${dot}/wt-manage lists them all`, s: "dim" },
		]);
	}
	return { header, rows };
}

/** The current worktree first, the rest in `wt list`'s order. */
const currentFirst = (a: WtListEntry, b: WtListEntry): number => Number(b.is_current) - Number(a.is_current);

/** The box as plain lines, for UIs without the TUI's boxes (RPC). */
export function widgetLines(
	state: WorktreeState,
	detail: Exclude<WidgetLevel, "minimal">,
	options: Omit<WorktreeRowOptions, "showPath"> = {},
): string[] {
	const content = widgetContent(state, detail, options);
	return [textOf(content.header), ...content.rows.map(row => `  ${textOf(row)}`)];
}

// ---------------------------------------------------------------------------
// Fact rows (the status card and the panel's overview)
// ---------------------------------------------------------------------------

export const LABEL_WIDTH = 9;

/** A fact row: the label in a muted column, then the value. */
export function factRow(label: string, value: Span[], measure: Measure = codePoints): Row {
	return [{ t: padCells(label, LABEL_WIDTH, measure), s: "muted" }, { t: " " }, ...value];
}

/** The worktree's state as a value: `clean`, or `dirty +12 -3` with worktrunk's symbols. */
export function treeValue(entry: WtListEntry, glyphs: Glyphs): Span[] {
	if (!isDirty(entry)) return [...toneMark(glyphs, "success"), { t: "clean", s: "text" }];
	const diff = diffSpans(entry);
	return [
		...toneMark(glyphs, "warning"),
		{ t: "uncommitted changes", s: "warning" },
		...(diff.length ? [{ t: "  " }, ...diff] : []),
		...(entry.symbols ? [{ t: `  ${entry.symbols}`, s: "muted" }] : []),
	];
}

/** Ahead/behind the default branch as a value: `↑2 ↓1`, or `in sync`. */
export function syncValue(entry: WtListEntry, defaultBranch: string | undefined): Span[] {
	if (entry.is_main) return [{ t: "this is the default branch", s: "muted" }];
	const spans = syncSpans(entry);
	const branch = defaultBranch ?? "the default branch";
	return spans.length
		? [...spans, { t: `  vs ${branch}`, s: "dim" }]
		: [
				{ t: "in sync with ", s: "muted" },
				{ t: branch, s: "dim" },
			];
}

/** The upstream as a value: `origin/feat-x ⇡1`, `in sync`, or that there is none. */
export function upstreamValue(entry: WtListEntry): Span[] {
	if (!entry.remote?.branch) return [{ t: "none", s: "muted" }];
	const spans = upstreamSpans(entry);
	const name = { t: `${entry.remote.name ? `${entry.remote.name}/` : ""}${entry.remote.branch}`, s: "text" };
	return spans.length ? [name, { t: " " }, ...spans] : [name, { t: "  in sync", s: "muted" }];
}

/** The last commit as a value: short sha, subject, age. */
export function commitValue(entry: WtListEntry, glyphs: Glyphs, now = Date.now()): Span[] {
	const age = formatAge(entry.commit.timestamp, now);
	return [
		{ t: entry.commit.short_sha, s: "muted" },
		{ t: ` ${firstLine(entry.commit.message)}`, s: "text" },
		...(age ? [{ t: `${sep(glyphs)}${age}`, s: "dim" }] : []),
	];
}

/** The facts about the current worktree, one row each; nothing when the session is outside every worktree. */
export function currentRows(
	entries: readonly WtListEntry[],
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
	now = Date.now(),
): Row[] {
	const current = entries.find(e => e.is_current);
	if (!current)
		return [factRow("worktree", [...toneMark(glyphs, "disabled"), { t: "not in a worktree", s: "muted" }], measure)];
	const defaultBranch = entries.find(e => e.is_main)?.branch;
	const rows: Row[] = [
		factRow("branch", [{ t: branchLabel(current), s: "accent strong" }], measure),
		factRow("state", treeValue(current, glyphs), measure),
		factRow("main", syncValue(current, defaultBranch), measure),
		factRow("upstream", upstreamValue(current), measure),
		factRow("commit", commitValue(current, glyphs, now), measure),
	];
	if (current.kind === "worktree") rows.push(factRow("path", [{ t: current.path, s: "muted" }], measure));
	return rows;
}

// ---------------------------------------------------------------------------
// Transcript cards
// ---------------------------------------------------------------------------

/**
 * What a posted `/wt-manage` report carries in `details`. The worktrees are kept as `wt list` gave them (with the time
 * of the report, for the age column), so a resumed session draws the card as it was.
 */
export type ReportDetails =
	| { kind: "list"; entries: WtListEntry[]; at: number }
	| { kind: "status"; entries: WtListEntry[]; at: number }
	| { kind: "diff"; result: WtDiffResult }
	| { kind: "prune"; result: WtPruneResult }
	| { kind: "hooks"; hooks: WtHookInfo[] };

/** A card: `wt · <head>` in the top edge, rows inside, the border in its tone. */
export interface Card {
	head: Row;
	rows: PanelLine[];
	tone?: "warning" | "error";
}

/** Most diff rows a card shows; the rest is one `… N more lines` row. */
export const MAX_CARD_DIFF_ROWS = 40;

const rowLine = (row: Row): PanelLine => ({ row });

/** Plain text rows of CLI output: ANSI stripped, tabs expanded, trailing blank lines dropped. */
function textRows(text: string): string[] {
	const rows = stripAnsi(text)
		.replaceAll("\t", "   ")
		.split(/\r?\n/)
		.map(row => row.trimEnd());
	while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
	return rows;
}

/** One diff row in color: the stat histogram, or the patch's added, removed and hunk lines. */
export function diffRow(row: string, stat: boolean): Row {
	if (stat) {
		const match = /^(.*\|\s*\d+\s)(\+*)(-*)$/.exec(row);
		if (!match) return [{ t: row, s: "muted" }];
		return [
			{ t: match[1] ?? "", s: "text" },
			{ t: match[2] ?? "", s: "success" },
			{ t: match[3] ?? "", s: "error" },
		];
	}
	if (row.startsWith("+++") || row.startsWith("---")) return [{ t: row, s: "muted" }];
	if (row.startsWith("+")) return [{ t: row, s: "success" }];
	if (row.startsWith("-")) return [{ t: row, s: "error" }];
	if (row.startsWith("@@")) return [{ t: row, s: "accent" }];
	if (row.startsWith("diff ") || row.startsWith("index ")) return [{ t: row, s: "muted" }];
	return [{ t: row || " ", s: "text" }];
}

/** The card for a posted report; undefined for details this version cannot read (omp then shows the plain text). */
export function reportCard(
	details: unknown,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): Card | undefined {
	if (!isRecord(details) || typeof details.kind !== "string") return undefined;
	const dot = sep(glyphs);
	const ellipsis = glyphs("ellipsis") || "…";
	switch (details.kind) {
		case "list": {
			if (!Array.isArray(details.entries)) return undefined;
			const entries = details.entries as WtListEntry[];
			const at = typeof details.at === "number" ? details.at : Date.now();
			const rows = worktreeRows(entries, { glyphs, measure, now: at, showPath: true }).map(rowLine);
			return {
				head: [{ t: "list", s: "text" }, ...tallySpans(entries, glyphs)],
				rows: rows.length ? rows : [rowLine([{ t: "no worktrees", s: "muted" }])],
			};
		}
		case "status": {
			if (!Array.isArray(details.entries)) return undefined;
			const entries = details.entries as WtListEntry[];
			const at = typeof details.at === "number" ? details.at : Date.now();
			const current = entries.find(e => e.is_current);
			return {
				head: [
					{ t: "status", s: "text" },
					...(current ? [{ t: `${dot}${branchLabel(current)}`, s: "dim" }] : []),
					...(current && isDirty(current) ? [{ t: `${dot}dirty`, s: "warning" }] : []),
				],
				rows: currentRows(entries, glyphs, measure, at).map(rowLine),
			};
		}
		case "diff": {
			if (!isRecord(details.result)) return undefined;
			const result = details.result as unknown as WtDiffResult;
			const branch = result.branch === "@" ? "this worktree" : result.branch;
			const rows = textRows(result.text);
			const shown = rows.slice(0, MAX_CARD_DIFF_ROWS).map(row => rowLine(diffRow(row, result.stat)));
			if (rows.length > MAX_CARD_DIFF_ROWS)
				shown.push(
					rowLine([{ t: `${ellipsis} ${plural(rows.length - MAX_CARD_DIFF_ROWS, "more line")}`, s: "dim" }]),
				);
			if (rows.length === 0) shown.push(rowLine([...toneMark(glyphs, "success"), { t: "no changes", s: "muted" }]));
			return {
				head: [
					{ t: "diff", s: "text" },
					{ t: `${dot}${branch} → ${result.target ?? "default branch"}`, s: "dim" },
					{ t: `${dot}${result.stat ? "stat" : "patch"}`, s: "dim" },
					...(result.truncated ? [{ t: `${dot}truncated`, s: "warning" }] : []),
				],
				rows: shown,
			};
		}
		case "prune": {
			if (!isRecord(details.result) || !Array.isArray(details.result.entries)) return undefined;
			const result = details.result as unknown as WtPruneResult;
			const { entries } = result;
			const includesCurrent = entries.some(e => e.kind === "current");
			const head: Span[] = [
				{ t: "prune", s: "text" },
				{
					t: `${dot}${entries.length === 0 ? "nothing to prune" : result.applied ? `pruned ${plural(entries.length, "worktree")}` : `${plural(entries.length, "worktree")} would go`}`,
					s: "dim",
				},
				...(!result.applied && entries.length > 0 ? [{ t: `${dot}dry run`, s: "dim" }] : []),
			];
			const width = Math.max(0, ...entries.map(e => measure(branchLabel(e))));
			const rows = entries.map(entry =>
				rowLine(
					trimRow([
						...toneMark(glyphs, result.applied ? "success" : "pending"),
						{ t: padCells(branchLabel(entry), width, measure), s: result.applied ? "muted" : "text" },
						{ t: "  " },
						{ t: entry.path ?? "branch only", s: "dim" },
						...(entry.kind === "current" ? [{ t: "  (this session)", s: "warning" }] : []),
					]),
				),
			);
			if (entries.length === 0)
				rows.push(rowLine([...toneMark(glyphs, "success"), { t: "every worktree is still in use", s: "muted" }]));
			else if (!result.applied)
				rows.push(
					{ row: [{ t: " " }] },
					{
						row: [
							{
								t: includesCurrent
									? "Move this session to another worktree first, then run /wt-manage prune --apply."
									: "Run /wt-manage prune --apply to remove them.",
								s: includesCurrent ? "warning" : "muted",
							},
						],
						fit: "wrap",
					},
				);
			return { head, rows, ...(includesCurrent && !result.applied ? { tone: "warning" as const } : {}) };
		}
		case "hooks": {
			if (!Array.isArray(details.hooks)) return undefined;
			const hooks = details.hooks as WtHookInfo[];
			const pending = hooks.filter(h => h.requiresApproval).length;
			const hookWidth = Math.max(0, ...hooks.map(h => measure(h.hook)));
			const sourceWidth = Math.max(0, ...hooks.map(h => measure(h.source)));
			const rows = hooks.map(h =>
				rowLine(
					trimRow([
						...toneMark(glyphs, h.requiresApproval ? "warning" : "success"),
						{ t: padCells(h.hook, hookWidth, measure), s: "text" },
						{ t: "  " },
						{ t: padCells(h.source, sourceWidth, measure), s: "muted" },
						{ t: "  " },
						{ t: h.name ?? "", s: "dim" },
						...(h.requiresApproval ? [{ t: "  needs approval", s: "warning" }] : []),
					]),
				),
			);
			if (hooks.length === 0) rows.push(rowLine([{ t: "no hooks configured", s: "muted" }]));
			if (pending > 0)
				rows.push(
					{ row: [{ t: " " }] },
					{
						row: [
							{ t: "Run ", s: "muted" },
							{ t: "/wt-manage approve", s: "accent" },
							{ t: " (or ", s: "muted" },
							{ t: "git-wt config approvals add", s: "accent" },
							{ t: ") to read and approve them.", s: "muted" },
						],
						fit: "wrap",
					},
				);
			return {
				head: [
					{ t: "hooks", s: "text" },
					{ t: `${dot}${plural(hooks.length, "hook")}`, s: "dim" },
					...(pending > 0
						? [{ t: `${dot}${count(pending)} need${pending === 1 ? "s" : ""} approval`, s: "warning" }]
						: []),
				],
				rows,
				...(pending > 0 ? { tone: "warning" as const } : {}),
			};
		}
		default:
			return undefined;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
