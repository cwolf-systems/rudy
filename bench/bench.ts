// A measurement, not a test: write a synthetic corpus, then profile it in a fresh process so
// the figures are the profiler's own, not the generator's. The corpus lives in rudy's private
// work area and is removed when the run ends.
//
//   npm run bench -- [MiB of corpus, default 512] [MiB of one oversized line, default 128]

import { execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderText, type CorpusProfile } from '../src/features/profile/index.ts';
import { disposeOnExit } from '../src/cli/index.ts';
import { createWorkspace } from '../src/runtime/index.ts';
import { writeCorpus } from '../src/testing/index.ts';

const targetMiB = Number(process.argv[2] ?? 512);
const giantMiB = Number(process.argv[3] ?? 128);

const ws = disposeOnExit(createWorkspace());
const root = ws.path('corpus');
// about 60 KiB per session at these settings: size the corpus from the target
const sessionsPerProject = Math.max(1, Math.round((targetMiB * 1024) / 60 / 4 / 5));
await writeCorpus(root, { seed: 1, projects: 4, sessionsPerProject, subagentsPerSession: 4, turns: 10, outputWords: 250 });

// one orchestrator-like session whose single tool result is giantMiB long, written in pieces
if (giantMiB > 0) {
  const dir = join(root, '-work-project-giant');
  mkdirSync(dir, { recursive: true });
  const out = createWriteStream(join(dir, 'giant.jsonl'));
  // JSON-escaped text: \" quotes, \\ backslashes and \n newlines, as a real log would carry
  const piece = 'tool output line with \\"quotes\\" and \\\\ backslashes\\n'.repeat(1 << 14);
  out.write('{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"');
  for (let written = 0; written < giantMiB * 1048576; written += piece.length) {
    if (!out.write(piece)) await new Promise<void>((r) => out.once('drain', () => r()));
  }
  out.write('"}]}}\n');
  await new Promise<void>((r) => out.end(() => r()));
}

const cli = join(import.meta.dirname, '..', 'dist', 'cli', 'bin.js');
const json = execFileSync(process.execPath, [cli, 'profile', root, '--json', '--top', '3'], { maxBuffer: 1 << 26 });
const p = JSON.parse(json.toString()) as CorpusProfile;
process.stdout.write(`${renderText(p)}\n`);
ws.dispose();
