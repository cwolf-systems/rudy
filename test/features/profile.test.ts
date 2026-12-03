import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AttributionError, condensedBytes, profileCorpus, renderJson, renderText, unaccountedBytes, type CorpusProfile, type Totals,
} from '../../src/features/profile/index.ts';
import { ClaudeCodeRecords, listTranscripts } from '../../src/formats/claude-code/index.ts';
import { writeCorpus } from '../../src/testing/index.ts';

let root: string;
let written: number;
let profile: CorpusProfile;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'rudy-corpus-'));
  written = await writeCorpus(root, { seed: 5, projects: 3, sessionsPerProject: 4, subagentsPerSession: 3, turns: 12, outputWords: 400 });
  // a transcript with a marker that must never appear in a report, and files rudy must ignore
  writeFileSync(join(root, '-work-project-0', 'secret.jsonl'), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'TOP-SECRET-MARKER' } })}\n`);
  writeFileSync(join(root, '-work-project-0', '_index.jsonl'), '{"ignored":true}\n');
  writeFileSync(join(root, '-work-project-0', 'notes.txt'), 'not a transcript');
  profile = await profileCorpus(root, { top: 5 });
});

afterEach(() => { vi.restoreAllMocks(); });

const sumOfParts = (t: Totals): number =>
  Object.values(t.tally).reduce((s, v) => s + v, 0) + t.malformedBytes + t.partialTailBytes;

/** A corpus of one project holding the given transcripts. */
function corpus(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rudy-small-'));
  mkdirSync(join(dir, '-p'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, '-p', name), body);
  return dir;
}

describe('profileCorpus', () => {
  it('reads every transcript, main and subagent, and nothing else', async () => {
    const { files } = await listTranscripts(root);
    expect(profile.all.files).toBe(3 * 4 + 3 * 4 * 3 + 1);
    expect(profile.main.files).toBe(3 * 4 + 1);
    expect(profile.subagent.files).toBe(3 * 4 * 3);
    expect(profile.all.bytes).toBe(files.reduce((s, f) => s + f.bytes, 0));
    expect(profile.all.bytes).toBeGreaterThan(written);
  });

  it('places every byte of the listed sizes in exactly one row, and says so', () => {
    for (const t of [profile.all, profile.main, profile.subagent]) {
      expect(sumOfParts(t)).toBe(t.bytes);
      expect(unaccountedBytes(t)).toBe(0);
    }
    expect(profile.all.malformedLines).toBe(0);
    expect(renderText(profile)).toContain('Check passed');
  });

  it('fails the check when the format drops a string it was given', async () => {
    const real = ClaudeCodeRecords.prototype.string;
    let dropped = 0;
    vi.spyOn(ClaudeCodeRecords.prototype, 'string').mockImplementation(function (this: ClaudeCodeRecords, bytes, text, hash) {
      if (dropped === 0 && bytes > 2000) { dropped = bytes; return; } // a planted bug: one long string lost
      real.call(this, bytes, text, hash);
    });
    const p = await profileCorpus(root);
    expect(dropped).toBeGreaterThan(0);
    expect(unaccountedBytes(p.all)).toBe(dropped);
    expect(renderText(p)).toContain(`CHECK FAILED: ${dropped} bytes`);
  });

  it('fails the check when the format counts a string twice, and stops when that exceeds the record', async () => {
    const real = ClaudeCodeRecords.prototype.string;
    let doubled = 0;
    vi.spyOn(ClaudeCodeRecords.prototype, 'string').mockImplementation(function (this: ClaudeCodeRecords, bytes, text, hash) {
      // a planted bug: one short string (an id, a timestamp) counted twice, within the record's size
      if (doubled === 0 && bytes >= 10 && bytes <= 64) { doubled = bytes; real.call(this, bytes, text, hash); }
      real.call(this, bytes, text, hash);
    });
    const p = await profileCorpus(root);
    expect(unaccountedBytes(p.all)).toBe(-doubled);
    expect(renderText(p)).toContain('CHECK FAILED');

    vi.restoreAllMocks();
    vi.spyOn(ClaudeCodeRecords.prototype, 'string').mockImplementation(function (this: ClaudeCodeRecords, bytes, text, hash) {
      for (let k = 0; k < 4; k++) real.call(this, bytes, text, hash); // every string four times: more than the record holds
    });
    await expect(profileCorpus(root)).rejects.toBeInstanceOf(AttributionError);
  });

  it('counts blank lines, a missing final line feed and a partial last line, and still balances', async () => {
    const rec = '{"type":"user","message":{"role":"user","content":"hello"}}';
    const dir = corpus({
      'blank.jsonl': `${rec}\n\n   \n${rec}\n`,
      'no-final-lf.jsonl': `${rec}\n${rec}`,
      'cut.jsonl': `${rec}\n${rec.slice(0, 30)}`,
      'malformed.jsonl': `${rec}\n{"type":"user","message":{"content":"half\n${rec}\n`,
    });
    const p = await profileCorpus(dir, { top: 10 });
    const f = (name: string): Totals => p.largest.find((x) => x.rel.endsWith(name))!;
    expect(f('blank.jsonl').records).toBe(2);
    expect(f('no-final-lf.jsonl').unterminated).toBe(1);
    expect(f('no-final-lf.jsonl').records).toBe(2);
    expect(f('cut.jsonl').partialTails).toBe(1);
    expect(f('cut.jsonl').partialTailBytes).toBe(30);
    expect(f('malformed.jsonl').malformedLines).toBe(1);
    expect(f('malformed.jsonl').records).toBe(2);
    for (const t of [p.all, ...p.largest]) expect(unaccountedBytes(t)).toBe(0);
    const report = renderText(p);
    expect(report).toContain('1 transcripts end mid-record');
    expect(report).toContain('1 transcripts end without a final line feed');
    expect(report).toContain('Check passed');
  });

  it('reads each file only up to the size it was listed with', async () => {
    const rec = '{"type":"user","message":{"role":"user","content":"hello"}}\n';
    const dir = corpus({ 'a.jsonl': rec, 'b.jsonl': rec });
    const p = await profileCorpus(dir, {
      top: 10,
      // b.jsonl grows after the listing, while a.jsonl is read: half a record, then a whole one
      onFile: (done) => { if (done === 1) appendFileSync(join(dir, '-p', 'b.jsonl'), `${rec.slice(0, 20)}${rec}`); },
    });
    expect(p.all.bytes).toBe(2 * rec.length);
    expect(p.all.records).toBe(2);
    expect(unaccountedBytes(p.all)).toBe(0);
  });

  it('skips and counts a transcript that vanishes or cannot be read, and carries on', async () => {
    const rec = '{"type":"user","message":{"role":"user","content":"hello"}}\n';
    const dir = corpus({ 'a.jsonl': rec, 'b.jsonl': rec, 'c.jsonl': rec, 'd.jsonl': rec });
    chmodSync(join(dir, '-p', 'c.jsonl'), 0o000);
    const p = await profileCorpus(dir, {
      onFile: (done) => { if (done === 1) rmSync(join(dir, '-p', 'b.jsonl')); },
    });
    chmodSync(join(dir, '-p', 'c.jsonl'), 0o600);
    expect(p.skipped).toEqual({ vanished: 1, unreadable: 1, changed: 0, unreadableFolders: 0 });
    expect(p.all.files).toBe(2);
    expect(unaccountedBytes(p.all)).toBe(0);
    expect(renderText(p)).toContain('Skipped: 1 transcripts gone before they were read, 1 unreadable');
  });

  it('finds the outputs shared between sessions, and condenses below the original', () => {
    expect(profile.all.repeatedOutput).toBeGreaterThan(0);
    expect(profile.all.repeatedOutput).toBeLessThanOrEqual(profile.all.tally.toolOutput);
    expect(condensedBytes(profile.all)).toBeLessThan(profile.all.bytes);
  });

  it('never prints transcript content', () => {
    for (const report of [renderText(profile), renderJson(profile)]) expect(report).not.toContain('TOP-SECRET-MARKER');
    expect(renderText(profile)).toContain('Where the bytes are');
  });

  it('skips excluded project folders', async () => {
    mkdirSync(join(root, '-work-app-lane'), { recursive: true });
    writeFileSync(join(root, '-work-app-lane', 's.jsonl'), '{"type":"user"}\n');
    const p = await profileCorpus(root, { exclude: ['*-app-*'] });
    expect(p.all.files).toBe(profile.all.files);
  });
});
