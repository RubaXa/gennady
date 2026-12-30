// @file: sdd-log command help output.
// @spec: CLI-SDD-LOG
// @consumers: help command

/**
 * @purpose Print CLI help for the sdd-log command.
 */
export function printHelp(): void {
  console.info(
    'gennady sdd-log — Append events or atomically complete a verified phase/spec draft'
  );
  console.info('');
  console.info(
    'Lifecycle writes require a V2 owning scope; legacy/historical input stays read-only.'
  );
  console.info(
    'For V1: npx gennady sdd-migrate bootstrap .; complete scope migration before writes.'
  );
  console.info('Usage:');
  console.info(
    '  npx gennady sdd-log <ticket> round "<reason>"     # open a new Round (auto-numbered, dated)'
  );
  console.info(
    '    reason vocabulary: initial | resume | new-audit-session | fix: F-NNN | fix: <description>'
  );
  console.info(
    '    e.g. fix: Audit Round 3 findings — describe the class of findings the reopen addresses.'
  );
  console.info(
    '  npx gennady sdd-log <ticket> line "<content>" [--phase P<N>]     # append a timestamped event line'
  );
  console.info(
    '  npx gennady sdd-log <ticket> close                # append the Round-close block'
  );
  console.info(
    '  npx gennady sdd-log <ticket> phase <P-ID> ["— re-run: <reason>"]   # phase heading (#### <P-ID>)'
  );
  console.info(
    '  npx gennady sdd-log <ticket> handoff "<payload>" [--phase P<N>]  # typed **Handoff →** line, payload verbatim'
  );
  console.info(
    '  npx gennady sdd-log <ticket> blocker "<reason>" --axiom <AX> --unblock "<action>" --phase P<N>   # BLOCKER_FORMAT block'
  );
  console.info(
    '  npx gennady sdd-log <ticket> resolved "<what removed it>" --phase P<N>   # paired close for blocker — ✅ RESOLVED marker'
  );
  console.info('  Add --plan to complete for read-only validation before requesting a write.');
  console.info(
    '  npx gennady sdd-log <ticket> complete "artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]" --phase P<N>'
  );
  console.info(
    '  npx gennady sdd-log <spec> authoring-complete   # verify and record scope/module draft completion once'
  );
  console.info(
    '  npx gennady sdd-log <group> audit-receipt <verdict>   # record the durable group-audit fact on the owning spec'
  );
  console.info(
    '  npx gennady sdd-log <group> review-receipt <verdict>  # record the durable group-code-review fact on the owning spec'
  );
  console.info(
    '    audit verdict:  PASS | PASS_RISK [<note>] | PASS [tool-gap: <id>] | reopened-Round-N'
  );
  console.info(
    '    review verdict: PASS | PASS_RISK [<note>] | reopened-Round-N   (tool-gap marker is audit-only)'
  );
  console.info(
    '    PASS_RISK = operator-acknowledged residual risk (Decision Log); reopened-Round-N = review reopened a member into Round N.'
  );
  console.info(
    '  npx gennady sdd-log <artifact> deviation-verdict <D-id> <accepted|rework|rolled-back>  # ticket, module spec, canonical tasks index'
  );
  console.info(
    '  npx gennady sdd-log <artifact> deviation-auto-close  # close pending records with an explicit technical/superseded/obsolete marker, no operator'
  );
  console.info('');
  console.info('File-backed form (required for agent-produced free text):');
  console.info(
    '  npx gennady sdd-log <ticket> decision --phase P<N> --payload-file .claude/tmp/<name>.json'
  );
  console.info(
    '  npx gennady sdd-log <module.spec.md> decision --payload-file .claude/tmp/<name>.json  # scoped lint proposal, no --phase'
  );
  console.info(
    '  Module JSON adds lintExemption: {file, checks}; where equals file; checks: dbc/inventory only. No verdict field.'
  );
  console.info(
    '  Module proposal grants no exception until an explicit operator deviation-verdict; role/review model, no identity authentication.'
  );
  console.info(
    '  decision JSON keys: id, what, why, where, evidence, alternative, verify (single-line strings), optional category: technical|product.'
  );
  console.info(
    '  category: technical marks deterministic bookkeeping and records an auto-accepted decision (no operator card); product/omitted stays pending-operator.'
  );
  console.info(
    '  Requires initialized Git. Records pending-operator before use under the shared ticket/Verify lock.'
  );
  console.info(
    '  Identical ID/payload retry preserves date/verdict; conflicts and rework/rolled-back choices reject. No new targets, approval or authority.'
  );
  console.info(
    '  npx gennady sdd-log <ticket> replan --phase P<N> --payload-file .claude/tmp/<name>.json'
  );
  console.info(
    '  Orchestrator only, after the old worker stops. JSON: id (RP-...), base (REPLAN_BASE from sdd-task), reason, evidence, addTargets (exact paths), dependencies (complete phase-ID list).'
  );
  console.info(
    '  Additive implementation neighbors/local edges; optionally supply BOTH insertPhase ({id, objective, targets, dependencies}) and moveTests (existing exact covered test paths, or []). The new provider precedes the selected phase and inherits its kind/rules/exit/inputs; selected dependencies must include it. Source retains a mapped test target. No removed obligations, weaker kinds/checks or goal edits. Corpus path/DAG/writer checks precede the atomic write.'
  );
  console.info(
    '  Replan operations serialize corpus claims; arbitrary editors/other authoring do not share that lease. Refresh sdd-task after ACK; reverify stale prerequisite attempts before dispatch. Same ID/payload replay is byte-idempotent, not reuse of old worker authority.'
  );
  console.info(
    '  npx gennady sdd-log <group> audit-receipt|review-receipt --content-file .claude/tmp/NAME'
  );
  console.info(
    '    Exact compact JSON [kind,group spec path,HEAD,verdict] from the independent worker. Required with delivery.receiptSources.'
  );
  console.info('  npx gennady sdd-log <ticket> round --content-file .claude/tmp/<name>');
  console.info(
    '  npx gennady sdd-log <ticket> line --content-file .claude/tmp/<name> [--phase P<N>]'
  );
  console.info(
    '  npx gennady sdd-log <ticket> phase <P-ID> [--content-file .claude/tmp/<rerun-suffix>]'
  );
  console.info(
    '  npx gennady sdd-log <ticket> handoff --content-file .claude/tmp/<name> [--phase P<N>]'
  );
  console.info(
    '  npx gennady sdd-log <ticket> resolved --content-file .claude/tmp/<name> --phase P<N>'
  );
  console.info(
    '  npx gennady sdd-log <ticket> complete --content-file .claude/tmp/<name> --phase P<N>'
  );
  console.info(
    '  npx gennady sdd-log <ticket> blocker --payload-file .claude/tmp/<name>.json --phase P<N>'
  );
  console.info('  blocker JSON keys: {"reason":"...","axiom":"AX_...","unblock":"..."}');
  console.info('');
  console.info('Guarantees:');
  console.info(
    '  - complete rejects unknown/ambiguous/foreign-phase deviation references; Handoff is not another Decision Log.'
  );
  console.info(
    '  - Append modes insert before a section/block boundary and never rewrite prior event lines.'
  );
  console.info(
    '  - authoring-complete requires zero sdd-check --spec --authoring hints, then writes and echoes one canonical Decision Log receipt.'
  );
  console.info(
    '  - audit-receipt/review-receipt re-derive the audit group from <group> (member path/Task-ID), refuse unless every'
  );
  console.info(
    '    member is [x] DONE (the group-completion boundary, never at close), bind the fact to HEAD, and write one'
  );
  console.info(
    '    forge-resistant SDD_AUDIT_RECEIPT / SDD_REVIEW_RECEIPT block on the owning spec. A reopen invalidates it.'
  );
  console.info(
    '    The verdict must be a terminal token: PASS, PASS_RISK [<note>], reopened-Round-N; audit additionally accepts'
  );
  console.info(
    '    the normalized known-tool-gap form PASS [tool-gap: <id>]. FAIL and free-form text are rejected before any write.'
  );
  console.info(
    '  - deviation-verdict edits one exact ID in ticket DECISION_LOG, module MODULE_DECISION_LOG, or the canonical tasks-index Decision Log heading.'
  );
  console.info(
    '    Duplicate sections/IDs/tokens are refused; fenced examples and other sections remain byte-identical. No sidecar or new entry is created.'
  );
  console.info(
    "  - complete requires this phase's CLI-owned sdd-verify receipt, the current-Round skeleton,"
  );
  console.info(
    '    and a typed four-field Handoff; it checks all inputs before one write that closes DONE,'
  );
  console.info(
    '    replaces the Handoff placeholder, and checks only this phase in Phases Overview.'
  );
  console.info(
    "  - --phase P<N> (line | handoff | blocker | resolved | complete) identifies THAT phase's own"
  );
  console.info(
    '    #### <PhaseID> block instead of the end of EXECUTION_LOG. Required for blocker/resolved'
  );
  console.info(
    '    so both lifecycle events stay in one phase; phases themselves execute sequentially.'
  );
  console.info('  - Timestamped — the real time is stamped into each line / round date.');
  console.info(
    '  - No fabricated DONE — content with an unreplaced <…> placeholder is rejected (exit 2).'
  );
  console.info(
    '  - Payload files are exact regular non-symlink UTF-8 files under .claude/tmp/, bounded to 32768 bytes.'
  );
  console.info(
    '  - Payload bytes are never shell-interpreted; the exact file is deleted only after a successful write.'
  );
  console.info('');
  console.info('Exit codes:');
  console.info(
    '  0 written   1 file not found/unwritable   2 missing receipt/phase state/section   4 bad invocation'
  );
}
