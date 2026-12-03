// Claude Code's folder layout: the transcripts under a projects folder (~/.claude/projects).
//
//   <project>/<session>.jsonl                       a main session
//   <project>/<session>/subagents/<agent>.jsonl     an agent that session started
//
// Only those two positions are read. Files whose names start with `_` are skipped (Claude Code
// and other tools keep indexes beside the transcripts that way), as are other files and deeper
// folders. A folder that cannot be read is counted and skipped, not fatal.

import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface TranscriptFile {
  path: string;
  /** The path under the projects folder, with `/` separators. */
  rel: string;
  project: string;
  kind: 'main' | 'subagent';
  /** The size when listed: what the profile reads, however the file changes afterwards. */
  bytes: number;
}

export interface Listing {
  files: TranscriptFile[];
  /** Folders that could not be read. */
  unreadableFolders: number;
}

/** A `*` wildcard match on a project folder name. */
export function matchesGlob(name: string, glob: string): boolean {
  const re = new RegExp(`^${glob.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(name);
}

const isTranscript = (name: string): boolean => name.endsWith('.jsonl') && !name.startsWith('_');
const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

export async function listTranscripts(root: string, exclude: readonly string[] = []): Promise<Listing> {
  let projects;
  try {
    projects = await readdir(root, { withFileTypes: true });
  } catch (e) {
    if (code(e) === 'ENOENT') throw new Error(`no such folder: ${root}`);
    if (code(e) === 'ENOTDIR') throw new Error(`not a folder: ${root}`);
    throw e;
  }
  const listing: Listing = { files: [], unreadableFolders: 0 };
  const list = async (dir: string): Promise<Dirent[] | undefined> => {
    try {
      return await readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (code(e) !== 'ENOENT' && code(e) !== 'ENOTDIR') listing.unreadableFolders++;
      return undefined; // vanished since it was seen, or unreadable
    }
  };
  const addFile = async (path: string, rel: string, project: string, kind: TranscriptFile['kind']): Promise<void> => {
    try {
      listing.files.push({ path, rel, project, kind, bytes: (await stat(path)).size });
    } catch (e) {
      if (code(e) !== 'ENOENT') throw e; // vanished before it was listed: not part of the snapshot
    }
  };

  for (const p of projects) {
    if (!p.isDirectory() || exclude.some((g) => matchesGlob(p.name, g))) continue;
    const projectDir = join(root, p.name);
    for (const e of (await list(projectDir)) ?? []) {
      if (e.isFile() && isTranscript(e.name)) {
        await addFile(join(projectDir, e.name), `${p.name}/${e.name}`, p.name, 'main');
      } else if (e.isDirectory()) {
        const agentsDir = join(projectDir, e.name, 'subagents');
        for (const a of (await list(agentsDir)) ?? []) {
          if (a.isFile() && isTranscript(a.name)) {
            await addFile(join(agentsDir, a.name), `${p.name}/${e.name}/subagents/${a.name}`, p.name, 'subagent');
          }
        }
      }
    }
  }
  listing.files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return listing;
}
