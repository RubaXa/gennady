// @file: Bounded local workspace check for agents before task selection.
// @spec: CLI-VERIFY
// @consumers: verify --action local:workspace
import { execFileSync } from 'node:child_process';
import { realpathSync, accessSync, constants } from 'node:fs';
import { basename } from 'node:path';

/** @purpose Replace shell pipelines for current workspace identity, status and last commit.
 * @param root Canonical project directory.
 * @returns Project identity and changed paths only. No remote URLs or file contents.
 */
export function workspaceObservation(root: string) {
  function git(...args: string[]) {
    return execFileSync(
      'git',
      [
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        ...args,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
        maxBuffer: 1024 * 1024,
      }
    );
  }
  if (
    process.env.GIT_DIR ||
    process.env.GIT_WORK_TREE ||
    process.env.GIT_INDEX_FILE ||
    realpathSync(git('rev-parse', '--show-toplevel').trim()) !== root
  )
    throw Error('Unexpected project root');
  const head = git('rev-parse', '--verify', 'HEAD').trim();
  const entries = git('status', '--porcelain', '--no-renames', '-z').split('\0').filter(Boolean);
  return {
    project: basename(root),
    head,
    changed: entries.length,
    firstPaths: entries.slice(0, 8),
    truncated: entries.length > 8,
  };
}

/** @purpose Check existing permissions for mandatory guard files before launching a project step.
 * @param root Canonical project root.
 * @param slots Whether the project also needs shared build slots.
 * @returns The first unavailable boundary without writing a probe file.
 */
export function guardBoundary(root: string, slots: boolean) {
  const paths = execFileSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel'],
    { cwd: root, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
  )
    .trimEnd()
    .split('\n');
  const [worktree, common, toplevel] = paths;
  if (
    paths.length !== 3 ||
    !worktree ||
    !common ||
    !toplevel ||
    realpathSync(toplevel) !== root ||
    process.env.GIT_DIR ||
    process.env.GIT_WORK_TREE ||
    process.env.GIT_INDEX_FILE
  )
    throw Error('Unexpected project root');
  for (const dir of slots ? [worktree, common] : [worktree]) {
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      return dir === worktree ? 'workspace-guard' : 'build-slots';
    }
  }
  return undefined;
}
