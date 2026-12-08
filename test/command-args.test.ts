import { describe, expect, test } from "bun:test";
import { parseCommandArgs } from "../src/command-args";

describe("parseCommandArgs", () => {
	test("splits positionals and boolean flags in order", () => {
		const r = parseCommandArgs("switch --create foo");
		expect(r.positionals).toEqual(["switch", "foo"]);
		expect([...r.flags]).toEqual(["create"]);
		expect(r.values.size).toBe(0);
	});

	test("value flags consume the next token or an =value", () => {
		const a = parseCommandArgs("switch foo --base main --create", ["base"]);
		expect(a.positionals).toEqual(["switch", "foo"]);
		expect(a.values.get("base")).toBe("main");
		expect(a.flags.has("create")).toBe(true);
		expect(parseCommandArgs("switch foo --base=dev", ["base"]).values.get("base")).toBe("dev");
	});

	test("lone and single-dash tokens stay positional; extra whitespace is ignored", () => {
		expect(parseCommandArgs("  switch   -  -x ").positionals).toEqual(["switch", "-", "-x"]);
		expect(parseCommandArgs("").positionals).toEqual([]);
	});

	test("a trailing value flag with no value degrades to a flag", () => {
		const r = parseCommandArgs("switch foo --base", ["base"]);
		expect(r.values.has("base")).toBe(false);
		expect(r.flags.has("base")).toBe(true);
	});
});
