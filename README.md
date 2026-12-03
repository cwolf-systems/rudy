<div align="center">
  <h1>rudy</h1>

  <p><strong>Local-first analytics for high-volume AI agent sessions.</strong></p>
  <p>Built for the way agents are actually used now: orchestrators, parallel lanes, thousands of
  subagent transcripts, sessions hundreds of megabytes long. It streams instead of loading,
  and <em>nothing it reads leaves your machine.</em></p>
  <p>Early development (v0.x): the profiler works; the rest is designed but not built. Commands and output formats may change.</p>

  <br>

  ![Status: early development](https://img.shields.io/badge/status-early_development-orange)
  ![Node 22](https://img.shields.io/badge/Node-22-339933?logo=node.js&logoColor=white)
  ![TypeScript](https://img.shields.io/badge/TypeScript-ESM-3178C6?logo=typescript&logoColor=white)
  ![Runtime dependencies: 0](https://img.shields.io/badge/runtime_dependencies-0-brightgreen)
  ![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)
</div>

---

## The problem

Agent session logs have outgrown the tools that analyse them.

**The volume is skewed.** One orchestrator session can run to hundreds of megabytes; a single
week of multi-agent work can leave thousands of subagent transcripts. Tools that read a session
into memory, or hold every session at once to group them, run out of memory and are killed
without a word.

**Most of the bytes are not the story.** Tool output (whole files, logs, command results), a
second structured copy of each result, images and thinking signatures dwarf what an analysis
needs: what you asked, what the agent said and did, where it failed, where you steered.

**Subagents are not sessions.** A review lane, a fix round and a challenger are parts of one piece
of work. Analysed as thousands of separate sessions, the shape of the work is lost and the cost
multiplies.

**Your transcripts are sensitive.** They hold code, architecture, security findings and business
context. Sending excerpts to a hosted service is a decision, not a default.

## The solution

rudy treats a transcript corpus as a stream to be measured, not a document to be loaded.

**1 · Stream, never load.** A byte-level scanner reads JSON Lines in fixed chunks and never
builds a large string: a 128 MiB record is read with the same scanner state as a 1 KB one. Long
values become a length and a hash.

**2 · Know where the bytes are.** Every string in every record is attributed to one category
(conversation, thinking, tool calls, tool output, errors, result copies, images and documents,
other text, structure), the bytes around the strings are counted apart, and the totals are
checked against the files' sizes. A string lost or counted twice fails the check.

**3 · Model the work, not the files** *(next)*. A compact event skeleton per session, subagents
linked to the call that started them as lanes, and work streams across sessions from shared
branches, issues and files.

**4 · Spend the model on what matters** *(next)*. Computed signals first; an LLM sees only the
salient moments, under a token budget, with a manifest of exactly what would be sent.

## Local-first by default

rudy runs entirely on your machine. Every command locks the network before it starts. After the
lock these throw instead of running: `fetch`, `WebSocket` and `EventSource`; `http`/`https`
`request` and `get`, and `http2.connect`; TCP and TLS sockets (`net.connect`,
`net.createConnection`, `Socket.prototype.connect`, `tls.connect`); UDP (`dgram.createSocket`,
a socket's `send` and `connect`); every DNS `lookup*`, `resolve*` and `reverse`, on `dns`,
`dns/promises` and both `Resolver` classes; every `child_process` function, `cluster.fork` and
`worker_threads.Worker` (a child or worker would start unlocked); and `process.dlopen` and
`process.binding`. Named ES imports of these see the lock too. A test opens a local TCP and UDP
listener first and checks that, once locked, every one of those routes throws and nothing
arrives; another keeps every other module from importing network or process APIs at all.

What the lock cannot cover: native code loaded before it, and a reference to one of those
functions captured before it. The OS sandbox (`rudy --sandbox`, which would have the kernel deny
the network) is designed but not built; see [DESIGN.md](DESIGN.md#local-security).

Anything rudy writes lives in a private work folder, `$RUDY_HOME/work/<run>/` (`RUDY_HOME`
defaults to `~/.rudy`; mode 0700), removed when the run ends, is interrupted or crashes, swept if
a run was killed outright, and listed or cleared with `rudy clean`. rudy removes only folders it
made: named like a run, holding its own owner record, in a work folder carrying its marker. It
refuses to use a `work` folder it did not create.

## Status

The first milestone is the **profiler**: it measures where a corpus's bytes go, which the rest of
the design depends on. The skeleton, lane trees, work streams and analysis are designed
([DESIGN.md](DESIGN.md)) but not built yet.

## How rudy is evaluated

By how it behaves on real-world input, not by a headline number. Six questions
([DESIGN.md](DESIGN.md#reliability-evaluation)), each answered with rates and counts:

| Question | In place | Next |
|---|---|---|
| Does it complete without intervention? | Files that vanish, shrink or become unreadable mid-run are skipped and counted; files still being written are read to their listed size | A corpus matrix of sizes and shapes, run on every change |
| How often does it make mistakes? | Hand-checked fixtures with exact bytes per category for each record shape; a conservation check that fails when any byte is lost or counted twice | Error rates for the model stages, from a verifier |
| Are its mistakes predictable? | Input it does not understand is counted in a named row (malformed lines, partial last lines, other text), never put silently in a wrong one | A failure taxonomy for the model stages |
| Does it handle unfamiliar inputs? | Truncated and malformed lines, missing final newlines, CRLF, nesting capped at 256 levels | A fuzzer: no crash, bounded memory, exact conservation, unknowns visible |
| Can the remaining failures be found and removed? | Every bug found so far has a test that fails without its fix | A failure ledger (`test/regressions/`) |
| Is it consistent across attempts? | Identical output for identical input at any chunk size, down to one byte | Time and memory as a distribution over repeated runs |

Speed and memory come second. Measured with `npm run bench` on an Apple M4 laptop, on synthetic
corpora with the same 128 MiB line in each:

| Corpus | Transcripts | Largest line | Time | Peak memory (RSS) | Live heap after GC |
|---|---|---|---|---|---|
| 254 MiB | 2,181 (437 main, 1,744 subagent) | 128 MiB | 0.9 s (297 MiB/s) | 74 MiB | 6.9 MiB |
| 1,114 MiB | 17,481 (3,497 main, 13,984 subagent) | 128 MiB | 8.1 s (137 MiB/s) | 108 MiB | 7.1 MiB |

What the profiler holds is the same at both sizes (the live heap after a full collection), and
the 128 MiB line costs it nothing extra. Peak resident memory is not flat: it rises from 74 to
108 MiB as the corpus grows 4.4 times, because V8 enlarges its heap under the profiler's steady
rate of short-lived allocations. Throughput falls as the file count rises (8 times more files):
the giant line streams fast, and many small files cost more each. Both are measured, not yet
improved; every byte was accounted for in both runs.

## Roadmap

1. **The profiler** where the bytes go: done ([DESIGN.md §2](DESIGN.md#2-parse-stream-never-load-built)).
2. **The event store**, chosen by a registered bake-off: DuckDB, the leading candidate, against
   `node:sqlite` and plain columnar files, decided by measurement ([§3a](DESIGN.md#3a-choosing-the-store-a-bake-off-registered-before-it-runs)).
3. **Lanes and work streams**: subagents linked to the calls that started them, and work across sessions ([§4](DESIGN.md#4-lanes-not-peer-sessions)).
4. **Analysis under a token budget**, with a manifest of exactly what would leave the machine ([§6](DESIGN.md#6-analysis-computed-first-model-second)).
5. **Evidence-based profiles** of how someone works with agents ([§7](DESIGN.md#7-profiles-evidence-reconciled)).
6. **The OS sandbox** (`--sandbox`) ([Local security](DESIGN.md#local-security)).
7. **Other agents' transcript formats** ([§2](DESIGN.md#2-parse-stream-never-load-built)).

## Quick start

```bash
git clone https://github.com/cwolf-systems/rudy.git && cd rudy
npm install            # also builds (the prepare script)

# profile your Claude Code transcripts (defaults to ~/.claude/projects)
node dist/cli/bin.js profile
node dist/cli/bin.js profile ~/some/projects --exclude '*-scratch-*' --top 20
node dist/cli/bin.js profile --json > profile.json   # carries a schemaVersion
node dist/cli/bin.js profile --help

# remove leftover work folders from interrupted runs
node dist/cli/bin.js clean --list
node dist/cli/bin.js clean
```

It reads `<project>/<session>.jsonl` (main sessions) and
`<project>/<session>/subagents/<agent>.jsonl` (subagents); files whose names start with `_` are
skipped. Each file is read up to the size it had when listed, so a session still being written
is profiled as a consistent snapshot; a transcript that vanishes or cannot be read is skipped
and counted. Exit codes: 0 success, 1 failure (including a failed byte check), 2 a command line
that cannot be run.

The report prints totals and file names only, never transcript content (from the benchmark run
above):

```
Where the bytes are                               MiB     all    main  subagent
Conversation (your turns, agent prose)           42.0    3.8%    3.1%      4.2%
Tool output                                       477   42.8%   53.8%     35.4%
Second copy of each tool result                   386   34.7%   27.8%     39.3%
...
If each tool result kept only its head and tail and the copies, media and signatures were dropped: 318 MiB (28.5% of today)
...
Check passed: every byte of the listed file sizes is in exactly one row above
```

As a library (`npm install` from the repository; not published yet):

```ts
import { profileCorpus, renderText, unaccountedBytes } from 'rudy';

const profile = await profileCorpus('/path/to/projects', { top: 5 });
console.log(renderText(profile), unaccountedBytes(profile.all)); // 0 when every byte is placed
```

`src/index.ts` is the whole public API: the profile and its report, the Claude Code attribution
and listing, the scanner, the 64-bit hash set and the network lock.

## How it works

```
src/
  index.ts    the public API
  cli/        the executable and one file per command; process exit hooks
  features/   one folder per capability (today: profile)
  formats/    transcript formats (today: Claude Code: its record model and folder layout)
  lib/        domain-free building blocks: the JSONL scanner, the 64-bit hash set
  runtime/    process-level policy: the network lock, the private work area
  testing/    the synthetic corpus generator (not built into the package)
bench/        the benchmark (not shipped)
test/         tests, with hand-written fixtures in test/fixtures/
```

Imports point down only: `cli → features → formats → lib`; `runtime` is used by `cli`.
Features never import each other, and a folder is imported only through its `index.ts`. The
rules are a test (`test/architecture/layers.test.ts`).

## Stack

TypeScript (ESM, strict) on Node 22, with no runtime dependencies. The source uses only
erasable syntax with `.ts` imports, so Node runs it directly (the tests' child processes do);
`npm run build` compiles it to `dist/`. Vitest for tests. `.npmrc` sets `legacy-peer-deps`
because npm 10 crashes resolving vitest 5's optional peer dependencies.

## Tests

```bash
npm run check   # typecheck, tests, build
npm test        # tests only
npm run bench   # the measurement above, on fresh synthetic corpora (both sizes)
```

- The scanner is checked against `JSON.parse` on random JSON fed in random chunk sizes down to
  one byte, and on damaged input (lines cut mid-string and mid-object, blank lines, random
  bytes) for one event per line and every byte reported exactly once.
- The Claude Code attribution is checked against hand-written records of every shape
  (`test/fixtures/claude-code/`), with the expected bytes per category written by hand, and for
  the same result at any chunking.
- The profile is checked for exact conservation against the files' listed sizes, and the check
  is shown to fail when a dropped string or a double count is planted in the attribution.
- The network lock is checked against live local listeners; the work area by killing and
  crashing child processes; the CLI in-process through `run(argv, io)`.

No test reads a real transcript.

## Security

See [SECURITY.md](SECURITY.md) for what rudy reads and writes and how to report a problem.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
