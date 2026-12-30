// @file: Read-only queue admission and optional project checks before the first SDD attempt.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify-batch.ts, sdd-verify.facade.ts

import { isPlainObject, loadConfigSection } from '../../../services/config/config-loader.ts';
import { proveRepoFile, readProvenRepoFile } from '../../../shared/common/repo-file-identity.ts';
import { ticketOwningSpecPath } from '../../../shared/sdd/audit-group.ts';
import {
  checkDecisionLogIds,
  checkDiagramCaptions,
  checkModuleCallChain,
  checkRequirementIds,
  checkRequirementUnhappyPath,
  checkScopeDataFlowDiagram,
  checkSpecLanguage,
  checkSpecStructure,
} from '../../../shared/sdd/check.ts';
import { readSddCoverage } from '../../../shared/sdd/coverage-repository.ts';
import { safeVerifyText } from '../../../shared/verify/reporting/report-safety.ts';
import { receiptSourceIssues } from '../sdd-state/handoff.ts';
import { runVerifyCommand } from '../verify/verify.cmd.ts';

/** @purpose Reuse only read-only spec checks during one queue scan, never an execution grant. */
export type QueuePreflight = {
  /** @purpose Canonical spec paths already validated in this read-only scan. */
  readonly specs: Set<string>;
  /** @purpose Emit a bounded advisory separately from the blocking verdict.
   * @param reason Diagnostic category.
   * @param detail Sanitized by the queue before emission.
   */
  readonly warn: (reason: string, detail: string) => void;
};

/**
 * @purpose Inspect selected ownership and the same local spec rules as sdd-check without
 * validating old Verify evidence. A requested phase may be repairing that very evidence.
 * @param root Canonical project directory.
 * @param task Canonical ticket path.
 * @param phase Requested phase.
 * @param queue Invocation-local diagnostics and checked spec paths.
 * @returns Blocking finding or null for a structurally admissible phase.
 */
export function queueCoverageIssue(
  root: string,
  task: string,
  phase: string,
  queue: QueuePreflight
): string | null {
  const document = readSddCoverage(root, { kind: 'phase', task, phase }, 'preflight');
  const { coverage } = document;
  const errors = coverage.findings.filter((f) => f.severity === 'error');
  if (!coverage.canProceed)
    return (
      'SDD coverage preflight: ' +
      errors
        .slice(0, 8)
        .map((f) => f.code + ' ' + f.path + ': ' + f.detail)
        .join('; ')
    );
  const owner = ticketOwningSpecPath(task);
  if (!owner) return 'Cannot resolve owning spec for ' + task;
  const mappings = coverage.findings.filter((f) => f.code === 'MAPPING_REQUIRED');
  if (mappings.length) {
    const detail =
      owner +
      ': add ' +
      mappings
        .slice(0, 8)
        .map((f) => f.path)
        .join(', ') +
      ' to File Mapping before audit.';
    if (document.declaredMappings.includes(owner)) return 'MAPPING_REQUIRED ' + detail;
    queue.warn('MAPPING_REQUIRED', detail);
  }
  for (const file of [owner, ...document.specifications.map((s) => s.path)]) {
    if (queue.specs.has(file)) continue;
    const proof = proveRepoFile(root, file, 'literal-brackets');
    const read = proof.ok ? readProvenRepoFile(proof.identity) : proof;
    if (!read.ok) return file + ': ' + read.detail;
    const { content } = read;
    // sdd-check treats every finding as blocking, including the module length budget.
    const findings = [
      ...checkSpecStructure(file, content, 'v2'),
      ...checkSpecLanguage(file, content),
      ...checkRequirementIds(file, content),
      ...checkDecisionLogIds(file, content),
      ...checkRequirementUnhappyPath(file, content),
      ...checkDiagramCaptions(file, content),
      ...checkScopeDataFlowDiagram(file, content),
      ...checkModuleCallChain(file, content),
    ];
    if (findings.length)
      return (
        file +
        ': ' +
        findings
          .slice(0, 8)
          .map((f) => f.code + ' ' + f.message)
          .join('; ')
      );
    queue.specs.add(file);
  }
  return null;
}

/**
 * @purpose Surface prospective handoff problems and run only an explicitly configured
 * local observation plan, once per invocation and outside all ticket journals.
 * @param root Checkout root.
 * @param options Cancellation, personal config directory and nonblocking diagnostics.
 * @returns The project result, or undefined when no project step is configured.
 */
export async function runProjectPreflight(
  root: string,
  options: {
    readonly signal?: AbortSignal;
    readonly homeDirectory?: string;
    readonly warn: QueuePreflight['warn'];
    readonly start: () => void;
  }
) {
  try {
    const issues = receiptSourceIssues(root);
    if (issues.length) options.warn('RECEIPT_SOURCES', issues.slice(0, 8).join('; '));
  } catch {
    options.warn(
      'RECEIPT_SOURCES',
      'Cannot inspect branch receipts. Check the integration ref and project configuration before handoff.'
    );
  }
  const phase = 'ready-preflight';
  const { section, errors } = loadConfigSection(root, 'verify', {
    personalPriority: 'highest',
    homeDirectory: options.homeDirectory,
  });
  const presets = section?.['presets'];
  const fail = (detail: string) => ({
    exitCode: 1,
    stdout: '',
    stderr: '[sdd-verify] ready-preflight: ' + safeVerifyText(detail, root) + '\n',
  });
  if (errors.length) return fail(errors[0]!.message);
  if (
    !isPlainObject(presets) ||
    !Object.values(presets).some(
      (p) => isPlainObject(p) && isPlainObject(p['phases']) && Object.hasOwn(p['phases'], phase)
    )
  )
    return;
  if (options.signal?.aborted) return;
  options.start();
  const context = { homeDirectory: options.homeDirectory, signal: options.signal, failFast: true };
  const prepared = await runVerifyCommand(root, { phase, planOnly: true, format: 'text' }, context);
  if (!prepared.report || prepared.exitCode !== 0) return prepared;
  const { plan } = prepared.report;
  if (
    !plan.steps.length ||
    plan.steps.some((s) => s.executor !== 'local' || s.effect !== 'observe')
  )
    return fail('Expected a nonempty local observe-only plan.');
  if (options.signal?.aborted) return;
  return runVerifyCommand(
    root,
    { phase, planOnly: false, format: 'text' },
    { ...context, expectedPlan: plan, expectedHead: prepared.report.context.headSha }
  );
}
