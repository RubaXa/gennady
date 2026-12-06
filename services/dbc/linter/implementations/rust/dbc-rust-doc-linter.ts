// @file: Rust DBC doc-comment linter — exported items need `///` contracts with matching @param/@returns.
// @spec: DBC-DBC-LINTER
// @consumers: rust-dbc-contract.check.ts (gennady lint)

import {
  ERR_DBC_LINT_MISSING_CONTRACT,
  ERR_DBC_LINT_PARAM_EXTRA,
  ERR_DBC_LINT_PARAM_MISSING,
  ERR_DBC_LINT_PARAM_ORDER,
  ERR_DBC_LINT_RETURNS_MISSING,
  ERR_DBC_LINT_RETURNS_UNEXPECTED,
  type DbcLintError,
  type DbcLintIssueCode,
} from '../../dbc-linter.types.ts';

/** @purpose Item kinds a Rust source file can expose as part of the documented API surface. */
export type RustEntityKind =
  | 'fn'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'type'
  | 'const'
  | 'static'
  | 'mod';

/** @purpose One exported Rust item together with its `///` contract and signature facts. */
export type RustEntity = {
  /** @purpose Declared item name. */
  readonly name: string;
  /** @purpose Declared item kind — decides which contract tags are applicable. */
  readonly kind: RustEntityKind;
  /** @purpose 1-based line of the declaration. */
  readonly line: number;
  /** @purpose Parameter names in signature order; empty for non-functions. */
  readonly params: readonly string[];
  /** @purpose True when a function returns a non-unit value and therefore needs `@returns`. */
  readonly returns: boolean;
  /** @purpose Contract lines of the contiguous `///` block, tag-leading `@param`/`@returns` included. */
  readonly doc: readonly string[];
};

/** @purpose Kinds whose instances are functions (parameter and return tags apply). */
const FUNCTION_KINDS: ReadonlySet<RustEntityKind> = new Set<RustEntityKind>(['fn']);

/** @purpose Map a parsed item kind to the noun the diagnostic uses. */
const KIND_LABEL: Readonly<Record<RustEntityKind, string>> = {
  fn: 'function',
  struct: 'struct',
  enum: 'enum',
  trait: 'trait',
  type: 'type',
  const: 'const',
  static: 'static',
  mod: 'module',
};

/** @purpose Recognize `#[cfg(test)]` blocks so test-only items are never required to carry contracts. */
const CFG_TEST_RE = /^\s*#\[cfg\(test\)\]/;

/** @purpose Recognize a `///` contract line and capture its payload. */
const DOC_RE = /^\s*\/\/\/\s?(.*)$/;

/** @purpose Recognize an attribute line, which may sit between the contract and the item. */
const ATTR_RE = /^\s*#\[/;

/** @purpose Recognize the `pub` marker that makes an item part of the exported surface. */
const PUB_MARKER = /^\s*pub\s/;

/**
 * @purpose Count `{` minus `}` outside `//` line comments so cfg(test) block depth is truthful.
 * @param line One raw source line.
 * @returns Net brace delta of the line's code part.
 */
function braceDelta(line: string): number {
  const code = line.includes('//') ? line.slice(0, line.indexOf('//')) : line;
  const opens = (code.match(/\{/g) ?? []).length;
  const closes = (code.match(/\}/g) ?? []).length;
  return opens - closes;
}

/**
 * @purpose Split a Rust parameter list on top-level commas, ignoring generics and nested groups.
 * @param list Text between the signature parentheses.
 * @returns Trimmed parameter fragments in declaration order.
 */
function splitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if ('<([{'.includes(char)) depth++;
    else if ('>)]}'.includes(char)) depth--;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

/**
 * @purpose Extract one entity from a declaration line, if the line declares an exported item.
 * @param line Trimmed source line that is not a contract or attribute line.
 * @param lineNumber 1-based declaration line for diagnostics.
 * @param doc Contract lines collected immediately above the item.
 * @returns Parsed entity, or null when the line is not an exported item declaration.
 */
function parseEntity(line: string, lineNumber: number, doc: readonly string[]): RustEntity | null {
  if (!PUB_MARKER.test(line)) return null;
  if (line.includes('pub(')) return null;
  const fn =
    /^\s*pub\s+(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/.exec(
      line
    );
  if (fn !== null) {
    const signature = line.slice(line.indexOf('(', (fn.index ?? 0) + fn[0].length - 1));
    const close = signature.lastIndexOf(')');
    const inner = close > 0 ? signature.slice(1, close) : '';
    const params = splitTopLevel(inner)
      .map((fragment) => /^(?:mut\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(fragment)?.[1])
      .filter((name): name is string => name !== undefined && name !== '');
    const after = close > 0 ? signature.slice(close + 1) : '';
    const returns = /->\s*\S/.test(after) && !/->\s*\(\s*\)/.test(after);
    return { name: fn[1] as string, kind: 'fn', line: lineNumber, params, returns, doc };
  }
  for (const kind of ['struct', 'enum', 'trait', 'type', 'const', 'static', 'mod'] as const) {
    const match = new RegExp(
      `^\\s*pub\\s+(?:[A-Za-z_][A-Za-z0-9_]*\\s+)*${kind}\\s+([A-Za-z_][A-Za-z0-9_]*)`
    ).exec(line);
    if (match !== null) {
      return { name: match[1] as string, kind, line: lineNumber, params: [], returns: false, doc };
    }
  }
  return null;
}

/**
 * @purpose Collect exported Rust items and the `///` contract that immediately precedes each one.
 * @invariant Attribute lines (`#[…]`) may separate a contract from its item; blank lines end the block.
 * @invariant `#[cfg(test)]` blocks are skipped by brace depth, so test-only items never demand contracts.
 * @param content Full source text.
 * @returns Exported entities in declaration order, test-only blocks removed.
 */
export function parseRustEntities(content: string): RustEntity[] {
  const entities: RustEntity[] = [];
  const lines = content.split('\n');
  let doc: string[] = [];
  let skipTest = false;
  let testDepth = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] as string;
    if (skipTest) {
      testDepth += braceDelta(line);
      if (testDepth <= 0) skipTest = false;
      continue;
    }
    if (CFG_TEST_RE.test(line)) {
      skipTest = true;
      testDepth = 0;
      doc = [];
      continue;
    }
    const docMatch = DOC_RE.exec(line);
    if (docMatch !== null) {
      doc.push((docMatch[1] as string).trim());
      continue;
    }
    if (ATTR_RE.test(line)) continue;
    const entity = parseEntity(line, index + 1, doc);
    if (entity !== null) entities.push(entity);
    doc = [];
  }
  return entities;
}

/** @purpose Parse `@param <name> …` names from one contract line. */
function docParamNames(doc: readonly string[]): string[] {
  const names: string[] = [];
  for (const line of doc) {
    const match = /^@param\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(line);
    if (match !== null) names.push(match[1] as string);
  }
  return names;
}

/** @purpose True when the contract carries an `@returns` tag. */
function docHasReturns(doc: readonly string[]): boolean {
  return doc.some((line) => /^@returns\b/.test(line));
}

/** @purpose Build one DbcLintError for an entity-level contract violation. */
function entityError(
  entity: RustEntity,
  file: string,
  code: DbcLintIssueCode,
  message: string
): DbcLintError {
  return { file, line: entity.line, col: 1, severity: 'error', code, message };
}

/**
 * @purpose Lint exported Rust items against the same DBC contract rules TypeScript uses.
 * @invariant A missing `///` block is exactly one MISSING_CONTRACT error; tag validation runs only
 *   for entities that have a contract block, mirroring the TypeScript linter.
 * @invariant `@param` order must match signature order when both sets are equal (PARAM_ORDER).
 * @param content Full source text.
 * @param filePath Path reported in diagnostics.
 * @returns Contract errors in declaration order; empty when every exported item is documented.
 */
export function lintRustDocs(content: string, filePath: string): DbcLintError[] {
  const errors: DbcLintError[] = [];
  for (const entity of parseRustEntities(content)) {
    const label = KIND_LABEL[entity.kind];
    if (entity.doc.length === 0) {
      errors.push(
        entityError(
          entity,
          filePath,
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
          entityError(
            entity,
            filePath,
            ERR_DBC_LINT_PARAM_EXTRA,
            `Extra @param '${name}' not in signature`
          )
        );
      }
      if (docHasReturns(entity.doc)) {
        errors.push(
          entityError(
            entity,
            filePath,
            ERR_DBC_LINT_RETURNS_UNEXPECTED,
            `Unexpected @returns on ${label} '${entity.name}' — only functions return values`
          )
        );
      }
      continue;
    }
    for (const param of entity.params) {
      if (!names.includes(param)) {
        errors.push(
          entityError(
            entity,
            filePath,
            ERR_DBC_LINT_PARAM_MISSING,
            `Parameter '${param}' is missing from contract`
          )
        );
      }
    }
    for (const name of names) {
      if (!entity.params.includes(name)) {
        errors.push(
          entityError(
            entity,
            filePath,
            ERR_DBC_LINT_PARAM_EXTRA,
            `Extra @param '${name}' not in signature`
          )
        );
      }
    }
    if (
      names.length === entity.params.length &&
      names.some((name, index) => name !== entity.params[index]) &&
      names.every((name) => entity.params.includes(name))
    ) {
      errors.push(
        entityError(
          entity,
          filePath,
          ERR_DBC_LINT_PARAM_ORDER,
          `@param order does not match the signature of '${entity.name}'`
        )
      );
    }
    const hasReturns = docHasReturns(entity.doc);
    if (entity.returns && !hasReturns) {
      errors.push(
        entityError(
          entity,
          filePath,
          ERR_DBC_LINT_RETURNS_MISSING,
          `Missing @returns for non-void return type of '${entity.name}'`
        )
      );
    }
    if (!entity.returns && hasReturns) {
      errors.push(
        entityError(
          entity,
          filePath,
          ERR_DBC_LINT_RETURNS_UNEXPECTED,
          `Unexpected @returns for a unit-returning '${entity.name}'`
        )
      );
    }
  }
  return errors;
}
