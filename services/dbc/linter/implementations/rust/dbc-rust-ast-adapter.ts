// @file: Rust AST-lite adapter — pub items and `pub use` re-exports for inventory sync.
// @spec: DBC-DBC-LINTER
// @consumers: inventory-sync.check.ts

import { readFileSync } from 'node:fs';
import type { DbcExportNames } from '../../dbc-ast-adapter.types.ts';

/** @purpose One adapter answer: exported names or a read/parse failure. */
export type RustExportNamesResult =
  | { readonly ok: true; readonly names: DbcExportNames }
  | { readonly ok: false; readonly error: string };

const PUB_ITEM =
  /^\s*pub\s+(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)/;
const PUB_DATA_ITEM =
  /^\s*pub\s+(?:struct|enum|trait|union|type|const|static|mod)\s+([A-Za-z_][A-Za-z0-9_]*)/;
const PUB_USE = /^\s*pub\s+use\s+([^;]+);/;
const CFG_TEST = /^\s*#\[cfg\(test\)\]/;

/** @purpose Strip line and block comments so commented-out declarations never count. */
function stripComments(content: string): string {
  const withoutBlocks = content.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlocks
    .split('\n')
    .map((line) => {
      const marker = line.indexOf('//');
      return marker >= 0 ? line.slice(0, marker) : line;
    })
    .join('\n');
}

/**
 * @purpose Remove every `#[cfg(test)]` item block (including nested braces) from the source.
 * @invariant Brace counting starts at the first `{` after the attribute; a file remainder without a
 *   block is dropped, never partially counted as production code.
 */
function stripTestBlocks(content: string): string {
  const lines = content.split('\n');
  const kept: string[] = [];
  let inTest = false;
  let depth = 0;
  let pendingTest = false;
  for (const line of lines) {
    if (!inTest && CFG_TEST.test(line)) {
      pendingTest = true;
      continue;
    }
    if (pendingTest) {
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (opens > 0) {
        inTest = true;
        depth = opens - closes;
        pendingTest = false;
        continue;
      }
      continue;
    }
    if (inTest) {
      depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
      if (depth <= 0) inTest = false;
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

function lastPathSegment(path: string): string {
  const parts = path.trim().split('::');
  const last = parts[parts.length - 1]?.trim() ?? '';
  return last;
}

function collectUseNames(body: string, names: Set<string>): boolean {
  let star = false;
  const trimmed = body.trim();
  const groupStart = trimmed.indexOf('{');
  const groupEnd = trimmed.lastIndexOf('}');
  if (groupStart >= 0 && groupEnd > groupStart) {
    const inner = trimmed.slice(groupStart + 1, groupEnd);
    for (const item of inner.split(',')) {
      const entry = item.trim();
      if (entry === '') continue;
      const alias = /^(.+?)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(entry);
      if (alias) {
        if (alias[2] !== '_') names.add(alias[2]!);
      } else {
        const name = lastPathSegment(entry);
        if (name === '*') star = true;
        else if (name !== '' && name !== 'self') names.add(name);
      }
    }
    return star;
  }
  const alias = /^(.+?)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed);
  if (alias) {
    if (alias[2] !== '_') names.add(alias[2]!);
    return false;
  }
  if (trimmed === '*') return true;
  const name = lastPathSegment(trimmed);
  if (name === '*' || trimmed.endsWith('::*')) return true;
  if (name !== '' && name !== 'self') names.add(name);
  return false;
}

/**
 * @purpose Extract the externally visible API surface of one Rust source file.
 * @invariant Only exact `pub` visibility counts: `pub(crate)`, `pub(super)` and private items are absent.
 *   `pub use` contributes re-exported names; `pub use …::*` marks the surface unverifiable (star reexport).
 * @param content Source text.
 * @returns Declared `pub` items, re-exported names and unverifiable-surface facts.
 */
export function parseRustExportNames(content: string): DbcExportNames {
  const source = stripTestBlocks(stripComments(content));
  const local = new Set<string>();
  const reexported = new Set<string>();
  let starReexport = false;
  for (const line of source.split('\n')) {
    const use = PUB_USE.exec(line);
    if (use) {
      if (collectUseNames(use[1]!, reexported)) starReexport = true;
      continue;
    }
    const item = PUB_ITEM.exec(line);
    if (item) {
      local.add(item[1]!);
      continue;
    }
    const data = PUB_DATA_ITEM.exec(line);
    if (data) local.add(data[1]!);
  }
  return {
    local: [...local],
    reexported: [...reexported],
    hasDefault: false,
    starReexport,
  };
}

/** @purpose Adapter mirroring `DbcTsAstAdapter.parseExportNames` for the Rust source family. */
export class DbcRustAstAdapter {
  /**
   * @purpose List every `pub` item of a Rust source for inventory sync.
   * @param filePath Rust source path (used only for the error message).
   * @param [content] Pre-read source; read from disk when omitted.
   * @returns Export names, or an error when the file cannot be read.
   */
  async parseExportNames(filePath: string, content?: string): Promise<RustExportNamesResult> {
    let source: string;
    try {
      source = content ?? readFileSync(filePath, 'utf8');
    } catch (cause) {
      return { ok: false, error: `Cannot read ${filePath}: ${String(cause)}` };
    }
    return { ok: true, names: parseRustExportNames(source) };
  }
}
