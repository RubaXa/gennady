// @file: Worktree suggestions are advisory and do not allocate scratch.
// @spec: CLI-SDD-STATE
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir, homedir } from 'node:os';
import { join, basename } from 'node:path';
import { suggestWorktree } from '../worktree.ts';
test('one read-only suggestion, project convention before external fallback', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'suggest ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  fs.writeFileSync(join(root, '.gitignore'), '!.tmp/\n!.tmp/**\n');
  const home = suggestWorktree(root).suggestedPath;
  assert.equal(home, join(homedir(), '.gennady/sdd-v2', basename(root), 'task-1'));
  assert.ok(!fs.existsSync(home));
  fs.writeFileSync(join(root, '.gitignore'), '.tmp/\n');
  const first = suggestWorktree(root).suggestedPath;
  assert.equal(first, join(root, '.tmp/worktrees/task-1'));
  assert.ok(!fs.existsSync(first));
  fs.mkdirSync(first, { recursive: true });
  assert.equal(suggestWorktree(root).suggestedPath, join(root, '.tmp/worktrees/task-2'));
});
