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
  /^\s*pub\s+(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/;
const PUB_DATA_ITEM =
  /^\s*pub\s+(?:struct|enum|trait|union|type|const|static|mod)\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/;
const PUB_USE = /^\s*pub\s+use\s+([^;]+);/;

/**
 * @purpose Split one `#[cfg(...)]` attribute line into predicate body and trailing item text.
 * @invariant Returns null unless the line starts with a cfg attribute whose parentheses and `]` close
 *   on that same line; other attributes (derive, allow, …) are left untouched.
 * @param line One source line.
 * @returns Predicate body and the rest after the attribute, or null.
 */
function cfgAttribute(line: string): { body: string; rest: string } | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith('#[')) return null;
  const afterHash = trimmed.slice(2);
  const head = /^cfg\s*\(/.exec(afterHash);
  if (head === null) return null;
  const open = 2 + head[0].length - 1;
  let depth = 0;
  let close = -1;
  for (let index = open; index < trimmed.length; index += 1) {
    const ch = trimmed[index]!;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < 0) return null;
  const rest = trimmed.slice(close + 1).trimStart();
  if (!rest.startsWith(']')) return null;
  return { body: trimmed.slice(open + 1, close), rest: rest.slice(1) };
}

/**
 * @purpose Decide whether a cfg predicate can be true only with `test` enabled.
 * @invariant `test` and `all(..., test, ...)` are test-only; `not(test)`, `any(test, ...)` and any
 *   feature/target predicate can apply to production builds, so those items must never be stripped.
 * @param body Raw text inside `cfg(...)`.
 * @returns True when the item exists only in test builds.
 */
function isTestOnlyCfg(body: string): boolean {
  const normalized = body.replace(/\s+/g, ' ').trim();
  if (normalized === 'test') return true;
  const all = /^all\s*\((.*)\)$/.exec(normalized);
  if (all !== null) {
    return all[1]!
      .split(',')
      .map((part) => part.trim())
      .some((part) => part === 'test');
  }
  return false;
}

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
 * @purpose Remove every `#[cfg(test)]` item from the source without touching production lines.
 * @invariant A test attribute may prefix a brace block, a brace-less `;` item or a single-line item;
 *   only that attributed item is dropped, so production after it always survives.
 */
function stripTestBlocks(content: string): string {
  const lines = content.split('\n');
  const kept: string[] = [];
  type State = 'code' | 'awaitItem' | 'awaitBrace' | 'awaitComma' | 'block';
  let state: State = 'code';
  let depth = 0;
  const braces = (line: string, ch: '{' | '}'): number => line.split(ch).length - 1;
  const opensItem = (line: string): boolean => {
    const opens = braces(line, '{');
    if (opens > 0) {
      depth = opens - braces(line, '}');
      state = depth > 0 ? 'block' : 'code';
      return true;
    }
    if (line.endsWith(';') || line.endsWith(',')) {
      state = 'code';
      return true;
    }
    if (line.includes(':') && !line.includes('{')) {
      state = 'awaitComma';
      return true;
    }
    return false;
  };
  for (const line of lines) {
    if (state === 'code') {
      const attribute = cfgAttribute(line);
      if (attribute === null) {
        kept.push(line);
        continue;
      }
      if (!isTestOnlyCfg(attribute.body)) {
        kept.push(attribute.rest.trim() === '' ? line : attribute.rest);
        continue;
      }
      const rest = attribute.rest.trim();
      if (rest === '') {
        state = 'awaitItem';
        continue;
      }
      if (opensItem(rest)) continue;
      state = 'awaitItem';
      continue;
    }
    if (state === 'awaitItem') {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      opensItem(trimmed);
      continue;
    }
    if (state === 'awaitComma') {
      const trimmed = line.trim();
      if (trimmed.endsWith(',')) state = 'code';
      continue;
    }
    if (state === 'awaitBrace') {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      if (trimmed.includes('{') || trimmed.endsWith(';') || trimmed.endsWith(',')) {
        opensItem(trimmed);
        continue;
      }
      continue;
    }
    depth += braces(line, '{') - braces(line, '}');
    if (depth <= 0) state = 'code';
  }
  return kept.join('\n');
}

/** @purpose Join `pub use` statements rustfmt wrapped over several lines into one logical line. */
function joinMultilineUse(content: string): string {
  const out: string[] = [];
  let buffer: string | null = null;
  for (const line of content.split('\n')) {
    if (buffer !== null) {
      buffer += ` ${line.trim()}`;
      if (line.includes(';')) {
        out.push(buffer);
        buffer = null;
      }
      continue;
    }
    const trimmed = line.trim();
    if (/^pub\s+use\s/.test(trimmed) && !trimmed.includes(';')) {
      buffer = trimmed;
      continue;
    }
    out.push(line);
  }
  if (buffer !== null) out.push(buffer);
  return out.join('\n');
}

function lastPathSegment(path: string): string {
  const parts = path.trim().split('::');
  const last = parts[parts.length - 1]?.trim() ?? '';
  return last;
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let buffer = '';
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(buffer);
      buffer = '';
      continue;
    }
    buffer += ch;
  }
  parts.push(buffer);
  return parts;
}

function collectUseNames(body: string, names: Set<string>): boolean {
  let star = false;
  const addSegment = (segment: string): void => {
    const trimmed = segment.trim();
    if (trimmed === '' || trimmed === 'self' || trimmed === '_') return;
    const alias = /^(.+?)\s+as\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed);
    if (alias !== null) {
      if (alias[2] !== '_') names.add(alias[2]!);
      return;
    }
    const last = lastPathSegment(trimmed).replace(/^r#/, '');
    if (last === '*' || trimmed.endsWith('::*')) {
      star = true;
      return;
    }
    if (last !== '' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(last)) names.add(last);
  };
  const parse = (text: string): void => {
    const groupStart = text.indexOf('{');
    if (groupStart < 0) {
      for (const part of splitTopLevel(text)) addSegment(part);
      return;
    }
    let depth = 0;
    let groupEnd = -1;
    for (let index = groupStart; index < text.length; index += 1) {
      const ch = text[index]!;
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          groupEnd = index;
          break;
        }
      }
    }
    if (groupEnd < 0) return;
    const inner = text.slice(groupStart + 1, groupEnd);
    for (const part of splitTopLevel(inner)) {
      if (part.includes('{')) parse(part);
      else addSegment(part);
    }
  };
  parse(body);
  return star;
}

/**
 * @purpose Extract the externally visible API surface of one Rust source file.
 * @invariant Only exact `pub` visibility counts: `pub(crate)`, `pub(super)` and private items are absent.
 *   `pub use` contributes re-exported names; `pub use …::*` marks the surface unverifiable (star reexport).
 * @param content Source text.
 * @returns Declared `pub` items, re-exported names and unverifiable-surface facts.
 */
export function parseRustExportNames(content: string): DbcExportNames {
  const source = joinMultilineUse(stripTestBlocks(stripComments(content)));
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
