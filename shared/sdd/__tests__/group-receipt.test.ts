// @file: Unit tests for the CLI-owned group-completion receipt — derive, build, format/parse, validity, and the WARN gate.
// @spec: SHARED
// @consumers: shared/sdd/group-receipt.ts

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUP_RECEIPT_MARKER,
  GROUP_VERDICT_TOKENS,
  buildGroupReceipt,
  checkGroupReceipts,
  currentGroupReceiptVerdict,
  deriveGroupState,
  groupReceiptIssue,
  groupVerdictIssue,
  hasValidGroupReceipt,
  isGroupReceipt,
  isValidGroupVerdict,
  parseGroupReceipts,
  upsertGroupReceipt,
  type GroupMemberInput,
  type GroupReceipt,
} from '../group-receipt.ts';

const AUDIT_CODE = 'SDD_GROUP_AUDIT_MISSING';
const REVIEW_CODE = 'SDD_GROUP_REVIEW_MISSING';

/** @purpose Narrow a build result to its receipt, failing the test when the writer refused. */
function receiptOf(built: ReturnType<typeof buildGroupReceipt>): GroupReceipt {
  if (!built.ok)
    throw new Error(`expected a minted receipt; refused with: ${built.notDone.join(', ')}`);
  return built.receipt;
}

/** @purpose Count how many receipt blocks of a kind a spec carries (used in place of the private parser). */
function receiptBlockCount(spec: string, kind: 'audit' | 'review'): number {
  return spec.split(`<!--${GROUP_RECEIPT_MARKER[kind]}-->`).length - 1;
}

/** @purpose Build a minimal but structurally valid group-member ticket. */
function member(
  name: string,
  {
    done = true,
    rounds = 1,
    aware = true,
  }: { done?: boolean; rounds?: number; aware?: boolean } = {}
): GroupMemberInput {
  const status = done ? '[x] DONE' : '[ ] TODO';
  const roundBlocks = Array.from(
    { length: rounds },
    (_, i) => `### Round ${i + 1} — 2026-01-0${i + 1}, initial`
  ).join('\n');
  return {
    file: `specs/core/${name}`,
    content: [
      '<!--SECTION:META-->',
      `- **Task-ID:** CORE-${name}`,
      `- **Status:** ${status}`,
      '<!--/SECTION:META-->',
      '',
      '<!--SECTION:EXECUTION_LOG-->',
      '## Execution Log',
      roundBlocks,
      aware ? '<!--PHASE_RECEIPTS:v1-->' : '',
      '<!--/SECTION:EXECUTION_LOG-->',
    ].join('\n'),
  };
}

const SPEC_BASE = [
  '# Core spec',
  '<!--SECTION:SCOPE_TYPE-->',
  'product',
  '<!--/SECTION:SCOPE_TYPE-->',
].join('\n');

describe('deriveGroupState', () => {
  it('reports allDone and a stable signature for a complete group', () => {
    const members = [member('core.task.T2.md'), member('core.task.T1.md')];
    const derived = deriveGroupState(members);
    assert.equal(derived.allDone, true);
    assert.deepEqual(derived.members, ['core.task.T1.md', 'core.task.T2.md']); // sorted by basename
    assert.match(derived.signature, /^sha256:[0-9a-f]{64}$/);
    // Deterministic regardless of input order.
    assert.equal(deriveGroupState([...members].reverse()).signature, derived.signature);
  });

  it('lists members that are not DONE and is not complete', () => {
    const derived = deriveGroupState([
      member('core.task.T1.md'),
      member('core.task.T2.md', { done: false }),
    ]);
    assert.equal(derived.allDone, false);
    assert.deepEqual(derived.notDone, ['core.task.T2.md']);
  });

  it('changes signature when a member gains a Round (reopen signal)', () => {
    const before = deriveGroupState([member('core.task.T1.md', { rounds: 1 })]).signature;
    const after = deriveGroupState([member('core.task.T1.md', { rounds: 2 })]).signature;
    assert.notEqual(before, after);
  });

  // B2-02/C7: memberRoundCount already scopes to EXECUTION_LOG (unlike the old nextRoundNumber) —
  // a legacy `## Critic Rounds` section's own `### Round N` headings must not affect the signature.
  it('ignores a `### Round N` heading in a legacy `## Critic Rounds` section outside EXECUTION_LOG', () => {
    const withoutCritic: GroupMemberInput = {
      file: 'specs/core/core.task.T1.md',
      content: [
        '<!--SECTION:META-->',
        '- **Task-ID:** CORE-T1',
        '- **Status:** [x] DONE',
        '<!--/SECTION:META-->',
        '<!--SECTION:EXECUTION_LOG-->',
        '### Round 1 — 2026-01-01, initial',
        '<!--/SECTION:EXECUTION_LOG-->',
      ].join('\n'),
    };
    const withCritic: GroupMemberInput = {
      file: 'specs/core/core.task.T1.md',
      content: [
        '<!--SECTION:META-->',
        '- **Task-ID:** CORE-T1',
        '- **Status:** [x] DONE',
        '<!--/SECTION:META-->',
        '<!--SECTION:EXECUTION_LOG-->',
        '### Round 1 — 2026-01-01, initial',
        '<!--/SECTION:EXECUTION_LOG-->',
        '## Critic Rounds',
        '### Round 3 — 2026-01-02',
      ].join('\n'),
    };
    assert.equal(
      deriveGroupState([withoutCritic]).signature,
      deriveGroupState([withCritic]).signature
    );
  });
});

describe('buildGroupReceipt', () => {
  it('refuses unless every re-derived member is DONE', () => {
    const built = buildGroupReceipt(
      'audit',
      'specs/core/core.spec.md',
      [member('core.task.T1.md'), member('core.task.T2.md', { done: false })],
      'abc123',
      'PASS',
      '2026-06-21T10:00:00.000Z'
    );
    assert.equal(built.ok, false);
    if (!built.ok) assert.deepEqual(built.notDone, ['core.task.T2.md']);
  });

  it('mints a receipt whose signature matches the live re-derivation', () => {
    const members = [member('core.task.T1.md'), member('core.task.T2.md')];
    const built = buildGroupReceipt(
      'audit',
      'specs/core/core.spec.md',
      members,
      'abc123',
      'PASS',
      'ts'
    );
    assert.equal(built.ok, true);
    if (built.ok) {
      assert.equal(built.receipt.kind, 'audit');
      assert.equal(built.receipt.gitRef, 'abc123');
      assert.equal(built.receipt.verdict, 'PASS');
      assert.equal(built.receipt.signature, deriveGroupState(members).signature);
      assert.equal(groupReceiptIssue(built.receipt, deriveGroupState(members)), null);
    }
  });
});

describe('upsertGroupReceipt', () => {
  it('round-trips a receipt through a spec and keeps exactly one block per kind', () => {
    const members = [member('core.task.T1.md')];
    const spec1 = upsertGroupReceipt(
      SPEC_BASE,
      receiptOf(
        buildGroupReceipt('audit', 'specs/core/core.spec.md', members, 'ref1', 'PASS', 'ts1')
      )
    );
    assert.equal(receiptBlockCount(spec1, 'audit'), 1);

    // Re-recording replaces the prior audit block in place (never a second block).
    const spec2 = upsertGroupReceipt(
      spec1,
      receiptOf(
        buildGroupReceipt('audit', 'specs/core/core.spec.md', members, 'ref2', 'PASS', 'ts2')
      )
    );
    assert.equal(receiptBlockCount(spec2, 'audit'), 1);
    const audit = parseGroupReceipts(spec2, 'audit');
    assert.ok(audit.ok);
    assert.equal(audit.receipts[0]?.gitRef, 'ref2');
    const normalized = JSON.stringify(audit.receipts, null, 2);
    assert.ok(normalized.includes('"gitRef": "ref2"'));
    assert.ok(!normalized.includes('"gitRef": "ref1"'));

    // A review block coexists independently with the audit block.
    const spec3 = upsertGroupReceipt(
      spec2,
      receiptOf(
        buildGroupReceipt('review', 'specs/core/core.spec.md', members, 'ref2', 'PASS', 'ts3')
      )
    );
    assert.equal(receiptBlockCount(spec3, 'audit'), 1);
    assert.equal(receiptBlockCount(spec3, 'review'), 1);
    // The written blocks re-derive cleanly through the public checker.
    assert.deepEqual(checkGroupReceipts([{ specFile: 'x', specContent: spec3, members }]), []);
  });

  it('keeps the complete worker record on one JSON line and avoids blank-line growth', () => {
    const members = Array.from({ length: 100 }, (_, i) => member(`core.task.T${i}.md`));
    const group = 'specs/core/core.spec.md';
    const ref = 'f'.repeat(40);
    const verdict = 'PASS_RISK: оператор принял "$&"';
    const make = (kind: 'audit' | 'review') => ({
      ...receiptOf(buildGroupReceipt(kind, group, members, ref, verdict, 'now')),
      conclusion: JSON.stringify([kind, group, ref, verdict]),
    });
    const audit = make('audit');
    const review = make('review');
    const body = 'line\n'.repeat(737);
    const both = upsertGroupReceipt(upsertGroupReceipt(body, audit), review);
    assert.equal(both.split('\n').length, 750);
    for (const record of [audit, review]) {
      assert.ok(both.split('\n').includes(JSON.stringify(record)));
      assert.deepEqual(parseGroupReceipts(both, record.kind), { ok: true, receipts: [record] });
    }
    const legacy = both.replace(JSON.stringify(audit), () => JSON.stringify(audit, null, 2));
    assert.deepEqual(parseGroupReceipts(legacy, 'audit'), { ok: true, receipts: [audit] });
    assert.equal(upsertGroupReceipt(legacy, review), legacy);
    let result = legacy;
    for (let i = 0; i < 5; i++) {
      result = upsertGroupReceipt(upsertGroupReceipt(result, audit), review);
      assert.equal(result, both);
    }
  });

  it('a malformed block is treated as no valid receipt by the checker', () => {
    const members = [member('core.task.T1.md')];
    const broken = `${SPEC_BASE}\n<!--${GROUP_RECEIPT_MARKER.audit}-->\n\`\`\`json\n{ not json\n\`\`\`\n<!--/${GROUP_RECEIPT_MARKER.audit}-->\n`;
    const findings = checkGroupReceipts([{ specFile: 'x', specContent: broken, members }]);
    assert.ok(findings.some((f) => f.code === AUDIT_CODE));
  });
});

describe('hasValidGroupReceipt', () => {
  it('accepts only a current receipt re-derived against the live group', () => {
    const members = [member('core.task.T1.md')];
    const receipt = receiptOf(
      buildGroupReceipt('audit', 'specs/core/core.spec.md', members, 'ref', 'PASS', 'ts')
    );
    const spec = upsertGroupReceipt(SPEC_BASE, receipt);
    assert.equal(hasValidGroupReceipt(spec, members, 'audit'), true);
    assert.equal(
      hasValidGroupReceipt(spec, [member('core.task.T1.md', { rounds: 2 })], 'audit'),
      false
    );
    assert.equal(hasValidGroupReceipt(SPEC_BASE, members, 'audit'), false);
  });
});

describe('groupReceiptIssue — forge/stale re-derivation gate', () => {
  const members = [member('core.task.T1.md'), member('core.task.T2.md')];
  const built = buildGroupReceipt('audit', 'specs/core/core.spec.md', members, 'ref', 'PASS', 'ts');
  const receipt = receiptOf(built);

  it('accepts a real receipt against the live group', () => {
    assert.equal(groupReceiptIssue(receipt, deriveGroupState(members)), null);
  });

  it('rejects a forged member list', () => {
    const forged: GroupReceipt = { ...receipt, members: ['core.task.T9.md'] };
    assert.notEqual(groupReceiptIssue(forged, deriveGroupState(members)), null);
  });

  it('rejects a stale receipt after a member reopened (Round bumped)', () => {
    const reopened = [member('core.task.T1.md', { rounds: 2 }), member('core.task.T2.md')];
    assert.notEqual(groupReceiptIssue(receipt, deriveGroupState(reopened)), null);
  });

  it('rejects when the group is no longer complete', () => {
    const open = [member('core.task.T1.md', { done: false }), member('core.task.T2.md')];
    assert.notEqual(groupReceiptIssue(receipt, deriveGroupState(open)), null);
  });
});

describe('checkGroupReceipts — blocking gate', () => {
  const members = [member('core.task.T1.md'), member('core.task.T2.md')];
  const specFile = 'specs/core/core.spec.md';

  it('ERRORs for a complete v2 group with no receipt', () => {
    const findings = checkGroupReceipts([{ specFile, specContent: SPEC_BASE, members }]);
    const codes = findings.map((f) => f.code).sort();
    assert.deepEqual(codes, [AUDIT_CODE, REVIEW_CODE].sort());
    assert.ok(findings.every((f) => f.severity === 'error'));
    assert.ok(findings.every((f) => f.file === specFile));
  });

  it('is clean when both valid receipts are present', () => {
    let spec = SPEC_BASE;
    for (const kind of ['audit', 'review'] as const) {
      const built = buildGroupReceipt(kind, specFile, members, 'ref', 'PASS', 'ts');
      assert.ok(built.ok);
      spec = upsertGroupReceipt(spec, receiptOf(built));
    }
    assert.deepEqual(checkGroupReceipts([{ specFile, specContent: spec, members }]), []);
  });

  it('re-ERRORs after a member reopened and re-closed (stale receipt)', () => {
    let spec = SPEC_BASE;
    for (const kind of ['audit', 'review'] as const) {
      const built = buildGroupReceipt(kind, specFile, members, 'ref', 'PASS', 'ts');
      assert.ok(built.ok);
      spec = upsertGroupReceipt(spec, receiptOf(built));
    }
    // Reopened then re-closed → complete again, but Round count bumped → signature stale.
    const reclosed = [member('core.task.T1.md', { rounds: 2 }), member('core.task.T2.md')];
    const findings = checkGroupReceipts([{ specFile, specContent: spec, members: reclosed }]);
    assert.deepEqual(findings.map((f) => f.code).sort(), [AUDIT_CODE, REVIEW_CODE].sort());
  });

  it('does not fire for a non-terminal group (a member still TODO) — never per-ticket', () => {
    const inProgress = [member('core.task.T1.md'), member('core.task.T2.md', { done: false })];
    assert.deepEqual(
      checkGroupReceipts([{ specFile, specContent: SPEC_BASE, members: inProgress }]),
      []
    );
  });

  it('does not grandfather v2-named members merely because the marker is absent', () => {
    const legacy = [
      member('core.task.T1.md', { aware: false }),
      member('core.task.T2.md', { aware: false }),
    ];
    const findings = checkGroupReceipts([{ specFile, specContent: SPEC_BASE, members: legacy }]);
    assert.deepEqual(
      findings.map((finding) => finding.code).sort(),
      [AUDIT_CODE, REVIEW_CODE].sort()
    );
  });

  it('grandfathers legacy-named members without the v2 schema marker', () => {
    const legacy = [
      member('core.task-1.md', { aware: false }),
      member('core.task-2.md', { aware: false }),
    ];
    assert.deepEqual(
      checkGroupReceipts([{ specFile, specContent: SPEC_BASE, members: legacy }]),
      []
    );
  });

  // B2-16: a group where SOME but not all members carry the marker is an explicit, visible skip —
  // not silence, and not the same as "fully legacy" above.
  it('WARNs explicitly (does not silently skip) a partially-marked group', () => {
    const partial = [
      member('core.task-1.md', { aware: true }),
      member('core.task-2.md', { aware: false }),
    ];
    const findings = checkGroupReceipts([{ specFile, specContent: SPEC_BASE, members: partial }]);
    assert.deepEqual(
      findings.map((f) => f.code),
      ['SDD_GROUP_RECEIPT_PARTIALLY_MARKED']
    );
    assert.strictEqual(findings[0]?.severity, 'warn');
    assert.strictEqual(findings[0]?.file, specFile);
  });
});

describe('group verdict validation — terminal tokens only', () => {
  it('lists PASS, PASS_RISK and reopened-Round-N as the base terminal tokens', () => {
    assert.deepEqual([...GROUP_VERDICT_TOKENS], ['PASS', 'PASS_RISK', 'reopened-Round-N']);
  });

  it('accepts PASS, PASS_RISK (with optional note) and reopened-Round-N for both kinds', () => {
    for (const kind of ['audit', 'review'] as const) {
      for (const verdict of [
        'PASS',
        'PASS_RISK',
        'PASS_RISK reviewer accepted the residual risk',
        'reopened-Round-2',
        'reopened-Round-12',
      ]) {
        assert.equal(groupVerdictIssue(verdict, kind), null, `${kind}: ${verdict}`);
        assert.equal(isValidGroupVerdict(verdict, kind), true, `${kind}: ${verdict}`);
      }
    }
  });

  it('accepts the normalized known-tool-gap form only for audit', () => {
    assert.equal(groupVerdictIssue('PASS [tool-gap: N6]', 'audit'), null);
    assert.notEqual(groupVerdictIssue('PASS [tool-gap: N6]', 'review'), null);
    // Pre-normalization gate-risk + marker is NOT a stored form; sdd-log normalizes it first.
    assert.notEqual(groupVerdictIssue('PASS_RISK [tool-gap: N6]', 'audit'), null);
    assert.notEqual(
      groupVerdictIssue('ENVIRONMENT_GATE_UNAVAILABLE [tool-gap: N6]', 'audit'),
      null
    );
  });

  it('rejects FAIL and arbitrary text with a message naming the allowed tokens', () => {
    for (const verdict of [
      'FAIL',
      'FAIL [tool-gap: N6]',
      'random text',
      'PASS looks good to me',
      'reopened-Round-0',
      'ENVIRONMENT_GATE_UNAVAILABLE',
      '',
      'PASS\nPASS',
    ]) {
      const issue = groupVerdictIssue(verdict, 'audit');
      assert.notEqual(issue, null, JSON.stringify(verdict));
      assert.match(issue ?? '', /not a terminal token|single line/, verdict);
      assert.match(issue ?? '', /PASS/);
    }
  });

  it('isGroupReceipt and groupReceiptIssue reject an invalid verdict even when the shape is current', () => {
    const members = [member('core.task.T1.md')];
    const receipt = receiptOf(
      buildGroupReceipt('audit', 'specs/core/core.spec.md', members, 'ref', 'PASS', 'ts')
    );
    assert.equal(isGroupReceipt({ ...receipt, verdict: 'FAIL' }, 'audit'), false);
    assert.equal(isGroupReceipt({ ...receipt, verdict: 'random text' }, 'audit'), false);
    assert.equal(isGroupReceipt({ ...receipt, verdict: 'PASS_RISK' }, 'audit'), true);
    assert.equal(isGroupReceipt({ ...receipt, verdict: 'reopened-Round-3' }, 'audit'), true);
    const forged = { ...receipt, verdict: 'FAIL' };
    assert.match(
      groupReceiptIssue(forged, deriveGroupState(members)) ?? '',
      /not a terminal token/
    );
  });

  it('hasValidGroupReceipt / currentGroupReceiptVerdict reject a stored FAIL verdict and accept old PASS', () => {
    const members = [member('core.task.T1.md')];
    const receipt = receiptOf(
      buildGroupReceipt('audit', 'specs/core/core.spec.md', members, 'ref', 'PASS', 'ts')
    );
    const passSpec = upsertGroupReceipt(SPEC_BASE, receipt);
    assert.equal(hasValidGroupReceipt(passSpec, members, 'audit'), true);
    assert.equal(currentGroupReceiptVerdict(passSpec, members, 'audit'), 'PASS');

    const failSpec = passSpec.replace(/"verdict":\s*"PASS"/, '"verdict":"FAIL"');
    assert.equal(hasValidGroupReceipt(failSpec, members, 'audit'), false);
    assert.equal(currentGroupReceiptVerdict(failSpec, members, 'audit'), null);
    const findings = checkGroupReceipts([
      { specFile: 'specs/core/core.spec.md', specContent: failSpec, members },
    ]);
    const auditFinding = findings.find((f) => f.code === AUDIT_CODE);
    assert.ok(auditFinding);
    assert.match(auditFinding?.message ?? '', /invalid|not a terminal token/);

    const reopenedSpec = upsertGroupReceipt(
      SPEC_BASE,
      receiptOf(
        buildGroupReceipt(
          'audit',
          'specs/core/core.spec.md',
          members,
          'ref',
          'reopened-Round-2',
          'ts'
        )
      )
    );
    assert.equal(currentGroupReceiptVerdict(reopenedSpec, members, 'audit'), 'reopened-Round-2');
  });
});
