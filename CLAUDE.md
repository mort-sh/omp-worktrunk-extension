# worktrunk-extension

Worktrunk (`wt` / `git-wt`) worktree management integrated into omp.
An omp coding-agent extension providing an LLM-callable tool, `/wt-manage` slash command,
and a configurable TUI widget — all backed by the `worktrunk` CLI.

---

## Before Starting Any Task

Before research, planning, or file edits, verify user intent first.
The `.claude/rules/intent-gate.md` rule enforces this; when context is missing,
call `.claude/skills/intent-clarifier/` and use the `AskUserQuestion` tool.

Summary:
- New feature, porting, design, scope-ambiguous requests require intent confirmation
- Questions via `AskUserQuestion` tool only (no plain-text question then wait)
- No file writes, external research, or plan finalisation before confirmation

---

## Tech Stack

| Layer | Tool |
|-------|------|
| Runtime | Bun >=1.3.7 |
| Language | TypeScript (strict, ESNext, Bundler resolution) |
| Linter/Formatter | Biome 2.x (`check src test scripts`) |
| Type check | `tsc --noEmit` via `bun run check` |
| Test | `bun test` |
| Install | `bun run install-extension` (idempotent omp user config) |
| Peer env | `@oh-my-pi/pi-coding-agent ^18`, `@oh-my-pi/pi-tui ^18` |

### Formatting conventions (Biome)
- Indent: **tabs**, width 3
- Line width: 120
- Line endings: LF
- Quotes: double
- Trailing commas: all
- Semicolons: always

---

## Project Layout

```
src/
  extension.ts      # omp entry point — registers tools, slash commands, widgets
  render.ts         # TUI widget rendering
  ui-settings.ts    # widget config persistence
  wt/
    actions.ts      # wt CLI invocation wrappers
    runner.ts       # child-process runner
    status.ts       # status parsing
    types.ts        # shared types
scripts/
  install.ts        # bun run install-extension
test/
  render.test.ts
  ui-settings.test.ts
  wt.test.ts
```

---

## Development Commands

| Command | Purpose |
|---------|---------|
| `bun run check` | TypeScript type check (tsc --noEmit) |
| `bun run lint` | Biome lint + format check |
| `bun test` | Run all tests |
| `bun run install-extension` | Register extension in omp user config |

Run `bun run check && bun run lint` before committing.

---

## Conventions

- Commits: Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`).
- Every behavior change ships with `bun test` coverage (test-first not required).

---

## Orchestrator Routing Protocol

When a user request arrives, do not unconditionally run a full pipeline. The main session
decides in order:

### 1. Does this need code inspection?
If understanding the request requires reading code, prefer spawning `code-researcher` first
to get a summary, rather than reading files directly in the main session (keeps routing
context clean).

### 2. Agent scope
Only agents present in `.claude/agents/` may be spawned. No ad-hoc agent creation.

---

## Notes on Windows / PATH

This extension prefers `git-wt` over `wt` on Windows (the latter collides with Windows
Terminal). Ensure `git-wt` is on `PATH` when running on Windows.
