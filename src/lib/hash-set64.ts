// A set of 64-bit hashes in flat typed arrays: 8 bytes per slot and no per-entry objects,
// where a Set<string> of hex digests costs a heap string (and a pointer) per entry.
//
// Open addressing with linear probing over two Uint32Array halves; it doubles at 75% load, so
// it holds 37.5-75% of its slots: about 11-21 bytes per entry.
// 0/0 marks an empty slot, so the one hash equal to zero is kept in a flag of its own.

export class HashSet64 {
  private hi: Uint32Array;
  private lo: Uint32Array;
  private mask: number;
  private count = 0;
  private hasZero = false;

  constructor(initialCapacity = 1 << 16) {
    let cap = 1;
    while (cap < initialCapacity) cap <<= 1;
    this.hi = new Uint32Array(cap);
    this.lo = new Uint32Array(cap);
    this.mask = cap - 1;
  }

  get size(): number {
    return this.count + (this.hasZero ? 1 : 0);
  }

  /** Bytes held by the table itself. */
  get bytes(): number {
    return this.hi.byteLength + this.lo.byteLength;
  }

  /** Adds a 16-hex-digit hash. Returns true if it was new. */
  add(hex: string): boolean {
    const h = parseInt(hex.slice(0, 8), 16) >>> 0;
    const l = parseInt(hex.slice(8, 16), 16) >>> 0;
    if (h === 0 && l === 0) {
      const added = !this.hasZero;
      this.hasZero = true;
      return added;
    }
    let i = (l ^ Math.imul(h, 0x9e3779b1)) & this.mask;
    for (;;) {
      const sh = this.hi[i]!, sl = this.lo[i]!;
      if (sh === 0 && sl === 0) break;
      if (sh === h && sl === l) return false;
      i = (i + 1) & this.mask;
    }
    this.hi[i] = h;
    this.lo[i] = l;
    this.count++;
    if (this.count * 4 > this.hi.length * 3) this.grow();
    return true;
  }

  has(hex: string): boolean {
    const h = parseInt(hex.slice(0, 8), 16) >>> 0;
    const l = parseInt(hex.slice(8, 16), 16) >>> 0;
    if (h === 0 && l === 0) return this.hasZero;
    let i = (l ^ Math.imul(h, 0x9e3779b1)) & this.mask;
    for (;;) {
      const sh = this.hi[i]!, sl = this.lo[i]!;
      if (sh === 0 && sl === 0) return false;
      if (sh === h && sl === l) return true;
      i = (i + 1) & this.mask;
    }
  }

  private grow(): void {
    const oldHi = this.hi, oldLo = this.lo;
    const cap = oldHi.length * 2;
    this.hi = new Uint32Array(cap);
    this.lo = new Uint32Array(cap);
    this.mask = cap - 1;
    for (let j = 0; j < oldHi.length; j++) {
      const h = oldHi[j]!, l = oldLo[j]!;
      if (h === 0 && l === 0) continue;
      let i = (l ^ Math.imul(h, 0x9e3779b1)) & this.mask;
      while (this.hi[i] !== 0 || this.lo[i] !== 0) i = (i + 1) & this.mask;
      this.hi[i] = h;
      this.lo[i] = l;
    }
  }
}
