// @file: Check the exact feature revision independently of the local commit hook.
// @spec: CLI-SDD-STATE
// @consumers: sdd-state --handoff
import { parse } from 'yaml';
import { parseGroupReceipts } from '../../../shared/sdd/group-receipt.ts';
import { execFileSync } from 'node:child_process';

/** @purpose Reuse incremental verification only for a clean product branch.
 * @param root Feature checkout.
 * @param base Integration ref used to identify feature-owned changes.
 * @param [verify] Normal verification entry point, injectable for isolated tests.
 * @returns Exact revision and the next operator-visible action.
 */
export function handoff(
  root: string,
  base: string,
  verify = () =>
    execFileSync(
      process.execPath,
      [process.argv[1]!, 'verify', '--phase', 'ready', '--incremental'],
      { cwd: root, stdio: ['ignore', 2, 2] }
    )
) {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  if (!/^(origin\/)?(main|master)$/.test(base))
    throw new Error('Use the integration main or master ref.');
  const branch = git('branch', '--show-current');
  if (!branch || ['main', 'master'].includes(branch))
    throw new Error('Use a dedicated feature branch.');
  const head = git('rev-parse', 'HEAD');
  const ancestor = git('merge-base', head, base);
  if (ancestor === head) throw new Error('No feature commit to present.');
  const clean = () => {
    if (
      git('status', '--porcelain') ||
      git('rev-parse', 'HEAD') !== head ||
      git('branch', '--show-current') !== branch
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
  const config = 'gennady.yaml';
  const strict = (ref: string) =>
    git('ls-tree', '--name-only', ref, '--', config) === config &&
    parse(git('show', ref + ':' + config), { maxAliasCount: 10 })?.delivery?.receiptSources ===
      true;
  if (strict(ancestor) || strict(head)) {
    const changed = git(
      'diff',
      '--no-renames',
      '--name-only',
      '-z',
      '--diff-filter=AM',
      ancestor,
      head,
      '--',
      '*.spec.md'
    );
    for (const file of changed.split('\0').filter(Boolean)) {
      const prior = git('ls-tree', '--name-only', '-z', ancestor, '--', file)
        ? git('show', ancestor + ':' + file)
        : '';
      const current = git('show', head + ':' + file);
      for (const kind of ['audit', 'review'] as const) {
        const old = parseGroupReceipts(prior, kind);
        const next = parseGroupReceipts(current, kind);
        if (!next.ok) throw Error(file + ': ' + next.issue);
        for (const receipt of next.receipts) {
          if (old.ok && old.receipts.some((r) => JSON.stringify(r) === JSON.stringify(receipt)))
            continue;
          if (
            !receipt.conclusion ||
            receipt.group !== file ||
            !/^(?:[\da-f]{40}|[\da-f]{64})$/.test(receipt.gitRef)
          )
            throw Error('Missing independent ' + kind + ' conclusion for ' + file);
          git('merge-base', '--is-ancestor', receipt.gitRef, head);
        }
      }
    }
  }
  verify();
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
