// @file: Unit tests for the Rust source-contract bundle (headers, anchors, DBC docs).
// @spec: CLI-LINT
// @consumers: CI

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../checks/rust-file-contract.check.ts';

const OPTIONS = { maxRegionComments: 3, commentLanguage: 'en' } as const;

/** @purpose Collect the error codes the Rust contract bundle reports for one source text. */
function codes(content: string): string[] {
  return check(content, 'src/lib.rs', OPTIONS).map((error) => error.code);
}

it('fills the TypeScript contract gap: a bare exported Rust item fails the same family of checks', () => {
  const found = codes('pub fn add_one(value: u64) -> u64 {\n  value + 1\n}\n');
  assert.ok(found.includes('ERR_CLI_LINT_MISSING_FILE'), found.join(','));
  assert.ok(found.includes('ERR_CLI_LINT_MISSING_CONSUMERS'), found.join(','));
  assert.ok(found.includes('ERR_DBC_LINT_MISSING_CONTRACT'), found.join(','));
});

it('accepts the Rust file header before the first use declaration', () => {
  const found = codes(
    [
      '// @file: Probe helpers.',
      '// @spec: DEM',
      '// @consumers: N/A',
      'use std::fmt;',
      '',
      'pub fn format(value: u64) -> String {',
      '  value.to_string()',
      '}',
    ].join('\n')
  );
  assert.ok(!found.includes('ERR_CLI_LINT_MISSING_FILE'), found.join(','));
  assert.ok(!found.includes('ERR_CLI_LINT_MISSING_CONSUMERS'), found.join(','));
});

it('does not treat a header placed after use as valid (same boundary rule as TypeScript imports)', () => {
  const found = codes(['use std::fmt;', '// @file: Late header.', '// @consumers: N/A'].join('\n'));
  assert.ok(found.includes('ERR_CLI_LINT_MISSING_FILE'), found.join(','));
});

it('requires @param and @returns tags for an exported Rust function', () => {
  const content = [
    '// @file: Probe helpers.',
    '// @consumers: N/A',
    '',
    '/// Adds one.',
    '/// @purpose Add one to the value.',
    'pub fn add_one(value: u64) -> u64 {',
    '  value + 1',
    '}',
  ].join('\n');
  const errors = check(content, 'src/lib.rs', OPTIONS);
  const codesFound = errors.map((error) => error.code);
  assert.ok(codesFound.includes('ERR_DBC_LINT_PARAM_MISSING'), codesFound.join(','));
  assert.ok(codesFound.includes('ERR_DBC_LINT_RETURNS_MISSING'), codesFound.join(','));
  assert.ok(
    errors.some((error) => error.message.includes("Parameter 'value' is missing from contract"))
  );
});

it('flags an extra @param and an unexpected @returns for a non-function item', () => {
  const content = [
    '// @file: Probe helpers.',
    '// @consumers: N/A',
    '',
    '/// The answer.',
    '/// @purpose P',
    '/// @param wrong not in signature',
    '/// @returns nope',
    'pub const ANSWER: u64 = 42;',
  ].join('\n');
  const found = codes(content);
  assert.ok(found.includes('ERR_DBC_LINT_PARAM_EXTRA'), found.join(','));
  assert.ok(found.includes('ERR_DBC_LINT_RETURNS_UNEXPECTED'), found.join(','));
});

it('skips private items and #[cfg(test)] items, matching the TypeScript exported-surface rule', () => {
  const found = codes(
    [
      '// @file: Probe helpers.',
      '// @consumers: N/A',
      '',
      'fn private_helper() -> u64 { 1 }',
      '',
      '#[cfg(test)]',
      'mod tests {',
      '  pub fn exported_in_test() -> u64 { 2 }',
      '}',
      '',
      '/// Public helper.',
      '/// @purpose P',
      '/// @returns The value.',
      'pub fn public_helper() -> u64 { 3 }',
    ].join('\n')
  );
  assert.deepEqual(found, []);
});

it('accepts a fully documented Rust file with no contract findings', () => {
  const found = codes(
    [
      '// @file: Probe helpers.',
      '// @spec: DEM',
      '// @consumers: N/A',
      '',
      '/// Adds one.',
      '/// @purpose Add one to the value.',
      '/// @param value Input value.',
      '/// @returns The incremented value.',
      'pub fn add_one(value: u64) -> u64 {',
      '  value + 1',
      '}',
    ].join('\n')
  );
  assert.deepEqual(found, []);
});

it('flags Cyrillic inside Rust /// contracts when the project language is en', () => {
  const content = [
    '// @file: Probe helpers.',
    '// @consumers: N/A',
    '',
    '/// Добавляет единицу.',
    '/// @purpose Add one.',
    '/// @returns The value.',
    'pub fn add_one() -> u64 { 1 }',
  ].join('\n');
  const errors = check(content, 'src/lib.rs', OPTIONS);
  assert.ok(
    errors.some((error) => error.code === 'ERR_CLI_LINT_NON_ENGLISH' && error.line === 4),
    errors.map((error) => `${error.line}:${error.code}`).join(',')
  );
});

it('honours a resolved dbc exemption without disabling the other Rust contracts', () => {
  const content = ['use std::fmt;', 'pub fn undeclared() -> u64 { 1 }'].join('\n');
  const errors = check(content, 'src/lib.rs', { ...OPTIONS, dbcEnabled: false });
  const found = errors.map((error) => error.code);
  assert.ok(found.includes('ERR_CLI_LINT_MISSING_FILE'), found.join(','));
  assert.ok(!found.includes('ERR_DBC_LINT_MISSING_CONTRACT'), found.join(','));
});
