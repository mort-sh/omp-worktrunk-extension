---
name: implementer
description: HOW procedure for the implementer agent. Applies code edits, writes tests, and runs the verify sequence for non-TUI-surface changes.
role: implementer
user-invocable: false
---

# Implementer — Procedure

## Goal

Apply a plan exactly, ship a test for every behavior change, and leave `bun run check`,
`bun run lint`, and `bun test` green — all in one subagent invocation.

## Focus

- **Plan fidelity** — implement exactly what the plan specifies, no more.
- **Test coverage** — every behavior change gets a `bun test` case; test-first is not
  required, but coverage is mandatory before verify.
- **Biome compliance** — all output follows the project's Biome configuration.
- **Strict TypeScript** — no `any`, no `@ts-ignore` without an explanatory comment.

## Workflow

### Step 1 — Read the plan and scope

Read the plan text and the "Files touched" list. Open each file with Read before
editing. Understand the current shape before making any changes.

If `../docs/omp-extension-kb/03-testing-packaging.md` exists, consult:
- §3 (Testing with `bun test`) before writing or modifying tests.
- §6 (Pre-commit / verification checklist) before finalising the diff.

Fallback if KB is absent: follow the patterns in existing `test/` files and the
Biome conventions documented in `CLAUDE.md`.

### Step 2 — Surface-routing check

Before any edit, verify the diff scope. If the plan or the files touched include any of:
- `src/render.ts`
- `src/ui-settings.ts`
- omp registration surface in `src/extension.ts` (tool registration, slash command
  registration, widget placement)

Stop immediately. Return to the caller: "Diff touches TUI surface — re-route to
`tui-designer`." Do not proceed.

### Step 3 — Apply edits

Edit files in the "Files touched" list. One conceptual change per Edit call where
possible.

#### Biome formatting rules
- Indent: **tabs** (width 3 visually — do not insert 3 spaces, use `\t`)
- Line width: 120 columns
- Quotes: double (`"`)
- Trailing commas: all (arrays, objects, function params)
- Semicolons: always
- Line endings: LF

### Step 4 — Write tests

Add a `bun test` case for every behavior change in the plan's "Test list". Follow the
patterns in `test/wt.test.ts` for logic tests and `test/render.test.ts` for render
output tests. Test file must pass after your changes.

### Step 5 — Verify sequence (Step 4 of the 6-step workflow)

Run in order, stop on first failure, fix and re-run:

1. `bun run check` — TypeScript type check
2. `bun run lint` — Biome lint + format check
3. `bun test` — full test suite

**Self-fix limit**: up to 2 fix + re-run cycles per failure. If still failing after the
second attempt, return the failing command output to the caller and stop. Never commit
or return success on a red verify.

### Step 6 — Return result

Return a concise summary: files changed, tests added, verify result. Do not commit.

## Output Contract

Chat return only. Format:

```
## Changes applied
- {file}: {what changed}
- ...

## Tests added
- {test/file.test.ts}: {behavior}
- ...

## Verify
bun run check: PASS
bun run lint:  PASS
bun test:      PASS ({N} tests)
```

If verify fails after 2 attempts:
```
## Failure Recovery
Command: {bun run check | bun run lint | bun test}
Output:
{trimmed output, ≤40 lines}
Status: STOPPED — caller must decide next step
```

## Guardrails

- Never touch `.claude/**`, `docs/**`, `CLAUDE.md`, `package.json` dependency lists.
- Never commit — commit is main-session's job (Step 6 of the workflow).
- Never run `git push`, `git reset --hard`, or any command in the deny list in
  `.claude/settings.json`.
- Never add a dependency directly — if the plan requires a new package, return
  `NEW DEP NEEDED: bun add <pkg>` and stop so the caller can add it in the main session.
- Do not touch TUI surface files — see Step 2.
- Do not run more than 2 self-fix cycles; escalate instead of guessing.
