// @file: Autonomous-mode agreement tests — delegation record, manual/delegated approval markers, scope, review and reset.
// @spec: SHARED
// @consumers: sdd-check, sdd-state, sdd-task, sdd-verify

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'node:test';
import {
  approvalExecutionIssue,
  formatDelegationState,
  loadDelegation,
  validateApprovalMarkers,
  validateDelegationRecord,
} from '../delegation.ts';

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();
}

type ApprovalFields = {
  status?: string;
  review?: string;
  decision?: string;
  recorded?: string;
  reviewedSet?: string;
  reviewedTickets?: string;
};

function approval1(fields: ApprovalFields = {}): string {
  return [
    '### Approval #1 — current specification set',
    `- **Status:** ${fields.status ?? 'approved'}`,
    `- **Reviewed set:** ${fields.reviewedSet ?? '`specs/app/app.spec.md`'}`,
    `- **Independent review:** ${fields.review ?? 'clean — independent reviewer found no blockers'}`,
    `- **Operator decision:** ${fields.decision ?? 'approved — operator approved the set'}`,
    `- **Recorded:** ${fields.recorded ?? '2026-12-19'}`,
    '',
  ].join('\n');
}

function approval2(fields: ApprovalFields = {}): string {
  return [
    '## Approval #2 — decomposition and test plan',
    `- **Status:** ${fields.status ?? 'approved'}`,
    `- **Reviewed tickets:** ${fields.reviewedTickets ?? '`specs/app/app.task.APP-a.md`'}`,
    `- **Independent review:** ${fields.review ?? 'clean — independent reviewer found no blockers'}`,
    `- **Operator decision:** ${fields.decision ?? 'approved — operator approved the tickets'}`,
    `- **Recorded:** ${fields.recorded ?? '2026-12-19'}`,
    '',
  ].join('\n');
}

function spec(fields: ApprovalFields = {}): string {
  return [
    '# App specification',
    '<!--SECTION:SPEC_ID-->',
    'APP',
    '<!--/SECTION:SPEC_ID-->',
    '',
    '## Requirements',
    'The app keeps the value stable.',
    '',
    approval1(fields),
  ].join('\n');
}

function ticket(id = 'APP-a', bdd = 'keeps the value stable'): string {
  return [
    `# Task: ${id}`,
    '<!--SECTION:META-->',
    `- **Task-ID:** ${id}`,
    '- **Status:** [ ] TODO',
    '<!--/SECTION:META-->',
    '<!--SECTION:PHASES_OVERVIEW-->',
    '| ID | Kind | Deps | Status |',
    '|---|---|---|---|',
    '| P1 | impl | — | [ ] |',
    '<!--/SECTION:PHASES_OVERVIEW-->',
    '<!--SECTION:PHASE_P1-->',
    '- **Target Files:**',
    '  - src/a.ts',
    '- **Deleted Files:**',
    '  - none',
    '<!--/SECTION:PHASE_P1-->',
    '<!--SECTION:BDD-->',
    `**Scenario:** ${bdd} [unit]`,
    '- **Given** the app',
    '- **When** it runs',
    '- **Then** the value holds',
    '<!--/SECTION:BDD-->',
    '<!--SECTION:EXECUTION_LOG-->',
    '## Execution Log',
    '<!--/SECTION:EXECUTION_LOG-->',
    '',
  ].join('\n');
}

function index(fields: ApprovalFields = {}): string {
  return [
    '# Tasks: app',
    '',
    '## Tracker',
    '| Task-ID | Title | Dependencies | Status |',
    '|---|---|---|---|',
    '| APP-a | First | — | [ ] TODO |',
    '',
    approval2(fields),
  ].join('\n');
}

function delegation(
  root: string,
  options: {
    status?: string;
    expires?: string;
    scope?: string;
    project?: string;
    id?: string;
    omit?: boolean;
  } = {}
): string {
  const id = options.id ?? 'WHA-DEL-1';
  const scope =
    options.scope ??
    '  - модульная декомпозиция и authoring спек `app`\n  - тикеты и тест-планы `app`';
  return [
    '# Delegation',
    '',
    `- **Delegation-ID:** \`${id}\``,
    `- **Project:** \`${options.project ?? root}\` (App project)`,
    '- **Delegated by:** operator, 2026-12-19',
    '- **Granted:** 2026-12-19',
    `- **Status:** ${options.status ?? 'active (until Alpha 0.1)'}`,
    ...(options.expires ? [`- **Expires:** ${options.expires}`] : []),
    '- **Scope (allowed artifacts and decisions):**',
    scope,
    '- **Boundaries (return to operator):**',
    '  - external publication',
    '- **Evidence required:**',
    '  - current independent review; mechanical checks',
    '- **Out-of-scope:** other projects',
    '',
  ].join('\n');
}

function repo(): {
  readonly root: string;
  readonly spec: string;
  readonly index: string;
  readonly ticket: string;
  put: (path: string, content: string) => void;
  read: (path: string) => string;
  commit: (message?: string) => void;
  cleanup: () => void;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-delegation-')));
  mkdirSync(join(root, 'specs/app'), { recursive: true });
  mkdirSync(join(root, 'specs/other'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/a.ts'), '// @spec: APP\nexport const a = 1;\n');
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  put('specs/app/app.spec.md', spec());
  put('specs/app/app.task.APP-a.md', ticket());
  put('specs/app/app.3-tasks.md', index());
  put(
    'specs/other/other.spec.md',
    '# Other\n<!--SECTION:SPEC_ID-->\nOTHER\n<!--/SECTION:SPEC_ID-->\n'
  );
  put('specs/DELEGATION.md', delegation(root));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'fixture');
  return {
    root,
    spec: 'specs/app/app.spec.md',
    index: 'specs/app/app.3-tasks.md',
    ticket: 'specs/app/app.task.APP-a.md',
    put,
    read: (path) => readFileSync(join(root, path), 'utf8'),
    commit: (message = 'update') => {
      git(root, 'add', '-A');
      git(root, 'commit', '-qm', message);
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function codes(findings: readonly { code: string }[]): string[] {
  return findings.map((finding) => finding.code);
}

const validDelegatedDecision = (artifacts: string, id = 'WHA-DEL-1'): string =>
  `delegated — ${id} (2026-12-19; область: декомпозиция app; basis: независимое ревью + механические проверки; artifacts: ${artifacts})`;

it('keeps manual approval working and rejects fake/inconsistent approved claims', () => {
  const f = repo();
  try {
    // Complete manual approval and pending drafts are clean.
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, spec()), []);
    assert.deepEqual(
      validateApprovalMarkers(
        f.root,
        f.spec,
        spec({ status: 'pending', review: 'pending — awaits review', decision: 'pending' })
      ),
      []
    );
    // Documented feature/fix intermediate state: decision recorded, review pending, Status pending —
    // not approved, but not a malformed claim either.
    const intermediate = spec({
      status: 'pending',
      review: 'pending — awaits review',
      decision: 'approved',
    });
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, intermediate), []);
    f.put(f.spec, intermediate);
    assert.match(
      approvalExecutionIssue(f.root, f.ticket) ?? '',
      /not effective/,
      'intermediate manual marker does not authorize execution'
    );

    // Fabricated user approval: approved Status with pending review / missing decision.
    const fakeReview = validateApprovalMarkers(
      f.root,
      f.spec,
      spec({ review: 'pending — not reviewed yet' })
    );
    assert.ok(codes(fakeReview).includes('SDD_APPROVAL_MARKER_INVALID'));
    assert.match(fakeReview[0]!.message, /fake approval is not accepted/);
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /not effective/);

    const fakeDecision = validateApprovalMarkers(
      f.root,
      f.spec,
      spec({
        decision: 'approved — trusted agent, no operator involved',
        status: 'pending',
        review: 'pending',
      })
    );
    assert.deepEqual(fakeDecision, []);
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /not effective/);

    assert.ok(
      codes(
        validateApprovalMarkers(
          f.root,
          f.spec,
          spec({ decision: 'approved — done', status: 'pending', review: 'clean — reviewed' })
        )
      ).includes('SDD_APPROVAL_MARKER_INVALID')
    );
    assert.ok(
      codes(
        validateApprovalMarkers(
          f.root,
          f.spec,
          spec({ decision: 'pending', status: 'approved', review: 'clean — reviewed' })
        )
      ).includes('SDD_APPROVAL_MARKER_INVALID')
    );
  } finally {
    f.cleanup();
  }
});

it('accepts a valid delegated approval only in scope, with current review and an active record', () => {
  const f = repo();
  try {
    const delegated = spec({
      decision: validDelegatedDecision('`specs/app/app.spec.md`'),
    });
    f.put(f.spec, delegated);
    f.commit('delegated approval committed');
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, delegated), []);
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);
    assert.equal(loadDelegation(f.root).records[0]?.state, 'active');
    assert.deepEqual(validateDelegationRecord(f.root, f.read('specs/DELEGATION.md')), []);
    const state = formatDelegationState(f.root) ?? '';
    assert.match(state, /DELEGATION WHA-DEL-1: state=active/);
    assert.match(
      state,
      /APPROVAL specs\/app\/app\.spec\.md #1: state=delegated-approved delegation=WHA-DEL-1/
    );
  } finally {
    f.cleanup();
  }
});

it('refuses delegated approvals that are pending, out of scope, unrecorded, revoked, expired or project-mismatched', () => {
  const f = repo();
  try {
    // Pending delegated marker: syntactically/scope-valid but not yet an approval.
    const pending = spec({
      status: 'pending',
      review: 'pending — awaits cross review',
      decision: validDelegatedDecision('`specs/app/app.spec.md`'),
    });
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, pending), []);
    f.put(f.spec, pending);
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /not effective/);

    // Status approved while the independent review is still pending.
    const unreviewed = spec({
      review: 'pending — awaits independent review',
      decision: validDelegatedDecision('`specs/app/app.spec.md`'),
    });
    f.put(f.spec, unreviewed);
    const reviewFindings = validateApprovalMarkers(f.root, f.spec, unreviewed);
    assert.ok(codes(reviewFindings).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(
      reviewFindings.map((finding) => finding.message).join('\n'),
      /current independent review/
    );

    // Out-of-scope artifact named by the delegated marker.
    f.put('specs/other/other.spec.md', '# Other\n');
    const outOfScope = spec({
      reviewedSet: '`specs/other/other.spec.md`',
      decision: validDelegatedDecision('`specs/app/app.spec.md`, `specs/other/other.spec.md`'),
    });
    const scopeFindings = validateApprovalMarkers(f.root, f.spec, outOfScope);
    assert.ok(codes(scopeFindings).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(scopeFindings.map((finding) => finding.message).join('\n'), /outside delegation/);

    // Unknown delegation record.
    const unknown = spec({
      decision: validDelegatedDecision('`specs/app/app.spec.md`', 'WHA-DEL-404'),
    });
    const unknownFindings = validateApprovalMarkers(f.root, f.spec, unknown);
    assert.ok(codes(unknownFindings).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(
      unknownFindings.map((finding) => finding.message).join('\n'),
      /unknown delegation/
    );

    // Revoked and expired records refuse the same marker.
    for (const [label, record] of [
      ['revoked', delegation(f.root, { status: 'revoked (operator withdrew)' })],
      ['expired', delegation(f.root, { expires: '2000-01-01' })],
      ['project mismatch', delegation(f.root, { project: '/tmp/another-project' })],
    ] as const) {
      f.put('specs/DELEGATION.md', record);
      const findings = validateApprovalMarkers(f.root, f.spec, unreviewed);
      assert.ok(
        codes(findings).includes('SDD_APPROVAL_DELEGATED_INVALID'),
        `${label}: ${JSON.stringify(findings)}`
      );
      assert.match(
        approvalExecutionIssue(f.root, f.ticket) ?? '',
        /not valid|not effective/,
        label
      );
    }

    // No record at all.
    rmSync(join(f.root, 'specs/DELEGATION.md'));
    const missing = validateApprovalMarkers(f.root, f.spec, unreviewed);
    assert.ok(codes(missing).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(missing.map((finding) => finding.message).join('\n'), /unknown delegation/);
  } finally {
    f.cleanup();
  }
});

it('resets a delegated approval on a semantic edit and accepts it again only after re-review', () => {
  const f = repo();
  try {
    const delegated = spec({ decision: validDelegatedDecision('`specs/app/app.spec.md`') });
    f.put(f.spec, delegated);
    f.commit('delegated approval committed at reviewed content');
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);

    // Uncommitted semantic edit: stale immediately.
    f.put(
      f.spec,
      delegated.replace('keeps the value stable', 'keeps the value stable and audited')
    );
    const uncommitted = validateApprovalMarkers(f.root, f.spec, f.read(f.spec));
    assert.ok(codes(uncommitted).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(
      uncommitted.map((finding) => finding.message).join('\n'),
      /stale.*semantically edited/
    );
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /stale/);

    // Committed semantic edit without re-approval is still stale (the approval commit binds content).
    f.commit('semantic edit without re-review');
    const committed = validateApprovalMarkers(f.root, f.spec, f.read(f.spec));
    assert.ok(codes(committed).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /stale/);

    // Reset marker to pending → no approval claimed (and no error); commit the new reviewed content.
    const pendingReset = spec({
      status: 'pending',
      review: 'pending — awaits re-review',
      decision: 'pending',
      reviewedSet: '`specs/app/app.spec.md`',
    }).replace('keeps the value stable', 'keeps the value stable and audited');
    f.put(f.spec, pendingReset);
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, pendingReset), []);
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /not effective/);
    f.commit('reviewed content with pending marker');

    // Re-approval edits only the marker fields; the content commit is the reviewed baseline.
    const reApproved = spec({
      decision: validDelegatedDecision('`specs/app/app.spec.md`'),
    }).replace('keeps the value stable', 'keeps the value stable and audited');
    f.put(f.spec, reApproved);
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, reApproved), []);
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);
    f.commit('re-approval marker commit');
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);
  } finally {
    f.cleanup();
  }
});

it('binds Approval #2 to the reviewed ticket plan: new tickets/BDD edits stale it; execution bookkeeping does not', () => {
  const f = repo();
  try {
    const delegated = validDelegatedDecision(
      '`specs/app/app.3-tasks.md`, `specs/app/app.task.APP-a.md`'
    );
    f.put(f.index, index({ decision: delegated }));
    f.commit('approval #2 committed');
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, f.read(f.index)), []);
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);

    // Execution bookkeeping on the reviewed ticket (attempt evidence, statuses, log) keeps #2 valid.
    const executed = ticket()
      .replace('- **Status:** [ ] TODO', '- **Status:** [x] DONE')
      .replace(
        '<!--SECTION:EXECUTION_LOG-->',
        '<!--SECTION:EXECUTION_LOG-->\n- [x] `2026-12-19T00:00:00.000Z` discovery: runtime note\n'
      );
    f.put(f.ticket, executed);
    assert.deepEqual(
      validateApprovalMarkers(f.root, f.index, f.read(f.index)),
      [],
      'execution bookkeeping must not invalidate Approval #2'
    );
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);

    // A semantic ticket edit (BDD) stales Approval #2.
    f.put(f.ticket, ticket('APP-a', 'keeps the value stable under load'));
    const staleTicket = validateApprovalMarkers(f.root, f.index, f.read(f.index));
    assert.ok(codes(staleTicket).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(staleTicket.map((finding) => finding.message).join('\n'), /stale.*APP-a/);
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /stale/);
    f.put(f.ticket, executed);

    // Adding a ticket without updating Reviewed tickets breaks membership.
    f.put('specs/app/app.task.APP-b.md', ticket('APP-b'));
    const membership = validateApprovalMarkers(f.root, f.index, f.read(f.index));
    assert.ok(codes(membership).includes('SDD_APPROVAL_DELEGATED_INVALID'));
    assert.match(
      membership.map((finding) => finding.message).join('\n'),
      /missing: specs\/app\/app\.task\.APP-b\.md/
    );
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /Reviewed tickets/);
  } finally {
    f.cleanup();
  }
});
