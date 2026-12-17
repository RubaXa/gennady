// @file: sdd-task command help output.
// @spec: CLI-SDD-TASK
// @consumers: help command

/**
 * @purpose Print CLI help for the sdd-task command.
 */
export function printHelp(): void {
  console.info('gennady sdd-task — Emit a ticket planning surface for the execute orchestrator');
  console.info(
    'Legacy V1 scopes are migration-blocked, never pickable; historical simulation files are inspection-only.'
  );
  console.info('An already migrated V2 scope remains usable inside a mixed repository.');
  console.info('');
  console.info('Usage:');
  console.info('  npx gennady sdd-task [project-root]');
  console.info('  npx gennady sdd-task <ticket-path> [--phase <P<N>>]');
  console.info('');
  console.info(
    'Without a ticket, emits the deterministic execution map for project-root (default: .).'
  );
  console.info('Pass one listed Task-ID or ticket path to get its planning surface.');
  console.info(
    'Active blockers require cause classification: repair technical failures within existing targets/authority; product-goal conflict or missing external authority needs a concrete operator decision.'
  );
  console.info(
    'Record resolution only after removing the cause, rerun verification, and do not dispatch a dependent phase while its blocker remains active.'
  );
  console.info(
    'A missing or malformed three-column Verification table fails before any task, phase, or group context is emitted.'
  );
  console.info(
    'GATE_QUEUE grants bootstrap setup only when each missing readiness gate has one declared ticket/phase owner.'
  );
  console.info(
    'EXECUTION_READY describes builtin readiness. Builtin product phases require yes, except the exact active GATE_QUEUE setup owner.'
  );
  console.info(
    'A graph-ready ticket whose first unfinished phase resolves a project-authored selector is also pickable on no, matching explicit --phase dispatch; later custom phases never bypass an earlier builtin phase.'
  );
  console.info(
    'PROJECT_SELECTOR_QUEUE is a routing projection, not a PASS: exact phase dependencies, paths, rules and selected Verify gates remain mandatory. Malformed/unresolved selectors fail closed.'
  );
  console.info('');
  console.info('Without --phase, emits (the ONLY ticket read the orchestrator needs):');
  console.info('  - Meta: Task-ID, Status, Purpose, Scope/Module, Dependencies, Spec References');
  console.info('  - Phases Overview: id · kind · deps · status');
  console.info(
    '  - Per-phase read-manifest: rules · specs · ticket sections · target files · gates + DO-NOT-READ'
  );
  console.info('  - Gates: every Verification command with its Required-by');
  console.info('');
  console.info('With --phase <P<N>>, emits a compact single-phase context instead:');
  console.info(
    '  - before dispatch, the full dependency closure must exist and be [x]; cycles fail closed'
  );
  console.info(
    '  - receipt-aware tickets require current CLI evidence throughout that closure; legacy receipts are validated whenever present'
  );
  console.info(
    '  - every Target, Deleted, and prior Handoff artifact path is structurally validated before any READ/next worker context is emitted'
  );
  console.info('  - objective · gates (each with a one-line satisfy-hint) · exit criterion');
  console.info(
    '  - lifecycle manifest filtered to this phase: existing targets under READ files, absent exact repo-local targets under CREATE files'
  );
  console.info(
    "  - [HANDOFF]: prior completed phases' verbatim Handoff lines from Execution Log (omitted for the first phase)"
  );
  console.info('');
  console.info(
    'It never emits phase bodies, BDD, specs, or code — the phase workers read those, bounded by the manifest.'
  );
  console.info('');
  console.info('  npx gennady sdd-task --audit-group <ticket-path|Task-ID>');
  console.info(
    "  Group the ticket's siblings (same exact owning scope/module .spec.md) and report"
  );
  console.info(
    '  whether the group is due for audit: every ticket DONE, or which ones are still open.'
  );
  console.info(
    '  When the owning spec carries a current audit/review receipt for the group, it prints'
  );
  console.info(
    '  `audit: recorded (<verdict>)` / `review: recorded (<verdict>)` instead of `due` — including'
  );
  console.info(
    '  PASS, PASS_RISK (operator-acknowledged residual risk), audit PASS [tool-gap: <id>], and'
  );
  console.info(
    '  reopened-Round-N. `due` prints only when no current valid receipt of that kind exists.'
  );
  console.info('');
  console.info('  npx gennady sdd-task --group-scope <ticket-path|Task-ID>');
  console.info('  npx gennady sdd-task --task-scope <ticket-path|Task-ID>');
  console.info(
    "  Emit the group's bounded review scope for an audit/code-review subagent: union of every"
  );
  console.info(
    '  ticket phase Target Files, attributable git changes vs HEAD, and Handoff artifacts —'
  );
  console.info(
    '  exact targets/spec/tickets always belong; undeclared neighbours belong only under a group-private target directory.'
  );
  console.info(
    '  In phase and group modes, paths are exact and repo-relative: no glob, ../, absolute path, directory target, or any symlink component;'
  );
  console.info(
    '  phase dispatch alone accepts an ordinary missing Target File as CREATE; group review still requires Targets/Handoffs to exist, while Deleted Files require a tracked HEAD tombstone.'
  );
  console.info(
    '  Unborn HEAD falls back to declared files; corrupt/unavailable git or unreadable ticket corpus fails closed.'
  );
  console.info(
    '  no manual git archaeology needed. Also emits one structured `coverage-gates:` line'
  );
  console.info(
    '  per ticket: required + owner Phase-ID + verbatim §Verification reader, explicit not-applicable + reason,'
  );
  console.info(
    '  legacy-unset (grandfathered, no inference), or INVALID. No path/extension/platform'
  );
  console.info(
    '  reconstruction and no default threshold; audit executes required commands verbatim.'
  );
  console.info('');
  console.info('Exit codes:');
  console.info(
    '  0 surface emitted   1 unreadable/invalid ticket   2 not a ticket / unknown --phase   4 bad invocation'
  );
}
