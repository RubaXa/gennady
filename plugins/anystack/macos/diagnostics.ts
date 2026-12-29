// @file: Tie one native interaction to the exact process started by preview.
// @spec: CLI-SDD-STATE
// @consumers: preview
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  renameSync,
  realpathSync,
  mkdirSync,
  appendFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { swiftPreviewProbe } from './preview-probe.ts';

import type { previewOptions } from '../../../shared/verify/preview.ts';
type App = { pid: number; path: string; started?: number; binary?: string };
type Identity = {
  pid: number;
  path: string;
  started: number;
  hash: string;
  revision: string | null;
};

/** @purpose Report fresh window frames, excluding the delay to the first frame from intervals.
 * @param times Window display timestamps in milliseconds relative to input.
 * @returns Descriptive timings or an explicit reason measurements are unavailable.
 */
export function frameStats(times: number[]) {
  if (
    times.length < 3 ||
    times.some((n, i) => !Number.isFinite(n) || n < 0 || (i > 0 && n <= times[i - 1]!))
  )
    return null;
  const gaps = times
    .slice(1)
    .map((n, i) => n - times[i]!)
    .sort((a, b) => a - b);
  return {
    samples: times.length,
    firstUpdateMs: times[0],
    p95Ms: gaps[Math.ceil(gaps.length * 0.95) - 1],
    maxMs: gaps.at(-1),
    source: 'window updates over 800ms, including pauses',
  };
}

/** @purpose Associate a clean Git revision when available. Unversioned runs stay unversioned.
 * @param root Checkout directory.
 * @returns Clean HEAD, otherwise null.
 */
export function revision(root: string) {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    return git('status', '--porcelain') ? null : git('rev-parse', 'HEAD');
  } catch {
    return null;
  }
}
function identity(app: App, head: string | null): Identity {
  if (
    !app.binary ||
    !app.started ||
    !realpathSync(app.binary).startsWith(app.path + '/Contents/MacOS/')
  )
    throw Error('Cannot identify the preview executable');
  return {
    pid: app.pid,
    path: app.path,
    started: app.started,
    hash: createHash('sha256').update(readFileSync(app.binary)).digest('hex'),
    revision: head,
  };
}
function location(id: string) {
  return join(homedir(), 'Library', 'Caches', 'gennady-previews', id);
}

/** @purpose Remember the launched image outside the checkout. Never store UI content.
 * @param id Validated bundle identifier.
 * @param app Native process confirmed after launch.
 * @param head Clean build revision if available.
 */
export function rememberLaunch(id: string, app: App, head: string | null) {
  const dir = location(id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, randomUUID());
  writeFileSync(tmp, JSON.stringify(identity(app, head)), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, join(dir, 'launch.json'));
}

/** @purpose Static path and PID alone cannot detect an overwritten executable or recycled PID.
 * @param recorded Last successful launch.
 * @param actual Current process and bytes at its path.
 * @returns Whether both describe the same preview.
 */
export function matchesLaunch(recorded: Identity, actual: Identity) {
  return (
    recorded.pid === actual.pid &&
    recorded.started === actual.started &&
    recorded.path === actual.path &&
    recorded.hash === actual.hash &&
    recorded.revision === actual.revision
  );
}

/** @purpose Observe the running preview without launching or stopping an application.
 * @param root Project root.
 * @param id Validated bundle identifier.
 * @param expected Canonical app bundle.
 * @param active Current process discovery.
 * @param options One explicit CLI operation.
 * @returns A bounded observation of this interaction, never overall product acceptance.
 */
export function diagnose(
  root: string,
  id: string,
  expected: string,
  active: () => App[],
  options: ReturnType<typeof previewOptions>
) {
  const started = Date.now();
  const dir = location(id);
  const snapshot = () => {
    const apps = active();
    if (apps.length !== 1 || apps[0]!.path !== expected)
      throw Error('Expected one running preview from this checkout. No build or switch performed.');
    return identity(apps[0]!, revision(root));
  };
  const app = snapshot();
  let launch: Identity;
  try {
    launch = JSON.parse(readFileSync(join(dir, 'launch.json'), 'utf8'));
  } catch {
    throw Error('No recorded preview. Use the project preview command once after consent.');
  }
  if (!matchesLaunch(launch, app))
    throw Error('Process, binary or revision changed. Confirm a fresh preview before testing.');
  if (options.mode === '--status') return { status: 'RUNNING', ...app };
  if (options.mode === 'launch') throw Error('A launch is not an observation.');
  const measure = options.mode === '--check' && options.measure;
  const result = JSON.parse(
    execFileSync(
      '/usr/bin/swift',
      [
        '-',
        String(app.pid),
        id,
        expected,
        options.action ?? '',
        options.expected ?? '',
        measure ? 'measure' : 'observe',
      ],
      { cwd: root, encoding: 'utf8', timeout: 45000, input: swiftPreviewProbe }
    )
  );
  if (!matchesLaunch(launch, snapshot()))
    throw Error('Preview changed during observation. Result discarded.');
  const { frames, ...out } = result;
  const timing = measure ? frameStats(frames ?? []) : undefined;
  if (measure && !timing && out.status === 'OBSERVED') {
    out.status = 'UNCONFIRMED';
    out.reason = 'Visible outcome observed, insufficient window updates to measure motion.';
  }
  const record = {
    mode: options.mode,
    at: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    pid: app.pid,
    revision: app.revision,
    hash: app.hash,
    status: out.status,
    timing,
  };
  appendFileSync(join(dir, 'observations.jsonl'), JSON.stringify(record) + '\n', { mode: 0o600 });
  return { ...out, ...record };
}
