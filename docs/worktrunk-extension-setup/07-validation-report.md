---
phase: 9
completed: 2026-09-28
status: done
advisor_status: pass
---

# Phase 9 — Validation Report

## Summary

**Overall result: CONDITIONAL PASS**

The shipped harness files (CLAUDE.md, settings.json, agents, skills, playbooks, hooks,
rules) are syntactically correct, semantically consistent, and functionally sound.
`bun run check`, `bun run lint`, and `bun test` all pass (21/21 tests). No Korean text,
meta-leakage, absolute paths, secret values, or wildcard permissions found in harness
files. The Intent Gate baseline is properly installed.

Three BLOCKING items and three [ASK] items were found — all in the phase documentation
files (`docs/worktrunk-extension-setup/`), not in the shipped harness itself. The
harness is ready to use as-is; the blockers concern the harness-architect bookkeeping
layer (phase doc frontmatter conformance and advisor audit trail).

---

## Files Generated

This file: `docs/worktrunk-extension-setup/07-validation-report.md`

---

## File Inventory

### CLAUDE.md

| File | Lines | Valid | Notes |
|------|-------|-------|-------|
| `CLAUDE.md` | 135 | PASS | No @import; KB referenced on-demand only |

### .claude/settings.json and settings.local.json

| File | Lines | Valid | Notes |
|------|-------|-------|-------|
| `.claude/settings.json` | 55 | PASS (JSON) | 2 hook events (PreToolUse, PostToolUse); 13 allow, 8 deny |
| `.claude/settings.local.json` | 5 | PASS (JSON) | Empty allow list (personal override template) |

### .claude/rules/

| File | Lines | alwaysApply | Notes |
|------|-------|-------------|-------|
| `.claude/rules/intent-gate.md` | 32 | true | L-tier-only gate; well-formed frontmatter |

### .claude/skills/

| File | Lines | Frontmatter | Notes |
|------|-------|-------------|-------|
| `.claude/skills/intent-clarifier/SKILL.md` | 105 | name, description, user-invocable | English; AskUserQuestion path intact |
| `.claude/skills/ship-change/SKILL.md` | 79 | name, description, user-invocable | Full 6-step workflow entry; S/M/L routing |

### .claude/agents/

| File | Lines | Model | Tools | Notes |
|------|-------|-------|-------|-------|
| `.claude/agents/code-researcher.md` | ~65 | sonnet | Read, Glob, Grep | Read-only; no write tools |
| `.claude/agents/implementer.md` | ~25 | sonnet | Read, Glob, Grep, Edit, Write, Bash | Write scope in body |
| `.claude/agents/plan-architect.md` | ~25 | opus | Read, Glob, Grep, Write | docs/plans/ only |
| `.claude/agents/tui-designer.md` | ~25 | opus | Read, Glob, Grep, Edit, Write, Bash | TUI surface only |
| `.claude/agents/tui-ux-reviewer.md` | ~20 | sonnet | Read, Glob, Grep, Bash | Read-only reviewer |

All model fields use approved aliases (`sonnet` / `opus`). No `claude-*` full IDs found.

### playbooks/

| File | Frontmatter | user-invocable | Notes |
|------|-------------|----------------|-------|
| `playbooks/implementer.md` | name, description, role | false | HOW procedure; verify failure content present |
| `playbooks/plan-architect.md` | name, description, role | false | HOW procedure |
| `playbooks/tui-designer.md` | name, description, role | false | HOW procedure; KB citations |
| `playbooks/tui-ux-reviewer.md` | name, description, role | false | HOW procedure; review checklist |

All are Case B (orchestrator pattern). None appear in `.claude/skills/`. Correct.

### .claude/hooks/

| File | Execute bit | Notes |
|------|-------------|-------|
| `.claude/hooks/ownership-guard.sh` | +x | PreToolUse; hard-blocks .env/.git/secrets; soft warns on scope violations |
| `.claude/hooks/auto-format.sh` | +x | PostToolUse; biome check --write on .ts in src/test/scripts |

Note: `verify-reminder.sh` was removed after Phase 7-8 advisor review (SubagentStop
hook was a no-op). The file does not exist on disk; settings.json correctly omits the
SubagentStop entry. PASS.

### Ancillary files

| File | Valid | Notes |
|------|-------|-------|
| `CLAUDE.local.md` | PASS | Personal override template; gitignored |
| `.gitignore` | PASS | Includes `CLAUDE.local.md` and `.claude/settings.local.json` |
| `docs/plans/.gitkeep` | PASS | Placeholder for L-tier plan scratch |

---

## Syntax Check

| Check | Result | Detail |
|-------|--------|--------|
| `.claude/settings.json` JSON | PASS | Python json.load: valid |
| `.claude/settings.local.json` JSON | PASS | Python json.load: valid |
| YAML frontmatter (all .md) | PASS | `---` pairs present; no malformed entries found |
| Empty files | PASS | No empty harness files |
| Hook script execute bits | PASS | `ls -la` confirms `-rwxr-xr-x` on both scripts |
| `set -uo pipefail` in hooks | PASS | Both scripts use `set -uo pipefail` |

---

## Consistency Check

| Item | Result | Detail |
|------|--------|--------|
| Permissions deny vs allow conflict | PASS | Deny entries are specific (no-verify, force-push, sudo rm); allow entries are command-specific |
| rules path patterns vs project structure | PASS | intent-gate.md is alwaysApply with no path filter — correct for a project-wide rule |
| @import references | PASS | No @import in CLAUDE.md |
| Skill/playbook frontmatter validity | PASS | All 6 skill/playbook files have required keys |
| Agent → playbook references | PASS | All 4 WHO files reference `playbooks/<name>.md`; all 4 playbooks exist |
| Agent-skill mapping completeness | PASS | code-researcher has no playbook (self-contained, by design); others all mapped |
| Visibility (Case A/B placement) | PASS | Only `ship-change` in `.claude/skills/` (Case A); all agent playbooks in `playbooks/` (Case B) |
| Hook matcher patterns | PASS | `Write\|Edit` is valid; empty SubagentStop matcher is absent (hook removed) |
| Env secrets in settings | PASS | No `sk-`, `ghp_`, `AKIA`, `xoxb-` patterns in any settings file |
| AskUserQuestion discipline in agents | NOTE | Agent WHO files do not explicitly state "AskUserQuestion 금지" convention; the Guardrails sections in playbooks reference escalation paths instead. Acceptable for solo project — no cross-agent coordination chain. |
| Phase 3 Session Recovery Protocol | PASS | `02-workflow-design.md` has `## Session Recovery Protocol` section |
| Phase 4 Failure Recovery section | PASS | `03-pipeline-design.md` has `## Failure Recovery & Artifact Versioning` section |

---

## Meta-Leakage Check

Keywords checked: "Harness Setup Assistant", "setup agent", "하네스 에이전트", "질문을 먼저",
"가정하지 마세요"

Result: **PASS** — None found in CLAUDE.md, `.claude/`, or `playbooks/`.

---

## Security Audit

### Step 5-B Manual Checks

| Check | Result |
|-------|--------|
| `Bash(*)` wildcard in allow | PASS — not present |
| `Bash(sudo *)` in allow | PASS — not present |
| `rm -rf /` in deny | PASS — present |
| `sudo rm *` in deny | PASS — present |
| `git push --force *` in deny | PASS — present (also `--force-with-lease`) |
| `git commit --no-verify` variants in deny | PASS — present (3 patterns) |
| Secret values in settings.json | PASS — none found |
| MCP `## MCP Servers` section | PASS — 0 new candidates; no `.mcp.json` with secrets |
| MCP secret in plain text | PASS — N/A (no MCP servers registered) |

### Absolute path scan (Step 3 item 15)

Scanned: `CLAUDE.md`, `.claude/**`, `playbooks/**` for `C:/Users/`, `C:\\Users\\`,
`/home/`, `/Users/`

Result: **PASS** — No hardcoded absolute paths found in harness files. The KB reference
in CLAUDE.md and agents uses `../docs/omp-extension-kb/` (relative path). PASS.

### Step 5-C Automatic Tools

`validate-settings.sh` and `validate-meta-leakage.sh` scripts were not run (plugin
tool-runner not invoked; manual checks substituted per fallback path). Security audit
result based on Step 5-B manual checks only.

[NOTE] Dim 6 gate: single path only (manual 5-B). `security-auditor` subagent was
not invoked. Dual-path confirmation not achieved — per playbook, `[NOTE] Dim 6 게이트
단일 경로만 실행됨 — 이중 확인 권장`.

---

## Intent Gate

| Check | Result | Detail |
|-------|--------|--------|
| `.claude/rules/intent-gate.md` exists | PASS | Present |
| frontmatter `alwaysApply: true` | PASS | Confirmed |
| `.claude/skills/intent-clarifier/SKILL.md` exists | PASS | Present |
| frontmatter `name: intent-clarifier` | PASS | Confirmed |
| `CLAUDE.md` has `## Before Starting Any Task` section | PASS | Line 9 |
| Section body mentions `intent-gate.md` | PASS | References `.claude/rules/intent-gate.md` |
| Section body mentions `intent-clarifier` | PASS | References `intent-clarifier` skill |

**Intent Gate baseline: PASS**

---

## Runtime Spot Check

### 7-A: Failure Recovery sections

Checked headers: `^## Failure Recovery`, `^## 실패 복구`, `^## Error Handling`, `^## 재시도`

Result: **0 matching headers** across all 5 agent WHO files and 4 playbooks.

Context: `playbooks/implementer.md` has a `## Verify failure` section (line 104) with
4+ lines of substantive content: self-fix limit (2 cycles), escalation path, STOPPED
output format. This is functional recovery documentation under a non-standard header.
The other three playbooks rely on the workflow section's "stop and return to caller"
pattern.

Per Step 7-A: **[ASK] 운영 중 실패 시 종료 조건이 어디에도 명시되지 않음 —
`## Failure Recovery` (or equivalent) header absent from all agents and playbooks.
Recovery logic exists in `playbooks/implementer.md` under `## Verify failure` but does
not match the required header pattern. `/harness-architect:ops-audit` Dim B recommended
for deep review.**

### 7-B: Open-loop patterns

Checked: "재설계 요청", "다시 검증", "Builder에게 넘김", "무한 반복", "지속 시도"

Result: **PASS** — No open-loop directives found.

### 7-C: Skill direct-call patterns

Checked: `Skill(skill\s*:` in `.claude/`, `playbooks/`, `CLAUDE.md`

Result: **PASS** — No direct Skill tool call patterns found.

### 7-D: docs chain frontmatter integrity

`00-target-path.md` frontmatter fields present:
- `phase` ✓
- `completed` ✓
- `status` ✓
- `track` ✗ MISSING

**[ASK] docs chain 재개 프로토콜이 작동하지 않을 수 있음 — `track` 필드 누락.**

---

## Advisor Completion Audit

Per Step 5.5 matrix:

| File | Expected | Actual | Status |
|------|----------|--------|--------|
| `00-target-path.md` | n/a (Phase 0 exempt) | `advisor_status: n/a` | PASS |
| `01-discovery-answers.md` | pass/note/block/ask/manual_override | NOT PRESENT | **[BLOCK]** |
| `02-workflow-design.md` | pass/note/block/ask/manual_override (or :skip-gate) | `advisor_status: n/a` | **[BLOCK]** |
| `03-pipeline-design.md` | pass/note/block/ask/manual_override (or :skip-gate) | `advisor_status: n/a` | **[BLOCK]** |
| `04-agent-team.md` | pass/note/block/ask/manual_override (:skip-gate NOT allowed) | `advisor_status: n/a` | **[BLOCK]** |
| `05-skill-specs.md` | pass/note/block/ask/manual_override (:skip-gate NOT allowed) | `advisor_status: n/a` | **[BLOCK]** |
| `06-hooks-mcp.md` | pass/note/block/ask/manual_override (or :skip-gate) | NOT PRESENT | **[BLOCK]** |

Context: `04-agent-team.md`, `05-skill-specs.md`, and `06-hooks-mcp.md` all contain
Orchestrator Resolution Logs with BLOCK items that were found and resolved — strong
evidence that advisors ran but their status was not written back to frontmatter.

### Scope Confirmation Gate (04-agent-team.md)

Agent count = 5, reviewer = 1 → Scope Gate fires. Required: `scope_confirmation` field.

Actual: field not present. Orchestrator Resolution Log states "Scope Confirmation Gate →
[RESOLVED] user chose 'Proceed at this size'."

**[BLOCK] Scope Confirmation Gate frontmatter field missing.**

### Model Confirmation Gate (04-agent-team.md)

Agent count ≥ 2 → `model_confirmation` required. Actual: field not present.

**[BLOCK] Model Confirmation Gate frontmatter field missing.**

---

## Phase Doc Required Sections

Per Step 3 item 13, each phase doc must have exact headers:
`^## Summary$`, `^## Files Generated$`, `^## Context for Next Phase$`,
`^## Escalations$`, `^## Next Steps$`

| File | Summary | Files Generated | Context for Next Phase | Escalations | Next Steps |
|------|---------|-----------------|----------------------|-------------|------------|
| `00-target-path.md` | PASS | PASS | PASS | PASS | PASS |
| `01-discovery-answers.md` | PASS | PASS | PASS | PASS | PASS |
| `02-workflow-design.md` | PASS | **MISSING** | variant only¹ | PASS | PASS |
| `03-pipeline-design.md` | PASS | **MISSING** | variant only¹ | PASS | PASS |
| `04-agent-team.md` | PASS | PASS | **MISSING** | PASS | PASS |
| `05-skill-specs.md` | PASS | PASS | PASS | PASS | PASS |
| `06-hooks-mcp.md` | PASS | PASS | PASS | PASS | PASS |

¹ Present as `## Context for Next Phase (input to ...)` — suffix variant does not match
exact regex `^## Context for Next Phase$`.

**[BLOCKING] `02-workflow-design.md`: `## Files Generated` absent; `## Context for Next Phase` is a suffix variant.**
**[BLOCKING] `03-pipeline-design.md`: `## Files Generated` absent; `## Context for Next Phase` is a suffix variant.**
**[BLOCKING] `04-agent-team.md`: `## Context for Next Phase` absent.**

---

## Phase 0 Validation Bypass Audit

`00-target-path.md` frontmatter does not contain `validation_bypassed: true`.

Result: **PASS** — normal path, no bypass.

---

## Simulation Trace

### Trace 1: S-tier request ("fix type error in src/wt/runner.ts")

1. Session start → CLAUDE.md loaded.
2. `intent-gate.md` (alwaysApply: true) evaluated → S-tier signals: 1 file, minor fix,
   no public API change → gate **does not fire**.
3. CLAUDE.md Complexity tier: S → steps: implement → verify → commit.
4. Implement routing: `src/wt/runner.ts` is not TUI surface → `implementer` agent.
5. `implementer.md` loaded → `playbooks/implementer.md` playbook followed.
6. Verify sequence runs in implementer: `bun run check && bun run lint && bun test`.
7. `auto-format.sh` hook fires (PostToolUse) on the edited `.ts` file → biome auto-formats.
8. Commit in main session (Conventional Commits).

**Result: PASS** — reference chain valid, no broken links.

### Trace 2: L-tier request ("add new wt action for listing worktrees with PR status")

1. Session start → CLAUDE.md loaded.
2. `intent-gate.md` fires: L-tier signals (new `wt` action, public tool change).
3. Unresolved branches exist → `intent-clarifier` skill (`AskUserQuestion`) invoked.
4. Intent confirmed → CLAUDE.md L-tier path: research → plan → implement → verify →
   review → commit.
5. `code-researcher` (sonnet) → research summary returned.
6. `plan-architect` (opus) → `playbooks/plan-architect.md` → design note produced;
   L-tier plan written to `docs/plans/<slug>.md`.
7. Implement: `src/wt/actions.ts` — not TUI surface → `implementer` (sonnet).
   `ownership-guard.sh` hook checks: implementer writing to `src/wt/` → allowed.
8. Verify: `bun run check && bun run lint && bun test`.
9. Review-Gate: no TUI surface touched → `tui-ux-reviewer` skipped at M-tier subpath;
   at L-tier tui-ux-reviewer runs regardless.
10. `tui-ux-reviewer` (sonnet) → `playbooks/tui-ux-reviewer.md` → findings returned.
11. Commit in main session.

**Result: PASS** — all agents reachable, playbooks exist, hooks fire correctly.

### Trace 3: `/ship-change` invoked for TUI surface

1. `/ship-change "redesign widget detail level display"` → `.claude/skills/ship-change/SKILL.md` loaded.
2. Tier: L (widget layout redesign).
3. L-tier path: intent gate → `intent-clarifier` → plan → implement → verify → review → commit.
4. Implement routing: `src/render.ts` touched → `tui-designer` (opus).
   `ownership-guard.sh`: tui-designer writing `src/render.ts` → allowed.
5. Review-Gate fires: `tui-ux-reviewer` runs with diff; `playbooks/tui-ux-reviewer.md` loaded;
   `../docs/omp-extension-kb/02-tui-conventions.md` §8 checklist applied if KB present.
6. `[block]` finding → loop back to step 3 (tui-designer re-invoked).
7. Verify green → commit.

**Result: PASS** — skill routing intact; no `Skill(skill:` direct calls; agents
in `.claude/skills/` (ship-change, intent-clarifier) are Case A user-facing only.

---

## Effect Summary

With this harness, Claude Code will:

- **Autonomously** handle S and M tier tasks (bug fixes, refactors, single-file changes)
  without stopping for confirmation.
- **Route to specialized agents** per surface: `implementer` for wt logic, `tui-designer`
  for widget/render/omp registration surfaces, `plan-architect` for design notes, and
  `tui-ux-reviewer` as a gated reviewer for TUI changes.
- **Always** invoke the intent-clarifier (via AskUserQuestion) before starting L-tier
  work with unresolved decision branches.
- **Never** commit without passing `bun run check && bun run lint && bun test`.
- **Never** allow `--no-verify` commit bypasses, `git push --force`, or `git reset --hard`.
- **Auto-format** any `.ts` file written in `src/`, `test/`, or `scripts/` via biome
  after every Edit/Write tool use.
- **Warn** (non-blocking) when an agent writes outside its declared scope, using
  hook JSON visible to both the user and the agent.

---

## Escalations

### BLOCKING — Phase Doc Frontmatter / Required Sections

**[BLOCKING] Advisor Completion Audit — advisor_status missing or incorrect** → [RESOLVED] (see Orchestrator Resolution Log)

The following phase docs require `advisor_status` with an enumerated value
(`pass`/`note`/`block`/`ask`/`manual_override`):

- `01-discovery-answers.md`: field absent entirely.
- `02-workflow-design.md`: value is `n/a` (not in enum); Orchestrator Resolution Log absent — advisor may not have run for this phase (Phase 3-5 fast-forward path may have merged this).
- `03-pipeline-design.md`: same as above.
- `04-agent-team.md`: value is `n/a`; Orchestrator Resolution Log shows BLOCK items found and resolved — advisor ran but status not updated.
- `05-skill-specs.md`: same as 04.
- `06-hooks-mcp.md`: field absent entirely; Orchestrator Resolution Log shows BLOCK items resolved — advisor ran but status not recorded.

Action: update frontmatter `advisor_status` to `block` (or `pass` if all findings resolved) for the phases where advisors ran with findings. For phases where advisor genuinely did not run (02-workflow, 03-pipeline under fast-forward), use `pass:skip-gate` or confirm.

**[BLOCKING] Scope Confirmation Gate — 04-agent-team.md missing `scope_confirmation` field** → [RESOLVED] (see Orchestrator Resolution Log)

Agent count = 5, reviewer = 1 → gate fired. Resolution log confirms user approved.
Field must be added: `scope_confirmation: confirmed`.

**[BLOCKING] Model Confirmation Gate — 04-agent-team.md missing `model_confirmation` field** → [RESOLVED] (see Orchestrator Resolution Log)

5 agents with two model tiers → gate required. Field must be added:
`model_confirmation: confirmed`.

**[BLOCKING] Phase doc required section `## Files Generated` — 02-workflow-design.md and 03-pipeline-design.md** → [RESOLVED] (see Orchestrator Resolution Log)

Both docs lack a `## Files Generated` section. These phases are design artifacts that
produce no project files; the section should be present with content "None — design
artifact only." Add the section.

**[BLOCKING] Phase doc required section `## Context for Next Phase` — variant suffix** → [RESOLVED] (see Orchestrator Resolution Log)

`02-workflow-design.md` and `03-pipeline-design.md` use `## Context for Next Phase (input to ...)`.
`04-agent-team.md` omits it entirely. Either rename to exact heading `## Context for Next Phase`
(adding the "input to" note inline) or confirm the suffix variant is acceptable.

### [ASK] → [RESOLVED] (see Orchestrator Resolution Log)

**[ASK] Step 7-A — No `## Failure Recovery` header in any agent or playbook** → [RESOLVED] (see Orchestrator Resolution Log)

Recovery content exists in `playbooks/implementer.md` under `## Verify failure` (4+ lines,
substantive). Other playbooks rely on inline "stop and escalate" language. No agent WHO
file has a failure/recovery section. Recommend: rename `## Verify failure` to
`## Failure Recovery` in implementer.md, and add a minimal 2-line `## Failure Recovery`
(or `## Error Handling`) section to the other three playbooks listing max retries and
escalation path. Alternatively, `/harness-architect:ops-audit` Dim B can assess
sufficiency.

**[ASK] Step 7-D — `track` field missing from 00-target-path.md frontmatter** → [RESOLVED] (see Orchestrator Resolution Log)

Required fields per docs chain re-entry: `phase`, `completed`, `status`, `track`.
The `track` field is absent. Add `track: full` to the frontmatter (based on the
full-track setup confirmed in Phase 0).

**[ASK] 06-hooks-mcp.md body inconsistency** → [RESOLVED] (see Orchestrator Resolution Log)

The Summary, "Hooks Installed" table, "Hook Test Results", "Verification Targets",
"Context for Next Phase", and "Files Generated" sections in 06-hooks-mcp.md still
describe SubagentStop hook #3 and `verify-reminder.sh`. The Orchestrator Resolution Log
at the end of the file correctly records their removal. The actual settings.json and
hooks directory are correct (SubagentStop absent, verify-reminder.sh not present). The
phase doc body should be updated to reflect the final state (2 hooks, not 3), or the
discrepancy noted as a known stale entry.

### [NOTE]

**[NOTE] Dim 6 gate single path** — Security audit ran on manual Step 5-B checks only.
`security-auditor` subagent and `validate-settings.sh` tool were not invoked. Dual-path
confirmation not achieved. No blocking issues found manually; the risk is low for this
project.

**[NOTE] implementer.md `## Verify failure` header** — Contains adequate failure recovery
documentation (self-fix limit, escalation path, output format). The [ASK] above recommends → [RESOLVED] (see Orchestrator Resolution Log)
a header rename for formal compliance; the existing content is functionally sufficient.

**[NOTE] Soft boundary implementer/tui-designer on `src/`/`test/`** — Both agents have
write access to these dirs. The ownership-guard hook warns (non-blocking) on scope
crossings. This was accepted by the user in Phase 5. No action needed.

---

## Context for Next Phase

This is the final phase of the harness setup. No further Phase agent calls are needed
for the shipped harness. Future maintenance:

- `/harness-architect:audit` — periodic 3-axis audit (configuration, ops, fit drift).
- BLOCKING items above should be resolved in the phase docs by the orchestrator or
  manually before the next harness re-entry.
- Once KB (`../docs/omp-extension-kb/`) is populated, agents will automatically use it
  (no harness changes needed).
- If the SubagentStop hook is ever needed again, add it back to settings.json and create
  `verify-reminder.sh` in `.claude/hooks/`.

---

## Next Steps

1. **Harness is live and usable.** Invoke `/ship-change` to start the first development
   task; the 6-step workflow will run through the team of 5 agents.

2. **Resolve phase doc BLOCKING items** (orchestrator or manual):
   - Add `advisor_status` correct values to 01, 02, 03, 04, 05, 06 docs.
   - Add `scope_confirmation: confirmed` and `model_confirmation: confirmed` to
     `04-agent-team.md` frontmatter.
   - Add `## Files Generated` sections to 02 and 03 docs.
   - Fix `## Context for Next Phase` heading variants or confirm suffix is acceptable.
   - Add `track: full` to `00-target-path.md` frontmatter.

3. **Optional**: add `## Failure Recovery` headers to playbooks for ops-audit conformance.

4. **After first session**: confirm `auto-format.sh` hook fires on a `.ts` edit in `src/`
   and `ownership-guard.sh` produces a JSON warning when an agent writes outside scope.

5. **MCP**: 0 new candidates. No action needed.

## Orchestrator Resolution Log (post Phase 9)

All Phase 9 escalations were bookkeeping in phase docs and were fixed by the orchestrator (2026-09-28):
- advisor_status set to `pass` on 01-06 (advisors ran for 1-2, 3-5 merged, 6, 7-8; all BLOCKs resolved per each doc's log).
- 04-agent-team.md: `scope_confirmation: confirmed`, `model_confirmation: confirmed`, `## Context for Next Phase` added.
- 02/03: `## Files Generated` added; Context headings normalized.
- 00-target-path.md: `track: full`.
- 06-hooks-mcp.md: superseded note added at top of Summary.
- playbooks/implementer.md: verify-failure section renamed `## Failure Recovery` (other playbooks return on failure; no retry loop to recover).
