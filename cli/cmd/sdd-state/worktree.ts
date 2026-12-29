// @file: Reuse dependencies when starting a parallel task.
// @spec: CLI-SDD-STATE
// @consumers: sdd-state
import { resourcePolicy } from '../../../shared/verify/execution/resource-policy.ts';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { parallelChanges } from './parallel.ts';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';

/** @purpose Query local Git metadata without switching branches. */
function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** @purpose Preserve existing entries, including broken symlinks. */
function present(file: string): boolean {
  return fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
}

/**
 * @purpose Explicit preparation only. Never install, overwrite, clean or switch a task.
 * @param basePath Clean main or master checkout providing warmed caches.
 * @param taskPath Fresh linked checkout created by the caller.
 * @returns Per-directory reuse or preservation decisions.
 */
export function prepareWorktree(basePath: string, taskPath: string): string[] {
  const base = fs.realpathSync(basePath),
    task = fs.realpathSync(taskPath);
  if (base === task || !['main', 'master'].includes(git(base, 'branch', '--show-current')))
    throw new Error('Run from main/master and supply a distinct task worktree.');
  const baseBranch = git(base, 'branch', '--show-current');
  const remote = git(
    base,
    'branch',
    '--list',
    '--remotes',
    '--format=%(objectname)',
    'origin/' + baseBranch
  );
  if (remote && remote !== git(base, 'rev-parse', 'HEAD')) {
    throw new Error(
      'Local base differs from origin/' +
        baseBranch +
        '. Check the current tip before preparing a task.'
    );
  }
  const common = (dir: string) =>
    fs.realpathSync(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const branch = git(task, 'branch', '--show-current');
  if (
    !branch ||
    ['main', 'master'].includes(branch) ||
    common(base) !== common(task) ||
    git(base, 'rev-parse', 'HEAD') !== git(task, 'rev-parse', 'HEAD')
  )
    throw new Error(
      'Expected a fresh task branch from this checkout. Check dependency changes with the owner.'
    );
  for (const dir of [base, task]) {
    if (
      fs.realpathSync(git(dir, 'rev-parse', '--show-toplevel')) !== dir ||
      git(dir, 'status', '--porcelain', '--untracked-files=normal')
    )
      throw new Error(
        'Prepare only clean checkout roots before editing. Existing files left intact.'
      );
  }
  const report: string[] = [];
  for (const file of [
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'Cargo.toml',
    'Cargo.lock',
    'rust-toolchain.toml',
    'Package.resolved',
    'composer.lock',
  ]) {
    const a = join(base, file),
      b = join(task, file);
    if (!present(a) && !present(b)) continue;
    if (
      !fs.lstatSync(a, { throwIfNoEntry: false })?.isFile() ||
      !fs.lstatSync(b, { throwIfNoEntry: false })?.isFile() ||
      !fs.readFileSync(a).equals(fs.readFileSync(b))
    )
      throw new Error(
        'Different dependency input: ' +
          file +
          '. Agree the dependency update before preparing this task.'
      );
  }
  const budget = resourcePolicy(base);
  const clones: string[] = [];
  for (const name of ['node_modules', 'vendor', '.tmp/cargo-home', 'target']) {
    const from = join(base, name),
      to = join(task, name);
    if (budget?.bytes !== undefined && name === 'target') {
      report.push('Budgeted build: private Rust output, no clone of the main target');
      continue;
    }
    if (!present(from)) {
      if (name === 'target' && present(join(base, 'Cargo.toml')))
        report.push('target absent: no compiled Rust cache available');
      continue;
    }
    if (present(to)) {
      report.push(name + ' already present, unchanged');
      continue;
    }
    if (!fs.lstatSync(from).isDirectory() || fs.realpathSync(from) !== from) continue;
    if (git(task, 'ls-files', '--', name)) continue;
    try {
      git(task, 'check-ignore', '-q', '--', name + '/');
    } catch {
      report.push(name + ' not ignored, unchanged');
      continue;
    }
    if (name === '.tmp/cargo-home') {
      const parent = join(task, '.tmp');
      if (present(parent) && !fs.lstatSync(parent).isDirectory())
        throw new Error('Unsafe .tmp path');
      if (!present(parent)) fs.mkdirSync(parent);
      fs.symlinkSync(from, to, 'dir');
      report.push(name + ' shared via symlink. Use CARGO_HOME=' + fs.realpathSync(from));
    } else if (
      name === 'target' &&
      (!fs.lstatSync(join(from, 'CACHEDIR.TAG'), { throwIfNoEntry: false })?.isFile() ||
        !fs
          .readFileSync(join(from, 'CACHEDIR.TAG'), 'utf8')
          .startsWith('Signature: 8a477f597d28d172789f06886806bc55'))
    ) {
      report.push('target unrecognized, unchanged');
    } else if (process.platform === 'darwin') {
      clones.push(name);
    } else {
      report.push(name + ' unchanged: isolated copy-on-write unavailable');
    }
  }
  // APFS shares data blocks, including writable native artifacts. No fallback to byte copying.
  if (clones.length) {
    const swift =
      'import Darwin\nfor i in stride(from: 1,to:CommandLine.arguments.count,by:2){if clonefile(CommandLine.arguments[i],CommandLine.arguments[i+1],UInt32(CLONE_NOFOLLOW)) != 0 {perror("clonefile");exit(1)}}';
    execFileSync(
      '/usr/bin/swift',
      ['-e', swift, ...clones.flatMap((name) => [join(base, name), join(task, name)])],
      { cwd: '/' }
    );
    report.push(...clones.map((name) => name + ' shared via copy-on-write'));
  }
  try {
    const active = parallelChanges(task, baseBranch);
    if (active.peers.length)
      report.push(
        JSON.stringify(active),
        'After staging shared documents compare again: gennady sdd-state --parallel ' + baseBranch
      );
  } catch {
    report.push('Peer comparison unavailable. Inspect shared documents before integration.');
  }
  return report;
}

/** @purpose Suggest a free checkout location without creating directories or touching caches.
 * @param root Base checkout.
 * @returns A location hint, never a mandatory project layout.
 */
export function suggestWorktree(root: string) {
  const base = fs.realpathSync(root);
  const local = join(base, '.tmp', 'worktrees');
  const external = join(homedir(), '.gennady', 'sdd-v2', basename(base));
  const probe = '.tmp/worktrees/task';
  let ignored = false;
  try {
    ignored =
      git(base, 'check-ignore', '--', probe) === probe &&
      ['.tmp', '.tmp/worktrees'].every((rel) => {
        const info = fs.lstatSync(join(base, rel), { throwIfNoEntry: false });
        return !info || info.isDirectory();
      });
  } catch {
    /* No ignore rule. Use the external suggestion. */
  }
  const parent = ignored ? local : external;
  let index = 1;
  while (present(join(parent, 'task-' + index))) index++;
  return {
    suggestedPath: join(parent, 'task-' + index),
    reason: ignored
      ? 'Project ignores task worktrees'
      : 'Keep the project free of nested checkouts',
    hint: 'Pick another unused path if preferred. Use task-local scratch for temporary files.',
  };
}
