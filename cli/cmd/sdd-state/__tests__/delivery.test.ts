// @file: Concurrent documentation, verification identity and exclusive preview controls.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parallelChanges } from '../parallel.ts';
import { presentPreview } from '../../preview/index.ts';
import {
  currentSddPhaseWorktreeDigest,
  currentSddRecheckWorktreeDigest,
} from '../../../../shared/sdd/verify/sdd-attempt-journal.ts';

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'g-delivery-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'project');
  fs.mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  const put = (path: string, value: string) => fs.writeFileSync(join(root, path), value);
  return { dir, root, git, put };
}

test('real linked trees surface peer decisions and merge conflicts before commit', (t) => {
  const { dir, root, git, put } = fixture(t);
  put('panel.md', 'One\nTwo\nThree\n');
  git('add', 'panel.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@localhost', 'commit', '-qm', 'base');
  const other = join(dir, 'other');
  git('worktree', 'add', '-qb', 'feat/menu', other);
  fs.writeFileSync(join(other, 'panel.md'), 'One\nTwo\nThree\n## WHA-DL-96 menu\n');
  assert.deepEqual(parallelChanges(root, 'main').peers[0]?.decisionIds, ['WHA-DL-96']);
  put('panel.md', 'One\nTwo\nThree\n## WHA-DL-96 tabs\n');
  const p = parallelChanges(root, 'main');
  assert.deepEqual(p.peers[0]?.duplicateIds, ['WHA-DL-96']);
  assert.deepEqual(p.peers[0]?.conflicts, ['panel.md']);
  put('panel.md', 'Tabs\nTwo\nThree\n');
  assert.equal(parallelChanges(root, 'main').status, 'CLEAR');
  assert.match(fs.readFileSync(join(other, 'panel.md'), 'utf8'), /96 menu/);
});

test('preview waits before building, requires exact process and releases its lease', (t) => {
  const { dir } = fixture(t);
  const lock = join(dir, 'slot');
  const path = '/a.app';
  const app = { path, pid: 1 };
  const denied = () => {
    throw new Error('unexpected build');
  };
  assert.equal(
    presentPreview(lock, path, { active: () => [{ path: '/b.app', pid: 2 }], launch: denied })
      .status,
    'WAITING'
  );
  assert.equal(
    presentPreview(lock, path, { active: () => [app], launch: () => true }).status,
    'FAILED'
  );
  assert.equal(
    presentPreview(lock, path, { active: () => [], launch: () => false }).status,
    'FAILED'
  );
  const active: (typeof app)[] = [];
  const host = {
    active: () => active,
    launch: () => {
      assert.equal(
        presentPreview(lock, path, { active: () => [], launch: denied }).status,
        'WAITING'
      );
      active.push(app);
      return true;
    },
  };
  assert.deepEqual(presentPreview(lock, path, host), { status: 'RUNNING', ...app });
  assert.equal(fs.existsSync(lock), false);
});

for (const digest of [currentSddPhaseWorktreeDigest, currentSddRecheckWorktreeDigest]) {
  test(digest.name + ' protects inputs and skips only opted-in task reports', (t) => {
    const { root, put } = fixture(t);
    fs.mkdirSync(join(root, 'docs/tasks'), { recursive: true });
    const ticket = join(root, 'ticket.md');
    const phases =
      '<!--SECTION:PHASES_OVERVIEW-->\n| ID | Kind | Deps | Status |\n|---|---|---|---|\n| P1 | unit | — | [ ] |\n<!--/SECTION:PHASES_OVERVIEW-->\n';
    put('ticket.md', phases);
    const id = () => digest(root, ticket, 'P1');
    const before = id(),
      path = 'docs/tasks/2026-12-27-menu.md';
    put(path, 'report');
    assert.notEqual(id(), before);
    put('gennady.yaml', 'delivery:\n  taskReports: true\n');
    const approved = id();
    put(path, 'changed');
    assert.equal(id(), approved);
    put('docs/tasks/README.md', 'list');
    assert.equal(id(), approved);
    put('panel.swift', 'new code');
    assert.notEqual(id(), approved);
    const code = id();
    put('panel.spec.md', 'new requirement');
    assert.notEqual(id(), code);
    put('ticket.md', phases + '\nTarget: ' + path);
    const explicit = id();
    put(path, 'input');
    assert.notEqual(id(), explicit);
  });
}

test('parallel changes detect different decisions assigned the same inline approval ID', (t) => {
  const { dir, root, git, put } = fixture(t);
  put('panel.md', 'Original WHA-DL-72\n');
  git('add', 'panel.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@localhost', 'commit', '-qm', 'base');
  const other = join(dir, 'other');
  git('worktree', 'add', '-qb', 'feat/notifications', other);
  const approval = (feature: string) =>
    'Related WHA-DL-72\n- **Operator decision:** approved — ' + feature + ' (дельта WHA-DL-99)\n';
  fs.writeFileSync(join(other, 'panel.md'), approval('notifications'));
  put('panel.md', approval('copy'));
  assert.deepEqual(parallelChanges(root, 'main').peers[0]?.duplicateIds, ['WHA-DL-99']);
});
