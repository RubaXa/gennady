// @file: Private macOS SDD scratch registry, reservations and conservative orphan recovery.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-artifact-scratch
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

type Identity = { readonly dev: number; readonly ino: number };
/** @purpose Durable, validated ownership record for one scratch allocation. */
export type RegistryLease = {
  /** @purpose Stable schema discriminator. */
  readonly schema: 'gennady.sdd-scratch-lease.schema-1';
  /** @purpose Runner-created slot name. */
  readonly name: string;
  /** @purpose Operating-system owner identity. */
  readonly uid: number;
  /** @purpose Captured registry root identity. */
  readonly root: Identity;
  /** @purpose Captured slot directory identity. */
  readonly slot: Identity;
  /** @purpose Scratch path and cleanup outcome when allocated. */
  readonly scratch: Identity;
  /** @purpose PID of the allocating parent. */
  readonly ownerPid: number;
  /** @purpose Observed process start or unique conservative fallback. */
  readonly ownerStart: string;
  /** @purpose Digest identifying the canonical project path. */
  readonly projectDigest: string;
  /** @purpose Allocation time in ISO format. */
  readonly createdAt: string;
  /** @purpose Child process group IDs that may still hold the resource. */
  readonly groups: readonly number[];
  /** @purpose Uncertainty barrier set before spawning a child. */
  readonly pendingSpawn: boolean;
};
/** @purpose Validated identity of the private scratch registry. */
export type Registry = {
  /** @purpose Absolute runner-owned resource path. */
  readonly path: string;
  /** @purpose Captured device and inode identity. */
  readonly identity: Identity;
  /** @purpose Operating-system owner identity. */
  readonly uid: number;
};

const id = (s: fs.Stats): Identity => ({ dev: s.dev, ino: s.ino });
const same = (a: Identity, b: Identity): boolean => a.dev === b.dev && a.ino === b.ino;
const ownerUid = (): number => {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('SDD_SCRATCH_UNSUPPORTED: no numeric owner identity');
  return uid;
};
function privateDirectory(file: string, uid: number): fs.Stats {
  const s = fs.lstatSync(file);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== uid || (s.mode & 0o077) !== 0)
    throw new Error('SDD_SCRATCH_UNSAFE: untrusted private directory');
  return s;
}
function processStart(pid: number): string | null {
  const r = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
    encoding: 'utf8',
    timeout: 2000,
  });
  return r.status === 0 && !r.error && r.stdout.trim() ? r.stdout.trim() : null;
}
function possiblyLive(pid: number, started: string): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !started) return true;
  try {
    process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
  // A matching start is live; a reused PID or unobservable start is also retained conservatively.
  return true;
}
function readMarker(root: Registry): void {
  const s = privateDirectory(root.path, root.uid);
  if (!same(id(s), root.identity)) throw new Error('SDD_SCRATCH_UNSAFE: registry root replaced');
  const marker = path.join(root.path, 'root.json');
  const m = fs.lstatSync(marker);
  if (!m.isFile() || m.isSymbolicLink() || m.nlink !== 1 || m.uid !== root.uid)
    throw new Error('SDD_SCRATCH_UNSAFE: invalid registry marker');
  const value = JSON.parse(fs.readFileSync(marker, 'utf8')) as {
    uid?: number;
    dev?: number;
    ino?: number;
    schema?: string;
  };
  if (
    value.schema !== 'gennady.sdd-scratch-root.schema-1' ||
    value.uid !== root.uid ||
    value.dev !== s.dev ||
    value.ino !== s.ino
  )
    throw new Error('SDD_SCRATCH_UNSAFE: registry marker changed');
}
/**
 * @purpose Open the hard-coded private registry without adopting unmarked directories.
 * @returns Validated registry identity.
 */
export function openSddRegistry(): Registry {
  if (process.platform !== 'darwin') throw new Error('SDD_SCRATCH_UNSUPPORTED: macOS required');
  const uid = ownerUid();
  const temp = fs.realpathSync('/private/tmp');
  const rootPath = path.join(temp, `gennady-sdd-managed-r1-${uid}`);
  let created = false;
  try {
    fs.mkdirSync(rootPath, { mode: 0o700 });
    created = true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const stat = privateDirectory(rootPath, uid);
  const registry = { path: rootPath, identity: id(stat), uid };
  if (created) {
    const fd = fs.openSync(path.join(rootPath, 'root.json'), 'wx', 0o600);
    try {
      fs.writeFileSync(
        fd,
        JSON.stringify({ schema: 'gennady.sdd-scratch-root.schema-1', uid, ...id(stat) })
      );
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  readMarker(registry);
  return registry;
}
/**
 * @purpose Serialize registry mutations with a kernel-backed SQLite lock.
 * @param registry Validated registry identity.
 * @param action Synchronous operation performed while the lock is held.
 * @returns The action result.
 */
export function withSddRegistryLock<T>(registry: Registry, action: () => T): T {
  readMarker(registry);
  const lock = path.join(registry.path, 'registry.sqlite');
  try {
    const fd = fs.openSync(
      lock,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600
    );
    fs.closeSync(fd);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
  }
  const before = fs.lstatSync(lock);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    before.uid !== registry.uid ||
    (before.mode & 0o077) !== 0
  )
    throw new Error('SDD_SCRATCH_UNSAFE: invalid registry lock file');
  const database = new DatabaseSync(lock);
  let active = false;
  try {
    database.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500; BEGIN IMMEDIATE');
    active = true;
    readMarker(registry);
    const after = fs.lstatSync(lock);
    if (!same(id(before), id(after)) || !after.isFile() || after.isSymbolicLink())
      throw new Error('SDD_SCRATCH_UNSAFE: registry lock file changed');
    return action();
  } finally {
    try {
      if (active) database.exec('ROLLBACK');
    } finally {
      database.close();
    }
  }
}

function positive(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`SDD_SCRATCH_INVALID_LIMIT: ${name}`);
  const result = Number(raw);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new Error(`SDD_SCRATCH_INVALID_LIMIT: ${name}`);
  return result;
}
/**
 * @purpose Read a lease using only its validated registry and slot name.
 * @param registry Validated registry identity.
 * @param name Runner-created slot name.
 * @returns Validated lease, or null when ownership cannot be proven.
 */
export function readSddLease(registry: Registry, name: string): RegistryLease | null {
  try {
    if (!/^slot-[A-Za-z0-9]{6}$/.test(name)) return null;
    const slotPath = path.join(registry.path, name);
    const slot = privateDirectory(slotPath, registry.uid);
    const work = privateDirectory(path.join(slotPath, 'work'), registry.uid);
    const file = path.join(slotPath, 'lease.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== registry.uid)
      return null;
    const lease = JSON.parse(fs.readFileSync(file, 'utf8')) as RegistryLease;
    if (
      lease.schema !== 'gennady.sdd-scratch-lease.schema-1' ||
      lease.name !== name ||
      lease.uid !== registry.uid ||
      !same(lease.root, registry.identity) ||
      !same(lease.slot, id(slot)) ||
      !same(lease.scratch, id(work)) ||
      !Number.isSafeInteger(lease.ownerPid) ||
      lease.ownerPid <= 0 ||
      typeof lease.ownerStart !== 'string' ||
      !Array.isArray(lease.groups) ||
      !lease.groups.every((v) => Number.isSafeInteger(v) && v > 0) ||
      typeof lease.pendingSpawn !== 'boolean'
    )
      return null;
    return lease;
  } catch {
    return null;
  }
}
/**
 * @purpose Conservatively determine whether a lease owner or child may still be active.
 * @param lease Registered ownership and group identities.
 * @returns True when liveness cannot be excluded.
 */
export function leaseOwnerMayBeLive(lease: RegistryLease): boolean {
  if (leaseParentMayBeLive(lease) || lease.pendingSpawn) return true;
  for (const group of lease.groups) {
    try {
      process.kill(-group, 0);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') return true;
    }
  }
  return false;
}
/**
 * @purpose Treat PID reuse or uncertain owner visibility as live.
 * @param lease Registered ownership identity.
 * @returns True unless the owner is demonstrably absent.
 */
export function leaseParentMayBeLive(lease: RegistryLease): boolean {
  return possiblyLive(lease.ownerPid, lease.ownerStart);
}
/**
 * @purpose Reserve and register one slot while holding the registry lock.
 * @param registry Validated registry identity.
 * @param projectRoot Canonical project whose capacity is reserved.
 * @returns Registered lease before any subprocess can access it.
 */
export function allocateSddLease(registry: Registry, projectRoot: string): RegistryLease {
  readMarker(registry);
  const maxSlots = positive('GENNADY_SDD_SCRATCH_MAX_SLOTS', 8);
  const minFree = positive('GENNADY_SDD_SCRATCH_MIN_FREE_BYTES', 512 * 1024 * 1024);
  const reserve = positive('GENNADY_SDD_SCRATCH_RESERVE_BYTES', 128 * 1024 * 1024);
  const names = fs.readdirSync(registry.path).filter((n) => n.startsWith('slot-'));
  if (names.length >= maxSlots) throw new Error('SDD_SCRATCH_CAPACITY: slot limit reached');
  const stats = fs.statfsSync(registry.path);
  const available = stats.bavail * stats.bsize;
  if (!Number.isSafeInteger(available) || available < minFree + reserve * (names.length + 1))
    throw new Error('SDD_SCRATCH_CAPACITY: insufficient unreserved disk space');
  const start = processStart(process.pid) ?? `unobserved:${randomUUID()}`;
  const slotPath = fs.mkdtempSync(path.join(registry.path, 'slot-'));
  const workPath = path.join(slotPath, 'work');
  fs.mkdirSync(workPath, { mode: 0o700 });
  const lease: RegistryLease = {
    schema: 'gennady.sdd-scratch-lease.schema-1',
    name: path.basename(slotPath),
    uid: registry.uid,
    root: registry.identity,
    slot: id(privateDirectory(slotPath, registry.uid)),
    scratch: id(privateDirectory(workPath, registry.uid)),
    ownerPid: process.pid,
    ownerStart: start,
    projectDigest: createHash('sha256').update(fs.realpathSync(projectRoot)).digest('hex'),
    createdAt: new Date().toISOString(),
    groups: [],
    pendingSpawn: false,
  };
  const fd = fs.openSync(path.join(slotPath, 'lease.json'), 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(lease));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (readSddLease(registry, lease.name) === null)
    throw new Error('SDD_SCRATCH_UNSAFE: lease registration failed');
  return lease;
}

/**
 * @purpose Replace a lease atomically after verifying its prior contents.
 * @param registry Validated registry identity.
 * @param previous Expected previous lease.
 * @param next Replacement lease.
 * @returns Verified replacement lease.
 */
export function updateSddLease(
  registry: Registry,
  previous: RegistryLease,
  next: RegistryLease
): RegistryLease {
  return withSddRegistryLock(registry, () => {
    const current = readSddLease(registry, previous.name);
    if (current === null || JSON.stringify(current) !== JSON.stringify(previous))
      throw new Error('SDD_SCRATCH_UNSAFE: lease changed while registering child');
    const slot = path.join(registry.path, previous.name);
    const target = path.join(slot, 'lease.json');
    const temp = path.join(slot, `lease-${randomUUID()}.tmp`);
    const fd = fs.openSync(
      temp,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600
    );
    try {
      fs.writeFileSync(fd, JSON.stringify(next));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const again = readSddLease(registry, previous.name);
    if (again === null || JSON.stringify(again) !== JSON.stringify(previous))
      throw new Error('SDD_SCRATCH_UNSAFE: lease changed before update');
    fs.renameSync(temp, target);
    const result = readSddLease(registry, previous.name);
    if (result === null || JSON.stringify(result) !== JSON.stringify(next))
      throw new Error('SDD_SCRATCH_UNSAFE: updated lease cannot be verified');
    return result;
  });
}

/**
 * @purpose Preserve scratch while a child process group may remain live.
 * @param lease Registered process groups and pending-spawn state.
 * @returns True if child liveness cannot be excluded.
 */
export function leaseChildrenMayBeLive(lease: RegistryLease): boolean {
  if (lease.pendingSpawn) return true;
  for (const group of lease.groups) {
    try {
      process.kill(-group, 0);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') return true;
    }
  }
  return false;
}

/**
 * @purpose Inspect registry state without creating a root or removing resources.
 * @returns JSON-serializable diagnostic snapshot.
 */
export function inspectSddRegistry(): object {
  if (process.platform !== 'darwin')
    return { schema: 'gennady.sdd-artifacts-status.schema-1', supported: false, slots: [] };
  const uid = ownerUid();
  const rootPath = path.join(fs.realpathSync('/private/tmp'), `gennady-sdd-managed-r1-${uid}`);
  try {
    fs.lstatSync(rootPath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT')
      return {
        schema: 'gennady.sdd-artifacts-status.schema-1',
        supported: true,
        initialized: false,
        slots: [],
      };
    throw cause;
  }
  const registry = openSddRegistry();
  const slots = fs
    .readdirSync(registry.path)
    .filter((name) => name.startsWith('slot-'))
    .sort()
    .map((name) => {
      const lease = readSddLease(registry, name);
      return lease === null
        ? { name, state: 'unproven' }
        : {
            name,
            state: leaseOwnerMayBeLive(lease) ? 'active-or-uncertain' : 'orphan-candidate',
            pendingSpawn: lease.pendingSpawn,
            projectDigest: lease.projectDigest,
          };
    });
  return {
    schema: 'gennady.sdd-artifacts-status.schema-1',
    supported: true,
    initialized: true,
    snapshot: 'unlocked; may change concurrently',
    slots,
  };
}
