/** The pure content of the status line, the box and the report cards (src/ui.ts), without a terminal. */
import { describe, expect, test } from "bun:test";
import {
	formatAge,
	MAX_CARD_DIFF_ROWS,
	MAX_WIDGET_ROWS,
	type Row,
	reportCard,
	statusText,
	widgetContent,
	widgetLines,
	worktreeRows,
} from "../src/ui";
import type { WtBranchEntry, WtWorktreeEntry } from "../src/wt/types";

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const ago = (seconds: number) => Math.floor(NOW / 1000) - seconds;

/** Glyphs like omp's unicode preset, so the tests see where the glyphs go. */
const GLYPHS: Record<string, string> = {
	"sep.dot": " · ",
	"status.success": "✓",
	"status.warning": "▲",
	"status.error": "✗",
	"status.pending": "◌",
	"status.enabled": "●",
	"status.shadowed": "○",
	"status.disabled": "◦",
	"nav.cursor": "❯",
	"icon.worktree": "🌳",
	"icon.branch": "⑂",
	"mention.diff": "±",
	ellipsis: "…",
};
const glyphs = (key: string) => GLYPHS[key] ?? "";

const text = (row: Row) => row.map(span => span.t).join("");

const clean = {
	staged: false,
	modified: false,
	untracked: false,
	renamed: false,
	deleted: false,
	diff: { added: 0, deleted: 0 },
};

function worktree(branch: string, extra: Partial<WtWorktreeEntry> = {}): WtWorktreeEntry {
	return {
		kind: "worktree",
		branch,
		path: `/repo/${branch}`,
		commit: { sha: "abc1234", short_sha: "abc1234", message: `Work on ${branch}\n\nbody`, timestamp: ago(3600) },
		working_tree: clean,
		main_state: "ahead",
		worktree: { detached: false },
		is_main: false,
		is_current: false,
		is_previous: false,
		symbols: "",
		...extra,
	};
}

const main = worktree("main", { is_main: true, main_state: "is_main", symbols: "^", path: "/repo" });
const feat = worktree("feat-x", {
	is_current: true,
	symbols: "!↑",
	main: { ahead: 2, behind: 1 },
	remote: { name: "origin", branch: "feat-x", ahead: 1, behind: 0 },
	working_tree: { ...clean, modified: true, diff: { added: 12, deleted: 3 } },
});
const fix = worktree("fix-y", { main: { ahead: 1, behind: 0 } });
const branchOnly: WtBranchEntry = {
	kind: "branch",
	branch: "spike",
	commit: { sha: "7be0c11", short_sha: "7be0c11", message: "Try", timestamp: ago(86_400 * 30) },
	main_state: "behind",
	is_main: false,
	is_current: false,
	is_previous: false,
	symbols: "↓/",
};

describe("statusText", () => {
	test("names the branch, its state, how it stands and how many worktrees there are", () => {
		expect(statusText({ kind: "entries", entries: [main, feat, fix] }, glyphs)).toBe(
			"▲ worktrunk: feat-x · dirty +12 -3 · ↑2 ↓1 ⇡1 · 3 worktrees",
		);
		expect(statusText({ kind: "entries", entries: [{ ...main, is_current: true }, fix] }, glyphs)).toBe(
			"✓ worktrunk: main · clean · 2 worktrees",
		);
	});

	test("without glyphs it is the words alone, as omp's status row shows them", () => {
		expect(statusText({ kind: "entries", entries: [{ ...main, is_current: true }] })).toBe(
			"worktrunk: main · clean · 1 worktree",
		);
	});

	test("outside every worktree, and after an error, it says so", () => {
		expect(statusText({ kind: "entries", entries: [main, fix] }, glyphs)).toBe(
			"◦ worktrunk: not in a worktree · 2 worktrees",
		);
		expect(statusText({ kind: "error", message: "wt list timed out\nmore" }, glyphs)).toBe(
			"✗ worktrunk: wt list timed out",
		);
	});
});

describe("widgetContent", () => {
	test("the top edge names the current branch, how many worktrees and how many are dirty", () => {
		const content = widgetContent({ kind: "entries", entries: [main, feat, fix] }, "full", { glyphs, now: NOW });
		expect(text(content.header)).toBe("wt · feat-x · 3 🌳 · 1 ±");
		expect(content.tone).toBeUndefined();
	});

	test("the counts fall back to words where the glyph set has no icon, or only an ASCII stand-in", () => {
		const state = { kind: "entries" as const, entries: [main, feat, fix, branchOnly] };
		const header = (g: (key: string) => string) => text(widgetContent(state, "full", { glyphs: g, now: NOW }).header);
		expect(header(glyphs)).toBe("wt · feat-x · 3 🌳 · 1 ⑂ · 1 ±");
		const ascii = (key: string) =>
			({ "sep.dot": " - ", "icon.worktree": "[wt]", "icon.branch": "@", "mention.diff": "~" })[key] ?? "";
		expect(header(ascii)).toBe("wt - feat-x - 3 worktrees - 1 branch - 1 dirty");
		expect(header(() => "")).toBe("wt · feat-x · 3 worktrees · 1 branch · 1 dirty");
	});

	test("full lists every worktree, the current one first; compact only the current one", () => {
		const state = { kind: "entries" as const, entries: [main, feat, fix] };
		const full = widgetContent(state, "full", { glyphs, now: NOW }).rows.map(text);
		expect(full.map(row => row.split(/\s+/)[1])).toEqual(["feat-x", "main", "fix-y"]);
		expect(full[0]).toStartWith("● feat-x");
		expect(full[1]).toStartWith("○ main");
		const compact = widgetContent(state, "compact", { glyphs, now: NOW }).rows.map(text);
		expect(compact).toHaveLength(1);
		expect(compact[0]).toContain("feat-x");
	});

	test("a row carries status symbols, ahead/behind, upstream, uncommitted lines, age and the commit subject", () => {
		const [row] = widgetContent({ kind: "entries", entries: [feat] }, "compact", { glyphs, now: NOW }).rows;
		expect(text(row!)).toBe("● feat-x  !↑  ↑2 ↓1  ⇡1  +12 -3  1h  abc1234 Work on feat-x");
	});

	test("columns line up across rows, and nobody's empty column takes room", () => {
		const rows = widgetContent({ kind: "entries", entries: [main, feat, fix] }, "full", {
			glyphs,
			now: NOW,
		}).rows.map(text);
		const at = (row: string, needle: string) => row.indexOf(needle);
		expect(new Set(rows.map(row => at(row, "1h"))).size).toBe(1);
		expect(new Set(rows.map(row => at(row, "abc1234"))).size).toBe(1);
		expect(widgetContent({ kind: "entries", entries: [main] }, "full", { now: NOW }).rows.map(text)).toEqual([
			"  main  ^  1h  abc1234 Work on main",
		]);
	});

	test(`more than ${MAX_WIDGET_ROWS} worktrees end in one row that counts the rest`, () => {
		const many = Array.from({ length: MAX_WIDGET_ROWS + 3 }, (_, i) => worktree(`w${i}`));
		const rows = widgetContent({ kind: "entries", entries: many }, "full", { glyphs, now: NOW }).rows.map(text);
		expect(rows).toHaveLength(MAX_WIDGET_ROWS + 1);
		expect(rows.at(-1)).toBe("… 3 more worktrees · /wt-manage lists them all");
	});

	test("an error is one row in an error box", () => {
		const content = widgetContent({ kind: "error", message: "wt: command not found\nstderr" }, "full", { glyphs });
		expect(text(content.header)).toBe("wt · list failed");
		expect(content.rows.map(text)).toEqual(["✗ wt: command not found"]);
		expect(content.tone).toBe("error");
	});

	test("outside every worktree the box says so", () => {
		const content = widgetContent({ kind: "entries", entries: [main] }, "compact", { glyphs, now: NOW });
		expect(content.rows.map(text)).toEqual(["◦ not in a worktree"]);
	});

	test("widgetLines is the box as plain lines for hosts without the TUI", () => {
		expect(widgetLines({ kind: "entries", entries: [feat] }, "compact", { now: NOW })).toEqual([
			"wt · feat-x · 1 worktree · 1 dirty",
			"  * feat-x  !↑  ↑2 ↓1  ⇡1  +12 -3  1h  abc1234 Work on feat-x",
		]);
	});
});

describe("worktreeRows", () => {
	test("a branch without a worktree says so, and showPath ends rows with the path", () => {
		const rows = worktreeRows([main, branchOnly], { glyphs, now: NOW, showPath: true }).map(text);
		expect(rows[0]).toEndWith("/repo");
		expect(rows[1]).toEndWith("no worktree");
		expect(rows[1]).toStartWith("◦ spike");
	});

	test("a detached HEAD shows (detached) where the branch goes", () => {
		const [row] = worktreeRows([{ ...feat, branch: "" }], { glyphs, now: NOW });
		expect(text(row!)).toStartWith("● (detached)");
	});
});

describe("formatAge", () => {
	test("floors to the largest unit", () => {
		expect(formatAge(ago(30), NOW)).toBe("now");
		expect(formatAge(ago(90 * 60), NOW)).toBe("1h");
		expect(formatAge(ago(8 * 86_400), NOW)).toBe("1w");
		expect(formatAge(0, NOW)).toBe("");
	});
});

describe("reportCard", () => {
	test("list: the facts in the head and a row per worktree or branch, ending in its path", () => {
		const card = reportCard({ kind: "list", entries: [main, feat, branchOnly], at: NOW }, glyphs);
		expect(text(card!.head)).toBe("list · 2 🌳 · 1 ⑂ · 1 ±");
		expect(card!.rows.map(line => text(line.row))).toHaveLength(3);
		expect(text(card!.rows[1]!.row)).toEndWith("/repo/feat-x");
	});

	test("status: the current worktree's facts", () => {
		const card = reportCard({ kind: "status", entries: [main, feat], at: NOW }, glyphs);
		expect(text(card!.head)).toBe("status · feat-x · dirty");
		const rows = card!.rows.map(line => text(line.row));
		expect(rows[0]).toBe("branch    feat-x");
		expect(rows[1]).toBe("state     ▲ uncommitted changes  +12 -3  !↑");
		expect(rows[2]).toBe("main      ↑2 ↓1  vs main");
		expect(rows[3]).toBe("upstream  origin/feat-x ⇡1");
		expect(rows[4]).toBe("commit    abc1234 Work on feat-x · 1h");
		expect(rows[5]).toBe("path      /repo/feat-x");
	});

	test("diff: colored rows, capped with a count of the rest", () => {
		const lines = Array.from({ length: MAX_CARD_DIFF_ROWS + 2 }, (_, i) => `+line ${i}`).join("\n");
		const card = reportCard(
			{ kind: "diff", result: { branch: "@", stat: false, text: lines, truncated: true } },
			glyphs,
		);
		expect(text(card!.head)).toBe("diff · this worktree → default branch · patch · truncated");
		expect(card!.rows).toHaveLength(MAX_CARD_DIFF_ROWS + 1);
		expect(card!.rows[0]!.row[0]).toEqual({ t: "+line 0", s: "success" });
		expect(text(card!.rows.at(-1)!.row)).toBe("… 2 more lines");
	});

	test("prune: a dry run that lists this session's worktree warns and says how to apply", () => {
		const card = reportCard(
			{
				kind: "prune",
				result: {
					applied: false,
					entries: [
						{ branch: "old", kind: "worktree", path: "/repo/old" },
						{ branch: "feat-x", kind: "current", path: "/repo/feat-x" },
					],
				},
			},
			glyphs,
		);
		expect(text(card!.head)).toBe("prune · 2 worktrees would go · dry run");
		expect(card!.tone).toBe("warning");
		const rows = card!.rows.map(line => text(line.row));
		expect(rows[1]).toContain("(this session)");
		expect(rows.at(-1)).toContain("/wt-manage prune --apply");
	});

	test("hooks: the ones that need approval, and the command that approves them", () => {
		const card = reportCard(
			{
				kind: "hooks",
				hooks: [
					{ source: "project", hook: "pre-start", name: "install", requiresApproval: false },
					{ source: "project", hook: "pre-merge", name: "test", requiresApproval: true },
				],
			},
			glyphs,
		);
		expect(text(card!.head)).toBe("hooks · 2 hooks · 1 needs approval");
		expect(card!.tone).toBe("warning");
		expect(text(card!.rows[1]!.row)).toBe("▲ pre-merge  project  test  needs approval");
		expect(text(card!.rows.at(-1)!.row)).toBe(
			"Run /wt-manage approve (or git-wt config approvals add) to read and approve them.",
		);
	});

	test("details this version cannot read give no card, so omp shows the text", () => {
		for (const details of [undefined, null, "x", { kind: "nope" }, { kind: "list" }, { kind: "diff", result: 1 }]) {
			expect(reportCard(details)).toBeUndefined();
		}
	});
});
