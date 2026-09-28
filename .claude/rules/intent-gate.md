---
description: For L-tier requests only, confirm intent via the intent-clarifier skill before planning or editing. S and M tier requests proceed autonomously.
alwaysApply: true
---

# Intent Gate (L-tier only)

This project runs autonomously by default. The gate exists only to stop large, hard-to-reverse
work from being built on a wrong assumption.

## When it fires

Only for **L-tier** requests as defined in `CLAUDE.md` → Orchestrator Routing Protocol → Complexity tier:

- Public tool / slash-command contract change
- Widget layout redesign
- New `wt` action, new dependency, or cross-cutting design change

AND at least one decision branch remains unresolved after reading `CLAUDE.md`, `README.md`,
and the relevant code (e.g. output shape, compatibility with existing config, success criteria).

## When it does not fire

- S and M tier work (bug fixes, local refactors, tests, small feature tweaks), which proceed directly
- Information lookups and deterministic runs (tests, lint, check, git status)
- L-tier requests whose branches are already answered by the request or the code

## Procedure when it fires

1. Restate the request in 1-2 sentences (goal / target / constraints).
2. Invoke the `intent-clarifier` skill; it asks only the unresolved branches via `AskUserQuestion`.
3. Use its `## Clarified Intent` block as the premise for plan and implementation.

If the gate does not fire, proceed and state the assumption in one line when a non-obvious choice was made.
