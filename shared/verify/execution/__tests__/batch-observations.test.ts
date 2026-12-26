// @file: Reuse boundaries for a single invocation's read-only observations.
// @spec: CLI-VERIFY
// @consumers: node --test
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { BatchObservations, observeBatchStep } from '../batch-observations.ts';
import type { ProcessOutcome } from '../local.executor.ts';
import type { PlannedVerifyStep } from '../../model/verify-step.type.ts';

function example() {
  const batch = new BatchObservations(new Set(['rust:test', 'anystack:swift']));
  let executions = 0;
  const phase = async (
    input = 'repo',
    ok = true,
    argv = 'test',
    effect = 'observe',
    id = 'anystack:swift'
  ) => {
    const step = {
      id,
      executor: 'local',
      command: { argv: [argv] },
      effect,
    } as unknown as PlannedVerifyStep;
    const result = await batch.run(input, () =>
      observeBatchStep(
        step,
        async () =>
          ({
            identity: String(++executions),
            exitCode: ok ? 0 : 1,
            termination: 'completed',
          }) as ProcessOutcome
      )
    );
    batch.finish(ok);
    return result.identity;
  };
  return phase;
}
it('retains process identity only for identical committed inputs within one batch', async () => {
  const phase = example();
  assert.equal(await phase(), '1');
  assert.equal(await phase(), '1');
  assert.equal(await phase('changed'), '2');
  assert.equal(await phase('changed', true, 'other'), '3');
  assert.equal(await example()(), '1');
});
it('rejects failure, repair and unlisted commands', async () => {
  const phase = example();
  assert.equal(await phase('repo', false), '1');
  assert.equal(await phase(), '2');
  for (const [effect, id] of [
    ['repair', 'rust:test'],
    ['observe', 'other'],
  ] as const) {
    const invoke = () => phase('repo', true, 'test', effect, id);
    assert.notEqual(await invoke(), await invoke());
  }
});
