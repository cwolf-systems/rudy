// rudy's command line. Every command runs offline: the network is locked before anything else.

import { lockNetwork, RUDY_HOME } from '../runtime/index.ts';
import { cleanCommand } from './clean.ts';
import type { Io } from './io.ts';
import { profileCommand } from './profile.ts';

export const HELP = `rudy: local-first analytics for high-volume AI agent sessions

Usage:
  rudy profile [dir] [--json] [--top N] [--exclude GLOB ...]
      Where the bytes in your transcripts go, by category. Prints totals and file names only.
      dir defaults to ~/.claude/projects. --exclude skips project folders matching GLOB (* wildcard).
  rudy clean [--list] [--force]
      Remove rudy's leftover work folders (${RUDY_HOME}/work). --list shows them without removing;
      --force also removes those of runs still running.

Nothing rudy reads or computes leaves this machine.`;

/** Runs one command and returns its exit code. */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  lockNetwork();
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'profile':
        return await profileCommand(rest, io);
      case 'clean':
        return cleanCommand(rest, io);
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        io.out(`${HELP}\n`);
        return 0;
      default:
        io.err(`rudy: unknown command "${command}"\n\n${HELP}\n`);
        return 2;
    }
  } catch (err) {
    io.err(`rudy: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
