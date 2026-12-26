// @file: Honest read-only resource observation for a parent SDD verification invocation.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify CLI

import { statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  createSddScratch,
  releaseSddScratch,
  activateSddScratch,
  deactivateSddScratch,
  SDD_SCRATCH_ENV,
  type OwnedScratch,
  type ScratchDisposition,
} from './sdd-artifact-scratch.ts';

/** @purpose Space measurements; null means unavailable, not zero. */
export type SddArtifactSpace = {
  /** @purpose Available bytes on the project filesystem, or null when unknown. */
  readonly projectFreeBytes: number | null;
  /** @purpose Available bytes on the temporary filesystem, or null when unknown. */
  readonly temporaryFreeBytes: number | null;
};

/** @purpose One parent SDD resource report, independent of the Verify verdict. */
export type SddArtifactObservation = {
  /** @purpose Stable schema discriminator. */
  readonly schema: 'gennady.sdd-artifacts-observation.schema-1';
  /** @purpose Whether this invocation allocated managed scratch. */
  readonly state: 'observation-only' | 'managed-scratch';
  /** @purpose Original verification exit code and exception state. */
  readonly verification: { readonly exitCode: number | null; readonly threw: boolean };
  /** @purpose Free-space measurements before execution. */
  readonly before: SddArtifactSpace;
  /** @purpose Free-space measurements after cleanup. */
  readonly after: SddArtifactSpace;
  /** @purpose Filesystem free-space deltas, including unrelated activity. */
  readonly freeSpaceDeltaBytes: {
    readonly project: number | null;
    readonly temporary: number | null;
  };
  /** @purpose Peak usage, unavailable without sampling. */
  readonly peakBytes: null;
  /** @purpose Explanation for the missing peak measurement. */
  readonly peakReason: string;
  /** @purpose Number of scratch resources allocated by this parent. */
  readonly managedResources: 0 | 1;
  /** @purpose Terminal cleanup state, separate from verification. */
  readonly cleanup: 'not-performed' | 'removed' | 'retained';
  /** @purpose Scratch path and cleanup outcome when allocated. */
  readonly scratch: ({ readonly path: string } & ScratchDisposition) | null;
  /** @purpose Previously orphaned resources removed or retained during admission. */
  readonly recovery: OwnedScratch['recovery'] | null;
  /** @purpose Policy for existing paths outside the managed registry. */
  readonly externalPaths: 'protected';
  /** @purpose Monotonic elapsed time in milliseconds. */
  readonly durationMs: number;
  /** @purpose Boundaries and unmeasured aspects of this report. */
  readonly limitations: readonly string[];
};

type FreeSpaceReader = (path: string) => number | null;

function availableBytes(path: string): number | null {
  try {
    const stat = statfsSync(path);
    const bytes = stat.bavail * stat.bsize;
    return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
}

function delta(after: number | null, before: number | null): number | null {
  return after === null || before === null ? null : after - before;
}

/**
 * Observe a single parent SDD invocation, including batches, waves and fallback.
 * Existing project/user paths remain external and protected. The optional private scratch
 * is leased only to synchronous subprocesses. It is not a build cache or a general TMPDIR.
 * @param projectRoot Project whose filesystem is observed.
 * @param run Parent verification or adapter callback.
 * @param emit Receiver for the terminal resource report.
 * @param [options] Measurement and scratch allocation policy.
 * @returns The original callback outcome.
 */
export async function observeSddArtifacts<T extends { readonly exitCode: number }>(
  projectRoot: string,
  run: () => Promise<T>,
  emit: (report: SddArtifactObservation) => void,
  options: {
    readonly readFreeSpace?: FreeSpaceReader;
    readonly temporaryRoot?: string;
    readonly now?: () => number;
    readonly manageScratch?: boolean;
  } = {}
): Promise<T> {
  const read = options.readFreeSpace ?? availableBytes;
  const now = options.now ?? (() => performance.now());
  const safeRead = (path: string): number | null => {
    try {
      const value = read(path);
      return value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;
    } catch {
      return null;
    }
  };
  const measure = (): SddArtifactSpace => ({
    projectFreeBytes: safeRead(projectRoot),
    temporaryFreeBytes: safeRead(options.temporaryRoot ?? tmpdir()),
  });
  const start = now();
  const before = measure();
  let exitCode: number | null = null;
  let threw = true;
  let scratch: OwnedScratch | undefined;
  const previousScratch = process.env[SDD_SCRATCH_ENV];
  try {
    if (options.manageScratch === true) {
      scratch = createSddScratch(projectRoot);
      activateSddScratch(scratch);
      process.env[SDD_SCRATCH_ENV] = scratch.path;
    }
    const result = await run();
    exitCode = result.exitCode;
    threw = false;
    return result;
  } finally {
    if (scratch !== undefined) {
      deactivateSddScratch(scratch);
      if (previousScratch === undefined) delete process.env[SDD_SCRATCH_ENV];
      else process.env[SDD_SCRATCH_ENV] = previousScratch;
    }
    const release = scratch === undefined ? undefined : releaseSddScratch(scratch);
    const after = measure();
    const report: SddArtifactObservation = {
      schema: 'gennady.sdd-artifacts-observation.schema-1',
      state: scratch === undefined ? 'observation-only' : 'managed-scratch',
      verification: { exitCode, threw },
      before,
      after,
      freeSpaceDeltaBytes: {
        project: delta(after.projectFreeBytes, before.projectFreeBytes),
        temporary: delta(after.temporaryFreeBytes, before.temporaryFreeBytes),
      },
      peakBytes: null,
      peakReason: 'not sampled; filesystem free-space changes can include other processes',
      managedResources: scratch === undefined ? 0 : 1,
      cleanup: release?.status ?? 'not-performed',
      scratch:
        scratch === undefined || release === undefined ? null : { path: scratch.path, ...release },
      recovery: scratch?.recovery ?? null,
      externalPaths: 'protected',
      durationMs: Math.max(0, Math.round(now() - start)),
      limitations: [
        'Scratch registry and reservation cover managed synchronous scratch only; no build-cache management.',
        'Scratch is for synchronous consumers only; a background lease API is not implemented.',
        'Existing build paths and inherited environment are unchanged and are not managed.',
        'Filesystem free-space delta cannot be attributed to this invocation.',
      ],
    };
    // A reporting failure must not mask the verification result or its original exception.
    try {
      emit(report);
    } catch {
      /* the caller retains its original result */
    }
  }
}
