<!--
SAMPLE OUTPUT — this is a real report produced by running this tool against a *different*
project: `fresh-file-explorer`, an open-source VS Code extension. It is bundled here only to
show the shape and depth of the output. It is NOT a review of this repository.
-->

> **Sample output.** A real report from running this tool against [fresh-file-explorer](https://github.com/FreHu/vscode-fresh-file-explorer) (my
> VS Code extension — bundled to show
> what the workflow produces. It does **not** describe this repo.

# Maintainability Review — fresh-file-explorer

**Date:** 2026-06-05

**What this is.** A two-axis maintainability review of `fresh-file-explorer` — graded once for a future **LLM agent** editing the code and once for a **human** onboarding to it — with every grade traceable to a measured fact (gating reality, test reality, file size, bus factor, contract drift, data model). The codebase is a TypeScript **VS Code extension** (vscode `^1.105.1`, Node 20 test host, Mocha unit + `@vscode/test-cli` host suites, ESLint 9 / typescript-eslint, TypeScript 6 `strict`). It is a **single deployable unit**, solo-maintained, deployed to **prod** (VS Code Marketplace + Open VSX). Grades are calibrated to the actual release model: **`main` is an integration branch; pushing a `v*` tag triggers CI (tsc + eslint + tests), which gates the VSIX build and a separate manual marketplace-publish job** — so the gate sits at tag/release, not at merge.

---

## 1. Grades (reconciled)

| Axis | Grade | Score |
|---|---|---|
| **AI-maintainability** | **B** | **80** |
| **Human-maintainability** | **B** | **80** |

**AI axis — rationale.** A correctly-placed release gate (tsc on both tsconfigs + eslint with `no-floating-promises`/`no-misused-promises` at error + unit + host tests, all `needs: test`) and an excellent literal navigability spine, undercut by partial test coverage on the four largest core files, one free-to-fix silent contract seam (perf-benchmark webview), and bus-factor-1 residual risk concentrated in untested core.

**Human axis — rationale.** Same shape: the deployed artifact is genuinely protected, the data model and entry-point map are strong, but the 1634-LOC most-edited `freshFileProvider.ts` is the precise intersection of max size + zero unit coverage + sole ownership — strongest map, weakest scaffold on the hottest path.

### Factor bands — AI axis

| Factor | Band | Why |
|---|---|---|
| Enforcement gate | **A** | `gh-release` + `publish` both `needs: test`; no `continueOnError`; tag↔version assert; tsc/eslint pass clean now |
| Navigability | **B** | Measured 78; flat `handleX→registerCommand` spine, canonical `commandConstants.ts`, drift test — held down by 4 oversized files |
| Test reality | **B** | Dense, specific tests in parsing/data half; refresh core (`updateFreshFiles`/`refreshPending`/`refreshEpoch`) = 0 test matches |
| Test execution | **green** | `npm test` exit 0, 658 passing, 0 failing — no red-suite cap |
| Dependency exposure | **B** | `dependencies: {}`; `npm audit --omit=dev` clean; all 9 vulns dev-only; no CI scan gate keeps it off A |
| Contract/boundary safety | **B** | Shared `messages.ts` for 4/5 panels; one unprotected perf-benchmark seam |
| Data-model consistency | **B** | Cross-key heatmap-baseline invariant enforced procedurally; one narrow unguarded race |
| Data-model readability | **A** | Score 88; one auditable `WorkspaceStateManager`, typed getters/setters, explicit nullability |
| Bus-factor residual risk | **C** | Single author, 100% of 128 commits; non-uniform recoverability |

### Factor bands — Human axis

| Factor | Band | Why |
|---|---|---|
| Enforcement gate | **A** | Same gate; broken `main` is a recoverable hygiene note, not a release risk |
| Navigability | **B** | Measured 78; strong spine + high-signal CLAUDE.md, 4 files over ceiling |
| Test reality | **B** | Substantial in part of core, partial overall; `freshFileProvider.ts` zero-test (grep confirmed) |
| Dependency exposure | **B** | Empty runtime deps; `--omit=dev` clean; no audit gate |
| Contract/boundary safety | **B** | One hand-mirrored seam at `perfBenchmarkPanel.ts` 117/141 |
| Bus-factor residual risk | **C** | Bus factor 1; recoverability split between tested-parsing and untested-core halves |
| Data-model readability | **B** | Score 88; `SavedComparison` shape in 3 places, no single doc enumerating keys |
| Data-model consistency | **B** | Procedural invariant + narrow `updatePendingFiles` race |

**Divergence.** None — both land at **B/80**, and the convergence is grounded, not coincidental. The strengths and weaknesses are axis-neutral: the release gate protects the artifact identically regardless of who edits; the literal `handleX→registerCommand` spine plus mechanically-synced `commandConstants.ts` helps an LLM's symbol traversal and a human's mental map equally; the bus-factor residual is recoverability-weighted the same way (tested parsing half = low loss, four oversized untested core files = high loss for both). The one place the axes could have split — the perf-benchmark seam that gives no compile/lint/test signal on a field rename — penalizes an LLM editor (no feedback loop) and a human editor (no guardrail) equally. No factor gives one reader materially more help than the other.

---

## 2. Mechanical facts — the measured spine

- **Release gate:** YES. `gateBeforeRelease=true`, `gateLocation=tag/release`. Pushing a `v*` tag runs `xvfb-run npm test` (tsc both tsconfigs → eslint → mocha unit → vscode-test host); `gh-release` (VSIX build) and `publish` (Marketplace + Open VSX) both declare `needs: test`. No `continueOnError`/`|| true` anywhere. **Broken code cannot reach the published artifact.**
- **`main` protection:** NONE (no branch protection, no pre-commit, no pre-push). For an integration-branch/tag-release model this is a **hygiene note, not a release risk** — broken code can be pushed/tagged but fails CI before the VSIX is built or published. The only cost is delete-and-retag friction.
- **Type-check now:** PASS (exit 0, 0 errors) for both extension and webview tsconfigs. ESLint also clean (exit 0).
- **Test reality:** ratio 0.28 (31 test files / 109 source). **Capability**: where tests exist they are dense and behaviorally specific (git-log/name-status parsing, branch-compare NUL-delimited diff, `SavedComparisonsService` 30+, `FilterManager`, `stonksDataCollector`, `packageJsonDrift`). **Coverage**: partial — the four largest core files are largely untested; grep for `updateFreshFiles`/`refreshPending`/`refreshEpoch` across `*.test.ts` = **0 matches**.
- **Test execution:** **GREEN.** Determined by **local timeboxed run** (`npm test`, exit 0): 33 unit + 625 host/integration = **658 passing, 0 failing**.
- **Dependency exposure:** worst severity **high**, but **runtime exposure is effectively nil**. `package.json dependencies: {}`; `npm audit --omit=dev` = 0 vulns at every severity. The 9 vulns (4 high incl. `serialize-javascript` RCE CVSS 8.1, 3 moderate, 2 low) all live in devDependencies (mocha, `@vscode/test-cli`, esbuild transitive) and never ship in the VSIX. No unpatched critical/high reaches the deployed artifact. 2 deps a major version behind. **No vuln scan gates anything.**
- **% editable files over 500-LOC ceiling:** **10.1%** — `freshFileProvider.ts` 1634, `stonksPanel.ts` 1421, `gitOperations.ts` 1385, `blameHeatmapController.ts` 1169 (plus 7 more between 512–849).
- **Bus factor:** **1.** `FreHu` = 100% of 128 commits across all six regions; no secondary maintainer.

---

## 3. Static checks & dependencies

| Check | Runs at | Gates deployed artifact? | Notes |
|---|---|---|---|
| pre-commit hook | none | No | Not configured (only `*.sample`) |
| pre-push hook | none | No | Not configured |
| tsc `--noEmit` (extension tsconfig) | CI-on-release | **Yes** | In `pretest` → `npm test`; `gh-release`/`publish` `needs: test` |
| tsc `--noEmit` (webview tsconfig) | CI-on-release | **Yes** | Part of `compile:webview` in `pretest` |
| ESLint (type-aware) | CI-on-release | **Yes** | `no-floating-promises`/`no-misused-promises` at error |
| Mocha unit tests | CI-on-release | **Yes** | `mocha --ui tdd out/test/**/*.unit.test.js` |
| vscode-test host/integration | CI-on-release | **Yes** | Under xvfb |
| Tag ↔ package.json version assert | CI-on-release | **Yes** | Exits 1 on mismatch before `vsce package` |
| VSIX build (`vsce package`) | CI-on-release | **Yes** | `needs: test` |
| Marketplace publish (`vsce`/`ovsx`) | CI-on-release | **Yes** | Manual `workflow_dispatch`, `needs: test` |

No check runs-but-doesn't-gate (no non-gating steps). 6 lint rules relaxed (curly off; eqeqeq/no-throw-literal/semi/naming-convention/no-unused-vars at warn) — none safety-critical. Zero `@ts-ignore`/`@ts-nocheck`, zero inline `eslint-disable` across `src/`.

**Dependencies (fresh-file-explorer, npm):** 0 critical / 4 high / 3 moderate / 2 low; 7 outdated (2 major-behind). Notable: `serialize-javascript` RCE (CVSS 8.1), `flatted`/`minimatch`/`picomatch` DoS/ReDoS (CVSS 7.5). **All dev-only — none reach the VSIX; `npm audit --omit=dev` is clean.** No vuln scan gates the release (correctly — see §5 not-worth-enforcing).

---

## 4. Enforcement gaps

| # | Title | Risk | Fix | Effort | Leverage |
|---|---|---|---|---|---|
| 1 | Perf-benchmark webview has no static contract enforcement | `perfBenchmarkPanel.ts` posts untyped literals (L141) and handles `message: any` (L117); webview re-declares `RepoStats`/`SerializableBenchmark`/`ResultsMessage`. Field rename → no compile/lint/test signal, breaks only at runtime in shipped code | Move the unions + payload types into shared `messages.ts`, type host `_postMessage`/`_handleMessage`, delete duplicate interfaces — existing `tsc --noEmit` then catches drift | small | **high** |
| 2 | Webview command discriminators are bare duplicated strings | `'selectRepo'`/`'requestCompareData'`/`'updateConfig'`/`'ready'` matched by literals on both sides across stonks/branchCompareSettings/diffSearch/gitLogL; one-sided typo compiles clean, fails silently at runtime | Promote discriminators into shared discriminated unions in `messages.ts`; switch over union with no `default` → tsc exhaustiveness flags typos | medium | medium |
| 3 | ConfigService invariant prose-only and already violated | `basicCommands.ts:406` reads/writes `freshFileExplorer.heatmap.enabled` directly, bypassing the documented ConfigService rule | Fix the call to route through ConfigService + `ConfigKeys`, then add eslint `no-restricted-syntax` banning `vscode.workspace.getConfiguration` outside `configService.ts` | trivial | medium |
| 4 | No scoped file-size cap | `freshFileProvider.ts` is 3× ceiling, most-edited, least-tested | Add a ratcheting CI/pretest size guard (e.g. eslint `max-lines` via overrides, threshold just below 1634), excluding fixtures/bundles; pair first reduction with extracting a `LoadOrchestrator` | medium | medium |
| 5 | No pre-push hook | Solo maintainer tags from `main` with no local gate; first signal of broken tsc/eslint/test is red CI after the tag exists | Add committed `.githooks/pre-push` (via `core.hooksPath`) running `pretest` + `test:unit` on `v*` tag push; skip slow host suite locally | small | medium |

**Not worth enforcing** (with reasons):
- **npm audit / vuln-scan gate** — zero runtime deps; `--omit=dev` clean; all vulns are dev tooling that never ships. A gate would block on advisories that can't reach the artifact. Treat as periodic dependabot housekeeping.
- **Coverage-threshold gate** — big core files are intentionally host-bound/hard-to-unit-test; a floor on a 0.28-ratio solo repo either catches nothing or forces low-value UI tests. Grow targeted tests on extracted pure logic instead.
- **Branch protection / required PR review on `main`** — solo maintainer, no second reviewer to satisfy it; the tag/release gate already protects the artifact.
- **Import-cycle detection** — no cycle hazard surfaced; entry-point map is strong/flat. Speculative.
- **Formatter (prettier/biome)** — none configured, no bug tied to formatting drift on a solo repo; pure style churn. Revisit if a second maintainer joins.
- **Promoting WARN lint rules to ERROR** — the two safety-critical rules are already ERROR and gating; the rest are stylistic and lint passes clean. Low payoff, noise risk.

---

## 5. Cross-boundary contract drift

**Boundary:** Extension host (Node.js) ↔ webview scripts (`media/*.js` from `src/webview/*.ts`) over VS Code `postMessage`/`onDidReceiveMessage`. **Enforcement: shared-types. Score: 68.**

Four of five panels share typed envelopes via `src/webview/messages.ts`, compiled by **both** tsconfigs and gated by `tsc --noEmit` — types are not hand-mirrored (good). Concrete hazards:

| Producer → Consumer | Hazard | Drifted? |
|---|---|---|
| `benchmark/perfBenchmarkPanel.ts:141` (and 133/143/150/154/200/202) → `webview/perfBenchmarkPanel.ts:32-38` | Host posts untyped `{command:'results',columns,rows}`; webview declares its own `ResultsMessage`/`BenchmarksMessage`/etc. Rename `columns→cols` → no compile/lint/test error, webview renders blank/throws at runtime | No |
| `webview/perfBenchmarkPanel.ts:121` → `benchmark/perfBenchmarkPanel.ts:117` (`_handleMessage(message: any)`) | Inbound `run`/`getStats`/`getCacheStats`/`ready` unverified; rename `benchmarkName→name` → host silently finds `undefined` benchmark | No |
| `RepoStats` (host 34-44) vs (webview 40-50) | Identical today but independent declarations; add/rename a field → webview silently stale. Same for `CacheRepoStats`, `SerializableBenchmark` | No |
| `packageJsonDrift.unit.test.ts` (only drift test) | Checks command **names** in package.json, not message **envelopes** — perf-benchmark gap has zero test backstop | No |

**Lowest-cost fix:** add `PerfBenchmarkToWebview`/`PerfBenchmarkFromWebview` unions + `RepoStats`/`CacheRepoStats`/`SerializableBenchmark` to `messages.ts`; type host `_handleMessage(message: PerfBenchmarkFromWebview)` and replace literals with a typed `_postMessage(msg: PerfBenchmarkToWebview)` (mirror `stonksPanel.ts:78`); delete the duplicate webview interfaces. The existing `tsc --noEmit` gate then catches drift mechanically — **no new tooling**. This is the single highest-leverage maintainability fix in the report.

---

## 6. Data model

**Stores (two, both VS Code Memento — no DB, no ORM, no migrations):**

| Store | Kind | Managed by |
|---|---|---|
| `workspaceState` | vscode-memento | Typed `src/extension/workspaceStateManager.ts` (~18 keys) |
| `globalState` | vscode-memento | Direct access in `updateNotifier.ts` (single key `lastNotifiedVersion`) — **not** routed through the manager (small consistency wart) |

**Evolution.** Trajectory **no-migrations by design** (correct for per-user state). Schema change tracked via git on `workspaceStateManager.ts` (12 commits all-time). **Hot/active:** `workspaceState` — last changed at HEAD (`f4532f8` added `branchCompareOpenChangesMode` + per-comparison `diffMode`). **Cold:** `globalState lastNotifiedVersion` — stable-by-design, read/written every activation, **not orphaned**. Backward-compat handled in code (`load()` back-fills defaults; coercion helpers tolerate unknown values).

**Consistency surface (silent-breakage seam for both human and LLM editors).** No cross-**STORE** write exists (the two namespaces are never written in one op). The real seam is a cross-**KEY** invariant: the heatmap baseline must be mutually exclusive per repo across the `branchCompareSavedComparisons` array, while the heatmap's own mode lives separately under `blameHeatmapMode`. Enforced **procedurally** — every mutation path calls `clearHeatmapBaselineForRepo()` (confirmed at `savedComparisonsService.ts` add L136, update L196, setHeatmapBaseline L284, setHeatmapBaselineByRefForRepo L304). A future write path that forgets the call would compile clean, pass tests (the test asserts the `add` path only), and let two baselines coexist. The in-memory historical cache uses explicit invalidation guarded by `refreshEpoch`. **Invariant lives in convention, not constraint** → B.

**Readability (human mental model).** Score **88**. Every persisted key flows through one auditable file with typed getter/setter and a section comment per key; consistent camelCase; explicit nullability via typed fallbacks and coercion helpers — the file reads as the schema. Deductions: `SavedComparison` shape declared in **three** places (canonical interface + two inline literals, one drifted by omitting `diffMode` at `workspaceStateManager.ts:232-242`); no single doc enumerates all keys; key invariants live in JSDoc not the type system; `PinnedItem.data` is dead weight (`""`) for `type:'file'`. No ER diagram (none needed at this scale).

---

## 7. LLM-navigability — score 78

**Entry-point map: strong.** `extension.ts` (575 LOC) is a flat literal `handleX` import + `registerCommand` spine (1-hop, grep-visible). `commandConstants.ts` is the canonical id table; `packageJsonDrift.unit.test.ts` mechanically enforces commands ↔ package.json ↔ contextValues sync so the map can't silently rot. CLAUDE.md is unusually high-signal (4-tier refresh hierarchy, `collapsibleState` first-render gotcha, keybinding-selection fallback, two-sided context-menu rule, `refreshEpoch` cancellation invariant). Healthy codegraph index present. **No dynamic/templated command ids or contextValues** — all literal and greppable. Shared DTOs via one typed `messages.ts`.

**Hazards / oversized files:**

| File | LOC | Note |
|---|---|---|
| `freshFileProvider.ts` | 1634 | God-class tree provider: full refresh state machine + rendering; most-edited (29 commits); dense landing file |
| `stonksPanel.ts` (webview) | 1421 | Large single-responsibility bundle, largely untested |
| `gitOperations.ts` | 1385 | Flat well-named free functions — low nav cost despite size |
| `blameHeatmapController.ts` | 1169 | Decoration orchestration around tested parsers |

**Greppability hazards:** webview command discriminators are bare duplicated literals (not compiler-enforced); one config key as raw string outside ConfigService (`basicCommands.ts:406`).

**Round-trip estimate:** 2–3 for a typical command change (grep id → `extension.ts` registration → handler); ~3–4 for refresh-behavior changes (land in the dense 1634-LOC file and locate the right tier). Held below high-80s by size/test-thinness on the big files, not by hidden indirection.

---

## 8. Bus factor & knowledge risk

**Bus factor 1** — `FreHu` owns 100% of 128 commits across all six regions; no secondary maintainer, reviewer, or pairing. No region is orphaned (all touched 0 months ago). Residual risk is **non-uniform**, governed by recoverability (concentration ÷ recoverability):

| Area | Recoverability | Residual | Why |
|---|---|---|---|
| Refresh/load orchestration (`freshFileProvider.ts`) | medium | **high** | 1634 LOC, most-edited, refresh state machine; little/no unit coverage — docs are the spec, no test scaffold |
| Git exec + parsing (`gitOperations.ts`) | high | **low** | Flat named functions; pure parsers densely tested; convention documented — tests are the spec |
| Branch-compare data + saved comparisons + filter/stonks aggregation | high | **low** | Best-defended region (30+ saved-comparisons tests, parsing tests, filter tests) |
| Blame heatmap controller | medium | **high** | Parsers tested; 1169 LOC of decoration orchestration untested |
| Webview panels | low | **high** | Large, untested; command discriminators bare strings — silent runtime breaks |
| Command handlers | medium | **medium** | Mostly untested but strong nav spine + drift test keep the surface findable |

**Cheapest interventions are externalize-knowledge, not redistribute-commits** (moot for a solo project): unit-test the refresh-tier decision + `refreshEpoch` cancellation (highest leverage); promote webview discriminators into shared unions (closes silent-failure gap for free); extract + test the blame-decoration mapping; fix the ConfigService bypass.

---

## 9. Duplication worth collapsing

**Medium severity:**
- `build*Files` scaffold duplicated 4× in `groupingViewBuilder.ts` (L110/266/409/561) → extract `buildGroupFiles(...)` helper.
- `FreshFileItem.forFile` metadata-unpack repeated across 7 render sites (`groupingViewBuilder.ts` 145/296/441/595, `freshFileProvider.ts` 1486/1554, `pinnedItemsProvider.ts` 80) → `forFileFromMetadata(...)` factory.
- `resolveDiffBase` (diffMode branch + `getMergeBase` try/catch) 3× in `branchCompareCommands.ts` (88/192/579) → `resolveBaseSha(...)`.
- `iterateWorkspaceRepos` expansion 3× (`branchCompareProvider.ts:507`, `branchCompareCommands.ts:640`, `branchCompareSettingsPanel.ts:299`) → `flattenWorkspaceRepos(...)`.
- Comparison invalidation reset 3× in `branchCompareProvider.ts` (291/447/459) → `invalidateComparisonData(cmp)` (also fixes a latent `hasCommitInfo` bug).
- "Resolve repo from FreshFileItem" boilerplate 4× (`discardChangesCommand.ts:248`, `deletedFileCommands.ts:116`, `openCommitCommand.ts:97`, `copyRemoteUrlCommand.ts:194`) → `resolveRepoForFilePath(...)` (closes a security-check gap).
- Commit change-status switch 2× in `openCommitCommand.ts` (37/136) → `buildCommitResource(...)`.
- `showStatus`/`hideStatus` cloned per zone in `webview/perfBenchmarkPanel.ts:349-371` → `makeStatusZone(el)`.
- CSP meta + nonce script pattern across 5 PanelUI files → `buildWebviewHtml(opts)`.

**Low severity:** `repoRelPath ? join : folder.path` 5× → `resolveRepoPath(...)`; `mostRecentDate` reduce 3× → `latestDateInGroup(...)`; bucket-decoration clearing 3× in `blameHeatmapController.ts` → `clearBucketDecorationsOnEditor(editor)`; `applyCache` inline duplicate; per-repo block renderer in perf webview; `formatRelativeDate`/`...Long` time decomposition; `formatLineChanges`/`...Tooltip` accumulation; folder-containment check in `toRelativePaths*` → `findContainingFolder(...)`.

---

## 10. Critic-driven investigations

The first pass flagged dimensions it had not checked; the review then went and checked them.

**CONFIRMED findings (lead — highest stakes):**

- **Concurrency: unguarded stale-overwrite race in `updatePendingFiles`** — *severity low.* The documented `refreshEpoch` guard **holds** everywhere in `updateFreshFiles` (asserted at every await: L1210/1267/1276/1293/1349). But the `refreshPending → updatePendingFiles` path (L470-516) has **no** epoch guard before its final `_setFreshFiles`. An independent `refresh()` (manual command, time-window switch, pathspec self-heal) interleaving with an in-flight `refreshPending` can be silently overwritten by the stale pending result. `pendingRefreshVersion` is bumped but read only by the listener for debounce dedup, not as an in-flight guard. Reachability bounded (listener picks full XOR pending per event; pending git status is fast). **Fix:** capture `epoch` at entry, skip the final `_setFreshFiles` if `refreshEpoch !== epoch`. Also: heatmap-baseline exclusivity is procedural and a new mutation path would escape the per-path-only test — add an invariant-level test or a single choke-point. **Grade impact:** minor downward pressure on data-model/concurrency; reinforces test-reality (refresh core untested).

- **Unbounded in-memory git-stdout buffering** — *severity low.* Architecturally confirmed: neither `execGitWithArgs` (string `+=`, L27/31) nor `execGitWithArgsBuffer` (chunk array + `Buffer.concat`, L68/72/87) caps bytes; only a 30s timeout. Two large-output commands route through the non-streaming path: `runGitBlamePorcelain` (`git blame --porcelain`, measured 2.44× source size) and `getFileFromHistory(AsBuffer)` (`git show`). Severity is low because the genuinely unbounded repeated paths (historical log, diff-search) already use streaming variants, blame/show are single user-initiated per-file actions, and the timeout caps accumulation. **Fix (optional hardening):** add a `maxBytes` guard to the two helpers that `child.kill()`s past a generous cap. **Grade impact:** minor nudge on robustness only; not a letter move.

- **Webview inbound validation reaches a git cwd in one place** — *severity low.* No injection (all git via `spawn` arg-arrays, no shell). One outlier: `branchCompareSettingsPanel` passes `msg.repoFullPath` straight into `git for-each-ref`/`rev-parse` as the spawn `cwd` **without** the known-repo allowlist check that the tree side (`branchCompareProvider.ts:436`) already applies. `ref` is flag-guarded (`--end-of-options`, `^{commit}`). Other four panels validate or reject before git runs. **Fix:** validate `msg.repoFullPath` against `_collectRepos()` in the `requestRefs`/`validateRef` branches. **Grade impact:** reinforces the existing perf-benchmark `message:any` concern; does **not** escalate any security axis.

**Investigated and NOT confirmed (concerns did not materialize):**

- **Refresh hot-path failure semantics** — *not present.* `refreshEpoch` asserted at every await; partial loads stay coherent via try/finally (L1328/1415); pathspec errors clear bad state + kick a targeted refresh before throwing `RefreshCancelledError`; all realistic throw sources are caught at the data layer (`dataCollector` L109/168, discovery helpers swallow to safe defaults). `gitExecutionListener` is clean (`.catch`+log). **Only latent note:** the three `refreshPromise` chains use `.finally()` without a trailing `.catch()` — inert today, worth a one-line `.catch(log)` so the no-unhandled-rejection guarantee is explicit. **Grade impact:** mild positive — the highest-risk untested file degrades gracefully.
- **Observability / log-level discipline** — *asset, not liability.* The documented "add logging, repro, share output" workflow genuinely works: tier transitions and cancellation log at info, catch-site leveling is disciplined (benign-swallow vs warn vs error), git diagnostics include actual command inputs, `DeltaTimer` prepends timings. The 2 `console.*` calls in `gitLogLPanel.ts` are intentional webview-side (no OutputChannel there). **Grade impact:** none (small positive signal).

**Still NOT measured** (deferred — beyond cheap reach or out of scope here): VS Code activation cost / startup work in `activate()`; Disposable/event-listener lifecycle leaks (heatmap decoration types, 1500ms timer, panel `onDidDispose`); dead/orphaned exports (`ts-prune`/`knip` not run); CI secret hygiene in the publish workflow (PAT handling, least-privilege `permissions:`); cross-platform path correctness (Windows dev / Linux CI — `runs-on` matrix not confirmed against the xvfb inference); webview accessibility (needs a running host + screen reader — `probeWorthwhile=false`).

**Coverage statement.** This review measured gating topology, test reality + pass/fail (658 green), dependency vulns (4 high, all dev-only), file size, bus factor (1), host↔webview contract drift, the persisted data model, navigability, knowledge risk, and confirmed duplication, and additionally probed runtime failure semantics, concurrency, git-stdout buffering, webview inbound validation, and observability. Low-confidence notes: error-handling maturity was sampled (not audited across all ~86 catches); the stdout-buffering real-world impact is inferred from one measurement; the "no app-level secrets" claim is indirect (no dedicated secret scan); CI being Linux-only is inferred from xvfb, not confirmed against `runs-on`.

---

## 11. Prioritized action list (highest leverage first)

1. **Close the perf-benchmark contract hole for free** — move `PerfBenchmarkToWebview`/`PerfBenchmarkFromWebview` unions + `RepoStats`/`CacheRepoStats`/`SerializableBenchmark` into `messages.ts`, type host `_postMessage`/`_handleMessage` (mirror `stonksPanel.ts:78`), delete duplicate webview interfaces. Existing `tsc --noEmit` then catches drift. *(small / high)*
2. **Pure-function-ize and unit-test the refresh-tier decision + `refreshEpoch` cancellation** in `freshFileProvider.ts` (highest-leverage test investment), and **add the missing epoch guard to `updatePendingFiles`** before `_setFreshFiles`. Pair with extracting a `LoadOrchestrator` collaborator to shrink the most-edited file below ceiling and give the state machine a testable seam. *(medium / high)*
3. **Promote webview command discriminators into shared discriminated unions** in `messages.ts` so each host switch is exhaustiveness-checked — typos/renames fail at compile time. Folds into the same `messages.ts` hardening. *(medium / medium)*
4. **Fix `basicCommands.ts:406` to route through ConfigService + a `ConfigKeys` constant, then add eslint `no-restricted-syntax`** banning `vscode.workspace.getConfiguration` outside `configService.ts`. Turns a prose invariant into a machine-checked one at near-zero cost. *(trivial / medium)*
5. **Add a pre-push hook** (committed `.githooks/pre-push` via `core.hooksPath`) running `pretest` + `test:unit` on `v*` tag push — moves cheap type/lint/unit checks before a tag goes public, eliminating the delete-and-retag footgun. *(small / medium)*
6. **Add an invariant-level test for heatmap-baseline exclusivity** (or route all baseline-setting through a single choke-point), and **add a one-line `.catch(log)`** to the three `refreshPromise` chains so the no-unhandled-rejection guarantee is explicit. *(small / low-medium)*
7. **Add a scoped, ratcheting file-size cap** (eslint `max-lines` via overrides, excluding fixtures/bundles) just below 1634 LOC so the largest files trend down. *(medium / medium)*
8. **Optional robustness hardening:** add a `maxBytes` guard to `runGitBlamePorcelain` / `getFileFromHistory(AsBuffer)`; validate `msg.repoFullPath` against the known-repo list in `branchCompareSettingsPanel`'s `requestRefs`/`validateRef` branches. *(small / low)*

---

*Net: a well-gated, well-documented, highly-navigable solo VS Code extension whose maintainability tail risk is concentrated in a handful of large untested core files plus bus-factor-1. Solidly B/80 on both axes — just short of A because the highest-traffic file is the least verifiable and the contract boundary has one free-to-fix silent hole.*
