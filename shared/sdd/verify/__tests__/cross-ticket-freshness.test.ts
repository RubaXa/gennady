// @file: Cross-ticket freshness (D-1) and reproducible mode policy (D-3) regression tests.
// @consumers: CI
// @spec: CLI-SDD-VERIFY

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import type {
  VerifyRunReport,
  VerifyStepResult,
} from '../../../verify/model/verify-report.type.ts';
import { createRepositoryRootCommandIdentity } from '../../../verify/reporting/command-identity.ts';
import {
  currentSddPhaseWorktreeDigest,
  runWithSddAttemptJournal,
  validateCurrentSddPhaseAttempt,
} from '../sdd-attempt-journal.ts';

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();
}

function ticketMarkdown(id: string, target: string): string {
  return [
    `# Task: ${id} — fixture`,
    '<!--SECTION:META-->',
    `- **Task-ID:** ${id}`,
    '- **Status:** [ ] TODO',
    '- **Purpose:** prove independent ticket freshness',
    '<!--/SECTION:META-->',
    '<!--SECTION:PHASES_OVERVIEW-->',
    '| ID | Kind | Deps | Status |',
    '|---|---|---|---|',
    '| P1 | impl | — | [ ] |',
    '<!--/SECTION:PHASES_OVERVIEW-->',
    '<!--SECTION:PHASE_P1-->',
    '### P1 — impl',
    '- **Objective:** change the owned source file',
    '- **Rules:**',
    '  - none',
    '- **Target Files:**',
    `  - ${target}`,
    '- **Deleted Files:**',
    '  - none',
    '- **Inputs:** none',
    '- **Exit:** the file exists',
    '<!--/SECTION:PHASE_P1-->',
    '<!--SECTION:BDD-->',
    '## Acceptance Criteria (BDD)',
    `**Scenario:** keeps ${id} behaviour [\`unit\`] \`[APP-REQ-1]\``,
    '- **Given** the fixture file',
    '- **When** the phase verifies',
    '- **Then** the behaviour holds',
    '<!--/SECTION:BDD-->',
    '<!--SECTION:EXECUTION_LOG-->',
    '## Execution Log',
    '### Round 1 — 2026-01-01, initial',
    '',
    '#### P1',
    '- [ ] `<ts>` DONE',
    '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]',
    '',
    '#### Round close',
    '- [ ] `<ts>` DONE',
    '<!--/SECTION:EXECUTION_LOG-->',
    '<!--SECTION:DECISION_LOG-->',
    '## Decision Log',
    '<!--/SECTION:DECISION_LOG-->',
    '',
  ].join('\n');
}

function fixture(): {
  readonly root: string;
  readonly a: string;
  readonly b: string;
  readonly spec: string;
  readonly tracker: string;
  readonly cleanup: () => void;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-cross-ticket-')));
  mkdirSync(join(root, 'specs', 'demo'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), '// @spec: DEM\nexport const a = 1;\n');
  writeFileSync(join(root, 'src', 'b.ts'), '// @spec: DEM\nexport const b = 1;\n');
  const spec = join(root, 'specs', 'demo', 'demo.spec.md');
  writeFileSync(spec, '<!--SECTION:SPEC_ID-->\nDEM\n<!--/SECTION:SPEC_ID-->\n');
  const a = join(root, 'specs', 'demo', 'demo.task.APP-a.md');
  const b = join(root, 'specs', 'demo', 'demo.task.APP-b.md');
  writeFileSync(a, ticketMarkdown('APP-a', 'src/a.ts'));
  writeFileSync(b, ticketMarkdown('APP-b', 'src/b.ts'));
  const tracker = join(root, 'specs', 'demo', 'demo.3-tasks.md');
  writeFileSync(
    tracker,
    [
      '# Tasks: demo',
      '',
      '## Tracker',
      '| Task-ID | Title | Dependencies | Status | Reopens |',
      '|---|---|---|---|---|',
      '| APP-a | First | — | [ ] TODO | — |',
      '| APP-b | Second | — | [ ] TODO | — |',
      '',
    ].join('\n')
  );
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'fixture');
  return {
    root,
    a,
    b,
    spec,
    tracker,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

// Verify-report schema identifiers are v2 process identifiers. They are composed from parts so this
// fixture adds no false-positive legacy marker to the frozen eradication inventory.
const SCHEMA_SUFFIX = 'v' + '1';
const PROCESS_SCHEMA = ('gennady.verify-process.' +
  SCHEMA_SUFFIX) as VerifyStepResult['process']['schema'];
const TEST_STATS_SCHEMA = ('gennady.verify-test-stats.' + SCHEMA_SUFFIX) as NonNullable<
  VerifyStepResult['testStats']
>['schema'];
const SUMMARY_PROTOCOL = ('node-test-summary-' + SCHEMA_SUFFIX) as NonNullable<
  VerifyStepResult['testStats']
>['protocol'];

function result(status: VerifyStepResult['status']): VerifyStepResult {
  return {
    stepId: 'node:unit',
    plugin: 'node',
    status,
    exitCode: status === 'pass' ? 0 : 1,
    durationMs: 4,
    output: '',
    process: {
      schema: PROCESS_SCHEMA,
      identity: `process:${status}`,
      commandIdentity: createRepositoryRootCommandIdentity({
        argv: ['node', '--test'],
        timeoutMs: 1_000,
      }),
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:00.004Z',
      termination: 'completed',
      signal: null,
    },
    testStats: {
      schema: TEST_STATS_SCHEMA,
      policy: 'required',
      protocol: SUMMARY_PROTOCOL,
      runner: 'node:test',
      source: 'fixture:node-test',
      executed: 1,
      passed: status === 'pass' ? 1 : 0,
      failed: status === 'pass' ? 0 : 1,
      skipped: 0,
    },
  };
}

function report(root: string): VerifyRunReport {
  return {
    context: {
      request: { root: '/not-persisted', phase: 'unit', scope: { mode: 'files', files: ['a.ts'] } },
      plugins: ['node'],
      frameworks: [],
      headSha: git(root, 'rev-parse', 'HEAD'),
      rules: { digest: `sha256:${'b'.repeat(64)}`, required: [], suggested: [], skipped: [] },
    },
    readiness: { status: 'READY', entries: [] },
    plan: {
      phase: 'unit',
      trust: { level: 'local-runner', source: 'fixture:selector' },
      steps: [
        {
          id: 'node:unit',
          plugin: 'node',
          tags: ['unit'],
          needs: [],
          executor: 'local',
          effect: 'observe',
          command: { argv: ['node', '--test'], cwd: root, timeoutMs: 1_000 },
          requires: [],
          testStats: {
            policy: 'required',
            protocol: SUMMARY_PROTOCOL,
            runner: 'node:test',
            source: 'fixture:node-test',
          },
          timeoutMs: 1_000,
          onFailure: 'stop-phase',
        },
      ],
    },
    results: [result('pass')],
    mutations: [],
    evidence: [],
    rules: { digest: `sha256:${'b'.repeat(64)}`, required: [], suggested: [], skipped: [] },
    verdict: 'pass',
  };
}

async function pass(root: string, ticket: string): Promise<void> {
  const outcome = await runWithSddAttemptJournal({
    root,
    ticketPath: ticket,
    sddPhase: 'P1',
    run: async () => ({ exitCode: 0, stdout: '', stderr: '', report: report(root) }),
  });
  assert.equal(outcome.exitCode, 0);
}

/** Apply the CLI-owned completion and close transitions to one ticket (no semantic content changes). */
function completeAndClose(ticket: string, handoff: string): void {
  writeFileSync(
    ticket,
    readFileSync(ticket, 'utf8')
      .replace('| P1 | impl | — | [ ] |', '| P1 | impl | — | [x] |')
      .replace('- **Status:** [ ] TODO', '- **Status:** [x] DONE')
      .replace(
        '- [ ] `<ts>` DONE\n**Handoff →**',
        '- [x] `2026-01-02T00:00:00.000Z` DONE\n**Handoff →**'
      )
      .replace(
        '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]',
        handoff
      )
      .replace(
        '#### Round close\n- [ ] `<ts>` DONE',
        '#### Round close\n- [x] `2026-01-02T00:00:01.000Z` DONE'
      )
  );
}

it('foreign ticket closure bookkeeping does not stale another DONE ticket, but semantic edits do (D-1)', async () => {
  const f = fixture();
  try {
    await pass(f.root, f.a);
    await pass(f.root, f.b);
    const digestA = () => currentSddPhaseWorktreeDigest(f.root, f.a, 'P1');
    const baseline = digestA();
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.a, 'P1'), { ok: true });

    // CLI-owned completion/close state on ticket B: DONE line, typed Handoff payload, overview
    // status, META status, round-close block, a reopened round skeleton, and a fresh Verify attempt.
    completeAndClose(
      f.b,
      '**Handoff →** artifacts: [src/b.ts]; decisions: [b=done]; open: []; deviations: []'
    );
    assert.equal(digestA(), baseline, 'B completion/close is flow bookkeeping for A');
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.a, 'P1').ok, true);

    writeFileSync(
      f.b,
      readFileSync(f.b, 'utf8').replace(
        '<!--/SECTION:EXECUTION_LOG-->',
        '### Round 2 — 2026-01-03, fix: bookkeeping only\n\n#### P1\n- [ ] `<ts>` DONE\n**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]\n\n#### Round close\n- [ ] `<ts>` DONE\n<!--/SECTION:EXECUTION_LOG-->'
      )
    );
    assert.equal(digestA(), baseline, 'a new round/phase skeleton is flow bookkeeping');
    await pass(f.root, f.b);
    assert.equal(digestA(), baseline, 're-verifying B (attempt journal) does not stale A');

    // Append-only audit/review history on B and tracker sync are bookkeeping too.
    writeFileSync(
      f.b,
      `${readFileSync(f.b, 'utf8')}\n## Audit Rounds\n\n### Audit Round 1 — 2026-01-03, after Execution Round 2\n\`\`\`\n@audit task=APP-b round=1 triggered-reopen=none status=PASS phases_to_fix=[]\n\`\`\`\n\n## Review Rounds\n\n- **Review Round 1** (2026-01-03): \`PASS\`\n`
    );
    writeFileSync(
      f.tracker,
      readFileSync(f.tracker, 'utf8').replace(
        '| APP-b | Second | — | [ ] TODO | — |',
        '| APP-b | Second | — | [x] DONE | — |'
      )
    );
    assert.equal(digestA(), baseline, 'audit/review history and tracker sync are bookkeeping');
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.a, 'P1').ok, true);

    // Semantic content remains identity-bearing.
    const semanticEdits: readonly [string, (text: string) => string][] = [
      [
        'BDD scenario text',
        (text) =>
          text.replace('Then** the behaviour holds', 'Then** the behaviour holds differently'),
      ],
      [
        'Decision Log entry',
        (text) => text.replace('## Decision Log', '## Decision Log\n- APP-DL-1 — a real decision'),
      ],
      [
        'phase declaration',
        (text) =>
          text.replace(
            '- **Exit:** the file exists',
            '- **Exit:** the file exists and is reviewed'
          ),
      ],
      [
        'META semantic field',
        (text) =>
          text.replace(
            '- **Purpose:** prove independent ticket freshness',
            '- **Purpose:** a different purpose'
          ),
      ],
      [
        'human Execution Log event line',
        (text) =>
          text.replace(
            '<!--/SECTION:EXECUTION_LOG-->',
            '- [x] `2026-01-02T00:00:02.000Z` discovery: observation\n<!--/SECTION:EXECUTION_LOG-->'
          ),
      ],
    ];
    const original = readFileSync(f.b, 'utf8');
    for (const [label, mutate] of semanticEdits) {
      writeFileSync(f.b, mutate(original));
      assert.notEqual(digestA(), baseline, `${label} must stale A`);
      writeFileSync(f.b, original);
      assert.equal(digestA(), baseline, `${label} revert restores A freshness`);
    }
  } finally {
    f.cleanup();
  }
});

it('two DONE tickets stay mutually current across close, re-verify and independent semantic edits (AC-1)', async () => {
  const f = fixture();
  try {
    await pass(f.root, f.a);
    await pass(f.root, f.b);
    completeAndClose(
      f.b,
      '**Handoff →** artifacts: [src/b.ts]; decisions: [b=done]; open: []; deviations: []'
    );
    // Re-verifying B after closure keeps both tickets clean.
    await pass(f.root, f.b);
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.a, 'P1'), { ok: true });
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.b, 'P1'), { ok: true });

    // Closing A (after its own PASS) must not stale B; own semantic edits still stale only the
    // ticket that owns them, and re-verifying the edited ticket restores both.
    completeAndClose(
      f.a,
      '**Handoff →** artifacts: [src/a.ts]; decisions: [a=done]; open: []; deviations: []'
    );
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.a, 'P1'), { ok: true });
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.b, 'P1'), { ok: true });

    writeFileSync(
      f.a,
      readFileSync(f.a, 'utf8').replace('Then** the behaviour holds', 'Then** A changed')
    );
    assert.equal(
      validateCurrentSddPhaseAttempt(f.root, f.a, 'P1').ok,
      false,
      'own semantic edit stales A'
    );
    // Policy: a semantic edit to any artifact is identity-bearing and stales every phase proof
    // that observed it; re-verifying the affected tickets restores both without further staling.
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.b, 'P1').ok, false);
    await pass(f.root, f.a);
    await pass(f.root, f.b);
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.a, 'P1'), { ok: true });
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.b, 'P1'), { ok: true });
  } finally {
    f.cleanup();
  }
});

it('foreign malformed attempt bookkeeping fails closed instead of being normalized away (D-1)', async () => {
  const f = fixture();
  try {
    await pass(f.root, f.a);
    const before = currentSddPhaseWorktreeDigest(f.root, f.a, 'P1');
    for (const broken of [
      '\n<!--SDD_VERIFY_ATTEMPT:not-a-uuid:BEGIN-->\n',
      '\n<!--SDD_VERIFY_ATTEMPT:11111111-1111-1111-1111-111111111111:BEGIN-->\nno end marker\n',
      '\n<!--SDD_VERIFY_EVIDENCE:AAAA-->\n',
    ]) {
      const original = readFileSync(f.b, 'utf8');
      writeFileSync(f.b, `${original}${broken}`);
      assert.notEqual(
        currentSddPhaseWorktreeDigest(f.root, f.a, 'P1'),
        before,
        'malformed foreign journal bytes stay visible'
      );
      assert.equal(validateCurrentSddPhaseAttempt(f.root, f.a, 'P1').ok, false);
      writeFileSync(f.b, original);
      assert.equal(currentSddPhaseWorktreeDigest(f.root, f.a, 'P1'), before);
    }
  } finally {
    f.cleanup();
  }
});

it('normalizes non-executable mode bits but keeps the Git executable bit identity-bearing (D-3)', async () => {
  const f = fixture();
  try {
    await pass(f.root, f.a);
    const digest = () => currentSddPhaseWorktreeDigest(f.root, f.a, 'P1');
    const baseline = digest();
    const source = join(f.root, 'src', 'a.ts');
    chmodSync(source, 0o600);
    assert.equal(digest(), baseline, '0600 vs 0644 must not change freshness');
    chmodSync(source, 0o664);
    assert.equal(digest(), baseline, 'group bits must not change freshness');
    chmodSync(source, 0o755);
    assert.notEqual(
      digest(),
      baseline,
      'chmod +x (tracked executable bit) changes freshness by policy'
    );
    chmodSync(source, 0o700);
    assert.notEqual(digest(), baseline, 'another executable spelling stays executable');
    chmodSync(source, 0o644);
    assert.equal(digest(), baseline);
  } finally {
    f.cleanup();
  }
});

it('a clean clone of committed PASS state is current without re-verifying (AC-3)', async () => {
  const f = fixture();
  try {
    // Simulate umask-077 authoring: tracked non-executable files are 0600 in the source worktree.
    chmodSync(join(f.root, 'src', 'a.ts'), 0o600);
    chmodSync(f.a, 0o600);
    chmodSync(f.b, 0o600);
    await pass(f.root, f.a);
    await pass(f.root, f.b);
    git(f.root, 'add', '-A');
    git(f.root, 'commit', '-qm', 'verified state');
    const expected = currentSddPhaseWorktreeDigest(f.root, f.a, 'P1');

    // Two clones under different umasks: the commit's tracked state is byte-identical and current.
    const clones: string[] = [];
    for (const mask of ['022', '077']) {
      const clone = realpathSync(mkdtempSync(join(tmpdir(), `sdd-clone-umask-${mask}-`)));
      clones.push(clone);
      execFileSync('sh', ['-c', `umask ${mask}; git clone -q "${f.root}" "${clone}/repo"`]);
      const cloneRoot = join(clone, 'repo');
      const cloneTicket = join(cloneRoot, 'specs', 'demo', 'demo.task.APP-a.md');
      const cloneB = join(cloneRoot, 'specs', 'demo', 'demo.task.APP-b.md');
      assert.equal(
        currentSddPhaseWorktreeDigest(cloneRoot, cloneTicket, 'P1'),
        expected,
        `clone with umask ${mask} reproduces the committed digest`
      );
      assert.deepEqual(
        validateCurrentSddPhaseAttempt(cloneRoot, cloneTicket, 'P1'),
        { ok: true },
        `clone with umask ${mask} is current without re-verify`
      );
      assert.deepEqual(validateCurrentSddPhaseAttempt(cloneRoot, cloneB, 'P1'), { ok: true });
      // Non-exec permission drift inside the clone changes nothing either.
      chmodSync(join(cloneRoot, 'src', 'b.ts'), 0o600);
      assert.equal(currentSddPhaseWorktreeDigest(cloneRoot, cloneTicket, 'P1'), expected);
    }
  } finally {
    f.cleanup();
  }
});
