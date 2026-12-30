// @file: Process adapter for the thin SDD-owned facade over universal Verify.
// @spec: CLI-SDD-VERIFY
// @consumers: gennady.ts

import { prepareCommit, finishLog } from './finish.ts';
import {
  observeSddArtifacts,
  type SddArtifactObservation,
} from '../../../shared/sdd/artifacts/sdd-artifact-observation.ts';
import { resolve } from 'node:path';
import { parseSddVerifyInvocation } from './sdd-verify-invocation.ts';
import { writeSddProgress } from './progress.ts';
import { runSddVerifyBatch } from './sdd-verify-batch.ts';

const beta = process.env.GENNADY_SDD_BETA === '1';
const reject = (reason: string, exitCode: number) =>
  writeSddProgress({
    event: 'STOP',
    action: 'STOP',
    reason,
    exitCode,
    requested: 0,
    attempted: 0,
    notStarted: 0,
    durationMs: 0,
    confirmed: 0,
  });
const parsed = parseSddVerifyInvocation(process.argv);
if (!parsed.ok) {
  if (!beta) console.error(parsed.message);
  reject('BAD_INVOCATION', 4);
  process.exitCode = 4;
}

const projectRoot = resolve('.');
if (parsed.ok) {
  if ('batch' in parsed.invocation && parsed.invocation.impact) {
    try {
      const { testImpactPlan } = await import('./test-impact.ts');
      process.stdout.write(
        JSON.stringify(testImpactPlan(projectRoot, parsed.invocation.batch)) + '\n'
      );
    } catch {
      reject('IMPACT_UNAVAILABLE', 1);
      process.exitCode = 1;
    }
  } else {
    const abort = new AbortController();
    let cancellationSignal: 'SIGINT' | 'SIGTERM' | undefined;
    const handlers = new Map<'SIGINT' | 'SIGTERM', () => void>();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const handler = () => {
        cancellationSignal ??= signal;
        abort.abort(signal);
      };
      handlers.set(signal, handler);
      process.on(signal, handler);
    }
    let artifact: SddArtifactObservation | undefined;
    let record: ReturnType<typeof finishLog> | undefined;
    let stage = 'PREFLIGHT';
    try {
      const invocation = parsed.invocation;
      const batch = 'batch' in invocation;
      let confirmed = 0;
      if (batch && invocation.commit) record = finishLog();
      const commit =
        batch && invocation.commit
          ? prepareCommit(
              invocation.batch.map((x) => x.task),
              invocation.commit
            )
          : undefined;
      stage = 'VERIFY';
      const result = await observeSddArtifacts(
        projectRoot,
        () =>
          runSddVerifyBatch(projectRoot, batch ? invocation.batch : [invocation], {
            signal: abort.signal,
            recheck: batch ? invocation.recheck : false,
            single: !batch,
            warning: beta ? undefined : (message) => process.stderr.write(message),
            progress: (e) => {
              record?.(e);
              writeSddProgress(e);
              if (e.event === 'COMPLETE') confirmed = e.confirmed ?? 0;
            },
          }),
        (e) => {
          artifact = e;
        },
        {
          manageScratch:
            process.platform === 'darwin' && process.env.GENNADY_SDD_MANAGE_SCRATCH === '1',
        }
      );
      if (artifact)
        record?.({
          event:
            artifact.state === 'managed-scratch'
              ? 'SCRATCH_' + artifact.cleanup.toUpperCase()
              : 'SPACE_OBSERVED',
        });
      if (artifact?.cleanup === 'retained') throw new Error('SDD_SCRATCH_RETAINED');
      if (result.stdout !== '' && !beta) process.stdout.write(result.stdout);
      if (batch && beta) {
        const last = result.stdout.trimEnd().split('\n').at(-1);
        if (last?.startsWith('[sdd-verify] batch-summary ')) process.stdout.write(last + '\n');
      }
      if (result.stderr !== '' && !beta) process.stderr.write(result.stderr);
      if (commit && result.exitCode === 0) {
        stage = 'COMMIT';
        const summary = JSON.parse(
          result.stdout.trimEnd().split('\n').at(-1)!.slice('[sdd-verify] batch-summary '.length)
        );
        record?.({
          event: 'COMMIT_START',
          processes: summary.processes,
          sharedObservations: summary.sharedObservations ?? 0,
        });
        const head = commit(result.exitCode, confirmed);
        record?.({ event: 'DONE', head });
        console.log('DONE ' + confirmed + '/' + summary.requested + ' ' + head);
      }
      process.exitCode = result.exitCode;
    } catch (cause) {
      if (!beta && cause instanceof Error && cause.message.startsWith('SDD_SCRATCH_'))
        process.stderr.write('[sdd-verify] ' + cause.message + '\n');
      process.exitCode =
        cancellationSignal === 'SIGTERM' ? 143 : cancellationSignal === 'SIGINT' ? 130 : 1;
      record?.({ event: 'STOP_' + stage });
      reject(record ? stage + '_FAILED' : 'EXECUTION_ERROR', process.exitCode);
    } finally {
      if (artifact && !beta)
        process.stderr.write('[sdd-artifacts] ' + JSON.stringify(artifact) + '\n');
      for (const [signal, handler] of handlers) process.off(signal, handler);
    }
  }
}
