// A what-if for the profile: how large the corpus would be if each tool result kept only its
// head and tail, and the result copies, media and signatures were dropped.

import type { ToolResult } from '../../formats/claude-code/index.ts';

/** What a condensed tool result keeps: its head and tail, more for an error. */
export const CONDENSED_OUTPUT = 1536;
export const CONDENSED_ERROR = 4096;

export function condensedSize(r: ToolResult): number {
  return Math.min(r.bytes, r.isError ? CONDENSED_ERROR : CONDENSED_OUTPUT);
}
