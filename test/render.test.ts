import { describe, expect, test } from "bun:test";
import type { Theme } from "@oh-my-pi/pi-coding-agent";
import { getThemeByName } from "@oh-my-pi/pi-coding-agent/ui/theme/service";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import {
	MAX_ERROR_LINES,
	renderMinimalLine,
	renderWidgetLines,
	renderWorktreeLines,
	renderWorktrunkResult,
	type WorktrunkToolDetails,
} from "../src/render";
import { approvalRequiredError } from "../src/wt/runner";
import type { WtBranchEntry, WtWorktreeEntry } from "../src/wt/types";

const current: WtWorktreeEntry = {
	kind: "worktree",
	branch: "master",
	path: "C:/repo",
	commit: { sha: "1318ea5", short_sha: "1318ea5", message: "Render UI", timestamp: 0 },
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
	is_current: true,
	is_previous: false,
	symbols: "^",
};

const other: WtWorktreeEntry = {
	...current,
	branch: "feat",
	path: "C:/repo.feat",
	main_state: "ahead",
	main: { ahead: 2, behind: 0 },
	is_main: false,
	is_current: false,
	symbols: "↑",
};

const branchOnly: WtBranchEntry = {
	kind: "branch",
	branch: "lonely",
	commit: { sha: "38e2703", short_sha: "38e2703", message: "a", timestamp: 0 },
	main_state: "empty",
	main: { ahead: 0, behind: 0 },
	is_main: false,
	is_current: false,
	is_previous: false,
	symbols: "_/",
};

describe("renderWorktreeLines onlyCurrent", () => {
	test("full detail renders one row per entry", () => {
		const lines = renderWorktreeLines([current, other, branchOnly], 80);
		expect(lines).toHaveLength(4); // header + 3 rows
	});

	test("onlyCurrent renders the header plus just the current entry's row", () => {
		const lines = renderWorktreeLines([current, other, branchOnly], 80, undefined, { onlyCurrent: true });
		expect(lines).toHaveLength(2); // header + 1 row
		expect(lines[1]).toContain("master");
		expect(lines[1]).not.toContain("feat");
	});

	test("onlyCurrent still summarizes the full list in the header", () => {
		const lines = renderWorktreeLines([current, other, branchOnly], 80, undefined, { onlyCurrent: true });
		expect(lines[0]).toContain("2 worktrees");
		expect(lines[0]).toContain("1 branch");
	});
});

describe("renderMinimalLine", () => {
	test("shows the current entry's branch and symbols", () => {
		expect(renderMinimalLine([current, other])).toEqual(["worktrunk master ^"]);
	});

	test("reports no worktree info when nothing is current", () => {
		expect(renderMinimalLine([branchOnly])).toEqual(["worktrunk: no worktree info"]);
	});

	test("includes ahead/behind when present", () => {
		expect(renderMinimalLine([{ ...other, is_current: true }])).toEqual(["worktrunk feat ↑ ↑2"]);
	});
});

describe("renderWorktreeLines with a prunable worktree", () => {
	// Captured from `git-wt list --format=json` when a worktree's directory was deleted:
	// kind is "worktree" but there is no `working_tree` key.
	const prunable = {
		kind: "worktree",
		branch: "gone",
		path: "C:/repo-gone",
		commit: { sha: "1318ea5", short_sha: "1318ea5", message: "", timestamp: 0 },
		main_state: "unknown",
		worktree: { state: "prunable", reason: "gitdir file points to non-existent location", detached: false },
		is_main: false,
		is_current: false,
		is_previous: false,
		symbols: "⊟",
	} as unknown as WtWorktreeEntry;

	test("renders a row instead of throwing, and does not count it as dirty", () => {
		const lines = renderWorktreeLines([current, prunable], 80);
		expect(lines).toHaveLength(3); // header + 2 rows
		expect(lines[0]).not.toContain("dirty");
		expect(lines[2]).toContain("gone");
	});
});

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}[[0-9;]*m`, "g");
const plain = (line: string) => line.replace(ANSI, "");
const darkTheme = await getThemeByName("dark");
if (!darkTheme) throw new Error("omp's dark theme is not available");
const theme: Theme = darkTheme;

/** `target` with one property replaced; methods stay bound to the original (themes use private fields). */
function withOverride<T extends object>(target: T, key: string, value: unknown): T {
	return new Proxy(target, {
		get(obj, prop) {
			if (prop === key) return value;
			const v = Reflect.get(obj, prop, obj);
			return typeof v === "function" ? v.bind(obj) : v;
		},
	});
}

describe("renderWorktreeLines with a real theme", () => {
	test("branch names start at the same visible column on every row", () => {
		const lines = renderWorktreeLines([current, other, branchOnly], 120, theme);
		const rows = lines.slice(1).map(plain);
		const columns = [current, other, branchOnly].map((entry, i) => {
			const row = rows[i] as string;
			return visibleWidth(row.slice(0, row.indexOf(entry.branch)));
		});
		expect(new Set(columns).size).toBe(1);
	});

	test("markers of different widths are padded so the branch column still lines up", () => {
		// Same theme, but the worktree marker is an emoji-width glyph (as some symbol presets have).
		const wideSymbols = withOverride(theme.symbols, "symbol", (key: string) =>
			key === "status.shadowed" ? "⏳" : theme.symbols.symbol(key),
		);
		const wide = withOverride(theme, "symbols", wideSymbols);
		const rows = renderWorktreeLines([current, other, branchOnly], 120, wide).slice(1).map(plain);
		expect(rows[1]).toContain("⏳");
		const columns = [current, other, branchOnly].map((entry, i) => {
			const row = rows[i] as string;
			return visibleWidth(row.slice(0, row.indexOf(entry.branch)));
		});
		expect(new Set(columns).size).toBe(1);
	});

	test("non-current worktrees use the hollow status.shadowed glyph, not the pending hourglass", () => {
		const row = plain(renderWorktreeLines([current, other], 120, theme)[2] as string);
		expect(row).toContain(theme.symbols.symbol("status.shadowed"));
		expect(row).not.toContain(theme.symbols.symbol("status.pending"));
	});

	test("no line exceeds a narrow width", () => {
		for (const line of renderWorktreeLines([current, other, branchOnly], 40, theme)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(40);
		}
	});
});

describe("renderWorktreeLines for notifications", () => {
	test("headerRule: false drops the rule fill and trailing padding", () => {
		const lines = renderWorktreeLines([current, other], 200, undefined, { showPath: true, headerRule: false });
		expect(lines[0]).toBe(" worktrunk 2 worktrees");
		expect(lines[1]).toContain("C:/repo");
		expect(lines[2]).toContain("C:/repo.feat");
		for (const line of lines) expect(line).toBe(line.trimEnd());
	});

	test("the default header still fills the width with a rule", () => {
		const [header] = renderWorktreeLines([current], 40);
		expect(visibleWidth(header as string)).toBe(40);
		expect(header).toContain("---");
	});
});

describe("renderWidgetLines", () => {
	const entries = [current, other, branchOnly];

	test("minimal is the one-line status", () => {
		expect(renderWidgetLines(entries, "minimal", 80)).toEqual(renderMinimalLine(entries));
	});

	test("compact is the header plus the current row", () => {
		expect(renderWidgetLines(entries, "compact", 80)).toEqual(
			renderWorktreeLines(entries, 80, undefined, { onlyCurrent: true }),
		);
	});

	test("full is the header plus every row", () => {
		expect(renderWidgetLines(entries, "full", 80)).toEqual(renderWorktreeLines(entries, 80));
	});

	test("padTop prepends one blank line", () => {
		const lines = renderWidgetLines(entries, "full", 80, undefined, true);
		expect(lines[0]).toBe("");
		expect(lines.slice(1)).toEqual(renderWorktreeLines(entries, 80));
	});

	test("minimal is truncated to the width", () => {
		const [line] = renderWidgetLines(entries, "minimal", 10, theme);
		expect(visibleWidth(line as string)).toBeLessThanOrEqual(10);
	});
});

function resultText(details: WorktrunkToolDetails, width: number): string[] {
	return renderWorktrunkResult(details, theme).render(width).map(plain);
}

describe("renderWorktrunkResult switch", () => {
	test("created names the base and points at /move", () => {
		const lines = resultText(
			{
				action: "switch",
				result: {
					action: "created",
					branch: "feat",
					path: "C:/repo.feat",
					created_branch: true,
					base_branch: "main",
				},
			},
			100,
		);
		expect(lines[0]).toContain("Created worktree feat from main");
		expect(lines.join("\n")).toContain("/move C:/repo.feat");
	});

	test("existing says Switched to and points at /move", () => {
		const lines = resultText({ action: "switch", result: { action: "existing", branch: "feat", path: "C:/r" } }, 100);
		expect(lines[0]).toContain("Switched to feat");
		expect(lines.join("\n")).toContain("/move C:/r");
	});

	test("already_at says Already at and does not suggest /move", () => {
		const lines = resultText(
			{ action: "switch", result: { action: "already_at", branch: "feat", path: "C:/r" } },
			100,
		);
		expect(lines[0]).toContain("Already at feat");
		expect(lines.join("\n")).not.toContain("/move");
	});
});

describe("renderWorktrunkResult error", () => {
	const approval = approvalRequiredError(
		["merge", "main"],
		"C:/Users/someone/projects/some-repo",
		"▲ some-repo needs approval to execute 1 command:\n○ pre-merge:\nCannot prompt for approval in non-interactive environment",
		"",
		1,
	);
	if (!approval) throw new Error("expected an approval_required error");
	const message = approval.message;

	test("the approval message wraps within the width and keeps the instruction", () => {
		const lines = resultText({ action: "error", error: message }, 60);
		expect(lines.length).toBeGreaterThan(2);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(60);
		const text = lines.map(line => line.trim()).join(" ");
		expect(text).toContain("git-wt config approvals add");
		expect(text).toContain("never bypass approval");
		expect(text).toEndWith("work around it.");
	});

	test("continuation lines are indented under the first line's text", () => {
		const lines = resultText({ action: "error", error: message }, 60);
		const first = lines[0] as string;
		const textStart = first.indexOf("wt merge");
		for (const line of lines.slice(1)) {
			expect(line.slice(0, textStart).trim()).toBe("");
			expect(line[textStart]).not.toBe(" ");
		}
	});

	test("a huge message is capped with an ellipsis", () => {
		const lines = resultText({ action: "error", error: Array(200).fill("word").join(" ") }, 40);
		expect(lines).toHaveLength(MAX_ERROR_LINES);
		expect((lines.at(-1) as string).endsWith("…")).toBe(true);
	});

	test("a token longer than the width is hard-broken", () => {
		const lines = resultText({ action: "error", error: "x".repeat(100) }, 30);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(30);
		expect(
			lines
				.map(l => l.trim())
				.join("")
				.replace(/[^x]/g, ""),
		).toHaveLength(100);
	});
});
