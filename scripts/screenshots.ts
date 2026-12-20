#!/usr/bin/env bun
/**
 * Regenerates the README pictures in `docs/images/` (`bun run screenshots`).
 *
 * Every picture is produced by the extension's own code, painted with omp's built-in `dark` theme: the tool cards by
 * the render functions, and the box, the panel and the report cards by pi-tui's real terminal backend over an
 * in-memory terminal (`@oh-my-pi/pi-tui/testing/terminal`). The ANSI rows are converted to SVG here. Only the window
 * frame, the prompt box and the tool-block background are drawn by this script: they stand in for omp's own chrome.
 */
import * as path from "node:path";
import type { Theme } from "@oh-my-pi/pi-coding-agent";
import { getThemeByName } from "@oh-my-pi/pi-coding-agent/ui/theme/service";
import type { JSXNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { PANEL_HELP, wtUiSettingsModel } from "../src/extension";
import type { PanelActions, PanelData, PanelTab } from "../src/panel";
import {
	renderWorktrunkCall,
	renderWorktrunkResult,
	type WorktrunkCallArgs,
	type WorktrunkToolDetails,
} from "../src/render";
import { createWidget, panelNode, renderOutputMessage, themeGlyphs } from "../src/tui";
import { type ReportDetails, statusText } from "../src/ui";
import { DEFAULT_WIDGET_SETTINGS, type WidgetSettings } from "../src/ui-settings";
import { approvalRequiredError } from "../src/wt/runner";
import type { WtBranchEntry, WtHookInfo, WtListEntry, WtWorktreeEntry } from "../src/wt/types";

const COLUMNS = 92;
const CELL_WIDTH = 8.4;
const LINE_HEIGHT = 20;
const FONT_SIZE = 14;
const PADDING = 18;
const TITLE_BAR = 34;
const FONT_FAMILY = "ui-monospace, SFMono-Regular, 'Cascadia Mono', 'JetBrains Mono', Menlo, Consolas, monospace";

/** Colors of omp's `dark` theme that the frame needs; the rows carry their own. */
const FRAME = {
	page: "#18181e",
	titleBar: "#121212",
	border: "#3d424a",
	text: "#d7dae0",
	dim: "#8f97a5",
	accent: "#febc38",
	toolOk: "#161a1f",
	toolError: "#291d1d",
};

// ───────────────────────────────────────── fixtures ─────────────────────────────────────────

const REPO = "~/code/acme";

/** Fixed clock for the commit-age column, so regenerating the pictures does not change them. */
const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const ago = (seconds: number): number => Math.floor(NOW / 1000) - seconds;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function worktree(
	branch: string,
	symbols: string,
	message: string,
	sha: string,
	age: number,
	extra: Partial<WtWorktreeEntry> = {},
): WtWorktreeEntry {
	return {
		kind: "worktree",
		branch,
		path: branch === "main" ? REPO : `${REPO}/.worktrees/${branch.replaceAll("/", "-")}`,
		commit: { sha, short_sha: sha, message, timestamp: ago(age) },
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
		symbols,
		...extra,
	};
}

const dirtyTree = (added: number, deleted: number): WtWorktreeEntry["working_tree"] => ({
	staged: false,
	modified: true,
	untracked: false,
	renamed: false,
	deleted: false,
	diff: { added, deleted },
});

const staleBranch: WtBranchEntry = {
	kind: "branch",
	branch: "spike/json-schema",
	commit: { sha: "7be0c11", short_sha: "7be0c11", message: "Try schema export", timestamp: ago(6 * 7 * DAY) },
	main_state: "behind",
	main: { ahead: 0, behind: 3 },
	is_main: false,
	is_current: false,
	is_previous: false,
	symbols: "↓/",
};

const ENTRIES: WtListEntry[] = [
	worktree("main", "^", "Release 0.4.0", "4c1d9aa", 3 * DAY, {
		is_main: true,
		main_state: "is_main",
		is_previous: true,
		remote: { name: "origin", branch: "main", ahead: 0, behind: 0 },
	}),
	worktree("feat/widget-columns", "!↑", "Align sync and diff columns", "9f2e7b3", 5 * MINUTE, {
		is_current: true,
		main: { ahead: 2, behind: 0 },
		working_tree: dirtyTree(48, 12),
		remote: { name: "origin", branch: "feat/widget-columns", ahead: 1, behind: 0 },
	}),
	worktree("fix/list-timeout", "↕", "Bound wt list with a timeout", "1a6c0d4", 2 * HOUR, {
		main: { ahead: 1, behind: 4 },
		remote: { name: "origin", branch: "fix/list-timeout", ahead: 0, behind: 2 },
	}),
	staleBranch,
];

/** What the box shows: `wt list` without `--branches` lists worktrees only. */
const WORKTREES = ENTRIES.filter(e => e.kind === "worktree");

const HOOKS: WtHookInfo[] = [
	{ source: "user", hook: "post-start", name: "index", requiresApproval: false },
	{ source: "project", hook: "pre-start", name: "install", requiresApproval: false },
	{ source: "project", hook: "pre-merge", name: "test", requiresApproval: true },
];

/** `git diff --stat` text as `diffWorktree` returns it. */
const DIFF_STAT = [
	" src/render.ts          | 40 ++++++++++++++++++++++++++------------",
	" src/ui-settings.ts     | 12 ++++++++----",
	" test/render.test.ts    | 58 ++++++++++++++++++++++++++++++++++++++++++++++",
	" scripts/screenshots.ts |  9 +++++----",
	" README.md              |  6 ++++--",
	" src/extension.ts       |  2 +-",
	" AGENTS.md              |  2 +-",
	" CHANGELOG.md           |  3 +++",
	" package.json           |  2 +-",
	" 9 files changed, 96 insertions(+), 38 deletions(-)",
	"",
].join("\n");

// ───────────────────────────────────────── ANSI to SVG ─────────────────────────────────────────

interface Run {
	text: string;
	fill?: string;
	background?: string;
	bold: boolean;
	dim: boolean;
	italic: boolean;
}

/** Split one ANSI-styled line into runs of uniformly styled text. Handles the SGR codes omp's theme emits. */
function parseAnsi(line: string): Run[] {
	const runs: Run[] = [];
	const reset = {
		fill: undefined as string | undefined,
		background: undefined as string | undefined,
		bold: false,
		dim: false,
		italic: false,
	};
	let style = { ...reset };
	const pattern = /\u001b\[([0-9;]*)m/g;
	let last = 0;
	const push = (text: string) => {
		if (text) runs.push({ text, ...style });
	};
	for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
		push(line.slice(last, match.index));
		last = pattern.lastIndex;
		const codes = match[1] === "" ? [0] : match[1].split(";").map(Number);
		for (let i = 0; i < codes.length; i++) {
			const code = codes[i];
			if (code === 0) style = { ...reset };
			else if (code === 1) style = { ...style, bold: true };
			else if (code === 2) style = { ...style, dim: true };
			else if (code === 3) style = { ...style, italic: true };
			else if (code === 22) style = { ...style, bold: false, dim: false };
			else if (code === 23) style = { ...style, italic: false };
			else if (code === 39) style = { ...style, fill: undefined };
			else if (code === 49) style = { ...style, background: undefined };
			else if ((code === 38 || code === 48) && codes[i + 1] === 2) {
				const color = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
				style = code === 38 ? { ...style, fill: color } : { ...style, background: color };
				i += 4;
			}
		}
	}
	push(line.slice(last));
	return runs;
}

function escapeXml(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** One terminal row as SVG. Each run is pinned to its column so alignment survives font fallback. */
function rowSvg(line: string, x: number, baseline: number): string {
	let column = 0;
	const backgrounds: string[] = [];
	const spans = parseAnsi(line).map(run => {
		if (run.background) {
			backgrounds.push(
				`<rect x="${(x + column * CELL_WIDTH).toFixed(1)}" y="${baseline - FONT_SIZE}" width="${(visibleWidth(run.text) * CELL_WIDTH).toFixed(1)}" height="${LINE_HEIGHT}" fill="${run.background}"/>`,
			);
		}
		const cells = visibleWidth(run.text);
		const attrs = [
			`x="${(x + column * CELL_WIDTH).toFixed(1)}"`,
			`textLength="${(cells * CELL_WIDTH).toFixed(1)}"`,
			`fill="${run.fill ?? FRAME.text}"`,
		];
		if (run.bold) attrs.push('font-weight="700"');
		if (run.dim) attrs.push('opacity="0.6"');
		if (run.italic) attrs.push('font-style="italic"');
		column += cells;
		return `<tspan ${attrs.join(" ")}>${escapeXml(run.text)}</tspan>`;
	});
	return `${backgrounds.join("")}<text y="${baseline}" xml:space="preserve">${spans.join("")}</text>`;
}

// ───────────────────────────────────────── scenes ─────────────────────────────────────────

/** A block of terminal rows, optionally on a tool-block background. */
interface Block {
	lines: string[];
	background?: string;
}

interface Scene {
	file: string;
	title: string;
	blocks: Block[];
}

const plain = (text: string, color: string): string => {
	const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16));
	return `\u001b[38;2;${r};${g};${b}m${text}\u001b[39m`;
};

/** Stand-in for omp's prompt editor, so the widget is shown where it sits. */
function promptBox(text: string): string[] {
	const inner = COLUMNS - 2;
	const body = ` ${plain("›", FRAME.accent)} ${text}`;
	return [
		plain(`╭${"─".repeat(inner)}╮`, FRAME.border),
		plain("│", FRAME.border) + body + " ".repeat(inner - visibleWidth(body)) + plain("│", FRAME.border),
		plain(`╰${"─".repeat(inner)}╯`, FRAME.border),
	];
}

/** The rows pi-tui's terminal backend paints for `node`, without the blank rows under it. */
function paint(node: JSXNode, rows = 40): string[] {
	const term = createTestTerminal(() => ({ dock: node }), { columns: COLUMNS, rows, theme: currentTheme() });
	try {
		const painted = [...term.rows()];
		const text = term.screen();
		while (painted.length > 0 && (text[painted.length - 1] ?? "").trim() === "") painted.pop();
		return painted;
	} finally {
		term.dispose();
	}
}

/** The box under (or over) the prompt at `detail`. */
function widgetLines(detail: "compact" | "full", gap: boolean): string[] {
	const widget = createWidget(() => NOW);
	widget.update({ state: { kind: "entries", entries: WORKTREES }, detail, gap });
	return paint(widget.factory());
}

/** omp's status line under the prompt, as the `minimal` detail level fills it. */
function statusLine(): string[] {
	return ["", plain(`  ${statusText({ kind: "entries", entries: WORKTREES }, themeGlyphs())}`, FRAME.dim)];
}

/** The worktrunk panel on `tab`, as `/wt-ui` opens it over the prompt. */
function panelLines(tab: PanelTab, settings: WidgetSettings = DEFAULT_WIDGET_SETTINGS): string[] {
	const store = { get: () => settings, update: async () => {}, file: "~/.omp/agent/worktrunk-extension.json" };
	const data: PanelData = {
		state: { kind: "entries", entries: WORKTREES },
		hooks: HOOKS,
		version: "wt v0.85.1",
		widget: settings,
		settings: wtUiSettingsModel(store).settings(),
		at: NOW,
	};
	const actions: PanelActions = {
		load: async () => data,
		set: async () => undefined,
		reset: async () => undefined,
		request() {},
		settingsFile: store.file,
	};
	const rows = 22;
	return paint(
		panelNode(actions, data, { tab, help: PANEL_HELP, size: () => ({ columns: COLUMNS, rows }) }, () => {}),
		rows,
	);
}

/** The card a `/wt-manage` report posts in the transcript. */
function reportLines(details: ReportDetails): string[] {
	const node = renderOutputMessage(details);
	if (!node) throw new Error(`no card for ${details.kind}`);
	return paint(node);
}

function toolBlock(theme: Theme, args: WorktrunkCallArgs, details: WorktrunkToolDetails): Block {
	return {
		lines: [
			...renderWorktrunkCall(args, theme).render(COLUMNS),
			...renderWorktrunkResult(details, theme, NOW).render(COLUMNS),
		],
		background: details.action === "error" ? FRAME.toolError : FRAME.toolOk,
	};
}

function scenes(theme: Theme): Scene[] {
	const prompt = promptBox(plain("clean up the worktrees that are already merged", FRAME.dim));
	const featPath = `${REPO}/.worktrees/feat-status-line`;
	return [
		{
			file: "widget-full.svg",
			title: "omp — widget: full (default)",
			blocks: [{ lines: [...prompt, ...widgetLines("full", true)] }],
		},
		{
			file: "widget-compact.svg",
			title: "omp — widget: compact, above the prompt",
			blocks: [{ lines: [...widgetLines("compact", false), ...prompt] }],
		},
		{
			file: "widget-minimal.svg",
			title: "omp — widget: minimal, a status line",
			blocks: [{ lines: [...prompt, ...statusLine()] }],
		},
		{
			file: "panel.svg",
			title: "omp — /wt-ui: the worktrunk panel",
			blocks: [{ lines: panelLines("overview") }],
		},
		{
			file: "reports.svg",
			title: "omp — /wt-manage list and /wt-manage hooks",
			blocks: [
				{ lines: reportLines({ kind: "list", entries: ENTRIES, at: NOW }) },
				{ lines: reportLines({ kind: "hooks", hooks: HOOKS }) },
			],
		},
		{
			file: "tool-list.svg",
			title: "omp — worktrunk tool: list",
			blocks: [toolBlock(theme, { action: "list" }, { action: "list", entries: ENTRIES })],
		},
		{
			file: "tool-actions.svg",
			title: "omp — worktrunk tool: switch, merge, remove",
			blocks: [
				toolBlock(
					theme,
					{ action: "switch", branch: "feat/status-line", create: true, base: "main" },
					{
						action: "switch",
						result: {
							action: "created",
							branch: "feat/status-line",
							path: featPath,
							created_branch: true,
							base_branch: "main",
						},
					},
				),
				toolBlock(
					theme,
					{ action: "merge", branch: "feat/widget-columns", target: "main" },
					{
						action: "merge",
						result: {
							branch: "feat/widget-columns",
							target: "main",
							squashed: true,
							rebased: true,
							committed: false,
							removed: true,
						},
					},
				),
				toolBlock(
					theme,
					{ action: "remove", branches: ["fix/list-timeout"] },
					{
						action: "remove",
						removed: [
							{
								branch: "fix/list-timeout",
								branch_deleted: true,
								kind: "worktree",
								path: `${REPO}/.worktrees/fix-list-timeout`,
							},
						],
					},
				),
			],
		},
		{
			file: "tool-diff.svg",
			title: "omp — worktrunk tool: diff, prune",
			blocks: [
				toolBlock(
					theme,
					{ action: "diff", branch: "feat/widget-columns", target: "main" },
					{
						action: "diff",
						result: {
							branch: "feat/widget-columns",
							target: "main",
							stat: true,
							text: DIFF_STAT,
							truncated: false,
						},
					},
				),
				toolBlock(
					theme,
					{ action: "prune" },
					{
						action: "prune",
						result: {
							applied: false,
							entries: [
								{
									branch: "fix/list-timeout",
									kind: "worktree",
									path: `${REPO}/.worktrees/fix-list-timeout`,
									reason: "integrated",
									target: "main",
								},
								{
									branch: "spike/old",
									kind: "worktree",
									path: `${REPO}/.worktrees/spike-old`,
									reason: "integrated",
									target: "main",
								},
							],
						},
					},
				),
			],
		},
		{
			file: "tool-hooks.svg",
			title: "omp — worktrunk tool: hooks",
			blocks: [
				toolBlock(
					theme,
					{ action: "hooks" },
					{
						action: "hooks",
						hooks: HOOKS,
					},
				),
			],
		},
		{
			file: "tool-approval.svg",
			title: "omp — worktrunk tool: hooks not approved",
			blocks: [
				toolBlock(
					theme,
					{ action: "merge" },
					{
						action: "error",
						// The real message the runner builds from worktrunk's approval failure.
						error:
							approvalRequiredError(
								["merge"],
								REPO,
								"○ pre-merge:\n✗ Cannot prompt for approval in non-interactive environment\n",
								"",
								1,
							)?.message ?? "",
					},
				),
			],
		},
	];
}

function sceneSvg(scene: Scene): string {
	const width = Math.ceil(COLUMNS * CELL_WIDTH + PADDING * 2);
	const blockGap = LINE_HEIGHT / 2;
	const body: string[] = [];
	let y = TITLE_BAR + PADDING;
	for (const block of scene.blocks) {
		const height = block.lines.length * LINE_HEIGHT;
		if (block.background) {
			body.push(
				`<rect x="${PADDING - 8}" y="${y - 6}" width="${width - (PADDING - 8) * 2}" height="${height + 12}" rx="4" fill="${block.background}"/>`,
			);
		}
		block.lines.forEach((line, index) => {
			body.push(rowSvg(line, PADDING, y + index * LINE_HEIGHT + FONT_SIZE));
		});
		y += height + (block.background ? 12 + blockGap : blockGap);
	}
	const height = Math.ceil(y - blockGap + PADDING);
	const dots = ["#ff5f57", "#febc2e", "#28c840"]
		.map((fill, index) => `<circle cx="${20 + index * 18}" cy="${TITLE_BAR / 2}" r="5.5" fill="${fill}"/>`)
		.join("");
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(scene.title)}">`,
		`<rect width="${width}" height="${height}" rx="10" fill="${FRAME.page}"/>`,
		`<path d="M0 10a10 10 0 0 1 10-10h${width - 20}a10 10 0 0 1 10 10v${TITLE_BAR - 10}H0z" fill="${FRAME.titleBar}"/>`,
		dots,
		`<text x="${width / 2}" y="${TITLE_BAR / 2 + 4}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="12" fill="${FRAME.dim}">${escapeXml(scene.title)}</text>`,
		`<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">`,
		...body,
		"</g>",
		`<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="none" stroke="${FRAME.border}"/>`,
		"</svg>",
		"",
	].join("\n");
}

const theme = await getThemeByName("dark");
if (!theme) throw new Error("omp's built-in `dark` theme failed to load");
setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" }));

const outDir = path.resolve(import.meta.dir, "..", "docs", "images");
for (const scene of scenes(theme)) {
	await Bun.write(path.join(outDir, scene.file), sceneSvg(scene));
	console.log(`wrote docs/images/${scene.file}`);
}
