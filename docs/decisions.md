# Decisions

Status: D1 and D3 to D10 settled at checkpoint C0 on 2026-12-26. D2 was resolved at
the same checkpoint. The evidence for each decision is in `research-notes.md`.

Development spend cap for M0 to M7 model runs: **$75 total**, set at C0. Spend is reported at every
checkpoint. With this cap, M3 backtests may cover 1 or 2 repos, and M4 may get fewer repeats; any
batch whose estimate exceeds the remaining budget stops at C3.

## D1. Agent runner: the Claude Agent SDK, with no seeding

- **Context:** The runner needs per-run model choice, turn and cost limits, tool limits, a working
  directory, usage reporting and cancellation.
- **Decision:**
  - Use `@anthropic-ai/claude-agent-sdk` `query()` with `model`, `maxTurns`, `maxBudgetUsd`,
    `allowedTools`, `cwd`, `abortController` and `settingSources: []`, so no user settings leak
    into worlds.
  - Read `usage` and `total_cost_usd` from the result message.
  - The SDK has no seed or temperature control. So "common random numbers" means an identical
    model, prompt, budget and cache prefix per pair, and the A/A noise floor (D7) carries the
    statistical load.
- **Rejected:**
  - A hand-written Messages API loop: more code, and it loses the built-in coding tools.
  - Managed Agents: hosted sandboxes cannot see local worlds cheaply, and they add session-runtime
    billing.
- **Evidence:** the Agent SDK TypeScript reference (summarized page). Confirm the option names
  against the installed package's `.d.ts` at M1.

## D2. Credentials and billing: a personal Anthropic API account

- **Context:** This machine's Claude Code runs on Amazon Bedrock, which is not Foresight's account.
  Foresight is a personal project.
- **Decision (C0):** Foresight's model runs use a personal first-party Anthropic API
  account (`ant auth login`, or `ANTHROPIC_API_KEY`), never the Bedrock setup on this machine.
  The confirmed first-party prices in `research-notes.md` apply. The runner must not inherit
  the Bedrock environment variables used by Claude Code here, so worlds run with an explicit
  `env`.
- **Rejected:** the machine's Bedrock setup.

## D3. Sandbox: sandbox-runtime first, Docker as the fallback

- **Context:** Runs need network denied apart from a package-registry allow-list, on macOS and
  Linux.
- **Decision:**
  - Use `srt` (Seatbelt on macOS, bubblewrap on Linux), with `network.allowedDomains` set to the
    registry hosts only, writes limited to the world fork, and the oracle folder in `denyWrite`.
  - Fall back to Docker with `--network none` plus a registry proxy. Docker 29.5.2 runs here
    under colima.
- **Rejected:** no isolation, because agents edit tests and read outside their tree.
- **Evidence:** the sandbox-runtime README. Not yet installed here. The M1 acceptance test is
  "curl fails inside the sandbox".

## D4. Forking worlds: fork the source tree only, share dependencies read-only

- **Context:** On this Mac, a per-file APFS clone of a 20,200-file tree took 5.0 to 6.3 s, which
  misses the brief's < 5 s target. Plain copy took 6.4 to 6.6 s. File count dominates, and
  `node_modules` is most of the files.
- **Decision:**
  - A world fork clones only the tracked source.
  - Dependencies come from one read-only install per world build, mounted or symlinked in and
    write-denied by the sandbox.
  - M1 also measures `clonefile(2)` on a whole directory and `git worktree add`, then picks the
    fastest that passes the < 5 s test.
- **Rejected:** a full copy per run (too slow), and `docker commit` per run (slow, and macOS
  needs a VM).
- **Note:** GNU `cp` is first on PATH here, so the code must call `/bin/cp` or the syscall.

## D5. Forecast matching and horizon

- **Context:** SWE-Future matched forecasts with a lexical retrieval score plus human 3-tier
  validation (strong, related, rejected) at 83.1% agreement, over a 6-month window. The brief
  proposes embeddings plus an LLM judge over 90 days.
- **Decision:**
  - Keep the embeddings plus LLM-judge pipeline, but grade it in SWE-Future's three tiers.
  - Validate it on the human-labelled pairs. Count only "strong" as a hit, and report "related"
    separately.
  - Run the backtest at both 90 and 180 days and report each.
  - Comparisons to SWE-Future's 58.1% use the 180-day number.
- **Rejected:** human-only matching, which does not scale to 12 cutoffs times 3 repos.

## D6. Co-change rules: thresholds come from the backtest, not the brief

- **Context:** The paper's 70% top-3 rate counts only queries where ROSE made a suggestion
  (66%), so it is about 46% overall. The paper did not use support 3 and confidence 0.3.
- **Decision:** Start from support 3 and confidence 0.3 as defaults, and tune them per repo in
  `tm backtest`. Always report both the conditional and the overall hit rates. Keep the 90 to
  180-day training window, which is confirmed.

## D7. Noise floor: at least 10 A/A runs, paired and clustered

- **Context:** Measure First found most agent loops accept a change after one run, and a 5-run
  test has low power. Miller found clustering can triple standard errors.
- **Decision:** `tm noise` does at least 10 paired A/A runs. All comparisons are paired, with a
  bootstrap clustered by ticket. The report states the detectable effect size, and
  "inconclusive" remains a valid verdict.

## D8. Twin certification: Learn then Test on the conditional risk

- **Context:** The target is the disagreement rate *among gates the Twin would proceed on*. That
  is the conditional guarantee Trust or Escalate proves.
- **Decision (procedure for each gate type, blind labels only):**
  1. Use a threshold grid lambda_1 > lambda_2 > ... > lambda_m, ordered strict to loose.
  2. For each lambda_j, take the n_j blind labels with combined score >= lambda_j, and count k_j
     disagreements among them.
  3. Compute the p-value p_j = BinomCDF(k_j; n_j, alpha). H0_j is: risk > alpha.
  4. Use fixed-sequence testing. Walk from strict to loose, reject while p_j <= delta, and stop
     at the first failure. The certified set is every lambda rejected before that stop.
  5. Within the certified set, pick the lambda that minimizes 10 * wrong-proceed + 1 *
     needless-ask on the calibration data (Chow).
  6. If n_j is too small to ever reject (fewer than 59 clean labels at 5%, or 149 at 2%), there
     is no certification and the answer is `ask`.
  7. Exchangeability can break as my standards drift, so the betting confidence
     sequence and CUSUM (6.7) act as alarms. Either one demotes, and re-certification uses fresh
     labels.
- **Rejected:** Conformal Alignment's Benjamini-Hochberg selection, because it selects among
  outputs rather than calibrating one threshold.

## D9. The Twin's hard boundary stays in code

- **Context:** Anthropic reports a 17% false-negative rate for its own auto-mode classifier on
  real overeager actions.
- **Decision:** `twin/policy.ts` holds a frozen allow-list. Never-eligible types return `ask`
  before any engine runs. The forged-input suite from 6.2 is a required test.

## D10. Positioning: no competitor found, low confidence

- **Context:** A first search found nothing that does both forecasting and design
  simulation. But that search also wrongly concluded that SWE-Future does not exist.
- **Decision:** Treat the claim as unproven. Repeat a careful search, checked by hand,
  before any public write-up. It does not block M1.

## D11. Ledger hash covers the whole event, not just the payload

- **Context:** The brief (4.1) sets `hash = sha256(prevHash + canonicalJSON(payload))`. A demo at M1 relabelled an
  event's `kind` from `twin.decision` to `human.decision` and backdated its `ts`, and `verify` still returned ok.
  That is the 6.9 threat "the orchestrator falsely claims the Twin said proceed".
- **Decision (M1):** `hash = sha256(prevHash + canonicalJSON({ id, ts, kind, payload }))`.
  Code: `packages/core/src/ledger.ts` (`eventHash`). Tests: `packages/core/test/ledger.test.ts` ("D11: detects an
  edited kind field", "... ts field").
- **Known limits:** a hash chain alone cannot detect truncation of the last lines; that needs an externally stored
  head hash, planned with signed Twin events at M7. Single writer assumed.

## D12. pnpm 10 and TypeScript 6, because this Mac kills ad-hoc-signed native binaries

- **Context:** pnpm 12.31.0 and TypeScript 7.1.2 ship only native binaries, ad-hoc signed (no Developer ID), and
  macOS on this machine SIGKILLs them at launch (exit 137). Developer-ID signed binaries run (the Agent SDK's
  bundled `claude`, TeamIdentifier Q6L2SF6YDW).
- **Decision (C2):** pnpm 10.34.10 (pure JS `bin/pnpm.cjs`) and TypeScript 6.0.3 (pure JS). Pinned exactly.
- **Rejected:** re-signing the binaries or clearing their attributes: it bypasses a managed-machine policy.
- **Rule going forward:** before adding a dependency with platform binaries, check `codesign -dv` and that it launches.

## D13. Sandbox facts found at M1 (srt 0.0.84 on macOS)

- `srt` refuses an incomplete settings file (`network.deniedDomains` is required) rather than using defaults: fails
  closed. Pinned by `packages/sandbox/src/srt.ts`.
- `srt` passes the host environment into the sandbox, including `CLAUDE_CODE_USE_BEDROCK` and `AWS_PROFILE`. So every
  child process starts from `childEnv()` (`packages/core/src/env.ts`), an allow-list, and a test proves no Bedrock or
  AWS variable reaches the sandbox.
- `srt` creates a unix socket under `TMPDIR`; macOS caps socket paths at 104 bytes, so extra variables (such as a
  per-world `TMPDIR`) go to the sandboxed command via `/usr/bin/env`, never to `srt` itself.
- Measured fork methods on a 20,200-file world (200 source + 20,000 dependency files), 3 runs each
  (`packages/sandbox/test/fork-bench.test.ts`): source clone + shared `node_modules` symlink 231 / 461 / 266 ms
  (chosen, D4); full `/bin/cp -c -R` 8,253 / 9,601 / 9,854 ms (fails < 5 s); `git worktree add` 133 / 372 / 109 ms
  (rejected: a worktree writes into the snapshot's `.git` and lets a fork list other forks).
- Not measured: `clonefile(2)` on a whole directory, which needs a native call Node does not expose.

## D14. Bootstrap undercovers with few or skewed tickets: the M4 analyzer must handle it

- **Context:** M1 acceptance (`packages/stats/test/acceptance-bootstrap.test.ts`, 1,000 seeds, nominal 95%):
  BCa 0.952 and percentile 0.954 on 60 normal clusters (pass); but on 60 lognormal clusters BCa 0.920 and percentile
  0.921, and at 10 normal clusters (the golden fixture's size) BCa 0.909 and percentile 0.911.
- **Decision:** M1 accepts the bootstrap for well-sized data and records the gap. The M4 analyzer must not rely on a
  plain cluster bootstrap with about 10 tickets of skewed costs. Candidates to evaluate at M4, test-first: the
  bootstrap-t (studentized), analysis on a log-cost scale, or a t-based cluster interval with a small-sample
  correction. Until then a "winner" verdict near the margin must be treated as inconclusive.

## Note on D1 (checked against the installed SDK at M1)

- Option names `model`, `maxTurns`, `maxBudgetUsd`, `allowedTools`, `cwd`, `abortController`, `settingSources`,
  `env`, `permissionMode` (`dontAsk` exists), `systemPrompt` are confirmed in `@anthropic-ai/claude-agent-sdk`
  0.3.358 `sdk.d.ts`.
- `result.usage` covers the main loop only; `result.modelUsage` covers every model call, so the runner uses it.
- `query()` has no option to choose the 1-hour cache TTL; usage reports 5-minute and 1-hour writes separately. The
  cost model prices cache writes at the 1-hour rate (conservative). Revisit at M5 with real cassettes.

## D15. Drift alarm = betting CS OR CUSUM; hashed acceptance tests

- **Context:** The betting confidence sequence bounds the average disagreement since the start, so alone it detected a
  0.01 to 0.10 shift within 2,000 steps in only 13/300 seeds. Brief 6.7 already pairs it with CUSUM "for sudden shifts"
  and demotes when "either one" crosses.
- **Decision:** The drift alarm is CS OR CUSUM. Measured (`acceptance-sequential.test.ts`): fired 300/300 after the
  shift, false alarms 14/1000 over 1,000 steps at p = 0.01. The CS keeps its job as the anytime-valid bound:
  time-uniform misses 4, 26, 35 per 1,000 seeds at p = 0.02, 0.1, 0.5; width 0.165 (p = 0.5) and 0.104 (p = 0.1) at t = 500.
- **Process decision:** during M1 the test bars kept drifting down while the code was written (80% for 95%, 0.93 for
  0.94, 200 seeds for 1,000), and the first BCa was broken twice (coverage 0.124, then an inflated 0.983 from an
  `erfc`/Phi mix-up). From now on, acceptance tests are written first, hashed in `docs/acceptance.sha256`, and only
  changed on purpose; check with `shasum -a 256 -c docs/acceptance.sha256`.

## D16. Golden fixture design (M2)

- **Oracles drive the app as a process, over HTTP on a unix socket.** Measured on srt 0.0.84: inside the
  sandbox, `listen()` on TCP fails with EPERM by default. `network.allowLocalBinding: true` makes loopback work
  (external stays denied) but also allows outbound to *any* localhost port on the host, so one world could reach
  another world's server or a host service: rejected. `network.allowUnixSockets: [forkDir]` serves HTTP over a
  socket inside the fork while TCP stays fully denied: chosen for M4, when oracles must run agent-written code in
  the sandbox. In M2, oracles run outside the sandbox (every app version is ours), and the app's own tests call the
  request handler directly, so the smoke check needs no sockets. Still to test at M4: a fork cannot connect to
  another fork's socket, and the 104-byte socket-path limit (D13) with deep fork paths.
- **Two-phase oracles.** Each oracle has a prelude, run on the world *before* the ticket, that creates "production
  data", and a check, run on the world after it, on the same data file. This makes "existing data keeps working"
  part of every ticket, and it is what makes F4 fail in Design A for a real reason: A's local-time text cannot
  tell apart the two 01:30s of the DST fall-back hour. The acceptance test proves that loss directly.
- **Exit codes:** 0 pass, 1 assertion failed (red for the right reason), 2 harness error (start, crash, timeout).
  M2 requires red to be code 1 in the check phase.
- **Future oracles are red in A, B and A-utc, not in base.** Their preludes need T0's `dueDate`, so base fails in
  the prelude. The brief's bar is "red in both worlds"; base is covered by the T0 oracle, red in base and green in
  A, B and A-utc.
- **Brief conflict, still open:** brief section 0 and M2 say "F4 is a surprise in A", but 5.10 defines a surprise
  as failing in every world. In `tm decide` (A and B) F4 fails only in A, so it is a **cliff**; it is a surprise only
  in `tm check` of A alone. `expected.json` records it as "cliff; surprise when A is checked alone". M4's "all flag
  F4" is read as "flagged as a cliff or a surprise".
- **Hashed:** `acceptance.test.ts`, `expected.json`, `SPEC.md`, `oracles/*`, `tickets/*`.
- **Found while building it (M2):** `forkWorld` left the fork's git index stat-dirty (the clone gets new mtimes),
  so `git apply --index` failed with "does not match index". Fixed in `packages/sandbox/src/world.ts` (refresh the
  index inside the timed fork); regression test in `packages/sandbox/test/world.test.ts` fails without the fix.
- **For M4's meter:** a ticket can contradict a design's own test. F4 makes a `dueDate` without an offset valid,
  and B's and A-utc's T0 tests assert it gives 400, so their F4 references update that test. "Every originally
  passing test still passes" needs a rule for tests the ticket itself contradicts (likely: the maintainer may
  change them, and the change is reported).
- **The first draft of the fixture was hollow:** the hashed test caught it, and it was rewritten from scratch. History is authored from a marker tree plus a generator, kept outside the repo
  at `~/.claude/features/foresight/m2-authoring/` (`python3 gen.py <outdir>` regenerates `history/`).

## D17. Distribution: one marketplace (IdeaToProd's), two plugins (overrides brief 1.1 and 7)

- **Decision (2026-12-28):** the IdeaToProd marketplace (`.claude-plugin/marketplace.json` in
  `ayushagra63/IdeaToProd`) lists two plugins: `idea-to-prod` (unchanged, zero dependencies) and `foresight` (Time
  Machine and Judgment Twin, with its own `package.json` and dependencies). Foresight's code lives in its own
  folder or repo, the only place dependencies are allowed. Never add a dependency to IdeaToProd.
- **IdeaToProd side, text and command calls only:** before any Foresight step, check that the `foresight` command
  exists; if it is missing, IdeaToProd works exactly as today and every Twin gate falls back to a normal `ask`.
  The first time Phase 1 has two or more design options and Foresight is missing, ask once (AskUserQuestion):
  install the optional plugin? Options Yes / Not now / Never ask again. "Never ask again" is stored in
  `~/.config/idea-to-prod/` with a config key, validation in `tools/config.js`, and a self-test. Installing always
  needs the user's yes and is never done automatically. IdeaToProd's AGENTS.md and CONTRIBUTING.md apply.
- **Foresight's own agents run outside Claude Code**, so IdeaToProd's guard does not protect them. Their sandbox is
  M1 work: no network (`sandbox.test.ts` curl and raw TCP), temp copies only (`world.test.ts`, other worlds
  unreadable), spend cap (`runner.test.ts` budget guard), and no git push (`sandbox.test.ts` "git push fails, to a
  network remote and to a local repo outside the fork", added 2026-12-28; a control run outside the sandbox
  pushes, so the test is not vacuous).
- **Checked against the Claude Code docs (code.claude.com/docs/en/plugin-marketplaces, plugins/loading,
  plugins/manifest-reference), three differences from the plan:**
  1. There is no `--marketplace` flag. The commands are `/plugin marketplace add ayushagra63/IdeaToProd`, then
     `/plugin install foresight@idea-to-prod` (the marketplace's `name` is `idea-to-prod`).
  2. Claude Code installs a plugin's Node dependencies itself at install and update, but only when the plugin root
     has `package.json` plus an npm lockfile (`package-lock.json` v2/3 or `npm-shrinkwrap.json`) or `bun.lock`. It
     skips `pnpm-lock.yaml`. Foresight is a pnpm workspace with `workspace:*` links, which npm cannot install.
     So the published plugin needs an npm-installable root (for example, a built bundle plus `package-lock.json`).
     A manual "one-time npm install" is then only a fallback (`claude plugin update` retries a failed install).
     Persistent state belongs in `${CLAUDE_PLUGIN_DATA}`; `${CLAUDE_PLUGIN_ROOT}` changes on every update.
  3. `idea-to-prod`'s entry is `"source": "./"`, the whole repo, so a Foresight folder inside the IdeaToProd repo
     would ship inside the `idea-to-prod` plugin too. A `"source": "github"` entry pointing at a separate Foresight
     repo avoids that, but needs that repo published (a push: RED, separate yes).

## D18. M3 forecaster and backtest design (proposed; points 1 and 2 still open)

- **Retrieval is lexical TF-IDF, not embeddings (changes D5, proposed).** First-party Anthropic has no embeddings
  API, and another provider would be a new account plus a dependency. SWE-Future itself used lexical retrieval. The
  judge still grades every candidate pair in three tiers, and only "strong" counts. Candidates per real change:
  k = 5.
- **Leakage boundary.** The forecaster's inputs (prompt, system prompt, frozen repo) never contain anything after
  T0. The acceptance test plants a marker in a later commit's message, file, annotated tag and branch name, and
  checks every prompt plus every byte and object of each frozen repo. The judge is an evaluator: it sees the real
  future change, but only after that cutoff's Forecast event is in the ledger (tested).
- **Freezing:** `git init` plus a fetch of the cutoff's sha by itself (ancestors only), then reflog expiry and
  removal of FETCH_HEAD and ORIG_HEAD. No tags, remotes or later objects.
- **Area top-3 is ROSE-style (D6):** for every later commit with 2+ files, each file asks for its top-3 rules; a hit
  means a partner really changed. Conditional and overall rates are both reported; the banner uses overall.
- **Prior:** a Poisson rate per family over distinct changes in the area (commits grouped by tracker id), recency
  weighted (half-life 90 days), with Gamma smoothing of 0.1 pseudo-events, so unseen families stay long-tail. A
  ticket's p is its family's p divided by the number of tickets in that family (the brief's "split"). The
  model's rawP is kept and never called calibrated.
- **Brier calibration is out of sample:** isotonic regression is fit only on cutoffs whose horizon ended before
  the cutoff being scored. Raw, calibrated and base-rate Brier scores are computed on the same pairs.
- **Models:** forecaster `claude-opus-5-6` (about $0.12 a forecast at confirmed prices), judge `claude-sonnet-5-6`,
  both single-shot through the runner with a plain system prompt (new `RunSpec.systemPrompt`), no tools, an empty
  cwd, and a personal key (D2).
- **Family classifier:** deterministic keywords plus conventional-commit prefixes. It is tuned against the fixture's
  anchors, so expect to refine it per repo.
- **Process note:** the hashed `acceptance-forecast.test.ts` had a setup bug (`git tag -a` without a committer
  identity). It was fixed and re-hashed on 2026-12-29 before any implementation passed it; no assertion changed.

## D19. Users pay through their own agent; development may use this machine's sign-in (2026-12-29)

- **Users:** a Foresight run signs in the way the user's own Claude Code does (subscription login, API key, or a
  cloud provider). No Foresight key is needed, and a user's runs never cost the author anything. An explicit
  `apiKey` remains optional (the old D2 mode, which inherits nothing from the host).
- **What an inherited run gets:** only sign-in and model-mapping variables (`agentAuthEnv` in `core/env.ts`).
  Telemetry, OpenTelemetry exporters, session ids and unrelated tokens are never forwarded, and telemetry is
  switched off in the child. `settingSources` stays empty. Worlds and sandboxed commands never get credentials.
- **Models are aliases** (`opus` for the forecaster, `sonnet` for the judge), so the user's provider maps them to its own
  ids; no provider-specific model id lives in the code.
- **Development (changes D2):** I allowed development and test runs to use this machine's existing
  sign-in. Condition: nothing about that setup or its owner may enter this public repo. This is enforced by
  `scripts/leak-scan.mjs`: generic patterns in the repo, private patterns in a file outside it, run by local
  pre-commit, commit-msg and pre-push hooks and by `pnpm leak-scan`.
- **First live M3 result (fixture, $0.54):** 14 world-neutral tickets in 8 families. F1 was a strong match. F4 got only
  "related" (forecast: "Show due dates in the requesting user's time zone"). F2 had no match (closest: "Sort by
  priority, and by updatedAt"). The acceptance bar is unchanged; the recording is kept outside the repo until it
  passes, so the default suite stays green.

## D20. The judge grades intent, not spec compatibility; the fixture miss is measured over runs (2026-12-31)

- **Finding:** the judge's "strong" said "one pull request could satisfy both". The judge read that as "the
  real PR satisfies the forecast's criteria", so it graded interface compatibility instead of intent. On F2 it
  called "sort by priority, ties by id" strong (it misses the due-date tiebreak that defines F2) and called "sort by
  priority, then by due date" related (it put the tiebreak in `sort=priority` instead of `sort=priority,due`). It was
  also noisy: two near-identical pairs got different tiers.
- **Decision:** "strong" now means what the brief asks (5.4 step 5, "same change intent?"): the forecast anticipates
  what the real change is for, including the part that sets it apart; wording, API syntax, names and small details
  do not matter. A forecast that covers only a clearly smaller part is "related". "Related" needs the same
  feature, not just a shared entity, field or file. Still to do: validate the judge on human-labelled pairs (D5);
  until then it is not trusted on its own.
- **Forecaster prompt:** consequence tickets now include the new field combined with existing fields, list options
  and cross-cutting concerns. Tickets are one coherent intent of one or two developer-days, not thin slices and
  not bundles. The wording is generic on purpose: it must not name the fixture's answers.
- **Measurement** (`packages/timemachine/scripts/measure-fixture.ts`; 3 fresh runs per prompt, every forecast
  graded by the same final judge; $5.04 in total):

  | | F1 strong | F2 strong | F4 strong |
  | --- | --- | --- | --- |
  | old prompt | 3/3 | 0/3 | 0/3 |
  | new prompt | 3/3 | 2/3 | 0/3 |

- **F4 is still a real forecaster gap.** Every run writes time-zone tickets, but as narrow slices (per-request zone,
  server-zone round trip, "due today" in a zone). None is the whole per-user feature. The acceptance bar is
  unchanged. Re-recording until one run passes would be best-of-N, so the committed cassette will be the first
  live run after the change that is meant to fix F4.
- **Pre-registered (before the run):** one more general rule, "a roadmap item arrives as the whole feature its
  users would ask for, not its smallest slice". It gets 3 fresh runs (label `roadmap`). Run `roadmap-1` is the only
  cassette candidate: if it gives F1, F2 and F4 strong, it becomes `fixtures/todo-app/cassettes/m3-forecast/`;
  if not, no cassette is committed, whatever runs 2 and 3 show. No further prompt rounds against the fixture
  until the judge is validated on human labels.
- **Result of the pre-registered run (2026-12-31, $1.84):** F1 strong 3/3, F2 0/3, F4 0/3. `roadmap-1` failed on F4, so
  no cassette is committed. The rule did not help and was removed. In all 9 live runs, every time-zone forecast was
  stateless (a zone per request, or server-zone safety). The real F4 adds a stored per-user setting, `GET`/`PUT
  /settings`, but the app has no users, accounts or settings, and nothing in the history or roadmap points at
  one. Whether F4 can be forecast from these inputs at all is a question for the human. The bar stays as it is.
- **The judge is still noisy at the F2 boundary.** It called "sort by priority, with due date as the tie-breaker"
  strong in two runs and related in a third. A single judge call per pair is not stable enough. Next steps:
  measure agreement on the 30 labelled pairs (`scripts/judge-labels.ts`), then consider a majority vote over
  several judge samples.
- **`tm backtest` judges each forecast/real pair once across horizons.** A change inside 90 days is also inside
  180. On the fixture this cuts judge calls from 255 to 105.

## D21. Backtest repos, and housekeeping commits left out (2027-01-02, before any backtest result)

- **Repos:** commander.js, hono and fastify (public, chosen by the lead at Ayush's request; none of Ayush's own
  code). All three put an issue or PR number in nearly every commit, so commits group into tickets. Rejected:
  bubbletea and click (few ids, so every small commit counts as a ticket: estimates about $50), ky (same), ofetch
  (47 commits in two years), zustand (fits the budget, but most cutoffs land on chores and docs).
- **Housekeeping is not a ticket.** `isHousekeeping` (history/mine.ts): a bot author (`[bot]`, dependabot,
  renovate, greenkeeper, github-actions) or a subject that is only a version (`4.7.8`, `Release 8.3.3`,
  `chore(release): v1.2.3`). Cutoffs land on the last non-housekeeping commit before their date, and
  housekeeping is left out of real changes and of the area top-3 queries. Before this, 76 of commander.js's 173
  recent commits were dependency bumps that counted as future tickets, and hono cutoffs landed on release
  commits. Mining (priors and co-change rules) is unchanged.
- **Plans with the rule:** commander.js up to $12.45, hono $10.20, fastify $10.80 (defaults: 10 cutoffs, 90 and
  180 days). Each is under the $15 budget.
- **Known limit:** these repos are public and popular, so the models may have seen their later history in
  training. The leak guard covers inputs only; read hit rates on these repos as an upper bound.
- **Daily batches (Ayush):** at most $7 of model runs a day. Day 1 (2027-01-02) spent $5.96 and was stopped
  partway: forecasts commander.js 4, hono 5, fastify 5 of 10 each, every call in the cassette. Later days resume
  one repo at a time with `--cassette` and `--budget` set to what is left of the day (replays cost nothing).
