// The layout rules, checked so they cannot erode quietly:
//   imports point down only: app -> features -> formats -> lib; testing may use formats and lib;
//   a feature never imports another feature; only lib/egress-guard.ts may touch network APIs.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const SRC = resolve(import.meta.dirname, '../../src');
const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.ts'))
  .map((e) => join(e.parentPath, e.name));

const layerOf = (file: string): string => relative(SRC, file).split(sep)[0]!;
const RANK: Record<string, number> = { lib: 0, formats: 1, testing: 2, features: 2, app: 3 };
const ALLOWED: Record<string, string[]> = {
  lib: ['lib'],
  formats: ['formats', 'lib'],
  testing: ['testing', 'formats', 'lib'],
  features: ['features', 'formats', 'lib'],
  app: ['app', 'features', 'formats', 'lib', 'testing'],
};
const NETWORK = /^(node:)?(http|https|http2|net|tls|dgram|dns)(\/promises)?$|^(undici|axios|node-fetch|got|ws)$/;

function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)].map((m) => m[1]!);
}

describe('architecture', () => {
  it('has the layers it says it has', () => {
    for (const f of files) expect(Object.keys(RANK)).toContain(layerOf(f));
  });

  it('imports only downward, and features never import each other', () => {
    const bad: string[] = [];
    for (const f of files) {
      const from = layerOf(f);
      for (const spec of imports(f)) {
        if (!spec.startsWith('.')) continue;
        const target = resolve(dirname(f), spec);
        const to = layerOf(target);
        if (!ALLOWED[from]!.includes(to)) bad.push(`${relative(SRC, f)} -> ${spec}`);
        if (from === 'features' && to === 'features') {
          const a = relative(SRC, f).split(sep)[1], b = relative(SRC, target).split(sep)[1];
          if (a !== b) bad.push(`${relative(SRC, f)} -> ${spec} (feature to feature)`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('touches the network from one module only, which blocks it', () => {
    const bad: string[] = [];
    for (const f of files) {
      const rel = relative(SRC, f);
      if (rel === join('lib', 'egress-guard.ts')) continue;
      for (const spec of imports(f)) if (NETWORK.test(spec)) bad.push(`${rel} imports ${spec}`);
      if (/\bfetch\s*\(|XMLHttpRequest|WebSocket\s*\(/.test(readFileSync(f, 'utf8'))) bad.push(`${rel} calls a network API`);
    }
    expect(bad).toEqual([]);
  });
});
