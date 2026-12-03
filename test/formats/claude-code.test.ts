import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  CATEGORIES, CONDENSED_ERROR, CONDENSED_OUTPUT, ClaudeCodeRecords, emptyTally, type RecordProfile, type Tally,
} from '../../src/formats/claude-code/index.js';
import { HASH_MIN, JsonlScanner, SMALL_MAX } from '../../src/lib/index.js';
import { seeded, sessionLines } from '../../src/testing/index.js';

// An independent attribution from JSON.parse's tree, following the same rules as records.ts.
const enc = (s: string): string => JSON.stringify(s).slice(1, -1);
const len = (s: string): number => Buffer.byteLength(enc(s));
const small = (v: unknown): string | undefined => (typeof v === 'string' && len(v) <= SMALL_MAX ? v : undefined);

function strings(v: unknown, visit: (s: string, key: string | undefined) => void, key?: string): void {
  if (typeof v === 'string') visit(v, key);
  else if (Array.isArray(v)) for (const x of v) strings(x, visit, undefined);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) strings(x, visit, k);
}

function reference(line: string): RecordProfile {
  const rec = JSON.parse(line) as Record<string, unknown>;
  const t: Tally = emptyTally();
  const hashes: { hash: string; bytes: number }[] = [];
  let pending = 0, toolResults = 0, condensed = 0;
  const msg = rec.message as Record<string, unknown> | undefined;
  const role = msg && typeof msg === 'object' && !Array.isArray(msg) ? small(msg.role) : undefined;
  if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
    const content = msg.content;
    if (typeof content === 'string') pending += len(content);
    else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
        const b = block as Record<string, unknown>;
        const fields = new Map<string, number>();
        let image = 0;
        for (const [k, v] of Object.entries(b)) {
          if (typeof v === 'string') { fields.set(k, (fields.get(k) ?? 0) + len(v)); if (k === 'content' && len(v) >= HASH_MIN) hashes.push({ hash: createHash('sha1').update(enc(v)).digest('hex').slice(0, 16), bytes: len(v) }); continue; }
          strings(v, (s, key) => {
            if (key === 'data') image += len(s);
            else fields.set(k, (fields.get(k) ?? 0) + len(s));
            if (k === 'content' && key !== 'data' && len(s) >= HASH_MIN) hashes.push({ hash: createHash('sha1').update(enc(s)).digest('hex').slice(0, 16), bytes: len(s) });
          });
        }
        const take = (n: string): number => { const x = fields.get(n) ?? 0; fields.delete(n); return x; };
        switch (small(b.type)) {
          case 'text': pending += take('text'); break;
          case 'thinking': case 'redacted_thinking': t.thinking += take('thinking') + take('data'); t.signature += take('signature'); break;
          case 'tool_use': case 'server_tool_use': t.toolInput += take('input'); break;
          case 'tool_result': {
            const out = take('content');
            toolResults++;
            condensed += Math.min(out, b.is_error === true ? CONDENSED_ERROR : CONDENSED_OUTPUT);
            if (b.is_error === true) { t.toolError += out; hashes.length = 0; } else t.toolOutput += out;
            break;
          }
          case 'image': break;
          default: for (const x of fields.values()) t.otherText += x;
        }
        t.image += image;
      }
    }
  }
  if ('toolUseResult' in rec) strings(rec.toolUseResult, (s) => { t.resultCopy += len(s); });
  const owner = role ?? small(rec.type);
  if (owner === 'user') t.userText += pending;
  else if (owner === 'assistant') t.assistantText += pending;
  else t.otherText += pending;
  const bytes = Buffer.byteLength(line);
  let attributed = 0;
  for (const c of CATEGORIES) if (c !== 'structure') attributed += t[c];
  t.structure = bytes - attributed;
  return { bytes, type: small(rec.type), tally: t, outputHashes: hashes, toolResults, condensedOutput: condensed };
}

describe('Claude Code attribution', () => {
  it('matches an independent JSON.parse attribution, record by record, at any chunking', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const rng = seeded(seed);
      const lines = [...sessionLines(rng, { turns: 25, outputWords: 300 })];
      const want = lines.map(reference);
      const input = Buffer.from(`${lines.join('\n')}\n`);
      for (const max of [1, 17, 1 << 20]) {
        const got: RecordProfile[] = [];
        const scanner = new JsonlScanner(new ClaudeCodeRecords((r) => got.push(r)));
        const chunk = seeded(seed * 100 + max);
        for (let i = 0; i < input.length;) {
          const n = 1 + Math.floor(chunk() * max);
          scanner.write(input.subarray(i, i + n));
          i += n;
        }
        scanner.end();
        expect(got).toEqual(want);
      }
    }
  });

  it('attributes every byte exactly once', () => {
    const rng = seeded(42);
    for (const line of sessionLines(rng, { turns: 40, outputWords: 200 })) {
      const r = reference(line);
      const sum = CATEGORIES.reduce((s, c) => s + r.tally[c], 0);
      expect(sum).toBe(r.bytes);
      expect(r.tally.structure).toBeGreaterThanOrEqual(0);
    }
  });
});
