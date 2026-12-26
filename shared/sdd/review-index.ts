// @file: Single Git index inventory for checking reviewed file bytes.
// @spec: SHARED
// @consumers: delegation.ts
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * @purpose Match reviewed bytes against Git blob IDs, including partially staged edits and staged deletions.
 * @param root Canonical worktree root
 * @returns Reader confined to regular stage-zero files in this checkout
 */
export function stagedReader(root: string) {
  const entries = execFileSync('git', ['ls-files', '--stage', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const index = new Map<string, string>();
  for (const row of entries.split('\0')) {
    const match = /^100(?:644|755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/.exec(row);
    if (match) index.set(match[2]!, match[1]!);
  }
  return (path: string) => {
    const oid = index.get(path);
    if (!oid || !/^[-a-zA-Z0-9_./]+$/.test(path)) throw new Error('Expected staged regular file');
    const absolute = resolve(root, path);
    if (realpathSync(absolute) !== absolute || !lstatSync(absolute).isFile())
      throw new Error('Unsafe reviewed path');
    const bytes = readFileSync(absolute);
    const actual = createHash(oid.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + bytes.length + '\0')
      .update(bytes)
      .digest('hex');
    if (actual !== oid) throw new Error('Stage the reviewed bytes first: ' + path);
    return bytes.toString('utf8');
  };
}
