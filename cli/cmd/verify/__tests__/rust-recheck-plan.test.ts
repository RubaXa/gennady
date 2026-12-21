// @file: Strict Rust recheck plan projection contract.
// @spec: CLI-VERIFY
// @consumers: CI
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { VerifyPlan } from '../../../../shared/verify/model/verify-report.type.ts';
import { projectRustRecheckPlan } from '../verify.cmd.ts';

it('keeps strict observations and rejects a weakened command or missing selected test', () => {
  const commands = [
    [
      'cargo',
      'clippy',
      '--fix',
      '--allow-dirty',
      '--allow-staged',
      '--allow-no-vcs',
      '--workspace',
      '--all-targets',
    ],
    ['cargo', 'fmt', '--all'],
    ['cargo', 'fmt', '--all', '--', '--check'],
    ['cargo', 'check', '--workspace', '--all-targets', '--locked'],
    ['cargo', 'clippy', '--workspace', '--all-targets', '--locked', '--', '-D', 'warnings'],
    ['cargo', 'nextest', 'run', '--workspace', '--locked'],
  ];
  const ids = ['clippy-fix', 'format-fix', 'fmt', 'check', 'clippy', 'test'];
  const plan: VerifyPlan = {
    phase: 'unit',
    trust: { level: 'local-runner', source: 'builtin:rust.phases.unit' },
    steps: ids.map((id, index) => ({
      id: `rust:${id}` as const,
      plugin: 'rust',
      tags: [],
      needs: index ? [`rust:${ids[index - 1]}` as const] : [],
      executor: 'local',
      effect: index < 2 ? 'repair' : 'observe',
      command: { argv: commands[index]!, cwd: '/tmp', timeoutMs: 1000 },
      requires: [],
      timeoutMs: 1000,
      onFailure: 'stop-phase',
    })),
  };
  const projected = projectRustRecheckPlan(plan);
  assert.deepEqual(
    projected?.steps.map((step) => step.id),
    ['rust:fmt', 'rust:check', 'rust:clippy', 'rust:test']
  );
  assert.deepEqual(projected?.steps[0]?.needs, []);
  const weakened = {
    ...plan,
    steps: plan.steps.map((step) =>
      step.id === 'rust:clippy'
        ? {
            ...step,
            command: {
              ...step.command!,
              argv: ['cargo', 'clippy', '--workspace', '--all-targets', '--locked'],
            },
          }
        : step
    ),
  };
  assert.equal(projectRustRecheckPlan(weakened), null);
  assert.equal(projectRustRecheckPlan({ ...plan, steps: plan.steps.slice(0, -1) }), null);
  const filtered = {
    ...plan,
    steps: plan.steps.map((step) =>
      step.id === 'rust:test'
        ? {
            ...step,
            command: {
              ...step.command!,
              argv: [...step.command!.argv, '--filter-expr', 'test(foo)'],
            },
          }
        : step
    ),
  };
  assert.equal(projectRustRecheckPlan(filtered), null);
});
