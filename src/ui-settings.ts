/**
 * User preferences for the worktrunk widget: how much detail it shows and whether it sits
 * above or below the prompt. Persisted as JSON in omp's agent dir so they survive sessions.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAgentDir } from "@oh-my-pi/pi-coding-agent";

/**
 * - `off`: no widget.
 * - `minimal`: one line — current branch and its status.
 * - `compact`: titled rule plus the current worktree's row.
 * - `full`: titled rule plus a row for every worktree.
 */
export const WIDGET_DETAILS = ["off", "minimal", "compact", "full"] as const;
export type WidgetDetail = (typeof WIDGET_DETAILS)[number];
/** A detail level that renders something: every `WidgetDetail` except `off`. */
export type WidgetLevel = Exclude<WidgetDetail, "off">;

export const WIDGET_POSITIONS = ["above", "below"] as const;
export type WidgetPosition = (typeof WIDGET_POSITIONS)[number];

export interface WidgetSettings {
	detail: WidgetDetail;
	position: WidgetPosition;
}

export const DEFAULT_WIDGET_SETTINGS: WidgetSettings = { detail: "full", position: "below" };

export function isWidgetDetail(value: unknown): value is WidgetDetail {
	return WIDGET_DETAILS.includes(value as WidgetDetail);
}

export function isWidgetPosition(value: unknown): value is WidgetPosition {
	return WIDGET_POSITIONS.includes(value as WidgetPosition);
}

/** Next detail level, wrapping from `full` back to `off`. */
export function nextDetail(detail: WidgetDetail): WidgetDetail {
	return WIDGET_DETAILS[(WIDGET_DETAILS.indexOf(detail) + 1) % WIDGET_DETAILS.length];
}

export function oppositePosition(position: WidgetPosition): WidgetPosition {
	return position === "above" ? "below" : "above";
}

export function defaultSettingsPath(): string {
	return path.join(getAgentDir(), "worktrunk-extension.json");
}

/** Missing, unreadable, or malformed files fall back to defaults field by field. */
export async function loadWidgetSettings(file = defaultSettingsPath()): Promise<WidgetSettings> {
	let raw: unknown;
	try {
		raw = JSON.parse(await fs.readFile(file, "utf8"));
	} catch {
		return { ...DEFAULT_WIDGET_SETTINGS };
	}
	const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	return {
		detail: isWidgetDetail(data.detail) ? data.detail : DEFAULT_WIDGET_SETTINGS.detail,
		position: isWidgetPosition(data.position) ? data.position : DEFAULT_WIDGET_SETTINGS.position,
	};
}

export async function saveWidgetSettings(settings: WidgetSettings, file = defaultSettingsPath()): Promise<void> {
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, `${JSON.stringify(settings, null, "\t")}\n`, "utf8");
}
