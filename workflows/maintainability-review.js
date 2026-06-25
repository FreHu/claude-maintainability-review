export const meta = {
  name: 'maintainability-review',
  version: '1.1.0',  // bump when the spine/grading/schema changes; surfaced in the report + final summary so a review is traceable to the rubric that produced it
  description: 'Maintainability review with a mechanical-metrics spine (gating reality, test reality, size, bus factor), cross-boundary contract-drift detection, banded+verified grading, and a completeness critic. Multi-repo aware.',
  whenToUse: 'Gauge how maintainable a codebase is for a future LLM agent and a human, with grades anchored to measured facts (gating reality, test reality, test pass/fail, dependency vulns, size, bus factor, data model) rather than vibes. Multi-unit/multi-repo aware. CALIBRATION — settle before launching, because the workflow runs in the background and cannot ask mid-run: deployContext (prod|test), team (solo|small|team), and especially releaseModel — does a merge to main ship, or is main an integration branch with the real gate downstream (release branch / tag / deploy step)? If it is not obvious from the repo (README, CI trigger branches, env names), ask the user one line first. Pass today date. ARGS (all optional): { deployContext, team, releaseModel, date, focus, maxCriticProbes=5, models:{mechanical,judgment}, activeWindowMonths=24, recentWindowMonths=6, blameFileCap=5, testTimeoutSec=120, skipTestRun=false }. On completion report both grades and why they diverge, the load-bearing facts, any confirmed critic findings, and the path to the written maintainability-review.md.',
  phases: [
    { title: 'Detect', detail: 'profile stack, deployable units, boundaries, regions, nav-aids, context' },
    { title: 'Metrics', detail: 'mechanical spine: gating reality, size distribution, test reality, maintainers/bus-factor' },
    { title: 'Analysis', detail: 'navigability + cross-boundary contract drift' },
    { title: 'Gaps', detail: 'enforcement gaps reasoned from measured facts + analysis findings (incl. nav/drift-derived gaps)' },
    { title: 'Duplication', detail: 'finders per region, adversarially verified' },
    { title: 'Knowledge', detail: 'cross ownership concentration with recoverability AND consequence-of-loss (who depends · forkability) → bus-factor risk' },
    { title: 'DataModel', detail: 'store inventory, schema evolution trajectory, cross-store consistency surface, model readability' },
    { title: 'Critic', detail: 'discover what was NOT measured by asking what is missing — emit unmeasured dimensions as a probe plan, not a closing summary' },
    { title: 'Investigate', detail: 'spawn one investigator per worthwhile critic-found dimension; actually measure it so a confirmed gap moves the grade instead of footnoting it' },
    { title: 'Grade', detail: 'banded two-axis grades that must cite metrics AND any confirmed critic investigations, then reconcile/verify' },
    { title: 'Report', detail: 'write maintainability-review.md into the repo' }
  ]
}

// ---- caller overrides ----
// Arg contract (the invoker reads `whenToUse` in meta above; this is the maintainer-facing
// reference). All optional:
//   deployContext "prod"|"test"      — does this deploy to production? calibrates how hard ungated deploys weigh
//   team          "solo"|"small"|"team" — inferred from committers; calibrates doc/gate harshness
//   dependentScope "personal-no-consumers"|"org-internal"|"external-consumers" — WHO is harmed if a sole
//                  owner vanishes; calibrates how hard a low bus factor weighs (a solo personal project with
//                  no consumers => bus factor 1 is baseline, not a defect). Inferred from team + artifactEgress
//                  if omitted; declare it when the repo can't reveal it (e.g. internal use that isn't visible).
//   releaseModel  free text          — WHERE CI gates relative to the deployed artifact (load-bearing)
//   maxCriticProbes int (5)          — critic-found unmeasured dimensions that get a real investigator (0 disables)
//   models        {mechanical,judgment} — per-tier overrides; reasoning tier always inherits the session model
//   date          "YYYY-MM-DD"       — stamped into the report heading
//   focus         free text          — narrow the review to an area
//   activeWindowMonths / recentWindowMonths / blameFileCap — bus-factor windows + git blame cap
//   testTimeoutSec (120) / skipTestRun — local test-run timeout / never run tests locally (CI history only)
const RUBRIC_VERSION = '1.1.0'  // mirror of meta.version; meta is parse-time metadata, not a runtime binding
const ov = args && typeof args === 'object' ? args : {}
const ACTIVE_MONTHS = ov.activeWindowMonths || 24
const RECENT_MONTHS = ov.recentWindowMonths || 6
const BLAME_CAP = ov.blameFileCap || 5
const TEST_TIMEOUT_SEC = ov.testTimeoutSec || 120
const SKIP_TEST_RUN = ov.skipTestRun === true
const MAX_CRITIC_PROBES = ov.maxCriticProbes == null ? 5 : ov.maxCriticProbes  // 0 disables the investigate round
// Free-text description of the branch / release / deploy flow and WHERE CI actually gates.
// The load-bearing question is "is there a gate between an edit and the DEPLOYED artifact",
// not "is main protected" — for many teams main is an integration branch and the real gate
// is downstream (e.g. main -> release branch where CI runs before a test/prod deploy).
const RELEASE_MODEL = ov.releaseModel || ov.deployModel || ''

// ---- model tiering ----
// Mechanical measurement (counting, git uniq -c, running a tool, mapping pass/fail)
// does not need a frontier model; bounded judgment (coverage skepticism, blocksMerge
// detection, extract-vs-layer dedup calls) wants Sonnet; the cross-cutting reasoning
// and the actual grades inherit the session model (Opus) by omitting `model`.
// Override any of these via args.models if a run wants a different split.
const M_MECH = (ov.models && ov.models.mechanical) || 'haiku'   // size, bus-factor, deps, test-exec
const M_JUDGE = (ov.models && ov.models.judgment) || 'sonnet'   // detect, gating, test-reality, duplication

// =====================================================================
// Phase 1 — Detect. Multi-UNIT aware: emit deployable units + the
// boundaries between them, not just flat regions. Everything downstream
// shares this, so it must reflect the real tree (incl. multi-repo roots).
// =====================================================================
phase('Detect')

const PROFILE_SCHEMA = {
  type: 'object',
  properties: {
    stack: {
      type: 'object',
      properties: {
        language: { type: 'string' }, framework: { type: 'string' }, runtime: { type: 'string' },
        packageManager: { type: 'string' }, testRunner: { type: 'string' }, linter: { type: 'string' },
        formatter: { type: 'string' }, typeChecker: { type: 'string' }
      },
      required: ['language', 'framework', 'testRunner', 'linter', 'formatter', 'typeChecker']
    },
    deployableUnits: {
      type: 'array',
      description: 'independently buildable/deployable parts (e.g. an API, each frontend). Each may be its own git repo — record the path and whether it is a repo root.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' }, path: { type: 'string' }, isGitRepo: { type: 'boolean' },
          language: { type: 'string' }, role: { type: 'string', description: 'e.g. backend API, customer UI' }
        },
        required: ['name', 'path', 'isGitRepo', 'role']
      }
    },
    boundaries: {
      type: 'array',
      description: 'contracts BETWEEN units where data crosses a type/language gap (e.g. C# API <-> JS frontend over HTTP). The seam where drift hides. Empty only if truly a single unit.',
      items: {
        type: 'object',
        properties: {
          from: { type: 'string' }, to: { type: 'string' },
          medium: { type: 'string', description: 'e.g. REST JSON, SignalR, message queue' },
          sharedTypes: { type: 'boolean', description: 'are types shared/generated across the boundary, or hand-mirrored?' }
        },
        required: ['from', 'to', 'medium', 'sharedTypes']
      }
    },
    ci: {
      type: 'object',
      properties: {
        system: { type: 'string' },
        gatingSteps: { type: 'array', items: { type: 'string' } },
        nonGatingSteps: { type: 'array', items: { type: 'string' } },
        deployGated: { type: 'boolean' }
      },
      required: ['system', 'gatingSteps', 'nonGatingSteps']
    },
    release: {
      type: 'object',
      description: 'branch/release/deploy topology — WHERE the real gate sits relative to the deployed artifact. Do not assume trunk-based "protect main": many teams use main as an integration branch and gate downstream.',
      properties: {
        mainBranchRole: { type: 'string', enum: ['deploy-source', 'integration', 'unknown'], description: 'is main itself deployed, or an integration branch that feeds a downstream release branch/tag?' },
        releaseFlow: { type: 'string', description: 'plain-English: how code goes from an edit to a deployed artifact (e.g. "PR->main, CI gates merge, deploy from main" OR "merge main->release branch, CI runs on release, deploy to test")' },
        gateLocation: { type: 'string', description: 'where the automated gate that protects the DEPLOYED artifact sits: edit->main | main->release | tag/release | deploy-step | none' },
        deployTarget: { type: 'string', description: 'what the gated path deploys to: prod | test/staging | none' },
        gateBlocksDeploy: { type: 'boolean', description: 'does a failing check actually stop the deploy at that gate location?' },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: 'low if inferred from CI files alone with no caller-declared model' },
        artifactEgress: {
          type: 'array',
          description: 'EVERY channel a build artifact can reach users/consumers through — not just the primary one. The same artifact often has MORE THAN ONE door with DIFFERENT locks: a VS Code extension VSIX published to the marketplace (often behind a manual approval/environment) AND the same VSIX attached to a GitHub release (often fires on any tag push that merely passes tests). Likewise npm/PyPI publish, a pushed container image, binaries on a release page. Supply-chain risk is the WEAKEST-gated path, not the best-gated one — enumerate them all.',
          items: {
            type: 'object',
            properties: {
              artifact: { type: 'string', description: 'what ships (e.g. VSIX, npm package, docker image, deployed service)' },
              channel: { type: 'string', description: 'where it lands (e.g. VS Code marketplace, GitHub release, npm registry, ghcr, prod deploy)' },
              trigger: { type: 'string', description: 'what fires this publish (e.g. manual approval/environment, tag push passing tests, merge to main, schedule)' },
              authorization: { type: 'string', enum: ['manual-approval', 'protected-environment', 'restricted-secret', 'ci-check-only', 'none'], description: 'the control on WHO can cause a publish through this channel — distinct from whether the code is correct' },
              gatesQuality: { type: 'boolean', description: 'do tests/type checks block a BROKEN artifact on this specific path?' }
            },
            required: ['artifact', 'channel', 'trigger', 'authorization']
          }
        },
        weakestEgress: { type: 'string', description: 'the least-controlled artifact egress path — name the channel and why it is the weak link (e.g. "GitHub release: fires on any tag push passing tests; no approval gate, unlike the marketplace publish")' }
      },
      required: ['mainBranchRole', 'releaseFlow', 'gateLocation', 'gateBlocksDeploy', 'artifactEgress']
    },
    hooks: {
      type: 'object',
      properties: { preCommit: { type: 'boolean' }, prePush: { type: 'boolean' }, tool: { type: 'string' } },
      required: ['preCommit', 'prePush']
    },
    sourceRegions: {
      type: 'array',
      description: 'top-level code areas to fan duplication finders over, each tagged with its owning unit. Derived from the real tree.',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, unit: { type: 'string' }, globs: { type: 'array', items: { type: 'string' } }, purpose: { type: 'string' }, fileCount: { type: 'integer' } },
        required: ['name', 'unit', 'globs', 'purpose']
      }
    },
    navAids: {
      type: 'object',
      properties: {
        agentGuide: { type: 'string' }, readme: { type: 'boolean' }, docsDir: { type: 'boolean' },
        codegraph: { type: 'boolean' }, notes: { type: 'string' }
      },
      required: ['agentGuide', 'readme', 'docsDir', 'codegraph']
    },
    context: {
      type: 'object',
      properties: {
        team: { type: 'string', enum: ['solo', 'small', 'team', 'unknown'] },
        deployContext: { type: 'string', enum: ['prod', 'test', 'unknown'] },
        contextConfidence: { type: 'string', enum: ['high', 'medium', 'low'] }
      },
      required: ['team', 'deployContext']
    },
    editableCeilingLOC: { type: 'integer', description: 'soft LOC ceiling for edited files (default 500)' },
    notes: { type: 'string' }
  },
  required: ['stack', 'deployableUnits', 'boundaries', 'ci', 'release', 'hooks', 'sourceRegions', 'navAids', 'context', 'editableCeilingLOC']
}

const detected = await agent(
  `Profile this repository for a maintainability review. Work from the CURRENT working directory. Make NO assumptions about the stack — read manifests.
${RELEASE_MODEL ? `\nCALLER-DECLARED RELEASE/DEPLOY MODEL (authoritative — fill the "release" object from this, verify against CI, and do NOT default to a "protect main" framing):\n${RELEASE_MODEL}\n` : ''}
CRITICAL — multi-unit / multi-repo: the working directory may NOT itself be a git repo; independently deployable units (an API, each frontend) may each be their OWN git repo in a subfolder. Detect this: for each candidate unit dir run \`git -C <dir> rev-parse --is-inside-work-tree\` and \`git -C <dir> rev-parse --show-toplevel\`. Record every deployable unit with its path and isGitRepo. This drives all per-repo git analysis later — get it right.

Read, do not guess:
- Each unit's package/build manifest (package.json / *.csproj / go.mod ...) → language, framework, runtime, test runner, linter, formatter, type checker.
- Linter/formatter/type-checker configs and their STRICTNESS (tsconfig/jsconfig checkJs, eslint presence, nullable settings, disabled rules). Note custom/architectural rules.
- CI config (.github/workflows, azure-pipelines.yml, .gitlab-ci.yml): which steps GATE a merge/deploy vs run-but-cannot-fail (continueOnError / allow_failure / "|| true"). Whether it deploys and whether the deploy is gated.
- RELEASE TOPOLOGY (do NOT assume trunk-based "protect main"): work out how code actually reaches a deployed artifact and WHERE the gate sits. Look at CI trigger branches (which branch/tag do build+deploy pipelines fire on?), branch names (release/*, env branches, tags), and any caller-declared release model in the context block (treat that as authoritative). Decide: is main itself the deploy source, or an integration branch feeding a downstream release branch/tag? Where is the gate that protects the deployed artifact (edit->main, main->release, tag/release, deploy-step, or none)? Does a failing check actually block that deploy? What does it deploy to (prod/test)? Set release.confidence=low if you inferred this from CI files alone with no declared model.${RELEASE_MODEL ? '' : '\n  (No release model was declared by the caller — infer it and mark confidence honestly.)'}
- ARTIFACT EGRESS (supply-chain surface — fill release.artifactEgress): enumerate EVERY channel a build artifact can reach users through, not just the primary one. The general failure is a publish step fired by an event WEAKER than the review the project assumes gates releases (e.g. publish on tag push, when a tag push isn't a reviewed action). It shows up wherever one artifact has more than one door with different locks: npm/PyPI publish from a tag-triggered workflow with no approval; a container image pushed on tag/main; release binaries attached by goreleaser; or a VS Code extension VSIX on the marketplace behind an approval while the same VSIX is also attached to a tag-triggered GitHub release. For EACH path: the artifact, the channel, what TRIGGERS the publish, and the AUTHORIZATION control (manual approval / protected environment / restricted secret / CI-check-only / none) — this is WHO can cause a publish, separate from whether the code is correct. Read the workflow trigger blocks (\`on: push: tags\`, \`release\`, \`workflow_dispatch\`, \`environment:\` gates) and any \`environment\`/secret protections. Then set weakestEgress to the LEAST-controlled door: supply-chain risk is the weakest path, not the best-gated one.
- Git hooks: .husky/, simple-git-hooks/lint-staged, pre-commit framework, non-sample .git/hooks. Report pre-commit and pre-push separately, PER UNIT if they differ.
- Boundaries: identify every place data crosses a type/language gap between units (e.g. a C# controller returns JSON that a JS frontend consumes; SignalR; a message queue). For each, state the medium and whether types are SHARED/GENERATED across it or hand-mirrored on each side. This is the highest-risk maintainability surface — be thorough.
- Nav aids: CLAUDE.md/AGENTS.md (record path), README, docs/ dir, .codegraph/.
- Source regions: derive 3-6 top-level code areas worth scanning for duplication FROM THE ACTUAL TREE, each tagged with its owning unit, with matching globs and a one-line purpose.
- Context: team size and deployContext (prod vs test/staging) from README/domains/CI env names/deploy gating — mark confidence. (Detailed committer analysis happens in a later phase; here just a coarse read.)
- editableCeilingLOC: 500 unless the project clearly uses another norm.

Be accurate over fast.`,
  { label: 'detect-profile', phase: 'Detect', schema: PROFILE_SCHEMA, model: M_JUDGE }
)

const profile = {
  ...detected,
  context: {
    ...detected.context,
    ...(ov.team ? { team: ov.team } : {}),
    ...(ov.deployContext ? { deployContext: ov.deployContext } : {}),
    ...(ov.dependentScope ? { dependentScope: ov.dependentScope } : {})
  }
}
const CTX = `PROJECT PROFILE (detected${ov.team || ov.deployContext ? ', caller overrides applied' : ''}):\n${JSON.stringify(profile, null, 2)}\n${RELEASE_MODEL ? `\nCALLER-DECLARED RELEASE/DEPLOY MODEL (authoritative — calibrate gating to THIS, not to a generic "protect main" assumption):\n${RELEASE_MODEL}\n` : ''}${ov.focus ? `\nCALLER FOCUS: ${ov.focus}\n` : ''}`
log(`maintainability-review rubric v${RUBRIC_VERSION}`)
log(`Detected: ${profile.stack.language} | ${profile.deployableUnits.length} units, ${profile.boundaries.length} boundaries, ${profile.sourceRegions.length} regions | team=${profile.context.team}, deploy=${profile.context.deployContext}`)

// =====================================================================
// Phase 2 — METRICS: the mechanical spine. Hard, reproducible facts the
// grade MUST anchor to. No subjective scoring here — measure, don't judge.
// =====================================================================
phase('Metrics')

const GATING_SCHEMA = {
  type: 'object',
  properties: {
    checks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          check: { type: 'string', description: 'e.g. prettier, svelte-check, xUnit, eslint, Qodana' },
          unit: { type: 'string' },
          configured: { type: 'boolean' },
          runsAt: { type: 'string', description: 'local-only | pre-commit | pre-push | CI-on-PR | CI-on-main | CI-on-release | deploy-step | none' },
          blocksMerge: { type: 'boolean', description: 'does failure block the merge/deploy at the point it runs?' },
          gatesDeployedArtifact: { type: 'boolean', description: 'THE load-bearing fact: does this check sit on the path to the DEPLOYED artifact (per the release model) such that a failure stops the release/deploy?' },
          evidence: { type: 'string', description: 'file:line or config snippet proving the gating status' }
        },
        required: ['check', 'unit', 'configured', 'runsAt', 'blocksMerge', 'evidence']
      }
    },
    typeCheckPassesNow: { type: 'string', description: 'result of actually running the type checker(s) now: pass / fails-with-N-errors / not-runnable, per unit' },
    disabledLintRuleCount: { type: 'integer', description: 'count of explicitly-disabled/relaxed rules across configs, -1 if no linter' },
    gateBeforeRelease: { type: 'boolean', description: 'THE load-bearing fact, calibrated to the release model: is there ANY automated check that blocks broken code from reaching the DEPLOYED artifact (wherever the real gate sits — edit->main, main->release, tag, or deploy-step)?' },
    gateBetweenEditAndMain: { type: 'boolean', description: 'SECONDARY: is main itself protected from a bad direct push/merge? (For an integration-branch model a "no" here is "not great to break", not a release risk — do not treat it as the load-bearing gate.)' },
    gateLocation: { type: 'string', description: 'where the effective release gate sits: edit->main | main->release | tag/release | deploy-step | none' },
    egressIntegrity: {
      type: 'object',
      description: 'RELEASE-INTEGRITY / supply-chain view, DISTINCT from the correctness gate: of every channel by which the artifact reaches users, is the LEAST-controlled one gated against an UNAUTHORIZED or UNREVIEWED publish? Not "does CI catch bugs" but "can someone ship an artifact through a side door that bypasses the intended approval?"',
      properties: {
        paths: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              channel: { type: 'string' },
              trigger: { type: 'string' },
              authorization: { type: 'string', enum: ['manual-approval', 'protected-environment', 'restricted-secret', 'ci-check-only', 'none'] },
              gatesQuality: { type: 'boolean', description: 'do tests/type checks block a broken artifact on THIS path?' },
              evidence: { type: 'string', description: 'workflow file:line of the trigger + any environment/approval protection' }
            },
            required: ['channel', 'trigger', 'authorization', 'evidence']
          }
        },
        weakestPath: { type: 'string', description: 'the least-controlled egress channel and its authorization' },
        bypassRisk: { type: 'string', description: 'concretely: how an artifact could reach users through the weakest path WITHOUT the intended review/approval (e.g. "any contributor who can push a tag triggers a GitHub release publishing the VSIX, skipping the marketplace approval")' }
      }
    },
    summary: { type: 'string' }
  },
  required: ['checks', 'gateBeforeRelease', 'gateBetweenEditAndMain', 'summary']
}

const SIZE_SCHEMA = {
  type: 'object',
  properties: {
    totalSourceLOC: { type: 'integer' },
    fileCount: { type: 'integer' },
    overCeiling: {
      type: 'array',
      description: 'EDITABLE files over the ceiling (exclude lockfiles, generated, vendored, migrations, data/schema)',
      items: {
        type: 'object',
        properties: { path: { type: 'string' }, lines: { type: 'integer' }, kind: { type: 'string', description: 'editable | data/schema | generated' } },
        required: ['path', 'lines', 'kind']
      }
    },
    pctEditableOverCeiling: { type: 'number' },
    largestEditable: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, lines: { type: 'integer' } }, required: ['path', 'lines'] } },
    notes: { type: 'string' }
  },
  required: ['totalSourceLOC', 'overCeiling', 'largestEditable']
}

const TEST_SCHEMA = {
  type: 'object',
  properties: {
    perUnit: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          unit: { type: 'string' },
          testFiles: { type: 'integer' },
          sourceFiles: { type: 'integer' },
          testToSourceRatio: { type: 'number' },
          assertDensity: { type: 'string', description: 'sampled: do tests actually assert non-trivially, or are they scaffolds/placeholders?' },
          coverageReality: { type: 'string', enum: ['none', 'token/template', 'partial', 'substantial'], description: 'be skeptical: a few demo specs = token/template, NOT partial' },
          evidence: { type: 'string' }
        },
        required: ['unit', 'testFiles', 'sourceFiles', 'coverageReality', 'evidence']
      }
    },
    summary: { type: 'string' }
  },
  required: ['perUnit', 'summary']
}

const MAINT_SCHEMA = {
  type: 'object',
  properties: {
    units: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          unit: { type: 'string' },
          isGitRepo: { type: 'boolean' },
          allTimeAuthorCount: { type: 'integer' },
          activeMaintainers: {
            type: 'array',
            description: `authors with commits in the last ${ACTIVE_MONTHS} months`,
            items: {
              type: 'object',
              properties: {
                author: { type: 'string' },
                commitsInWindow: { type: 'integer' },
                sharePct: { type: 'number', description: 'share of unit commits in the active window' },
                recentlyActive: { type: 'boolean', description: `committed within the last ${RECENT_MONTHS} months` }
              },
              required: ['author', 'commitsInWindow', 'sharePct', 'recentlyActive']
            }
          },
          busFactor: { type: 'integer', description: 'min authors covering >=50% of commits in the active window' },
          busFactorBasis: { type: 'string' },
          regionOwnership: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                region: { type: 'string' },
                topAuthor: { type: 'string' },
                topAuthorSharePct: { type: 'number' },
                distinctAuthors: { type: 'integer' },
                lastTouchedMonthsAgo: { type: 'number' },
                orphaned: { type: 'boolean', description: `top owner(s) covering >=50% have NO commit in the last ${RECENT_MONTHS} months, OR untouched in the active window` }
              },
              required: ['region', 'topAuthor', 'topAuthorSharePct', 'distinctAuthors', 'orphaned']
            }
          },
          criticalFileOwnership: {
            type: 'array',
            description: `git blame ownership for up to ${BLAME_CAP} largest/critical EDITABLE files only (capped to avoid long runs)`,
            items: {
              type: 'object',
              properties: { file: { type: 'string' }, topOwner: { type: 'string' }, topOwnerSharePct: { type: 'number' } },
              required: ['file', 'topOwner', 'topOwnerSharePct']
            }
          },
          notes: { type: 'string' }
        },
        required: ['unit', 'isGitRepo', 'activeMaintainers', 'busFactor', 'regionOwnership']
      }
    },
    overallBusFactor: { type: 'integer' },
    riskNotes: { type: 'string', description: 'where knowledge is most concentrated; which areas are orphaned' }
  },
  required: ['units', 'overallBusFactor', 'riskNotes']
}

const DEPS_SCHEMA = {
  type: 'object',
  properties: {
    perUnit: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          unit: { type: 'string' },
          ecosystem: { type: 'string', description: 'npm/pnpm/yarn, nuget/.NET, pip, go, cargo ...' },
          runnable: { type: 'boolean', description: 'false if the audit tool was unavailable / offline / errored' },
          vulnerabilities: {
            type: 'object',
            description: 'counts by severity; -1 for a field means not determinable',
            properties: { critical: { type: 'integer' }, high: { type: 'integer' }, moderate: { type: 'integer' }, low: { type: 'integer' } },
            required: ['critical', 'high', 'moderate', 'low']
          },
          outdated: {
            type: 'object',
            description: 'best-effort outdated counts; -1 if not determinable',
            properties: { majorBehind: { type: 'integer' }, total: { type: 'integer' } },
            required: ['majorBehind', 'total']
          },
          notable: { type: 'array', items: { type: 'string' }, description: 'top few critical/high advisories or badly-stale majors, as package@version → issue' },
          evidence: { type: 'string', description: 'command(s) run + a short tail of output' }
        },
        required: ['unit', 'ecosystem', 'runnable', 'vulnerabilities', 'evidence']
      }
    },
    worstSeverity: { type: 'string', enum: ['critical', 'high', 'moderate', 'low', 'none', 'unknown'] },
    summary: { type: 'string' }
  },
  required: ['perUnit', 'worstSeverity', 'summary']
}

const TESTRUN_SCHEMA = {
  type: 'object',
  properties: {
    perUnit: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          unit: { type: 'string' },
          strategy: { type: 'string', enum: ['ci-history', 'local-timeboxed', 'skipped'], description: 'how the pass/fail was obtained' },
          status: { type: 'string', enum: ['pass', 'fail', 'partial-fail', 'timed-out', 'needs-services', 'not-runnable', 'skipped'] },
          failingCount: { type: 'integer', description: 'failing tests/suites if known, else -1' },
          evidence: { type: 'string', description: 'CI run id/conclusion/date+url, OR the local command and a tail of its output' }
        },
        required: ['unit', 'strategy', 'status', 'evidence']
      }
    },
    anySuiteRed: { type: 'boolean', description: 'THE load-bearing fact: is any RUNNABLE suite currently failing? (timed-out/needs-services/not-runnable are NOT red — they are unknown)' },
    summary: { type: 'string' }
  },
  required: ['perUnit', 'anySuiteRed', 'summary']
}

const [gating, sizeMetrics, testReality, maintainers, depFreshness, testRun] = await parallel([
  () => agent(`${CTX}

Produce a STRUCTURED, EVIDENCE-BACKED inventory of every static check / guardrail and — the load-bearing column — whether each actually gates the path to the DEPLOYED artifact. Read the actual CI config, hook dirs, and tool configs. CALIBRATE TO THE RELEASE MODEL in the profile/context: the gate that matters is the one between an edit and what gets deployed, which may NOT be at main (e.g. main is an integration branch and CI gates main->release before a test deploy). Do not reflexively treat "main is unprotected" as the failure — locate where the real gate sits and judge that.
For each check: name, owning unit, configured?, where it runs (local/pre-commit/pre-push/CI-on-PR/CI-on-main/CI-on-release/deploy-step/none), blocksMerge (does failure stop the merge/deploy at the point it runs — flag continueOnError/allow_failure/"|| true" as false), gatesDeployedArtifact (does this check actually sit on the release path so a failure stops the deploy), and a file:line/snippet as evidence.
Then: actually attempt to RUN the type checker(s) (e.g. \`tsc --noEmit\` / svelte-check / a build) and report pass / N-errors / not-runnable per unit. Count explicitly disabled or relaxed lint/type rules. Finally answer the two questions, kept separate: (1) load-bearing — gateBeforeRelease: is there ANY automated check that blocks broken code from reaching the DEPLOYED artifact, at whatever branch/tag/step the release model puts it? and (2) secondary — gateBetweenEditAndMain: is main itself protected? State gateLocation. If a downstream release gate exists, a soft main is a hygiene note, not a release risk — say so.
ALSO fill egressIntegrity — a SEPARATE question from the correctness gate above: of every channel by which the artifact reaches users (see release.artifactEgress in the profile; verify it against the actual workflow files — read the \`on:\` trigger blocks and any \`environment:\`/approval protections), is the LEAST-controlled one gated against an UNAUTHORIZED or UNREVIEWED publish? The general failure is a publish step fired by an event weaker than the review the project assumes gates releases — most often a publish-on-tag-push with no approval, when pushing a tag isn't itself a reviewed action (npm/PyPI/container publish, release binaries, or a GitHub-release artifact that duplicates an approval-gated marketplace/registry publish). For each path give channel, trigger, authorization control, and file:line evidence; set weakestPath and state the concrete bypassRisk (be precise about WHO can trigger it — e.g. "anyone with push/tag access", not "an attacker", since this is control asymmetry between channels, not an external break-in). A side-door egress that skips the intended approval is a real gap even when lower-severity than a prod-deploy bypass — note the blast radius (a registry users auto-update from vs a release page they must manually download).`,
    { label: 'gating-reality', phase: 'Metrics', schema: GATING_SCHEMA, model: M_JUDGE }),

  () => agent(`${CTX}

Measure SIZE objectively. List code files by line count (exclude lockfiles, vendored deps, generated output, migrations, data/schema). Classify each large file editable / data-schema / generated. Report: total source LOC, file count, every EDITABLE file over ${profile.editableCeilingLOC} LOC (the ceiling), the % of editable files over ceiling, and the largest editable files. Be precise — use \`wc -l\`/equivalent, don't estimate.`,
    { label: 'size-metrics', phase: 'Metrics', schema: SIZE_SCHEMA, model: M_MECH }),

  () => agent(`${CTX}

Measure TEST REALITY per unit — distinguish CAPABILITY from COVERAGE, this is critical. Count test files vs source files and the ratio. Then OPEN a sample of the test files and judge assert density: are these real tests that assert behavior, or scaffolds/templates/demos that prove the harness works but cover almost nothing? Classify coverageReality as none / token-template / partial / substantial — be skeptical: a handful of example specs is "token/template", NOT "partial". Cite evidence (file names, what they assert).`,
    { label: 'test-reality', phase: 'Metrics', schema: TEST_SCHEMA, model: M_JUDGE }),

  () => agent(`${CTX}

Measure MAINTAINERS and BUS FACTOR mechanically, PER deployable unit, using git. Each unit may be its OWN repo — always use \`git -C <unit-path> ...\`; the working dir root may not be a repo. Skip units where isGitRepo is false (note them).

Active window = last ${ACTIVE_MONTHS} months. Recency probe = last ${RECENT_MONTHS} months.

Per unit:
- All-time distinct author count: \`git -C <unit> shortlog -sne --all | wc -l\`.
- Active maintainers (window): \`git -C <unit> log --since="${ACTIVE_MONTHS} months ago" --format=%ae | sort | uniq -c | sort -rn\`. For each: commit count, share % of windowed commits, and recentlyActive = has any commit in \`--since="${RECENT_MONTHS} months ago"\`.
- Bus factor: sort active authors by commit share desc, accumulate until >=50% of windowed commits are covered; the count is the bus factor. State the basis.
- Region ownership: for each sourceRegion belonging to this unit, run \`git -C <unit> log --since="${ACTIVE_MONTHS} months ago" --format=%ae -- <region globs>\` → top author + share %, distinct authors, and last-touched age (\`git -C <unit> log -1 --format=%cs -- <globs>\`). Mark orphaned=true if the top owner(s) covering >=50% have NO commit in the last ${RECENT_MONTHS} months, or the region is untouched within the active window.
- Critical-file ownership (CAPPED — performance-sensitive): take only the top ${BLAME_CAP} largest editable files overall. SKIP any file > 2000 lines entirely (record topOwner="skipped:too-large"). For each remaining file, use the FAST log-based ownership proxy — do NOT use git blame --line-porcelain (it is O(N×history) and will stall on any file with real history):

  \`git -C <unit> log --since="${ACTIVE_MONTHS} months ago" --format="%ae" -- <file> | sort | uniq -c | sort -rn | head -5\`

  topOwner = author with highest commit count in window; topOwnerSharePct = their count / total windowed commits on that file × 100. If the file has zero commits in the window, record topOwner="no-recent-activity", topOwnerSharePct=0. Do NOT blame more than ${BLAME_CAP} files total.

Report raw concentration FACTS only here (the risk crossing happens later). Give overallBusFactor across units and riskNotes on where knowledge concentrates / what's orphaned.`,
    { label: 'maintainers-busfactor', phase: 'Metrics', schema: MAINT_SCHEMA, model: M_MECH }),

  () => agent(`${CTX}

Measure DEPENDENCY FRESHNESS / VULNERABILITY EXPOSURE per deployable unit — this is fast and mechanical, so do it. Use the right tool for each unit's ecosystem and WRAP every command in a timeout so nothing hangs (e.g. \`timeout 60 <cmd>\`):
- npm/pnpm/yarn: \`npm audit --json\` (or \`pnpm audit --json\`) for vuln counts by severity; \`npm outdated --json\` for outdated/major-behind. Run in the unit dir; if there is no lockfile, say so and mark not fully determinable.
- .NET: \`dotnet list package --vulnerable --include-transitive\` and \`dotnet list package --outdated\`.
- pip/poetry: \`pip-audit\` if available; go: \`govulncheck ./...\` if available; cargo: \`cargo audit\` if available.
If the tool is missing or offline, set runnable=false and say which — do NOT guess counts. Report per unit: ecosystem, vuln counts (critical/high/moderate/low; -1 where undeterminable), outdated (majorBehind/total best-effort), the top few notable critical/high advisories as package@version → issue, and a short evidence tail. Give the worst severity seen across all units.`,
    { label: 'dep-freshness', phase: 'Metrics', schema: DEPS_SCHEMA, model: M_MECH }),

  () => agent(`${CTX}

Determine — CHEAPLY and WITHOUT HANGING — whether each unit's test suite is currently GREEN or RED. The load-bearing fact is "is any runnable suite red?", not a test count. ${SKIP_TEST_RUN ? 'The caller set skipTestRun=true: do NOT execute any suite locally; use CI history only, else mark not-runnable.' : `You MAY run a suite locally but ONLY under a hard timeout of ${TEST_TIMEOUT_SEC}s.`}

Use this strategy LADDER per unit, preferring to READ over RUN:
1. CI HISTORY (preferred — it is the real gate, computed for free): if tests run in this unit's CI (see the profile's ci steps) and \`gh\` is available, read the latest default-branch run conclusion: \`gh run list --branch <default-branch> --limit 5 --json conclusion,name,createdAt,url\` (and \`gh run view <id>\` if needed). Map success→pass, failure→fail. strategy='ci-history'. Record the run url + date as evidence. This needs no local execution — do it first.
2. LOCAL TIME-BOXED (only if no usable CI signal${SKIP_TEST_RUN ? ', and skipTestRun is set, so SKIP this step' : ''}): first check whether the suite needs external services it cannot get (testcontainers, DB connection strings, a docker-compose the tests expect, Redis/queue clients). If it clearly needs services that are not up, set status='needs-services' and SKIP — do not start it. Otherwise run the fastest unit-test command under \`timeout ${TEST_TIMEOUT_SEC}s <cmd>\` (prefer a unit-only project/filter over a full integration run). If it exceeds the timeout, status='timed-out'. strategy='local-timeboxed'. Capture the command + an output tail.
3. Otherwise status='not-runnable' (say why), strategy='skipped'.

anySuiteRed = true ONLY if some RUNNABLE suite actually failed. timed-out / needs-services / not-runnable are UNKNOWN, NOT red — never report unknown as green either.`,
    { label: 'test-execution', phase: 'Metrics', schema: TESTRUN_SCHEMA, model: M_MECH })
])

const METRICS = `MEASURED FACTS (mechanical spine — anchor all judgment to these):
GATING: ${JSON.stringify(gating)}
SIZE: ${JSON.stringify(sizeMetrics)}
TEST REALITY (coverage/capability): ${JSON.stringify(testReality)}
TEST EXECUTION (currently green/red): ${JSON.stringify(testRun)}
DEPENDENCY FRESHNESS/VULNS: ${JSON.stringify(depFreshness)}
MAINTAINERS/BUS-FACTOR: ${JSON.stringify(maintainers)}`
log(`Metrics: gate-before-release=${gating?.gateBeforeRelease}@${gating?.gateLocation ?? '?'} (main-protected=${gating?.gateBetweenEditAndMain}), busFactor=${maintainers?.overallBusFactor}, editable-over-ceiling=${sizeMetrics?.pctEditableOverCeiling ?? '?'}%, suite-red=${testRun?.anySuiteRed}, worst-vuln=${depFreshness?.worstSeverity}`)

// =====================================================================
// Phase 3 — Analysis: navigability (anchored to size metrics) + the
// cross-boundary contract-drift dimension (one finder per boundary).
// Runs BEFORE Gaps so the gaps agent can fold nav/drift-derived
// ENFORCEABLE gaps (missing entry-point map, grep-invisible dispatch,
// grep-and-pray contracts) into the ranked leverage table.
// =====================================================================
phase('Analysis')

const NAV_SCHEMA = {
  type: 'object',
  properties: {
    abstractionHazards: {
      type: 'array',
      description: 'search-chase hazards: names assembled by string concat (grep-invisible), runtime/DI/event-bus dispatch, thin pass-throughs, call chains >3 hops',
      items: {
        type: 'object',
        properties: { kind: { type: 'string' }, location: { type: 'string' }, description: { type: 'string' }, fix: { type: 'string' } },
        required: ['kind', 'location', 'description']
      }
    },
    greppabilityIssues: { type: 'array', items: { type: 'string' } },
    entryPointMap: {
      type: 'object',
      properties: { quality: { type: 'string', enum: ['strong', 'adequate', 'weak', 'none'] }, notes: { type: 'string' } },
      required: ['quality', 'notes']
    },
    roundTripEstimate: { type: 'string', description: 'rough open->search->open count for a routine change; <=3 is good' },
    score: { type: 'integer', description: '0..100 navigability for an LLM editor' },
    summary: { type: 'string' }
  },
  required: ['abstractionHazards', 'entryPointMap', 'score', 'summary']
}

const DRIFT_SCHEMA = {
  type: 'object',
  properties: {
    boundary: { type: 'string' },
    enforcement: { type: 'string', enum: ['shared-types', 'generated-client', 'contract-tests', 'runtime-validation-only', 'grep-and-pray', 'none'], description: 'how the contract is kept in sync across the gap' },
    findings: {
      type: 'array',
      description: 'concrete drift hazards or already-drifted spots: a field/type/nullability/enum the two sides can disagree on with NO static signal',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          producer: { type: 'string', description: 'file:line on the producing side' },
          consumer: { type: 'string', description: 'file:line on the consuming side' },
          hazard: { type: 'string', description: 'what silently breaks if one side changes' },
          alreadyDrifted: { type: 'boolean' }
        },
        required: ['title', 'producer', 'consumer', 'hazard']
      }
    },
    fix: { type: 'string', description: 'the lowest-cost way to make this boundary statically enforced (e.g. emit OpenAPI -> codegen TS -> gate tsc)' },
    score: { type: 'integer', description: '0..100 contract safety for this boundary' }
  },
  required: ['boundary', 'enforcement', 'findings', 'fix', 'score']
}

const navThunk = () => agent(`${CTX}

${METRICS}

Assess how well a future LLM agent can NAVIGATE this codebase. ANCHOR to the SIZE facts above — do not re-estimate file sizes, use the measured overCeiling list. Targets (heuristics): editable files <= ${profile.editableCeilingLOC} LOC (data/schema/generated EXEMPT); functions <= ~50-75 lines; <=2-3 hops from entry point to real logic; literal greppable identifiers; a usable entry-point map (CLAUDE.md/README/docs/codegraph); <=3 open->search round-trips for a routine change. Focus your reading on the worst offenders the size metrics already flagged, plus abstraction/greppability hazards you find. Return structured findings + a calibrated 0-100 score.`,
  { label: 'navigability', phase: 'Analysis', schema: NAV_SCHEMA })

function driftThunk(b) {
  return () => agent(`${CTX}

You are auditing CONTRACT DRIFT across one boundary: ${b.from} -> ${b.to} over ${b.medium} (sharedTypes=${b.sharedTypes}).

This is the seam where data crosses a type/language gap and NOTHING may be statically checking that both sides agree. Open real files on BOTH sides. Determine how the contract is enforced (shared types / generated client / contract tests / runtime validation only / grep-and-pray / none). Then find concrete hazards: fields, types, nullability, enum values, or status codes where the producing side could change and the consuming side would break SILENTLY — no compile error, no failing test, no lint. Give producer file:line and consumer file:line for each. Mark alreadyDrifted=true if you find a live mismatch. Propose the lowest-cost path to make the boundary statically enforced. Score 0-100 for contract safety.`,
    { label: `drift:${b.from}->${b.to}`, phase: 'Analysis', schema: DRIFT_SCHEMA })
}
const driftPromises = (profile.boundaries || []).map(driftThunk)
// Analysis is EXECUTED in the fan-out orchestration block below (after the Gaps/
// Duplication/Knowledge defs). nav+drift only become available there, but the
// thunks are defined here so the schemas read next to them.

// =====================================================================
// Phase 4 — Gaps (could-enforce-but-don't), reasoned from the measured
// facts AND the analysis findings, so nav/drift-derived enforceable gaps
// land in the ranked leverage table instead of only the prose sections.
// =====================================================================
phase('Gaps')

const GAPS_SCHEMA = {
  type: 'object',
  properties: {
    gaps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          risk: { type: 'string', description: 'concrete risk in THIS codebase, citing a file/area + a measured fact' },
          fix: { type: 'string' },
          effort: { type: 'string', enum: ['trivial', 'small', 'medium', 'large'] },
          leverage: { type: 'string', enum: ['high', 'medium', 'low'] }
        },
        required: ['title', 'risk', 'fix', 'effort', 'leverage']
      }
    },
    notWorthEnforcing: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' }
  },
  required: ['gaps', 'notWorthEnforcing', 'summary']
}

const gapsThunk = () => agent(`${CTX}

${METRICS}

NAVIGABILITY FINDINGS: ${JSON.stringify(nav)}
CONTRACT-DRIFT FINDINGS: ${JSON.stringify(driftFindings)}

Identify guardrails this repo COULD enforce but currently does NOT, ranked by leverage, reasoning from the MEASURED FACTS and the ANALYSIS FINDINGS above (cite them). Calibrate to the release model: the gap that matters is anything that lets broken code reach the DEPLOYED artifact, at whatever branch/tag/step the gate sits — not merely "main is unprotected" if a downstream release gate exists. Consider: non-gating CI steps that let bad code reach the deployed artifact; missing pre-commit/pre-push hooks; type-aware lint for the language's #1 silent footgun (e.g. JS/TS detached promises: no-floating-promises/no-misused-promises); turning on type checking where it's disabled (e.g. checkJs:false); import-cycle detection; coverage thresholds; whether integration/e2e run in CI; dependency/vuln scanning; file-size caps scoped so data files aren't penalized; conventions that are prose-only but mechanically checkable.

ALSO turn the analysis findings into enforceable gaps where one exists — these only become actionable in THIS table:
- Navigability: a weak/absent entry-point map → add AGENTS.md/CLAUDE.md or enable codegraph; grep-invisible dispatch (string-concatenated names, runtime/DI/event-bus routing) → a lint/convention that keeps identifiers literal; oversized editable files → a scoped size cap.
- Contract drift: any boundary scored grep-and-pray / runtime-validation-only → the mechanical fix that makes it statically enforced (emit OpenAPI → codegen the client → gate the type check), as a single high-leverage gap per boundary. Do NOT restate every individual drift hazard here; capture the ENFORCEMENT intervention.

For each gap: title, concrete risk citing a file/area AND a measured fact or analysis finding, the specific fix, effort, leverage. List conventions NOT worth enforcing (false-positive noise). Be skeptical — no ceremony that wouldn't catch a real bug here.`,
  { label: 'enforcement-gaps', phase: 'Gaps', schema: GAPS_SCHEMA })

// =====================================================================
// Phase 5 — Duplication (the one well-built phase, kept): finders per
// region, each finding adversarially verified. De-emphasized in grading.
// =====================================================================
phase('Duplication')

const DUP_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          locations: { type: 'array', items: { type: 'string' } },
          occurrences: { type: 'integer' },
          description: { type: 'string' },
          extractInto: { type: 'string' },
          effort: { type: 'string', enum: ['trivial', 'small', 'medium', 'large'] },
          confidence: { type: 'number' }
        },
        required: ['title', 'locations', 'occurrences', 'description', 'extractInto', 'effort', 'confidence']
      }
    }
  },
  required: ['findings']
}
const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    keep: { type: 'boolean' },
    reason: { type: 'string' },
    severity: { type: 'string', enum: ['high', 'medium', 'low'] },
    refinedExtractInto: { type: 'string' }
  },
  required: ['keep', 'reason', 'severity', 'refinedExtractInto']
}
const DEDUP_RULE = `Apply the extract-vs-layer rule: EXTRACT only when the duplicated thing is a NAMED CONCEPT (collapsing N copies into one searchable helper is a navigation win); do NOT propose extracting a one-liner whose only effect is to add an indirection hop. Prefer high-count structural clusters; ignore coincidental similarity and already-shared code.`

const dupThunk = () => pipeline(
  profile.sourceRegions,
  (region) => agent(`${CTX}

You are a duplication hunter for the "${region.name}" region in unit "${region.unit}" (${region.purpose}). Globs: ${JSON.stringify(region.globs)}.
Read real files (Grep + Read). Report only duplication in 2+ places that is structurally similar enough that extraction genuinely reduces maintenance burden. Exact file:line locations. ${DEDUP_RULE} Highest-value findings only.`,
    { label: `dup:${region.name}`, phase: 'Duplication', schema: DUP_SCHEMA, model: M_JUDGE }),

  (found, region) => parallel(
    (found?.findings ?? []).filter((f) => f.confidence >= 0.5).map((f) => () =>
      agent(`${CTX}

Adversarially verify this duplication claim. Default keep=false unless you confirm by READING the cited code that it is genuine, structurally-similar, extraction-worthy duplication (not coincidence, not already-shared, not a trivial one-liner whose extraction only adds a hop — ${DEDUP_RULE}).

Region: ${region.name} (unit ${region.unit})
Claim: ${f.title}
Locations: ${f.locations.join(', ')}
Occurrences: ${f.occurrences}
Description: ${f.description}
Proposed extraction: ${f.extractInto}

Open the files. Confirm or refute; if real, sharpen the extraction and rate severity.`,
        { label: `verify:${f.title.slice(0, 24)}`, phase: 'Duplication', schema: VERDICT_SCHEMA, model: M_JUDGE })
        .then((v) => ({ ...f, region: region.name, unit: region.unit, verdict: v }))
    )
  )
)
// `confirmed` is computed in the fan-out orchestration block below.

// =====================================================================
// Phase 6 — Knowledge risk: cross ownership concentration (mechanical)
// with recoverability (docs+tests+navigability). Concentration is a fact;
// RISK is the crossed value. Single-owner-but-covered code is low risk.
// =====================================================================
phase('Knowledge')

const KNOWLEDGE_SCHEMA = {
  type: 'object',
  properties: {
    busFactorHeadline: { type: 'string' },
    consequenceModel: {
      type: 'object',
      description: 'the CONSEQUENCE side of bus-factor risk — WHO is harmed if a sole/dominant owner vanishes, and whether continuation can transfer to them. Bus factor is only as bad as its consequence: solo ownership of an undistributed personal project is the EXPECTED baseline (not a defect), while the SAME bus factor over org-depended-on or externally-distributed code is where it actually bites. This is orthogonal to recoverability and scales the residual risk.',
      properties: {
        dependentScope: { type: 'string', enum: ['personal-no-consumers', 'org-internal', 'external-consumers', 'unknown'], description: 'who relies on this if the owner leaves: nobody beyond the author / the owning org or other internal teams / external+distributed consumers. Infer from team + release.artifactEgress (a published artifact => external-consumers) unless the caller declared dependentScope.' },
        isDistributed: { type: 'boolean', description: 'does a build artifact reach consumers outside the author? read from release.artifactEgress' },
        consumerReach: { type: 'string', enum: ['none', 'niche', 'widely-used', 'unknown'], description: 'rough blast radius of distribution — scales the consequence; a published artifact with many dependents amplifies a bus factor of 1 even when the code itself is fine' },
        forkability: { type: 'string', enum: ['forkable', 'partially-forkable', 'not-forkable', 'n-a'], description: 'can a THIRD PARTY continue it if the owner vanishes? requires source available + a license that permits a fork + a build a stranger can reproduce. A proprietary/closed distributed artifact is NOT forkable — losing the owner kills it with no recourse. n-a if nothing is distributed.' },
        forkabilityBasis: { type: 'string', description: 'license id + source availability + build-reproducibility evidence behind the forkability call' },
        continuationFriction: { type: 'string', description: 'what a fork CANNOT inherit even when the code is forkable, and the consumer-side cost of switching: published namespace / registry name / marketplace identity, signing keys or publisher credentials, the domain, accrued reviews/SEO/trust. Name the ecosystem wrinkle concretely (e.g. "a marketplace fork ships as a SECOND, distinct extension — the registry now lists two and users must actively migrate; not the maintainer\'s fault, an ecosystem artifact"). "none" if continuation transfers cleanly.' },
        notAuthorFault: { type: 'boolean', description: 'true when the residual continuity risk stems from the project being solo-by-nature or from ecosystem mechanics (namespace/identity non-transfer), NOT from the maintainer neglecting maintainability — a solo author who made the code forkable + tested + documented has done what they can. Flag as a context note, do NOT grade as a personal defect.' }
      },
      required: ['dependentScope', 'isDistributed', 'forkability']
    },
    areas: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          area: { type: 'string' },
          unit: { type: 'string' },
          concentration: { type: 'string', enum: ['high', 'medium', 'low'], description: 'from ownership share + bus factor' },
          recoverability: { type: 'string', enum: ['high', 'medium', 'low'], description: 'can the knowledge be reconstructed from tests+docs+navigable code if the owner leaves?' },
          residualRisk: { type: 'string', enum: ['high', 'medium', 'low'], description: 'concentration crossed with (in)recoverability AND consequence-of-loss (dependentScope/distribution/forkability from consequenceModel) — high concentration over a personal undistributed project is LOW residual risk; the same over org-critical or non-forkable distributed code is HIGH' },
          why: { type: 'string' },
          whatWouldLowerIt: { type: 'string', description: 'the cheapest intervention: usually tests/docs on the concentrated area, not redistributing commits' }
        },
        required: ['area', 'unit', 'concentration', 'recoverability', 'residualRisk', 'why', 'whatWouldLowerIt']
      }
    },
    orphanedAreas: { type: 'array', items: { type: 'string' }, description: 'areas whose owners are no longer active — no human to ask AND maybe undocumented' },
    summary: { type: 'string' }
  },
  required: ['busFactorHeadline', 'consequenceModel', 'areas', 'summary']
}

const DATAMODEL_SCHEMA = {
  type: 'object',
  properties: {
    stores: {
      type: 'array',
      description: 'every distinct data store in the system (primary DB, read replicas, caches, queues, blob stores, external SaaS DBs)',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          kind: { type: 'string', description: 'e.g. postgres, mysql, redis, dynamodb, s3, elasticsearch, sqlite' },
          unit: { type: 'string', description: 'owning deployable unit' },
          managedBy: { type: 'string', description: 'ORM / migration tool / raw SQL / unknown' },
          migrationDir: { type: 'string', description: 'path to migration files, or null' },
          schemaFile: { type: 'string', description: 'path to schema definition file if one exists (e.g. schema.prisma, *.edmx, DbContext), or null' }
        },
        required: ['name', 'kind', 'unit', 'managedBy']
      }
    },
    evolution: {
      type: 'object',
      properties: {
        totalMigrations: { type: 'integer' },
        migrationsInActiveWindow: { type: 'integer', description: `migrations committed in the last ${ACTIVE_MONTHS} months` },
        migrationsInRecentWindow: { type: 'integer', description: `migrations committed in the last ${RECENT_MONTHS} months` },
        trajectory: { type: 'string', enum: ['active', 'slowing', 'stale', 'no-migrations', 'unknown'] },
        lastMigrationDate: { type: 'string' },
        hotRegions: {
          type: 'array',
          description: 'tables/entities changed by 3+ migrations — actively evolving areas',
          items: {
            type: 'object',
            properties: {
              table: { type: 'string' },
              migrationCount: { type: 'integer' },
              lastChanged: { type: 'string' },
              trend: { type: 'string', enum: ['still-active', 'cooling', 'dormant'] }
            },
            required: ['table', 'migrationCount', 'lastChanged', 'trend']
          }
        },
        coldRegions: {
          type: 'array',
          description: 'tables/entities with no migration in the active window — potentially forgotten, unused, or just stable',
          items: {
            type: 'object',
            properties: {
              table: { type: 'string' },
              lastChanged: { type: 'string', description: 'date of last migration touching this table, or "never-migrated" if defined elsewhere' },
              unusedSignals: { type: 'array', items: { type: 'string' }, description: 'signals it may be unused: no ORM queries found, no API surface referencing it, no recent git touches to any consuming code' }
            },
            required: ['table', 'lastChanged']
          }
        },
        deprecatedEntities: {
          type: 'array',
          description: 'entities/tables DEFINED in the model/schema but no longer live — driven by USAGE, NOT migration age. An ORM that generates migrations from the whole model (EF Core, Prisma) re-snapshots a deprecated entity into every migration, so migration recency does NOT prove liveness and the migration-cold heuristic will never flag it. The real signals are read/write query sites, API/job surface, explicit deprecation markers, and the age of CONSUMING code.',
          items: {
            type: 'object',
            properties: {
              entity: { type: 'string' },
              definedIn: { type: 'string', description: 'DbContext/DbSet, schema file, or DDL location' },
              readSites: { type: 'integer', description: 'BEHAVIORAL read query sites only — a query/projection in a service/handler/controller/repository/job, or .Include/.Select/.Where touching it in such code. EXCLUDES the DbSet line, the entity own file, EF config/mapping, and navigation-property DECLARATIONS on other entities (schema topology, not usage). -1 if not determinable' },
              writeSites: { type: 'integer', description: 'BEHAVIORAL insert/update/delete sites in service/handler/job/repository code; same exclusions as readSites (DbSet line, own file, EF config, nav declarations do NOT count). -1 if not determinable' },
              referencedOnlyStructurally: { type: 'boolean', description: 'true if EVERY reference is structural — its DbSet line, own file, EF config, or a nav-property declaration on another entity — i.e. dead despite a high raw grep count (the self-floor / nav-inflation trap)' },
              apiOrJobReferenced: { type: 'boolean', description: 'referenced by any API/DTO/controller OR background job/handler' },
              deprecationMarkers: { type: 'array', items: { type: 'string' }, description: 'explicit markers found: [Obsolete]/@deprecated/@Deprecated, comments (deprecated/legacy/do-not-use/TODO-remove), naming (Legacy*/ *Old / V1 shadowed by a V2), or a replacement entity' },
              lastConsumingCodeTouch: { type: 'string', description: 'git date of the last change to CODE that consumes it (not the migration), or "none-found"' },
              verdict: { type: 'string', enum: ['still-used', 'stable-unused', 'deprecated', 'forgotten'], description: 'still-used = false alarm; stable-unused = referenced but dormant; deprecated = superseded or explicitly marked; forgotten = no usage and no marker, likely dead' },
              evidence: { type: 'string' }
            },
            required: ['entity', 'verdict', 'evidence']
          }
        }
      },
      required: ['totalMigrations', 'trajectory', 'hotRegions', 'coldRegions', 'deprecatedEntities']
    },
    consistencySurface: {
      type: 'object',
      description: 'risks that arise from having multiple stores — the places where a transaction cannot span a boundary. This is a SILENT-BREAKAGE seam (an editor gets no compile/test signal), so it counts on the LLM axis too, not just the human axis.',
      properties: {
        crossStoreWrites: {
          type: 'array',
          description: 'code paths that write to more than one store in a single logical operation with no compensating transaction/saga/outbox',
          items: {
            type: 'object',
            properties: {
              location: { type: 'string', description: 'file:line of the write orchestration' },
              stores: { type: 'array', items: { type: 'string' } },
              hazard: { type: 'string', description: 'what state corruption looks like if this fails halfway' },
              mitigated: { type: 'boolean', description: 'is there an outbox, saga, compensating write, or idempotency key?' }
            },
            required: ['location', 'stores', 'hazard', 'mitigated']
          }
        },
        cacheConsistency: {
          type: 'array',
          description: 'cache invalidation patterns — explicit TTL, event-driven, write-through, or none found',
          items: {
            type: 'object',
            properties: {
              cache: { type: 'string' },
              pattern: { type: 'string', enum: ['write-through', 'explicit-invalidation', 'ttl-only', 'none-found'] },
              stalenessRisk: { type: 'string', description: 'what a reader sees if the cache is stale and for how long' },
              location: { type: 'string' }
            },
            required: ['cache', 'pattern', 'stalenessRisk']
          }
        },
        singleStore: { type: 'boolean', description: 'true if there is only one store (no cross-store consistency risk)' }
      },
      required: ['singleStore']
    },
    modelReadability: {
      type: 'object',
      description: 'how easy is it for a new HUMAN to build a mental model of the data? (an LLM greps the schema and does not need this — weight it on the human axis)',
      properties: {
        entityCount: { type: 'integer', description: 'approximate number of top-level tables/entities/collections' },
        hasErDiagramOrDocs: { type: 'boolean' },
        namingConsistency: { type: 'string', enum: ['consistent', 'mixed', 'inconsistent'], description: 'naming conventions across tables/columns (snake_case vs camelCase vs mixed, plural vs singular, abbreviations)' },
        nullabilityClarity: { type: 'string', enum: ['explicit', 'mostly-explicit', 'implicit'], description: 'are nullable vs non-nullable columns/fields clearly expressed in the schema, or do you have to read the ORM model to know?' },
        schemaVsCodeDrift: {
          type: 'array',
          description: 'entities/columns present in the schema but with no ORM model or query, OR ORM models referencing columns not in any migration — signs of drift between schema and code',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['schema-only', 'code-only', 'mismatch'] },
              entity: { type: 'string' },
              evidence: { type: 'string' }
            },
            required: ['kind', 'entity', 'evidence']
          }
        },
        score: { type: 'integer', description: '0-100 readability for a human new to the codebase' },
        notes: { type: 'string' }
      },
      required: ['entityCount', 'hasErDiagramOrDocs', 'namingConsistency', 'nullabilityClarity', 'schemaVsCodeDrift', 'score']
    },
    summary: { type: 'string' }
  },
  required: ['stores', 'evolution', 'consistencySurface', 'modelReadability', 'summary']
}

const knowledgeThunk = () => agent(`${CTX}

${METRICS}

NAVIGABILITY: ${JSON.stringify(nav)}

Assess BUS-FACTOR RISK — but do NOT equate concentration with risk. Ownership concentration is a measured fact (in MAINTAINERS above). It becomes RISK only when crossed with TWO independent dampeners — irrecoverability AND consequence-of-loss:

  residual risk(area) = ownership concentration  ÷  recoverability(tests + docs + navigability)  ×  consequence-of-loss(who depends on it · distribution reach · (non-)transferability of continuation)

RECOVERABILITY (can the knowledge be reconstructed?): a single-owner area that is well-tested, documented, and navigable is LOW on this axis — the knowledge lives in the artifact, and an LLM agent can operate on it without the owner. Untested + undocumented + large/grep-invisible code is HIGH — losing the owner orphans it, and an LLM is as stuck as a new hire because the code is the only spec.

CONSEQUENCE-OF-LOSS (who is harmed, and can continuation transfer?) — fill consequenceModel, because the SAME bus factor of 1 means opposite things by context and the grade must reflect that:
- dependentScope: a solo-owned PERSONAL project with NO external consumers => bus factor 1 is the EXPECTED baseline, NOT a finding — do not penalize it; say so explicitly. Solo ownership of code an ORG or other internal teams depend on => a genuine single-point-of-failure for that org. A DISTRIBUTED artifact (see release.artifactEgress) => the risk transfers to external consumers. Infer scope from team + artifactEgress unless the caller declared dependentScope.
- consumerReach scales it: a published artifact with many dependents amplifies bus factor 1 even when the code is clean; one with ~no users does not.
- forkability is a real MITIGATION but only if it actually exists: source available + a license that permits a fork + a build a stranger can reproduce. CHECK THE LICENSE (read LICENSE / package manifest). A permissively-licensed, maintainable, forkable distributed artifact has LOW residual risk even at bus factor 1 — anyone can pick it up. A proprietary/closed distributed artifact is NOT forkable: losing the owner kills it with no recourse — HIGH, regardless of code quality.
- continuationFriction: even a clean fork CANNOT inherit the published identity — registry/package namespace, marketplace publisher ID, signing keys/credentials, the domain, accrued reviews/SEO/trust — and consumers must actively migrate. Name the ecosystem wrinkle concretely (e.g. a forked VS Code/marketplace extension ships as a SECOND, distinct listing — the marketplace now shows two and users must switch). This is residual continuity cost, not a code defect.
- notAuthorFault: when the residual risk is solo-by-nature or pure ecosystem mechanics (identity non-transfer) AND the author already made the code forkable/tested/documented, set this true: report it as a CONTEXT NOTE, do NOT grade it as the maintainer's personal failing. The cheapest interventions here are continuity ones (a SUCCESSORS/handoff note, a named backup owner, publishing build/release steps a forker can follow) — NOT redistributing commits.

For each concentrated or orphaned area from the maintainer data, rate concentration, recoverability (use the test reality + nav findings), and the crossed residualRisk (fold in the project-level consequenceModel). State why, and the cheapest intervention to lower it. Flag orphaned areas explicitly. Give a one-line bus-factor headline that names the consequence framing (e.g. "solo but forkable + low reach → low real risk", or "solo owner of org-critical untested area → high").`,
    { label: 'knowledge-risk', phase: 'Knowledge', schema: KNOWLEDGE_SCHEMA })

const dataModelThunk = () => agent(`${CTX}

${METRICS}

Analyse the DATA MODEL for maintainability. Two distinct signals come out of this, and they land on DIFFERENT grading axes — keep them separate:
- modelReadability (naming, ER diagram, nullability clarity) is a HUMAN signal: a human must build a mental model to change data safely; an LLM greps the schema and does not need it.
- consistencySurface (cross-store writes, cache invalidation) is a SILENT-BREAKAGE seam that counts on BOTH axes: an editor (human OR LLM) who changes one store and forgets the other gets no compile error and no failing test — the same grep-and-pray hazard as a cross-service contract.

STORES: enumerate every distinct data store (primary DB, replicas, Redis/Memcached, queues, blob stores, external SaaS with its own persistence). For each: what manages its schema (ORM, migration tool, raw SQL, unknown), and where the migration files and schema definition live.

EVOLUTION TRAJECTORY: if migrations exist, count total and count within the active/recent windows (\`git log --since="${ACTIVE_MONTHS} months ago"\` / \`"${RECENT_MONTHS} months ago"\` on the migration directory; use \`git -C <unit> ...\` per owning unit). Classify trajectory: active / slowing / stale / no-migrations / unknown. For HOT and COLD regions you must know which TABLE each migration touches — counts alone come from git, but per-table attribution requires OPENING the migration bodies (the up/SQL/CreateTable/AddColumn statements) and reading the table/entity names. Hot = tables touched by 3+ migrations (actively evolving). Cold = tables with no migration in the active window — but treat this as a CHURN signal only (the schema isn't changing), NOT a liveness signal.

DEPRECATED / DEAD ENTITIES (fill deprecatedEntities) — this is the part migration age MISSES, so do it as a separate, USAGE-driven pass. Enumerate entities from the MODEL/schema itself (DbContext DbSets, schema.prisma, table DDL) — that is the denominator, NOT the migration list. MIGRATION AGE IS NEVER A LIVENESS SIGNAL, and it lies in DIFFERENT directions depending on the tool — do NOT pattern-match a single symptom: snapshot-based ORMs (EF Core) re-emit a dead entity into EVERY migration so it looks migration-HOT; diff-based ones (Django, Alembic, Prisma) emit no new migration for a dead-but-unchanged model so it looks migration-COLD; hand-written migrations (Flyway, Liquibase, golang-migrate, goose) just go quiet. All three are noise — a migration-recency heuristic mis-grades in one direction or the other, so ignore migration timing entirely. Judge liveness by BEHAVIORAL USAGE — and be ruthless about what counts, because two kinds of reference are STRUCTURAL topology that a naive grep mistakes for liveness:
  (a) SELF-FLOOR: a dead entity is ALWAYS referenced by its own DbSet<T> line, its own definition file, and its ORM configuration/mapping — IEntityTypeConfiguration<T>, the OnModelCreating fluent block, model-builder calls (.Entity<T>(), .Ignore<T>(), .HasMany/.HasOne), the model snapshot + .Designer files. Subtract ALL of it — and subtract config by KIND, not just by path: a model-builder call like .Ignore<T>() often sits in a Startup/registration file OUTSIDE the entity dir, so a path filter alone leaks it into the behavioral count (a lone .Ignore<Errorlog>() reads as one "live" ref when it is the OPPOSITE — the ORM being told NOT to map it). That is how an entity is MAPPED, not how it is USED. A dead table floors at these refs, never at zero; ranking by raw grep count hides it.
  (b) NAV-PROPERTY INFLATION: a dead entity with a UserId (or any FK) makes the widely-used parent (User) carry an inverse nav property (e.g. List<Dead>) and the dead entity carry a User back-ref. Those property DECLARATIONS live inside entity class files and are SCHEMA TOPOLOGY — a reference to the dead type from INSIDE another *entity* file does NOT make it alive. Exclude every reference that originates within the entity layer.
So count ONLY references in BEHAVIORAL code OUTSIDE the entity layer and EF config: a query/command/projection in a service/handler/controller/repository/job, a raw SQL string, or a DTO/mapping that is itself reached by live code. A navigation property counts ONLY when it appears at a QUERY SITE (.Include(x => x.Deads), .Select, .Where) in behavioral code — never where it is declared. RANK ENTITIES BY THIS BEHAVIORAL COUNT, not raw grep count. Also record whether any API/DTO/controller or background job references it, and the git date of the last change to CONSUMING code (not the migration). An entity whose ONLY references are its DbSet line, its own file, EF config, and nav declarations on other entities is dead however high its raw grep count — set referencedOnlyStructurally=true.

TWO-STAGE GREP — a TYPE-name grep ALONE under-counts and yields FALSE DEATHS, because code commonly consumes an entity through its DbSet PROPERTY name (the plural, e.g. \`_ctx.Events.Where(...)\`), which never mentions the type. So: STAGE 1 = behavioral census on the TYPE name; STAGE 2 = for every entity still at zero, re-grep its DbSet PROPERTY name in behavioral code — BUT confirm each hit is dotted off the DbContext instance (\`_db.Events\`, \`context.Events\`); coincidental matches on unrelated objects (\`keycloak.Events\`, a Serilog \`.Events\`, some other type's \`.Items\`) are FALSE ALIVES, not usage. Only a confirmed DbContext-property access OR a real type-name query keeps an entity above zero. If the query layer is RAW SQL with no ORM type/property references (Dapper, sqlc, hand-rolled SQL), neither grep finds usage — grep the TABLE NAME across query/.sql files instead and LOWER confidence: absence of a code reference is not death when the queries are string SQL.

Also scan for explicit deprecation markers: [Obsolete]/@deprecated/@Deprecated attributes AT THE CLASS LEVEL (a marker on a single property/column does NOT deprecate the whole entity — verify the attribute sits on the type, not a field), comments (deprecated/legacy/do-not-use/TODO-remove), naming (Legacy*, *Old, a V1 shadowed by a V2), and entities a newer one replaced. Classify each still-used / stable-unused / deprecated / forgotten. An entity mapped in the model with ~zero read sites and no API/job surface is a deprecation candidate even if it was migrated last week — flag it; do NOT let recent migration activity reassure you it is alive.

CONSISTENCY SURFACE: if multiple stores exist, find code paths that write to more than one store in a single logical operation (e.g. write to Postgres then invalidate Redis, or write to DB then enqueue a job). For each: where is the orchestration (file:line), which stores, what partial failure looks like, and is there a compensating mechanism (outbox, saga, idempotency key, at-least-once retry)? For caches: invalidation pattern — write-through, explicit invalidation on mutation, TTL-only, or nothing found — and what a reader sees when stale. If there is only ONE store, set singleStore=true and move on.

MODEL READABILITY: count top-level entities. ER diagram or schema docs? Naming consistency (snake_case/camelCase/mixed, plural/singular, abbreviations). Nullability — explicit in the schema, or implicit in ORM code? Schema-vs-code drift: entities/columns in migrations with no ORM model or query, or ORM models referencing columns absent from any migration. Score 0-100 readability for a human new to the codebase.

Be concrete — cite file paths and table names. Distinguish "stable by design" from "forgotten" using git evidence.`,
    { label: 'data-model', phase: 'DataModel', schema: DATAMODEL_SCHEMA })

// =====================================================================
// Front-half fan-out — dependency-ordered, NOT phase-serial.
// dup + datamodel depend only on detect/metrics, so they run concurrently
// under the analysis->gaps critical path instead of strictly after it.
// nav+drift are scheduled FIRST so the cap doesn't let dup's fan starve the
// critical path; gaps (needs nav+drift) and knowledge (needs nav) then run
// together while dup/datamodel are still finishing.
// =====================================================================
const analysisP = parallel([navThunk].concat(driftPromises))  // critical path — claims slots first
const dupP = dupThunk()                                        // independent — fills slack
const dataModelP = dataModelThunk()                            // independent — fills slack

const analysisResults = await analysisP
const nav = analysisResults[0]
const driftFindings = analysisResults.slice(1).filter(Boolean)
log(`Analysis: nav=${nav?.score}, boundaries audited=${driftFindings.length}, worst contract score=${driftFindings.length ? Math.min(...driftFindings.map((d) => d.score)) : 'n/a'}`)

const [gaps, knowledge] = await parallel([gapsThunk, knowledgeThunk])
log(`Knowledge: ${knowledge?.busFactorHeadline ?? '(none)'}`)

const verifiedByRegion = await dupP
const confirmed = verifiedByRegion.flat().filter(Boolean).filter((f) => f.verdict?.keep)
log(`Duplication: ${confirmed.length} confirmed clusters`)

const dataModel = await dataModelP
log(`DataModel: stores=${dataModel?.stores?.length}, trajectory=${dataModel?.evolution?.trajectory}, entities=${dataModel?.modelReadability?.entityCount}, readability=${dataModel?.modelReadability?.score}, single-store=${dataModel?.consistencySurface?.singleStore}`)

// =====================================================================
// Phase 7 — Completeness critic AS A PLANNER, then INVESTIGATE.
// The critic is the only agent that DISCOVERS gaps by asking "what wasn't
// checked" rather than being told what to find — so it must not dead-end in a
// summary. It names the unmeasured dimensions; the script then spawns one
// investigator per worthwhile dimension (driven by the critic's OWN
// howToMeasure) that actually goes and looks. Their findings fold into the
// dossier BEFORE grading, so a confirmed gap (e.g. committed live secrets that
// dependency scanning structurally cannot catch) MOVES the grade instead of
// sitting in a footnote. Runs before Grade for exactly that reason.
// =====================================================================
phase('Critic')

// Dossier is built here (everything it needs is measured by now) so the critic
// and its investigators share it, and the augmented version flows into Grade.
const dossierObj = {
  profile,
  metrics: { gating, sizeMetrics, testReality, testRun, depFreshness, maintainers },
  enforcementGaps: gaps,
  navigability: nav,
  contractDrift: driftFindings,
  dataModel,
  knowledgeRisk: knowledge,
  confirmedDuplication: confirmed.map((f) => ({ title: f.title, region: f.region, unit: f.unit, locations: f.locations, severity: f.verdict.severity, effort: f.effort, fix: f.verdict.refinedExtractInto }))
}
let dossier = JSON.stringify(dossierObj, null, 2)

const CRITIC_SCHEMA = {
  type: 'object',
  properties: {
    unmeasuredDimensions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          dimension: { type: 'string' },
          whyItMatters: { type: 'string' },
          howToMeasure: { type: 'string', description: 'a concrete, cheap method an investigator can execute now (commands, files to open)' },
          probeWorthwhile: { type: 'boolean', description: 'true if a short investigation now would likely surface a real, gradable finding (vs. genuinely out of scope / needs tooling we lack)' },
          priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'rank for investigation if probe budget is limited' }
        },
        required: ['dimension', 'whyItMatters', 'howToMeasure', 'probeWorthwhile', 'priority']
      }
    },
    lowConfidenceFindings: { type: 'array', items: { type: 'string' }, description: 'findings resting on thin sampling that a deeper pass should confirm' },
    coverageStatement: { type: 'string', description: 'one paragraph: what this review DID and did NOT examine' }
  },
  required: ['unmeasuredDimensions', 'coverageStatement']
}

const critic = await agent(`You are the completeness critic for a maintainability review. Your job is to prevent "we didn't look" from reading as "it's fine" — and, crucially, to set up the NEXT step that actually looks. You are NOT writing the closing summary; you are producing a PROBE PLAN.

Given everything examined (below), name the maintainability dimensions that were NOT measured or only thinly sampled — e.g. secret/config management, runtime error handling & failure semantics, observability/logging quality, migration safety, dead/unreachable code, runtime performance/N+1, authn/authz robustness beyond what was tested, accessibility — whichever are genuinely unexamined HERE. (Dependency freshness/vuln exposure and test pass/fail ARE measured this run — only flag them if the measurement came back not-runnable/unknown.)

For EACH dimension give: why it matters for THIS stack; a concrete cheap howToMeasure an investigator can execute immediately (exact commands, exact files to open — be specific enough that another agent can just run it); probeWorthwhile (true if a short look now would likely surface a real, gradable finding); and priority (high/medium/low). Be honest about probeWorthwhile=false where a real check needs tooling or runtime we don't have here — don't pad the plan. Also flag findings that rest on thin sampling, and end with a one-paragraph coverage statement.

EXAMINED:
${dossier}`,
  { label: 'completeness-critic', phase: 'Critic', schema: CRITIC_SCHEMA })

const PRIO = { high: 0, medium: 1, low: 2 }
const probes = (critic.unmeasuredDimensions || [])
  .filter((d) => d.probeWorthwhile !== false)
  .sort((a, b) => (PRIO[a.priority] ?? 1) - (PRIO[b.priority] ?? 1))
  .slice(0, MAX_CRITIC_PROBES)
log(`Critic: ${(critic.unmeasuredDimensions || []).length} unmeasured dimensions named; investigating top ${probes.length}${MAX_CRITIC_PROBES === 0 ? ' (probes disabled)' : ''}`)

// =====================================================================
// Phase 8 — Investigate: one agent per worthwhile critic-found dimension,
// driven by the critic's own howToMeasure. This is guided DISCOVERY (the hard
// "what to look for" reasoning already happened in the critic), so it inherits
// the session model rather than being downshifted — these are the highest-
// signal findings in the review and few in number.
// =====================================================================
phase('Investigate')

const INVESTIGATION_SCHEMA = {
  type: 'object',
  properties: {
    dimension: { type: 'string' },
    ran: { type: 'string', description: 'what you actually did — commands run, files opened' },
    confirmed: { type: 'boolean', description: 'is the suspected problem actually present? (false = looked, did not find it / not an issue here)' },
    severity: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
    finding: { type: 'string', description: 'what you found, concretely' },
    evidence: { type: 'string', description: 'file:line, committed value shape (do NOT echo full secrets), or command-output tail proving it' },
    gradeImpact: { type: 'string', description: 'which grade axis/factor this should move and how, or "none"' },
    recommendation: { type: 'string' }
  },
  required: ['dimension', 'ran', 'confirmed', 'severity', 'finding', 'evidence']
}

const investigations = (await parallel(probes.map((d) => () =>
  agent(`${CTX}

The completeness critic flagged a maintainability dimension the first pass NEVER measured. GO MEASURE IT NOW — do not restate that it is unmeasured; actually run the checks and report what is true in THIS repo.

DIMENSION: ${d.dimension}
WHY IT MATTERS: ${d.whyItMatters}
HOW TO MEASURE (the critic's suggested method — follow it, adapt as the repo requires): ${d.howToMeasure}

Open real files and run real commands (wrap anything that could hang in a timeout). Then report: what you actually ran; whether the suspected problem is CONFIRMED present (false if you looked and it is fine); a severity; the concrete finding; evidence as file:line / command-output tail / value-SHAPE (never paste a full live secret back — mask it); and which grade factor/axis it should move, if any. Be skeptical: confirm before you alarm, and say "not an issue here" when that is the honest result.`,
    { label: `investigate:${d.dimension.slice(0, 28)}`, phase: 'Investigate', schema: INVESTIGATION_SCHEMA })
))).filter(Boolean)

const confirmedProbes = investigations.filter((i) => i.confirmed)
const highSev = confirmedProbes.filter((i) => i.severity === 'high')
log(`Investigate: ${investigations.length} probed, ${confirmedProbes.length} confirmed${highSev.length ? `, ${highSev.length} HIGH-severity: ${highSev.map((i) => i.dimension).join('; ')}` : ''}`)

// Fold the investigation results into the dossier so the graders treat them as
// measured facts, not afterthoughts.
dossierObj.criticInvestigations = investigations
dossier = JSON.stringify(dossierObj, null, 2)

// =====================================================================
// Phase 9 — Grade: banded, must-cite-facts, two axes, then RECONCILE/VERIFY.
// The most important output finally gets an adversarial pass.
// =====================================================================
phase('Grade')

const BANDS = `SCORING BANDS (pick the band each axis-factor falls in; the overall score must be consistent with them — do not float free of the bands):
- ENFORCEMENT gate (edit -> DEPLOYED ARTIFACT, calibrated to the release model — grade the gate that protects what ships, at whatever branch/tag/step it sits; use gateBeforeRelease/gateLocation, NOT a generic "is main protected"):
  F: no automated check blocks broken code from reaching the deployed artifact anywhere on the path.   D: checks exist but ALL non-gating.   C: some gating on the release path, key checks (type/test) non-gating or absent.   B: lint+type gate the release path, tests run but partial.   A: lint+type+meaningful tests all block the release/deploy.
  NOTE: if main is an integration branch and the real gate is downstream (e.g. main->release CI before a test deploy), an unprotected main is a hygiene note, not an F — grade the downstream gate. Conversely, do not credit a gate that runs but cannot fail the deploy (continueOnError) on any branch.
- RELEASE INTEGRITY / ARTIFACT EGRESS (supply-chain AUTHORIZATION — separate failure mode from the correctness gate above; use gating.egressIntegrity + release.artifactEgress/weakestEgress): grade the LEAST-controlled channel by which a DISTRIBUTED artifact reaches users, not the best-controlled one. If an approved/signed primary channel coexists with a side door shipping the SAME artifact under weaker control (e.g. a publish-on-tag-push with no approval — npm/PyPI/container/release-binary, or a GitHub-release artifact alongside a gated marketplace publish), the SIDE DOOR sets this grade — a strong primary channel does not redeem a weak one.
  F: any actor who can push code/tags publishes a distributed artifact with no human approval and no restricted credential.   C: a side-door egress exists but to a lower-blast-radius channel (a release page a user must manually download from, not the marketplace/registry their client auto-updates from).   B: the weakest distribution channel needs a restricted secret but no human approval.   A: every channel that distributes the artifact requires a manual approval, protected environment, or restricted secret.   N/A: nothing is distributed (internal-only deploy already covered by the enforcement gate).
  Blast radius calibrates severity but not existence: a tag-triggered publish of the same artifact an approved channel ships is a real integrity gap even when lower-severity (e.g. a release page vs the registry users auto-update from) — do not let "the primary channel is gated" hide it.
- NAVIGABILITY: use the measured nav score (A>=85, B 70-84, C 55-69, D 40-54, F<40).
- TEST REALITY: F none; D token/template scaffolds only; C partial; B substantial in core; A substantial + gating. HARD CAP: if TEST EXECUTION shows anySuiteRed=true, this factor cannot exceed C no matter how much coverage exists — a red suite is a landmine, not a safety net. (timed-out/needs-services/not-runnable is UNKNOWN, not a pass — do not credit it as green.)
- DEPENDENCY exposure: F a known critical/high vuln sits unpatched with no scanning gate; C moderate vulns or many major-behind deps, no scanning in CI; B only low/moderate and reasonably current; A no known criticals/highs and a dependency/vuln scan runs. If audit was not-runnable, mark UNKNOWN and say so — do not score it A by default.
- CONTRACT/BOUNDARY safety: F grep-and-pray across a type gap; C runtime-validation only; B generated/shared types not gated; A shared/generated types gated by a type check.
- BUS-FACTOR residual risk: weight by recoverability AND consequence-of-loss, NOT raw concentration. Use consequenceModel. A solo/concentrated owner is only a real risk where someone is harmed if they vanish: F a non-forkable distributed artifact OR an org-critical area that is also untested/undocumented (single point of failure with no recourse); C concentrated + org-internal but recoverable, or distributed-but-forkable with high continuation friction; B concentrated but well-covered with a continuity path (forkable + low reach, or a named backup/handoff); A no concentration risk, or fully recoverable + cleanly transferable. CONTEXT FLOOR: a solo-owned PERSONAL project with no external consumers is the EXPECTED baseline — bus factor 1 is N/A there, not a demerit. And where consequenceModel.notAuthorFault is true (solo-by-nature, or pure ecosystem identity non-transfer, with the code already forkable/tested/documented), treat residual continuity risk as a CONTEXT NOTE — do not drop the grade for it; the author has done all that is in their control.
- DATA-MODEL: two sub-signals. READABILITY (human axis): F schema-vs-code drift or several forgotten/deprecated entities still mapped in the model (dead weight a human must wade through) + inconsistent naming + implicit nullability; C single readable store, some naming drift, no ER docs; B consistent naming + explicit nullability OR documented model; A documented (ER/docs) + consistent + explicit + no drift. CONSISTENCY SURFACE (BOTH axes): F multi-store cross-store writes with no outbox/saga AND cache with no invalidation (silent corruption on any edit); C cross-store writes mitigated by idempotency/retry only; B explicit invalidation + at-least-once; A single store, or every cross-store write transactional/outboxed. A single-store system scores N/A on consistency — do not penalize.
A strong lint CONFIG with no gate is NOT above a C on the enforcement factor. Be calibrated, not generous.
A gate that exists downstream (on the release branch/tag) but not at main still counts as a gate on the release path — grade it as present; only the window between main and the release gate is unguarded, which is a lesser, recoverable risk.
- CRITIC INVESTIGATIONS: the dossier may include a "criticInvestigations" array — gaps the first pass missed, then actually checked. Treat every CONFIRMED one as a measured fact and reflect it in the most relevant factor band; a confirmed HIGH-severity finding (e.g. committed live credentials, auto-migrate-on-prod with blocking ops, swallowed failures with no logging) caps that factor and the overall grade must not float above it. A probe that looked and found nothing is reassurance, not a penalty.`

const CALIBRATION = `CONTEXT CALIBRATION: team=${profile.context.team}, deployContext=${profile.context.deployContext}. RELEASE MODEL: mainRole=${profile.release?.mainBranchRole ?? 'unknown'}, gateLocation=${profile.release?.gateLocation ?? 'unknown'}, deployTarget=${profile.release?.deployTarget ?? 'unknown'}.
- Grade the gate that protects the DEPLOYED artifact (gateBeforeRelease / release.gateLocation), NOT a generic "is main protected". If main is an integration branch with a gated downstream release, a soft main is a hygiene note — do not penalize it as a missing gate.
- solo and/or test/staging target: do NOT heavily penalize an ungated deploy; the real risk is the ABSENCE of ANY enforcement point between an edit and the deployed artifact. Weight machine-checkable guardrails heavily.
- team and/or prod target: weight release-path gating, onboarding docs, test coverage that gives confidence to change, AND bus-factor residual risk heavily.
- BUS-FACTOR consequence (dependentScope=${profile.context.dependentScope ?? 'infer from team + artifactEgress'}): the harm of a low bus factor depends on WHO depends on the code, not the number alone. A solo-owned personal project with no external consumers => bus factor 1 is the EXPECTED baseline; do NOT penalize it. Org-internal dependence => single-point-of-failure for the org; weight it. A DISTRIBUTED artifact => weight by consumer reach and FORKABILITY: permissively-licensed + maintainable + forkable largely neutralizes bus factor 1 (anyone can continue it); proprietary/closed does not (no recourse). Residual continuity friction that is solo-by-nature or pure ecosystem identity non-transfer (consequenceModel.notAuthorFault) is a CONTEXT NOTE, not a graded defect against the maintainer.`

const GRADE_SCHEMA = {
  type: 'object',
  properties: {
    grade: { type: 'string' },
    score: { type: 'integer' },
    factorBands: {
      type: 'array',
      description: 'the band chosen for each scoring factor, with the measured fact that justifies it',
      items: {
        type: 'object',
        properties: { factor: { type: 'string' }, band: { type: 'string' }, evidence: { type: 'string', description: 'the MEASURED fact justifying the band' } },
        required: ['factor', 'band', 'evidence']
      }
    },
    strengths: { type: 'array', items: { type: 'string' } },
    weaknesses: { type: 'array', items: { type: 'string' } },
    topRecommendations: { type: 'array', items: { type: 'string' } },
    rationale: { type: 'string' }
  },
  required: ['grade', 'score', 'factorBands', 'strengths', 'weaknesses', 'topRecommendations', 'rationale']
}

// dossier (incl. criticInvestigations) was built and augmented in the Critic/Investigate phases above.

const [aiGrade, humanGrade] = await parallel([
  () => agent(`${CTX}

Grade maintainability ON ONE AXIS: how maintainable for a FUTURE AI/LLM agent handed a task (no human in the loop). Weigh: machine-checkable guardrails that catch the LLM's own mistakes; whether the feedback loop actually BLOCKS bad code; navigability (in-context loadability, greppability, abstraction depth); CONTRACT SAFETY across boundaries (an LLM editing one side of a grep-and-pray contract gets NO signal it broke the other — weight this heavily); the DATA-MODEL CONSISTENCY SURFACE (cross-store writes / cache invalidation with no outbox or test — an LLM that edits one store and forgets the other gets the SAME no-signal failure as a contract break; weight it like contract safety. IGNORE data-model readability/naming here — an LLM greps the schema and does not need a mental model); self-documenting vs prose-only conventions; bus-factor residual risk (an orphaned+undocumented area is as opaque to an LLM as to a new human). An LLM benefits MORE than a human from mechanical enforcement and small focused files.

${BANDS}

${CALIBRATION}

Every factorBand MUST cite a measured fact from the dossier. Do not assert a strength the metrics don't support.

DOSSIER:
${dossier}`,
    { label: 'grade:ai-axis', phase: 'Grade', schema: GRADE_SCHEMA }),

  () => agent(`${CTX}

Grade maintainability ON ONE AXIS: handed to a HUMAN developer new to the codebase. Weigh: onboarding ramp (README/docs/agent-guide); test coverage giving confidence to change (use the MEASURED test reality — do NOT credit scaffold/template suites as coverage); readability; cognitive load of large files; duplication drift; naming; the DATA MODEL a human must build a mental model of — readability (naming consistency, explicit nullability, ER diagram/docs, entity count), whether tables are forgotten/unused, schema-vs-code drift, AND the cross-store consistency surface; required tribal knowledge and BUS-FACTOR residual risk (use the knowledge-risk crossing); whether CI protects them; whether the architecture is graspable across units and their boundaries.

${BANDS}

${CALIBRATION}

Every factorBand MUST cite a measured fact. Do not credit tests that the test-reality metric classified as token/template.

DOSSIER:
${dossier}`,
    { label: 'grade:human-axis', phase: 'Grade', schema: GRADE_SCHEMA })
])

const RECONCILE_SCHEMA = {
  type: 'object',
  properties: {
    aiAxis: { type: 'object', properties: { grade: { type: 'string' }, score: { type: 'integer' } }, required: ['grade', 'score'] },
    humanAxis: { type: 'object', properties: { grade: { type: 'string' }, score: { type: 'integer' } }, required: ['grade', 'score'] },
    adjustmentsMade: { type: 'array', items: { type: 'string' }, description: 'where a grader floated free of its bands or the facts, and how you corrected it' },
    unsupportedClaimsRemoved: { type: 'array', items: { type: 'string' } },
    divergenceExplanation: { type: 'string', description: 'why the two axes differ, grounded in facts' },
    finalRationale: { type: 'string' }
  },
  required: ['aiAxis', 'humanAxis', 'adjustmentsMade', 'divergenceExplanation', 'finalRationale']
}

const reconciled = await agent(`${CTX}

${METRICS}

Two independent graders produced these (each was told to pick scoring bands and cite measured facts):
AI-AXIS: ${JSON.stringify(aiGrade)}
HUMAN-AXIS: ${JSON.stringify(humanGrade)}

ADVERSARIALLY RECONCILE — this is the verify pass the grade has never had. For each axis: check every factorBand against the actual measured facts above. Where a grader assigned a band more generous than the facts justify (e.g. credited tests the metric called token/template, or scored enforcement above C with no gate to main), CORRECT the band and adjust the score to be consistent with the bands. Remove any strength the metrics don't support. Then explain WHY the two axes diverge, grounded in facts (not "humans are different"). Return the final, defensible grades.

You already have every fact you need INLINE — METRICS above plus each grader's cited evidence and bands. Do NOT re-read the repo or run grep/bash; reconcile from the provided data alone. Re-deriving facts you were already handed just burns wall-clock on the critical path.

${BANDS}`,
  { label: 'reconcile-grades', phase: 'Grade', schema: RECONCILE_SCHEMA })
log(`Grades (reconciled): AI ${reconciled.aiAxis.grade}/${reconciled.aiAxis.score}, Human ${reconciled.humanAxis.grade}/${reconciled.humanAxis.score}`)

// =====================================================================
// Phase 10 — Report.
// =====================================================================
phase('Report')

const reportInput = JSON.stringify({
  grades: { reconciled, aiAxisRaw: aiGrade, humanAxisRaw: humanGrade },
  ...JSON.parse(dossier),
  completeness: critic
}, null, 2)
const dateHint = ov.date ? `Use this date in the heading: ${ov.date}.` : 'Stamp the heading with today\'s date (run `date +%F`).'

const report = await agent(`You are writing the final maintainability review as a Markdown document and SAVING it.

${dateHint} Write to \`maintainability-review.md\` in the current working directory (repo root) with the Write tool, then return the absolute path.

Compose from this data (do not invent; if something is empty, say so). Every grade claim must trace to a measured fact.
${reportInput}

Structure:
1. Title + date + a "rubric version: ${RUBRIC_VERSION}" line (verbatim — this ties the review to the grading rubric that produced it) + one-paragraph "what this is" (a maintainability review for an LLM agent and a human; detected stack; the team/deploy context AND the release model the grades were calibrated on — state the branch/release flow in one line; note it is multi-unit if so).
2. Two-axis grades up top (use the RECONCILED grades): AI-maintainability and human-maintainability — letter, score, the factor-band table behind each, 2-line rationale. Explain the divergence.
3. Mechanical facts — a compact "measured spine": release gate yes/no AND WHERE it sits (gateBeforeRelease + gateLocation, calibrated to the release model — e.g. "gated at main->release before test deploy"); separately note whether main itself is protected (and frame an unprotected integration-branch main as a hygiene note, not a release risk); type-check-passes-now; test reality per unit (capability vs coverage) AND test execution (currently green/red, with how it was determined — CI history vs local timeboxed vs unknown); dependency exposure (worst vuln severity + counts; flag any unpatched critical/high); % editable files over ceiling; bus factor. These are the load-bearing numbers; lead with them. If a suite is RED or a test result is UNKNOWN, say so plainly — do not let it read as green.
4. Static checks & dependencies — checks table with a "gates the release/deploy?" column (use gatesDeployedArtifact; flag anything that runs but doesn't gate the deployed artifact, and note where each check runs — PR/main/release/deploy-step); plus a short dependency line per unit (vuln counts by severity, major-behind count, notable advisories), noting whether any vuln scan actually gates. THEN an ARTIFACT EGRESS table (from release.artifactEgress + gating.egressIntegrity): every channel the build artifact ships through, its trigger and authorization control, flagging the weakest door and any path that bypasses the intended approval (e.g. a tag-triggered GitHub release publishing the same artifact a gated marketplace publish does). State the bypassRisk in one line. This is supply-chain authorization, distinct from "does CI catch bugs" — keep it separate from the gate row above.
5. Enforcement gaps — ranked table (title / risk / fix / effort / leverage) + the "not worth enforcing" list.
6. Cross-boundary contract drift — per boundary: enforcement mode, score, concrete producer<->consumer hazards, the lowest-cost fix. (This is the seam a per-file review misses — give it prominence.)
7. Data model — store inventory; schema evolution trajectory (active/stale) with hot tables (actively evolving) and cold tables (churn-stale); a DEPRECATED / DEAD ENTITIES list (the usage-driven set from deprecatedEntities — entities mapped in the model but with no live read/write/API usage, with their verdict + evidence). Call these out prominently: for EF/Prisma they keep appearing in recent migrations, so the trajectory view alone hides them — note how many and which are 'deprecated' vs 'forgotten'; the cross-store consistency surface (cross-store writes lacking an outbox/saga, cache invalidation gaps) — note this is a silent-breakage seam for human AND LLM editors; model readability (naming, nullability clarity, ER docs, schema-vs-code drift) for a human building a mental model. Skip the consistency subsection if single-store (say so).
8. LLM-navigability — abstraction/greppability hazards, oversized editable files (from size metrics), entry-point rating, round-trip estimate, score.
9. Bus factor & knowledge risk — active maintainers per unit, concentration, and the residual-risk crossing (concentration ÷ recoverability × consequence-of-loss). State the consequenceModel up front: who depends on this (personal/org/external), whether it is distributed and to what reach, and whether it is FORKABLE (license + reproducible build). Make the context explicit — a solo personal project with no consumers means bus factor 1 is the expected baseline, not a finding; a permissively-licensed forkable distributed artifact largely neutralizes it; a proprietary distributed one does not. Where the residual risk is continuity friction that is solo-by-nature or pure ecosystem identity non-transfer (notAuthorFault — e.g. a marketplace fork ships as a second listing users must migrate to), say so plainly as a context note, NOT as a knock against the maintainer. Then orphaned areas and the cheapest interventions (tests/docs on concentrated areas, or a continuity/handoff note — not redistributing commits).
10. Duplication worth collapsing — grouped high/low severity with locations + named-helper extraction (skip if none).
11. Critic-driven investigations — the dimensions the first pass missed, that the critic flagged and the review then WENT AND CHECKED (from "criticInvestigations"). For each: what was run, whether the problem was CONFIRMED, severity, evidence (masked — never print full secrets), and how it affected the grade. Lead with confirmed high-severity findings; they are often the highest-stakes items in the whole report (e.g. committed credentials that dependency scanning cannot see). Then "still NOT measured" — the dimensions deferred (probeWorthwhile=false or beyond the probe budget) + the coverage statement, so remaining gaps stay explicit.
12. Prioritized action list — merge both grades' top recommendations AND any confirmed critic-investigation recommendations into one ordered, de-duplicated, highest-leverage-first list.

Skimmable: tables and tight bullets, no filler. This file is the deliverable.`,
  { label: 'write-report', phase: 'Report', model: M_JUDGE })

return {
  rubricVersion: RUBRIC_VERSION,
  reportNote: report,
  profile: { stack: profile.stack, context: profile.context, units: profile.deployableUnits.map((u) => u.name), boundaries: profile.boundaries.length },
  mechanical: {
    gateBeforeRelease: gating?.gateBeforeRelease,
    gateLocation: gating?.gateLocation,
    gateToMain: gating?.gateBetweenEditAndMain,
    artifactEgressPaths: (profile.release?.artifactEgress || []).map((e) => `${e.artifact}->${e.channel} [${e.trigger}/${e.authorization}]`),
    weakestEgress: gating?.egressIntegrity?.weakestPath ?? profile.release?.weakestEgress ?? null,
    egressBypassRisk: gating?.egressIntegrity?.bypassRisk ?? null,
    releaseModel: { mainBranchRole: profile.release?.mainBranchRole, gateLocation: profile.release?.gateLocation, deployTarget: profile.release?.deployTarget, confidence: profile.release?.confidence },
    busFactor: maintainers?.overallBusFactor,
    pctEditableOverCeiling: sizeMetrics?.pctEditableOverCeiling,
    testReality: (testReality?.perUnit || []).map((u) => `${u.unit}:${u.coverageReality}`),
    anySuiteRed: testRun?.anySuiteRed,
    testExecution: (testRun?.perUnit || []).map((u) => `${u.unit}:${u.status}(${u.strategy})`),
    worstVulnSeverity: depFreshness?.worstSeverity
  },
  grades: { aiAxis: reconciled.aiAxis, humanAxis: reconciled.humanAxis },
  dataModel: {
    stores: (dataModel?.stores || []).length,
    trajectory: dataModel?.evolution?.trajectory,
    readabilityScore: dataModel?.modelReadability?.score,
    singleStore: dataModel?.consistencySurface?.singleStore,
    unmitigatedCrossStoreWrites: (dataModel?.consistencySurface?.crossStoreWrites || []).filter((w) => !w.mitigated).length
  },
  worstBoundaryScore: driftFindings.length ? Math.min(...driftFindings.map((d) => d.score)) : null,
  duplicationConfirmed: confirmed.length,
  navigabilityScore: nav?.score,
  criticInvestigations: {
    probed: investigations.length,
    confirmed: confirmedProbes.length,
    highSeverityConfirmed: highSev.map((i) => `${i.dimension} (${i.severity})`),
    deferred: (critic.unmeasuredDimensions || []).length - probes.length
  }
}
