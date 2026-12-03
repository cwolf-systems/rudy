// A run's work folder is gone however its process ends: interrupted, terminated, or crashed.
// One killed outright cannot clean up; the next run sweeps its folder instead.

import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createWorkspace } from '../../src/runtime/index.ts';

const CHILD = resolve(import.meta.dirname, '../support/workspace-child.ts');

/** Starts the child, waits for its work folder, does `then` to it, and resolves with its exit. */
function runChild(mode: string, then: (pid: number) => void): Promise<{ dir: string; code: number | null; signal: string | null; stderr: string }> {
  const home = mkdtempSync(join(tmpdir(), 'rudy-home-'));
  const child = spawn(process.execPath, [CHILD, home, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', stderr = '', dir = '';
  child.stdout.on('data', (b: Buffer) => {
    out += b.toString();
    if (!dir && out.includes('\n')) {
      dir = out.split('\n')[0]!;
      expect(readFileSync(join(dir, 'spill.bin'), 'utf8')).toBe('intermediate data');
      then(child.pid!);
    }
  });
  child.stderr.on('data', (b: Buffer) => { stderr += b.toString(); });
  return new Promise((r) => child.on('exit', (code, signal) => r({ dir, code, signal, stderr })));
}

describe('a run killed or crashed leaves no work folder behind', () => {
  it('on SIGINT', async () => {
    const r = await runChild('wait', (pid) => process.kill(pid, 'SIGINT'));
    expect(r.code).toBe(130);
    expect(existsSync(r.dir)).toBe(false);
  });

  it('on SIGTERM', async () => {
    const r = await runChild('wait', (pid) => process.kill(pid, 'SIGTERM'));
    expect(r.code).toBe(143);
    expect(existsSync(r.dir)).toBe(false);
  });

  it('on an uncaught exception', async () => {
    const r = await runChild('throw', () => {});
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('a planted crash');
    expect(existsSync(r.dir)).toBe(false);
  });

  it('on an unhandled rejection', async () => {
    const r = await runChild('reject', () => {});
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('a planted rejection');
    expect(existsSync(r.dir)).toBe(false);
  });

  it('and after kill -9, the next run sweeps it', async () => {
    const r = await runChild('wait', (pid) => process.kill(pid, 'SIGKILL'));
    expect(r.signal).toBe('SIGKILL');
    expect(existsSync(r.dir)).toBe(true);
    const home = resolve(r.dir, '../..');
    using next = createWorkspace(home);
    expect(existsSync(r.dir)).toBe(false);
    expect(existsSync(next.dir)).toBe(true);
  });
});
