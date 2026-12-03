// The profile as a short text report (or JSON). It prints totals and file names only: no
// transcript content is ever shown.

import type { CorpusProfile, Totals } from './profile.ts';

/** The version of the JSON report's shape; it changes when a field is renamed or removed. */
export const SCHEMA_VERSION = 1;

const MiB = 1048576;
const mb = (n: number): string => (n / MiB >= 100 ? (n / MiB).toFixed(0) : (n / MiB).toFixed(1));
const pct = (n: number, of: number): string => (of > 0 ? `${((100 * n) / of).toFixed(1)}%` : '-');

/** The report's rows, from the attribution categories and the lines that did not parse. */
export function groups(t: Totals): [label: string, bytes: number][] {
  const c = t.tally;
  const rows: [string, number][] = [
    ['Conversation (your turns, agent prose)', c.userText + c.assistantText],
    ['Thinking', c.thinking],
    ['Thinking signatures, redacted thinking', c.signature],
    ['Tool calls (inputs)', c.toolInput],
    ['Tool output', c.toolOutput],
    ['Tool output from errors', c.toolError],
    ['Second copy of each tool result', c.resultCopy],
    ['Images and documents (base64)', c.media],
    ['Other text (system, attachments, summaries)', c.otherText],
    ['Structure (keys, ids, timestamps, syntax)', c.structure],
  ];
  if (t.malformedBytes > 0) rows.push(['Malformed lines', t.malformedBytes]);
  if (t.partialTailBytes > 0) rows.push(['Partial last lines', t.partialTailBytes]);
  return rows;
}

/**
 * The profile's invariant: the files' listed sizes, less every byte placed somewhere (a category,
 * a malformed line, a partial last line). Zero when the accounting is right.
 */
export function unaccountedBytes(t: Totals): number {
  let sum = t.malformedBytes + t.partialTailBytes;
  for (const v of Object.values(t.tally)) sum += v;
  return t.bytes - sum;
}

/** Bytes left if tool output were cut to head and tail, and the result copies, media and signatures dropped. */
export function condensedBytes(t: Totals): number {
  const c = t.tally;
  return t.bytes - c.toolOutput - c.toolError - c.resultCopy - c.media - c.signature + t.condensedOutput;
}

export function renderText(p: CorpusProfile): string {
  const lines: string[] = [];
  const { all, main, subagent } = p;
  lines.push(`Profile of ${p.root}`);
  lines.push(`${all.files} transcripts (${main.files} main, ${subagent.files} subagent), ${mb(all.bytes)} MiB, ${all.records} records${all.malformedLines ? `, ${all.malformedLines} malformed lines` : ''}`);
  const { vanished, unreadable, changed, unreadableFolders } = p.skipped;
  if (vanished + unreadable + changed + unreadableFolders > 0) {
    lines.push(`Skipped: ${vanished} transcripts gone before they were read, ${unreadable} unreadable, ${changed} shrank while read; ${unreadableFolders} unreadable folders`);
  }
  lines.push('');
  lines.push(`${'Where the bytes are'.padEnd(44)}${'MiB'.padStart(9)}${'all'.padStart(8)}${'main'.padStart(8)}${'subagent'.padStart(10)}`);
  const ga = groups(all), gm = groups(main), gs = groups(subagent);
  const at = (rows: [string, number][], label: string): number => rows.find(([l]) => l === label)?.[1] ?? 0;
  for (const [label, bytes] of ga) {
    lines.push(`${label.padEnd(44)}${mb(bytes).padStart(9)}${pct(bytes, all.bytes).padStart(8)}${pct(at(gm, label), main.bytes).padStart(8)}${pct(at(gs, label), subagent.bytes).padStart(10)}`);
  }
  lines.push('');
  const repeat = all.repeatedOutput;
  lines.push(`Tool output repeated verbatim elsewhere in the corpus: ${mb(repeat)} MiB (${pct(repeat, all.tally.toolOutput)} of tool output)${p.hashSetFull ? ', a lower bound' : ''}`);
  const kept = condensedBytes(all);
  lines.push(`If each tool result kept only its head and tail and the copies, media and signatures were dropped: ${mb(kept)} MiB (${pct(kept, all.bytes)} of today)`);
  if (all.partialTails > 0) {
    lines.push(`${all.partialTails} transcripts end mid-record (still being written, or cut off): ${all.partialTailBytes} bytes counted as partial, not parsed`);
  }
  if (all.unterminated > 0) lines.push(`${all.unterminated} transcripts end without a final line feed (their last record is counted)`);
  lines.push('');
  lines.push('Largest transcripts');
  for (const f of p.largest) {
    const bulk = f.tally.toolOutput + f.tally.toolError + f.tally.resultCopy;
    lines.push(`  ${mb(f.bytes).padStart(8)} MiB  ${pct(bulk, f.bytes).padStart(6)} tool output  ${f.kind.padEnd(8)}  ${f.rel}`);
  }
  lines.push('');
  const off = unaccountedBytes(all);
  lines.push(off === 0
    ? 'Check passed: every byte of the listed file sizes is in exactly one row above'
    : `CHECK FAILED: ${off} bytes are unaccounted for; the attribution is wrong somewhere, please report it`);
  lines.push(`Read in ${p.seconds.toFixed(1)} s (${mb(all.bytes / Math.max(p.seconds, 1e-9))} MiB/s), peak memory ${p.peakRssMiB} MiB`);
  return lines.join('\n');
}

export function renderJson(p: CorpusProfile): string {
  return JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...p, unaccountedBytes: unaccountedBytes(p.all) }, null, 2);
}
