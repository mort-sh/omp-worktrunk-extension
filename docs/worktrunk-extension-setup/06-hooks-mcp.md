---
phase: 7-8
completed: 2026-09-28
status: done
advisor_status: pass
---

# Phase 7-8 — Hooks & MCP Setup

## Summary

> Superseded in part: the SubagentStop `verify-reminder.sh` hook described below was removed and the ownership guard revised after advisor review. Current state is 2 hooks (PreToolUse ownership-guard, PostToolUse auto-format); see the Orchestrator Resolution Log at the end.

Three hook scripts were designed, manually tested, and installed for the
worktrunk-extension project. The project is solo, TypeScript/Bun, with five subagents
having well-defined write scopes from Phase 5-6.

Hook 1 (PostToolUse auto-format) runs `bunx biome check --write` on any `.ts` file
modified inside `src/`, `test/`, or `scripts/`. It is non-blocking (PostToolUse cannot
block tool execution) and exits 0 in all cases, giving quiet formatting feedback without
interrupting the development flow.

Hook 2 (PreToolUse ownership-guard) enforces two layers: a hard block (exit 2) for
sensitive path writes (`.env`, `.git/`, `secrets/`, etc.) for all callers, and a soft
warn (stderr message, exit 0) when a subagent writes outside its declared scope. The
guard uses `agent_type` from stdin JSON — the only unforgeable identity source supplied
by the Claude Code runtime. The orchestrator (main session, no `agent_type`) is always
allowed through. All five agents are mapped: implementer (`src/`, `test/`, `scripts/`),
tui-designer (`src/`, `test/`), plan-architect (`docs/plans/`), and both read-only agents
(code-researcher, tui-ux-reviewer) get a scope-violation warning on any write attempt.

Hook 3 (SubagentStop verify-reminder) is a lightweight echo that fires when the
`implementer` subagent stops and prints the verify sequence reminder
(`bun run check && bun run lint && bun test`) to stderr. Pure bash, zero external
processes.

MCP recommendations: 0 new candidates. `codebase-memory-mcp` is already globally
registered. `plugin:engineering:github` is already configured at user scope. No additional
MCP server provides clear value for this solo Bun/TypeScript extension project.

---

## Hooks Installed

| # | Event | Matcher | Script | Purpose |
|---|-------|---------|--------|---------|
| 1 | PreToolUse | `Write\|Edit` | `.claude/hooks/ownership-guard.sh` | Block sensitive paths (exit 2); warn on subagent scope violations (exit 0, soft) |
| 2 | PostToolUse | `Write\|Edit` | `.claude/hooks/auto-format.sh` | Run `bunx biome check --write` on modified `.ts` files in src/test/scripts |
| 3 | SubagentStop | _(all)_ | `.claude/hooks/verify-reminder.sh` | Remind implementer to run verify sequence after stopping |

All three scripts are located in `.claude/hooks/` and have execute permissions set.

---

## Hook Test Results

Tests run manually with sample JSON piped via stdin:

| Test | Input summary | Expected | Actual |
|------|--------------|----------|--------|
| auto-format: .ts in src/ | `file_path: …/src/wt/index.ts` | exit 0 | exit 0 |
| auto-format: .md file | `file_path: /path/README.md` | exit 0 (skip) | exit 0 |
| auto-format: .ts outside scope | `file_path: /playbooks/foo.ts` | exit 0 (skip) | exit 0 |
| ownership-guard: `.env` path | `file_path: /project/.env` | exit 2 (block) | exit 2 |
| ownership-guard: orchestrator write | no `agent_type` | exit 0 | exit 0 |
| ownership-guard: implementer in src/ | `agent_type: implementer`, `src/wt/index.ts` | exit 0 (pass) | exit 0 |
| ownership-guard: implementer in docs/plans/ | `agent_type: implementer`, `docs/plans/foo.md` | exit 0 + WARN | exit 0 + WARN |
| ownership-guard: tui-designer in scripts/ | `agent_type: tui-designer`, `scripts/build.ts` | exit 0 + WARN | exit 0 + WARN |
| ownership-guard: code-researcher write | `agent_type: code-researcher`, `src/foo.ts` | exit 0 + WARN | exit 0 + WARN |
| ownership-guard: plan-architect in docs/plans/ | `agent_type: plan-architect`, `docs/plans/my-plan.md` | exit 0 (pass) | exit 0 |
| verify-reminder: implementer stops | `agent_type: implementer` | exit 0 + reminder | exit 0 + reminder |
| verify-reminder: tui-designer stops | `agent_type: tui-designer` | exit 0 (silent) | exit 0 (silent) |

All 12 tests passed as expected.

---

## MCP Servers

없음 (no new MCP servers recommended for this project).

Reasons:
- `codebase-memory-mcp` is already registered globally (`codebase-memory-mcp: http://127.0.0.1:9750/mcp — Connected`). No duplicate needed.
- `plugin:engineering:github` is already configured at user scope. While it currently shows auth issues, it covers the GitHub workflow need.
- No database, external API, or search integration is required by this solo Bun/TypeScript extension project.
- No MCP search query (`MCP server bun typescript`, `MCP server biome`, `MCP server omp extension`) returned a candidate with a trustworthy 1st-party source that adds net-new value beyond the already-registered servers.

---

## Settings.json Changes

### Hooks (settings.json)

Three hook entries added to `.claude/settings.json` under the new top-level `"hooks"` key:

```json
"hooks": {
  "PreToolUse": [
    { "matcher": "Write|Edit", "hooks": [
        { "type": "command", "shell": "bash", "timeout": 5,
          "command": "bash .claude/hooks/ownership-guard.sh" }
    ]}
  ],
  "PostToolUse": [
    { "matcher": "Write|Edit", "hooks": [
        { "type": "command", "shell": "bash", "timeout": 15,
          "command": "bash .claude/hooks/auto-format.sh" }
    ]}
  ],
  "SubagentStop": [
    { "matcher": "", "hooks": [
        { "type": "command", "shell": "bash", "timeout": 5,
          "command": "bash .claude/hooks/verify-reminder.sh" }
    ]}
  ]
}
```

The existing `"permissions"` section is unchanged.

### MCP (사용자 적용 가이드)

없음 — no new MCP servers to register.

---

## Verification Targets

For Phase 9 validation:

| File | Check |
|------|-------|
| `.claude/settings.json` | hooks section valid JSON; `shell` and `timeout` present on all entries |
| `.claude/hooks/ownership-guard.sh` | executable; exits 2 on sensitive path; exits 0 on scope warn |
| `.claude/hooks/auto-format.sh` | executable; exits 0 always; only acts on `.ts` in src/test/scripts |
| `.claude/hooks/verify-reminder.sh` | executable; only prints for `implementer` agent_type |
| `docs/worktrunk-extension-setup/06-hooks-mcp.md` | this file; all required sections present |

MCP servers are not installed; no `.mcp.json` verification target.

---

## Context for Next Phase

### Installed hook files and permissions

| File | Execute bit |
|------|------------|
| `.claude/hooks/ownership-guard.sh` | set (chmod +x applied) |
| `.claude/hooks/auto-format.sh` | set |
| `.claude/hooks/verify-reminder.sh` | set |

### MCP recommendations

0 new candidates. Already-registered servers excluded:
- `codebase-memory-mcp` — global, connected
- `plugin:engineering:github` — user scope, configured

### Validation checklist for Phase 9

- `.claude/settings.json` — hooks section added (PreToolUse, PostToolUse, SubagentStop)
- `.claude/hooks/ownership-guard.sh` — sensitive-path block + per-agent soft guard
- `.claude/hooks/auto-format.sh` — biome auto-format on .ts edits
- `.claude/hooks/verify-reminder.sh` — implementer stop reminder
- All hook scripts: `set -uo pipefail`, no `set -e`, `timeout` and `shell` explicit in settings
- No secret values in any hook script or settings file
- MCP section: 0 candidates (섹션 헤더 유지, 본문 `없음`)

---

## Files Generated

| File | Action | Description |
|------|--------|-------------|
| `.claude/hooks/ownership-guard.sh` | created | PreToolUse soft ownership guard |
| `.claude/hooks/auto-format.sh` | created | PostToolUse biome auto-format |
| `.claude/hooks/verify-reminder.sh` | created | SubagentStop verify sequence reminder |
| `.claude/settings.json` | updated | Added `"hooks"` top-level section |
| `docs/worktrunk-extension-setup/06-hooks-mcp.md` | created | This file |

---

## Escalations

[NOTE] `codebase-memory-mcp` already globally registered — recommendation skipped.

[NOTE] `plugin:engineering:github` already configured at user scope (currently shows auth failure; not a new recommendation gap).

[NOTE] MCP 0건 — no additional MCP servers needed for this project.

[NOTE] Soft boundary between `implementer` and `tui-designer` for `src/` and `test/` (both have write access per Phase 6 allowed_dirs). The ownership-guard hook warns but does not block when tui-designer writes a non-UI file in src/, or when implementer writes a UI file. Stricter enforcement would require path-level pattern matching (e.g., `src/render.ts` → tui-designer only). This is a known soft boundary accepted by the user in Phase 5 (`ASK implementer/tui-designer boundary → RESOLVED: user accepts soft boundary`). No action taken.

[NOTE] The `auto-format.sh` hook calls `bunx biome check --write`. On first run `bunx` may perform a one-time network fetch for the biome package. Subsequent runs use the local cache and are fast (<1s). The timeout is set to 15s to accommodate the first-run case.

[NOTE] `SubagentStop` matcher is set to an empty string (`""`). This matches all subagent stop events; the script itself filters by `agent_type`. If Claude Code requires a non-empty matcher for SubagentStop, the entry may need adjustment — document in Phase 9 if the hook does not fire.

---

## Next Steps

- **Phase 9**: `harness-architect:phase-validate` agent — validate all harness artifacts (syntax, consistency, simulation) and produce the final report.
- **MCP**: 0 new candidates. No user action needed for MCP. If the user wishes to add GitHub MCP authentication, follow the `plugin:engineering:github` auth flow in Claude Code settings.
- **Hook verification**: after the commit lands, open a new Claude Code session and make a test edit to a `.ts` file in `src/` — confirm `auto-format.sh` runs (check `bun run lint` passes cleanly). Trigger a subagent write to validate `ownership-guard.sh` warnings appear in the session log.

## Orchestrator Resolution Log (post Phase 7-8 advisor)

- BLOCK SubagentStop verify-reminder was a no-op (stderr on exit 0 is not surfaced) → [RESOLVED] hook removed; the verify sequence lives in the implementer agent/playbook.
- BLOCK ownership-guard scope table coarser than agents' Write scope → [RESOLVED] implementer warned on src/render.ts, src/ui-settings.ts, src/extension.ts; tui-designer warned on src/wt/*. Warnings now emitted as hook JSON (`systemMessage` + `additionalContext`) instead of invisible stderr.
- Non-standard `"shell"` key → [RESOLVED] removed; commands use `bash "$CLAUDE_PROJECT_DIR/.claude/hooks/..."`.
- JSON parsing hardened: tolerates whitespace after colons, plain + escaped backslashes, drive-letter case mismatch.
- auto-format uses local `node_modules/.bin/biome` (no bunx fetch); verified on a probe file.
- Manual tests (2026-09-28): main-session edit pass; implementer→src/render.ts warn; implementer→src/wt pass; tui-designer→src/wt warn; tui-designer→src/render.ts pass; reviewer write warn; .env block exit 2.
- [NOTE] `--no-verify` deny rules depend on permission-pattern matching order; accepted as-is (global rule also forbids hook skipping).
