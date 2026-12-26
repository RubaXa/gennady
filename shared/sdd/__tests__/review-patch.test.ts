// @file: Staged review binding, application and feedback on cross-scope drift.
// @spec: SHARED
// @consumers: sdd-state, sdd-verify
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalReport, stagedReviewPatch, approvalExecutionIssue } from '../delegation.ts';
test('binds reviewed staged bytes only, then explains changes without renewing the decision', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-binding-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd: root,
    });
  const spec = 'specs/app/app.spec.md',
    other = 'specs/other/other.spec.md';
  git('init', '-q');
  mkdirSync(join(root, 'specs/app'), { recursive: true });
  mkdirSync(join(root, 'specs/other'));
  const put = (path: string, value: string) => writeFileSync(join(root, path), value);
  put(
    'specs/DELEGATION.md',
    [
      '# Delegation',
      '- **Delegation-ID:** `WHA-DEL-1`',
      '- **Project:** `' + root + '` (App project)',
      '- **Delegated by:** operator, 2026-12-19',
      '- **Granted:** 2026-12-19',
      '- **Status:** active',
      '- **Scope (allowed artifacts and decisions):**',
      '  - модульная декомпозиция и authoring спек `app` и `other`',
      '- **Boundaries (return to operator):**',
      '  - external publication',
      '- **Evidence required:**',
      '  - current independent review; mechanical checks',
      '- **Out-of-scope:** other projects',
      '',
    ].join('\n')
  );
  put(other, '# Other\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  const draft = [
    '# App',
    '### Approval #1 — current specification set',
    '- **Status:** approved',
    '- **Reviewed set:** `' + spec + '`',
    '- **Independent review:** clean — independent reviewer found no blockers',
    '- **Operator decision:** delegated — WHA-DEL-1 (2026-12-19; область: декомпозиция app; basis: независимое ревью + механические проверки; artifacts: `' +
      spec +
      '`, `' +
      other +
      '`; snapshot: staged)',
    '- **Recorded:** 2026-12-19',
    '',
  ].join('\n');
  put(spec, draft.replace('clean — independent reviewer found no blockers', 'pending'));
  git('add', spec);
  assert.throws(() => stagedReviewPatch(root, [spec]));
  put(spec, draft);
  assert.throws(() => stagedReviewPatch(root, [spec]));
  git('add', spec);
  assert.equal(approvalReport(root).counts.unbound, 1);
  put(other, 'not staged');
  assert.throws(() => stagedReviewPatch(root, [spec]));
  git('restore', other);
  const patch = stagedReviewPatch(root, [spec]);
  assert.equal(readFileSync(join(root, spec), 'utf8'), draft);
  execFileSync('git', ['apply', '--index'], { cwd: root, input: patch });
  assert.equal(approvalExecutionIssue(root, join(root, 'specs/app/app.task.APP-a.md')), null);
  git('commit', '-qm', 'bound');
  assert.throws(() => stagedReviewPatch(root, [spec]));
  put(other, '# Different\n');
  const report = approvalReport(root);
  assert.equal(report.counts.stale, 1);
  assert.deepEqual(report.issues[0]?.inputs, [other]);
  assert.match(
    approvalExecutionIssue(root, join(root, 'specs/app/app.task.APP-a.md')) ?? '',
    /stale/
  );
});
