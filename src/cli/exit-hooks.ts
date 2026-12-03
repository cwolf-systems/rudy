// Process-level cleanup belongs to the program, not the library: a workspace is disposed by its
// owner (dispose() or `using`), and the CLI also disposes what it registers here when the process
// exits, is interrupted (SIGINT, SIGTERM, SIGHUP) or crashes (an uncaught exception or rejection).

const live = new Set<Disposable>();
let hooked = false;

function disposeAll(): void {
  for (const r of live) {
    try { r[Symbol.dispose](); } catch { /* keep going: the others still need removing */ }
  }
  live.clear();
}

function hook(): void {
  if (hooked) return;
  hooked = true;
  process.on('exit', disposeAll);
  for (const [sig, n] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]] as const) {
    process.on(sig, () => { disposeAll(); process.exit(128 + n); });
  }
  const crash = (err: unknown): void => {
    disposeAll();
    process.stderr.write(`rudy: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
}

/** Dispose `resource` when the process ends, however it ends. Returns it. */
export function disposeOnExit<T extends Disposable>(resource: T): T {
  hook();
  live.add(resource);
  return resource;
}
