// @file: Tests for dup-check — jscpd duplicate split + SLOC-growth heuristic.
// @consumers: node:test runner

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDuplicates } from './dup-check.cmd.ts';

const REPO_PREFIX = join(process.cwd(), '.tmp-dup-check-');

function makeRepo(name: string): string {
  const dir = `${REPO_PREFIX}${name}-${Date.now()}`;
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['-C', dir, 'init'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t.t'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'T'], { stdio: 'ignore' });
  return dir;
}

function commitAll(dir: string, message: string): void {
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '-m', message], { stdio: 'ignore' });
}

const LOOP_BODY = `  let total = 0;
  for (const value of input) {
    if (value > 0) {
      total += value * 2;
    } else {
      total -= value;
    }
  }
  return total;
}
`;

describe('dup-check', () => {
  it('new branching in an existing file requires a volume justification', () => {
    const repo = makeRepo('branch');
    try {
      writeFileSync(
        join(repo, 'a.ts'),
        `export function alpha(input: number[]): number {\n${LOOP_BODY}`
      );
      commitAll(repo, 'base');
      writeFileSync(
        join(repo, 'a.ts'),
        `export function alpha(input: number[]): number {\n${LOOP_BODY}  // extra branch\n  if (input.length === 0) return 0;\n}\n`
      );
      commitAll(repo, 'change');

      const result = checkDuplicates(repo, 'HEAD~1');
      assert.strictEqual(result.ok, true);
      if (!result.ok) return;
      const file = result.files.find((f) => f.path === 'a.ts');
      assert.ok(file, 'a.ts must be reported');
      assert.ok(file!.controlFlowAdded > 0, 'new branching must be counted');
      assert.strictEqual(file!.volumeJustificationRequired, true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('a pure fix with no SLOC growth needs no justification', () => {
    const repo = makeRepo('fix');
    try {
      writeFileSync(join(repo, 'a.ts'), 'export function alpha(): number {\n  return 1 + 1;\n}\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'a.ts'), 'export function alpha(): number {\n  return 2;\n}\n');
      commitAll(repo, 'change');

      const result = checkDuplicates(repo, 'HEAD~1');
      assert.strictEqual(result.ok, true);
      if (!result.ok) return;
      const file = result.files.find((f) => f.path === 'a.ts');
      assert.ok(file);
      assert.strictEqual(file!.volumeJustificationRequired, false);
      assert.ok(file!.netSloc <= 0, 'a size-reducing fix must not grow SLOC');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('a new file copying an existing function is a new duplicate', () => {
    const repo = makeRepo('dupe');
    try {
      writeFileSync(
        join(repo, 'a.ts'),
        `export function alpha(input: number[]): number {\n${LOOP_BODY}`
      );
      commitAll(repo, 'base');
      writeFileSync(
        join(repo, 'b.ts'),
        `export function beta(input: number[]): number {\n${LOOP_BODY}`
      );
      commitAll(repo, 'change');

      const result = checkDuplicates(repo, 'HEAD~1');
      assert.strictEqual(result.ok, true);
      if (!result.ok) return;
      const file = result.files.find((f) => f.path === 'b.ts');
      assert.ok(file, 'b.ts must be reported');
      assert.ok(file!.newDuplicates.length > 0, 'copy must be flagged as a new duplicate');
      assert.strictEqual(result.summary.newDuplicates > 0, true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
