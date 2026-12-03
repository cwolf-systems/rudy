import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATEGORIES } from '../../src/formats/claude-code/index.js';
import { condensedBytes, listTranscripts, profileCorpus, renderText, unaccountedBytes, type CorpusProfile } from '../../src/features/profile/index.js';
import { writeCorpus } from '../../src/testing/index.js';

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

describe('profileCorpus', () => {
  it('reads every transcript, main and subagent, and nothing else', async () => {
    const files = await listTranscripts(root);
    expect(profile.all.files).toBe(3 * 4 + 3 * 4 * 3 + 1);
    expect(profile.main.files).toBe(3 * 4 + 1);
    expect(profile.subagent.files).toBe(3 * 4 * 3);
    expect(profile.all.bytes).toBe(files.reduce((s, f) => s + statSync(f.path).size, 0));
    expect(profile.all.bytes).toBeGreaterThan(written);
  });

  it('accounts for every byte exactly once, and says so in the report', () => {
    for (const t of [profile.all, profile.main, profile.subagent]) {
      const sum = CATEGORIES.reduce((s, c) => s + t.tally[c], 0) + t.records; // + one newline per record
      expect(sum).toBe(t.bytes);
      expect(unaccountedBytes(t)).toBe(0);
    }
    expect(profile.all.malformed).toBe(0);
    expect(renderText(profile)).toContain('every byte is accounted for');
  });

  it('finds the outputs shared between sessions, and condenses below the original', () => {
    expect(profile.all.repeatedOutput).toBeGreaterThan(0);
    expect(profile.all.repeatedOutput).toBeLessThanOrEqual(profile.all.tally.toolOutput);
    expect(condensedBytes(profile.all)).toBeLessThan(profile.all.bytes);
  });

  it('never prints transcript content', () => {
    const report = renderText(profile);
    expect(report).not.toContain('TOP-SECRET-MARKER');
    expect(report).toContain('Where the bytes are');
  });

  it('skips excluded project folders', async () => {
    mkdirSync(join(root, '-work-app-lane'), { recursive: true });
    writeFileSync(join(root, '-work-app-lane', 's.jsonl'), '{"type":"user"}\n');
    const p = await profileCorpus(root, { exclude: ['*-app-*'] });
    expect(p.all.files).toBe(profile.all.files);
  });
});
