// @file: Thin SDD facade RuleSnapshot passthrough integration tests.
// @consumers: CI
// @spec: CLI-SDD-VERIFY

import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { BUILTIN_RULE_SOURCES } from '../../../../shared/rules/builtin-rule-sources.ts';
import { resolveSddRuleSnapshot } from '../../../../shared/rules/sdd-rule-snapshot.ts';
import type { RemotePipelineObserver } from '../../../../shared/verify/execution/remote-watcher.ts';
import { runSddVerifyFacade } from '../sdd-verify.facade.ts';
import { runSddVerifyBatch } from '../sdd-verify-batch.ts';
import { runCli } from '../../../__tests__/tool-behavior/run-cli.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');

function git(root: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-C', root, '-c', 'user.email=rules@test', '-c', 'user.name=rules', ...args],
    { encoding: 'utf8' }
  ).trim();
}

function attempts(ticket: string): readonly Record<string, unknown>[] {
  return [...ticket.matchAll(/<!--SDD_VERIFY_EVIDENCE:([A-Za-z0-9_-]+)-->/g)].map((match) =>
    JSON.parse(Buffer.from(match[1]!, 'base64url').toString('utf8'))
  );
}

function successfulRemoteObserver(): RemotePipelineObserver {
  return {
    provider: 'gitlab',
    project: 'group/project',
    pipeline: {
      async hasCommit() {
        return true;
      },
      async findPipelinesBySha(query) {
        return [
          {
            id: 'pipeline-77',
            sha: query.sha,
            status: 'success',
            definitionId: 'source:push',
          },
        ];
      },
      async getPipeline(query) {
        return {
          id: query.pipelineId,
          sha: 'a'.repeat(40),
          status: 'success',
          definitionId: 'source:push',
        };
      },
      async getPipelineJobs() {
        return [];
      },
      async getJobLog() {
        throw new Error('successful remote jobs have no failure log');
      },
    },
  };
}

function rewriteFirstAttempt(
  ticket: string,
  mutate: (value: Record<string, unknown>) => void
): string {
  return ticket
    .replace(/<!--SDD_VERIFY_EVIDENCE:([A-Za-z0-9_-]+)-->/, (_whole, encoded: string) => {
      const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
      mutate(value);
      return `<!--SDD_VERIFY_EVIDENCE:${Buffer.from(JSON.stringify(value)).toString('base64url')}-->`;
    })
    .replace(
      /\*\*(PASS|FAIL|BLOCKED|ENV_FAIL|TIMEOUT|VIOLATION|CANCELLED|INTERRUPTED)\*\*/,
      '**RUNNING**'
    );
}

function fixture(ruleSource = 'ai/directives/coding/typescript-rules.xml'): {
  readonly root: string;
  readonly ticket: string;
  readonly cleanup: () => void;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-rule-facade-')));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'specs', 'app'), { recursive: true });
  symlinkSync(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(join(root, '.gitignore'), 'node_modules\n');
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'sdd-rules-fixture', private: true, scripts: {} })
  );
  writeFileSync(join(root, 'src', 'app.ts'), '// @spec: APP\nexport const app = true;\n');
  writeFileSync(
    join(root, 'specs', 'app', 'app.spec.md'),
    '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n'
  );
  for (const source of BUILTIN_RULE_SOURCES) {
    mkdirSync(dirname(join(root, source)), { recursive: true });
    writeFileSync(join(root, source), readFileSync(join(REPO_ROOT, source), 'utf8'));
  }
  writeFileSync(
    join(root, 'gennady.yaml'),
    [
      'verify:',
      '  sdd:',
      '    mapping:',
      '      ReleaseCandidate: release-check',
      '  presets:',
      '    node:',
      '      phases:',
      '        release-check: { include: [release] }',
      '      steps:',
      '        release-proof:',
      '          tags: [release]',
      '          needs: []',
      '          executor: local',
      '          effect: observe',
      '          command:',
      '            argv: [node, -e, "process.exit(0)"]',
      '            cwd: .',
      '          timeout: 10s',
      '          onFailure: stop-phase',
      '',
    ].join('\n')
  );
  const ticket = join(root, 'specs', 'app', 'app.task.APP-rules.md');
  writeFileSync(
    ticket,
    [
      '# Task: APP-rules — snapshot',
      '<!--SECTION:META-->',
      '- **Task-ID:** APP-rules',
      '- **Status:** [ ] TODO',
      '- **Scope:** app',
      '- **Dependencies:** None',
      '<!--/SECTION:META-->',
      '<!--SECTION:PHASES_OVERVIEW-->',
      '| ID | Kind | Deps | Status |',
      '|---|---|---|---|',
      '| P1 | ReleaseCandidate | — | [ ] |',
      '<!--/SECTION:PHASES_OVERVIEW-->',
      '<!--SECTION:PHASE_P1-->',
      '- **Objective:** verify snapshot',
      '- **Rules:**',
      `  - [typescript](${ruleSource})`,
      '- **Target Files:**',
      '  - src/app.ts',
      '- **Deleted Files:**',
      '  - none',
      '- **Inputs:** none',
      '- **Exit:** proof passes',
      '<!--/SECTION:PHASE_P1-->',
      '<!--SECTION:VERIFICATION-->',
      '| Command | Required by | Role |',
      '|---|---|---|',
      '<!--/SECTION:VERIFICATION-->',
      '<!--SECTION:EXECUTION_LOG-->',
      '## Execution Log',
      '<!--/SECTION:EXECUTION_LOG-->',
      '',
    ].join('\n')
  );
  writeFileSync(
    join(root, 'specs', 'app', 'app.spec.md'),
    '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n'
  );
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
  return { root, ticket, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function readyPreflight(root: string, expression: string, effect = 'observe'): void {
  const path = join(root, 'gennady.yaml');
  const source = readFileSync(path, 'utf8');
  const check = source
    .slice(source.indexOf('        release-proof:'))
    .replace('release-proof:', 'early-check:')
    .replace('[release]', '[early]')
    .replace('effect: observe', 'effect: ' + effect)
    .replace('"process.exit(0)"', JSON.stringify(expression));
  writeFileSync(
    path,
    source.replace(
      '      phases:',
      '      phases:\n        ready-preflight: { include: [early] }'
    ) + check
  );
}

describe('sdd-verify queue preflight', () => {
  const task = 'specs/app/app.task.APP-rules.md';
  const pair = { task, phase: 'P1' };
  for (const [failure, diagnostic] of [
    ['ownership', /HEADER_OWNER_CONFLICT|UNRESOLVED_HEADER/],
    ['mapping', /MAPPING_REQUIRED/],
    ['structure', /SDD_ANCHOR_UNBALANCED/],
    ['size', /SDD_MODULE_SPEC_VERBOSE.*751 lines/],
    ['selector', /UnknownKind/],
  ] as const) {
    it('rejects a later ticket before any project check or attempt: ' + failure, async (t) => {
      const { root, ticket, cleanup } = fixture();
      t.after(cleanup);
      readyPreflight(root, 'process.exit(11)');
      const later = 'specs/app/other.task.OTHER-work.md';
      let spec = '<!--SECTION:SPEC_ID-->\nOTHER\n<!--/SECTION:SPEC_ID-->\n';
      if (failure === 'mapping')
        spec +=
          '<!--SECTION:FILE_STRUCTURE-->\n**File Mapping:**\n- `src/another.ts`: different file\n<!--/SECTION:FILE_STRUCTURE-->\n';
      if (failure === 'structure') spec += '<!--SECTION:OTHER-->\n';
      if (failure === 'size') {
        spec += '<!--SECTION:MODULE_VISION-->\nModule\n<!--/SECTION:MODULE_VISION-->';
        spec += '\n'.repeat(751 - spec.split('\n').length);
      }
      writeFileSync(join(root, 'specs/app/other.spec.md'), spec);
      writeFileSync(
        join(root, 'src/other.ts'),
        '// @spec: ' + (failure === 'ownership' ? 'APP' : 'OTHER') + '\n'
      );
      const first = readFileSync(ticket, 'utf8');
      const second = first
        .replaceAll('APP-rules', 'OTHER-work')
        .replace('src/app.ts', 'src/other.ts')
        .replace('ReleaseCandidate', failure === 'selector' ? 'UnknownKind' : 'ReleaseCandidate');
      writeFileSync(join(root, later), second);
      const result = await runSddVerifyBatch(root, [pair, { task: later, phase: 'P1' }], {
        homeDirectory: root,
        recheck: true,
      });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, diagnostic);
      assert.match(result.stderr, /entry 2/);
      assert.doesNotMatch(result.stdout + result.stderr, /early-check/);
      assert.match(result.stdout, /"attempted":0,"notStarted":2/);
      assert.equal(readFileSync(ticket, 'utf8'), first);
      assert.equal(readFileSync(join(root, later), 'utf8'), second);
    });
  }

  it('runs an opted-in observe-only plan once before the queue, without issuing SDD evidence for it', async (t) => {
    const { root, ticket, cleanup } = fixture();
    t.after(cleanup);
    readyPreflight(root, 'process.exit(0)');
    const result = await runSddVerifyBatch(root, [pair, pair], { homeDirectory: root });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.match(/PASS node:early-check/g)?.length, 1);
    assert.match(result.stdout, /PASS node:early-check[\s\S]*PASS node:release-proof/);
    assert.equal(attempts(readFileSync(ticket, 'utf8')).length, 2);
  });

  it('stops a single request on project preflight failure without touching the ticket', async (t) => {
    const { root, ticket, cleanup } = fixture();
    t.after(cleanup);
    readyPreflight(root, 'process.exit(11)');
    const before = readFileSync(ticket, 'utf8');
    const result = runCli(['sdd-verify', '--task', task, '--phase', 'P1'], root);
    assert.equal(result.exitCode, 1);
    assert.match(result.stdout + result.stderr, /FAIL node:early-check/);
    assert.doesNotMatch(result.stdout, /node:release-proof/);
    assert.match(result.stderr, /"attempted":0,"notStarted":1/);
    assert.equal(readFileSync(ticket, 'utf8'), before);
  });

  it('records the missing output of a direct request only, without starting a project step', async (t) => {
    const { root, ticket, cleanup } = fixture();
    t.after(cleanup);
    readyPreflight(root, 'process.exit(11)');
    const before = readFileSync(ticket, 'utf8').replace('src/app.ts', 'src/promised.ts');
    writeFileSync(ticket, before);
    for (const single of [false, true]) {
      const result = await runSddVerifyBatch(root, [pair], { homeDirectory: root, single });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /promised\.ts.*Target File path is missing/);
      assert.doesNotMatch(result.stdout + result.stderr, /early-check|release-proof/);
      if (!single) assert.equal(readFileSync(ticket, 'utf8'), before);
    }
    const entries = attempts(readFileSync(ticket, 'utf8'));
    assert.equal(entries.length, 1);
    assert.notEqual(entries[0]!.state, 'PASS');
  });

  it('rejects a repair phase disguised as a project preflight', async (t) => {
    const { root, ticket, cleanup } = fixture();
    t.after(cleanup);
    readyPreflight(root, 'process.exit(0)', 'repair');
    const result = await runSddVerifyBatch(root, [pair], { homeDirectory: root });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /observe|repair/);
    assert.equal(attempts(readFileSync(ticket, 'utf8')).length, 0);
  });

  it('allows fresh verification to replace a stale PASS', async (t) => {
    const { root, ticket, cleanup } = fixture();
    t.after(cleanup);
    assert.equal((await runSddVerifyBatch(root, [pair], { homeDirectory: root })).exitCode, 0);
    writeFileSync(join(root, 'src/app.ts'), '// @spec: APP\nexport const app = false;\n');
    const result = await runSddVerifyBatch(root, [pair], { homeDirectory: root, recheck: true });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(
      attempts(readFileSync(ticket, 'utf8')).map((a) => a.state),
      ['PASS', 'PASS']
    );
  });

  it('warns about a missing branch receipt source before verification without blocking work', async (t) => {
    const { root, ticket, cleanup } = fixture();
    t.after(cleanup);
    const config = join(root, 'gennady.yaml');
    writeFileSync(config, readFileSync(config, 'utf8') + 'delivery:\n  receiptSources: true\n');
    const group = 'specs/app/app.spec.md';
    const receipt = {
      schema: 1,
      kind: 'audit',
      group,
      members: [],
      gitRef: git(root, 'rev-parse', 'HEAD'),
      verdict: 'PASS',
      ts: 'now',
      signature: 'sig',
    };
    writeFileSync(
      join(root, group),
      readFileSync(join(root, group), 'utf8') +
        '<!--SDD_AUDIT_RECEIPT-->\n```json\n' +
        JSON.stringify(receipt) +
        '\n```\n<!--/SDD_AUDIT_RECEIPT-->\n'
    );
    const trace: string[] = [];
    const result = await runSddVerifyBatch(root, [pair], {
      homeDirectory: root,
      warning: (message) => trace.push(message),
      progress: (event) => trace.push(event.event),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(trace.join(' '), /RECEIPT_SOURCES.*Missing independent audit[\s\S]*PHASE_START/);
    assert.equal(attempts(readFileSync(ticket, 'utf8')).length, 1);
  });
});

describe('runSddVerifyFacade RuleSnapshot integration', () => {
  for (const recheck of [false, true]) {
    it(`stops before an independent step and every later phase (recheck=${recheck})`, async () => {
      const { root, ticket, cleanup } = fixture();
      try {
        const config = join(root, 'gennady.yaml');
        const text = readFileSync(config, 'utf8');
        const step = text.slice(text.indexOf('        release-proof:'));
        writeFileSync(
          config,
          text.replace('process.exit(0)', 'process.exit(7)').replace('stop-phase', 'continue') +
            step.replace('release-proof:', 'z-later-proof:')
        );
        const task = 'specs/app/app.task.APP-rules.md';
        const events: Parameters<import('../progress.ts').SddProgress>[0][] = [];
        const result = await runSddVerifyBatch(
          root,
          Array.from({ length: 3 }, () => ({ task, phase: 'P1' })),
          {
            homeDirectory: root,
            recheck,
            progress: (event) => events.push(event),
          }
        );
        assert.equal(result.exitCode, 1);
        assert.deepEqual(
          attempts(readFileSync(ticket, 'utf8')).map((item) => item.state),
          ['FAIL']
        );
        assert.deepEqual(
          events.filter((e) => e.event === 'STEP_START').map((e) => e.step),
          ['node:release-proof']
        );
        assert.equal(events.at(-1)?.event, 'STOP');
        assert.equal(events.at(-1)?.notStarted, 2);
        assert.equal(events.at(-1)?.confirmed, 0);
        assert.equal(events.at(-1)?.reason, 'FAIL');
      } finally {
        cleanup();
      }
    });
  }
  it('does not expose an injected phase, task or arbitrary diagnostic in live events', async () => {
    const { root, cleanup } = fixture();
    try {
      const events: string[] = [];
      const result = await runSddVerifyBatch(
        root,
        [{ task: 'private-location', phase: 'P1\nFAKE PASS' }],
        {
          progress: (event) => events.push(JSON.stringify(event)),
        }
      );
      assert.notEqual(result.exitCode, 0);
      assert.doesNotMatch(events.join(''), /private-location|FAKE PASS/);
      assert.match(events.at(-1)!, /STOP/);
    } finally {
      cleanup();
    }
  });

  it('observes space without allocating or deleting scratch by default', () => {
    const { root, cleanup } = fixture();
    const before = process.env.GENNADY_SDD_MANAGE_SCRATCH;
    delete process.env.GENNADY_SDD_MANAGE_SCRATCH;
    try {
      const marker = join(root, 'untouched.txt');
      writeFileSync(marker, 'keep');
      const run = runCli(
        ['sdd-verify', '--task', 'specs/app/app.task.APP-rules.md', '--phase', 'P1'],
        root
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const report = JSON.parse(run.stderr.match(/\[sdd-artifacts\] (\{[^\n]+\})/)![1]!);
      assert.equal(report.state, 'observation-only');
      assert.equal(report.managedResources, 0);
      assert.equal(readFileSync(marker, 'utf8'), 'keep');
    } finally {
      if (before !== undefined) process.env.GENNADY_SDD_MANAGE_SCRATCH = before;
      cleanup();
    }
  });

  for (const [childCode, expectedExit] of [
    [0, 0],
    [7, 1],
  ] as const) {
    it(`manages private scratch for a real SDD subprocess with exit ${childCode}`, async () => {
      const { root, cleanup } = fixture();
      const outside = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-scratch-control-')));
      const control = join(outside, 'user.txt');
      const notice = join(outside, 'started');
      writeFileSync(control, 'user data');
      let child: ReturnType<typeof spawn> | undefined;
      let finished: Promise<number | null> | undefined;
      try {
        writeFileSync(
          join(root, 'marker-worker.cjs'),
          [
            "const fs = require('node:fs');",
            "const path = require('node:path');",
            'const scratch = process.env.GENNADY_SDD_SCRATCH;',
            'if (!scratch) process.exit(71);',
            "fs.writeFileSync(path.join(scratch, 'marker'), 'owned');",
            'fs.writeFileSync(process.env.GENNADY_TEST_NOTIFY, scratch);',
            'setTimeout(() => process.exit(Number(process.env.GENNADY_TEST_STATUS)), 1500);',
          ].join('\n')
        );
        const config = join(root, 'gennady.yaml');
        writeFileSync(
          config,
          readFileSync(config, 'utf8').replace(
            'argv: [node, -e, "process.exit(0)"]',
            'argv: [node, marker-worker.cjs]'
          )
        );
        let stderr = '';
        child = spawn(
          process.execPath,
          [
            '--import',
            join(REPO_ROOT, 'node_modules/tsx/dist/loader.mjs'),
            join(REPO_ROOT, 'cli/gennady.ts'),
            'sdd-verify',
            '--task',
            'specs/app/app.task.APP-rules.md',
            '--phase',
            'P1',
          ],
          {
            cwd: root,
            env: {
              ...process.env,
              GENNADY_TEST_NOTIFY: notice,
              GENNADY_SDD_MANAGE_SCRATCH: '1',
              GENNADY_TEST_STATUS: String(childCode),
            },
            stdio: ['ignore', 'ignore', 'pipe'],
          }
        );
        child.stderr!.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        finished = new Promise<number | null>((resolveExit, reject) => {
          child!.once('error', reject);
          child!.once('close', (code) => resolveExit(code));
        });
        for (let i = 0; i < 160 && !existsSync(notice) && child.exitCode === null; i++)
          await new Promise((resolveWait) => setTimeout(resolveWait, 25));
        assert.equal(
          existsSync(notice),
          true,
          `subprocess did not receive managed scratch: ${stderr}`
        );
        const scratch = readFileSync(notice, 'utf8');
        assert.equal(readFileSync(join(scratch, 'marker'), 'utf8'), 'owned');
        assert.equal(readFileSync(control, 'utf8'), 'user data');
        assert.equal(await finished, expectedExit, stderr);
        assert.equal(existsSync(scratch), false, 'completed private scratch must be removed');
        assert.equal(readFileSync(control, 'utf8'), 'user data');
        const report = JSON.parse(stderr.match(/\[sdd-artifacts\] (\{[^\n]+\})/)![1]!);
        assert.equal(report.verification.exitCode, expectedExit);
        assert.equal(report.cleanup, 'removed');
        assert.equal(report.scratch.logicalBytesBefore, 5);
        assert.equal(report.scratch.logicalBytesAfter, 0);
      } finally {
        if (child && child.exitCode === null) {
          child.kill('SIGTERM');
          await finished;
        }
        cleanup();
        rmSync(outside, { recursive: true, force: true });
      }
    });
  }
  it(
    'recovers a killed owner only after its worker and detached file holder exit',
    { skip: process.platform !== 'darwin' },
    async (t) => {
      const previous = process.env.GENNADY_SDD_MANAGE_SCRATCH;
      process.env.GENNADY_SDD_MANAGE_SCRATCH = '1';
      t.after(() => {
        if (previous === undefined) delete process.env.GENNADY_SDD_MANAGE_SCRATCH;
        else process.env.GENNADY_SDD_MANAGE_SCRATCH = previous;
      });
      const { root, ticket, cleanup } = fixture();
      const outside = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-recovery-control-')));
      const notice = join(outside, 'started');
      const control = join(outside, 'user.txt');
      writeFileSync(control, 'preserve');
      let workerPid = 0;
      let holderPid = 0;
      let owner: ReturnType<typeof spawn> | undefined;
      let ownerDone: Promise<void> | undefined;
      try {
        writeFileSync(
          join(root, 'orphan-worker.cjs'),
          [
            "const fs = require('node:fs');",
            "const path = require('node:path');",
            "const {spawn} = require('node:child_process');",
            'if (!process.env.GENNADY_TEST_NOTIFY) process.exit(0);',
            "const marker = path.join(process.env.GENNADY_SDD_SCRATCH, 'marker');",
            "fs.writeFileSync(marker, 'owned');",
            "const code = `const fs=require('node:fs'); const fd=fs.openSync(process.argv[1],'r'); fs.writeFileSync(process.argv[2],JSON.stringify({scratch:process.argv[3],worker:Number(process.argv[4]),holder:process.pid})); setInterval(()=>{},1000);`;",
            "const child = spawn(process.execPath, ['-e', code, marker, process.env.GENNADY_TEST_NOTIFY, process.env.GENNADY_SDD_SCRATCH, String(process.pid)], {detached:true, stdio:'ignore'});",
            'child.unref(); setInterval(() => {}, 1000);',
          ].join('\n')
        );
        const config = join(root, 'gennady.yaml');
        writeFileSync(
          config,
          readFileSync(config, 'utf8').replace(
            'argv: [node, -e, "process.exit(0)"]',
            'argv: [node, orphan-worker.cjs]'
          )
        );
        owner = spawn(
          process.execPath,
          [
            '--import',
            join(REPO_ROOT, 'node_modules/tsx/dist/loader.mjs'),
            join(REPO_ROOT, 'cli/gennady.ts'),
            'sdd-verify',
            '--task',
            'specs/app/app.task.APP-rules.md',
            '--phase',
            'P1',
          ],
          {
            cwd: root,
            env: { ...process.env, GENNADY_TEST_NOTIFY: notice },
            stdio: 'ignore',
          }
        );
        ownerDone = new Promise<void>((resolveExit, reject) => {
          owner!.once('error', reject);
          owner!.once('close', () => resolveExit());
        });
        for (let i = 0; i < 200 && !existsSync(notice); i++)
          await new Promise((r) => setTimeout(r, 25));
        assert.equal(existsSync(notice), true, 'detached holder must open the owned file');
        const info = JSON.parse(readFileSync(notice, 'utf8')) as {
          scratch: string;
          worker: number;
          holder: number;
        };
        workerPid = info.worker;
        holderPid = info.holder;
        const leaseFile = join(dirname(info.scratch), 'lease.json');
        for (let i = 0; i < 100; i++) {
          const lease = JSON.parse(readFileSync(leaseFile, 'utf8')) as {
            groups: number[];
            pendingSpawn: boolean;
          };
          if (lease.groups.includes(workerPid) && !lease.pendingSpawn) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        const lease = JSON.parse(readFileSync(leaseFile, 'utf8')) as {
          groups: number[];
          pendingSpawn: boolean;
        };
        assert.ok(lease.groups.includes(workerPid));
        assert.equal(lease.pendingSpawn, false);
        owner.kill('SIGKILL');
        await ownerDone;
        owner = undefined;
        const retry = () =>
          runCli(['sdd-verify', '--task', 'missing.task.md', '--phase', 'P1'], root);
        const ticketBeforeBusy = readFileSync(ticket, 'utf8');
        const samePhase = () =>
          runCli(
            ['sdd-verify', '--task', 'specs/app/app.task.APP-rules.md', '--phase', 'P1'],
            root
          );
        const blocked = samePhase();
        assert.equal(blocked.exitCode, 1);
        assert.match(blocked.stderr, /SDD_SCRATCH_ORPHAN_BUSY/);
        assert.equal(readFileSync(ticket, 'utf8'), ticketBeforeBusy);
        assert.equal(existsSync(info.scratch), true, 'live worker group must retain scratch');
        const other = fixture();
        try {
          const unrelated = runCli(
            ['sdd-verify', '--task', 'missing.task.md', '--phase', 'P1'],
            other.root
          );
          assert.equal(unrelated.exitCode, 1);
          assert.doesNotMatch(unrelated.stderr, /SDD_SCRATCH_ORPHAN_BUSY/);
          assert.match(unrelated.stderr, /cannot resolve ticket/);
          assert.equal(existsSync(info.scratch), true);
        } finally {
          other.cleanup();
        }
        process.kill(-workerPid, 'SIGTERM');
        workerPid = 0;
        await new Promise((r) => setTimeout(r, 400));
        assert.equal(retry().exitCode, 1);
        assert.equal(
          existsSync(info.scratch),
          true,
          'detached open-file holder must retain scratch'
        );
        process.kill(holderPid, 'SIGTERM');
        holderPid = 0;
        for (let i = 0; i < 12 && existsSync(info.scratch); i++) {
          await new Promise((r) => setTimeout(r, 150));
          retry();
        }
        assert.equal(
          existsSync(info.scratch),
          false,
          'next managed run must recover released orphan'
        );
        const firstAfter = samePhase();
        if (firstAfter.exitCode !== 0)
          assert.match(firstAfter.stderr, /SDD_VERIFY_ATTEMPT_TARGET_INVALID/);
        const terminal = firstAfter.exitCode === 0 ? firstAfter : samePhase();
        assert.equal(terminal.exitCode, 0, terminal.stderr || terminal.stdout);
        assert.deepEqual(
          attempts(readFileSync(ticket, 'utf8')).map((record) => record.state),
          ['INTERRUPTED', 'PASS']
        );
        assert.equal(readFileSync(control, 'utf8'), 'preserve');
      } finally {
        if (owner && owner.exitCode === null) {
          owner.kill('SIGKILL');
          await ownerDone;
        }
        if (workerPid) {
          try {
            process.kill(-workerPid, 'SIGTERM');
          } catch {}
        }
        if (holderPid) {
          try {
            process.kill(holderPid, 'SIGTERM');
          } catch {}
        }
        cleanup();
        rmSync(outside, { recursive: true, force: true });
      }
    }
  );
  it('interrupts the batch with SIGTERM and does not confirm the remaining phase', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      const config = join(root, 'gennady.yaml');
      writeFileSync(
        config,
        readFileSync(config, 'utf8').replace(
          'process.exit(0)',
          "process.stdin.resume();process.on('SIGTERM',()=>process.exit(143));"
        )
      );
      const task = 'specs/app/app.task.APP-rules.md';
      const child = spawn(
        process.execPath,
        [
          '--import',
          join(REPO_ROOT, 'node_modules/tsx/dist/loader.mjs'),
          join(REPO_ROOT, 'cli/gennady.ts'),
          'sdd-verify',
          '--batch',
          JSON.stringify([
            { task, phase: 'P1' },
            { task, phase: 'P1' },
          ]),
        ],
        { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      const finished = new Promise<number | null>((resolveExit, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => resolveExit(code));
      });
      let live = '';
      let signalled = false;
      child.stderr.on('data', (data) => {
        live += data;
        if (!signalled && live.includes('"event":"STEP_START"')) {
          signalled = true;
          child.kill('SIGTERM');
        }
      });
      assert.equal(await finished, 143, live);
      assert.equal(signalled, true);
      assert.match(live, /"event":"STOP".*"reason":"CANCELLED"/);
      assert.match(live, /"notStarted":1/);
      const records = attempts(readFileSync(ticket, 'utf8'));
      assert.equal(records.length, 1);
      assert.notEqual(records[0]!.state, 'PASS');
    } finally {
      cleanup();
    }
  });
  it('runs two phases in order with separate real attempts and fails when a phase is missing', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      const original = readFileSync(ticket, 'utf8');
      const section = original.match(
        /<!--SECTION:PHASE_P1-->[\s\S]*?<!--\/SECTION:PHASE_P1-->/
      )![0];
      writeFileSync(
        ticket,
        original
          .replace(
            '| P1 | ReleaseCandidate | — | [ ] |',
            '| P1 | ReleaseCandidate | — | [ ] |\n| P2 | ReleaseCandidate | — | [ ] |'
          )
          .replace(section, `${section}\n${section.replaceAll('PHASE_P1', 'PHASE_P2')}`)
      );
      const task = 'specs/app/app.task.APP-rules.md';
      const result = runCli(
        [
          'sdd-verify',
          '--batch',
          JSON.stringify([
            { task, phase: 'P1' },
            { task, phase: 'P2' },
          ]),
        ],
        root
      );
      assert.equal(result.exitCode, 0, result.stderr || result.stdout);
      const summary = JSON.parse(result.stdout.match(/batch-summary (\{[^\n]+\})/)![1]!);
      assert.equal(summary.requested, 2);
      assert.equal(summary.confirmed, 2);
      assert.equal(summary.processes, 2);
      const records = attempts(readFileSync(ticket, 'utf8'));
      assert.deepEqual(
        records.map((record) => [record.sddPhase, record.state]),
        [
          ['P1', 'PASS'],
          ['P2', 'PASS'],
        ]
      );
      assert.notEqual(records[0]!.runId, records[1]!.runId);
      const failed = await runSddVerifyBatch(
        root,
        [
          { task, phase: 'P1' },
          { task, phase: 'missing' },
          { task, phase: 'P2' },
        ],
        { homeDirectory: root }
      );
      assert.notEqual(failed.exitCode, 0);
      const stopped = JSON.parse(failed.stdout.match(/batch-summary (\{[^\n]+\})/)![1]!);
      assert.equal(stopped.action, 'STOP');
      const before = readFileSync(ticket, 'utf8');
      const rejected = await runSddVerifyBatch(
        root,
        [
          { task, phase: 'P1' },
          { task: 'specs/app/app.task.APP-missing.md', phase: 'P1' },
        ],
        { recheck: true, homeDirectory: root }
      );
      assert.equal(rejected.exitCode, 1);
      assert.match(rejected.stdout, /"attempted":0,"notStarted":2/);
      assert.match(rejected.stdout, /TICKET_UNAVAILABLE/);
      assert.equal(readFileSync(ticket, 'utf8'), before);
      assert.equal(stopped.notStarted, 3);
      assert.equal(stopped.attempted, 0);
      assert.equal(stopped.confirmed, 0);
      assert.deepEqual(
        attempts(readFileSync(ticket, 'utf8')).map((record) => record.sddPhase),
        ['P1', 'P2']
      );
      for (const [signal, code] of [
        ['SIGINT', 130],
        ['SIGTERM', 143],
      ] as const) {
        const abort = new AbortController();
        abort.abort(signal);
        assert.equal(
          (
            await runSddVerifyBatch(root, [{ task, phase: 'P1' }], {
              signal: abort.signal,
              homeDirectory: root,
            })
          ).exitCode,
          code
        );
      }
    } finally {
      cleanup();
    }
  });
  it('passes the exact pre-dispatch digest and prompt body through the universal report', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      const before = readFileSync(ticket, 'utf8');
      const expected = resolveSddRuleSnapshot({
        root,
        declaredSources: ['ai/directives/coding/typescript-rules.xml'],
        declarationProvenance: 'specs/app/app.task.APP-rules.md#PHASE_P1.Rules',
        targetFiles: ['src/app.ts'],
        plannedFiles: ['src/app.ts'],
        intents: ['ReleaseCandidate'],
      });
      const result = await runSddVerifyFacade(root, 'specs/app/app.task.APP-rules.md', 'P1', {
        homeDirectory: root,
      });

      assert.equal(result.exitCode, 0, result.stderr || result.stdout);
      assert.equal(result.report?.rules.digest, expected.snapshot.digest);
      assert.equal(JSON.stringify(result.report?.rules), JSON.stringify(expected.snapshot));
      assert.strictEqual(result.report?.rules, result.report?.context.rules);
      assert.match(
        (
          result.report?.rules.required.find(({ id }) => id === 'typescript-rules') as
            | { readonly body?: string }
            | undefined
        )?.body ?? '',
        /Canonical rules for writing TypeScript/
      );
      assert.match(result.stdout, new RegExp(`rules=resolved ${expected.snapshot.digest}`));
      const after = readFileSync(ticket, 'utf8');
      assert.notEqual(after, before);
      const [attempt] = attempts(after);
      assert.equal(attempt?.state, 'PASS');
      assert.equal(attempt?.selector, 'release-check');
      assert.equal(
        (attempt?.identity as { rulesDigest?: string }).rulesDigest,
        expected.snapshot.digest
      );
      assert.deepEqual(attempt?.testStats, []);
      assert.match(
        (attempt?.processes as readonly { identity: string }[])[0]?.identity ?? '',
        /^local-process:[0-9a-f-]+$/
      );
      assert.equal(
        JSON.stringify(attempt).includes('Canonical rules for writing TypeScript'),
        false
      );
    } finally {
      cleanup();
    }
  });

  it('keeps a deletion-only phase as exact tombstone scope instead of widening to all-scope', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      writeFileSync(
        ticket,
        readFileSync(ticket, 'utf8').replace(
          '  - src/app.ts\n- **Deleted Files:**\n  - none',
          '- **Deleted Files:**\n  - src/app.ts'
        )
      );
      const dispatch = runCli(
        ['sdd-task', 'specs/app/app.task.APP-rules.md', '--phase', 'P1'],
        root
      );
      assert.equal(dispatch.exitCode, 0, dispatch.stdout + dispatch.stderr);
      assert.match(dispatch.stdout, /READ files:\s+src\/app\.ts/);
      const notDeleted = await runSddVerifyFacade(root, 'specs/app/app.task.APP-rules.md', 'P1', {
        homeDirectory: root,
      });
      assert.notEqual(notDeleted.exitCode, 0);
      assert.equal(notDeleted.report, undefined);
      unlinkSync(join(root, 'src', 'app.ts'));
      const result = await runSddVerifyFacade(root, 'specs/app/app.task.APP-rules.md', 'P1', {
        homeDirectory: root,
      });

      assert.equal(result.exitCode, 0, result.stderr || result.stdout);
      assert.deepEqual(result.report?.context.request.scope, {
        mode: 'files',
        files: ['src/app.ts'],
      });
      assert.deepEqual(result.report?.context.request.deletedFiles, ['src/app.ts']);
    } finally {
      cleanup();
    }
  });

  it('rejects a deletion tombstone without a tracked baseline before the Verify engine runs', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      writeFileSync(
        ticket,
        readFileSync(ticket, 'utf8').replace(
          '  - src/app.ts\n- **Deleted Files:**\n  - none',
          '- **Deleted Files:**\n  - src/never-existed.ts'
        )
      );
      const result = await runSddVerifyFacade(root, 'specs/app/app.task.APP-rules.md', 'P1', {
        homeDirectory: root,
      });

      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /Deleted File has no tracked HEAD baseline/);
      assert.equal(result.report, undefined);
    } finally {
      cleanup();
    }
  });

  it('fails before spawning when a declared required source is missing', async () => {
    const { root, cleanup } = fixture('rules/missing.prompt');
    try {
      const sentinel = join(root, 'spawned');
      writeFileSync(
        join(root, 'gennady.yaml'),
        readFileSync(join(root, 'gennady.yaml'), 'utf8').replace(
          'process.exit(0)',
          "require('node:fs').writeFileSync('spawned','yes')"
        )
      );
      const result = await runSddVerifyFacade(root, 'specs/app/app.task.APP-rules.md', 'P1', {
        homeDirectory: root,
      });

      assert.equal(result.exitCode, 1);
      assert.match(
        result.stderr,
        /RULE_REGISTRY_SOURCE_UNAVAILABLE: specs\/app\/rules\/missing\.prompt: path is missing/
      );
      assert.equal(existsSync(sentinel), false);
      const [attempt] = attempts(
        readFileSync(join(root, 'specs/app/app.task.APP-rules.md'), 'utf8')
      );
      assert.equal(attempt?.state, 'BLOCKED');
    } finally {
      cleanup();
    }
  });

  it('does not persist when exact task/log identity is invalid', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      const before = readFileSync(ticket, 'utf8').replace(
        '<!--SECTION:EXECUTION_LOG-->\n## Execution Log\n<!--/SECTION:EXECUTION_LOG-->',
        ''
      );
      writeFileSync(ticket, before);
      const result = await runSddVerifyFacade(root, 'specs/app/app.task.APP-rules.md', 'P1', {
        homeDirectory: root,
      });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /no unique readable EXECUTION_LOG/);
      assert.equal(readFileSync(ticket, 'utf8'), before);
    } finally {
      cleanup();
    }
  });

  it('persists exact-SHA provider trust from the shared ci selector without a second runner', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      writeFileSync(
        join(root, 'gennady.yaml'),
        ['verify:', '  sdd:', '    mapping:', '      ReleaseCandidate: ci', ''].join('\n')
      );
      git(root, 'add', 'gennady.yaml');
      git(root, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'select exact-SHA ci phase');
      const head = git(root, 'rev-parse', 'HEAD');

      const result = await runSddVerifyFacade(root, 'specs/app/app.task.APP-rules.md', 'P1', {
        homeDirectory: root,
        remoteObserver: successfulRemoteObserver(),
      });

      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.report?.plan.phase, 'ci');
      assert.equal(result.report?.remote?.sourceSha, head);
      assert.equal(result.report?.remote?.pipelineSha, head);
      assert.equal(result.report?.remote?.pipelineId, 'pipeline-77');
      const [attempt] = attempts(readFileSync(ticket, 'utf8'));
      assert.deepEqual(attempt?.trust, {
        level: 'remote-provider',
        source: 'builtin:remote-ci',
        resolved: true,
        provider: 'gitlab',
        exactSha: head,
        pipelineId: 'pipeline-77',
      });
    } finally {
      cleanup();
    }
  });

  it('retains failed attempts after retry and blocks a live concurrent owner', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      writeFileSync(
        join(root, 'gennady.yaml'),
        readFileSync(join(root, 'gennady.yaml'), 'utf8').replace(
          'process.exit(0)',
          'setTimeout(() => process.exit(0), 250)'
        )
      );
      const ticketArg = 'specs/app/app.task.APP-rules.md';
      const first = runSddVerifyFacade(root, ticketArg, 'P1', { homeDirectory: root });
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      const second = await runSddVerifyFacade(root, ticketArg, 'P1', { homeDirectory: root });
      assert.equal(second.exitCode, 1);
      assert.match(second.stderr, /SDD_VERIFY_ATTEMPT_ACTIVE/);
      assert.equal((await first).exitCode, 0);
      const afterFirst = attempts(readFileSync(ticket, 'utf8'));
      assert.deepEqual(
        afterFirst.map(({ state }) => state),
        ['PASS']
      );

      writeFileSync(
        join(root, 'gennady.yaml'),
        readFileSync(join(root, 'gennady.yaml'), 'utf8').replace(
          'setTimeout(() => process.exit(0), 250)',
          'process.exit(1)'
        )
      );
      assert.equal(
        (await runSddVerifyFacade(root, ticketArg, 'P1', { homeDirectory: root })).exitCode,
        1
      );
      assert.deepEqual(
        attempts(readFileSync(ticket, 'utf8')).map(({ state }) => state),
        ['PASS', 'FAIL']
      );
    } finally {
      cleanup();
    }
  });

  it('recovers only an ownerless RUNNING attempt as INTERRUPTED before appending the next run', async () => {
    const { root, ticket, cleanup } = fixture();
    try {
      const ticketArg = 'specs/app/app.task.APP-rules.md';
      assert.equal(
        (await runSddVerifyFacade(root, ticketArg, 'P1', { homeDirectory: root })).exitCode,
        0
      );
      writeFileSync(
        ticket,
        rewriteFirstAttempt(readFileSync(ticket, 'utf8'), (attempt) => {
          attempt.state = 'RUNNING';
          attempt.finishedAt = null;
          attempt.durationMs = null;
        })
      );

      assert.equal(
        (await runSddVerifyFacade(root, ticketArg, 'P1', { homeDirectory: root })).exitCode,
        0
      );
      assert.deepEqual(
        attempts(readFileSync(ticket, 'utf8')).map(({ state }) => state),
        ['INTERRUPTED', 'PASS']
      );
    } finally {
      cleanup();
    }
  });
});
