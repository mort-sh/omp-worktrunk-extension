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

export class WtError extends Error {
	constructor(
		message: string,
		readonly code: "not_found" | "timeout" | "nonzero_exit" | "bad_output",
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
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	options.signal?.addEventListener("abort", onAbort);
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	try {
		const proc = Bun.spawn([binary, "-y", "-C", options.cwd, ...args], {
			cwd: options.cwd,
			stdout: "pipe",
			stderr: "pipe",
			signal: controller.signal,
		});

		const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
		const exitCode = await proc.exited;

		if (exitCode !== 0) {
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
		if (controller.signal.aborted) {
			throw new WtError(`wt ${args.join(" ")} timed out after ${timeoutMs}ms`, "timeout");
		}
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
