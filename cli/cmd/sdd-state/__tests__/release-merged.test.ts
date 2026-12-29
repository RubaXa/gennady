// @file: Real local integration under the macOS build-cache policy.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseMerged, releaseAfterSwitch } from '../release-merged.ts';

test(
  'post-merge reclaims only idle merged task caches',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'build policy ')));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', base, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.invalid');
    fs.writeFileSync(join(base, '.gitignore'), '.tmp/\ntarget\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const cache = (dir: string, rel = 'target') => {
      const path = join(dir, rel);
      fs.mkdirSync(path, { recursive: true });
      fs.writeFileSync(join(path, 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55');
      fs.writeFileSync(join(path, '.rustc_info.json'), '{}');
      return path;
    };
    const task = join(base, '.tmp/worktrees/task');
    const other = join(base, '.tmp/worktrees/starting');
    git('worktree', 'add', '-qb', 'feat/test', task);
    git('worktree', 'add', '-qb', 'feat/starting', other);
    const keep = [cache(base), cache(other)];
    git('config', '--add', 'gennady.buildCache', 'tray-app/demo/target');
    git('config', '--add', 'gennady.buildCache', 'tray-app/probe/stub/target');
    const stub = cache(task, 'tray-app/probe/stub/target');
    const target = cache(task);
    const demo = join(task, 'tray-app/demo/target');
    fs.mkdirSync(join(task, 'tray-app/demo'), { recursive: true });
    fs.symlinkSync(keep[0], demo);
    git('-C', task, 'commit', '--allow-empty', '-qm', 'task');
    git(
      'config',
      'hook.gennady-builds.command',
      "'" +
        process.execPath +
        "' '" +
        fileURLToPath(new URL('../release-merged.ts', import.meta.url)) +
        "' --after-merge"
    );
    git('config', 'hook.gennady-builds.event', 'post-merge');
    git('merge', '--no-ff', 'feat/test', '-m', "Merge branch 'feat/test' into 'main'");
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(stub), false);
    for (const p of [...keep, demo]) assert.ok(fs.existsSync(p));
    cache(task);
    const handle = fs.openSync(join(target, '.rustc_info.json'), 'r');
    try {
      assert.equal(releaseMerged(base, true)[0]?.status, 'busy');
    } finally {
      fs.closeSync(handle);
    }
    assert.ok(fs.existsSync(target));
    fs.writeFileSync(join(task, 'user-work'), 'keep');
    assert.deepEqual(releaseMerged(base, true), []);
    fs.unlinkSync(join(task, 'user-work'));
    assert.equal(releaseMerged(base)[0]?.status, 'eligible');
    assert.ok(fs.existsSync(target));
    assert.equal(releaseMerged(base, true)[0]?.status, 'released');
    assert.deepEqual(releaseMerged(base, true), []);
    cache(task);
    const artifact = 'build/Project.app';
    const switched = () => releaseAfterSwitch(base, artifact, join(task, artifact));
    assert.deepEqual(switched(), []);
    git('config', 'hook.gennady-builds.command', 'node preview.js sdd-state --release-merged');
    git('config', 'hook.gennady-builds.enabled', 'false');
    assert.deepEqual(switched(), []);
    git('config', 'hook.gennady-builds.enabled', 'true');
    assert.deepEqual(releaseAfterSwitch(base, artifact, join(other, artifact)), []);
    const reopened = fs.openSync(join(target, '.rustc_info.json'), 'r');
    try {
      assert.equal(switched()[0]?.status, 'busy');
    } finally {
      fs.closeSync(reopened);
    }
    assert.ok(fs.existsSync(target));
    assert.equal(switched()[0]?.status, 'released');
    assert.ok(!fs.existsSync(target));
    for (const dir of keep) assert.ok(fs.existsSync(dir));
  }
);
