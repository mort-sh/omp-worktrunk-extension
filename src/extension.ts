/**
 * Worktrunk Extension — wraps `wt`/`git-wt` worktree management for omp.
 *
 * Registers:
 * - `/wt-manage list|switch|merge|remove|status` — inspect and manage worktrees
 * - `/wt-ui` — configure the worktree widget's detail level and position
 * - `worktrunk` tool — same actions, callable by the LLM
 * - A widget above (or below) the prompt rendering the current worktree tree
 *
 * Note on the current worktree's path: extensions have no API to relocate the
 * running session's cwd (that's owned by omp's built-in `/move` and `/worktree`
 * commands). `switch`/`remove`/`merge` here always operate via `-C <cwd>` and
 * report the resulting path; use `/move <path>` to actually relocate the session.
 */

import type { Static } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { createWorktreeWidget, renderWorktrunkCall, renderWorktrunkResult, type WorktrunkToolDetails } from "./render";
import {
	DEFAULT_WIDGET_SETTINGS,
	isWidgetDetail,
	isWidgetPosition,
	loadWidgetSettings,
	nextDetail,
	oppositePosition,
	saveWidgetSettings,
	WIDGET_DETAILS,
	type WidgetSettings,
} from "./ui-settings";
import { listWorktrees, mergeBranch, removeWorktrees, switchWorktree } from "./wt/actions";
import { WtError } from "./wt/runner";
import { findCurrentEntry, formatStatusLine } from "./wt/status";
import type { WtListEntry } from "./wt/types";

const WIDGET_KEY = "worktrunk-tree";

export default function worktrunkExtension(pi: ExtensionAPI): void {
	pi.setLabel("Worktrunk");
	const z = pi.zod;
	let lastEntries: WtListEntry[] = [];
	let settings: WidgetSettings = { ...DEFAULT_WIDGET_SETTINGS };

	function applyWidget(ctx: ExtensionContext): void {
		if (settings.detail === "off") {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		ctx.ui.setWidget(
			WIDGET_KEY,
			createWorktreeWidget(
				() => lastEntries,
				() => settings.detail as "minimal" | "compact" | "full",
				() => settings.position === "below",
			),
			{ placement: settings.position === "below" ? "belowEditor" : "aboveEditor" },
		);
	}

	async function refreshStatus(ctx: ExtensionContext): Promise<void> {
		try {
			const entries = await listWorktrees({ cwd: ctx.cwd, timeoutMs: 8_000 });
			lastEntries = entries;
			applyWidget(ctx);
		} catch {
			// wt not installed or the call failed/timed out — leave the widget as-is
			// rather than replacing it with an error on every turn.
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		settings = await loadWidgetSettings();
		await refreshStatus(ctx);
	});
	pi.on("turn_end", async (_event, ctx) => {
		await refreshStatus(ctx);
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
		async execute(_toolCallId, params: Static<typeof worktrunkToolParams>, _signal, _onUpdate, ctx) {
			try {
				switch (params.action) {
					case "list": {
						const entries: WtListEntry[] = await listWorktrees({
							cwd: ctx.cwd,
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
							create: params.create,
							base: params.base,
						});
						return {
							content: [
								{
									type: "text",
									text: `${JSON.stringify(result, null, 2)}\n\nThe session's own cwd was not changed. Run \`/move ${result.path}\` to relocate this session there.`,
								},
							],
							details: { action: "switch", result } satisfies WorktrunkToolDetails,
						};
					}
					case "merge": {
						const result = await mergeBranch(params.branch, {
							cwd: ctx.cwd,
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
				const message = err instanceof WtError ? err.message : err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `wt error: ${message}` }],
					details: { action: "error", error: message } satisfies WorktrunkToolDetails,
				};
			}
		},
	});

	pi.registerCommand("wt-manage", {
		description: "Manage git worktrees via worktrunk (wt/git-wt)",
		getArgumentCompletions: prefix => {
			const subcommands = ["list", "switch", "merge", "remove", "status", "help"];
			if (!prefix) return subcommands.map(s => ({ label: s, value: s }));
			return subcommands.filter(s => s.startsWith(prefix)).map(s => ({ label: s, value: s }));
		},
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const subcommand = parts[0] ?? "help";

			try {
				switch (subcommand) {
					case "list": {
						const entries = await listWorktrees({
							cwd: ctx.cwd,
							branches: parts.includes("--branches"),
							remotes: parts.includes("--remotes"),
						});
						const lines = entries.map(
							e =>
								`${e.is_current ? "*" : " "} ${e.branch}  ${e.symbols}  ${"path" in e ? e.path : "(no worktree)"}`,
						);
						ctx.ui.notify(lines.join("\n") || "No worktrees found.", "info");
						return;
					}
					case "switch": {
						const branch = parts[1];
						if (!branch)
							return ctx.ui.notify("Usage: /wt-manage switch <branch> [--create] [--base <b>]", "error");
						const create = parts.includes("--create");
						const baseIdx = parts.indexOf("--base");
						const base = baseIdx >= 0 ? parts[baseIdx + 1] : undefined;
						const result = await switchWorktree(branch, { cwd: ctx.cwd, create, base });
						ctx.ui.notify(
							`${result.action === "created" ? "Created" : "Found"} worktree at ${result.path}\nRun /move ${result.path} to switch this session there.`,
							"info",
						);
						await refreshStatus(ctx);
						return;
					}
					case "merge": {
						const target = parts[1];
						const result = await mergeBranch(target, {
							cwd: ctx.cwd,
							noSquash: parts.includes("--no-squash"),
							noRemove: parts.includes("--no-remove"),
						});
						ctx.ui.notify(
							`Merged '${result.branch}' into '${result.target}' (removed: ${result.removed})`,
							"info",
						);
						await refreshStatus(ctx);
						return;
					}
					case "remove": {
						const branches = parts.slice(1).filter(p => !p.startsWith("--"));
						const result = await removeWorktrees(branches, {
							cwd: ctx.cwd,
							force: parts.includes("--force"),
							forceDeleteBranch: parts.includes("--force-delete"),
							keepBranch: parts.includes("--no-delete-branch"),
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
					default:
						ctx.ui.notify(
							[
								"Worktrunk — git worktree management (wt/git-wt)",
								"",
								"  /wt-manage list [--branches] [--remotes]      List worktrees",
								"  /wt-manage switch <branch> [--create] [--base <b>]",
								"  /wt-manage merge [target] [--no-squash] [--no-remove]",
								"  /wt-manage remove <branch...> [--force] [--force-delete] [--no-delete-branch]",
								"  /wt-manage status                             Show current worktree status",
								"",
								"switch/merge/remove never relocate this session; use /move <path> afterward.",
							].join("\n"),
							"info",
						);
						return;
				}
			} catch (err) {
				const message = err instanceof WtError ? err.message : err instanceof Error ? err.message : String(err);
				ctx.ui.notify(`wt error: ${message}`, "error");
			}
		},
	});

	pi.registerCommand("wt-ui", {
		description: "Configure the worktrunk widget's detail level and position",
		getArgumentCompletions: prefix => {
			const subcommands = ["detail", "position", "toggle-position", "cycle-detail", "status"];
			if (!prefix) return subcommands.map(s => ({ label: s, value: s }));
			return subcommands.filter(s => s.startsWith(prefix)).map(s => ({ label: s, value: s }));
		},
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
				default:
					ctx.ui.notify(
						[
							"Worktrunk widget settings",
							"",
							`  /wt-ui detail <${WIDGET_DETAILS.join("|")}>   Set how much of the tree renders`,
							"  /wt-ui cycle-detail                     Cycle through detail levels",
							"  /wt-ui position <above|below>           Place the widget above or below the prompt",
							"  /wt-ui toggle-position                  Flip the widget's side of the prompt",
							"  /wt-ui status                           Show current settings",
						].join("\n"),
						"info",
					);
					return;
			}
		},
	});
}
