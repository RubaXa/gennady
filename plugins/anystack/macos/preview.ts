// @file: Exclusive preview handoff to a macOS project's native launch adapter.
// @spec: CLI-SDD-STATE
// @consumers: gennady preview
import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { diagnose, rememberLaunch, revision } from './diagnostics.ts';
import { localSDK } from '../../../shared/verify/execution/resource-policy.ts';
import { homedir } from 'node:os';

import { presentPreview, previewOptions } from '../../../shared/verify/preview.ts';
type App = { pid: number; path: string; started?: number; binary?: string };
/** @purpose Read the actual macOS application paths before building and after launch.
 * @param root Project root with a preview:local adapter.
 * @param id macOS application bundle identifier.
 * @param bundle Application path inside the project.
 * @param [replace] Explicit consent to switch from a sibling preview of the same project.
 * @param [operation] Optional read-only observation or explicit interaction.
 * @param [onReplaced] Observe a confirmed switch from another workspace.
 * @returns Handoff outcome from the native process check.
 */
export function preview(
  root: string,
  id: string,
  bundle: string,
  replace = false,
  operation = previewOptions([]),
  onReplaced?: (previous: string) => void
) {
  if (
    process.platform !== 'darwin' ||
    !/^[-A-Za-z0-9]+(?:\.[-A-Za-z0-9]+)+$/.test(id) ||
    !bundle.endsWith('.app')
  )
    throw new Error('Expected a macOS bundle identifier and .app path');
  const expected = resolve(realpathSync(root), bundle);
  if (!expected.startsWith(realpathSync(root) + '/'))
    throw new Error('Preview must be inside this checkout');
  const code = `import AppKit
import Foundation
let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "${id}").filter { !$0.isTerminated }
let result: [[String: Any]] = apps.map { ["pid": Int($0.processIdentifier), "binary": $0.executableURL?.path ?? "", "started": $0.launchDate?.timeIntervalSince1970 ?? 0, "path": $0.bundleURL?.resolvingSymlinksInPath().path ?? ""] }
print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))`;
  const active = (): App[] =>
    JSON.parse(
      execFileSync('/usr/bin/swift', ['-e', code], {
        cwd: root,
        encoding: 'utf8',
        timeout: 60000,
      })
    ).map((app: App) => {
      // Foundation collapses /private/var to /var. Compare physical locations in Node.
      if (!app.path) return app;
      try {
        return { ...app, path: realpathSync(app.path) };
      } catch {
        return app;
      }
    });
  if (operation.mode !== 'launch') return diagnose(root, id, expected, active, operation);
  const head = revision(root);
  return presentPreview(join(homedir(), 'Library', 'Caches', 'gennady-preview-' + id), expected, {
    active,
    launched: (app, previous) => {
      const same = head !== null && head === revision(root);
      rememberLaunch(id, app, same ? head : null);
      if (same && replace && previous?.path && previous.path !== expected)
        onReplaced?.(previous.path);
    },
    allowSwitch: (app) => {
      if (!replace || !app.path) return false;
      const entries = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
        cwd: root,
        encoding: 'utf8',
      }).split('\0');
      return entries.some(
        (entry) => entry.startsWith('worktree ') && resolve(entry.slice(9), bundle) === app.path
      );
    },
    launch: (previous) =>
      spawnSync('npm', ['run', 'preview:local'], {
        cwd: root,
        stdio: 'inherit',
        env: {
          ...process.env,
          ...localSDK(),
          GENNADY_PREVIEW_PREVIOUS: JSON.stringify(previous ?? null),
        },
      }).status === 0,
  });
}
