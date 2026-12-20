// @file: Integration tests for resolveBaseSha — stacked MRs must diff against the MR target
//   (parent feature branch), never the repository default branch, and prefer provider
//   diff_refs.base_sha when available.
// @consumers: node:test runner

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolveBaseSha } from './worktree-ops.logic.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commit(cwd: string, file: string, content: string, message: string): string {
  writeFileSync(join(cwd, file), content);
  git(cwd, ['add', '.']);
  git(cwd, ['commit', '-m', message]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

describe('resolveBaseSha — stacked MR base', () => {
  it('diffs child→parent using target branch merge-base, not default branch or parent tip', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stacked-base-'));
    try {
      const origin = join(root, 'origin.git');
      mkdirSync(origin);
      git(root, ['init', '--bare', origin]);
      const work = join(root, 'work');
      git(root, ['clone', origin, work]);
      git(work, ['config', 'user.email', 'stacked@example.test']);
      git(work, ['config', 'user.name', 'Stacked']);
      git(work, ['checkout', '-b', 'master']);

      const masterCommit = commit(work, 'base.txt', 'base', 'base');
      git(work, ['push', 'origin', 'master']);

      git(work, ['checkout', '-b', 'feature/parent']);
      const forkPoint = commit(work, 'parent.txt', 'parent', 'parent work');

      git(work, ['checkout', '-b', 'feature/child']);
      const childHead = commit(work, 'child.txt', 'child', 'child work');

      git(work, ['checkout', 'feature/parent']);
      const parentTip = commit(work, 'parent2.txt', 'parent2', 'parent advances');
      git(work, ['push', 'origin', 'feature/parent', 'feature/child']);

      const base = await resolveBaseSha(work, 'feature/parent', childHead);
      assert.strictEqual(base, forkPoint);
      assert.notStrictEqual(base, masterCommit);
      assert.notStrictEqual(base, parentTip);

      const changed = git(work, ['diff', '--name-only', `${base}..${childHead}`])
        .split('\n')
        .filter(Boolean);
      assert.deepStrictEqual(changed, ['child.txt']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('prefers provider diff_refs.base_sha when its commit exists locally', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stacked-base-provider-'));
    try {
      const origin = join(root, 'origin.git');
      mkdirSync(origin);
      git(root, ['init', '--bare', origin]);
      const work = join(root, 'work');
      git(root, ['clone', origin, work]);
      git(work, ['config', 'user.email', 'stacked@example.test']);
      git(work, ['config', 'user.name', 'Stacked']);
      git(work, ['checkout', '-b', 'master']);
      commit(work, 'base.txt', 'base', 'base');
      git(work, ['push', 'origin', 'master']);

      git(work, ['checkout', '-b', 'feature/parent']);
      const forkPoint = commit(work, 'parent.txt', 'parent', 'parent work');
      git(work, ['checkout', '-b', 'feature/child']);
      commit(work, 'child.txt', 'child', 'child work');
      git(work, ['checkout', 'feature/parent']);
      const parentTip = commit(work, 'parent2.txt', 'parent2', 'parent advances');
      git(work, ['push', 'origin', 'feature/parent', 'feature/child']);
      const childHead = git(work, ['rev-parse', 'feature/child']);

      const local = await resolveBaseSha(work, 'feature/parent', childHead);
      assert.strictEqual(local, forkPoint);

      const providerBase = await resolveBaseSha(work, 'feature/parent', childHead, parentTip);
      assert.strictEqual(providerBase, parentTip);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
