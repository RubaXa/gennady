// @file: Adversarial contracts for bounded repair and selective invalidation execution.
// @spec: CLI-VERIFY
// @consumers: CI

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { CapabilityMatrix } from '../../model/verify-readiness.type.ts';
import type { VerifyPlan } from '../../model/verify-report.type.ts';
import type { PlannedVerifyStep } from '../../model/verify-step.type.ts';
import { runLocalVerifyPlan } from '../repair-loop.ts';
import { acquireWorkspaceGuard } from '../workspace-guard.ts';

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf-8',
  }).trim();
}

function createRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-loop-'));
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'baseline\n');
  fs.writeFileSync(path.join(root, 'second.txt'), 'second baseline\n');
  fs.writeFileSync(path.join(root, 'dirty.txt'), 'committed\n');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'initial');
  return fs.realpathSync(root);
}

async function withRepo(run: (root: string, trace: string) => Promise<void>): Promise<void> {
  const root = createRepo();
  const trace = path.join(os.tmpdir(), `repair-loop-trace-${path.basename(root)}.txt`);
  try {
    await run(root, trace);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(trace, { force: true });
  }
}

function script(trace: string, marker: string, body = ''): string {
  return `require('node:fs').appendFileSync(${JSON.stringify(trace)}, ${JSON.stringify(marker)});${body}`;
}

function step(
  root: string,
  id: `${string}:${string}`,
  effect: PlannedVerifyStep['effect'],
  commandScript: string,
  overrides: Partial<PlannedVerifyStep> = {}
): PlannedVerifyStep {
  const plugin = id.slice(0, id.indexOf(':'));
  return {
    id,
    plugin,
    tags: ['code'],
    needs: [],
    executor: 'local',
    effect,
    command: {
      argv: [process.execPath, '-e', commandScript],
      cwd: root,
      timeoutMs: 2_000,
    },
    requires: [],
    ...(effect === 'repair'
      ? { writes: { root, include: ['tracked.txt', 'second.txt'], exclude: ['.git/**'] } }
      : {}),
    timeoutMs: 2_000,
    onFailure: 'stop-phase',
    ...overrides,
  };
}

function plan(steps: readonly PlannedVerifyStep[]): VerifyPlan {
  return { phase: 'code', trust: { level: 'local-runner', source: 'fixture' }, steps };
}

const ready: CapabilityMatrix = { status: 'READY', entries: [] };

describe('target repair loop', () => {
  it('keeps the private staged-candidate gate read-only while observations prove convergence', async () => {
    await withRepo(async (root, trace) => {
      const repair = step(
        root,
        'node:repair',
        'repair',
        script(trace, 'repair', "require('node:fs').writeFileSync('tracked.txt', 'changed\\n')")
      );
      const observe = step(root, 'node:observe', 'observe', script(trace, 'observe'), {
        needs: [repair.id],
      });
      const execution = await runLocalVerifyPlan(root, plan([repair, observe]), ready, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(execution.verdict, 'pass');
      assert.deepEqual(
        execution.results.map((result) => [result.stepId, result.status]),
        [
          ['node:repair', 'skipped'],
          ['node:observe', 'pass'],
        ]
      );
      assert.equal(fs.readFileSync(trace, 'utf8'), 'observe');
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), 'baseline\n');
    });
  });

  it('fails closed for repair-only staged plans and preserves observation failures', async () => {
    await withRepo(async (root, trace) => {
      const repair = step(root, 'node:repair-only', 'repair', script(trace, 'repair'));
      const unproven = await runLocalVerifyPlan(root, plan([repair]), ready, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(unproven.verdict, 'violation');
      assert.equal(unproven.problem?.code, 'VERIFY_STAGED_REPAIR_UNPROVEN');
      assert.equal(fs.existsSync(trace), false);

      const observe = step(root, 'node:observe-failure', 'observe', 'process.exit(7)', {
        needs: [repair.id],
      });
      const failed = await runLocalVerifyPlan(root, plan([repair, observe]), ready, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(failed.verdict, 'fail');
      assert.deepEqual(
        failed.results.map((result) => [result.stepId, result.status]),
        [
          ['node:repair-only', 'skipped'],
          ['node:observe-failure', 'fail'],
        ]
      );
      assert.equal(fs.existsSync(trace), false);
    });
  });

  it('runs the attempt-start hook only after guard acquisition and releases on hook failure', async () => {
    await withRepo(async (root, trace) => {
      const candidate = step(root, 'node:observe', 'observe', script(trace, 'spawned'), {
        onFailure: 'continue',
      });
      const later = step(root, 'node:later', 'observe', script(trace, 'later'), {
        needs: [candidate.id],
      });
      let starts = 0;
      const failed = await runLocalVerifyPlan(root, plan([candidate, later]), ready, {
        signalHandlers: false,
        beforeFirstAttempt: {
          run: () => {
            starts += 1;
            throw new Error('receipt invalidation failed');
          },
          writes: { root, include: ['tracked.txt'], exclude: ['.git/**'] },
        },
      });
      assert.equal(failed.verdict, 'violation');
      assert.equal(failed.problem?.code, 'VERIFY_LOCAL_ATTEMPT_START_FAILED');
      assert.equal(starts, 1);
      assert.equal(fs.existsSync(trace), false);

      const retry = await runLocalVerifyPlan(root, plan([candidate]), ready, {
        signalHandlers: false,
      });
      assert.equal(retry.verdict, 'pass');
      assert.equal(fs.readFileSync(trace, 'utf8'), 'spawned');
    });
  });

  it('preserves attempt-start evidence when readiness blocks or no runnable step exists', async () => {
    await withRepo(async (root, trace) => {
      const runnable = step(root, 'node:observe', 'observe', script(trace, 'spawned'));
      let starts = 0;
      const blocked = await runLocalVerifyPlan(
        root,
        plan([runnable]),
        {
          status: 'BLOCKED',
          entries: [
            {
              plugin: 'node',
              phase: 'code',
              requirementId: 'node:project-ready',
              status: 'BLOCKED',
              message: 'project capability is missing',
              blocking: true,
            },
          ],
        },
        {
          signalHandlers: false,
          beforeFirstAttempt: {
            run: () => {
              starts += 1;
            },
            writes: { root, include: ['tracked.txt'], exclude: ['.git/**'] },
          },
        }
      );
      assert.equal(blocked.verdict, 'blocked');
      assert.equal(starts, 0);
      assert.equal(fs.existsSync(trace), false);

      const commandless = { ...runnable, command: undefined };
      const skipped = await runLocalVerifyPlan(
        root,
        plan([commandless]),
        {
          status: 'READY',
          entries: [
            {
              plugin: 'node',
              phase: 'code',
              requirementId: 'node:not-applicable',
              stepId: commandless.id,
              disposition: 'not-applicable',
              status: 'READY',
              message: 'not applicable to this project',
            },
          ],
        },
        {
          signalHandlers: false,
          beforeFirstAttempt: {
            run: () => {
              starts += 1;
            },
            writes: { root, include: ['tracked.txt'], exclude: ['.git/**'] },
          },
        }
      );
      assert.equal(skipped.verdict, 'pass');
      assert.deepEqual(
        skipped.results.map(({ status }) => status),
        ['skipped']
      );
      assert.equal(starts, 0);
      assert.equal(fs.existsSync(trace), false);
    });
  });

  it('rejects an unsafe runnable boundary before the attempt-start lifecycle mutates evidence', async () => {
    await withRepo(async (root, trace) => {
      const receipt = path.join(root, 'tracked.txt');
      const prior = fs.readFileSync(receipt, 'utf8');
      const unsafe = step(root, 'node:repair', 'repair', script(trace, 'spawned'), {
        writes: { root, include: ['.git/config'], exclude: [] },
      });
      let starts = 0;
      const result = await runLocalVerifyPlan(root, plan([unsafe]), ready, {
        signalHandlers: false,
        beforeFirstAttempt: {
          run: () => {
            starts += 1;
            fs.writeFileSync(receipt, 'invalidated\n');
          },
          writes: { root, include: ['tracked.txt'], exclude: ['.git/**'] },
        },
      });

      assert.equal(result.verdict, 'violation');
      assert.equal(result.problem?.code, 'VERIFY_WRITE_BOUNDARY_UNSAFE');
      assert.equal(starts, 0);
      assert.equal(fs.readFileSync(receipt, 'utf8'), prior);
      assert.equal(fs.existsSync(trace), false);
    });
  });

  it('re-runs only invalidated successful observations and their qualified dependents', async () => {
    await withRepo(async (root, trace) => {
      fs.writeFileSync(path.join(root, 'dirty.txt'), 'agent dirty change\n');
      const observed = step(root, 'alpha:observe', 'observe', script(trace, 'A'));
      const dependent = step(root, 'beta:dependent', 'observe', script(trace, 'B'), {
        needs: ['alpha:observe'],
      });
      const repairBody = `const fs=require('node:fs');const file=${JSON.stringify(
        path.join(root, 'tracked.txt')
      )};if(fs.readFileSync(file,'utf8')==='baseline\\n')fs.writeFileSync(file,'fixed\\n');`;
      const repair = step(root, 'gamma:repair', 'repair', script(trace, 'R', repairBody), {
        needs: ['beta:dependent'],
        invalidates: ['alpha:observe'],
      });
      const unrelated = step(root, 'delta:unrelated', 'observe', script(trace, 'U'), {
        needs: ['gamma:repair'],
      });

      const result = await runLocalVerifyPlan(
        root,
        plan([observed, dependent, repair, unrelated]),
        ready,
        {
          signalHandlers: false,
        }
      );

      assert.equal(result.verdict, 'pass');
      assert.equal(fs.readFileSync(trace, 'utf-8'), 'ABRABRU');
      assert.deepEqual(
        result.results.map((entry) => entry.stepId),
        [
          'alpha:observe',
          'beta:dependent',
          'gamma:repair',
          'alpha:observe',
          'beta:dependent',
          'gamma:repair',
          'delta:unrelated',
        ]
      );
      assert.deepEqual(
        result.mutations.map((mutation) => [mutation.stepId, mutation.path]),
        [['gamma:repair', 'tracked.txt']]
      );
      assert.deepEqual(
        result.evidence
          .filter((entry) => entry.kind === 'command')
          .map((entry) => Number(/:attempt-(\d+)$/.exec(entry.identity)?.[1])),
        [1, 2, 3, 4, 5, 6, 7]
      );
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'fixed\n');
      assert.equal(fs.readFileSync(path.join(root, 'dirty.txt'), 'utf-8'), 'agent dirty change\n');
    });
  });

  it('bounds an unstable repair and reports non-convergence after every required recheck', async () => {
    await withRepo(async (root, trace) => {
      const observed = step(root, 'node:observe', 'observe', script(trace, 'O'));
      const toggle = `const fs=require('node:fs');const file=${JSON.stringify(
        path.join(root, 'tracked.txt')
      )};const value=fs.readFileSync(file,'utf8');fs.writeFileSync(file,value==='one\\n'?'two\\n':'one\\n');`;
      const repair = step(root, 'node:repair', 'repair', script(trace, 'R', toggle), {
        needs: ['node:observe'],
        invalidates: ['node:observe'],
      });

      const result = await runLocalVerifyPlan(root, plan([observed, repair]), ready, {
        signalHandlers: false,
      });

      assert.equal(result.verdict, 'violation');
      assert.equal(result.problem?.code, 'VERIFY_REPAIR_NON_CONVERGENT');
      assert.equal(fs.readFileSync(trace, 'utf-8'), 'ORORORO');
      assert.deepEqual(
        result.results.map((entry) => [entry.stepId, entry.status]),
        [
          ['node:observe', 'pass'],
          ['node:repair', 'pass'],
          ['node:observe', 'pass'],
          ['node:repair', 'pass'],
          ['node:observe', 'pass'],
          ['node:repair', 'violation'],
          ['node:observe', 'pass'],
        ]
      );
      assert.equal(result.mutations.length, 3);
      assert.ok(result.evidence.some((entry) => entry.identity.includes('non-convergent')));
    });
  });

  it('does not recheck after a no-op repair and handles multiple repair nodes independently', async () => {
    await withRepo(async (root, trace) => {
      const observed = step(root, 'node:observe', 'observe', script(trace, 'O'));
      const noOp = step(root, 'node:noop-fix', 'repair', script(trace, 'N'), {
        needs: ['node:observe'],
        invalidates: ['node:observe'],
      });
      const mutate = `const fs=require('node:fs');const file=${JSON.stringify(
        path.join(root, 'second.txt')
      )};if(fs.readFileSync(file,'utf8')==='second baseline\\n')fs.writeFileSync(file,'second fixed\\n');`;
      const mutating = step(root, 'node:format-fix', 'repair', script(trace, 'M', mutate), {
        needs: ['node:noop-fix'],
        invalidates: ['node:observe'],
      });

      const result = await runLocalVerifyPlan(root, plan([observed, noOp, mutating]), ready, {
        signalHandlers: false,
      });

      assert.equal(result.verdict, 'pass');
      assert.equal(fs.readFileSync(trace, 'utf-8'), 'ONMOM');
      assert.equal(result.results.filter((entry) => entry.stepId === 'node:noop-fix').length, 1);
      assert.equal(result.results.filter((entry) => entry.stepId === 'node:format-fix').length, 2);
    });
  });

  it('restores a failed repair and propagates block and waiver without spawning dependents', async () => {
    await withRepo(async (root, trace) => {
      const partialWrite = `require('node:fs').writeFileSync(${JSON.stringify(
        path.join(root, 'tracked.txt')
      )},'partial\\n');process.exit(7);`;
      const failedRepair = step(root, 'node:repair', 'repair', script(trace, 'R', partialWrite));
      const afterFailure = step(root, 'node:after', 'observe', script(trace, 'A'), {
        needs: ['node:repair'],
      });
      const failed = await runLocalVerifyPlan(root, plan([failedRepair, afterFailure]), ready, {
        signalHandlers: false,
      });
      assert.equal(failed.verdict, 'fail');
      assert.equal(fs.readFileSync(trace, 'utf-8'), 'R');
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'baseline\n');
      assert.deepEqual(
        failed.results.map((entry) => entry.stepId),
        ['node:repair']
      );

      fs.rmSync(trace, { force: true });
      const required = step(root, 'node:required', 'observe', script(trace, 'B'), {
        requires: [
          {
            id: 'node:tool',
            kind: 'command',
            description: 'tool exists',
            required: true,
            fix: 'install tool',
          },
        ],
      });
      const blocked = await runLocalVerifyPlan(
        root,
        plan([required]),
        {
          status: 'BLOCKED',
          entries: [
            {
              plugin: 'node',
              phase: 'code',
              requirementId: 'node:tool',
              stepId: 'node:required',
              status: 'BLOCKED',
              message: 'tool missing',
              fix: 'install tool',
            },
          ],
        },
        { signalHandlers: false }
      );
      assert.equal(blocked.verdict, 'blocked');
      assert.equal(fs.existsSync(trace), false);

      const waivedStep = step(root, 'node:waived', 'repair', script(trace, 'W'));
      const afterWaiver = step(root, 'node:after-waiver', 'observe', script(trace, 'A'), {
        needs: ['node:waived'],
      });
      const waived = await runLocalVerifyPlan(
        root,
        plan([waivedStep, afterWaiver]),
        {
          status: 'DEGRADED',
          entries: [
            {
              plugin: 'node',
              phase: 'code',
              requirementId: 'waiver:node:waived',
              stepId: 'node:waived',
              disposition: 'waived',
              status: 'WAIVED',
              message: 'disabled by project policy',
              blocking: false,
              policyReason: 'external formatter owns this step',
              policySource: 'gennady.yaml',
            },
          ],
        },
        { signalHandlers: false }
      );
      assert.equal(waived.verdict, 'pass');
      assert.equal(fs.readFileSync(trace, 'utf-8'), 'A');
      assert.deepEqual(
        waived.results.map((entry) => entry.status),
        ['waived', 'pass']
      );
    });
  });

  it('restores timed-out and cancelled repairs and stops the remaining plan', async () => {
    await withRepo(async (root, trace) => {
      const writeThenWait = `require('node:fs').writeFileSync(${JSON.stringify(
        path.join(root, 'tracked.txt')
      )},'temporary\\n');setInterval(()=>{},1000);`;
      const timed = step(root, 'node:timed', 'repair', script(trace, 'T', writeThenWait), {
        command: {
          argv: [process.execPath, '-e', script(trace, 'T', writeThenWait)],
          cwd: root,
          timeoutMs: 80,
        },
        timeoutMs: 80,
      });
      const timedResult = await runLocalVerifyPlan(root, plan([timed]), ready, {
        signalHandlers: false,
      });
      assert.equal(timedResult.verdict, 'timeout');
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'baseline\n');

      fs.rmSync(trace, { force: true });
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 80);
      const cancelled = await runLocalVerifyPlan(root, plan([timed]), ready, {
        signal: controller.signal,
        cancellationSignal: 'SIGTERM',
        signalHandlers: false,
      });
      assert.equal(cancelled.verdict, 'cancelled');
      assert.deepEqual(cancelled.cancellation, { signal: 'SIGTERM', exitCode: 143 });
      assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf-8'), 'baseline\n');
    });
  });

  it('applies block-dependents and continue policies without hiding the original failure', async () => {
    await withRepo(async (root, trace) => {
      const failed = step(root, 'alpha:failed', 'observe', 'process.exit(7)', {
        onFailure: 'block-dependents',
      });
      const dependent = step(root, 'alpha:dependent', 'observe', script(trace, 'D'), {
        needs: ['alpha:failed'],
      });
      const independent = step(root, 'beta:independent', 'observe', script(trace, 'I'));
      const blockedPath = await runLocalVerifyPlan(
        root,
        plan([failed, dependent, independent]),
        ready,
        { signalHandlers: false }
      );
      assert.equal(blockedPath.verdict, 'fail');
      assert.equal(fs.readFileSync(trace, 'utf-8'), 'I');
      assert.deepEqual(
        blockedPath.results.map((entry) => [entry.stepId, entry.status]),
        [
          ['alpha:failed', 'fail'],
          ['alpha:dependent', 'skipped'],
          ['beta:independent', 'pass'],
        ]
      );

      fs.rmSync(trace, { force: true });
      const continued = step(root, 'alpha:continued', 'observe', 'process.exit(9)', {
        onFailure: 'continue',
      });
      const after = step(root, 'alpha:after', 'observe', script(trace, 'A'), {
        needs: ['alpha:continued'],
      });
      const continuedPath = await runLocalVerifyPlan(root, plan([continued, after]), ready, {
        signalHandlers: false,
      });
      assert.equal(continuedPath.verdict, 'fail');
      assert.equal(fs.readFileSync(trace, 'utf-8'), 'A');
      assert.deepEqual(
        continuedPath.results.map((entry) => entry.status),
        ['fail', 'pass']
      );
    });
  });

  it('blocks with a typed stale-lock problem instead of a bare verdict', async () => {
    await withRepo(async (root, trace) => {
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged candidate\n');
      git(root, 'add', 'tracked.txt');
      const opened = acquireWorkspaceGuard(root, { signalHandlers: false, stagedCandidate: true });
      assert.equal(opened.kind, 'guard');
      const gitDirectory = git(root, 'rev-parse', '--absolute-git-dir');
      const lockFile = path.join(gitDirectory, 'gennady-workspace-guard.lock');
      const payload = JSON.parse(fs.readFileSync(lockFile, 'utf-8')) as Record<string, unknown>;
      fs.writeFileSync(lockFile, JSON.stringify({ ...payload, pid: 999_999_999 }));
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'drifted user work\n');
      git(root, 'add', 'tracked.txt');

      const observe = step(root, 'node:observe', 'observe', script(trace, 'observe'));
      const execution = await runLocalVerifyPlan(root, plan([observe]), ready, {
        signalHandlers: false,
        stagedCandidate: true,
      });
      assert.equal(execution.verdict, 'blocked');
      assert.equal(execution.problem?.code, 'VERIFY_WORKSPACE_STALE_LOCK');
      assert.match(execution.problem?.message ?? '', /tracked\.txt/);
      assert.deepEqual(execution.results, []);
    });
  });

  it('runs two linked worktrees in parallel without sharing the guard lock', async () => {
    await withRepo(async (root, trace) => {
      const linkedSeed = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-loop-linked-'));
      fs.rmSync(linkedSeed, { recursive: true, force: true });
      git(root, 'worktree', 'add', '-q', '-b', 'parallel-side', linkedSeed);
      const linked = fs.realpathSync(linkedSeed);
      const traceA = `${trace}.a`;
      const traceB = `${trace}.b`;
      try {
        const mainPlan = plan([step(root, 'node:observe-a', 'observe', script(traceA, 'A'))]);
        const sidePlan = plan([step(linked, 'node:observe-b', 'observe', script(traceB, 'B'))]);
        const [mainExecution, sideExecution] = await Promise.all([
          runLocalVerifyPlan(root, mainPlan, ready, { signalHandlers: false }),
          runLocalVerifyPlan(linked, sidePlan, ready, { signalHandlers: false }),
        ]);
        assert.equal(mainExecution.verdict, 'pass', mainExecution.problem?.message);
        assert.equal(sideExecution.verdict, 'pass', sideExecution.problem?.message);
        assert.equal(fs.readFileSync(traceA, 'utf8'), 'A');
        assert.equal(fs.readFileSync(traceB, 'utf8'), 'B');
        for (const worktree of [root, linked]) {
          const gitDirectory = git(worktree, 'rev-parse', '--absolute-git-dir');
          assert.equal(
            fs.existsSync(path.join(gitDirectory, 'gennady-workspace-guard.lock')),
            false
          );
        }
      } finally {
        fs.rmSync(traceA, { force: true });
        fs.rmSync(traceB, { force: true });
        try {
          git(root, 'worktree', 'remove', '--force', linked);
        } catch {
          fs.rmSync(linked, { recursive: true, force: true });
        }
      }
    });
  });
});

describe('shared workspace verification', () => {
  for (const stagedCandidate of [false, true]) {
    it(
      'preserves index, editor and new files when inputs drift, staged=' + stagedCandidate,
      async () => {
        await withRepo(async (root, trace) => {
          let staged: Buffer | undefined;
          const edit = () => {
            fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged by user');
            git(root, 'add', 'tracked.txt');
            staged = fs.readFileSync(path.join(root, '.git/index'));
            fs.writeFileSync(path.join(root, 'tracked.txt'), 'editor buffer');
            fs.writeFileSync(path.join(root, 'dirty.txt'), 'second edit');
            fs.writeFileSync(path.join(root, 'new.txt'), 'untracked');
          };
          const result = await runLocalVerifyPlan(
            root,
            plan([step(root, 'node:observe', 'observe', script(trace, 'O'))]),
            ready,
            { stagedCandidate, signalHandlers: false, onStep: edit }
          );
          assert.equal(result.verdict, 'violation');
          assert.equal(result.problem?.code, 'VERIFY_WORKSPACE_WRITE_VIOLATION');
          assert.match(result.problem?.message ?? '', /index preserved/);
          assert.deepEqual(fs.readFileSync(path.join(root, '.git/index')), staged);
          assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), 'editor buffer');
          assert.equal(fs.readFileSync(path.join(root, 'dirty.txt'), 'utf8'), 'second edit');
          assert.equal(fs.readFileSync(path.join(root, 'new.txt'), 'utf8'), 'untracked');
          assert.equal(fs.existsSync(path.join(root, '.git/gennady-workspace-guard.lock')), false);
        });
      }
    );
  }
  it('rejects an out-of-scope write even without index drift or a nonzero exit', async () => {
    await withRepo(async (root) => {
      const result = await runLocalVerifyPlan(
        root,
        plan([
          step(
            root,
            'node:observe',
            'observe',
            "require('node:fs').writeFileSync('dirty.txt','out of scope')"
          ),
        ]),
        ready
      );
      assert.equal(result.verdict, 'violation');
      assert.equal(result.problem?.code, 'VERIFY_WORKSPACE_WRITE_VIOLATION');
      assert.equal(fs.readFileSync(path.join(root, 'dirty.txt'), 'utf8'), 'out of scope');
    });
  });
  it('never restores a shared read-only checkpoint during cancellation', async () => {
    await withRepo(async (root) => {
      const acquired = acquireWorkspaceGuard(root, {
        sharedWorkspace: true,
        signalHandlers: false,
      });
      assert.equal(acquired.kind, 'guard');
      if (acquired.kind !== 'guard') return;
      const { guard } = acquired;
      guard.beginStep(step(root, 'node:observe', 'observe', ''));
      fs.writeFileSync(path.join(root, 'dirty.txt'), 'uncommitted');
      assert.deepEqual(guard.cancel('SIGTERM'), { kind: 'cancelled', exitCode: 143 });
      assert.equal(fs.readFileSync(path.join(root, 'dirty.txt'), 'utf8'), 'uncommitted');
    });
  });
});

it('refuses to restore stale shared checkpoints over newly staged edits', async () => {
  await withRepo(async (root) => {
    const acquired = acquireWorkspaceGuard(root, { sharedWorkspace: true, signalHandlers: false });
    assert.equal(acquired.kind, 'guard');
    const lock = path.join(root, '.git/gennady-workspace-guard.lock');
    const original = JSON.parse(fs.readFileSync(lock, 'utf8'));
    fs.writeFileSync(lock, JSON.stringify({ ...original, pid: 999_999_999 }));
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'new edit');
    git(root, 'add', 'tracked.txt');
    const staged = fs.readFileSync(path.join(root, '.git/index'));
    const recovered = acquireWorkspaceGuard(root, { signalHandlers: false });
    assert.equal(recovered.kind, 'error');
    if (recovered.kind === 'error')
      assert.equal(recovered.error.code, 'VERIFY_WORKSPACE_STALE_LOCK');
    assert.deepEqual(fs.readFileSync(path.join(root, '.git/index')), staged);
    assert.equal(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), 'new edit');
  });
});
