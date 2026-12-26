// @file: Exercise the real incremental ready command with recorded plugin invocations.
// @spec: CLI-VERIFY
// @consumers: CI
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

it('runs only specification checks for specs, reuses on commit, keeps mixed changes and failures visible', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ready-specs-')));
  try {
    const root = path.join(dir, 'app');
    fs.mkdirSync(path.join(root, 'specs'), { recursive: true });
    const write = (name: string, data: string) => fs.writeFileSync(path.join(root, name), data);
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, env: { PATH: process.env.PATH, HOME: dir } });
    git('init', '-q');
    write(
      'gennady.yaml',
      `stack:
  use: [anystack]
verify:
  presets:
    anystack:
      phases:
        ready:
          include: [standard]
        ready-specs:
          include: [documentation]
      steps:
        specs:
          tags: [standard, documentation]
          effect: observe
          executor: local
          command:
            argv: [node, observe.js, specs]
            cwd: .
          timeout: 1m
          onFailure: stop-phase
        suite:
          tags: [standard]
          effect: observe
          executor: local
          command:
            argv: [node, observe.js, suite]
            cwd: .
          timeout: 1m
          onFailure: stop-phase
`
    );
    write(
      'observe.js',
      `const fs=require('node:fs');fs.appendFileSync('events.log',process.argv[2]+'\\n');if(fs.readFileSync('specs/a.md','utf8')==='invalid')process.exit(1);`
    );
    write('.gitignore', 'events.log\n');
    write('specs/a.md', 'before');
    write('app.swift', '// before');
    git('add', '.');
    git('-c', 'user.name=CI', '-c', 'user.email=ci@example.org', 'commit', '-qm', 'fixture');
    const check = (staged: boolean, status = 0) => {
      write('events.log', '');
      const r = spawnSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          fileURLToPath(new URL('../../../gennady.ts', import.meta.url)),
          'verify',
          '--phase',
          'ready',
          '--incremental',
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            GENNADY_NO_UPDATE_CHECK: '1',
            ...(staged ? { GENNADY_INTERNAL_PRECOMMIT_INDEX: '1' } : {}),
          },
        }
      );
      assert.equal(r.status, status, r.stderr + r.stdout);
      return fs
        .readFileSync(path.join(root, 'events.log'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .sort();
    };
    // Denied user cache must not break a worktree commit.
    fs.writeFileSync(path.join(dir, '.cache'), 'blocked');
    write('specs/a.md', 'after');
    assert.deepEqual(check(false), ['specs']);
    git('add', '.');
    assert.deepEqual(check(true), []);
    write('specs/a.md', 'invalid');
    git('add', '.');
    assert.deepEqual(check(true, 1), ['specs']);
    write('specs/a.md', 'fixed');
    write('app.swift', '// changed');
    git('add', '.');
    assert.deepEqual(check(true), ['specs', 'suite']);
    git('restore', '--staged', '--worktree', 'app.swift');
    fs.renameSync(path.join(root, '.git/gennady/development'), path.join(dir, 'old-cache'));
    write('.git/gennady/development', 'blocked');
    assert.deepEqual(check(true), ['specs']);
    assert.deepEqual(check(true), ['specs']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
