/** A path for comparison: `/` separators, no trailing separator, lower case on Windows (case-insensitive paths). */
export function normalizePath(path: string, windows = process.platform === "win32"): string {
	let normalized = path.replaceAll("\\", "/");
	while (normalized.length > 1 && normalized.endsWith("/") && !/^[A-Za-z]:\/$/.test(normalized)) {
		normalized = normalized.slice(0, -1);
	}
	return windows ? normalized.toLowerCase() : normalized;
}

/** Whether `path` is `dir` or lies inside it (after `normalizePath`). */
export function isSameOrInside(path: string, dir: string, windows = process.platform === "win32"): boolean {
	const p = normalizePath(path, windows);
	const d = normalizePath(dir, windows);
	return p === d || p.startsWith(d.endsWith("/") ? d : `${d}/`);
}
