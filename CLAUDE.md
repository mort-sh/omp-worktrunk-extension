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

Main session runs the canonical workflow **research → plan → implement → verify →
review → commit** (see `docs/worktrunk-extension-setup/02-workflow-design.md`).
Routing decisions are made in this order:

### 1. Intent gate
Enforced by `.claude/rules/intent-gate.md`. New feature / porting / design / ambiguous
scope requests must confirm intent via `AskUserQuestion` before any file work.

### 2. Complexity tier (S / M / L)

| Tier | Signals | Steps run |
|------|---------|-----------|
| **S** | 1 file, <30 LOC diff, no public API/widget change | implement → verify → commit |
| **M** | Multi-file logic, or single-file widget/render tweak | (research?) → plan → implement → verify → (review if TUI) → commit |
| **L** | Public tool/slash-command contract change, widget layout redesign, new `wt` action | research → plan → implement → verify → review → commit (plan-architect + tui-ux-reviewer required) |

### 3. Agent routing per step
- **Research (on demand)** → `code-researcher`
- **Plan (M/L)** → `plan-architect`
- **Implement** →
  - Diff touches `src/render.ts`, `src/ui-settings.ts`, or omp registration in
    `src/extension.ts` → `tui-designer`
  - Otherwise → `implementer`
- **Verify (tool sequence, in the implement agent)** → `bun run check` → `bun run lint`
  → `bun test`. Two self-fix attempts max, then stop.
- **Review** → `tui-ux-reviewer` (see Review-Gate below).
- **Commit** → main session only (never a subagent). Conventional Commits.

### 4. Review-Gate rule
`tui-ux-reviewer` MUST run when the diff touches `src/render.ts`, `src/ui-settings.ts`,
the slash/tool/widget registration surface in `src/extension.ts`, or any user-visible
string. Pure `src/wt/*` logic changes may skip review at S/M tier.

### 5. Agent scope
Only agents present in `.claude/agents/` may be spawned. No ad-hoc agent creation.
Current roster (5): `code-researcher`, `plan-architect`, `implementer`, `tui-designer`,
`tui-ux-reviewer`.

### 6. Optional shared KB
If `omp-extensions\docs\omp-extension-kb\` exists, agents may
read `01-extension-api.md`, `02-tui-conventions.md`, and `03-testing-packaging.md` as
authoritative reference. It is written by a separate KB team and is not required.

@import docs/worktrunk-extension-setup/02-workflow-design.md
@import docs/worktrunk-extension-setup/03-pipeline-design.md

---

## Notes on Windows / PATH

This extension prefers `git-wt` over `wt` on Windows (the latter collides with Windows
Terminal). Ensure `git-wt` is on `PATH` when running on Windows.
