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
  it('normalizes a gate-risk verdict from a registered open gap to an explicit PASS link', () => {
    for (const verdict of [
      'PASS_RISK [tool-gap: N6]',
      'ENVIRONMENT_GATE_UNAVAILABLE [tool-gap: N6]',
      'PASS_RISK tool-gap: N6: reverse inventory missing',
    ]) {
      const classification = classifyToolGapAuditVerdict(verdict, [open]);
      assert.equal(classification.kind, 'known', verdict);
      if (classification.kind === 'known') {
        assert.equal(classification.normalizedVerdict, 'PASS [tool-gap: N6]');
        assert.equal(classification.gap.tracking, 'gennady#137');
      }
    }
  });

  it('keeps an unregistered or already-resolved id in the operator decision path', () => {
    assert.deepEqual(classifyToolGapAuditVerdict('PASS_RISK [tool-gap: N9]', [open]), {
      kind: 'unknown',
      gapId: 'N9',
    });
    assert.deepEqual(
      classifyToolGapAuditVerdict('PASS_RISK [tool-gap: N6]', [{ ...open, status: 'resolved' }]),
      { kind: 'resolved', gapId: 'N6' }
    );
  });

  it('never guesses a gap from prose or from a non-risk verdict', () => {
    for (const verdict of [
      'PASS',
      'FAIL missing Rust adapter (known gap N6)',
      'PASS_RISK reviewer accepted residual risk',
      'PASS_RISK [tool-gap: not a valid id]',
    ]) {
      assert.deepEqual(classifyToolGapAuditVerdict(verdict, [open]), { kind: 'not-tool-gap' });
    }
  });
});
