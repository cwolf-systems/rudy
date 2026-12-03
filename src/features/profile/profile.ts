// Profile a corpus: stream every transcript once and add up where its bytes go.
//
// The files are listed first, with their sizes, and each is read only up to its listed size, so
// the profile describes one consistent snapshot even while a session is still being written.
// Every byte of that snapshot lands in exactly one place: a category of a parsed record (the
// format attributes string values; the bytes around them, line feeds and blank lines are
// structure), a malformed line, or a partial last line. The sum is checked against the listed
// sizes, and the string bytes the format attributes are checked against a count of its own, so a
// mistake in either shows up as unaccounted bytes instead of being absorbed into structure.
//
// Memory is one read buffer per call, the scanner's state and the de-duplication set, whatever
// the corpus size. The set holds a 64-bit hash per distinct tool output of 1 KiB or more, in flat
// typed arrays (about 11-21 bytes each); past MAX_HASHES distinct outputs it stops growing and the
// repeat figure becomes a lower bound (the report says so).

import { open } from 'node:fs/promises';
import {
  ClaudeCodeRecords, CATEGORIES, emptyTally, listTranscripts, type RecordProfile, type Tally, type TranscriptFile,
} from '../../formats/claude-code/index.ts';
import { HashSet64, JsonlScanner, type ScanHandler } from '../../lib/index.ts';
import { condensedSize } from './condense.ts';

export const MAX_HASHES = 2_000_000;
const CHUNK_BYTES = 1 << 20;

export interface Totals {
  files: number;
  /** The listed sizes of the files read: what everything below must add up to. */
  bytes: number;
  records: number;
  /** Bytes of parsed records by category, with line feeds and blank lines under structure. */
  tally: Tally;
  malformedLines: number;
  malformedBytes: number;
  /** Files whose last line stops mid-record (still being written, or cut off), and those bytes. */
  partialTails: number;
  partialTailBytes: number;
  /** Files whose last record has no line feed after it. */
  unterminated: number;
  toolResults: number;
  condensedOutput: number;
  repeatedOutput: number;
}

export interface FileProfile extends Totals {
  rel: string;
  kind: TranscriptFile['kind'];
  largestRecord: number;
}

export interface CorpusProfile {
  root: string;
  all: Totals;
  main: Totals;
  subagent: Totals;
  /** The largest transcripts, largest first. */
  largest: FileProfile[];
  /** Transcripts listed but not profiled, and folders that could not be read. */
  skipped: Skipped;
  hashSetFull: boolean;
  seconds: number;
  /** The process's peak resident memory so far, as the OS reports it. */
  peakRssMiB: number;
}

export interface Skipped {
  /** Gone between listing and reading. */
  vanished: number;
  /** Not readable (permissions). */
  unreadable: number;
  /** Shorter than listed when read. */
  changed: number;
  unreadableFolders: number;
}

export interface ProfileOptions {
  /** Project folders to skip (`*` wildcard). */
  exclude?: readonly string[];
  /** How many of the largest transcripts to keep (default 10). */
  top?: number;
  onFile?: (done: number, total: number) => void;
}

/** The format attributed more bytes to a record than it has: a bug in rudy, never clamped. */
export class AttributionError extends Error {
  constructor(file: string, record: number, attributed: number, bytes: number) {
    super(`attribution error in ${file}, record ${record}: ${attributed} bytes attributed to a record of ${bytes}`);
    this.name = 'AttributionError';
  }
}

const zero = (): Totals => ({
  files: 0, bytes: 0, records: 0, tally: emptyTally(), malformedLines: 0, malformedBytes: 0,
  partialTails: 0, partialTailBytes: 0, unterminated: 0, toolResults: 0, condensedOutput: 0, repeatedOutput: 0,
});

function add(into: Totals, from: Totals): void {
  into.files += from.files;
  into.bytes += from.bytes;
  into.records += from.records;
  into.malformedLines += from.malformedLines;
  into.malformedBytes += from.malformedBytes;
  into.partialTails += from.partialTails;
  into.partialTailBytes += from.partialTailBytes;
  into.unterminated += from.unterminated;
  into.toolResults += from.toolResults;
  into.condensedOutput += from.condensedOutput;
  into.repeatedOutput += from.repeatedOutput;
  for (const c of CATEGORIES) into.tally[c] += from.tally[c];
}

const byPath = (a: { rel: string }, b: { rel: string }): number => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

export async function profileCorpus(root: string, opts: ProfileOptions = {}): Promise<CorpusProfile> {
  const started = process.hrtime.bigint();
  const { files, unreadableFolders } = await listTranscripts(root, opts.exclude ?? []);
  const seen = new HashSet64();
  const buf = Buffer.allocUnsafe(CHUNK_BYTES);
  const result: CorpusProfile = {
    root, all: zero(), main: zero(), subagent: zero(), largest: [], hashSetFull: false, seconds: 0, peakRssMiB: 0,
    skipped: { vanished: 0, unreadable: 0, changed: 0, unreadableFolders },
  };
  const top = opts.top ?? 10;

  for (const [n, file] of files.entries()) {
    let fp: FileProfile;
    try {
      fp = await profileFile(file, seen, buf);
    } catch (e) {
      const why = skipReason(e);
      if (!why) throw e;
      result.skipped[why]++;
      opts.onFile?.(n + 1, files.length);
      continue;
    }
    if (seen.size >= MAX_HASHES) result.hashSetFull = true;
    add(result.all, fp);
    add(file.kind === 'main' ? result.main : result.subagent, fp);
    result.largest.push(fp);
    result.largest.sort((a, b) => b.bytes - a.bytes || byPath(a, b));
    if (result.largest.length > top) result.largest.length = top;
    opts.onFile?.(n + 1, files.length);
  }

  result.seconds = Number(process.hrtime.bigint() - started) / 1e9;
  result.peakRssMiB = Math.round(process.resourceUsage().maxRSS / 1024); // maxRSS is in KiB
  return result;
}

/** Why a file that failed to read is skipped rather than ending the run, if it is. */
function skipReason(e: unknown): 'vanished' | 'unreadable' | 'changed' | undefined {
  if (e instanceof FileChangedError) return 'changed';
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return 'vanished';
  if (code === 'EACCES' || code === 'EPERM') return 'unreadable';
  return undefined;
}

/** A file was shorter than its listed size when read: it changed during the run. */
export class FileChangedError extends Error {
  constructor(path: string) {
    super(`${path} shrank while it was being read`);
    this.name = 'FileChangedError';
  }
}

async function profileFile(file: TranscriptFile, seen: HashSet64, buf: Buffer): Promise<FileProfile> {
  const fp: FileProfile = { ...zero(), files: 1, rel: file.rel, kind: file.kind, largestRecord: 0 };
  let strings = 0; // bytes in the current record's string values, counted apart from the format

  const onRecord = (r: RecordProfile): void => {
    let attributed = 0;
    for (const c of CATEGORIES) attributed += r.tally[c];
    if (attributed > r.bytes) throw new AttributionError(file.rel, fp.records + 1, attributed, r.bytes);
    fp.records++;
    fp.largestRecord = Math.max(fp.largestRecord, r.bytes);
    for (const c of CATEGORIES) fp.tally[c] += r.tally[c];
    // the bytes around the strings (keys, numbers, punctuation, whitespace) and the line feed
    fp.tally.structure += r.bytes - strings + (r.terminated ? 1 : 0);
    if (!r.terminated) fp.unterminated = 1;
    for (const t of r.toolResults) {
      fp.toolResults++;
      fp.condensedOutput += condensedSize(t);
    }
    for (const h of r.outputHashes) {
      if (seen.has(h.hash)) fp.repeatedOutput += h.bytes;
      else if (seen.size < MAX_HASHES) seen.add(h.hash);
    }
  };
  const format = new ClaudeCodeRecords(onRecord);
  const account: ScanHandler = {
    open: (kind) => { format.open(kind); },
    close: () => { format.close(); },
    key: (name) => { format.key(name); },
    string: (bytes, text, hash) => { strings += bytes; format.string(bytes, text, hash); },
    primitive: (raw) => { format.primitive(raw); },
    record: (bytes, terminated) => { format.record(bytes, terminated); strings = 0; },
    malformed: (bytes, terminated) => {
      format.malformed();
      fp.malformedLines++;
      fp.malformedBytes += bytes + (terminated ? 1 : 0);
      strings = 0;
    },
    blank: (bytes, terminated) => { fp.tally.structure += bytes + (terminated ? 1 : 0); },
    incomplete: (bytes) => {
      format.incomplete();
      fp.partialTails = 1;
      fp.partialTailBytes += bytes;
      strings = 0;
    },
  };

  const scanner = new JsonlScanner(account);
  const fh = await open(file.path, 'r');
  try {
    let pos = 0;
    while (pos < file.bytes) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, file.bytes - pos), pos);
      if (bytesRead === 0) throw new FileChangedError(file.path);
      scanner.write(buf.subarray(0, bytesRead));
      pos += bytesRead;
    }
  } finally {
    await fh.close();
  }
  scanner.end();
  fp.bytes = file.bytes;
  return fp;
}
