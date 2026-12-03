// rudy's command line. Every command runs offline: the network is locked before anything else.
//
// Exit codes: 0 success, 1 failure (including a profile whose bytes do not add up), 2 a command
// line that cannot be run as written.

import { lockNetwork } from '../runtime/index.ts';
import { CLEAN_HELP, cleanCommand } from './clean.ts';
import { UsageError, type Io } from './io.ts';
import { PROFILE_HELP, profileCommand } from './profile.ts';
import { version } from './version.ts';

export const HELP = `rudy: local-first analytics for high-volume AI agent sessions

Usage:
  ${PROFILE_HELP.replaceAll('\n', '\n  ')}

  ${CLEAN_HELP.replaceAll('\n', '\n  ')}

  rudy --version

Nothing rudy reads or computes leaves this machine.`;

const isUsage = (e: unknown): boolean =>
  e instanceof UsageError || String((e as { code?: unknown }).code ?? '').startsWith('ERR_PARSE_ARGS');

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
      case '--version':
      case '-v':
      case 'version':
        io.out(`${version()}\n`);
        return 0;
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        io.out(`${HELP}\n`);
        return 0;
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isUsage(err)) {
      io.err(`rudy: ${message}\nRun "rudy help" for usage.\n`);
      return 2;
    }
    io.err(`rudy: ${message}\n`);
    return 1;
  }
}
