// @file: Runner-owned, batch-local proof for identical built-in Rust observations.
// @spec: CLI-VERIFY
// @consumers: sdd-verify-batch, sdd-verify.facade, local.executor

import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProcessOutcome } from './local.executor.ts';
import type { VerifyPlan } from '../model/verify-report.type.ts';
import type { PlannedVerifyStep } from '../model/verify-step.type.ts';

type Observations = Map<string, ProcessOutcome>;
type Phase = { readonly prefix: ReadonlyMap<string, string>; readonly observations: Observations };
const execution = new AsyncLocalStorage<Phase>();

/**
 * @purpose A group only lives for one ordered list of distinct phases within one ticket.
 * @invariant Entries are runner outputs from a previously committed, successful read-only recheck.
 * Historical file entries authorize eligibility only. They never populate observation evidence.
 */
export class RustRecheckObservations {
  /** @purpose Completed outputs associated with the current ticket group. */
  #accepted = new Map<string, ProcessOutcome>();
  /** @purpose Exact worktree, runtime, checkout and HEAD binding. */
  #inputs = '';
  /** @purpose Terminal bytes required before the next phase can observe a prior process. */
  #journal: string | undefined;
  /** @purpose Tentative runner outputs awaiting journal commit. */
  #pending: Phase | undefined;

  /**
   * @purpose Bind an execution to the currently leased worktree and the observed ticket bytes.
   * @param journal Exact ticket content admitted by the facade.
   * @param inputs Canonical repository, HEAD, source and toolchain identity.
   * @param projected Admitted built-in Rust read-only DAG.
   * @param execute Runner callback under the live journal lease.
   * @returns The runner outcome with original process identities.
   */
  async run<T>(
    journal: string,
    inputs: string,
    projected: VerifyPlan,
    execute: () => Promise<T>
  ): Promise<T> {
    if (inputs !== this.#inputs || journal !== this.#journal) this.clear();
    this.#inputs = inputs;
    const phase = {
      prefix: new Map(
        projected.steps
          .slice(0, 3)
          .map((step, i) => [JSON.stringify(step), JSON.stringify(projected.steps.slice(0, i + 1))])
      ),
      observations: new Map(this.#accepted),
    };
    this.#pending = phase;
    return execution.run(phase, execute);
  }

  /**
   * @purpose Publish observations only after the journal accepted a complete terminal PASS.
   * @param journal Exact terminal bytes that the next phase must still observe.
   */
  commit(journal: string): void {
    if (!this.#pending) return this.clear();
    this.#journal = journal;
    this.#accepted = this.#pending.observations;
    this.#pending = undefined;
  }

  /** @purpose Drop all observations after interruption, failure, ineligibility or input drift. */
  clear(): void {
    this.#inputs = '';
    this.#journal = undefined;
    this.#accepted.clear();
    this.#pending = undefined;
  }
}

/**
 * @purpose Observe only the strict, ordered built-in Rust fmt/check/clippy prefix under a local guard.
 * @param step Exact runner node already admitted as a current recheck.
 * @param execute Normal local execution when no matching observation exists.
 * @returns Original successful process evidence, or a fresh runner outcome.
 */
export async function observeRustPrefix(
  step: PlannedVerifyStep,
  execute: () => Promise<ProcessOutcome>
): Promise<ProcessOutcome> {
  const phase = execution.getStore();
  if (!phase) return execute();
  const key = phase.prefix.get(JSON.stringify(step));
  if (
    !key ||
    step.effect !== 'observe' ||
    step.executor !== 'local' ||
    !['rust:fmt', 'rust:check', 'rust:clippy'].includes(step.id)
  )
    return execute();
  const previous = phase.observations.get(key);
  if (previous !== undefined) return previous;
  const actual = await execute();
  if (actual.termination === 'completed' && actual.exitCode === 0 && !actual.spawnError)
    phase.observations.set(key, actual);
  return actual;
}
