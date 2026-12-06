// @file: Rust project detection — Cargo workspace/crate shape, members, toolchain and tool configs.
// @spec: CLI-VERIFY
// @consumers: rust-plugin, rust-scope.logic, rust-plan.logic, rust-target.logic, presets/rust

import fs from 'node:fs';
import path from 'node:path';
import type { StackDiagnostic } from 'gennady/stack';

/** Directories a `members` glob never expands into. */
const SKIP_DIRS = new Set(['target', 'node_modules', '.git']);

/** External executables the rust plugin resolves; the `cargo-*` ones are cargo subcommands. */
export type RustToolId = 'cargo' | 'rustfmt' | 'cargo-clippy' | 'cargo-nextest' | 'cargo-deny';

/**
 * @purpose A resolved external tool: absolute path, or null when PATH does not carry it.
 * @consumer rust-plan.logic, rust-target.logic, readiness
 */
export type RustTool = {
  /** @purpose Identifier of the tool this entry describes. */
  readonly id: RustToolId;
  /** @purpose Absolute path to the executable, or null when the tool is unavailable. */
  readonly bin: string | null;
};

/**
 * @purpose One Cargo package that belongs to the detected workspace.
 * @consumer rust-scope.logic (package narrowing), presets/rust (environment fingerprint)
 */
export type RustMember = {
  /** @purpose Repo-relative POSIX directory holding the member `Cargo.toml`; `.` is the root package. */
  readonly dir: string;
  /** @purpose `[package] name`, or null when the manifest does not state one literally. */
  readonly name: string | null;
};

/**
 * @purpose Everything gate planning, readiness and receipts need to know about a Cargo repository.
 * @consumer rust-plugin, rust-scope.logic, rust-plan.logic, rust-target.logic
 */
export type RustProject = {
  /** @purpose Absolute repository root — the directory holding the root `Cargo.toml`. */
  readonly root: string;
  /** @purpose `workspace` when the root manifest has a `[workspace]` table, else a single `crate`. */
  readonly kind: 'workspace' | 'crate';
  /** @purpose Packages of the workspace: expanded `members`, plus the root package when it has one. */
  readonly members: readonly RustMember[];
  /** @purpose Pinned toolchain file name (`rust-toolchain.toml` or legacy `rust-toolchain`), or null. */
  readonly toolchainFile: string | null;
  /** @purpose True when a root `deny.toml` exists — the only condition that plans `cargo deny`. */
  readonly denyConfig: boolean;
  /** @purpose True when `.config/nextest.toml` exists — tests then run through `cargo nextest`. */
  readonly nextestConfig: boolean;
  /** @purpose Root clippy config file name (`clippy.toml` or `.clippy.toml`), or null. */
  readonly clippyConfig: string | null;
  /** @purpose Root rustfmt config file name (`rustfmt.toml` or `.rustfmt.toml`), or null. */
  readonly rustfmtConfig: string | null;
  /** @purpose Resolved external tools, keyed by id. */
  readonly tools: Readonly<Record<RustToolId, RustTool>>;
  /** @purpose Environment problems detected before any gate runs. */
  readonly diagnostics: readonly StackDiagnostic[];
};

function readTextOrNull(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function firstExisting(root: string, names: readonly string[]): string | null {
  return names.find((name) => isFile(path.join(root, name))) ?? null;
}

/**
 * @purpose Cut one top-level TOML table body out of a manifest without a TOML parser.
 * @invariant Line-based: the body runs from the `[name]` header to the next line starting a table.
 *   Good enough for `[workspace]`/`[package]`; inline tables and dotted headers are not modelled.
 * @param manifest Cargo.toml contents.
 * @param name Exact table name.
 * @returns Table body, or null when the manifest has no such table.
 */
function tomlTable(manifest: string, name: string): string | null {
  const lines = manifest.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().replace(/\s*#.*$/, '') === `[${name}]`);
  if (start < 0) return null;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*\[/.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

/**
 * @purpose Read one string-array key (`members = ["a", "b/*"]`, possibly multi-line) from a table body.
 * @param table Table body from `tomlTable`.
 * @param key Array key name.
 * @returns Literal string items in document order; empty when the key is absent.
 */
function tomlStringArray(table: string, key: string): string[] {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*\\[([^\\]]*)\\]`, 'm').exec(table);
  if (!match) return [];
  const body = (match[1] ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n');
  return [...body.matchAll(/"([^"]*)"|'([^']*)'/g)].map((item) => item[1] ?? item[2] ?? '');
}

function packageName(manifestPath: string): string | null {
  const manifest = readTextOrNull(manifestPath);
  const table = manifest === null ? null : tomlTable(manifest, 'package');
  if (table === null) return null;
  return /^\s*name\s*=\s*["']([^"']+)["']/m.exec(table)?.[1] ?? null;
}

function segmentMatcher(segment: string): RegExp {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`);
}

/**
 * @purpose Expand one `members`/`exclude` entry (literal path or `crates/*` style glob) via the fs.
 * @invariant Only directories are returned; `*`/`?` match inside one path segment, never across.
 * @param root Absolute repository root.
 * @param pattern Repo-relative member pattern.
 * @returns Sorted repo-relative POSIX directories matching the pattern.
 */
function expandMemberPattern(root: string, pattern: string): string[] {
  const segments = pattern
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) return [];
  let candidates = [''];
  for (const segment of segments) {
    const next: string[] = [];
    for (const candidate of candidates) {
      const absolute = path.join(root, candidate);
      if (!/[*?]/.test(segment)) {
        next.push(candidate === '' ? segment : `${candidate}/${segment}`);
        continue;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(absolute, { withFileTypes: true });
      } catch {
        continue;
      }
      const matcher = segmentMatcher(segment);
      for (const entry of entries) {
        if (!entry.isDirectory() || SKIP_DIRS.has(entry.name) || !matcher.test(entry.name)) {
          continue;
        }
        next.push(candidate === '' ? entry.name : `${candidate}/${entry.name}`);
      }
    }
    candidates = next;
  }
  return candidates.filter((candidate) => candidate !== '').sort();
}

/**
 * @purpose List the workspace packages: expanded `members` minus `exclude`, plus a root package.
 * @param root Absolute repository root.
 * @param manifest Root Cargo.toml contents.
 * @returns Members sorted by directory; a member directory without a `Cargo.toml` is dropped.
 */
function discoverMembers(root: string, manifest: string): RustMember[] {
  const workspace = tomlTable(manifest, 'workspace');
  const excluded = new Set(
    workspace === null
      ? []
      : tomlStringArray(workspace, 'exclude').flatMap((pattern) =>
          expandMemberPattern(root, pattern)
        )
  );
  const dirs = new Set<string>(
    workspace === null
      ? []
      : tomlStringArray(workspace, 'members')
          .flatMap((pattern) => expandMemberPattern(root, pattern))
          .filter((dir) => !excluded.has(dir) && isFile(path.join(root, dir, 'Cargo.toml')))
  );
  const members: RustMember[] = [...dirs]
    .sort()
    .map((dir) => ({ dir, name: packageName(path.join(root, dir, 'Cargo.toml')) }));
  if (tomlTable(manifest, 'package') !== null) {
    members.unshift({ dir: '.', name: packageName(path.join(root, 'Cargo.toml')) });
  }
  return members;
}

/**
 * @purpose Resolve an executable by scanning PATH — never by spawning `which` or the tool itself.
 * @param id Tool identifier, also the binary name.
 * @returns Resolved tool; `bin` is null when no PATH entry carries an executable of that name.
 */
function resolveTool(id: RustToolId): RustTool {
  for (const entry of (process.env['PATH'] ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(entry, id);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return { id, bin: candidate };
    } catch {
      continue;
    }
  }
  return { id, bin: null };
}

function collectDiagnostics(tools: Readonly<Record<RustToolId, RustTool>>): StackDiagnostic[] {
  const diagnostics: StackDiagnostic[] = [];
  // #region START_TOOLCHAIN_MISSING — invariant: no toolchain means no verdict, never a pass
  if (tools.cargo.bin === null) {
    diagnostics.push({
      code: 'TOOLCHAIN_MISSING',
      message: 'cargo was not found in PATH — fmt, check, clippy, test and deny cannot run.',
      fix: 'Install the Rust toolchain with rustup (https://rustup.rs) and make `cargo --version` succeed.',
      blocking: true,
    });
  }
  // #endregion END_TOOLCHAIN_MISSING
  if (tools.rustfmt.bin === null) {
    diagnostics.push({
      code: 'RUSTFMT_MISSING',
      message: 'rustfmt was not found in PATH — `cargo fmt` cannot check or repair formatting.',
      fix: 'Install it with `rustup component add rustfmt`.',
    });
  }
  return diagnostics;
}

/**
 * @purpose Inspect a repository and describe everything the rust gate planner needs to know.
 * @invariant Runs no processes: only reads manifests/config names and scans PATH entries.
 * @param root Absolute repository root to inspect.
 * @returns Project description, or null when there is no root `Cargo.toml`.
 */
export function detectRustProject(root: string): RustProject | null {
  const manifest = readTextOrNull(path.join(root, 'Cargo.toml'));
  if (manifest === null) return null;
  const tools: Record<RustToolId, RustTool> = {
    cargo: resolveTool('cargo'),
    rustfmt: resolveTool('rustfmt'),
    'cargo-clippy': resolveTool('cargo-clippy'),
    'cargo-nextest': resolveTool('cargo-nextest'),
    'cargo-deny': resolveTool('cargo-deny'),
  };
  return {
    root,
    kind: tomlTable(manifest, 'workspace') === null ? 'crate' : 'workspace',
    members: discoverMembers(root, manifest),
    toolchainFile: firstExisting(root, ['rust-toolchain.toml', 'rust-toolchain']),
    denyConfig: isFile(path.join(root, 'deny.toml')),
    nextestConfig: isFile(path.join(root, '.config', 'nextest.toml')),
    clippyConfig: firstExisting(root, ['clippy.toml', '.clippy.toml']),
    rustfmtConfig: firstExisting(root, ['rustfmt.toml', '.rustfmt.toml']),
    tools,
    diagnostics: collectDiagnostics(tools),
  };
}
