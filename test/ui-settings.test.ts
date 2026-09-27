import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	DEFAULT_WIDGET_SETTINGS,
	loadWidgetSettings,
	nextDetail,
	oppositePosition,
	saveWidgetSettings,
} from "../src/ui-settings";

const tmpFile = path.join(os.tmpdir(), `worktrunk-ui-settings-${process.pid}.json`);

afterEach(async () => {
	await fs.rm(tmpFile, { force: true });
});

describe("loadWidgetSettings", () => {
	test("falls back to defaults when the file is missing", async () => {
		expect(await loadWidgetSettings(tmpFile)).toEqual(DEFAULT_WIDGET_SETTINGS);
	});

	test("falls back to defaults when the file is malformed JSON", async () => {
		await fs.writeFile(tmpFile, "not json", "utf8");
		expect(await loadWidgetSettings(tmpFile)).toEqual(DEFAULT_WIDGET_SETTINGS);
	});

	test("falls back field-by-field when values are invalid", async () => {
		await fs.writeFile(tmpFile, JSON.stringify({ detail: "extreme", position: "below" }), "utf8");
		expect(await loadWidgetSettings(tmpFile)).toEqual({ detail: DEFAULT_WIDGET_SETTINGS.detail, position: "below" });
	});

	test("round-trips a saved value", async () => {
		await saveWidgetSettings({ detail: "minimal", position: "below" }, tmpFile);
		expect(await loadWidgetSettings(tmpFile)).toEqual({ detail: "minimal", position: "below" });
	});
});

describe("nextDetail", () => {
	test("cycles off -> minimal -> compact -> full -> off", () => {
		expect(nextDetail("off")).toBe("minimal");
		expect(nextDetail("minimal")).toBe("compact");
		expect(nextDetail("compact")).toBe("full");
		expect(nextDetail("full")).toBe("off");
	});
});

describe("oppositePosition", () => {
	test("flips above/below", () => {
		expect(oppositePosition("above")).toBe("below");
		expect(oppositePosition("below")).toBe("above");
	});
});
