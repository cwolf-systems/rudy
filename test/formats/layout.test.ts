import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listTranscripts, matchesGlob } from '../../src/formats/claude-code/index.ts';

function tree(paths: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'rudy-layout-'));
  for (const p of paths) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), '{}\n');
  }
  return root;
}

describe('Claude Code layout', () => {
  it('reads sessions and their subagents at their expected positions only, in a fixed order', async () => {
    const root = tree([
      'proj-b/s2.jsonl',
      'proj-a/s1.jsonl',
      'proj-a/S0.jsonl',
      'proj-a/s1/subagents/agent-1.jsonl',
      'proj-a/s1/subagents/_index.jsonl', // skipped: starts with _
      'proj-a/_sessions.jsonl', // skipped: starts with _
      'proj-a/subagents/s3.jsonl', // a folder named subagents in the session position: not a subagent
      'proj-a/s1/subagents/deeper/agent-2.jsonl', // too deep
      'proj-a/s1/other/agent-3.jsonl', // not under subagents
      'proj-a/notes.txt',
      'top-level.jsonl', // not in a project
    ]);
    const { files, unreadableFolders } = await listTranscripts(root);
    expect(files.map((f) => `${f.kind} ${f.rel}`)).toEqual([
      'main proj-a/S0.jsonl',
      'main proj-a/s1.jsonl',
      'subagent proj-a/s1/subagents/agent-1.jsonl',
      'main proj-b/s2.jsonl',
    ]);
    expect(unreadableFolders).toBe(0);
    expect(files[0]!.bytes).toBe(3);
  });

  it('skips and counts a folder it cannot read', async () => {
    const root = tree(['proj-a/s1.jsonl', 'proj-b/s2.jsonl']);
    chmodSync(join(root, 'proj-b'), 0o000);
    try {
      const { files, unreadableFolders } = await listTranscripts(root);
      expect(files.map((f) => f.rel)).toEqual(['proj-a/s1.jsonl']);
      expect(unreadableFolders).toBe(1);
    } finally {
      chmodSync(join(root, 'proj-b'), 0o700);
    }
  });

  it('says plainly when the folder does not exist', async () => {
    await expect(listTranscripts('/nonexistent/rudy-test')).rejects.toThrow('no such folder: /nonexistent/rudy-test');
  });

  it('excludes project folders by a * wildcard', async () => {
    expect(matchesGlob('-work-app-lane', '*-app-*')).toBe(true);
    expect(matchesGlob('-work-api', '*-app-*')).toBe(false);
    const { files } = await listTranscripts(tree(['keep/s.jsonl', 'x-app-y/s.jsonl']), ['*-app-*']);
    expect(files.map((f) => f.rel)).toEqual(['keep/s.jsonl']);
  });
});
