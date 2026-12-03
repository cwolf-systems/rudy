import { describe, expect, it } from 'vitest';
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { profileCorpus, type FileProfile } from '../../src/features/profile/index.ts';
import { CATEGORIES, ClaudeCodeRecords, emptyTally, type RecordProfile, type Tally } from '../../src/formats/claude-code/index.ts';
import { JsonlScanner } from '../../src/lib/index.ts';
import { seeded, sessionLines } from '../../src/testing/index.ts';

const FIXTURES = resolve(import.meta.dirname, '../fixtures/claude-code');

// Written by hand from the rules in records.ts: each figure is the encoded length of the strings
// named beside it, measured in the fixture file. Structure is whatever the other categories
// leave of the file (keys, ids, short names, punctuation, the line feed); the profile's own
// check makes sure nothing is lost on the way.
const EXPECTED: Record<string, { tally: Partial<Tally>; toolResults?: number }> = {
  'system.jsonl': { tally: { otherText: 117 } }, // content (a long string at record level)
  'attachment.jsonl': { tally: { otherText: 92 } }, // attachment.content.file.content
  'file-history-snapshot.jsonl': { tally: { otherText: 74 } }, // backupFileName (65+ bytes); the rest is short
  'tool-result-string.jsonl': { tally: { toolError: 97, resultCopy: 104 }, toolResults: 1 }, // content; toolUseResult as a plain string
  'redacted-thinking.jsonl': { tally: { signature: 100, assistantText: 88 } }, // redacted_thinking.data; text
  'server-tool-use.jsonl': { tally: { toolInput: 64, otherText: 80 } }, // input.query; encrypted_content of an unknown block
  'document.jsonl': { tally: { media: 112, userText: 83 } }, // source.data; text
  'several-tool-results.jsonl': {
    // content A (85); result B: text 71 + the nested type and media_type strings 4+5+6+9; error 20;
    // the image's source.data 96; toolUseResult.stdout 18 (stderr is empty)
    tally: { toolOutput: 85 + 71 + 4 + 5 + 6 + 9, toolError: 20, media: 96, resultCopy: 18 },
    toolResults: 3,
  },
  'tool-input-data.jsonl': { tally: { toolInput: 11 + 83 } }, // input.file_path + input.data: a tool input is never media
  'summary.jsonl': { tally: { otherText: 75 } }, // summary
  'user-text.jsonl': { tally: { userText: 83 } }, // message.content as a string
};

describe('Claude Code attribution, on hand-written records of every shape', async () => {
  const profile = await profileCorpus(FIXTURES, { top: 100 });
  const byName = new Map<string, FileProfile>(profile.largest.map((f) => [f.rel.split(/[\\/]/).pop()!, f]));

  it('reads every fixture', () => {
    expect([...byName.keys()].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const [name, want] of Object.entries(EXPECTED)) {
    it(name, () => {
      const got = byName.get(name)!;
      const size = statSync(join(FIXTURES, got.rel)).size;
      const tally = { ...emptyTally(), ...want.tally };
      tally.structure = size - CATEGORIES.reduce((s, c) => s + (c === 'structure' ? 0 : tally[c]), 0);
      expect(got.tally).toEqual(tally);
      expect(got.records).toBe(1);
      expect(got.toolResults).toBe(want.toolResults ?? 0);
    });
  }
});

describe('Claude Code attribution, streamed', () => {
  it('is the same at any chunking', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const lines = [...sessionLines(seeded(seed), { turns: 25, outputWords: 300 })];
      const input = Buffer.from(`${lines.join('\n')}\n`);
      const scan = (max: number): RecordProfile[] => {
        const got: RecordProfile[] = [];
        const scanner = new JsonlScanner(new ClaudeCodeRecords((r) => got.push(r)));
        const chunk = seeded(seed * 100 + max);
        for (let i = 0; i < input.length;) {
          const n = 1 + Math.floor(chunk() * max);
          scanner.write(input.subarray(i, i + n));
          i += n;
        }
        scanner.end();
        return got;
      };
      const whole = scan(input.length);
      expect(whole).toHaveLength(lines.length);
      for (const max of [1, 17, 4096]) expect(scan(max)).toEqual(whole);
    }
  });
});
