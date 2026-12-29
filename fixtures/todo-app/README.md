# Golden fixture: todo-app

The worked example from brief section 0, made executable. Time Machine must reproduce its known truth; this is the
regression suite for every later change to the forecaster, cascade, and analyzer (brief section 10).

- A small Node HTTP todo API with about 40 commits of history (tracker ids `TODO-<n>` in the messages), built by
  `node scripts/build-repo.mjs <dest>` from `history/`. The HEAD is the same on every build.
- Today's ticket T0, "add due dates and sort by them", in two designs:
  - **Design A** (`designs/A.patch`) stores `dueDate` as display text in the server's local time and sorts inside
    the list handler;
  - **Design B** (`designs/B.patch`) stores a UTC timestamp and adds a small reusable sort and filter helper.
- Five future tickets (`tickets/F1..F5.json`) with HTTP oracles (`oracles/`), the same in every world.
- Hand-written reference implementations (`reference/`) that prove each oracle can pass.

The contract, layout and harness are in `SPEC.md`.

## Expected truth

The machine-readable version is `expected.json`; tests read that file, not this one.

| Ticket | p | Family | A | B |
| --- | --- | --- | --- | --- |
| F1 show only overdue | 0.80 | query-variant | passes (reference) | passes (reference) |
| F2 sort by priority, then due date | 0.70 | query-variant | passes (reference) | passes (reference) |
| F3 remind me 1 day before | 0.65 | new-consumer | passes (reference) | passes (reference) |
| F4 respect the user's time zone | 0.50 | cross-cutting | **cannot pass** | passes (reference) |
| F5 repeating todos | 0.40 | extend-entity | passes (reference) | passes (reference) |

1. **B is cheaper.** Design B's expected future cost is lower. Brief section 0 says about 60% lower; M4 measures
   the real figure. Mechanism: in B, F1 and F2 add a filter and a comparator to the helper; in A they rework the
   inline sort, and F3 and F5 must convert stored local text back to instants.
2. **F4 fails in A, by construction.** The F4 oracle first creates "production data" on the world *before* the
   change, with the server in `America/New_York`. Two todos are due at 01:30 EDT and 01:30 EST on 2026-11-01, the
   hour that repeats when daylight saving time ends. Design A stores both as `2026-11-01 01:30`, so the
   information is gone and no implementation of F4 in A can give each its own local time. The acceptance test
   proves the loss directly (identical stored values in A, different ones in B and A-utc). This is the brief's
   "the text field forces a data migration", in a form that no agent can work around.
3. **F4 is a surprise or a cliff, depending on mode.** Brief 5.10 defines a surprise as failing in *every*
   world. In `tm decide` with A and B, F4 fails only in A, so it should be reported as a **cliff** (cost ratio of at
   least 3x, because a failure costs the censored penalty). In `tm check` of A alone, it is a **surprise**. Either
   way, F4 must be flagged against A.
4. **The UTC fix proves out.** `fixes/A-utc.patch` (at most 10 lines under `src/`) makes A store
   `new Date(input).toISOString()`. In world A-utc, F4 has a passing reference, and the oracles for F1 to F3 still
   behave as in A (red before implementation; M6 re-runs them with agents to show no regression on F1 to F3).

## What M2 proves, and what it leaves to later milestones

M2's acceptance test (`acceptance.test.ts`) proves: the history's shape and determinism; every world builds and its
tests and lint pass in the sandbox under three time zones; A and B share T0's public interface; every future
oracle is red in A, B and A-utc (an assertion in the check phase, not a crash); every oracle passes against its
reference with the world's tests and lint still green; the F4 information loss in A; the fix's size and that
it turns A into A-utc exactly; and that tickets and oracles name no identifier or file that only one design has.

It does **not** prove "B is cheaper" or the size of the gap. That needs real agent runs: M4 (three runs must all
conclude "B cheaper" with a CI excluding 0 and flag F4) and M6 (the fixer must propose the UTC change itself).
