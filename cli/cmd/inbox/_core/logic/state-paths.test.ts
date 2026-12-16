// @file: Tests for state-path helpers — destructive-reset backup of per-MR reports.
// @consumers: node:test runner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupReviewReports } from './state-paths.logic.ts';

test('backupReviewReports — copies report/ trees, leaves worktrees behind', () => {
  const root = mkdtempSync(join(tmpdir(), 'mrs-'));
  const dest = join(root, 'backups', 'snap');
  mkdirSync(join(root, 'mail__messenger-1', 'report', 'tasks'), { recursive: true });
  writeFileSync(join(root, 'mail__messenger-1', 'report', 'discussions.json'), '[]\n');
  writeFileSync(join(root, 'mail__messenger-1', 'report', 'tasks', 'architecture.task.md'), 'x\n');
  mkdirSync(join(root, 'mail__messenger-1', 'worktree'), { recursive: true });
  writeFileSync(join(root, 'mail__messenger-1', 'worktree', 'big.bin'), 'x\n');
  mkdirSync(join(root, 'mail__messenger-2'), { recursive: true });

  const copied = backupReviewReports(root, dest);

  assert.equal(copied, 1);
  assert.equal(
    readFileSync(join(dest, 'mail__messenger-1', 'report', 'discussions.json'), 'utf8'),
    '[]\n'
  );
  assert.ok(existsSync(join(dest, 'mail__messenger-1', 'report', 'tasks', 'architecture.task.md')));
  assert.ok(!existsSync(join(dest, 'mail__messenger-1', 'worktree')));
  assert.ok(!existsSync(join(dest, 'mail__messenger-2')));
  rmSync(root, { recursive: true, force: true });
});

test('backupReviewReports — missing root is a no-op', () => {
  assert.equal(backupReviewReports(join(tmpdir(), 'definitely-missing-mrs-root'), '/tmp/x'), 0);
});
