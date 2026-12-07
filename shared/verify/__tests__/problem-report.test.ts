// @file: Contract tests: a non-pass Verify report always explains itself.
// @spec: CLI-VERIFY
// @consumers: VerifyCommand, operators

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LocalVerifyExecution } from '../execution/repair-loop.ts';
import type { MultistackVerifyPlan } from '../model/verify-multistack.type.ts';
import type { VerifyRunReport } from '../plugin-api.ts';
import { buildVerifyRunReport } from '../reporting/build-report.ts';
import { renderVerifyJson } from '../reporting/json-reporter.ts';
import { renderVerifyText } from '../reporting/text-reporter.ts';

const ruleSnapshot = { digest: 'sha256:rules', required: [], suggested: [], skipped: [] } as const;

function planning(): MultistackVerifyPlan {
  return {
    scope: { mode: 'all', files: [] },
    detections: [],
    stacks: [],
    composed: {
      presets: [],
      provenance: new Map<string, string>(),
      waivers: [],
      policies: [],
      sddMapping: {},
      sddMappingProvenance: new Map<string, string>(),
    },
    plan: { phase: 'code', trust: { level: 'local-runner', source: 'fixture' }, steps: [] },
    readiness: { status: 'READY', entries: [] },
  };
}

function report(problem?: VerifyRunReport['problem']): VerifyRunReport {
  return {
    context: {
      request: { root: '/repo', phase: 'code', scope: { mode: 'all', files: [] } },
      plugins: ['acme'],
      frameworks: [],
      headSha: '0123456789abcdef',
      rules: ruleSnapshot,
    },
    readiness: { status: 'READY', entries: [] },
    plan: { phase: 'code', trust: { level: 'local-runner', source: 'fixture' }, steps: [] },
    results: [],
    mutations: [],
    evidence: [],
    rules: ruleSnapshot,
    ...(problem === undefined ? {} : { problem }),
    verdict: 'violation',
  };
}

describe('dominant verify problem', () => {
  it('renders the problem code and message in the human report', () => {
    const text = renderVerifyText(
      report({
        code: 'VERIFY_WORKSPACE_STALE_LOCK',
        message: 'stale lock at /repo/.git/x; remove it explicitly',
      }),
      '/repo'
    );
    assert.match(text, /problem:\n {2}VERIFY_WORKSPACE_STALE_LOCK/);
    assert.match(text, /remove it explicitly/);
    assert.match(text, /\.\/\.git\/x/);
    assert.match(text, /VERDICT VIOLATION/);
  });

  it('carries the problem into the machine-readable projection', () => {
    const json = JSON.parse(
      renderVerifyJson(
        report({
          code: 'VERIFY_WORKSPACE_LOCKED',
          message: 'held by /repo/x',
          stepId: 'acme:check',
        }),
        '/repo'
      )
    ) as { problem?: { code?: string; message?: string; stepId?: string } };
    assert.equal(json.problem?.code, 'VERIFY_WORKSPACE_LOCKED');
    assert.equal(json.problem?.message, 'held by ./x');
    assert.equal(json.problem?.stepId, 'acme:check');
  });

  it('projects the execution problem into the built terminal report', () => {
    const execution: LocalVerifyExecution = {
      verdict: 'blocked',
      results: [],
      mutations: [],
      evidence: [],
      problem: {
        code: 'VERIFY_WORKSPACE_STALE_LOCK',
        message: 'staged candidate changed after capture',
      },
    };
    const built = buildVerifyRunReport({
      root: '/repo',
      phase: 'code',
      headSha: '0123456789abcdef',
      planning: planning(),
      execution,
    });
    assert.equal(built.verdict, 'blocked');
    assert.equal(built.problem?.code, 'VERIFY_WORKSPACE_STALE_LOCK');
    assert.match(renderVerifyText(built, '/repo'), /problem:\n {2}VERIFY_WORKSPACE_STALE_LOCK/);
  });

  it('keeps plan-only reports free of a phantom problem', () => {
    const text = renderVerifyText(report(), '/repo', true);
    assert.doesNotMatch(text, /^problem:/m);
    assert.match(text, /PLAN READY/);
  });

  it('keeps the problem on a violation report in text and JSON', () => {
    const execution: LocalVerifyExecution = {
      verdict: 'violation',
      results: [],
      mutations: [],
      evidence: [],
      problem: {
        code: 'VERIFY_WORKSPACE_STALE_LOCK',
        message: 'stale lock at /repo/.git/x; rm -f it explicitly',
      },
    };
    const built = buildVerifyRunReport({
      root: '/repo',
      phase: 'code',
      headSha: '0123456789abcdef',
      planning: planning(),
      execution,
    });
    assert.equal(built.verdict, 'violation');
    const text = renderVerifyText(built, '/repo');
    assert.match(text, /problem:\n {2}VERIFY_WORKSPACE_STALE_LOCK/);
    assert.match(text, /rm -f it explicitly/);
    assert.match(text, /VERDICT VIOLATION/);
    const json = JSON.parse(renderVerifyJson(built, '/repo')) as {
      verdict?: string;
      problem?: { code?: string; message?: string };
    };
    assert.equal(json.verdict, 'violation');
    assert.equal(json.problem?.code, 'VERIFY_WORKSPACE_STALE_LOCK');
    assert.equal(json.problem?.message, 'stale lock at ./.git/x; rm -f it explicitly');
  });
  it('explains a plan-only BLOCKED verdict with the blocking readiness requirements', () => {
    const blockedPlanning = {
      ...planning(),
      readiness: {
        status: 'BLOCKED',
        entries: [
          {
            plugin: 'rust',
            phase: 'code',
            requirementId: 'rust:tool:cargo:check',
            status: 'BLOCKED',
            message: 'cargo is not installed',
            blocking: true,
          },
        ],
      },
    } as unknown as MultistackVerifyPlan;
    const built = buildVerifyRunReport({
      root: '/repo',
      phase: 'code',
      headSha: '0123456789abcdef',
      planning: blockedPlanning,
    });
    assert.equal(built.verdict, 'blocked');
    assert.equal(built.problem?.code, 'VERIFY_READINESS_BLOCKED');
    assert.match(built.problem?.message ?? '', /rust:tool:cargo:check/);
    assert.match(built.problem?.message ?? '', /cargo is not installed/);
    const json = JSON.parse(renderVerifyJson(built, '/repo')) as {
      verdict?: string;
      problem?: { code?: string };
    };
    assert.equal(json.verdict, 'blocked');
    assert.equal(json.problem?.code, 'VERIFY_READINESS_BLOCKED');
    const text = renderVerifyText(built, '/repo');
    assert.match(text, /problem:\n {2}VERIFY_READINESS_BLOCKED/);
  });
});
