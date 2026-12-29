# M0 research notes

Written 2026-12-26. One row per load-bearing claim from the implementation brief.

How to read the columns:

- **opened?**
  - "yes (me)": I opened the URL and read the passage.
  - "yes (skim)": opened during a quick first pass.
  - "yes (skim, spot-checked)": a quick first pass, then re-opened and the quote matched.
- **status**: confirmed, changed, refuted, or unverified.

## Time Machine sources

| claim | source URL | opened? | status | evidence | effect on design |
| --- | --- | --- | --- | --- | --- |
| SWE-Future forecaster is about 58% semantically relevant | https://arxiv.org/abs/2606.18733 | yes (me) | confirmed | "58.1% future-work relevance under the main semantic matching metric"; submitted 2026-06-17 | Keep the 50% target and the "low confidence" banner |
| SWE-Future leak controls | https://arxiv.org/html/2606.18733 | yes (skim) | confirmed | Forecast from pre-T0 evidence only; "Post-T0 patches are never shown to the judge" | Matches the backtest design (5.4) |
| SWE-Future matches forecasts with embeddings plus an LLM judge | https://arxiv.org/html/2606.18733 | yes (skim) | changed | Lexical retrieval score (token Jaccard, title similarity, bonuses), then human validation in 3 tiers (strong, related, rejected), 83.1% agreement | D5 |
| Forecast horizon | https://arxiv.org/html/2606.18733 | yes (skim) | changed | SWE-Future uses a 6-month window, (T0, T1]; the brief uses 90 days | D5 |
| SpaghettiCodeBench builder/maintainer split, future pass, token tax | https://arxiv.org/abs/2612.25624 | yes (skim, spot-checked) | confirmed | "maintenance success (Future Pass@20) and token cost relative to the reference (Token Tax)"; successful edits use "1.09x to 1.95x as many tokens as the reference" | Cost formula (5.8) is grounded; default 20-turn maintainer budget is an option (brief says 30) |
| FeatureArc success falls from 62.7% to 28.5% across stages | https://arxiv.org/abs/2610.37434 | yes (skim) | confirmed | "pooled success falls from 62.7% at the first stage to 28.5%"; 10 agents, 73 tasks of 2 to 10 stages | Keep chains (5.7) |
| Measure First: noise floors | https://arxiv.org/abs/2612.36359 | yes (skim, spot-checked) | confirmed | "re-run the unchanged pipeline at least ten times"; "sixteen of eighteen deployed agent loops keep a change after a single run"; a five-run Welch t-test "reaches 0.180 power at half a standard deviation" | D7: at least 10 A/A runs; small-k comparisons have low power |
| Miller: paired and clustered analysis | https://arxiv.org/html/2411.00640 | yes (skim) | confirmed | Inference on "question-level paired differences"; clustered adjustment "can increase standard errors by 3x" | Keep paired bootstrap clustered by ticket |
| Canopy: multi-fidelity allocation | https://arxiv.org/abs/2609.30017 | yes (skim) | confirmed, not detailed | Cheap biased probes guide expensive evaluations "toward cells where the certificate detects a smoothness violation" | Supports "L0/L1 never decide alone"; the allocation rule is not yet extracted |
| Zimmermann: about 70% top-3 hit rate | https://thomas-zimmermann.com/publications/files/zimmermann-tse-2005.pdf | yes (me, PDF read) | changed | Table 4 and 7.4: L3 = 70% counts only the 66% of queries where ROSE made any suggestion, so about 46% overall | D6: report conditional and overall rates |
| Zimmermann thresholds: support at least 3, confidence at least 0.3 | same PDF | yes (me) | changed | Navigation results used support 1, confidence 0.1; prevention used 3 and 0.9; the worked examples use 3 and 0.4. The brief's 3/0.3 is not from the paper | D6: tune the thresholds by backtest |
| Best co-change retraining window is 90 to 180 days | https://arxiv.org/abs/2411.19099 | yes (skim, spot-checked) | confirmed | "Models trained on longer historical data (90 to 180 days) perform consistently, while accuracy declines after 60 days" | Keep |
| MI and cyclomatic complexity add nothing beyond size | https://www.scirp.org/journal/paperinformation?paperid=779 | yes (skim, abstract only) | partly confirmed | Jay 2009: CC has "no explanatory power of its own" beyond LOC; does not test maintenance effort | Keep the exclusion; cite it as size-redundancy, not effort |
| Sjoberg ESEM 2012 | https://doi.org/10.1145/2372251.2372269 | no (403) | unverified | | Retry at M3, or cite Jay only |
| tau-bench pass^k definition | https://arxiv.org/abs/2406.12045 | yes (skim, abstract only) | unverified | Metric named in the abstract, not defined | Read the full text before implementing pass^k |
| SWE-Time, SlopCodeBench, Counterfactual Rollout Replay exist | 2611.12083, 2603.24755, 2609.33875 on arxiv.org/abs | yes (skim) | confirmed (titles only) | | Background only |

## Platform facts

| claim | source URL | opened? | status | evidence | effect on design |
| --- | --- | --- | --- | --- | --- |
| Agent SDK package and headless API | https://code.claude.com/docs/en/agent-sdk/typescript | yes (me, summarized page) | confirmed, needs a type check | `@anthropic-ai/claude-agent-sdk`, `query({prompt, options})`; options include `model`, `maxTurns`, `maxBudgetUsd`, `allowedTools`, `disallowedTools`, `permissionMode`, `cwd`, `abortController`, `sandbox`, `hooks`, `env`; the result carries `usage` (with cache fields), `total_cost_usd`, `num_turns`, `duration_ms`, and a `subtype` such as `error_max_turns` or `error_max_budget_usd` | D1 |
| Runs can be seeded | same page | yes (me) | refuted | No `seed` or `temperature` option is exposed | D1: common random numbers can only mean identical model, prompt, budget and cache prefix |
| Cache reads cost about 0.05 to 0.1x of base input | https://platform.claude.com/docs/en/about-claude/pricing.md | yes (me) | confirmed | 0.05x on Opus 5.6 and Sonnet 5.6; 0.1x on Haiku 5.5; 5-minute writes cost 1.25x, 1-hour writes 2x | Cost estimator constants |
| Model prices (per million tokens, input / output / cache read) | same page | yes (me) | confirmed | Haiku 5.5: $0.10 / $0.50 / $0.01 (prompts up to 100K tokens; $0.50 / $2.50 above). Sonnet 5.6: $2 / $10 / $0.10. Opus 5.6: $4 / $20 / $0.20. Batch API: 50% off | Cost estimator; prices are first-party, not Bedrock (D2) |
| Caching rules | https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md | yes (me) | confirmed | TTL 5 minutes or `"ttl": "1h"`; minimum 512 tokens on all three models; 4 breakpoints; caches are not shared across models or workspaces | One cache namespace per model; L1, L2 and L3 do not share caches |
| sandbox-runtime isolates the filesystem and network | https://github.com/anthropic-experimental/sandbox-runtime | yes (me, summarized page) | confirmed, needs a hands-on check | `@anthropic-ai/sandbox-runtime`, CLI `srt`; Seatbelt on macOS, bubblewrap on Linux; network denied by default, `network.allowedDomains` through a proxy; `filesystem.denyRead`, `allowWrite`, `denyWrite`; beta | D3 |
| A world forks in under 5 s with copy-on-write | measured on this Mac (Apple M5 Pro, APFS, `/tmp/foresight-m0-bench`) | measured (me) | refuted as specified | 20,200 files (79 MB): `/bin/cp -cR` took 5.00, 5.49, 4.98, 5.56, 6.30 s; plain `cp -R` took 6.42, 6.57, 6.36 s | D4 |
| git worktree fork time | not measured | no | unverified | No test repo was built for this yet | Measure in M1 |

## Judgment Twin sources

| claim | source URL | opened? | status | evidence | effect on design |
| --- | --- | --- | --- | --- | --- |
| Users accept 93% of permission prompts | https://www.anthropic.com/engineering/claude-code-auto-mode | yes (me) | confirmed | "in practice users accept 93% of them anyway" | Keep |
| The auto-mode classifier excludes agent narration | same | yes (me) | confirmed | "We strip assistant text so the agent can't talk the classifier into making a bad call" | Keep 6.2 item 7 |
| Model classifiers miss risky actions | same | yes (me) | new fact | "The 17% false-negative rate on real overeager actions is the honest number" | D9: the hard boundary must be code |
| Learn then Test procedure | https://arxiv.org/html/2110.01052 | yes (skim) | confirmed | H0_j: R(lambda_j) > alpha; binomial tail p-value; fixed-sequence testing; requires i.i.d. calibration data | D8 |
| Trust or Escalate guarantee is conditional on evaluating | https://arxiv.org/abs/2407.18370 | yes (me) | confirmed | "human agreement can be provably guaranteed"; confidence from "Simulated Annotators" (the helper quoted the conditional form from the HTML) | D8: this is the exact shape of the Twin's target |
| Conformal Alignment fits better than LTT | https://arxiv.org/html/2405.10301 | yes (skim) | not a better fit | Uses Benjamini-Hochberg FDR selection over outputs | Keep LTT |
| DtACI update rule | https://arxiv.org/html/2208.08401 | yes (skim) | confirmed, details not checked | Experts with different step sizes, exponential reweighting | Implement from the paper, not the helper's pseudo-code |
| Betting confidence sequences are valid under continuous monitoring | https://arxiv.org/html/2010.09686 | yes (skim) | confirmed, details not checked | Test martingale plus Ville's inequality | Implement from the paper; the bet must be truncated so wealth stays positive |
| Rule of three: about 60 clean audits for 5%, about 150 for 2% | computed (me), one-sided Clopper-Pearson with zero errors | computed | confirmed | n >= ln(0.05)/ln(1-alpha): 59 for 5% (bound 0.0495), 149 for 2% (bound 0.0199). The helper wrote 59.9 for 5%; that was an arithmetic error | Ladder counts 100 and 150 are enough |
| Answering first reduces anchoring | https://arxiv.org/abs/2205.09696 | yes (skim) | partly confirmed | Radiologists who saw the AI suggestion first "were more likely to agree with the AI" | Keep answer-first. The "no extra time cost" part is unverified |
| ThoughtWorks "human-in-the-loop theater" | https://www.thoughtworks.com/radar/techniques/human-in-the-loop-theater | yes (skim) | confirmed | Approvals people "cannot realistically evaluate"; "accountability sink" | Keep |
| Deterministic monitor cuts attacker success to 1.3 to 7.7% | https://arxiv.org/abs/2611.11571 | yes (skim) | confirmed | Proposed in 64% and 84% of attack episodes; "the task-bound monitor ... admitted 1.3% and 7.7%" | Keep |
| Gmail global plus personal model, error 45% to 31%; 2 to 3% anchoring inflation | https://research.google/pubs/the-learning-behind-gmail-priority-inbox/ | no (page had no text) | unverified | | Do not cite these numbers until the PDF is read |

## Positioning

| claim | source | opened? | status | evidence | effect |
| --- | --- | --- | --- | --- | --- |
| No tool both forecasts tickets and simulates them against design options | Bing and GitHub searches | yes (skim) | not refuted, low confidence | The closest is SpaghettiCodeBench, which measures future maintenance of one design, not competing options | D10 |
| A first search suggested "SWE-Future does not exist" | arXiv search page | yes (skim) | refuted | I opened https://arxiv.org/abs/2606.18733 directly. The search page was the wrong tool, so this lane's search quality is weak | Repeat the positioning search before any public claim |

## IdeaToProd (read through the GitHub API, not cloned)

Quick-pass findings, with no line numbers given. Recheck them with `file:line` at M8.

- There are six phases (0 Orient to 5 Close).
- The plan HARD GATE is Phase 1 step 6 in `skills/idea-to-prod/SKILL.md`. It is followed by a separate question: "Move to the coding phase now?"
- Hooks receive stdin JSON with `hook_event_name`, `session_id`, `transcript_path`, `cwd`, `agent_type`, `tool_name`.
- `lastContextTokens` in `tools/hooks.js` sums `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens` from the last main-chain assistant entry.
- The escape-replay leak controls in `reference/calibration.md` list shared git refs and reads outside the sandbox as known limitations. Time Machine's neutralized history (4.2) must close both.
- No `package.json` exists, which matches the zero-dependency rule.
