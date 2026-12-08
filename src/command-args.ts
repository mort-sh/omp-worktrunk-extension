/** Parsed slash-command arguments: ordered positionals, boolean flags and `--flag value` pairs. */
export interface ParsedCommandArgs {
	positionals: string[];
	flags: Set<string>;
	values: Map<string, string>;
}

/**
 * Whitespace-split `input`. Tokens starting with `--` are flags (stored without the dashes). A flag listed in
 * `valueFlags` takes the next token (or the `--flag=value` suffix) as its value; all other tokens, including a lone `-`
 * and single-dash tokens, stay positional.
 */
export function parseCommandArgs(input: string, valueFlags: readonly string[] = []): ParsedCommandArgs {
	const positionals: string[] = [];
	const flags = new Set<string>();
	const values = new Map<string, string>();
	const tokens = input.split(/\s+/).filter(token => token.length > 0);
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i] as string;
		if (!token.startsWith("--") || token === "--") {
			positionals.push(token);
			continue;
		}
		const eq = token.indexOf("=");
		const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
		if (valueFlags.includes(name)) {
			if (eq !== -1) {
				values.set(name, token.slice(eq + 1));
			} else if (i + 1 < tokens.length) {
				values.set(name, tokens[++i] as string);
			} else {
				flags.add(name);
			}
		} else {
			flags.add(name);
		}
	}
	return { positionals, flags, values };
}
