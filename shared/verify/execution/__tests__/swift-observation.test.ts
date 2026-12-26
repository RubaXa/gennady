// @file: Reject mutable, cached or externally authored Swift invocations from shared observations.
// @spec: CLI-VERIFY
// @consumers: CI

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { PlannedVerifyStep } from '../../model/verify-step.type.ts';
import { isSwiftObservation } from '../swift-observation.ts';

const swiftlint = [
  'swiftlint',
  'lint',
  '--no-cache',
  '--strict',
  '--quiet',
  '--config',
  'ios/.swiftlint.yml',
  'ios/Sources',
];
const swiftformat = [
  'swiftformat',
  '--lint',
  '--cache',
  'ignore',
  '--config',
  'ios/.swiftformat',
  'ios',
];
function observation(argv: readonly string[]): PlannedVerifyStep {
  return {
    plugin: 'anystack',
    id: 'anystack:observation',
    tags: ['swift'],
    needs: [],
    executor: 'local',
    effect: 'observe',
    command: { argv, cwd: '/project', timeoutMs: 5000 },
    requires: [],
    timeoutMs: 5000,
    onFailure: 'stop-phase',
  };
}

it('admits only a bounded read-only direct pair with both caches disabled', () => {
  for (const argv of [swiftlint, swiftformat]) {
    const step = observation(argv);
    assert.equal(isSwiftObservation(step), true);
    for (const changed of [
      { ...step, executor: 'remote-job' as const },
      { ...step, effect: 'repair' as const },
      { ...step, command: { ...step.command!, env: { TOOLCHAINS: 'other' } } },
      { ...step, needs: ['anystack:before' as const] },
      { ...step, writes: { root: '/project', include: ['**'] } },
    ])
      assert.equal(isSwiftObservation(changed), false);
  }
  for (const argv of [
    swiftlint.filter((arg) => arg !== '--no-cache'),
    swiftformat.filter((arg) => arg !== '--cache' && arg !== 'ignore'),
    [...swiftlint, '--fix'],
    ['sh', '-c', ...swiftformat],
    ['echo', ...swiftlint.slice(1)],
    swiftformat.map((arg) => arg.replace('ios', '../ios')),
    swiftlint.map((arg) => arg.replace('ios/Sources', 'ios/Tests')),
    swiftformat.map((arg) => arg.replace('ios/.swiftformat', 'ios/external')),
  ])
    assert.equal(isSwiftObservation(observation(argv)), false);
});
