import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run, type Io } from '../../src/cli/index.ts';
import { ClaudeCodeRecords } from '../../src/formats/claude-code/index.ts';
import { createWorkspace } from '../../src/runtime/index.ts';

const FIXTURES = resolve(import.meta.dirname, '../fixtures/claude-code');
const PACKAGE = resolve(import.meta.dirname, '../../package.json');

async function cli(argv: string[], home = mkdtempSync(join(tmpdir(), 'rudy-home-'))): Promise<{ code: number; out: string; err: string }> {
  let out = '', err = '';
  const io: Io = { out: (t) => { out += t; }, err: (t) => { err += t; }, interactive: false, home };
  const code = await run(argv, io);
  return { code, out, err };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('rudy', () => {
  it('prints help and its version', async () => {
    for (const argv of [[], ['help'], ['--help']]) {
      const r = await cli(argv);
      expect(r.code).toBe(0);
      expect(r.out).toContain('rudy profile [dir]');
      expect(r.out).toContain('rudy clean');
    }
    const v = await cli(['--version']);
    expect(v).toEqual({ code: 0, out: `${(JSON.parse(readFileSync(PACKAGE, 'utf8')) as { version: string }).version}\n`, err: '' });
    expect((await cli(['profile', '--help'])).out).toContain('--exclude');
    expect((await cli(['clean', '-h'])).out).toContain('--force');
  });

  it('exits 2 on a command line it cannot run, and says how to get help', async () => {
    for (const argv of [['frobnicate'], ['profile', '--bogus'], ['profile', FIXTURES, '--top', 'x'], ['profile', '--top', '-1'], ['profile', 'a', 'b'], ['clean', 'extra']]) {
      const r = await cli(argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.err).toContain('rudy help');
      expect(r.out).toBe('');
    }
  });

  it('exits 1 with a plain message for a folder that does not exist', async () => {
    const r = await cli(['profile', '/nonexistent/rudy-cli-test']);
    expect(r.code).toBe(1);
    expect(r.err).toBe('rudy: no such folder: /nonexistent/rudy-cli-test\n');
  });

  it('profiles a folder as text, or as JSON with a schema version', async () => {
    const text = await cli(['profile', FIXTURES]);
    expect(text.code).toBe(0);
    expect(text.out).toContain('Check passed');
    const json = await cli(['profile', FIXTURES, '--json', '--top', '3']);
    expect(json.code).toBe(0);
    const p = JSON.parse(json.out) as { schemaVersion: number; unaccountedBytes: number; all: { files: number }; largest: unknown[] };
    expect(p.schemaVersion).toBe(1);
    expect(p.unaccountedBytes).toBe(0);
    expect(p.all.files).toBe(11);
    expect(p.largest).toHaveLength(3);
  });

  it('exits 1 when the bytes do not add up', async () => {
    const real = ClaudeCodeRecords.prototype.string;
    vi.spyOn(ClaudeCodeRecords.prototype, 'string').mockImplementation(function (this: ClaudeCodeRecords, bytes, text, hash) {
      if (bytes !== 117) real.call(this, bytes, text, hash); // a planted bug: the system message is lost
    });
    const r = await cli(['profile', FIXTURES]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('CHECK FAILED: 117 bytes');
  });

  it('lists and removes the work of runs that are gone, and keeps the rest', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rudy-home-'));
    using live = createWorkspace(home);
    const again = createWorkspace(home); // then made to look like the folder of a run that was killed
    writeFileSync(join(again.dir, 'OWNER'), JSON.stringify({ tool: 'rudy', pid: 2 ** 31 - 2, startedAt: '2026-01-01T00:00:00Z' }));

    const list = await cli(['clean', '--list'], home);
    expect(list.code).toBe(0);
    expect(list.out).toMatch(new RegExp(`stale .* ${again.dir}`));
    expect(list.out).toMatch(new RegExp(`running .* ${live.dir}`));
    const clean = await cli(['clean'], home);
    expect(clean.out).toMatch(new RegExp(`removed .* ${again.dir}`));
    expect(existsSync(again.dir)).toBe(false);
    expect(existsSync(live.dir)).toBe(true);
    expect((await cli(['clean'], home)).out).toContain('nothing to clean');
  });
});
