#!/usr/bin/env node
// The rudy executable: runs one command against the process's own streams.

import { RUDY_HOME } from '../runtime/index.ts';
import { run } from './index.ts';

process.exitCode = await run(process.argv.slice(2), {
  out: (text) => { process.stdout.write(text); },
  err: (text) => { process.stderr.write(text); },
  interactive: process.stderr.isTTY === true,
  home: RUDY_HOME,
});
