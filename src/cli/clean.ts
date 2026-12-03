// rudy clean: list or remove the work folders of runs that did not clean up after themselves.

import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { cleanAll, listWork } from '../runtime/index.ts';
import { UsageError, type Io } from './io.ts';

export const CLEAN_HELP = `rudy clean [--list] [--force]
    Remove the work folders of rudy runs that are no longer running ($RUDY_HOME/work, default
    ~/.rudy/work). Only folders rudy made and recorded as its own are touched.
    --list      show them without removing anything
    --force     also remove those of runs still running`;

export function cleanCommand(args: string[], io: Io): number {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { list: { type: 'boolean' }, force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) { io.out(`${CLEAN_HELP}\n`); return 0; }
  if (positionals.length > 0) throw new UsageError('clean takes no arguments');
  const entries = values.list ? listWork(io.home) : cleanAll(io.home, values.force ?? false);
  for (const w of entries) {
    io.out(`${values.list ? (w.alive ? 'running ' : 'stale   ') : 'removed '}${(w.bytes / 1048576).toFixed(1).padStart(8)} MiB  ${w.dir}\n`);
  }
  if (entries.length === 0) io.out(`nothing to clean in ${join(io.home, 'work')}\n`);
  return 0;
}
