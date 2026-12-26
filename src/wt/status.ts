import type { WtListEntry } from "./types";

/** The branch name to show for a row: `(detached)` for a detached HEAD, which has none. */
export function branchLabel(entry: { branch: string }): string {
	return entry.branch || "(detached)";
}

/** Plain-text one-liner for the current worktree, built from `symbols` + ahead/behind rather
 *  than the CLI's `statusline` field (which embeds raw ANSI escapes). */
export function formatStatusLine(entry: WtListEntry | undefined): string {
	if (!entry) return "wt: no worktree info";

	const parts = [branchLabel(entry)];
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

export interface WtEntrySummary {
	branch: string;
	kind: "worktree" | "branch";
	path?: string;
	current?: true;
	main?: true;
	symbols: string;
	dirty?: boolean;
	ahead?: number;
	behind?: number;
	unpushed?: number;
	unpulled?: number;
	commit: string;
}

/** Compact, plain-object view of list rows for the LLM: no statusline, no full sha. */
export function summarizeEntries(entries: WtListEntry[]): WtEntrySummary[] {
	return entries.map(entry => {
		const out: WtEntrySummary = { branch: entry.branch, kind: entry.kind, symbols: entry.symbols, commit: "" };
		if (entry.kind === "worktree") {
			out.path = entry.path;
			const wt = entry.working_tree;
			out.dirty = wt ? wt.staged || wt.modified || wt.untracked || wt.renamed || wt.deleted : false;
		}
		if (entry.is_current) out.current = true;
		if (entry.is_main) out.main = true;
		if (entry.main?.ahead) out.ahead = entry.main.ahead;
		if (entry.main?.behind) out.behind = entry.main.behind;
		if (entry.remote?.ahead) out.unpushed = entry.remote.ahead;
		if (entry.remote?.behind) out.unpulled = entry.remote.behind;
		const firstLine = entry.commit.message.split("\n", 1)[0]?.trimEnd() ?? "";
		out.commit = `${entry.commit.short_sha} ${firstLine}`.trimEnd();
		return out;
	});
}
