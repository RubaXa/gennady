// @file: Private, invocation-owned scratch for synchronous SDD subprocesses on macOS.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-artifact-observation

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  allocateSddLease,
  leaseOwnerMayBeLive,
  leaseParentMayBeLive,
  leaseChildrenMayBeLive,
  updateSddLease,
  openSddRegistry,
  readSddLease,
  withSddRegistryLock,
  type Registry,
  type RegistryLease,
} from './sdd-artifact-registry.ts';

/** Only synchronous, leased subprocesses may access this path; background use needs a separate lease. */
export const SDD_SCRATCH_ENV = 'GENNADY_SDD_SCRATCH';

/** @purpose Terminal cleanup state with measured logical byte counts. */
export type ScratchDisposition = {
  /** @purpose Cleanup status. */
  readonly status: 'removed' | 'retained';
  /** @purpose Explanation of the cleanup outcome. */
  readonly reason: string;
  /** @purpose Logical bytes attributed before cleanup, if measured. */
  readonly logicalBytesBefore: number | null;
  /** @purpose Logical bytes remaining after cleanup, if known. */
  readonly logicalBytesAfter: number | null;
};

type Identity = { readonly dev: number; readonly ino: number };
/** @purpose Registered scratch and its captured filesystem and lease identity. */
export type OwnedScratch = {
  /** @purpose Absolute runner-owned resource path. */
  readonly path: string;
  /** @purpose Captured device and inode identity. */
  readonly identity: Identity;
  /** @purpose Runner-owned containing directory. */
  readonly parent: string;
  /** @purpose Captured containing-directory identity. */
  readonly parentIdentity: Identity;
  /** @purpose Validated private registry containing this resource. */
  readonly registry: Registry;
  /** @purpose Current registered ownership and process-group record. */
  lease: RegistryLease;
  /** @purpose Previously orphaned resources removed or retained during admission. */
  readonly recovery: {
    readonly removed: number;
    readonly removedLogicalBytes: number;
    readonly retained: readonly { readonly slot: string; readonly reason: string }[];
  };
};

function sameIdentity(actual: fs.Stats, expected: Identity): boolean {
  return actual.dev === expected.dev && actual.ino === expected.ino;
}

function fromLease(
  registry: Registry,
  lease: RegistryLease,
  recovery: OwnedScratch['recovery'] = { removed: 0, removedLogicalBytes: 0, retained: [] }
): OwnedScratch {
  const slot = path.join(registry.path, lease.name);
  return {
    path: path.join(slot, 'work'),
    identity: lease.scratch,
    parent: slot,
    parentIdentity: lease.slot,
    registry,
    lease,
    recovery,
  };
}

/**
 * @purpose Allocate and register private scratch before any subprocess can use it.
 * @param projectRoot Project whose invocation owns the allocation.
 * @returns Owned resource and its captured identities.
 */
export function createSddScratch(projectRoot: string): OwnedScratch {
  const registry = openSddRegistry();
  const project = fs.realpathSync(projectRoot);
  const relative = path.relative(project, registry.path);
  if (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  )
    throw new Error('SDD_SCRATCH_UNSAFE: managed root overlaps project');
  return withSddRegistryLock(registry, () => {
    const projectDigest = createHash('sha256').update(project).digest('hex');
    let removed = 0;
    let removedLogicalBytes = 0;
    const retained: Array<{ slot: string; reason: string }> = [];
    for (const name of fs.readdirSync(registry.path).filter((n) => n.startsWith('slot-'))) {
      const lease = readSddLease(registry, name);
      if (lease === null) {
        retained.push({ slot: name, reason: 'lease invalid or unproven' });
        continue;
      }
      if (leaseParentMayBeLive(lease)) continue;
      const outcome = leaseOwnerMayBeLive(lease)
        ? {
            status: 'retained' as const,
            reason: 'prior worker group is live or uncertain',
            logicalBytesBefore: null,
          }
        : releaseUnderLock(fromLease(registry, lease));
      if (outcome.status === 'removed') {
        removed += 1;
        removedLogicalBytes += outcome.logicalBytesBefore ?? 0;
      } else {
        retained.push({ slot: name, reason: outcome.reason });
        if (lease.projectDigest === projectDigest)
          throw new Error(
            `SDD_SCRATCH_ORPHAN_BUSY: prior ${name} for this project is not safely released: ${outcome.reason}`
          );
      }
    }
    return fromLease(registry, allocateSddLease(registry, project), {
      removed,
      removedLogicalBytes,
      retained,
    });
  });
}

let currentScratch: OwnedScratch | undefined;
/**
 * @purpose Establish one parent resource for a complete CLI invocation.
 * @param scratch Registered scratch to activate.
 */
export function activateSddScratch(scratch: OwnedScratch): void {
  if (currentScratch !== undefined)
    throw new Error('SDD_SCRATCH_BUSY: parent resource already active');
  currentScratch = scratch;
}
/**
 * @purpose Remove the active parent resource after its invocation.
 * @param scratch Scratch whose activation is ending.
 */
export function deactivateSddScratch(scratch: OwnedScratch): void {
  if (currentScratch === scratch) currentScratch = undefined;
}
/** Persist an uncertainty barrier before creating a process; crashes here retain the resource. */
export function markSddScratchSpawnPending(): void {
  const scratch = currentScratch;
  if (scratch === undefined) return;
  if (scratch.lease.pendingSpawn) throw new Error('SDD_SCRATCH_BUSY: a spawn is already pending');
  scratch.lease = updateSddLease(scratch.registry, scratch.lease, {
    ...scratch.lease,
    pendingSpawn: true,
  });
}
/**
 * @purpose Register the local child process group after spawn.
 * @param pid Child PID, or undefined if no process started.
 */
export function registerSddScratchChild(pid: number | undefined): void {
  const scratch = currentScratch;
  if (scratch === undefined) return;
  const groups = pid === undefined ? scratch.lease.groups : [...scratch.lease.groups, pid];
  scratch.lease = updateSddLease(scratch.registry, scratch.lease, {
    ...scratch.lease,
    groups,
    pendingSpawn: false,
  });
}

type Entry = {
  readonly path: string;
  readonly identity: Identity;
  readonly directory: boolean;
  readonly nlink: number;
  readonly size: number;
};

function inspectOwned(scratch: OwnedScratch): {
  readonly entries: Entry[];
  readonly bytes: number;
} {
  const parent = fs.lstatSync(scratch.parent);
  if (
    !parent.isDirectory() ||
    parent.isSymbolicLink() ||
    !sameIdentity(parent, scratch.parentIdentity)
  )
    throw new Error('scratch parent was replaced');
  const root = fs.lstatSync(scratch.path);
  if (!root.isDirectory() || root.isSymbolicLink() || !sameIdentity(root, scratch.identity))
    throw new Error('scratch root was replaced');
  const entries: Entry[] = [];
  const links = new Map<string, { count: number; expected: number; size: number }>();
  const rawLimit = process.env.GENNADY_SDD_SCRATCH_MAX_ENTRIES ?? '200000';
  if (!/^[0-9]+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 1000000)
    throw new Error('invalid scratch inventory limit');
  const limit = Number(rawLimit);
  let bytes = 0;
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      if (entries.length >= limit) throw new Error(`scratch inventory limit ${limit} exceeded`);
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (stat.dev !== root.dev || stat.isSymbolicLink())
        throw new Error('mount or symlink in scratch');
      if (!stat.isDirectory() && !stat.isFile()) throw new Error('unexpected object in scratch');
      if (stat.isDirectory()) walk(file);
      else {
        const key = `${stat.dev}:${stat.ino}`;
        const group = links.get(key);
        if (group === undefined) {
          links.set(key, { count: 1, expected: stat.nlink, size: stat.size });
          bytes += stat.size;
        } else {
          if (group.expected !== stat.nlink || group.size !== stat.size)
            throw new Error('hardlink changed while inspecting scratch');
          group.count += 1;
        }
      }
      entries.push({
        path: file,
        identity: { dev: stat.dev, ino: stat.ino },
        directory: stat.isDirectory(),
        nlink: stat.nlink,
        size: stat.size,
      });
    }
  };
  walk(scratch.path);
  for (const group of links.values())
    if (group.count !== group.expected) throw new Error('hardlink has names outside scratch');
  return { entries, bytes };
}

/**
 * Release after the Verify subprocesses have finished. On unsupported platforms, open-file
 * uncertainty, changed identity or unexpected objects retain the directory for inspection.
 */
function releaseUnderLock(scratch: OwnedScratch): ScratchDisposition {
  const registered = readSddLease(scratch.registry, scratch.lease.name);
  if (registered === null || JSON.stringify(registered) !== JSON.stringify(scratch.lease))
    return {
      status: 'retained',
      reason: 'scratch lease changed or is invalid',
      logicalBytesBefore: null,
      logicalBytesAfter: null,
    };
  let bytes: number | null = null;
  try {
    const assertLease = (): void => {
      const current = readSddLease(scratch.registry, scratch.lease.name);
      if (current === null || JSON.stringify(current) !== JSON.stringify(scratch.lease))
        throw new Error('scratch lease changed during release');
    };
    if (leaseChildrenMayBeLive(registered))
      throw new Error('scratch process group is still live or uncertain');
    const snapshot = inspectOwned(scratch);
    bytes = snapshot.bytes;
    if (process.platform !== 'darwin')
      throw new Error('open-file inspection unsupported on this platform');
    const holders = spawnSync('/usr/sbin/lsof', ['-n', '-P', '+D', scratch.path], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    if (
      holders.error ||
      holders.signal ||
      holders.status === null ||
      holders.status > 1 ||
      holders.stderr.trim() !== ''
    )
      throw new Error('open-file inspection unavailable or inconclusive');
    if (holders.status === 0 || holders.stdout.trim() !== '')
      throw new Error('scratch is still held open');
    const current = inspectOwned(scratch);
    if (JSON.stringify(current) !== JSON.stringify(snapshot))
      throw new Error('scratch changed during ownership check');
    assertLease();
    const remainingLinks = new Map<string, number>();
    for (const entry of current.entries) {
      if (!entry.directory)
        remainingLinks.set(`${entry.identity.dev}:${entry.identity.ino}`, entry.nlink);
    }
    // The contract grants this private directory only to synchronous, leased consumers.
    // Recheck each identity immediately before removal; never traverse symbolic links.
    for (const entry of current.entries) {
      assertLease();
      const root = fs.lstatSync(scratch.path);
      const stat = fs.lstatSync(entry.path);
      if (
        !sameIdentity(root, scratch.identity) ||
        !sameIdentity(stat, entry.identity) ||
        stat.isSymbolicLink()
      )
        throw new Error('scratch identity changed before removal');
      if (entry.directory) fs.rmdirSync(entry.path);
      else {
        const key = `${entry.identity.dev}:${entry.identity.ino}`;
        const remaining = remainingLinks.get(key);
        if (remaining === undefined || stat.nlink !== remaining || stat.size !== entry.size)
          throw new Error('hardlink count or contents changed before removal');
        fs.unlinkSync(entry.path);
        remainingLinks.set(key, remaining - 1);
      }
    }
    const root = fs.lstatSync(scratch.path);
    if (!sameIdentity(root, scratch.identity) || root.isSymbolicLink())
      throw new Error('scratch root changed before removal');
    assertLease();
    fs.rmdirSync(scratch.path);
    const leasePath = path.join(scratch.parent, 'lease.json');
    const slot = fs.lstatSync(scratch.parent);
    const leaseFile = fs.lstatSync(leasePath);
    if (
      !sameIdentity(slot, scratch.lease.slot) ||
      !leaseFile.isFile() ||
      leaseFile.isSymbolicLink() ||
      leaseFile.nlink !== 1 ||
      fs.readFileSync(leasePath, 'utf8') !== JSON.stringify(scratch.lease)
    )
      throw new Error('scratch slot or lease changed before release');
    fs.unlinkSync(leasePath);
    fs.rmdirSync(scratch.parent);
    return {
      status: 'removed',
      reason: 'owned synchronous scratch released',
      logicalBytesBefore: bytes,
      logicalBytesAfter: 0,
    };
  } catch (cause) {
    return {
      status: 'retained',
      reason: cause instanceof Error ? cause.message : String(cause),
      logicalBytesBefore: bytes,
      logicalBytesAfter: null,
    };
  }
}

/**
 * @purpose Serialize scratch release with other allocators and recoverers.
 * @param scratch Registered resource to release.
 * @returns Cleanup outcome or a conservative retained result.
 */
export function releaseSddScratch(scratch: OwnedScratch): ScratchDisposition {
  try {
    return withSddRegistryLock(scratch.registry, () => releaseUnderLock(scratch));
  } catch (cause) {
    return {
      status: 'retained',
      reason: cause instanceof Error ? cause.message : String(cause),
      logicalBytesBefore: null,
      logicalBytesAfter: null,
    };
  }
}
