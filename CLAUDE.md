# rudy: guide for agents and developers

Local-first analytics for high-volume AI agent sessions. README.md is the canonical overview and
DESIGN.md the design; update the README after every meaningful change (new commands, modules,
measurements, how tests run).

## Rules

- **Never read real transcripts in development or tests.** Use the synthetic corpus
  (`src/testing/`). A real profile is something a user runs; its output is totals only.
- **Nothing leaves the machine.** Every command calls `lockNetwork()` first. Only
  `src/lib/egress-guard.ts` may import network APIs (`test/architecture/layers.test.ts`). A future
  command that needs the network gets one explicit, opt-in path that shows what will be sent.
- **Everything written goes in a workspace** (`src/lib/workspace.ts`): private, per run, removed at
  exit, swept when stale.
- **Imports point down only:** `app → features → formats → lib`; `testing` may use `formats` and
  `lib`. Features never import each other. Each folder exposes an `index.ts`.
- **Memory is a design constraint, not an afterthought.** Stream; never load a file or build a
  large string; prefer typed arrays to per-entry objects on anything that grows with the corpus.
  A claim about speed or memory cites `npm run bench`.
- **No runtime dependencies** without a stated reason.

## Done means

`npm run check` passes (typecheck, tests, build). Commit each logical change on its own.
