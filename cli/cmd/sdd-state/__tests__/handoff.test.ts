// @file: Regressions for stale or bypassed feature delivery.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handoff } from '../handoff.ts';
import { presentPreview } from '../../preview/index.ts';
test('a commit alone is not acceptance and shipped skills belong to the maintainer', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: dir,
    });
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'task');
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'base'), 'a');
  commit();
  const check = (fn = () => {}) => handoff(dir, 'main', fn);
  assert.throws(() => check(), /feature branch/);
  git('switch', '-qc', 'task');
  assert.throws(() => check(), /No feature/);
  writeFileSync(join(dir, 'feature'), 'b');
  commit();
  assert.throws(
    () =>
      check(() => {
        throw new Error('verification failed');
      }),
    /verification failed/
  );
  assert.equal(check().head, git('rev-parse', 'HEAD').toString().trim());
  assert.throws(() => check(() => writeFileSync(join(dir, 'feature'), 'c')), /uncommitted/);
  mkdirSync(join(dir, '.claude/skills'), { recursive: true });
  writeFileSync(join(dir, '.claude/skills/SKILL.md'), 'edit');
  commit();
  assert.throws(() => check(), /Tooling change/);
});
test('a confirmed switch carries the exact old process and validates its replacement', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = { path: '/a.app', pid: 11 },
    next = { path: '/b.app', pid: 12 };
  let apps = [old];
  const host = {
    active: () => apps,
    allowSwitch: (app: typeof old) => app === old,
    launch: (app?: typeof old) => {
      assert.equal(app, old);
      apps = [next];
      return true;
    },
  };
  const run = () => presentPreview(join(dir, 'lock'), next.path, host);
  assert.equal(run().status, 'RUNNING');
  apps = [old, next];
  assert.equal(run().status, 'WAITING');
  apps = [{ ...old }];
  assert.equal(run().status, 'WAITING');
});

test('the feature route ends with a verdict and interactive delivery, not a diff report', () => {
  const xml = readFileSync(
    new URL('../../../../ai/directives/sdd-v2/feature.directive.xml', import.meta.url),
    'utf8'
  );
  const final = xml.slice(xml.indexOf('<Step id="STEP_7_REPORT"'));
  assert.match(
    final,
    /ready --incremental[\s\S]*--handoff[\s\S]*AskUserQuestion[\s\S]*install this demo/
  );
  for (const status of [
    'НЕ ВЫПОЛНЕНО',
    'ГОТОВО К ПРИЁМКЕ',
    'ВЫПОЛНЕНО only after explicit acceptance',
  ])
    assert.ok(final.includes(status));
  assert.doesNotMatch(xml, /flow ends at the report|Ничего не закоммичено|or three spec files/);
});
