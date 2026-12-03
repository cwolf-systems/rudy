// rudy's own working area: everything it writes (copies, spill files, indexes) lives under one
// private folder per run, and none of it outlives the run.
//
//   $RUDY_HOME/work/                 RUDY_HOME defaults to ~/.rudy; the folder holds a
//                                    .rudy-work marker, and rudy touches nothing in a work
//                                    folder without one
//   $RUDY_HOME/work/<run id>/        mode 0700, with an OWNER record (tool, pid, start time)
//
// A run's folder is made under a temporary name, given its OWNER record, and only then renamed
// into place, so no run folder is ever visible without its owner. dispose() (or `using`) removes
// it; the CLI also disposes on exit, on a signal and on a crash. A run killed outright (out of
// memory, kill -9) cannot clean up after itself, so every start sweeps the folders of runs whose
// process is gone. Sweeping and `rudy clean` remove only folders whose names have the run-id
// form and that hold a valid OWNER record, or, without one, that are older than GRACE_MS.

import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const RUDY_HOME = process.env.RUDY_HOME ?? join(homedir(), '.rudy');
const WORK = 'work';
const OWNER = 'OWNER';
const MARKER = '.rudy-work';
const RUN_ID = /^[0-9a-z]{6,12}-[0-9a-f]{8}$/;
const PARTIAL = /^\.partial-[0-9a-z]{6,12}-[0-9a-f]{8}$/;
/** How old an owner-less folder of the run-id form must be before a sweep may remove it. */
export const GRACE_MS = 10 * 60_000;

export interface Workspace extends Disposable {
  dir: string;
  /** A private path inside the run's folder. */
  path(name: string): string;
  /** Remove the folder now. Safe to call more than once. */
  dispose(): void;
}

export interface WorkEntry {
  dir: string;
  pid: number | undefined;
  startedAt: string | undefined;
  alive: boolean;
  bytes: number;
}

interface Owner { tool: 'rudy'; pid: number; startedAt: string }

function readOwner(dir: string): Owner | undefined {
  try {
    const o = JSON.parse(readFileSync(join(dir, OWNER), 'utf8')) as Partial<Owner>;
    if (o.tool === 'rudy' && Number.isInteger(o.pid) && o.pid! > 0 && typeof o.startedAt === 'string') return o as Owner;
  } catch { /* missing or unreadable: no owner */ }
  return undefined;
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

/** Whether rudy made this work folder (it holds the marker). */
function isOurs(root: string): boolean {
  try { return lstatSync(join(root, MARKER)).isFile(); } catch { return false; }
}

/** The run folders under $RUDY_HOME/work that rudy may manage; an owner-less one only past the grace period. */
export function listWork(home = RUDY_HOME, now = Date.now()): WorkEntry[] {
  const root = join(home, WORK);
  if (!isOurs(root)) return [];
  const out: WorkEntry[] = [];
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !(RUN_ID.test(e.name) || PARTIAL.test(e.name))) continue; // symlinks are not directories here
    const dir = join(root, e.name);
    const owner = readOwner(dir);
    if (!owner && now - lstatSync(dir).mtimeMs < GRACE_MS) continue; // may be a run being created
    out.push({ dir, pid: owner?.pid, startedAt: owner?.startedAt, alive: owner !== undefined && isAlive(owner.pid), bytes: sizeOf(dir) });
  }
  return out;
}

/** Remove the work of runs that are no longer running. Returns what was removed. */
export function sweepStale(home = RUDY_HOME): WorkEntry[] {
  const stale = listWork(home).filter((w) => !w.alive);
  for (const w of stale) rmSync(w.dir, { recursive: true, force: true });
  return stale;
}

/** Remove every run folder rudy may manage, including those of running runs if `force` is set. */
export function cleanAll(home = RUDY_HOME, force = false): WorkEntry[] {
  const targets = listWork(home).filter((w) => force || !w.alive);
  for (const w of targets) rmSync(w.dir, { recursive: true, force: true });
  return targets;
}

function workRoot(home: string): string {
  const root = join(home, WORK);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!isOurs(root)) {
    if (readdirSync(root).length > 0) {
      throw new Error(`${root} exists and was not made by rudy; point RUDY_HOME at a folder of rudy's own`);
    }
    writeFileSync(join(root, MARKER), 'rudy work folder: each subfolder is one run\'s private, temporary files\n', { mode: 0o600 });
  }
  return root;
}

export function createWorkspace(home = RUDY_HOME): Workspace {
  const root = workRoot(home);
  sweepStale(home);
  const id = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const partial = join(root, `.partial-${id}`);
  mkdirSync(partial, { mode: 0o700 });
  const owner: Owner = { tool: 'rudy', pid: process.pid, startedAt: new Date().toISOString() };
  writeFileSync(join(partial, OWNER), JSON.stringify(owner), { mode: 0o600 });
  const dir = join(root, id);
  renameSync(partial, dir);
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, path: (name) => join(dir, name), dispose, [Symbol.dispose]: dispose };
}
