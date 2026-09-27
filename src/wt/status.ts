import type { WtListEntry } from "./types";

/** Plain-text one-liner for the current worktree, built from `symbols` + ahead/behind rather
 *  than the CLI's `statusline` field (which embeds raw ANSI escapes). */
export function formatStatusLine(entry: WtListEntry | undefined): string {
	if (!entry) return "wt: no worktree info";

	const parts = [entry.branch];
	if (entry.symbols) parts.push(entry.symbols);
	if (entry.main) {
		if (entry.main.ahead > 0) parts.push(`↑${entry.main.ahead}`);
		if (entry.main.behind > 0) parts.push(`↓${entry.main.behind}`);
	}
	return `wt: ${parts.join(" ")}`;
}

/** Find the entry the current session's cwd belongs to. */
export function findCurrentEntry(entries: WtListEntry[]): WtListEntry | undefined {
	return entries.find(entry => entry.is_current);
}
