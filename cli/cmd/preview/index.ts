// @file: Exclusive preview handoff to a macOS project's native launch adapter.
// @spec: CLI-SDD-STATE
// @consumers: gennady preview
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

type App = { pid: number; path: string };
type PreviewHost = { active: () => App[]; launch: () => boolean };

/** @purpose Serialize presenters; a queued preview is never reported as launched.
 * @param lock Shared launch slot for one application identity.
 * @param expected Canonical application path in this checkout.
 * @param host Native process lookup and project launcher.
 * @returns Waiting, failed, or confirmed process identity.
 */
export function presentPreview(lock: string, expected: string, host: PreviewHost) {
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return { status: 'WAITING', reason: 'Another preview launch owns the slot', expected };
  }
  try {
    const before = [...host.active()];
    if (before.some((app) => app.path !== expected) || before.length > 1)
      return {
        status: 'WAITING',
        reason: 'Close the other installation before resuming preview',
        active: before,
        expected,
      };
    if (!host.launch())
      return { status: 'FAILED', reason: 'Project preview command failed', expected };
    const after = host.active();
    if (
      after.length !== 1 ||
      after[0]!.path !== expected ||
      before.some((a) => a.pid === after[0]!.pid)
    )
      return {
        status: 'FAILED',
        reason: 'Expected exactly one new process from this checkout',
        active: after,
        expected,
      };
    return { status: 'RUNNING', ...after[0]! };
  } finally {
    rmdirSync(lock);
  }
}

/** @purpose Read the actual macOS application paths before building and after launch.
 * @param root Project root with a preview:local adapter.
 * @param id macOS application bundle identifier.
 * @param bundle Application path inside the project.
 * @returns Handoff outcome from the native process check.
 */
export function preview(root: string, id: string, bundle: string) {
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
let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "${id}")
let result: [[String: Any]] = apps.map { ["pid": Int($0.processIdentifier), "path": $0.bundleURL?.resolvingSymlinksInPath().path ?? ""] }
print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))`;
  return presentPreview(join(homedir(), 'Library', 'Caches', 'gennady-preview-' + id), expected, {
    active: () =>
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
      }),
    launch: () =>
      spawnSync('npm', ['run', 'preview:local'], { cwd: root, stdio: 'inherit' }).status === 0,
  });
}
