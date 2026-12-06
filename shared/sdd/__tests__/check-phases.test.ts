// @file: Unit tests for the per-ticket phase-graph + exec-log completeness checks in checkTicket.
// @spec: SHARED
// @consumers: check

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkTicket } from '../check.ts';
import { parseMetaInfo } from '../ticket.ts';
import {
  formatPhaseReceipt,
  phaseReceiptPlanState,
  type PhaseReceipt,
  type PhaseReceiptPlan,
} from '../phase-receipt.ts';

/** Build a minimal ticket: META(status) + a Phases Overview + the named phase sections + EXECUTION_LOG. */
function ticket(opts: {
  status?: string;
  rows: Array<{ id: string; deps?: string; status?: string }>;
  sections: string[];
  receiptAware?: boolean;
  executionLog?: string;
}): string {
  const overview = [
    '| id | kind | deps | status |',
    '|----|------|------|--------|',
    ...opts.rows.map((r) => `| ${r.id} | impl | ${r.deps ?? '—'} | ${r.status ?? '[ ]'} |`),
  ].join('\n');
  const phaseSections = opts.sections
    .map(
      (id) =>
        `<!--SECTION:PHASE_${id}-->\n### ${id}\n- **Objective:** do ${id}\n<!--/SECTION:PHASE_${id}-->`
    )
    .join('\n\n');
  return [
    '<!--SECTION:META-->',
    '## 1. Meta',
    '- **Task-ID:** `cli-foo`',
    `- **Status:** ${opts.status ?? '[ ] TODO'}`,
    '<!--/SECTION:META-->',
    '',
    '<!--SECTION:PHASES_OVERVIEW-->',
    '## 2. Phases Overview',
    overview,
    '<!--/SECTION:PHASES_OVERVIEW-->',
    '',
    phaseSections,
    '',
    ...(opts.receiptAware ? ['<!--PHASE_RECEIPTS:v1-->', ''] : []),
    '<!--SECTION:EXECUTION_LOG-->',
    '## Execution Log',
    opts.executionLog ?? '',
    '<!--/SECTION:EXECUTION_LOG-->',
  ].join('\n');
}

const codes = (file: string, content: string): string[] =>
  checkTicket(file, content).map((f) => f.code);

describe('checkTicket — phase graph + exec-log completeness', () => {
  it('clean ticket → no phase findings', () => {
    const c = codes(
      't.md',
      ticket({ rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }], sections: ['P1', 'P2'] })
    );
    assert.ok(
      !c.some((x) => x.startsWith('SDD_PHASE') || x === 'SDD_DONE_PHASE_UNCHECKED'),
      c.join(',')
    );
  });

  it('flags a phase dep that names an unknown phase', () => {
    const c = codes(
      't.md',
      ticket({ rows: [{ id: 'P1' }, { id: 'P2', deps: 'P9' }], sections: ['P1', 'P2'] })
    );
    assert.ok(c.includes('SDD_PHASE_DEP_UNRESOLVED'));
  });

  it('keeps inter-ticket dependencies in META while the phase graph uses only local phases', () => {
    const content = ticket({
      rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
      sections: ['P1', 'P2'],
    }).replace(
      '- **Status:** [ ] TODO',
      '- **Dependencies:** EXT-contract, EXT-runtime\n- **Status:** [ ] TODO'
    );

    assert.deepStrictEqual(parseMetaInfo(content).dependencies, ['EXT-contract', 'EXT-runtime']);
    assert.ok(!codes('t.md', content).includes('SDD_PHASE_DEP_UNRESOLVED'));
  });

  it('flags a cycle in phase deps', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [
          { id: 'P1', deps: 'P2' },
          { id: 'P2', deps: 'P1' },
        ],
        sections: ['P1', 'P2'],
      })
    );
    assert.ok(c.includes('SDD_PHASE_DAG_CYCLE'));
  });

  it('flags an overview phase with no PHASE section', () => {
    const c = codes(
      't.md',
      ticket({ rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }], sections: ['P1'] })
    );
    assert.ok(c.includes('SDD_PHASE_SECTION_MISSING'));
  });

  it('flags a PHASE section with no overview row', () => {
    const c = codes('t.md', ticket({ rows: [{ id: 'P1' }], sections: ['P1', 'P3'] }));
    assert.ok(c.includes('SDD_PHASE_SECTION_ORPHAN'));
  });

  it('flags a DONE ticket with an unchecked phase', () => {
    const c = codes(
      't.md',
      ticket({
        status: '[x] DONE',
        rows: [
          { id: 'P1', status: '[x]' },
          { id: 'P2', deps: 'P1', status: '[ ]' },
        ],
        sections: ['P1', 'P2'],
      })
    );
    assert.ok(c.includes('SDD_DONE_PHASE_UNCHECKED'));
  });

  it('accepts exactly one Round 1 block per overview phase and ignores later rounds and fenced headings', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-02, initial',
          '#### P1',
          '```markdown',
          '#### P9',
          '```',
          '#### P2',
          '#### Round close',
          '### Round 2 — 2026-09-03, fix',
          '#### P1 — re-run: fix F-1',
        ].join('\n'),
      })
    );
    assert.ok(!c.some((code) => code.startsWith('SDD_EXECUTION_LOG_')), c.join(','));
  });

  it('flags a Round 1 phase block missing from the overview plan', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        receiptAware: true,
        executionLog: '### Round 1 — 2026-09-02, initial\n#### P1',
      })
    );
    assert.ok(c.includes('SDD_EXECUTION_LOG_PHASE_MISSING'));
  });

  it('flags duplicate and orphan Round 1 phase blocks', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-02, initial',
          '#### P1',
          '#### P1 — re-run: retry',
          '#### P2',
          '#### P3',
        ].join('\n'),
      })
    );
    assert.ok(c.includes('SDD_EXECUTION_LOG_PHASE_DUPLICATE'));
    assert.ok(c.includes('SDD_EXECUTION_LOG_PHASE_ORPHAN'));
  });

  // Reopen rule (N11): phase PRESENCE is a union over every Round — a reopened ticket legitimately
  // adds new PhaseIDs (P4/P5) in its later Round, so Overview completeness must not read Round 1
  // alone. Structural duplicate/orphan checks, in contrast, read only the CURRENT (last) Round:
  // earlier Rounds are the append-only audit trail, and a narrow fix Round may re-run one phase.
  it('does not flag a missing round when the sole round is not literally numbered 1', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        receiptAware: true,
        executionLog: '### Round 2 — 2026-09-03, fix\n#### P1',
      })
    );
    assert.ok(!c.includes('SDD_EXECUTION_LOG_ROUND_MISSING'), c.join(','));
  });

  it('flags a missing round when receipt-aware and Execution Log has no `### Round <n>` at all', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        receiptAware: true,
        executionLog: 'no round header here',
      })
    );
    assert.ok(c.includes('SDD_EXECUTION_LOG_ROUND_MISSING'));
  });

  it('accepts a reopened ticket whose later Round introduces the new PhaseIDs (N11)', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [
          { id: 'P1' },
          { id: 'P2', deps: 'P1' },
          { id: 'P3', deps: 'P2' },
          { id: 'P4', deps: 'P3' },
          { id: 'P5', deps: 'P4' },
        ],
        sections: ['P1', 'P2', 'P3', 'P4', 'P5'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-12-01, initial',
          '#### P1',
          '#### P2',
          '#### P3',
          '#### Round close',
          '### Round 2 — 2026-12-02, reopen: fix audit findings',
          '#### P4',
          '#### P5',
        ].join('\n'),
      })
    );
    assert.ok(!c.some((x) => x.startsWith('SDD_EXECUTION_LOG_')), c.join(','));
  });

  it('still flags a duplicate phase inside the current Round when it re-runs a phase (N11)', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-02, initial',
          '#### P1',
          '#### P2',
          '### Round 2 — 2026-09-03, fix',
          '#### P1 — re-run: retry',
          '#### P1 — re-run: retry again',
        ].join('\n'),
      })
    );
    assert.ok(c.includes('SDD_EXECUTION_LOG_PHASE_DUPLICATE'));
    assert.ok(!c.includes('SDD_EXECUTION_LOG_PHASE_MISSING'));
  });

  it('flags a PhaseID introduced by a later Round but absent from the overview (N11)', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-02, initial',
          '#### P1',
          '### Round 2 — 2026-09-03, fix',
          '#### P9',
        ].join('\n'),
      })
    );
    assert.ok(c.includes('SDD_EXECUTION_LOG_PHASE_ORPHAN'));
  });

  it('keeps a narrower later Round legal: presence unions Rounds while structure reads the current Round', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '#### P2',
          '#### Round close',
          '### Round 3 — 2026-09-05, fix',
          '#### P1 — re-run: fix',
        ].join('\n'),
      })
    );
    assert.ok(!c.some((code) => code.startsWith('SDD_EXECUTION_LOG_')), c.join(','));
  });

  it('ignores duplicate and orphan blocks in historical Rounds, keeping the append-only trail readable', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '#### P1 — re-run: retry',
          '#### P2',
          '#### P9',
          '#### Round close',
          '### Round 2 — 2026-09-05, fix',
          '#### P1 — re-run: fix',
        ].join('\n'),
      })
    );
    assert.ok(!c.includes('SDD_EXECUTION_LOG_PHASE_DUPLICATE'), c.join(','));
    assert.ok(!c.includes('SDD_EXECUTION_LOG_PHASE_ORPHAN'), c.join(','));
  });

  it('still flags duplicate and orphan blocks inside the current Round', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '#### P2',
          '#### Round close',
          '### Round 2 — 2026-09-05, fix',
          '#### P1 — re-run: retry',
          '#### P1 — re-run: retry again',
          '#### P9',
        ].join('\n'),
      })
    );
    assert.ok(c.includes('SDD_EXECUTION_LOG_PHASE_DUPLICATE'), c.join(','));
    assert.ok(c.includes('SDD_EXECUTION_LOG_PHASE_ORPHAN'), c.join(','));
  });

  // B2-16: a phase block re-opened AFTER the round's own `#### Round close` heading is trailing
  // (post-close) content, not a second per-phase skeleton block — it must not double-count into
  // SDD_EXECUTION_LOG_PHASE_DUPLICATE (that append-after-close case is B2-04's own code instead).
  it('does not count a phase block reopened after Round close as a duplicate', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        receiptAware: true,
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '#### Round close',
          '#### P1 — re-run: post-close fix',
        ].join('\n'),
      })
    );
    assert.ok(!c.includes('SDD_EXECUTION_LOG_PHASE_DUPLICATE'), c.join(','));
  });

  it('treats a v2-named ticket as receipt-aware even without the literal marker', () => {
    const c = codes(
      'specs/demo/core/core.task.DEM-work.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        receiptAware: false,
        executionLog: 'no round header here',
      })
    );
    assert.ok(c.includes('SDD_EXECUTION_LOG_ROUND_MISSING'), c.join(','));
  });

  it('grandfathers a legacy-named ticket without the receipt schema marker', () => {
    const c = codes(
      'tasks/demo/core/core.task-1.md',
      ticket({
        rows: [{ id: 'P1' }, { id: 'P2', deps: 'P1' }],
        sections: ['P1', 'P2'],
        executionLog: '### Round 2 — 2026-09-03, historical\n#### P1',
      })
    );
    assert.ok(!c.some((code) => code.startsWith('SDD_EXECUTION_LOG_')), c.join(','));
  });

  // B2-08/B2-09: a ticket anchor-injected from v1 keeps PHASES_OVERVIEW's original
  // `| Phase | Kind | Status | Target Files | Deps |` column order. checkTicket must not read the
  // header row `| Phase | ... |` as a phase named "Phase", and must not confuse the Status column
  // (index 2 here) with the Deps column (index 4 here) on any real data row.
  it('a v1-order PHASES_OVERVIEW header never becomes a phase, and Status/Deps are not swapped', () => {
    const raw = [
      '<!--SECTION:META-->',
      '## 1. Meta',
      '- **Task-ID:** `cli-foo`',
      '- **Status:** [~] IN_PROGRESS',
      '<!--/SECTION:META-->',
      '',
      '<!--SECTION:PHASES_OVERVIEW-->',
      '## 2. Phases Overview',
      '| Phase | Kind | Status | Target Files | Deps |',
      '|-------|------|--------|--------------|------|',
      '| P1 | impl | [x] | src/foo.ts | — |',
      '| P2 | test | [ ] | src/foo.test.ts | P1 |',
      '<!--/SECTION:PHASES_OVERVIEW-->',
      '',
      '<!--SECTION:PHASE_P1-->',
      '### P1',
      '- **Objective:** do P1',
      '<!--/SECTION:PHASE_P1-->',
      '',
      '<!--SECTION:PHASE_P2-->',
      '### P2',
      '- **Objective:** do P2',
      '<!--/SECTION:PHASE_P2-->',
      '',
      '<!--SECTION:EXECUTION_LOG-->',
      '## Execution Log',
      '<!--/SECTION:EXECUTION_LOG-->',
    ].join('\n');
    const c = codes('t.md', raw);
    assert.ok(!c.includes('SDD_PHASE_DAG_CYCLE'), c.join(','));
    assert.ok(!c.includes('SDD_PHASE_DEP_UNRESOLVED'), c.join(','));
    assert.ok(!c.includes('SDD_PHASE_SECTION_ORPHAN'), c.join(','));
  });
});

// B2-07: closing the `sdd-log complete` bypass — a phase logged DONE straight in the Execution Log
// (`sdd-log line "DONE" --phase P<N>`) without ever proving a CLI-owned SDD_PHASE_RECEIPT.
describe('checkTicket — SDD_EXECUTION_LOG_PHASE_UNRECEIPTED_DONE (B2-07)', () => {
  function receipt(phase: string): PhaseReceipt {
    const plan: PhaseReceiptPlan = {
      ticket: 't.md',
      phase,
      profile: 'code',
      profileBasis: 'phase-kind',
      targets: [`src/${phase}.ts`],
      deletedFiles: [],
      verification: [],
      producesCoverage: false,
      environmentState: `sha256:${'1'.repeat(64)}`,
    };
    return {
      schema: 1,
      ...plan,
      planState: phaseReceiptPlanState(plan),
      targetState: `sha256:${'2'.repeat(64)}`,
      commands: [],
    };
  }

  it('WARNs when a phase block has a checked DONE line but no receipt', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '- [x] `2026-09-01T10:00:00.000Z` DONE',
          '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]',
        ].join('\n'),
      })
    );
    const finding = c.find((code) => code === 'SDD_EXECUTION_LOG_PHASE_UNRECEIPTED_DONE');
    assert.ok(finding, c.join(','));
  });

  it('is clean when the receipted phase has a checked DONE line', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '- [x] `2026-09-01T10:00:00.000Z` DONE',
          '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]',
          '',
          formatPhaseReceipt(receipt('P1')),
        ].join('\n'),
      })
    );
    assert.ok(!c.includes('SDD_EXECUTION_LOG_PHASE_UNRECEIPTED_DONE'), c.join(','));
  });

  it('is clean only when the repository-aware canonical attempt validator proves current PASS', () => {
    const content = ticket({
      rows: [{ id: 'P1' }],
      sections: ['P1'],
      receiptAware: true,
      executionLog: [
        '### Round 1 — 2026-09-01, initial',
        '#### P1',
        '- [x] `2026-09-01T10:00:00.000Z` DONE',
        '**Handoff →** artifacts: [src/P1.ts]; decisions: [none]; open: [none]',
      ].join('\n'),
    });
    const current = checkTicket('t.md', content, 'v2', () => null).map((finding) => finding.code);
    assert.ok(!current.includes('SDD_EXECUTION_LOG_PHASE_UNRECEIPTED_DONE'), current.join(','));

    const stale = checkTicket(
      't.md',
      content,
      'v2',
      () => 'phase P1 PASS is stale after worktree changed'
    ).map((finding) => finding.code);
    assert.ok(stale.includes('SDD_EXECUTION_LOG_PHASE_UNRECEIPTED_DONE'), stale.join(','));
  });

  it('does not misattribute a DONE line inside Round close to the previous phase', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '- [ ] `<ts>` DONE',
          '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]',
          '#### Round close',
          '- [x] `2026-09-01T10:00:00.000Z` DONE',
        ].join('\n'),
      })
    );
    assert.ok(!c.includes('SDD_EXECUTION_LOG_PHASE_UNRECEIPTED_DONE'), c.join(','));
  });

  it('is silent when the DONE line is still the unfilled skeleton (not checked)', () => {
    const c = codes(
      't.md',
      ticket({
        rows: [{ id: 'P1' }],
        sections: ['P1'],
        executionLog: [
          '### Round 1 — 2026-09-01, initial',
          '#### P1',
          '- [ ] `<ts>` DONE',
          '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]',
        ].join('\n'),
      })
    );
    assert.ok(!c.includes('SDD_EXECUTION_LOG_PHASE_UNRECEIPTED_DONE'), c.join(','));
  });
});
