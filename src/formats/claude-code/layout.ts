// Claude Code's folder layout: the transcript files under a projects folder: <project>/<session>.jsonl for main
// sessions and <project>/<session>/subagents/<agent>.jsonl for the agents a session started.

import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export interface TranscriptFile {
  path: string;
  rel: string;
  project: string;
  kind: 'main' | 'subagent';
  bytes: number;
}

/** A `*` wildcard match on a project folder name. */
export function matchesGlob(name: string, glob: string): boolean {
  const re = new RegExp(`^${glob.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(name);
}

export async function listTranscripts(root: string, exclude: readonly string[] = []): Promise<TranscriptFile[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files: TranscriptFile[] = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.jsonl') || e.name.startsWith('_')) continue;
    const path = join(e.parentPath, e.name);
    const rel = relative(root, path);
    const project = rel.split(sep)[0] ?? '';
    if (exclude.some((g) => matchesGlob(project, g))) continue;
    const kind = rel.split(sep).includes('subagents') ? 'subagent' : 'main';
    files.push({ path, rel, project, kind, bytes: (await stat(path)).size });
  }
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}
