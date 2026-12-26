// @file: Invocation-local reuse for explicitly repeatable local observations.
// @spec: CLI-VERIFY
// @consumers: sdd-verify.facade, local.executor, sdd-verify-batch
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProcessOutcome } from './local.executor.ts';
import type { PlannedVerifyStep } from '../model/verify-step.type.ts';

type Samples = Map<string, ProcessOutcome>;
type Frame = {
  allowed: ReadonlySet<string>;
  entries: Samples;
  prefix: string[];
  eligible: boolean;
};
const active = new AsyncLocalStorage<Frame>();

/**
 * @purpose Share successful observations only inside one sequential recheck.
 * @invariant No journal, approval, guard, repair, statistics or verdict is skipped.
 * List only deterministic steps independent of ignored files,
 * wall clock, external state, task identity and attempt journal content.
 */
export class BatchObservations {
  /** @purpose Active input snapshot. */
  private inputs = '';
  /** @purpose Successful published observations. */
  private committed: Samples = new Map();
  /** @purpose Unpublished candidate. */
  private pending?: Frame;
  /** @purpose Open an isolated batch.
   * @param allowed Explicit deterministic steps. */
  constructor(private readonly allowed: ReadonlySet<string>) {}

  /** @purpose Isolate tentative outputs until the owning journal accepts its terminal verdict.
   * @param inputs Snapshot key.
   * @param action Phase execution.
   * @returns Phase result. */
  run<T>(inputs: string, action: () => Promise<T>): Promise<T> {
    if (this.inputs !== inputs) this.committed.clear();
    this.inputs = inputs;
    const frame = {
      allowed: this.allowed,
      entries: new Map(this.committed),
      prefix: [],
      eligible: true,
    };
    this.pending = frame;
    return active.run(frame, action);
  }

  /** @purpose Reject partial, mutated and failed evidence.
   * @param ok Phase recorded successfully. */
  finish(ok: boolean): void {
    this.committed = ok && this.pending ? this.pending.entries : new Map();
    this.pending = undefined;
  }
}

/** @purpose Reuse only an identical ordered prefix and retain the original process identity.
 * @param step Current planned step.
 * @param execute Uncached invocation.
 * @returns Verified process result. */
export async function observeBatchStep(
  step: PlannedVerifyStep,
  execute: () => Promise<ProcessOutcome>
): Promise<ProcessOutcome> {
  const frame = active.getStore();
  if (!frame) return execute();
  if (
    step.executor !== 'local' ||
    step.effect !== 'observe' ||
    !step.command ||
    !frame.allowed.has(step.id)
  ) {
    frame.eligible = false;
  }
  if (!frame.eligible) return execute();
  frame.prefix.push(JSON.stringify(step));
  const key = JSON.stringify(frame.prefix);
  const previous = frame.entries.get(key);
  if (previous) return previous;
  const actual = await execute();
  if (
    actual.exitCode === 0 &&
    actual.termination === 'completed' &&
    !actual.spawnError &&
    frame.entries.size < 128
  )
    frame.entries.set(key, actual);
  return actual;
}
