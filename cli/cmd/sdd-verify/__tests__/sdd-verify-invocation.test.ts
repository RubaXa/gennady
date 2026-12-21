// @file: Public UV-14 task/phase-only sdd-verify invocation contract.
// @spec: CLI-SDD-VERIFY
// @consumers: CI

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ERR_CLI_SDD_VERIFY_BAD_INVOCATION,
  parseSddVerifyInvocation,
} from '../sdd-verify-invocation.ts';
import { contiguousSddPhaseGroupLength } from '../sdd-verify-batch.ts';

const argv = (...rest: string[]): string[] => ['node', 'gennady.ts', 'sdd-verify', ...rest];

describe('UV-14 sdd-verify public invocation', () => {
  it('accepts recheck only with an explicit batch', () => {
    const pairs = [{ task: 'a.md', phase: 'P1' }];
    assert.deepEqual(
      parseSddVerifyInvocation(argv('--batch', JSON.stringify(pairs), '--recheck')),
      {
        ok: true,
        invocation: { batch: pairs, recheck: true },
      }
    );
    assert.equal(
      parseSddVerifyInvocation(argv('--task', 'a.md', '--phase', 'P1', '--recheck')).ok,
      false
    );
  });
  it('groups 13 adjacent ticket phases without changing order or merging repeated phases', () => {
    const sizes = [2, 2, 3, 2, 2, 2];
    const pairs = sizes.flatMap((size, ticket) =>
      Array.from({ length: size }, (_, phase) => ({
        task: `task-${ticket}`,
        phase: `P${phase + 1}`,
      }))
    );
    const groups: number[] = [];
    for (let index = 0; index < pairs.length; ) {
      const length = contiguousSddPhaseGroupLength(pairs, index);
      groups.push(length);
      index += length;
    }
    assert.deepEqual(groups, sizes);
    assert.equal(
      contiguousSddPhaseGroupLength(
        [
          { task: 'a', phase: 'P1' },
          { task: 'a', phase: 'P1' },
        ],
        0
      ),
      1
    );
  });
  it('accepts explicit ordered pairs and rejects ambiguous batches', () => {
    const pairs = [
      { task: 'a.md', phase: 'P1' },
      { task: 'b.md', phase: 'P2' },
    ];
    assert.deepEqual(parseSddVerifyInvocation(argv('--batch', JSON.stringify(pairs))), {
      ok: true,
      invocation: { batch: pairs },
    });
    for (const args of [
      ['--batch', '[]'],
      ['--batch', '[{"task":"a"}]'],
      ['--batch', JSON.stringify(pairs), '--task', 'a'],
    ]) {
      assert.equal(parseSddVerifyInvocation(argv(...args)).ok, false);
    }
  });
  it('accepts only complete task/phase identity', () => {
    assert.deepEqual(
      parseSddVerifyInvocation(argv('--task', 'specs/app/task.md', '--phase', 'P2')),
      {
        ok: true,
        invocation: { task: 'specs/app/task.md', phase: 'P2' },
      }
    );
  });

  it('rejects the removed profile/only/skip compatibility surface and bare invocation', () => {
    for (const args of [
      [],
      ['--profile', 'full'],
      ['--only', 'lint'],
      ['--skip', 'format'],
      ['--task', 'specs/app/task.md', '--phase', 'P2', '--legacy-overlay', 'old-proof'],
      ['--task', 'specs/app/task.md'],
      ['--phase', 'P2'],
    ]) {
      const result = parseSddVerifyInvocation(argv(...args));
      assert.equal(result.ok, false, args.join(' '));
      if (!result.ok) {
        assert.match(result.message, new RegExp(ERR_CLI_SDD_VERIFY_BAD_INVOCATION));
        assert.match(result.message, /--task <ticket-path> --phase <PhaseID>/);
      }
    }
  });

  it('does not expose a staged or dirty-tree bypass', () => {
    const result = parseSddVerifyInvocation(
      argv('--task', 'specs/app/task.md', '--phase', 'P2', '--staged')
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /staged/);
  });
});
