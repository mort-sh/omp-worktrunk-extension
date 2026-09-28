---
phase: 0
completed: 2026-09-27
status: done
advisor_status: n/a
track: full
---

# Phase 0 — Target Path & Pre-collected Answers

## Summary

Target project: `omp-extensions\worktrunk-extension` (Bun + TypeScript omp extension wrapping worktrunk `wt`/`git-wt`). No existing `.claude/` or `.cursor/` → route: fresh-setup. Request name: `worktrunk-extension-setup`. Mode: Full (standard). Response language to user: English.

## Pre-collected Answers

| Item | Answer | Source | Option label (verbatim) |
|------|------|-----------|----------------|
| Path | omp-extensions\worktrunk-extension | AskUserQuestion#1 | Current directory |
| A1 Name/description | worktrunk-extension — Worktrunk (wt / git-wt) worktree management integrated into omp | AskUserQuestion#1 | worktrunk-extension |
| A2 Type | Library / plugin extension | AskUserQuestion#1 | Library / plugin extension |
| A3 Solo/team | Solo | AskUserQuestion#1 | Solo |
| A5 Performance | Balanced | AskUserQuestion#2 | Balanced (Recommended) |
| A6 Quality axes | Strict Coding; Frontend design / UX; Agent pipeline | AskUserQuestion#2 | Strict Coding ; Frontend design / UX ; Agent pipeline |
| A7 Frequency | Mid | AskUserQuestion#2 | Mid (3x/week ~ daily) |
| A8 Maturity | Team-shared tool | AskUserQuestion#3 | Team-shared tool |
| A9 Complexity | Medium | AskUserQuestion#3 | Medium |
| A10 Scale | Slim | AskUserQuestion#3 | Slim (3-5 SKILL.md/agents, reviewer 0, ~10 files, 15-25min) |

## Files Generated

- `docs/worktrunk-extension-setup/00-target-path.md`

## Context for Next Phase

- Route: fresh-setup (no existing harness).
- Stack: Bun >=1.3.7, TypeScript (tsc --noEmit), Biome lint, `bun test`; omp extension entry `src/extension.ts`; TUI widgets via `@oh-my-pi/pi-tui`.
- Agreed Scope: Slim (A10) — note tension with A6 (3 axes incl. Frontend UX + Agent pipeline) and A8 (Team-shared); Slim takes precedence: reviewer 0, ~10 files.
- User global rules (~/.claude/CLAUDE.md) already cover: commit on finish, use `bun add` for deps, `bun audit`, worktrunk usage — do not duplicate in project CLAUDE.md.
- Respond to user in English; file contents in English.

## Escalations

없음

## Next Steps

- Phase 1-2: phase-setup (fresh-setup playbook).
