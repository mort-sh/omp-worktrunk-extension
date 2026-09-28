---
phase: 6
completed: 2026-09-27
status: done
advisor_status: pass
---

# Phase 6 — Skill Specs

## Summary

Five new files produced: one user-facing skill (`ship-change`) and four agent-only
playbooks (`plan-architect`, `implementer`, `tui-designer`, `tui-ux-reviewer`). This
stays within the Slim ≤5 limit.

HOW detail was extracted from the four new WHO files (plan-architect, implementer,
tui-designer, tui-ux-reviewer) and placed in their respective playbooks. The WHO files
are now lean (~25 lines) with playbook pointers. Two existing files were updated:
`intent-clarifier/SKILL.md` (translated to English, narrowed to L-tier-only trigger)
and `code-researcher.md` (translated to English throughout).

KB references are inline citations, not copies: `tui-designer` and `tui-ux-reviewer`
playbooks cite `02-tui-conventions.md` §4, §5, §8; `implementer` and `plan-architect`
playbooks cite `03-testing-packaging.md` §3, §6. All four playbooks include fallback
minimal checklists for when the KB is absent.

## Agent Model Table

| Agent | Model | Rationale |
|-------|-------|-----------|
| code-researcher | sonnet | Read-only summarisation; no design judgment needed |
| plan-architect | opus | Design judgment: file selection, risk assessment, backward-compat decisions |
| implementer | sonnet | Execution: mechanical code edits + verify sequence |
| tui-designer | opus | Design judgment: pi-tui idiom decisions, `Paint` pattern, theme token selection |
| tui-ux-reviewer | sonnet | Review: checklist application, finding triage; no design synthesis needed |

## Skills Created

| File | Owner agent | Location case | Description |
|------|-------------|--------------|-------------|
| `.claude/skills/ship-change/SKILL.md` | main session (user entry) | A | User-facing 6-step workflow entry; routes S/M/L per CLAUDE.md |
| `playbooks/plan-architect.md` | plan-architect | B | HOW procedure: absorb intent, KB lookup, draft design note |
| `playbooks/implementer.md` | implementer | B | HOW procedure: apply plan, write tests, run verify sequence |
| `playbooks/tui-designer.md` | tui-designer | B | HOW procedure: load KB, design TUI surface, run verify |
| `playbooks/tui-ux-reviewer.md` | tui-ux-reviewer | B | HOW procedure: apply §8 checklist, return tagged findings |

## allowed_dirs Consolidation

| Agent | allowed_dirs | Notes |
|-------|-------------|-------|
| code-researcher | `[]` | Read-only; no write dirs needed |
| plan-architect | `["docs/plans"]` | L-tier plan scratch only |
| implementer | `["src", "test", "scripts"]` | Full implementation surface |
| tui-designer | `["src", "test"]` | TUI surface; scripts not in scope |
| tui-ux-reviewer | `[]` | Read-only reviewer |

Phase 7 ownership-guard hook input: `src/`, `test/`, `scripts/`, `docs/plans/` are the only writable dirs; implementer and tui-designer share `src/` and `test/` (soft boundary enforced by routing prompt).

## Location Decisions

All four agent playbooks are Case B (`playbooks/`). The project uses an orchestrator
pattern (main session = pure router; subagents execute domain logic). Placing playbooks
in `playbooks/` keeps them off the automatic `.claude/skills/` discovery path and
ensures they cannot be invoked directly by the main session outside of agent calls.

`ship-change` is Case A (`.claude/skills/`) because it is the user-facing entry point
for `/ship-change`. It contains workflow routing guidance, not orchestration code.

**Orchestrator pattern compliance**: all Case B files are in `playbooks/` — none
accidentally placed in `.claude/skills/`. Verified.

## Final Agent-Skill Mapping

| Agent WHO file | Playbook reference | File exists |
|---------------|-------------------|-------------|
| `.claude/agents/code-researcher.md` | none (no HOW playbook; agent is self-contained) | n/a |
| `.claude/agents/plan-architect.md` | `playbooks/plan-architect.md` | yes |
| `.claude/agents/implementer.md` | `playbooks/implementer.md` | yes |
| `.claude/agents/tui-designer.md` | `playbooks/tui-designer.md` | yes |
| `.claude/agents/tui-ux-reviewer.md` | `playbooks/tui-ux-reviewer.md` | yes |

Agent WHO files reference their playbooks in a `## Playbook` section. Paths verified
against generated files.

## Files Generated

### `.claude/skills/**/SKILL.md` (Case A)

- `.claude/skills/ship-change/SKILL.md`

### `playbooks/*.md` (Case B)

- `playbooks/plan-architect.md`
- `playbooks/implementer.md`
- `playbooks/tui-designer.md`
- `playbooks/tui-ux-reviewer.md`

### Updated (not new)

- `.claude/skills/intent-clarifier/SKILL.md` — translated to English; trigger narrowed
  to L-tier-only (was: all create/port/design requests).
- `.claude/agents/code-researcher.md` — translated to English throughout.
- `.claude/agents/plan-architect.md` — slimmed to ~25 lines; HOW moved to playbook.
- `.claude/agents/implementer.md` — slimmed; HOW moved to playbook.
- `.claude/agents/tui-designer.md` — slimmed; HOW moved to playbook.
- `.claude/agents/tui-ux-reviewer.md` — slimmed; HOW moved to playbook.

## Context for Next Phase

### allowed_dirs summary (Phase 7 hook input)

```
src/            → implementer, tui-designer (shared; routing by CLAUDE.md prompt)
test/           → implementer, tui-designer (shared)
scripts/        → implementer only
docs/plans/  → plan-architect only (L-tier scratch)
```

Suggested ownership guard check for Phase 7:
- Writes to `src/render.ts` or `src/ui-settings.ts` from implementer → warn.
- Writes to `src/wt/*` from tui-designer → warn.
- Writes outside the four dirs above from any subagent → block.

### Skill location cases

| Skill | Case | Path |
|-------|------|------|
| ship-change | A | `.claude/skills/ship-change/SKILL.md` |
| plan-architect procedure | B | `playbooks/plan-architect.md` |
| implementer procedure | B | `playbooks/implementer.md` |
| tui-designer procedure | B | `playbooks/tui-designer.md` |
| tui-ux-reviewer procedure | B | `playbooks/tui-ux-reviewer.md` |

### Orchestrator pattern

Yes. Main session is pure router. No skill in `.claude/skills/` (except `ship-change`)
should be invoked by subagents.

### Ownership guard needed

Yes, for `src/render.ts` / `src/ui-settings.ts` (tui-designer-only surface) and
`src/wt/*` (implementer-only surface). Currently a soft boundary via routing prompt.
Phase 7 can harden this with a hook.

## Escalations

[NOTE] `code-researcher` playbook: this agent is self-contained and its WHO file is
already lean and English. No separate playbook was created. If the team needs a deeper
procedure (e.g. cbm integration), a `playbooks/code-researcher.md` can be added later.

[NOTE] KB files are referenced by section number and name in all four playbooks. Actual
section content was verified against `02-tui-conventions.md` and `03-testing-packaging.md`
at the time of writing. If KB sections are renumbered, update the playbook references.

[NOTE] Soft boundary between `implementer` and `tui-designer` for `src/` and `test/`
directories: both agents have write access to `src/` and `test/` in their `allowed_dirs`,
but surface routing is enforced via CLAUDE.md routing prompt and agent guardrails. Phase 7
may add a hook-level check if stricter enforcement is needed.

## Next Steps

- **Phase 7-8**: `harness-architect:phase-hooks` agent — design and install ownership-guard
  hooks (`src/render.ts` / `src/wt/*` boundary) and optionally add MCP server
  recommendations.
- Optional: extend `playbooks/code-researcher.md` if deeper cbm / codebase-memory
  integration is desired for the research step.
- Optional: consume KB once finalized — the four playbooks already reference the sibling
  KB path and will pick it up automatically when it exists.

## Orchestrator Resolution Log (post Phase 6 advisor)

- Agent frontmatter used unsupported `allowed_tools` / `allowed_dirs` keys (Claude Code reads `tools:`); read-only agents would have inherited all tools → [RESOLVED] converted to `tools:`; write scope moved to a body line per agent.
- plan-architect had no Write tool yet writes L-tier plans → [RESOLVED] `Write` added; plan location moved to `docs/plans/` (+ .gitkeep).
- Unused `WebFetch` on plan-architect / tui-designer → [RESOLVED] removed.
- Biome values duplicated in implementer WHO → [RESOLVED] now points to CLAUDE.md.
