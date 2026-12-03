<div align="center">
  <h1>rudy</h1>

  <p><strong>Local-first analytics for high-volume AI agent sessions.</strong></p>
  <p>Built for the way agents are actually used now: orchestrators, parallel lanes, thousands of
  subagent transcripts, sessions hundreds of megabytes long. It runs in bounded memory,
  and <em>nothing it reads leaves your machine.</em></p>

  <br>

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
builds a large string: a 300 MB record costs the same memory as a 1 KB one. Long values become a
length and a hash.

**2 · Know where the bytes are.** Every byte of every record is attributed to one category
(conversation, thinking, tool calls, tool output, errors, result copies, images, structure),
and the totals are checked to add up to the files' sizes.

**3 · Model the work, not the files** *(next)*. A compact event skeleton per session, subagents
linked to the call that started them as lanes, and work streams across sessions from shared
branches, issues and files.

**4 · Spend the model on what matters** *(next)*. Computed signals first; an LLM sees only the
salient moments, under a token budget, with a manifest of exactly what would be sent.

## Local-first by default

rudy runs entirely on your machine. Every command locks the network before it starts: `fetch`,
HTTP and HTTPS requests, raw sockets and DNS lookups all throw, and a test keeps every other
module from importing network APIs at all. Anything rudy writes lives in a private work folder
(`~/.rudy/work/<run>/`, mode 0700) that is removed when the run ends, swept if a run was killed,
and listed or cleared with `rudy clean`. See [DESIGN.md](DESIGN.md#local-security) for the
layers, including running under an OS sandbox.

## Status

The first milestone is the **profiler**: it measures where a corpus's bytes go, which the rest of
the design depends on. The skeleton, lane trees, work streams and analysis are designed
([DESIGN.md](DESIGN.md)) but not built yet.

Measured on a synthetic corpus (`npm run bench`), on an Apple M-series laptop:

| Corpus | Transcripts | Largest line | Time | Peak memory |
|---|---|---|---|---|
| 625 MiB | 8,741 (1,749 main, 6,992 subagent) | 128 MiB | 5.6 s (112 MiB/s) | 102 MiB |

## Quick start

```bash
git clone https://github.com/cwolf-systems/rudy.git && cd rudy
npm install
npm run build

# profile your Claude Code transcripts (defaults to ~/.claude/projects)
node dist/app/cli.js profile
node dist/app/cli.js profile ~/some/projects --exclude '*-scratch-*' --top 20
node dist/app/cli.js profile --json > profile.json

# remove leftover work folders from interrupted runs
node dist/app/cli.js clean --list
node dist/app/cli.js clean
```

The report prints totals and file names only, never transcript content:

```
Where the bytes are                             MiB     all    main  subagent
Conversation (your turns, agent prose)         21.1    3.4%    2.4%      4.2%
Tool output                                     304   48.7%   63.7%     35.4%
Second copy of each tool result                 195   31.2%   22.1%     39.3%
...
If each tool result kept only its head and tail and the copies, images and signatures were dropped: 159 MiB (25.4% of today)
```

## How it works

```
src/
  app/        the CLI and the benchmark: composition only
  features/   one folder per capability (today: profile)
  formats/    transcript formats (today: Claude Code)
  lib/        domain-free building blocks: the JSONL scanner, the 64-bit hash set,
              the egress guard, the private work area
  testing/    the synthetic corpus generator, shared by tests and the benchmark
```

Imports point down only: `app → features → formats → lib`. Features never import each other;
they meet in `app`. The rule is a test (`test/architecture/layers.test.ts`).

## Stack

TypeScript (ESM, strict) on Node 22, with no runtime dependencies. Vitest for tests.

## Tests

```bash
npm run check   # typecheck, tests, build
npm test        # tests only
npm run bench   # the measurement above, on a fresh synthetic corpus
```

The scanner is checked against `JSON.parse` on random JSON fed in random chunk sizes down to one
byte; the Claude Code attribution against an independent reference implementation, record by
record; and the profile for exact byte conservation. No test reads a real transcript.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
