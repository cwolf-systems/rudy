// rudy's own working area: everything it writes (copies, spill files, indexes) lives under one
// private folder per run, and none of it outlives the run.
//
//   ~/.rudy/work/<run id>/   mode 0700, with an OWNER file recording the pid and start time
//
// A run's folder is removed when the run exits, is interrupted or crashes. A run killed outright
// (out of memory, kill -9) cannot clean up after itself, so every start sweeps folders whose
// owner process is gone. `rudy clean` lists or removes everything that remains.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const RUDY_HOME = process.env.RUDY_HOME ?? join(homedir(), '.rudy');
const WORK = 'work';
const OWNER = 'OWNER';

export interface Workspace {
  dir: string;
  /** A private path inside the run's folder. */
  path(name: string): string;
  /** Remove the folder now (also done automatically at exit). */
  dispose(): void;
}

export interface WorkEntry {
  dir: string;
  pid: number | undefined;
  startedAt: string | undefined;
  alive: boolean;
  bytes: number;
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

function sizeOf(dir: string): number {
  let total = 0;
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) total += statSync(join(e.parentPath, e.name)).size;
  }
  return total;
}

export function listWork(home = RUDY_HOME): WorkEntry[] {
  const root = join(home, WORK);
  let names: string[];
  try { names = readdirSync(root); } catch { return []; }
  return names.map((name) => {
    const dir = join(root, name);
    let pid: number | undefined, startedAt: string | undefined;
    try { ({ pid, startedAt } = JSON.parse(readFileSync(join(dir, OWNER), 'utf8')) as { pid: number; startedAt: string }); } catch { /* no owner file: orphaned */ }
    return { dir, pid, startedAt, alive: pid !== undefined && isAlive(pid), bytes: sizeOf(dir) };
  });
}

/** Remove the work of runs that are no longer running. Returns what was removed. */
export function sweepStale(home = RUDY_HOME): WorkEntry[] {
  const stale = listWork(home).filter((w) => !w.alive);
  for (const w of stale) rmSync(w.dir, { recursive: true, force: true });
  return stale;
}

/** Remove every work folder, including those of running runs if `force` is set. */
export function cleanAll(home = RUDY_HOME, force = false): WorkEntry[] {
  const targets = listWork(home).filter((w) => force || !w.alive);
  for (const w of targets) rmSync(w.dir, { recursive: true, force: true });
  return targets;
}

const disposers = new Set<() => void>();
let hooked = false;

function hookExit(): void {
  if (hooked) return;
  hooked = true;
  const runAll = (): void => { for (const d of disposers) d(); };
  process.on('exit', runAll);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => { runAll(); process.exit(128 + (sig === 'SIGINT' ? 2 : sig === 'SIGTERM' ? 15 : 1)); });
  }
  process.on('uncaughtException', (err) => { runAll(); console.error(err); process.exit(1); });
}

export function createWorkspace(home = RUDY_HOME): Workspace {
  sweepStale(home);
  const dir = join(home, WORK, `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, OWNER), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    rmSync(dir, { recursive: true, force: true });
    disposers.delete(dispose);
  };
  disposers.add(dispose);
  hookExit();
  return { dir, path: (name) => join(dir, name), dispose };
}
