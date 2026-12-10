// @file: Fail-closed adapter selection for platform-neutral testcov orchestration.
// @spec: CLI-TESTCOV
// @consumers: testcov.cmd.ts, coverage-adapter-registry.test.ts

import type { CoverageAdapter, CoverageAdapterSelection } from './coverage-adapter.types.ts';
import { istanbulCoverageAdapter } from './istanbul-coverage-adapter.ts';
import { llvmCovCoverageAdapter } from './llvm-cov-coverage-adapter.ts';
import { xccovCoverageAdapter } from './xccov-coverage-adapter.ts';

/**
 * @purpose Sole registration point; add future platform adapters without changing orchestration.
 * @invariant Registry order is never a priority: two matches stay ambiguous. The Rust adapter is
 *   selected from a root `Cargo.toml` and produces LCOV through `cargo llvm-cov --workspace`.
 */
const COVERAGE_ADAPTERS: readonly CoverageAdapter[] = [
  istanbulCoverageAdapter,
  xccovCoverageAdapter,
  llvmCovCoverageAdapter,
];

/**
 * @purpose Select exactly one adapter from concrete project/report evidence.
 * @invariant Registry order is never a priority: one available producer wins; a declared stack
 *   owning exactly one matched adapter disambiguates; otherwise ambiguity stays fail-closed.
 * @param root Exact project root to inspect.
 * @param [adapters] Registry to evaluate; injectable for deterministic selection tests.
 * @param [preferredStacks] Declared/detected stack ids that may disambiguate matched adapters.
 * @returns Selected adapter, unsupported capability, or all ambiguous matches.
 */
export function selectCoverageAdapter(
  root: string,
  adapters: readonly CoverageAdapter[] = COVERAGE_ADAPTERS,
  preferredStacks?: readonly string[]
): CoverageAdapterSelection {
  const matches = adapters
    .map((adapter) => ({ adapter, detection: adapter.detect(root) }))
    .filter(({ detection }) => detection.matched);
  if (matches.length === 1) return { kind: 'selected', adapter: matches[0]!.adapter };
  if (matches.length === 0) return { kind: 'unsupported', available: adapters.map(({ id }) => id) };
  if (preferredStacks !== undefined && preferredStacks.length > 0) {
    // A declared/detected stack is evidence, not registry order: when it owns exactly one matched
    // adapter, select that adapter so its own teaching diagnostic (or report) is used. Ambiguity
    // between several available producers survives only when no declared stack owns exactly one.
    const owned = matches
      .filter(
        ({ adapter }) => adapter.stackId !== undefined && preferredStacks.includes(adapter.stackId)
      )
      .sort(
        (a, b) =>
          preferredStacks.indexOf(a.adapter.stackId!) - preferredStacks.indexOf(b.adapter.stackId!)
      );
    if (owned.length === 1) return { kind: 'selected', adapter: owned[0]!.adapter };
  }
  const evaluated = matches.map((match) => ({
    ...match,
    capability: match.adapter.producerCapability(root),
  }));
  const available = evaluated.filter(({ capability }) => capability.kind === 'available');
  if (available.length === 1) return { kind: 'selected', adapter: available[0]!.adapter };
  if (available.length === 0) {
    const projectBlocked = evaluated.filter(
      ({ capability }) => capability.kind === 'unsupported' && capability.scope === 'project'
    );
    if (projectBlocked.length === 1) {
      return { kind: 'selected', adapter: projectBlocked[0]!.adapter };
    }
  }
  return {
    kind: 'ambiguous',
    matches: evaluated.map(({ adapter, detection }) => ({
      id: adapter.id,
      evidence: detection.evidence,
    })),
  };
}
