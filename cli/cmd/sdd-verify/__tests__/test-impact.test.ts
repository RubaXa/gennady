// @file: Cross-language test selection, missing evidence and dirty worktrees.
// @spec: CLI-SDD-VERIFY
// @consumers: node:test
// @tests: cli/cmd/sdd-verify/test-impact.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  writeFileSync,
  utimesSync,
  statSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectDelta, testImpactPlan, testLinks } from '../test-impact.ts';
import { parseSddVerifyInvocation } from '../sdd-verify-invocation.ts';
test('a test can declare any source path, cycles and missing files cannot invent links', () => {
  const files = new Map([
    ['a.rs', '// @consumers: b.swift'],
    ['b.swift', '// @consumers: a.rs'],
    ['suite.exs', '# @tests: b.swift, unknown'],
    ['unrelated.ts', ''],
  ]);
  assert.deepEqual(testLinks(files, ['a.rs', 'unknown']), [
    { source: 'a.rs', test: 'suite.exs', via: '@consumers → @tests' },
  ]);
});
test('impact only reads a batch and never implies recheck', () => {
  const args = [
    'node',
    'gennady',
    'sdd-verify',
    '--batch',
    '[{"task":"foo","phase":"P1"}]',
    '--impact',
  ];
  assert.equal(parseSddVerifyInvocation(args).ok, true);
  assert.equal(parseSddVerifyInvocation([...args, '--recheck']).ok, false);
});
test('last success beats git status, touch, same mtime, rename, symlink and no link', () => {
  const dir = mkdtempSync(join(tmpdir(), 'g-impact-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    const f = join(dir, 'module.js');
    writeFileSync(f, 'aaaa');
    writeFileSync(join(dir, 'suite.mjs'), '// @tests: module.js');
    const read = () => testImpactPlan(dir, []);
    assert.equal(read().baseline, false);
    inspectDelta(dir, []).save();
    const prev = statSync(f);
    utimesSync(f, new Date(), new Date());
    assert.deepEqual(read().changed, []);
    writeFileSync(f, 'bbbb');
    utimesSync(f, prev.atime, prev.mtime);
    assert.deepEqual(read().tests, ['suite.mjs']);
    assert.deepEqual(read().changed, ['module.js']);
    renameSync(f, join(dir, 'new.js'));
    symlinkSync('new.js', f);
    assert.deepEqual(read().unlinked, ['module.js', 'new.js']);
    assert.equal(read().grantsPass, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('a command trace targets the test file without claiming all cases in it', () => {
  const files = new Map([
    ['doctor.js', ''],
    ['suite.js', ''],
    [
      'a.task.F.md',
      [
        '<!--SECTION:TEST_COVERAGE-->',
        '- Doctor runs → `suite.js` :: `first` :: command `node doctor.js`',
        '- Another feature → `suite.js` :: `second`',
        '<!--/SECTION:TEST_COVERAGE-->',
      ].join('\n'),
    ],
  ]);
  assert.deepEqual(
    testLinks(files, ['doctor.js']).map((row) => row.scenario),
    ['Doctor runs']
  );
});
test('legacy modules expose only coverage-backed candidates for the same owner', () => {
  const files = new Map([
    ['lib.rs', '// @spec: FOO'],
    ['contract.swift', '// @spec: FOO'],
    ['helper.swift', '// @spec: FOO'],
    [
      'a.task.F.md',
      [
        '<!--SECTION:TEST_COVERAGE-->',
        '- Contract → `contract.swift` :: `first`',
        '<!--/SECTION:TEST_COVERAGE-->',
      ].join('\n'),
    ],
  ]);
  assert.deepEqual(testLinks(files, ['lib.rs']), [
    { source: 'lib.rs', test: 'contract.swift', ticket: 'a.task.F.md', via: 'candidate @spec FOO' },
  ]);
});
