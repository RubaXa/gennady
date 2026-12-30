// @file: sdd-state command help output.
// @spec: CLI-SDD-STATE
// @consumers: help command

/**
 * @purpose Print CLI help for the sdd-state command.
 */
export function printHelp(): void {
  console.info('gennady sdd-state — Deterministic snapshot of SDD project state (for the router)');
  console.info('');
  console.info('Usage:');
  console.info(
    '  npx gennady sdd-state --package-update FILE.tgz   (compare with locked local archive before renaming or installing, never waives checks)'
  );
  console.info(
    '  npx gennady sdd-state --release-merged (dry run; local Git post-merge passes 0 to release recognized idle caches)'
  );
  console.info(
    '  npx gennady sdd-state --handoff origin/main (verify a clean committed feature before opening its MR)'
  );
  console.info(
    '  npx gennady sdd-state --parallel BASE   (read-only peer changes, decision IDs and Markdown conflicts, after git add)'
  );
  console.info(
    '  npx gennady sdd-state --prepare-worktree [PATH]   (omit for a suggestion, supply a fresh linked checkout to reuse dependencies from clean main/master)'
  );
  console.info(
    '  npx gennady sdd-state --start|--contract|--scope <manifest.json> <sha256> (clean base or changed files and protected base lines)'
  );
  console.info('  npx gennady sdd-state [project-root]   (root defaults to current directory)');
  console.info('');
  console.info(
    '  npx gennady sdd-state --approvals   (local project report, exit 1 for blockers or unavailable diagnostics)'
  );
  console.info('  npx gennady sdd-state --review-patch specs/app/app.spec.md | git apply --index');
  console.info(
    '  Only for new staged delegated decisions with snapshot: staged after independent review. Does not grant approval.'
  );
  console.info('Reports:');
  console.info('  FLOW_VERSION — v1 (tasks/ layout) or v2');
  console.info('  PORTAL       — whether specs/README.md exists (absent → project-setup route)');
  console.info(
    '  [READINESS]  — per-target AUTHORING_SCOPE readiness, optional all-approved AUTHORING_READY aggregate, EXECUTION_READY, and exact GATE_QUEUE owners'
  );
  console.info(
    '  [SCOPES]     — name · type · status (done/wip) · description · spec path, from the portal'
  );
  console.info(
    '  [SPEC_SCHEMA] — current / invalid V2 structure, affected paths, and exact owning-authoring route (only V1→V2 is migration)'
  );
  console.info('  NEXT         — next structural authoring or execution route');
  console.info(
    '  [PROBE]      — code/infra heuristics (CODE/INFRA present, dirs, configs), always included'
  );
  console.info(
    '  [SUMMARY]    — flow · portal · authoring/execution readiness · scope count · code/infra'
  );
  console.info('');
  console.info('Flags:');
  console.info('  --probe   accepted as a no-op (probe is always on) — kept for older directives');
  console.info('');
  console.info('Exit codes:');
  console.info('  0 snapshot emitted   2 bad project root   4 bad invocation');
}
