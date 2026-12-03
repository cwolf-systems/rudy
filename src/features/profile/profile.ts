// Profile a corpus: stream every transcript once and add up where its bytes go.
//
// Files are read one at a time into one reused 1 MiB buffer, so memory is the scanner's state
// plus the de-duplication set, whatever the corpus size. The set holds a 64-bit hash per
// distinct tool output of 1 KiB or more, in flat typed arrays (about 11-21 bytes each); past
// MAX_HASHES distinct outputs it stops growing and the repeat figure becomes a lower bound (the
// report says so).

import { open } from 'node:fs/promises';
import { ClaudeCodeRecords, CATEGORIES, emptyTally, type Tally } from '../../formats/claude-code/index.js';
import { HashSet64, JsonlScanner } from '../../lib/index.js';
import { listTranscripts, type TranscriptFile } from './walk.js';

export const MAX_HASHES = 2_000_000;

// One read buffer, reused for every chunk of every file: reading allocates nothing. Files are
// profiled one at a time, so a single buffer is never shared.
const CHUNK = Buffer.allocUnsafe(1 << 20);

export interface Totals {
  files: number;
  bytes: number;
  records: number;
  malformed: number;
  tally: Tally;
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
  largest: FileProfile[];
  hashSetFull: boolean;
  seconds: number;
  peakRssMiB: number;
}

const zero = (): Totals => ({
  files: 0, bytes: 0, records: 0, malformed: 0, tally: emptyTally(),
  toolResults: 0, condensedOutput: 0, repeatedOutput: 0,
});

function add(into: Totals, from: Totals): void {
  into.files += from.files;
  into.bytes += from.bytes;
  into.records += from.records;
  into.malformed += from.malformed;
  into.toolResults += from.toolResults;
  into.condensedOutput += from.condensedOutput;
  into.repeatedOutput += from.repeatedOutput;
  for (const c of CATEGORIES) into.tally[c] += from.tally[c];
}

export interface ProfileOptions {
  exclude?: readonly string[];
  top?: number;
  onFile?: (done: number, total: number) => void;
}

export async function profileCorpus(root: string, opts: ProfileOptions = {}): Promise<CorpusProfile> {
  const started = process.hrtime.bigint();
  let peakRss = process.memoryUsage.rss();
  const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage.rss()); }, 200);
  sampler.unref();

  const files = await listTranscripts(root, opts.exclude ?? []);
  const seen = new HashSet64();
  const result: CorpusProfile = {
    root, all: zero(), main: zero(), subagent: zero(), largest: [], hashSetFull: false, seconds: 0, peakRssMiB: 0,
  };
  const top = opts.top ?? 10;

  for (const [n, file] of files.entries()) {
    const fp = await profileFile(file, seen);
    if (seen.size >= MAX_HASHES) result.hashSetFull = true;
    add(result.all, fp);
    add(file.kind === 'main' ? result.main : result.subagent, fp);
    result.largest.push(fp);
    result.largest.sort((a, b) => b.bytes - a.bytes);
    if (result.largest.length > top) result.largest.length = top;
    opts.onFile?.(n + 1, files.length);
  }

  clearInterval(sampler);
  peakRss = Math.max(peakRss, process.memoryUsage.rss());
  result.seconds = Number(process.hrtime.bigint() - started) / 1e9;
  result.peakRssMiB = Math.round(peakRss / 1048576);
  return result;
}

export async function profileFile(file: TranscriptFile, seen: HashSet64): Promise<FileProfile> {
  const fp: FileProfile = { ...zero(), files: 1, rel: file.rel, kind: file.kind, largestRecord: 0 };
  const records = new ClaudeCodeRecords(
    (r) => {
      fp.records++;
      fp.bytes += r.bytes + 1; // the record and its newline
      fp.largestRecord = Math.max(fp.largestRecord, r.bytes);
      for (const c of CATEGORIES) fp.tally[c] += r.tally[c];
      fp.toolResults += r.toolResults;
      fp.condensedOutput += r.condensedOutput;
      for (const h of r.outputHashes) {
        if (seen.has(h.hash)) fp.repeatedOutput += h.bytes;
        else if (seen.size < MAX_HASHES) seen.add(h.hash);
      }
    },
    (bytes) => { fp.malformed++; fp.bytes += bytes + 1; fp.tally.structure += bytes; },
  );
  const scanner = new JsonlScanner(records);
  const fh = await open(file.path, 'r');
  try {
    for (;;) {
      const { bytesRead } = await fh.read(CHUNK, 0, CHUNK.length, null);
      if (bytesRead === 0) break;
      scanner.write(CHUNK.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  scanner.end();
  fp.bytes = Math.min(fp.bytes, file.bytes); // a final record without a newline
  return fp;
}
