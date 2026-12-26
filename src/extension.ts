/**
 * Worktrunk Extension — wraps `wt`/`git-wt` worktree management for omp.
 *
 * Registers:
 * - `/wt-manage list|switch|merge|remove|diff|prune|hooks|status|pick` — inspect and manage worktrees; with no
 *   arguments (or `pick`) it opens the worktrunk panel on its Worktrees tab. Reports (list, status, diff, prune,
 *   hooks) are cards in the transcript.
 * - `/wt-ui` — the worktrunk panel (Overview, Worktrees, Settings, Help; `panel.ts`, `tui.ts`), drawn like
 *   omp-software-factory's `/factory`; its subcommands set the widget's detail level and position from the prompt
 * - `worktrunk` tool — same actions, callable by the LLM
 * - A box with the worktrees, below the prompt by default (`/wt-ui position above|below`); at the `minimal` detail
 *   level a status line instead (`ui.ts`)
 *
 * Note on the current worktree's path: extensions have no API to relocate the
 * running session's cwd (that's owned by omp's built-in `/move` and `/worktree`
 * commands). `switch`/`remove`/`merge` here always operate via `-C <cwd>` and
 * report the resulting path; use `/move <path>` to actually relocate the session.
 * When the editor is empty, `/wt-manage` pre-fills it with `/move <path>` so one Enter does it.
 *
 * Hook approval: a switch/merge/remove/prune blocked on unapproved project commands asks the user (interactive UI
 * only), listing the exact commands, then runs `wt config approvals add` and retries once (`withHookApproval`).
 * The `hooks` action asks too when it finds some, and so does a `wt` the assistant ran in its shell and that stopped
 * on them (`askAboutBlockedShell`, on `tool_result`).
 */

import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Static } from "@oh-my-pi/pi-ai";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionUIContext,
	ExtensionUISelectOption,
} from "@oh-my-pi/pi-coding-agent";
import { parseCommandArgs } from "./command-args";
import {
	type PanelActions,
	type PanelData,
	type PanelRequest,
	type PanelTab,
	type WorktreeAction,
	worktreeActions,
} from "./panel";
import {
	formatAge,
	formatSync,
	formatUpstream,
	pruneIncludesCurrent,
	renderDiffLines,
	renderHooksLines,
	renderPruneLines,
	renderWorktreeLines,
	renderWorktrunkCall,
	renderWorktrunkResult,
	type WidgetState,
	type WorktrunkToolDetails,
} from "./render";
import { type Glyphs, noGlyphs, openSettingsPanel, type PanelSetting, type SettingsModel } from "./settings-panel";
import { createWidget, renderOutputMessage, showPanel } from "./tui";
import { type ReportDetails, statusText, widgetLines } from "./ui";
import {
	DEFAULT_WIDGET_SETTINGS,
	defaultSettingsPath,
	isWidgetDetail,
	isWidgetPosition,
	loadWidgetSettings,
	nextDetail,
	oppositePosition,
	saveWidgetSettings,
	WIDGET_DETAILS,
	WIDGET_POSITIONS,
	type WidgetLevel,
	type WidgetSettings,
} from "./ui-settings";
import {
	diffWorktree,
	listWorktrees,
	MAX_DIFF_CHARS,
	mergeBranch,
	pruneWorktrees,
	removeWorktrees,
	showHooks,
	switchWorktree,
} from "./wt/actions";
import {
	approveBlockedProject,
	approveProjectCommands,
	CAN_APPROVE,
	type ConfirmApproval,
	listProjectCommands,
	type PendingApproval,
	type PendingCommand,
	withdrawApprovals,
	withHookApproval,
} from "./wt/approvals";
import { isSameOrInside, normalizePath } from "./wt/paths";
import { blockedProjects, isNotGitRepositoryError, runWt } from "./wt/runner";
import { branchLabel, findCurrentEntry, formatStatusLine, summarizeEntries } from "./wt/status";
import type {
	WtHookInfo,
	WtListEntry,
	WtMergeResult,
	WtPruneResult,
	WtSwitchResult,
	WtWorktreeEntry,
} from "./wt/types";

const WIDGET_KEY = "worktrunk-tree";
/** Key of the status line the `minimal` detail level shows. */
export const STATUS_KEY = "worktrunk";
/** omp titles a custom message with its type: the `/wt-manage` report cards. */
export const MESSAGE_TYPE = "worktrunk";

type WidgetPlacement = "aboveEditor" | "belowEditor";

/**
 * `pi.events` channel on which an extension says it added a widget above or below the prompt, with
 * `{ key, placement }`. omp stacks the widgets of one placement in the order they were first set and cannot reorder
 * them, so a widget that has to stay last (omp-software-factory's) listens here and sets itself again.
 */
export const WIDGET_PLACED_CHANNEL = "widget:placed";

/**
 * Tracks where the widget sits: `seat(placement)` after every `setWidget`, `seat(undefined)` once it is removed or the
 * host dropped it. `announce` runs when the widget arrives in a placement, not when it is replaced where it was.
 */
export function createWidgetSeat(announce: (placement: WidgetPlacement) => void): {
	seat(placement: WidgetPlacement | undefined): void;
} {
	let seated: WidgetPlacement | undefined;
	return {
		seat(placement) {
			if (placement === seated) return;
			seated = placement;
			if (placement) announce(placement);
		},
	};
}

/** Width for the `/wt-manage list` notification: effectively unbounded, so a worktree path (needed for `/move`) is never cut. */
export const NOTIFY_WIDTH = 100_000;

/** Most diff rows the `/wt-manage diff` notification shows. */
export const NOTIFY_DIFF_ROWS = 40;

export const WT_UI_HELP = [
	"Worktrunk panel and widget settings",
	"",
	"  /wt-ui                                  Open the worktrunk panel (without a TUI: the settings)",
	"  /wt-ui settings                         Open the panel on its Settings tab",
	`  /wt-ui detail <${WIDGET_DETAILS.join("|")}>   Set how much of the tree renders`,
	"  /wt-ui cycle-detail                     Cycle through detail levels",
	"  /wt-ui position <above|below>           Place the widget above or below the prompt",
	"  /wt-ui toggle-position                  Flip the widget's side of the prompt",
	"  /wt-ui status                           Show current settings",
	"  /wt-ui help                             Show this help",
].join("\n");

/** What `/wt-ui` shows for `help` (info) or for a subcommand it does not know (error, naming it). */
export function wtUiHelpNotice(subcommand: string): { text: string; level: "info" | "error" } {
	if (subcommand === "help") return { text: WT_UI_HELP, level: "info" };
	return { text: `Unknown /wt-ui subcommand '${subcommand}'.\n\n${WT_UI_HELP}`, level: "error" };
}

/** What `/wt-ui` and its settings panel say after setting the widget's detail level. */
export const detailSetText = (detail: WidgetSettings["detail"]): string =>
	`Worktrunk widget detail set to '${detail}'.`;

/** What `/wt-ui` and its settings panel say after placing the widget. */
export const positionSetText = (position: WidgetSettings["position"]): string =>
	`Worktrunk widget moved ${position} the prompt.`;

/** The widget settings as `/wt-ui` and its settings panel change them. */
export interface WidgetSettingsStore {
	/** The settings in use now. */
	get(): WidgetSettings;
	/** Use `next` from now on: keep it in memory, save it and draw the widget again. */
	update(next: WidgetSettings): Promise<void>;
	/** Where they are saved, as people read it. */
	file?: string;
}

/** `file` with the home directory written as `~`. */
export function homeRelative(file: string, home = homedir()): string {
	return home && (file === home || file.startsWith(`${home}/`) || file.startsWith(`${home}\\`))
		? `~${file.slice(home.length)}`
		: file;
}

const WIDGET_SETTING_SUMMARY: Record<keyof WidgetSettings, string> = {
	detail:
		"How much of the worktree tree the widget shows: full every worktree, compact only the current one, minimal a single line, off nothing.",
	position: "Whether the widget sits above or below the prompt.",
};

/** One widget setting as the settings panel shows it: a choice of its values. */
function panelSetting(key: keyof WidgetSettings, current: WidgetSettings): PanelSetting {
	return {
		key,
		kind: "choice",
		value: current[key],
		fallback: DEFAULT_WIDGET_SETTINGS[key],
		choices: key === "detail" ? WIDGET_DETAILS : WIDGET_POSITIONS,
		summary: WIDGET_SETTING_SUMMARY[key],
	};
}

/** The settings panel's model of the widget settings: every change goes through `store`, like `/wt-ui detail`. */
export function wtUiSettingsModel(store: WidgetSettingsStore): SettingsModel {
	const set = async (key: string, value: unknown): Promise<string> => {
		if (key === "detail") {
			if (!isWidgetDetail(value)) throw new Error(`detail must be one of ${WIDGET_DETAILS.join(", ")}`);
			await store.update({ ...store.get(), detail: value });
			return detailSetText(value);
		}
		if (key === "position") {
			if (!isWidgetPosition(value)) throw new Error(`position must be one of ${WIDGET_POSITIONS.join(", ")}`);
			await store.update({ ...store.get(), position: value });
			return positionSetText(value);
		}
		throw new Error(`Unknown setting '${key}'.`);
	};
	return {
		title: "Worktrunk widget settings",
		...(store.file ? { file: store.file } : {}),
		settings: () => (["detail", "position"] as const).map(key => panelSetting(key, store.get())),
		set,
		reset: key => set(key, key === "detail" || key === "position" ? DEFAULT_WIDGET_SETTINGS[key] : undefined),
	};
}

/** Opens a panel on `tab`; false when omp has no TUI to show it in. */
export type OpenPanel = (tab: PanelTab) => Promise<boolean>;

/**
 * `/wt-ui`: with no arguments it opens the worktrunk panel (`settings` opens it on its Settings tab); where omp has no
 * TUI it shows the settings, as `status` does. The subcommands set, cycle, place or show the settings from the prompt.
 * Without `openPanel` the shared settings panel stands in for the worktrunk panel.
 */
export async function runWtUi(
	args: string,
	ctx: ExtensionCommandContext,
	store: WidgetSettingsStore,
	openPanel: OpenPanel = () => openSettingsPanel(ctx, wtUiSettingsModel(store)),
): Promise<void> {
	const parts = args.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0 && (await openPanel("overview"))) return;
	if (parts.length === 1 && parts[0] === "settings" && (await openPanel("settings"))) return;
	const subcommand = parts[0] === "settings" ? "status" : (parts[0] ?? "status");
	const settings = store.get();

	switch (subcommand) {
		case "detail": {
			const value = parts[1];
			if (!isWidgetDetail(value)) {
				ctx.ui.notify(`Usage: /wt-ui detail <${WIDGET_DETAILS.join("|")}>`, "error");
				return;
			}
			await store.update({ ...settings, detail: value });
			ctx.ui.notify(detailSetText(value), "info");
			return;
		}
		case "cycle-detail": {
			const detail = nextDetail(settings.detail);
			await store.update({ ...settings, detail });
			ctx.ui.notify(detailSetText(detail), "info");
			return;
		}
		case "position": {
			const value = parts[1];
			if (!isWidgetPosition(value)) {
				ctx.ui.notify("Usage: /wt-ui position <above|below>", "error");
				return;
			}
			await store.update({ ...settings, position: value });
			ctx.ui.notify(positionSetText(value), "info");
			return;
		}
		case "toggle-position": {
			const position = oppositePosition(settings.position);
			await store.update({ ...settings, position });
			ctx.ui.notify(positionSetText(position), "info");
			return;
		}
		case "status":
			ctx.ui.notify(`Worktrunk widget: detail=${settings.detail}, position=${settings.position}`, "info");
			return;
		default: {
			const notice = wtUiHelpNotice(subcommand);
			ctx.ui.notify(notice.text, notice.level);
			return;
		}
	}
}

/** Message of a thrown value, for user-facing error text. */
export function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** `getArgumentCompletions` over a fixed list of subcommands, filtered by prefix. */
export function subcommandCompletions(
	subcommands: readonly string[],
): (prefix: string) => { label: string; value: string }[] {
	return prefix => subcommands.filter(s => s.startsWith(prefix)).map(s => ({ label: s, value: s }));
}

/**
 * Serializes "load then apply" refreshes so results apply in start order: a load that finishes after a later-started
 * one has already applied is dropped, so a slow earlier `wt list` cannot overwrite a newer result.
 */
export function createLatestWins(): <T>(load: () => Promise<T>, apply: (value: T) => void) => Promise<void> {
	let started = 0;
	let applied = 0;
	return async (load, apply) => {
		const ticket = ++started;
		const value = await load();
		if (ticket < applied) return;
		applied = ticket;
		apply(value);
	};
}

export const WT_MANAGE_USAGE = {
	list: "/wt-manage list [--branches] [--remotes]",
	switch: "/wt-manage switch <branch> [--create] [--base <b>]",
	merge: "/wt-manage merge [target] [--branch <b>] [--no-squash] [--no-remove]",
	remove: "/wt-manage remove <branch...> [--force] [--force-delete] [--no-delete-branch]",
	diff: "/wt-manage diff [branch] [--target <b>] [--patch]",
	prune: "/wt-manage prune [--apply] [--min-age <d>]",
	hooks: "/wt-manage hooks",
	approve: "/wt-manage approve",
	status: "/wt-manage status",
	pick: "/wt-manage pick",
} as const;

type WtManageSubcommand = keyof typeof WT_MANAGE_USAGE;

export type WtManageCommand =
	| { kind: "list"; branches: boolean; remotes: boolean }
	| { kind: "switch"; branch: string; create: boolean; base?: string }
	/** `branch`: the worktree whose branch lands (default: this session's); `target`: where it lands. */
	| { kind: "merge"; target?: string; branch?: string; noSquash: boolean; noRemove: boolean }
	| { kind: "remove"; branches: string[]; force: boolean; forceDelete: boolean; keepBranch: boolean }
	| { kind: "diff"; branch?: string; target?: string; patch: boolean }
	| { kind: "prune"; apply: boolean; minAge?: string }
	| { kind: "hooks" }
	| { kind: "approve" }
	| { kind: "status" }
	/** The interactive picker; `explicit` is false for a bare `/wt-manage`. */
	| { kind: "pick"; explicit: boolean }
	| { kind: "help" }
	/** Arguments that do not fit the subcommand; `message` is the usage line to show as an error. */
	| { kind: "usage"; message: string };

/** Boolean flags each subcommand accepts. */
const WT_MANAGE_FLAGS: Record<WtManageSubcommand, readonly string[]> = {
	list: ["branches", "remotes"],
	switch: ["create"],
	merge: ["no-squash", "no-remove"],
	remove: ["force", "force-delete", "no-delete-branch"],
	diff: ["patch"],
	prune: ["apply"],
	hooks: [],
	approve: [],
	status: [],
	pick: [],
};

/** `--flag <value>` flags each subcommand accepts. */
export const WT_MANAGE_VALUE_FLAGS: Record<WtManageSubcommand, readonly string[]> = {
	list: [],
	switch: ["base"],
	merge: ["branch"],
	remove: [],
	diff: ["target"],
	prune: ["min-age"],
	hooks: [],
	approve: [],
	status: [],
	pick: [],
};

const ALL_VALUE_FLAGS = [...new Set(Object.values(WT_MANAGE_VALUE_FLAGS).flat())];

/** Value flags whose value is a branch name (completion offers branches after them). */
const BRANCH_VALUE_FLAGS = new Set(["base", "target", "branch"]);

function isWtManageSubcommand(name: string | undefined): name is WtManageSubcommand {
	return name !== undefined && Object.hasOwn(WT_MANAGE_USAGE, name);
}

/**
 * Parse `/wt-manage` arguments. No arguments give the (implicit) picker; `help` and unknown subcommands give help.
 * Unknown flags, a value flag without a value, missing branches and extra positionals yield the usage line.
 */
export function parseWtManageArgs(args: string): WtManageCommand {
	const { positionals, flags, values } = parseCommandArgs(args, ALL_VALUE_FLAGS);
	if (positionals.length === 0 && flags.size === 0 && values.size === 0) return { kind: "pick", explicit: false };
	const [subcommand, ...rest] = positionals;
	if (!isWtManageSubcommand(subcommand)) return { kind: "help" };
	const name = subcommand;
	const usage: WtManageCommand = { kind: "usage", message: `Usage: ${WT_MANAGE_USAGE[name]}` };

	// A value flag without a value lands in `flags`, which the boolean-flag check rejects.
	if ([...flags].some(flag => !WT_MANAGE_FLAGS[name].includes(flag))) return usage;
	if ([...values.keys()].some(key => !WT_MANAGE_VALUE_FLAGS[name].includes(key))) return usage;

	switch (name) {
		case "list":
			if (rest.length > 0) return usage;
			return { kind: "list", branches: flags.has("branches"), remotes: flags.has("remotes") };
		case "switch": {
			const [branch] = rest;
			if (branch === undefined || rest.length > 1) return usage;
			return { kind: "switch", branch, create: flags.has("create"), base: values.get("base") };
		}
		case "merge": {
			if (rest.length > 1) return usage;
			const command: WtManageCommand = {
				kind: "merge",
				target: rest[0],
				noSquash: flags.has("no-squash"),
				noRemove: flags.has("no-remove"),
			};
			const branch = values.get("branch");
			if (branch !== undefined) command.branch = branch;
			return command;
		}
		case "remove":
			if (rest.length === 0) return usage;
			return {
				kind: "remove",
				branches: rest,
				force: flags.has("force"),
				forceDelete: flags.has("force-delete"),
				keepBranch: flags.has("no-delete-branch"),
			};
		case "diff": {
			if (rest.length > 1) return usage;
			const command: WtManageCommand = { kind: "diff", patch: flags.has("patch") };
			if (rest[0] !== undefined) command.branch = rest[0];
			const target = values.get("target");
			if (target !== undefined) command.target = target;
			return command;
		}
		case "prune": {
			if (rest.length > 0) return usage;
			const command: WtManageCommand = { kind: "prune", apply: flags.has("apply") };
			const minAge = values.get("min-age");
			if (minAge !== undefined) command.minAge = minAge;
			return command;
		}
		case "hooks":
			return rest.length > 0 ? usage : { kind: "hooks" };
		case "approve":
			return rest.length > 0 ? usage : { kind: "approve" };
		case "status":
			return rest.length > 0 ? usage : { kind: "status" };
		case "pick":
			return rest.length > 0 ? usage : { kind: "pick", explicit: true };
	}
}

const WT_MANAGE_DESCRIPTIONS: Record<WtManageSubcommand, string> = {
	list: "List worktrees",
	switch: "Switch to (or create) a worktree",
	merge: "Land a worktree's branch (default: this one) in target",
	remove: "Remove worktrees",
	diff: "A worktree's changes vs target (diffstat; --patch for the patch)",
	prune: "Preview merged worktrees to remove; --apply removes them",
	hooks: "List hooks and which need approval",
	approve: "Read the repo's hook and alias commands and approve them, or withdraw the approval",
	status: "Show current worktree status",
	pick: "Pick a worktree, then an action",
};

const USAGE_WIDTH = Math.max(...Object.values(WT_MANAGE_USAGE).map(usage => usage.length));

export const WT_MANAGE_HELP = [
	"Worktrunk — git worktree management (wt/git-wt)",
	"",
	...(Object.keys(WT_MANAGE_USAGE) as WtManageSubcommand[]).map(
		name => `  ${WT_MANAGE_USAGE[name].padEnd(USAGE_WIDTH)}  ${WT_MANAGE_DESCRIPTIONS[name]}`,
	),
	"",
	"Run /wt-manage with no arguments to pick a worktree interactively.",
	"switch/merge/remove never relocate this session; use /move <path> afterward.",
].join("\n");

/** Error for `/wt-manage pick` without the interactive UI. */
export const PICKER_NEEDS_UI = "The worktree picker needs the interactive UI; use /wt-manage list.";

/**
 * `/wt-manage switch` notification: created/switched point at `/move` (pre-filled in the editor when `prefilled`);
 * already being there needs no move. The literal `/move <path>` is always in the text.
 */
export function formatSwitchNotification(result: WtSwitchResult, prefilled = false): string {
	switch (result.action) {
		case "created":
			return `Created worktree '${result.branch}' from '${result.base_branch}' at ${result.path}\n${moveInstruction(result.path, prefilled, "switch this session there")}`;
		case "existing":
			return `Switched to worktree '${result.branch}' at ${result.path}\n${moveInstruction(result.path, prefilled, "switch this session there")}`;
		case "already_at":
			return `Already at worktree '${result.branch}' (${result.path}).`;
	}
}

/** `Run /move <path> to …`, or, when the editor holds it, `Press Enter to run /move <path> …`. */
export function moveInstruction(path: string, prefilled: boolean, purpose = "move this session there"): string {
	return prefilled
		? `Press Enter to run /move ${path} (ready in the editor) and ${purpose}.`
		: `Run /move ${path} to ${purpose}.`;
}

/**
 * Put `/move <path>` in the editor, only when it is empty (whitespace counts as empty), so a draft is never replaced.
 * Returns whether the editor now holds the command: hosts whose editor ignores `setEditorText` report false.
 */
export function prefillMove(ui: Pick<ExtensionUIContext, "getEditorText" | "setEditorText">, path: string): boolean {
	if (ui.getEditorText().trim() !== "") return false;
	const text = `/move ${path}`;
	ui.setEditorText(text);
	return ui.getEditorText() === text;
}

// ─────────────────────────────────── session worktree removed ───────────────────────────────────

/** The session's worktree was removed; `mainPath` is where to go (the main worktree), when known. */
export interface SessionWorktreeRemoval {
	mainPath?: string;
}

/**
 * Whether any removed worktree contains the session's cwd. The `is_current` flag from the preflight list only
 * identifies the session's worktree when that list ran from the session directory. Returns the main worktree's path
 * when known, or `undefined` when the session's worktree survived.
 */
export function sessionWorktreeRemoved(
	cwd: string,
	removedPaths: readonly string[],
	entriesBefore: readonly WtListEntry[],
	{ operationCwd = cwd, windows = process.platform === "win32" } = {},
): SessionWorktreeRemoval | undefined {
	const current =
		normalizePath(cwd, windows) === normalizePath(operationCwd, windows)
			? entriesBefore.find((e): e is WtWorktreeEntry => e.kind === "worktree" && e.is_current)
			: undefined;
	const hit = removedPaths.some(
		removed =>
			isSameOrInside(cwd, removed, windows) ||
			(current !== undefined && normalizePath(current.path, windows) === normalizePath(removed, windows)),
	);
	if (!hit) return undefined;
	const main = entriesBefore.find((e): e is WtWorktreeEntry => e.kind === "worktree" && e.is_main);
	return main && !removedPaths.some(r => normalizePath(r, windows) === normalizePath(main.path, windows))
		? { mainPath: main.path }
		: {};
}

/**
 * Paths of the worktrees a merge removed: the worktree of the landed branch (`result.branch`) from the pre-merge
 * list. Without a usable list, a merge of the command's current worktree (`branch` unset or `@`) removed the
 * operation directory.
 */
export function mergeRemovedPaths(
	result: WtMergeResult,
	requestedBranch: string | undefined,
	operationCwd: string,
	entriesBefore: readonly WtListEntry[],
): string[] {
	if (!result.removed) return [];
	const landed = entriesBefore.filter(
		(e): e is WtWorktreeEntry => e.kind === "worktree" && e.branch !== "" && e.branch === result.branch,
	);
	if (landed.length > 0) return landed.map(e => e.path);
	return requestedBranch === undefined || requestedBranch === "@" ? [operationCwd] : [];
}

/** First line of the user-facing notice when the session's worktree was removed. */
export const SESSION_WORKTREE_REMOVED = "This session's worktree was removed, so its directory no longer exists.";

/**
 * User notice for a removed session worktree. With the main worktree's path it carries the literal `/move <path>`
 * (pre-filled in the editor when `prefilled`); without one it says to `/move` to another worktree.
 */
export function formatSessionRemovedNotice(removal: SessionWorktreeRemoval, prefilled = false): string {
	if (removal.mainPath === undefined) {
		return `${SESSION_WORKTREE_REMOVED}\nRun /move <path> with another worktree's path (/wt-manage list shows them).`;
	}
	return `${SESSION_WORKTREE_REMOVED}\n${moveInstruction(removal.mainPath, prefilled, "continue in the main worktree")}`;
}

/** Tool-result hint (for the LLM) when the session's worktree was removed. */
export function sessionRemovedToolHint(removal: SessionWorktreeRemoval): string {
	return removal.mainPath === undefined
		? "The worktree this session runs in was removed; its directory no longer exists. Tell the user to run " +
				"`/move <path>` to another worktree (action list shows their paths)."
		: "The worktree this session runs in was removed; its directory no longer exists. Tell the user to run " +
				`\`/move ${removal.mainPath}\` to continue in the main worktree.`;
}

// ─────────────────────────────────────── completion ───────────────────────────────────────

export const WT_MANAGE_SUBCOMMANDS = [...(Object.keys(WT_MANAGE_USAGE) as WtManageSubcommand[]), "help"] as const;

export interface WtManageCompletion {
	label: string;
	value: string;
	description?: string;
}

function branchCompletions(
	head: string,
	partial: string,
	entries: readonly WtListEntry[],
	exclude: ReadonlySet<string> = new Set(),
): WtManageCompletion[] | null {
	const items = entries
		.filter(e => e.branch !== "" && e.branch.startsWith(partial) && !exclude.has(e.branch))
		.map(e => {
			const description = [e.symbols, e.is_current ? "current" : ""].filter(Boolean).join(" ");
			const item: WtManageCompletion = { label: e.branch, value: `${head}${e.branch} ` };
			if (description) item.description = description;
			return item;
		});
	return items.length > 0 ? items : null;
}

/**
 * Tab completion for `/wt-manage`. `argumentText` is the whole argument text, and each `value` replaces all of it.
 * Completes subcommands, the subcommand's `--flags` (not yet typed), branch names after `--base`/`--target`/`--branch`,
 * and the branch positional of switch/diff/merge (and every positional of remove, minus those already listed).
 * Branch names come from `entries` (the cached `wt list`: worktrees only); `remove` leaves out the main worktree and
 * the current one. Leading whitespace is kept in every value.
 */
export function wtManageCompletions(
	argumentText: string,
	entries: readonly WtListEntry[],
): WtManageCompletion[] | null {
	const leading = /^\s*/.exec(argumentText)?.[0] ?? "";
	const typedSub = argumentText.slice(leading.length);
	if (!/\s/.test(typedSub)) {
		const items = WT_MANAGE_SUBCOMMANDS.filter(sub => sub.startsWith(typedSub)).map(sub => ({
			label: sub,
			value: `${leading}${sub}`,
			description: sub === "help" ? "Show usage" : WT_MANAGE_DESCRIPTIONS[sub],
		}));
		return items.length > 0 ? items : null;
	}
	const lastSpace = Math.max(argumentText.lastIndexOf(" "), argumentText.lastIndexOf("\t"));
	const head = argumentText.slice(0, lastSpace + 1);
	const partial = argumentText.slice(lastSpace + 1);
	const [sub, ...typed] = head.trim().split(/\s+/);
	if (!isWtManageSubcommand(sub)) return null;
	const valueFlags = WT_MANAGE_VALUE_FLAGS[sub];

	if (partial.startsWith("-")) {
		const used = new Set(typed.filter(t => t.startsWith("--")).map(t => t.slice(2).split("=", 1)[0]));
		const items = [...WT_MANAGE_FLAGS[sub], ...valueFlags]
			.filter(flag => !used.has(flag) && `--${flag}`.startsWith(partial))
			.map(flag => ({ label: `--${flag}`, value: `${head}--${flag} ` }));
		return items.length > 0 ? items : null;
	}

	const previous = typed.at(-1);
	if (previous?.startsWith("--")) {
		const flag = previous.slice(2);
		if (valueFlags.includes(flag)) {
			return BRANCH_VALUE_FLAGS.has(flag) ? branchCompletions(head, partial, entries) : null;
		}
	}

	// Positionals typed so far: tokens that are neither flags nor the value of a value flag.
	const positionals: string[] = [];
	for (let i = 0; i < typed.length; i++) {
		const token = typed[i] as string;
		if (token.startsWith("--")) {
			if (!token.includes("=") && valueFlags.includes(token.slice(2))) i++;
			continue;
		}
		positionals.push(token);
	}
	if (sub === "remove") {
		const keep = entries.filter(e => e.is_main || e.is_current).map(e => e.branch);
		return branchCompletions(head, partial, entries, new Set([...positionals, ...keep]));
	}
	if ((sub === "switch" || sub === "diff" || sub === "merge") && positionals.length === 0) {
		return branchCompletions(head, partial, entries);
	}
	return null;
}

// ─────────────────────────────────────── picker ───────────────────────────────────────

function basename(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/**
 * Select items for the picker: worktrees only, the current one first. The label is the branch; a duplicate or empty
 * (detached) branch gets ` (<path basename>)` so every label stays unique. Descriptions are unstyled.
 */
export function buildWorktreePickerItems(
	entries: readonly WtListEntry[],
	now = Date.now(),
): { items: ExtensionUISelectOption[]; byLabel: Map<string, WtWorktreeEntry> } {
	const worktrees = entries.filter((e): e is WtWorktreeEntry => e.kind === "worktree");
	const ordered = [...worktrees.filter(e => e.is_current), ...worktrees.filter(e => !e.is_current)];
	const counts = new Map<string, number>();
	for (const e of ordered) counts.set(e.branch, (counts.get(e.branch) ?? 0) + 1);
	const items: ExtensionUISelectOption[] = [];
	const byLabel = new Map<string, WtWorktreeEntry>();
	for (const entry of ordered) {
		const ambiguous = entry.branch === "" || (counts.get(entry.branch) ?? 0) > 1;
		let label = ambiguous ? `${branchLabel(entry)} (${basename(entry.path)})` : entry.branch;
		for (let n = 2; byLabel.has(label); n++) label = `${label} #${n}`;
		const description = [
			entry.symbols,
			formatSync(entry),
			formatUpstream(entry),
			formatAge(entry.commit.timestamp, now),
			entry.path,
		]
			.filter(Boolean)
			.join("  ");
		items.push({ label, description });
		byLabel.set(label, entry);
	}
	return { items, byLabel };
}

export type PickerAction = WorktreeAction;

export const PICKER_ACTION_LABELS: Record<PickerAction, string> = {
	move: "Move session here",
	diff: "Show diff",
	merge: "Merge into",
	remove: "Remove worktree",
};

/** The actions offered for `entry`, with their select items. */
function pickerActions(
	entry: WtWorktreeEntry,
	defaultBranch?: string,
): { action: PickerAction; item: ExtensionUISelectOption }[] {
	const target = defaultBranch ?? "default branch";
	const items: Record<PickerAction, ExtensionUISelectOption> = {
		move: { label: PICKER_ACTION_LABELS.move, description: `/move ${entry.path}` },
		diff: { label: PICKER_ACTION_LABELS.diff, description: `diffstat vs ${target}` },
		merge: {
			label: `${PICKER_ACTION_LABELS.merge} ${target}`,
			description: "squash, rebase, fast-forward, then remove the worktree",
		},
		remove: { label: PICKER_ACTION_LABELS.remove, description: "branch deleted only if merged" },
	};
	// The same rule the panel's Worktrees tab follows (panel.ts).
	return worktreeActions(entry).map(action => ({ action, item: items[action] }));
}

/** Action items for one worktree: no move or remove for the current one, no merge or remove for the main one. */
export function buildPickerActionItems(entry: WtWorktreeEntry, defaultBranch?: string): ExtensionUISelectOption[] {
	return pickerActions(entry, defaultBranch).map(a => a.item);
}

export type PickerResult = WtManageCommand | { kind: "prefill"; text: string };

/** The command a picker action runs. `move` is a prefill of `/move <path>`; nothing passes --force flags. */
export function pickerCommand(entry: WtWorktreeEntry, action: PickerAction): PickerResult {
	switch (action) {
		case "move":
			return { kind: "prefill", text: `/move ${entry.path}` };
		case "diff":
			return { kind: "diff", branch: entry.branch, patch: false };
		case "merge":
			return { kind: "merge", branch: entry.branch, noSquash: false, noRemove: false };
		case "remove":
			return { kind: "remove", branches: [entry.branch], force: false, forceDelete: false, keepBranch: false };
	}
}

/** Refusal shown when the picker is asked to remove the worktree this session runs in. */
export const PICKER_REFUSE_CURRENT =
	"Refusing to remove the worktree this session is running in; /move to another worktree first.";

/**
 * Pick a worktree, then an action. Merge and remove ask for confirmation (merge rewrites the default branch).
 * Cancelling at any step returns `undefined`, and nothing happens.
 */
export async function runWorktreePicker(
	ui: Pick<ExtensionUIContext, "select" | "confirm">,
	entries: readonly WtListEntry[],
	now = Date.now(),
): Promise<PickerResult | undefined> {
	const { items, byLabel } = buildWorktreePickerItems(entries, now);
	if (items.length === 0) return undefined;
	const choice = await ui.select("Worktrees", items);
	const entry = choice === undefined ? undefined : byLabel.get(choice);
	if (!entry || choice === undefined) return undefined;

	const defaultBranch = entries.find(e => e.is_main)?.branch;
	const actions = pickerActions(entry, defaultBranch);
	if (actions.length === 0) return undefined;
	const title = entry.is_current ? `Worktree '${choice}' (this session)` : `Worktree '${choice}'`;
	const actionChoice = await ui.select(
		title,
		actions.map(a => a.item),
	);
	const action = actions.find(a => a.item.label === actionChoice)?.action;
	if (!action) return undefined;
	return confirmPickerAction(ui, entry, action, defaultBranch);
}

/**
 * The command for `action` on `entry`, after the confirmation merge and remove ask for (merge rewrites the default
 * branch). Undefined when the user says no. Removing the session's own worktree is refused. The picker and the
 * panel's Worktrees tab both end here.
 */
export async function confirmPickerAction(
	ui: Pick<ExtensionUIContext, "confirm">,
	entry: WtWorktreeEntry,
	action: PickerAction,
	defaultBranch?: string,
): Promise<PickerResult | undefined> {
	if (action === "remove") {
		if (entry.is_current) return { kind: "usage", message: PICKER_REFUSE_CURRENT };
		const ok = await ui.confirm(
			"Remove worktree?",
			`Remove '${entry.branch}' at ${entry.path}? Its branch is deleted if merged.`,
		);
		if (!ok) return undefined;
	}
	if (action === "merge") {
		const target = defaultBranch ?? "the default branch";
		const ok = await ui.confirm(
			"Merge worktree?",
			`Merge '${entry.branch}' into '${target}'? This squashes, rebases and fast-forwards '${target}', then removes the worktree.`,
		);
		if (!ok) return undefined;
	}
	return pickerCommand(entry, action);
}

// ─────────────────────────────────────── tool text ───────────────────────────────────────

/** Note on a dry run that lists the session's own worktree (`kind: "current"`), for the LLM. */
export const PRUNE_CURRENT_TOOL_NOTE =
	'The entry with kind "current" is the worktree this session runs in: apply: true will refuse until the user ' +
	"runs /move <path> to another worktree.";

/** Sentence(s) appended to a prune result for the LLM. */
export function pruneNote(result: WtPruneResult): string {
	const count = result.entries.length;
	if (result.applied) {
		return count > 0
			? "Applied: removed the worktrees listed above. Merged worktrees that are dirty or newer than the minimum age " +
					"are skipped and may remain."
			: "Applied: nothing was removed (merged worktrees that are dirty or newer than the minimum age are skipped).";
	}
	if (count === 0) return "Dry run (preview): nothing would be removed.";
	const note =
		"Dry run (preview): nothing was removed. Show the user this list; call again with apply: true to remove.";
	return pruneIncludesCurrent(result) ? `${note} ${PRUNE_CURRENT_TOOL_NOTE}` : note;
}

export const HOOKS_APPROVAL_NOTE =
	"Some hooks need approval and the user cannot be asked from here: the USER must run `git-wt config approvals add` " +
	"in this repo. Do not bypass approval or work around it.";

export const APPROVAL_DECLINED_NOTE =
	"The user was shown this repo's worktrunk commands and declined to approve them. Stop and tell the user; do not " +
	"retry, bypass approval or work around it.";

export const WORKTRUNK_TOOL_DESCRIPTION =
	"Manage git worktrees via worktrunk (wt/git-wt). Use `repo` with any action to target a repository directory " +
	"(absolute or relative to the session; omit it to use the session directory). Actions: list; switch (optionally " +
	"create); merge (`branch` = the branch to land, default the current worktree's; `target` = where it lands, " +
	"default the default branch, so " +
	'"merge feature-x" lands feature-x, it does not merge into it); remove; diff (a branch\'s changes vs `target`, a ' +
	"diffstat by default, `stat: false` for the patch); prune (removes merged worktrees; a dry run unless `apply: " +
	"true`, so show the user the preview first); hooks (lists project/user hooks and which need approval, and asks the " +
	"user to approve those: run it in the same repo before switch with create, merge or remove so approval problems " +
	"surface before acting). Never " +
	"relocates the session: report the path and tell the user to run /move <path>. Never approves hooks on its own: " +
	"when the user is at the interactive UI, an action blocked on hook approval shows them the commands and asks. On " +
	"an approval error (declined, or no UI), stop and tell the user to run `git-wt config approvals add` in that repo; " +
	"do not retry or work around it.";

export const APPROVAL_CONFIRM_TITLE = "Approve project commands?";

/** Each command under its label, verbatim. */
function commandLines(commands: readonly PendingCommand[]): string[] {
	return commands.flatMap(c => [`${c.label}:`, ...c.command.split("\n").map(line => `  ${line}`)]);
}

/**
 * Confirm-dialog text: the project and every command `wt config approvals add` would store, verbatim. `retries`: an
 * action is waiting for the answer.
 */
export function approvalConfirmMessage(pending: PendingApproval, retries = true): string {
	return [
		`${pending.project} (${pending.cwd}) defines commands worktrunk runs only once you approve them:`,
		"",
		...commandLines(pending.commands),
		"",
		"Yes runs `wt config approvals add` for this project (remembered until a command changes)" +
			(retries ? " and retries the action. No cancels it." : ". No approves nothing."),
	].join("\n");
}

/**
 * The hook-approval prompt for `reach` (a command context, or a tool call's user reach); undefined without the UI, so
 * an approval error then stands.
 */
export function hookApprovalConfirm(
	reach: { hasUI?: boolean; ui?: Pick<ExtensionUIContext, "confirm"> },
	signal?: AbortSignal,
	retries = true,
): ConfirmApproval | undefined {
	const ui = reach.hasUI ? reach.ui : undefined;
	if (!ui) return undefined;
	return pending => ui.confirm(APPROVAL_CONFIRM_TITLE, approvalConfirmMessage(pending, retries), { signal });
}

/** Error for `/wt-manage approve` where the dialog cannot be shown. */
export const APPROVE_NEEDS_UI =
	"Approving commands here needs the interactive UI, and does not work on Windows. Run `git-wt config approvals add` " +
	"in the repository instead.";

export const KEEP_APPROVED = "Keep approved";
export const WITHDRAW_APPROVAL = "Withdraw approval";

/**
 * `/wt-manage approve`: show the commands of the repository at `cwd` that wait for approval and approve them on yes.
 * With none waiting, show the approved ones, which the user may keep (also by cancelling) or withdraw.
 */
export async function runApprove(ctx: {
	cwd: string;
	hasUI: boolean;
	ui: Pick<ExtensionUIContext, "confirm" | "select" | "notify">;
}): Promise<void> {
	const { cwd, ui } = ctx;
	const confirm = hookApprovalConfirm(ctx, undefined, false);
	if (!confirm || !CAN_APPROVE) {
		ui.notify(APPROVE_NEEDS_UI, "error");
		return;
	}
	const commands = await listProjectCommands({ cwd });
	if (commands?.length === 0) {
		ui.notify("This repository has no commands to approve.", "info");
		return;
	}
	if (!commands?.every(c => c.approved)) {
		const outcome = await approveProjectCommands(confirm, { cwd });
		ui.notify(
			{
				approved: "Approved. Worktrunk runs these commands without asking until one changes.",
				declined: "Nothing was approved.",
				none_pending: "No commands are waiting for approval.",
			}[outcome],
			"info",
		);
		return;
	}
	const choice = await ui.select(
		[
			"Keep these commands approved?",
			`Worktrunk runs these commands of ${cwd} without asking:`,
			"",
			...commandLines(commands),
		].join("\n"),
		[KEEP_APPROVED, WITHDRAW_APPROVAL],
	);
	if (choice !== WITHDRAW_APPROVAL) return;
	await withdrawApprovals({ cwd });
	ui.notify("Approval withdrawn. Worktrunk asks again before it runs these commands.", "info");
}

/** Starts what `askAboutBlockedShell` adds to a result, which also marks the result as dealt with. */
const SHELL_NOTE = "[worktrunk extension]";
/** `cd <dir>` and `-C <dir>` in a shell command (or in code that holds one), the directory quoted or not. */
const SHELL_DIR = /(?:^|[\s;&|("'`])(cd|-C)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)"'`]+))/g;

/**
 * The existing directories a shell command that started in `cwd` may have run worktrunk in, likeliest first: those it
 * names, then `ranIn` (where omp says it ran), then `cwd`.
 */
export async function shellDirs(command: string, cwd: string, ranIn?: string): Promise<string[]> {
	const named: string[] = [];
	let current = cwd;
	for (const [, verb, ...paths] of command.matchAll(SHELL_DIR)) {
		const path = paths.find(p => p !== undefined) as string;
		const dir = resolve(current, path.replace(/^~(?=\/|$)/, homedir()));
		named.unshift(dir);
		if (verb === "cd") current = dir;
	}
	const dirs = [...new Set([...named, ...(ranIn ? [resolve(cwd, ranIn)] : []), cwd])];
	const exists = await Promise.all(
		dirs.map(dir =>
			stat(dir).then(
				s => s.isDirectory(),
				() => false,
			),
		),
	);
	return dirs.filter((_, i) => exists[i]);
}

/**
 * `tool_result`: when a shell run of the assistant (`bash`, or a shell call in `eval`) holds worktrunk's refusal to run
 * unapproved commands, show the user those commands at once, and tell the assistant what they chose. The run is not
 * repeated here: it may have done other things. Only in the TUI; elsewhere worktrunk's error stands.
 */
export async function askAboutBlockedShell(
	event: {
		toolName: string;
		input: Record<string, unknown>;
		content: readonly { type: string; text?: string }[];
		details?: unknown;
	},
	ctx: { cwd: string; hasUI: boolean; mode: ExtensionContext["mode"]; ui: Pick<ExtensionUIContext, "confirm"> },
): Promise<string | undefined> {
	if (event.toolName !== "bash" && event.toolName !== "eval") return undefined;
	const text = event.content.map(part => part.text ?? "").join("\n");
	const projects = blockedProjects(text);
	// An `eval` cell can print the result of a `bash` call this already asked about.
	if (projects.length === 0 || text.includes(SHELL_NOTE)) return undefined;
	const confirm = ctx.mode === "tui" && CAN_APPROVE ? hookApprovalConfirm(ctx, undefined, false) : undefined;
	if (!confirm) return undefined;
	const command = event.input.command ?? event.input.code;
	const ranIn = (event.details as { cwd?: unknown } | undefined)?.cwd;
	const dirs = await shellDirs(
		typeof command === "string" ? command : "",
		ctx.cwd,
		typeof ranIn === "string" ? ranIn : undefined,
	);
	const notes: string[] = [];
	for (const project of projects) {
		try {
			const answer = await approveBlockedProject(project, dirs, confirm);
			notes.push(
				!answer
					? `No commands of ${project} wait for approval in the directories this run names. If it was blocked, call ` +
							'the worktrunk tool with action "hooks" and `repo` set to that repository: it asks the user. Do not ' +
							"bypass approval."
					: answer.outcome === "approved"
						? `The user read and approved the worktrunk commands of ${answer.cwd}. Run what was blocked again.`
						: `${answer.cwd}: ${APPROVAL_DECLINED_NOTE}`,
			);
		} catch (err) {
			notes.push(`Approving the worktrunk commands of ${project} failed: ${errorMessage(err)}`);
		}
	}
	return notes.map(note => `${SHELL_NOTE} ${note}`).join("\n");
}

/**
 * The widget's state for `cwd`: the worktrees `wt list` gives, or the error it fails with (wt missing, a timeout,
 * output it cannot read). Undefined outside a git repository, where the widget has nothing to show. Never throws.
 */
export async function loadWidgetState(cwd: string, timeoutMs = 8_000): Promise<WidgetState | undefined> {
	try {
		return { kind: "entries", entries: await listWorktrees({ cwd, timeoutMs }) };
	} catch (err) {
		return isNotGitRepositoryError(err) ? undefined : { kind: "error", message: errorMessage(err) };
	}
}

/** worktrunk's `--version` line (`wt v0.85.1`), or undefined when it is not installed or does not answer. */
export async function worktrunkVersion(cwd: string): Promise<string | undefined> {
	try {
		const { stdout } = await runWt(["--version"], { cwd, timeoutMs: 5_000 });
		return stdout.trim().split(/\r?\n/, 1)[0] || undefined;
	} catch {
		return undefined;
	}
}

/** The live theme's glyphs where omp has a theme (the TUI), none elsewhere. */
export function glyphsOf(ctx: ExtensionContext): Glyphs {
	try {
		const symbols = (ctx.ui as { theme?: { symbols?: { symbol(key: string): string } } }).theme?.symbols;
		return symbols ? key => (key === "ellipsis" ? "…" : symbols.symbol(key)) : noGlyphs;
	} catch {
		return noGlyphs;
	}
}

/** The `/wt-manage` and `/wt-ui` help together, for the panel's Help tab. */
export const PANEL_HELP = `${WT_MANAGE_HELP}\n\n${WT_UI_HELP}`;

export default function worktrunkExtension(pi: ExtensionAPI): void {
	pi.setLabel("Worktrunk");
	const z = pi.zod;
	/** Undefined until the first `wt list` comes back, and outside a git repository: the widget is hidden then. */
	let widgetState: WidgetState | undefined;
	let settings: WidgetSettings = { ...DEFAULT_WIDGET_SETTINGS };
	const latestWins = createLatestWins();
	const widgetSeat = createWidgetSeat(placement =>
		pi.events.emit(WIDGET_PLACED_CHANNEL, { key: WIDGET_KEY, placement }),
	);
	const widget = createWidget();
	/** Where the TUI box is mounted (the box then only takes new views), or undefined while it is not. */
	let mounted: { ctx: ExtensionContext; placement: WidgetPlacement } | undefined;
	/** The status line last set, so an unchanged one is not set again. */
	let shownStatus: string | undefined;
	try {
		pi.registerMessageRenderer?.(MESSAGE_TYPE, message => renderOutputMessage(message.details));
	} catch {
		// Without a renderer omp draws a report's plain text.
	}

	function setStatus(ctx: ExtensionContext, text: string | undefined): void {
		if (text === shownStatus) return;
		shownStatus = text;
		ctx.ui.setStatus(STATUS_KEY, text);
	}

	function hideWidget(ctx: ExtensionContext): void {
		ctx.ui.setWidget(WIDGET_KEY, undefined);
		widgetSeat.seat(undefined);
		mounted = undefined;
	}

	/**
	 * Re-run on every settings or state change. `full` and `compact` draw omp's rounded box (plain lines where omp has
	 * no TUI); `minimal` is a status line alone; `off`, or no state yet (outside a git repository), draws nothing.
	 */
	function applyWidget(ctx: ExtensionContext): void {
		try {
			const state = widgetState;
			if (settings.detail === "off" || !state) {
				setStatus(ctx, undefined);
				return hideWidget(ctx);
			}
			if (settings.detail === "minimal") {
				hideWidget(ctx);
				return setStatus(ctx, statusText(state, glyphsOf(ctx)));
			}
			setStatus(ctx, undefined);
			const detail: Exclude<WidgetLevel, "minimal"> = settings.detail;
			const below = settings.position === "below";
			const placement: WidgetPlacement = below ? "belowEditor" : "aboveEditor";
			if (ctx.mode !== "tui") {
				mounted = undefined;
				ctx.ui.setWidget(WIDGET_KEY, widgetLines(state, detail, { glyphs: glyphsOf(ctx) }), { placement });
				widgetSeat.seat(placement);
				return;
			}
			widget.update({ state, detail, gap: below });
			if (mounted?.ctx !== ctx || mounted.placement !== placement) {
				// A box that changes sides is removed first, or omp would keep it where it was.
				if (mounted) ctx.ui.setWidget(WIDGET_KEY, undefined);
				ctx.ui.setWidget(WIDGET_KEY, () => widget.factory(), { placement });
				mounted = { ctx, placement };
				widgetSeat.seat(undefined);
			}
			widgetSeat.seat(placement);
		} catch {
			// The box and the status line are decorative: never let them break a handler.
		}
	}

	/** The settings as `/wt-ui` changes them: each change is kept, saved and drawn in `ctx`'s widget. */
	function widgetSettingsStore(ctx: ExtensionContext): WidgetSettingsStore {
		return {
			get: () => settings,
			async update(next) {
				settings = next;
				await saveWidgetSettings(settings);
				applyWidget(ctx);
			},
			file: homeRelative(defaultSettingsPath()),
		};
	}

	function applyState(ctx: ExtensionContext): (state: WidgetState | undefined) => void {
		return state => {
			widgetState = state;
			applyWidget(ctx);
		};
	}

	async function refreshStatus(ctx: ExtensionContext): Promise<void> {
		await latestWins(() => loadWidgetState(ctx.cwd), applyState(ctx));
	}

	/**
	 * `wt list` taken before a merge/remove, to tell afterwards whether the session's worktree went and where the main
	 * worktree is. A failure gives `[]` (the action itself still runs and reports its own errors).
	 */
	async function listBeforeRemoval(cwd: string, signal?: AbortSignal): Promise<WtListEntry[]> {
		try {
			return await listWorktrees({ cwd, signal, timeoutMs: 8_000 });
		} catch {
			return [];
		}
	}

	// omp awaits extension handlers for these events (session_start before the session is ready, turn_end before the
	// next turn), so `wt list` runs detached instead of holding the session up; its failures become the widget's state.
	pi.on("session_start", async (_event, ctx) => {
		widgetSeat.seat(undefined);
		mounted = undefined;
		shownStatus = undefined;
		settings = await loadWidgetSettings();
		void refreshStatus(ctx);
	});
	// The host drops every widget on /new and /resume.
	pi.on("session_switch", (_event, ctx) => {
		widgetSeat.seat(undefined);
		mounted = undefined;
		shownStatus = undefined;
		void refreshStatus(ctx);
	});
	pi.on("turn_end", (_event, ctx) => {
		void refreshStatus(ctx);
	});
	// omp stops a handler after 30 seconds, but not while its dialog is open.
	pi.on("tool_result", async (event, ctx) => {
		const note = await askAboutBlockedShell(event, ctx);
		return note === undefined ? undefined : { content: [...event.content, { type: "text", text: note }] };
	});

	const worktrunkToolParams = z.object({
		action: z.enum(["list", "switch", "merge", "remove", "diff", "prune", "hooks"]),
		repo: z
			.string()
			.optional()
			.describe(
				"Repository directory (absolute or relative to the session directory); default the session directory",
			),
		branch: z
			.string()
			.optional()
			.describe(
				"switch: branch to switch to/create. merge: the branch to land (its worktree); default the current " +
					"worktree. diff: the worktree to inspect; default the current worktree. remove: one branch to remove",
			),
		target: z.string().optional().describe("merge/diff: target branch; default the default branch"),
		stat: z.boolean().optional().describe("diff: true (default) = diffstat only; false = full patch"),
		apply: z
			.boolean()
			.optional()
			.describe("prune: false (default) = dry run listing what would go; true = actually remove"),
		minAge: z
			.string()
			.optional()
			.describe("prune: only worktrees older than this (worktrunk duration, e.g. 7d; worktrunk's default is 1h)"),
		branches: z.array(z.string()).optional().describe("Branch names for remove (multiple)"),
		create: z.boolean().optional().describe("switch: create the branch/worktree if it doesn't exist"),
		base: z.string().optional().describe("switch --create: base branch (defaults to the default branch)"),
		includeBranches: z.boolean().optional().describe("list: include branches without worktrees"),
		includeRemotes: z.boolean().optional().describe("list: include remote branches"),
		noSquash: z.boolean().optional().describe("merge: preserve individual commits instead of squashing"),
		noRemove: z.boolean().optional().describe("merge: keep the worktree after merging"),
		force: z.boolean().optional().describe("remove: remove even with untracked files"),
		forceDeleteBranch: z.boolean().optional().describe("remove: delete the branch even if unmerged"),
		keepBranch: z.boolean().optional().describe("remove: keep the branch after removing the worktree"),
	});

	pi.registerTool({
		name: "worktrunk",
		label: "Worktrunk",
		description: WORKTRUNK_TOOL_DESCRIPTION,
		parameters: worktrunkToolParams,
		loadMode: "essential",
		renderCall: (args, _options, theme) => renderWorktrunkCall(args, theme),
		renderResult: (result, _options, theme) =>
			renderWorktrunkResult(result.details as WorktrunkToolDetails | undefined, theme),
		async execute(_toolCallId, params: Static<typeof worktrunkToolParams>, signal, _onUpdate, ctx) {
			// The tool call's own user reach: it can lack a UI the extension context has (plain RPC mode). Its `ui` is an
			// ExtensionUIContext via pi-coding-agent's module augmentation of AgentToolContext, which is not in our type graph.
			const reach = ctx.toolContext;
			const user = reach ? { hasUI: reach.hasUI === true, ui: reach.ui as ExtensionUIContext | undefined } : ctx;
			const confirm = hookApprovalConfirm(user, signal);
			try {
				if (params.repo === "") throw new Error("repo must be a non-empty directory path");
				const cwd = params.repo === undefined ? ctx.cwd : resolve(ctx.cwd, params.repo);
				// Worktrunk reports canonical worktree paths. Keep the session path separate from the target, even when
				// the session directory no longer exists and an explicit target is the only way to run an action.
				const sessionDirectory = () => (cwd === ctx.cwd ? ctx.cwd : realpath(ctx.cwd).catch(() => ctx.cwd));
				switch (params.action) {
					case "list": {
						const entries: WtListEntry[] = await listWorktrees({
							cwd,
							signal,
							branches: params.includeBranches,
							remotes: params.includeRemotes,
						});
						const summary = summarizeEntries(entries).map(s => JSON.stringify(s));
						return {
							content: [{ type: "text", text: summary.length > 0 ? summary.join("\n") : "(no worktrees)" }],
							details: { action: "list", entries } satisfies WorktrunkToolDetails,
						};
					}
					case "switch": {
						const branch = params.branch;
						if (!branch) throw new Error("switch requires `branch`");
						const result = await withHookApproval(
							() => switchWorktree(branch, { cwd, signal, create: params.create, base: params.base }),
							confirm,
							{ signal },
						);
						const needsMove =
							cwd === ctx.cwd
								? result.action !== "already_at"
								: !isSameOrInside(await sessionDirectory(), result.path);
						const hint = needsMove
							? `The session's own cwd was not changed. Run \`/move ${result.path}\` to relocate this session there.`
							: "The session is already in this worktree.";
						return {
							content: [{ type: "text", text: `${JSON.stringify(result, null, 2)}\n\n${hint}` }],
							details: { action: "switch", result, needsMove } satisfies WorktrunkToolDetails,
						};
					}
					case "merge": {
						const sessionCwd = await sessionDirectory();
						const before = await listBeforeRemoval(cwd, signal);
						const result = await withHookApproval(
							() =>
								mergeBranch(params.target, {
									cwd,
									signal,
									branch: params.branch,
									noSquash: params.noSquash,
									noRemove: params.noRemove,
								}),
							confirm,
							{ signal },
						);
						const removal = sessionWorktreeRemoved(
							sessionCwd,
							mergeRemovedPaths(result, params.branch, cwd, before),
							before,
							{ operationCwd: cwd },
						);
						const hint = removal ? `\n\n${sessionRemovedToolHint(removal)}` : "";
						return {
							content: [{ type: "text", text: `${JSON.stringify(result, null, 2)}${hint}` }],
							details: { action: "merge", result } satisfies WorktrunkToolDetails,
						};
					}
					case "remove": {
						const branches = params.branches ?? (params.branch ? [params.branch] : []);
						const sessionCwd = await sessionDirectory();
						const before = await listBeforeRemoval(cwd, signal);
						const removed = await withHookApproval(
							() =>
								removeWorktrees(branches, {
									cwd,
									signal,
									force: params.force,
									forceDeleteBranch: params.forceDeleteBranch,
									keepBranch: params.keepBranch,
								}),
							confirm,
							{ signal },
						);
						const removal = sessionWorktreeRemoved(
							sessionCwd,
							removed.flatMap(r => r.path ?? []),
							before,
							{ operationCwd: cwd },
						);
						const hint = removal ? `\n\n${sessionRemovedToolHint(removal)}` : "";
						return {
							content: [{ type: "text", text: `${JSON.stringify(removed, null, 2)}${hint}` }],
							details: { action: "remove", removed } satisfies WorktrunkToolDetails,
						};
					}
					case "diff": {
						const result = await diffWorktree({
							cwd,
							signal,
							branch: params.branch,
							target: params.target,
							stat: params.stat ?? true,
						});
						let text = result.text.trim() === "" ? "(no changes)" : result.text;
						if (result.truncated) {
							text += `\n(truncated: the diff exceeded ${MAX_DIFF_CHARS} characters; use stat: true for the diffstat)`;
						}
						return {
							content: [{ type: "text", text }],
							details: { action: "diff", result } satisfies WorktrunkToolDetails,
						};
					}
					case "prune": {
						const sessionCwd = cwd === ctx.cwd ? undefined : await sessionDirectory();
						const result = await withHookApproval(
							() => pruneWorktrees({ cwd, sessionCwd, signal, apply: params.apply, minAge: params.minAge }),
							confirm,
							{ signal },
						);
						const note = pruneNote(result);
						return {
							content: [{ type: "text", text: `${JSON.stringify(result, null, 2)}\n\n${note}` }],
							details: { action: "prune", result } satisfies WorktrunkToolDetails,
						};
					}
					case "hooks": {
						// WtHookInfo never carries command bodies, so nothing from the repo's hook scripts reaches the model.
						let hooks = await showHooks({ cwd, signal });
						let note = "";
						if (hooks.some(h => h.requiresApproval)) {
							const ask = CAN_APPROVE ? hookApprovalConfirm(user, signal, false) : undefined;
							if (!ask) note = `\n\n${HOOKS_APPROVAL_NOTE}`;
							else if ((await approveProjectCommands(ask, { cwd, signal })) === "declined") {
								note = `\n\n${APPROVAL_DECLINED_NOTE}`;
							} else hooks = await showHooks({ cwd, signal });
						}
						return {
							content: [{ type: "text", text: `${JSON.stringify(hooks, null, 2)}${note}` }],
							details: { action: "hooks", hooks } satisfies WorktrunkToolDetails,
						};
					}
				}
			} catch (err) {
				const message = errorMessage(err);
				return {
					content: [{ type: "text", text: `wt error: ${message}` }],
					details: { action: "error", error: message } satisfies WorktrunkToolDetails,
				};
			}
		},
	});

	/**
	 * Notify `text`; when the session's worktree was removed, add the `/move` notice, pre-filling `/move <main path>`
	 * in an empty editor (and saying so only when that happened).
	 */
	function notifyAfterRemoval(
		ctx: ExtensionCommandContext,
		text: string,
		removal: SessionWorktreeRemoval | undefined,
	): void {
		if (!removal) {
			ctx.ui.notify(text, "info");
			return;
		}
		const prefilled = ctx.hasUI && removal.mainPath !== undefined && prefillMove(ctx.ui, removal.mainPath);
		ctx.ui.notify(`${text}\n${formatSessionRemovedNotice(removal, prefilled)}`, "warning");
	}

	/**
	 * A `/wt-manage` report: in the TUI a card in the transcript (kept out of the model's context), elsewhere the same
	 * text as a notification.
	 */
	function report(
		ctx: ExtensionCommandContext,
		text: string,
		details: ReportDetails,
		level: "info" | "warning" = "info",
	): void {
		if (ctx.mode === "tui") {
			try {
				pi.sendMessage({
					customType: MESSAGE_TYPE,
					content: text,
					display: true,
					excludeFromContext: true,
					details,
				});
				return;
			} catch {
				// A host that cannot post the card still gets the notification.
			}
		}
		ctx.ui.notify(text, level);
	}

	/**
	 * Run one `/wt-manage` command; mutating ones refresh the widget afterwards and, when blocked on hook approval,
	 * ask the user to approve (interactive UI only).
	 */
	async function runWtManage(command: WtManageCommand, ctx: ExtensionCommandContext): Promise<void> {
		const confirm = hookApprovalConfirm(ctx);
		switch (command.kind) {
			case "usage":
				ctx.ui.notify(command.message, "error");
				return;
			case "help":
				ctx.ui.notify(WT_MANAGE_HELP, "info");
				return;
			case "pick":
				await runPicker(command.explicit, ctx);
				return;
			case "list": {
				const entries = await listWorktrees({
					cwd: ctx.cwd,
					branches: command.branches,
					remotes: command.remotes,
				});
				const lines = renderWorktreeLines(entries, NOTIFY_WIDTH, undefined, {
					showPath: true,
					headerRule: false,
				});
				report(ctx, lines.join("\n"), { kind: "list", entries, at: Date.now() });
				return;
			}
			case "switch": {
				const result = await withHookApproval(
					() => switchWorktree(command.branch, { cwd: ctx.cwd, create: command.create, base: command.base }),
					confirm,
				);
				const prefilled = ctx.hasUI && result.action !== "already_at" && prefillMove(ctx.ui, result.path);
				ctx.ui.notify(formatSwitchNotification(result, prefilled), "info");
				await refreshStatus(ctx);
				return;
			}
			case "merge": {
				const before = await listBeforeRemoval(ctx.cwd);
				const result = await withHookApproval(
					() =>
						mergeBranch(command.target, {
							cwd: ctx.cwd,
							branch: command.branch,
							noSquash: command.noSquash,
							noRemove: command.noRemove,
						}),
					confirm,
				);
				const removal = sessionWorktreeRemoved(
					ctx.cwd,
					mergeRemovedPaths(result, command.branch, ctx.cwd, before),
					before,
				);
				notifyAfterRemoval(
					ctx,
					`Merged '${result.branch}' into '${result.target}' (removed: ${result.removed})`,
					removal,
				);
				await refreshStatus(ctx);
				return;
			}
			case "remove": {
				const before = await listBeforeRemoval(ctx.cwd);
				const result = await withHookApproval(
					() =>
						removeWorktrees(command.branches, {
							cwd: ctx.cwd,
							force: command.force,
							forceDeleteBranch: command.forceDelete,
							keepBranch: command.keepBranch,
						}),
					confirm,
				);
				const removal = sessionWorktreeRemoved(
					ctx.cwd,
					result.flatMap(r => r.path ?? []),
					before,
				);
				notifyAfterRemoval(
					ctx,
					result.map(r => `Removed '${branchLabel(r)}' (branch deleted: ${r.branch_deleted})`).join("\n"),
					removal,
				);
				await refreshStatus(ctx);
				return;
			}
			case "diff": {
				const result = await diffWorktree({
					cwd: ctx.cwd,
					branch: command.branch,
					target: command.target,
					stat: !command.patch,
				});
				report(ctx, renderDiffLines(result, undefined, { maxRows: NOTIFY_DIFF_ROWS }).join("\n"), {
					kind: "diff",
					result,
				});
				return;
			}
			case "prune": {
				const result = await withHookApproval(
					() => pruneWorktrees({ cwd: ctx.cwd, apply: command.apply, minAge: command.minAge }),
					confirm,
				);
				const lines = renderPruneLines(result);
				if (!result.applied && result.entries.length > 0) {
					lines.push(
						pruneIncludesCurrent(result)
							? "After moving, run /wt-manage prune --apply to remove them."
							: "Run /wt-manage prune --apply to remove them.",
					);
				}
				report(ctx, lines.join("\n"), { kind: "prune", result });
				if (result.applied) await refreshStatus(ctx);
				return;
			}
			case "hooks": {
				let hooks = await showHooks({ cwd: ctx.cwd });
				if (confirm && CAN_APPROVE && hooks.some(h => h.requiresApproval)) {
					await runApprove(ctx);
					hooks = await showHooks({ cwd: ctx.cwd });
				}
				report(
					ctx,
					renderHooksLines(hooks).join("\n"),
					{ kind: "hooks", hooks },
					hooks.some(h => h.requiresApproval) ? "warning" : "info",
				);
				return;
			}
			case "approve":
				await runApprove(ctx);
				return;
			case "status": {
				const entries = await listWorktrees({ cwd: ctx.cwd });
				report(ctx, formatStatusLine(findCurrentEntry(entries)), { kind: "status", entries, at: Date.now() });
				return;
			}
		}
	}

	/**
	 * The worktrunk panel's Worktrees tab in the TUI; elsewhere the select picker. Without the UI, a bare `/wt-manage`
	 * shows help and `/wt-manage pick` an error.
	 */
	async function runPicker(explicit: boolean, ctx: ExtensionCommandContext): Promise<void> {
		if (!ctx.hasUI) {
			if (explicit) ctx.ui.notify(PICKER_NEEDS_UI, "error");
			else ctx.ui.notify(WT_MANAGE_HELP, "info");
			return;
		}
		if (ctx.mode === "tui" && (await openPanel(ctx, "worktrees"))) return;
		const entries = await listWorktrees({ cwd: ctx.cwd });
		await latestWins(async (): Promise<WidgetState> => ({ kind: "entries", entries }), applyState(ctx));
		if (!entries.some(e => e.kind === "worktree")) {
			ctx.ui.notify("No worktrees.", "info");
			return;
		}
		await runPicked(await runWorktreePicker(ctx.ui, entries), ctx);
	}

	/** What the picker or the panel chose: fill the editor with `/move <path>`, or run the command. */
	async function runPicked(picked: PickerResult | undefined, ctx: ExtensionCommandContext): Promise<void> {
		if (!picked) return;
		if (picked.kind === "prefill") {
			const path = picked.text.slice("/move ".length);
			ctx.ui.notify(moveInstruction(path, prefillMove(ctx.ui, path)), "info");
			return;
		}
		await runWtManage(picked, ctx);
	}

	/** The panel's view of the repository and the settings, gathered again after every change. */
	async function panelData(ctx: ExtensionContext): Promise<PanelData> {
		const [state, hooks, version] = await Promise.all([
			loadWidgetState(ctx.cwd),
			showHooks({ cwd: ctx.cwd, timeoutMs: 8_000 }).then(
				(found): WtHookInfo[] | undefined => found,
				() => undefined,
			),
			worktrunkVersion(ctx.cwd),
		]);
		// The panel's snapshot is the freshest: the box shows it too.
		if (state) applyState(ctx)(state);
		return {
			...(state ? { state } : {}),
			...(hooks ? { hooks } : {}),
			...(version ? { version } : {}),
			widget: settings,
			settings: wtUiSettingsModel(widgetSettingsStore(ctx)).settings(),
			at: Date.now(),
		};
	}

	/**
	 * The worktrunk panel over the prompt. What it asks for as it closes (a report, an action on a worktree) runs once
	 * it is gone, because that needs the transcript, a confirm dialog or the editor. False where omp has no TUI.
	 */
	async function openPanel(ctx: ExtensionCommandContext, tab: PanelTab): Promise<boolean> {
		const store = widgetSettingsStore(ctx);
		const model = wtUiSettingsModel(store);
		let asked: PanelRequest | undefined;
		const actions: PanelActions = {
			load: () => panelData(ctx),
			set: async (key, value) => model.set(key, value),
			reset: async key => model.reset(key),
			request: request => {
				asked = request;
			},
			settingsFile: store.file ?? homeRelative(defaultSettingsPath()),
		};
		const shown = await showPanel(ctx, actions, await panelData(ctx), { tab, help: PANEL_HELP });
		const request = asked as PanelRequest | undefined;
		if (!shown || !request) return shown;
		try {
			if (request.kind === "report") {
				await runWtManage(
					request.report === "diff"
						? { kind: "diff", patch: false }
						: request.report === "prune"
							? { kind: "prune", apply: false }
							: { kind: request.report },
					ctx,
				);
			} else {
				const entries = widgetState?.kind === "entries" ? widgetState.entries : [];
				const defaultBranch = entries.find(e => e.is_main)?.branch;
				await runPicked(await confirmPickerAction(ctx.ui, request.entry, request.action, defaultBranch), ctx);
			}
		} catch (err) {
			ctx.ui.notify(`wt error: ${errorMessage(err)}`, "error");
		}
		return true;
	}

	pi.registerCommand("wt-manage", {
		description: "Manage git worktrees via worktrunk (wt/git-wt); no arguments opens the worktrunk panel's worktrees",
		getArgumentCompletions: prefix =>
			wtManageCompletions(prefix, widgetState?.kind === "entries" ? widgetState.entries : []),
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			try {
				await runWtManage(parseWtManageArgs(args), ctx);
			} catch (err) {
				ctx.ui.notify(`wt error: ${errorMessage(err)}`, "error");
			}
		},
	});

	pi.registerCommand("wt-ui", {
		description: "The worktrunk panel: worktrees, hooks and the widget's settings",
		getArgumentCompletions: subcommandCompletions([
			"settings",
			"detail",
			"position",
			"toggle-position",
			"cycle-detail",
			"status",
			"help",
		]),
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			try {
				await runWtUi(args, ctx, widgetSettingsStore(ctx), tab => openPanel(ctx, tab));
			} catch (err) {
				ctx.ui.notify(`wt error: ${errorMessage(err)}`, "error");
			}
		},
	});
}
