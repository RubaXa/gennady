// @file: Opt-in macOS cleanup of ignored build caches after integration.
// @spec: CLI-SDD-STATE
// @consumers: local Git post-merge hook
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], {
    env: {
      ...process.env,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_PREFIX: undefined,
      GIT_COMMON_DIR: undefined,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15000,
  }).trimEnd();

function idle(task: string) {
  const scan = spawnSync('/usr/sbin/lsof', ['-nP', '-Fn'], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (scan.error || scan.status !== 0 || scan.stderr) return false;
  const files = scan.stdout;
  return (
    files.startsWith('p') &&
    !files.split('\n').some((line) => line === 'n' + task || line.startsWith('n' + task + '/'))
  );
}

function recognized(task: string, rel: string) {
  const p = join(task, rel);
  if (!fs.existsSync(p) || fs.realpathSync(p) !== p || !fs.statSync(p).isDirectory()) return false;
  const tag = join(p, 'CACHEDIR.TAG');
  if (
    !fs.lstatSync(tag, { throwIfNoEntry: false })?.isFile() ||
    !fs.readFileSync(tag, 'utf8').startsWith('Signature: 8a477f597d28d172789f06886806bc55')
  )
    return false;
  if (git(task, 'ls-files', '--', rel) || git(task, 'check-ignore', '--', rel + '/') !== rel + '/')
    return false;
  return fs.existsSync(
    join(p, rel.endsWith('target') ? '.rustc_info.json' : 'workspace-state.json')
  );
}

/** @purpose Only exact second parents of named merges qualify. Never infer completion from ancestry alone.
 * @param base Absolute primary checkout path.
 * @param [apply] Remove eligible caches only when requested by the local integration hook.
 * @param [only] Restrict a preview retry to the former checkout.
 * @returns Per-directory outcome, retaining uncertain and active resources.
 */
export function releaseMerged(base: string, apply = false, only?: string) {
  const result: { status: string; path?: string; task?: string; reason?: string }[] = [];
  if (
    process.platform !== 'darwin' ||
    fs.realpathSync(base) !== base ||
    git(base, 'branch', '--show-current') !== 'main' ||
    git(base, 'rev-parse', '--show-toplevel') !== base
  )
    return result;
  const dir = join(base, '.tmp/worktrees');
  if (!fs.existsSync(dir) || fs.realpathSync(dir) !== dir) return result;
  const outputs = new Set(['target']);
  for (const key of git(base, 'config', '--local', '--name-only', '--list').split('\n')) {
    if (key !== 'gennady.buildcache') continue;
    for (const rel of git(base, 'config', '--local', '--get-all', key).split('\n')) {
      if (/^(?:[a-zA-Z0-9_-]+\/)+(?:target|\.build)$|^\.tmp\/[a-zA-Z0-9_-]+-build$/.test(rel))
        outputs.add(rel);
    }
    break;
  }
  const merges = new Set(
    git(base, 'log', '--first-parent', '--merges', '-50', '--format=%P%x09%s', 'HEAD')
      .split('\n')
      .flatMap((line) => {
        const [parents, subject] = line.split('\t');
        const ids = parents.split(' ');
        return ids.length === 2 ? [ids[1] + ' ' + subject] : [];
      })
  );
  for (const entry of git(base, 'worktree', 'list', '--porcelain', '-z').split('\0\0')) {
    const [location, revision, ref, ...flags] = entry.split('\0');
    const task = location.slice(9);
    if (only && task !== only) continue;
    if (dirname(task) !== dir || !ref?.startsWith('branch refs/heads/') || flags.some(Boolean))
      continue;
    const branch = ref.slice('branch refs/heads/'.length);
    const head = revision.slice(5);
    if (!merges.has(head + " Merge branch '" + branch + "' into 'main'")) continue;
    try {
      const clean = () =>
        fs.realpathSync(task) === task &&
        git(task, 'rev-parse', '--show-toplevel') === task &&
        git(task, 'rev-parse', '--path-format=absolute', '--git-common-dir') ===
          join(base, '.git') &&
        git(task, 'branch', '--show-current') === branch &&
        git(task, 'rev-parse', 'HEAD') === head &&
        !git(task, 'status', '--porcelain', '--untracked-files=normal');
      if (![...outputs].some((rel) => fs.existsSync(join(task, rel))) || !clean()) continue;
      for (const rel of outputs) {
        if (!recognized(task, rel)) continue;
        const path = join(task, rel);
        if (!idle(task) || !clean() || !recognized(task, rel)) {
          result.push({ path, status: 'busy' });
          break;
        }
        if (apply) fs.rmSync(path, { recursive: true });
        result.push({ path, status: apply ? 'released' : 'eligible' });
      }
    } catch (error) {
      result.push({ task, status: 'retained', reason: String(error) });
    }
  }
  return result;
}
/** @purpose Retry only the previously active checkout under a locally enabled post-merge policy.
 * @param base Main checkout containing the new build.
 * @param artifact Relative path shared between both checkouts.
 * @param previous Confirmed canonical path to the replaced application.
 * @returns Released or retained cache records. Unconfigured projects do nothing.
 */
export function releaseAfterSwitch(base: string, artifact: string, previous: string) {
  const parent = join(base, '.tmp/worktrees');
  const name = relative(parent, previous).split('/')[0];
  if (!name || name === '..') return [];
  const task = join(parent, name);
  if (resolve(task, artifact) !== previous || !previous.startsWith(task + '/')) return [];
  const config = git(base, 'config', '--local', '--list', '-z').split('\0');
  if (
    !config.includes('hook.gennady-builds.event\npost-merge') ||
    !config.some(
      (entry) =>
        entry.startsWith('hook.gennady-builds.command\n') &&
        / sdd-state --release-merged$/.test(entry)
    ) ||
    config.some(
      (entry) =>
        entry.startsWith('hook.gennady-builds.enabled\n') &&
        entry !== 'hook.gennady-builds.enabled\ntrue'
    )
  )
    return [];
  return releaseMerged(base, true, task);
}

if (
  process.argv[1]?.endsWith('release-merged.ts') &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const base = process.cwd();
  if (process.argv[2] === '--after-merge' && process.argv[4] && process.argv[4] !== base)
    process.exit(0);
  const report = releaseMerged(
    base,
    process.argv[2] === '--after-merge' && process.argv[3] === '0'
  );
  if (report.length) console.error(JSON.stringify(report));
}
