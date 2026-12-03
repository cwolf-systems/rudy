import { describe, expect, it } from 'vitest';
import { HashSet64 } from '../../src/lib/hash-set64.js';
import { seeded } from '../../src/testing/index.js';

const hex = (rng: () => number): string =>
  Array.from({ length: 2 }, () => Math.floor(rng() * 2 ** 32).toString(16).padStart(8, '0')).join('');

describe('HashSet64', () => {
  it('agrees with a Set<string> through growth, repeats and the all-zero hash', () => {
    const rng = seeded(11);
    const ours = new HashSet64(4);
    const ref = new Set<string>();
    const pool = Array.from({ length: 5000 }, () => hex(rng));
    pool.push('0000000000000000');
    for (let i = 0; i < 40_000; i++) {
      const h = pool[Math.floor(rng() * pool.length)]!;
      expect(ours.add(h)).toBe(!ref.has(h));
      ref.add(h);
    }
    expect(ours.size).toBe(ref.size);
    for (const h of pool) expect(ours.has(h)).toBe(ref.has(h)); // a few pool entries are never drawn
    expect(ours.has('ffffffffffffffff')).toBe(ref.has('ffffffffffffffff'));
  });

  it('costs at most 8 bytes a slot at 37.5% load: under 22 bytes an entry', () => {
    const rng = seeded(12);
    for (const n of [1_000, 49_153, 100_000, 196_609]) {
      const set = new HashSet64(4); // the default starts at 65,536 slots (512 KiB), before any entry
      for (let i = 0; i < n; i++) set.add(hex(rng));
      expect(set.bytes / set.size).toBeLessThan(22);
    }
  });
});
