// @file: Task boundary against a pinned revision and operator-approved manifest.
// @spec: CLI-SDD-STATE
// @consumers: sdd-state/index.ts
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';

import { join } from 'node:path';
type Manifest = { contract?: string[]; base: string; files: Record<string, [number, number][]> };

/**
 * @purpose Check prerequisites or detect edits outside the agreed task, without granting approval.
 * @param root Project root
 * @param args Mode and pinned manifest
 * @returns Machine-readable result for the caller
 */
export function checkScope(root: string, args: string[]) {
  const git = (...argv: string[]) =>
    execFileSync('git', argv, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
  const stop = (reason: string, paths: string[] = []) => ({ status: 'STOP', reason, paths });
  try {
    const [mode, file, digest] = args;
    if (args.length !== 3 || !['--start', '--contract', '--scope'].includes(mode))
      return stop('USAGE');
    const bytes = readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== digest)
      return stop('MANIFEST_CHANGED');
    const { base, files, contract } = JSON.parse(bytes.toString()) as Manifest;
    if (
      !/^[a-f0-9]{40}$/.test(base) ||
      !files ||
      typeof files !== 'object' ||
      Array.isArray(files) ||
      !Object.keys(files).length
    )
      return stop('INVALID_SCOPE');
    for (const spans of Object.values(files)) {
      if (
        !Array.isArray(spans) ||
        !spans.every(
          (pair) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            pair.every(Number.isSafeInteger) &&
            pair[0] >= 1 &&
            pair[1] >= pair[0]
        )
      )
        return stop('INVALID_SCOPE');
    }
    if (git('rev-parse', '--show-toplevel').trim() !== root) return stop('USE_PROJECT_ROOT');
    if (mode === '--start' && git('rev-parse', 'HEAD').trim() !== base)
      return stop('WRONG_BASE', [base]);
    if (mode === '--contract' && !contract) return stop('NO_CONTRACT');
    if (mode !== '--start') git('merge-base', '--is-ancestor', base, 'HEAD');
    const changes = new Set(
      [
        ...git('diff', '--no-renames', '--name-only', '-z', base, '--').split('\0'),
        ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0'),
      ].filter(Boolean)
    );
    if (mode === '--start')
      return changes.size
        ? stop('DIRTY_START', [...changes])
        : { status: 'READY_FOR_ANALYSIS', base };
    const blocked: string[] = [];
    for (const path of changes) {
      if (!Object.hasOwn(files, path)) {
        blocked.push(path);
        continue;
      }
      const ranges = files[path];
      if (!ranges.length) continue;
      const patch = git(
        '--literal-pathspecs',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '-U0',
        base,
        '--',
        path
      );
      const hunks = [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)];
      if (!hunks.length || /^(old mode|deleted file mode|new file mode) /m.test(patch)) {
        blocked.push(path);
        continue;
      }
      for (const hunk of hunks) {
        const start = Number(hunk[1]),
          count = Number(hunk[2] ?? 1);
        if (
          ranges.some(([a, b]) =>
            count === 0 ? start >= a && start < b : start <= b && start + count > a
          )
        )
          blocked.push(path + '@' + start);
      }
    }
    if (blocked.length) return stop('OUT_OF_SCOPE', blocked);
    if (contract !== undefined) {
      if (
        !Array.isArray(contract) ||
        !contract.length ||
        !contract.every((path) => typeof path === 'string' && Object.hasOwn(files, path))
      )
        return stop('INVALID_CONTRACT');
      const missing = contract.filter(
        (path) =>
          !changes.has(path) ||
          !existsSync(join(root, path)) ||
          !lstatSync(join(root, path)).isFile()
      );
      if (missing.length) return stop('CONTRACT_REQUIRED', missing);
      const receipt = join(
        git('rev-parse', '--absolute-git-dir').trim(),
        'gennady-contract-' + digest
      );
      const hash = createHash('sha256').update(digest);
      for (const path of contract)
        hash.update(
          createHash('sha256')
            .update(readFileSync(join(root, path)))
            .digest()
        );
      const fingerprint = hash.digest('hex');
      if (mode === '--contract') {
        const early = [...changes].filter((path) => !contract.includes(path));
        if (early.length) return stop('IMPLEMENTATION_BEFORE_CONTRACT', early);
        if (!existsSync(receipt)) writeFileSync(receipt, fingerprint, { flag: 'wx', mode: 0o600 });
      }
      if (!existsSync(receipt)) return stop('CONTRACT_NOT_RECORDED');
      if (readFileSync(receipt, 'utf8') !== fingerprint) return stop('CONTRACT_CHANGED');
      if (mode === '--contract') return { status: 'CONTRACT_RECORDED', fingerprint };
    }
    return { status: 'WITHIN_SCOPE', base, changed: changes.size };
  } catch {
    return stop('CHECK_UNAVAILABLE');
  }
}
