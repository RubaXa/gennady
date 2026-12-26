// @file: Help for controlled disposable SDD artifact resources.
// @spec: CLI-SDD-VERIFY
// @consumers: CLI help
/** @purpose Explain the explicit scratch adapter and read-only status. */
export function printHelp(): void {
  console.info('gennady sdd-artifacts — inspect or run a synchronous disposable resource');
  console.info('  gennady sdd-artifacts status --json');
  console.info('  gennady sdd-artifacts run [--disposable-cargo] -- <program> [args...]');
  console.info('  status is read-only and does not remove resources. No shell is used by run.');
  console.info(
    '  --disposable-cargo sets CARGO_TARGET_DIR only when it is absent; inherited targets remain external.'
  );
  console.info(
    '  GENNADY_SDD_SCRATCH is private for synchronous consumers; background processes require a separate lease.'
  );
  console.info(
    '  SwiftPM and Clang caches are external and reusable; keep their paths outside managed scratch.'
  );
  console.info(
    '  Existing caches, project targets, application output, logs and receipts are not cleaned.'
  );
  console.info(
    '  Managed scratch currently requires macOS; retained cleanup is reported on stderr.'
  );
}
