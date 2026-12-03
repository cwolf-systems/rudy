// Where the string bytes of a Claude Code transcript go, attributed from the scanner's events.
//
// A transcript is JSON Lines: one record per event. The text a person or an analysis cares about
// (your turns, the agent's prose, which tools it called) sits beside much larger payloads: tool
// output, a second structured copy of each tool result, base64 images and documents, thinking
// signatures. Each string value's bytes are attributed by where they sit in the record:
//
//   message.content (a string, or text blocks)     your turns or the agent's prose, by role
//   thinking / signature, redacted_thinking.data   thinking, signatures and redacted thinking
//   tool_use and server_tool_use input              tool calls
//   tool_result content                             tool output, or output from errors
//   toolUseResult (anything under it)               the second copy of a tool result
//   source.data of an image or document             images and documents (not in a tool input)
//   anywhere else: up to SMALL_MAX bytes            structure (ids, timestamps, names, types)
//                  longer                           other text (system messages, attachments,
//                                                   summaries, block kinds this model doesn't know)
//
// Only string values are attributed here. Everything outside them (keys, numbers, punctuation,
// whitespace) is the caller's to count, which keeps a check on this attribution independent of
// it: the categories of a record must add up to the bytes of its strings.
//
// Content-block fields are attributed when the block closes, because a block's `type` may come
// after its payload in key order; text is attributed when the record closes, because it belongs
// to the user or the assistant by the record's role.

import { SMALL_MAX, type ScanHandler } from '../../lib/index.ts';

export const CATEGORIES = [
  'userText', 'assistantText', 'thinking', 'signature', 'toolInput', 'toolOutput', 'toolError',
  'resultCopy', 'media', 'otherText', 'structure',
] as const;
export type Category = (typeof CATEGORIES)[number];
export type Tally = Record<Category, number>;
export const emptyTally = (): Tally =>
  Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Tally;

export interface ToolResult {
  /** Bytes of the result's content (its base64 media excepted). */
  bytes: number;
  isError: boolean;
}

/** One record's attribution. */
export interface RecordProfile {
  /** The record's bytes, without its line feed. */
  bytes: number;
  terminated: boolean;
  type: string | undefined;
  /** The record's string values by category, in encoded bytes without their quotes. */
  tally: Tally;
  toolResults: ToolResult[];
  /** Hashes of tool outputs of HASH_MIN bytes or more, for de-duplication. */
  outputHashes: { hash: string; bytes: number }[];
}

// What a container is, for attribution: the record, its message, the content array, one block
// in it, or anything else.
const RECORD = 0, MESSAGE = 1, CONTENT = 2, BLOCK = 3, OTHER = 4;
type Role = typeof RECORD | typeof MESSAGE | typeof CONTENT | typeof BLOCK | typeof OTHER;

interface Frame {
  role: Role;
  key: string | undefined; // the last key read in this object
}

interface Block extends Frame {
  type: string | undefined;
  isError: boolean;
  /** String bytes per top-level field, and the part of them in short strings. */
  fields: Map<string, number>;
  short: Map<string, number>;
  media: number;
  hashes: { hash: string; bytes: number }[];
}

export class ClaudeCodeRecords implements ScanHandler {
  private readonly onRecord: (r: RecordProfile) => void;
  private stack: Frame[] = [];
  private block: Block | undefined; // the enclosing content block
  private blockDepth = -1; // its index in the stack
  private recType: string | undefined;
  private role: string | undefined;
  private tally = emptyTally();
  private pendingText = 0; // text whose owner (user or assistant) is decided at record end
  private hashes: { hash: string; bytes: number }[] = [];
  private toolResults: ToolResult[] = [];

  constructor(onRecord: (r: RecordProfile) => void) {
    this.onRecord = onRecord;
  }

  open(kind: 'object' | 'array'): void {
    const depth = this.stack.length;
    const parent = this.stack[depth - 1];
    let role: Role = OTHER;
    if (depth === 0) role = kind === 'object' ? RECORD : OTHER;
    else if (parent!.role === RECORD && parent!.key === 'message' && kind === 'object') role = MESSAGE;
    else if (parent!.role === MESSAGE && parent!.key === 'content' && kind === 'array') role = CONTENT;
    else if (parent!.role === CONTENT && kind === 'object' && !this.block) role = BLOCK;
    if (role === BLOCK) {
      const block: Block = {
        role, key: undefined, type: undefined, isError: false, fields: new Map(), short: new Map(), media: 0, hashes: [],
      };
      this.block = block;
      this.blockDepth = depth;
      this.stack.push(block);
    } else {
      this.stack.push({ role, key: undefined });
    }
  }

  close(): void {
    const frame = this.stack.pop();
    if (frame && frame === this.block) {
      this.closeBlock(this.block);
      this.block = undefined;
      this.blockDepth = -1;
    }
  }

  key(name: string): void {
    const top = this.stack[this.stack.length - 1];
    if (top) top.key = name;
  }

  string(bytes: number, text: string | undefined, hash: string | undefined): void {
    const depth = this.stack.length;
    const top = this.stack[depth - 1];
    if (!top) { this.elsewhere(bytes); return; } // a record that is a bare string
    const record = this.stack[0]!;
    const block = this.block;
    if (!block && record.role === RECORD && record.key === 'toolUseResult') {
      this.tally.resultCopy += bytes;
      return;
    }
    if (block) {
      if (top === block && block.key === 'type') block.type = text;
      const field = block.key ?? '';
      if (field !== 'input' && top.key === 'data' && this.stack[depth - 2]?.key === 'source') {
        block.media += bytes; // the base64 payload of an image or document, on its own or in a result
        return;
      }
      block.fields.set(field, (block.fields.get(field) ?? 0) + bytes);
      if (bytes <= SMALL_MAX) block.short.set(field, (block.short.get(field) ?? 0) + bytes);
      if (hash && field === 'content') block.hashes.push({ hash, bytes });
      return;
    }
    if (top.role === RECORD && top.key === 'type') { this.recType = text; this.tally.structure += bytes; return; }
    if (top.role === MESSAGE && top.key === 'role') { this.role = text; this.tally.structure += bytes; return; }
    if (top.role === MESSAGE && top.key === 'content') { this.pendingText += bytes; return; }
    this.elsewhere(bytes);
  }

  primitive(raw: string): void {
    const block = this.block;
    if (block && this.stack.length - 1 === this.blockDepth && block.key === 'is_error' && raw === 'true') block.isError = true;
  }

  record(bytes: number, terminated: boolean): void {
    const t = this.tally;
    const owner = this.role ?? this.recType;
    if (owner === 'user') t.userText += this.pendingText;
    else if (owner === 'assistant') t.assistantText += this.pendingText;
    else t.otherText += this.pendingText;
    this.onRecord({
      bytes, terminated, type: this.recType, tally: t, toolResults: this.toolResults, outputHashes: this.hashes,
    });
    this.resetRecord();
  }

  malformed(): void {
    this.resetRecord();
  }

  incomplete(): void {
    this.resetRecord();
  }

  blank(): void {}

  /** A string in a position this model doesn't know: short ones are structure, long ones text. */
  private elsewhere(bytes: number): void {
    if (bytes <= SMALL_MAX) this.tally.structure += bytes;
    else this.tally.otherText += bytes;
  }

  private resetRecord(): void {
    this.stack.length = 0;
    this.block = undefined;
    this.blockDepth = -1;
    this.recType = undefined;
    this.role = undefined;
    this.tally = emptyTally();
    this.pendingText = 0;
    this.hashes = [];
    this.toolResults = [];
  }

  private closeBlock(b: Block): void {
    const t = this.tally;
    const take = (name: string): number => {
      const v = b.fields.get(name) ?? 0;
      b.fields.delete(name);
      b.short.delete(name);
      return v;
    };
    switch (b.type) {
      case 'text':
        this.pendingText += take('text');
        break;
      case 'thinking':
        t.thinking += take('thinking');
        t.signature += take('signature');
        break;
      case 'redacted_thinking':
        t.signature += take('data'); // encrypted thinking: as opaque as a signature
        break;
      case 'tool_use':
      case 'server_tool_use':
        t.toolInput += take('input');
        break;
      case 'tool_result': {
        const out = take('content');
        this.toolResults.push({ bytes: out, isError: b.isError });
        if (b.isError) t.toolError += out;
        else { t.toolOutput += out; for (const h of b.hashes) this.hashes.push(h); }
        break;
      }
      default:
        break; // image and document blocks keep only their media; unknown kinds keep nothing
    }
    t.media += b.media;
    // what remains (ids, tool names, media types, unknown fields): short strings are structure
    for (const [field, all] of b.fields) {
      const short = b.short.get(field) ?? 0;
      t.structure += short;
      t.otherText += all - short;
    }
  }
}
