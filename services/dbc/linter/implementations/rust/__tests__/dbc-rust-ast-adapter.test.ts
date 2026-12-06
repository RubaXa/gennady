// @file: Acceptance tests for the Rust pub-item export adapter.
// @spec: DBC-DBC-LINTER
// @consumers: inventory-sync

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseRustExportNames } from '../dbc-rust-ast-adapter.ts';

describe('Rust export adapter', () => {
  it('collects only externally public items', () => {
    const names = parseRustExportNames(`
      pub fn alpha() {}
      pub struct Beta;
      pub enum Gamma { A }
      pub trait Delta {}
      pub type Epsilon = u8;
      pub const ZETA: u8 = 1;
      fn private() {}
      pub(crate) fn crate_only() {}
      pub(super) fn super_only() {}
    `);
    assert.deepEqual(names.local.sort(), ['Beta', 'Delta', 'Epsilon', 'Gamma', 'ZETA', 'alpha']);
    assert.equal(names.starReexport, false);
    assert.equal(names.hasDefault, false);
  });

  it('collects pub use re-exports including aliases and brace groups', () => {
    const names = parseRustExportNames(`
      pub use crate::core::Thing;
      pub use crate::core::Other as Renamed;
      pub use crate::core::{First, Second as Third};
    `);
    assert.deepEqual(names.reexported.sort(), ['First', 'Renamed', 'Thing', 'Third']);
  });

  it('marks a star re-export as an unverifiable surface', () => {
    const names = parseRustExportNames('pub use crate::rules::*;\n');
    assert.equal(names.starReexport, true);
  });

  it('ignores commented-out items and whole #[cfg(test)] modules', () => {
    const names = parseRustExportNames(`
      // pub fn commented_out() {}
      /* pub struct AlsoComment; */
      pub fn real() {}
      #[cfg(test)]
      mod tests {
        pub fn test_only_helper() {}
      }
      pub fn after_tests() {}
    `);
    assert.deepEqual(names.local.sort(), ['after_tests', 'real']);
  });

  it('handles async and unsafe public functions', () => {
    const names = parseRustExportNames(`
      pub async fn fetch() {}
      pub unsafe fn raw() {}
      pub extern "C" fn c_api() {}
    `);
    assert.deepEqual(names.local.sort(), ['c_api', 'fetch', 'raw']);
  });
});

describe('Rust export adapter — multiline and cfg(test) boundaries', () => {
  it('collects a rustfmt-wrapped multiline pub use statement', () => {
    const names = parseRustExportNames(`
      pub use crate::core::{
        WrappedFirst,
        WrappedSecond as Renamed,
      };
      pub fn after() {}
    `);
    assert.deepEqual(names.reexported.sort(), ['Renamed', 'WrappedFirst']);
    assert.deepEqual(names.local, ['after']);
  });

  it('drops brace-less #[cfg(test)] items without dropping production after them', () => {
    const names = parseRustExportNames(`
      pub fn before() {}
      #[cfg(test)]
      mod tests;
      #[cfg(test)]
      use super::*;
      pub fn after() {}
    `);
    assert.deepEqual(names.local.sort(), ['after', 'before']);
  });

  it('keeps production lines after a one-line #[cfg(test)] item', () => {
    const names = parseRustExportNames(`
      #[cfg(test)]
      fn helper() { let _ = 1; }
      pub fn production() {}
    `);
    assert.deepEqual(names.local, ['production']);
  });
});

describe('Rust export adapter — comma items, cfg variants and nested use', () => {
  it('strips a same-line #[cfg(test)] module, keeping production after it', () => {
    const names = parseRustExportNames(`
      #[cfg(test)] mod tests { pub fn helper() {} }
      pub fn production() {}
    `);
    assert.deepEqual(names.local, ['production']);
  });

  it('strips cfg(all(test, ...)) modules', () => {
    const names = parseRustExportNames(`
      #[cfg(all(test, feature = "probe"))]
      mod tests {
        pub fn helper() {}
      }
      pub fn production() {}
    `);
    assert.deepEqual(names.local, ['production']);
  });

  it('drops a #[cfg(test)] struct field without eating production after it', () => {
    const names = parseRustExportNames(`
      pub struct Config {
        #[cfg(test)]
        test_only: u8,
        live: u8,
      }
      pub fn production() {}
    `);
    assert.deepEqual(names.local.sort(), ['Config', 'production']);
  });

  it('collects names from nested pub use brace groups', () => {
    const names = parseRustExportNames(`
      pub use crate::core::{outer::{Inner, Other as Renamed}, sibling};
      pub fn after() {}
    `);
    assert.deepEqual(names.reexported.sort(), ['Inner', 'Renamed', 'sibling']);
    assert.deepEqual(names.local, ['after']);
  });
});
