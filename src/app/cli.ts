#!/usr/bin/env node
// rudy's command line. Every command runs offline: the network is locked before anything else.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { profileCorpus, renderJson, renderText } from '../features/profile/index.js';
import { cleanAll, listWork, lockNetwork, RUDY_HOME, sweepStale } from '../lib/index.js';

const HELP = `rudy: local-first analytics for high-volume AI agent sessions

Usage:
  rudy profile [dir] [--json] [--top N] [--exclude GLOB ...]
      Where the bytes in your transcripts go, by category. Prints totals and file names only.
      dir defaults to ~/.claude/projects. --exclude skips project folders matching GLOB (* wildcard).
  rudy clean [--list] [--force]
      Remove rudy's leftover work folders (${RUDY_HOME}/work). --list shows them without removing;
      --force also removes those of runs still running.

Nothing rudy reads or computes leaves this machine.`;

async function main(argv: string[]): Promise<number> {
  lockNetwork();
  const [command, ...rest] = argv;
  switch (command) {
    case 'profile': {
      const { values, positionals } = parseArgs({
        args: rest, allowPositionals: true,
        options: { json: { type: 'boolean' }, top: { type: 'string' }, exclude: { type: 'string', multiple: true } },
      });
      const root = positionals[0] ?? join(homedir(), '.claude', 'projects');
      const top = values.top === undefined ? 10 : Number(values.top);
      if (!Number.isInteger(top) || top < 0) throw new Error('--top takes a whole number');
      sweepStale();
      const tty = process.stderr.isTTY && !values.json;
      const profile = await profileCorpus(root, {
        exclude: values.exclude ?? [],
        top,
        ...(tty ? { onFile: (done: number, total: number) => { process.stderr.write(`\r${done}/${total} transcripts`); } } : {}),
      });
      if (tty) process.stderr.write('\n');
      process.stdout.write(`${values.json ? renderJson(profile) : renderText(profile)}\n`);
      return 0;
    }
    case 'clean': {
      const { values } = parseArgs({ args: rest, options: { list: { type: 'boolean' }, force: { type: 'boolean' } } });
      const entries = values.list ? listWork() : cleanAll(RUDY_HOME, values.force ?? false);
      for (const w of entries) {
        process.stdout.write(`${values.list ? (w.alive ? 'running ' : 'stale   ') : 'removed '}${(w.bytes / 1048576).toFixed(1).padStart(8)} MiB  ${w.dir}\n`);
      }
      if (entries.length === 0) process.stdout.write('nothing to clean\n');
      return 0;
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(`${HELP}\n`);
      return 0;
    default:
      process.stderr.write(`rudy: unknown command "${command}"\n\n${HELP}\n`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err: unknown) => { process.stderr.write(`rudy: ${err instanceof Error ? err.message : String(err)}\n`); process.exitCode = 1; },
);
