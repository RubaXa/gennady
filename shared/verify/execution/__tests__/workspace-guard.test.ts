// @file: Adversarial contracts for the dirty-safe target WorkspaceGuard.
// @spec: CLI-VERIFY
// @consumers: CI

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import type { PlannedVerifyStep } from '../../model/verify-step.type.ts';
import { acquireWorkspaceGuard } from '../workspace-guard.ts';

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf-8',
  }).trim();
}

function createRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-'));
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'committed\n');
  fs.writeFileSync(path.join(root, 'rename-me.txt'), 'rename baseline\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'ignored/\n');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'initial');
  return root;
}

function withRepo<T>(run: (root: string) => T): T {
  const root = createRepo();
  try {
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function step(
  root: string,
  effect: PlannedVerifyStep['effect'],
  include: readonly string[] = []
): PlannedVerifyStep {
  return {
    id: 'node:format-fix',
    plugin: 'node',
    tags: ['code'],
    needs: [],
    executor: 'local',
    effect,
    command: { argv: ['true'], cwd: root, timeoutMs: 1_000 },
    requires: [],
    ...(include.length > 0 ? { writes: { root, include } } : {}),
    timeoutMs: 1_000,
    onFailure: 'stop-phase',
  };
}

function acquire(root: string) {
  const result = acquireWorkspaceGuard(root, { signalHandlers: false });
  assert.equal(result.kind, 'guard', result.kind === 'error' ? result.error.message : undefined);
  if (result.kind !== 'guard') throw result.error;
  return result.guard;
}

function gitDir(root: string): string {
  return git(root, 'rev-parse', '--absolute-git-dir');
}

function lockPath(root: string): string {
  return path.join(root, '.git', 'gennady-workspace-guard.lock');
}

function checkpointOf(root: string): {
  directory: string;
  manifest: {
    entries: Record<string, { kind: string; blob?: string }>;
  };
} {
  const parent = path.join(root, '.git', 'gennady-workspace-checkpoints');
  const ids = fs.readdirSync(parent);
  assert.equal(ids.length, 1);
  const directory = path.join(parent, ids[0]);
  return {
    directory,
    manifest: JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf-8')),
  };
}

/**
 * @purpose Arm a real guard in a child process and kill it with SIGKILL, leaving durable debris.
 * @param root Repository whose guard must be armed and crashed.
 * @param stagedCandidate Whether the crashed run uses staged-candidate or workspace mode.
 * @sideEffect Spawns a Node child, then kills it after the guard is published.
 */
async function crashGuardProcess(root: string, stagedCandidate: boolean): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const moduleUrl = new URL('../workspace-guard.ts', import.meta.url).href;
    const script = [
      "import fs from 'node:fs';",
      'const { acquireWorkspaceGuard } = await import(process.env.GUARD_MODULE);',
      'const options = { signalHandlers: false, stagedCandidate: process.env.GUARD_STAGED === "1" };',
      'const result = acquireWorkspaceGuard(process.env.GUARD_ROOT, options);',
      "if (result.kind !== 'guard') throw new Error(result.error.message);",
      "process.stdout.write('ready\\n');",
      'setInterval(() => {}, 1_000);',
    ].join('\n');
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          GUARD_MODULE: moduleUrl,
          GUARD_ROOT: root,
          GUARD_STAGED: stagedCandidate ? '1' : '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stderr = '';
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`child did not arm the guard: ${stderr}`));
    }, 10_000);
    child.stdout.once('data', () => child.kill('SIGKILL'));
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      try {
        assert.equal(signal, 'SIGKILL', stderr);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });
}

/**
 * @purpose Acquire the real guard in a child process and keep it armed until the parent kills it.
 * @param root Repository whose guard the child must acquire.
 * @returns Child handle plus the parsed acquisition outcome; the child stays armed.
 */
function acquireChild(root: string): Promise<{
  child: ReturnType<typeof spawn>;
  result: { kind: string; code?: string };
}> {
  return new Promise((resolve, reject) => {
    const moduleUrl = new URL('../workspace-guard.ts', import.meta.url).href;
    const script = [
      'const { acquireWorkspaceGuard } = await import(process.env.GUARD_MODULE);',
      'const result = acquireWorkspaceGuard(process.env.GUARD_ROOT, { signalHandlers: false });',
      "process.stdout.write(JSON.stringify(result.kind === 'guard' ? { kind: 'guard' } : { kind: 'error', code: result.error.code }) + '\\n');",
      'setInterval(() => {}, 1_000);',
    ].join('\n');
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      {
        cwd: process.cwd(),
        env: { ...process.env, GUARD_MODULE: moduleUrl, GUARD_ROOT: root },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stderr = '';
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`child did not acquire the guard: ${stderr}`));
    }, 20_000);
    let buffer = '';
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      const line = buffer.split('\n')[0];
      if (line === undefined || line === '') return;
      clearTimeout(timeout);
      try {
        resolve({ child, result: JSON.parse(line) as { kind: string; code?: string } });
      } catch (error) {
        reject(error);
      }
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('WorkspaceGuard checkpoint and write policy', () => {
  it('guards the exact staged candidate and restores any otherwise-allowed repair drift', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const indexBefore = fs.readFileSync(path.join(root, '.git', 'index'));
      const acquired = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(
        acquired.kind,
        'guard',
        acquired.kind === 'error' ? acquired.error.message : undefined
      );
      if (acquired.kind !== 'guard') return;
      const candidate = step(root, 'repair', ['tracked.txt']);
      assert.deepEqual(acquired.guard.beginStep(candidate), { kind: 'ready' });
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'formatter changed candidate\n');
      const outcome = acquired.guard.finishStep(candidate.id, { succeeded: true });
      assert.equal(outcome.kind, 'violation');
      if (outcome.kind === 'violation') {
        assert.match(outcome.error.message, /staged candidate is not converged/);
      }
      assert.deepEqual(acquired.guard.release(), { kind: 'released' });
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), 'staged candidate\n');
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), indexBefore);
      assert.match(git(root, 'diff', '--cached', '--name-only'), /tracked\.txt/);
    });
  });

  it('refuses staged-candidate mode when worktree bytes are outside the index', () => {
    for (const kind of ['unstaged', 'untracked'] as const) {
      withRepo((root) => {
        fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
        git(root, 'add', 'tracked.txt');
        if (kind === 'unstaged') fs.writeFileSync(path.join(root, 'tracked.txt'), 'unstaged\n');
        else fs.writeFileSync(path.join(root, 'untracked.txt'), 'untracked\n');
        const acquired = acquireWorkspaceGuard(root, {
          signalHandlers: false,
          stagedCandidate: true,
        });
        assert.equal(acquired.kind, 'error');
        if (acquired.kind === 'error') {
          assert.match(acquired.error.message, /DIRTY_INDEX_WORKTREE/);
          assert.match(acquired.error.message, kind === 'unstaged' ? /tracked\.txt/ : /untracked/);
        }
      });
    }
  });

  it('preserves dirty tracked, staged, and untracked agent changes byte-for-byte', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged agent change\n');
      git(root, 'add', 'tracked.txt');
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'unstaged agent change\n');
      fs.writeFileSync(path.join(root, 'agent-untracked.txt'), 'untracked agent change\n');
      const indexBefore = fs.readFileSync(path.join(root, '.git', 'index'));

      const guard = acquire(root);
      assert.deepEqual(guard.beginStep(step(root, 'observe')), { kind: 'ready' });
      fs.writeFileSync(path.join(root, 'gate-junk.txt'), 'unexpected gate write\n');
      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'violation');
      assert.deepEqual(
        outcome.mutations.map((mutation) => mutation.path),
        ['gate-junk.txt']
      );
      assert.deepEqual(guard.release(), { kind: 'released' });

      assert.equal(
        fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'),
        'unstaged agent change\n'
      );
      assert.equal(
        fs.readFileSync(path.join(root, 'agent-untracked.txt'), 'utf-8'),
        'untracked agent change\n'
      );
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), indexBefore);
      assert.match(git(root, 'diff', '--cached', '--name-only'), /tracked\.txt/);
      assert.equal(fs.existsSync(path.join(root, 'gate-junk.txt')), false);
    });
  });

  it('accepts declared repair writes and advances the checkpoint', () => {
    withRepo((root) => {
      const guard = acquire(root);
      guard.beginStep(step(root, 'repair', ['tracked.txt']));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'valid repair\n');
      const accepted = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(
        accepted.kind,
        'accepted',
        accepted.kind === 'error' ? accepted.error.message : undefined
      );
      assert.deepEqual(accepted.mutations, [
        {
          path: 'tracked.txt',
          stepId: 'node:format-fix',
          kind: 'modified',
          allowed: true,
        },
      ]);

      guard.beginStep(step(root, 'observe'));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'unexpected later write\n');
      const rejected = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(rejected.kind, 'violation');
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'valid repair\n');
      guard.release();
    });
  });

  it('restores unexpected create, delete, and rename exactly and reports deterministic evidence', () => {
    withRepo((root) => {
      const guard = acquire(root);
      guard.beginStep(step(root, 'repair', ['tracked.txt']));
      fs.writeFileSync(path.join(root, 'created.txt'), 'created\n');
      fs.rmSync(path.join(root, 'tracked.txt'));
      fs.renameSync(path.join(root, 'rename-me.txt'), path.join(root, 'renamed.txt'));

      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(
        outcome.kind,
        'violation',
        outcome.kind === 'error' ? outcome.error.message : undefined
      );
      assert.deepEqual(
        outcome.mutations.map(({ path: changedPath, kind, allowed }) => ({
          path: changedPath,
          kind,
          allowed,
        })),
        [
          { path: 'created.txt', kind: 'created', allowed: false },
          { path: 'renamed.txt', kind: 'renamed', allowed: false },
          { path: 'tracked.txt', kind: 'deleted', allowed: true },
        ]
      );
      assert.equal(fs.existsSync(path.join(root, 'created.txt')), false);
      assert.equal(fs.existsSync(path.join(root, 'renamed.txt')), false);
      assert.equal(fs.readFileSync(path.join(root, 'rename-me.txt'), 'utf-8'), 'rename baseline\n');
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
      guard.release();
    });
  });

  it('rolls back partial writes from a failed repair even when they are declared', () => {
    withRepo((root) => {
      const guard = acquire(root);
      guard.beginStep(step(root, 'repair', ['tracked.txt']));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'partial\n');
      const outcome = guard.finishStep('node:format-fix', { succeeded: false });
      assert.equal(
        outcome.kind,
        'rolled-back',
        outcome.kind === 'error' ? outcome.error.message : undefined
      );
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
      guard.release();
    });
  });

  it('applies exclude after include and forbids every non-repair effect from writing', () => {
    withRepo((root) => {
      const repair = step(root, 'repair', ['**/*.txt']);
      const guardedRepair = {
        ...repair,
        writes: { root, include: ['**/*.txt'], exclude: ['.git/**', 'tracked.txt'] },
      } satisfies PlannedVerifyStep;
      const guard = acquire(root);
      guard.beginStep(guardedRepair);
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'excluded write\n');
      const excluded = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(excluded.kind, 'violation');
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
      guard.release();
    });

    for (const effect of ['observe', 'drift-signal', 'remote-watch'] as const) {
      withRepo((root) => {
        const guard = acquire(root);
        guard.beginStep(step(root, effect));
        fs.writeFileSync(path.join(root, 'tracked.txt'), `${effect}\n`);
        const outcome = guard.finishStep('node:format-fix', { succeeded: true });
        assert.equal(outcome.kind, 'violation');
        assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
        guard.release();
      });
    }
  });

  it('matches the Node, Go, Swift, and configured write-boundary glob dialect', () => {
    withRepo((root) => {
      fs.mkdirSync(path.join(root, 'pkg'));
      fs.mkdirSync(path.join(root, 'Sources'));
      fs.mkdirSync(path.join(root, 'src', 'app'), { recursive: true });
      fs.mkdirSync(path.join(root, 'src', 'vendor'), { recursive: true });
      fs.writeFileSync(path.join(root, 'source.ts'), 'const source = 1;\n');
      fs.writeFileSync(path.join(root, 'pkg', 'main.go'), 'package main\n');
      fs.writeFileSync(path.join(root, 'Sources', 'App.swift'), 'let app = 1\n');
      fs.writeFileSync(path.join(root, 'src', 'app', 'file1.ts'), 'const app = 1;\n');
      fs.writeFileSync(path.join(root, 'src', 'vendor', 'file2.ts'), 'const vendor = 1;\n');
      const guard = acquire(root);

      const node = {
        ...step(root, 'repair'),
        writes: {
          root,
          include: ['**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}'],
          exclude: ['.git/**', 'node_modules/**', 'dist/**', 'build/**', 'coverage/**'],
        },
      } satisfies PlannedVerifyStep;
      assert.deepEqual(guard.beginStep(node), { kind: 'ready' });
      fs.writeFileSync(path.join(root, 'source.ts'), 'const source = 2;\n');
      assert.equal(guard.finishStep(node.id, { succeeded: true }).kind, 'accepted');

      const golang = {
        ...step(root, 'repair'),
        writes: {
          root,
          include: ['**/*.go'],
          exclude: ['.git/**', 'vendor/**', '**/testdata/**', 'node_modules/**'],
        },
      } satisfies PlannedVerifyStep;
      assert.deepEqual(guard.beginStep(golang), { kind: 'ready' });
      fs.writeFileSync(path.join(root, 'pkg', 'main.go'), 'package fixed\n');
      assert.equal(guard.finishStep(golang.id, { succeeded: true }).kind, 'accepted');

      const swift = {
        ...step(root, 'repair'),
        writes: { root, include: ['Sources/App.swift'] },
      } satisfies PlannedVerifyStep;
      assert.deepEqual(guard.beginStep(swift), { kind: 'ready' });
      fs.writeFileSync(path.join(root, 'Sources', 'App.swift'), 'let app = 2\n');
      assert.equal(guard.finishStep(swift.id, { succeeded: true }).kind, 'accepted');

      const configured = {
        ...step(root, 'repair'),
        writes: {
          root,
          include: ['src/*/file?.ts'],
          exclude: ['src/vendor/**'],
        },
      } satisfies PlannedVerifyStep;
      assert.deepEqual(guard.beginStep(configured), { kind: 'ready' });
      fs.writeFileSync(path.join(root, 'src', 'app', 'file1.ts'), 'const app = 2;\n');
      assert.equal(guard.finishStep(configured.id, { succeeded: true }).kind, 'accepted');

      assert.deepEqual(guard.beginStep(configured), { kind: 'ready' });
      fs.writeFileSync(path.join(root, 'src', 'vendor', 'file2.ts'), 'const vendor = 2;\n');
      assert.equal(guard.finishStep(configured.id, { succeeded: true }).kind, 'violation');
      guard.release();
    });
  });

  it('rejects a write boundary that traverses a symlink or escapes the repository', () => {
    withRepo((root) => {
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-outside-'));
      try {
        fs.writeFileSync(path.join(outside, 'external.ts'), 'outside\n');
        fs.symlinkSync(outside, path.join(root, 'linked'));
        const guard = acquire(root);

        const symlink = guard.beginStep(step(root, 'repair', ['linked/external.ts']));
        assert.equal(symlink.kind, 'error');
        if (symlink.kind === 'error')
          assert.equal(symlink.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');

        const wildcard = guard.beginStep(step(root, 'repair', ['**/*.ts']));
        assert.equal(wildcard.kind, 'error');
        if (wildcard.kind === 'error') {
          assert.equal(wildcard.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
        }

        const gitMetadata = guard.beginStep(step(root, 'repair', ['.git/**']));
        assert.equal(gitMetadata.kind, 'error');
        if (gitMetadata.kind === 'error') {
          assert.equal(gitMetadata.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
        }

        for (const include of [
          '.git',
          '[.]git',
          '.git/config',
          '.git/objects/foo',
          '.g?t/config',
        ]) {
          const exactGitMetadata = guard.beginStep(step(root, 'repair', [include]));
          assert.equal(exactGitMetadata.kind, 'error');
          if (exactGitMetadata.kind === 'error') {
            assert.equal(exactGitMetadata.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
          }
        }

        const broadGitMetadata = guard.beginStep(
          step(root, 'repair', ['**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}'])
        );
        assert.equal(broadGitMetadata.kind, 'error');
        if (broadGitMetadata.kind === 'error') {
          assert.equal(broadGitMetadata.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
        }

        const gitDirectoryRoot = {
          ...step(root, 'repair', ['HEAD']),
          writes: { root: path.join(root, '.git'), include: ['HEAD'] },
        } satisfies PlannedVerifyStep;
        const actualGitDirectory = guard.beginStep(gitDirectoryRoot);
        assert.equal(actualGitDirectory.kind, 'error');
        if (actualGitDirectory.kind === 'error') {
          assert.equal(actualGitDirectory.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
        }

        const escapedStep = {
          ...step(root, 'repair', ['external.ts']),
          writes: { root: outside, include: ['external.ts'] },
        } satisfies PlannedVerifyStep;
        const escaped = guard.beginStep(escapedStep);
        assert.equal(escaped.kind, 'error');
        if (escaped.kind === 'error')
          assert.equal(escaped.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
        guard.release();
        assert.equal(fs.readFileSync(path.join(outside, 'external.ts'), 'utf-8'), 'outside\n');
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  it('rejects ignored symlink traversal without walking its target, unless its subtree is excluded', () => {
    withRepo((root) => {
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-ignored-link-'));
      try {
        fs.writeFileSync(path.join(outside, 'external.ts'), 'outside\n');
        fs.appendFileSync(path.join(root, '.gitignore'), 'linked\n');
        fs.symlinkSync(outside, path.join(root, 'linked'));
        const guard = acquire(root);

        const exact = guard.beginStep(step(root, 'repair', ['linked/external.ts']));
        assert.equal(exact.kind, 'error');
        if (exact.kind === 'error') {
          assert.equal(exact.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
        }

        const broad = {
          ...step(root, 'repair'),
          writes: {
            root,
            include: ['**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}'],
            exclude: ['.git/**'],
          },
        } satisfies PlannedVerifyStep;
        const unsafeBroad = guard.beginStep(broad);
        assert.equal(unsafeBroad.kind, 'error');
        if (unsafeBroad.kind === 'error') {
          assert.equal(unsafeBroad.error.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
          assert.match(unsafeBroad.error.message, /symlink linked/);
        }

        const excluded = {
          ...broad,
          writes: { ...broad.writes, exclude: ['.git/**', 'linked/**'] },
        } satisfies PlannedVerifyStep;
        assert.deepEqual(guard.beginStep(excluded), { kind: 'ready' });
        assert.deepEqual(guard.release(), { kind: 'released' });
        assert.equal(fs.readFileSync(path.join(outside, 'external.ts'), 'utf-8'), 'outside\n');
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  it('preserves ignored outputs but still catches tracked files matched by ignore rules', () => {
    withRepo((root) => {
      fs.appendFileSync(path.join(root, '.gitignore'), 'tracked.txt\n');
      git(root, 'add', '.gitignore');
      git(root, 'commit', '-qm', 'extend ignore');
      const guard = acquire(root);
      guard.beginStep(step(root, 'observe'));
      fs.mkdirSync(path.join(root, 'ignored'));
      fs.writeFileSync(path.join(root, 'ignored', 'result.log'), 'retained output\n');
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'tracked drift\n');

      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'violation');
      assert.deepEqual(
        outcome.mutations.map((mutation) => mutation.path),
        ['tracked.txt']
      );
      assert.equal(
        fs.readFileSync(path.join(root, 'ignored', 'result.log'), 'utf-8'),
        'retained output\n'
      );
      guard.release();
    });
  });

  it('restores workspace and index on cancellation with POSIX exit codes', () => {
    for (const [signal, exitCode] of [
      ['SIGINT', 130],
      ['SIGTERM', 143],
    ] as const) {
      withRepo((root) => {
        const guard = acquire(root);
        guard.beginStep(step(root, 'repair', ['tracked.txt']));
        fs.writeFileSync(path.join(root, 'tracked.txt'), 'interrupted\n');
        git(root, 'add', 'tracked.txt');
        const result = guard.cancel(signal);
        assert.deepEqual(result, { kind: 'cancelled', exitCode });
        assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
        assert.equal(git(root, 'diff', '--cached', '--name-only'), '');
        assert.equal(fs.existsSync(lockPath(root)), false);
      });
    }
  });

  it('arms the default SIGTERM handler before returning the acquired guard', async () => {
    const root = createRepo();
    try {
      await new Promise<void>((resolve, reject) => {
        const moduleUrl = new URL('../workspace-guard.ts', import.meta.url).href;
        const script = [
          "import fs from 'node:fs';",
          "import path from 'node:path';",
          'const { acquireWorkspaceGuard } = await import(process.env.GUARD_MODULE);',
          'const result = acquireWorkspaceGuard(process.env.GUARD_ROOT);',
          "if (result.kind !== 'guard') throw new Error(result.error.message);",
          "fs.writeFileSync(path.join(process.env.GUARD_ROOT, 'tracked.txt'), 'signal debris\\n');",
          "process.stdout.write('ready\\n');",
          'setInterval(() => {}, 1_000);',
        ].join('\n');
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', '--input-type=module', '--eval', script],
          {
            cwd: process.cwd(),
            env: { ...process.env, GUARD_MODULE: moduleUrl, GUARD_ROOT: root },
            stdio: ['ignore', 'pipe', 'pipe'],
          }
        );
        let stderr = '';
        child.stderr.setEncoding('utf-8');
        child.stderr.on('data', (chunk: string) => {
          stderr += chunk;
        });
        const timeout = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`child did not arm WorkspaceGuard: ${stderr}`));
        }, 5_000);
        child.stdout.once('data', () => child.kill('SIGTERM'));
        child.once('error', (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.once('exit', (code, signal) => {
          clearTimeout(timeout);
          try {
            assert.equal(signal, null, stderr);
            assert.equal(code, 143, stderr);
            assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
            assert.equal(fs.existsSync(lockPath(root)), false);
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('restores an unreadable mutated index before enumerating workspace rollback paths', () => {
    withRepo((root) => {
      const originalIndex = fs.readFileSync(path.join(root, '.git', 'index'));
      const guard = acquire(root);
      guard.beginStep(step(root, 'observe'));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'mutation beside corrupt index\n');
      fs.writeFileSync(path.join(root, '.git', 'index'), 'not a git index');

      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'error');
      if (outcome.kind === 'error') {
        assert.equal(outcome.error.code, 'VERIFY_WORKSPACE_CHECKPOINT_FAILED');
        assert.equal(outcome.restored, true);
      }
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), originalIndex);
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
      guard.release();
    });
  });

  it('fails restore before touching workspace or index when a checkpoint blob is corrupted', () => {
    withRepo((root) => {
      const guard = acquire(root);
      const checkpoint = checkpointOf(root);
      const entry = checkpoint.manifest.entries['tracked.txt'];
      assert.equal(entry.kind, 'file');
      assert.ok(entry.blob);
      const blobPath = path.join(checkpoint.directory, entry.blob);
      const originalBlob = fs.readFileSync(blobPath);
      guard.beginStep(step(root, 'observe'));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'must remain after failed restore\n');
      git(root, 'add', 'tracked.txt');
      const currentIndex = fs.readFileSync(path.join(root, '.git', 'index'));
      fs.writeFileSync(blobPath, 'corrupted checkpoint blob');

      const cancelled = guard.cancel('SIGTERM');
      assert.equal(cancelled.kind, 'error');
      if (cancelled.kind === 'error') {
        assert.equal(cancelled.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
      }
      assert.equal(
        fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'),
        'must remain after failed restore\n'
      );
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), currentIndex);
      assert.equal(fs.existsSync(lockPath(root)), true);
      assert.equal(fs.existsSync(checkpoint.directory), true);

      fs.writeFileSync(blobPath, originalBlob);
      assert.deepEqual(guard.cancel('SIGTERM'), { kind: 'cancelled', exitCode: 143 });
    });
  });

  it('fails restore before touching workspace or index when checkpoint index bytes are corrupted', () => {
    withRepo((root) => {
      const guard = acquire(root);
      const checkpoint = checkpointOf(root);
      const checkpointIndex = path.join(checkpoint.directory, 'index');
      const originalCheckpointIndex = fs.readFileSync(checkpointIndex);
      guard.beginStep(step(root, 'observe'));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'current worktree remains\n');
      git(root, 'add', 'tracked.txt');
      const currentIndex = fs.readFileSync(path.join(root, '.git', 'index'));
      fs.writeFileSync(checkpointIndex, 'corrupted checkpoint index');

      const cancelled = guard.cancel('SIGINT');
      assert.equal(cancelled.kind, 'error');
      if (cancelled.kind === 'error') {
        assert.equal(cancelled.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
      }
      assert.equal(
        fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'),
        'current worktree remains\n'
      );
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), currentIndex);
      assert.equal(fs.existsSync(lockPath(root)), true);
      assert.equal(fs.existsSync(checkpoint.directory), true);

      fs.writeFileSync(checkpointIndex, originalCheckpointIndex);
      assert.deepEqual(guard.cancel('SIGINT'), { kind: 'cancelled', exitCode: 130 });
    });
  });

  it('detects a branch commit and retains checkpoint without partial ref/index/worktree rollback', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'preexisting staged intent\n');
      git(root, 'add', 'tracked.txt');
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'preexisting unstaged intent\n');
      const guard = acquire(root);
      const checkpoint = checkpointOf(root);
      guard.beginStep(step(root, 'observe'));
      git(root, 'commit', '-qm', 'forbidden command commit');
      const movedHead = git(root, 'rev-parse', 'HEAD');
      const currentIndex = fs.readFileSync(path.join(root, '.git', 'index'));

      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'error');
      if (outcome.kind === 'error') {
        assert.equal(outcome.error.code, 'VERIFY_WORKSPACE_REPOSITORY_MUTATION');
        assert.equal(outcome.restored, false);
        assert.match(outcome.error.message, /operator recovery/);
      }
      // A commit inside the step window changes both HEAD and its local ref, so both are attributed
      // to the step; the checkpoint is retained and refs are never rolled back automatically.
      assert.deepEqual(
        outcome.mutations.map((mutation) => mutation.path),
        ['.git/HEAD', '.git/refs/heads/main']
      );
      assert.equal(git(root, 'rev-parse', 'HEAD'), movedHead);
      assert.equal(
        fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'),
        'preexisting unstaged intent\n'
      );
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), currentIndex);
      assert.equal(fs.existsSync(lockPath(root)), true);
      assert.equal(fs.existsSync(checkpoint.directory), true);
    });
  });

  it('accepts a sibling checkout created and advanced during verification', () => {
    withRepo((root) => {
      const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel task '));
      try {
        const guard = acquire(root);
        guard.beginStep(step(root, 'observe'));
        git(root, 'worktree', 'add', '-q', '-b', 'other-task', linked);
        assert.equal(guard.finishStep('node:format-fix', { succeeded: true }).kind, 'accepted');
        guard.beginStep(step(root, 'observe'));
        git(linked, 'commit', '--allow-empty', '-qm', 'parallel task');
        assert.equal(guard.finishStep('node:format-fix', { succeeded: true }).kind, 'accepted');
        assert.deepEqual(guard.release(), { kind: 'released' });
      } finally {
        fs.rmSync(linked, { recursive: true, force: true });
      }
    });
  });

  it('does not attribute a branch created between steps to the next guarded step', () => {
    withRepo((root) => {
      const guard = acquire(root);
      // The branch exists before the next step window starts (another agent created it while the
      // previous step was not running): it is the baseline, never step drift.
      git(root, 'branch', 'external-agent-branch');
      guard.beginStep(step(root, 'observe'));
      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'accepted');
      assert.deepEqual(outcome.mutations, []);
      assert.deepEqual(guard.release(), { kind: 'released' });
    });
  });

  it('blocks a step-mutated local ref, retains the checkpoint and never rolls the ref back', () => {
    withRepo((root) => {
      const guard = acquire(root);
      const checkpoint = checkpointOf(root);
      guard.beginStep(step(root, 'observe'));
      // A verified tool/shim creating a local branch is a step mutation: fail closed, keep the ref.
      git(root, 'branch', 'leaked-by-step');
      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'error');
      if (outcome.kind === 'error') {
        assert.equal(outcome.error.code, 'VERIFY_WORKSPACE_REPOSITORY_MUTATION');
        assert.equal(outcome.restored, false);
        assert.match(outcome.error.message, /lock\/checkpoint retained/);
      }
      assert.deepEqual(
        outcome.mutations.map((mutation) => mutation.path),
        ['.git/refs/heads/leaked-by-step']
      );
      assert.equal(git(root, 'rev-parse', 'refs/heads/leaked-by-step').length > 0, true);
      assert.equal(fs.existsSync(lockPath(root)), true);
      assert.equal(fs.existsSync(checkpoint.directory), true);

      // Operator recovery removes the leaked ref; only then may the guard release.
      git(root, 'branch', '-D', 'leaked-by-step');
      assert.deepEqual(guard.release(), { kind: 'released' });
    });
  });

  it('ignores a remote-tracking ref update during a step as parallel fetch activity', () => {
    withRepo((root) => {
      const guard = acquire(root);
      guard.beginStep(step(root, 'observe'));
      const head = git(root, 'rev-parse', 'HEAD').trim();
      // Only fetch/push writes refs/remotes/**; a parallel agent fetching must not fail this step.
      git(root, 'update-ref', 'refs/remotes/origin/side', head);
      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'accepted');
      assert.deepEqual(outcome.mutations, []);
      assert.deepEqual(guard.release(), { kind: 'released' });
    });
  });

  it('does not attribute a branch created in a linked parallel worktree to the active step', () => {
    withRepo((root) => {
      const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-parallel-'));
      fs.rmSync(linked, { recursive: true, force: true });
      git(root, 'worktree', 'add', '-q', '-b', 'parallel', linked);
      try {
        const guard = acquire(root);
        // A linked worktree creating a branch between steps is the next step's baseline.
        git(linked, 'branch', 'created-by-parallel-agent');
        guard.beginStep(step(root, 'observe'));
        const outcome = guard.finishStep('node:format-fix', { succeeded: true });
        assert.equal(outcome.kind, 'accepted');
        assert.deepEqual(outcome.mutations, []);
        assert.deepEqual(guard.release(), { kind: 'released' });
      } finally {
        fs.rmSync(linked, { recursive: true, force: true });
      }
    });
  });

  it('does not refuse restore when an unrelated ref changed concurrently', () => {
    withRepo((root) => {
      const guard = acquire(root);
      guard.beginStep(step(root, 'observe'));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'unexpected\n');
      const head = git(root, 'rev-parse', 'HEAD').trim();
      git(root, 'update-ref', 'refs/remotes/origin/concurrent', head);
      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'violation');
      if (outcome.kind === 'violation') {
        assert.equal(outcome.error.code, 'VERIFY_WORKSPACE_WRITE_VIOLATION');
        assert.equal(outcome.restored, true);
      }
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
      assert.deepEqual(guard.release(), { kind: 'released' });
    });
  });

  it('detects detached HEAD drift without pretending it was restored', () => {
    withRepo((root) => {
      git(root, 'checkout', '--detach', '-q');
      const guard = acquire(root);
      guard.beginStep(step(root, 'observe'));
      git(root, 'commit', '--allow-empty', '-qm', 'detached drift');
      const movedHead = git(root, 'rev-parse', 'HEAD');

      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'error');
      if (outcome.kind === 'error') {
        assert.equal(outcome.error.code, 'VERIFY_WORKSPACE_REPOSITORY_MUTATION');
        assert.equal(outcome.restored, false);
      }
      assert.deepEqual(
        outcome.mutations.map((mutation) => mutation.path),
        ['.git/HEAD']
      );
      assert.equal(git(root, 'rev-parse', 'HEAD'), movedHead);
      assert.equal(fs.existsSync(lockPath(root)), true);
    });
  });

  it('retains checkpoint and lock after a restore failure, then retries idempotently', () => {
    withRepo((root) => {
      const guard = acquire(root);
      guard.beginStep(step(root, 'observe'));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'unexpected\n');
      fs.chmodSync(root, 0o500);
      try {
        const outcome = guard.finishStep('node:format-fix', { succeeded: true });
        assert.equal(outcome.kind, 'error');
        if (outcome.kind === 'error') {
          assert.equal(outcome.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
        }
        assert.equal(fs.existsSync(lockPath(root)), true);
      } finally {
        fs.chmodSync(root, 0o700);
      }

      assert.deepEqual(guard.cancel('SIGTERM'), { kind: 'cancelled', exitCode: 143 });
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
      assert.equal(fs.existsSync(lockPath(root)), false);
    });
  });

  it('fails closed while another target guard holds the worktree lock', () => {
    withRepo((root) => {
      const first = acquire(root);
      const second = acquireWorkspaceGuard(root, { signalHandlers: false });
      assert.equal(second.kind, 'error');
      if (second.kind === 'error') assert.equal(second.error.code, 'VERIFY_WORKSPACE_LOCKED');
      first.release();
    });
  });

  it('recovers a dead owner from its durable checkpoint before a new acquisition', () => {
    withRepo((root) => {
      acquire(root);
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'crashed repair debris\n');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(lockPath(root), JSON.stringify({ ...payload, pid: 999_999_999 }));

      const recovered = acquireWorkspaceGuard(root, { signalHandlers: false });
      assert.equal(
        recovered.kind,
        'guard',
        recovered.kind === 'error' ? recovered.error.message : undefined
      );
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'committed\n');
      if (recovered.kind === 'guard') recovered.guard.release();
    });
  });
  it('owns advanced checkpoint storage independently and preserves accepted modes on later rollback', () => {
    withRepo((root) => {
      const target = path.join(root, 'tracked.txt');
      const original = fs.readFileSync(target);
      const guard = acquire(root);
      const previous = checkpointOf(root);
      const previousDirectory = fs.realpathSync(previous.directory);
      const previousBlobName = previous.manifest.entries['tracked.txt'].blob;
      assert.ok(previousBlobName);
      const previousBlob = path.join(previousDirectory, previousBlobName);
      const originalRemove = fs.rmSync;
      let independentStorageObserved = false;
      fs.rmSync = ((targetPath, options) => {
        if (typeof targetPath === 'string' && path.resolve(targetPath) === previousDirectory) {
          const parent = path.dirname(previousDirectory);
          const nextIds = fs
            .readdirSync(parent)
            .filter((id) => id !== path.basename(previousDirectory));
          assert.equal(nextIds.length, 1);
          const nextDirectory = path.join(parent, nextIds[0]);
          const manifest = JSON.parse(
            fs.readFileSync(path.join(nextDirectory, 'manifest.json'), 'utf8')
          );
          const nextBlob = path.join(nextDirectory, manifest.entries['tracked.txt'].blob);
          const before = fs.statSync(previousBlob, { bigint: true });
          const after = fs.statSync(nextBlob, { bigint: true });
          assert.notDeepEqual([before.dev, before.ino], [after.dev, after.ino]);
          fs.writeFileSync(previousBlob, 'changed obsolete storage\n');
          assert.deepEqual(fs.readFileSync(nextBlob), original);
          assert.equal(manifest.entries['tracked.txt'].mode, 0o755);
          independentStorageObserved = true;
        }
        originalRemove(targetPath, options);
      }) as typeof fs.rmSync;
      try {
        assert.equal(guard.beginStep(step(root, 'repair', ['tracked.txt'])).kind, 'ready');
        fs.chmodSync(target, 0o755);
        assert.equal(guard.finishStep('node:format-fix', { succeeded: true }).kind, 'accepted');
        assert.equal(independentStorageObserved, true);
      } finally {
        fs.rmSync = originalRemove;
      }
      assert.equal(guard.beginStep(step(root, 'observe')).kind, 'ready');
      fs.writeFileSync(target, 'unexpected later mutation\n');
      assert.equal(guard.finishStep('node:format-fix', { succeeded: true }).kind, 'violation');
      assert.deepEqual(fs.readFileSync(target), original);
      assert.equal(fs.statSync(target).mode & 0o777, 0o755);
      assert.deepEqual(guard.release(), { kind: 'released' });
    });
  });

  it('retains the rollback point across clean observations and restores the next violation', () => {
    withRepo((root) => {
      const target = path.join(root, 'tracked.txt');
      const original = fs.readFileSync(target);
      const guard = acquire(root);
      const checkpoint = checkpointOf(root);
      for (let index = 0; index < 2; index++) {
        assert.equal(guard.beginStep(step(root, 'observe')).kind, 'ready');
        assert.equal(guard.finishStep('node:format-fix', { succeeded: true }).kind, 'accepted');
        assert.equal(checkpointOf(root).directory, checkpoint.directory);
      }
      assert.equal(guard.beginStep(step(root, 'observe')).kind, 'ready');
      fs.writeFileSync(target, 'unapproved mutation\n');
      assert.equal(guard.finishStep('node:format-fix', { succeeded: true }).kind, 'violation');
      assert.deepEqual(fs.readFileSync(target), original);
      assert.deepEqual(guard.release(), { kind: 'released' });
    });
  });

  it('rejects a corrupted prior payload before advancing or destructively restoring the checkpoint', () => {
    withRepo((root) => {
      const target = path.join(root, 'tracked.txt');
      const original = fs.readFileSync(target);
      const guard = acquire(root);
      const previous = checkpointOf(root);
      const blobName = previous.manifest.entries['tracked.txt'].blob;
      assert.ok(blobName);
      const blob = path.join(previous.directory, blobName);
      fs.writeFileSync(blob, 'corrupted previous payload\n');
      guard.beginStep(step(root, 'observe'));
      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'error');
      if (outcome.kind === 'error') assert.equal(outcome.restored, false);
      assert.deepEqual(fs.readFileSync(target), original);
      assert.equal(fs.existsSync(lockPath(root)), true);
      fs.writeFileSync(blob, original);
      assert.deepEqual(guard.cancel('SIGTERM'), { kind: 'cancelled', exitCode: 143 });
      assert.equal(fs.existsSync(lockPath(root)), false);
    });
  });

  it('rejects a symlink prior payload even when the external target contains the expected bytes', () => {
    withRepo((root) => {
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-external-'));
      try {
        const target = path.join(root, 'tracked.txt');
        const original = fs.readFileSync(target);
        const external = path.join(outside, 'same-bytes.txt');
        fs.writeFileSync(external, original);
        const guard = acquire(root);
        const previous = checkpointOf(root);
        const blobName = previous.manifest.entries['tracked.txt'].blob;
        assert.ok(blobName);
        const blob = path.join(previous.directory, blobName);
        fs.rmSync(blob);
        fs.symlinkSync(external, blob);
        guard.beginStep(step(root, 'observe'));
        const outcome = guard.finishStep('node:format-fix', { succeeded: true });
        assert.equal(outcome.kind, 'error');
        if (outcome.kind === 'error') assert.equal(outcome.restored, false);
        assert.deepEqual(fs.readFileSync(target), original);
        assert.deepEqual(fs.readFileSync(external), original);
        assert.equal(fs.existsSync(lockPath(root)), true);
        fs.rmSync(blob);
        fs.writeFileSync(blob, original);
        assert.deepEqual(guard.cancel('SIGTERM'), { kind: 'cancelled', exitCode: 143 });
        assert.deepEqual(fs.readFileSync(external), original);
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  it('rehashes and rejects same-size source edits even when their previous mtime is restored', () => {
    withRepo((root) => {
      const target = path.join(root, 'tracked.txt');
      const original = fs.readFileSync(target);
      const fixedTime = new Date('2026-01-01T00:00:00.000Z');
      fs.utimesSync(target, fixedTime, fixedTime);
      const before = fs.statSync(target);
      const guard = acquire(root);
      guard.beginStep(step(root, 'observe'));
      const changed = Buffer.from(original);
      changed[0] ^= 1;
      fs.writeFileSync(target, changed);
      fs.utimesSync(target, before.atime, before.mtime);
      assert.equal(fs.statSync(target).size, before.size);
      assert.equal(fs.statSync(target).mtimeMs, before.mtimeMs);
      const outcome = guard.finishStep('node:format-fix', { succeeded: true });
      assert.equal(outcome.kind, 'violation');
      assert.ok(outcome.mutations.some((mutation) => mutation.path === 'tracked.txt'));
      assert.deepEqual(fs.readFileSync(target), original);
      assert.deepEqual(guard.release(), { kind: 'released' });
    });
  });

  it('recovers a dead staged-candidate owner when the captured candidate is untouched', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const candidate = fs.readFileSync(path.join(root, 'tracked.txt'));
      const index = fs.readFileSync(path.join(root, '.git', 'index'));
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(
        opened.kind,
        'guard',
        opened.kind === 'error' ? opened.error.message : undefined
      );
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(lockPath(root), JSON.stringify({ ...payload, pid: 999_999_999 }));

      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(
        recovered.kind,
        'guard',
        recovered.kind === 'error' ? recovered.error.message : undefined
      );
      assert.deepEqual(fs.readFileSync(path.join(root, 'tracked.txt')), candidate);
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), index);
      if (recovered.kind === 'guard')
        assert.deepEqual(recovered.guard.release(), { kind: 'released' });
      assert.deepEqual(
        fs.readdirSync(path.join(root, '.git', 'gennady-workspace-checkpoints')),
        []
      );
      assert.equal(fs.existsSync(lockPath(root)), false);
    });
  });

  it('refuses staged-candidate recovery after user work was re-staged, naming the drift', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(lockPath(root), JSON.stringify({ ...payload, pid: 999_999_999 }));

      fs.writeFileSync(path.join(root, 'tracked.txt'), 'user work after the crash\n');
      git(root, 'add', 'tracked.txt');
      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(recovered.kind, 'error');
      if (recovered.kind === 'error') {
        assert.equal(recovered.error.code, 'VERIFY_WORKSPACE_STALE_LOCK');
        assert.match(recovered.error.message, /tracked\.txt/);
        assert.match(recovered.error.message, /clear it explicitly with: rm -f .* && rm -rf /);
      }
      assert.equal(
        fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'),
        'user work after the crash\n'
      );
      assert.equal(fs.existsSync(lockPath(root)), true);
    });
  });

  it('refuses staged-candidate recovery after the branch moved and never resets refs', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(lockPath(root), JSON.stringify({ ...payload, pid: 999_999_999 }));
      git(root, 'commit', '-qm', 'crashed run branch move');
      const movedHead = git(root, 'rev-parse', 'HEAD');

      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(recovered.kind, 'error');
      if (recovered.kind === 'error') {
        assert.equal(recovered.error.code, 'VERIFY_WORKSPACE_STALE_LOCK');
        assert.match(recovered.error.message, /\.git\/HEAD/);
      }
      assert.equal(git(root, 'rev-parse', 'HEAD'), movedHead);
      assert.equal(fs.existsSync(lockPath(root)), true);
    });
  });

  it('recovers a killed staged-candidate run even when another agent created a branch meanwhile', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(lockPath(root), JSON.stringify({ ...payload, pid: 999_999_999 }));
      // The incident: a parallel agent creates a branch in the same repository while the lock is dead.
      git(root, 'branch', 'parallel-agent-branch');
      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(
        recovered.kind,
        'guard',
        recovered.kind === 'error' ? recovered.error.message : undefined
      );
      if (recovered.kind === 'guard')
        assert.deepEqual(recovered.guard.release(), { kind: 'released' });
    });
  });

  it('isolates the lock per linked worktree so parallel worktrees never block each other', () => {
    withRepo((root) => {
      const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-linked-'));
      fs.rmSync(linked, { recursive: true, force: true });
      git(root, 'worktree', 'add', '-q', '-b', 'side', linked);
      try {
        fs.writeFileSync(path.join(linked, 'tracked.txt'), 'side candidate\n');
        git(linked, 'add', 'tracked.txt');
        const mainGuard = acquireWorkspaceGuard(root, { signalHandlers: false });
        const linkedGuard = acquireWorkspaceGuard(linked, {
          signalHandlers: false,
          stagedCandidate: true,
        });
        assert.equal(
          mainGuard.kind,
          'guard',
          mainGuard.kind === 'error' ? mainGuard.error.message : undefined
        );
        assert.equal(
          linkedGuard.kind,
          'guard',
          linkedGuard.kind === 'error' ? linkedGuard.error.message : undefined
        );
        const linkedGitDir = git(linked, 'rev-parse', '--absolute-git-dir');
        assert.notEqual(path.resolve(linkedGitDir), path.resolve(path.join(root, '.git')));
        const linkedLock = path.join(linkedGitDir, 'gennady-workspace-guard.lock');
        assert.equal(fs.existsSync(linkedLock), true);
        assert.equal(fs.existsSync(lockPath(root)), true);

        const payload = JSON.parse(fs.readFileSync(linkedLock, 'utf-8')) as Record<string, unknown>;
        fs.writeFileSync(linkedLock, JSON.stringify({ ...payload, pid: 999_999_999 }));
        if (mainGuard.kind === 'guard') mainGuard.guard.release();
        const mainAgain = acquireWorkspaceGuard(root, { signalHandlers: false });
        assert.equal(
          mainAgain.kind,
          'guard',
          mainAgain.kind === 'error' ? mainAgain.error.message : undefined
        );
        const linkedAgain = acquireWorkspaceGuard(linked, {
          signalHandlers: false,
          stagedCandidate: true,
        });
        assert.equal(
          linkedAgain.kind,
          'guard',
          linkedAgain.kind === 'error' ? linkedAgain.error.message : undefined
        );
        if (mainAgain.kind === 'guard') mainAgain.guard.release();
        if (linkedAgain.kind === 'guard') linkedAgain.guard.release();
      } finally {
        try {
          git(root, 'worktree', 'remove', '--force', linked);
        } catch {
          fs.rmSync(linked, { recursive: true, force: true });
        }
      }
    });
  });

  it('keeps host-absolute paths out of linked-worktree restore problems', () => {
    withRepo((root) => {
      const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-linked-'));
      fs.rmSync(linked, { recursive: true, force: true });
      git(root, 'worktree', 'add', '-q', '-b', 'side-path-safe', linked);
      try {
        fs.writeFileSync(path.join(linked, 'tracked.txt'), 'side staged\n');
        git(linked, 'add', 'tracked.txt');
        const acquired = acquireWorkspaceGuard(linked, {
          signalHandlers: false,
          stagedCandidate: true,
        });
        assert.equal(
          acquired.kind,
          'guard',
          acquired.kind === 'error' ? acquired.error.message : undefined
        );
        if (acquired.kind !== 'guard') return;
        const guard = acquired.guard;
        const linkedGitDir = git(linked, 'rev-parse', '--absolute-git-dir');
        const checkpoints = path.join(linkedGitDir, 'gennady-workspace-checkpoints');
        const ids = fs.readdirSync(checkpoints);
        assert.equal(ids.length, 1);
        const directory = path.join(checkpoints, ids[0]!);
        const manifest = JSON.parse(
          fs.readFileSync(path.join(directory, 'manifest.json'), 'utf-8')
        ) as { entries: Record<string, { kind: string; blob?: string }> };
        const entry = manifest.entries['tracked.txt'];
        assert.equal(entry?.kind, 'file');
        guard.beginStep(step(linked, 'observe'));
        // A vanished checkpoint makes the OS error mention its absolute host path; the problem
        // text must still be path-safe.
        fs.rmSync(directory, { recursive: true, force: true });

        const cancelled = guard.cancel('SIGTERM');
        assert.equal(cancelled.kind, 'error');
        if (cancelled.kind === 'error') {
          assert.equal(cancelled.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
          const message = cancelled.error.message;
          assert.ok(!message.includes(linkedGitDir), `git dir leaked: ${message}`);
          assert.ok(!message.includes(fs.realpathSync(linked)), `root leaked: ${message}`);
          assert.ok(!/\/private\/|\/var\/folders\//.test(message), `host path leaked: ${message}`);
          assert.match(message, /<git-dir>/);
        }
      } finally {
        try {
          git(root, 'worktree', 'remove', '--force', linked);
        } catch {
          fs.rmSync(linked, { recursive: true, force: true });
        }
      }
    });
  });

  it('recovers the lock left by a SIGKILLed staged-candidate run on the next acquisition', async () => {
    const root = createRepo();
    try {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const candidate = fs.readFileSync(path.join(root, 'tracked.txt'));
      const index = fs.readFileSync(path.join(root, '.git', 'index'));
      await new Promise<void>((resolve, reject) => {
        const moduleUrl = new URL('../workspace-guard.ts', import.meta.url).href;
        const script = [
          "import fs from 'node:fs';",
          'const { acquireWorkspaceGuard } = await import(process.env.GUARD_MODULE);',
          'const result = acquireWorkspaceGuard(process.env.GUARD_ROOT, { signalHandlers: false, stagedCandidate: true });',
          "if (result.kind !== 'guard') throw new Error(result.error.message);",
          "process.stdout.write('ready\\n');",
          'setInterval(() => {}, 1_000);',
        ].join('\n');
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', '--input-type=module', '--eval', script],
          {
            cwd: process.cwd(),
            env: { ...process.env, GUARD_MODULE: moduleUrl, GUARD_ROOT: root },
            stdio: ['ignore', 'pipe', 'pipe'],
          }
        );
        let stderr = '';
        child.stderr.setEncoding('utf-8');
        child.stderr.on('data', (chunk: string) => {
          stderr += chunk;
        });
        const timeout = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`child did not arm the guard: ${stderr}`));
        }, 10_000);
        child.stdout.once('data', () => child.kill('SIGKILL'));
        child.once('error', (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.once('exit', (code, signal) => {
          clearTimeout(timeout);
          try {
            assert.equal(signal, 'SIGKILL', stderr);
            assert.equal(fs.existsSync(lockPath(root)), true);
            assert.equal(
              fs.readdirSync(path.join(root, '.git', 'gennady-workspace-checkpoints')).length,
              1
            );
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });

      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(
        recovered.kind,
        'guard',
        recovered.kind === 'error' ? recovered.error.message : undefined
      );
      assert.deepEqual(fs.readFileSync(path.join(root, 'tracked.txt')), candidate);
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), index);
      if (recovered.kind === 'guard')
        assert.deepEqual(recovered.guard.release(), { kind: 'released' });
      assert.equal(fs.existsSync(lockPath(root)), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('treats an alive pid that started after the lock as reused and recovers', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(
        lockPath(root),
        JSON.stringify({
          ...payload,
          pid: process.pid,
          startedAt: '2001-01-01T00:00:00.000Z',
        })
      );
      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
        processStartedAtMs: () => Date.now(),
      });
      assert.equal(
        recovered.kind,
        'guard',
        recovered.kind === 'error' ? recovered.error.message : undefined
      );
      if (recovered.kind === 'guard')
        assert.deepEqual(recovered.guard.release(), { kind: 'released' });
    });
  });

  it('surfaces an unprovable owner with an explicit cleanup command instead of waiting forever', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(
        lockPath(root),
        JSON.stringify({
          ...payload,
          pid: process.pid,
          startedAt: new Date(Date.now() + 60_000).toISOString(),
        })
      );
      const blocked = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
        processStartedAtMs: () => null,
      });
      assert.equal(blocked.kind, 'error');
      if (blocked.kind === 'error') {
        assert.equal(blocked.error.code, 'VERIFY_WORKSPACE_LOCKED');
        assert.match(blocked.error.message, /cannot read that process start time/);
        assert.match(
          blocked.error.message,
          /rm -f "\$\(git rev-parse --git-dir\)\/gennady-workspace-guard\.lock"/
        );
        assert.doesNotMatch(blocked.error.message, /wait for it to finish/);
      }
    });
  });

  it('treats a lock from another host as unverifiable: staged state is compared, workspace restore is refused', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(
        lockPath(root),
        JSON.stringify({ ...payload, pid: process.pid, host: 'another-host.example' })
      );
      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(
        recovered.kind,
        'guard',
        recovered.kind === 'error' ? recovered.error.message : undefined
      );
      if (recovered.kind === 'guard')
        assert.deepEqual(recovered.guard.release(), { kind: 'released' });
    });
    withRepo((root) => {
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(
        lockPath(root),
        JSON.stringify({ ...payload, pid: process.pid, host: 'another-host.example' })
      );
      const recovered = acquireWorkspaceGuard(root, { signalHandlers: false });
      assert.equal(recovered.kind, 'error');
      if (recovered.kind === 'error') {
        assert.equal(recovered.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
        assert.match(recovered.error.message, /another host/);
        assert.doesNotMatch(recovered.error.message, /another-host\.example/);
        assert.match(recovered.error.message, /rm -f .* && rm -rf /);
      }
      assert.equal(fs.existsSync(lockPath(root)), true);
    });
  });

  it('recovers a staged-candidate lock after the worktree was moved (recorded root gone)', () => {
    withRepo((root) => {
      const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-moved-'));
      fs.rmSync(linked, { recursive: true, force: true });
      const moved = `${linked}-target`;
      git(root, 'worktree', 'add', '-q', '-b', 'moved-branch', linked);
      try {
        fs.writeFileSync(path.join(linked, 'tracked.txt'), 'moved candidate\n');
        git(linked, 'add', 'tracked.txt');
        const opened = acquireWorkspaceGuard(linked, {
          signalHandlers: false,
          stagedCandidate: true,
        });
        assert.equal(
          opened.kind,
          'guard',
          opened.kind === 'error' ? opened.error.message : undefined
        );
        const linkedLock = path.join(gitDir(linked), 'gennady-workspace-guard.lock');
        const payload = JSON.parse(fs.readFileSync(linkedLock, 'utf-8')) as Record<string, unknown>;
        fs.writeFileSync(linkedLock, JSON.stringify({ ...payload, pid: 999_999_999 }));
        git(root, 'worktree', 'move', linked, moved);
        const recovered = acquireWorkspaceGuard(moved, {
          signalHandlers: false,
          stagedCandidate: true,
        });
        assert.equal(
          recovered.kind,
          'guard',
          recovered.kind === 'error' ? recovered.error.message : undefined
        );
        assert.equal(
          fs.readFileSync(path.join(moved, 'tracked.txt'), 'utf-8'),
          'moved candidate\n'
        );
        if (recovered.kind === 'guard')
          assert.deepEqual(recovered.guard.release(), { kind: 'released' });
        assert.equal(
          fs.existsSync(path.join(gitDir(moved), 'gennady-workspace-guard.lock')),
          false
        );
      } finally {
        try {
          git(root, 'worktree', 'remove', '--force', moved);
        } catch {
          fs.rmSync(moved, { recursive: true, force: true });
        }
      }
    });
  });

  it('refuses to restore a workspace checkpoint across a moved worktree root', () => {
    withRepo((root) => {
      const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-moved-ws-'));
      fs.rmSync(linked, { recursive: true, force: true });
      const moved = `${linked}-target`;
      git(root, 'worktree', 'add', '-q', '-b', 'moved-workspace', linked);
      try {
        const opened = acquireWorkspaceGuard(linked, { signalHandlers: false });
        assert.equal(opened.kind, 'guard');
        const linkedLock = path.join(gitDir(linked), 'gennady-workspace-guard.lock');
        const payload = JSON.parse(fs.readFileSync(linkedLock, 'utf-8')) as Record<string, unknown>;
        fs.writeFileSync(linkedLock, JSON.stringify({ ...payload, pid: 999_999_999 }));
        git(root, 'worktree', 'move', linked, moved);
        const recovered = acquireWorkspaceGuard(moved, { signalHandlers: false });
        assert.equal(recovered.kind, 'error');
        if (recovered.kind === 'error') {
          assert.equal(recovered.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
          assert.match(recovered.error.message, /moved or pruned worktree/);
          assert.match(recovered.error.message, /rm -f .* && rm -rf /);
        }
        assert.equal(fs.existsSync(path.join(gitDir(moved), 'gennady-workspace-guard.lock')), true);
      } finally {
        try {
          git(root, 'worktree', 'remove', '--force', moved);
        } catch {
          fs.rmSync(moved, { recursive: true, force: true });
        }
      }
    });
  });

  it('refuses a stale staged-candidate lock when the worktree drifted from the index, naming the recovery command', () => {
    withRepo((root) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const payload = JSON.parse(fs.readFileSync(lockPath(root), 'utf-8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(lockPath(root), JSON.stringify({ ...payload, pid: 999_999_999 }));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'dirty after crash\n');
      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(recovered.kind, 'error');
      if (recovered.kind === 'error') {
        assert.equal(recovered.error.code, 'VERIFY_WORKSPACE_STALE_LOCK');
        assert.match(recovered.error.message, /tracked\.txt/);
        assert.match(recovered.error.message, /clear it explicitly with: rm -f .* && rm -rf /);
      }
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'dirty after crash\n');
      assert.equal(fs.existsSync(lockPath(root)), true);
    });
  });
  it('never restores a workspace-mode checkpoint during staged preflight and preserves user bytes', async () => {
    const root = createRepo();
    try {
      await crashGuardProcess(root, false);
      assert.equal(fs.existsSync(lockPath(root)), true);
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'user staged candidate\n');
      git(root, 'add', 'tracked.txt');
      fs.writeFileSync(path.join(root, 'user-untracked.txt'), 'user untracked\n');
      const indexBefore = fs.readFileSync(path.join(root, '.git', 'index'));

      const staged = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(staged.kind, 'error');
      if (staged.kind === 'error') {
        assert.equal(staged.error.code, 'VERIFY_WORKSPACE_STALE_LOCK');
        assert.match(staged.error.message, /workspace-mode verify run/);
        assert.match(staged.error.message, /would overwrite the staged commit candidate/);
        assert.match(
          staged.error.message,
          /rm -f "\$\(git rev-parse --git-dir\)\/gennady-workspace-guard\.lock"/
        );
        assert.doesNotMatch(staged.error.message, new RegExp(escapeRegExp(root)));
      }
      assert.equal(
        fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'),
        'user staged candidate\n'
      );
      assert.equal(
        fs.readFileSync(path.join(root, 'user-untracked.txt'), 'utf-8'),
        'user untracked\n'
      );
      assert.deepEqual(fs.readFileSync(path.join(root, '.git', 'index')), indexBefore);
      assert.equal(fs.existsSync(lockPath(root)), true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('adopts an orphaned recovery claim instead of treating the worktree as clean', async () => {
    const root = createRepo();
    try {
      await crashGuardProcess(root, false);
      const canonical = lockPath(root);
      const orphan = `${canonical}.recovery-orphan-fixture`;
      fs.renameSync(canonical, orphan);
      assert.equal(fs.existsSync(canonical), false);

      const staged = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(staged.kind, 'error');
      if (staged.kind === 'error') {
        assert.equal(staged.error.code, 'VERIFY_WORKSPACE_STALE_LOCK');
      }
      assert.equal(fs.existsSync(orphan), false);
      assert.equal(fs.existsSync(canonical), true);
      const claims = fs
        .readdirSync(path.dirname(canonical))
        .filter((name) => name.startsWith('gennady-workspace-guard.lock.recovery-'));
      assert.deepEqual(claims, []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('never leaks a moved-root absolute path in a restore refusal', () => {
    const root = createRepo();
    const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-moved-leak-'));
    fs.rmSync(linked, { recursive: true, force: true });
    const moved = `${linked}-target`;
    try {
      git(root, 'worktree', 'add', '-q', '-b', 'moved-leak', linked);
      const opened = acquireWorkspaceGuard(linked, { signalHandlers: false });
      assert.equal(opened.kind, 'guard');
      const linkedLock = path.join(gitDir(linked), 'gennady-workspace-guard.lock');
      const payload = JSON.parse(fs.readFileSync(linkedLock, 'utf-8')) as Record<string, unknown>;
      fs.writeFileSync(linkedLock, JSON.stringify({ ...payload, pid: 999_999_999 }));
      git(root, 'worktree', 'move', linked, moved);

      const refused = acquireWorkspaceGuard(moved, { signalHandlers: false });
      assert.equal(refused.kind, 'error');
      if (refused.kind === 'error') {
        assert.equal(refused.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
        assert.match(refused.error.message, /another worktree root/);
        assert.doesNotMatch(refused.error.message, new RegExp(escapeRegExp(linked)));
        assert.doesNotMatch(refused.error.message, new RegExp(escapeRegExp(moved)));
        assert.doesNotMatch(refused.error.message, /\/Users\/|\/var\/|\/private\//);
        assert.deepEqual(refused.error.paths ?? [], ['<external worktree root>']);
      }
    } finally {
      try {
        git(root, 'worktree', 'remove', '--force', moved);
      } catch {
        fs.rmSync(moved, { recursive: true, force: true });
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses staged-candidate recovery when only a file mode drifted', async () => {
    const root = createRepo();
    try {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      await crashGuardProcess(root, true);
      fs.chmodSync(path.join(root, 'tracked.txt'), 0o755);

      const recovered = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(recovered.kind, 'error');
      if (recovered.kind === 'error') {
        assert.equal(recovered.error.code, 'VERIFY_WORKSPACE_STALE_LOCK');
        assert.match(recovered.error.message, /tracked\.txt/);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('treats a lock with an invalid startedAt as unreadable instead of a forever-live owner', () => {
    withRepo((root) => {
      fs.writeFileSync(
        lockPath(root),
        JSON.stringify({
          kind: 'workspace-guard-v1',
          pid: process.pid,
          root,
          checkpointId: '11111111-1111-4111-8111-111111111111',
          phase: 'ready',
          mode: 'workspace',
          host: os.hostname(),
          startedAt: 'not-a-date',
        })
      );
      const result = acquireWorkspaceGuard(root, { signalHandlers: false });
      assert.equal(result.kind, 'error');
      if (result.kind === 'error') {
        assert.equal(result.error.code, 'VERIFY_WORKSPACE_LOCKED');
        assert.match(result.error.message, /unreadable or incomplete/);
        assert.match(
          result.error.message,
          /rm -f "\$\(git rev-parse --git-dir\)\/gennady-workspace-guard\.lock"/
        );
        assert.doesNotMatch(result.error.message, /wait for it to finish/);
      }
    });
  });

  it('rejects a lock whose checkpointId would escape the checkpoint root', () => {
    withRepo((root) => {
      fs.writeFileSync(
        lockPath(root),
        JSON.stringify({
          kind: 'workspace-guard-v1',
          pid: 999_999_999,
          root,
          checkpointId: '../../etc',
          phase: 'ready',
          mode: 'workspace',
          host: os.hostname(),
          startedAt: new Date().toISOString(),
        })
      );
      const result = acquireWorkspaceGuard(root, { signalHandlers: false });
      assert.equal(result.kind, 'error');
      if (result.kind === 'error') {
        assert.equal(result.error.code, 'VERIFY_WORKSPACE_LOCKED');
        assert.match(result.error.message, /unreadable or incomplete/);
        assert.doesNotMatch(result.error.message, /rm -rf/);
        assert.doesNotMatch(result.error.message, /\.\.\//);
      }
    });
  });

  it('reports a typed lock error when a foreign pid cannot be probed instead of waiting forever', () => {
    withRepo((root) => {
      fs.writeFileSync(
        lockPath(root),
        JSON.stringify({
          kind: 'workspace-guard-v1',
          pid: process.pid,
          root,
          checkpointId: '22222222-2222-4222-8222-222222222222',
          phase: 'ready',
          mode: 'workspace',
          host: os.hostname(),
          startedAt: new Date().toISOString(),
        })
      );
      const result = acquireWorkspaceGuard(root, {
        signalHandlers: false,
        processStartedAtMs: () => null,
      });
      assert.equal(result.kind, 'error');
      if (result.kind === 'error') {
        assert.equal(result.error.code, 'VERIFY_WORKSPACE_LOCKED');
        assert.match(result.error.message, /cannot read that process start time/);
        assert.match(
          result.error.message,
          /rm -f "\$\(git rev-parse --git-dir\)\/gennady-workspace-guard\.lock"/
        );
      }
    });
  });

  it('renders a copyable linked-worktree cleanup and never leaks its host git dir', () => {
    withRepo((root) => {
      const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-guard-linked-gitdir-'));
      fs.rmSync(linked, { recursive: true, force: true });
      try {
        git(root, 'worktree', 'add', '-q', '-b', 'linked-gitdir', linked);
        const opened = acquireWorkspaceGuard(linked, { signalHandlers: false });
        assert.equal(opened.kind, 'guard');
        const linkedGitDir = gitDir(linked);
        assert.notEqual(path.resolve(linkedGitDir), path.resolve(path.join(root, '.git')));
        const linkedLock = path.join(linkedGitDir, 'gennady-workspace-guard.lock');
        const payload = JSON.parse(fs.readFileSync(linkedLock, 'utf-8')) as Record<string, unknown>;
        fs.writeFileSync(linkedLock, JSON.stringify({ ...payload, pid: 999_999_999 }));
        const checkpoints = path.join(linkedGitDir, 'gennady-workspace-checkpoints');
        for (const id of fs.readdirSync(checkpoints)) {
          fs.rmSync(path.join(checkpoints, id, 'manifest.json'), { force: true });
        }

        const refused = acquireWorkspaceGuard(linked, { signalHandlers: false });
        assert.equal(refused.kind, 'error');
        if (refused.kind === 'error') {
          assert.equal(refused.error.code, 'VERIFY_WORKSPACE_RESTORE_FAILED');
          assert.match(refused.error.message, /<git-dir>\/gennady-workspace-guard\.lock/);
          assert.match(
            refused.error.message,
            /rm -f "\$\(git rev-parse --git-dir\)\/gennady-workspace-guard\.lock"/
          );
          assert.match(
            refused.error.message,
            /rm -rf "\$\(git rev-parse --git-dir\)\/gennady-workspace-checkpoints\//
          );
          assert.doesNotMatch(refused.error.message, new RegExp(escapeRegExp(root)));
          assert.doesNotMatch(refused.error.message, new RegExp(escapeRegExp(linkedGitDir)));
          assert.doesNotMatch(refused.error.message, /\/var\/|\/private\//);
          assert.doesNotMatch(refused.error.message, /<external>/);
        }
        assert.equal(fs.existsSync(linkedLock), true);
      } finally {
        try {
          git(root, 'worktree', 'remove', '--force', linked);
        } catch {
          fs.rmSync(linked, { recursive: true, force: true });
        }
      }
    });
  });

  it('preserves the published claim when another recovery owns the directory lock', async () => {
    if (!['darwin', 'linux'].includes(process.platform) || !fs.existsSync('/usr/bin/perl')) return;
    const root = createRepo();
    try {
      await crashGuardProcess(root, false);
      const before = fs.readFileSync(lockPath(root));
      const fd = fs.openSync(path.dirname(lockPath(root)), 'r');
      try {
        execFileSync('/usr/bin/perl', ['-T', '-e', 'flock(STDIN, 6) or exit 1'], {
          stdio: [fd, 'ignore', 'pipe'],
        });
        const { child, result } = await acquireChild(root);
        try {
          assert.equal(result.kind, 'error');
          assert.equal(result.code, 'VERIFY_WORKSPACE_LOCKED');
          assert.deepEqual(fs.readFileSync(lockPath(root)), before);
        } finally {
          child.kill('SIGKILL');
        }
      } finally {
        fs.closeSync(fd);
      }
      const { child, result } = await acquireChild(root);
      try {
        assert.equal(result.kind, 'guard');
      } finally {
        child.kill('SIGKILL');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('serializes two concurrent recoveries of one stale lock to exactly one owner', async () => {
    const root = createRepo();
    try {
      await crashGuardProcess(root, false);
      const first = await Promise.all([acquireChild(root), acquireChild(root)]);
      try {
        const outcomes = first.map(({ result }) => result.kind).sort();
        assert.deepEqual(outcomes, ['error', 'guard'], 'exactly one recovery may own the lock');
        const loser = first.find(({ result }) => result.kind === 'error');
        assert.equal(loser?.result.code, 'VERIFY_WORKSPACE_LOCKED');
      } finally {
        for (const { child } of first) child.kill('SIGKILL');
      }
      const claims = fs
        .readdirSync(path.dirname(lockPath(root)))
        .filter((name) => name.startsWith('gennady-workspace-guard.lock.recovery-'));
      assert.deepEqual(claims, []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
