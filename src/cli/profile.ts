// rudy profile: where the bytes in a transcript corpus go.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { profileCorpus, renderJson, renderText, unaccountedBytes } from '../features/profile/index.ts';
import { sweepStale } from '../runtime/index.ts';
import { UsageError, type Io } from './io.ts';

export const PROFILE_HELP = `rudy profile [dir] [--json] [--top N] [--exclude GLOB ...]
    Where the bytes in your transcripts go, by category. Prints totals and file names only.
    dir         a Claude Code projects folder (default ~/.claude/projects)
    --json      the profile as JSON (with a schemaVersion) instead of text
    --top N     how many of the largest transcripts to list (default 10)
    --exclude   skip project folders matching GLOB (* wildcard); repeatable
    Exits 1 if the bytes do not add up (a bug in rudy, reported as CHECK FAILED).`;

export async function profileCommand(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { json: { type: 'boolean' }, top: { type: 'string' }, exclude: { type: 'string', multiple: true }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) { io.out(`${PROFILE_HELP}\n`); return 0; }
  if (positionals.length > 1) throw new UsageError('profile takes one folder');
  const root = positionals[0] ?? join(homedir(), '.claude', 'projects');
  const top = values.top === undefined ? 10 : Number(values.top);
  if (!/^\d+$/.test(values.top ?? '0') || !Number.isSafeInteger(top)) throw new UsageError('--top takes a whole number');
  sweepStale(io.home);
  const progress = io.interactive && !values.json;
  const profile = await profileCorpus(root, {
    exclude: values.exclude ?? [],
    top,
    ...(progress ? { onFile: (done: number, total: number) => { io.err(`\r${done}/${total} transcripts`); } } : {}),
  });
  if (progress) io.err('\n');
  io.out(`${values.json ? renderJson(profile) : renderText(profile)}\n`);
  return unaccountedBytes(profile.all) === 0 ? 0 : 1;
}
