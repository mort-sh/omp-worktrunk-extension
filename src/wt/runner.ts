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

const DEFAULT_TIMEOUT_MS = 15_000;

/** Resolve the wt binary, preferring `git-wt` over `wt` (the latter collides with
 *  Windows Terminal's own `wt.exe` on PATH). `Bun.which` defaults to a launch-time
 *  snapshot of PATH (`Bun.env`), not live `process.env`, so the search path is passed
 *  explicitly — this also keeps behavior consistent if a caller mutates PATH at runtime. */
function resolveBinary(): string | null {
	const path = process.env.PATH ?? process.env.Path ?? "";
	return Bun.which("git-wt", { PATH: path }) ?? Bun.which("wt", { PATH: path }) ?? null;
}

export type WtErrorCode =
	| "not_found"
	| "timeout"
	| "aborted"
	| "nonzero_exit"
	| "bad_output"
	| "approval_required"
	| "invalid_argument";

export class WtError extends Error {
	constructor(
		message: string,
		readonly code: WtErrorCode,
		readonly stderr?: string,
		readonly exitCode?: number,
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

/** Stable part of worktrunk 0.44's failure when a command needs hook approval and there is no TTY to ask on. */
const APPROVAL_PROMPT_FAILURE = "Cannot prompt for approval in non-interactive environment";

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;

/**
 * Map worktrunk's non-interactive approval failure to a distinct, actionable `WtError`, or return undefined for any
 * other failure. Only the stable failure sentence is matched (with a non-zero exit). The offending command bodies are
 * deliberately not echoed: they are arbitrary text from the target repo. Approval stays the user's decision.
 */
export function approvalRequiredError(
	args: string[],
	cwd: string,
	stderr: string,
	stdout: string,
	exitCode: number,
): WtError | undefined {
	if (exitCode === 0) return undefined;
	const lines = `${stderr}\n${stdout}`.replace(ANSI_PATTERN, "").split(/\r?\n/);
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
	);
}

/** Run a `wt`/`git-wt` subcommand, capturing output and mapping failures to `WtError`. */
export async function runWt(args: string[], options: RunWtOptions): Promise<WtRunResult> {
	const binary = resolveBinary();
	if (!binary) {
		throw new WtError(
			"wt/git-wt executable not found on PATH. Install worktrunk: https://worktrunk.dev",
			"not_found",
		);
	}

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
		// Never pass worktrunk's auto-approve flag: approving a repo's hooks is the user's decision.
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
			throw new WtError(
				`wt ${args.join(" ")} exited with code ${exitCode}: ${stderr.trim() || stdout.trim()}`,
				"nonzero_exit",
				stderr,
				exitCode,
			);
		}

		return { stdout, stderr, exitCode };
	} catch (err) {
		if (err instanceof WtError) throw err;
		if (timedOut) throw timeoutError();
		if (controller.signal.aborted) throw abortedError();
		throw new WtError(
			`wt ${args.join(" ")} failed: ${err instanceof Error ? err.message : String(err)}`,
			"nonzero_exit",
		);
	} finally {
		clearTimeout(timer);
		options.signal?.removeEventListener("abort", onAbort);
	}
}

/** Run a wt subcommand and parse its `--format=json` stdout, tolerating crashed/malformed output. */
export async function runWtJson<T>(args: string[], options: RunWtOptions): Promise<T> {
	const result = await runWt([...args, "--format=json"], options);
	try {
		return JSON.parse(result.stdout) as T;
	} catch {
		throw new WtError(
			`wt ${args.join(" ")} produced non-JSON output: ${result.stdout.slice(0, 200)}`,
			"bad_output",
			result.stderr,
		);
	}
}
