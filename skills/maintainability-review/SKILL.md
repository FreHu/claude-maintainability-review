---
name: maintainability-review
description: >
  Gauge how maintainable a codebase is — for a future LLM agent and for a human —
  with reproducible grades anchored to measured facts (gating reality, test reality,
  file size, bus factor), cross-boundary contract-drift detection, and a completeness
  critic. Multi-repo / multi-unit aware. Use when the user says "maintainability review",
  "run the maintainability review", "maintainability audit", "how maintainable is this
  project/codebase", "grade this codebase's maintainability", or "review maintainability".
---

# Maintainability review

This skill runs the `maintainability-review` **workflow** — a multi-agent orchestration that
detects the stack, measures a mechanical spine of hard facts, audits cross-boundary contract
drift, estimates bus factor, grades on an AI axis and a human axis, and writes
`maintainability-review.md` into the repo root.

## How to run it

Invoke the workflow by name. Invoking it through this skill is the explicit opt-in the
`Workflow` tool requires — go ahead and call it:

```
Workflow({ name: "maintainability-review", args: { /* see below */ } })
```

It runs in the background and notifies you on completion. Do **not** re-implement the review by
hand — the workflow is the engine; your job is to set `args` well and report the result.

## Setting `args` (all optional)

| arg | values | default | notes |
|---|---|---|---|
| `deployContext` | `"prod"` \| `"test"` \| `"unknown"` | auto-detected | does the code deploy to production or a test/staging env? |
| `team` | `"solo"` \| `"small"` \| `"team"` | inferred from git committers | calibrates how harshly ungated deploys / missing docs are weighed |
| `releaseModel` | free text | inferred from CI trigger branches | **the branch/release/deploy flow and where CI actually gates.** The workflow grades the gate before the *deployed artifact*, not "is main protected" — so if main is an integration branch and the real gate is downstream (e.g. merge main→release branch, CI runs before a test deploy), say so here or it may penalize a soft main that doesn't matter to you. |
| `maxCriticProbes` | integer | `5` | how many critic-found "unmeasured dimension" gaps get a real investigation agent (the critic plans, then the workflow spawns investigators that go confirm — `0` disables) |
| `models` | `{mechanical, judgment}` | `{mechanical:"haiku", judgment:"sonnet"}` | per-tier model override; reasoning/grade agents always inherit the session model |
| `date` | `"YYYY-MM-DD"` | today | stamped into the report heading |
| `focus` | free text | — | narrow the review to an area or concern |
| `activeWindowMonths` | integer | `24` | window for "active maintainer" in the bus-factor analysis |
| `recentWindowMonths` | integer | `6` | recency probe for detecting departed/orphaned-area owners |
| `blameFileCap` | integer | `5` | cap on `git blame` line-ownership files (keeps the run bounded) |
| `testTimeoutSec` | integer | `120` | hard timeout for any *local* test run (CI history is read first, no execution); prevents a slow/integration suite from stalling the review |
| `skipTestRun` | boolean | `false` | never execute tests locally — rely on CI history only, else mark test status unknown. Use when the suite needs services you can't bring up |

**Calibration:** prefer to pass `deployContext`, `team`, and `releaseModel` explicitly when you
know them — the workflow's grades are calibrated on them. The workflow itself runs in the
background and **cannot ask the user mid-run**, so anything calibration-relevant has to be settled
here, before launch. If you don't know and it's not obvious from the repo (README, CI env names,
domains, committer count, CI trigger branches), ask the user a one-line question before launching
rather than guessing. In particular, **ask about the release/branch model** unless it's clearly
trunk-based — "does a merge to `main` ship, or is `main` an integration branch with the real gate
downstream (release branch / tag / deploy step)?" — because the enforcement grade hangs on where
that gate sits. Pass today's date.

## When it finishes

Report back: the two grades (AI axis + human axis, letter + score) and **why they diverge**, the
load-bearing mechanical facts (is there a gate before the **deployed artifact** and *where* it sits
— not just "is main protected"; test reality per unit AND whether any suite is currently **red** or
unknown; worst dependency-vuln severity; bus factor; % editable files over the size ceiling; worst
contract-boundary score; data-model trajectory + readability), any **confirmed critic
investigations** (gaps the first pass missed that were then verified — e.g. committed secrets), and
the path to the written report. Surface the report file to the user.

## Iterating on the workflow itself

The workflow script lives at `~/.claude/workflows/maintainability-review.js`. To change the review
logic (phases, schemas, prompts), edit that file — not this skill. This skill is only the trigger
and the arg contract.
