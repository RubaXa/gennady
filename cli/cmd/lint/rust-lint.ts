// @file: Rust observation/repair runner for `gennady lint`: single-file rustfmt and package-scoped clippy.
// @spec: CLI-LINT
// @consumers: LintCommand

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  ERR_CLI_LINT_RUSTFMT,
  ERR_CLI_LINT_RUST_CLIPPY,
  ERR_CLI_LINT_RUST_MANIFEST,
  ERR_CLI_LINT_RUST_MODULE_GRAPH,
  ERR_CLI_LINT_RUST_TOOLCHAIN,
  type LintError,
} from './lint.types.ts';
import { matchesAnyGlob } from '../../../shared/common/glob-match.ts';

/** @purpose One completed process observation produced outside the contract-lint loop. */
export interface RustLintProcessResult {
  /** @purpose Exit status; null when the process could not be spawned, was killed, or timed out. */
  readonly status: number | null;
  /** @purpose Captured standard output. */
  readonly stdout: string;
  /** @purpose Captured standard error. */
  readonly stderr: string;
  /** @purpose Spawn failure detail (`ENOENT` for a missing executable). */
  readonly error?: string;
  /** @purpose Terminating signal when the process was killed. */
  readonly signal?: string;
}

/** @purpose Port for the cargo/rustfmt commands so tests never need a real toolchain. */
export interface RustLintExecutor {
  /**
   * @purpose Run one argv-safe command in an exact working directory.
   * @param command Executable name.
   * @param args Exact arguments.
   * @param cwd Working directory.
   * @returns Captured process result.
   */
  run(command: string, args: readonly string[], cwd: string): RustLintProcessResult;
}

const MAX_PROCESS_BUFFER = 16 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 120_000;

/** @purpose Default process-backed executor used by the CLI. */
export const defaultRustLintExecutor: RustLintExecutor = {
  run(command: string, args: readonly string[], cwd: string): RustLintProcessResult {
    const result = spawnSync(command, [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: MAX_PROCESS_BUFFER,
      timeout: PROCESS_TIMEOUT_MS,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      ...(result.error === undefined
        ? {}
        : {
            error:
              (result.error as NodeJS.ErrnoException).code === 'ENOENT'
                ? 'ENOENT'
                : result.error.message,
          }),
      ...(result.signal === null ? {} : { signal: result.signal }),
    };
  },
};

/** @purpose Lint invocation options for the Rust source family. */
export interface RustLintOptions {
  /** @purpose Apply the declared repairs (single-file rustfmt, package-scoped clippy --fix) before observation. */
  readonly autofix: boolean;
  /** @purpose Project root used to interpret repo-relative targets. */
  readonly cwd: string;
  /** @purpose Command executor; defaults to the process-backed one. */
  readonly executor?: RustLintExecutor;
  /** @purpose Run clippy observation (default true); formatting alone can be requested by tests. */
  readonly clippy?: boolean;
  /** @purpose Run rustfmt observation (default true); disabled only by focused tests. */
  readonly fmt?: boolean;
  /**
   * @purpose Staged pre-commit mode: repairs must not leave the selected file set, so the
   *   package-scoped `clippy --fix` repair is skipped and said out loud instead of mutating peers.
   */
  readonly staged?: boolean;
}

/** @purpose Result of observing the selected Rust sources. */
export interface RustLintResult {
  /** @purpose Observation errors, never repairs. */
  readonly errors: readonly LintError[];
  /** @purpose Number of files whose formatting repair was applied. */
  readonly autoFixed: number;
  /** @purpose Explicit non-fatal statements about skipped repairs. */
  readonly notes: readonly string[];
}

type CargoContext =
  | {
      readonly workspaceRoot: string;
      readonly packageRoot: string;
      readonly packageName: string;
      readonly edition: string;
    }
  | { readonly error: string };

type CargoMetadataTarget = {
  readonly src_path?: string;
};

type CargoMetadataPackage = {
  readonly name?: string;
  readonly edition?: string;
  readonly id?: string;
  readonly manifest_path?: string;
  readonly targets?: readonly CargoMetadataTarget[];
};

type CargoMetadata = {
  readonly packages?: readonly CargoMetadataPackage[];
  readonly workspace_members?: readonly string[];
};

/** @purpose Per-run memo of `cargo metadata` answers keyed by canonical package manifest. */
type CargoMetadataCache = Map<string, CargoMetadata | null>;

const FMT_DIFF = /^Diff in (.+?)(?: at line (\d+)|:(\d+)):?\s*$/;
const SHORT_DIAGNOSTIC =
  /^(?<file>[^:]+\.rs):(?<line>\d+):(?<col>\d+):\s*(?<level>error|warning)(?:\[(?<code>[^\]]+)\])?:\s*(?<message>.+)$/;

function normalizePath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

function absoluteTarget(file: string, cwd: string): string {
  return normalizePath(resolve(cwd, file));
}

function displayPath(absolute: string, cwd: string): string {
  const rel = relative(cwd, absolute);
  return (rel === '' ? absolute : rel).split(sep).join('/');
}

function cargoManifestText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  const line = text.split('\n').find((entry) => entry.trim() !== '');
  return line === undefined ? '' : line.trim();
}

/** @purpose Body of a top-level TOML section (`package`, `workspace`, `workspace.package`). */
function sectionBody(manifest: string, name: string): string | null {
  let inside = false;
  let found = false;
  const lines: string[] = [];
  for (const line of manifest.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      inside = trimmed === `[${name}]`;
      found = found || inside;
      continue;
    }
    if (inside) lines.push(line);
  }
  return found ? lines.join('\n') : null;
}

/** @purpose Read a TOML string field, accepting both double and single quotes. */
function quotedField(body: string, key: string): string | null {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'm').exec(body);
  return match === null ? null : (match[1] ?? match[2] ?? null);
}

/** @purpose Parse a TOML string-array value; `members = []` yields an empty list. */
function arrayValue(manifest: string, key: string): string[] | null {
  const start = new RegExp(`^\\s*${key}\\s*=\\s*\\[`, 'm').exec(manifest);
  if (start === null) return null;
  let cursor = start.index + start[0].length;
  let buffer = '';
  while (cursor < manifest.length) {
    const ch = manifest[cursor]!;
    buffer += ch;
    cursor += 1;
    if (ch === ']') break;
  }
  return [...buffer.matchAll(/(?:"([^"]*)"|'([^']*)')/g)].map(
    (match) => match[1] ?? match[2] ?? ''
  );
}

function normalizeMember(member: string): string {
  return member.trim().replace(/^\.\//, '').replace(/\/$/, '');
}

function manifestError(file: string, detail: string): LintError {
  return {
    file,
    line: 0,
    col: 0,
    severity: 'error',
    code: ERR_CLI_LINT_RUST_MANIFEST,
    message: `Cannot lint Rust source \`${file}\`: ${detail}. Put the file under a Cargo package or drop it from the lint scope; a skipped file cannot produce a clean verdict.`,
  };
}

function toolchainError(scope: string, tool: string): LintError {
  return {
    file: scope,
    line: 0,
    col: 0,
    severity: 'error',
    code: ERR_CLI_LINT_RUST_TOOLCHAIN,
    message: `Cannot observe Rust sources in \`${scope}\`: ${tool} is not on PATH. Install the pinned Rust toolchain (rustup + \`rustup component add rustfmt clippy\`) or run the project's declared Rust gates; a missing required toolchain is BLOCKED, never clean.`,
  };
}

/** @purpose Convert a spawn/kill/timeout result into a typed blocking error; null when completed. */
function spawnFailure(
  result: RustLintProcessResult,
  scope: string,
  tool: string
): LintError | null {
  if (result.status !== null) return null;
  if (result.error === 'ENOENT') return toolchainError(scope, tool);
  const detail =
    result.error !== undefined
      ? result.error
      : result.signal !== undefined
        ? `killed by signal ${result.signal}`
        : 'did not complete (killed or timed out)';
  return {
    file: scope,
    line: 0,
    col: 0,
    severity: 'error',
    code: ERR_CLI_LINT_RUST_TOOLCHAIN,
    message: `Cannot observe Rust sources in \`${scope}\`: ${tool} ${detail}. A spawn failure or timeout is BLOCKED, never clean.`,
  };
}

/** @purpose Ask cargo for the authoritative workspace membership and package facts. */
function readCargoMetadata(
  executor: RustLintExecutor,
  packageManifestPath: string,
  cwd: string
): CargoMetadata | null {
  const result = executor.run(
    'cargo',
    ['metadata', '--no-deps', '--format-version', '1', '--manifest-path', packageManifestPath],
    cwd
  );
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout) as CargoMetadata;
  } catch {
    return null;
  }
}

/**
 * @purpose Resolve the Cargo package and workspace that own one Rust source file.
 * @invariant `cargo metadata --no-deps` proves membership when an executor is available (auto-included
 *   path dependencies accepted); otherwise the `members`/`exclude` globs decide. A visibly foreign
 *   package fails closed.
 * @param absoluteFile Absolute Rust source path.
 * @param [executor] Optional diagnostic executor; `cargo metadata` makes membership authoritative.
 * @param [metadataCache] Per-run memo so one package pays for `cargo metadata` at most once.
 * @returns Cargo roots, package name and edition, or an exact teaching error.
 */
export function cargoContextFor(
  absoluteFile: string,
  executor?: RustLintExecutor,
  metadataCache?: CargoMetadataCache
): CargoContext {
  let cursor = dirname(absoluteFile);
  let packageRoot: string | null = null;
  let packageManifest: string | null = null;
  while (true) {
    const manifestPath = join(cursor, 'Cargo.toml');
    const text = cargoManifestText(manifestPath);
    if (text !== null) {
      if (sectionBody(text, 'package') !== null) {
        packageRoot = cursor;
        packageManifest = text;
        break;
      }
      return {
        error: `the nearest Cargo.toml (${manifestPath}) is a virtual workspace manifest, so the file is not inside a Cargo package`,
      };
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  if (packageRoot === null || packageManifest === null) {
    return {
      error: `no Cargo.toml found above ${absoluteFile}; a .rs file must belong to a Cargo package`,
    };
  }
  const packageSection = sectionBody(packageManifest, 'package')!;
  let packageName = quotedField(packageSection, 'name');
  if (packageName === null) {
    return { error: `${join(packageRoot, 'Cargo.toml')} has no [package] name` };
  }
  let workspaceRoot = packageRoot;
  let workspaceManifest = packageManifest;
  let scan = packageRoot;
  while (true) {
    const text =
      scan === packageRoot ? packageManifest : cargoManifestText(join(scan, 'Cargo.toml'));
    if (text !== null && /^\s*\[workspace\]/m.test(text)) {
      workspaceRoot = scan;
      workspaceManifest = text;
      break;
    }
    const parent = dirname(scan);
    if (parent === scan) break;
    scan = parent;
  }
  const inherited = sectionBody(workspaceManifest, 'workspace.package');
  const packageManifestPath = join(packageRoot, 'Cargo.toml');
  let metadata: CargoMetadata | null = null;
  if (executor !== undefined && workspaceRoot !== packageRoot) {
    const cacheKey = normalizePath(packageManifestPath);
    if (metadataCache?.has(cacheKey) === true) {
      metadata = metadataCache.get(cacheKey)!;
    } else {
      metadata = readCargoMetadata(executor, packageManifestPath, workspaceRoot);
      metadataCache?.set(cacheKey, metadata);
    }
  }
  let edition: string | null = null;
  let membership: boolean | null = null;
  if (metadata !== null && metadata.packages !== undefined) {
    const canonical = normalizePath(packageManifestPath);
    const own =
      metadata.packages.find(
        (entry) =>
          entry.manifest_path !== undefined && normalizePath(entry.manifest_path) === canonical
      ) ?? metadata.packages[0];
    if (own?.name !== undefined) packageName = own.name;
    if (own?.edition !== undefined) edition = own.edition;
    if (own?.id !== undefined && metadata.workspace_members !== undefined) {
      membership = metadata.workspace_members.includes(own.id);
    }
  }
  edition =
    edition ??
    quotedField(packageSection, 'edition') ??
    (inherited === null ? null : quotedField(inherited, 'edition')) ??
    '2021';
  if (workspaceRoot !== packageRoot && membership === null) {
    const relativePackage = relative(workspaceRoot, packageRoot).split(sep).join('/');
    const members = arrayValue(workspaceManifest, 'members');
    const excludes = arrayValue(workspaceManifest, 'exclude');
    const listed =
      members === null || matchesAnyGlob(relativePackage, members.map(normalizeMember));
    const excluded =
      excludes !== null && matchesAnyGlob(relativePackage, excludes.map(normalizeMember));
    if (!listed || excluded) {
      return {
        error: `the package at \`${relativePackage}\` is not a member of the workspace at \`${workspaceRoot}\` (check [workspace].members / [workspace].exclude); a package outside the workspace is never reported clean`,
      };
    }
  }
  if (membership === false) {
    const relativePackage = relative(workspaceRoot, packageRoot).split(sep).join('/');
    return {
      error: `the package at \`${relativePackage}\` is not a member of the workspace at \`${workspaceRoot}\` according to \`cargo metadata\`; a package outside the workspace is never reported clean`,
    };
  }
  return { workspaceRoot, packageRoot, packageName, edition };
}

/**
 * @purpose Pick the formatted text of one file from `rustfmt --emit stdout` sectioned output.
 * @invariant A header is the selected or an existing path; header-shaped content stays content.
 *   Only the selected section is written; a missing/foreign section yields null (typed error), never truncation.
 * @param stdout Captured `--emit stdout` output.
 * @param file Selected absolute Rust file.
 * @returns Formatted text with a trailing newline, or null when the single section is absent/foreign.
 */
function selectFormattedSection(stdout: string, file: string): string | null {
  const lines = stdout.split('\n');
  const sections: { path: string; lines: string[] }[] = [];
  let current: { path: string; lines: string[] } | null = null;
  for (const line of lines) {
    const header = /^(\/.*):$/.exec(line.trim());
    if (header !== null) {
      const candidate = normalizePath(header[1]!);
      // A real emitted header names the selected file or an existing source file (a child module
      // rustfmt printed despite skip_children). A doc/comment line such as `/// Returns the answer:`
      // trims to a header shape too, but its path does not exist — it is content, never a boundary.
      if (candidate === file || existsSync(candidate)) {
        current = { path: candidate, lines: [] };
        sections.push(current);
        continue;
      }
    }
    if (current !== null) {
      if (current.lines.length === 0 && line === '') continue;
      current.lines.push(line);
    }
  }
  const own = sections.find((section) => section.path === file);
  if (own === undefined) return null;
  let text = own.lines.join('\n');
  if (!text.endsWith('\n')) text += '\n';
  return text;
}

/**
 * @purpose Observe one selected file with `rustfmt --check`, keeping only diffs that belong to it.
 * @invariant rustfmt recursively reports diffs of out-of-line modules; a diff whose canonical path is
 *   not this file is ignored, so the error is never attributed to the wrong selected file.
 * @param file Selected absolute Rust file.
 * @param context Owning Cargo package facts.
 * @param cwd Project root for display paths.
 * @param executor Process port.
 * @returns A typed error when this exact file is unformatted or the formatter failed.
 */
function rustfmtObservation(
  file: string,
  context: Extract<CargoContext, { workspaceRoot: string }>,
  cwd: string,
  executor: RustLintExecutor
): LintError | null {
  const result = executor.run(
    'rustfmt',
    ['--edition', context.edition, '--check', '--config', 'skip_children=true', file],
    context.packageRoot
  );
  const spawn = spawnFailure(result, context.packageRoot, 'rustfmt');
  if (spawn !== null) return spawn;
  if (result.status === 0) return null;
  const shown = displayPath(file, cwd);
  const diffs = `${result.stdout}\n${result.stderr}`
    .split('\n')
    .map((line) => FMT_DIFF.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null);
  const own = diffs.find(
    (match) => normalizePath(resolve(context.packageRoot, match[1]!)) === file
  );
  if (own !== undefined) {
    const diffLine = Number(own[2] ?? own[3] ?? 0);
    return {
      file: shown,
      line: diffLine > 0 ? diffLine : 1,
      col: 1,
      severity: 'error',
      code: ERR_CLI_LINT_RUSTFMT,
      message: `rustfmt --check reports a formatting diff in ${shown}. Run the project formatter (or re-run with --autofix) and commit the result; formatting is a required gate.`,
    };
  }
  if (diffs.length > 0) {
    return {
      file: shown,
      line: 0,
      col: 0,
      severity: 'error',
      code: ERR_CLI_LINT_RUSTFMT,
      message: `rustfmt --check in \`${context.packageRoot}\` reported diffs for files outside the selected set (${diffs
        .map((match) => displayPath(normalizePath(resolve(context.packageRoot, match[1]!)), cwd))
        .join(
          ', '
        )}); per-file scope cannot be proven (skip_children was refused or ignored), so the observation is BLOCKED instead of clean.`,
    };
  }
  return {
    file: shown,
    line: 0,
    col: 0,
    severity: 'error',
    code: ERR_CLI_LINT_RUSTFMT,
    message: `rustfmt --check failed for ${shown} with exit ${String(result.status)}: ${firstLine(`${result.stderr}\n${result.stdout}`) || 'no diagnostic'}; a failing formatter observation is never clean.`,
  };
}

/**
 * @purpose Rewrite exactly one selected file from `rustfmt --emit stdout` output.
 * @invariant `--emit stdout` never writes files and never descends into out-of-line child modules,
 *   so staged repair cannot rewrite an unstaged peer; the output is written by this process only.
 * @param file Selected absolute Rust file.
 * @param context Owning Cargo package facts.
 * @param cwd Project root for display paths.
 * @param executor Process port.
 * @returns A typed error when the formatter produced no trustworthy formatted text.
 */
function rustfmtRepair(
  file: string,
  context: Extract<CargoContext, { workspaceRoot: string }>,
  cwd: string,
  executor: RustLintExecutor
): LintError | null {
  const result = executor.run(
    'rustfmt',
    ['--edition', context.edition, '--emit', 'stdout', '--config', 'skip_children=true', file],
    context.packageRoot
  );
  const spawn = spawnFailure(result, context.packageRoot, 'rustfmt');
  if (spawn !== null) return spawn;
  if (result.status !== 0) {
    return {
      file: displayPath(file, cwd),
      line: 0,
      col: 0,
      severity: 'error',
      code: ERR_CLI_LINT_RUSTFMT,
      message: `rustfmt failed to format ${displayPath(file, cwd)} with exit ${String(result.status)}: ${firstLine(`${result.stderr}\n${result.stdout}`) || 'no diagnostic'}.`,
    };
  }
  if (result.stdout.trim() === '') {
    return {
      file: displayPath(file, cwd),
      line: 0,
      col: 0,
      severity: 'error',
      code: ERR_CLI_LINT_RUSTFMT,
      message: `rustfmt produced no formatted output for ${displayPath(file, cwd)}; refusing to overwrite the selected file with empty text.`,
    };
  }
  const formatted = selectFormattedSection(result.stdout, file);
  if (formatted === null) {
    return {
      file: displayPath(file, cwd),
      line: 0,
      col: 0,
      severity: 'error',
      code: ERR_CLI_LINT_RUSTFMT,
      message: `rustfmt --emit stdout did not print a section for ${displayPath(file, cwd)}; refusing to overwrite the selected file with another module's text.`,
    };
  }
  writeFileSync(file, formatted);
  return null;
}

/** @purpose Hash one file's bytes for the post-repair scope check; null when it disappeared. */
function hashFile(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

function walkRustSources(directory: string, out: string[] = []): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'target' || entry.name === '.git') continue;
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      walkRustSources(absolute, out);
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      out.push(absolute);
    }
  }
  return out;
}

/** @purpose Snapshot every Rust source under the repaired package roots. */
function snapshotPackageSources(packageRoots: readonly string[]): Map<string, string | null> {
  const snapshot = new Map<string, string | null>();
  for (const root of [...new Set(packageRoots)].sort()) {
    for (const file of walkRustSources(root)) {
      snapshot.set(normalizePath(file), hashFile(file));
    }
  }
  return snapshot;
}

/**
 * @purpose Report clippy --fix writes outside the selected file set (no silent scope leak).
 * @param before Hashes captured before the repair passes.
 * @param packageRoots Packages the repair commands may touch.
 * @param selected Absolute selected files.
 * @param cwd Project root for display paths.
 * @returns Typed errors for out-of-scope writes and removals that hide the selection.
 */
function outOfScopeRepairs(
  before: ReadonlyMap<string, string | null>,
  packageRoots: readonly string[],
  selected: ReadonlySet<string>,
  cwd: string
): LintError[] {
  const after = snapshotPackageSources(packageRoots);
  const leaked = new Set<string>();
  for (const [path, hash] of after) {
    if (!selected.has(path) && before.get(path) !== hash) leaked.add(path);
  }
  for (const [path, hash] of before) {
    if (!selected.has(path) && after.get(path) !== hash) leaked.add(path);
  }
  const paths = [...leaked].sort().map((path) => displayPath(path, cwd));
  if (paths.length === 0) return [];
  return [
    {
      file: displayPath([...selected][0] ?? cwd, cwd),
      line: 0,
      col: 0,
      severity: 'error',
      code: ERR_CLI_LINT_RUST_CLIPPY,
      message: `cargo clippy --fix wrote files outside the lint selection: ${paths.join(', ')}. The selected files were repaired, but the package-scoped fixer changed peers — pass the whole package explicitly or revert these files; a scope leak is never silently accepted.`,
    },
  ];
}

function clippyErrors(
  output: string,
  workspaceRoot: string,
  cwd: string,
  selected: ReadonlySet<string>
): LintError[] {
  const errors: LintError[] = [];
  for (const rawLine of output.split('\n')) {
    const match = SHORT_DIAGNOSTIC.exec(rawLine.trimEnd());
    if (!match?.groups) continue;
    const absolute = normalizePath(resolve(workspaceRoot, match.groups.file));
    if (!selected.has(absolute)) continue;
    const lint = match.groups.code === undefined ? 'clippy' : match.groups.code;
    errors.push({
      file: displayPath(absolute, cwd),
      line: Number(match.groups.line),
      col: Number(match.groups.col),
      severity: 'error',
      code: ERR_CLI_LINT_RUST_CLIPPY,
      message: `cargo clippy reports ${match.groups.level} \`${lint}\`: ${match.groups.message}. Fix the code or — only with a recorded reason next to it — suppress the exact lint.`,
    });
  }
  return errors;
}

function sortedDiagnostics(output: string, workspaceRoot: string, cwd: string): LintError[] {
  const errors: LintError[] = [];
  for (const rawLine of output.split('\n')) {
    const match = SHORT_DIAGNOSTIC.exec(rawLine.trimEnd());
    if (!match?.groups) continue;
    const absolute = normalizePath(resolve(workspaceRoot, match.groups.file));
    const lint = match.groups.code === undefined ? 'clippy' : match.groups.code;
    errors.push({
      file: displayPath(absolute, cwd),
      line: Number(match.groups.line),
      col: Number(match.groups.col),
      severity: 'error',
      code: ERR_CLI_LINT_RUST_CLIPPY,
      message: `cargo clippy reports ${match.groups.level} \`${lint}\`: ${match.groups.message}.`,
    });
  }
  return errors;
}

function clippyArgs(
  context: Extract<CargoContext, { workspaceRoot: string }>,
  locked: boolean,
  fix: boolean
): string[] {
  const base = fix
    ? [
        'clippy',
        '--fix',
        '--allow-dirty',
        '--allow-staged',
        '--allow-no-vcs',
        '--package',
        context.packageName,
        '--all-targets',
      ]
    : ['clippy', '--package', context.packageName, '--all-targets', '--message-format=short'];
  return [...base, ...(locked ? ['--locked'] : []), ...(fix ? [] : ['--', '-D', 'warnings'])];
}

/**
 * @purpose Collect the crate-root files of one Cargo package.
 * @invariant Prefers `cargo metadata` targets; falls back to conventional layout so a metadata
 *   failure never invents a graph and never reports a reachable file as orphaned.
 * @param context Owning Cargo package facts.
 * @param executor Process port used for `cargo metadata`.
 * @param metadataCache Per-run metadata memo.
 * @returns Canonical module-graph root files (empty when the layout cannot be proven).
 */
function packageModuleRoots(
  context: Extract<CargoContext, { workspaceRoot: string }>,
  executor: RustLintExecutor,
  metadataCache: CargoMetadataCache
): string[] {
  const manifestPath = join(context.packageRoot, 'Cargo.toml');
  const key = normalizePath(manifestPath);
  let metadata = metadataCache.get(key);
  if (metadata === undefined) {
    metadata = readCargoMetadata(executor, manifestPath, context.workspaceRoot);
    metadataCache.set(key, metadata);
  }
  const canonical = normalizePath(manifestPath);
  const own =
    metadata?.packages?.find(
      (entry) =>
        entry.manifest_path !== undefined && normalizePath(entry.manifest_path) === canonical
    ) ?? metadata?.packages?.[0];
  const targets = (own?.targets ?? [])
    .map((target) => target.src_path)
    .filter((path): path is string => typeof path === 'string' && path !== '')
    .map((path) => normalizePath(path));
  if (targets.length > 0) return targets;
  const roots: string[] = [];
  for (const conventional of ['src/lib.rs', 'src/main.rs', 'build.rs']) {
    const path = join(context.packageRoot, conventional);
    if (existsSync(path)) roots.push(normalizePath(path));
  }
  for (const directory of ['src/bin', 'tests', 'examples', 'benches']) {
    const path = join(context.packageRoot, directory);
    let entries: Dirent[];
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.rs')) {
        roots.push(normalizePath(join(path, entry.name)));
      } else if (entry.isDirectory() && existsSync(join(path, entry.name, 'main.rs'))) {
        roots.push(normalizePath(join(path, entry.name, 'main.rs')));
      }
    }
  }
  return roots;
}

/**
 * @purpose Walk `mod` declarations from the crate roots and return every reachable source file.
 * @invariant Follows `mod name;` to `<dir>/name.rs` or `<dir>/name/mod.rs` and honours a preceding
 *   `#[path = "..."]`. Inline `mod name { ... }` bodies live in the already-reachable file.
 * @param roots Canonical crate-root files.
 * @returns Canonical files reachable from at least one root.
 */
function reachableRustModules(roots: readonly string[]): Set<string> {
  const reachable = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = normalizePath(queue.pop()!);
    if (reachable.has(file) || !existsSync(file)) continue;
    reachable.add(file);
    let text: string;
    try {
      text = readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    const directory = dirname(file);
    let pathAttribute: string | null = null;
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (line.startsWith('//')) continue;
      const attribute = /^#\[path\s*=\s*"([^"]+)"\]$/.exec(line);
      if (attribute !== null) {
        pathAttribute = resolve(directory, attribute[1]!);
        continue;
      }
      const declaration =
        /^(?:pub(?:\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s*;\s*$/.exec(line);
      if (declaration !== null) {
        if (pathAttribute !== null) {
          queue.push(pathAttribute);
          pathAttribute = null;
          continue;
        }
        const name = declaration[1]!;
        const flat = join(directory, `${name}.rs`);
        const nested = join(directory, name, 'mod.rs');
        if (existsSync(flat)) queue.push(flat);
        else if (existsSync(nested)) queue.push(nested);
        continue;
      }
      if (!line.startsWith('#[')) pathAttribute = null;
    }
  }
  return reachable;
}

/**
 * @purpose Observe (and optionally repair first) the selected Rust sources.
 * @invariant Repairs precede the only observation pass: rustfmt rewrites exactly the selected
 *   files from `--emit stdout`, package-scoped clippy --fix stays out of staged mode, and no
 *   pre-repair verdict is ever reported.
 * @param files Selected `.rs` sources (absolute or cwd-relative).
 * @param options Invocation options including the injected executor.
 * @returns Typed lint errors, the count of formatting repairs applied and explicit repair-scope notes.
 */
export function lintRustFiles(files: readonly string[], options: RustLintOptions): RustLintResult {
  const errors: LintError[] = [];
  const notes: string[] = [];
  let autoFixed = 0;
  if (files.length === 0) return { errors, autoFixed, notes };
  const executor = options.executor ?? defaultRustLintExecutor;
  const cwd = resolve(options.cwd);
  const metadataCache: CargoMetadataCache = new Map();
  const groups = new Map<
    string,
    { context: Extract<CargoContext, { workspaceRoot: string }>; selected: Set<string> }
  >();
  for (const file of files) {
    const absolute = absoluteTarget(file, cwd);
    const context = cargoContextFor(absolute, executor, metadataCache);
    if ('error' in context) {
      errors.push(manifestError(displayPath(absolute, cwd), context.error));
      continue;
    }
    const group = groups.get(context.packageRoot) ?? { context, selected: new Set<string>() };
    group.selected.add(absolute);
    groups.set(context.packageRoot, group);
  }
  const orderedGroups = [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
  // A selected `.rs` that no crate module graph reaches is never compiled by clippy: without an
  // explicit diagnostic only rustfmt would observe it and the run could claim clean.
  for (const [, group] of orderedGroups) {
    const roots = packageModuleRoots(group.context, executor, metadataCache);
    if (roots.length === 0) continue;
    const reachable = reachableRustModules(roots);
    for (const file of [...group.selected].sort()) {
      if (reachable.has(file)) continue;
      errors.push({
        file: displayPath(file, cwd),
        line: 0,
        col: 0,
        severity: 'error',
        code: ERR_CLI_LINT_RUST_MODULE_GRAPH,
        message: `selected file is not part of the crate module graph of \`${displayPath(group.context.packageRoot, cwd)}\`: no \`mod\` declaration reaches it, so cargo clippy never compiles it and only formatting was observed. Declare the module from the crate root or lint it through the target that owns it; a file outside the module graph is never reported clean.`,
      });
    }
  }
  if (options.autofix) {
    const repairSnapshot = new Map<string, Map<string, string | null>>();
    for (const [packageRoot] of orderedGroups) {
      repairSnapshot.set(packageRoot, snapshotPackageSources([packageRoot]));
    }
    for (const [, group] of orderedGroups) {
      for (const file of [...group.selected].sort()) {
        const repair = rustfmtRepair(file, group.context, cwd, executor);
        if (repair === null) autoFixed += 1;
        else errors.push(repair);
      }
    }
    for (const [, group] of orderedGroups) {
      const locked = existsSync(join(group.context.workspaceRoot, 'Cargo.lock'));
      if (options.clippy === false) continue;
      if (options.staged === true) {
        notes.push(
          `Rust repair scope: clippy --fix skipped in staged mode because it rewrites the whole package in \`${group.context.packageRoot}\`; formatting was repaired per selected file. Run clippy --fix outside --staged if the package needs clippy repairs; its success is silent, the observation below is the evidence.`
        );
        continue;
      }
      const repair = executor.run(
        'cargo',
        clippyArgs(group.context, locked, true),
        group.context.workspaceRoot
      );
      const spawn = spawnFailure(repair, group.context.workspaceRoot, 'cargo');
      if (spawn !== null) {
        errors.push(spawn);
        continue;
      }
      if (repair.status !== 0) {
        notes.push(
          `Rust repair scope: cargo clippy --fix in \`${group.context.packageRoot}\` exited ${String(repair.status)}; the observation below reports what remains. A successful fix is silent by design.`
        );
      }
    }
    if (options.fmt !== false) {
      for (const [, group] of orderedGroups) {
        for (const file of [...group.selected].sort()) {
          rustfmtRepair(file, group.context, cwd, executor);
        }
      }
    }
    for (const [packageRoot, group] of orderedGroups) {
      errors.push(
        ...outOfScopeRepairs(
          repairSnapshot.get(packageRoot) ?? new Map(),
          [packageRoot],
          group.selected,
          cwd
        )
      );
    }
  }
  for (const [, group] of orderedGroups) {
    if (options.fmt !== false) {
      for (const file of [...group.selected].sort()) {
        const observation = rustfmtObservation(file, group.context, cwd, executor);
        if (observation !== null) errors.push(observation);
      }
    }
    if (options.clippy === false) continue;
    const locked = existsSync(join(group.context.workspaceRoot, 'Cargo.lock'));
    const observation = executor.run(
      'cargo',
      clippyArgs(group.context, locked, false),
      group.context.workspaceRoot
    );
    const spawn = spawnFailure(observation, group.context.workspaceRoot, 'cargo');
    if (spawn !== null) {
      errors.push(spawn);
      continue;
    }
    const output = `${observation.stdout}\n${observation.stderr}`;
    const all = sortedDiagnostics(output, group.context.workspaceRoot, cwd);
    const own = clippyErrors(output, group.context.workspaceRoot, cwd, group.selected);
    if (own.length > 0) {
      errors.push(...own);
      continue;
    }
    if (observation.status !== 0) {
      const foreign = all.length;
      errors.push({
        file: displayPath(group.context.packageRoot, cwd),
        line: 0,
        col: 0,
        severity: 'error',
        code: ERR_CLI_LINT_RUST_CLIPPY,
        message: `cargo clippy failed in \`${group.context.packageRoot}\` with exit ${String(observation.status)}: ${firstLine(output) || 'no diagnostic'}${foreign > 0 ? ` (${String(foreign)} diagnostic(s) target files outside the selected set)` : ''}; a failing clippy observation is never a clean verdict regardless of which file carries the diagnostic.`,
      });
    }
  }
  return { errors, autoFixed, notes };
}

/**
 * @purpose Group selected files by owning Cargo package for scope diagnostics and tests.
 * @param files Selected `.rs` sources (absolute or cwd-relative).
 * @param cwd Project root used to resolve relative targets.
 * @returns One entry per owning package with its workspace root, package name and sorted files.
 */
export function groupByWorkspace(
  files: readonly string[],
  cwd: string
): { workspaceRoot: string; packageRoot: string; packageName: string; files: string[] }[] {
  const groups = new Map<
    string,
    { workspaceRoot: string; packageRoot: string; packageName: string; files: Set<string> }
  >();
  for (const file of files) {
    const absolute = absoluteTarget(file, cwd);
    const context = cargoContextFor(absolute);
    if ('error' in context) continue;
    const group = groups.get(context.packageRoot) ?? {
      workspaceRoot: context.workspaceRoot,
      packageRoot: context.packageRoot,
      packageName: context.packageName,
      files: new Set<string>(),
    };
    group.files.add(absolute);
    groups.set(context.packageRoot, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, files: [...group.files].sort() }))
    .sort((left, right) => left.packageRoot.localeCompare(right.packageRoot));
}
