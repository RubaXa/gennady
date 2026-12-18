// @file: Tests for deterministic deleted/changed test detector.
// @consumers: node:test runner

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectTestChangeFlags, isTestFilePath } from '../test-change-detector.ts';

describe('test-change-detector', () => {
  it('detects deleted test file', () => {
    const flags = detectTestChangeFlags(
      { files: [{ path: 'src/foo.test.ts', status: 'D', plus: 0, minus: 12 }] },
      ''
    );
    assert.strictEqual(flags.length, 1);
    assert.strictEqual(flags[0]!.kind, 'deleted-test-file');
  });

  it('detects removed test case and changed assertion', () => {
    const diff = [
      'diff --git a/src/foo.test.ts b/src/foo.test.ts',
      '--- a/src/foo.test.ts',
      '+++ b/src/foo.test.ts',
      '@@ -10,4 +10,4 @@',
      "-it('old behavior', () => {",
      '-  expect(result).toBe(1);',
      '-});',
      "+it('new behavior', () => {",
      '+  expect(result).toBe(2);',
      '+});',
    ].join('\n');
    const flags = detectTestChangeFlags(
      { files: [{ path: 'src/foo.test.ts', status: 'M', plus: 3, minus: 3 }] },
      diff
    );
    assert.ok(flags.some((f) => f.kind === 'removed-test-case' && f.name === 'old behavior'));
    assert.ok(flags.some((f) => f.kind === 'changed-assertion' && f.removedAssertions === 1));
  });

  it('ignores pure additions of new tests and non-test files', () => {
    const diff = [
      'diff --git a/src/foo.test.ts b/src/foo.test.ts',
      '+++ b/src/foo.test.ts',
      '@@ -1,0 +1,2 @@',
      "+it('new behavior', () => {",
      '+  expect(result).toBe(2);',
      '+});',
    ].join('\n');
    assert.deepStrictEqual(
      detectTestChangeFlags(
        { files: [{ path: 'src/foo.test.ts', status: 'M', plus: 3, minus: 0 }] },
        diff
      ),
      []
    );
    assert.strictEqual(isTestFilePath('src/foo.ts'), false);
  });
});
