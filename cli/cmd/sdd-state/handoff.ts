// @file: Check the exact feature revision independently of the local commit hook.
// @spec: CLI-SDD-STATE
// @consumers: sdd-state --handoff, sdd-verify
import { parse } from 'yaml';
import { inspectGroupReceipts, parseGroupReceipts } from '../../../shared/sdd/group-receipt.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { proveRepoFile, readProvenRepoFile } from '../../../shared/common/repo-file-identity.ts';

const bases = ['origin/main', 'origin/master', 'main', 'master'];
const config = 'gennady.yaml';

function repository(root: string) {
  return (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
}

function workingFile(root: string, file: string) {
  const proven = proveRepoFile(root, file);
  return proven.ok ? readProvenRepoFile(proven.identity) : proven;
}

function requiresSources(content: string) {
  return parse(content, { maxAliasCount: 10 })?.delivery?.receiptSources === true;
}

/**
 * @purpose Check a prospective feature diff without requiring a clean tree or running ready.
 * @param root Checkout including staged, unstaged and untracked candidate specs.
 * @param [base] Integration ref, defaulting to a remote main/master before a local one.
 * @returns All receipt defects. An empty list does not certify the revision for delivery.
 */
export function receiptSourceIssues(root: string, base?: string): string[] {
  if (base !== undefined && !bases.includes(base))
    throw new Error('Use the integration main or master ref.');
  const local = lstatSync(join(root, config), { throwIfNoEntry: false })
    ? workingFile(root, config)
    : undefined;
  if (local && !local.ok) return [config + ': ' + local.detail];
  const strict = local && requiresSources(local.content);
  const git = repository(root);
  const refs = lstatSync(join(root, '.git'), { throwIfNoEntry: false })
    ? git(
        'for-each-ref',
        '--format=%(refname)',
        'refs/heads/main',
        'refs/heads/master',
        'refs/remotes/origin/main',
        'refs/remotes/origin/master'
      ).split('\n')
    : [];
  const integration = (base ? [base] : bases)
    .map((name) => (name.startsWith('origin/') ? 'refs/remotes/' : 'refs/heads/') + name)
    .find((name) => refs.includes(name));
  if (!integration)
    return strict || base
      ? ['Cannot check receipt sources without a main or master integration ref.']
      : [];
  const head = git('rev-parse', 'HEAD');
  return collectSourceIssues(root, git('merge-base', head, integration), head, true, strict);
}

function collectSourceIssues(
  root: string,
  ancestor: string,
  head: string,
  working = false,
  strict = false
): string[] {
  const git = repository(root);
  const read = (ref: string, file: string) =>
    git('--literal-pathspecs', 'ls-tree', '--name-only', '-z', ref, '--', file)
      ? git('show', ref + ':' + file)
      : '';
  if (
    !strict &&
    !requiresSources(read(ancestor, config)) &&
    (working || !requiresSources(read(head, config)))
  )
    return [];
  const files = git(
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    '--diff-filter=AM',
    ancestor,
    ...(working ? [] : [head]),
    '--',
    '*.spec.md'
  );
  const untracked = working
    ? git('ls-files', '--others', '--exclude-standard', '-z', '--', '*.spec.md')
    : '';
  const issues: string[] = [];
  const reachable = new Map<string, boolean>();
  for (const file of new Set((files + untracked).split('\0').filter(Boolean))) {
    const prior = read(ancestor, file);
    const current = working
      ? workingFile(root, file)
      : { ok: true as const, content: git('show', head + ':' + file) };
    if (!current.ok) {
      issues.push(file + ': ' + current.detail);
      continue;
    }
    for (const kind of ['audit', 'review'] as const) {
      const old = parseGroupReceipts(prior, kind);
      const next = inspectGroupReceipts(current.content, kind);
      const prefix = file + ' (' + kind + '): ';
      for (const issue of next.issues) issues.push(prefix + issue);
      for (const receipt of next.receipts) {
        if (old.ok && old.receipts.some((r) => JSON.stringify(r) === JSON.stringify(receipt)))
          continue;
        const { gitRef } = receipt;
        if (!receipt.conclusion)
          issues.push(
            prefix +
              'Missing independent ' +
              kind +
              ' conclusion. Record the reviewer tuple with --content-file.'
          );
        else if (receipt.group !== file)
          issues.push(prefix + 'Reviewer group differs from the spec path.');
        else if (gitRef.length !== head.length || !/^[a-f0-9]+$/.test(gitRef))
          issues.push(prefix + 'Expected a full commit SHA.');
        else {
          if (!reachable.has(gitRef)) {
            const result = spawnSync('git', ['merge-base', '--is-ancestor', gitRef, head], {
              cwd: root,
            });
            reachable.set(gitRef, result.status === 0);
          }
          if (!reachable.get(gitRef))
            issues.push(prefix + gitRef + ' is not a proven ancestor of HEAD.');
        }
      }
    }
  }
  return issues;
}

/** @purpose Reuse incremental verification only for a clean product branch.
 * @param root Feature checkout.
 * @param base Integration ref used to identify feature-owned changes.
 * @param [verify] Normal verification entry point, injectable for isolated tests.
 * @returns Exact revision and the next operator-visible action.
 */
export function handoff(root: string, base: string, verify?: () => unknown) {
  const git = repository(root);
  if (!bases.includes(base)) throw new Error('Use the integration main or master ref.');
  const branch = git('branch', '--show-current');
  if (!branch || ['main', 'master'].includes(branch))
    throw new Error('Use a dedicated feature branch.');
  const head = git('rev-parse', 'HEAD');
  const integration = git('rev-parse', '--verify', base + '^{commit}');
  const ancestor = git('merge-base', '--all', head, integration);
  if (!ancestor || ancestor.includes('\n')) throw Error('Expected a single integration ancestor.');
  if (ancestor === head) throw new Error('No feature commit to present.');
  const clean = () => {
    if (
      git('status', '--porcelain') ||
      git('rev-parse', 'HEAD') !== head ||
      git('branch', '--show-current') !== branch ||
      git('rev-parse', '--verify', base + '^{commit}') !== integration
    )
      throw new Error('Feature revision changed or uncommitted work remains.');
  };
  clean();
  const protectedPaths = git(
    'diff',
    '--no-renames',
    '--name-only',
    ancestor,
    head,
    '--',
    '.claude/skills',
    '.agents/skills',
    '.codex/skills',
    'ai/skills',
    'ai/directives',
    'vendor/gennady'
  );
  if (protectedPaths)
    throw new Error(
      'Tooling change in product task. Route to Gennady maintainer: ' + protectedPaths
    );
  const issues = collectSourceIssues(root, ancestor, head);
  if (issues.length) throw new Error(issues.join('\n'));
  if (verify) verify();
  else {
    const entry = process.argv[1]!;
    // Source CLI runs with the TypeScript loader. Never forward test/debug flags.
    const at = entry.endsWith('.ts') ? process.execArgv.indexOf('--import') : -1;
    const loader = at < 0 ? [] : process.execArgv.slice(at, at + 2);
    execFileSync(
      process.execPath,
      [...loader, entry, 'verify', '--phase', 'ready', '--incremental'],
      {
        cwd: root,
        stdio: ['ignore', 2, 2],
        env: { ...process.env, GENNADY_INTERNAL_HANDOFF_RANGE: ancestor + '..' + head },
      }
    );
  }
  clean();
  return {
    status: 'VERIFIED',
    scope: 'technical checks only',
    acceptance: 'PENDING',
    complete: false,
    action: {
      type: 'AskUserQuestion',
      revision: head,
      prompt: 'Установить проверенный черновик для приёмки?',
      options: ['Установить и запустить', 'Отложить'],
      afterLaunch:
        'Show real steps and expected outcomes, then ask Принять / Есть замечания. Feedback reopens work. Never infer acceptance or merge permission.',
    },
    branch,
    head,
    next: 'Offer the demo now, even if MR publication is pending. Do not close on a technical verdict.',
  };
}
