// The layout rules, checked so they cannot erode quietly:
//   imports point down only: cli -> features -> formats -> lib; runtime is used by cli only;
//   testing may use formats and lib; src/index.ts (the public API) may use everything but cli
//   and testing; a feature never imports another feature;
//   a module in another folder is reached through that folder's index.ts, from src and tests;
//   only runtime/egress-guard.ts may touch network or process-spawning APIs.
//
// Imports are read with TypeScript's own pre-processor, so double quotes, `import()`, `require()`
// and `export ... from` are all seen, not just one quoting style.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'src');

const tsFiles = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .map((e) => join(e.parentPath, e.name));

const srcFiles = tsFiles(SRC);
const otherFiles = [...tsFiles(join(ROOT, 'test')), ...tsFiles(join(ROOT, 'bench'))];

/** The folder a source file belongs to: its first path segment under src, or '.' for src/index.ts. */
const layerOf = (file: string): string => {
  const parts = relative(SRC, file).split(sep);
  return parts.length === 1 ? '.' : parts[0]!;
};

const ALLOWED: Record<string, string[]> = {
  lib: ['lib'],
  runtime: ['runtime'],
  formats: ['formats', 'lib'],
  features: ['features', 'formats', 'lib'],
  testing: ['testing', 'formats', 'lib'],
  cli: ['cli', 'features', 'formats', 'lib', 'runtime'],
  '.': ['features', 'formats', 'lib', 'runtime'],
};

const NETWORK = /^(node:)?(http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|inspector)(\/promises)?$|^(undici|axios|node-fetch|got|ws)$/;
// ways around an import list: a computed import, require, a raw binding, a native addon, web APIs
const BACKDOORS = /\bimport\s*\(\s*[^'"\s)]|\brequire\s*\(|\bcreateRequire\b|process\.(binding|dlopen)\b|\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/;

function imports(file: string): string[] {
  return ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles.map((f) => f.fileName);
}

describe('architecture', () => {
  it('has the layers it says it has', () => {
    for (const f of srcFiles) expect(Object.keys(ALLOWED)).toContain(layerOf(f));
  });

  it('sees every form of import', () => {
    const seen = ts.preProcessFile(`import a from "x1"; export * from 'x2'; const b = require("x3"); await import('x4');`, true, true)
      .importedFiles.map((f) => f.fileName);
    expect(seen).toEqual(['x1', 'x2', 'x3', 'x4']);
  });

  it('imports only downward, and features never import each other', () => {
    const bad: string[] = [];
    for (const f of srcFiles) {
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

  it('reaches another folder only through its index.ts, from source, tests and the benchmark', () => {
    const bad: string[] = [];
    for (const f of [...srcFiles, ...otherFiles]) {
      for (const spec of imports(f)) {
        if (!spec.startsWith('.')) continue;
        const target = resolve(dirname(f), spec);
        if (!target.startsWith(SRC + sep)) continue; // test helpers importing each other
        if (dirname(target) !== dirname(f) && basename(target) !== 'index.ts') bad.push(`${relative(ROOT, f)} -> ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('touches the network, or anything that could reach it, from one module only', () => {
    const bad: string[] = [];
    for (const f of srcFiles) {
      const rel = relative(SRC, f);
      if (rel === join('runtime', 'egress-guard.ts')) continue;
      for (const spec of imports(f)) if (NETWORK.test(spec)) bad.push(`${rel} imports ${spec}`);
      const m = BACKDOORS.exec(readFileSync(f, 'utf8'));
      if (m) bad.push(`${rel} uses ${m[0]}`);
    }
    expect(bad).toEqual([]);
  });
});
