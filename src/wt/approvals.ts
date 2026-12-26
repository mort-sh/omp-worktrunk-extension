/**
 * Confirm-then-approve for project hooks. Approving lets a repo's own shell commands run, so it only ever happens
 * after the user has seen the exact commands and said yes: never by passing `-y`/`--yes` to an action.
 *
 * `wt config approvals add` is the only way in. Without a TTY it refuses ("Cannot prompt for approval in
 * non-interactive environment") or, from 0.74 with `--yes`, stores everything unasked, which is never used here; so it
 * runs in a pseudo-terminal. Its own prompt lists the commands it is about to store; those are what the user is shown,
 * and the prompt is answered with the user's choice, so what gets approved is exactly what was confirmed.
 */

import {
	cleanOutput,
	DEFAULT_TIMEOUT_MS,
	type RunWtOptions,
	runWt,
	runWtJson,
	stripAnsi,
	WtError,
	wtBinary,
} from "./runner";

/** One project command waiting for approval: `label` is worktrunk's row (`pre-start setup`, `alias hello`). */
export interface PendingCommand {
	label: string;
	command: string;
}

/** A command the project declares, with whether worktrunk already runs it without asking. */
export interface ProjectCommand extends PendingCommand {
	approved: boolean;
}

/** What `wt config approvals add` would store for the project at `cwd` (`project` is worktrunk's name for it). */
export interface PendingApproval {
	cwd: string;
	project: string;
	commands: PendingCommand[];
}

/** Asks the user; resolves true to approve. */
export type ConfirmApproval = (pending: PendingApproval) => Promise<boolean>;

export type ApprovalOutcome = "approved" | "declined" | "none_pending";

/**
 * Whether approvals can be added from here. Off on Windows: Bun does support `Bun.spawn({ terminal })` there (via
 * ConPTY), but this flow is not enabled or tested on it. ConPTY does not translate input `\r` to `\n` as a POSIX line
 * discipline does, and `terminal.close()` may not end a running child promptly on older Windows builds; see "Platform
 * differences" at https://bun.sh/docs/runtime/child-process.
 */
export const CAN_APPROVE = process.platform !== "win32";

/** `Review N commands for <project>:`, or before 0.76 `▲ <project> needs approval to execute N commands:`. */
const APPROVAL_HEADER =
	/^(?:Review (?<count>\d+) commands? for (?<project>.+)|\S+\s+(?<project>.+?) needs approval to execute (?<count>\d+) commands?):\s*$/u;
/** `○ pre-start setup:` (a command row; its body follows, indented). */
const COMMAND_ROW = /^[^\s\w]\s+(.+?):\s*$/u;
/** The yes/no question worktrunk waits on. */
const PROMPT = "[y/N]";
/** Control characters left after ANSI stripping (C0 except tab and newline, DEL, C1): never shown to the user. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * Parse the command list `wt config approvals add` prints before its prompt. Bodies are de-indented and kept whole
 * (they are what the user approves; worktrunk indents their blank lines too); ANSI and other control characters are
 * removed. Undefined without a header. `expected` is the count the header announces: fewer parsed `commands` means
 * some were not read, so they must not be approved unseen.
 */
export function parseApprovalPrompt(
	text: string,
): { project: string; expected: number; commands: PendingCommand[] } | undefined {
	const lines = stripAnsi(text)
		.split(/\r?\n/)
		.map(line => line.replace(CONTROL, ""));
	const start = lines.findIndex(line => APPROVAL_HEADER.test(line));
	const header = APPROVAL_HEADER.exec(lines[start] ?? "")?.groups;
	if (!header) return undefined;
	const project = header.project as string;
	const expected = Number(header.count);
	const commands: PendingCommand[] = [];
	let current: PendingCommand | undefined;
	for (const line of lines.slice(start + 1)) {
		if (current && /^\s/.test(line)) {
			const text = line.replace(/^ {2}/, "");
			current.command = current.command ? `${current.command}\n${text}` : text;
			continue;
		}
		const row = COMMAND_ROW.exec(line);
		if (!row) break;
		current = { label: row[1] as string, command: "" };
		commands.push(current);
	}
	return { project, expected, commands };
}

/**
 * Every command the project at `options.cwd` declares, whole and with its approval, from `wt config approvals list`.
 * Undefined before worktrunk 0.72, which cannot list them.
 */
export async function listProjectCommands(options: RunWtOptions): Promise<ProjectCommand[] | undefined> {
	try {
		const { commands } = await runWtJson<{
			commands: { phase: string; name?: string; template: string; approved: boolean }[];
		}>(["config", "approvals", "list"], options);
		return commands.map(({ phase, name, template, approved }) => ({
			label: name ? `${phase} ${name}` : phase,
			command: stripAnsi(template).replace(CONTROL, ""),
			approved,
		}));
	} catch (err) {
		if (err instanceof WtError && err.stderr?.includes("unrecognized subcommand")) return undefined;
		throw err;
	}
}

/** Withdraw every approval stored for the project at `options.cwd`: worktrunk asks again before it runs a command. */
export async function withdrawApprovals(options: RunWtOptions): Promise<void> {
	await runWt(["config", "approvals", "clear"], options);
}

/** Resolve `promise`, or throw `timeout` after `ms`. */
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	const timeout = Promise.withResolvers<never>();
	const timer = setTimeout(() => timeout.reject(new WtError(`${what} timed out after ${ms}ms`, "timeout")), ms);
	try {
		return await Promise.race([promise, timeout.promise]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Run `wt config approvals add` for the project at `options.cwd` in a pseudo-terminal, show the user the commands it
 * lists via `confirm`, and answer its prompt with their choice. `none_pending` when worktrunk had nothing to approve.
 * The timeout covers worktrunk's own work, not the time the user takes to decide.
 */
export function approveProjectCommands(confirm: ConfirmApproval, options: RunWtOptions): Promise<ApprovalOutcome> {
	const result = lastApproval.then(() => askAndApprove(confirm, options));
	lastApproval = result.catch(() => undefined);
	return result;
}

/** The approval asked for last: the next one waits for it, so calls blocked together do not ask the same twice. */
let lastApproval: Promise<unknown> = Promise.resolve();

async function askAndApprove(confirm: ConfirmApproval, options: RunWtOptions): Promise<ApprovalOutcome> {
	const what = "wt config approvals add";
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	if (options.signal?.aborted) throw new WtError(`${what} was aborted`, "aborted");

	let output = "";
	const prompted = Promise.withResolvers<"prompt">();
	const decoder = new TextDecoder();
	const proc = Bun.spawn([wtBinary(), "-C", options.cwd, "config", "approvals", "add"], {
		cwd: options.cwd,
		// As in runWt: pass the live environment (Bun snapshots it at launch).
		env: { ...process.env },
		terminal: {
			// Wide, so worktrunk never wraps a command line.
			cols: 1000,
			rows: 50,
			data(_terminal, data) {
				output += decoder.decode(data, { stream: true });
				if (output.includes(PROMPT)) prompted.resolve("prompt");
			},
		},
	});
	let exited = false;
	const exit = proc.exited.then(code => {
		exited = true;
		return code;
	});
	const onAbort = () => proc.kill();
	options.signal?.addEventListener("abort", onAbort);

	try {
		const first = await within(Promise.race([prompted.promise, exit]), timeoutMs, what);
		if (options.signal?.aborted) throw new WtError(`${what} was aborted`, "aborted");
		if (first !== "prompt") {
			if (first === 0) return "none_pending";
			throw new WtError(`${what} exited with code ${first}: ${cleanOutput(output)}`, "nonzero_exit", output, first);
		}

		const parsed = parseApprovalPrompt(output);
		if (!parsed || parsed.commands.length === 0 || parsed.commands.length !== parsed.expected) {
			// Answering yes approves every command worktrunk listed, so a list we could not read in full is refused.
			proc.terminal?.write("n\r");
			throw new WtError(`${what}: could not read the commands it asks to approve`, "bad_output", output);
		}
		const approved = await confirm({ cwd: options.cwd, project: parsed.project, commands: parsed.commands });
		if (options.signal?.aborted) throw new WtError(`${what} was aborted`, "aborted");
		proc.terminal?.write(approved ? "y\r" : "n\r");

		const code = await within(exit, timeoutMs, what);
		if (options.signal?.aborted) throw new WtError(`${what} was aborted`, "aborted");
		if (code !== 0) {
			throw new WtError(`${what} exited with code ${code}: ${cleanOutput(output)}`, "nonzero_exit", output, code);
		}
		return approved ? "approved" : "declined";
	} finally {
		options.signal?.removeEventListener("abort", onAbort);
		if (!exited) proc.kill();
		proc.terminal?.close();
	}
}

/**
 * Approve the commands of `project` (worktrunk's name) after a shell run stopped on them. The run does not say where
 * the project is, so `dirs` are tried in order; only the one whose project has that name is shown to the user.
 * Returns that directory with the user's choice, or undefined when none of them has such commands waiting.
 */
export async function approveBlockedProject(
	project: string,
	dirs: readonly string[],
	confirm: ConfirmApproval,
): Promise<{ cwd: string; outcome: ApprovalOutcome } | undefined> {
	for (const cwd of dirs) {
		let asked = false;
		try {
			const outcome = await approveProjectCommands(
				async pending => {
					if (pending.project !== project) return false;
					asked = true;
					return confirm(pending);
				},
				{ cwd },
			);
			if (asked) return { cwd, outcome };
		} catch (err) {
			// A directory that is not a worktrunk project is not the one; a failure after asking is the user's to know.
			if (asked) throw err;
		}
	}
	return undefined;
}

/**
 * Run `run`; when it fails with `approval_required` and the user can be asked (`confirm`), show them the commands,
 * approve on yes and run once more. Without `confirm` (no UI), on Windows (not enabled), or on no, the approval error stands, so
 * nothing runs that the user did not approve.
 */
export async function withHookApproval<T>(
	run: () => Promise<T>,
	confirm: ConfirmApproval | undefined,
	options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
	try {
		return await run();
	} catch (err) {
		if (!(err instanceof WtError) || err.code !== "approval_required" || !err.cwd || !confirm || !CAN_APPROVE) {
			throw err;
		}
		const outcome = await approveProjectCommands(confirm, { ...options, cwd: err.cwd });
		if (outcome === "declined") {
			throw new WtError(
				`The user declined to approve the project's commands.\n${err.message}`,
				"approval_required",
				err.stderr,
				err.exitCode,
				err.cwd,
			);
		}
		return run();
	}
}
