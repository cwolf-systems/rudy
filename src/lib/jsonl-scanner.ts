// A streaming JSON Lines scanner that never builds large strings.
//
// It reads bytes in whatever chunks it is given and reports structure as events. A string value
// is reported as its length in encoded bytes, its decoded text only when it is short (keys,
// types, roles, tool names), and a hash when it is long, so a 300 MB transcript line costs the
// same memory as a 1 KB one. Strings are skipped with Buffer.indexOf on the closing quote,
// carrying backslash parity across chunk boundaries.
//
// In JSON Lines a raw line feed always ends a record (JSON escapes it inside strings), so a line
// feed inside an open string, object or array means the line was cut short: its bytes so far are
// reported as malformed and the next line starts a new record.
//
// Every input byte is reported exactly once: the bytes of every record, malformed line, blank
// line and incomplete tail, plus one for each line feed, add up to the input's length.

import { createHash, type Hash } from 'node:crypto';

/** Strings up to this many encoded bytes are decoded and passed to the handler. */
export const SMALL_MAX = 64;
/** Strings at least this long are hashed (for de-duplication). */
export const HASH_MIN = 1024;
/** Containers nested deeper than this make the line malformed. */
export const MAX_DEPTH = 256;

export interface ScanHandler {
  open(kind: 'object' | 'array'): void;
  close(): void;
  key(name: string): void;
  /** A string value: its encoded length (without quotes), its text if short, its hash if long. */
  string(bytes: number, text: string | undefined, hash: string | undefined): void;
  /** A number, true, false or null, as written (truncated past 32 characters). */
  primitive(raw: string): void;
  /** A line held one JSON value. `bytes` excludes the line feed; `terminated` says one followed. */
  record(bytes: number, terminated: boolean): void;
  /** A line was not one JSON value; the events reported for it so far are void. */
  malformed(bytes: number, terminated: boolean): void;
  /** A line held only whitespace. */
  blank(bytes: number, terminated: boolean): void;
  /** The input ended inside a value: its last line is partial (a file still being written, or cut off). */
  incomplete(bytes: number): void;
}

const QUOTE = 0x22, BACKSLASH = 0x5c, LF = 0x0a, CR = 0x0d, SPACE = 0x20, TAB = 0x09;
const OPEN_OBJ = 0x7b, CLOSE_OBJ = 0x7d, OPEN_ARR = 0x5b, CLOSE_ARR = 0x5d, COLON = 0x3a, COMMA = 0x2c;
const PRIMITIVE_MAX = 32;

// what the scanner is in the middle of
const VALUE = 0, STRING = 1, PRIMITIVE = 2, SKIP = 3;
const OBJECT = 0, ARRAY = 1;

export class JsonlScanner {
  private readonly on: ScanHandler;
  private mode = VALUE;
  // container stack: kind per level, and whether an object expects a key next
  private kinds: number[] = [];
  private expectKey: boolean[] = [];
  private sawValue = false;
  private recordBytes = 0;

  // the string being read
  private strIsKey = false;
  private strBytes = 0;
  private trailingBackslashes = 0;
  private readonly head = Buffer.allocUnsafe(HASH_MIN);
  private headLen = 0;
  private hash: Hash | null = null;

  private prim = '';

  constructor(on: ScanHandler) {
    this.on = on;
  }

  write(buf: Buffer): void {
    const n = buf.length;
    let i = 0;
    let mark = 0; // start of the bytes not yet counted into recordBytes
    let lf = -1; // the next line feed at or after i (n if none), found once per line, not per string
    while (i < n) {
      switch (this.mode) {
        case STRING:
          if (lf < i) { lf = buf.indexOf(LF, i); if (lf < 0) lf = n; }
          i = this.readString(buf, i, n, lf);
          continue;
        case PRIMITIVE:
          i = this.readPrimitive(buf, i, n);
          continue;
        case SKIP: {
          const nl = buf.indexOf(LF, i);
          if (nl < 0) { i = n; continue; }
          this.recordBytes += nl - mark;
          this.on.malformed(this.recordBytes, true);
          this.reset();
          i = nl + 1;
          mark = i;
          continue;
        }
      }
      const c = buf[i]!;
      if (c === LF) {
        if (this.kinds.length > 0) { this.fail(); continue; } // a line cut inside an object or array
        this.recordBytes += i - mark;
        if (this.sawValue) this.on.record(this.recordBytes, true);
        else this.on.blank(this.recordBytes, true);
        this.reset();
        i++;
        mark = i;
        continue;
      }
      if (c === SPACE || c === TAB || c === CR) { i++; continue; }
      const depth = this.kinds.length;
      const wantsKey = depth > 0 && this.kinds[depth - 1] === OBJECT && this.expectKey[depth - 1] === true;
      // a second value on a line, or a value where a key belongs
      const misplaced = (depth === 0 && this.sawValue) || wantsKey;
      switch (c) {
        case OPEN_OBJ:
        case OPEN_ARR:
          if (misplaced || depth >= MAX_DEPTH) { this.fail(); break; }
          this.kinds.push(c === OPEN_OBJ ? OBJECT : ARRAY);
          this.expectKey.push(c === OPEN_OBJ);
          this.sawValue = true;
          this.on.open(c === OPEN_OBJ ? 'object' : 'array');
          i++;
          break;
        case CLOSE_OBJ:
        case CLOSE_ARR:
          if (depth === 0 || this.kinds[depth - 1] !== (c === CLOSE_OBJ ? OBJECT : ARRAY)) { this.fail(); break; }
          this.kinds.pop();
          this.expectKey.pop();
          this.on.close();
          i++;
          break;
        case COLON:
          if (depth === 0) { this.fail(); break; }
          i++;
          break;
        case COMMA:
          if (depth === 0) { this.fail(); break; }
          if (this.kinds[depth - 1] === OBJECT) this.expectKey[depth - 1] = true;
          i++;
          break;
        case QUOTE:
          if (depth === 0 && this.sawValue) { this.fail(); break; }
          this.strIsKey = wantsKey;
          this.strBytes = 0;
          this.headLen = 0;
          this.hash = null;
          this.trailingBackslashes = 0;
          this.sawValue = true;
          this.mode = STRING;
          i++;
          break;
        default:
          if (misplaced) { this.fail(); break; }
          this.prim = '';
          this.sawValue = true;
          this.mode = PRIMITIVE;
          break;
      }
    }
    this.recordBytes += n - mark;
  }

  /** Call at end of input: reports the last line, which may lack a line feed or be partial. */
  end(): void {
    if (this.mode === PRIMITIVE) this.finishPrimitive();
    if (this.mode === SKIP) {
      this.on.malformed(this.recordBytes, false);
    } else if (this.mode === STRING || this.kinds.length > 0) {
      this.on.incomplete(this.recordBytes);
    } else if (this.sawValue) {
      this.on.record(this.recordBytes, false);
    } else if (this.recordBytes > 0) {
      this.on.blank(this.recordBytes, false);
    }
    this.reset();
  }

  private reset(): void {
    this.mode = VALUE;
    this.kinds.length = 0;
    this.expectKey.length = 0;
    this.sawValue = false;
    this.recordBytes = 0;
    this.hash = null;
  }

  /** The line is malformed: skip to its line feed, which reports it. */
  private fail(): void {
    this.mode = SKIP;
    this.kinds.length = 0;
    this.expectKey.length = 0;
    this.hash = null;
  }

  private readString(buf: Buffer, start: number, n: number, lf: number): number {
    let from = start;
    for (;;) {
      const q = buf.indexOf(QUOTE, from);
      if (lf < (q < 0 ? n : q)) { this.fail(); return lf; } // a raw line feed: the string was cut
      if (q < 0) {
        this.take(buf, start, n);
        // backslashes at the end of this chunk carry into the next one
        let k = n - 1, run = 0;
        while (k >= start && buf[k] === BACKSLASH) { run++; k--; }
        this.trailingBackslashes = k < start ? this.trailingBackslashes + run : run;
        return n;
      }
      let k = q - 1, run = 0;
      while (k >= start && buf[k] === BACKSLASH) { run++; k--; }
      if (k < start) run += this.trailingBackslashes;
      if (run % 2 === 1) { from = q + 1; continue; } // an escaped quote
      this.take(buf, start, q);
      this.trailingBackslashes = 0;
      this.mode = VALUE;
      this.finishString();
      return q + 1;
    }
  }

  private take(buf: Buffer, a: number, b: number): void {
    if (b <= a) return;
    this.strBytes += b - a;
    if (this.hash) { this.hash.update(buf.subarray(a, b)); return; }
    const room = HASH_MIN - this.headLen;
    if (b - a <= room) {
      buf.copy(this.head, this.headLen, a, b);
      this.headLen += b - a;
      return;
    }
    this.hash = createHash('sha1');
    this.hash.update(this.head.subarray(0, this.headLen));
    this.hash.update(buf.subarray(a, b));
    this.headLen = HASH_MIN; // the head stays full; only its first SMALL_MAX bytes are read again
  }

  private finishString(): void {
    const bytes = this.strBytes;
    let text: string | undefined;
    if (bytes <= SMALL_MAX) {
      try { text = JSON.parse(`"${this.head.toString('utf8', 0, bytes)}"`) as string; } catch { text = undefined; }
    }
    let hash: string | undefined;
    if (bytes >= HASH_MIN) {
      const h = this.hash ?? createHash('sha1').update(this.head.subarray(0, bytes));
      hash = h.digest('hex').slice(0, 16);
    }
    this.hash = null;
    const depth = this.kinds.length;
    if (this.strIsKey) {
      this.expectKey[depth - 1] = false;
      this.on.key(text ?? '');
    } else {
      this.on.string(bytes, text, hash);
    }
  }

  private readPrimitive(buf: Buffer, start: number, n: number): number {
    let i = start;
    while (i < n) {
      const c = buf[i]!;
      if (c === COMMA || c === CLOSE_OBJ || c === CLOSE_ARR || c === SPACE || c === TAB || c === CR || c === LF) {
        this.finishPrimitive();
        return i; // the delimiter is read again in value mode
      }
      if (this.prim.length < PRIMITIVE_MAX) this.prim += String.fromCharCode(c);
      i++;
    }
    return n;
  }

  private finishPrimitive(): void {
    this.mode = VALUE;
    this.on.primitive(this.prim);
  }
}
