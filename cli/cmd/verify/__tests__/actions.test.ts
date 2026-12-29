// @file: Exercise discovery, admission and non-authorizing host requests against real Verify plans.
// @spec: CLI-VERIFY
// @consumers: local workflow regression gate
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { dispatchAction } from '../actions.ts';
import { hostBoundary, hostActions } from '../../../../shared/verify/execution/action-boundary.ts';

const config = `stack:
  use: [anystack]
verify:
  presets:
    anystack:
      phases:
        probe:
          include: [sample]
      steps:
        sample:
          tags: [sample]
          executor: local
          effect: observe
          command:
            argv: [node, check.mjs]
            cwd: .
          timeout: 10s
          onFailure: stop-phase
`;
function setup(t: import('node:test').TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-actions-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (data: string) => fs.writeFileSync(join(root, 'gennady.yaml'), data);
  const run = (...args: string[]) => dispatchAction(root, args);
  write(config);
  return { root, run, write };
}
test('workspace and planned actions cannot substitute for a run, nonzero propagates', async (t) => {
  const { root, run } = setup(t);
  fs.writeFileSync(join(root, 'check.mjs'), 'process.exitCode=17;');
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'fixture',
    ],
  ])
    execFileSync('git', args, { cwd: root });
  assert.equal(JSON.parse((await run('--action', 'local:workspace')).stdout).changed, 0);
  const catalog = JSON.parse((await run('--actions')).stdout);
  assert.ok(catalog.phases.includes('probe'));
  assert.equal(catalog.executed, false);
  assert.equal(JSON.parse((await run('--action', 'probe', '--plan')).stdout).status, 'LOCAL');
  const failure = await run('--action', 'probe');
  assert.notEqual(failure.exitCode, 0);
  assert.match(failure.stdout, /17/);
});
test('unknown actions, shell commands, missing programs and unrelated flags fail closed', async (t) => {
  const { run, write } = setup(t);
  for (const args of [
    ['--action', 'probe;foo'],
    ['--action', 'probe', '--replace'],
    ['--actions', '--plan'],
    ['--action', 'host:unknown'],
    ['--action', 'constructor'],
  ]) {
    assert.equal((await run(...args)).exitCode, 4);
  }
  for (const argv of ['sh, -c, true', 'node, -e, eval', '__missing_binary__', '../outside.sh']) {
    write(config.replace('node, check.mjs', argv));
    const r = await run('--action', 'probe');
    assert.equal(r.exitCode, 4);
    assert.equal(JSON.parse(r.stdout).executed, false);
  }
});
test('preview preflight classifies missing tools before asking, never executes or grants consent', async (t) => {
  const { root, run, write } = setup(t);
  write('delivery:\n  hostActions:\n    demo: {kind: preview, tools: [node], artifact: app}\n');
  const action = hostActions(root).get('demo')!;
  assert.equal(hostBoundary(root, action, '').reason, 'missing-tool');
  assert.equal((await run('--action', 'host:demo')).exitCode, 4);
  fs.symlinkSync(tmpdir(), join(root, 'app'));
  assert.equal((await run('--action', 'host:demo')).exitCode, 4);
  fs.unlinkSync(join(root, 'app'));
  fs.mkdirSync(join(root, 'app'));
  const r = await run('--action', 'host:demo');
  assert.equal(r.exitCode, 3);
  assert.deepEqual(JSON.parse(r.stdout), {
    status: 'EXTERNAL_AUTHORITY_REQUIRED',
    kind: 'preview',
    automaticRetry: false,
    executed: false,
    grantsAccess: false,
  });
});
test('host manifest cannot supply code, allow rules, traversal or secrets to the response', async (t) => {
  const { write, run } = setup(t);
  for (const field of [
    'command: leak',
    'artifact: ../leak',
    'artifact: /leak',
    'allow: true',
    'tools: ["/leak"]',
    'tools: ["node -e leak"]',
  ]) {
    write('delivery:\n  hostActions:\n    demo: {kind: inspect, tools: [], ' + field + '}\n');
    const r = await run('--action', 'host:demo');
    assert.equal(r.exitCode, 4);
    assert.doesNotMatch(r.stdout, /leak/);
  }
});
