# rudy: design

From first principles: what the job needs, what it costs at the floor, and an architecture that
stays near that floor as the corpus grows. Built pieces are marked **built**; the rest is the plan.

## 1. The job and its floor

**Output:** per-session narratives, work streams across sessions, the moments a person steered,
links to commits, and profiles of how someone works with agents. A few KB per session.

**Input:** append-only JSON Lines event logs with a heavily skewed size distribution: thousands of
small subagent transcripts beside a few orchestrator sessions of hundreds of megabytes.

**The floor:**

- Reading a corpus once is disk-bound: seconds to tens of seconds for several gigabytes.
- What an analysis needs (the person's turns, the agent's prose, which tools ran with what
  arguments, errors, timing, token usage) is a small fraction of the bytes. The profiler
  measures that fraction rather than assuming it.
- The real cost is model tokens. Memory should be a small constant, not a function of the corpus.

## 2. Parse: stream, never load (built)

`src/lib/jsonl-scanner.ts` reads bytes in fixed chunks and reports structure as events. A string
value is reported as its encoded length, its decoded text only when short (≤ 64 bytes: keys,
types, roles, tool names), and a 64-bit hash when long (≥ 1 KiB), so memory per record is
constant. Strings are skipped with `Buffer.indexOf` on the closing quote, with backslash parity
carried across chunk boundaries. A malformed line is skipped to the next newline.

`src/formats/claude-code/` attributes every string's bytes to a category from where it sits in the
record. Content-block fields are attributed when the block closes (its `type` may come after its
payload) and text when the record closes (it belongs to the user or the assistant by role).
Everything not attributed (keys, numbers, ids, timestamps) is `structure`, so the categories add
up to the file sizes exactly; the tests check that.

Adapters for other agents (Codex, Cursor, Gemini) produce the same events and categories.

The profiler itself needs no store: it is one pass producing a few kilobytes of totals. Only the
skeleton and what is built on it are persisted.

## 3. Model: the event skeleton

One compact row per event, the system of record for everything after parsing:

```
session, parent, t, kind, actor, tool, arg_digest, result_len, result_hash, is_error, text_ref
```

in a store chosen by measurement (the bake-off below). Text bodies go to a content-addressed
store keyed by hash, so the second copy of each tool result, repeated file reads and identical
agent briefs are stored once; analysis keeps only bounded excerpts (head and tail). Append-only
transcripts are re-read only from their new tail, by byte offset and hash.

Transcripts are never parsed by the store: the scanner turns them into compact events and the
store receives only those. (A database JSON reader would also build the large values the scanner
avoids, and DuckDB's caps object size, 16 MB by default, below the largest real records.)

### 3a. Choosing the store: a bake-off, registered before it runs

**Question.** Which store holds the skeleton and answers the analysis queries within a fixed
memory budget?

**Arms.**

- **A. DuckDB** (`@duckdb/node-api`, one pinned version): columnar, vectorised, out of core
  under `SET memory_limit`. Locked down for the run: extension auto-install and auto-load off,
  no `httpfs`, external access limited to the work folder.
- **B. `node:sqlite`**: built into Node, no dependency; a row store, WAL mode, indexes on the
  query keys.
- **C. Columnar segments**: rudy's own append-only typed-array files per column, with the
  queries written by hand. The no-dependency columnar baseline.

**Input.** A synthetic skeleton from a seeded generator, shaped like the profiler's measurements:
50 million events over 100,000 sessions (80% subagents, a few sessions of over a million
events), with branches, pull request and issue numbers and file paths drawn from shared pools so
work streams exist to be found.

**Workload.**

| Query | What it does |
|---|---|
| Q1 ingest | stream all events in, in session order |
| Q2 session features | per session: counts by kind, tool mix, error streaks, idle gaps |
| Q3 window features | the same per person-hour window |
| Q4 lane join | each subagent's events joined to the parent call that started it |
| Q5 work-stream links | session pairs sharing a branch, PR, issue or file (the union-find input) |
| Q6 incremental | append 1% new events to existing sessions, then re-run Q2 for those sessions |

**Metrics, fixed now.** Ingest rate (events/s); **peak RSS under a 512 MiB budget**, measured by
the OS for the whole process; latency of Q2–Q6, median of 3 warm runs and 1 cold run; on-disk
size; installed size; lines of integration code; and whether network access can be disabled and
**shown** disabled (a load of a network extension must fail).

**Decision rule.**

1. An arm is out if it exceeds the memory budget on any query, or its network access cannot be
   shown disabled.
2. Of the rest, the lowest sum of warm Q2–Q6 medians wins, unless its ingest rate is under a
   third of the best arm's.
3. Within 20% on that sum, the arm with fewer dependencies wins.

**Predictions (to be scored, losers included).** A wins Q2–Q5 by at least 5x over B. C wins
ingest and size but loses Q4–Q5 by at least 3x to A. B stays within the budget but is slowest on
Q3 and Q5. Any of these failing is reported as such.

**Kept.** The harness lives in `bench/skeleton-store/` with the exact commands; the results table
goes here with every arm's figures.

## 4. Lanes, not peer sessions

A subagent transcript is linked to the call in its parent that started it, and summarized
bottom-up: its goal from the brief, the tools it used, its outcome and errors are computed; a
model is asked only about children that failed, ran unusually long or were steered. A parent's
narrative reads its children's summaries, never their transcripts. Near-duplicate subagents
(thirty reviewers from one brief) are grouped by MinHash. In orchestrator sessions, inbound lane
notifications and repeated polling collapse into lane events.

Work streams across sessions come from deterministic links (branch, pull request and issue numbers,
files touched) joined with union-find, plus time adjacency: a few kilobytes per session, not the
sessions themselves.

## 5. Memory: an admission controller, not a cleanup crew

The skeleton gives every work item's size before it is processed, so memory is planned, not
discovered:

- **A budget:** the container's limit (cgroup `memory.max`) or a flag.
- **Admission:** work items start only while the sum of their estimates is under ~70% of the
  budget; concurrency adapts to measured memory and pressure (PSI on Linux), backing off fast and
  recovering slowly.
- **Release:** a work item's state is dropped as soon as its result is checkpointed.
- **Spill:** anything that would hold the whole corpus (grouping, sorting) works from compact
  per-session vectors and spills to disk past the budget.
- **Checkpoints:** results keyed by content hash, idempotent; a killed run loses only what was in
  flight.

Data structures that grow with the corpus use flat typed arrays, not per-entry objects
(`src/lib/hash-set64.ts`: about 11-21 bytes per entry against a heap string per entry for a
`Set<string>`). This is the same lever as V8 pointer compression, applied where it matters,
without a custom runtime.

## 6. Analysis: computed first, model second

Deterministic signals come from the skeleton: steering turns, interruptions, retry loops, error
streaks, tool mix, idle gaps, delegation depth, review rounds, verification before claims. A model
sees only the salient windows (decisions, failures, steering) under a per-session token budget.
Aggregates that do not need exactness use sketches with stated error bounds (HyperLogLog for
distinct files, t-digest for latency distributions).

## 7. Profiles: evidence, reconciled

Profiles ("deep worker", "orchestrator" and the like) are built from evidence, not impressions:

1. **Features** per work stream and time window, computed deterministically.
2. **Archetypes** as explicit, versioned definitions, registered before scoring.
3. **Scores** as soft distances to each archetype's prototype: a few kilobytes of parameters, no
   training, every score explained by its features.
4. **Independent assessors** (agents), each given one evidence slice (orchestration, steering,
   craft), propose adjustments citing event ids; a **challenger** attacks each claim; a
   **reconciler** keeps only claims whose evidence survives. Disagreement is reported as
   uncertainty, not forced into a label.
5. **Stability** is measured: agreement across repeated runs and across resampled sessions. A
   profile is a mix with confidence ("orchestration 0.9 ± 0.05, deep work 0.6 ± 0.2"), and it
   describes work streams and time windows, not a fixed label on a person.

A trained classifier comes only when labelled data exists (a validated set, not model opinions),
and ships only if it beats the prototype baseline on held-out labels. Logistic regression is the
right size: calibrated, weights stored as JSON, trained in closed form, no ML runtime.

**Reconciliation of data** is mostly not an agent's job: parsed and filtered outputs are checked
by conservation invariants (categories sum to file bytes; every subagent links to a spawning call;
every tool call has a result; a condensed view hashes back to its source). Agents triage only what
the invariants cannot explain.

## Local security

Layers, each covering what the one above can miss:

1. **In-process egress guard (built).** Every command locks the network first: `fetch`, HTTP and
   HTTPS requests, raw TCP/TLS/UDP sockets and DNS lookups throw. Only
   `src/lib/egress-guard.ts` may import network APIs, enforced by a test.
2. **OS sandbox (next).** `rudy --sandbox` relaunches itself under a profile that denies all
   network and allows reading only the transcripts and writing only its work folder: Seatbelt on
   macOS (`sandbox-exec`, deprecated but functional on macOS 15), bubblewrap on Linux, or Docker
   with `--network none --read-only` elsewhere. The kernel enforces it, so a bug or a native module
   cannot send anything either.
3. **Private, temporary work (built).** Everything rudy writes lives in
   `~/.rudy/work/<run>/` (mode 0700) with an owner record, removed at exit, on interruption or
   crash; folders of killed runs are swept at the next start; `rudy clean` lists or removes them.
4. **What would leave, shown first (planned).** Any future model call goes through one explicit,
   opt-in path: a manifest of exactly what would be sent, project and agent exclusions, and a
   redaction pass, with local models as an option.

## Proving it

Every claim about speed, memory or quality is a measurement registered before it is run:

- **Memory:** peak RSS bounded and independent of corpus size, with a single oversized record in
  the benchmark (`npm run bench`).
- **Speed:** throughput of the scan; later, end-to-end time and tokens per session.
- **Quality:** narratives and profiles compared on a small, non-sensitive set against a reference,
  with the comparison method fixed before the comparison.
