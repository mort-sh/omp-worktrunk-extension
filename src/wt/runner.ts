/**
 * Subprocess wrapper around the `wt` / `git-wt` CLI (worktrunk).
 *
 * `wt.exe` collides with Windows Terminal's own `wt.exe` on PATH, so the
 * dedicated `git-wt` binary name is tried first and `wt` is only a fallback
 * for installs that don't ship it. Every call carries its own timeout: `wt
 * list` has been observed to hang for minutes on network-dependent ahead/
 * behind checks (upstream fetch), and the CLI itself can crash outright
 * (a "capacity overflow" Rust panic was reproduced against `git-wt --help`
 * on 0.44.0) — neither failure mode may propagate as an uncaught exception.
 */

import { existsSync } from "node:fs";

export const DEFAULT_TIMEOUT_MS = 15_000;

/** Per-action default timeouts. Actions that run project hooks (bun install, test suites) need far more than 15s. */
export const ACTION_TIMEOUTS_MS = {
	list: 15_000,
	switch: 5 * 60_000,
	remove: 2 * 60_000,
	merge: 15 * 60_000,
	prune: 5 * 60_000,
	diff: 30_000,
	hookShow: 15_000,
} as const;

export type WtAction = keyof typeof ACTION_TIMEOUTS_MS;

/** Default timeout for an action. */
export function timeoutFor(action: WtAction): number {
	return ACTION_TIMEOUTS_MS[action];
}

/** Max chars of CLI output embedded in an error message (the tail is kept: it holds the actual error). */
export const MAX_ERROR_OUTPUT_CHARS = 2000;

/** Resolve the wt binary, preferring `git-wt` over `wt` (the latter collides with
 *  Windows Terminal's own `wt.exe` on PATH). `Bun.which` defaults to a launch-time
 *  snapshot of PATH (`Bun.env`), not live `process.env`, so the search path is passed
 *  explicitly — this also keeps behavior consistent if a caller mutates PATH at runtime. */
function resolveBinary(): string | null {
	const path = process.env.PATH ?? process.env.Path ?? "";
	const gitWt = Bun.which("git-wt", { PATH: path });
	if (gitWt) return gitWt;
	const wt = Bun.which("wt", { PATH: path });
	return wt && !isWindowsTerminal(wt) ? wt : null;
}

/** Windows Terminal's `wt.exe` app alias, which lives under `...\Microsoft\WindowsApps\`: never worktrunk. */
export function isWindowsTerminal(binary: string): boolean {
	return /[\\/]WindowsApps[\\/]wt(\.exe)?$/i.test(binary);
}

/** The wt binary to spawn; throws `not_found` when neither `git-wt` nor `wt` is on PATH. */
export function wtBinary(): string {
	const binary = resolveBinary();
	if (!binary) {
		throw new WtError(
			"wt/git-wt executable not found on PATH. Install worktrunk: https://worktrunk.dev",
			"not_found",
		);
	}
	return binary;
}

export type WtErrorCode =
	| "not_found"
	| "timeout"
	| "aborted"
	| "nonzero_exit"
	| "hook_failed"
	| "bad_output"
	| "approval_required"
	| "invalid_argument";

export class WtError extends Error {
	constructor(
		message: string,
		readonly code: WtErrorCode,
		readonly stderr?: string,
		readonly exitCode?: number,
		/** `approval_required`: the directory worktrunk ran in, i.e. the project whose commands need approval. */
		readonly cwd?: string,
	) {
		super(message);
		this.name = "WtError";
	}
}

export interface RunWtOptions {
	cwd: string;
	timeoutMs?: number;
	signal?: AbortSignal;
}

export interface WtRunResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}

/** Stable part of worktrunk's failure (0.44 to 0.85) when a command needs approval and there is no TTY to ask on. */
const APPROVAL_PROMPT_FAILURE = "Cannot prompt for approval in non-interactive environment";

// CSI sequences in general (colours, cursor moves, erase) plus OSC sequences (e.g. OSC 8 hyperlinks), BEL or ST terminated.
const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

/** Remove ANSI escape sequences (CSI and OSC incl. OSC 8 hyperlinks) from text. */
export function stripAnsi(text: string): string {
	return text.replace(ANSI_PATTERN, "");
}

/** Strip ANSI, trim, and keep only the last `max` chars (with a leading "…" when cut). */
export function cleanOutput(text: string, max = MAX_ERROR_OUTPUT_CHARS): string {
	const clean = stripAnsi(text).trim();
	return clean.length > max ? `…${clean.slice(clean.length - max)}` : clean;
}

/**
 * Map worktrunk's non-interactive approval failure to a distinct, actionable `WtError`, or return undefined for any
 * other failure. Only the stable failure sentence is matched (with a non-zero exit). The offending command bodies are
 * deliberately not echoed: they are arbitrary text from the target repo. Approval stays the user's decision: in the
 * interactive UI `withHookApproval` (approvals.ts) shows the user the commands and asks first.
 */
export function approvalRequiredError(
	args: string[],
	cwd: string,
	stderr: string,
	stdout: string,
	exitCode: number,
): WtError | undefined {
	if (exitCode === 0) return undefined;
	const lines = stripAnsi(`${stderr}\n${stdout}`).split(/\r?\n/);
	if (!lines.some(line => line.includes(APPROVAL_PROMPT_FAILURE))) return undefined;

	// Worktrunk prints "▲ <repo> needs approval to execute N commands:" then one "○ <hook>:" row per hook.
	const hooks = new Set(lines.flatMap(line => /^[^\s\w]\s?([a-z][a-z-]*):\s*$/u.exec(line)?.[1] ?? []));
	const which = hooks.size > 0 ? ` (${[...hooks].join(", ")})` : "";
	return new WtError(
		[
			`wt ${args.join(" ")} blocked: the repo at ${cwd} has project hooks${which} the user has not approved. ` +
				"The USER must run `git-wt config approvals add` in that repo.",
			"Nothing was run. Stop and tell the user; never bypass approval (no auto-approve flag, no retry) or work around it.",
		].join("\n"),
		"approval_required",
		stderr,
		exitCode,
		cwd,
	);
}

/** `▲ <project> needs approval to execute 2 commands:`, which worktrunk prints before `APPROVAL_PROMPT_FAILURE`. */
const BLOCKED_PROJECT_LINE = /^\S+\s+(.+?) needs approval to execute \d+ commands?:\s*$/u;

/** The projects (worktrunk's names) whose commands `text`, the output of some shell run, says are not approved. */
export function blockedProjects(text: string): string[] {
	if (!text.includes(APPROVAL_PROMPT_FAILURE)) return [];
	const projects = new Set<string>();
	let project: string | undefined;
	for (const line of stripAnsi(text).split(/\r?\n/)) {
		const header = BLOCKED_PROJECT_LINE.exec(line);
		if (header) project = header[1];
		else if (project && !/^\s/.test(line) && line.includes(APPROVAL_PROMPT_FAILURE)) {
			projects.add(project);
			project = undefined;
		}
	}
	return [...projects];
}

/** `◎ Running pre-merge project:check [@ path]`: the header worktrunk prints before a hook's command body. */
const HOOK_RUNNING_LINE = /^\S+\s+Running (?:pre|post)-[a-z-]+\b/;
/** `✗ pre-merge project:check failed (exit code 1)`, or before 0.81 `✗ pre-merge command failed: check: exit status: 1`. */
const HOOK_FAILED_LINE = /^\S+\s+(?:pre|post)-[a-z-]+ (?:command|(?:user|project)(?: hook|:.+)) failed\b/;
/** `✗ Failed to expand pre-start project hook: undefined variable x`; recent versions print the template after it. */
const HOOK_EXPAND_FAILED_LINE = /^\S+\s+Failed to expand\b/;
/** Hint lines that suggest bypassing hooks or approval. */
const BYPASS_HINT = /(?:^|[\s,;`'"])(?:--no-hooks|--yes|-y)(?=$|[\s,;`'"])/;

/** True when worktrunk's stderr says a hook command failed (`HOOK_FAILED_LINE`). */
export function isHookFailure(text: string): boolean {
	return stripAnsi(text)
		.split(/\r?\n/)
		.some(line => HOOK_FAILED_LINE.test(line));
}

/**
 * Make worktrunk output safe to hand to the model: drop the indented command body (blank lines are indented too) that
 * follows a `Running <hook>` header or a hook's failure line (arbitrary repo text) and any hint line suggesting
 * `--no-hooks`, `--yes` or `-y`. The hook's own output and those header lines are kept. Strips ANSI; does not truncate.
 */
export function redactHookOutput(text: string): string {
	const out: string[] = [];
	let inBody = false;
	for (const line of stripAnsi(text).split(/\r?\n/)) {
		if (HOOK_RUNNING_LINE.test(line) || HOOK_FAILED_LINE.test(line) || HOOK_EXPAND_FAILED_LINE.test(line)) {
			out.push(line);
			inBody = true;
			continue;
		}
		if (inBody && /^\s/.test(line)) continue;
		inBody = false;
		if (BYPASS_HINT.test(line)) continue;
		out.push(line);
	}
	return out.join("\n").trim();
}

/** Run a `wt`/`git-wt` subcommand, capturing output and mapping failures to `WtError`. */
export async function runWt(args: string[], options: RunWtOptions): Promise<WtRunResult> {
	const binary = wtBinary();

	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const abortedError = () => new WtError(`wt ${args.join(" ")} was aborted`, "aborted");
	if (options.signal?.aborted) throw abortedError();

	const controller = new AbortController();
	let timedOut = false;
	const onAbort = () => controller.abort();
	options.signal?.addEventListener("abort", onAbort);
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, timeoutMs);
	const timeoutError = () => new WtError(`wt ${args.join(" ")} timed out after ${timeoutMs}ms`, "timeout");

	try {
		// Never pass worktrunk's auto-approve flag: approving a repo's hooks is the user's decision (approvals.ts).
		const proc = Bun.spawn([binary, "-C", options.cwd, ...args], {
			cwd: options.cwd,
			// Bun snapshots the environment at launch: without an explicit `env`, runtime changes to `process.env`
			// (for example a caller pointing WORKTRUNK_CONFIG_PATH at a temp dir) never reach the child.
			env: { ...process.env },
			stdout: "pipe",
			stderr: "pipe",
			signal: controller.signal,
		});

		const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
		const exitCode = await proc.exited;

		// A killed child exits non-zero; classify the kill before treating it as a command failure.
		if (timedOut) throw timeoutError();
		if (controller.signal.aborted) throw abortedError();

		if (exitCode !== 0) {
			const approval = approvalRequiredError(args, options.cwd, stderr, stdout, exitCode);
			if (approval) throw approval;
			const raw = stderr.trim() ? stderr : stdout;
			const hookFailed = isHookFailure(stderr) || isHookFailure(stdout);
			throw new WtError(
				`wt ${args.join(" ")} exited with code ${exitCode}: ${cleanOutput(redactHookOutput(raw))}` +
					(hookFailed ? "\nA hook failed. Fix its cause or tell the user; do not skip or bypass hooks." : ""),
				hookFailed ? "hook_failed" : "nonzero_exit",
				stderr,
				exitCode,
			);
		}

		return { stdout, stderr, exitCode };
	} catch (err) {
		if (err instanceof WtError) throw err;
		if (timedOut) throw timeoutError();
		if (controller.signal.aborted) throw abortedError();
		let reason = err instanceof Error ? err.message : String(err);
		// Spawning in a directory that is gone (a removed worktree) fails with an ENOENT naming the binary instead.
		if (!existsSync(options.cwd)) reason = `directory ${options.cwd} does not exist`;
		throw new WtError(`wt ${args.join(" ")} failed: ${reason}`, "nonzero_exit");
	} finally {
		clearTimeout(timer);
		options.signal?.removeEventListener("abort", onAbort);
	}
}

/** Run a wt subcommand and parse its `--format=json` stdout, tolerating crashed/malformed output. */
export async function runWtJson<T>(args: string[], options: RunWtOptions): Promise<T> {
	return parseJsonOutput<T>(args, await runWt([...args, "--format=json"], options));
}

/** The JSON in a `--format=json` run's stdout; a `bad_output` WtError (not a raw SyntaxError) when it is not JSON. */
export function parseJsonOutput<T>(args: string[], result: WtRunResult): T {
	try {
		return JSON.parse(result.stdout) as T;
	} catch {
		throw new WtError(
			`wt ${args.join(" ")} produced non-JSON output: ${stripAnsi(result.stdout).slice(0, 200)}`,
			"bad_output",
			result.stderr,
		);
	}
}

/**
 * Whether `err` is worktrunk failing because its directory is not in a git repository (git's `fatal: not a git
 * repository`), which also covers a linked worktree whose administrative directory is gone.
 */
export function isNotGitRepositoryError(err: unknown): boolean {
	return err instanceof WtError && err.code === "nonzero_exit" && /\bnot a git repository\b/.test(err.stderr ?? "");
}
