# Foresight

Two tools for developers who work with AI coding agents.

- **Time Machine** answers "is this design good?" with an experiment instead of an opinion. It forecasts the
  tickets likely to come next from the code's history, implements them with agents in parallel copies of the
  code (one per design), and measures which design made the future cheaper.
- **Judgment Twin** learns how you answer approval prompts and handles only easy, reversible ones, and only after
  statistics show it agrees with you at least 98% of the time.

Status: in development. Milestones M1 (foundation) and M2 (golden fixture) are done; M3 (history mining,
forecaster, backtest) is in progress. See `docs/brief.md` for the specification and `docs/decisions.md` for
the decisions.

## Development

Node 22 or later, pnpm 10.

```sh
pnpm install
pnpm test        # unit, property and acceptance tests
pnpm typecheck
shasum -a 256 -c docs/acceptance.sha256   # acceptance tests are hashed and must not change
```
