#!/usr/bin/env bun
/**
 * Publishes the release in package.json to mort-market (https://github.com/mort-sh/mort-market), the omp catalog that
 * installs this extension: `bun run update-market [--dry-run]`.
 *
 * mort-market lists this repo in `.omp-plugin/marketplace.json` as a `github` source pinned to a commit, keeps it as a
 * submodule recorded at that same commit, names the short commit in its README and draws the catalog versions into its
 * README pictures. This script resolves `v<version>` on origin (it must exist there, and its package.json must carry
 * that version), clones mort-market into a temp dir, moves all four to the tagged commit, regenerates the pictures and
 * runs the catalog's own checks (scripts/check-pins.sh, screenshots --check), then commits as the identity mort-market's
 * identity-scrub config allows and pushes to its main branch. `--dry-run` stops before the commit and prints the diff.
 * Idempotent: when mort-market already pins the release it changes nothing. Needs git, omp (the pictures come from
 * `omp plugin discover`) and push access to mort-market through your usual git credentials.
 */
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const ENTRY = "omp-worktrunk-extension";
export const REPO = "mort-sh/omp-worktrunk-extension";
const MARKET_URL = "https://github.com/mort-sh/mort-market";
const CATALOG = ".omp-plugin/marketplace.json";
const README = "README.md";
const SUBMODULE = `plugins/${ENTRY}`;
const SCRUB_CONFIG = "plugins/identity-scrub/githooks/identity-scrub.conf";

export interface Release {
	version: string;
	/** Full commit sha the release tag points at. */
	sha: string;
}

interface CatalogEntry {
	name: string;
	version?: string;
	source: string | { source: string; repo?: string; sha?: string };
}

/** Points this extension's catalog entry at the release; every other key and entry is kept as is. */
export function updateCatalog(text: string, release: Release): string {
	const catalog = JSON.parse(text) as { plugins?: CatalogEntry[] };
	const entry = catalog.plugins?.find(p => p.name === ENTRY);
	if (!entry) throw new Error(`${CATALOG} has no "${ENTRY}" entry`);
	const { source } = entry;
	if (typeof source !== "object" || source.source !== "github" || source.repo !== REPO) {
		throw new Error(`${CATALOG}: "${ENTRY}" is not a github source for ${REPO}; update it by hand`);
	}
	source.sha = release.sha;
	entry.version = release.version;
	return `${JSON.stringify(catalog, null, 2)}\n`;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Updates the README's pinned-commit table row and every `<entry>@<version>` mention (picture alt text). */
export function updateReadme(text: string, release: Release): string {
	const row = new RegExp(`^(\\| \`${escapeRegExp(ENTRY)}\` \\|.*\\| \`)[0-9a-f]{7,40}(\` \\|)$`, "m");
	if (!row.test(text)) throw new Error(`${README} has no pinned-commit table row for ${ENTRY}`);
	return text
		.replace(row, `$1${release.sha.slice(0, 7)}$2`)
		.replace(
			new RegExp(`${escapeRegExp(ENTRY)}@\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?`, "g"),
			`${ENTRY}@${release.version}`,
		);
}

/** The commit a tag names in `git ls-remote` output: the peeled `^{}` line for an annotated tag, else the tag itself. */
export function tagCommit(lsRemote: string, tag: string): string | undefined {
	const refs = new Map(
		lsRemote
			.split("\n")
			.map(line => line.trim().split(/\s+/))
			.filter(parts => parts.length === 2)
			.map(([sha, ref]) => [ref, sha] as const),
	);
	return refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`);
}

/** The canonical `SCRUB_NAME` / `SCRUB_EMAIL` identity from an identity-scrub.conf. */
export function scrubIdentity(conf: string): { name: string; email: string } {
	const value = (key: string): string => {
		const match = conf.match(new RegExp(`^${key}="([^"]+)"`, "m"));
		if (!match?.[1]) throw new Error(`${SCRUB_CONFIG} sets no ${key}`);
		return match[1];
	};
	return { name: value("SCRUB_NAME"), email: value("SCRUB_EMAIL") };
}

/** The `version` field of a package.json. */
function packageVersion(json: string, where: string): string {
	const pkg: unknown = JSON.parse(json);
	if (pkg && typeof pkg === "object" && "version" in pkg && typeof pkg.version === "string") return pkg.version;
	throw new Error(`${where} has no version`);
}

/**
 * `bun run` puts this repo's node_modules/.bin first on PATH, and that holds the omp devDependency, which can be older
 * than the omp mort-market's pictures were drawn with. Every command here uses the user's own tools instead.
 */
const PATH = (process.env.PATH ?? "")
	.split(path.delimiter)
	.filter(dir => path.basename(dir) !== ".bin" || path.basename(path.dirname(dir)) !== "node_modules")
	.join(path.delimiter);

function run(argv: string[], cwd: string, env?: Record<string, string>): string {
	const proc = Bun.spawnSync(argv, { cwd, env: { ...process.env, PATH, ...env }, stdout: "pipe", stderr: "pipe" });
	if (proc.exitCode !== 0) {
		throw new Error(`${argv.join(" ")} failed (exit ${proc.exitCode}):\n${proc.stderr.toString().trim()}`);
	}
	return proc.stdout.toString();
}

/** Runs a step whose own output the user should see (picture generation, catalog checks). */
function show(argv: string[], cwd: string): void {
	const proc = Bun.spawnSync(argv, { cwd, env: { ...process.env, PATH }, stdout: "inherit", stderr: "inherit" });
	if (proc.exitCode !== 0) throw new Error(`${argv.join(" ")} failed (exit ${proc.exitCode})`);
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const unknown = args.filter(a => a !== "--dry-run");
	if (unknown.length > 0) throw new Error(`unknown argument ${unknown.join(" ")}; usage: update-market [--dry-run]`);
	const dryRun = args.includes("--dry-run");

	const root = path.resolve(import.meta.dir, "..");
	const version = packageVersion(await Bun.file(path.join(root, "package.json")).text(), "package.json");
	const tag = `v${version}`;

	const sha = tagCommit(run(["git", "ls-remote", "--tags", "origin", `refs/tags/${tag}*`], root), tag);
	if (!sha) {
		throw new Error(
			`${tag} (package.json ${version}) is not on origin: tag the release commit and push the tag first`,
		);
	}
	run(["git", "fetch", "-q", "--no-tags", "origin", `refs/tags/${tag}`], root);
	const tagged = packageVersion(run(["git", "show", `${sha}:package.json`], root), `package.json at ${tag}`);
	if (tagged !== version) {
		throw new Error(`${tag} on origin is ${sha.slice(0, 7)}, whose package.json says ${tagged}, not ${version}`);
	}
	const release: Release = { version, sha };
	console.log(`${ENTRY} ${tag} -> ${sha}`);

	if (!Bun.which("omp", { PATH }))
		throw new Error("omp is not on PATH; mort-market draws its README pictures with it");
	const tmp = mkdtempSync(path.join(os.tmpdir(), "mort-market-"));
	try {
		const market = path.join(tmp, "mort-market");
		run(["git", "clone", "-q", "--depth", "1", MARKET_URL, market], tmp);
		for (const [file, update] of [
			[CATALOG, updateCatalog],
			[README, updateReadme],
		] as const) {
			const target = Bun.file(path.join(market, file));
			await Bun.write(target, update(await target.text(), release));
		}
		run(["git", "update-index", "--cacheinfo", `160000,${sha},${SUBMODULE}`], market);
		if (run(["git", "status", "--porcelain"], market).trim() === "") {
			console.log(`mort-market already pins ${ENTRY} ${tag} at ${sha.slice(0, 7)}; nothing to do`);
			return;
		}

		show(["bun", "scripts/screenshots.ts"], market);
		show(["scripts/check-pins.sh"], market);
		show(["bun", "scripts/screenshots.ts", "--check"], market);
		run(["git", "add", "-A"], market);
		console.log(run(["git", "diff", "--cached", "--stat"], market));
		console.log(run(["git", "diff", "--cached", "--", ".", ":(exclude)docs/images"], market));
		if (dryRun) {
			console.log("dry run: nothing committed or pushed");
			return;
		}

		const { name, email } = scrubIdentity(await Bun.file(path.join(market, SCRUB_CONFIG)).text());
		const identity = {
			GIT_AUTHOR_NAME: name,
			GIT_AUTHOR_EMAIL: email,
			GIT_COMMITTER_NAME: name,
			GIT_COMMITTER_EMAIL: email,
		};
		run(["git", "commit", "-q", "-m", `${ENTRY}: ${tag}`, "-m", `Pin ${REPO} at ${sha}.`], market, identity);
		show(["git", "push", "origin", "HEAD:main"], market);
		console.log(`mort-market now pins ${ENTRY} ${tag} at ${sha.slice(0, 7)}`);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`update-market: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
}
