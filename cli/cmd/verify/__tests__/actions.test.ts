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
test('bound operations reject a sibling checkout, changed HEAD, overrides and malformed options before dispatch', async (t) => {
  const { root, run } = setup(t);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Probe',
      '-c',
      'user.email=probe@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'first',
    ],
    { cwd: root }
  );
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  for (const args of [
    ['--action', 'local:workspace'],
    ['--actions'],
    ['--action', 'probe', '--plan'],
  ]) {
    const ok = await run(...args, '--at', root, head);
    assert.equal(ok.exitCode, 0, ok.stdout);
    assert.equal(JSON.parse(ok.stdout).grantsAccess, false);
  }
  for (const binding of [
    [root, '0'.repeat(40)],
    [root, head.slice(0, 8)],
    [root + '-other', head],
    [root, head, '--plan'],
    [root],
  ]) {
    const failure = await run('--action', 'probe', '--at', ...binding);
    assert.equal(failure.exitCode, 4);
    assert.equal(JSON.parse(failure.stdout).executed, false);
  }
  const saved = process.env.GIT_COMMON_DIR;
  try {
    process.env.GIT_COMMON_DIR = join(root, '.git');
    assert.equal((await run('--actions', '--at', root, head)).exitCode, 4);
  } finally {
    if (saved === undefined) delete process.env.GIT_COMMON_DIR;
    else process.env.GIT_COMMON_DIR = saved;
  }
});

test('an isolated observation needs an exact checkout and cannot fall back to ordinary execution', async (t) => {
  const { supportsIsolatedActions } =
    await import('../../../../shared/verify/execution/action-isolation.ts');
  const { root: dir } = setup(t);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(
    join(dir, 'check.mjs'),
    `
  import fs from 'node:fs';
  import net from 'node:net';
  import assert from 'node:assert/strict';
  assert.equal(process.env.ACTION_PRIVATE_CANARY,undefined);
  fs.writeFileSync(process.env.TMPDIR+'/test','ok');
  assert.throws(()=>fs.writeFileSync('outside','blocked'),{code:'EPERM'});
  const client=net.connect(1,'127.0.0.1');
  client.on('connect',()=>process.exit(7));
  client.on('error',err=>assert.match(err.code,/^(EPERM|EACCES)$/));
 `
  );
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync(
    'git',
    ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', 'commit', '-qm', 'start'],
    { cwd: dir }
  );
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  const args = ['--action', 'probe', '--isolated'];
  assert.equal((await dispatchAction(dir, args)).exitCode, 4);
  const bound = [...args, '--at', dir, head];
  const previous = process.env.ACTION_PRIVATE_CANARY;
  process.env.ACTION_PRIVATE_CANARY = 'private';
  try {
    const result = await dispatchAction(dir, bound);
    if (supportsIsolatedActions()) {
      assert.equal(result.exitCode, 0, result.stderr + result.stdout);
    } else {
      assert.equal(result.exitCode, 4);
      assert.equal(JSON.parse(result.stdout).reason, 'isolation-unavailable');
    }
    assert.equal(fs.existsSync(join(dir, 'outside')), false);
  } finally {
    if (previous === undefined) delete process.env.ACTION_PRIVATE_CANARY;
    else process.env.ACTION_PRIVATE_CANARY = previous;
  }
});
