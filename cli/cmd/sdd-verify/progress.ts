// @file: Bounded, metadata-only live SDD Verify events shared by single and batch CLI paths.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify/index.ts, sdd-verify-batch.ts

import type { VerifyStepObserver } from '../../../shared/verify/execution/repair-loop.ts';

/** @purpose A non-authoritative channel. Only a successful process and final audit confirm a run. */
export type SddProgress = (event: {
  readonly event:
    | 'START'
    | 'WARNING'
    | 'PREPARE'
    | 'PHASE_START'
    | 'STEP_START'
    | 'STEP_END'
    | 'PHASE_END'
    | 'STOP'
    | 'COMPLETE';
  readonly requested: number;
  readonly attempted: number;
  readonly notStarted: number;
  readonly index?: number;
  readonly phase?: string;
  readonly width?: number;
  readonly step?: string;
  readonly stepIndex?: number;
  readonly status?: string;
  readonly reason?: string;
  readonly exitCode?: number;
  readonly durationMs: number;
  readonly action?: 'STOP';
  readonly approvals?: {
    stale: number;
    pending: number;
    invalid: number;
    unbound: number;
    changedInputs: number;
  };
  readonly confirmed?: number;
}) => void;

/**
 * @purpose Keep hostile phase and step labels, ticket paths, command arguments and output out of progress.
 * @param label Public identifier from the workflow or plan.
 * @returns A bounded token or a fixed marker.
 */
export function progressLabel(label: string): string {
  return /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/.test(label) ? label : 'redacted';
}

/**
 * @purpose Emit one line immediately without deriving control decisions from project output.
 * @param event Bounded progress fields.
 */
export function writeSddProgress(event: Parameters<SddProgress>[0]): void {
  process.stderr.write('[sdd-verify] progress ' + JSON.stringify(event) + '\n');
}

/**
 * @purpose Stop with the operating system cancellation code even between phases.
 * @param [signal] Cooperative signal supplied by the process owner.
 * @returns An interrupt status or zero.
 */
export function cancellationCode(signal?: AbortSignal): number {
  return signal?.aborted ? (signal.reason === 'SIGTERM' ? 143 : 130) : 0;
}

/** @purpose Execution hooks restricted to the SDD adapter. */
export type SddExecution = {
  /** @purpose Observe only the identity and terminal verdict of the current step. */
  readonly onStep?: VerifyStepObserver;
  /** @purpose Stop independent Verify successors after a failure. */
  readonly failFast?: boolean;
};
