// @file: Task boundary tests with a real repository and pinned input.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { checkScope } from '../scope.ts';

test('rejects scope drift before editing and before completion', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'scope-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'repo');
  const manifest = join(dir, 'contract.json');
  execFileSync('git', ['init', '-q', root]);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const menu = (value: string) => writeFileSync(join(root, 'menu'), value);
  menu('pin\napprove\nclose\nstyle\n');
  git('add', 'menu');
  git('-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const policy = JSON.stringify({
    base,
    files: { spec: [], graph: [], menu: [] },
    contract: ['spec', 'graph'],
  });
  writeFileSync(manifest, policy);
  const check = (mode: string) =>
    checkScope(root, [mode, manifest, createHash('sha256').update(policy).digest('hex')]);
  assert.equal(check('--contract').reason, 'CONTRACT_REQUIRED');
  writeFileSync(join(root, 'spec'), 'actor');
  writeFileSync(join(root, 'graph'), 'transition');
  menu('early');
  assert.equal(check('--contract').reason, 'IMPLEMENTATION_BEFORE_CONTRACT');
  assert.equal(check('--scope').reason, 'CONTRACT_NOT_RECORDED');
  git('restore', 'menu');
  assert.equal(check('--contract').status, 'CONTRACT_RECORDED');
  menu('new');
  assert.equal(check('--scope').status, 'WITHIN_SCOPE');
  writeFileSync(join(root, 'graph'), 'other');
  assert.equal(check('--scope').reason, 'CONTRACT_CHANGED');
  git('restore', 'menu');
  rmSync(join(root, 'spec'));
  rmSync(join(root, 'graph'));
  const bytes = JSON.stringify({
    base,
    files: {
      menu: [
        [1, 1],
        [2, 4],
      ],
    },
  });
  writeFileSync(manifest, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const run = (mode = '--scope') => checkScope(root, [mode, manifest, digest]);
  assert.equal(run('--start').status, 'READY_FOR_ANALYSIS');
  menu('pin\ncopy\napprove\nclose\nstyle\n');
  assert.equal(run('--start').reason, 'DIRTY_START');
  assert.equal(run().status, 'WITHIN_SCOPE');
  git('add', 'menu');
  git('-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '-qm', 'copy');
  assert.equal(run('--start').reason, 'WRONG_BASE');
  assert.equal(run().status, 'WITHIN_SCOPE');
  menu('pin\ncopy\napprove\nclose\nred\n');
  git('add', 'menu');
  assert.equal(run().reason, 'OUT_OF_SCOPE');
  git('restore', '--staged', '--worktree', 'menu');
  writeFileSync(join(root, 'tabs'), 'hide');
  assert.equal(run().reason, 'OUT_OF_SCOPE');
  writeFileSync(manifest, bytes + ' ');
  assert.equal(run().reason, 'MANIFEST_CHANGED');
});
