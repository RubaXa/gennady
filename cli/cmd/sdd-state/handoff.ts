// @file: Check the exact feature revision independently of the local commit hook.
// @spec: CLI-SDD-STATE
// @consumers: sdd-state --handoff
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
  verify();
  clean();
  return {
    status: 'VERIFIED',
    scope: 'technical checks only',
    acceptance: 'PENDING',
    branch,
    head,
    next: 'Open the MR when authorized. Offer Install demo / Later interactively. Await acceptance.',
  };
}
