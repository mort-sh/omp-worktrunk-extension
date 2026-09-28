---
phase: 4
completed: 2026-09-27
status: done
advisor_status: pass
---

# Phase 4 — Pipeline Design

## Summary

Each workflow step is mapped to a single agent (or a tool sequence for verify/commit).
Slim scope keeps the roster at 5 agents including the existing `code-researcher`. Design
judgment (planning, TUI shape) uses Opus; execution and review use Sonnet.

## Agent Inventory

| Agent | Role | Model | Reviewer? | Reads | Writes |
|-------|------|-------|-----------|-------|--------|
| code-researcher | Read-only code summarization | sonnet | no | Read/Glob/Grep only | none |
| plan-architect | Turn intent into a short design note (files, tests, risks) | opus | no | Read/Glob/Grep, WebFetch | `docs/**/plans/*.md` (scratch only) |
| implementer | Edit source, write tests, run verify sequence | sonnet | no | Read/Glob/Grep | `src/**`, `test/**`, `scripts/**` (never `.claude/**` or `docs/**` structural) |
| tui-designer | Design + implement widget/render/UI-settings surfaces per pi-tui idioms | opus | no | Read/Glob/Grep, WebFetch | `src/render.ts`, `src/ui-settings.ts`, `src/extension.ts` (slash/tool surface), `test/render.test.ts`, `test/ui-settings.test.ts` |
| tui-ux-reviewer | Post-implement review of TUI/user-facing surface for consistency, readability, pi-tui idiom fit | sonnet | yes | Read/Glob/Grep | none (advisory findings returned to caller) |

Total: 5 agents. Cap = 5. OK.

## Pipeline per Step

### Step 1 — Research (on demand)
- Caller: main session orchestrator.
- Invocation: `Agent(subagent_type="code-researcher", ...)` with brief/standard/detailed level.
- Parallel: independent questions may fan out; join before Plan.
- Output: chat summary; nothing written to disk.

### Step 2 — Plan (M/L only)
- Caller: main session.
- Invocation: `Agent(subagent_type="plan-architect", ...)` with intent + optional research summaries.
- Output: inline plan (≤400 words) with sections: Goal, Files touched, Test list, Risks, Rollback.
- Optional artifact: for L tier, plan-architect may write `docs/plans/<slug>.md` for traceability.

### Step 3 — Implement
- Caller: main session.
- Route:
  - Diff touches `src/render.ts`, `src/ui-settings.ts`, or the omp registration surface in `src/extension.ts` → **tui-designer**.
  - Otherwise → **implementer**.
- Input: plan text + explicit file scope.
- Output: applied edits + new/updated tests.

### Step 4 — Verify (tool sequence, same agent as Step 3)
- Fixed sequence: `bun run check` → `bun run lint` → `bun test`.
- On any failure: agent fixes and re-runs. Escalates back to main only after 2 self-fix attempts fail.

### Step 5 — Review (conditional)
- Trigger: Review-Gate Rule from 02-workflow-design.md.
- Invocation: `Agent(subagent_type="tui-ux-reviewer", ...)` with the diff hunks + rendered widget preview description (if applicable).
- Output: bullet list of findings tagged `[block]` / `[nit]` / `[note]`. Main session decides whether to loop back to Step 3.

### Step 6 — Commit
- Runs in main session (never in a subagent).
- Conventional Commits subject; message body summarises decision + verify results.
- Attribution line appended per active session directive.

## Communication Patterns

- **Main → subagent**: one-shot Agent calls with self-contained prompts (subagents start fresh).
- **Subagent → main**: text return only. No cross-subagent messaging in normal flow.
- **SendMessage between sessions**: reserved for multi-worktree coordination (per user global CLAUDE.md); no in-pipeline use here.

## Failure Recovery & Artifact Versioning

### Recovery matrix

| Failure point | Recovery |
|---------------|----------|
| Step 1 research returns wrong file | Re-call `code-researcher` with tighter scope; do not proceed to Plan on wrong context. |
| Step 2 plan-architect produces ambiguous plan | Main session asks for revision inline (no new agent); if still ambiguous, escalate to user. |
| Step 3 implementer/tui-designer breaks compile | Same agent re-invoked with error output; max 2 self-fix loops before user escalation. |
| Step 4 verify fails after 2 loops | Stop. Return diff + failure log to user. Never commit failed verify. |
| Step 5 reviewer returns `[block]` | Loop back to Step 3 with the specific finding; skip Step 2 unless plan itself was wrong. |
| Step 6 commit hook fails | Fix hook complaint; create NEW commit (never `--amend`, never `--no-verify` — denied in settings). |
| Session interruption | See 02 §Session Recovery Protocol. Resume from last incomplete step. |

### Artifact Versioning
- **Design docs** (`docs/worktrunk-extension-setup/*.md`): git history is the only versioning. Phase files are append-only within their scope; never rewrite closed phases without an explicit resume request.
- **Optional plan scratch** (`docs/plans/<slug>.md`): may be created ad-hoc for L-tier changes; delete after merge or keep for post-mortem — user's choice.
- **No frontmatter version bumps** required — Phase files carry `phase:` + `completed:` only.

## Context for Next Phase

Input to `04-agent-team.md`.

Produce these WHO files (~25 lines each) under `.claude/agents/`:
- `plan-architect.md` — Opus, read-only + limited scratch write.
- `implementer.md` — Sonnet, writes to `src/**`, `test/**`, `scripts/**`.
- `tui-designer.md` — Opus, writes to render/ui-settings/extension surface + related tests.
- `tui-ux-reviewer.md` — Sonnet, read-only reviewer.

`code-researcher.md` already exists — leave untouched.

CLAUDE.md must gain an updated **Orchestrator Routing Protocol** section describing:
- S/M/L tier signals (from 02).
- Review-Gate Rule (from 02).
- Which agent owns each step (from this file).
- Verify tool sequence.
- Optional KB reference: `omp-extensions\docs\omp-extension-kb\` (read if present).

## Files Generated

None (design artifact only).

## Escalations

None.

## Next Steps

- Phase 5: write the four new agent WHO files, update CLAUDE.md routing, commit.
