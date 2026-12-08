// @file: Deterministic tests for the project-owned known tool-gap registry and audit classification.
// @spec: SHARED
// @consumers: N/A (test file)

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  classifyToolGapAuditVerdict,
  isGateRiskVerdict,
  readToolGapRegistry,
  TOOL_GAP_REGISTRY_FILE,
  type KnownToolGap,
} from '../tool-gap.ts';

const open: KnownToolGap = {
  id: 'N6',
  title: 'reverse inventory has no Rust adapter',
  status: 'open',
  tracking: 'gennady#137',
};

describe('known tool-gap registry', () => {
  let dir: string;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'gennady-tool-gaps-'));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const write = (value: unknown): void =>
    writeFileSync(join(dir, TOOL_GAP_REGISTRY_FILE), JSON.stringify(value), 'utf8');

  it('treats an absent registry as an empty declaration', () => {
    rmSync(join(dir, TOOL_GAP_REGISTRY_FILE), { force: true });
    const result = readToolGapRegistry(dir);
    assert.deepEqual(result, { ok: true, gaps: [], present: false });
  });

  it('reads and validates declared gaps', () => {
    write({ version: 1, gaps: [open] });
    const result = readToolGapRegistry(dir);
    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.present, true);
      assert.deepEqual(result.gaps, [open]);
    }
  });

  it('fails closed on malformed or incomplete declarations', () => {
    for (const value of [
      '{ not json',
      { version: 2, gaps: [] },
      { version: 1, gaps: 'nope' },
      { version: 1, gaps: [{ id: 'N6', title: 'x', status: 'open' }] },
      { version: 1, gaps: [{ ...open, status: 'unknown' }] },
      { version: 1, gaps: [open, open] },
    ]) {
      if (typeof value === 'string') writeFileSync(join(dir, TOOL_GAP_REGISTRY_FILE), value);
      else write(value);
      assert.equal(readToolGapRegistry(dir).ok, false);
    }
  });
});

describe('audit verdict classification against known tool-gaps', () => {
  it('recognises only exact gate-risk prefixes', () => {
    for (const verdict of ['PASS_RISK', 'PASS_RISK [tool-gap: N6]', 'ENVIRONMENT_GATE_UNAVAILABLE'])
      assert.equal(isGateRiskVerdict(verdict), true, verdict);
    for (const verdict of ['PASS', 'PASS [tool-gap: N6]', 'FAIL', 'PASS_WITH_ACKNOWLEDGED_RISKS'])
      assert.equal(isGateRiskVerdict(verdict), false, verdict);
  });

  it('normalizes a registered open gap in gate-risk AND clean PASS verdicts', () => {
    for (const verdict of [
      'PASS_RISK [tool-gap: N6]',
      'ENVIRONMENT_GATE_UNAVAILABLE [tool-gap: N6]',
      'PASS [tool-gap: N6]',
      'PASS_RISK tool-gap: N6',
    ]) {
      const classification = classifyToolGapAuditVerdict(verdict, [open]);
      assert.equal(classification.kind, 'known', verdict);
      if (classification.kind === 'known') {
        assert.equal(classification.normalizedVerdict, 'PASS [tool-gap: N6]');
        assert.equal(classification.gap.tracking, 'gennady#137');
      }
    }
  });

  it('validates the marker in a clean PASS, not only in gate-risk verdicts (fail-open regression)', () => {
    // A1/A2: PASS [tool-gap: <unknown>] and PASS [tool-gap: <resolved>] must never pass silently.
    assert.deepEqual(classifyToolGapAuditVerdict('PASS [tool-gap: N9]', [open]), {
      kind: 'unknown',
      gapId: 'N9',
    });
    assert.deepEqual(
      classifyToolGapAuditVerdict('PASS [tool-gap: N6]', [{ ...open, status: 'resolved' }]),
      { kind: 'resolved', gapId: 'N6' }
    );
  });

  it('fails closed on a malformed marker or an invalid marker context', () => {
    for (const verdict of [
      'PASS [tool-gap: not a valid id]',
      'PASS_RISK [tool-gap: ]',
      'PASS_RISK tool-gap:',
      'PASS tool-gap: N6 and more words',
      'PASS [tool-gap : N6]',
      'PASS [toolgap: N6]',
      'PASS [tool_gap: N6]',
      'PASS [tool-gap\t: N6]',
      'PASS [tool gap: N6]',
    ]) {
      const classification = classifyToolGapAuditVerdict(verdict, [open]);
      assert.ok(
        classification.kind === 'malformed' || classification.kind === 'residual-risk',
        `${verdict} => ${classification.kind}`
      );
    }
    const fail = classifyToolGapAuditVerdict('FAIL [tool-gap: N6]', [open]);
    assert.equal(fail.kind, 'invalid-context');
  });

  it('never drops residual risk beyond a known gap', () => {
    for (const verdict of [
      'PASS_RISK [tool-gap: N6] also unreachable test runner',
      'ENVIRONMENT_GATE_UNAVAILABLE [tool-gap: N6]; network still down',
      'PASS [tool-gap: N6] with an unrelated open risk',
    ]) {
      const classification = classifyToolGapAuditVerdict(verdict, [open]);
      assert.equal(classification.kind, 'residual-risk', verdict);
      if (classification.kind === 'residual-risk')
        assert.match(classification.detail, /residual risk/);
    }
    assert.equal(
      classifyToolGapAuditVerdict('PASS_RISK [tool-gap: N6].', [open]).kind,
      'known',
      'trailing punctuation is not residual risk'
    );
  });

  it('never guesses a gap from prose or a marker-free verdict', () => {
    for (const verdict of [
      'PASS',
      'PASS_RISK reviewer accepted residual risk',
      'FAIL missing Rust adapter (known gap N6)',
      'ENVIRONMENT_GATE_UNAVAILABLE network down',
    ]) {
      assert.deepEqual(classifyToolGapAuditVerdict(verdict, [open]), { kind: 'not-tool-gap' });
    }
  });
});
