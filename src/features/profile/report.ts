// The profile as a short text report (or JSON). It prints totals and file names only: no
// transcript content is ever shown.

import type { CorpusProfile, Totals } from './profile.ts';

const MiB = 1048576;
const mb = (n: number): string => (n / MiB >= 100 ? (n / MiB).toFixed(0) : (n / MiB).toFixed(1));
const pct = (n: number, of: number): string => (of > 0 ? `${((100 * n) / of).toFixed(1)}%` : '-');

/** The report's groups, from the attribution categories. */
export function groups(t: Totals): [label: string, bytes: number][] {
  const c = t.tally;
  return [
    ['Conversation (your turns, agent prose)', c.userText + c.assistantText],
    ['Thinking', c.thinking],
    ['Thinking signatures', c.signature],
    ['Tool calls (inputs)', c.toolInput],
    ['Tool output', c.toolOutput],
    ['Tool output from errors', c.toolError],
    ['Second copy of each tool result', c.resultCopy],
    ['Images', c.image],
    ['Other text', c.otherText],
    ['Structure (ids, timestamps, keys)', c.structure],
  ];
}

/** The profile's own invariant: every byte is attributed once (categories plus one newline a record). */
export function unaccountedBytes(t: Totals): number {
  let sum = t.records + t.malformed;
  for (const [, bytes] of groups(t)) sum += bytes;
  return t.bytes - sum;
}

/** Bytes left if tool output were cut to head and tail, and the result copies, images and signatures dropped. */
export function condensedBytes(t: Totals): number {
  const c = t.tally;
  return t.bytes - c.toolOutput - c.toolError - c.resultCopy - c.image - c.signature + t.condensedOutput;
}

export function renderText(p: CorpusProfile): string {
  const lines: string[] = [];
  const { all, main, subagent } = p;
  lines.push(`Profile of ${p.root}`);
  lines.push(`${all.files} transcripts (${main.files} main, ${subagent.files} subagent), ${mb(all.bytes)} MiB, ${all.records} records${all.malformed ? `, ${all.malformed} malformed` : ''}`);
  lines.push('');
  lines.push(`${'Where the bytes are'.padEnd(42)}${'MiB'.padStart(9)}${'all'.padStart(8)}${'main'.padStart(8)}${'subagent'.padStart(10)}`);
  const ga = groups(all), gm = groups(main), gs = groups(subagent);
  ga.forEach(([label, bytes], i) => {
    lines.push(`${label.padEnd(42)}${mb(bytes).padStart(9)}${pct(bytes, all.bytes).padStart(8)}${pct(gm[i]![1], main.bytes).padStart(8)}${pct(gs[i]![1], subagent.bytes).padStart(10)}`);
  });
  lines.push('');
  const repeat = all.repeatedOutput;
  lines.push(`Tool output repeated verbatim elsewhere in the corpus: ${mb(repeat)} MiB (${pct(repeat, all.tally.toolOutput)} of tool output)${p.hashSetFull ? ', a lower bound' : ''}`);
  const kept = condensedBytes(all);
  lines.push(`If each tool result kept only its head and tail and the copies, images and signatures were dropped: ${mb(kept)} MiB (${pct(kept, all.bytes)} of today)`);
  lines.push('');
  lines.push('Largest transcripts');
  for (const f of p.largest) {
    const bulk = f.tally.toolOutput + f.tally.toolError + f.tally.resultCopy;
    lines.push(`  ${mb(f.bytes).padStart(8)} MiB  ${pct(bulk, f.bytes).padStart(6)} tool output  ${f.kind.padEnd(8)}  ${f.rel}`);
  }
  lines.push('');
  const off = unaccountedBytes(all);
  lines.push(off === 0
    ? 'Check: every byte is accounted for (the categories add up to the files\' sizes)'
    : `WARNING: ${off} bytes are not accounted for; the attribution is wrong somewhere, please report it`);
  lines.push(`Read in ${p.seconds.toFixed(1)} s (${mb(all.bytes / Math.max(p.seconds, 1e-9))} MiB/s), peak memory ${p.peakRssMiB} MiB`);
  return lines.join('\n');
}

export function renderJson(p: CorpusProfile): string {
  return JSON.stringify(p, null, 2);
}
