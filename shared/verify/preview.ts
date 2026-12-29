// @file: Platform-independent preview requests and exclusive presentation.
// @spec: CLI-SDD-STATE
// @consumers: preview, platform adapters
import { mkdirSync, rmdirSync } from 'node:fs';
/** @purpose Parse a diagnostic request. No diagnostic option may fall through to a rebuild.
 * @param args Tokens after project-supplied identity and path.
 * @returns A single preview operation.
 */
export function previewOptions(args: string[]) {
  if (!args.length || (args.length === 1 && args[0] === '--replace'))
    return { mode: 'launch' as const, replace: !!args.length };
  if (args.length === 1 && (args[0] === '--status' || args[0] === '--inspect'))
    return { mode: args[0] };
  if (
    (args.length === 4 || (args.length === 5 && args[4] === '--measure')) &&
    args[0] === '--check' &&
    args[2] === '--expect' &&
    args[1]?.trim() &&
    args[3]?.trim() &&
    args[1] !== args[3]
  )
    return {
      mode: '--check' as const,
      action: args[1],
      expected: args[3],
      measure: args.length === 5,
    };
  throw Error(
    'Use --status, --inspect or --check "visible label" --expect "new visible label" [--measure]. Use --replace only when switching previews.'
  );
}

type App = { pid: number; path: string; started?: number; binary?: string };
type PreviewHost = {
  active: () => App[];
  launch: (previous?: App) => boolean;
  launched?: (app: App, previous?: App) => void;
  allowSwitch?: (app: App) => boolean;
};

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
    if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? ''))
      return {
        status: 'FAILED',
        reason:
          'Preview needs permission for the user cache and graphical session. Request permission for this command before building.',
        expected,
      };
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return { status: 'WAITING', reason: 'Another preview launch owns the slot', expected };
  }
  try {
    const before = [...host.active()];
    if (
      before.length > 1 ||
      before.some((app) => app.path !== expected && !host.allowSwitch?.(app))
    )
      return {
        status: 'WAITING',
        reason: 'Close the other installation before resuming preview',
        active: before,
        expected,
      };
    if (!host.launch(before[0]))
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
    host.launched?.(after[0]!, before[0]);
    return { status: 'RUNNING', ...after[0]! };
  } finally {
    rmdirSync(lock);
  }
}
