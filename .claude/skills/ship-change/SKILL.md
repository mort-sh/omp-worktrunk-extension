---
name: ship-change
description: Runs the full research-plan-implement-verify-review-commit workflow for a declared change. Invoked when the user says "ship", "implement", "build", or describes a concrete code change and wants it taken to commit. Routes S/M/L per the Orchestrator Routing Protocol in CLAUDE.md.
user-invocable: true
---

# Ship Change

## Goal

Execute the strict-coding 6-step workflow from the user's declared intent to a committed,
verified change — routing agents and steps by tier (S / M / L).

## When to use

Use this skill when:
- The user describes a concrete code change and wants it done end-to-end.
- The user says "ship this", "implement X", "build Y", "add Z".
- A plan already exists and the user says "go ahead" or "proceed".

Do not use for:
- Pure information lookups ("how does X work?").
- Running individual steps manually (e.g. just "run tests").
- Exploratory research with no implementation intent.

## Tier determination

Before routing, classify the request:

| Tier | Signals |
|------|---------|
| **S** | 1 file, <30 LOC diff, no public API / widget contract change. |
| **M** | Multi-file logic change, or a single-file widget/render tweak. |
| **L** | Public tool / slash-command contract change; widget layout redesign; new `wt` action; new dependency; cross-cutting design change. |

L-tier with an unresolved decision branch → intent gate fires (`.claude/rules/intent-gate.md`).
S and M tier → proceed autonomously.

## Steps by tier

### S-tier (minimal path)
1. Implement (route: `implementer` or `tui-designer` per surface).
2. Verify (`bun run check` → `bun run lint` → `bun test`).
3. Commit (main session, Conventional Commits).

### M-tier
1. Research (optional — `code-researcher` if scope is uncertain).
2. Plan (`plan-architect`).
3. Implement (route per surface).
4. Verify (in the implement agent).
5. Review (`tui-ux-reviewer` if Review-Gate fires).
6. Commit.

### L-tier
All six steps required:
1. Research — `code-researcher`.
2. Plan — `plan-architect` (produces a slug file in `docs/worktrunk-extension-setup/plans/`).
3. Implement — `tui-designer` or `implementer` per surface.
4. Verify — same agent, up to 2 self-fix cycles.
5. Review — `tui-ux-reviewer` always runs at L-tier.
6. Commit — main session.

## Surface routing (Steps 3–4)

- Diff touches `src/render.ts`, `src/ui-settings.ts`, or omp registration in
  `src/extension.ts` → **`tui-designer`**.
- All other `src/**` / `test/**` / `scripts/**` changes → **`implementer`**.

## Review-Gate rule

`tui-ux-reviewer` runs when the diff touches any user-visible surface:
`src/render.ts`, `src/ui-settings.ts`, the slash/tool/widget surface in `src/extension.ts`,
or any user-visible string. Pure `src/wt/*` logic changes may skip review at S/M tier.

## Commit format

Follow Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`).
Append the active session attribution line per the session directive.

## Guardrails

- Commit only after verify is green and any `[block]` findings from review are resolved.
- Never bypass verify (`--no-verify` is denied in `.claude/settings.json`).
- If verify fails after 2 self-fix cycles, stop and present the failure to the user.
- If a `[block]` finding survives after one re-implement pass, stop and present it.
