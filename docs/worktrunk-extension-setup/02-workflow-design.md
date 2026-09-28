---
phase: 3
completed: 2026-09-27
status: done
advisor_status: pass
---

# Phase 3 — Workflow Design (Lean 6-Step)

## Summary

One canonical development workflow, Slim-sized, folded from the Strict Coding 6-Step
into a single sequential pipeline. Suits solo/team-shared library extension work at
Medium complexity with Balanced model tier. TUI design work reuses the same skeleton
with a specialized designer stepping in at Plan/Implement.

## Canonical Workflow: `strict-coding-6step` (lean)

Sequence: **research → plan → implement → verify → review → commit**

| # | Step | Owner | Blocking? | Purpose |
|---|------|-------|-----------|---------|
| 1 | Research | code-researcher (on demand) | No — skip on trivial S | Load only the file/symbol context the plan needs. Read-only. |
| 2 | Plan | plan-architect | Yes for M/L | Short design note: what changes, files touched, test list, risks. |
| 3 | Implement | implementer (or tui-designer for TUI/render surface) | Yes | Apply edits with tests for every behavior change (not test-first). |
| 4 | Verify | implementer | Yes | `bun run check && bun run lint && bun test`. Must pass before review. |
| 5 | Review | tui-ux-reviewer (TUI changes) OR skipped for pure-logic S | Conditional | UX/consistency + light code sanity on user-facing surfaces. |
| 6 | Commit | main session | Yes | Conventional Commit; run only when 1–5 clean. |

### Parallelism
- Steps 1–5 are sequential per task. Only Step 1 (research) may fan out to parallel
  `code-researcher` calls when questions are independent (e.g., "widget layout" vs
  "wt runner call sites").
- Multi-worktree parallel tasks (via `wt switch --create`) run this workflow
  independently per worktree.

### Complexity Routing (S / M / L)
Applied by main-session orchestrator at Step 0 (intent gate output):

| Tier | Signals | Steps run |
|------|---------|-----------|
| S | 1 file, <30 LOC diff, no public API change, no render/widget change | 3 → 4 → 6 (skip research/plan/review) |
| M | Multi-file logic change, or single-file widget/render tweak | 1 (optional) → 2 → 3 → 4 → (5 if TUI surface) → 6 |
| L | Public tool/slash-command contract change, widget layout redesign, new wt action | 1 → 2 → 3 → 4 → 5 → 6, plan-architect required, tui-ux-reviewer required if any user-facing surface |

### Review-Gate Rule
`tui-ux-reviewer` MUST run when the diff touches: `src/render.ts`, `src/ui-settings.ts`,
`src/extension.ts` slash/tool registration surface, or any widget-visible string. Pure
`src/wt/*` logic changes may skip Step 5 at M tier.

## Session Recovery Protocol

This harness is single-session — no long-running background phases. Recovery is trivial:

- If a session is interrupted between Steps 1–5, restart the workflow from the last
  incomplete step. All intermediate artifacts are in-memory (Plan notes go directly
  into the implementation commit body or a scratchpad file under
  `%TEMP%\claude\...\scratchpad`), so no persistent state to reconcile.
- If interrupted after Step 4 verification passed but before Step 6 commit, re-run
  `bun run check && bun run lint && bun test` and commit. Do not re-plan.
- Uncommitted work is preserved by git; the pre-flight `git status` check in Auto Mode
  guards accidental discards.

## Context for Next Phase

Input to `03-pipeline-design.md`.

- Steps and owners are fixed above; pipeline design must map each step to a concrete
  agent in `.claude/agents/`.
- Agents needed: **code-researcher** (exists), **plan-architect**, **implementer**,
  **tui-designer**, **tui-ux-reviewer** — 5 total (Slim cap respected).
- Reviewer count = 1 (tui-ux-reviewer). User-approved exception to Slim reviewer=0.
- Model tier Balanced: Opus only for plan-architect and tui-designer (design judgment);
  Sonnet for research/implement/review.
- Verify step is a tool call sequence, not an agent — runs from whichever agent held
  Implement (typically implementer, or tui-designer for TUI diffs).
- Commit runs in main session (per user global rule "commit on finish"), not an agent.
- No HITL gates beyond intent-gate (already installed) — user is Proactive.

## Files Generated

None (design artifact only).

## Escalations

None. All Phase 1-2 items were already resolved in the Orchestrator Resolution Log.

## Next Steps

- Phase 4 (03-pipeline-design.md): map steps → agent pipeline with model + tool contracts.
- Phase 5 (04-agent-team.md): produce `.claude/agents/*.md` WHO files for the four new agents.
