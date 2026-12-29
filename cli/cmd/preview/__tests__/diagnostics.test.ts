// @file: Distinguish technical delivery, individual action evidence and product acceptance.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameStats, matchesLaunch } from '../../../../plugins/anystack/macos/diagnostics.ts';
import { previewOptions } from '../../../../shared/verify/preview.ts';

test('observation cannot turn into a rebuild or implicit replacement', () => {
  assert.equal(previewOptions(['--status']).mode, '--status');
  assert.equal(previewOptions(['--inspect']).mode, '--inspect');
  const click = ['--check', 'Reviewers', '--expect', 'Approval details'];
  assert.equal(previewOptions([...click, '--measure']).mode, '--check');
  assert.throws(() => previewOptions([...click, '--replace']));
  assert.throws(() => previewOptions(['--check', 'Reviewers']));
  assert.throws(() => previewOptions(['--check', 'Events', '--expect', 'Events']));
});
test('unchanged PID and bundle path cannot authenticate a replaced build', () => {
  const before = { pid: 10, path: '/demo.app', hash: 'one', started: 30, revision: 'abc' };
  assert.equal(matchesLaunch(before, { ...before }), true);
  for (const mismatch of [
    { pid: 11 },
    { started: 42 },
    { revision: 'other' },
    { hash: 'new' },
    { path: '/sibling.app' },
  ]) {
    assert.equal(matchesLaunch(before, { ...before, ...mismatch }), false);
  }
});
test('motion evidence separates start delay and includes the worst gap', () => {
  const timing = frameStats([104, 112, 120, 128, 170]);
  assert.equal(timing?.firstUpdateMs, 104);
  assert.equal(timing?.maxMs, 42);
  for (const samples of [[], [8, 9], [0, 2, 1], [0, 1, NaN]])
    assert.equal(frameStats(samples), null);
});
