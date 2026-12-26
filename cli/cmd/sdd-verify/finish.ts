// @file: Explicit local commit after a successful batch and append-only run telemetry.
// @spec: CLI-SDD-VERIFY
// @consumers: index.ts
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withoutAttemptJournal } from '../../../shared/sdd/verify/sdd-attempt-journal.ts';
import type { SddProgress } from './progress.ts';

function git(...args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  }).trimEnd();
}

function ensure(ok: boolean, reason: string): void {
  if (!ok) throw new Error(reason);
}

/** @purpose Keep per-run diagnostics outside the worktree, without commands or ticket content. */
export function finishLog() {
  const dir = git('rev-parse', '--git-path', 'gennady/runs');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, randomUUID() + '.jsonl');
  const start = performance.now();
  const record = (
    event:
      | Parameters<SddProgress>[0]
      | { event: string; head?: string; processes?: number; sharedObservations?: number }
  ) => {
    appendFileSync(
      path,
      JSON.stringify({
        ...event,
        at: new Date().toISOString(),
        elapsedMs: Math.round(performance.now() - start),
      }) + '\n',
      { mode: 0o600, flag: 'a' }
    );
  };
  record({ event: 'PREFLIGHT' });
  process.stderr.write('[sdd-verify] log ' + path + '\n');
  return record;
}

/** @purpose Capture the staged candidate before Verify. Only new journal entries may be staged afterwards.
 * @param tasks Requested phase tickets.
 * @param message Explicit local commit message. */
export function prepareCommit(tasks: readonly string[], message: string) {
  const base = git('rev-parse', 'HEAD');
  const branch = git('symbolic-ref', 'HEAD');
  const index = git('write-tree');
  const clean = () =>
    git('status', '--porcelain=v1', '-uall')
      .split('\n')
      .every((line) => !line || line[1] === ' ');
  ensure(
    !git('rev-parse', '--show-prefix') && clean() && index !== git('rev-parse', 'HEAD^{tree}'),
    'STAGE_CHANGES_FIRST'
  );
  return (code: number, confirmed: number) => {
    ensure(code === 0 && confirmed === tasks.length && tasks.length > 0, 'INCOMPLETE');
    ensure(
      base === git('rev-parse', 'HEAD') &&
        branch === git('symbolic-ref', 'HEAD') &&
        index === git('write-tree'),
      'INDEX_CHANGED'
    );
    const paths = git('diff', '--name-only', '-z').split('\0').filter(Boolean);
    for (const file of paths) {
      ensure(tasks.includes(file) && file.endsWith('.md'), 'OTHER_EDITS');
      const old = execFileSync('git', ['show', ':' + file], { maxBuffer: 32 * 1024 * 1024 });
      const now = readFileSync(file);
      ensure(withoutAttemptJournal(old).equals(withoutAttemptJournal(now)), 'CONTENT_CHANGED');
      const diff = git(
        '--literal-pathspecs',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '-U0',
        '--',
        file
      );
      ensure(
        !diff.split('\n').some((line) => line.startsWith('-') && !line.startsWith('--- a/')),
        'HISTORY_CHANGED'
      );
    }
    if (paths.length) git('--literal-pathspecs', 'add', '-u', '--', ...paths);
    ensure(clean(), 'EXTRA_FILES');
    execFileSync('git', ['commit', '-m', message], { stdio: 'inherit' });
    const head = git('rev-parse', 'HEAD');
    ensure(head !== base && !git('status', '--porcelain'), 'CHECK_COMMIT');
    return head;
  };
}
