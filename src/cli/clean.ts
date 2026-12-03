// rudy clean: list or remove the work folders of runs that did not clean up after themselves.

import { parseArgs } from 'node:util';
import { cleanAll, listWork, RUDY_HOME } from '../runtime/index.ts';
import type { Io } from './io.ts';

export function cleanCommand(args: string[], io: Io): number {
  const { values } = parseArgs({ args, options: { list: { type: 'boolean' }, force: { type: 'boolean' } } });
  const entries = values.list ? listWork() : cleanAll(RUDY_HOME, values.force ?? false);
  for (const w of entries) {
    io.out(`${values.list ? (w.alive ? 'running ' : 'stale   ') : 'removed '}${(w.bytes / 1048576).toFixed(1).padStart(8)} MiB  ${w.dir}\n`);
  }
  if (entries.length === 0) io.out('nothing to clean\n');
  return 0;
}
