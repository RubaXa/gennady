// @file: StackPlugin implementation for Cargo repositories — wires detect, scope, plan and target.
// @spec: CLI-VERIFY
// @consumers: stack-registry

import type { StackDetection, StackPlugin } from 'gennady/stack';
import { detectRustProject, type RustProject } from './rust-detect.logic.ts';
import { RUST_GATE_ORDER, planRustGates } from './rust-plan.logic.ts';
import { isRustScopePath, resolveRustScope, type RustScope } from './rust-scope.logic.ts';
import { createRustVerifyPreset, evaluateRustReadiness } from './rust-target.logic.ts';

/**
 * @purpose Build the `key: value` summary lines shown for a detected Cargo project.
 * @param project Detected project.
 * @returns Human-readable summary lines.
 */
function summarize(project: RustProject): string[] {
  const shown = project.members.slice(0, 8).map((member) => member.name ?? member.dir);
  const more = project.members.length - shown.length;
  return [
    `kind:      ${project.kind}`,
    `members:   ${shown.join(', ') || '(none)'}${more > 0 ? ` … (+${more} more)` : ''}`,
    `toolchain: ${project.toolchainFile ?? '(not pinned)'}`,
    `test:      ${project.nextestConfig ? 'cargo nextest run (.config/nextest.toml)' : 'cargo test'}`,
    `deny:      ${project.denyConfig ? 'deny.toml' : '(no deny.toml — cargo deny is not planned)'}`,
    `configs:   ${[project.clippyConfig, project.rustfmtConfig].filter(Boolean).join(', ') || '(tool defaults)'}`,
  ];
}

/**
 * @purpose StackPlugin for Rust repositories. Detection: `<root>/Cargo.toml` exists.
 * @implements {StackPlugin} in plugins/rust/specs/rust.spec.md
 * @invariant detect() runs no processes: planning must never execute repo-supplied code, and the
 *   plugin must stay fully usable on a machine without a Rust toolchain.
 * @consumer stack-registry
 */
export const rustPlugin: StackPlugin = {
  id: 'rust',
  filterTests(argv, filter) {
    if (
      argv[0]?.split('/').at(-1) !== 'cargo' ||
      (argv[1] !== 'test' && !(argv[1] === 'nextest' && argv[2] === 'run')) ||
      argv.includes('--') ||
      argv.includes('--no-run')
    )
      return;
    return {
      argv: [...argv, '--', filter],
      executed:
        argv[1] === 'nextest'
          ? (output) =>
              /^\s*Summary\s+\[[^\]]+\]\s+[1-9]\d* tests? run: [1-9]\d* passed\b/m.test(output)
          : (output) => /^test result: ok\. [1-9]\d* passed;/m.test(output),
    };
  },
  marker: 'Cargo.toml',
  description:
    'cargo fmt --check, cargo check, cargo clippy -D warnings, cargo test | nextest, cargo deny; -p <crate> scoping',

  gateIds: RUST_GATE_ORDER,

  detect(root: string): StackDetection | null {
    const project = detectRustProject(root);
    if (project === null) return null;
    return {
      stack: 'rust',
      root,
      summary: summarize(project),
      diagnostics: project.diagnostics,
      details: project,
    };
  },

  verify: {
    resolveScope(detection, request) {
      return resolveRustScope(detection.details as RustProject, request);
    },
    planGates(detection, scope, options) {
      return planRustGates(detection.details as RustProject, scope as RustScope, options);
    },
  },
  target: {
    affectsScope(_detection, scope) {
      return scope.mode === 'all' || scope.files.length === 0 || scope.files.some(isRustScopePath);
    },
    createPreset: createRustVerifyPreset,
    evaluateReadiness: evaluateRustReadiness,
  },
};
