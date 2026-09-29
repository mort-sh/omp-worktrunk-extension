@AGENTS.md

## Before Starting Any Task

Work autonomously on S and M tier tasks. For L-tier tasks with unresolved decision
branches, `.claude/rules/intent-gate.md` applies: confirm intent via the
`intent-clarifier` skill (`AskUserQuestion`) before planning or editing.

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

Full workflow and pipeline detail: `docs/worktrunk-extension-setup/02-workflow-design.md`,
`docs/worktrunk-extension-setup/03-pipeline-design.md` (read on demand, not auto-loaded).

---

## Claude Code specifics

- `.claude/settings.json` pre-approves `bun run check|lint|fix|test|verify`, read-only `cbm` and git commands, and
  denies force-push, `reset --hard`, `--no-verify` and destructive `cbm` subcommands. A `PostToolUse` hook
  (`.claude/hooks/auto-format.sh`) runs Biome `check --write` after `Write|Edit`; a `PreToolUse` `ownership-guard.sh`
  hook enforces sensitive-path and per-agent write scopes.
- Personal overrides go in `CLAUDE.local.md` and `.claude/settings.local.json` (both gitignored).
- Other sessions may be working in this repo or its siblings under `omp-extensions/`; run `ListAgents` before
  changing shared config.
