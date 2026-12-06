// @file: Rust DBC doc-comment linter — exported items need `///` contracts with matching @param/@returns.
// @spec: DBC-DBC-LINTER
// @consumers: rust-dbc-contract.check.ts (gennady lint)

import {
  ERR_DBC_LINT_MISSING_CONTRACT,
  ERR_DBC_LINT_PARAM_EXTRA,
  ERR_DBC_LINT_PARAM_MISSING,
  ERR_DBC_LINT_PARAM_ORDER,
  ERR_DBC_LINT_PARSE_FAILED,
  ERR_DBC_LINT_RETURNS_MISSING,
  ERR_DBC_LINT_RETURNS_UNEXPECTED,
  type DbcLintError,
  type DbcLintIssueCode,
} from '../../dbc-linter.types.ts';

/** @purpose Item kinds a Rust source file can expose as part of the documented API surface. */
export type RustEntityKind =
  | 'fn'
  | 'struct'
  | 'union'
  | 'enum'
  | 'trait'
  | 'type'
  | 'const'
  | 'static'
  | 'mod'
  | 'trait-fn'
  | 'field';

/** @purpose One exported Rust item together with its `///` contract and signature facts. */
export type RustEntity = {
  /** @purpose Declared item name. */
  readonly name: string;
  /** @purpose Declared item kind — decides which contract tags are applicable. */
  readonly kind: RustEntityKind;
  /** @purpose 1-based line of the declaration. */
  readonly line: number;
  /** @purpose 1-based line where the contiguous doc block starts (same as `line` when undocumented). */
  readonly docLine: number;
  /** @purpose Named parameter names in signature order; receivers and `_` are excluded. */
  readonly params: readonly string[];
  /** @purpose Names bound by destructuring patterns — legal `@param` targets, never required. */
  readonly patternNames: readonly string[];
  /** @purpose True when a function returns a non-unit value and therefore needs `@returns`. */
  readonly returns: boolean;
  /** @purpose Contract lines of the contiguous `///`/`/**` block, tag-leading `@param`/`@returns` included. */
  readonly doc: readonly string[];
};

/** @purpose Kinds whose instances are functions (parameter and return tags apply). */
const FUNCTION_KINDS: ReadonlySet<RustEntityKind> = new Set<RustEntityKind>(['fn', 'trait-fn']);

/** @purpose Map a parsed item kind to the noun the diagnostic uses. */
const KIND_LABEL: Readonly<Record<RustEntityKind, string>> = {
  fn: 'function',
  struct: 'struct',
  union: 'union',
  enum: 'enum',
  trait: 'trait',
  type: 'type',
  const: 'const',
  static: 'static',
  mod: 'module',
  'trait-fn': 'trait method',
  field: 'field',
};

/** @purpose Item keyword → entity kind for module-scope declarations. */
const ITEM_KINDS: Readonly<Record<string, RustEntityKind>> = {
  fn: 'fn',
  struct: 'struct',
  union: 'union',
  enum: 'enum',
  trait: 'trait',
  type: 'type',
  const: 'const',
  static: 'static',
  mod: 'mod',
};

/** @purpose Identifier token, raw identifiers (`r#match`) included. */
const IDENT_RE = /^(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/;

/** @purpose Visibility prefix: `pub`, `pub(crate)`, `pub(super)`, `pub(in path)`. */
const VISIBILITY_RE = /^pub(?:\s*\(([^)]*)\))?(?=\s)/;

/** @purpose Build a same-length copy of the source where comments and literals are blanks. */
function maskRust(content: string): string {
  const out = content.split('');
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index++) {
      if (out[index] !== '\n') out[index] = ' ';
    }
  };
  const rawStringAt = (index: number): { start: number; end: number } | null => {
    let cursor = index;
    if (content[cursor] === 'b' || content[cursor] === 'c') cursor++;
    if (content[cursor] !== 'r') return null;
    cursor++;
    let hashes = 0;
    while (content[cursor] === '#') {
      hashes++;
      cursor++;
    }
    if (content[cursor] !== '"') return null;
    cursor++;
    const closing = `"${'#'.repeat(hashes)}`;
    const end = content.indexOf(closing, cursor);
    return { start: index, end: end < 0 ? content.length : end + closing.length };
  };
  const charAt = (index: number): number | null => {
    const slice = content.slice(index);
    const match = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|.)|[^'\\\n])'/.exec(slice);
    if (match === null) return null;
    return index + match[0].length;
  };
  let index = 0;
  const length = content.length;
  while (index < length) {
    const char = content[index] as string;
    const next = content[index + 1];
    if (char === '/' && next === '/') {
      let end = index;
      while (end < length && content[end] !== '\n') end++;
      blank(index, end);
      index = end;
      continue;
    }
    if (char === '/' && next === '*') {
      let depth = 1;
      let end = index + 2;
      while (end < length && depth > 0) {
        if (content[end] === '/' && content[end + 1] === '*') {
          depth++;
          end += 2;
          continue;
        }
        if (content[end] === '*' && content[end + 1] === '/') {
          depth--;
          end += 2;
          continue;
        }
        end++;
      }
      blank(index, end);
      index = end;
      continue;
    }
    const raw = char === 'r' || char === 'b' || char === 'c' ? rawStringAt(index) : null;
    if (raw !== null) {
      blank(raw.start, raw.end);
      index = raw.end;
      continue;
    }
    if (char === '"') {
      let end = index + 1;
      while (end < length) {
        if (content[end] === '\\') {
          end += 2;
          continue;
        }
        if (content[end] === '"') {
          end++;
          break;
        }
        end++;
      }
      blank(index, end);
      index = end;
      continue;
    }
    if (char === "'") {
      const charEnd = charAt(index);
      if (charEnd !== null) {
        blank(index, charEnd);
        index = charEnd;
        continue;
      }
    }
    index++;
  }
  return out.join('');
}

/** @purpose Line-start offsets plus a 1-based line lookup for masked indices. */
type SourceMap = {
  readonly lines: readonly string[];
  readonly starts: readonly number[];
};

/** @purpose Build the line index for one source text. */
function buildSourceMap(content: string): SourceMap {
  const lines = content.split('\n');
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  return { lines, starts };
}

/** @purpose 1-based line of a masked index. */
function lineAt(map: SourceMap, index: number): number {
  let low = 0;
  let high = map.starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((map.starts[middle] as number) <= index) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/** @purpose Skip whitespace in masked text. */
function skipWs(masked: string, index: number): number {
  let cursor = index;
  while (cursor < masked.length && /\s/.test(masked[cursor] as string)) cursor++;
  return cursor;
}

/** @purpose Find the matching close for one delimiter; `->` arrows never close an angle list. */
function matchDelimited(masked: string, open: number, openChar: string, closeChar: string): number {
  let depth = 0;
  for (let index = open; index < masked.length; index++) {
    const char = masked[index];
    if (char === openChar) {
      if (openChar === '<' && masked[index - 1] === '-') continue;
      depth++;
      continue;
    }
    if (char === closeChar) {
      if (closeChar === '>' && masked[index - 1] === '-') continue;
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** @purpose Find the first top-level `{` from an index, skipping groups and generics. */
function findBodyOpen(masked: string, start: number): number {
  let paren = 0;
  let bracket = 0;
  let angle = 0;
  for (let index = start; index < masked.length; index++) {
    const char = masked[index];
    if (char === '(') paren++;
    else if (char === ')') paren--;
    else if (char === '[') bracket++;
    else if (char === ']') bracket--;
    else if (char === '<' && masked[index - 1] !== '-') angle++;
    else if (char === '>' && masked[index - 1] !== '-') angle--;
    else if (char === ';' && paren === 0 && bracket === 0 && angle === 0) return -1;
    else if (char === '{' && paren === 0 && bracket === 0 && angle === 0) return index;
  }
  return -1;
}

/** @purpose True when a doc line belongs to a contiguous item contract (`///`). */
function docPayload(line: string): string | null {
  const match = /^\s*\/\/\/(?![\/])\s?(.*)$/.exec(line);
  return match === null ? null : (match[1] as string).trim();
}

/** @purpose Attributes grouped by their 0-based start line, with the text and consumed end line. */
type AttributeRecord = { readonly text: string; readonly endLine: number };

/** @purpose Replace attribute spans with blanks and index their text by start line. */
function maskAttributes(
  masked: string,
  original: string
): {
  code: string;
  attributes: Map<number, AttributeRecord[]>;
  attributeLines: Set<number>;
} {
  const chars = masked.split('');
  const attributes = new Map<number, AttributeRecord[]>();
  const attributeLines = new Set<number>();
  const starts: number[] = [];
  let offset = 0;
  for (const line of masked.split('\n')) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const lineOf = (index: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((starts[middle] as number) <= index) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  let index = 0;
  while (index < masked.length) {
    if (
      masked[index] === '#' &&
      (masked[index + 1] === '[' || (masked[index + 1] === '!' && masked[index + 2] === '['))
    ) {
      const open = masked.indexOf('[', index);
      const close = open < 0 ? -1 : matchDelimited(masked, open, '[', ']');
      const end = close < 0 ? masked.length : close + 1;
      const text = original.slice(index, end);
      const startLine = lineOf(index);
      const endLine = lineOf(Math.max(index, end - 1));
      const list = attributes.get(startLine) ?? [];
      list.push({ text, endLine });
      attributes.set(startLine, list);
      // Every physical line of a wrapped attribute is an attribute line: a continuation line
      // must not look like a blank separator and erase the doc block collected above it.
      for (let line = startLine; line <= endLine; line++) attributeLines.add(line);
      for (let cursor = index; cursor < end; cursor++) {
        if (chars[cursor] !== '\n') chars[cursor] = ' ';
      }
      index = end;
      continue;
    }
    index++;
  }
  return { code: chars.join(''), attributes, attributeLines };
}

/** @purpose Strip `r#` from a raw identifier. */
function rawIdent(name: string): string {
  return name.startsWith('r#') ? name.slice(2) : name;
}

/** @purpose Split a parameter list on top-level commas, returning fragments of the ORIGINAL text. */
function splitParams(original: string, masked: string, open: number, close: number): string[] {
  const fragments: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let index = open + 1; index < close; index++) {
    const char = masked[index];
    if ('(<[{'.includes(char as string)) depth++;
    else if (')>]}'.includes(char as string)) depth--;
    else if (char === ',' && depth === 0) {
      fragments.push(original.slice(start, index));
      start = index + 1;
    }
  }
  fragments.push(original.slice(start, close));
  return fragments;
}

/** @purpose Parse one parameter list into named params and destructured pattern bindings. */
function parseParams(
  original: string,
  masked: string,
  open: number,
  close: number
): { params: string[]; patternNames: string[] } {
  const params: string[] = [];
  const patternNames: string[] = [];
  for (const fragment of splitParams(original, masked, open, close)) {
    const trimmed = fragment.trim();
    if (trimmed === '') continue;
    if (/(?:^|[\s&])self\b/.test(trimmed)) continue;
    const named = /^(?:mut\s+)?(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(trimmed);
    if (named !== null) {
      const name = named[1] as string;
      if (name !== '_') params.push(name);
      continue;
    }
    if (/^[({\[]/.test(trimmed)) {
      for (const match of trimmed.matchAll(/(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/g)) {
        const name = match[1] as string;
        if (name === 'mut' || name === 'ref' || name === '_') continue;
        patternNames.push(name);
      }
    }
  }
  return { params, patternNames };
}

/** @purpose Parse a function signature across lines; returns null when it cannot be proven. */
function parseSignature(
  original: string,
  masked: string,
  map: SourceMap,
  fnIndex: number
): {
  name: string;
  line: number;
  params: string[];
  patternNames: string[];
  returns: boolean;
  endIndex: number;
} | null {
  let cursor = skipWs(masked, fnIndex + 2);
  const nameMatch = IDENT_RE.exec(masked.slice(cursor));
  if (nameMatch === null) return null;
  const name = rawIdent(nameMatch[1] as string);
  cursor = skipWs(masked, cursor + nameMatch[0].length);
  if (masked[cursor] === '<') {
    const genericClose = matchDelimited(masked, cursor, '<', '>');
    if (genericClose < 0) return null;
    cursor = skipWs(masked, genericClose + 1);
  }
  if (masked[cursor] !== '(') return null;
  const paramsClose = matchDelimited(masked, cursor, '(', ')');
  if (paramsClose < 0) return null;
  const { params, patternNames } = parseParams(original, masked, cursor, paramsClose);
  let returns = false;
  let index = skipWs(masked, paramsClose + 1);
  if (masked.startsWith('where', index)) {
    const body = findBodyOpen(masked, index);
    const semicolon = masked.indexOf(';', index);
    const stop = body >= 0 && (semicolon < 0 || body < semicolon) ? body : semicolon;
    return {
      name,
      line: lineAt(map, fnIndex),
      params,
      patternNames,
      returns: false,
      endIndex: stop < 0 ? masked.length : stop,
    };
  }
  if (masked.startsWith('->', index)) {
    index = skipWs(masked, index + 2);
    const typeStart = index;
    let depth = 0;
    let end = index;
    for (; end < masked.length; end++) {
      const char = masked[end] as string;
      if (depth === 0 && (char === '{' || char === ';')) break;
      if (char === '<' && masked[end - 1] !== '-') depth++;
      else if (char === '>' && masked[end - 1] !== '-') depth--;
      else if ('([{'.includes(char)) depth++;
      else if (')]}'.includes(char) && depth > 0) depth--;
      else if (depth === 0 && masked.startsWith('where', end)) break;
    }
    const typeText = original.slice(typeStart, end).trim();
    returns = typeText !== '' && typeText !== '()' && typeText !== '!';
    const body = findBodyOpen(masked, end);
    const semicolon = masked.indexOf(';', end);
    const stop = body >= 0 && (semicolon < 0 || body < semicolon) ? body : semicolon;
    return {
      name,
      line: lineAt(map, fnIndex),
      params,
      patternNames,
      returns,
      endIndex: stop < 0 ? masked.length : stop,
    };
  }
  const body = findBodyOpen(masked, index);
  const semicolon = masked.indexOf(';', index);
  const stop = body >= 0 && (semicolon < 0 || body < semicolon) ? body : semicolon;
  return {
    name,
    line: lineAt(map, fnIndex),
    params,
    patternNames,
    returns: false,
    endIndex: stop < 0 ? masked.length : stop,
  };
}

/** @purpose Find the end of a statement that is not a block item (`;` at top level). */
function statementEnd(masked: string, from: number): number {
  let paren = 0;
  let bracket = 0;
  for (let index = from; index < masked.length; index++) {
    const char = masked[index];
    if (char === '(') paren++;
    else if (char === ')') paren--;
    else if (char === '[') bracket++;
    else if (char === ']') bracket--;
    else if (char === ';' && paren === 0 && bracket === 0) return index;
  }
  return masked.length;
}

/** @purpose Builder for one DbcLintError with an explicit line. */
function errorAt(
  file: string,
  line: number,
  code: DbcLintIssueCode,
  message: string
): DbcLintError {
  return { file, line, col: 1, severity: 'error', code, message };
}

/** @purpose Parse `@param <name> …` names from one contract line. */
function docParamNames(doc: readonly string[]): string[] {
  const names: string[] = [];
  for (const line of doc) {
    const match = /^@param\s+(?:\[)?(?:\.\.\.)?(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\]?/.exec(line);
    if (match !== null) names.push(match[1] as string);
  }
  return names;
}

/** @purpose True when the contract carries an `@returns` tag. */
function docHasReturns(doc: readonly string[]): boolean {
  return doc.some((line) => /^@returns\b/.test(line));
}

/** @purpose Mutable parser state for one source text. */
type Scanner = {
  readonly content: string;
  readonly code: string;
  readonly map: SourceMap;
  readonly file: string;
  readonly attributes: Map<number, AttributeRecord[]>;
  readonly attributeLines: ReadonlySet<number>;
  readonly errors: DbcLintError[];
  readonly entities: RustEntity[];
};

/** @purpose Doc and attribute prelude collected for the next declaration. */
type Preface = { doc: string[]; docLine: number; attrs: string[]; hidden: boolean };

/** @purpose Scope flavour controls which declarations count as entities. */
type ScopeMode = 'module' | 'trait' | 'struct';

/** @purpose Empty prelude. */
function newPreface(): Preface {
  return { doc: [], docLine: 0, attrs: [], hidden: false };
}

/** @purpose Reset a prelude after unrelated code or a blank separator. */
function resetPreface(preface: Preface): void {
  preface.doc = [];
  preface.docLine = 0;
  preface.attrs = [];
  preface.hidden = false;
}

/** @purpose Record one doc payload, keeping the first line for diagnostics. */
function addDoc(preface: Preface, payload: string, lineNumber: number): void {
  if (preface.doc.length === 0) preface.docLine = lineNumber;
  preface.doc.push(payload);
}

/** @purpose Consume one block doc comment; returns the last consumed 0-based line. */
function consumeBlockDoc(map: SourceMap, lineIndex: number, preface: Preface): number {
  const lines = map.lines;
  const first = (lines[lineIndex] as string).trimStart();
  const moduleDoc = first.startsWith('/*!');
  let index = lineIndex;
  let collected = first.slice(moduleDoc ? 3 : 3);
  while (!collected.includes('*/') && index + 1 < lines.length) {
    index++;
    collected += '\n' + (lines[index] as string);
  }
  const body = collected.slice(0, Math.max(0, collected.indexOf('*/')));
  if (!moduleDoc) {
    const bodyLines = body.split('\n');
    for (const [offset, raw] of bodyLines.entries()) {
      const cleaned = raw
        .replace(/^\s*\*\s?/, '')
        .trimEnd()
        .trim();
      if (offset === 0 && cleaned === '') continue;
      addDoc(preface, cleaned, lineIndex + offset + 1);
    }
  }
  return index;
}

/** @purpose True when a cfg attribute makes the following declaration test-only. */
function isTestOnlyAttribute(text: string): boolean {
  const compact = text.replace(/\s+/g, ' ');
  const cfg = /\bcfg\s*\((.*)\)\s*\]?$/.exec(compact);
  const inner = cfg === null ? compact : (cfg[1] as string);
  if (/^\s*not\s*\(/.test(inner)) return false;
  return /\btest\b/.test(inner);
}

/** @purpose Collect attribute-derived doc/hidden state into the prelude. */
function collectAttributes(scanner: Scanner, lineIndex: number, preface: Preface): boolean {
  const records = scanner.attributes.get(lineIndex);
  if (records === undefined) return false;
  for (const record of records) {
    preface.attrs.push(record.text);
    if (/doc\s*\(\s*hidden\s*\)/.test(record.text)) preface.hidden = true;
    for (const match of record.text.matchAll(/doc\s*=\s*"((?:[^"\\]|\\.)*)"/g)) {
      addDoc(preface, ((match[1] as string) ?? '').replace(/\\"/g, '"'), lineIndex + 1);
    }
  }
  return true;
}

/** @purpose One parsed declaration plus the line scan should continue from. */
type ItemResult = { readonly nextLine: number };

/** @purpose Parse a module-scope, trait-body or struct-field scope between line indexes. */
function scanScope(scanner: Scanner, startLine: number, endLine: number, mode: ScopeMode): void {
  const lines = scanner.map.lines;
  const starts = scanner.map.starts;
  const preface = newPreface();
  let index = startLine;
  while (index < endLine) {
    const original = lines[index] as string;
    const trimmed = original.trimStart();
    const hadAttributes =
      collectAttributes(scanner, index, preface) || scanner.attributeLines.has(index);
    const payload = docPayload(original);
    if (payload !== null) {
      addDoc(preface, payload, index + 1);
      index++;
      continue;
    }
    if (trimmed.startsWith('/**') || trimmed.startsWith('/*!')) {
      index = consumeBlockDoc(scanner.map, index, preface) + 1;
      continue;
    }
    const lineStart = starts[index] as number;
    const lineEnd = starts[index + 1] ?? scanner.content.length;
    const codeLine = scanner.code.slice(lineStart, lineEnd);
    if (codeLine.trim() === '') {
      if (!hadAttributes) resetPreface(preface);
      index++;
      continue;
    }
    if (trimmed.startsWith('//!')) {
      index++;
      continue;
    }
    const column = lineStart + codeLine.search(/\S/);
    const result = parseItem(scanner, column, index, preface, mode);
    resetPreface(preface);
    index = Math.max(result.nextLine, index + 1);
  }
}

/** @purpose Parse one declaration at a code index according to the scope mode. */
function parseItem(
  scanner: Scanner,
  codeAt: number,
  lineIndex: number,
  preface: Preface,
  mode: ScopeMode
): ItemResult {
  const code = scanner.code;
  const testOnly = preface.attrs.some((attribute) => isTestOnlyAttribute(attribute));
  if (mode === 'struct') {
    return parseField(scanner, codeAt, lineIndex, preface, testOnly);
  }
  if (mode === 'trait') {
    return parseTraitItem(scanner, codeAt, lineIndex, preface, testOnly);
  }
  const visibility = VISIBILITY_RE.exec(code.slice(codeAt));
  if (visibility === null) {
    // Non-exported declarations never contribute exported entities, and their interiors are not
    // module scope: skip the whole body so `pub` items inside a private module/impl cannot leak.
    // `name! { … }` item-position macro invocations own their braces; never scan inside.
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*!/.test(code.slice(codeAt))) {
      const invocationBody = findBodyOpen(code, codeAt);
      if (invocationBody < 0) return { nextLine: lineAt(scanner.map, statementEnd(code, codeAt)) };
      const invocationClose = matchDelimited(code, invocationBody, '{', '}');
      return {
        nextLine: lineAt(scanner.map, invocationClose < 0 ? invocationBody : invocationClose),
      };
    }
    const bare =
      /^(fn|mod|trait|struct|union|enum|impl|const|static|type|use|extern|macro_rules)\b/.exec(
        code.slice(codeAt)
      );
    const keyword = bare?.[1];
    if (keyword === undefined) return { nextLine: lineIndex + 1 };
    const blockItem = [
      'fn',
      'mod',
      'trait',
      'struct',
      'union',
      'enum',
      'impl',
      'macro_rules',
    ].includes(keyword);
    if (!blockItem) return { nextLine: lineAt(scanner.map, statementEnd(code, codeAt)) };
    const body = findBodyOpen(code, codeAt);
    if (body < 0) return { nextLine: lineAt(scanner.map, statementEnd(code, codeAt)) };
    const close = matchDelimited(code, body, '{', '}');
    if (close < 0) return { nextLine: lineIndex + 1 };
    return { nextLine: lineAt(scanner.map, close) };
  }
  const visibilityInner = (visibility[1] ?? '').trim();
  const exported = visibilityInner === '';
  let cursor = skipWs(code, codeAt + visibility[0].length);
  for (const qualifier of ['async', 'unsafe', 'default']) {
    if (code.startsWith(qualifier, cursor)) cursor = skipWs(code, cursor + qualifier.length);
  }
  if (code.startsWith('extern', cursor)) {
    cursor = skipWs(code, cursor + 'extern'.length);
    if (code[cursor] === '"') {
      const stringEnd = code.indexOf('"', cursor + 1);
      cursor = skipWs(code, stringEnd < 0 ? cursor : stringEnd + 1);
    }
  }
  if (code.startsWith('const', cursor)) {
    const afterConst = skipWs(code, cursor + 'const'.length);
    if (code.startsWith('fn', afterConst)) cursor = afterConst;
  }
  const keywordMatch = /^(fn|struct|union|enum|trait|type|const|static|mod|use)\b/.exec(
    code.slice(cursor)
  );
  const keyword = keywordMatch?.[1] as string | undefined;
  if (keyword === undefined) {
    if (exported && !preface.hidden)
      scanner.errors.push(
        errorAt(
          scanner.file,
          lineIndex + 1,
          ERR_DBC_LINT_PARSE_FAILED,
          `Cannot prove the exported item declared at line ${lineIndex + 1}: unsupported Rust declaration after 'pub' — split or rewrite it so the contract linter can parse it`
        )
      );
    return { nextLine: lineIndex + 1 };
  }
  if (keyword === 'use') return { nextLine: lineIndex + 1 };
  const afterKeyword = skipWs(code, cursor + keyword.length);
  const nameMatch = IDENT_RE.exec(code.slice(afterKeyword));
  if (nameMatch === null) return { nextLine: lineIndex + 1 };
  const name = rawIdent(nameMatch[1] as string);
  const kind = ITEM_KINDS[keyword] as RustEntityKind;
  const declarationLine = lineAt(scanner.map, cursor);
  const docLine = preface.docLine > 0 ? preface.docLine : declarationLine;
  const doc = [...preface.doc];
  const canRecord = exported && !testOnly && !preface.hidden;

  if (kind === 'fn') {
    const signature = parseSignature(scanner.content, code, scanner.map, cursor);
    if (signature === null) {
      if (exported)
        scanner.errors.push(
          errorAt(
            scanner.file,
            declarationLine,
            ERR_DBC_LINT_PARSE_FAILED,
            `Cannot prove the exported function '${name}' declared at line ${declarationLine}: signature is not structurally parseable`
          )
        );
      return { nextLine: lineIndex + 1 };
    }
    if (canRecord) {
      scanner.entities.push({
        name: signature.name,
        kind: 'fn',
        line: declarationLine,
        docLine,
        params: signature.params,
        patternNames: signature.patternNames,
        returns: signature.returns,
        doc,
      });
    }
    return { nextLine: lineAt(scanner.map, signature.endIndex) };
  }

  const headerEnd = afterKeyword + nameMatch[0].length;
  const bodyOpen = findBodyOpen(code, headerEnd);
  if (canRecord) {
    scanner.entities.push({
      name,
      kind,
      line: declarationLine,
      docLine,
      params: [],
      patternNames: [],
      returns: false,
      doc,
    });
  }
  if (bodyOpen < 0) {
    return { nextLine: lineAt(scanner.map, statementEnd(code, headerEnd)) };
  }
  const bodyClose = matchDelimited(code, bodyOpen, '{', '}');
  if (bodyClose < 0) return { nextLine: lineIndex + 1 };
  const afterLine = lineAt(scanner.map, bodyClose);
  if (kind === 'mod') {
    if (testOnly) return { nextLine: afterLine };
    scanScope(scanner, lineAt(scanner.map, bodyOpen), afterLine - 1, 'module');
    return { nextLine: afterLine };
  }
  if (kind === 'trait') {
    scanScope(scanner, lineAt(scanner.map, bodyOpen), afterLine - 1, 'trait');
    return { nextLine: afterLine };
  }
  if (kind === 'struct' || kind === 'union') {
    // findBodyOpen only yields a body for named-field structs: tuple structs end at `;`.
    scanScope(scanner, lineAt(scanner.map, bodyOpen), afterLine - 1, 'struct');
    return { nextLine: afterLine };
  }
  return { nextLine: afterLine };
}

/** @purpose Parse a `pub` struct/union field. */
function parseField(
  scanner: Scanner,
  codeAt: number,
  lineIndex: number,
  preface: Preface,
  testOnly: boolean
): ItemResult {
  const code = scanner.code;
  const visibility = VISIBILITY_RE.exec(code.slice(codeAt));
  if (visibility === null || (visibility[1] ?? '').trim() !== '')
    return { nextLine: lineIndex + 1 };
  const afterVisibility = skipWs(code, codeAt + visibility[0].length);
  const nameMatch = IDENT_RE.exec(code.slice(afterVisibility));
  if (nameMatch === null) return { nextLine: lineIndex + 1 };
  const name = rawIdent(nameMatch[1] as string);
  const afterName = skipWs(code, afterVisibility + nameMatch[0].length);
  if (code[afterName] !== ':') return { nextLine: lineIndex + 1 };
  if (!testOnly && !preface.hidden) {
    const line = lineAt(scanner.map, afterVisibility);
    scanner.entities.push({
      name,
      kind: 'field',
      line,
      docLine: preface.docLine > 0 ? preface.docLine : line,
      params: [],
      patternNames: [],
      returns: false,
      doc: [...preface.doc],
    });
  }
  return { nextLine: lineIndex + 1 };
}

/** @purpose Parse a trait member: method, associated type or associated const. */
function parseTraitItem(
  scanner: Scanner,
  codeAt: number,
  lineIndex: number,
  preface: Preface,
  testOnly: boolean
): ItemResult {
  const code = scanner.code;
  let cursor = codeAt;
  for (const qualifier of ['async', 'unsafe', 'default']) {
    if (code.startsWith(qualifier, cursor)) cursor = skipWs(code, cursor + qualifier.length);
  }
  if (code.startsWith('fn', cursor)) {
    const signature = parseSignature(scanner.content, code, scanner.map, cursor);
    if (signature === null) return { nextLine: lineIndex + 1 };
    if (!testOnly && !preface.hidden) {
      scanner.entities.push({
        name: signature.name,
        kind: 'trait-fn',
        line: signature.line,
        docLine: preface.docLine > 0 ? preface.docLine : signature.line,
        params: signature.params,
        patternNames: signature.patternNames,
        returns: signature.returns,
        doc: [...preface.doc],
      });
    }
    // A default body is implementation, not trait surface: local fn/const inside it are not members.
    const afterSignature = skipWs(code, signature.endIndex);
    if (code[afterSignature] === '{') {
      const bodyClose = matchDelimited(code, afterSignature, '{', '}');
      if (bodyClose > afterSignature) return { nextLine: lineAt(scanner.map, bodyClose) };
    }
    return { nextLine: lineAt(scanner.map, signature.endIndex) };
  }
  const associated = /^(type|const)\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/.exec(code.slice(cursor));
  if (associated === null) return { nextLine: lineIndex + 1 };
  if (!testOnly && !preface.hidden) {
    const line = lineAt(scanner.map, cursor);
    scanner.entities.push({
      name: associated[2] as string,
      kind: 'type',
      line,
      docLine: preface.docLine > 0 ? preface.docLine : line,
      params: [],
      patternNames: [],
      returns: false,
      doc: [...preface.doc],
    });
  }
  return { nextLine: lineAt(scanner.map, statementEnd(code, cursor)) };
}

/** @purpose Build one scanner for a source text. */
function buildScanner(content: string, file: string): Scanner {
  const maskedRaw = maskRust(content);
  const { code, attributes, attributeLines } = maskAttributes(maskedRaw, content);
  return {
    content,
    code,
    map: buildSourceMap(content),
    file,
    attributes,
    attributeLines,
    errors: [],
    entities: [],
  };
}

/**
 * @purpose Collect exported Rust items and the `///`/block-doc contract that precedes each one.
 * @invariant Signatures are parsed by balanced delimiters across lines; generics, raw identifiers and
 *   same-line attributes are supported. Unparseable exported declarations produce an explicit
 *   `ERR_DBC_LINT_PARSE_FAILED` instead of being silently skipped.
 * @invariant `#[cfg(test)]`, `#[cfg(any(test…))]` and `#[cfg(all(test…))]` blocks are skipped token-aware,
 *   so braces in strings/comments cannot hide the rest of the file.
 * @param content Full source text.
 * @returns Exported entities in declaration order, test-only blocks removed.
 */
export function parseRustEntities(content: string): RustEntity[] {
  const scanner = buildScanner(content, '');
  scanScope(scanner, 0, scanner.map.lines.length, 'module');
  return scanner.entities;
}

/**
 * @purpose Lint exported Rust items against the same DBC contract rules TypeScript uses.
 * @invariant A missing doc block is exactly one MISSING_CONTRACT error; tag validation runs only for
 *   entities that have a contract block, mirroring the TypeScript linter.
 * @invariant `@param` order must match signature order when both sets are equal (PARAM_ORDER); a
 *   duplicated `@param` is never an order violation, matching TypeScript.
 * @param content Full source text.
 * @param filePath Path reported in diagnostics.
 * @returns Contract errors in declaration order; empty when every exported item is documented.
 */
export function lintRustDocs(content: string, filePath: string): DbcLintError[] {
  const scanner = buildScanner(content, filePath);
  scanScope(scanner, 0, scanner.map.lines.length, 'module');
  const errors: DbcLintError[] = [...scanner.errors];
  for (const entity of scanner.entities) {
    const label = KIND_LABEL[entity.kind];
    const contractLine = entity.docLine > 0 ? entity.docLine : entity.line;
    if (entity.doc.length === 0) {
      errors.push(
        errorAt(
          filePath,
          entity.line,
          ERR_DBC_LINT_MISSING_CONTRACT,
          `Entity '${entity.name}' (${label}) is missing a DBC contract`
        )
      );
      continue;
    }
    const names = docParamNames(entity.doc);
    if (!FUNCTION_KINDS.has(entity.kind)) {
      for (const name of names) {
        errors.push(
          errorAt(
            filePath,
            contractLine,
            ERR_DBC_LINT_PARAM_EXTRA,
            `Extra @param '${name}' not in signature`
          )
        );
      }
      if (docHasReturns(entity.doc)) {
        errors.push(
          errorAt(
            filePath,
            contractLine,
            ERR_DBC_LINT_RETURNS_UNEXPECTED,
            `Unexpected @returns on ${label} '${entity.name}' — only functions return values`
          )
        );
      }
      continue;
    }
    const allowed = new Set([...entity.params, ...entity.patternNames]);
    for (const param of entity.params) {
      if (!names.includes(param)) {
        errors.push(
          errorAt(
            filePath,
            contractLine,
            ERR_DBC_LINT_PARAM_MISSING,
            `Parameter '${param}' is missing from contract`
          )
        );
      }
    }
    for (const name of names) {
      if (!allowed.has(name)) {
        errors.push(
          errorAt(
            filePath,
            contractLine,
            ERR_DBC_LINT_PARAM_EXTRA,
            `Extra @param '${name}' not in signature`
          )
        );
      }
    }
    const sameSet = names.every((name) => allowed.has(name));
    if (
      entity.params.length > 0 &&
      names.length === entity.params.length &&
      sameSet &&
      names.some((name, index) => name !== entity.params[index])
    ) {
      errors.push(
        errorAt(
          filePath,
          contractLine,
          ERR_DBC_LINT_PARAM_ORDER,
          `@param order does not match the signature of '${entity.name}'`
        )
      );
    }
    const hasReturns = docHasReturns(entity.doc);
    if (entity.returns && !hasReturns) {
      errors.push(
        errorAt(
          filePath,
          contractLine,
          ERR_DBC_LINT_RETURNS_MISSING,
          `Missing @returns for non-void return type of '${entity.name}'`
        )
      );
    }
    if (!entity.returns && hasReturns) {
      errors.push(
        errorAt(
          filePath,
          contractLine,
          ERR_DBC_LINT_RETURNS_UNEXPECTED,
          `Unexpected @returns for a unit-returning '${entity.name}'`
        )
      );
    }
  }
  return errors;
}
