// The package's public surface is deliberate: the export map points at the built entry, and the
// entry exports exactly this list. Adding to it is a decision, made here.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as api from '../src/index.ts';

const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')) as Record<string, unknown>;

describe('the package', () => {
  it('exports one entry, built from src/index.ts, and the executable', () => {
    expect(pkg.exports).toEqual({ '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './package.json': './package.json' });
    expect(pkg.main).toBe('./dist/index.js');
    expect(pkg.types).toBe('./dist/index.d.ts');
    expect(pkg.bin).toEqual({ rudy: 'dist/cli/bin.js' });
    expect(pkg.dependencies).toBeUndefined();
  });

  it('has a small public API', () => {
    expect(Object.keys(api).sort()).toEqual([
      'AttributionError', 'CATEGORIES', 'ClaudeCodeRecords', 'EgressBlockedError', 'HASH_MIN', 'HashSet64', 'JsonlScanner',
      'MAX_DEPTH', 'SCHEMA_VERSION', 'SMALL_MAX', 'condensedBytes', 'isNetworkLocked', 'listTranscripts', 'lockNetwork',
      'profileCorpus', 'renderJson', 'renderText', 'unaccountedBytes',
    ]);
  });

  it('profileCorpus can run concurrently: each call reads into its own buffer', async () => {
    const fixtures = resolve(import.meta.dirname, 'fixtures/claude-code');
    const one = await api.profileCorpus(fixtures, { top: 100 });
    const many = await Promise.all(Array.from({ length: 4 }, () => api.profileCorpus(fixtures, { top: 100 })));
    for (const p of many) {
      expect(p.all).toEqual(one.all);
      expect(api.unaccountedBytes(p.all)).toBe(0);
    }
  });
});
