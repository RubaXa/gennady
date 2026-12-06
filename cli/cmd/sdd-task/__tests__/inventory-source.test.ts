// @file: Unit tests for the reverse-inventory language capability gate (N6: Rust audit acceptance).
// @spec: CLI-SDD-TASK
// @consumers: sdd-task.cmd.ts

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isInventoryCapableSource } from '../inventory-source.ts';

describe('reverse-inventory source capability', () => {
  it('accepts the JS/TS family through the contract-lint/prompt adapter', () => {
    for (const file of ['src/app.ts', 'src/app.tsx', 'src/app.js', 'src/app.mjs']) {
      assert.equal(isInventoryCapableSource(file), true, file);
    }
  });

  it('accepts Rust sources through the pub-item adapter (N6 regression)', () => {
    for (const file of ['xtask/src/lib.rs', 'crates/rules/src/rule.rs']) {
      assert.equal(isInventoryCapableSource(file), true, file);
    }
  });

  it('keeps languages without a symbol adapter unavailable instead of silently degrading', () => {
    for (const file of ['cmd/main.go', 'Sources/App.swift', 'pkg/api.py', 'docs/README.md']) {
      assert.equal(isInventoryCapableSource(file), false, file);
    }
  });
});
