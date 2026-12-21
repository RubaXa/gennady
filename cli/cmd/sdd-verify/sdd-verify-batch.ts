// @file: Sequential SDD phase coordinator; each phase retains its own journal lease and report.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify/index.ts

import { runSddVerifyFacade } from './sdd-verify.facade.ts';
import { resolveTicketArg } from '../../../shared/sdd/ticket-resolve.ts';
import { validateCurrentSddPhaseAttempt } from '../../../shared/sdd/verify/sdd-attempt-journal.ts';
import { createHash } from 'node:crypto';
import { trySddVerifyWave } from './sdd-verify-wave.ts';
import { safeVerifyText } from '../../../shared/verify/reporting/report-safety.ts';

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
  } = {}
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  if (pairs.length === 0) {
    return { exitCode: 1, stdout: '', stderr: '[sdd-verify] batch has no phases\n' };
  }
  let exitCode = 0;
  let stdout = '';
  let stderr = '';
  const started = performance.now();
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
  for (let index = 0; index < pairs.length; ) {
    if (options.signal?.aborted) {
      exitCode = options.signal.reason === 'SIGTERM' ? 143 : 130;
      stderr += '[sdd-verify] batch interrupted; remaining phases were not verified\n';
      break;
    }
    const end = index + contiguousSddPhaseGroupLength(pairs, index);
    let wave: Awaited<ReturnType<typeof trySddVerifyWave>> = null;
    try {
      if (!options.recheck && end - index > 1)
        wave = await trySddVerifyWave(root, pairs.slice(index, end), options);
    } catch (cause) {
      stderr += `[sdd-verify] wave failed: ${safeVerifyText(cause instanceof Error ? cause.message : String(cause), root)}\n`;
      exitCode = 1;
      break;
    }
    if (wave !== null) sharedWaves++;
    const count = wave === null ? 1 : wave.length;
    for (let offset = 0; offset < count; offset++) {
      const pair = pairs[index + offset]!;
      const phaseStarted = performance.now();
      const result =
        wave === null
          ? await runSddVerifyFacade(root, pair.task, pair.phase, options)
          : wave[offset]!;
      for (const item of result.report?.results ?? [])
        if (item.process !== undefined) processIds.add(item.process.identity);
      entries.push({
        phase: pair.phase,
        taskDigest: createHash('sha256').update(pair.task).digest('hex'),
        durationMs: wave === null ? Math.round(performance.now() - phaseStarted) : null,
        processes:
          result.report?.results.filter((item) => item.process !== undefined).length ?? null,
        exitCode: result.exitCode,
        current: false,
      });
      stdout += result.stdout;
      stderr += result.stderr;
      if (result.exitCode !== 0) exitCode = result.exitCode;
      else passed.push({ ...pair, entry: entries[entries.length - 1]! });
    }
    index += count;
  }
  if (!options.signal?.aborted) {
    for (const pair of passed) {
      const ticket = resolveTicketArg(pair.task, root, 'execution');
      const current = ticket.ok
        ? validateCurrentSddPhaseAttempt(root, ticket.path, pair.phase)
        : null;
      if (!current?.ok) {
        exitCode = 1;
        stderr += `[sdd-verify] batch phase ${pair.phase} is no longer current: ${current?.issue ?? 'ticket cannot be resolved'}\n`;
      } else pair.entry.current = true;
    }
  }
  if (options.signal?.aborted) exitCode = options.signal.reason === 'SIGTERM' ? 143 : 130;
  const summary = {
    schema: 'gennady.sdd-verify-batch.v1',
    mode: sharedWaves === 0 ? 'independent' : 'shared-wave',
    sharedWaves,
    durationMs: Math.round(performance.now() - started),
    requested: pairs.length,
    confirmed: entries.filter((entry) => entry.current).length,
    processes: entries.every((entry) => entry.processes !== null) ? processIds.size : null,
    entries,
  };
  stdout += `[sdd-verify] batch-summary ${JSON.stringify(summary)}\n`;
  return { exitCode, stdout, stderr };
}
