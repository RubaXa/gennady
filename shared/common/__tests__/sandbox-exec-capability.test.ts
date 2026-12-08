// @file: Deterministic tests for the cached nested sandbox-exec capability probe.
// @spec: SHARED
// @consumers: N/A (test file)

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  requireSandboxExec,
  sandboxExecCapability,
  sandboxExecTestOptions,
} from '../sandbox-exec-capability.ts';

describe('sandbox-exec capability probe', () => {
  it('classifies a successful probe as available and never skips or throws', () => {
    assert.deepEqual(sandboxExecCapability({ status: 0 }), { available: true });
    assert.deepEqual(sandboxExecTestOptions({ status: 0 }), { skip: false });
    assert.doesNotThrow(() => requireSandboxExec({ status: 0 }));
  });

  it('treats the sandbox_apply EPERM denial as a visible, actionable skip', () => {
    const probe = {
      status: 71,
      stderr: 'sandbox-exec: sandbox_apply: Operation not permitted',
    };
    const capability = sandboxExecCapability(probe);
    assert.equal(capability.available, false);
    if (capability.available) return;
    assert.equal(capability.cause, 'eperm');
    assert.match(capability.reason, /not a test failure/);
    const options = sandboxExecTestOptions(probe);
    assert.equal(typeof options.skip, 'string');
    assert.match(options.skip as string, /sandbox_apply/);
    assert.throws(() => requireSandboxExec(probe), /real nested sandbox is required/i);
  });

  it('fails instead of skipping on a spawn error or an unexpected probe failure', () => {
    for (const probe of [
      { error: { message: 'spawn /usr/bin/sandbox-exec ENOENT' } },
      { status: 1, stderr: 'sandbox-exec: invalid profile' },
      { status: null, stderr: '' },
    ]) {
      const capability = sandboxExecCapability(probe);
      assert.equal(capability.available, false);
      if (capability.available) continue;
      assert.equal(capability.cause, 'failure', JSON.stringify(probe));
      assert.match(capability.reason, /not a test skip/);
      assert.deepEqual(sandboxExecTestOptions(probe), { skip: false });
      assert.throws(() => requireSandboxExec(probe));
    }
  });

  it('caches the real probe for the whole process', () => {
    const first = sandboxExecCapability();
    const second = sandboxExecCapability();
    assert.equal(first, second, 'the production probe must be process-cached');
    const options = sandboxExecTestOptions();
    if (first.available) {
      assert.equal(options.skip, false);
      assert.doesNotThrow(() => requireSandboxExec());
    } else if (first.cause === 'failure') {
      assert.deepEqual(options.skip, false, 'a real probe failure must run the test, not skip it');
      assert.throws(() => requireSandboxExec(), /real nested sandbox is required/i);
    } else {
      assert.equal(typeof options.skip, 'string');
      assert.match(options.skip as string, /sandbox-exec/i);
      assert.throws(() => requireSandboxExec(), /real nested sandbox is required/i);
    }
  });
});
