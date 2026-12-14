import { describe, expect, test } from "bun:test";
import type { Theme } from "@oh-my-pi/pi-coding-agent";
import { getThemeByName } from "@oh-my-pi/pi-coding-agent/ui/theme/service";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import {
	formatAge,
	MAX_DIFF_ROWS,
	MAX_ERROR_LINES,
	PRUNE_REFUSES_CURRENT,
	PRUNE_THIS_SESSION,
	renderDiffLines,
	renderHooksLines,
	renderMinimalLine,
	renderPruneLines,
	renderWidgetLines,
	renderWidgetState,
	renderWorktreeLines,
	renderWorktrunkCall,
	renderWorktrunkResult,
	type WorktrunkToolDetails,
} from "../src/render";
import { approvalRequiredError, stripAnsi } from "../src/wt/runner";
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

	test("the default header is omp's labelled rule: lead, label and counts, rule to the edge", () => {
		const [header] = renderWorktreeLines([current, other], 40);
		expect(header).toBe(`--- worktrunk - 2 worktrees ${"-".repeat(12)}`);
	});

	test("a header too wide for its width is cut, and still spans it", () => {
		for (const width of [0, 4, 5, 12, 20]) {
			const [header] = renderWorktreeLines([current, other, branchOnly], width);
			expect(visibleWidth(header as string)).toBe(width);
		}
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

describe("renderWidgetState", () => {
	const entries = [current, other, branchOnly];
	const timedOut = "wt list --format=json timed out after 8000ms";

	test("listed worktrees render as renderWidgetLines", () => {
		for (const detail of ["minimal", "compact", "full"] as const) {
			expect(renderWidgetState({ kind: "entries", entries }, detail, 80, theme, true)).toEqual(
				renderWidgetLines(entries, detail, 80, theme, true),
			);
		}
	});

	test("an error is one muted line with the message's first line, at every detail level", () => {
		const state = { kind: "error", message: `${timedOut}\n  more detail` } as const;
		for (const detail of ["minimal", "compact", "full"] as const) {
			expect(renderWidgetState(state, detail, 80)).toEqual([`worktrunk: ${timedOut}`]);
			expect(renderWidgetState(state, detail, 80, theme, true)).toEqual([
				"",
				theme.fg("muted", `worktrunk: ${timedOut}`),
			]);
		}
	});

	test("an error line is cut to the width", () => {
		const [line] = renderWidgetState({ kind: "error", message: "x".repeat(200) }, "full", 30, theme);
		expect(visibleWidth(line as string)).toBeLessThanOrEqual(30);
	});
});

describe("detached HEAD rows", () => {
	const detached: WtWorktreeEntry = { ...other, branch: "", is_current: true };

	test("show (detached) where the branch name goes", () => {
		const rows = renderWorktreeLines([{ ...current, is_current: false }, detached], 80).slice(1);
		expect(rows[1]).toContain("(detached)");
		expect(renderMinimalLine([detached])).toEqual(["worktrunk (detached) ↑ ↑2"]);
	});
});

function resultText(details: WorktrunkToolDetails, width: number): string[] {
	return renderWorktrunkResult(details, theme).render(width).map(plain);
}

describe("renderWorktrunkResult list results saved by earlier versions", () => {
	/** `details` as an older version stored it in the session: whatever `wt list` printed. */
	const saved = (entries: unknown) => ({ action: "list", entries }) as WorktrunkToolDetails;

	test("a schema 2 envelope (stored before the envelope was parsed) renders its rows", () => {
		const envelope = {
			schema: 2,
			items: [
				{
					branch: "main",
					head: null,
					worktree: { path: "/r", main: true, current: true, previous: false, detached: false, changes: null },
					display: { state: "is_main", symbols: "^" },
				},
			],
		};
		const [header, row] = resultText(saved(envelope), 80);
		expect(header).toContain("1 worktree");
		expect(row).toContain("main");
		expect(row).toContain("/r");
	});

	test("a row with a null branch (a detached HEAD stored as worktrunk printed it) renders as (detached)", () => {
		expect(resultText(saved([{ ...current, branch: null }]), 80)[1]).toContain("(detached)");
	});

	test("an unreadable list renders as an error", () => {
		expect(resultText(saved("garbage"), 200).join(" ")).toContain("neither a schema 1 array nor a schema 2 envelope");
	});
});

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

	test("already_at in another repo offers /move without claiming the session is there", () => {
		const lines = resultText(
			{ action: "switch", result: { action: "already_at", branch: "feat", path: "C:/other repo" }, needsMove: true },
			100,
		);
		expect(lines[0]).toContain("Found worktree feat");
		expect(lines.join("\n")).toContain("/move C:/other repo");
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

describe("formatAge", () => {
	const now = 1_800_000_000_000;
	const ago = (seconds: number) => formatAge(now / 1000 - seconds, now);

	test("boundaries", () => {
		expect(formatAge(0, now)).toBe("");
		expect(ago(0)).toBe("now");
		expect(ago(59)).toBe("now");
		expect(ago(60)).toBe("1m");
		expect(ago(3 * 3600)).toBe("3h");
		expect(ago(2 * 86400)).toBe("2d");
		expect(ago(6 * 86400 + 23 * 3600)).toBe("6d");
		expect(ago(7 * 86400)).toBe("1w");
		expect(ago(51 * 7 * 86400)).toBe("51w");
		expect(ago(364 * 86400)).toBe("1y");
		expect(ago(400 * 86400)).toBe("1y");
		expect(ago(-30)).toBe("now");
	});
});

describe("age and upstream columns", () => {
	const NOW = 1_800_000_000_000;
	const sec = NOW / 1000;
	const withAge: WtWorktreeEntry[] = [
		{ ...current, commit: { ...current.commit, timestamp: sec - 3 * 86400 } },
		{
			...other,
			commit: { ...other.commit, timestamp: sec - 300 },
			remote: { name: "origin", branch: "feat", ahead: 1, behind: 0 },
		},
		{
			...other,
			branch: "fix/list-timeout",
			path: "C:/repo.fix",
			main: { ahead: 1, behind: 4 },
			commit: { ...other.commit, timestamp: sec - 7200 },
			remote: { name: "origin", branch: "fix/list-timeout", ahead: 0, behind: 2 },
		},
	];

	test("rows show the age and the upstream state", () => {
		const rows = renderWorktreeLines(withAge, 120, undefined, { now: NOW }).slice(1);
		expect(rows[0]).toContain("3d");
		expect(rows[1]).toContain("⇡1");
		expect(rows[1]).toContain("5m");
		expect(rows[2]).toContain("⇣2");
		expect(rows[2]).toContain("2h");
	});

	test("branch, upstream and age columns line up across rows (theme)", () => {
		const rows = renderWorktreeLines(withAge, 120, theme, { now: NOW }).slice(1).map(plain);
		const col = (row: string, needle: string) => visibleWidth(row.slice(0, row.indexOf(needle)));
		expect(new Set(withAge.map((e, i) => col(rows[i] as string, e.branch))).size).toBe(1);
		expect(col(rows[1] as string, "⇡1")).toBe(col(rows[2] as string, "⇣2"));
		expect(
			new Set([col(rows[0] as string, "3d"), col(rows[1] as string, "5m"), col(rows[2] as string, "2h")]).size,
		).toBe(1);
	});

	test("no line exceeds 30, 60 or 100 columns", () => {
		for (const width of [30, 60, 100]) {
			for (const detail of ["minimal", "compact", "full"] as const) {
				for (const line of renderWidgetLines([...withAge, branchOnly], detail, width, theme, true, NOW)) {
					expect(visibleWidth(line)).toBeLessThanOrEqual(width);
				}
			}
		}
	});

	test("an entry without a remote renders no upstream column", () => {
		const rows = renderWorktreeLines([current, other], 120, undefined, { now: NOW });
		expect(rows.join("\n")).not.toMatch(/[⇡⇣]/);
	});

	test("the minimal line appends the upstream state", () => {
		expect(renderMinimalLine([{ ...(withAge[1] as WtWorktreeEntry), is_current: true }])).toEqual([
			"worktrunk feat ↑ ↑2 ⇡1",
		]);
	});
});

describe("renderDiffLines", () => {
	const statText = `${Array.from({ length: 12 }, (_, i) => ` src/f${i}.ts | ${i + 1} ${"+".repeat(i + 1)}`).join("\n")}\n`;

	test("caps rows at MAX_DIFF_ROWS with a more-lines note", () => {
		const lines = renderDiffLines({ branch: "feat", target: "main", stat: true, text: statText, truncated: false });
		expect(lines[0]).toBe("[ok] Diff feat → main  stat");
		expect(lines).toHaveLength(1 + MAX_DIFF_ROWS + 1);
		expect(lines.at(-1)).toBe(`   … ${12 - MAX_DIFF_ROWS} more lines`);
	});

	test("no more-lines note when it fits; maxRows widens the cap", () => {
		const lines = renderDiffLines({ branch: "feat", stat: true, text: statText, truncated: false }, undefined, {
			maxRows: 40,
		});
		expect(lines).toHaveLength(13);
		expect(lines.join("\n")).not.toContain("more lines");
	});

	test("empty text shows (no changes); the current worktree and default target are named", () => {
		expect(renderDiffLines({ branch: "@", stat: false, text: "\n", truncated: false })).toEqual([
			"[ok] Diff current worktree → default branch  patch",
			"   (no changes)",
		]);
	});

	test("ANSI in the text is stripped and truncation is flagged", () => {
		const lines = renderDiffLines({
			branch: "feat",
			stat: false,
			text: `${ESC}[32m+added${ESC}[0m\n`,
			truncated: true,
		});
		expect(lines[0]).toEndWith("patch - truncated");
		expect(lines[1]).toBe("   +added");
	});

	test("themed rows fit narrow widths", () => {
		for (const width of [30, 60, 100]) {
			const lines = renderWorktrunkResult(
				{
					action: "diff",
					result: { branch: "feat/widget-columns", target: "main", stat: true, text: statText, truncated: true },
				},
				theme,
			).render(width);
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});
});

describe("renderPruneLines", () => {
	const entries = [
		{ branch: "fix/a", kind: "worktree", path: "C:/r/fix-a", reason: "merged", target: "main" },
		{ branch: "spike", kind: "worktree", path: "C:/r/spike" },
	];

	test("preview header and rows", () => {
		const lines = renderPruneLines({ applied: false, entries });
		expect(lines[0]).toBe("[..] Prune preview: 2 worktrees would be removed (dry run)");
		expect(lines[1]).toBe("   fix/a  C:/r/fix-a");
		expect(lines[2]).toBe("   spike  C:/r/spike");
	});

	test("applied header", () => {
		expect(renderPruneLines({ applied: true, entries: entries.slice(0, 1) })[0]).toBe("[ok] Pruned 1 worktree");
	});

	test("empty state", () => {
		expect(renderPruneLines({ applied: false, entries: [] })).toEqual(["[ok] Nothing to prune"]);
	});

	test("a dry run tags the session's worktree and says apply will refuse", () => {
		const withCurrent = [...entries, { branch: "feat", kind: "current", path: "C:/r/feat" }];
		const lines = renderPruneLines({ applied: false, entries: withCurrent });
		expect(lines[3]).toBe(`   feat   C:/r/feat  ${PRUNE_THIS_SESSION}`);
		expect(lines.at(-1)).toBe(`[!!] ${PRUNE_REFUSES_CURRENT}`);
		expect(lines).toHaveLength(5);
		expect(renderPruneLines({ applied: false, entries }).join("\n")).not.toContain(PRUNE_REFUSES_CURRENT);
	});

	test("the themed rows stay within the plain layout", () => {
		const withCurrent = [{ branch: "feat", kind: "current", path: "C:/r/feat" }];
		const themed = renderPruneLines({ applied: false, entries: withCurrent }, theme);
		expect(themed.map(stripAnsi)).toContain(`   feat  C:/r/feat  ${PRUNE_THIS_SESSION}`);
	});
});

describe("renderHooksLines", () => {
	test("marks hooks that need approval and adds the hint", () => {
		const lines = renderHooksLines([
			{ source: "user", hook: "post-start", name: "index", requiresApproval: false },
			{ source: "project", hook: "pre-merge", name: "test", requiresApproval: true },
		]);
		expect(lines[0]).toBe("[ok] post-start  user     index");
		expect(lines[1]).toBe("[!!] pre-merge   project  test   needs approval");
		expect(lines[2]).toContain("git-wt config approvals add");
	});

	test("no hint when everything is approved", () => {
		const lines = renderHooksLines([{ source: "project", hook: "pre-merge", requiresApproval: false }]);
		expect(lines).toEqual(["[ok] pre-merge  project"]);
	});

	test("empty state", () => {
		expect(renderHooksLines([])).toEqual(["   (no hooks configured)"]);
	});
});

describe("renderWorktrunkResult dispatches the new actions", () => {
	test("diff, prune and hooks render without throwing", () => {
		const all: WorktrunkToolDetails[] = [
			{ action: "diff", result: { branch: "@", stat: true, text: "", truncated: false } },
			{ action: "prune", result: { applied: false, entries: [] } },
			{ action: "hooks", hooks: [{ source: "project", hook: "pre-merge", requiresApproval: true }] },
		];
		for (const details of all) {
			for (const width of [30, 60, 100]) {
				const lines = resultText(details, width);
				expect(lines.length).toBeGreaterThan(0);
				for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		}
	});
});

describe("renderWorktrunkCall", () => {
	const call = (args: Parameters<typeof renderWorktrunkCall>[0]) =>
		plain(renderWorktrunkCall(args, theme).render(100)[0] as string);

	test("merge, diff and prune show their arguments", () => {
		expect(call({ action: "merge", branch: "feat-x", target: "main" })).toBe("Worktrunk merge feat-x → main");
		expect(call({ action: "diff", branch: "feat-x", stat: false })).toBe("Worktrunk diff feat-x (patch)");
		expect(call({ action: "prune" })).toBe("Worktrunk prune (dry run)");
		expect(call({ action: "prune", apply: true })).toBe("Worktrunk prune (apply)");
	});

	test("shows the explicit target directory on the call", () => {
		expect(call({ action: "hooks", repo: "../other repo" })).toBe("Worktrunk hooks in ../other repo");
	});
});
