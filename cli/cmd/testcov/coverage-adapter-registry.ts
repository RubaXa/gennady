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
 * @invariant Registry order is never a priority: exactly one available producer wins; with none
 *   available, a sole repository-precondition blocker is selected to show its teaching diagnostic;
 *   anything else stays ambiguous.
 * @param root Exact project root to inspect.
 * @param [adapters] Registry to evaluate; injectable for deterministic selection tests.
 * @returns Selected adapter, unsupported capability, or all ambiguous matches.
 */
export function selectCoverageAdapter(
  root: string,
  adapters: readonly CoverageAdapter[] = COVERAGE_ADAPTERS
): CoverageAdapterSelection {
  const matches = adapters
    .map((adapter) => ({ adapter, detection: adapter.detect(root) }))
    .filter(({ detection }) => detection.matched);
  if (matches.length === 1) return { kind: 'selected', adapter: matches[0]!.adapter };
  if (matches.length === 0) return { kind: 'unsupported', available: adapters.map(({ id }) => id) };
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
