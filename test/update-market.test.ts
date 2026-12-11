import { describe, expect, test } from "bun:test";
import { ENTRY, REPO, scrubIdentity, tagCommit, updateCatalog, updateReadme } from "../scripts/update-market";

const OLD = "bcf973323b56ba7c784159c0cf61b4228e66db1e";
const NEW = "f8a9aeef83bbb029cf7c34d757247bdb14c38ebc";
const release = { version: "0.2.0", sha: NEW };

const sidebar = {
	name: "omp-sidebar-extension",
	source: { source: "github", repo: "mort-sh/omp-sidebar-extension", sha: OLD },
	version: "0.1.0",
};
const catalog = (entry: Record<string, unknown>): string =>
	`${JSON.stringify({ name: "mort-market", plugins: [sidebar, entry] }, null, 2)}\n`;
const worktrunk = {
	name: ENTRY,
	source: { source: "github", repo: REPO, sha: OLD },
	displayName: "omp Worktrunk",
	version: "0.1.0",
	license: "MIT",
};

describe("updateCatalog", () => {
	test("pins this entry to the release and leaves the rest of the file as it was", () => {
		const updated = updateCatalog(catalog(worktrunk), release);
		const expected = catalog({ ...worktrunk, source: { ...worktrunk.source, sha: NEW }, version: "0.2.0" });
		expect(updated).toBe(expected);
	});

	test("returns the input unchanged when the release is already pinned", () => {
		const current = catalog({ ...worktrunk, source: { ...worktrunk.source, sha: NEW }, version: "0.2.0" });
		expect(updateCatalog(current, release)).toBe(current);
	});

	test("refuses a missing entry or a source that is not this repo on GitHub", () => {
		expect(() => updateCatalog(`${JSON.stringify({ plugins: [sidebar] })}\n`, release)).toThrow("no");
		expect(() => updateCatalog(catalog({ ...worktrunk, source: "./plugins/x" }), release)).toThrow("by hand");
		expect(() =>
			updateCatalog(
				catalog({ ...worktrunk, source: { source: "github", repo: "someone/else", sha: OLD } }),
				release,
			),
		).toThrow("by hand");
	});
});

describe("updateReadme", () => {
	const readme = [
		`<img alt="discover listing omp-sidebar-extension@0.1.0, ${ENTRY}@0.1.0 and omp-tui@0.1.0">`,
		"| Entry | Source | Commit |",
		"|---|---|---|",
		"| `omp-sidebar-extension` | `github`, `mort-sh/omp-sidebar-extension` | `bcf9733` |",
		`| \`${ENTRY}\` | \`github\`, \`${REPO}\` | \`bcf9733\` |`,
		"",
	].join("\n");

	test("moves only this entry's commit cell and version mentions", () => {
		expect(updateReadme(readme, release)).toBe(
			[
				`<img alt="discover listing omp-sidebar-extension@0.1.0, ${ENTRY}@0.2.0 and omp-tui@0.1.0">`,
				"| Entry | Source | Commit |",
				"|---|---|---|",
				"| `omp-sidebar-extension` | `github`, `mort-sh/omp-sidebar-extension` | `bcf9733` |",
				`| \`${ENTRY}\` | \`github\`, \`${REPO}\` | \`f8a9aee\` |`,
				"",
			].join("\n"),
		);
	});

	test("fails when the pinned-commit row is gone", () => {
		expect(() => updateReadme("# mort-market\n", release)).toThrow("table row");
	});
});

describe("tagCommit", () => {
	const lsRemote = [
		"8a60611992cf312f98cb291893a42965546d33b8\trefs/tags/v0.2.0",
		`${NEW}\trefs/tags/v0.2.0^{}`,
		`${OLD}\trefs/tags/v0.2.0-rc.1`,
		"",
	].join("\n");

	test("resolves an annotated tag to the commit it peels to", () => {
		expect(tagCommit(lsRemote, "v0.2.0")).toBe(NEW);
	});

	test("resolves a lightweight tag to itself and ignores tags it only prefixes", () => {
		expect(tagCommit(lsRemote, "v0.2.0-rc.1")).toBe(OLD);
		expect(tagCommit(lsRemote, "v0.2")).toBeUndefined();
	});
});

describe("scrubIdentity", () => {
	test("reads the canonical identity commits must carry", () => {
		const conf = '# comment\nSCRUB_NAME="m0rt"\nSCRUB_EMAIL="mort@paradox.zone"\nSCRUB_PRESERVE="\nx <y>\n"\n';
		expect(scrubIdentity(conf)).toEqual({ name: "m0rt", email: "mort@paradox.zone" });
		expect(() => scrubIdentity('SCRUB_NAME="m0rt"\n')).toThrow("SCRUB_EMAIL");
	});
});
