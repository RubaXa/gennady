// @file: Rust observation/repair runner for `gennady lint`: rustfmt --check + clippy, rewrites via fmt/clippy --fix.
// @spec: CLI-LINT
// @consumers: LintCommand

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  ERR_CLI_LINT_RUSTFMT,
  ERR_CLI_LINT_RUST_CLIPPY,
  ERR_CLI_LINT_RUST_MANIFEST,
  ERR_CLI_LINT_RUST_TOOLCHAIN,
  type LintError,
} from './lint.types.ts';

/** @purpose One completed process observation produced outside the contract-lint loop. */
export interface RustLintProcessResult {
  /** @purpose Exit status; null when the process could not be spawned. */
  readonly status: number | null;
  /** @purpose Captured standard output. */
  readonly stdout: string;
  /** @purpose Captured standard error. */
  readonly stderr: string;
  /** @purpose Spawn failure detail (`ENOENT` for a missing executable). */
  readonly error?: string;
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

/** @purpose Default process-backed executor used by the CLI. */
export const defaultRustLintExecutor: RustLintExecutor = {
  run(command: string, args: readonly string[], cwd: string): RustLintProcessResult {
    const result = spawnSync(command, [...args], { cwd, encoding: 'utf8' });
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
    };
  },
};

/** @purpose Lint invocation options for the Rust source family. */
export interface RustLintOptions {
  /** @purpose Apply the declared repairs (cargo fmt, cargo clippy --fix) before the final observation. */
  readonly autofix: boolean;
  /** @purpose Project root used to interpret repo-relative targets. */
  readonly cwd: string;
  /** @purpose Command executor; defaults to the process-backed one. */
  readonly executor?: RustLintExecutor;
  /** @purpose Run clippy observation (default true); formatting alone can be requested by tests. */
  readonly clippy?: boolean;
}

/** @purpose Result of observing the selected Rust sources. */
export interface RustLintResult {
  /** @purpose Observation errors, never repairs. */
  readonly errors: readonly LintError[];
  /** @purpose Number of files whose formatting repair was applied. */
  readonly autoFixed: number;
}

type CargoContext = { readonly workspaceRoot: string } | { readonly error: string };

type CargoGroup = {
  readonly workspaceRoot: string;
  readonly files: readonly string[];
};

const FMT_DIFF = /^Diff in (.+?) at line (\d+):?\s*$/;
const SHORT_DIAGNOSTIC =
  /^(?<file>[^:]+\.rs):(?<line>\d+):(?<col>\d+):\s*(?<level>error|warning)(?:\[(?<code>[^\]]+)\])?:\s*(?<message>.+)$/;

/** @purpose Normalize one path to the canonical absolute form used for identity comparisons. */
function normalizePath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/** @purpose Normalize one target to an absolute path; relative targets resolve against the project root. */
function absoluteTarget(file: string, cwd: string): string {
  return normalizePath(resolve(cwd, file));
}

/** @purpose Repo/project-relative display path, always forward slashes. */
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

/**
 * @purpose Resolve the Cargo workspace root that owns one Rust source file.
 * @invariant Walks up from the file to the nearest `Cargo.toml`, then to the nearest ancestor manifest
 *   declaring `[workspace]`; a file outside any Cargo package is a teaching error, not a silent skip.
 * @param absoluteFile Absolute Rust source path.
 * @returns The workspace root to run cargo in, or an exact reason.
 */
export function cargoContextFor(absoluteFile: string): CargoContext {
  let packageRoot: string | null = null;
  let cursor = dirname(absoluteFile);
  while (true) {
    if (existsSync(join(cursor, 'Cargo.toml'))) {
      packageRoot = cursor;
      break;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  if (packageRoot === null) {
    return {
      error: `no Cargo.toml found above ${absoluteFile}; a .rs file must belong to a Cargo package`,
    };
  }
  let workspaceRoot = packageRoot;
  cursor = packageRoot;
  while (true) {
    const manifestPath = join(cursor, 'Cargo.toml');
    const manifest = cargoManifestText(manifestPath);
    if (manifest !== null && /^\s*\[workspace\]/m.test(manifest)) {
      workspaceRoot = cursor;
      break;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return { workspaceRoot };
}

function groupByWorkspace(files: readonly string[], cwd: string): CargoGroup[] {
  const groups = new Map<string, Set<string>>();
  for (const file of files) {
    const absolute = absoluteTarget(file, cwd);
    const context = cargoContextFor(absolute);
    if ('error' in context) {
      groups.clear();
      return [];
    }
    const group = groups.get(context.workspaceRoot) ?? new Set<string>();
    group.add(absolute);
    groups.set(context.workspaceRoot, group);
  }
  return [...groups.entries()]
    .map(([workspaceRoot, selected]) => ({ workspaceRoot, files: [...selected].sort() }))
    .sort((left, right) => left.workspaceRoot.localeCompare(right.workspaceRoot));
}

function toolchainMissing(result: RustLintProcessResult): boolean {
  return result.error === 'ENOENT';
}

function toolchainError(workspaceRoot: string): LintError {
  return {
    file: workspaceRoot,
    line: 0,
    col: 0,
    severity: 'error',
    code: ERR_CLI_LINT_RUST_TOOLCHAIN,
    message: `Cannot observe Rust sources in \`${workspaceRoot}\`: cargo is not on PATH. Install the pinned Rust toolchain (rustup) or run the project's declared Rust gates; a missing required toolchain is BLOCKED, never clean.`,
  };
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

function formatErrors(
  output: string,
  selected: ReadonlySet<string>,
  cwd: string
): { errors: LintError[]; files: Set<string> } {
  const errors: LintError[] = [];
  const files = new Set<string>();
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    const match = FMT_DIFF.exec(line);
    if (!match) continue;
    const absolute = normalizePath(match[1]!);
    if (!selected.has(absolute)) continue;
    const startLine = Number(match[2]!);
    files.add(absolute);
    errors.push({
      file: displayPath(absolute, cwd),
      line: Number.isInteger(startLine) && startLine > 0 ? startLine : 1,
      col: 1,
      severity: 'error',
      code: ERR_CLI_LINT_RUSTFMT,
      message: `cargo fmt --check reports a formatting diff in ${displayPath(absolute, cwd)}. Run \`cargo fmt --all\` (or re-run with --autofix) and commit the result; formatting is a required gate.`,
    });
  }
  return { errors, files };
}

function clippyErrors(output: string, workspaceRoot: string, cwd: string): LintError[] {
  const errors: LintError[] = [];
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trimEnd();
    const match = SHORT_DIAGNOSTIC.exec(line);
    if (!match?.groups) continue;
    const absolute = normalizePath(resolve(workspaceRoot, match.groups.file));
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

function cargoArgs(base: readonly string[], locked: boolean): string[] {
  return locked ? [...base, '--locked'] : [...base];
}

/**
 * @purpose Observe the selected Rust sources through rustfmt and clippy, repairing first when asked.
 * @invariant Read-only observation after an optional repair pass; every reported error maps back to the
 *   selected files, so unformatted or unlinted code can never be reported clean.
 * @param files Selected `.rs` sources (absolute or cwd-relative).
 * @param options Invocation options including the injected executor.
 * @returns Typed lint errors plus the count of formatting repairs actually applied.
 */
export function lintRustFiles(files: readonly string[], options: RustLintOptions): RustLintResult {
  if (files.length === 0) return { errors: [], autoFixed: 0 };
  const executor = options.executor ?? defaultRustLintExecutor;
  const cwd = resolve(options.cwd);
  const errors: LintError[] = [];
  let autoFixed = 0;

  const groups = new Map<string, Set<string>>();
  for (const file of files) {
    const absolute = absoluteTarget(file, cwd);
    const context = cargoContextFor(absolute);
    if ('error' in context) {
      errors.push(manifestError(displayPath(absolute, cwd), context.error));
      continue;
    }
    const group = groups.get(context.workspaceRoot) ?? new Set<string>();
    group.add(absolute);
    groups.set(context.workspaceRoot, group);
  }

  for (const workspaceRoot of [...groups.keys()].sort()) {
    const selected = groups.get(workspaceRoot)!;
    const locked = existsSync(join(workspaceRoot, 'Cargo.lock'));

    const fmtResult = executor.run('cargo', ['fmt', '--all', '--', '--check'], workspaceRoot);
    if (toolchainMissing(fmtResult)) {
      errors.push(toolchainError(workspaceRoot));
      continue;
    }
    const observation = formatErrors(`${fmtResult.stdout}\n${fmtResult.stderr}`, selected, cwd);
    if (options.autofix && observation.files.size > 0) {
      const repair = executor.run('cargo', ['fmt', '--all'], workspaceRoot);
      if (repair.status === 0) {
        autoFixed += observation.files.size;
        const recheck = executor.run('cargo', ['fmt', '--all', '--', '--check'], workspaceRoot);
        errors.push(...formatErrors(`${recheck.stdout}\n${recheck.stderr}`, selected, cwd).errors);
      } else {
        errors.push(...observation.errors);
        errors.push({
          file: displayPath(workspaceRoot, cwd),
          line: 0,
          col: 0,
          severity: 'error',
          code: ERR_CLI_LINT_RUSTFMT,
          message:
            `cargo fmt --all failed in \`${workspaceRoot}\` with exit ${String(repair.status)}: ${(repair.stderr || repair.stdout).trim().split('\n')[0] ?? ''}`.trim(),
        });
      }
    } else {
      errors.push(...observation.errors);
    }

    if (options.clippy !== false) {
      if (options.autofix) {
        executor.run(
          'cargo',
          cargoArgs(
            ['clippy', '--fix', '--allow-dirty', '--allow-staged', '--workspace', '--all-targets'],
            locked
          ),
          workspaceRoot
        );
      }
      const clippy = executor.run(
        'cargo',
        cargoArgs(
          [
            'clippy',
            '--workspace',
            '--all-targets',
            '--message-format=short',
            '--',
            '-D',
            'warnings',
          ],
          locked
        ),
        workspaceRoot
      );
      if (toolchainMissing(clippy)) {
        errors.push(toolchainError(workspaceRoot));
        continue;
      }
      const parsed = clippyErrors(`${clippy.stdout}\n${clippy.stderr}`, workspaceRoot, cwd);
      if (parsed.length > 0) {
        errors.push(...parsed);
      } else if (clippy.status !== 0) {
        errors.push({
          file: displayPath(workspaceRoot, cwd),
          line: 0,
          col: 0,
          severity: 'error',
          code: ERR_CLI_LINT_RUST_CLIPPY,
          message: `cargo clippy failed in \`${workspaceRoot}\` with exit ${String(clippy.status)}: ${(clippy.stderr || clippy.stdout).trim().split('\n')[0] ?? 'no diagnostic'}`,
        });
      }
    }
  }

  return { errors, autoFixed };
}

/** @purpose Group selected files by owning Cargo workspace — exported for scope diagnostics and tests. */
export { groupByWorkspace };
