// A process that makes a workspace the way the CLI does, prints its folder, and then waits to
// be interrupted, or crashes, or is killed outright, as the test asks.
//
//   node test/support/workspace-child.ts <rudy home> wait|throw|reject

import { writeFileSync } from 'node:fs';
import { disposeOnExit } from '../../src/cli/index.ts';
import { createWorkspace } from '../../src/runtime/index.ts';

const [home, mode] = process.argv.slice(2);
const ws = disposeOnExit(createWorkspace(home));
writeFileSync(ws.path('spill.bin'), 'intermediate data');
process.stdout.write(`${ws.dir}\n`);
if (mode === 'throw') setTimeout(() => { throw new Error('a planted crash'); }, 50);
else if (mode === 'reject') setTimeout(() => { void Promise.reject(new Error('a planted rejection')); }, 50);
else setInterval(() => {}, 1000); // until a signal arrives
