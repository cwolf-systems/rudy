// rudy profile: where the bytes in a transcript corpus go.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { profileCorpus, renderJson, renderText } from '../features/profile/index.ts';
import { sweepStale } from '../runtime/index.ts';
import type { Io } from './io.ts';

export async function profileCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { json: { type: 'boolean' }, top: { type: 'string' }, exclude: { type: 'string', multiple: true } },
  });
  const root = positionals[0] ?? join(homedir(), '.claude', 'projects');
  const top = values.top === undefined ? 10 : Number(values.top);
  if (!Number.isInteger(top) || top < 0) throw new Error('--top takes a whole number');
  sweepStale();
  const progress = io.interactive && !values.json;
  const profile = await profileCorpus(root, {
    exclude: values.exclude ?? [],
    top,
    ...(progress ? { onFile: (done: number, total: number) => { io.err(`\r${done}/${total} transcripts`); } } : {}),
  });
  if (progress) io.err('\n');
  io.out(`${values.json ? renderJson(profile) : renderText(profile)}\n`);
  return 0;
}
