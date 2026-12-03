// Synthetic Claude Code transcripts, for tests and benchmarks. No real session is ever needed:
// the generator writes records of every kind the model attributes (prose, thinking, tool calls,
// tool output and errors, the second result copy, images), with escapes, non-ASCII text, block
// keys in unusual orders, and outputs repeated across sessions, from a seeded random source.

import { createWriteStream, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type Rng = () => number;

/** mulberry32: a small, fast, seeded generator. */
export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ['agent', 'build', 'review', 'merge', 'terrain', 'cache', 'fix', 'the', 'and', 'tests', 'pass', 'résumé', 'naïve', '数据', 'déjà', 'emoji🙂'];
const PUNCT = ['"quoted"', 'back\\slash', 'tab\there', 'new\nline', 'brace {', '} close', '[array]', 'comma,'];

export function text(rng: Rng, words: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) {
    out.push(rng() < 0.08 ? PUNCT[Math.floor(rng() * PUNCT.length)]! : WORDS[Math.floor(rng() * WORDS.length)]!);
  }
  return out.join(' ');
}

const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
const id = (rng: Rng, prefix: string): string => `${prefix}_${Math.floor(rng() * 1e12).toString(36)}`;

export interface SessionOptions {
  turns: number;
  /** Typical tool output size in words; a few outputs are much larger. */
  outputWords: number;
  /** Outputs shared across sessions, to exercise de-duplication. */
  shared?: readonly string[];
}

/** One session's records, each a JSON line without its newline. */
export function* sessionLines(rng: Rng, opts: SessionOptions): Generator<string> {
  const sessionId = id(rng, 'sess');
  const base = { parentUuid: null, isSidechain: false, userType: 'external', cwd: '/work/project', sessionId, version: '2.0.0', gitBranch: 'main' };
  const stamp = (): string => new Date(1_780_000_000_000 + Math.floor(rng() * 1e9)).toISOString();
  for (let turn = 0; turn < opts.turns; turn++) {
    yield JSON.stringify({ ...base, type: 'user', message: { role: 'user', content: text(rng, 5 + Math.floor(rng() * 40)) }, uuid: id(rng, 'u'), timestamp: stamp() });
    const toolId = id(rng, 'toolu');
    const blocks: object[] = [];
    if (rng() < 0.6) blocks.push({ type: 'thinking', thinking: text(rng, 20 + Math.floor(rng() * 80)), signature: Buffer.from(text(rng, 30)).toString('base64') });
    blocks.push({ type: 'text', text: text(rng, 10 + Math.floor(rng() * 60)) });
    const tool = pick(rng, ['Bash', 'Read', 'Edit', 'Grep'] as const);
    // keys deliberately sometimes in an unusual order: the payload before the block's type
    blocks.push(rng() < 0.3
      ? { input: { command: text(rng, 8), description: text(rng, 6) }, name: tool, id: toolId, type: 'tool_use' }
      : { type: 'tool_use', id: toolId, name: tool, input: { command: text(rng, 8), description: text(rng, 6) } });
    yield JSON.stringify({ ...base, type: 'assistant', message: { id: id(rng, 'msg'), role: 'assistant', model: 'model-x', content: blocks, usage: { input_tokens: Math.floor(rng() * 9000), output_tokens: Math.floor(rng() * 900) } }, uuid: id(rng, 'u'), timestamp: stamp() });

    const isError = rng() < 0.1;
    const big = rng() < 0.05 ? 50 : 1;
    const output = opts.shared && rng() < 0.2 ? pick(rng, opts.shared) : text(rng, Math.floor(opts.outputWords * big * (0.2 + rng())));
    const withImage = rng() < 0.03;
    const content = withImage
      ? [{ type: 'text', text: output }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(text(rng, 200)).toString('base64') } }]
      : output;
    const result = rng() < 0.3
      ? { content, is_error: isError, tool_use_id: toolId, type: 'tool_result' }
      : { tool_use_id: toolId, type: 'tool_result', content, is_error: isError };
    yield JSON.stringify({ ...base, type: 'user', message: { role: 'user', content: [result] }, toolUseResult: { stdout: output, stderr: isError ? text(rng, 10) : '', interrupted: false }, uuid: id(rng, 'u'), timestamp: stamp() });
  }
  if (rng() < 0.3) yield JSON.stringify({ type: 'summary', summary: text(rng, 12), leafUuid: id(rng, 'u') });
}

export interface CorpusOptions {
  seed: number;
  projects: number;
  sessionsPerProject: number;
  subagentsPerSession: number;
  turns: number;
  outputWords: number;
}

/** Write a corpus laid out like ~/.claude/projects. Returns its total size in bytes. */
export async function writeCorpus(root: string, o: CorpusOptions): Promise<number> {
  const rng = seeded(o.seed);
  const shared = Array.from({ length: 20 }, () => text(rng, o.outputWords * 2));
  let bytes = 0;
  const writeLines = async (path: string, lines: Iterable<string>): Promise<void> => {
    const out = createWriteStream(path);
    for (const line of lines) {
      bytes += Buffer.byteLength(line) + 1;
      if (!out.write(`${line}\n`)) await new Promise<void>((r) => out.once('drain', () => r()));
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
  };
  for (let p = 0; p < o.projects; p++) {
    const project = join(root, `-work-project-${p}`);
    mkdirSync(project, { recursive: true });
    for (let s = 0; s < o.sessionsPerProject; s++) {
      const session = `session-${p}-${s}`;
      await writeLines(join(project, `${session}.jsonl`), sessionLines(rng, { turns: o.turns, outputWords: o.outputWords, shared }));
      if (o.subagentsPerSession > 0) {
        const dir = join(project, session, 'subagents');
        mkdirSync(dir, { recursive: true });
        for (let a = 0; a < o.subagentsPerSession; a++) {
          await writeLines(join(dir, `agent-${p}${s}${a}.jsonl`), sessionLines(rng, { turns: Math.max(2, Math.floor(o.turns / 2)), outputWords: o.outputWords, shared }));
        }
      }
    }
  }
  return bytes;
}
