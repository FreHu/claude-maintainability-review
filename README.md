# Codebase maintainability review for Claude Code

A multi-agent [Claude Code](https://claude.com/claude-code) workflow that grades how
maintainable a codebase is — **for a future LLM agent and for a human** — and writes the
verdict to `maintainability-review.md` in the repo root.

It does not vibe-check. Every grade is anchored to a measured fact: is there an automated
gate before the *deployed* artifact, are the tests real or scaffolds, is any suite currently
red, what's the worst dependency vulnerability, how big are the editable files, what's the
bus factor. On top of that spine it audits **cross-boundary contract drift** (the seam where
a C# API and a JS frontend silently disagree on a field), estimates **bus-factor risk**
crossed with recoverability, profiles the **data model**, and runs a **completeness critic**
that asks "what did we *not* measure?" then spawns investigators to actually go measure it —
so a confirmed gap moves the grade instead of sitting in a footnote.

It is multi-repo / multi-unit aware: an API and multiple frontends, each its own git repo in a
subfolder, are profiled and graded as the system they actually are.

## What you get

A report with two grades — an **AI-maintainability** axis and a **human-maintainability** axis — each a
letter + score backed by a factor-band table that cites the measured fact behind every band,
plus an explanation of *why the two axes diverge*. Then the supporting sections: 
static checks & dependencies, ranked enforcement gaps, contract-drift per boundary,
data model, navigability, bus factor, duplication worth collapsing, and the critic's
confirmed investigations. 

Plus a script to dump all the subagent reports as markdown files if you want them. I find them valuable, the report is comprehensive but it *is* a summary.

[`Real output example`](examples/fresh-file-explorer-review.md)
— the output of running this workflow against my own VS Code extension (a *different* project, bundled to show the shape of the report).

## Install

Requires Claude Code, and Python (for the optional dump command). Clone, then run the
installer for your shell:

```bash
# macOS / Linux / Git Bash
./install.sh
```

```powershell
# Windows PowerShell
.\install.ps1
```

This copies four files into your Claude Code config directory (`$CLAUDE_CONFIG_DIR`, or
`~/.claude` by default):

| File | Installs to | What it is |
|---|---|---|
| `skills/maintainability-review/SKILL.md` | `skills/maintainability-review/` | the trigger + arg contract |
| `workflows/maintainability-review.js` | `workflows/` | the multi-agent engine |
| `commands/dump-workflow.md` | `commands/` | the `/dump-workflow` recovery command |
| `scripts/dump-workflow.py` | `scripts/` | the deterministic journal→markdown dumper |

Install elsewhere with `--dir <path>` (bash) or `-Dir <path>` (PowerShell); the installer
rewrites the `~/.claude` references in the skill and command to match. Remove everything with
`--uninstall` / `-Uninstall`. Restart Claude Code afterward so it picks up the new skill.

## Use it

In any repo, just ask:

> run the maintainability review

The skill triggers the workflow, which runs in the background and notifies you on completion.
It reports the two grades, the load-bearing facts, any confirmed critic findings, and the
path to the written `maintainability-review.md`.

use `/workflows` to monitor progress.

**It takes a while.** This is a real fan-out across many agents over several phases — on the
author's projects, **20–30 minutes**. It runs in the background, so keep working; you'll be
notified on completion.

**What runs where.** Three model tiers, to spend frontier reasoning only where it pays:

| Tier | Model (default) | Does |
|---|---|---|
| Mechanical | Haiku | counting that needs no judgment: file sizes, `git` bus-factor, dependency audit, executing the test suite |
| Judgment | Sonnet | bounded calls: stack detection, gating analysis, test-reality skepticism, duplication hunting |
| Reasoning | the session model (e.g. Opus) | the cross-cutting work and the grades themselves: navigability, enforcement gaps, knowledge risk, data model, the completeness critic + investigations, and grade reconciliation |

Override the first two with the `models` arg (`{ mechanical, judgment }`); the reasoning tier
always inherits your session model.

**It runs your code.** The metrics phase doesn't just check that tests *exist* — it tries to
find out if any suite is currently **red**. It tries to read CI history first, then falls back to running your suite locally under a timeout (`testTimeoutSec`, default 120s). A **fast test suite** matters here and is itself an AI-maintainability signal: quick
tests are a tight feedback loop an agent can actually run after each edit. If your suite needs
services you can't bring up, pass `skipTestRun: true`. It also attempts to run your type checker. 
It **doesn't modify your source** — but running tests, a dependency audit, or a build-style type check can touch 
generated artifacts the way those tools normally do (a lockfile, a `bin`/`obj` or build dir, a test database). 
Run it on a clean working tree if that matters to you.

### Calibration 

The grades are calibrated on your deploy context and release flow. Before launching, the skill
will usually **ask you** about your release pipeline, or it infers from
the repo (CI trigger branches, env names) and sometimes guesses. Once the background workflow
starts it can't ask, so calibration is settled up front. You can skip the back-and-forth by
stating it in the request:

> run the maintainability review — this deploys to prod, small team, and `main` is an
> integration branch: the real gate is CI on the `release` branch before the test deploy

The **release model** is load-bearing: the workflow grades the gate
that protects *what ships*, not "is `main` protected". If `main` is an integration branch and
the real gate sits downstream, tell it (or answer when it asks) — otherwise a guess may
penalize a soft `main` that doesn't actually matter.

### Passing arguments

You don't write JSON. You ask in plain language and the skill maps your intent onto the
workflow's arguments before it launches — that's all the calibration examples above are doing.
Name a value and Claude will pick it up:

> run the maintainability review, focus on the payments service, skip running tests (they need a
> live DB), and use sonnet for the mechanical tier

maps to `{ focus: "payments service", skipTestRun: true, models: { mechanical: "sonnet" } }`.

If you'd rather be exact, just say so — "pass `testTimeoutSec: 300` and `maxCriticProbes: 8`" —
and it goes through verbatim. The full argument list (`deployContext`, `team`, `releaseModel`,
`maxCriticProbes`, `models`, `focus`, window sizes, `skipTestRun`, …) with defaults and meanings
lives in [`skills/maintainability-review/SKILL.md`](skills/maintainability-review/SKILL.md).

## Subagent output dump

The workflow spawns many agents; each gives some output. But the CLI does not allow you to save it.
Every agent's structured output is journaled, so nothing is lost — the
`/dump-workflow` command renders the per-agent results to markdown deterministically (no model
re-synthesis):

```
/dump-workflow                 # newest run
/dump-workflow wf_aad6a746     # a specific run id (full or prefix)
```

Or run the script directly: `python ~/.claude/scripts/dump-workflow.py`.

Without this you only get the final report, and the rest is browsable in the CLI.

## Customizing the review

The grading logic, phases, schemas, and prompts all live in
[`workflows/maintainability-review.js`](workflows/maintainability-review.js). Edit that file to
change *how* it reviews. The skill is only the trigger and the arg contract — leave it alone
unless you're changing the inputs.

## License

MIT — see [LICENSE](LICENSE).
