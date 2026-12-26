// @file: Conservative same-ticket Rust or bounded Swift observation wave over the existing Verify runner and journal.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify-batch.ts

import { cancellationCode, type SddExecution } from './progress.ts';
import fs from 'node:fs';
import {
  isSwiftObservation,
  swiftObservationKey,
} from '../../../shared/verify/execution/swift-observation.ts';
import os from 'node:os';
import path from 'node:path';
import { resolveTicketArg } from '../../../shared/sdd/ticket-resolve.ts';
import { sddCoverageIssue } from '../../../shared/sdd/coverage-repository.ts';
import { runWithSddAttemptJournalWave } from '../../../shared/sdd/verify/sdd-attempt-journal.ts';
import type { VerifyRunReport } from '../../../shared/verify/model/verify-report.type.ts';
import { renderVerifyText } from '../../../shared/verify/reporting/text-reporter.ts';
import { runVerifyCommand } from '../verify/verify.cmd.ts';
import { runSddVerifyFacade } from './sdd-verify.facade.ts';
import { rustPlugin } from '../../../plugins/rust/rust-plugin.ts';
import { createRustVerifyPreset } from '../../../plugins/rust/rust-target.logic.ts';
import { resolveRustScope, type RustScope } from '../../../plugins/rust/rust-scope.logic.ts';
import type { RustProject } from '../../../plugins/rust/rust-detect.logic.ts';

type Outcome = Awaited<ReturnType<typeof runVerifyCommand>>;
type Pair = { readonly task: string; readonly phase: string };

/**
 * @purpose Verify that every selected step is the exact built-in Rust plan for its scope.
 * @param root Project root.
 * @param report Prepared phase report.
 * @returns Whether all selected steps and tool identities match the built-in policy.
 */
export function isBuiltinRustPlan(root: string, report: VerifyRunReport): boolean {
  const detection = rustPlugin.detect(root);
  if (detection === null || report.context.request.scope.mode !== 'files') return false;
  const project = detection.details as RustProject;
  try {
    const trustedRustup = fs.realpathSync(path.join(os.homedir(), '.cargo/bin/rustup'));
    for (const tool of ['cargo', 'rustfmt', 'cargo-clippy'] as const) {
      const binary = project.tools[tool].bin;
      if (binary === null || fs.realpathSync(binary) !== trustedRustup) return false;
    }
    if (project.nextestConfig) {
      const binary = project.tools['cargo-nextest'].bin;
      if (
        binary === null ||
        fs.realpathSync(binary) !==
          fs.realpathSync(path.join(os.homedir(), '.cargo/bin/cargo-nextest'))
      )
        return false;
    }
  } catch {
    return false;
  }
  const scope: RustScope = resolveRustScope(project, {
    mode: 'files',
    targets: report.context.request.scope.files,
  });
  const preset = createRustVerifyPreset(detection, scope);
  return report.plan.steps.every((actual) => {
    const original = preset.steps.find((step) => `rust:${step.id}` === actual.id);
    if (!original) return false;
    const qualified = (id: string) => (id.includes(':') ? id : `rust:${id}`);
    const expected = {
      ...original,
      id: `rust:${original.id}`,
      needs: original.needs.map(qualified),
      ...(original.invalidates === undefined
        ? {}
        : { invalidates: original.invalidates.map(qualified) }),
    };
    return JSON.stringify(expected) === JSON.stringify(actual);
  });
}

/** @purpose Preserve a failed preflight without opening additional journal attempts. */
export class WavePreflightFailure extends Error {
  /**
   * @purpose Identify the first non-admitted phase without creating a Verify attempt.
   * @param offset Zero-based index in the proposed wave.
   * @param outcome The preflight product to propagate without a second execution.
   */
  constructor(
    readonly offset: number,
    readonly outcome: Outcome
  ) {
    super('Wave admission stopped before execution');
  }
}

function rulesKey(report: VerifyRunReport): string {
  const category = (items: readonly { readonly id: string }[]) =>
    items.map((item) => {
      const rule = item as typeof item & {
        type?: string;
        source?: string;
        body?: string;
        bodyDigest?: string;
      };
      return {
        id: rule.id,
        type: rule.type,
        source: rule.source,
        body: rule.body,
        bodyDigest: rule.bodyDigest,
      };
    });
  return JSON.stringify({
    required: category(report.rules.required),
    suggested: category(report.rules.suggested),
    skipped: category(report.rules.skipped),
  });
}

/**
 * @purpose Try a fully prepared built-in Rust prefix or exactly equal Swift observation wave.
 * @param root Project root.
 * @param pairs Ordered requested phases.
 * @param options Cancellation and personal configuration.
 * @returns Phase outcomes, or null when independent execution is required.
 */
export async function trySddVerifyWave(
  root: string,
  pairs: readonly Pair[],
  options: SddExecution & {
    readonly signal?: AbortSignal;
    readonly homeDirectory?: string;
    readonly startWave?: () => void;
  }
): Promise<readonly Outcome[] | null> {
  if (
    pairs.length < 2 ||
    new Set(pairs.map((pair) => pair.phase)).size !== pairs.length ||
    options.signal?.aborted
  )
    return null;
  const canonicalRoot = fs.realpathSync(root);
  const resolved = pairs.map((pair) => resolveTicketArg(pair.task, canonicalRoot, 'execution'));
  const first = resolved[0];
  if (
    !first?.ok ||
    resolved.some(
      (ticket) => !ticket.ok || ticket.path !== first.path || ticket.content !== first.content
    )
  )
    return null;
  const prepare = async () => {
    const outcomes: Outcome[] = [];
    for (const pair of pairs) {
      if (options.signal?.aborted) break;
      const result = await runSddVerifyFacade(canonicalRoot, pair.task, pair.phase, {
        ...options,
        internalPlanOnly: true,
      });
      outcomes.push(result);
      if (
        result.exitCode !== 0 ||
        result.report === undefined ||
        result.report.readiness.status !== 'READY'
      )
        break;
    }
    return outcomes;
  };
  const initial = await prepare();
  const last = initial.at(-1);
  if (last && last.exitCode !== 0) throw new WavePreflightFailure(initial.length - 1, last);
  if (initial.length !== pairs.length || last?.report?.readiness.status !== 'READY') return null;
  const reports = initial.map((outcome) => outcome.report!);
  const longest = reports.reduce((best, report) =>
    report.plan.steps.length > best.plan.steps.length ? report : best
  );
  const allowed = [
    'rust:clippy-fix',
    'rust:format-fix',
    'rust:fmt',
    'rust:check',
    'rust:clippy',
    'rust:test',
  ];
  const rustWave = !(
    !reports.every((report) => isBuiltinRustPlan(canonicalRoot, report)) ||
    longest.plan.trust.level !== 'local-runner' ||
    longest.plan.steps.length > allowed.length ||
    longest.plan.steps.length < 5 ||
    longest.plan.steps.some(
      (step, index) =>
        step.id !== allowed[index] || step.executor !== 'local' || step.command === undefined
    ) ||
    reports.some(
      (report) =>
        report.plan.trust.level !== 'local-runner' ||
        rulesKey(report) !== rulesKey(longest) ||
        report.plan.steps.length < 5 ||
        JSON.stringify(report.plan.steps) !==
          JSON.stringify(longest.plan.steps.slice(0, report.plan.steps.length))
    )
  );
  // Swift selectors may differ by phase. Only direct whole-tree observations on the exact same
  // inputs qualify. Preserve each independently prepared scope, rule dispatch and coverage boundary.
  const swiftInputs = () =>
    longest.plan.steps.map((step) => swiftObservationKey(canonicalRoot, step));
  const swiftWave =
    !rustWave &&
    longest.plan.steps.length > 0 &&
    longest.plan.steps.every(isSwiftObservation) &&
    reports.every(
      (report) =>
        report.plan.trust.level === 'local-runner' &&
        report.context.headSha === longest.context.headSha &&
        JSON.stringify(report.plan.steps) === JSON.stringify(longest.plan.steps)
    );
  if (!rustWave && !swiftWave) return null;
  const admitted = swiftWave ? swiftInputs() : [];
  if (admitted.includes(null)) return null;
  if (cancellationCode(options.signal)) return null;
  options.startWave?.();
  return runWithSddAttemptJournalWave({
    root: canonicalRoot,
    ticketPath: first.path,
    phases: pairs.map((pair) => pair.phase),
    expectedTicketContent: first.content,
    terminalIssue: (phase) =>
      sddCoverageIssue(
        canonicalRoot,
        { kind: 'phase', task: first.identity.relative, phase },
        'phase-exit'
      ),
    run: async () => {
      const prepared = await prepare();
      if (
        prepared.length !== reports.length ||
        prepared.some(
          (outcome, index) =>
            outcome.exitCode !== 0 ||
            outcome.report === undefined ||
            JSON.stringify(outcome.report.plan) !== JSON.stringify(reports[index]!.plan) ||
            JSON.stringify(outcome.report.context) !== JSON.stringify(reports[index]!.context) ||
            JSON.stringify(outcome.report.readiness) !== JSON.stringify(reports[index]!.readiness)
        )
      ) {
        return pairs.map(() => ({
          exitCode: cancellationCode(options.signal) || 1,
          stdout: '',
          stderr: '[sdd-verify] wave preparation changed before execution\n',
        }));
      }
      const unchanged = () =>
        !swiftWave || JSON.stringify(swiftInputs()) === JSON.stringify(admitted);
      const changed = () =>
        pairs.map(() => ({
          exitCode: cancellationCode(options.signal) || 1,
          stdout: '',
          stderr: '[sdd-verify] read-only Swift inputs changed during wave\n',
        }));
      if (!unchanged()) return changed();
      const actual = await runVerifyCommand(
        canonicalRoot,
        { phase: longest.plan.phase, planOnly: false, format: 'text' },
        {
          ...options,
          failFast: true,
          expectedPlan: longest.plan,
          request: {
            scope: longest.context.request.scope,
            knownDeletedFiles: longest.context.request.deletedFiles,
            rules: longest.rules,
            workflow: {
              task: longest.context.request.task!,
              phase: longest.context.request.sddPhase!,
            },
          },
        }
      );
      if (actual.report === undefined) return pairs.map(() => actual);
      const executed = actual.report;
      if (
        swiftWave &&
        actual.exitCode === 0 &&
        (!unchanged() ||
          executed.mutations.length !== 0 ||
          executed.results.length !== longest.plan.steps.length ||
          executed.results.some(
            (result, index) =>
              result.stepId !== longest.plan.steps[index]!.id ||
              result.status !== 'pass' ||
              result.exitCode !== 0 ||
              result.process?.termination !== 'completed' ||
              !result.process.commandIdentity
          ))
      )
        return changed();
      return reports.map((planned) => {
        const ids = new Set(planned.plan.steps.map((step) => step.id));
        const report: VerifyRunReport = {
          ...planned,
          results: executed.results.filter((result) => ids.has(result.stepId)),
          mutations: executed.mutations.filter((mutation) => ids.has(mutation.stepId)),
          evidence: executed.evidence,
          verdict: executed.verdict,
          ...(executed.problem === undefined ? {} : { problem: executed.problem }),
        };
        return {
          exitCode: actual.exitCode,
          stdout: `${renderVerifyText(report, canonicalRoot, false)}\n`,
          stderr: actual.stderr,
          report,
        };
      });
    },
  });
}
