/**
 * Worktrunk Extension — wraps `wt`/`git-wt` worktree management for omp.
 *
 * Registers:
 * - `/wt-manage list|switch|merge|remove|status` — inspect and manage worktrees
 * - `/wt-ui` — configure the worktree widget's detail level and position
 * - `worktrunk` tool — same actions, callable by the LLM
 * - A widget rendering the current worktree tree, below the prompt by default (`/wt-ui position above|below`)
 *
 * Note on the current worktree's path: extensions have no API to relocate the
 * running session's cwd (that's owned by omp's built-in `/move` and `/worktree`
 * commands). `switch`/`remove`/`merge` here always operate via `-C <cwd>` and
 * report the resulting path; use `/move <path>` to actually relocate the session.
 */

import type { Static } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { parseCommandArgs } from "./command-args";
import {
	createWorktreeWidget,
	renderWorktreeLines,
	renderWorktrunkCall,
	renderWorktrunkResult,
	type WorktrunkToolDetails,
} from "./render";
import {
	DEFAULT_WIDGET_SETTINGS,
	isWidgetDetail,
	isWidgetPosition,
	loadWidgetSettings,
	nextDetail,
	oppositePosition,
	saveWidgetSettings,
	WIDGET_DETAILS,
	type WidgetLevel,
	type WidgetSettings,
} from "./ui-settings";
import { listWorktrees, mergeBranch, removeWorktrees, switchWorktree } from "./wt/actions";
import { findCurrentEntry, formatStatusLine } from "./wt/status";
import type { WtListEntry, WtSwitchResult } from "./wt/types";

const WIDGET_KEY = "worktrunk-tree";

/** Width for the `/wt-manage list` notification: effectively unbounded, so a worktree path (needed for `/move`) is never cut. */
export const NOTIFY_WIDTH = 100_000;

export const WT_UI_HELP = [
	"Worktrunk widget settings",
	"",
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
	merge: "/wt-manage merge [target] [--no-squash] [--no-remove]",
	remove: "/wt-manage remove <branch...> [--force] [--force-delete] [--no-delete-branch]",
	status: "/wt-manage status",
} as const;

export type WtManageCommand =
	| { kind: "list"; branches: boolean; remotes: boolean }
	| { kind: "switch"; branch: string; create: boolean; base?: string }
	| { kind: "merge"; target?: string; noSquash: boolean; noRemove: boolean }
	| { kind: "remove"; branches: string[]; force: boolean; forceDelete: boolean; keepBranch: boolean }
	| { kind: "status" }
	| { kind: "help" }
	/** Arguments that do not fit the subcommand; `message` is the usage line to show as an error. */
	| { kind: "usage"; message: string };

const WT_MANAGE_FLAGS: Record<keyof typeof WT_MANAGE_USAGE, readonly string[]> = {
	list: ["branches", "remotes"],
	switch: ["create"],
	merge: ["no-squash", "no-remove"],
	remove: ["force", "force-delete", "no-delete-branch"],
	status: [],
};

/** Parse `/wt-manage` arguments. Unknown flags, missing branches and extra positionals yield the usage line. */
export function parseWtManageArgs(args: string): WtManageCommand {
	const { positionals, flags, values } = parseCommandArgs(args, ["base"]);
	const [subcommand, ...rest] = positionals;
	if (subcommand === undefined || !Object.hasOwn(WT_MANAGE_USAGE, subcommand)) return { kind: "help" };
	const name = subcommand as keyof typeof WT_MANAGE_USAGE;
	const usage: WtManageCommand = { kind: "usage", message: `Usage: ${WT_MANAGE_USAGE[name]}` };

	// `--base` is only valid on switch, and only with a value (a trailing `--base` lands in `flags`).
	const allowedValues = name === "switch" ? ["base"] : [];
	if ([...flags].some(flag => !WT_MANAGE_FLAGS[name].includes(flag))) return usage;
	if ([...values.keys()].some(key => !allowedValues.includes(key))) return usage;

	switch (name) {
		case "list":
			if (rest.length > 0) return usage;
			return { kind: "list", branches: flags.has("branches"), remotes: flags.has("remotes") };
		case "switch": {
			const [branch] = rest;
			if (branch === undefined || rest.length > 1) return usage;
			return { kind: "switch", branch, create: flags.has("create"), base: values.get("base") };
		}
		case "merge":
			if (rest.length > 1) return usage;
			return { kind: "merge", target: rest[0], noSquash: flags.has("no-squash"), noRemove: flags.has("no-remove") };
		case "remove":
			if (rest.length === 0) return usage;
			return {
				kind: "remove",
				branches: rest,
				force: flags.has("force"),
				forceDelete: flags.has("force-delete"),
				keepBranch: flags.has("no-delete-branch"),
			};
		case "status":
			return rest.length > 0 ? usage : { kind: "status" };
	}
}

export const WT_MANAGE_HELP = [
	"Worktrunk — git worktree management (wt/git-wt)",
	"",
	`  ${WT_MANAGE_USAGE.list}      List worktrees`,
	`  ${WT_MANAGE_USAGE.switch}`,
	`  ${WT_MANAGE_USAGE.merge}`,
	`  ${WT_MANAGE_USAGE.remove}`,
	`  ${WT_MANAGE_USAGE.status}                             Show current worktree status`,
	"",
	"switch/merge/remove never relocate this session; use /move <path> afterward.",
].join("\n");

/** `/wt-manage switch` notification: created/switched point at `/move`; already being there needs no move. */
export function formatSwitchNotification(result: WtSwitchResult): string {
	switch (result.action) {
		case "created":
			return `Created worktree '${result.branch}' from '${result.base_branch}' at ${result.path}\nRun /move ${result.path} to switch this session there.`;
		case "existing":
			return `Switched to worktree '${result.branch}' at ${result.path}\nRun /move ${result.path} to switch this session there.`;
		case "already_at":
			return `Already at worktree '${result.branch}' (${result.path}).`;
	}
}

export default function worktrunkExtension(pi: ExtensionAPI): void {
	pi.setLabel("Worktrunk");
	const z = pi.zod;
	let lastEntries: WtListEntry[] = [];
	let settings: WidgetSettings = { ...DEFAULT_WIDGET_SETTINGS };
	const latestWins = createLatestWins();

	/** Re-run on every settings change, so the getters below can read a fixed detail level. */
	function applyWidget(ctx: ExtensionContext): void {
		if (settings.detail === "off") {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		const detail: WidgetLevel = settings.detail;
		const below = settings.position === "below";
		ctx.ui.setWidget(
			WIDGET_KEY,
			createWorktreeWidget(
				() => lastEntries,
				() => detail,
				() => below,
			),
			{ placement: below ? "belowEditor" : "aboveEditor" },
		);
	}

	async function refreshStatus(ctx: ExtensionContext): Promise<void> {
		try {
			await latestWins(
				() => listWorktrees({ cwd: ctx.cwd, timeoutMs: 8_000 }),
				entries => {
					lastEntries = entries;
					applyWidget(ctx);
				},
			);
		} catch {
			// wt not installed or the call failed/timed out — leave the widget as-is
			// rather than replacing it with an error on every turn.
		}
	}

	// omp awaits extension handlers for these events (session_start before the session is ready, turn_end before the
	// next turn), so `wt list` runs detached instead of holding the session up; failures are swallowed in refreshStatus.
	pi.on("session_start", async (_event, ctx) => {
		settings = await loadWidgetSettings();
		void refreshStatus(ctx);
	});
	pi.on("turn_end", (_event, ctx) => {
		void refreshStatus(ctx);
	});

	const worktrunkToolParams = z.object({
		action: z.enum(["list", "switch", "merge", "remove"]),
		branch: z.string().optional().describe("Branch name for switch/merge (target)/remove"),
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
		description:
			"Manage git worktrees via worktrunk (wt/git-wt): list existing worktrees/branches, switch to " +
			"(or create) one, merge a branch into its target, or remove worktrees. Never relocates the " +
			"current session's directory — report the returned path and tell the user to run /move <path>. " +
			"Never approves project hooks: if a switch/merge/remove fails with an approval error, stop and tell the " +
			"user to run `git-wt config approvals add` in that repo; do not retry or work around it.",
		parameters: worktrunkToolParams,
		loadMode: "essential",
		renderCall: (args, _options, theme) => renderWorktrunkCall(args, theme),
		renderResult: (result, _options, theme) =>
			renderWorktrunkResult(result.details as WorktrunkToolDetails | undefined, theme),
		async execute(_toolCallId, params: Static<typeof worktrunkToolParams>, signal, _onUpdate, ctx) {
			try {
				switch (params.action) {
					case "list": {
						const entries: WtListEntry[] = await listWorktrees({
							cwd: ctx.cwd,
							signal,
							branches: params.includeBranches,
							remotes: params.includeRemotes,
						});
						return {
							content: [{ type: "text", text: JSON.stringify(entries, null, 2) }],
							details: { action: "list", entries } satisfies WorktrunkToolDetails,
						};
					}
					case "switch": {
						if (!params.branch) throw new Error("switch requires `branch`");
						const result = await switchWorktree(params.branch, {
							cwd: ctx.cwd,
							signal,
							create: params.create,
							base: params.base,
						});
						const hint =
							result.action === "already_at"
								? "The session is already in this worktree."
								: `The session's own cwd was not changed. Run \`/move ${result.path}\` to relocate this session there.`;
						return {
							content: [{ type: "text", text: `${JSON.stringify(result, null, 2)}\n\n${hint}` }],
							details: { action: "switch", result } satisfies WorktrunkToolDetails,
						};
					}
					case "merge": {
						const result = await mergeBranch(params.branch, {
							cwd: ctx.cwd,
							signal,
							noSquash: params.noSquash,
							noRemove: params.noRemove,
						});
						return {
							content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
							details: { action: "merge", result } satisfies WorktrunkToolDetails,
						};
					}
					case "remove": {
						const branches = params.branches ?? (params.branch ? [params.branch] : []);
						const removed = await removeWorktrees(branches, {
							cwd: ctx.cwd,
							signal,
							force: params.force,
							forceDeleteBranch: params.forceDeleteBranch,
							keepBranch: params.keepBranch,
						});
						return {
							content: [{ type: "text", text: JSON.stringify(removed, null, 2) }],
							details: { action: "remove", removed } satisfies WorktrunkToolDetails,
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

	pi.registerCommand("wt-manage", {
		description: "Manage git worktrees via worktrunk (wt/git-wt)",
		getArgumentCompletions: subcommandCompletions(["list", "switch", "merge", "remove", "status", "help"]),
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const command = parseWtManageArgs(args);
			try {
				switch (command.kind) {
					case "usage":
						ctx.ui.notify(command.message, "error");
						return;
					case "help":
						ctx.ui.notify(WT_MANAGE_HELP, "info");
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
						ctx.ui.notify(lines.join("\n"), "info");
						return;
					}
					case "switch": {
						const result = await switchWorktree(command.branch, {
							cwd: ctx.cwd,
							create: command.create,
							base: command.base,
						});
						ctx.ui.notify(formatSwitchNotification(result), "info");
						await refreshStatus(ctx);
						return;
					}
					case "merge": {
						const result = await mergeBranch(command.target, {
							cwd: ctx.cwd,
							noSquash: command.noSquash,
							noRemove: command.noRemove,
						});
						ctx.ui.notify(
							`Merged '${result.branch}' into '${result.target}' (removed: ${result.removed})`,
							"info",
						);
						await refreshStatus(ctx);
						return;
					}
					case "remove": {
						const result = await removeWorktrees(command.branches, {
							cwd: ctx.cwd,
							force: command.force,
							forceDeleteBranch: command.forceDelete,
							keepBranch: command.keepBranch,
						});
						ctx.ui.notify(
							result.map(r => `Removed '${r.branch}' (branch deleted: ${r.branch_deleted})`).join("\n"),
							"info",
						);
						await refreshStatus(ctx);
						return;
					}
					case "status": {
						const entries = await listWorktrees({ cwd: ctx.cwd });
						ctx.ui.notify(formatStatusLine(findCurrentEntry(entries)), "info");
						return;
					}
				}
			} catch (err) {
				ctx.ui.notify(`wt error: ${errorMessage(err)}`, "error");
			}
		},
	});

	pi.registerCommand("wt-ui", {
		description: "Configure the worktrunk widget's detail level and position",
		getArgumentCompletions: subcommandCompletions([
			"detail",
			"position",
			"toggle-position",
			"cycle-detail",
			"status",
			"help",
		]),
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const subcommand = parts[0] ?? "status";

			switch (subcommand) {
				case "detail": {
					const value = parts[1];
					if (!isWidgetDetail(value)) {
						ctx.ui.notify(`Usage: /wt-ui detail <${WIDGET_DETAILS.join("|")}>`, "error");
						return;
					}
					settings = { ...settings, detail: value };
					await saveWidgetSettings(settings);
					applyWidget(ctx);
					ctx.ui.notify(`Worktrunk widget detail set to '${value}'.`, "info");
					return;
				}
				case "cycle-detail": {
					settings = { ...settings, detail: nextDetail(settings.detail) };
					await saveWidgetSettings(settings);
					applyWidget(ctx);
					ctx.ui.notify(`Worktrunk widget detail set to '${settings.detail}'.`, "info");
					return;
				}
				case "position": {
					const value = parts[1];
					if (!isWidgetPosition(value)) {
						ctx.ui.notify("Usage: /wt-ui position <above|below>", "error");
						return;
					}
					settings = { ...settings, position: value };
					await saveWidgetSettings(settings);
					applyWidget(ctx);
					ctx.ui.notify(`Worktrunk widget moved ${value} the prompt.`, "info");
					return;
				}
				case "toggle-position": {
					settings = { ...settings, position: oppositePosition(settings.position) };
					await saveWidgetSettings(settings);
					applyWidget(ctx);
					ctx.ui.notify(`Worktrunk widget moved ${settings.position} the prompt.`, "info");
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
		},
	});
}
