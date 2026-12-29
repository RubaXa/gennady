// @file: Parallel task preparation with real worktrees.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareWorktree } from '../worktree.ts';

test('isolates writable outputs, keeps tracked vendor, rejects divergent inputs', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'parallel ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args]);
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(join(root, '.gitignore'), '.tmp/\nnode_modules/\ntarget/\nCargo.lock\n');
  for (const dir of ['node_modules', 'vendor', '.tmp/cargo-home', 'target']) {
    fs.mkdirSync(join(root, dir), { recursive: true });
    fs.writeFileSync(join(root, dir, 'data'), 'original');
  }
  fs.writeFileSync(
    join(root, 'target/CACHEDIR.TAG'),
    'Signature: 8a477f597d28d172789f06886806bc55'
  );
  // Free-space admission must still seed writable caches independently.
  fs.writeFileSync(
    join(root, 'gennady.yaml'),
    'delivery:\n  buildResources: { slots: 2, jobs: 2, reserve: 1024 }\n'
  );
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
  const task = join(root, '.tmp/tasks/one');
  git('worktree', 'add', '-q', '-b', 'one', task);
  fs.writeFileSync(join(task, 'Cargo.lock'), 'changed');
  assert.throws(() => prepareWorktree(root, task), /Cargo.lock/);
  assert.equal(fs.existsSync(join(task, '.tmp')), false);
  fs.unlinkSync(join(task, 'Cargo.lock'));
  const decisions = prepareWorktree(root, task);
  assert.ok(decisions.some((line) => line.endsWith('CARGO_HOME=' + join(root, '.tmp/cargo-home'))));
  assert.equal(fs.realpathSync(join(task, '.tmp/cargo-home')), join(root, '.tmp/cargo-home'));
  assert.equal(fs.lstatSync(join(task, 'vendor')).isSymbolicLink(), false);
  if (process.platform === 'darwin') {
    for (const dir of ['node_modules', 'target']) {
      const file = join(task, dir, 'data');
      assert.equal(fs.readFileSync(file, 'utf8'), 'original');
      fs.writeFileSync(file, 'changed');
      prepareWorktree(root, task);
      assert.equal(fs.readFileSync(file, 'utf8'), 'changed');
      assert.equal(fs.readFileSync(join(root, dir, 'data'), 'utf8'), 'original');
    }
  }
});

test('new tasks prepare their linked checkout before the entry snapshot', () => {
  for (const entry of ['feature', 'bugfix', 'execute']) {
    const skill = fs.readFileSync(
      new URL('../../../../ai/skills/sdd-' + entry + '/SKILL.md', import.meta.url),
      'utf8'
    );
    const start = skill.indexOf('sdd-state --prepare-worktree');
    assert.ok(start > 0 && start < skill.indexOf('<Step id="GATHER">'));
    assert.match(skill, /Outside Git/);
  }
});
