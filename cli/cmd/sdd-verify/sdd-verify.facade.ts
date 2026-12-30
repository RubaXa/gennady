// @file: Thin SDD-owned task/phase facade over the universal Verify planner and runner.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify/index.ts

import type { BatchObservations } from '../../../shared/verify/execution/batch-observations.ts';
import fs from 'node:fs';
import { rustProofHint, rustRuntimeDigest } from './current-rust-proof.ts';
import type { RustRecheckObservations } from '../../../shared/verify/execution/rust-recheck-observations.ts';
import { relative } from 'node:path';
import { validateTicketReviewPaths } from '../../../shared/sdd/audit-group.ts';
import { approvalExecutionIssue } from '../../../shared/sdd/delegation.ts';
import { sddCoverageIssue } from '../../../shared/sdd/coverage-repository.ts';
import { extractSection } from '../../../shared/sdd/section.ts';
import { parsePhaseDetail, parsePhasesOverview } from '../../../shared/sdd/ticket.ts';
import { resolveTicketArg } from '../../../shared/sdd/ticket-resolve.ts';
import { resolveSddRuleSnapshot } from '../../../shared/rules/sdd-rule-snapshot.ts';
import {
  currentSddRecheckWorktreeDigest,
  hasHistoricalFullRustAttempt,
  inspectSddPhaseAttempt,
  runWithSddAttemptJournal,
} from '../../../shared/sdd/verify/sdd-attempt-journal.ts';
import { resolveProjectSddVerifySelector } from '../../../shared/verify/planning/resolve-multistack.ts';
import type { RemotePipelineObserver } from '../../../shared/verify/execution/remote-watcher.ts';
import { projectRustRecheckPlan, runVerifyCommand } from '../verify/verify.cmd.ts';
import { isBuiltinRustPlan } from './sdd-verify-wave.ts';
import type { VerifyPlan } from '../../../shared/verify/model/verify-report.type.ts';
import { resolveRemotePipelineObserver } from '../verify/remote-provider.ts';
import { queueCoverageIssue, type QueuePreflight } from './preflight.ts';

type SddFacadeOutcome = Awaited<ReturnType<typeof runVerifyCommand>> & {
  readonly currentProof?: true;
  readonly rejection?:
    | 'TICKET_UNAVAILABLE'
    | 'PHASE_UNAVAILABLE'
    | 'APPROVAL_REQUIRED'
    | 'INVALID_OUTPUT';
};

function failure(detail: string, rejection?: SddFacadeOutcome['rejection']): SddFacadeOutcome {
  return {
    ...(rejection ? { rejection } : {}),
    exitCode: 1,
    stdout: '',
    stderr: `[sdd-verify] ERR_CLI_SDD_VERIFY_PHASE_CONTEXT: ${detail}\n`,
  };
}

/**
 * @purpose Resolve exact SDD task/phase scope and selector, then invoke the universal Verify engine.
 * @invariant The SDD-owned attempt journal consumes the universal report; no compatibility
 *   receipt projection or second runner is reachable.
 * @param root Repository root selected by the process cwd.
 * @param task Exact ticket path or Task-ID accepted by the SDD resolver.
 * @param phaseId Exact phase identity from the ticket.
 * @param [options] Process cancellation and isolated personal-config inputs.
 * @returns The same report projection and exit semantics as `runVerifyCommand`.
 */
export async function runSddVerifyFacade(
  root: string,
  task: string,
  phaseId: string,
  options: import('./progress.ts').SddExecution & {
    readonly signal?: AbortSignal;
    readonly cancellationSignal?: 'SIGINT' | 'SIGTERM';
    readonly homeDirectory?: string;
    /** @purpose Injectable exact-SHA observer used by deterministic facade contract tests. */
    readonly remoteObserver?: RemotePipelineObserver;
    readonly resolveRemoteObserver?: typeof resolveRemotePipelineObserver;
    /** @internal Read-only phase preparation for a journal-owned wave. */
    readonly internalPlanOnly?: boolean;
    /** @internal Inspect selected specs only during the initial read-only scan. */
    readonly queuePreflight?: QueuePreflight;
    /** @internal Journal a single rejected output check under lease. Never dispatch a step. */
    readonly checkRejectedOutput?: boolean;
    readonly recheck?: boolean;
    /** @internal One invocation-local observation group per ordered same-ticket batch. */
    readonly observations?: BatchObservations;
    readonly rustGroup?: RustRecheckObservations;
  } = {}
): Promise<SddFacadeOutcome> {
  let canonicalRoot: string;
  try {
    canonicalRoot = fs.realpathSync(root);
  } catch (cause) {
    return failure(
      `project root is unreadable: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }

  const resolved = resolveTicketArg(task, canonicalRoot, 'execution');
  if (!resolved.ok) {
    const detail = 'detail' in resolved ? resolved.detail : resolved.reason;
    return failure(
      `cannot resolve ticket ${JSON.stringify(task)}: ${detail}`,
      'TICKET_UNAVAILABLE'
    );
  }
  const overview = extractSection(resolved.content, 'PHASES_OVERVIEW');
  if (overview.status !== 'ok')
    return failure('ticket has no readable PHASES_OVERVIEW', 'PHASE_UNAVAILABLE');
  const phases = parsePhasesOverview(overview.content);
  const phaseIndex = phases.findIndex((candidate) => candidate.id === phaseId);
  const phase = phases[phaseIndex];
  if (phase === undefined) {
    return failure(
      `phase ${JSON.stringify(phaseId)} is absent from the ticket`,
      'PHASE_UNAVAILABLE'
    );
  }
  const phaseSection = extractSection(resolved.content, `PHASE_${phase.id}`);
  if (phaseSection.status !== 'ok') {
    return failure(
      `phase ${JSON.stringify(phase.id)} has no readable PHASE_${phase.id} section`,
      'PHASE_UNAVAILABLE'
    );
  }
  const executionLog = extractSection(resolved.content, 'EXECUTION_LOG');
  if (executionLog.status !== 'ok' && executionLog.status !== 'empty') {
    return failure('ticket has no unique readable EXECUTION_LOG');
  }

  // Autonomous-mode boundary: a ticket may execute only under a current manual approval or a
  // delegated approval that is active, in scope, reviewed and unchanged since its approval commit.
  const approvalIssue = approvalExecutionIssue(canonicalRoot, resolved.path);
  if (approvalIssue !== null) {
    return failure(`approval gate: ${approvalIssue}`, 'APPROVAL_REQUIRED');
  }

  const execute = async (
    planOnly = options.internalPlanOnly === true,
    recheckPlan?: VerifyPlan
  ): Promise<SddFacadeOutcome> => {
    const coverageIssue =
      options.internalPlanOnly && options.queuePreflight
        ? queueCoverageIssue(
            canonicalRoot,
            resolved.identity.relative,
            phase.id,
            options.queuePreflight
          )
        : sddCoverageIssue(
            canonicalRoot,
            { kind: 'phase', task: resolved.identity.relative, phase: phase.id },
            'preflight'
          );
    if (coverageIssue) return failure(coverageIssue);
    const paths = validateTicketReviewPaths(canonicalRoot, resolved.content, {
      phaseIds: [phase.id],
      targetExpectation: 'existing',
      deletedPhaseIds: phases.slice(0, phaseIndex + 1).map((candidate) => candidate.id),
      handoffPhaseIds: [],
      ticket: relative(canonicalRoot, resolved.path).split('\\').join('/'),
    });
    if (!paths.ok) {
      return failure(
        `${relative(canonicalRoot, resolved.path)} declares invalid path ${JSON.stringify(paths.path)}: ${paths.detail}`,
        'INVALID_OUTPUT'
      );
    }
    if (options.checkRejectedOutput)
      return failure('Phase outputs changed after rejection. Reread the ticket before retrying.');
    const deletedFiles = [...paths.paths.deleted].sort((left, right) => left.localeCompare(right));
    const scope = {
      mode: 'files' as const,
      files: [...new Set([...paths.paths.targets, ...deletedFiles])].sort((left, right) =>
        left.localeCompare(right)
      ),
    };
    let ruleDispatch: ReturnType<typeof resolveSddRuleSnapshot>;
    try {
      const detail = parsePhaseDetail(phaseSection.content);
      const ticketPath = relative(canonicalRoot, fs.realpathSync(resolved.path))
        .split('\\')
        .join('/');
      ruleDispatch = resolveSddRuleSnapshot({
        root: canonicalRoot,
        declaredSources: detail.rules,
        declarationFile: ticketPath,
        declarationProvenance: `${ticketPath}#PHASE_${phase.id}.Rules`,
        targetFiles: paths.paths.targets,
        plannedFiles: paths.paths.targets,
        tombstoneFiles: deletedFiles,
        intents: [phase.kind],
      });
    } catch (cause) {
      return failure(
        `phase ${JSON.stringify(phase.id)} RuleSnapshot cannot be resolved before Verify: ${cause instanceof Error ? cause.message : String(cause)}`
      );
    }

    let selection: ReturnType<typeof resolveProjectSddVerifySelector>;
    try {
      selection = resolveProjectSddVerifySelector(canonicalRoot, phase.kind, {
        scope,
        ...(options.homeDirectory === undefined ? {} : { homeDirectory: options.homeDirectory }),
      });
    } catch (cause) {
      return failure(
        `phase ${JSON.stringify(phase.id)} Verify selector cannot be resolved: ${cause instanceof Error ? cause.message : String(cause)}`
      );
    }

    return runVerifyCommand(
      canonicalRoot,
      { phase: selection.selector, planOnly, format: 'text' },
      {
        ...options,
        failFast: true,
        ...(recheckPlan === undefined ? {} : { expectedPlan: recheckPlan, rustRecheck: true }),
        request: {
          scope,
          knownDeletedFiles: deletedFiles,
          rules: ruleDispatch.snapshot,
          workflow: {
            task: relative(canonicalRoot, resolved.path).split('\\').join('/'),
            phase: phase.id,
          },
        },
      }
    );
  };
  if (options.internalPlanOnly) return execute();
  let admittedPlan: VerifyPlan | undefined;
  let hint: ReturnType<typeof rustProofHint>;
  if (options.recheck) {
    const prepared = await execute(true);
    if (prepared.exitCode !== 0) return prepared;
    if (
      prepared.exitCode === 0 &&
      prepared.report !== undefined &&
      isBuiltinRustPlan(canonicalRoot, prepared.report) &&
      projectRustRecheckPlan(prepared.report.plan) !== null &&
      hasHistoricalFullRustAttempt(canonicalRoot, resolved.content, phase.id, prepared.report.plan)
    ) {
      admittedPlan = prepared.report.plan;
      hint = rustProofHint(canonicalRoot, resolved.path, phase.id, prepared.report);
      if (
        !options.signal?.aborted &&
        hint?.matches(resolved.content) &&
        !sddCoverageIssue(
          canonicalRoot,
          { kind: 'phase', task: resolved.identity.relative, phase: phase.id },
          'phase-exit'
        )
      ) {
        options.rustGroup?.clear();
        return {
          exitCode: 0,
          currentProof: true,
          stdout: '[sdd-verify] current Rust proof ' + phase.id + ' (no new attempt)\n',
          stderr: '',
        };
      }
    }
  }
  try {
    const outcome = await runWithSddAttemptJournal({
      root: canonicalRoot,
      ticketPath: resolved.path,
      sddPhase: phase.id,
      ...(admittedPlan === undefined ? {} : { mode: 'recheck' as const }),
      expectedTicketContent: resolved.content,
      terminalIssue: () =>
        sddCoverageIssue(
          canonicalRoot,
          { kind: 'phase', task: resolved.identity.relative, phase: phase.id },
          'phase-exit'
        ),
      run: (identity) => {
        if (options.observations && identity.headSha) {
          const runtime = rustRuntimeDigest(canonicalRoot);
          if (runtime) {
            const digest = admittedPlan
              ? identity.worktreeDigest
              : currentSddRecheckWorktreeDigest(canonicalRoot, resolved.path, phase.id);
            if (digest)
              return options.observations.run(
                JSON.stringify([canonicalRoot, identity.headSha, digest, runtime]),
                () => execute(false, admittedPlan)
              );
          }
          options.observations.finish(false);
        }
        const projected = admittedPlan && projectRustRecheckPlan(admittedPlan);
        if (!projected || !options.rustGroup || !identity.worktreeDigest || !identity.headSha) {
          options.rustGroup?.clear();
          return execute(false, admittedPlan);
        }
        const prior = inspectSddPhaseAttempt(resolved.content, phase.id);
        const runtime =
          prior.ok && prior.state === 'PASS' ? rustRuntimeDigest(canonicalRoot) : null;
        if (!runtime) {
          options.rustGroup.clear();
          return execute(false, admittedPlan);
        }
        const inputs = JSON.stringify([
          canonicalRoot,
          resolved.path,
          identity.headSha,
          identity.worktreeDigest,
          runtime,
        ]);
        return options.rustGroup.run(resolved.content, inputs, projected, () =>
          execute(false, admittedPlan)
        );
      },
    });
    options.observations?.finish(
      outcome.exitCode === 0 &&
        outcome.report?.verdict === 'pass' &&
        outcome.report.mutations.length === 0
    );
    const terminalTicket =
      admittedPlan === undefined ? undefined : fs.readFileSync(resolved.path, 'utf8');
    const terminal =
      terminalTicket === undefined ? null : inspectSddPhaseAttempt(terminalTicket, phase.id);
    if (options.rustGroup) {
      if (
        terminalTicket !== undefined &&
        terminal?.ok &&
        terminal.state === 'PASS' &&
        outcome.exitCode === 0 &&
        outcome.report?.verdict === 'pass' &&
        outcome.report.mutations.length === 0
      ) {
        options.rustGroup.commit(terminalTicket);
      } else options.rustGroup.clear();
    }
    if (
      terminalTicket &&
      outcome.exitCode === 0 &&
      outcome.report?.verdict === 'pass' &&
      !outcome.report.mutations.length
    )
      hint?.remember(terminalTicket);
    if (options.recheck && admittedPlan === undefined)
      return {
        ...outcome,
        stderr: `[sdd-verify] recheck not eligible; ran full Verify\n${outcome.stderr}`,
      };
    if (admittedPlan !== undefined && outcome.exitCode !== 0)
      return {
        ...outcome,
        stderr: `${outcome.stderr}[sdd-verify] recheck failed or interrupted; STOP. Report the recorded attempt to the operator. No automatic retry.\n`,
      };
    return outcome;
  } catch (cause) {
    return failure(cause instanceof Error ? cause.message : String(cause));
  }
}
