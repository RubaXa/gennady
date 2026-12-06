// @file: Fail-closed adapter selection for platform-neutral testcov orchestration.
// @spec: CLI-TESTCOV
// @consumers: testcov.cmd.ts, coverage-adapter-registry.test.ts

import type { CoverageAdapter, CoverageAdapterSelection } from './coverage-adapter.types.ts';
import { istanbulCoverageAdapter } from './istanbul-coverage-adapter.ts';
import { xccovCoverageAdapter } from './xccov-coverage-adapter.ts';

/** @purpose Sole registration point; add future platform adapters without changing orchestration. */
// TODO(R10/C8, rust coverage): add an llvm-cov adapter for Rust projects. Producer:
// `cargo llvm-cov --workspace --json --output-path <file>`; report shape: `data[].files[]` with
// `filename` and `summary.lines.percent`. It maps onto `CoverageAdapter` like Istanbul: `parseReport`
// reads `data[].files[]`, `fileDetail` decodes per-line segment hits, `parseTestResults` returns the
// typed unsupported capability (llvm-cov carries no test counts), `resolveSource` normalizes absolute
// report paths against the project root. The full contract also needs detect/artifacts/producer/
// traversal/staleSources plus fixtures, so it is deliberately not half-implemented; Rust projects keep
// their own `cargo xtask coverage` threshold until this lands.
const COVERAGE_ADAPTERS: readonly CoverageAdapter[] = [
  istanbulCoverageAdapter,
  xccovCoverageAdapter,
];

/**
 * @purpose Select exactly one adapter from concrete project/report evidence.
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
  return {
    kind: 'ambiguous',
    matches: matches.map(({ adapter, detection }) => ({
      id: adapter.id,
      evidence: detection.evidence,
    })),
  };
}
