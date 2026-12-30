// @file: Sequential SDD phase coordinator; each phase retains its own journal lease and report.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify/index.ts

import { BatchObservations } from '../../../shared/verify/execution/batch-observations.ts';
import { RustRecheckObservations } from '../../../shared/verify/execution/rust-recheck-observations.ts';
import { approvalReport } from '../../../shared/sdd/delegation.ts';
import { safeVerifyText } from '../../../shared/verify/reporting/report-safety.ts';
import { runProjectPreflight } from './preflight.ts';
import { inspectDelta } from './test-impact.ts';
import { runSddVerifyFacade } from './sdd-verify.facade.ts';
import { resolveTicketArg } from '../../../shared/sdd/ticket-resolve.ts';
import { inspectSddTicketAttempts } from '../../../shared/sdd/verify/sdd-attempt-journal.ts';
import { createHash } from 'node:crypto';
import { trySddVerifyWave, WavePreflightFailure } from './sdd-verify-wave.ts';
import { cancellationCode, progressLabel, type SddProgress } from './progress.ts';

/**
 * @purpose Preserve input order while grouping adjacent distinct phases of one ticket.
 * @param pairs Ordered requested phases.
 * @param start First phase index.
 * @returns Number of adjacent phases in the group.
 */
export function contiguousSddPhaseGroupLength(
  pairs: readonly { readonly task: string; readonly phase: string }[],
  start: number
): number {
  const first = pairs[start];
  if (first === undefined) return 0;
  let end = start + 1;
  const phases = new Set([first.phase]);
  while (end < pairs.length && pairs[end]!.task === first.task && !phases.has(pairs[end]!.phase)) {
    phases.add(pairs[end]!.phase);
    end++;
  }
  return end - start;
}

/**
 * @purpose Run explicit phases in order, preserving each facade's separate attempt journal.
 * @param root Project root.
 * @param pairs Ordered requested phases.
 * @param [options] Cancellation, personal configuration and recheck mode.
 * @returns Batch output and exit status.
 */
export async function runSddVerifyBatch(
  root: string,
  pairs: readonly { readonly task: string; readonly phase: string }[],
  options: {
    readonly signal?: AbortSignal;
    readonly homeDirectory?: string;
    readonly recheck?: boolean;
    readonly progress?: SddProgress;
    /** @purpose Stream advisory text separately from metadata-only progress and run logs. */
    readonly warning?: (message: string) => void;
    readonly single?: boolean;
  } = {}
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  if (pairs.length === 0) {
    return { exitCode: 1, stdout: '', stderr: '[sdd-verify] batch has no phases\n' };
  }
  let exitCode = 0;
  let stdout = '';
  let stderr = '';
  const started = performance.now();
  let attempted = 0;
  let faultIndex = 0;
  let reason = '';
  const emit = (
    fields: Omit<
      Parameters<SddProgress>[0],
      'requested' | 'attempted' | 'notStarted' | 'durationMs'
    >
  ) => {
    options.progress?.({
      ...fields,
      requested: pairs.length,
      attempted,
      notStarted: pairs.length - attempted,
      durationMs: Math.round(performance.now() - started),
    });
  };
  const identity = (index: number) => ({
    index: index + 1,
    phase: progressLabel(pairs[index]!.phase),
  });
  emit({ event: 'START' });
  let delta: ReturnType<typeof inspectDelta> | undefined;
  const entries: {
    phase: string;
    taskDigest: string;
    durationMs: number | null;
    processes: number | null;
    exitCode: number;
    current: boolean;
  }[] = [];
  const passed: {
    readonly task: string;
    readonly phase: string;
    readonly entry: (typeof entries)[number];
  }[] = [];
  const processIds = new Set<string>();
  let sharedWaves = 0;
  let sharedObservations = 0;
  let currentProofs = 0;
  const repeatable = new Set(
    (process.env.GENNADY_REPEATABLE_STEPS ?? '').split(',').filter(Boolean)
  );
  const observations =
    options.recheck && repeatable.size ? new BatchObservations(repeatable) : undefined;
  let groupEnd = 0;
  let rustGroup: RustRecheckObservations | undefined;
  try {
    // Read-only admission of the entire batch. A preflight is never a grant:
    // the facade still checks the current ticket immediately before execution.
    const warn = (reason: string, detail: string) => {
      emit({ event: 'WARNING', reason });
      const message =
        '[sdd-verify] warning ' +
        reason +
        ' ' +
        safeVerifyText(detail, root)
          .replace(/[\r\n]/g, ' ')
          .slice(0, 2048) +
        '\n';
      if (options.warning) options.warning(message);
      else stderr += message;
    };
    const queuePreflight = { specs: new Set<string>(), warn };
    const admitted = new Set<string>();
    let checkRejectedOutput = false;
    for (const [index, pair] of pairs.entries()) {
      if (options.signal?.aborted) break;
      const key = JSON.stringify([pair.task, pair.phase]);
      if (admitted.has(key)) continue;
      faultIndex = index;
      const prepared = await runSddVerifyFacade(root, pair.task, pair.phase, {
        homeDirectory: options.homeDirectory,
        signal: options.signal,
        internalPlanOnly: true,
        queuePreflight,
      });
      const blocked = prepared.report?.readiness.status === 'BLOCKED';
      // A direct request to verify a promised output owns a failed attempt even when
      // that file is missing. Recheck under the lease without admitting any commands.
      // An invalid batch, including a batch of one, must leave every ticket untouched.
      if (options.single && pairs.length === 1 && prepared.rejection === 'INVALID_OUTPUT') {
        checkRejectedOutput = true;
        break;
      }
      if (prepared.exitCode || !prepared.report || blocked) {
        exitCode = prepared.exitCode || 1;
        reason = prepared.rejection ?? (blocked ? 'READINESS_BLOCKED' : 'PREFLIGHT_FAILED');
        stderr +=
          '[sdd-verify] batch entry ' +
          (index + 1) +
          ' rejected: ' +
          reason +
          '\n' +
          prepared.stderr;
        if (blocked) stderr += prepared.stdout + '[sdd-verify] preflight VERDICT BLOCKED\n';
        break;
      }
      admitted.add(key);
    }
    if (!exitCode && !checkRejectedOutput && !options.signal?.aborted) {
      faultIndex = 0;
      const project = await runProjectPreflight(root, {
        homeDirectory: options.homeDirectory,
        signal: options.signal,
        warn,
        start: () => emit({ event: 'PREPARE', phase: 'ready-preflight' }),
      });
      if (project) {
        stdout += project.stdout;
        stderr += project.stderr;
        if ('report' in project)
          for (const item of project.report?.results ?? [])
            if (item.process) processIds.add(item.process.identity);
        if (project.exitCode) {
          reason = 'PROJECT_PREFLIGHT_FAILED';
          exitCode = project.exitCode;
        }
      }
    }
    if (!exitCode && options.recheck && !options.signal?.aborted) {
      try {
        delta = inspectDelta(root, pairs);
      } catch {
        /* optional diagnostics */
      }
    }
    for (let index = 0; !exitCode && index < pairs.length; ) {
      if (options.signal?.aborted) break;
      faultIndex = index;
      const end = index + contiguousSddPhaseGroupLength(pairs, index);
      if (options.recheck && index >= groupEnd) {
        groupEnd = end;
        rustGroup = end - index > 1 ? new RustRecheckObservations() : undefined;
      }
      const phaseStarted = performance.now();
      let width = 1;
      const start = (size: number) => {
        width = size;
        attempted += size;
        emit({ event: 'PHASE_START', ...identity(index), width });
      };
      const execution = {
        ...options,
        onStep: (stepId: string, attempt: number, verdict?: string) => {
          const failed = verdict !== undefined && !['pass', 'waived', 'skipped'].includes(verdict);
          emit({
            event: verdict === undefined ? 'STEP_START' : 'STEP_END',
            ...identity(index),
            width,
            stepIndex: attempt,
            step: progressLabel(stepId),
            ...(verdict ? { status: verdict } : {}),
            ...(failed ? { action: 'STOP' as const } : {}),
          });
        },
      };
      let wave: Awaited<ReturnType<typeof trySddVerifyWave>> = null;
      if (!options.recheck && end - index > 1) {
        emit({ event: 'PREPARE', ...identity(index), width: end - index });
        wave = await trySddVerifyWave(root, pairs.slice(index, end), {
          ...execution,
          startWave: () => start(end - index),
        });
      }
      if (wave !== null) sharedWaves++;
      else if (options.signal?.aborted) break;
      else start(1);
      const count = wave === null ? 1 : wave.length;
      if (count !== width) throw new Error('Wave result cardinality changed');
      for (let offset = 0; offset < count; offset++) {
        const pair = pairs[index + offset]!;
        const result =
          wave === null
            ? await runSddVerifyFacade(root, pair.task, pair.phase, {
                ...execution,
                checkRejectedOutput,
                rustGroup,
                observations,
              })
            : wave[offset]!;
        if (result.exitCode !== 0) rustGroup?.clear();
        for (const item of result.report?.results ?? []) {
          const processId = item.process?.identity;
          if (!processId) continue;
          if (processIds.has(processId)) sharedObservations++;
          processIds.add(processId);
        }
        const alreadyCurrent =
          result.exitCode === 0 && 'currentProof' in result && result.currentProof === true;
        if (alreadyCurrent) currentProofs++;
        entries.push({
          phase: progressLabel(pair.phase),
          taskDigest: createHash('sha256').update(pair.task).digest('hex'),
          durationMs: wave === null ? Math.round(performance.now() - phaseStarted) : null,
          processes: alreadyCurrent
            ? 0
            : (result.report?.results.filter((item) => item.process !== undefined).length ?? null),
          exitCode: result.exitCode,
          current: false,
        });
        stdout += result.stdout;
        stderr += result.stderr;
        if (result.exitCode !== 0) {
          if (!exitCode) {
            faultIndex = index + offset;
            exitCode = result.exitCode;
            reason = result.stderr.includes('approval gate:')
              ? 'APPROVAL_REQUIRED'
              : result.report?.verdict === 'pass'
                ? 'EVIDENCE_INVALID'
                : (result.report?.verdict.toUpperCase() ?? 'PREFLIGHT_FAILED');
          }
        } else passed.push({ ...pair, entry: entries[entries.length - 1]! });
        emit({
          event: 'PHASE_END',
          ...identity(index + offset),
          width,
          exitCode: result.exitCode,
          status: result.exitCode === 0 ? (alreadyCurrent ? 'CURRENT' : 'RECORDED') : 'FAILED',
          ...(result.exitCode !== 0 ? { action: 'STOP' as const } : {}),
        });
      }
      index += count;
      if (exitCode !== 0) break;
    }
  } catch (error) {
    if (error instanceof WavePreflightFailure) {
      faultIndex += error.offset;
      exitCode = error.outcome.exitCode;
      reason = error.outcome.stderr.includes('approval gate:')
        ? 'APPROVAL_REQUIRED'
        : 'PREFLIGHT_FAILED';
      stderr += error.outcome.stderr;
    } else {
      exitCode = 1;
      reason = 'EXECUTION_ERROR';
      stderr += '[sdd-verify] execution failed before a reliable terminal result\n';
    }
  }
  try {
    if (!options.signal?.aborted) {
      // After the last writer, inspect each ticket once for this synchronous final audit.
      const readers = new Map<string, ReturnType<typeof inspectSddTicketAttempts>>();
      for (const pair of passed) {
        const ticket = resolveTicketArg(pair.task, root, 'execution');
        let current = null;
        if (ticket.ok) {
          const read = readers.get(ticket.path) ?? inspectSddTicketAttempts(root, ticket.path);
          readers.set(ticket.path, read);
          current = read(pair.phase);
        }
        if (!current?.ok) {
          if (!exitCode) {
            exitCode = 1;
            reason = 'STALE_EVIDENCE';
            faultIndex = entries.indexOf(pair.entry);
          }
          stderr += `[sdd-verify] batch phase ${progressLabel(pair.phase)} is no longer current: ${current?.issue ?? 'ticket cannot be resolved'}\n`;
        } else pair.entry.current = true;
      }
    }
  } catch {
    if (!exitCode) {
      exitCode = 1;
      reason = 'AUDIT_ERROR';
    }
    stderr += '[sdd-verify] cannot confirm final evidence\n';
  }
  if (options.signal?.aborted) {
    exitCode = cancellationCode(options.signal);
    reason = 'CANCELLED';
  }
  const confirmed = entries.filter((entry) => entry.current).length;
  if (!exitCode && confirmed !== pairs.length) {
    exitCode = 1;
    reason = 'UNCONFIRMED';
  }
  let approvals;
  if (reason === 'APPROVAL_REQUIRED') {
    try {
      const report = approvalReport(root);
      approvals = report.counts;
      if (report.guidance)
        stderr +=
          '[sdd-verify] project approval diagnostics (not an execution grant)\n' +
          report.guidance +
          '\n';
    } catch {
      stderr += '[sdd-verify] approval diagnostics unavailable; original refusal retained\n';
    }
  }
  emit({
    ...(approvals ? { approvals } : {}),
    event: exitCode === 0 ? 'COMPLETE' : 'STOP',
    confirmed,
    exitCode,
    ...(exitCode ? { action: 'STOP' as const, reason, ...identity(faultIndex) } : {}),
  });
  if (options.recheck) {
    const reason =
      exitCode !== 0
        ? 'Проверка не завершена, снимок не обновлён'
        : currentProofs === pairs.length
          ? 'Изменений нет. Предыдущие проверки актуальны, повторять Verify не нужно.'
          : !delta?.baseline
            ? 'Нет предыдущего снимка. Проверяем выбранные фазы.'
            : delta.changed.length
              ? 'Входные файлы изменились. Связи с тестами не гарантируют полное покрытие, обязательные фазы сохранены.'
              : 'Файлы не изменились. Изменился контекст или нет применимого доказательства PASS.';
    stdout += '[sdd-verify] ' + reason + '\n';
    if (delta?.changed.length)
      stdout +=
        '[sdd-verify] impact ' +
        JSON.stringify({
          changed: delta.changed.slice(0, 20),
          count: delta.changed.length,
          links: delta.links.slice(0, 8),
          linked: delta.links.length,
          complete: false,
        }) +
        '\n';
    if (exitCode === 0 && currentProofs !== pairs.length)
      try {
        delta?.save();
      } catch {
        stderr += '[sdd-verify] impact snapshot unavailable\n';
      }
  }
  const summary = {
    schema: 'gennady.sdd-verify-batch.v1',
    mode: sharedWaves === 0 && sharedObservations === 0 ? 'independent' : 'shared-wave',
    sharedWaves,
    ...(sharedObservations ? { sharedObservations } : {}),
    ...(currentProofs ? { currentProofs } : {}),
    durationMs: Math.round(performance.now() - started),
    requested: pairs.length,
    attempted,
    notStarted: pairs.length - attempted,
    exitCode,
    ...(exitCode === 0 ? {} : { action: 'STOP', reason }),
    confirmed,
    processes: entries.every((entry) => entry.processes !== null) ? processIds.size : null,
    entries,
  };
  if (!options.single) stdout += `[sdd-verify] batch-summary ${JSON.stringify(summary)}\n`;
  return { exitCode, stdout, stderr };
}
