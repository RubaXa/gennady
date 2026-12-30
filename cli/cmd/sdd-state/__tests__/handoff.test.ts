// @file: Regressions for stale or bypassed feature delivery.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { createHash } from 'node:crypto';
import { packageUpdate } from '../package-update.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handoff, receiptSourceIssues } from '../handoff.ts';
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
  const delivery = check();
  assert.equal(delivery.complete, false);
  assert.equal(delivery.action.type, 'AskUserQuestion');
  assert.equal(delivery.action.revision, delivery.head);
  assert.equal(delivery.acceptance, 'PENDING');
  assert.equal(check().head, git('rev-parse', 'HEAD').toString().trim());
  assert.throws(() => check(() => writeFileSync(join(dir, 'feature'), 'c')), /uncommitted/);
  writeFileSync(join(dir, 'gennady.yaml'), 'delivery:\n  receiptSources: true\n');
  const file = 'sample.spec.md';
  const receipt = {
    schema: 1,
    kind: 'audit',
    group: file,
    members: [],
    gitRef: delivery.head,
    verdict: 'PASS',
    ts: 'now',
    signature: 'example',
  };
  const save = (r: unknown) => {
    writeFileSync(
      join(dir, file),
      '<!--SDD_AUDIT_RECEIPT-->\n```json\n' +
        JSON.stringify(r) +
        '\n```\n<!--/SDD_AUDIT_RECEIPT-->\n'
    );
    commit();
  };
  save(receipt);
  assert.throws(() => check(), /Missing independent/);
  const conclusion = JSON.stringify(['audit', file, delivery.head, 'PASS_RISK']);
  save({ ...receipt, conclusion });
  assert.throws(() => check(), /differs/);
  save({ ...receipt, verdict: 'PASS_RISK', conclusion });
  assert.equal(check().complete, false);
  mkdirSync(join(dir, '.claude/skills'), { recursive: true });
  writeFileSync(join(dir, '.claude/skills/SKILL.md'), 'edit');
  commit();
  assert.throws(() => check(), /Tooling change/);
});

test('a dirty branch and final handoff report all new sources against the same merge base', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-sources-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
  const save = (path: string, content: string) => writeFileSync(join(dir, path), content);
  const block = (group: string, kind: 'audit' | 'review', gitRef: string, source = false) => {
    const marker = 'SDD_' + kind.toUpperCase() + '_RECEIPT';
    const conclusion = source ? JSON.stringify([kind, group, gitRef, 'PASS']) : undefined;
    const body = JSON.stringify({
      schema: 1,
      kind,
      group,
      members: [],
      gitRef,
      verdict: 'PASS',
      ts: 'now',
      signature: 'sig',
      conclusion,
    });
    return ['<!--' + marker + '-->', '```json', body, '```', '<!--/' + marker + '-->', ''].join(
      '\n'
    );
  };
  git('init', '-q', '-b', 'main');
  save('gennady.yaml', 'delivery:\n  receiptSources: true\n');
  const legacy = block('legacy.spec.md', 'audit', 'ref');
  save('legacy.spec.md', legacy);
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', base);
  git('commit', '--allow-empty', '-qm', 'outside feature');
  const outside = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'task', base);
  save('legacy.spec.md', '# changed\n' + legacy);
  save('gennady.yaml', 'delivery:\n  receiptSources: false\n');
  const files = ['a.spec.md', 'b.spec.md', 'c.spec.md', 'd.spec.md'];
  const writePair = (file: string, source: boolean) =>
    save(file, block(file, 'audit', base, source) + block(file, 'review', base, source));
  writePair(files[0], false);
  git('add', '.');
  git('commit', '-qm', 'first');
  writePair(files[1], false);
  git('add', files[1]);
  writePair(files[2], false);
  writePair(files[3], false);
  const issues = receiptSourceIssues(dir);
  assert.equal(issues.length, 8);
  for (const file of files)
    for (const kind of ['audit', 'review'])
      assert.ok(issues.some((issue) => issue.includes(file) && issue.includes(kind)));
  git('add', '.');
  git('commit', '-qm', 'next');
  let ran = false;
  const check = () =>
    handoff(dir, 'origin/main', () => {
      ran = true;
    });
  assert.throws(check, (error: Error) => issues.every((issue) => error.message.includes(issue)));
  assert.equal(ran, false);
  for (const file of files) writePair(file, true);
  assert.deepEqual(receiptSourceIssues(dir), []);
  save(
    files[0],
    block(files[0], 'audit', outside, true) + block(files[0], 'review', base.slice(0, 8), true)
  );
  save(
    files[1],
    block('wrong.spec.md', 'audit', base, true) + block(files[1], 'review', '0'.repeat(40), true)
  );
  save(
    files[2],
    block(files[2], 'review', base, true).replace('"PASS"', '"PASS_RISK"') +
      block(files[2], 'review', base)
  );
  save(files[3], block(files[3], 'audit', base, true).replace('{"schema"', '{bad'));
  const problems = receiptSourceIssues(dir, 'origin/main');
  assert.equal(problems.length, 7);
  for (const reason of [
    'ancestor',
    'SHA',
    'group',
    'differs',
    'Missing independent',
    'invalid JSON',
  ])
    assert.ok(
      problems.some((issue) => issue.includes(reason)),
      reason
    );
  for (const file of files) writePair(file, true);
  git('add', '.');
  git('commit', '-qm', 'fixed');
  assert.equal(check().status, 'VERIFIED');
  assert.equal(ran, true);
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

test('same bytes avoid a dependency edit, changed bytes require it and inconsistent locks fail closed', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'package-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ref = 'file:vendor/old.tgz';
  const integrity = 'sha512-' + createHash('sha512').update('one').digest('base64');
  const manifest = { devDependencies: { gennady: ref } };
  const lock = { packages: { '': manifest, 'node_modules/gennady': { resolved: ref, integrity } } };
  mkdirSync(join(root, 'vendor'));
  writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify(lock));
  writeFileSync(join(root, 'vendor/old.tgz'), 'one');
  const check = () => packageUpdate(root, 'new.tgz');
  writeFileSync(join(root, 'new.tgz'), 'one');
  assert.equal(check().status, 'UNCHANGED');
  writeFileSync(join(root, 'new.tgz'), 'two');
  assert.equal(check().status, 'UPDATE_REQUIRED');
  writeFileSync(join(root, 'vendor/old.tgz'), 'two');
  assert.throws(check, /integrity/);
  writeFileSync(join(root, 'package.json'), '{}');
  assert.throws(check, /locked/);
});
