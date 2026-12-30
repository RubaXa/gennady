// @file: Dirty-safe checkpoint and write-boundary guard for the target verify executor.
// @spec: CLI-VERIFY
// @consumers: target local executor (UV-09), repair loop (UV-10)

import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { minimatch } from 'minimatch';
import type { VerifyMutation } from '../model/verify-report.type.ts';
import type {
  PlannedVerifyStep,
  QualifiedStepId,
  WriteBoundary,
} from '../model/verify-step.type.ts';

type WorkspaceProblemCode =
  | 'VERIFY_WORKSPACE_NOT_GIT'
  | 'VERIFY_WORKSPACE_LOCKED'
  | 'VERIFY_WORKSPACE_CHECKPOINT_FAILED'
  | 'VERIFY_WORKSPACE_RESTORE_FAILED'
  | 'VERIFY_WORKSPACE_STALE_LOCK'
  | 'VERIFY_WORKSPACE_REPOSITORY_MUTATION'
  | 'VERIFY_WORKSPACE_STEP_STATE'
  | 'VERIFY_WRITE_BOUNDARY_REQUIRED'
  | 'VERIFY_WRITE_BOUNDARY_UNSAFE'
  | 'VERIFY_WORKSPACE_WRITE_VIOLATION';

type WorkspaceProblem = {
  readonly code: WorkspaceProblemCode;
  readonly message: string;
  readonly paths?: readonly string[];
};

type StepOutcome =
  | { readonly kind: 'accepted'; readonly mutations: readonly VerifyMutation[] }
  | { readonly kind: 'rolled-back'; readonly mutations: readonly VerifyMutation[] }
  | {
      readonly kind: 'violation';
      readonly mutations: readonly VerifyMutation[];
      readonly error: WorkspaceProblem;
      readonly restored: boolean;
    }
  | {
      readonly kind: 'error';
      readonly mutations: readonly VerifyMutation[];
      readonly error: WorkspaceProblem;
      readonly restored: boolean;
    };

/** @purpose Own one exact dirty-worktree checkpoint and enforce every target step's effects. */
export type WorkspaceGuard = {
  /** @purpose Canonical Git toplevel owned by this transaction. */
  readonly toplevel: string;
  /**
   * @purpose Validate one step's effect and write boundary without arming or mutating the guard.
   * @param step Validated selected DAG node whose spawn boundary is being prepared.
   * @returns Ready, or the same typed policy error beginStep would return.
   */
  preflightStep(
    step: PlannedVerifyStep
  ): { readonly kind: 'ready' } | { readonly kind: 'error'; readonly error: WorkspaceProblem };
  /**
   * @purpose Arm one step after validating its effect and repair write boundary.
   * @param step Validated selected DAG node about to execute.
   * @returns Ready, or a typed fail-closed policy error.
   */
  beginStep(
    step: PlannedVerifyStep
  ): { readonly kind: 'ready' } | { readonly kind: 'error'; readonly error: WorkspaceProblem };
  /**
   * @purpose Attribute mutations, advance an allowed checkpoint, or restore rejected/failed work.
   * @param stepId Qualified identity that must match the armed step.
   * @param result Executor terminal success used to reject partial failed repairs.
   * @returns Deterministic mutation outcome and restoration state.
   */
  finishStep(stepId: QualifiedStepId, result: { readonly succeeded: boolean }): StepOutcome;
  /**
   * @purpose Cooperatively restore the last valid checkpoint and return the POSIX signal code.
   * @param signal Interrupt whose conventional terminal code must be preserved.
   * @returns Cancellation code, or a retryable restore failure with the lock retained.
   */
  cancel(
    signal: 'SIGINT' | 'SIGTERM'
  ):
    | { readonly kind: 'cancelled'; readonly exitCode: 130 | 143 }
    | { readonly kind: 'error'; readonly error: WorkspaceProblem };
  /**
   * @purpose Close a successful run without rewriting user or accepted repair state.
   * @returns Released ownership, or a retryable restore failure for an active step.
   */
  release():
    | { readonly kind: 'released' }
    | { readonly kind: 'error'; readonly error: WorkspaceProblem };
};

type WorkspaceGuardOptions = {
  /** @purpose Live plans share the tree with the editor. A checkpoint is not proof of write ownership. */
  readonly sharedWorkspace?: boolean;
  /** @purpose Install cooperative SIGINT/SIGTERM restoration (default true; false for embedding/tests). */
  readonly signalHandlers?: boolean;
  /** @purpose Internal hook mode: worktree must equal index and repair must remain a no-op. */
  readonly stagedCandidate?: boolean;
  /**
   * @purpose Internal platform seam: process start time for owner liveness.
   * @invariant Returning null means "cannot prove" and keeps the conservative live-owner policy.
   */
  readonly processStartedAtMs?: (pid: number) => number | null;
};

type WorkspaceGuardAcquisition =
  | { readonly kind: 'guard'; readonly guard: WorkspaceGuard }
  | { readonly kind: 'error'; readonly error: WorkspaceProblem };

type SnapshotEntry =
  | {
      readonly kind: 'file';
      readonly mode: number;
      readonly hash: string;
      readonly blob: string;
    }
  | {
      readonly kind: 'symlink';
      readonly mode: number;
      readonly target: string;
      readonly hash: string;
    };

type SnapshotManifest = {
  readonly version: 1;
  readonly root: string;
  readonly indexPath: string;
  readonly indexMode: number;
  readonly indexHash: string;
  readonly indexIdentity: string;
  readonly repository: RepositoryIdentity;
  readonly entries: Readonly<Record<string, SnapshotEntry>>;
};

type RepositoryIdentity = {
  readonly headPath: string;
  readonly headMode: number;
  readonly headHash: string;
  readonly resolvedHead: string;
  readonly refs: Readonly<Record<string, string>>;
};

type Checkpoint = {
  readonly id: string;
  readonly directory: string;
  readonly manifest: SnapshotManifest;
};

type WorkspaceLock = {
  readonly kind: 'workspace-guard-v1';
  readonly pid: number;
  readonly root: string;
  readonly checkpointId: string;
  readonly phase: 'capturing' | 'ready' | 'restoring';
  readonly mode?: 'workspace' | 'shared' | 'staged-candidate';
  readonly host?: string;
  readonly startedAt: string;
};

type ActiveStep = {
  readonly step: PlannedVerifyStep;
  readonly boundary: NormalizedBoundary | null;
};

type NormalizedBoundary = {
  readonly root: string;
  readonly include: readonly {
    readonly source: string;
    readonly matches: (value: string) => boolean;
    readonly matchesPrefix: (value: string) => boolean;
  }[];
  readonly exclude: readonly {
    readonly source: string;
    readonly matches: (value: string) => boolean;
    readonly matchesPrefix: (value: string) => boolean;
  }[];
};

function problem(
  code: WorkspaceProblemCode,
  message: string,
  paths?: readonly string[]
): WorkspaceProblem {
  return { code, message, ...(paths === undefined ? {} : { paths }) };
}

function git(root: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

/**
 * @purpose Render a lock-area path for operator text without leaking a host-absolute location.
 * @invariant Linked worktrees keep their git dir outside the worktree root; rendering such paths as
 * `<git-dir>/...` keeps the cleanup command actionable in every worktree.
 * @param gitDirectory Worktree-owned git directory that holds the guard lock and checkpoints.
 * @param target Lock or checkpoint path that must be rendered.
 * @returns `<git-dir>/<relative>` or `<external>` for paths outside the lock area.
 */
function displayLockAreaPath(gitDirectory: string, target: string): string {
  const relative = path.relative(gitDirectory, target);
  if (relative === '') return '<git-dir>';
  if (path.isAbsolute(relative) || relative.startsWith('..')) return '<external>';
  return `<git-dir>/${relative.split(path.sep).join('/')}`;
}

/**
 * @purpose Render a lock-area path as a shell command fragment usable from any worktree.
 * @invariant `git rev-parse --git-dir` resolves the linked worktree's own git dir, so the operator can
 * paste the command verbatim instead of guessing the host layout.
 * @param gitDirectory Worktree-owned git directory that holds the guard lock and checkpoints.
 * @param target Lock or checkpoint path inside that git dir.
 * @returns Quoted `$(git rev-parse --git-dir)/...` fragment.
 */
function shellLockAreaPath(gitDirectory: string, target: string): string {
  const relative = path.relative(gitDirectory, target).split(path.sep).join('/');
  return `"$(git rev-parse --git-dir)/${relative}"`;
}

/**
 * @purpose Redact host-absolute paths from a platform error before it enters a problem message.
 * @invariant The git dir and guarded root are replaced contextually; any remaining absolute POSIX
 * token becomes `<path>` so operator text and JSON stay path-safe (VER-REQ-15).
 * @param root Canonical repository root of the current run.
 * @param gitDirectory Worktree-owned git directory of the current run.
 * @param value Error or message that may contain host paths.
 * @returns Bounded path-safe diagnostic text.
 */
function sanitizeErrorText(root: string, gitDirectory: string, value: unknown): string {
  let text = value instanceof Error ? value.message : String(value);
  text = text.split(gitDirectory).join('<git-dir>').split(root).join('<repo>');
  return text.replace(/(^|[^\w])\/(?:[^\s'"]+)/g, '$1<path>');
}

/**
 * @purpose Describe a recorded lock host without exposing a foreign hostname.
 * @param host Hostname recorded in the lock, or undefined for older locks.
 * @returns `this host`, `another host`, or `an unknown host`.
 */
function describeHost(host: string | undefined): string {
  if (host === undefined) return 'an unknown host';
  return host === hostname() ? 'this host' : 'another host';
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function normalizedRelativePath(value: string, label: string): string {
  const normalized = value.replaceAll('\\', '/');
  if (
    normalized.length === 0 ||
    path.posix.isAbsolute(normalized) ||
    path.win32.isAbsolute(value) ||
    normalized.startsWith('/') ||
    normalized.endsWith('/') ||
    normalized.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new Error(`${label} must be a non-empty repository-relative file pattern: ${value}`);
  }
  return normalized;
}

function firstDynamicCharacter(pattern: string): number {
  const positions = ['*', '?', '[', '{', '(']
    .map((character) => pattern.indexOf(character))
    .filter((position) => position !== -1);
  return positions.length === 0 ? -1 : Math.min(...positions);
}

function canAddressGitMetadata(pattern: string): boolean {
  const firstSlash = pattern.indexOf('/');
  const firstSegment = firstSlash === -1 ? pattern : pattern.slice(0, firstSlash);
  if (minimatch('.git', firstSegment, { dot: true, nonegate: true })) return true;
  if (firstSlash === -1) return false;
  const firstDynamic = firstDynamicCharacter(pattern);
  return firstDynamic !== -1 && firstDynamic < firstSlash;
}

function assertNoSymlinkComponents(root: string, relative: string): void {
  let current = root;
  for (const component of relative.split('/')) {
    current = path.join(current, component);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`write boundary traverses symlink ${path.relative(root, current)}`);
    }
    if (!stat.isDirectory() && current !== path.join(root, relative)) return;
  }
}

function normalizeBoundary(repoRoot: string, boundary: WriteBoundary): NormalizedBoundary {
  const lexicalRoot = path.resolve(boundary.root);
  if (!fs.existsSync(lexicalRoot) || !fs.statSync(lexicalRoot).isDirectory()) {
    throw new Error(`write boundary root must be an existing directory: ${boundary.root}`);
  }
  const realRoot = fs.realpathSync(lexicalRoot);
  if (!isInside(repoRoot, realRoot)) {
    throw new Error(`write boundary root escapes repository: ${boundary.root}`);
  }
  const relativeRoot = path.relative(repoRoot, realRoot).replaceAll(path.sep, '/');
  if (relativeRoot === '.git' || relativeRoot.startsWith('.git/')) {
    throw new Error('write boundary cannot target Git metadata');
  }
  if (relativeRoot !== '') assertNoSymlinkComponents(repoRoot, relativeRoot);
  if (boundary.include.length === 0)
    throw new Error('repair write boundary include must not be empty');

  const compile = (value: string, label: string, include: boolean) => {
    const source = normalizedRelativePath(value, label);
    const dynamic = firstDynamicCharacter(source);
    const staticPart = dynamic === -1 ? source : source.slice(0, dynamic).replace(/\/$/, '');
    if (include && staticPart !== '') assertNoSymlinkComponents(realRoot, staticPart);
    return {
      source,
      matches: (candidate: string) => minimatch(candidate, source, { dot: true, nonegate: true }),
      matchesPrefix: (candidate: string) =>
        minimatch(candidate, source, { dot: true, nonegate: true, partial: true }),
    };
  };
  const exclude = (boundary.exclude ?? []).map((value) => compile(value, 'writes.exclude', false));
  const include = boundary.include.map((value) => compile(value, 'writes.include', true));
  if (
    realRoot === repoRoot &&
    include.some(({ source }) => canAddressGitMetadata(source)) &&
    !exclude.some(({ source }) => source === '.git/**')
  ) {
    throw new Error('write boundary capable of matching Git metadata must exclude .git/**');
  }
  const normalized: NormalizedBoundary = {
    root: realRoot,
    include,
    exclude,
  };
  const subtreeExcluded = (relative: string) =>
    normalized.exclude.some(({ source }) => {
      if (!source.endsWith('/**')) return false;
      return minimatch(relative, source.slice(0, -3), { dot: true, nonegate: true });
    });
  const pending: { readonly absolute: string; readonly relative: string }[] = [
    { absolute: realRoot, relative: '' },
  ];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    const entries = fs
      .readdirSync(directory.absolute, { withFileTypes: true })
      .sort((left, right) => compareText(left.name, right.name));
    for (const entry of entries) {
      const relative =
        directory.relative === '' ? entry.name : `${directory.relative}/${entry.name}`;
      if (subtreeExcluded(relative)) continue;
      const absolute = path.join(directory.absolute, entry.name);
      const stat = fs.lstatSync(absolute);
      const intersects = normalized.include.some(({ matchesPrefix }) => matchesPrefix(relative));
      if (stat.isSymbolicLink()) {
        if (intersects) throw new Error(`write boundary can traverse symlink ${relative}`);
        continue;
      }
      if (stat.isDirectory() && intersects) pending.push({ absolute, relative });
    }
  }
  return normalized;
}

function indexPath(root: string): string {
  const raw = git(root, ['rev-parse', '--git-path', 'index']).trim();
  return path.isAbsolute(raw) ? raw : path.resolve(root, raw);
}

/**
 * @purpose List local refs the active guarded step may have written; remote-tracking refs stay external.
 * @invariant Only registered sibling branch tips at the observed oid qualify as parallel writes.
 * @param root Active checkout, excluded from the sibling set.
 * @param before Refs captured immediately before the step process started.
 * @param after Refs observed when the step finished.
 * @returns Ref names whose local value changed during the step, sorted.
 */
function attributableStepRefDrift(
  root: string,
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>
): readonly string[] {
  const changed: string[] = [];
  for (const ref of [...new Set([...Object.keys(before), ...Object.keys(after)])]) {
    if (before[ref] === after[ref]) continue;
    if (ref.startsWith('refs/remotes/')) continue;
    changed.push(ref);
  }
  if (!changed.some((ref) => ref.startsWith('refs/heads/') && after[ref]))
    return changed.sort(compareText);
  const siblings = new Set<string>();
  for (const record of git(root, ['worktree', 'list', '--porcelain', '-z']).split('\0\0')) {
    const fields = record.split('\0');
    const dir = fields[0]?.slice('worktree '.length);
    const branch = fields.find((field) => field.startsWith('branch refs/heads/'))?.slice(7);
    if (!dir || !branch || !after[branch] || !fields.includes('HEAD ' + after[branch])) continue;
    if (fields.some((field) => field.startsWith('prunable')) || !fs.existsSync(dir)) continue;
    if (fs.realpathSync(dir) !== fs.realpathSync(root)) siblings.add(branch);
  }
  return changed.filter((ref) => !siblings.has(ref)).sort(compareText);
}

/** @purpose Render ignored parallel ref activity as diagnostic context for a fatal HEAD drift. */
function describeExternalRefs(externalRefs: readonly string[]): string {
  return externalRefs.length === 0
    ? ''
    : ` (external ref changes ignored: ${externalRefs.join(', ')})`;
}

/**
 * @purpose Resolve linked-worktree paths and exact HEAD in one Git invocation.
 * @param root Canonical checkout.
 * @returns An unambiguous identity or a hard failure before any operation.
 */
function repositoryAnchor(root: string) {
  const lines = git(root, [
    'rev-parse',
    '--git-path',
    'HEAD',
    '--git-path',
    'index',
    '--verify',
    'HEAD',
  ])
    .trimEnd()
    .split(/\r?\n/);
  const [rawHeadPath, rawIndexPath, resolvedHead] = lines;
  if (
    lines.length !== 3 ||
    !rawHeadPath ||
    !rawIndexPath ||
    !resolvedHead ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(resolvedHead)
  )
    throw new Error('Ambiguous workspace Git identity');
  return { rawHeadPath, sourceIndex: path.resolve(root, rawIndexPath), resolvedHead };
}

function repositoryIdentity(root: string, anchor = repositoryAnchor(root)): RepositoryIdentity {
  const { rawHeadPath, resolvedHead } = anchor;
  const headPath = path.isAbsolute(rawHeadPath) ? rawHeadPath : path.resolve(root, rawHeadPath);
  const headStat = fs.lstatSync(headPath);
  if (!headStat.isFile() || headStat.isSymbolicLink()) {
    throw new Error(`git HEAD must be a regular non-symlink file: ${headPath}`);
  }
  const refs: Record<string, string> = {};
  for (const line of git(root, ['for-each-ref', '--format=%(refname)%09%(objectname)'])
    .split('\n')
    .filter(Boolean)) {
    const separator = line.indexOf('\t');
    if (separator <= 0) throw new Error(`cannot parse git ref identity: ${line}`);
    refs[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return {
    headPath,
    headMode: headStat.mode & 0o777,
    headHash: sha256(fs.readFileSync(headPath)),
    resolvedHead,
    refs,
  };
}

function listedWorkspacePaths(root: string): readonly string[] {
  return git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0')
    .filter(Boolean)
    .map((value) => normalizedRelativePath(value, 'git path'))
    .sort(compareText);
}

function safeEntry(root: string, relative: string): fs.Stats | null {
  let current = root;
  const components = relative.split('/');
  for (let index = 0; index < components.length; index += 1) {
    current = path.join(current, components[index]);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    if (index < components.length - 1 && !stat.isDirectory()) return null;
    if (index === components.length - 1) return stat;
  }
  return null;
}

function captureCheckpoint(
  root: string,
  directory: string,
  id: string,
  previous?: Checkpoint
): Checkpoint {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(directory, 'blobs'), { recursive: true });
  const manifest = captureManifest(root, { directory, previous });
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx' });
  return { id, directory, manifest };
}

/**
 * @purpose Observe every guarded path, worktree-owned index, ref and HEAD for one step.
 * @invariant Read-only steps cannot promote a new rollback point. A changed byte or mode still
 *   crosses the same mutation classifier. Only initial and repair snapshots need durable payloads.
 * @param root Canonical guarded workspace.
 * @param [save] Durable candidate destination, omitted for a read-only postcondition.
 * @returns A freshly hashed observation manifest.
 */
function captureManifest(
  root: string,
  save?: { readonly directory: string; readonly previous?: Checkpoint }
): SnapshotManifest {
  const entries: Record<string, SnapshotEntry> = {};
  for (const relative of listedWorkspacePaths(root)) {
    const absolute = path.join(root, ...relative.split('/'));
    const stat = safeEntry(root, relative);
    if (stat === null) continue;
    const mode = stat.mode & 0o777;
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(absolute);
      entries[relative] = { kind: 'symlink', mode, target, hash: sha256(`symlink\0${target}`) };
      continue;
    }
    if (!stat.isFile()) {
      throw new Error(`workspace checkpoint supports only regular files and symlinks: ${relative}`);
    }
    const contents = fs.readFileSync(absolute);
    const hash = sha256(contents);
    const blob = path.join('blobs', sha256(relative));
    entries[relative] = { kind: 'file', mode, hash, blob };
    if (!save) continue;
    const { directory, previous } = save;
    const destination = path.join(directory, blob);
    const prior = previous?.manifest.entries[relative];
    if (previous && prior?.kind === 'file' && prior.hash === hash) {
      // Source bytes are always read and hashed above. Reuse only their identical immutable
      // checkpoint payload, with a copy-on-write request and an independent destination inode.
      const priorBlob = path.join(previous.directory, blob);
      const priorStat = fs.lstatSync(priorBlob);
      if (!priorStat.isFile() || priorStat.isSymbolicLink()) {
        throw new Error(`checkpoint blob is not a regular file: ${relative}`);
      }
      fs.copyFileSync(
        priorBlob,
        destination,
        fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE
      );
      // COPYFILE_FICLONE has a normal-copy fallback on filesystems without reflinks. Validate
      // the materialized bytes before publishing the checkpoint; never trust mtime or size.
      if (sha256(fs.readFileSync(destination)) !== hash) {
        throw new Error(`checkpoint blob hash mismatch: ${relative}`);
      }
    } else {
      fs.writeFileSync(destination, contents, { flag: 'wx', mode });
    }
  }

  const anchor = repositoryAnchor(root);
  const sourceIndex = anchor.sourceIndex;
  const sourceIndexStat = fs.lstatSync(sourceIndex);
  if (!sourceIndexStat.isFile() || sourceIndexStat.isSymbolicLink()) {
    throw new Error(`git index must be a regular non-symlink file: ${sourceIndex}`);
  }
  const repository = repositoryIdentity(root, anchor);
  const checkpointIndex = save ? path.join(save.directory, 'index') : sourceIndex;
  if (save) {
    fs.copyFileSync(sourceIndex, checkpointIndex, fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(
      repository.headPath,
      path.join(save.directory, 'head'),
      fs.constants.COPYFILE_EXCL
    );
  }
  const checkpointIndexContents = fs.readFileSync(checkpointIndex);
  return {
    version: 1,
    root,
    indexPath: sourceIndex,
    indexMode: sourceIndexStat.mode & 0o777,
    indexHash: sha256(checkpointIndexContents),
    indexIdentity: sha256(git(root, ['ls-files', '--stage', '-z'])),
    repository,
    entries,
  };
}

function loadCheckpoint(directory: string, id: string, expectedRoot: string): Checkpoint {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(directory, 'manifest.json'), 'utf-8')
  ) as SnapshotManifest;
  if (
    manifest.version !== 1 ||
    manifest.root !== expectedRoot ||
    manifest.indexPath !== indexPath(expectedRoot) ||
    !Number.isInteger(manifest.indexMode) ||
    typeof manifest.indexHash !== 'string' ||
    manifest.repository === null ||
    typeof manifest.repository !== 'object' ||
    manifest.entries === null ||
    typeof manifest.entries !== 'object'
  ) {
    throw new Error('checkpoint metadata does not belong to this repository');
  }
  const checkpoint = { id, directory, manifest };
  verifyCheckpointIntegrity(checkpoint);
  return checkpoint;
}

function gitPath(root: string, name: string): string {
  const raw = git(root, ['rev-parse', '--git-path', name]).trim();
  return path.isAbsolute(raw) ? raw : path.resolve(root, raw);
}

function assertRepositoryIdentityShape(repository: RepositoryIdentity): void {
  if (
    !Number.isInteger(repository.headMode) ||
    typeof repository.headHash !== 'string' ||
    typeof repository.resolvedHead !== 'string' ||
    repository.refs === null ||
    typeof repository.refs !== 'object'
  ) {
    throw new Error('checkpoint repository identity is invalid');
  }
}

function loadCheckpointRelocated(
  directory: string,
  id: string,
  recordedRoot: string,
  currentRoot: string
): Checkpoint {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(directory, 'manifest.json'), 'utf-8')
  ) as SnapshotManifest;
  if (
    manifest.version !== 1 ||
    manifest.root !== recordedRoot ||
    manifest.indexPath !== indexPath(currentRoot) ||
    !Number.isInteger(manifest.indexMode) ||
    typeof manifest.indexHash !== 'string' ||
    manifest.entries === null ||
    typeof manifest.entries !== 'object' ||
    manifest.repository === null ||
    typeof manifest.repository !== 'object'
  ) {
    throw new Error('relocated checkpoint metadata does not belong to this worktree');
  }
  if (manifest.repository.headPath !== gitPath(currentRoot, 'HEAD')) {
    throw new Error('relocated checkpoint repository identity is invalid');
  }
  assertRepositoryIdentityShape(manifest.repository);
  const checkpoint = { id, directory, manifest };
  verifyCheckpointPayload(checkpoint);
  for (const ref of Object.keys(manifest.repository.refs)) {
    git(currentRoot, ['check-ref-format', ref]);
  }
  return checkpoint;
}

function verifyCheckpointPayload(checkpoint: Checkpoint): void {
  const { directory, manifest } = checkpoint;
  for (const [relative, entry] of Object.entries(manifest.entries)) {
    if (normalizedRelativePath(relative, 'checkpoint path') !== relative) {
      throw new Error(`checkpoint contains an unsafe path: ${relative}`);
    }
    if (entry.kind === 'file') {
      if (entry.blob !== path.join('blobs', sha256(relative))) {
        throw new Error(`checkpoint contains an unsafe blob reference: ${relative}`);
      }
      const blob = path.join(directory, entry.blob);
      const stat = fs.lstatSync(blob);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`checkpoint blob is not a regular file: ${relative}`);
      }
      if (sha256(fs.readFileSync(blob)) !== entry.hash) {
        throw new Error(`checkpoint blob hash mismatch: ${relative}`);
      }
    } else if (entry.kind === 'symlink' && typeof entry.target === 'string') {
      if (sha256(`symlink\0${entry.target}`) !== entry.hash) {
        throw new Error(`checkpoint symlink hash mismatch: ${relative}`);
      }
    } else {
      throw new Error(`checkpoint contains an unsupported entry: ${relative}`);
    }
  }
  const checkpointIndex = path.join(directory, 'index');
  const indexStat = fs.lstatSync(checkpointIndex);
  if (!indexStat.isFile() || indexStat.isSymbolicLink()) {
    throw new Error('checkpoint index is not a regular file');
  }
  if (sha256(fs.readFileSync(checkpointIndex)) !== manifest.indexHash) {
    throw new Error('checkpoint index hash mismatch');
  }
  const checkpointHead = path.join(directory, 'head');
  const headStat = fs.lstatSync(checkpointHead);
  if (!headStat.isFile() || headStat.isSymbolicLink()) {
    throw new Error('checkpoint HEAD is not a regular file');
  }
  if (sha256(fs.readFileSync(checkpointHead)) !== manifest.repository.headHash) {
    throw new Error('checkpoint HEAD hash mismatch');
  }
  for (const [ref, oid] of Object.entries(manifest.repository.refs)) {
    if (!ref.startsWith('refs/') || !/^[0-9a-f]{40,64}$/.test(oid)) {
      throw new Error(`checkpoint contains invalid ref identity: ${ref}`);
    }
  }
}

function verifyCheckpointIntegrity(checkpoint: Checkpoint): void {
  const { manifest } = checkpoint;
  if (manifest.repository.headPath !== gitPath(manifest.root, 'HEAD')) {
    throw new Error('checkpoint repository identity is invalid');
  }
  assertRepositoryIdentityShape(manifest.repository);
  verifyCheckpointPayload(checkpoint);
  for (const ref of Object.keys(manifest.repository.refs)) {
    git(manifest.root, ['check-ref-format', ref]);
  }
}

/**
 * @purpose Classify repository identity drift into fatal checkout identity and external ref activity.
 * @invariant Only `.git/HEAD` is guarded workspace identity; `refs/**` changes are external parallel
 *   activity, never step drift. HEAD drift stays fatal: the checkout defines the process tree.
 * @param expected Captured repository identity.
 * @param current Observed repository identity.
 * @returns Fatal paths (HEAD only) and the external refs that changed (diagnostic evidence).
 */
function classifyRepositoryDrift(
  expected: RepositoryIdentity,
  current: RepositoryIdentity
): { readonly fatal: readonly string[]; readonly externalRefs: readonly string[] } {
  const fatal: string[] = [];
  if (expected.headHash !== current.headHash || expected.resolvedHead !== current.resolvedHead) {
    fatal.push('.git/HEAD');
  }
  const externalRefs: string[] = [];
  for (const ref of [...new Set([...Object.keys(expected.refs), ...Object.keys(current.refs)])]) {
    if (expected.refs[ref] !== current.refs[ref]) externalRefs.push(ref);
  }
  return { fatal, externalRefs: externalRefs.sort(compareText) };
}

function entryIdentity(entry: SnapshotEntry): string {
  return `${entry.kind}\0${entry.mode}\0${entry.hash}`;
}

function sameEntry(left: SnapshotEntry, right: SnapshotEntry): boolean {
  return entryIdentity(left) === entryIdentity(right);
}

function matchesBoundary(
  repoRoot: string,
  boundary: NormalizedBoundary,
  relative: string
): boolean {
  const absolute = path.join(repoRoot, ...relative.split('/'));
  if (!isInside(boundary.root, absolute)) return false;
  const scoped = path.relative(boundary.root, absolute).replaceAll(path.sep, '/');
  if (scoped === '.git' || scoped.startsWith('.git/')) return false;
  return (
    boundary.include.some(({ matches }) => matches(scoped)) &&
    !boundary.exclude.some(({ matches }) => matches(scoped))
  );
}

function mutationsBetween(
  before: SnapshotManifest,
  after: SnapshotManifest,
  step: PlannedVerifyStep,
  boundary: NormalizedBoundary | null
): readonly VerifyMutation[] {
  const removed = Object.keys(before.entries).filter((name) => after.entries[name] === undefined);
  const added = Object.keys(after.entries).filter((name) => before.entries[name] === undefined);
  const renamedFrom = new Set<string>();
  const renamedTo = new Map<string, string>();
  for (const destination of [...added].sort(compareText)) {
    const destinationEntry = after.entries[destination];
    const source = [...removed]
      .filter((candidate) => !renamedFrom.has(candidate))
      .sort(compareText)
      .find((candidate) => sameEntry(before.entries[candidate], destinationEntry));
    if (source !== undefined) {
      renamedFrom.add(source);
      renamedTo.set(destination, source);
    }
  }

  const allowedPath = (relative: string, entry: SnapshotEntry | undefined): boolean =>
    step.effect === 'repair' &&
    boundary !== null &&
    entry?.kind !== 'symlink' &&
    matchesBoundary(before.root, boundary, relative);

  const mutations: VerifyMutation[] = [];
  for (const destination of added) {
    const source = renamedTo.get(destination);
    if (source !== undefined) {
      mutations.push({
        path: destination,
        previousPath: source,
        stepId: step.id,
        kind: 'renamed',
        allowed:
          allowedPath(source, before.entries[source]) &&
          allowedPath(destination, after.entries[destination]),
      });
    } else {
      mutations.push({
        path: destination,
        stepId: step.id,
        kind: 'created',
        allowed: allowedPath(destination, after.entries[destination]),
      });
    }
  }
  for (const source of removed) {
    if (renamedFrom.has(source)) continue;
    mutations.push({
      path: source,
      stepId: step.id,
      kind: 'deleted',
      allowed: allowedPath(source, before.entries[source]),
    });
  }
  for (const relative of Object.keys(before.entries)) {
    const current = after.entries[relative];
    if (current !== undefined && !sameEntry(before.entries[relative], current)) {
      mutations.push({
        path: relative,
        stepId: step.id,
        kind: 'modified',
        allowed: allowedPath(relative, current),
      });
    }
  }
  if (before.indexIdentity !== after.indexIdentity) {
    mutations.push({
      path: '.git/index',
      stepId: step.id,
      kind: 'modified',
      allowed: false,
    });
  }
  if (
    before.repository.headHash !== after.repository.headHash ||
    before.repository.resolvedHead !== after.repository.resolvedHead
  ) {
    mutations.push({
      path: '.git/HEAD',
      stepId: step.id,
      kind: 'modified',
      allowed: false,
    });
  }
  // `refs/**` is external bookkeeping: a verify step cannot write refs, so a concurrent branch
  // creation by another worktree must not be attributed to this step (HEAD is checked above).
  return mutations.sort((left, right) => compareText(left.path, right.path));
}

function ensureParent(root: string, relative: string, exclusive = true): string {
  const components = relative.split('/');
  const filename = components.pop();
  if (filename === undefined) throw new Error(`invalid checkpoint path: ${relative}`);
  let current = root;
  for (const component of components) {
    current = path.join(current, component);
    if (fs.existsSync(current) || fs.lstatSync(path.dirname(current)).isDirectory()) {
      try {
        const stat = fs.lstatSync(current);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          if (!exclusive) throw new Error(`parent changed during repair of ${relative}`);
          fs.rmSync(current, { recursive: true, force: true });
          fs.mkdirSync(current);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        fs.mkdirSync(current);
      }
    }
  }
  return path.join(current, filename);
}

function atomicWrite(destination: string, contents: Buffer, mode: number): void {
  const temporary = path.join(path.dirname(destination), `.gennady-restore-${randomUUID()}`);
  try {
    fs.writeFileSync(temporary, contents, { flag: 'wx', mode });
    fs.renameSync(temporary, destination);
    fs.chmodSync(destination, mode);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function restoreCheckpoint(checkpoint: Checkpoint, owned?: ReadonlySet<string>): void {
  verifyCheckpointIntegrity(checkpoint);
  const { root, entries, indexPath: destinationIndex } = checkpoint.manifest;
  const drift = classifyRepositoryDrift(checkpoint.manifest.repository, repositoryIdentity(root));
  if (drift.fatal.length > 0) {
    throw new Error(
      `repository HEAD changed: ${drift.fatal.join(', ')}${describeExternalRefs(drift.externalRefs)}`
    );
  }
  // Restore the index first: a cancelled command may have made it unreadable, while the workspace
  // enumeration below deliberately uses the checkpoint's exact tracked-path identity.
  if (!owned)
    atomicWrite(
      destinationIndex,
      fs.readFileSync(path.join(checkpoint.directory, 'index')),
      checkpoint.manifest.indexMode
    );
  const current = owned ?? listedWorkspacePaths(root);
  for (const relative of [...current].sort((left, right) => right.length - left.length)) {
    if (entries[relative] === undefined) {
      fs.rmSync(path.join(root, ...relative.split('/')), { recursive: !owned, force: true });
    }
  }
  for (const relative of Object.keys(entries).sort(compareText)) {
    if (owned && !owned.has(relative)) continue;
    const entry = entries[relative];
    const destination = ensureParent(root, relative, !owned);
    if (entry.kind === 'file') {
      const existing = (() => {
        try {
          return fs.lstatSync(destination);
        } catch {
          return null;
        }
      })();
      if (existing?.isDirectory() || existing?.isSymbolicLink()) {
        if (owned) throw new Error(`destination changed during repair of ${relative}`);
        fs.rmSync(destination, { recursive: true, force: true });
      }
      atomicWrite(
        destination,
        fs.readFileSync(path.join(checkpoint.directory, entry.blob)),
        entry.mode
      );
    } else {
      fs.rmSync(destination, { recursive: true, force: true });
      fs.symlinkSync(entry.target, destination);
    }
  }
}

function removeCheckpoint(checkpoint: Checkpoint): void {
  fs.rmSync(checkpoint.directory, { recursive: true, force: true });
}

const CHECKPOINT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @purpose Parse a durable guard lock, rejecting any value that cannot be rendered safely. */
function parseLock(lockPath: string): WorkspaceLock | null {
  try {
    const value = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as Partial<WorkspaceLock>;
    if (
      value.kind !== 'workspace-guard-v1' ||
      typeof value.pid !== 'number' ||
      typeof value.root !== 'string' ||
      typeof value.checkpointId !== 'string' ||
      // The checkpoint id becomes a path segment in the operator-facing cleanup command; a crafted
      // value such as `../..` must make the lock unreadable instead of rendering `rm -rf` traversal.
      !CHECKPOINT_ID.test(value.checkpointId) ||
      (value.mode !== undefined &&
        value.mode !== 'workspace' &&
        value.mode !== 'shared' &&
        value.mode !== 'staged-candidate') ||
      (value.host !== undefined && typeof value.host !== 'string') ||
      typeof value.startedAt !== 'string' ||
      !Number.isFinite(Date.parse(value.startedAt)) ||
      (value.phase !== 'capturing' && value.phase !== 'ready' && value.phase !== 'restoring')
    ) {
      return null;
    }
    return value as WorkspaceLock;
  } catch {
    return null;
  }
}

/**
 * @purpose Prove whether the current workspace still equals the state a checkpoint captured.
 * @invariant Compares tracked and untracked-non-ignored paths, entry kinds, entry modes, the index
 * and refs; ignored output is never captured, read or restored.
 * @param checkpoint Integrity-checked checkpoint whose captured tree/index/refs are compared.
 * @returns Match flag plus every path that drifted, sorted and de-duplicated.
 */
function workspaceMatchesCheckpoint(
  checkpoint: Checkpoint,
  currentRoot: string
): {
  readonly matches: boolean;
  readonly changed: readonly string[];
} {
  const changed: string[] = [];
  const { manifest } = checkpoint;
  const current = new Set(listedWorkspacePaths(currentRoot));
  for (const relative of current) {
    const entry = manifest.entries[relative];
    if (entry === undefined) {
      changed.push(relative);
      continue;
    }
    const absolute = path.join(currentRoot, ...relative.split('/'));
    const stat = safeEntry(currentRoot, relative);
    if (stat === null) {
      changed.push(relative);
      continue;
    }
    if (entry.kind === 'symlink') {
      if (!stat.isSymbolicLink() || (stat.mode & 0o777) !== entry.mode) {
        changed.push(relative);
        continue;
      }
      if (sha256(`symlink\0${fs.readlinkSync(absolute)}`) !== entry.hash) changed.push(relative);
      continue;
    }
    if (!stat.isFile() || (stat.mode & 0o777) !== entry.mode) {
      changed.push(relative);
      continue;
    }
    if (sha256(fs.readFileSync(absolute)) !== entry.hash) changed.push(relative);
  }
  for (const relative of Object.keys(manifest.entries)) {
    if (!current.has(relative)) changed.push(relative);
  }
  try {
    if (sha256(fs.readFileSync(indexPath(currentRoot))) !== manifest.indexHash) {
      changed.push('(.git/index)');
    }
    changed.push(
      ...classifyRepositoryDrift(manifest.repository, repositoryIdentity(currentRoot)).fatal
    );
  } catch {
    changed.push('(<drift probe failed>)');
  }
  return { matches: changed.length === 0, changed: [...new Set(changed)].sort(compareText) };
}

/** @purpose Clock-slack bound between lock creation and a compared process start time. */
const LOCK_OWNER_TOLERANCE_MS = 1_000;

/** @purpose Cached kernel CLK_TCK; null means the platform could not report it. */
let cachedLinuxClockTicks: number | null | undefined;

/**
 * @purpose Resolve CLK_TCK once; never guess a tick rate that could misclassify a live owner.
 * @returns Kernel clock ticks per second, or null when `getconf` cannot report a trustworthy value.
 */
function linuxClockTicks(): number | null {
  if (cachedLinuxClockTicks !== undefined) return cachedLinuxClockTicks;
  try {
    const reported = Number(
      execFileSync('getconf', ['CLK_TCK'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    );
    cachedLinuxClockTicks = Number.isFinite(reported) && reported > 0 ? reported : null;
  } catch {
    cachedLinuxClockTicks = null;
  }
  return cachedLinuxClockTicks;
}

/**
 * @purpose Read one Linux process start time from /proc with a single cached getconf probe.
 * @invariant A missing CLK_TCK returns null instead of assuming 100, so the owner becomes `unproven`
 * rather than being misclassified from a wrong start time.
 * @param pid Process id recorded in a stale lock.
 * @returns Epoch milliseconds, or null when /proc cannot report a trustworthy value.
 */
function linuxProcessStartedAtMs(pid: number): number | null {
  try {
    const clockTicks = linuxClockTicks();
    if (clockTicks === null) return null;
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf-8');
    const close = stat.lastIndexOf(')');
    if (close < 0) return null;
    const fields = stat
      .slice(close + 2)
      .trim()
      .split(/\s+/);
    const startTicks = Number(fields[19] ?? '');
    const bootLine = fs
      .readFileSync('/proc/stat', 'utf-8')
      .split('\n')
      .find((line) => line.startsWith('btime '));
    const bootSeconds = Number(bootLine?.slice('btime '.length).trim() ?? '');
    if (!Number.isFinite(startTicks) || !Number.isFinite(bootSeconds)) return null;
    return bootSeconds * 1_000 + (startTicks / clockTicks) * 1_000;
  } catch {
    return null;
  }
}

/**
 * @purpose Read one process start time from the platform process table.
 * @invariant Linux prefers /proc (one cached getconf probe instead of spawning `ps`); other
 * platforms use `ps -o lstart=`. Returning null means "cannot prove", a distinct owner state.
 * @param pid Process id recorded in a stale lock.
 * @returns Epoch milliseconds, or null when this platform cannot report it.
 */
function processStartedAtMs(pid: number): number | null {
  if (process.platform === 'linux') return linuxProcessStartedAtMs(pid);
  try {
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (started === '') return null;
    const value = Date.parse(started);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * @purpose Classify the recorded lock owner without trusting a bare pid.
 * @invariant A live pid that started after the lock proves pid reuse, not ownership; another host is
 * `unknown`; a live pid whose start time cannot be read is `unproven`, never silently `live`.
 * @returns Dead, verifiably live, foreign-host or unprovable owner classification.
 */
function lockOwnerState(
  stale: WorkspaceLock,
  probe: (pid: number) => number | null
): 'dead' | 'live' | 'unknown' | 'unproven' {
  if (stale.host !== undefined && stale.host !== hostname()) return 'unknown';
  if (!pidAlive(stale.pid)) return 'dead';
  const lockStart = Date.parse(stale.startedAt);
  if (!Number.isFinite(lockStart)) return 'unproven';
  const processStart = probe(stale.pid);
  if (processStart === null) return 'unproven';
  return processStart > lockStart + LOCK_OWNER_TOLERANCE_MS ? 'dead' : 'live';
}

/**
 * @purpose Recover a lock whose owner process is gone, without ever clobbering user work.
 * @invariant The stale lock is claimed by atomic rename before inspection. A staged candidate
 * whose tree, index or refs drifted after capture is never restored; the operator gets the drift
 * list.
 * @param input Canonical root, the worktree-owned lock path and its checkpoint directory.
 * @returns Recovered state, or the actionable typed failure that keeps the lock visible.
 */
type StaleLockRecovery =
  | { readonly kind: 'recovered' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'error'; readonly error: WorkspaceProblem };

/**
 * @purpose List claim files a crashed or concurrent recovery may have left next to the canonical lock.
 * @param lockPath Canonical lock path inside the worktree-owned git directory.
 * @returns Absolute claim paths sorted for deterministic diagnostics.
 */
function recoveryClaims(lockPath: string): string[] {
  const directory = path.dirname(lockPath);
  const prefix = `${path.basename(lockPath)}.recovery-`;
  try {
    return fs
      .readdirSync(directory)
      .filter((name) => name.startsWith(prefix))
      .sort(compareText)
      .map((name) => path.join(directory, name));
  } catch {
    return [];
  }
}

/**
 * @purpose Recover a lock whose owner process is gone, without ever clobbering user work.
 * @invariant The lock is claimed by rename and a `restoring` lock is published before any mutation;
 * drifted staged candidates are refused with their paths; staged preflight never restores a
 * workspace checkpoint.
 * @param input Canonical root, worktree-owned lock/checkpoint paths, owner probe and staged policy.
 * @returns Recovered state, a retryable busy signal, or the actionable typed failure that keeps the
 *   lock visible.
 */
function recoverStaleLock(input: {
  readonly root: string;
  readonly lockPath: string;
  readonly checkpointsRoot: string;
  readonly processStartedAtMs: (pid: number) => number | null;
  /**
   * @purpose Staged pre-commit policy: never restore a workspace-mode checkpoint here.
   * @invariant User staged bytes are the commit candidate; restoring a workspace checkpoint captured
   * before them would silently discard that candidate, so the recovery fails with a typed error.
   */
  readonly stagedPreflight: boolean;
  readonly sharedWorkspace: boolean;
}): StaleLockRecovery {
  // The canonical path briefly disappears during claim publication. Serialize only
  // recovery on the stable worktree Git directory, never on the replaceable lock inode.
  if (
    !fs.existsSync(input.lockPath) &&
    !recoveryClaims(input.lockPath).length &&
    !fs.existsSync(input.lockPath)
  )
    return { kind: 'recovered' };
  if (!['darwin', 'linux'].includes(process.platform) || !fs.existsSync('/usr/bin/perl'))
    return recoverClaim(input);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(path.dirname(input.lockPath), 'r');
    execFileSync('/usr/bin/perl', ['-T', '-e', 'flock(STDIN, 6) or exit 1'], {
      stdio: [descriptor, 'ignore', 'pipe'],
    });
  } catch {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    return { kind: 'busy' };
  }
  try {
    return recoverClaim(input);
  } finally {
    fs.closeSync(descriptor);
  }
}

function recoverClaim(input: Parameters<typeof recoverStaleLock>[0]): StaleLockRecovery {
  const gitDirectory = path.dirname(input.lockPath);
  const displayLock = displayLockAreaPath(gitDirectory, input.lockPath);
  const claims = recoveryClaims(input.lockPath);
  if (!fs.existsSync(input.lockPath)) {
    if (claims.length === 0) return { kind: 'recovered' };
    // A recovery died between claiming the canonical lock and publishing its restoring lock.
    const adopted = claims
      .map((claim) => ({ claim, parsed: parseLock(claim) }))
      .filter((entry): entry is { claim: string; parsed: WorkspaceLock } => entry.parsed !== null)
      .sort((left, right) => compareText(left.claim, right.claim))[0];
    if (adopted === undefined || claims.length > 1) {
      return {
        kind: 'error',
        error: problem(
          'VERIFY_WORKSPACE_RESTORE_FAILED',
          `orphaned workspace recovery claim${claims.length === 1 ? '' : 's'} cannot be adopted safely (${claims.map((claim) => displayLockAreaPath(gitDirectory, claim)).join(', ')}); confirm no verify process is running, then remove ${claims.length === 1 ? 'it' : 'them'} with: rm -f ${claims.map((claim) => shellLockAreaPath(gitDirectory, claim)).join(' ')}`
        ),
      };
    }
    try {
      fs.renameSync(adopted.claim, input.lockPath);
    } catch {
      // Another process published a lock first; let the bounded acquisition retry decide.
      return { kind: 'busy' };
    }
  }
  const stale = parseLock(input.lockPath);
  if (stale === null) {
    return {
      kind: 'error',
      error: problem(
        'VERIFY_WORKSPACE_LOCKED',
        `workspace lock ${displayLock} is unreadable or incomplete; confirm no verify process is running, then remove it manually with: rm -f ${shellLockAreaPath(gitDirectory, input.lockPath)}`
      ),
    };
  }
  // Orphan claims for a dead owner are leftovers of an interrupted recovery; the canonical lock we
  // are inspecting now is the single source of truth, so drop them instead of leaving debris.
  for (const claim of recoveryClaims(input.lockPath)) {
    const claimLock = parseLock(claim);
    if (claimLock !== null && lockOwnerState(claimLock, input.processStartedAtMs) === 'dead') {
      fs.rmSync(claim, { force: true });
    }
  }
  const owner = lockOwnerState(stale, input.processStartedAtMs);
  const staleDirectory = path.join(input.checkpointsRoot, stale.checkpointId);
  const displayDirectory = displayLockAreaPath(gitDirectory, staleDirectory);
  const cleanup = `clear it explicitly with: rm -f ${shellLockAreaPath(gitDirectory, input.lockPath)} && rm -rf ${shellLockAreaPath(gitDirectory, staleDirectory)}`;
  if (owner === 'live') {
    return {
      kind: 'error',
      error: problem(
        'VERIFY_WORKSPACE_LOCKED',
        `another verify run holds the workspace lock at ${displayLock} (pid ${stale.pid}, ${describeHost(stale.host)}, started ${stale.startedAt}); wait for it to finish`
      ),
    };
  }
  if (owner === 'unproven') {
    return {
      kind: 'error',
      error: problem(
        'VERIFY_WORKSPACE_LOCKED',
        `workspace lock at ${displayLock} names pid ${stale.pid}, but this host cannot read that process start time (platform process probe unavailable), so its ownership cannot be proven; if you are sure no verify run is active, ${cleanup}`
      ),
    };
  }
  if (
    input.stagedPreflight &&
    (stale.mode ?? 'workspace') !== 'staged-candidate' &&
    stale.phase !== 'capturing'
  ) {
    return {
      kind: 'error',
      error: problem(
        'VERIFY_WORKSPACE_STALE_LOCK',
        `a workspace-mode verify run (pid ${stale.pid}) left a checkpoint at ${displayDirectory}; pre-commit staged mode refuses to restore it because that would overwrite the staged commit candidate — inspect the tree, then ${cleanup}`
      ),
    };
  }
  const claimedPath = `${input.lockPath}.recovery-${randomUUID()}`;
  const rootDrift = stale.root !== input.root;
  const published: WorkspaceLock = {
    kind: 'workspace-guard-v1',
    pid: process.pid,
    root: input.root,
    checkpointId: stale.checkpointId,
    phase: 'restoring',
    mode: stale.mode ?? 'workspace',
    host: hostname(),
    startedAt: new Date().toISOString(),
  };
  let userWorkDrift: string[] = [];
  try {
    if (path.dirname(staleDirectory) !== input.checkpointsRoot)
      throw new Error('invalid stale checkpoint id');
    try {
      fs.renameSync(input.lockPath, claimedPath);
    } catch (claimError) {
      // Another recovery claimed the canonical lock first; the acquisition retries in a bounded loop.
      if ((claimError as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'busy' };
      throw claimError;
    }
    // Publish the restoring claim immediately: without a canonical lock a second recovery could start
    // in parallel, and a SIGKILL here would otherwise leave only an undiscoverable `.recovery-*` file.
    try {
      fs.writeFileSync(input.lockPath, JSON.stringify(published), { flag: 'wx' });
    } catch (publishError) {
      const code = (publishError as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        // A fresh verify run won the canonical lock during our claim; abandon this recovery intact.
        fs.rmSync(claimedPath, { force: true });
        return { kind: 'busy' };
      }
      fs.rmSync(input.lockPath, { force: true });
      fs.renameSync(claimedPath, input.lockPath);
      throw publishError;
    }
    if (stale.phase === 'capturing') {
      // Capture never applied a step; the incomplete checkpoint is the only state to drop.
      fs.rmSync(staleDirectory, { recursive: true, force: true });
    } else {
      const checkpoint = rootDrift
        ? loadCheckpointRelocated(staleDirectory, stale.checkpointId, stale.root, input.root)
        : loadCheckpoint(staleDirectory, stale.checkpointId, input.root);
      if (input.sharedWorkspace || stale.mode === 'shared' || stale.mode === 'staged-candidate') {
        const state = workspaceMatchesCheckpoint(checkpoint, input.root);
        if (!state.matches) {
          userWorkDrift = [...state.changed];
          throw new Error(
            'staged candidate changed after the crashed run captured it; refusing to overwrite user work'
          );
        }
      } else if (stale.phase === 'ready' || stale.phase === 'restoring') {
        if (rootDrift) {
          throw new Error(
            'stale lock was captured for another worktree root; automatic checkpoint restore across a moved or pruned worktree is unsafe'
          );
        }
        if (owner === 'unknown') {
          throw new Error(
            `stale lock was created on ${describeHost(stale.host)}; this host cannot verify its owner, so automatic checkpoint restore is unsafe`
          );
        }
        restoreCheckpoint(checkpoint);
      }
      removeCheckpoint(checkpoint);
    }
    fs.rmSync(input.lockPath, { force: true });
    fs.rmSync(claimedPath, { force: true });
    return { kind: 'recovered' };
  } catch (recoveryError) {
    // Return the claim to its canonical path so the retained state stays discoverable and retryable.
    // Renaming over our own `restoring` lock is safe: nobody else could have published it while we
    // still held the canonical claim.
    try {
      fs.renameSync(claimedPath, input.lockPath);
    } catch {
      fs.rmSync(claimedPath, { force: true });
    }
    if (userWorkDrift.length > 0) {
      const relocated = rootDrift ? ' (captured in another worktree root)' : '';
      return {
        kind: 'error',
        error: problem(
          'VERIFY_WORKSPACE_STALE_LOCK',
          `stale ${stale.mode === 'staged-candidate' ? 'staged-candidate' : 'shared'} verify lock from a crashed run cannot be recovered automatically: the working tree changed after capture${relocated} (${userWorkDrift.join(', ')}); inspect the tree, then ${cleanup}`,
          userWorkDrift
        ),
      };
    }
    return {
      kind: 'error',
      error: problem(
        'VERIFY_WORKSPACE_RESTORE_FAILED',
        `cannot recover the previous workspace checkpoint; lock and checkpoint retained at ${displayLock} and ${displayDirectory}: ${sanitizeErrorText(input.root, gitDirectory, recoveryError)}. Confirm no verify process is running, then ${cleanup}`,
        rootDrift ? ['<external worktree root>'] : undefined
      ),
    };
  }
}

/**
 * @purpose Reconcile a crashed verification before writing a new attempt to its tracked ticket.
 * @invariant No file or index restoration. Real drift retains both versions and blocks the journal.
 * @param root Canonical project root of the ticket lease.
 */
export function recoverBeforeAttempt(root: string): void {
  if (!fs.existsSync(path.join(root, '.git'))) return;
  const directory = fs.realpathSync(git(root, ['rev-parse', '--absolute-git-dir']).trim());
  const result = recoverStaleLock({
    root: fs.realpathSync(root),
    lockPath: path.join(directory, 'gennady-workspace-guard.lock'),
    checkpointsRoot: path.join(directory, 'gennady-workspace-checkpoints'),
    processStartedAtMs,
    stagedPreflight: false,
    sharedWorkspace: true,
  });
  if (result.kind === 'error') throw new Error(result.error.code + ': ' + result.error.message);
  if (result.kind === 'busy') throw new Error('VERIFY_WORKSPACE_LOCKED: recovery in progress');
}

/**
 * @purpose Acquire the target executor's dirty-safe workspace transaction.
 * @invariant No stash/ref/reset/clean operation is used; ignored untracked output is preserved,
 * while every tracked path remains observable even when a later ignore rule matches it.
 * @param requestedRoot Repository path whose canonical Git toplevel is guarded.
 * @param [options] Embedding policy; production installs signal handlers by default.
 * @returns Live exclusive guard, or a typed acquisition/recovery failure.
 * @sideEffect IO: owns a gitdir lock and durable checkpoint until release/cancellation.
 */
export function acquireWorkspaceGuard(
  requestedRoot: string,
  options: WorkspaceGuardOptions = {}
): WorkspaceGuardAcquisition {
  let root: string;
  let gitDirectory: string;
  try {
    const [top, dir, ...extra] = git(requestedRoot, [
      'rev-parse',
      '--show-toplevel',
      '--absolute-git-dir',
    ])
      .trimEnd()
      .split(/\r?\n/);
    if (!top || !dir || extra.length) throw Error('Ambiguous Git workspace');
    root = fs.realpathSync(top);
    gitDirectory = fs.realpathSync(dir);
  } catch (error) {
    return {
      kind: 'error',
      error: problem(
        'VERIFY_WORKSPACE_NOT_GIT',
        `workspace guard requires a git repository: ${sanitizeErrorText(requestedRoot, requestedRoot, error)}`
      ),
    };
  }
  const lockPath = path.join(gitDirectory, 'gennady-workspace-guard.lock');
  const checkpointsRoot = path.join(gitDirectory, 'gennady-workspace-checkpoints');
  fs.mkdirSync(checkpointsRoot, { recursive: true });

  // Recover a leftover lock and publish our own inside a bounded retry loop. A concurrent recovery
  // can claim the stale lock between our rename and our publish, so the loser retries instead of
  // silently continuing; a staged preflight never restores a workspace-mode checkpoint (see
  // recoverStaleLock) because that would overwrite the commit candidate.
  const processStartProbe = options.processStartedAtMs ?? processStartedAtMs;
  const stagedPreflight = options.stagedCandidate === true;
  const displayLock = displayLockAreaPath(gitDirectory, lockPath);
  const checkpointId = randomUUID();
  const checkpointDirectory = path.join(checkpointsRoot, checkpointId);
  let lock: WorkspaceLock = {
    kind: 'workspace-guard-v1',
    pid: process.pid,
    root,
    checkpointId,
    phase: 'capturing',
    mode: stagedPreflight ? 'staged-candidate' : options.sharedWorkspace ? 'shared' : 'workspace',
    host: hostname(),
    startedAt: new Date().toISOString(),
  };
  const writeLock = (flag?: 'wx') => {
    if (flag === 'wx') {
      fs.writeFileSync(lockPath, JSON.stringify(lock), { flag });
      return;
    }
    const temporary = path.join(gitDirectory, `.gennady-workspace-lock-${randomUUID()}`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(lock), { flag: 'wx' });
      fs.renameSync(temporary, lockPath);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  };
  const dirtyStagedCandidate = (): WorkspaceProblem | null => {
    if (!stagedPreflight) return null;
    try {
      const outsideIndex = git(root, ['status', '--porcelain=v1', '--untracked-files=all'])
        .split('\n')
        .filter(Boolean)
        .filter((line) => line[0] === '?' || line[1] !== ' ');
      if (outsideIndex.length === 0) return null;
      return problem(
        'VERIFY_WORKSPACE_CHECKPOINT_FAILED',
        `DIRTY_INDEX_WORKTREE: pre-commit staged mode requires working tree == index; stage or remove these paths:\n${outsideIndex.join('\n')}`
      );
    } catch (error) {
      return problem(
        'VERIFY_WORKSPACE_CHECKPOINT_FAILED',
        `cannot prove staged candidate identity: ${sanitizeErrorText(root, gitDirectory, error)}`
      );
    }
  };
  const MAX_ACQUIRE_ATTEMPTS = 5;
  let acquired = false;
  let contention: WorkspaceProblem | null = null;
  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS && !acquired; attempt += 1) {
    const recovered = recoverStaleLock({
      root,
      lockPath,
      checkpointsRoot,
      processStartedAtMs: processStartProbe,
      stagedPreflight,
      sharedWorkspace: options.sharedWorkspace === true,
    });
    if (recovered.kind === 'error') return { kind: 'error', error: recovered.error };
    if (recovered.kind === 'busy') {
      contention = problem(
        'VERIFY_WORKSPACE_LOCKED',
        `workspace lock recovery raced with another process at ${displayLock}; retry the command`
      );
      continue;
    }
    const dirty = dirtyStagedCandidate();
    if (dirty !== null) return { kind: 'error', error: dirty };
    try {
      writeLock('wx');
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        return {
          kind: 'error',
          error: problem(
            'VERIFY_WORKSPACE_LOCKED',
            `cannot create the workspace lock at ${displayLock}: ${sanitizeErrorText(root, gitDirectory, error)}`
          ),
        };
      }
      contention = problem(
        'VERIFY_WORKSPACE_LOCKED',
        `another verify run holds the workspace lock at ${displayLock}; wait for it to finish or retry the command`
      );
    }
  }
  if (!acquired) {
    return {
      kind: 'error',
      error:
        contention ??
        problem(
          'VERIFY_WORKSPACE_LOCKED',
          `cannot acquire the workspace lock at ${displayLock} after ${MAX_ACQUIRE_ATTEMPTS} attempts`
        ),
    };
  }

  let checkpoint: Checkpoint;
  let active: ActiveStep | null = null;
  let closed = false;
  // Refs captured right before the active step's process tree starts; only that window is step-owned.
  let stepStartRefs: Readonly<Record<string, string>> | null = null;
  // Local refs the active step mutated and that still differ from the window baseline.
  let activeStepRefDrift: readonly string[] = [];
  const temporaryCheckpointDirectories = new Set<string>();
  const signalHandlers = new Map<'SIGINT' | 'SIGTERM', () => void>();
  const removeSignalHandlers = () => {
    for (const [signal, handler] of signalHandlers) process.off(signal, handler);
    signalHandlers.clear();
  };
  const updateLock = (phase: WorkspaceLock['phase'], next: Checkpoint = checkpoint) => {
    lock = { ...lock, checkpointId: next.id, phase };
    writeLock();
  };
  let retained = false;
  const cleanup = () => {
    if (!retained) removeCheckpoint(checkpoint);
    for (const directory of temporaryCheckpointDirectories) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
    temporaryCheckpointDirectories.clear();
    fs.rmSync(lockPath, { force: true });
    removeSignalHandlers();
    closed = true;
  };
  // A read-only step never owns user files. Only a declared repair may restore
  // its own matching paths, never the index or an unrelated file.
  let preserved = false;
  const restore = (): WorkspaceProblem | null => {
    preserved = false;
    try {
      verifyCheckpointIntegrity(checkpoint);
    } catch (error) {
      return problem(
        'VERIFY_WORKSPACE_RESTORE_FAILED',
        `checkpoint integrity failed before restore; workspace and index were not touched, lock retained for retry: ${sanitizeErrorText(root, gitDirectory, error)}`
      );
    }
    try {
      if (stepStartRefs !== null && activeStepRefDrift.length > 0) {
        const unresolved = attributableStepRefDrift(
          root,
          stepStartRefs,
          repositoryIdentity(root).refs
        );
        if (unresolved.length > 0) {
          return problem(
            'VERIFY_WORKSPACE_REPOSITORY_MUTATION',
            `step mutated repository refs (${unresolved
              .map((ref) => `.git/${ref}`)
              .join(
                ', '
              )}); ref rollback is forbidden — workspace and index were not touched, lock/checkpoint retained for operator recovery`,
            unresolved.map((ref) => `.git/${ref}`)
          );
        }
        activeStepRefDrift = [];
      }
      const drift = classifyRepositoryDrift(
        checkpoint.manifest.repository,
        repositoryIdentity(root)
      );
      if (drift.fatal.length > 0) {
        return problem(
          'VERIFY_WORKSPACE_REPOSITORY_MUTATION',
          `repository HEAD changed (${drift.fatal.join(', ')})${describeExternalRefs(drift.externalRefs)}; automatic ref rollback is forbidden — workspace and index were not touched, lock/checkpoint retained for operator recovery`,
          drift.fatal
        );
      }
    } catch (error) {
      return problem(
        'VERIFY_WORKSPACE_REPOSITORY_MUTATION',
        `cannot prove repository refs/HEAD identity; workspace and index were not touched, lock/checkpoint retained for operator recovery: ${sanitizeErrorText(root, gitDirectory, error)}`
      );
    }
    try {
      let owned: Set<string> | undefined;
      if (options.sharedWorkspace) {
        if (active?.boundary == null) {
          preserved = true;
        } else {
          const changes = mutationsBetween(
            checkpoint.manifest,
            captureManifest(root),
            active.step,
            active.boundary
          );
          preserved = changes.some((change) => !change.allowed);
          owned = new Set(
            changes.flatMap((change) =>
              change.previousPath ? [change.path, change.previousPath] : [change.path]
            )
          );
        }
        if (preserved) {
          // Cancellation can skip finishStep. Keep a recoverable original on drift,
          // but never accumulate snapshots from ordinary failed observations.
          retained = !workspaceMatchesCheckpoint(checkpoint, root).matches;
          active = null;
          return null;
        }
      }
      updateLock('restoring');
      restoreCheckpoint(checkpoint, owned);
      for (const directory of temporaryCheckpointDirectories) {
        fs.rmSync(directory, { recursive: true, force: true });
      }
      temporaryCheckpointDirectories.clear();
      active = null;
      updateLock('ready');
      return null;
    } catch (error) {
      return problem(
        'VERIFY_WORKSPACE_RESTORE_FAILED',
        `failed to restore exact workspace checkpoint; lock retained for retry: ${sanitizeErrorText(root, gitDirectory, error)}`
      );
    }
  };

  const validateStep = (
    step: PlannedVerifyStep
  ):
    | { readonly kind: 'ready'; readonly boundary: NormalizedBoundary | null }
    | { readonly kind: 'error'; readonly error: WorkspaceProblem } => {
    if (closed || active !== null) {
      return {
        kind: 'error',
        error: problem(
          'VERIFY_WORKSPACE_STEP_STATE',
          'workspace guard already has an active step or is closed'
        ),
      };
    }
    let boundary: NormalizedBoundary | null = null;
    if (step.effect === 'repair') {
      if (step.writes === undefined) {
        return {
          kind: 'error',
          error: problem(
            'VERIFY_WRITE_BOUNDARY_REQUIRED',
            `repair step ${step.id} must declare a non-empty write boundary`
          ),
        };
      }
      try {
        boundary = normalizeBoundary(root, step.writes);
      } catch (error) {
        return {
          kind: 'error',
          error: problem(
            'VERIFY_WRITE_BOUNDARY_UNSAFE',
            `unsafe write boundary for ${step.id}: ${sanitizeErrorText(root, gitDirectory, error)}`
          ),
        };
      }
    } else if (step.writes !== undefined) {
      return {
        kind: 'error',
        error: problem(
          'VERIFY_WRITE_BOUNDARY_UNSAFE',
          `non-repair step ${step.id} cannot declare a write boundary`
        ),
      };
    }
    return { kind: 'ready', boundary };
  };

  const guard: WorkspaceGuard = {
    toplevel: root,
    preflightStep(step) {
      const validated = validateStep(step);
      return validated.kind === 'error' ? validated : { kind: 'ready' };
    },
    beginStep(step) {
      const validated = validateStep(step);
      if (validated.kind === 'error') return validated;
      let startRefs: Readonly<Record<string, string>>;
      try {
        startRefs = repositoryIdentity(root).refs;
      } catch (error) {
        return {
          kind: 'error',
          error: problem(
            'VERIFY_WORKSPACE_REPOSITORY_MUTATION',
            `cannot capture repository refs before step ${step.id}: ${sanitizeErrorText(root, gitDirectory, error)}`
          ),
        };
      }
      stepStartRefs = startRefs;
      activeStepRefDrift = [];
      active = { step, boundary: validated.boundary };
      return { kind: 'ready' };
    },
    finishStep(stepId, result) {
      if (closed || active === null || active.step.id !== stepId) {
        return {
          kind: 'error',
          mutations: [],
          error: problem(
            'VERIFY_WORKSPACE_STEP_STATE',
            `step ${stepId} is not the active guarded step`
          ),
          restored: false,
        };
      }
      const armed = active;
      let candidate: Checkpoint | undefined;
      let observation: SnapshotManifest;
      try {
        if (armed.boundary === null) {
          verifyCheckpointPayload(checkpoint);
          observation = captureManifest(root);
        } else {
          const candidateId = randomUUID();
          const candidateDirectory = path.join(checkpointsRoot, candidateId);
          temporaryCheckpointDirectories.add(candidateDirectory);
          candidate = captureCheckpoint(root, candidateDirectory, candidateId, checkpoint);
          observation = candidate.manifest;
        }
      } catch (error) {
        const restoreError = restore();
        if (restoreError !== null) {
          return { kind: 'error', mutations: [], error: restoreError, restored: false };
        }
        return {
          kind: 'error',
          mutations: [],
          error: problem(
            'VERIFY_WORKSPACE_CHECKPOINT_FAILED',
            `cannot inspect step mutations: ${sanitizeErrorText(root, gitDirectory, error)}`
          ),
          restored: !preserved,
        };
      }
      const stepRefDrift =
        stepStartRefs === null
          ? []
          : attributableStepRefDrift(root, stepStartRefs, observation.repository.refs);
      activeStepRefDrift = stepRefDrift;
      const refMutations: VerifyMutation[] = stepRefDrift.map((ref) => {
        const previous = stepStartRefs?.[ref];
        const current = observation.repository.refs[ref];
        return {
          path: `.git/${ref}`,
          stepId: armed.step.id,
          kind: previous === undefined ? 'created' : current === undefined ? 'deleted' : 'modified',
          allowed: false,
        };
      });
      const mutations = [
        ...mutationsBetween(checkpoint.manifest, observation, armed.step, armed.boundary),
        ...refMutations,
      ];
      const unexpected = mutations.filter(
        (mutation) => !mutation.allowed || options.stagedCandidate === true
      );
      if (!result.succeeded || unexpected.length > 0) {
        const restoreError = restore();
        if (restoreError !== null) {
          return { kind: 'error', mutations, error: restoreError, restored: false };
        }
        if (candidate) {
          removeCheckpoint(candidate);
          temporaryCheckpointDirectories.delete(candidate.directory);
        }
        if (unexpected.length > 0) {
          retained = preserved;
          return {
            kind: 'violation',
            mutations,
            error: problem(
              'VERIFY_WORKSPACE_WRITE_VIOLATION',
              preserved
                ? `Workspace changed during ${stepId}: mutated paths outside its declared write boundary (${unexpected.map((mutation) => mutation.path).join(', ')}). Files and index preserved. Original bytes and index: ${displayLockAreaPath(gitDirectory, checkpoint.directory)}/manifest.json and sibling blobs/ and index. Inspect changes before retry.`
                : options.stagedCandidate === true
                  ? `pre-commit staged candidate is not converged: repair step ${stepId} would mutate ${unexpected
                      .map((mutation) => mutation.path)
                      .join(', ')}`
                  : `step ${stepId} mutated paths outside its declared write boundary: ${unexpected
                      .map((mutation) => mutation.path)
                      .join(', ')}`,
              unexpected.map((mutation) => mutation.path)
            ),
            restored: !preserved,
          };
        }
        return { kind: 'rolled-back', mutations };
      }

      const previous = checkpoint;
      if (candidate) {
        checkpoint = candidate;
        temporaryCheckpointDirectories.delete(candidate.directory);
      }
      active = null;
      stepStartRefs = null;
      activeStepRefDrift = [];
      updateLock('ready', checkpoint);
      if (candidate) removeCheckpoint(previous);
      return { kind: 'accepted', mutations };
    },
    cancel(signal) {
      if (closed) {
        return {
          kind: 'error',
          error: problem('VERIFY_WORKSPACE_STEP_STATE', 'workspace guard is already closed'),
        };
      }
      const restoreError = restore();
      if (restoreError !== null) return { kind: 'error', error: restoreError };
      cleanup();
      return { kind: 'cancelled', exitCode: signal === 'SIGINT' ? 130 : 143 };
    },
    release() {
      if (closed) return { kind: 'released' };
      if (active !== null) {
        const restoreError = restore();
        if (restoreError !== null) return { kind: 'error', error: restoreError };
      }
      cleanup();
      return { kind: 'released' };
    },
  };

  try {
    fs.mkdirSync(checkpointDirectory, { recursive: false, mode: 0o700 });
    checkpoint = captureCheckpoint(root, checkpointDirectory, checkpointId);
    updateLock('ready', checkpoint);
  } catch (error) {
    fs.rmSync(checkpointDirectory, { recursive: true, force: true });
    fs.rmSync(lockPath, { force: true });
    removeSignalHandlers();
    return {
      kind: 'error',
      error: problem(
        'VERIFY_WORKSPACE_CHECKPOINT_FAILED',
        `cannot capture the initial workspace checkpoint: ${sanitizeErrorText(root, gitDirectory, error)}`
      ),
    };
  }
  if (options.signalHandlers !== false) {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const handler = () => {
        const result = guard.cancel(signal);
        process.exit(result.kind === 'cancelled' ? result.exitCode : 1);
      };
      signalHandlers.set(signal, handler);
      process.once(signal, handler);
    }
  }
  return { kind: 'guard', guard };
}
