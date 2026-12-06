// @file: Unit tests for the Rust DBC doc-comment linter (structural parsing and contract parity).
// @spec: DBC-DBC-LINTER
// @consumers: CI

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { lintRustDocs, parseRustEntities } from '../dbc-rust-doc-linter.ts';

/** @purpose Collect the DBC issue codes for one Rust source text. */
function codes(content: string): string[] {
  return lintRustDocs(content, 'src/lib.rs').map((error) => error.code);
}

/** @purpose Build a documented function with the given signature body. */
function documented(signature: string, tags: readonly string[]): string {
  return [
    '/// Contract.',
    '/// @purpose Probe.',
    ...tags.map((tag) => `/// ${tag}`),
    signature,
    '  todo!()',
    '}',
  ].join('\n');
}

it('parses a multiline signature instead of reading only the first line', () => {
  const content = documented(
    ['pub fn merge(', '  first: u64,', '  second: String,', ') -> Vec<u64> {'].join('\n'),
    ['@param first Input.', '@param second Label.', '@returns Merged values.']
  );
  assert.deepEqual(codes(content), []);
  const [entity] = parseRustEntities(content);
  assert.deepEqual(entity?.params, ['first', 'second']);
  assert.equal(entity?.returns, true);
});

it('keeps false positives away from a multiline return type', () => {
  const content = documented(['pub fn build(value: u64) ->', '  Vec<String> {'].join('\n'), [
    '@param value Input.',
    '@returns Built values.',
  ]);
  assert.deepEqual(codes(content), []);
});

it('parses generics, nested generic params and function-typed parameters', () => {
  const content = documented(
    'pub fn nested<T: Into<String>, F: Fn(T) -> T>(value: T, callback: F) -> String {',
    ['@param value Input.', '@param callback Transform.', '@returns Rendered value.']
  );
  assert.deepEqual(codes(content), []);
  const [entity] = parseRustEntities(content);
  assert.deepEqual(entity?.params, ['value', 'callback']);
});

it('parses multiline generics and a where clause', () => {
  const content = documented(
    ['pub fn convert<', '  T: Into<u64>,', '>(value: T) -> u64', 'where', '  T: Copy,', '{'].join(
      '\n'
    ),
    ['@param value Input.', '@returns Converted value.']
  );
  assert.deepEqual(codes(content), []);
});

it('supports raw identifiers for items and parameters', () => {
  const content = documented('pub fn r#match(r#type: u8) -> u8 {', [
    '@param type Kind.',
    '@returns Same kind.',
  ]);
  assert.deepEqual(codes(content), []);
  const [entity] = parseRustEntities(content);
  assert.equal(entity?.name, 'match');
  assert.deepEqual(entity?.params, ['type']);
});

it('handles attributes written on the same line as the declaration', () => {
  assert.deepEqual(
    codes(
      [
        '/// Contract.',
        '/// @purpose Probe.',
        '/// @param value Input.',
        '/// @returns Same value.',
        '#[inline] #[must_use] pub fn identity(value: u64) -> u64 { value }',
      ].join('\n')
    ),
    []
  );
});

it('detects a @param order mismatch instead of hiding it', () => {
  const content = documented('pub fn pair(first: u64, second: u64) -> u64 {', [
    '@param second Second.',
    '@param first First.',
    '@returns Pair.',
  ]);
  assert.deepEqual(codes(content), ['ERR_DBC_LINT_PARAM_ORDER']);
});

it('reports a missing contract on the declaration line and tags on the contract line', () => {
  const content = [
    '/// Contract.',
    '/// @returns Value.',
    'pub fn value(input: u64) -> u64 {',
    '  input',
    '}',
  ].join('\n');
  const [error] = lintRustDocs(content, 'src/lib.rs');
  assert.equal(error?.code, 'ERR_DBC_LINT_PARAM_MISSING');
  assert.equal(error?.line, 1);
});

it('skips cfg(test) blocks even when braces appear inside string literals', () => {
  const content = [
    '/// Contract.',
    '/// @purpose Probe.',
    '/// @returns Count.',
    'pub fn count() -> u64 { 1 }',
    '',
    '#[cfg(test)]',
    'mod tests {',
    '  fn brace_in_string() { let _ = "}{"; }',
    "  fn brace_in_char() { let _ = '}'; }",
    '}',
    '',
    '/// Contract.',
    '/// @purpose Probe.',
    '/// @returns Two.',
    'pub fn two() -> u64 { 2 }',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('supports stacked attributes and a body brace on the next line for cfg(test)', () => {
  const content = [
    '#[cfg(test)]',
    '#[allow(dead_code)]',
    'mod tests',
    '{',
    '  fn plain() {}',
    '}',
    '',
    '/// Contract.',
    '/// @purpose Probe.',
    '/// @returns One.',
    'pub fn one() -> u64 { 1 }',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('treats cfg(any(test, …)) and cfg(all(test, …)) as test-only', () => {
  const content = [
    '#[cfg(any(test, feature = "probe"))]',
    'mod any_tests { fn plain() {} }',
    '#[cfg(all(test, unix))]',
    'mod all_tests { fn plain() {} }',
    '#[cfg(not(test))]',
    '/// Contract.',
    '/// @purpose Probe.',
    '/// @returns One.',
    'pub fn one() -> u64 { 1 }',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('skips a `mod tests;` declaration without failing open', () => {
  assert.deepEqual(
    codes(
      [
        '#[cfg(test)]',
        'mod tests;',
        '',
        '/// Contract.',
        '/// @purpose Probe.',
        '/// @returns One.',
        'pub fn one() -> u64 { 1 }',
      ].join('\n')
    ),
    []
  );
});

it('requires contracts for trait methods with parameters and returns', () => {
  const content = [
    '/// Contract.',
    '/// @purpose Probe trait.',
    'pub trait Probe {',
    '  /// Contract.',
    '  /// @purpose Run.',
    '  /// @param input Input.',
    '  /// @returns Output.',
    '  fn run(&self, input: u64) -> u64;',
    '',
    '  /// Contract.',
    '  /// @purpose Reset.',
    '  fn reset(&mut self);',
    '',
    '  fn undocumented(&self);',
    '}',
  ].join('\n');
  const found = codes(content);
  assert.deepEqual(found, ['ERR_DBC_LINT_MISSING_CONTRACT']);
});

it('requires contracts for public struct fields but not private ones', () => {
  const content = [
    '/// Contract.',
    '/// @purpose Probe struct.',
    'pub struct Probe {',
    '  /// Contract.',
    '  /// @purpose Field.',
    '  pub value: u64,',
    '  hidden: u64,',
    '',
    '  pub undocumented: u64,',
    '}',
  ].join('\n');
  assert.deepEqual(codes(content), ['ERR_DBC_LINT_MISSING_CONTRACT']);
});

it('accepts block doc comments and #[doc = ...] as contracts', () => {
  const content = [
    '/**',
    ' * Contract.',
    ' * @purpose Probe.',
    ' * @returns One.',
    ' */',
    'pub fn one() -> u64 { 1 }',
    '',
    '#[doc = "Contract."]',
    '#[doc = "@purpose Probe."]',
    'pub const ANSWER: u64 = 42;',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('skips #[doc(hidden)] items instead of demanding a contract', () => {
  assert.deepEqual(
    codes(
      [
        '#[doc(hidden)]',
        'pub fn internal_helper() -> u64 { 1 }',
        '',
        '/// Contract.',
        '/// @purpose Probe.',
        '/// @returns One.',
        'pub fn visible() -> u64 { 1 }',
      ].join('\n')
    ),
    []
  );
});

it('does not require @param for an underscore parameter', () => {
  assert.deepEqual(codes(documented('pub fn ignore(_: u64) -> u64 {', ['@returns One.'])), []);
});

it('does not require @param for a destructured tuple pattern but accepts its names', () => {
  assert.deepEqual(
    codes(documented('pub fn sum((left, right): (u64, u64)) -> u64 {', ['@returns Sum.'])),
    []
  );
  assert.deepEqual(
    codes(
      documented('pub fn sum((left, right): (u64, u64)) -> u64 {', [
        '@param left Left.',
        '@param right Right.',
        '@returns Sum.',
      ])
    ),
    []
  );
});

it('accepts a duplicated @param like TypeScript instead of reporting an order violation', () => {
  assert.deepEqual(
    codes(
      documented('pub fn pair(first: u64, second: u64) -> u64 {', [
        '@param first First.',
        '@param first First again.',
        '@param second Second.',
        '@returns Pair.',
      ])
    ),
    []
  );
});

it('treats a public array/type item as fully documented when only block tags are present', () => {
  assert.deepEqual(
    codes(
      [
        '/// Contract.',
        '/// @purpose Probe.',
        'pub const TABLE: [u8; 4] = [1, 2, 3, 4];',
        '/// Contract.',
        '/// @purpose Probe.',
        'pub type Alias = u64;',
      ].join('\n')
    ),
    []
  );
});

it('explicitly rejects an unparseable exported declaration instead of failing open', () => {
  const found = codes('pub fn broken<T(value: u64) -> u64 { value }');
  assert.ok(found.includes('ERR_DBC_LINT_PARSE_FAILED'), found.join(','));
});

it('does not require contracts from pub(crate) items', () => {
  assert.deepEqual(
    codes(
      [
        'pub(crate) fn crate_helper() -> u64 { 1 }',
        'pub(super) struct CrateOnly;',
        '',
        '/// Contract.',
        '/// @purpose Probe.',
        '/// @returns One.',
        'pub fn visible() -> u64 { 1 }',
      ].join('\n')
    ),
    []
  );
});

it('ignores function bodies for later declarations (braces and strings do not break the scan)', () => {
  assert.deepEqual(
    codes(
      [
        '/// Contract.',
        '/// @purpose Probe.',
        '/// @returns One.',
        'pub fn one() -> u64 {',
        '  let text = "}{";',
        '  1',
        '}',
        '',
        '/// Contract.',
        '/// @purpose Probe.',
        '/// @returns Two.',
        'pub fn two() -> u64 {',
        '  let value = 2;',
        '  value',
        '}',
      ].join('\n')
    ),
    []
  );
});

it('keeps a documented item documented when a rustfmt-wrapped attribute follows the docs', () => {
  const content = [
    '/// Contract for the wrapped-attribute item.',
    '/// @purpose Probe rustfmt-wrapped attributes.',
    '/// @param value Input.',
    '/// @returns The value.',
    '#[allow(',
    '  clippy::too_many_arguments,',
    '  clippy::used_underscore_binding',
    ')]',
    'pub fn wrapped(value: u64) -> u64 {',
    '  value',
    '}',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('keeps doc contracts above a multi-line derive on a documented struct', () => {
  const content = [
    '/// Contract for the wrapped-derive struct.',
    '/// @purpose Probe wrapped derives.',
    '#[derive(',
    '  Clone,',
    '  Copy',
    ')]',
    'pub struct Wrapped {',
    '  /// Contract.',
    '  /// @purpose Field.',
    '  pub value: u64,',
    '}',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('recognises a multi-line cfg(test) attribute and still skips its test item', () => {
  const content = [
    '#[cfg(',
    '  test',
    ')]',
    'mod tests {',
    '  pub fn in_test() -> u64 { 1 }',
    '}',
    '',
    '/// Contract.',
    '/// @purpose Probe.',
    '/// @returns One.',
    'pub fn tail() -> u64 { 1 }',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('skips a module-scope macro_rules body instead of reporting its tokens as exports', () => {
  const content = [
    'macro_rules! make_item {',
    '  ( $name:ident ) => {',
    '    pub fn generated() -> u64 { 1 }',
    '  };',
    '}',
    '',
    '/// Contract.',
    '/// @purpose Probe.',
    '/// @returns Two.',
    'pub fn real() -> u64 { 2 }',
  ].join('\n');
  assert.deepEqual(codes(content), []);
  assert.deepEqual(
    parseRustEntities(content).map((entity) => entity.name),
    ['real']
  );
});

it('skips an item-position macro invocation body without scanning its tokens', () => {
  const content = [
    'generate_module! {',
    '  pub fn generated() -> u64 { 1 }',
    '}',
    '',
    '/// Contract.',
    '/// @purpose Probe.',
    '/// @returns Two.',
    'pub fn real() -> u64 { 2 }',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});

it('does not treat local fn/const from a trait default body as trait members', () => {
  const content = [
    '/// Contract.',
    '/// @purpose Probe trait.',
    'pub trait Probe {',
    '  /// Contract.',
    '  /// @purpose Required.',
    '  /// @returns Value.',
    '  fn required(&self) -> u64;',
    '',
    '  /// Contract.',
    '  /// @purpose Provided.',
    '  /// @returns Value.',
    '  fn provided(&self) -> u64 {',
    '    fn local_helper() -> u64 { 1 }',
    '    const LOCAL: u64 = 2;',
    '    local_helper() + LOCAL + self.required()',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(codes(content), []);
});
