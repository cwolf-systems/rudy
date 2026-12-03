import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { HASH_MIN, JsonlScanner, MAX_DEPTH, SMALL_MAX, type ScanHandler } from '../../src/lib/index.ts';
import { seeded, text, type Rng } from '../../src/testing/index.ts';

type Event = string;
const LINE_ENDS = /^(record|malformed|blank|incomplete) /;

function recorder(): { handler: ScanHandler; events: Event[] } {
  const events: Event[] = [];
  const end = (t: boolean): string => (t ? 'lf' : 'eof');
  const handler: ScanHandler = {
    open: (k) => events.push(`open ${k}`),
    close: () => events.push('close'),
    key: (k) => events.push(`key ${k}`),
    string: (bytes, t, h) => events.push(`string ${bytes} ${t ?? '-'} ${h ?? '-'}`),
    primitive: (raw) => events.push(`prim ${raw}`),
    record: (bytes, t) => events.push(`record ${bytes} ${end(t)}`),
    malformed: (bytes, t) => events.push(`malformed ${bytes} ${end(t)}`),
    blank: (bytes, t) => events.push(`blank ${bytes} ${end(t)}`),
    incomplete: (bytes) => events.push(`incomplete ${bytes} eof`),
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

const lineEnds = (events: Event[]): Event[] => events.filter((e) => LINE_ENDS.test(e));

/** Bytes reported across all line events, counting each line feed once. */
function reportedBytes(events: Event[]): number {
  let sum = 0;
  for (const e of lineEnds(events)) {
    const [, bytes, end] = e.split(' ');
    sum += Number(bytes) + (end === 'lf' ? 1 : 0);
  }
  return sum;
}

describe('JsonlScanner', () => {
  it('reports what JSON.parse sees, whatever the chunking', () => {
    const rng = seeded(7);
    for (let round = 0; round < 40; round++) {
      const values = Array.from({ length: 5 }, () => ({ v: randomValue(rng, 0) }));
      const lines = values.map((v) => JSON.stringify(v));
      const input = Buffer.from(`${lines.join('\n')}\n`);
      const want: Event[] = [];
      values.forEach((v, i) => { expected(v, want); want.push(`record ${Buffer.byteLength(lines[i]!)} lf`); });
      for (const max of [1, 3, 64, 4096, input.length]) {
        expect(scanInChunks(input, seeded(round * 31 + max), max)).toEqual(want);
      }
    }
  });

  it('reports every byte exactly once, one line event per line, on damaged input at any chunking', () => {
    const rng = seeded(8);
    for (let round = 0; round < 60; round++) {
      const lines: { text: string; valid: boolean }[] = [];
      for (let k = 0; k < 8; k++) {
        const valid = JSON.stringify({ v: randomValue(rng, 0) });
        const r = rng();
        if (r < 0.5) lines.push({ text: valid, valid: true });
        else if (r < 0.75) lines.push({ text: valid.slice(0, 1 + Math.floor(rng() * (valid.length - 1))), valid: false }); // cut short
        else if (r < 0.85) lines.push({ text: ' \t\r'.slice(0, Math.floor(rng() * 4)), valid: false }); // blank
        else lines.push({ text: Buffer.from(Array.from({ length: Math.floor(rng() * 40) }, () => { const b = Math.floor(rng() * 256); return b === 10 ? 32 : b; })).toString('latin1'), valid: false });
      }
      const input = Buffer.from(`${lines.map((l) => l.text).join('\n')}\n`, 'latin1');
      for (const max of [1, 5, 300, input.length]) {
        const events = scanInChunks(input, seeded(round * 17 + max), max);
        expect(reportedBytes(events)).toBe(input.length);
        const ends = lineEnds(events);
        expect(ends).toHaveLength(lines.length);
        lines.forEach((l, i) => {
          if (l.valid) expect(ends[i]).toBe(`record ${Buffer.byteLength(l.text, 'latin1')} lf`);
        });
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
        `record ${line.length - 1} lf`,
      ]);
    }
  });

  it('skips a malformed line and carries on with the next', () => {
    const input = Buffer.from('{"a":1}\n{"a":1]x\n{"b":2}');
    const events = scanInChunks(input, seeded(3), 2);
    expect(events).toEqual([
      'open object', 'key a', 'prim 1', 'close', 'record 7 lf',
      'open object', 'key a', 'prim 1', 'malformed 8 lf',
      'open object', 'key b', 'prim 2', 'close', 'record 7 eof',
    ]);
  });

  it('ends a record at a raw line feed inside a string: the cut line is malformed and every record after it counts', () => {
    const cut = '{"type":"user","message":{"content":"half a sent';
    const input = Buffer.from(`${cut}\n{"a":1}\n{"b":"x"}\n{"c":[1,2]}\n`);
    for (const max of [1, 2, 7, input.length]) {
      expect(lineEnds(scanInChunks(input, seeded(max), max))).toEqual([
        `malformed ${cut.length} lf`, 'record 7 lf', 'record 9 lf', 'record 11 lf',
      ]);
    }
  });

  it('ends a record at a raw line feed inside an object or array', () => {
    const cut = '{"type":"assistant","message":{"content":[{"type":"text"},';
    const input = Buffer.from(`${cut}\n{"a":1}\n[1,\n{"b":2}\n`);
    for (const max of [1, 3, input.length]) {
      expect(lineEnds(scanInChunks(input, seeded(max), max))).toEqual([
        `malformed ${cut.length} lf`, 'record 7 lf', 'malformed 3 lf', 'record 7 lf',
      ]);
    }
  });

  it('tells a missing final line feed from a partial last line', () => {
    expect(lineEnds(scanInChunks(Buffer.from('{"a":1}\n{"b":2}'), seeded(1), 4))).toEqual(['record 7 lf', 'record 7 eof']);
    expect(lineEnds(scanInChunks(Buffer.from('{"a":1}\n{"b":"tru'), seeded(1), 4))).toEqual(['record 7 lf', 'incomplete 9 eof']);
    expect(lineEnds(scanInChunks(Buffer.from('{"a":1}\n{"b":[1,'), seeded(1), 4))).toEqual(['record 7 lf', 'incomplete 8 eof']);
  });

  it('counts blank lines, CRLF line ends and whitespace', () => {
    const events = scanInChunks(Buffer.from('{"a":1}\r\n\r\n  \n{"b":true}\r\n \t'), seeded(4), 3);
    expect(lineEnds(events)).toEqual(['record 8 lf', 'blank 1 lf', 'blank 2 lf', 'record 11 lf', 'blank 2 eof']);
  });

  it('allows one value per line', () => {
    expect(lineEnds(scanInChunks(Buffer.from('{"a":1} {"b":2}\n"x" 1\n{"c":3}\n'), seeded(5), 64)))
      .toEqual(['malformed 15 lf', 'malformed 5 lf', 'record 7 lf']);
  });

  it(`refuses nesting deeper than ${MAX_DEPTH}`, () => {
    const at = (d: number): string => `${'['.repeat(d)}${']'.repeat(d)}`;
    const input = Buffer.from(`${at(MAX_DEPTH)}\n${at(MAX_DEPTH + 1)}\n{"a":1}\n`);
    expect(lineEnds(scanInChunks(input, seeded(6), 100))).toEqual([
      `record ${2 * MAX_DEPTH} lf`, `malformed ${2 * MAX_DEPTH + 2} lf`, 'record 7 lf',
    ]);
  });
});
