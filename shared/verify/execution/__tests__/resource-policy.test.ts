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

test(
  'temporary growth is charged before a build starts and the diagnostic explains the shortfall',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-peak-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const configure = (peak: string | number, extra = '') =>
      fs.writeFileSync(
        join(root, 'gennady.yaml'),
        `delivery:\n  buildResources: { slots: 1, jobs: 2, reserve: 1024, temporaryBytes: ${peak}${extra} }\n`
      );
    let starts = 0;
    const run = () => withinBudget(root, async () => ++starts);
    for (const bad of [
      'null',
      '-1',
      'false',
      '1.5',
      '"100"',
      Number.MAX_SAFE_INTEGER,
      '{}',
      '[5]',
      '{ "": 1 }',
      '{ ready: 10, unused: -1 }',
    ]) {
      configure(bad);
      await assert.rejects(run(), /Invalid delivery.buildResources.*temporaryBytes/);
    }
    configure('{ ready: 1024 }', ', bytes: 2048');
    await assert.rejects(run(), /Invalid delivery.buildResources.temporaryBytes/);
    configure(Number.MAX_SAFE_INTEGER - 1024);
    await assert.rejects(run(), (error: Error) => {
      assert.match(error.message, /free space.*\d+ bytes available/);
      assert.match(error.message, /9007199254740991 bytes required/);
      assert.match(error.message, /reserve 1024.*temporaryBytes 9007199254739967/);
      assert.match(error.message, /Free at least \d+ bytes.*retry/);
      return true;
    });
    const output = join(root, 'output');
    fs.writeFileSync(output, Buffer.alloc(900000, 1));
    configure(2500000, ', bytes: 3000000');
    await assert.rejects(run(), /budget.*bytes in use.*bytes available.*2501024 bytes required/);
    assert.equal(fs.statSync(output).size, 900000);
    assert.equal(starts, 0);
    configure(0, ', bytes: 3000000');
    assert.equal(await run(), 1);
  }
);

test(
  'combined selectors use the largest matching peak and a nested lint keeps its own floor',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-peak-plan-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(
      join(root, 'gennady.yaml'),
      'delivery:\n  buildResources: { slots: 1, jobs: 1, reserve: 1024, bytes: 3000000, temporaryBytes: { ready: 25000, package: 2500000, unused: 2600000 } }\n'
    );
    fs.writeFileSync(join(root, 'output'), Buffer.alloc(900000, 1));
    let starts = 0;
    const run = (...phases: string[]) =>
      withinBudget(root, async () => ++starts, undefined, undefined, phases);
    await assert.rejects(run('ready', 'package'), /2501024 bytes required/);
    assert.equal(await run('ready'), 1);
    assert.equal(await run('lint'), 2);
  }
);

test(
  'temporary growth can require exclusive admission even for a named quick observation',
  { skip: process.platform !== 'darwin', timeout: 6000 },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-peak-queue-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(
      join(root, 'gennady.yaml'),
      'delivery:\n  buildResources: { slots: 2, jobs: 2, reserve: 1024, temporaryBytes: 1400000, bytes: 3000000, quickSteps: [check] }\n'
    );
    fs.writeFileSync(join(root, 'output'), Buffer.alloc(900000, 1));
    let active = 0;
    await Promise.all(
      [undefined, 'check'].map((step) =>
        withinBudget(
          root,
          async () => {
            assert.equal(++active, 1);
            assert.equal(buildEnvironment().CARGO_BUILD_JOBS, step ? '1' : '2');
            await new Promise((resolve) => setImmediate(resolve));
            active--;
          },
          AbortSignal.timeout(3000),
          step
        )
      )
    );
  }
);

test(
  'contended builds use whichever slot opens first, including after a failed owner',
  { skip: process.platform !== 'darwin', timeout: 6000 },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-first-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(
      join(root, 'gennady.yaml'),
      'delivery:\n  buildResources: { slots: 2, jobs: 2, reserve: 256 }\n'
    );
    function deferred() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }
    for (const first of [0, 1]) {
      const held = [deferred(), deferred()];
      const entered = [deferred(), deferred()];
      const owners = held.map((gate, i) =>
        withinBudget(root, async () => {
          entered[i].resolve();
          await gate.promise;
          throw Error('build failed');
        }).catch((e) => assert.match(e.message, /build failed/))
      );
      await Promise.all(entered.map((p) => p.promise));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const pending = withinBudget(
          root,
          async () => buildEnvironment().CARGO_BUILD_JOBS,
          controller.signal
        );
        held[first].resolve();
        assert.equal(await pending, '2');
      } finally {
        clearTimeout(timer);
        held.forEach((g) => g.resolve());
        await Promise.all(owners);
      }
    }
  }
);
test(
  'a single named observation has a bounded reserved slot, with no extra capacity for other plans',
  { skip: process.platform !== 'darwin', timeout: 6000 },
  async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'verify-reserved-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(
      join(root, 'gennady.yaml'),
      'delivery:\n  buildResources: { slots: 3, jobs: 2, reserve: 256, quickSteps: [anystack:graph-check] }\n'
    );
    const name = 'anystack:graph-check';
    let ran = false;
    await withinBudget(root, () =>
      withinBudget(root, async () => {
        const cancel = new AbortController();
        const other = withinBudget(
          root,
          async () => {
            ran = true;
          },
          cancel.signal,
          'another:step'
        );
        const queued = assert.rejects(other);
        try {
          await withinBudget(
            root,
            async () => {
              assert.equal(buildEnvironment().CARGO_BUILD_JOBS, '1');
              const pending = withinBudget(
                root,
                async () => {
                  ran = true;
                },
                cancel.signal,
                name
              );
              cancel.abort();
              await assert.rejects(pending);
            },
            AbortSignal.timeout(2000),
            name
          );
        } finally {
          cancel.abort();
          await queued;
        }
        assert.equal(ran, false);
        assert.equal(buildEnvironment().CARGO_BUILD_JOBS, '2');
      })
    );
  }
);
