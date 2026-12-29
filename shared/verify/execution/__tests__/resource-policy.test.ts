// @file: Integration tests for queueing and resource admission.
// @spec: CLI-VERIFY
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { withinBudget, buildEnvironment } from '../resource-policy.ts';

test(
  'a project slot survives errors and rejects over-budget work before invoking the runner',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-budget-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', root]);
    const config = (bytes: number) =>
      fs.writeFileSync(
        join(root, 'gennady.yaml'),
        'delivery:\n  buildResources: { bytes: ' + bytes + ', reserve: 256, slots: 1, jobs: 2 }\n'
      );
    config(1024);
    let started = 0;
    await assert.rejects(
      withinBudget(root, async () => ++started),
      /budget/
    );
    assert.equal(started, 0);
    config(12000000000);
    await assert.rejects(
      withinBudget(root, async () => {
        throw Error('compiler error');
      }),
      /compiler error/
    );
    const controller = new AbortController();
    await withinBudget(root, async () => {
      assert.equal(buildEnvironment().CARGO_BUILD_JOBS, '2');
      const queued = withinBudget(root, async () => ++started, controller.signal);
      controller.abort();
      await assert.rejects(queued);
    });
    const order: string[] = [];
    let queued: Promise<void> | undefined;
    await withinBudget(root, async () => {
      queued = withinBudget(root, async () => {
        order.push('second');
      });
      order.push('first');
    });
    await queued;
    assert.deepEqual(order, ['first', 'second']);
    assert.deepEqual(buildEnvironment(), {});
    assert.equal(await withinBudget(root, async () => ++started), 1);
  }
);

test(
  'a single remaining reservation serializes instead of rejecting both plans',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-remaining-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(
      join(root, 'gennady.yaml'),
      'delivery:\n  buildResources: { bytes: 3000000, reserve: 1400000, slots: 2, jobs: 1 }\n'
    );
    fs.writeFileSync(join(root, 'output'), Buffer.alloc(900000, 1));
    let active = 0,
      peak = 0;
    await Promise.all(
      [0, 1].map(() =>
        withinBudget(root, async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setImmediate(resolve));
          active--;
        })
      )
    );
    assert.equal(peak, 1);
  }
);

test(
  'free-space admission keeps slots and refuses insufficient real volume space without a project cap',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-volume-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const configure = (options: string) =>
      fs.writeFileSync(
        join(root, 'gennady.yaml'),
        'delivery:\n  buildResources: { slots: 2, jobs: 2, ' + options + ' }\n'
      );
    let starts = 0;
    configure('reserve: 1024');
    await withinBudget(root, async () => {
      assert.equal(buildEnvironment().CARGO_BUILD_JOBS, '2');
      starts++;
    });
    configure('reserve: ' + Number.MAX_SAFE_INTEGER);
    await assert.rejects(
      withinBudget(root, async () => ++starts),
      /free space/
    );
    for (const bad of ['null', '0', 'false', '1.5', '-1', '1024']) {
      configure('reserve: 1024, bytes: ' + bad);
      await assert.rejects(
        withinBudget(root, async () => ++starts),
        /Invalid delivery/
      );
    }
    assert.equal(starts, 1);
  }
);
