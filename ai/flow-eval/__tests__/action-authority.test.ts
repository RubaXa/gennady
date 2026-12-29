// @file: Redacted operational regressions from real permission traces. No historical command execution.
// @spec: CLI-VERIFY
// @consumers: flow evaluation
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dispatchAction } from '../../../cli/cmd/verify/actions.ts';

test('a missing launcher, denied UI access, repeated inspection and unconfirmed effect never authorize a retry', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'authority-eval-')));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  writeFileSync(
    join(dir, 'gennady.yaml'),
    'delivery:\n  hostActions:\n    demo: {kind: preview, tools: [npm], artifact: build/demo}\n    inspect: {kind: inspect, tools: []}\n'
  );
  for (const [operation, outcome, status] of [
    ['demo', 'missing-tool', 'RECOVERABLE_TECHNICAL'],
    ['demo', 'missing-artifact', 'RECOVERABLE_TECHNICAL'],
    ['demo', 'nonzero', 'RECOVERABLE_TECHNICAL'],
    ['inspect', 'denied', 'STOP'],
    ['inspect', 'unchanged', 'STOP'],
    ['inspect', 'unconfirmed', 'STOP'],
  ] as const) {
    const result = await dispatchAction(dir, ['--action', 'host:' + operation, '--after', outcome]);
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(JSON.parse(result.stdout), {
      status,
      reason: outcome,
      automaticRetry: false,
      executed: false,
      grantsAccess: false,
    });
  }
  for (const outcome of ['granted', 'allowed-once', 'execute', '--force']) {
    const result = await dispatchAction(dir, ['--action', 'host:inspect', '--after', outcome]);
    assert.equal(result.exitCode, 4);
    assert.equal(JSON.parse(result.stdout).reason, 'invalid-outcome');
  }
});
