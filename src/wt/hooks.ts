import { stripAnsi } from "./runner";
import type { WtHookInfo } from "./types";

const HOOK_TYPES = new Set([
	"pre-switch",
	"post-switch",
	"pre-start",
	"post-start",
	"pre-commit",
	"post-commit",
	"pre-merge",
	"post-merge",
	"pre-remove",
	"post-remove",
]);

/**
 * Parse `git-wt hook show` text (0.44.0). Section headers are `USER HOOKS @ <path>` / `PROJECT HOOKS @ <path>`;
 * a hook row is `<marker> <hook>[ <name>]:[ (requires approval)]` (marker `❯` when approval is pending, `○` once
 * approved), followed by indented command-body lines. Bodies are deliberately dropped (arbitrary repo text), and
 * unknown lines are ignored.
 */
export function parseHookShow(text: string): WtHookInfo[] {
	const hooks: WtHookInfo[] = [];
	let source: WtHookInfo["source"] | undefined;
	for (const raw of stripAnsi(text).split(/\r?\n/)) {
		const header = /^(USER|PROJECT) HOOKS\b/.exec(raw);
		if (header) {
			source = header[1] === "USER" ? "user" : "project";
			continue;
		}
		if (!source || /^\s/.test(raw)) continue; // command bodies are indented
		const row = /^[^\s\w]\s+([a-z][a-z-]*)(?:\s+(\S+?))?:\s*(\(requires approval\))?\s*$/u.exec(raw);
		if (!row || !HOOK_TYPES.has(row[1] ?? "")) continue;
		const info: WtHookInfo = { source, hook: row[1] as string, requiresApproval: row[3] !== undefined };
		if (row[2]) info.name = row[2];
		hooks.push(info);
	}
	return hooks;
}

/** The subset of `hooks` of the given types that still requires user approval. */
export function needsApproval(hooks: WtHookInfo[], hookTypes: readonly string[]): WtHookInfo[] {
	return hooks.filter(h => h.requiresApproval && hookTypes.includes(h.hook));
}
