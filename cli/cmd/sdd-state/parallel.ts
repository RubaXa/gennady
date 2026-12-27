// @file: Read-only collision analysis for concurrent feature worktrees.
// @spec: CLI-SDD-STATE
// @consumers: sdd-state
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function git(root: string, ...args: string[]) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_INDEX_FILE: undefined,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_OPTIONAL_LOCKS: '0',
    },
  });
}

function changes(root: string, base: string) {
  const patch = git(
    root,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '-U0',
    base,
    '--',
    '*.md'
  );
  const ids = new Set(
    [...patch.matchAll(/^\+\s*(?:#{1,6}\s+|[-*]\s+|\|\s*)?[*`]*([A-Z][A-Z0-9-]*-DL-\d+)\b/gm)].map(
      (m) => m[1]!
    )
  );
  // Feature decisions may be declared inline in Approval #1, with no standalone heading.
  // Ignore incidental references to old decisions elsewhere on the requirement line.
  for (const line of patch.split('\n')) {
    if (!/^\+[-* ]*\**Operator decision\s*:/i.test(line)) continue;
    const declared = line.match(/(?:дельта|delta)\s+[*`]*([A-Z][A-Z0-9-]*-DL-\d+)\b/iu);
    if (declared) ids.add(declared[1]!.toUpperCase());
  }
  const paths = git(root, 'diff', '--name-only', '--no-renames', '-z', base, '--', '*.md')
    .split('\0')
    .filter(Boolean);
  return { ids, paths };
}

function conflict(left: string, right: string, base: string, file: string) {
  // Compare the three texts only. No merge driver, staging or checkout in either tree.
  const dir = mkdtempSync(join(tmpdir(), 'sdd-compare-'));
  try {
    for (const root of [left, right]) {
      const input = join(root, file);
      if (!lstatSync(input, { throwIfNoEntry: false })?.isFile() || realpathSync(input) !== input)
        return true;
    }
    const path = join(dir, 'base');
    const original = spawnSync('git', ['-C', left, 'show', base + ':' + file], {
      maxBuffer: 8 * 1024 * 1024,
    });
    if (original.status !== 0) return true;
    writeFileSync(path, original.stdout);
    const result = spawnSync(
      'git',
      ['merge-file', '-p', join(left, file), path, join(right, file)],
      { stdio: 'ignore' }
    );
    return result.status !== 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** @purpose Compare outstanding Markdown changes against their actual shared ancestor.
 * @param root Root of the current linked checkout.
 * @param baseRef Shared integration ref, normally origin/main.
 * @returns Peer ownership, duplicate decisions and conflicting documents.
 */
export function parallelChanges(root: string, baseRef: string) {
  const here = realpathSync(root);
  const tip = git(here, 'rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}').trim();
  const peers = [];
  const ownBase = git(here, 'merge-base', tip, 'HEAD').trim();
  const mine = changes(here, ownBase);
  for (const record of git(here, 'worktree', 'list', '--porcelain', '-z').split('\0\0')) {
    const fields = record.split('\0');
    const dir = fields[0]?.slice('worktree '.length);
    const branch = fields.find((x) => x.startsWith('branch refs/heads/'))?.slice(18);
    if (
      !dir ||
      !branch ||
      /^(?:eval|experiment)\//.test(branch) ||
      branch === 'main' ||
      branch === 'master' ||
      fields.some((x) => x.startsWith('prunable')) ||
      realpathSync(dir) === here
    )
      continue;
    if (
      git(dir, 'rev-list', '--count', tip + '..HEAD').trim() === '0' &&
      !git(dir, 'diff', '--name-only', 'HEAD', '--', '*.md').trim()
    )
      continue;
    const base = git(here, 'merge-base', '--octopus', tip, 'HEAD', fields[1]!.slice(5)).trim();
    const peer = changes(dir, git(dir, 'merge-base', tip, 'HEAD').trim());
    if (!peer.paths.length) continue;

    const shared = mine.paths.filter((path) => peer.paths.includes(path));
    peers.push({
      branch,
      documents: peer.paths,
      decisionIds: [...peer.ids],
      duplicateIds: [...mine.ids].filter((id) => peer.ids.has(id)),
      conflicts: shared.filter((file) => conflict(here, dir, base, file)),
    });
  }
  return {
    status: peers.some((p) => p.duplicateIds.length || p.conflicts.length) ? 'COORDINATE' : 'CLEAR',
    peers,
  };
}
