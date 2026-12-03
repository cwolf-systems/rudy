import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { HASH_MIN, JsonlScanner, SMALL_MAX, type ScanHandler } from '../../src/lib/jsonl-scanner.js';
import { seeded, text, type Rng } from '../../src/testing/index.js';

type Event = string;

function recorder(): { handler: ScanHandler; events: Event[] } {
  const events: Event[] = [];
  const handler: ScanHandler = {
    open: (k) => events.push(`open ${k}`),
    close: () => events.push('close'),
    key: (k) => events.push(`key ${k}`),
    string: (bytes, t, h) => events.push(`string ${bytes} ${t ?? '-'} ${h ?? '-'}`),
    primitive: (raw) => events.push(`prim ${raw}`),
    record: (bytes) => events.push(`record ${bytes}`),
    malformed: (bytes) => events.push(`malformed ${bytes}`),
  };
  return { handler, events };
}

// The events a correct scanner must produce for a value, derived from JSON.parse's tree.
function expected(value: unknown, out: Event[]): void {
  if (Array.isArray(value)) {
    out.push('open array');
    for (const v of value) expected(v, out);
    out.push('close');
  } else if (value !== null && typeof value === 'object') {
    out.push('open object');
    for (const [k, v] of Object.entries(value)) {
      out.push(`key ${Buffer.byteLength(JSON.stringify(k)) - 2 <= SMALL_MAX ? k : ''}`);
      expected(v, out);
    }
    out.push('close');
  } else if (typeof value === 'string') {
    const raw = JSON.stringify(value).slice(1, -1);
    const bytes = Buffer.byteLength(raw);
    const t = bytes <= SMALL_MAX ? value : '-';
    const h = bytes >= HASH_MIN ? createHash('sha1').update(raw).digest('hex').slice(0, 16) : '-';
    out.push(`string ${bytes} ${t} ${h}`);
  } else {
    out.push(`prim ${JSON.stringify(value)}`);
  }
}

function randomValue(rng: Rng, depth: number): unknown {
  const r = rng();
  if (depth > 4 || r < 0.35) {
    const kind = rng();
    if (kind < 0.5) return text(rng, Math.floor(rng() * (rng() < 0.1 ? 600 : 12)));
    if (kind < 0.7) return Math.floor(rng() * 1e6) - 5e5 + (rng() < 0.3 ? 0.25 : 0);
    if (kind < 0.8) return rng() < 0.5;
    return null;
  }
  if (r < 0.65) return Array.from({ length: Math.floor(rng() * 5) }, () => randomValue(rng, depth + 1));
  const obj: Record<string, unknown> = {};
  for (let i = 0; i < Math.floor(rng() * 6); i++) obj[`${text(rng, 1)}${i}`] = randomValue(rng, depth + 1);
  return obj;
}

function scanInChunks(input: Buffer, rng: Rng, maxChunk: number): Event[] {
  const { handler, events } = recorder();
  const s = new JsonlScanner(handler);
  let i = 0;
  while (i < input.length) {
    const n = 1 + Math.floor(rng() * maxChunk);
    s.write(input.subarray(i, i + n));
    i += n;
  }
  s.end();
  return events;
}

describe('JsonlScanner', () => {
  it('reports what JSON.parse sees, whatever the chunking', () => {
    const rng = seeded(7);
    for (let round = 0; round < 40; round++) {
      const values = Array.from({ length: 5 }, () => ({ v: randomValue(rng, 0) }));
      const lines = values.map((v) => JSON.stringify(v));
      const input = Buffer.from(`${lines.join('\n')}\n`);
      const want: Event[] = [];
      values.forEach((v, i) => { expected(v, want); want.push(`record ${Buffer.byteLength(lines[i]!)}`); });
      for (const max of [1, 3, 64, 4096, input.length]) {
        expect(scanInChunks(input, seeded(round * 31 + max), max)).toEqual(want);
      }
    }
  });

  it('hashes a long string the same however it is split, and decodes only short ones', () => {
    const long = 'x'.repeat(HASH_MIN * 3) + '\\"' + 'y'.repeat(10);
    const line = Buffer.from(`{"a":"${long}"}\n`);
    const one = scanInChunks(line, seeded(1), line.length);
    const bytes = scanInChunks(line, seeded(2), 1);
    expect(bytes).toEqual(one);
    expect(one[2]).toMatch(new RegExp(`^string ${Buffer.byteLength(long)} - [0-9a-f]{16}$`));
  });

  it('keeps escaped quotes and backslash runs inside the string across chunk edges', () => {
    const s = 'a\\\\\\"b\\\\';
    const line = Buffer.from(`{"k":"${s}","n":1}\n`);
    for (let max = 1; max < 8; max++) {
      expect(scanInChunks(line, seeded(max), max)).toEqual([
        'open object', 'key k', `string ${s.length} ${JSON.parse(`"${s}"`) as string} -`, 'key n', 'prim 1', 'close',
        `record ${line.length - 1}`,
      ]);
    }
  });

  it('skips a malformed line and carries on with the next', () => {
    const input = Buffer.from('{"a":1}\n{"a":1]x\n{"b":2}');
    const events = scanInChunks(input, seeded(3), 2);
    expect(events).toEqual([
      'open object', 'key a', 'prim 1', 'close', 'record 7',
      'open object', 'key a', 'prim 1', 'malformed 8',
      'open object', 'key b', 'prim 2', 'close', 'record 7',
    ]);
  });

  it('accepts CRLF line ends and blank lines', () => {
    const events = scanInChunks(Buffer.from('{"a":1}\r\n\r\n{"b":true}\r\n'), seeded(4), 3);
    expect(events.filter((e) => e.startsWith('record') || e.startsWith('malformed'))).toEqual(['record 8', 'record 11']);
  });
});
