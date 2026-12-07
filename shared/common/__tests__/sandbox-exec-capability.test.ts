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
  it('caches the probe result and exposes a matching skip decision', () => {
    const first = sandboxExecCapability();
    const second = sandboxExecCapability();
    assert.equal(first, second, 'the probe must be process-cached, not re-spawned');
    const options = sandboxExecTestOptions();
    if (first.available) {
      assert.equal(options.skip, false, 'a working sandbox never skips the test');
      assert.doesNotThrow(() => requireSandboxExec());
    } else {
      assert.equal(typeof options.skip, 'string');
      assert.ok((options.skip as string).length > 0);
      assert.match(options.skip as string, /sandbox-exec/i);
      assert.match(options.skip as string, /unavailable|macOS-only/i);
      assert.throws(() => requireSandboxExec(), /real nested sandbox is required/i);
    }
  });

  it('never turns an unavailable sandbox into an unsandboxed run', () => {
    const capability = sandboxExecCapability();
    if (capability.available) return;
    assert.throws(() => requireSandboxExec(), new RegExp(capability.reason.split('.')[0]!));
    assert.match(capability.reason, /not a test failure/);
  });
});
