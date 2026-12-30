// @file: Local development feedback and cache invalidation without a Git dependency.
// @spec: CLI-VERIFY
// @consumers: CI
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cliNodeArgs } from '../../../__tests__/tool-behavior/run-cli.ts';
it('reuses successful unchanged inputs, catches a broken test and verifies recovery outside Git', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'incremental-verify-')));
  try {
    const root = path.join(dir, 'project');
    fs.mkdirSync(root);
    fs.writeFileSync(
      path.join(root, 'gennady.yaml'),
      `stack:
  use: [anystack]
verify:
  presets:
    anystack:
      phases:
        local:
          include: [local]
      steps:
        syntax:
          tags: [local]
          effect: observe
          executor: local
          command:
            argv: [node, --check, example.test.js]
            cwd: .
          timeout: 1m
          onFailure: stop-phase
`
    );
    const check = () =>
      spawnSync(
        process.execPath,
        [...cliNodeArgs([]), 'verify', '--phase', 'local', '--incremental'],
        {
          cwd: root,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: dir, GENNADY_NO_UPDATE_CHECK: '1' },
        }
      );
    const file = path.join(root, 'example.test.js');
    fs.writeFileSync(file, 'void 0');
    const first = check();
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /syntax pass/);
    assert.match(check().stdout, /0 checks started/);
    fs.writeFileSync(file, 'void (');
    assert.equal(check().status, 1);
    assert.equal(check().status, 1);
    fs.writeFileSync(file, 'void 0');
    assert.match(check().stdout, /syntax pass/);
    assert.equal(fs.existsSync(path.join(root, '.git')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('blocks expensive ready checks on a failed preflight and never executes a plan preview', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'early-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => assert.equal(spawnSync('git', args, { cwd: dir }).status, 0);
  git('init', '-q');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '--allow-empty',
    '-qm',
    'base'
  );
  const steps = ['cheap', 'expensive'].map(
    (name) => `        ${name}:
          tags: [${name}]
          effect: observe
          executor: local
          command:
            argv: [node, --check, ${name}.js]
            cwd: .
          timeout: 1m
          onFailure: stop-phase`
  );
  fs.writeFileSync(
    path.join(dir, 'gennady.yaml'),
    `stack:
  use: [anystack]
verify:
  presets:
    anystack:
      phases:
        ready:
          include: [expensive]
        ready-preflight:
          include: [cheap]
      steps:
${steps.join('\n')}
`
  );
  const check = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [...cliNodeArgs([]), 'verify', '--phase', 'ready', '--incremental', ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: dir, GENNADY_NO_UPDATE_CHECK: '1' },
      }
    );
  const file = path.join(dir, 'cheap.js');
  fs.writeFileSync(file, 'void (');
  fs.writeFileSync(path.join(dir, 'expensive.js'), 'void 0');
  git('add', '.');
  const preview = check('--plan', '--json');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).incremental.checksToRun, 2);
  const failure = check();
  assert.equal(failure.status, 1, failure.stderr);
  assert.match(failure.stdout + failure.stderr, /cheap/);
  assert.doesNotMatch(failure.stdout, /anystack:expensive/);
  fs.writeFileSync(file, 'void 0');
  git('add', '.');
  const success = check();
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /PASS anystack:cheap[\s\S]*PASS anystack:expensive/);
  assert.match(check().stdout, /0 checks started/);
});
