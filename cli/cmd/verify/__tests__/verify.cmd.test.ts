// @file: UV-11 invocation, report, no-spawn planning and real Node repair contracts.
// @spec: CLI-VERIFY
// @consumers: CI

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { classifyPhaseFacts } from '../../../../shared/rules/phase-facts.ts';
import { createRuleRegistry } from '../../../../shared/rules/rule-registry.ts';
import { createRuleSnapshot } from '../../../../shared/rules/rule-snapshot.ts';
import type { VerifyRunReport } from '../../../../shared/verify/model/verify-report.type.ts';
import { renderVerifyJson } from '../../../../shared/verify/reporting/json-reporter.ts';
import { renderVerifyText } from '../../../../shared/verify/reporting/text-reporter.ts';
import { runVerifyCommand } from '../verify.cmd.ts';
import { parseVerifyInvocation } from '../verify.types.ts';
import type { RemotePipelineObserver } from '../../../../shared/verify/execution/remote-watcher.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..');

function argv(...rest: string[]): string[] {
  return ['node', 'gennady.ts', 'verify', ...rest];
}

function git(root: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-C', root, '-c', 'user.email=verify@test', '-c', 'user.name=verify', ...args],
    { encoding: 'utf8' }
  ).trim();
}

function createNodeRepo(options: { readonly sentinelTypecheck?: boolean } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-command-'));
  const gennady = path.join(REPO_ROOT, 'cli', 'gennady.ts');
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'verify-fixture',
      private: true,
      scripts: {
        'type-check': options.sentinelTypecheck
          ? "node -e \"require('node:fs').writeFileSync('spawned','yes')\""
          : 'node -e ""',
        'lint:fix': `node ${gennady} lint --autofix`,
        lint: `node ${gennady} lint src.ts`,
        'format:fix': 'prettier --write',
        format: 'prettier --check src.ts',
      },
    })
  );
  fs.writeFileSync(
    path.join(root, 'src.ts'),
    [
      '// @file: Deliberately unformatted target used by the verify repair integration.',
      '// @consumers: N/A',
      '',
      '/** @purpose Exercise bounded formatter repair. */',
      'export const verifyFixture={value:1}',
      '',
    ].join('\n')
  );
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.gitignore', 'package.json', 'src.ts');
  git(root, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
  return fs.realpathSync(root);
}

function manualReport(
  root: string,
  rules: VerifyRunReport['rules'] = {
    digest: 'sha256:empty',
    required: [],
    suggested: [],
    skipped: [],
  }
): VerifyRunReport {
  return {
    context: {
      request: { root, phase: 'code', scope: { mode: 'all', files: [] } },
      plugins: ['node'],
      frameworks: [],
      headSha: 'a'.repeat(40),
      rules,
    },
    readiness: {
      status: 'BLOCKED',
      entries: [
        {
          plugin: 'node',
          phase: 'code',
          requirementId: 'ready',
          status: 'READY',
          message: 'ready',
        },
        {
          plugin: 'node',
          phase: 'code',
          requirementId: 'degraded',
          status: 'DEGRADED',
          message: 'optional tool missing',
          fix: 'install optional tool',
        },
        {
          plugin: 'node',
          phase: 'code',
          requirementId: 'waiver',
          stepId: 'node:lint',
          disposition: 'waived',
          status: 'WAIVED',
          message: 'disabled for migration',
          fix: 'restore lint',
        },
        {
          plugin: 'node',
          phase: 'code',
          requirementId: 'blocked',
          status: 'BLOCKED',
          message: 'token=not-public',
          fix: 'set token=not-public',
          policySource: `${root}/gennady.yaml`,
          policyReason: 'password=not-public',
          policyReasonSource: `${root}/gennady.yaml`,
        },
      ],
    },
    plan: {
      phase: 'code',
      trust: { level: 'local-runner', source: 'fixture:selector' },
      steps: [
        {
          id: 'node:lint',
          plugin: 'node',
          tags: ['code'],
          needs: [],
          executor: 'local',
          effect: 'observe',
          command: {
            argv: ['tool', '--token', 'not-public'],
            cwd: root,
            env: { API_KEY: 'not-public' },
            timeoutMs: 1000,
          },
          requires: [],
          envFail: [
            {
              outputMatches: `${root}/cache token=not-public`,
              hint: `remove password=not-public from ${root}/gennady.yaml`,
              source: `${root}/gennady.yaml`,
            },
          ],
          timeoutMs: 1000,
          onFailure: 'stop-phase',
        },
      ],
    },
    results: [
      {
        stepId: 'node:lint',
        plugin: 'node',
        status: 'fail',
        exitCode: 1,
        durationMs: 2,
        output: `${root}/src.ts token=not-public`,
      },
    ],
    mutations: [{ path: 'src.ts', stepId: 'node:lint', kind: 'modified', allowed: true }],
    evidence: [
      {
        kind: 'diff',
        identity: `diff:${root}/src.ts`,
        summary: `${root}/src.ts password=not-public`,
      },
    ],
    rules,
    verdict: 'blocked',
  };
}

function frozenRuleSnapshot(body = '\nExact dispatched prompt.\n') {
  const registry = createRuleRegistry([
    {
      source: 'ai/rules/typescript.prompt',
      content: [
        '<Rule rule-id="typescript" rule-schema="1" type="required" ver="1">',
        '<Meta>',
        '  <When language="typescript"/>',
        '</Meta>',
        body,
        '</Rule>',
        '',
      ].join('\n'),
    },
  ]);
  const facts = classifyPhaseFacts({ targetFiles: ['src.ts'], plannedFiles: [] });
  return createRuleSnapshot(registry, facts);
}

describe('parseVerifyInvocation', () => {
  it('accepts target execution with text default and explicit JSON', () => {
    assert.deepStrictEqual(parseVerifyInvocation(argv('--phase=code')), {
      ok: true,
      invocation: { phase: 'code', planOnly: false, format: 'text' },
    });
    assert.deepStrictEqual(parseVerifyInvocation(argv('--phase', 'unit', '--json')), {
      ok: true,
      invocation: { phase: 'unit', planOnly: false, format: 'json' },
    });
  });

  it('keeps --plan --json compatibility read-only and defaults only it to full', () => {
    assert.deepStrictEqual(parseVerifyInvocation(argv('--plan', '--json')), {
      ok: true,
      invocation: { phase: 'full', planOnly: true, format: 'json' },
    });
  });

  it('rejects missing phase, plan without JSON, duplicates, paths and unknown flags', () => {
    for (const args of [
      [],
      ['--json'],
      ['--plan'],
      ['--phase=code', '--phase=unit'],
      ['--phase=code', 'src.ts'],
      ['--phase=code', '--fix'],
      ['--phase=code', '--task=ticket.md'],
      ['--phase=code', '--sdd-phase=P1'],
      ['--phase=code', '--task=ticket.md', '--sdd-phase=P1'],
    ]) {
      const parsed = parseVerifyInvocation(argv(...args));
      assert.strictEqual(parsed.ok, false, args.join(' '));
      if (!parsed.ok) assert.match(parsed.message, /ERR_CLI_VERIFY_BAD_INVOCATION/);
    }
  });
});

describe('Verify report projection', () => {
  it('is deterministic, versioned and strips absolute paths, argv/env values and common secrets', () => {
    const root = '/private/tmp/private-repo';
    const report = manualReport(root);
    const first = renderVerifyJson(report, root);
    const second = renderVerifyJson(report, root);
    assert.strictEqual(first, second);
    const document = JSON.parse(first);
    assert.strictEqual(document.schemaVersion, 1);
    assert.strictEqual(document.kind, 'verify-run-report');
    assert.strictEqual(document.context.request.root, '.');
    assert.ok(Array.isArray(document.evidence));
    assert.strictEqual(document.evidence[0].kind, 'diff');
    assert.match(document.plan.steps[0].command.identity, /^sha256:/);
    assert.deepStrictEqual(document.plan.steps[0].command.environmentKeys, ['API_KEY']);
    assert.doesNotMatch(first, new RegExp(root));
    assert.doesNotMatch(first, /not-public/);
    assert.doesNotMatch(first, /--token/);
  });

  it('allowlists rule metadata without exposing or sizing output by exact prompt bodies', () => {
    const root = '/private/tmp/private-repo';
    const secret = 'RULE_BODY_SECRET_7f15';
    const rules = frozenRuleSnapshot(`\n${secret}${'x'.repeat(256 * 1024)}\n`);
    const json = renderVerifyJson(manualReport(root, rules), root);
    const text = renderVerifyText(manualReport(root, rules), root);
    const document = JSON.parse(json);

    assert.strictEqual(document.rules.required[0].id, 'typescript');
    assert.deepEqual(Object.keys(document.rules.required[0]).sort(), [
      'id',
      'provenance',
      'reason',
    ]);
    assert.doesNotMatch(json, new RegExp(secret));
    assert.doesNotMatch(text, new RegExp(secret));
    assert.ok(Buffer.byteLength(json, 'utf8') < 16 * 1024);
    assert.ok(Buffer.byteLength(text, 'utf8') < 8 * 1024);
  });

  it('text shows all non-ready instructions, step outcome, mutation, evidence and final verdict', () => {
    const root = '/private/tmp/private-repo';
    const text = renderVerifyText(manualReport(root), root);
    assert.match(text, /readiness=BLOCKED/);
    assert.match(text, /DEGRADED node: optional tool missing/);
    assert.match(text, /WAIVED node node:lint: disabled for migration/);
    assert.match(text, /BLOCKED node: token=\[redacted\]/);
    assert.match(text, /fix: install optional tool/);
    assert.match(text, /FAIL node:lint/);
    assert.match(text, /MODIFIED src\.ts by=node:lint allowed=true/);
    assert.match(text, /diff diff:\.\/src\.ts/);
    assert.match(text, /VERDICT BLOCKED/);
  });
});

describe('runVerifyCommand target integration', () => {
  it(
    'checks the selected phase temporary peak before execution and leaves planning slot-free',
    { skip: process.platform !== 'darwin' },
    async (t) => {
      const root = createNodeRepo({ sentinelTypecheck: true });
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      fs.writeFileSync(
        path.join(root, 'gennady.yaml'),
        'delivery:\n  buildResources: { slots: 1, jobs: 1, reserve: 1024, temporaryBytes: { code: 9007199254739967 } }\n'
      );
      const run = (planOnly: boolean) =>
        runVerifyCommand(
          root,
          { phase: 'code', planOnly, format: 'json' },
          { homeDirectory: root }
        );
      const plan = await run(true);
      assert.equal(plan.exitCode, 0, plan.stderr);
      assert.equal(fs.existsSync(path.join(root, '.git/gennady-build-0.lock')), false);
      const result = await run(false);
      assert.equal(result.exitCode, 4);
      assert.match(result.stderr, /free space.*9007199254740991 bytes required/);
      assert.equal(fs.existsSync(path.join(root, 'spawned')), false);
    }
  );

  it('executes declared phase=ci through exact-SHA remote proof and no local command', async () => {
    const root = createNodeRepo();
    try {
      const head = git(root, 'rev-parse', 'HEAD');
      const calls: string[] = [];
      const remoteObserver: RemotePipelineObserver = {
        provider: 'gitlab',
        project: 'group/repo',
        pipeline: {
          async hasCommit(query) {
            calls.push(`commit:${query.sha}`);
            return true;
          },
          async findPipelinesBySha(query) {
            calls.push(`find:${query.sha}`);
            return [
              {
                id: '123',
                sha: query.sha,
                status: 'success',
                definitionId: 'source:push',
              },
            ];
          },
          async getPipeline() {
            throw new Error('terminal discovery must not require an extra latest lookup');
          },
          async getPipelineJobs(query) {
            calls.push(`jobs:${query.pipelineId}`);
            return [
              {
                id: '1',
                name: 'test',
                status: 'success',
                stage: 'test',
                ref: 'main',
                webUrl: '',
              },
            ];
          },
          async getJobLog() {
            throw new Error('successful job logs are not fetched');
          },
        },
      };
      const result = await runVerifyCommand(
        root,
        { phase: 'ci', planOnly: false, format: 'json' },
        { homeDirectory: root, remoteObserver }
      );
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.report?.verdict, 'pass');
      assert.equal(result.report?.plan.trust.level, 'remote-provider');
      assert.equal(result.report?.results[0]?.stepId, 'node:remote-ci');
      assert.equal(result.report?.results[0]?.status, 'pass');
      assert.equal(result.report?.remote?.pipelineId, '123');
      assert.equal(result.report?.remote?.sourceSha, head);
      assert.deepEqual(calls, [`commit:${head}`, `find:${head}`, 'jobs:123']);
      assert.doesNotMatch(result.stdout, /PRIVATE-TOKEN|GITHUB_TOKEN/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps ci BLOCKED before spawn when provider credentials/capability are unavailable', async () => {
    const root = createNodeRepo();
    try {
      const result = await runVerifyCommand(
        root,
        { phase: 'ci', planOnly: false, format: 'text' },
        {
          homeDirectory: root,
          resolveRemoteObserver: () => ({
            ok: false,
            message: 'provider credentials unavailable',
            fix: 'configure read-only credentials',
          }),
        }
      );
      assert.equal(result.exitCode, 1);
      assert.equal(result.report?.verdict, 'blocked');
      assert.equal(result.report?.results.length, 0);
      assert.match(result.stdout, /provider credentials unavailable/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('passes one caller-frozen rule snapshot into the report without recomputation', async () => {
    const root = createNodeRepo();
    try {
      const rules = frozenRuleSnapshot();
      const result = await runVerifyCommand(
        root,
        { phase: 'code', planOnly: true, format: 'json' },
        {
          homeDirectory: root,
          request: { scope: { mode: 'files', files: ['src.ts'] }, rules },
        }
      );

      assert.strictEqual(result.exitCode, 0, result.stderr);
      assert.strictEqual(result.report?.rules, rules);
      assert.strictEqual(result.report?.context.rules, rules);
      assert.equal(result.report?.rules.required[0]?.id, 'typescript');
      assert.equal(
        (result.report?.rules.required[0] as { readonly body?: string } | undefined)?.body,
        '\n\nExact dispatched prompt.\n\n'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('--plan builds a full target report but never spawns or mutates', async () => {
    const root = createNodeRepo({ sentinelTypecheck: true });
    try {
      const before = fs.readFileSync(path.join(root, 'src.ts'), 'utf8');
      fs.writeFileSync(path.join(root, 'notes.txt'), 'not a Node repair target\n');
      fs.writeFileSync(path.join(root, 'deleted.ts'), 'export const deleted = true;\n');
      git(root, 'add', 'deleted.ts');
      git(root, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'add deleted source');
      fs.rmSync(path.join(root, 'deleted.ts'));
      fs.symlinkSync('src.ts', path.join(root, 'linked.ts'));
      const result = await runVerifyCommand(
        root,
        { phase: 'code', planOnly: true, format: 'json' },
        { homeDirectory: root }
      );
      assert.strictEqual(result.exitCode, 0, result.stderr);
      const document = JSON.parse(result.stdout);
      assert.strictEqual(document.kind, 'plan');
      assert.strictEqual(document.evidence, false);
      assert.ok(document.plan.steps.some((step: { id: string }) => step.id === 'node:lint-fix'));
      for (const step of result.report?.plan.steps.filter(
        (candidate) => candidate.effect === 'repair'
      ) ?? []) {
        assert.deepStrictEqual(step.command?.argv.slice(-2), ['--', 'src.ts']);
      }
      assert.deepStrictEqual(document.results, []);
      assert.equal('schema' in (result.report?.rules ?? {}), false);
      assert.strictEqual(result.report?.rules, result.report?.context.rules);
      assert.strictEqual(fs.existsSync(path.join(root, 'spawned')), false);
      assert.strictEqual(fs.readFileSync(path.join(root, 'src.ts'), 'utf8'), before);
      assert.strictEqual(
        fs.readFileSync(path.join(root, 'notes.txt'), 'utf8'),
        'not a Node repair target\n'
      );
      assert.strictEqual(fs.readlinkSync(path.join(root, 'linked.ts')), 'src.ts');
      assert.deepStrictEqual(
        fs.readdirSync(path.join(root, '.git')).filter((name) => name.startsWith('gennady-')),
        []
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs a real Node code slice, applies bounded repair and reports it in text', async () => {
    const root = createNodeRepo();
    try {
      const standaloneTicket = path.join(root, 'standalone.task.md');
      const ticketBytes = Buffer.from('# ticket must remain byte-identical\n');
      fs.writeFileSync(standaloneTicket, ticketBytes);
      const result = await runVerifyCommand(
        root,
        { phase: 'code', planOnly: false, format: 'text' },
        { homeDirectory: root }
      );
      assert.strictEqual(result.exitCode, 0, result.stderr || result.stdout);
      assert.strictEqual(result.report?.verdict, 'pass');
      assert.match(result.stdout, /VERIFY phase=code/);
      assert.match(result.stdout, /PASS node:lint-fix/);
      assert.match(result.stdout, /MODIFIED src\.ts by=node:(?:lint|format)-fix allowed=true/);
      assert.match(result.stdout, /VERDICT PASS/);
      assert.match(fs.readFileSync(path.join(root, 'src.ts'), 'utf8'), /@file:/);
      assert.ok(result.report?.mutations.some((mutation) => mutation.path === 'src.ts'));
      assert.strictEqual(Object.isFrozen(result.report), true);
      assert.strictEqual(Object.isFrozen(result.report?.context), true);
      assert.strictEqual(result.report?.context.frameworks.length, 0);
      assert.strictEqual(result.report?.context.headSha, git(root, 'rev-parse', 'HEAD'));
      assert.match(result.report?.rules.digest ?? '', /^sha256:/);
      assert.strictEqual(result.report?.context.rules, result.report?.rules);
      assert.deepStrictEqual(fs.readFileSync(standaloneTicket), ticketBytes);
      for (const repair of result.report?.plan.steps.filter((step) => step.effect === 'repair') ??
        []) {
        assert.deepStrictEqual(repair.command?.argv.slice(-2), ['--', 'src.ts']);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('maps a product failure to deterministic report verdict and exit 1', async () => {
    const root = createNodeRepo();
    try {
      const document = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      document.scripts['type-check'] = 'node -e "process.exit(7)"';
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(document));
      const result = await runVerifyCommand(
        root,
        { phase: 'code', planOnly: false, format: 'json' },
        { homeDirectory: root }
      );
      assert.strictEqual(result.exitCode, 1);
      assert.strictEqual(result.report?.verdict, 'fail');
      assert.strictEqual(JSON.parse(result.stdout).verdict, 'fail');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps explicit waivers visible as DEGRADED and never spawns waived nodes', async () => {
    const root = createNodeRepo({ sentinelTypecheck: true });
    try {
      const steps = Object.fromEntries(
        ['type-check', 'lint-fix', 'lint', 'format-fix', 'format'].map((step) => [
          step,
          { enabled: false, reason: `migration waiver for ${step}` },
        ])
      );
      fs.writeFileSync(
        path.join(root, 'gennady.yaml'),
        JSON.stringify({ verify: { presets: { node: { steps } } } })
      );
      const result = await runVerifyCommand(
        root,
        { phase: 'code', planOnly: false, format: 'text' },
        { homeDirectory: root }
      );
      assert.strictEqual(result.exitCode, 0, result.stderr || result.stdout);
      assert.strictEqual(result.report?.readiness.status, 'DEGRADED');
      assert.strictEqual(
        result.report?.readiness.entries.filter((entry) => entry.status === 'WAIVED').length,
        5
      );
      assert.ok(result.report?.results.every((entry) => entry.status === 'waived'));
      assert.match(result.stdout, /WAIVED node node:type-check/);
      assert.match(result.stdout, /VERDICT PASS \(DEGRADED\)/);
      assert.strictEqual(fs.existsSync(path.join(root, 'spawned')), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('maps cooperative SIGTERM to exit 143 after restoration and a non-pass report', async () => {
    const root = createNodeRepo();
    try {
      const abort = new AbortController();
      abort.abort('SIGTERM');
      const result = await runVerifyCommand(
        root,
        { phase: 'code', planOnly: false, format: 'json' },
        { homeDirectory: root, signal: abort.signal }
      );
      assert.strictEqual(result.exitCode, 143);
      assert.strictEqual(result.report?.results[0]?.status, 'cancelled');
      assert.strictEqual(result.report?.verdict, 'violation');
      assert.strictEqual(
        fs.existsSync(path.join(root, '.git', 'gennady-workspace-guard.lock')),
        false
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
