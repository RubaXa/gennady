// @file: Parent SDD artifact observation tests.
// @spec: CLI-SDD-VERIFY
// @consumers: node:test

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { observeSddArtifacts, type SddArtifactObservation } from '../sdd-artifact-observation.ts';

test('one parent report wraps a batch and preserves each outcome without touching files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-artifact-observation-test-'));
  try {
    const file = join(root, 'untouched.txt');
    writeFileSync(file, 'foreign project bytes');
    const reports: SddArtifactObservation[] = [];
    const statuses = [0, 1, 130, 143, 4];
    const runs: number[] = [];
    const measurements = [100, 200, 90, 190];
    const result = await observeSddArtifacts(
      root,
      async () => {
        for (const status of statuses) runs.push(status);
        return { exitCode: 1, stdout: 'batch stdout', stderr: 'original failure' };
      },
      (report) => reports.push(report),
      { readFreeSpace: () => measurements.shift() ?? null, now: () => 10 }
    );
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, 'batch stdout');
    assert.equal(result.stderr, 'original failure');
    assert.deepEqual(runs, statuses);
    assert.equal(reports.length, 1);
    assert.deepEqual(reports[0]!.verification, { exitCode: 1, threw: false });
    assert.deepEqual(reports[0]!.freeSpaceDeltaBytes, { project: -10, temporary: -10 });
    assert.equal(reports[0]!.peakBytes, null);
    assert.equal(reports[0]!.cleanup, 'not-performed');
    assert.equal(reports[0]!.externalPaths, 'protected');
    assert.deepEqual(readdirSync(root), ['untouched.txt']);
    assert.equal(readFileSync(file, 'utf8'), 'foreign project bytes');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('exceptions and reporting failures do not hide the original failure', async () => {
  const failure = new Error('original verify failure');
  let observed: SddArtifactObservation | undefined;
  await assert.rejects(
    observeSddArtifacts(
      '/',
      async (): Promise<{ exitCode: number }> => {
        throw failure;
      },
      (report) => {
        observed = report;
        throw new Error('cannot write report');
      },
      {
        readFreeSpace: () => {
          throw new Error('unavailable');
        },
      }
    ),
    (cause) => cause === failure
  );
  assert.deepEqual(observed?.verification, { exitCode: null, threw: true });
  assert.equal(observed?.before.projectFreeBytes, null);
  assert.equal(observed?.after.temporaryFreeBytes, null);
});

test('cancellation and ordinary error exit codes are never converted into PASS', async () => {
  for (const code of [1, 4, 130, 143]) {
    const reports: SddArtifactObservation[] = [];
    const result = await observeSddArtifacts(
      '/',
      async () => ({ exitCode: code }),
      (r) => reports.push(r)
    );
    assert.equal(result.exitCode, code);
    assert.equal(reports[0]?.verification.exitCode, code);
    assert.equal(reports[0]?.managedResources, 0);
  }
});
