// @file: Plugin routing, actual runner output and empty selection regression.
// @spec: CLI-VERIFY
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { testSelection } from '../../../../shared/verify/execution/selected-tests.ts';
import { parseVerifyInvocation } from '../verify.types.ts';

test('one Swift selector retains custom flags without treating a zero count as success', () => {
  const configured = {
    cwd: '/work',
    env: { TMPDIR: '/work/.tmp' },
    argv: ['swift', 'test', '--scratch-path', '.tmp/cache'],
    timeoutMs: 5000,
  };
  const selected = testSelection([configured], 'A|B');
  assert.deepEqual(selected.argv, [...configured.argv, '--filter', 'A|B']);
  assert.throws(() => testSelection([configured, configured], 'A'));
  assert.throws(() => testSelection([configured], '--disable-sandbox'));
  assert.equal(selected.executed('Executed 0 tests, with 0 failures'), false);
  assert.equal(selected.executed('Test run with 1 test passed'), true);
  assert.equal(selected.executed('Executed 48 tests, with 0 failures'), true);
});

test('new runners use the same CLI and reject ambiguous mixed scopes', () => {
  const base = { cwd: '/project', timeoutMs: 5000 };
  const node = { ...base, argv: ['node', '--test', 'test.js'] };
  const cargo = { ...base, argv: ['cargo', 'test', '--locked'] };
  const js = testSelection([node], 'menu');
  assert.deepEqual(js.argv.slice(0, 3), ['node', '--test', '--test-name-pattern=menu']);
  assert.match(js.argv[3]!, /^--test-reporter=file:.*selection-reporter.mjs$/);
  assert.equal(js.argv.at(-1), 'test.js');
  assert.equal(js.executed('# pass 0'), false);
  assert.equal(js.executed('# pass 1\n# passed cases 0'), false);
  assert.equal(js.executed('# passed cases 1'), true);
  const rust = testSelection([cargo], 'core');
  assert.deepEqual(rust.argv, ['cargo', 'test', '--locked', '--', 'core']);
  assert.equal(rust.executed('test result: ok. 0 passed;'), false);
  assert.equal(rust.executed('test result: ok. 1 passed;'), true);
  const nt = testSelection(
    [{ ...base, argv: ['cargo', 'nextest', 'run', '--workspace', '--locked'] }],
    'menu'
  );
  assert.deepEqual(nt.argv, ['cargo', 'nextest', 'run', '--workspace', '--locked', '--', 'menu']);
  assert.equal(nt.executed('Summary [ 0.008s] 1 test run: 1 passed, 1 skipped'), true);
  assert.equal(nt.executed('Summary [ 0.000s] 0 tests run: 0 passed, 2 skipped'), false);
  assert.throws(() => testSelection([node, cargo], 'one'));
});

test('a real Node file with no matches or a skipped case cannot stand in for an execution', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'node-select-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(
    join(cwd, 'target.cjs'),
    `const test=require('node:test');
test('menu',()=>{});
test.skip('disabled',()=>{});
test('unrelated',()=>{throw Error('out of scope')})`
  );
  for (const filter of ['menu', 'absent', 'disabled']) {
    const cmd = testSelection(
      [{ cwd, argv: ['node', '--test', 'target.cjs'], timeoutMs: 8000 }],
      filter
    );
    const output = execFileSync(process.execPath, cmd.argv.slice(1), {
      cwd,
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
      timeout: 8000,
    });
    assert.equal(cmd.executed(output), filter === 'menu', output);
  }
});

test('a filter selects development feedback only, outside the evidence path', () => {
  const args = ['node', 'gennady', 'verify', '--phase', 'unit', '--filter', 'menu'];
  assert.equal(parseVerifyInvocation(args).ok, true);
  for (const incompatible of ['--plan', '--json'])
    assert.equal(parseVerifyInvocation([...args, incompatible]).ok, false);
});

test('an additional runner provides its own arguments and success signal without a CLI flag', () => {
  const command = { cwd: '/project', argv: ['custom-runner', 'tests'], timeoutMs: 1000 };
  assert.throws(() => testSelection([command], 'menu'));
  const selected = testSelection([command], 'menu', [
    {
      id: 'anystack',
      filterTests(argv, name) {
        if (argv[0] !== 'custom-runner') return;
        return { argv: [...argv, '--case', name], executed: (output) => output === 'ran ' + name };
      },
    },
  ]);
  assert.deepEqual(selected.argv, ['custom-runner', 'tests', '--case', 'menu']);
  assert.equal(selected.executed('ran menu'), true);
  assert.equal(selected.executed('0 cases'), false);
});
