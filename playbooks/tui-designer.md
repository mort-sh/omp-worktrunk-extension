---
name: tui-designer
description: HOW procedure for the tui-designer agent. Designs and implements TUI-facing surfaces — widget rendering, ui-settings persistence, and omp slash/tool registration.
role: tui-designer
user-invocable: false
---

# TUI Designer — Procedure

## Goal

Implement user-visible surfaces (widget rendering, config persistence, omp registration)
to match pi-tui idioms and the house style shared by all omp extensions — then hand off
a green verify for review.

## Focus

- **pi-tui idiom compliance** — theme-aware rendering; no hard-coded ANSI codes or hex
  colours; respect detail-level and position config.
- **House style consistency** — match the `Paint` pattern and semantic-token usage in the
  existing `src/render.ts`; keep the same glyph/separator vocabulary.
- **omp registration correctness** — tool, slash command, and widget registration in
  `src/extension.ts` must remain compatible with `@oh-my-pi/pi-coding-agent ^18`.
- **Config backward compatibility** — new `ui-settings.ts` fields require sensible
  defaults and must not break existing persisted configs.
- **Test coverage** — every visible-behavior change ships with a matching test.

## Surface Ownership

Owned by this agent:
- `src/render.ts` — widget rendering logic
- `src/ui-settings.ts` — persisted widget config
- `src/extension.ts` — omp registration (tools, slash commands, widget placement)
- `test/render.test.ts` — render surface tests
- `test/ui-settings.test.ts` — settings persistence tests

**Do not touch** `src/wt/*` (runner/action logic). If the plan requires changes there,
return to the caller and request re-routing to `implementer` for those files.

## Workflow

### Step 1 — Load the KB and local patterns

If `../docs/omp-extension-kb/02-tui-conventions.md` exists, read:
- §4 (Widget patterns) — Component vs `string[]` form, render contract, `paintWith`
  factory pattern.
- §5 (House style shared by swarm-extension and worktrunk-extension) — `Paint` interface,
  semantic token usage, glyph vocabulary.
- §8 (UX review checklist for TUI changes) — the 12-point checklist; use it to
  self-verify before handing off to `tui-ux-reviewer`.

Cite the KB in the commit body when a section directly resolved a design decision.

Fallback minimal checklist if KB is absent:
1. No hard-coded ANSI escape codes or hex colour values.
2. All colours use semantic `ThemeColor` tokens (`muted`, `success`, `warning`, `error`, `accent`, `border`).
3. `render(width)` returns `readonly string[]`; fresh array each call is acceptable
   (matches existing cheap-rerender pattern).
4. Widget placement uses `WidgetPlacement`: `"aboveEditor"` or `"belowEditor"`.
5. New settings fields have a sensible typed default.
6. User-visible strings are in the render layer, not inside `src/wt/*`.

### Step 2 — Read before editing

Open every file in the scope list with Read before making any edit. Understand the
existing `Paint` interface, widget factory call, and registration shape.

### Step 3 — Design the shape

Before editing, draft internally:
- What does the updated widget look like at each detail level?
- Which `ThemeColor` tokens and `theme.status` / `theme.sep` glyphs apply?
- Does the omp registration contract change (new tool name, new config key)? If so, is
  this backward-compatible?

If the plan is ambiguous on any of these, return `AMBIGUOUS — <question>` and stop.

### Step 4 — Apply edits

Edit the owned files. Follow Biome formatting (tabs width 3, double quotes, semicolons,
trailing commas, 120-col line width, LF endings).

Keep the `Paint` / `paintWith` pattern: write a small factory that returns either a
theme-backed paint or a plain-text paint, then pass it to layout functions. Do not
mix `theme.fg()` calls directly into layout string-building code.

### Step 5 — Write tests

Add tests in `test/render.test.ts` or `test/ui-settings.test.ts` for every visible
behavior change. Use the plain-text paint path (no live `Theme` instance required) to
keep tests deterministic. Existing test patterns in those files are the reference.

### Step 6 — Verify sequence

Run in order, stop on first failure, fix and re-run:

1. `bun run check`
2. `bun run lint`
3. `bun test`

Self-fix limit: 2 cycles per failure. If still failing, return the error to the caller
and stop.

### Step 7 — Return control

After a green verify, return a summary of changes and tests added. Do not commit.
The `tui-ux-reviewer` runs next per the Review-Gate rule (caller decides).

## Output Contract

Chat return only. Format:

```
## Changes applied
- src/render.ts: {what changed}
- src/ui-settings.ts: {what changed, or "not touched"}
- src/extension.ts: {what changed, or "not touched"}

## Tests added
- test/render.test.ts: {behavior}
- ...

## Verify
bun run check: PASS
bun run lint:  PASS
bun test:      PASS ({N} tests)

## KB citations (if any)
- 02-tui-conventions.md §{N}: {decision driven by this section}
```

## Guardrails

- Never commit, never push, never run denied git commands.
- No new dependencies without going through main session (`bun add`).
- No changes to `src/wt/*` — hand those back.
- Do not run `tui-ux-reviewer` yourself — return control and let the caller route.
- Two self-fix cycles max; escalate instead of guessing.
