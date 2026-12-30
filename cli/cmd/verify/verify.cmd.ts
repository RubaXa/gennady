// @file: Unified public verify planning, local execution and report composition facade.
// @spec: CLI-VERIFY
// @consumers: gennady.ts

import { execFileSync } from 'node:child_process';
import { withinBudget } from '../../../shared/verify/execution/resource-policy.ts';
import fs from 'node:fs';
import { runLocalVerifyPlan } from '../../../shared/verify/execution/repair-loop.ts';
import type { RemotePipelineObserver } from '../../../shared/verify/execution/remote-watcher.ts';
import type { VerifyScope } from '../../../shared/verify/model/verify-context.type.ts';
import type { VerifyRuleSnapshot } from '../../../shared/verify/model/verify-context.type.ts';
import type {
  VerifyPlan,
  VerifyRunReport,
} from '../../../shared/verify/model/verify-report.type.ts';
import { resolveMultistackVerifyPlan } from '../../../shared/verify/planning/resolve-multistack.ts';
import { buildVerifyRunReport } from '../../../shared/verify/reporting/build-report.ts';
import { renderVerifyJson } from '../../../shared/verify/reporting/json-reporter.ts';
import { renderVerifyText } from '../../../shared/verify/reporting/text-reporter.ts';
import { safeVerifyText } from '../../../shared/verify/reporting/report-safety.ts';
import type { VerifyInvocation } from './verify.types.ts';
import { resolveRemotePipelineObserver } from './remote-provider.ts';

/** @purpose Caller-resolved planning scope; standalone CLI never derives it from SDD state. */
type VerifyCommandRequest = {
  readonly additional?: { plugin: 'anystack'; phase: string; also?: readonly string[] };
  readonly scope: VerifyScope;
  readonly knownDeletedFiles?: readonly string[];
  /** @purpose Exact pre-dispatch snapshot supplied by a workflow owner; Verify never resolves it. */
  readonly rules?: VerifyRuleSnapshot;
  /** @purpose Optional workflow identity projected into the report without reading its source. */
  readonly workflow?: {
    readonly task: string;
    readonly phase: string;
  };
};

function headSha(root: string): string {
  const sha = execFileSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) {
    throw new Error(`git returned an invalid HEAD identity: ${JSON.stringify(sha)}`);
  }
  return sha;
}

function exitCodeFor(report: VerifyRunReport): number {
  return report.verdict === 'pass' ? 0 : 1;
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return `[verify] ${cause.message}`;
  return `[verify] ${String(cause)}`;
}

/**
 * @purpose Derive the strict read-only Rust recheck DAG from an already validated full plan.
 * @param plan Full selected Rust plan.
 * @returns Read-only plan, or null if any required command is incompatible.
 */
export function projectRustRecheckPlan(plan: VerifyPlan): VerifyPlan | null {
  const ids = ['rust:clippy-fix', 'rust:format-fix', 'rust:fmt', 'rust:check', 'rust:clippy'];
  if (plan.phase === 'unit') ids.push('rust:test');
  if (
    !['code', 'unit'].includes(plan.phase) ||
    plan.trust.level !== 'local-runner' ||
    plan.trust.source !== `builtin:rust.phases.${plan.phase}` ||
    plan.steps.length !== ids.length ||
    plan.steps.some(
      (step, index) =>
        step.id !== ids[index] || step.executor !== 'local' || step.command === undefined
    )
  )
    return null;
  const [repair, format, fmt, check, clippy, test] = plan.steps;
  if (
    repair!.effect !== 'repair' ||
    format!.effect !== 'repair' ||
    plan.steps.slice(2).some((step) => step.effect !== 'observe')
  )
    return null;
  const cargo = check!.command!.argv[0];
  const checkArgv = check!.command!.argv;
  if (
    !cargo ||
    checkArgv[1] !== 'check' ||
    checkArgv.at(-2) !== '--all-targets' ||
    checkArgv.at(-1) !== '--locked'
  )
    return null;
  const scope = checkArgv.slice(2, -2);
  const validScope =
    (scope.length === 1 && scope[0] === '--workspace') ||
    (scope.length > 0 &&
      scope.length % 2 === 0 &&
      scope.every((token, index) =>
        index % 2 === 0 ? token === '-p' : !!token && !token.startsWith('-')
      ));
  if (!validScope) return null;
  const fmtScope = scope[0] === '--workspace' ? ['--all'] : scope;
  const same = (actual: readonly string[], expected: readonly string[]) =>
    JSON.stringify(actual) === JSON.stringify(expected);
  if (
    !same(fmt!.command!.argv, [cargo, 'fmt', ...fmtScope, '--', '--check']) ||
    !same(clippy!.command!.argv, [
      cargo,
      'clippy',
      ...scope,
      '--all-targets',
      '--locked',
      '--',
      '-D',
      'warnings',
    ]) ||
    !same(repair!.command!.argv, [
      cargo,
      'clippy',
      '--fix',
      '--allow-dirty',
      '--allow-staged',
      '--allow-no-vcs',
      ...scope,
      '--all-targets',
    ]) ||
    !same(format!.command!.argv, [cargo, 'fmt', ...fmtScope])
  )
    return null;
  if (
    test &&
    !same(test.command!.argv, [cargo, 'test', ...scope, '--locked']) &&
    !same(test.command!.argv, [cargo, 'nextest', 'run', ...scope, '--locked'])
  )
    return null;
  const selected = new Set(plan.steps.slice(2).map((step) => step.id));
  return {
    ...plan,
    steps: plan.steps
      .slice(2)
      .map((step) => ({ ...step, needs: step.needs.filter((need) => selected.has(need)) })),
  };
}

/**
 * @purpose Resolve, optionally execute, and project one target VerifyRunReport.
 * @param root Repository root selected by the process cwd.
 * @param invocation Strict normalized CLI invocation.
 * @param [options] Embedding-only cancellation and personal-config isolation inputs.
 * @returns Complete stdout/stderr/exit outcome without writing process globals.
 */
export async function runVerifyCommand(
  root: string,
  invocation: VerifyInvocation,
  options: {
    readonly signal?: AbortSignal;
    readonly cancellationSignal?: 'SIGINT' | 'SIGTERM';
    readonly homeDirectory?: string;
    /** @purpose Internal read-only pre-commit policy; never exposed as a public CLI flag. */
    readonly stagedCandidate?: boolean;
    /** @purpose Deterministic fake/provider injection for exact-SHA remote contract tests. */
    readonly remoteObserver?: RemotePipelineObserver;
    /** @purpose Injectable provider discovery; defaults to origin+credential read-only resolution. */
    readonly resolveRemoteObserver?: typeof resolveRemotePipelineObserver;
    /** @purpose Optional scope already resolved by a trusted caller such as the SDD facade. */
    readonly request?: VerifyCommandRequest;
    /** @internal A wave must not spawn if its prepared plan changed. */
    readonly expectedPlan?: VerifyPlan;
    /** @purpose Reject checkout drift between bound preflight and execution. */
    readonly expectedHead?: string;
    /** @internal Full plan already admitted by the SDD journal. */
    readonly rustRecheck?: boolean;
    /** @purpose Ordered SDD requests stop before independent successors on failure. */
    readonly failFast?: boolean;
    /** @purpose Report step metadata to the SDD progress channel. */
    readonly onStep?: import('../../../shared/verify/execution/repair-loop.ts').VerifyStepObserver;
  } = {}
): Promise<{
  /** @purpose Deterministic process exit status. */
  readonly exitCode: number;
  /** @purpose Complete selected text or JSON report, including trailing newline. */
  readonly stdout: string;
  /** @purpose Actionable invocation/planning diagnostic, otherwise empty. */
  readonly stderr: string;
  /** @purpose Immutable internal report when planning reached a terminal product. */
  readonly report?: VerifyRunReport;
}> {
  try {
    const canonicalRoot = fs.realpathSync(root);
    const request = options.request;
    const planning = resolveMultistackVerifyPlan(canonicalRoot, invocation.phase, {
      ...(request?.additional ? { additional: request.additional } : {}),
      scope: request?.scope ?? { mode: 'all', files: [] },
      ...(request?.knownDeletedFiles === undefined
        ? {}
        : { knownDeletedFiles: request.knownDeletedFiles }),
      ...(options.homeDirectory === undefined ? {} : { homeDirectory: options.homeDirectory }),
    });
    if (
      options.expectedPlan !== undefined &&
      JSON.stringify(planning.plan) !== JSON.stringify(options.expectedPlan)
    ) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: '[verify] prepared wave plan changed before execution\n',
      };
    }
    const plannedHeadSha = headSha(canonicalRoot);
    if (options.expectedHead !== undefined && plannedHeadSha !== options.expectedHead)
      return { exitCode: 1, stdout: '', stderr: '[verify] checkout changed before execution\n' };
    let executionPlanning = planning;
    if (options.rustRecheck) {
      if (options.expectedPlan === undefined || invocation.planOnly)
        return {
          exitCode: 1,
          stdout: '',
          stderr: '[verify] recheck requires an admitted full plan\n',
        };
      const projected = projectRustRecheckPlan(planning.plan);
      if (projected === null)
        return {
          exitCode: 1,
          stdout: '',
          stderr: '[verify] recheck requires the strict built-in Rust plan\n',
        };
      executionPlanning = { ...planning, plan: projected };
    }
    const remoteRequired = executionPlanning.plan.trust.level === 'remote-provider';
    const remoteResolution = remoteRequired
      ? options.remoteObserver === undefined
        ? (options.resolveRemoteObserver ?? resolveRemotePipelineObserver)(canonicalRoot)
        : { ok: true as const, observer: options.remoteObserver }
      : undefined;
    if (remoteRequired) {
      const resolvedRemote = remoteResolution!;
      executionPlanning = {
        ...executionPlanning,
        readiness: {
          ...executionPlanning.readiness,
          entries: executionPlanning.readiness.entries.map((entry) =>
            entry.requirementId.endsWith(':selector-trust')
              ? resolvedRemote.ok
                ? {
                    ...entry,
                    status: 'READY' as const,
                    message: `${resolvedRemote.observer.provider} exact-SHA observer is available`,
                    fix: undefined,
                  }
                : { ...entry, message: resolvedRemote.message, fix: resolvedRemote.fix }
              : entry
          ),
          status:
            resolvedRemote.ok &&
            executionPlanning.readiness.entries.every(
              (entry) =>
                entry.requirementId.endsWith(':selector-trust') ||
                entry.status !== 'BLOCKED' ||
                entry.blocking === false
            )
              ? executionPlanning.readiness.entries.some(
                  (entry) =>
                    !entry.requirementId.endsWith(':selector-trust') && entry.status !== 'READY'
                )
                ? 'DEGRADED'
                : 'READY'
              : 'BLOCKED',
        },
      };
    }
    const [only] = executionPlanning.plan.steps;
    const observation =
      executionPlanning.plan.steps.length === 1 &&
      only?.effect === 'observe' &&
      only.executor === 'local'
        ? only.id
        : undefined;
    const execution = invocation.planOnly
      ? undefined
      : await withinBudget(
          canonicalRoot,
          () =>
            runLocalVerifyPlan(canonicalRoot, executionPlanning.plan, executionPlanning.readiness, {
              signal: options.signal,
              cancellationSignal: options.cancellationSignal,
              signalHandlers: false,
              failFast: options.failFast,
              onStep: options.onStep,
              stagedCandidate: options.stagedCandidate,
              ...(remoteRequired && remoteResolution?.ok
                ? {
                    remote: {
                      observer: remoteResolution.observer,
                      sourceSha: plannedHeadSha,
                    },
                  }
                : {}),
            }),
          options.signal,
          observation,
          [
            executionPlanning.plan.phase,
            ...(request?.additional
              ? [request.additional.phase, ...(request.additional.also ?? [])]
              : []),
          ]
        );
    const report = buildVerifyRunReport({
      root: canonicalRoot,
      phase: invocation.phase,
      headSha: plannedHeadSha,
      planning: executionPlanning,
      execution,
      ...(request?.rules === undefined ? {} : { rules: request.rules }),
      ...(request?.workflow === undefined
        ? {}
        : {
            sdd: {
              task: request.workflow.task,
              phase: request.workflow.phase,
              deletedFiles: request.knownDeletedFiles ?? [],
            },
          }),
    });
    const stdout =
      invocation.format === 'json'
        ? renderVerifyJson(report, canonicalRoot, invocation.planOnly)
        : renderVerifyText(report, canonicalRoot, invocation.planOnly);
    return {
      exitCode:
        execution?.cancellation?.exitCode ?? (invocation.planOnly ? 0 : exitCodeFor(report)),
      stdout: `${stdout}\n`,
      stderr: '',
      report,
    };
  } catch (cause) {
    return { exitCode: 4, stdout: '', stderr: `${safeVerifyText(errorMessage(cause), root)}\n` };
  }
}
