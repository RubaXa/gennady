// @file: sdd-verify command help output.
// @spec: CLI-SDD-VERIFY
// @consumers: help command

/** @purpose Print the task/phase-only SDD facade contract. */
export function printHelp(): void {
  console.info('gennady sdd-verify — Verify one SDD phase through the unified Verify engine');
  console.info('');
  console.info('Usage:');
  console.info(
    '  --batch <pairs> --recheck --commit <message> verifies staged work and commits via Git hooks. Logs in git-path gennady/runs.'
  );
  console.info('  npx gennady sdd-verify --task <ticket-path> --phase <PhaseID>');
  console.info('  npx gennady sdd-verify --batch \'[{"task":"path","phase":"P1"}]\'');
  console.info('  npx gennady sdd-verify --batch \'[{"task":"path","phase":"P1"}]\' --recheck');
  console.info(
    '  Recheck uses strict Rust observations for eligible DONE phases; otherwise it runs full Verify.'
  );
  console.info(
    '  Live progress on stderr. Stop at the first failed step, approval gate, error or cancellation.'
  );
  console.info(
    '  APPROVAL_REQUIRED: see grouped affected sets and changed inputs printed automatically. A single review can cover multiple decisions.'
  );
  console.info(
    '  Example: pending requires a decision, stale requires review of changed inputs, unbound requires sdd-state --review-patch after review.'
  );
  console.info('  Batch summary counts requested, attempted, notStarted and confirmed phases.');
  console.info(
    '  All requested phases must pass ownership, spec and readiness checks before execution.'
  );
  console.info(
    '  Optional ready-preflight runs once per invocation (local observe-only). Receipt warnings do not grant handoff.'
  );
  console.info('  A shared wave already admitted is finalized together. No later wave starts.');
  console.info('  GENNADY_SDD_BETA=1: use only the operator-authorized installed command once.');
  console.info(
    '  STOP on failure, approval, timeout, unknown or absent completion. Send known job ID, last event'
  );
  console.info(
    '  and log reference. Wait for the operator. No diagnostics, polling, delegation or retries.'
  );
  console.info(
    '  Outside beta, developers may fix declared product defects before a new explicit attempt.'
  );
  console.info('');
  console.info(
    '  --batch <pairs> --impact prints JSON test links since the last successful --recheck. No tests or receipts.'
  );
  console.info(
    '  --recheck may report current built-in Rust proofs without a new attempt. GENNADY_FORCE_RECHECK=1 forces execution.'
  );
  console.info('Phase mode:');
  console.info(
    '  The SDD facade validates task/phase/log identity, freezes exact scope and RuleSnapshot, resolves'
  );
  console.info(
    '  the composed selector, and calls the same planner, WorkspaceGuard, runner and VerifyRunReport'
  );
  console.info('  used by standalone `gennady verify`. It is not a second verification ladder.');
  console.info(
    '  One append-only EXECUTION_LOG attempt is opened before planning/readiness/spawn and terminalized'
  );
  console.info(
    '  as PASS/FAIL/BLOCKED/ENV_FAIL/TIMEOUT/VIOLATION/CANCELLED; proven orphan recovery alone writes'
  );
  console.info('  INTERRUPTED. Failed attempts remain after a later pass.');
  console.info(
    '  Exact Target Files plus Deleted Files choose affected providers; the resolved selector chooses'
  );
  console.info('  each provider DAG slice. The agent never chooses individual gates.');
  console.info(
    '  Declared repair steps may change only their bounded project-code write set. Ticket/control state'
  );
  console.info('  is owned only by this facade and its atomic SDD sinks.');
  console.info('');
  console.info('  Whole-project verification is `npx gennady verify --phase full`.');
  console.info(
    '  Default: observe space only. Explicit GENNADY_SDD_MANAGE_SCRATCH=1 on macOS creates and cleans a private scratch directory.'
  );
  console.info('');
  console.info(
    'Exit codes: 0 verified PASS · 1 terminal verification/preflight failure · 4 invalid invocation · 130 SIGINT · 143 SIGTERM'
  );
}
