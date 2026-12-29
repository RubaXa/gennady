// @file: Per-project admission of macOS builds across linked worktrees.
// @spec: CLI-VERIFY
// @consumers: verify, sdd-state
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

/** @purpose Keep the same SDK path for command-line, filtered and preview builds.
 * @returns A child environment overlay that preserves caller-selected SDKs.
 */
export function localSDK() {
  if (process.platform !== 'darwin' || process.env.SDKROOT || !fs.existsSync('/usr/bin/xcrun'))
    return {};
  const fields = ['SDKROOT', 'LIBRARY_PATH', 'CPATH', 'MANPATH'];
  const output = execFileSync(
    '/usr/bin/xcrun',
    ['/bin/sh', '-c', 'for key do /usr/bin/printenv "$key" || echo; done', 'sdk', ...fields],
    { encoding: 'utf8', timeout: 10000 }
  ).split('\n');
  const env: NodeJS.ProcessEnv = {};
  for (const [i, key] of fields.entries()) if (output[i]) env[key] = output[i];
  return env;
}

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
  const { bytes, slots, jobs, reserve, quickSteps = [] } = policy;
  if (
    ![slots, jobs, reserve].every((x) => Number.isSafeInteger(x) && x > 0) ||
    !Array.isArray(quickSteps) ||
    quickSteps.some((step: unknown) => typeof step !== 'string' || !step.trim()) ||
    (quickSteps.length > 0 && slots < 2) ||
    slots > 16 ||
    jobs > 64 ||
    (bytes !== undefined && (!Number.isSafeInteger(bytes) || reserve * slots >= bytes))
  )
    throw Error('Invalid delivery.buildResources: check bytes, slots, jobs and reserve per build');
  return {
    bytes: bytes === undefined ? undefined : Number(bytes),
    slots: Number(slots),
    quickSteps: quickSteps as string[],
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
      signal,
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(Error('Build slot unavailable. Check running builds.'))
    );
  });
}

// The open description, not a PID file, owns the lock. The kernel releases it on exit.
function openSlot(common: string, slot: number) {
  return fs.openSync(
    join(common, 'gennady-build-' + slot + '.lock'),
    fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
    0o600
  );
}
// A waiter observes every eligible descriptor. It never locks a slot merely
// because the process id happened to select it. One helper, no fork per retry.
function waitAny(fds: number[], signal?: AbortSignal): Promise<number> {
  if (fds.length === 1) return wait(fds[0], signal).then(() => fds[0]);
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(
      '/usr/bin/perl',
      [
        '-T',
        '-e',
        `
      use strict;
      use Fcntl qw(:flock);
      my @handles;
      for my $fd (3 .. ${fds.length + 2}) {
        open(my $handle, "<&=$fd") or die $!;
        push @handles, $handle;
      }
      while (1) {
        for my $i (0 .. $#handles) {
          if (flock($handles[$i], LOCK_EX | LOCK_NB)) { print $i; exit 0; }
          die $! unless $!{EWOULDBLOCK} or $!{EAGAIN};
        }
        select(undef, undef, undef, 0.05);
      }
    `,
      ],
      { stdio: ['ignore', 'pipe', 'ignore', ...fds], signal }
    );
    let result = '';
    child.stdout?.on('data', (chunk) => {
      result += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const fd = fds[Number(result)];
      if (code === 0 && /^\d+$/.test(result) && fd !== undefined) resolve(fd);
      else reject(Error('Build slot unavailable. Check running builds.'));
    });
  });
}

async function acquire(common: string, first: number, end: number, signal?: AbortSignal) {
  const candidates: number[] = [];
  let selected: number | undefined;
  try {
    for (let slot = first; slot < end; slot++) {
      const fd = openSlot(common, slot);
      candidates.push(fd);
      const probe = spawnSync('/usr/bin/lockf', ['-t', '0', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', fd],
      });
      if (probe.status === 0) {
        selected = fd;
        return fd;
      }
      if (probe.status !== 75) throw Error('Cannot check build slot');
    }
    selected = await waitAny(candidates, signal);
    return selected;
  } finally {
    for (const fd of candidates) if (fd !== selected) fs.closeSync(fd);
  }
}

/** @purpose Keep each worker within a slot until all steps finish, including failures.
 * @param root Canonical checkout containing the plan.
 * @param run Local verification operation.
 * @param [signal] Cancels a pending reservation.
 * @param [observation] Exact ID for a single local read-only check.
 * @returns The unchanged verification result.
 */
export async function withinBudget<T>(
  root: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
  observation?: string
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
  function measure(limit: number | undefined) {
    const volume = fs.statfsSync(base);
    const capacity = volume.blocks * volume.bsize;
    const free = volume.bavail * volume.bsize;
    // Without an explicit quota the volume already accounts for all worktrees and
    // copy-on-write extents. Walking the repository double counts shared blocks.
    if (limit === undefined) return { available: free, used: undefined };
    const used =
      capacity <= limit
        ? capacity - free
        : Number(execFileSync('/usr/bin/du', ['-sk', base], { encoding: 'utf8' }).split('\t')[0]) *
          1024;
    const available = Math.min(free, limit - used);
    return { available, used };
  }
  const regular = policy.slots - (policy.quickSteps.length ? 1 : 0);
  const quick = observation !== undefined && policy.quickSteps.includes(observation);
  const jobs = quick ? 1 : policy.jobs;
  const fd = await acquire(common, quick ? regular : 0, quick ? policy.slots : regular, signal);
  const held = [fd];
  try {
    signal?.throwIfAborted();
    let space = measure(policy.bytes);
    if (policy.slots > 1 && space.available < policy.reserve * policy.slots) {
      // Drop the partial reservation before claiming all slots in a common order.
      // This prevents two low-space callers from waiting on one another.
      fs.closeSync(held.pop()!);
      for (let i = 0; i < policy.slots; i++) {
        const next = openSlot(common, i);
        held.push(next);
        await wait(next, signal);
      }
      signal?.throwIfAborted();
      space = measure(policy.bytes);
    }
    if (!Number.isFinite(space.available) || space.available < policy.reserve)
      throw Error(
        space.used === undefined
          ? 'Insufficient free space for build. Need ' + policy.reserve + ' bytes available.'
          : 'Project build budget: ' +
              space.used +
              ' bytes in use, need ' +
              policy.reserve +
              ' bytes headroom. Release completed build caches first.'
      );
    const cargo = join(base, '.tmp/cargo-home');
    const env: NodeJS.ProcessEnv = {
      CARGO_BUILD_JOBS: String(jobs),
      CARGO_INCREMENTAL: '0',
      CARGO_PROFILE_DEV_DEBUG: '0',
      CARGO_PROFILE_TEST_DEBUG: '0',
      NEXTEST_TEST_THREADS: String(jobs),
      RAYON_NUM_THREADS: String(jobs),
      SWIFTPM_MAXIMUM_PARALLELISM: String(jobs),
    };
    if (!process.env.CARGO_HOME && fs.existsSync(cargo)) env.CARGO_HOME = fs.realpathSync(cargo);
    return await scope.run(env, run);
  } finally {
    for (const handle of held) fs.closeSync(handle);
  }
}
