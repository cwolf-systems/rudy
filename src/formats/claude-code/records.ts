// Where the bytes of a Claude Code transcript go, attributed from the scanner's events.
//
// A transcript is JSON Lines: one record per event. The text a person or an analysis cares about
// (your turns, the agent's prose, which tools it called) sits beside much larger payloads: tool
// output, a second structured copy of each tool result, images and thinking signatures. Each
// string's bytes are attributed by where they sit in the record; everything else (keys, numbers,
// ids, timestamps, punctuation) is the record's remainder, `structure`.
//
// Content-block fields are attributed when the block closes, because a block's `type` may come
// after its payload in key order; text is attributed when the record closes, because it belongs
// to the user or the assistant by the record's role.

import type { ScanHandler } from '../../lib/index.ts';

export const CATEGORIES = [
  'userText', 'assistantText', 'thinking', 'signature', 'toolInput', 'toolOutput', 'toolError',
  'resultCopy', 'image', 'otherText', 'structure',
] as const;
export type Category = (typeof CATEGORIES)[number];
export type Tally = Record<Category, number>;
export const emptyTally = (): Tally =>
  Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Tally;

/** One record's attribution, plus the tool-output hashes it carried (for de-duplication). */
export interface RecordProfile {
  bytes: number;
  type: string | undefined;
  tally: Tally;
  outputHashes: { hash: string; bytes: number }[];
  /** Tool results in the record, and their output if each were cut to its head and tail. */
  toolResults: number;
  condensedOutput: number;
}

/** What a condensed tool result keeps: its head and tail, more for an error. */
export const CONDENSED_OUTPUT = 1536;
export const CONDENSED_ERROR = 4096;

// What a container is, for attribution: the record, its message, the content array, one block
// in it, or anything else (whose strings belong to the nearest enclosing role above).
const RECORD = 0, MESSAGE = 1, CONTENT = 2, BLOCK = 3, OTHER = 4;
type Role = typeof RECORD | typeof MESSAGE | typeof CONTENT | typeof BLOCK | typeof OTHER;

interface Frame {
  role: Role;
  key: string | undefined; // the last key read in this object
  // a content block's state
  type?: string | undefined;
  isError?: boolean;
  fields?: Map<string, number>;
  imageBytes?: number;
  hashes?: { hash: string; bytes: number }[];
}

export class ClaudeCodeRecords implements ScanHandler {
  private stack: Frame[] = [];
  private block = -1; // index of the enclosing content block in the stack, or -1
  private recType: string | undefined;
  private role: string | undefined;
  private tally = emptyTally();
  private pendingText = 0; // text whose owner (user or assistant) is decided at record end
  private hashes: { hash: string; bytes: number }[] = [];
  private toolResults = 0;
  private condensedOutput = 0;

  private readonly onRecord: (r: RecordProfile) => void;
  private readonly onMalformed: (bytes: number) => void;

  constructor(onRecord: (r: RecordProfile) => void, onMalformed: (bytes: number) => void = () => {}) {
    this.onRecord = onRecord;
    this.onMalformed = onMalformed;
  }

  open(kind: 'object' | 'array'): void {
    const depth = this.stack.length;
    const parent = this.stack[depth - 1];
    let role: Role = OTHER;
    if (depth === 0) role = kind === 'object' ? RECORD : OTHER;
    else if (parent!.role === RECORD && parent!.key === 'message' && kind === 'object') role = MESSAGE;
    else if (parent!.role === MESSAGE && parent!.key === 'content' && kind === 'array') role = CONTENT;
    else if (parent!.role === CONTENT && kind === 'object' && this.block < 0) role = BLOCK;
    const frame: Frame = { role, key: undefined };
    if (role === BLOCK) {
      frame.fields = new Map();
      frame.imageBytes = 0;
      frame.hashes = [];
      frame.isError = false;
      this.block = depth;
    }
    this.stack.push(frame);
  }

  close(): void {
    const frame = this.stack.pop();
    if (frame?.role === BLOCK) {
      this.closeBlock(frame);
      this.block = -1;
    }
  }

  key(name: string): void {
    const top = this.stack[this.stack.length - 1];
    if (top) top.key = name;
  }

  string(bytes: number, text: string | undefined, hash: string | undefined): void {
    const depth = this.stack.length;
    const top = this.stack[depth - 1];
    if (!top) { this.tally.otherText += bytes; return; }
    const record = this.stack[0]!;
    // the structured copy of a tool result: everything under the record's toolUseResult key
    if (this.block < 0 && record.role === RECORD && record.key === 'toolUseResult') {
      this.tally.resultCopy += bytes;
      return;
    }
    if (this.block >= 0) {
      const block = this.stack[this.block]!;
      if (top === block && block.key === 'type') block.type = text;
      const field = block.key ?? '';
      if (top !== block && top.key === 'data') {
        block.imageBytes! += bytes; // an image's base64 payload, inside a result or on its own
      } else {
        block.fields!.set(field, (block.fields!.get(field) ?? 0) + bytes);
        if (hash && field === 'content') block.hashes!.push({ hash, bytes });
      }
      return;
    }
    if (top.role === RECORD && top.key === 'type') { this.recType = text; return; }
    if (top.role === MESSAGE && top.key === 'role') { this.role = text; return; }
    if (top.role === MESSAGE && top.key === 'content') { this.pendingText += bytes; return; }
    // anything else is metadata: ids, timestamps, cwd, version, model names, summaries
  }

  primitive(raw: string): void {
    if (this.block < 0) return;
    const block = this.stack[this.block]!;
    if (this.stack.length - 1 === this.block && block.key === 'is_error' && raw === 'true') block.isError = true;
  }

  record(bytes: number): void {
    const t = this.tally;
    const owner = this.role ?? this.recType;
    if (owner === 'user') t.userText += this.pendingText;
    else if (owner === 'assistant') t.assistantText += this.pendingText;
    else t.otherText += this.pendingText;
    let attributed = 0;
    for (const c of CATEGORIES) if (c !== 'structure') attributed += t[c];
    t.structure = Math.max(0, bytes - attributed);
    this.onRecord({
      bytes, type: this.recType, tally: t, outputHashes: this.hashes,
      toolResults: this.toolResults, condensedOutput: this.condensedOutput,
    });
    this.resetRecord();
  }

  malformed(bytes: number): void {
    this.onMalformed(bytes);
    this.resetRecord();
  }

  incomplete(bytes: number): void {
    this.malformed(bytes);
  }

  blank(): void {}

  private resetRecord(): void {
    this.stack.length = 0;
    this.block = -1;
    this.recType = undefined;
    this.role = undefined;
    this.tally = emptyTally();
    this.pendingText = 0;
    this.hashes = [];
    this.toolResults = 0;
    this.condensedOutput = 0;
  }

  private closeBlock(b: Frame): void {
    const t = this.tally;
    const fields = b.fields!;
    const take = (name: string): number => { const v = fields.get(name) ?? 0; fields.delete(name); return v; };
    switch (b.type) {
      case 'text':
        this.pendingText += take('text');
        break;
      case 'thinking':
      case 'redacted_thinking':
        t.thinking += take('thinking') + take('data');
        t.signature += take('signature');
        break;
      case 'tool_use':
      case 'server_tool_use':
        t.toolInput += take('input');
        break;
      case 'tool_result': {
        const out = take('content');
        this.toolResults++;
        this.condensedOutput += Math.min(out, b.isError ? CONDENSED_ERROR : CONDENSED_OUTPUT);
        if (b.isError) t.toolError += out;
        else { t.toolOutput += out; this.hashes.push(...b.hashes!); }
        break;
      }
      case 'image':
        break; // its base64 payload is counted as image below
      default:
        for (const v of fields.values()) t.otherText += v; // a block kind this model doesn't know
        break;
    }
    t.image += b.imageBytes!;
    // what remains of a known block (ids, tool names, media types) is left to `structure`
  }
}
