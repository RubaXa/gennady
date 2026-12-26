// @file: Autonomous-mode agreement tests — delegation record, manual/delegated approval markers, scope, review and reset.
// @spec: SHARED
// @consumers: sdd-check, sdd-state, sdd-task, sdd-verify

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
import { buildGroupReceipt, upsertGroupReceipt } from '../group-receipt.ts';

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

it('accepts real linked worktrees only while both live delegation records and prior reviews agree', () => {
  const f = repo();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'approval worktree ')));
  const checkout = join(dir, 'linked checkout');
  try {
    f.put(f.spec, spec({ decision: validDelegatedDecision('`specs/app/app.spec.md`') }));
    f.put(
      f.index,
      index({
        decision: validDelegatedDecision(
          '`specs/app/app.3-tasks.md`, `specs/app/app.task.APP-a.md`'
        ),
      })
    );
    f.commit();
    git(f.root, 'worktree', 'add', '-q', '--detach', checkout, 'HEAD');
    assert.equal(approvalExecutionIssue(checkout, f.ticket), null);
    assert.match(formatDelegationState(checkout) ?? '', /state=delegated-approved/);
    const stale = loadDelegation(checkout);
    const local = join(checkout, 'specs/DELEGATION.md');
    const original = readFileSync(local, 'utf8');
    const marker = readFileSync(join(checkout, f.spec), 'utf8');
    for (const patch of [
      original.replace('external publication', 'operator approval'),
      original.replace('mechanical checks', 'no checks'),
      delegation(f.root, { scope: '  - `app` and `other`' }),
      delegation(f.root, { project: checkout }),
    ]) {
      writeFileSync(local, patch);
      assert.match(approvalExecutionIssue(checkout, f.ticket) ?? '', /not valid/);
    }
    writeFileSync(local, original);
    assert.equal(approvalExecutionIssue(checkout, f.ticket), null);
    for (const primary of [
      delegation(f.root, { status: 'revoked' }),
      delegation(f.root, { expires: '2001-01-01' }),
      delegation(f.root, { scope: '  - `other`' }),
      original.replace('mechanical checks', 'new condition'),
      original + '\n' + original,
    ]) {
      f.put('specs/DELEGATION.md', primary);
      assert.match(approvalExecutionIssue(checkout, f.ticket) ?? '', /not valid/);
      assert.ok(
        validateApprovalMarkers(checkout, f.spec, marker, { delegation: stale }).length > 0
      );
    }
    rmSync(join(f.root, 'specs/DELEGATION.md'));
    assert.match(approvalExecutionIssue(checkout, f.ticket) ?? '', /not valid/);
    f.put('specs/DELEGATION.md', original);
    rmSync(local);
    symlinkSync(join(f.root, 'specs/DELEGATION.md'), local);
    assert.match(approvalExecutionIssue(checkout, f.ticket) ?? '', /not valid/);
    rmSync(local);
    writeFileSync(local, original);
    assert.equal(approvalExecutionIssue(checkout, f.ticket), null);
    writeFileSync(join(checkout, f.ticket), ticket('APP-a', 'changes behavior'));
    assert.match(approvalExecutionIssue(checkout, f.ticket) ?? '', /stale/);
  } finally {
    f.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('rejects a separate clone at the same HEAD, copied pointers and detached registration metadata', () => {
  const f = repo();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'approval-proof-')));
  const linked = join(dir, 'linked');
  const clone = join(dir, 'clone');
  try {
    f.put(f.spec, spec({ decision: validDelegatedDecision('`specs/app/app.spec.md`') }));
    f.commit();
    git(f.root, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
    git(f.root, 'clone', '-q', '--local', f.root, clone);
    assert.equal(git(clone, 'rev-parse', 'HEAD'), git(linked, 'rev-parse', 'HEAD'));
    assert.equal(approvalExecutionIssue(linked, f.ticket), null);
    assert.match(approvalExecutionIssue(clone, f.ticket) ?? '', /does not match/);
    const pointer = readFileSync(join(linked, '.git'), 'utf8');
    const admin = git(linked, 'rev-parse', '--absolute-git-dir');
    rmSync(join(clone, '.git'), { recursive: true });
    writeFileSync(join(clone, '.git'), pointer);
    assert.match(approvalExecutionIssue(clone, f.ticket) ?? '', /does not match/);
    const common = join(admin, 'commondir');
    const original = readFileSync(common, 'utf8');
    writeFileSync(common, '../\n');
    assert.match(approvalExecutionIssue(linked, f.ticket) ?? '', /does not match/);
    writeFileSync(common, original);
    assert.equal(approvalExecutionIssue(linked, f.ticket), null);
    rmSync(join(admin, 'gitdir'));
    assert.match(approvalExecutionIssue(linked, f.ticket) ?? '', /does not match/);
  } finally {
    f.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('verifies the shipped review-r1 digest on staged documents and refuses unbound, stale, mixed, or forged evidence', () => {
  const f = repo();
  try {
    const initial = validDelegatedDecision('`specs/app/app.spec.md`').replace(
      /\)$/,
      '; snapshot: staged)'
    );
    const draft = spec({ decision: initial });
    f.put(f.spec, draft);
    git(f.root, 'add', f.spec);
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /unbound delegated snapshot/);
    const fields = Array.from(
      approval1({ decision: initial }).matchAll(/^- \*\*([^*]+):\*\* (.+)$/gm),
      (match) => [match[1], match[2]]
    );
    const normalized =
      draft
        .replace(
          /^(- \*\*(?:Status|Independent review|Operator decision|Recorded):\*\*) .*$/gm,
          '$1 [?]'
        )
        .trimEnd() + '\n';
    const expected = createHash('sha256')
      .update(JSON.stringify(['sdd-review-r1', f.spec, 1, fields]))
      .update(JSON.stringify(['specs/DELEGATION.md', f.read('specs/DELEGATION.md')]))
      .update(JSON.stringify([f.spec, normalized]))
      .digest('hex');
    const verified = draft.replace('snapshot: staged', 'snapshot: ' + expected);
    f.put(f.spec, verified);
    git(f.root, 'add', f.spec);
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);
    const existing = loadDelegation(f.root);
    assert.deepEqual(
      validateApprovalMarkers(f.root, f.spec, verified, { delegation: existing }),
      []
    );
    for (const changed of [
      verified.replace('value stable', 'value hidden'),
      verified.replace(
        'independent reviewer found no blockers',
        'independent reviewer changed report'
      ),
      verified.replace(expected, '0'.repeat(64)),
      verified.replace(expected, expected + '; snapshot: ' + expected),
      verified.replace(expected, expected + '; commit: ' + git(f.root, 'rev-parse', 'HEAD')),
      verified.replace(expected, 'fake'),
    ]) {
      f.put(f.spec, changed);
      assert.ok(validateApprovalMarkers(f.root, f.spec, changed, { delegation: existing }).length);
      assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /not valid/);
    }
    f.put(f.spec, verified);
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);
    f.put(
      'specs/DELEGATION.md',
      f.read('specs/DELEGATION.md').replace('mechanical checks', 'weaker terms')
    );
    assert.match(approvalExecutionIssue(f.root, f.ticket) ?? '', /stale/);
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

// --- closure-bookkeeping regression tests (delegated approval must survive a normal ticket close) ---

type ReceiptKind = 'audit' | 'review';

/** @purpose Canonical paired receipt block as written by `upsertGroupReceipt` (valid by default). */
function receiptBlock(kind: ReceiptKind, overrides: Record<string, unknown> = {}): string {
  const marker = kind === 'audit' ? 'SDD_AUDIT_RECEIPT' : 'SDD_REVIEW_RECEIPT';
  return [
    `<!--${marker}-->`,
    '```json',
    JSON.stringify(
      {
        schema: 1,
        kind,
        group: 'specs/app/app.spec.md',
        members: ['app.task.APP-a.md'],
        gitRef: 'no-head',
        verdict: 'PASS',
        ts: '2026-12-20T00:00:00.000Z',
        signature: `sha256:${'0'.repeat(64)}`,
        ...overrides,
      },
      null,
      2
    ),
    '```',
    `<!--/${marker}-->`,
  ].join('\n');
}

/** @purpose Append a block at EOF the way `upsertGroupReceipt` does (trailing whitespace normalized). */
function appendAtEnd(content: string, block: string, trailing = '\n'): string {
  return `${content.replace(/\s*$/, '')}\n\n${block}\n${trailing}`;
}

/** @purpose Richer reviewed spec with BDD, Test Scenario Coverage, Decision Log and Handoff sections. */
function closureSpec(fields: ApprovalFields = {}): string {
  return [
    '# App specification',
    '<!--SECTION:SPEC_ID-->',
    'APP',
    '<!--/SECTION:SPEC_ID-->',
    '',
    '## Requirements',
    'The app keeps the value stable.',
    '',
    '## BDD',
    '**Scenario:** keeps the value stable [unit]',
    '- **Given** the app',
    '- **When** it runs',
    '- **Then** the value holds',
    '',
    '## Test Scenario Coverage',
    '| Scenario | Test | Level |',
    '|---|---|---|',
    '| keeps the value stable | `keeps_value_stable` | unit |',
    '',
    '## Decision Log',
    '- APP-DL-1 2026-12-19 — keeps the value stable; [verdict: accepted]',
    '',
    '## Handoff to Tasks',
    '- **Open risks & validation needs:** none',
    '',
    approval1(fields),
  ].join('\n');
}

/** @purpose Reviewed index with a Status/Reopens tracker and a linked rollup table. */
function closureIndex(fields: ApprovalFields = {}): string {
  return [
    '# Tasks: app',
    '',
    '## Tracker',
    '| Task-ID | Title | Dependencies | Status | Reopens |',
    '|---|---|---|---|---|',
    '| APP-a | First | — | [ ] TODO | — |',
    '',
    '## Scope Tracker',
    '| Scope | Type | Index | Tasks | Done |',
    '|---|---|---|---|---|',
    '| app | product | [3-tasks](./app.3-tasks.md) | 1 | 0/1 |',
    '',
    approval2(fields),
  ].join('\n');
}

/** @purpose Reviewed ticket plan with Objective/Rules/Exit/BDD and a phase Handoff line. */
function plannedTicket(): string {
  return [
    '# Task: APP-a',
    '<!--SECTION:META-->',
    '- **Task-ID:** APP-a',
    '- **Status:** [ ] TODO',
    '- **Purpose:** keeps the value stable',
    '<!--/SECTION:META-->',
    '<!--SECTION:PHASES_OVERVIEW-->',
    '| ID | Kind | Deps | Status |',
    '|---|---|---|---|',
    '| P1 | impl | — | [ ] |',
    '<!--/SECTION:PHASES_OVERVIEW-->',
    '<!--SECTION:PHASE_P1-->',
    '- **Objective:** keep the value stable',
    '- **Rules:** do not read the environment',
    '- **Target Files:**',
    '  - src/a.ts',
    '- **Deleted Files:**',
    '  - none',
    '- **Exit:** all BDD scenarios pass',
    '- **Handoff:** P1 hands the checked value to P2',
    '<!--/SECTION:PHASE_P1-->',
    '<!--SECTION:BDD-->',
    '**Scenario:** keeps the value stable [unit]',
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

it('keeps delegated Approval #1 effective across valid receipts and approval-only fields, but stale on spec semantics', () => {
  const f = repo();
  try {
    const delegated = validDelegatedDecision('`specs/app/app.spec.md`');
    const base = closureSpec({ decision: delegated });
    f.put(f.spec, base);
    f.commit('reviewed spec + delegated approval');
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, base), []);

    // (в) Append canonical paired audit + review receipts via the real writer.
    const doneTicket = ticket().replace('- **Status:** [ ] TODO', '- **Status:** [x] DONE');
    const members = [{ file: f.ticket, content: doneTicket }];
    const audit = buildGroupReceipt(
      'audit',
      f.spec,
      members,
      'no-head',
      'PASS',
      '2026-12-20T00:00:00.000Z'
    );
    assert.ok(audit.ok);
    if (!audit.ok) return;
    const review = buildGroupReceipt(
      'review',
      f.spec,
      members,
      'no-head',
      'PASS',
      '2026-12-20T00:00:01.000Z'
    );
    assert.ok(review.ok);
    if (!review.ok) return;
    const withReceipts = upsertGroupReceipt(
      upsertGroupReceipt(base, audit.receipt),
      review.receipt
    );
    f.put(f.spec, withReceipts);
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, withReceipts), []);

    // Re-recording/reordering receipts plus EOF whitespace stays closure bookkeeping.
    const reRecorded = upsertGroupReceipt(withReceipts, {
      ...audit.receipt,
      ts: '2026-12-20T01:00:00.000Z',
    });
    const closureContent = appendAtEnd(
      reRecorded,
      receiptBlock('review', { ts: '2026-12-20T02:00:00.000Z' }),
      '\n\n'
    );
    f.put(f.spec, closureContent);
    f.commit('closure: receipts re-recorded');
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, closureContent), []);

    // (д) Semantic spec edits after the approval commit still stale the approval.
    const semanticEdits: [string, (source: string) => string][] = [
      [
        'requirement',
        (source) =>
          source.replace(
            'The app keeps the value stable.',
            'The app keeps the value stable and audited.'
          ),
      ],
      [
        'BDD scenario',
        (source) =>
          source.replace(
            '**Scenario:** keeps the value stable [unit]',
            '**Scenario:** keeps the value stable under load [unit]'
          ),
      ],
      [
        'Test Scenario Coverage',
        (source) =>
          source.replace(
            '| keeps the value stable | `keeps_value_stable` | unit |',
            '| keeps the value stable under load | `keeps_value_stable_under_load` | unit |'
          ),
      ],
      [
        'Decision Log',
        (source) =>
          source.replace(
            'APP-DL-1 2026-12-19 — keeps the value stable;',
            'APP-DL-1 2026-12-19 — keeps the value stable and audited;'
          ),
      ],
      [
        'spec Handoff',
        (source) =>
          source.replace(
            '- **Open risks & validation needs:** none',
            '- **Open risks & validation needs:** audited'
          ),
      ],
      [
        'prose',
        (source) =>
          source.replace('- **Then** the value holds', '- **Then** the value holds and is audited'),
      ],
    ];
    for (const [label, edit] of semanticEdits) {
      const edited = edit(closureContent);
      assert.notEqual(edited, closureContent, label);
      f.put(f.spec, edited);
      const findings = validateApprovalMarkers(f.root, f.spec, edited);
      assert.ok(
        codes(findings).includes('SDD_APPROVAL_DELEGATED_INVALID'),
        `${label}: ${JSON.stringify(findings)}`
      );
      assert.match(
        findings.map((finding) => finding.message).join('\n'),
        /stale.*semantically edited/,
        label
      );
    }
  } finally {
    f.cleanup();
  }
});

it('keeps delegated Approval #1 stale when a receipt block is malformed, tampered or unpaired', () => {
  const f = repo();
  try {
    const delegated = validDelegatedDecision('`specs/app/app.spec.md`');
    const base = spec({ decision: delegated });
    f.put(f.spec, base);
    f.commit('delegated approval');
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, base), []);

    const valid = {
      schema: 1,
      kind: 'audit',
      group: 'specs/app/app.spec.md',
      members: ['app.task.APP-a.md'],
      gitRef: 'no-head',
      verdict: 'PASS',
      ts: '2026-12-20T00:00:00.000Z',
      signature: `sha256:${'0'.repeat(64)}`,
    };
    const badBlocks: [string, string][] = [
      [
        'invalid JSON',
        [
          '<!--SDD_AUDIT_RECEIPT-->',
          '```json',
          '{not json',
          '```',
          '<!--/SDD_AUDIT_RECEIPT-->',
        ].join('\n'),
      ],
      ['tampered verdict FAIL', receiptBlock('audit', { verdict: 'FAIL' })],
      ['unknown verdict token', receiptBlock('review', { verdict: 'approved by operator' })],
      ['kind mismatch', receiptBlock('audit', { kind: 'review' })],
      ['missing signature field', receiptBlock('audit', { signature: undefined })],
      ['wrong schema', receiptBlock('audit', { schema: 2 })],
      [
        'non-object JSON',
        ['<!--SDD_REVIEW_RECEIPT-->', '```json', '[]', '```', '<!--/SDD_REVIEW_RECEIPT-->'].join(
          '\n'
        ),
      ],
      [
        'marker cross-paired',
        [
          '<!--SDD_AUDIT_RECEIPT-->',
          '```json',
          JSON.stringify(valid, null, 2),
          '```',
          '<!--/SDD_REVIEW_RECEIPT-->',
        ].join('\n'),
      ],
      ['unpaired open marker', '<!--SDD_AUDIT_RECEIPT-->'],
      ['unpaired close marker', '<!--/SDD_REVIEW_RECEIPT-->'],
      [
        'review with audit-only tool-gap verdict',
        receiptBlock('review', { verdict: 'PASS [tool-gap: gap-1]' }),
      ],
      [
        'semantic text after a valid receipt',
        `${receiptBlock('audit')}\n\nA new requirement was added after the receipt.`,
      ],
    ];
    for (const [label, block] of badBlocks) {
      const edited = appendAtEnd(base, block);
      f.put(f.spec, edited);
      const findings = validateApprovalMarkers(f.root, f.spec, edited);
      assert.ok(
        codes(findings).includes('SDD_APPROVAL_DELEGATED_INVALID'),
        `${label}: ${JSON.stringify(findings)}`
      );
      assert.match(
        findings.map((finding) => finding.message).join('\n'),
        /stale.*semantically edited/,
        label
      );
    }
  } finally {
    f.cleanup();
  }
});

it('masks receipt variants allowed by the group-receipt grammar (multiple blocks, blank lines at EOF, valid verdicts)', () => {
  const f = repo();
  try {
    const delegated = validDelegatedDecision('`specs/app/app.spec.md`');
    const base = spec({ decision: delegated });
    f.put(f.spec, base);
    f.commit('delegated approval');

    const variants: [string, string][] = [
      [
        'PASS_RISK with note',
        receiptBlock('audit', { verdict: 'PASS_RISK: operator accepted the known risk' }),
      ],
      ['audit tool-gap verdict', receiptBlock('audit', { verdict: 'PASS [tool-gap: gap-1]' })],
      ['review PASS', receiptBlock('review', { verdict: 'PASS' })],
      ['reopened-Round-N', receiptBlock('audit', { verdict: 'reopened-Round-2' })],
    ];
    for (const [label, block] of variants) {
      const edited = appendAtEnd(base, block, '\n\n\n');
      f.put(f.spec, edited);
      assert.deepEqual(validateApprovalMarkers(f.root, f.spec, edited), [], label);
    }

    // Both kinds together, separated by blank lines and trailing empty lines, stay bookkeeping.
    const both = `${base.replace(/\s*$/, '')}\n\n\n${receiptBlock('audit')}\n\n${receiptBlock('review')}\n\n\n`;
    f.put(f.spec, both);
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, both), []);

    // Two audit blocks (an old and a re-recorded receipt) are both masked.
    const twoAudits = `${base.replace(/\s*$/, '')}\n\n${receiptBlock('audit', { ts: '2026-12-20T00:00:00.000Z' })}\n\n${receiptBlock('audit', { ts: '2026-12-20T01:00:00.000Z' })}\n`;
    f.put(f.spec, twoAudits);
    assert.deepEqual(validateApprovalMarkers(f.root, f.spec, twoAudits), []);
  } finally {
    f.cleanup();
  }
});

it('keeps delegated Approval #2 effective across tracker/Reopens/rollup closure, but stale on tracker semantics', () => {
  const f = repo();
  try {
    const delegated = validDelegatedDecision(
      '`specs/app/app.3-tasks.md`, `specs/app/app.task.APP-a.md`'
    );
    const base = closureIndex({ decision: delegated });
    f.put(f.index, base);
    f.commit('approval #2 committed');
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, base), []);
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);

    // (а) [ ] TODO → [x] DONE and (б) Reopens cell + rollup Tasks/Done counters.
    const closed = base
      .replace('| APP-a | First | — | [ ] TODO | — |', '| APP-a | First | — | [x] DONE | 1 |')
      .replace(
        '| app | product | [3-tasks](./app.3-tasks.md) | 1 | 0/1 |',
        '| app | product | [3-tasks](./app.3-tasks.md) | 1 | 1/1 |'
      );
    assert.notEqual(closed, base);
    f.put(f.index, closed);
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, closed), [], 'uncommitted closure');
    f.commit('closure bookkeeping');
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, closed), [], 'committed closure');
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);

    // (а, обратно) Turning the row back to TODO/— is bookkeeping as well.
    const reopened = closed.replace(
      '| APP-a | First | — | [x] DONE | 1 |',
      '| APP-a | First | — | [ ] TODO | — |'
    );
    f.put(f.index, reopened);
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, reopened), []);
    f.put(f.index, closed);

    // (д) Tracker title/dependency/Task-ID, rollup scope and index prose are semantic.
    const semanticEdits: [string, (source: string) => string][] = [
      [
        'tracker title',
        (source) => source.replace('| APP-a | First | — |', '| APP-a | First, revised | — |'),
      ],
      [
        'tracker dependency',
        (source) => source.replace('| APP-a | First | — |', '| APP-a | First | APP-b |'),
      ],
      [
        'tracker Task-ID',
        (source) => source.replace('| APP-a | First | — |', '| APP-z | First | — |'),
      ],
      [
        'rollup Scope',
        (source) =>
          source.replace('| app | product | [3-tasks]', '| application | product | [3-tasks]'),
      ],
      [
        'index prose',
        (source) =>
          source.replace(
            '| app | product | [3-tasks](./app.3-tasks.md) | 1 | 1/1 |',
            '| app | product | [3-tasks](./app.3-tasks.md) | 1 | 1/1 |\n\nNote: the plan changed.'
          ),
      ],
    ];
    for (const [label, edit] of semanticEdits) {
      const edited = edit(closed);
      assert.notEqual(edited, closed, label);
      f.put(f.index, edited);
      const findings = validateApprovalMarkers(f.root, f.index, edited);
      assert.ok(
        codes(findings).includes('SDD_APPROVAL_DELEGATED_INVALID'),
        `${label}: ${JSON.stringify(findings)}`
      );
      assert.match(
        findings.map((finding) => finding.message).join('\n'),
        /stale.*semantically edited/,
        label
      );
    }
  } finally {
    f.cleanup();
  }
});

it('keeps delegated Approval #2 effective when a tracker has no Reopens column and only Status changes', () => {
  const f = repo();
  try {
    const delegated = validDelegatedDecision(
      '`specs/app/app.3-tasks.md`, `specs/app/app.task.APP-a.md`'
    );
    f.put(f.index, index({ decision: delegated }));
    f.commit('approval #2 committed');
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, f.read(f.index)), []);
    f.put(
      f.index,
      index({ decision: delegated }).replace(
        '| APP-a | First | — | [ ] TODO |',
        '| APP-a | First | — | [x] DONE |'
      )
    );
    f.commit('tracker status closure');
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, f.read(f.index)), []);
  } finally {
    f.cleanup();
  }
});

it('keeps delegated Approval #2 effective across ticket closure, but stale on ticket plan semantics', () => {
  const f = repo();
  try {
    const delegated = validDelegatedDecision(
      '`specs/app/app.3-tasks.md`, `specs/app/app.task.APP-a.md`'
    );
    const baseIndex = index({ decision: delegated });
    const baseTicket = plannedTicket();
    f.put(f.index, baseIndex);
    f.put(f.ticket, baseTicket);
    f.commit('approval #2 committed with the reviewed ticket plan');
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, baseIndex), []);
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);

    // (г) Closure rewrites Status/Phases/Reopens/Handoff, appends execution rounds, attempts,
    // evidence and Audit/Review Rounds.
    const closedTicket =
      baseTicket
        .replace('- **Status:** [ ] TODO', '- **Status:** [x] DONE')
        .replace(
          '- **Purpose:** keeps the value stable',
          '- **Purpose:** keeps the value stable\n- **Reopens:** 1 (2026-12-20 — closure)'
        )
        .replace('| P1 | impl | — | [ ] |', '| P1 | impl | — | [x] |')
        .replace(
          '- **Handoff:** P1 hands the checked value to P2',
          '- **Handoff:** P1 hands the checked value to P2. Итог: 8/8 BDD, coverage 100%'
        )
        .replace(
          '## Execution Log',
          [
            '## Execution Log',
            '',
            '### Round 1 — 2026-12-19, initial',
            '',
            '#### P1',
            '- [ ] `2026-12-20` DONE',
            '**Handoff →** artifacts: [src/a.ts]; decisions: []; open: []; deviations: []',
            '',
            '#### Round close',
            '- [ ] `2026-12-20` DONE',
            '<!--SDD_VERIFY_ATTEMPT:00000000-0000-0000-0000-000000000001:BEGIN-->',
            '- **Verify attempt:** `00000000-0000-0000-0000-000000000001` · phase `P1` · selector `code` · **PASS** · steps 1/1 · tests none · 1ms',
            '<!--SDD_VERIFY_EVIDENCE:eyJydW4iOiJ4In0-->',
            '<!--SDD_VERIFY_ATTEMPT:00000000-0000-0000-0000-000000000001:END-->',
          ].join('\n')
        ) +
      '\n\n## Audit Rounds\n\n### Audit Round 1 — 2026-12-20, r1\n- **Вердикт R1:** PASS\n\n## Review Rounds\n\n### Review Round 1 — 2026-12-20, r1\n- **Вердикт R1:** PASS\n';
    assert.notEqual(closedTicket, baseTicket);
    f.put(f.ticket, closedTicket);
    assert.deepEqual(
      validateApprovalMarkers(f.root, f.index, baseIndex),
      [],
      'uncommitted closure'
    );
    f.commit('ticket closure');
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, baseIndex), [], 'committed closure');
    assert.equal(approvalExecutionIssue(f.root, f.ticket), null);

    // An unmarked Reopens line and a different Handoff outcome remain closure bookkeeping.
    const unmarkedReopens = closedTicket.replace(
      '- **Reopens:** 1 (2026-12-20 — closure)',
      '- Reopens: 2 (2026-12-21 — reopen)'
    );
    assert.notEqual(unmarkedReopens, closedTicket);
    f.put(f.ticket, unmarkedReopens);
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, baseIndex), [], 'unmarked Reopens');
    const handoffChanged = closedTicket.replace(
      'P1 hands the checked value to P2',
      'P1 hands the checked value to a different consumer'
    );
    assert.notEqual(handoffChanged, closedTicket);
    f.put(f.ticket, handoffChanged);
    assert.deepEqual(validateApprovalMarkers(f.root, f.index, baseIndex), [], 'Handoff');

    // (з) Semantic ticket plan edits still stale the approval.
    const semanticEdits: [string, (source: string) => string][] = [
      [
        'BDD',
        (source) =>
          source.replace(
            '**Scenario:** keeps the value stable [unit]',
            '**Scenario:** keeps the value stable under load [unit]'
          ),
      ],
      ['Target Files', (source) => source.replace('  - src/a.ts', '  - src/b.ts')],
      [
        'Objective',
        (source) =>
          source.replace(
            '- **Objective:** keep the value stable',
            '- **Objective:** keep the value stable and audited'
          ),
      ],
      [
        'Rules',
        (source) =>
          source.replace(
            '- **Rules:** do not read the environment',
            '- **Rules:** do not read the environment or the clock'
          ),
      ],
      [
        'Exit',
        (source) =>
          source.replace(
            '- **Exit:** all BDD scenarios pass',
            '- **Exit:** all BDD scenarios pass and coverage is 100%'
          ),
      ],
    ];
    for (const [label, edit] of semanticEdits) {
      const edited = edit(closedTicket);
      assert.notEqual(edited, closedTicket, label);
      f.put(f.ticket, edited);
      const findings = validateApprovalMarkers(f.root, f.index, baseIndex);
      assert.ok(
        codes(findings).includes('SDD_APPROVAL_DELEGATED_INVALID'),
        `${label}: ${JSON.stringify(findings)}`
      );
      assert.match(findings.map((finding) => finding.message).join('\n'), /stale.*APP-a/, label);
    }
  } finally {
    f.cleanup();
  }
});
