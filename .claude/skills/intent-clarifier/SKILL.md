---
name: intent-clarifier
description: For L-tier requests only, identifies unresolved decision branches and asks the user targeted questions via AskUserQuestion before any file work begins. Triggered by the intent-gate rule when the request is L-tier and at least one branch remains ambiguous after reading CLAUDE.md, README.md, and the relevant code.
user-invocable: true
---

# Intent Clarifier

Decomposes an L-tier user request into a confirmed intent with all decision branches
resolved, so the plan and implement steps start from a known premise.

## When this skill fires

Only for **L-tier** requests (public tool / slash-command contract change, widget layout
redesign, new `wt` action, new dependency, cross-cutting design change) AND at least
one decision branch is still unresolved after reading `CLAUDE.md`, `README.md`, and
the relevant source files.

S and M tier requests proceed autonomously — this skill does not run for them.
L-tier requests whose branches are fully answered by the request itself or by the code
also proceed autonomously.

## What requests need clarification

Typical L-tier branches that need resolution:
- Output shape or public contract of the new tool / slash command.
- Whether an existing config key is extended or a new one is added.
- Compatibility scope (backward-compat required vs. breaking change acceptable).
- Scope boundaries ("change the widget" — does that include the settings surface?).

## What does not need clarification

- Single-file explicit edits with a named target.
- Pure information lookups.
- Deterministic commands (test, lint, build, git status).
- Cases where a previous turn already resolved all branches.

When in doubt, **fire the clarifier** rather than assuming.

## Procedure

### Step 1 — Restate the request (internal, 1–2 sentences)

Reconstruct the request as: **goal** (what the user ultimately wants) / **subject**
(which files or surface) / **constraints** (anything already stated). If reconstruction
is impossible, make the "what exactly is the target?" the first question in Step 3.

### Step 2 — Enumerate decision branches

List the open branches. At minimum check:

1. **Deliverable shape / deployment model** — new file, extend existing, replacement.
2. **Relation to existing code** — reuse helpers, replace, deprecate, run in parallel.
3. **Backward-compat requirement** — existing config / contract must remain, or clean
   break is acceptable.
4. **Success criteria** — what "done" looks like; excluded scope.
5. **Constraints** — stack, API version, performance, timeline.
6. **Target user / scenario** — developer-only, end-user TUI, omp pipeline.

### Step 3 — Identify knowledge gaps

Drop any branch that is already answered by:
- The user's current message.
- A prior agreed decision in this conversation.
- `CLAUDE.md`, `README.md`, or the project's `docs/` files.

Remaining unanswered branches become questions. Cap at **4 questions** (highest-impact
first; upstream branches before downstream ones).

### Step 4 — Ask via AskUserQuestion

Use `AskUserQuestion`. Do not list questions as plain text and wait for a reply.

Per question: `question` (body), `header` (≤12 chars), `options` (2–4 labels with
trade-off description), `multiSelect` when applicable. Mark the recommended option
with `(recommended)` when one exists.

Do not proceed to Read, Edit, Write, or WebFetch before receiving answers.

### Step 5 — Loop check (max 3 rounds)

After receiving answers, check whether new branches opened. If yes and this is round
1 or 2, repeat Steps 2–4. After round 3, any remaining open branches become assumptions
(see Step 5a).

**5a — Assumption fallback**: if the user responds "not sure" or "up to you" at round 2,
pick the simplest reversible option, state it as one line ("Proceeding with assumption:
`{X}`. Correct me if wrong."), and continue. Record the assumption in the clarified
intent output.

### Step 6 — Return clarified intent

```
## Clarified Intent
- Goal: {one sentence}
- Subject: {file(s) or surface}
- Resolved branches:
  - {branch 1}: {value} (basis: {user answer or code reference})
  - {branch 2}: {value} (basis: ...)
- Open branches (to confirm during work if needed):
  - {any remaining, or "none"}
- Assumptions (user did not answer):
  - {any, or "none"}
```

The main session uses this block as the premise for all subsequent steps.

## Guardrails

- Only fires for L-tier requests with unresolved branches — see "When this skill fires".
- AskUserQuestion is the only channel for questions — no plain-text question lists.
- No file writes or edits before answers are received.
- Do not carry more than 4 questions per round.
- Do not assume a choice is "obviously right" — make it explicit.
