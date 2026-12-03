import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanAll, createWorkspace, listWork, sweepStale } from '../../src/lib/workspace.js';

const home = (): string => mkdtempSync(join(tmpdir(), 'rudy-home-'));

describe('workspace', () => {
  it('is private to the user and gone once disposed', () => {
    const h = home();
    const ws = createWorkspace(h);
    expect(statSync(ws.dir).mode & 0o777).toBe(0o700);
    writeFileSync(ws.path('copy.jsonl'), 'x');
    expect(listWork(h)).toHaveLength(1);
    expect(listWork(h)[0]!.alive).toBe(true);
    ws.dispose();
    expect(existsSync(ws.dir)).toBe(false);
  });

  it('sweeps the work of runs that are no longer running, and only those', () => {
    const h = home();
    const live = createWorkspace(h);
    const dead = join(h, 'work', 'killed-run');
    mkdirSync(dead, { recursive: true });
    writeFileSync(join(dead, 'OWNER'), JSON.stringify({ pid: 2 ** 31 - 2, startedAt: '2026-01-01T00:00:00Z' }));
    const orphan = join(h, 'work', 'no-owner');
    mkdirSync(orphan, { recursive: true });
    const swept = sweepStale(h).map((w) => w.dir).sort();
    expect(swept).toEqual([dead, orphan].sort());
    expect(existsSync(live.dir)).toBe(true);
    expect(cleanAll(h)).toHaveLength(0); // the live run is kept without --force
    expect(cleanAll(h, true).map((w) => w.dir)).toEqual([live.dir]);
    expect(existsSync(live.dir)).toBe(false);
  });
});
