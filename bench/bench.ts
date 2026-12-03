// A measurement, not a test: write a synthetic corpus, then profile it in a fresh process so
// the figures are the profiler's own, not the generator's. It runs at each corpus size given,
// with the same oversized line in each, so peak memory can be compared across sizes. The corpus
// lives in rudy's private work area and is removed when the run ends. Not shipped; run with
// `npm run bench` (it builds first, and measures the built CLI).
//
//   npm run bench -- [MiB of corpus ...] [--giant MiB of one oversized line]
//   defaults: 128 and 1024 MiB of corpus, a 128 MiB line
//
// The child process measures itself: peak memory is its OS-reported maximum resident set size
// (process.resourceUsage().maxRSS), not a sample. A second child profiles the same corpus through
// the library and reports the heap still in use after a full garbage collection: what the
// profiler holds, apart from the room V8 gives its heap under a high allocation rate.

import { execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { disposeOnExit } from '../src/cli/index.ts';
import { renderText, type CorpusProfile } from '../src/features/profile/index.ts';
import { createWorkspace } from '../src/runtime/index.ts';
import { writeCorpus } from '../src/testing/index.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { giant: { type: 'string', default: '128' } } });
const sizes = (positionals.length > 0 ? positionals : ['128', '1024']).map(Number);
const giantMiB = Number(values.giant);
const dist = join(import.meta.dirname, '..', 'dist');
const cli = join(dist, 'cli', 'bin.js');
const MiB = 1048576;

/** The heap in use after a full collection, once a profile of `root` has finished. */
function liveHeapMiB(root: string): number {
  const probe = `const { profileCorpus } = await import(${JSON.stringify(join(dist, 'index.js'))});
    const profile = await profileCorpus(${JSON.stringify(root)}); // kept: the result counts too
    globalThis.gc(); globalThis.gc();
    process.stdout.write(String(process.memoryUsage().heapUsed));`;
  const out = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', probe]);
  return Number(out.toString()) / MiB;
}

async function writeGiant(root: string): Promise<void> {
  // one orchestrator-like session whose single tool result is giantMiB long, written in pieces
  const dir = join(root, '-work-project-giant');
  mkdirSync(dir, { recursive: true });
  const out = createWriteStream(join(dir, 'giant.jsonl'));
  // JSON-escaped text: \" quotes, \\ backslashes and \n newlines, as a real log would carry
  const piece = 'tool output line with \\"quotes\\" and \\\\ backslashes\\n'.repeat(1 << 14);
  out.write('{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"');
  for (let written = 0; written < giantMiB * MiB; written += piece.length) {
    if (!out.write(piece)) await new Promise<void>((r) => out.once('drain', () => r()));
  }
  out.write('"}]}}\n');
  await new Promise<void>((r) => out.end(() => r()));
}

const ws = disposeOnExit(createWorkspace());
const rows: string[] = [];
let last: CorpusProfile | undefined;
for (const targetMiB of sizes) {
  const root = ws.path(`corpus-${targetMiB}`);
  // about 60 KiB per session at these settings: size the corpus from the target
  const sessionsPerProject = Math.max(1, Math.round((targetMiB * 1024) / 60 / 4 / 5));
  await writeCorpus(root, { seed: 1, projects: 4, sessionsPerProject, subagentsPerSession: 4, turns: 10, outputWords: 250 });
  if (giantMiB > 0) await writeGiant(root);
  const json = execFileSync(process.execPath, [cli, 'profile', root, '--json', '--top', '3'], { maxBuffer: 1 << 26 });
  const p = JSON.parse(json.toString()) as CorpusProfile & { unaccountedBytes: number };
  const largestLine = Math.max(...p.largest.map((f) => f.largestRecord));
  const live = liveHeapMiB(root);
  rows.push(`| ${(p.all.bytes / MiB).toFixed(0)} MiB | ${p.all.files.toLocaleString('en-US')} (${p.main.files.toLocaleString('en-US')} main, ${p.subagent.files.toLocaleString('en-US')} subagent) | ${(largestLine / MiB).toFixed(0)} MiB | ${p.seconds.toFixed(1)} s (${(p.all.bytes / MiB / p.seconds).toFixed(0)} MiB/s) | ${p.peakRssMiB} MiB | ${live.toFixed(1)} MiB | ${p.unaccountedBytes} |`);
  last = p;
  rmSync(root, { recursive: true, force: true });
}

if (last) process.stdout.write(`${renderText(last)}\n\n`);
process.stdout.write(`| Corpus | Transcripts | Largest line | Time | Peak memory (RSS) | Live heap after GC | Unaccounted bytes |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n`);
ws.dispose();
