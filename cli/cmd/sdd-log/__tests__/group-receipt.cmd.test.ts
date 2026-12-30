// @file: Command tests for `sdd-log audit-receipt`/`review-receipt` — refuses a non-DONE group, writes a valid CLI-owned block.
// @spec: CLI-SDD-LOG
// @consumers: sdd-log.cmd

import { execFileSync } from 'node:child_process';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  groupReceiptShapeIssue,
  GROUP_RECEIPT_MARKER,
  type GroupReceipt,
  type GroupReceiptKind,
} from '../../../../shared/sdd/group-receipt.ts';

type LogModule = typeof import('../sdd-log.cmd.ts');

/** @purpose Extract and JSON-parse one written receipt block from a spec (the private parser is not exported). */
function readReceipt(spec: string, kind: GroupReceiptKind): GroupReceipt | null {
  const marker = GROUP_RECEIPT_MARKER[kind];
  const m = spec.match(
    new RegExp(`<!--${marker}-->\\n\`\`\`json\\n([\\s\\S]*?)\\n\`\`\`\\n<!--/${marker}-->`)
  );
  return m ? (JSON.parse(m[1] as string) as GroupReceipt) : null;
}

let mod: LogModule;
let origExit: typeof process.exit;
let origArgv: string[];
let origCwd: string;
let dir: string;
let specDir: string;

const CLOCK = new Date('2026-06-21T10:00:00.000Z');

function ticket(taskId: string, done: boolean, pendingDeviation = false): string {
  return [
    '# ticket',
    '<!--SECTION:META-->',
    `- **Task-ID:** ${taskId}`,
    `- **Status:** ${done ? '[x] DONE' : '[ ] TODO'}`,
    '<!--/SECTION:META-->',
    '',
    '<!--SECTION:EXECUTION_LOG-->',
    '## Execution Log',
    '### Round 1 — 2026-01-01, initial',
    '<!--PHASE_RECEIPTS:v1-->',
    '<!--/SECTION:EXECUTION_LOG-->',
    ...(pendingDeviation
      ? [
          '<!--SECTION:DECISION_LOG-->',
          `${taskId.split('-')[0]}-DL-1 2026-09-22 — retry cap 3 (почему: bounded) [verdict: pending-operator]`,
          '<!--/SECTION:DECISION_LOG-->',
        ]
      : []),
    '',
  ].join('\n');
}

const SPEC = [
  '# Core spec',
  '<!--SECTION:SPEC_ID-->',
  'CORE',
  '<!--/SECTION:SPEC_ID-->',
  '<!--SECTION:SCOPE_TYPE-->',
  'product',
  '<!--/SECTION:SCOPE_TYPE-->',
  '',
].join('\n');

function writeGroup(t1Done: boolean, t2Done: boolean): void {
  writeFileSync(join(specDir, 'core.spec.md'), SPEC, 'utf-8');
  writeFileSync(join(specDir, 'core.task.CORE-a.md'), ticket('CORE-a', t1Done), 'utf-8');
  writeFileSync(join(specDir, 'core.task.CORE-b.md'), ticket('CORE-b', t2Done), 'utf-8');
}

function argv(...rest: string[]): string[] {
  return ['node', 'gennady', 'sdd-log', ...rest];
}

describe('sdd-log group-completion receipt', () => {
  before(async () => {
    origExit = process.exit;
    origArgv = process.argv;
    origCwd = process.cwd();
    process.exit = ((_code?: number) => undefined) as typeof process.exit;
    process.argv = ['node', 'gennady', 'sdd-log'];
    dir = mkdtempSync(join(tmpdir(), 'sdd-log-group-'));
    specDir = join(dir, 'specs', 'core');
    mkdirSync(specDir, { recursive: true });
    process.chdir(dir);
    mod = await import('../sdd-log.cmd.ts');
  });

  beforeEach(() => {
    process.chdir(dir);
  });

  after(() => {
    process.exit = origExit;
    process.argv = origArgv;
    process.chdir(origCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it('preserves an independent risk verdict and rejects altered or stale conclusions', async () => {
    writeGroup(true, true);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
    const config = join(dir, 'gennady.yaml');
    const file = '.claude/tmp/conclusion.json';
    mkdirSync(join(dir, '.claude/tmp'), { recursive: true });
    const record = (...a: string[]) =>
      mod.run(argv('specs/core/core.task.CORE-a.md', 'audit-receipt', ...a), CLOCK, dir);
    try {
      git('init', '-q');
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        'commit',
        '--allow-empty',
        '-qm',
        'base'
      );
      const head = git('rev-parse', 'HEAD');
      writeFileSync(config, 'delivery:\n  receiptSources: true\n');
      assert.equal((await record('PASS')).ok, false);
      const group = 'specs/core/core.spec.md';
      for (const data of [
        ['review', group, head],
        ['audit', group, 'wrong'],
        ['audit', 'other', head],
      ]) {
        writeFileSync(join(dir, file), JSON.stringify([...data, 'PASS']));
        assert.equal((await record('--content-file', file)).ok, false);
      }
      const conclusion = JSON.stringify(['audit', group, head, 'PASS_RISK']);
      writeFileSync(join(dir, file), conclusion);
      assert.equal((await record('PASS', '--content-file', file)).ok, false);
      const result = await record('--content-file', file);
      assert.equal(result.ok, true, JSON.stringify(result));
      const receipt = readReceipt(readFileSync(join(dir, group), 'utf8'), 'audit')!;
      assert.equal(receipt.verdict, 'PASS_RISK');
      assert.equal(receipt.conclusion, conclusion);
      assert.throws(() => readFileSync(join(dir, file)), /ENOENT/);
      assert.match(
        groupReceiptShapeIssue({ ...receipt, verdict: 'PASS' }, 'audit') ?? '',
        /differs/
      );
    } finally {
      rmSync(join(dir, '.git'), { recursive: true, force: true });
      rmSync(config, { force: true });
    }
  });

  it('refuses when a group member is not DONE and leaves the spec byte-identical', async () => {
    writeGroup(true, false);
    const before = readFileSync(join(specDir, 'core.spec.md'), 'utf-8');
    const outcome = await mod.run(
      argv('specs/core/core.task.CORE-a.md', 'audit-receipt', 'PASS'),
      CLOCK,
      dir
    );
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.code, 'ERR_CLI_SDD_LOG_GROUP_RECEIPT_STATE');
      assert.match(outcome.message, /CORE-b\.md/);
    }
    assert.equal(readFileSync(join(specDir, 'core.spec.md'), 'utf-8'), before);
  });

  it('writes a valid, re-derivable audit receipt on the owning spec when every member is DONE', async () => {
    writeGroup(true, true);
    const outcome = await mod.run(
      argv('specs/core/core.task.CORE-a.md', 'audit-receipt', 'PASS'),
      CLOCK,
      dir
    );
    assert.equal(outcome.ok, true);
    const spec = readFileSync(join(specDir, 'core.spec.md'), 'utf-8');
    const receipt = readReceipt(spec, 'audit');
    assert.ok(receipt);
    assert.equal(receipt?.kind, 'audit');
    assert.equal(receipt?.verdict, 'PASS');
    assert.deepEqual(receipt?.members, ['core.task.CORE-a.md', 'core.task.CORE-b.md']);
    assert.equal(receipt?.ts, CLOCK.toISOString());
  });

  it('V14-2c records real audit evidence before final pending-operator review', async () => {
    writeGroup(true, true);
    const member = join(specDir, 'core.task.CORE-a.md');
    writeFileSync(member, ticket('CORE-a', true, true).replace('CORE-DL-1', 'CORE-DL-0'), 'utf8');
    const outcome = await mod.run(argv('CORE-a', 'audit-receipt', 'PASS'), CLOCK, dir);
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
    assert.equal(
      readReceipt(readFileSync(join(specDir, 'core.spec.md'), 'utf8'), 'audit')?.verdict,
      'PASS'
    );
  });

  it('resolves the group from a bare Task-ID and records the review receipt independently', async () => {
    writeGroup(true, true);
    const audit = await mod.run(argv('CORE-a', 'audit-receipt', 'PASS'), CLOCK, dir);
    assert.equal(audit.ok, true);
    const review = await mod.run(argv('CORE-b', 'review-receipt', 'PASS'), CLOCK, dir);
    assert.equal(review.ok, true);
    const spec = readFileSync(join(specDir, 'core.spec.md'), 'utf-8');
    assert.equal(readReceipt(spec, 'audit')?.verdict, 'PASS');
    assert.equal(readReceipt(spec, 'review')?.verdict, 'PASS');
  });

  it('rejects an empty verdict', async () => {
    writeGroup(true, true);
    const outcome = await mod.run(argv('CORE-a', 'audit-receipt'), CLOCK, dir);
    assert.equal(outcome.ok, false);
  });

  describe('P5 known tool-gap must not ask the operator to sign the risk', () => {
    function writeRegistry(gaps: unknown[], version: unknown = 1): void {
      writeFileSync(
        join(dir, 'gennady.tool-gaps.json'),
        JSON.stringify({ version, gaps }),
        'utf-8'
      );
    }

    it('a registered open gap normalizes PASS_RISK to an explicit PASS link and never asks the operator', async () => {
      writeGroup(true, true);
      writeRegistry([
        {
          id: 'N6',
          title: 'reverse inventory has no Rust adapter',
          status: 'open',
          tracking: 'gennady#137',
        },
      ]);
      const outcome = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS_RISK [tool-gap: N6]'),
        CLOCK,
        dir
      );
      assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
      if (!outcome.ok) return;
      assert.match(outcome.text, /operator signature not required/);
      assert.match(outcome.text, /tracking: gennady#137/);
      assert.match(outcome.text, /tool-gap: N6 \(known, open\)/);
      const receipt = readReceipt(readFileSync(join(specDir, 'core.spec.md'), 'utf8'), 'audit');
      assert.equal(receipt?.verdict, 'PASS [tool-gap: N6]');
      assert.doesNotMatch(receipt?.verdict ?? '', /PASS_RISK/);
    });

    it('an ENVIRONMENT_GATE_UNAVAILABLE verdict from a registered gap also becomes PASS', async () => {
      writeGroup(true, true);
      writeRegistry([
        {
          id: 'N6',
          title: 'reverse inventory has no Rust adapter',
          status: 'tracked',
          tracking: 'gennady#137',
        },
      ]);
      const outcome = await mod.run(
        argv('CORE-a', 'audit-receipt', 'ENVIRONMENT_GATE_UNAVAILABLE [tool-gap: N6]'),
        CLOCK,
        dir
      );
      assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
      assert.equal(
        readReceipt(readFileSync(join(specDir, 'core.spec.md'), 'utf8'), 'audit')?.verdict,
        'PASS [tool-gap: N6]'
      );
    });

    it('an unregistered gap id stays an operator decision and writes nothing', async () => {
      writeGroup(true, true);
      writeRegistry([]);
      const specFile = join(specDir, 'core.spec.md');
      const before = readFileSync(specFile, 'utf8');
      const outcome = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS_RISK [tool-gap: N9]'),
        CLOCK,
        dir
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) {
        assert.match(outcome.message, /does not register it/);
        assert.match(outcome.message, /operator decision/);
      }
      assert.equal(readFileSync(specFile, 'utf8'), before);
    });

    it('a resolved gap cannot excuse a red gate and a malformed registry fails closed', async () => {
      writeGroup(true, true);
      writeRegistry([
        {
          id: 'N6',
          title: 'reverse inventory has no Rust adapter',
          status: 'resolved',
          tracking: 'gennady#137',
        },
      ]);
      const resolved = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS_RISK [tool-gap: N6]'),
        CLOCK,
        dir
      );
      assert.equal(resolved.ok, false);
      if (!resolved.ok) assert.match(resolved.message, /marks it resolved/);
      writeFileSync(join(dir, 'gennady.tool-gaps.json'), '{ not json', 'utf-8');
      const malformed = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS_RISK [tool-gap: N6]'),
        CLOCK,
        dir
      );
      assert.equal(malformed.ok, false);
      if (!malformed.ok) assert.match(malformed.message, /not valid JSON/);
    });

    it('A1/A2: PASS [tool-gap: <unknown|resolved>] is validated, not written as a silent PASS', async () => {
      writeGroup(true, true);
      const specFile = join(specDir, 'core.spec.md');
      writeRegistry([]);
      const before = readFileSync(specFile, 'utf8');
      const unknown = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS [tool-gap: N9]'),
        CLOCK,
        dir
      );
      assert.equal(unknown.ok, false);
      if (!unknown.ok) assert.match(unknown.message, /does not register it/);
      assert.equal(readFileSync(specFile, 'utf8'), before);
      writeRegistry([
        {
          id: 'N6',
          title: 'reverse inventory has no Rust adapter',
          status: 'resolved',
          tracking: 'gennady#137',
        },
      ]);
      const resolved = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS [tool-gap: N6]'),
        CLOCK,
        dir
      );
      assert.equal(resolved.ok, false);
      if (!resolved.ok) assert.match(resolved.message, /marks it resolved/);
      assert.equal(readFileSync(specFile, 'utf8'), before);
    });

    it('PASS [tool-gap: <open>] from the audit directive records PASS plus the tracking link', async () => {
      writeGroup(true, true);
      writeRegistry([
        {
          id: 'N6',
          title: 'reverse inventory has no Rust adapter',
          status: 'open',
          tracking: 'gennady#137',
        },
      ]);
      const outcome = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS [tool-gap: N6]'),
        CLOCK,
        dir
      );
      assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
      if (outcome.ok) {
        assert.match(outcome.text, /operator signature not required/);
        assert.match(outcome.text, /tracking: gennady#137/);
      }
      assert.equal(
        readReceipt(readFileSync(join(specDir, 'core.spec.md'), 'utf8'), 'audit')?.verdict,
        'PASS [tool-gap: N6]'
      );
    });

    it('review-receipt cannot persist a tool-gap marker (audit-only); malformed shapes are rejected too', async () => {
      writeGroup(true, true);
      writeRegistry([]);
      const specFile = join(specDir, 'core.spec.md');
      const before = readFileSync(specFile, 'utf8');
      for (const verdict of [
        'PASS [tool-gap: N9]',
        'PASS_RISK [tool-gap: N6]',
        'PASS [toolgap: N6]',
        'PASS [tool-gap : N6]',
      ]) {
        const outcome = await mod.run(argv('CORE-b', 'review-receipt', verdict), CLOCK, dir);
        assert.equal(outcome.ok, false, verdict);
        if (!outcome.ok) assert.match(outcome.message, /audit-receipt/);
        assert.equal(readFileSync(specFile, 'utf8'), before);
      }
      const clean = await mod.run(argv('CORE-b', 'review-receipt', 'PASS'), CLOCK, dir);
      assert.equal(clean.ok, true, clean.ok ? '' : clean.message);
    });

    it('a clean PASS without a tool-gap marker is not blocked by a malformed registry', async () => {
      writeGroup(true, true);
      writeFileSync(join(dir, 'gennady.tool-gaps.json'), '{ not json', 'utf-8');
      const outcome = await mod.run(argv('CORE-a', 'audit-receipt', 'PASS'), CLOCK, dir);
      assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
      assert.equal(
        readReceipt(readFileSync(join(specDir, 'core.spec.md'), 'utf8'), 'audit')?.verdict,
        'PASS'
      );
    });

    it('refuses to normalize a known gap when residual acknowledged risk would be dropped', async () => {
      writeGroup(true, true);
      writeRegistry([
        {
          id: 'N6',
          title: 'reverse inventory has no Rust adapter',
          status: 'open',
          tracking: 'gennady#137',
        },
      ]);
      const specFile = join(specDir, 'core.spec.md');
      const before = readFileSync(specFile, 'utf8');
      for (const verdict of [
        'PASS_RISK [tool-gap: N6] also unreachable test runner',
        'ENVIRONMENT_GATE_UNAVAILABLE [tool-gap: N6] network still down',
      ]) {
        const outcome = await mod.run(argv('CORE-a', 'audit-receipt', verdict), CLOCK, dir);
        assert.equal(outcome.ok, false, verdict);
        if (!outcome.ok) assert.match(outcome.message, /residual risk/);
        assert.equal(readFileSync(specFile, 'utf8'), before);
      }
    });

    it('a PASS_RISK without a tool-gap marker is still recorded as the operator-acknowledged risk', async () => {
      writeGroup(true, true);
      writeRegistry([]);
      const outcome = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS_RISK reviewer accepted the residual risk'),
        CLOCK,
        dir
      );
      assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
      assert.equal(
        readReceipt(readFileSync(join(specDir, 'core.spec.md'), 'utf8'), 'audit')?.verdict,
        'PASS_RISK reviewer accepted the residual risk'
      );
    });
  });

  describe('terminal verdict token validation', () => {
    it('rejects FAIL and arbitrary prose for both receipt kinds without touching the spec', async () => {
      writeGroup(true, true);
      const specFile = join(specDir, 'core.spec.md');
      const before = readFileSync(specFile, 'utf8');
      for (const [id, mode] of [
        ['CORE-a', 'audit-receipt'],
        ['CORE-b', 'review-receipt'],
      ] as const) {
        for (const verdict of ['FAIL', 'random text', 'PASS looks good to me']) {
          const outcome = await mod.run(argv(id, mode, verdict), CLOCK, dir);
          assert.equal(outcome.ok, false, `${mode}: ${verdict}`);
          if (!outcome.ok) {
            assert.equal(outcome.code, 'ERR_CLI_SDD_LOG_BAD_INVOCATION');
            assert.match(outcome.message, /PASS \| PASS_RISK/);
            assert.match(outcome.message, /reopened-Round-N/);
          }
          assert.equal(readFileSync(specFile, 'utf8'), before, `${mode}: ${verdict}`);
        }
      }
    });

    it('accepts reopened-Round-N for audit and review receipts and stores it verbatim', async () => {
      writeGroup(true, true);
      const audit = await mod.run(argv('CORE-a', 'audit-receipt', 'reopened-Round-2'), CLOCK, dir);
      assert.equal(audit.ok, true, audit.ok ? '' : audit.message);
      const review = await mod.run(
        argv('CORE-b', 'review-receipt', 'reopened-Round-3'),
        CLOCK,
        dir
      );
      assert.equal(review.ok, true, review.ok ? '' : review.message);
      const spec = readFileSync(join(specDir, 'core.spec.md'), 'utf8');
      assert.equal(readReceipt(spec, 'audit')?.verdict, 'reopened-Round-2');
      assert.equal(readReceipt(spec, 'review')?.verdict, 'reopened-Round-3');
    });

    it('accepts PASS_RISK with a one-line note for audit and review (operator-acknowledged risks)', async () => {
      writeGroup(true, true);
      const audit = await mod.run(
        argv('CORE-a', 'audit-receipt', 'PASS_RISK 2 MAJOR findings accepted in CORE-DL-4'),
        CLOCK,
        dir
      );
      assert.equal(audit.ok, true, audit.ok ? '' : audit.message);
      const review = await mod.run(
        argv('CORE-b', 'review-receipt', 'PASS_RISK accepted in CORE-DL-5'),
        CLOCK,
        dir
      );
      assert.equal(review.ok, true, review.ok ? '' : review.message);
      const spec = readFileSync(join(specDir, 'core.spec.md'), 'utf8');
      assert.equal(
        receiptOfKind(spec, 'audit'),
        'PASS_RISK 2 MAJOR findings accepted in CORE-DL-4'
      );
      assert.equal(receiptOfKind(spec, 'review'), 'PASS_RISK accepted in CORE-DL-5');
    });

    function receiptOfKind(spec: string, kind: GroupReceiptKind): string | undefined {
      return readReceipt(spec, kind)?.verdict;
    }
  });
});
