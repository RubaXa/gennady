// @file: Avoid needless local package renames before changing a consumer checkout.
// @spec: CLI-SDD-STATE
// @consumers: sdd-state --package-update
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

/** @purpose Compare an explicitly supplied package with the locked local archive. Never grants verification.
 * @param root Consumer checkout.
 * @param candidate Local package archive supplied by its maintainer.
 * @returns Whether a package change is necessary, without changing the working tree.
 */
export function packageUpdate(root: string, candidate: string) {
  const base = realpathSync(root);
  const regular = (file: string) => {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size === 0 || stat.size > 128 * 1024 * 1024)
      throw Error('Expected a bounded regular file');
    return file;
  };
  const local = (rel: string) => {
    const file = regular(resolve(base, rel));
    if (realpathSync(file) !== file) throw Error('Unexpected link in package inputs');
    return file;
  };
  const manifest = (name: string) => JSON.parse(readFileSync(local(name), 'utf8'));
  const ref = manifest('package.json').devDependencies?.gennady;
  const lock = manifest('package-lock.json').packages;
  const entry = lock?.['node_modules/gennady'];
  if (
    typeof ref !== 'string' ||
    !/^file:(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)+[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.tgz$/.test(ref) ||
    lock?.['']?.devDependencies?.gennady !== ref ||
    entry?.resolved !== ref
  )
    throw Error('Expected a consistent locked local Gennady package');
  const archive = readFileSync(local(ref.slice(5)));
  const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64');
  if (integrity !== entry.integrity) throw Error('Locked archive integrity mismatch');
  const bytes = readFileSync(regular(resolve(base, candidate)));
  return { status: archive.equals(bytes) ? 'UNCHANGED' : 'UPDATE_REQUIRED', ref, integrity };
}
