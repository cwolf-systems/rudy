import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GRACE_MS, cleanAll, createWorkspace, listWork, sweepStale } from '../../src/runtime/index.ts';

const home = (): string => mkdtempSync(join(tmpdir(), 'rudy-home-'));
const DEAD_PID = 2 ** 31 - 2;
const owner = (pid: number): string => JSON.stringify({ tool: 'rudy', pid, startedAt: '2026-01-01T00:00:00Z' });
const age = (dir: string, ms: number): void => { const t = (Date.now() - ms) / 1000; utimesSync(dir, t, t); };

describe('workspace', () => {
  it('is private to the user and gone once disposed, or at the end of a using block', () => {
    const h = home();
    const ws = createWorkspace(h);
    expect(statSync(ws.dir).mode & 0o777).toBe(0o700);
    writeFileSync(ws.path('copy.jsonl'), 'x');
    expect(listWork(h)).toHaveLength(1);
    expect(listWork(h)[0]!.alive).toBe(true);
    ws.dispose();
    expect(existsSync(ws.dir)).toBe(false);

    let dir = '';
    {
      using scoped = createWorkspace(h);
      dir = scoped.dir;
      expect(existsSync(dir)).toBe(true);
    }
    expect(existsSync(dir)).toBe(false);
  });

  it('never shows a run folder without its owner record', () => {
    const h = home();
    using ws = createWorkspace(h);
    const names = readdirSync(join(h, 'work'));
    expect(names.filter((n) => n.startsWith('.partial-'))).toEqual([]);
    expect(existsSync(join(ws.dir, 'OWNER'))).toBe(true);
  });

  it('sweeps the work of runs that are gone, and nothing it does not own', () => {
    const h = home();
    using live = createWorkspace(h);
    const work = join(h, 'work');
    const mk = (name: string, ownerJson?: string): string => {
      const d = join(work, name);
      mkdirSync(d);
      if (ownerJson !== undefined) writeFileSync(join(d, 'OWNER'), ownerJson);
      return d;
    };
    const dead = mk('m0abc12-0badc0de', owner(DEAD_PID)); // a killed run
    const oldOrphan = mk('m0abc13-0badc0df'); // no owner, past the grace period
    age(oldOrphan, GRACE_MS + 60_000);
    const youngOrphan = mk('.partial-m0abc14-0badc0e0'); // being created by another run right now
    const userFolder = mk('photos', owner(DEAD_PID)); // not a run id: never rudy's
    const forged = mk('m0abc15-0badc0e1', JSON.stringify({ pid: DEAD_PID, startedAt: 'x' })); // an OWNER not written by rudy
    const oldForged = mk('m0abc16-0badc0e2', '{}');
    age(oldForged, GRACE_MS + 60_000);

    const swept = sweepStale(h).map((w) => w.dir).sort();
    expect(swept).toEqual([dead, oldOrphan, oldForged].sort());
    for (const kept of [live.dir, youngOrphan, userFolder, forged]) expect(existsSync(kept)).toBe(true);
    expect(cleanAll(h)).toHaveLength(0); // the live run is kept without --force
    expect(cleanAll(h, true).map((w) => w.dir)).toEqual([live.dir]);
    expect(existsSync(live.dir)).toBe(false);
  });

  it('touches nothing when RUDY_HOME points at a folder rudy did not make', () => {
    const h = home();
    const theirs = join(h, 'work', 'm0abc12-0badc0de');
    mkdirSync(theirs, { recursive: true });
    writeFileSync(join(theirs, 'OWNER'), owner(DEAD_PID));
    age(theirs, GRACE_MS + 60_000);
    expect(listWork(h)).toEqual([]);
    expect(sweepStale(h)).toEqual([]);
    expect(cleanAll(h, true)).toEqual([]);
    expect(() => createWorkspace(h)).toThrow(/was not made by rudy/);
    expect(existsSync(theirs)).toBe(true);
  });
});
