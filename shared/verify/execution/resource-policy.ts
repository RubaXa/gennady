// @file: Per-project admission of macOS builds across linked worktrees.
// @spec: CLI-VERIFY
// @consumers: verify, sdd-state
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

const scope = new AsyncLocalStorage<NodeJS.ProcessEnv>();
/** @purpose Get limits for children without mutating other concurrent plans. */
export function buildEnvironment() {
  return scope.getStore() ?? {};
}

/** @purpose Read the opt-in resource policy for a checkout.
 * @param root Worktree containing gennady.yaml.
 * @returns Validated scheduling limits or undefined for unmanaged projects.
 */
export function resourcePolicy(root: string) {
  const file = join(root, 'gennady.yaml');
  if (process.platform !== 'darwin' || !fs.existsSync(file)) return;
  const data = fs.readFileSync(file, 'utf8');
  if (!data.includes('buildResources')) return;
  const policy = parse(data, { maxAliasCount: 10 })?.delivery?.buildResources;
  if (!policy) return;
  const { bytes, slots, jobs, reserve } = policy;
  if (
    ![bytes, slots, jobs, reserve].every((x) => Number.isSafeInteger(x) && x > 0) ||
    slots > 16 ||
    jobs > 64 ||
    reserve * slots >= bytes
  )
    throw Error('Invalid delivery.buildResources: check bytes, slots, jobs and reserve per build');
  return {
    bytes: Number(bytes),
    slots: Number(slots),
    jobs: Number(jobs),
    reserve: Number(reserve),
  };
}

function wait(fd: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    // macOS lockf retries in userspace. Block in the kernel on the inherited open description.
    const child = spawn('/usr/bin/perl', ['-T', '-e', 'flock(STDIN, 2) or die $!'], {
      stdio: [fd, 'ignore', 'pipe'],
      timeout: 1800000,
      signal,
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(Error('Build slot unavailable. Check running builds.'))
    );
  });
}

// The open description, not a PID file, owns the lock. The kernel releases it on exit.
function slotFile(common: string, slots: number) {
  const open = (slot: number) =>
    fs.openSync(
      join(common, 'gennady-build-' + slot + '.lock'),
      fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
      0o600
    );
  for (let slot = 0; slot < slots; slot++) {
    const fd = open(slot);
    const probe = spawnSync('/usr/bin/lockf', ['-t', '0', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd],
    });
    if (probe.status === 0) return { fd, locked: true };
    fs.closeSync(fd);
    if (probe.status !== 75) throw Error('Cannot check build slot');
  }
  return { fd: open(process.pid % slots), locked: false };
}

/** @purpose Keep each worker within a slot until all steps finish, including failures.
 * @param root Canonical checkout containing the plan.
 * @param run Local verification operation.
 * @param [signal] Cancels a pending reservation.
 * @returns The unchanged verification result.
 */
export async function withinBudget<T>(
  root: string,
  run: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const policy = resourcePolicy(root);
  if (!policy) return run();
  signal?.throwIfAborted();
  const hasGit = fs.existsSync(join(root, '.git'));
  const common = hasGit
    ? fs.realpathSync(
        execFileSync(
          'git',
          ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
          {
            encoding: 'utf8',
          }
        ).trim()
      )
    : join(root, '.tmp');
  if (!hasGit) {
    fs.mkdirSync(common, { recursive: true });
    if (fs.realpathSync(common) !== common) throw Error('Resource lock directory must be local');
  }
  const base = dirname(common);
  if (root !== base && !root.startsWith(base + '/'))
    throw Error('Budgeted builds need a worktree inside the project volume.');
  const { fd, locked } = slotFile(common, policy.slots);
  try {
    if (!locked) await wait(fd, signal);
    signal?.throwIfAborted();
    const volume = fs.statfsSync(base);
    const capacity = volume.blocks * volume.bsize;
    const free = volume.bavail * volume.bsize;
    const used =
      capacity <= policy.bytes
        ? capacity - free
        : Number(execFileSync('/usr/bin/du', ['-sk', base], { encoding: 'utf8' }).split('\t')[0]) *
          1024;
    const available = Math.min(free, policy.bytes - used);
    if (!Number.isFinite(available) || available < policy.reserve * policy.slots)
      throw Error(
        'Project build budget: ' +
          used +
          ' bytes in use, need ' +
          policy.reserve * policy.slots +
          ' bytes headroom. Release completed build caches first.'
      );
    const cargo = join(base, '.tmp/cargo-home');
    const env: NodeJS.ProcessEnv = {
      CARGO_BUILD_JOBS: String(policy.jobs),
      CARGO_INCREMENTAL: '0',
      CARGO_PROFILE_DEV_DEBUG: '0',
      CARGO_PROFILE_TEST_DEBUG: '0',
      NEXTEST_TEST_THREADS: String(policy.jobs),
      RAYON_NUM_THREADS: String(policy.jobs),
      SWIFTPM_MAXIMUM_PARALLELISM: String(policy.jobs),
    };
    if (!process.env.CARGO_HOME && fs.existsSync(cargo)) env.CARGO_HOME = fs.realpathSync(cargo);
    return await scope.run(env, run);
  } finally {
    fs.closeSync(fd);
  }
}
