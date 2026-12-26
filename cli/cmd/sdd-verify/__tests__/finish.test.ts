// @file: Git integration for explicit staged completion.
// @spec: CLI-SDD-VERIFY
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finishLog, prepareCommit } from '../finish.ts';
import { parseSddVerifyInvocation } from '../sdd-verify-invocation.ts';

test('commit requires explicit recheck, exact staged input, final proof and a passing hook', () => {
  const parse = (...flags: string[]) =>
    parseSddVerifyInvocation([
      'node',
      'gennady',
      'sdd-verify',
      '--batch',
      '[{"task":"x.md","phase":"P1"}]',
      '--commit',
      'test',
      ...flags,
    ]);
  assert.equal(parse().ok, false);
  assert.equal(parse('--recheck').ok, true);
  const saved = { ...process.env };
  for (const k of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_PREFIX',
  ])
    delete process.env[k];
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'gennady-finish-'));
  const git = (...args: string[]) => execFileSync('git', args).toString().trim();
  try {
    process.chdir(root);
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'core.hooksPath', '.git/hooks');
    git('commit', '-qm', 'base', '--allow-empty');
    const base = git('rev-parse', 'HEAD');
    writeFileSync('x.md', 'before\n');
    assert.throws(() => prepareCommit(['x.md'], 'test'), /STAGE/);
    git('add', 'x.md');
    const finish = prepareCommit(['x.md'], 'test');
    assert.throws(() => finish(1, 1), /INCOMPLETE/);
    assert.throws(() => finish(0, 0), /INCOMPLETE/);
    writeFileSync('x.md', 'changed\n');
    assert.throws(() => finish(0, 1), /CONTENT_CHANGED/);
    writeFileSync('x.md', 'before\n');
    writeFileSync('.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.throws(() => finish(0, 1));
    assert.equal(git('rev-parse', 'HEAD'), base);
    writeFileSync('.git/hooks/pre-commit', '#!/bin/sh\nexit 0\n');
    const record = finishLog();
    const head = finish(0, 1);
    assert.notEqual(head, base);
    record({ event: 'DONE', head });
    const dir = '.git/gennady/runs';
    const events = readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s).event);
    assert.deepEqual(events, ['PREFLIGHT', 'DONE']);
  } finally {
    process.chdir(cwd);
    Object.assign(process.env, saved);
    rmSync(root, { recursive: true, force: true });
  }
});
