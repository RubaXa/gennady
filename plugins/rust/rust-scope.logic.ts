// @file: Scope resolution for Rust gates — whole workspace, or `-p <crate>` for exact phase files.
// @spec: CLI-VERIFY
// @consumers: rust-plugin, rust-plan.logic, rust-target.logic, resolve-multistack

import type { ScopeRequest, StackScope } from 'gennady/stack';
import type { RustProject } from './rust-detect.logic.ts';

/** Root-level files whose change invalidates every crate, so the scope widens to the workspace. */
const BUILD_DEFINITION_PATHS = new Set([
  'Cargo.toml',
  'Cargo.lock',
  'rust-toolchain.toml',
  'rust-toolchain',
  '.cargo/config.toml',
  'clippy.toml',
  '.clippy.toml',
  'rustfmt.toml',
  '.rustfmt.toml',
  'deny.toml',
  '.config/nextest.toml',
]);

/**
 * @purpose Plugin-owned Rust scope payload.
 * @consumer rust-plan.logic, rust-target.logic
 */
export type RustScope = StackScope & {
  /** @purpose Cargo package names to pass as `-p`; null means the whole workspace. */
  readonly packages: readonly string[] | null;
};

function normalize(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * @purpose Recognize a repo-relative path that belongs to the Rust stack's verification scope.
 * @param relative Repo-relative path using either separator.
 * @returns True for `.rs` sources and Cargo/toolchain/tool-config build definitions.
 */
export function isRustScopePath(relative: string): boolean {
  const normalized = normalize(relative);
  return (
    normalized.endsWith('.rs') ||
    BUILD_DEFINITION_PATHS.has(normalized) ||
    normalized.endsWith('/Cargo.toml')
  );
}

/**
 * @purpose Find the workspace member owning a file by longest directory prefix.
 * @param project Detected project.
 * @param file Normalized repo-relative file.
 * @returns The owning package name, or null when the owner is unknown or unnamed.
 */
function owningPackage(project: RustProject, file: string): string | null {
  let best: { depth: number; name: string | null } | null = null;
  for (const member of project.members) {
    if (member.dir !== '.' && !file.startsWith(`${member.dir}/`)) continue;
    const depth = member.dir === '.' ? 0 : member.dir.length;
    if (best === null || depth > best.depth) best = { depth, name: member.name };
  }
  return best?.name ?? null;
}

/**
 * @purpose Resolve the Rust scope: exact-file requests narrow to `-p <crate>`, the rest stay wide.
 * @invariant Narrowing happens only when every `.rs` target sits in a named workspace member and
 *   no build definition is in scope; any doubt widens to the whole workspace, never drops a crate.
 * @param project Detected Rust project.
 * @param request Requested scope.
 * @returns Stable package subset, or the whole-workspace scope.
 */
export function resolveRustScope(project: RustProject, request: ScopeRequest): RustScope {
  const whole = (note: string): RustScope => ({
    mode: request.mode,
    note,
    details: null,
    packages: null,
  });
  if (request.mode !== 'files') return whole(`${request.mode} workspace scope`);
  const targets = request.targets.map(normalize);
  const sources = targets.filter((target) => target.endsWith('.rs'));
  if (sources.length === 0) return whole('whole workspace (no .rs Target File)');
  if (targets.some((target) => !target.endsWith('.rs') && isRustScopePath(target))) {
    return whole('whole workspace (a Cargo/toolchain build definition is in scope)');
  }
  const packages = new Set<string>();
  for (const source of sources) {
    const owner = owningPackage(project, source);
    if (owner === null) return whole(`whole workspace (${source} is outside known members)`);
    packages.add(owner);
  }
  const sorted = [...packages].sort();
  return {
    mode: request.mode,
    note: `${sorted.length} package(s): ${sorted.join(', ')}`,
    details: null,
    packages: sorted,
  };
}
