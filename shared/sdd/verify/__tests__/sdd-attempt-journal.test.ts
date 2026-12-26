// @file: SDD-owned attempt evidence normalization and fail-closed stats tests.
// @consumers: CI
// @spec: CLI-SDD-VERIFY

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import os from 'node:os';
import { join, relative } from 'node:path';
import { it } from 'node:test';
import { appendExecutionDecision } from '../../deviation.ts';
import { technicalReplanBase } from '../../technical-replan.ts';
import { parseTrackerRows, recomputeRollupProgress, updateTrackerStatus } from '../../tracker.ts';
import { readSddCoverage } from '../../coverage-repository.ts';
import { runCli } from '../../../../cli/__tests__/tool-behavior/run-cli.ts';
import type {
  VerifyRunReport,
  VerifyStepResult,
} from '../../../verify/model/verify-report.type.ts';
import {
  createVerifyCommandIdentity,
  createRepositoryRootCommandIdentity,
} from '../../../verify/reporting/command-identity.ts';
import {
  currentSddPhaseWorktreeDigest,
  inspectSddPhaseAttempt,
  hasHistoricalFullRustAttempt,
  runWithSddAttemptJournal,
  runWithSddAttemptJournalWave,
  validateCurrentSddPhaseAttempt,
  withSddTicketMutation,
} from '../sdd-attempt-journal.ts';

it('admits only DONE phases with complete matching historical Rust process evidence', async () => {
  const f = fixture();
  try {
    writeFileSync(
      f.ticket,
      readFileSync(f.ticket, 'utf8').replace('| P1 | unit | — | [ ] |', '| P1 | unit | — | [x] |')
    );
    const ids = ['clippy-fix', 'format-fix', 'fmt', 'check', 'clippy'];
    const steps = ids.map((id, index) => ({
      id: `rust:${id}` as const,
      plugin: 'rust',
      tags: [],
      needs: index ? [`rust:${ids[index - 1]}` as const] : [],
      executor: 'local' as const,
      effect: index < 2 ? ('repair' as const) : ('observe' as const),
      command: { argv: ['cargo', id], cwd: f.root, timeoutMs: 1000 },
      requires: [],
      timeoutMs: 1000,
      onFailure: 'stop-phase' as const,
    }));
    const plan = {
      phase: 'code',
      trust: { level: 'local-runner' as const, source: 'builtin:rust.phases.code' },
      steps,
    };
    assert.equal(
      hasHistoricalFullRustAttempt(f.root, readFileSync(f.ticket, 'utf8'), 'P1', plan),
      false
    );
    const results = steps.map((step, index) => ({
      ...result('pass', false),
      stepId: step.id,
      plugin: 'rust',
      process: {
        ...result('pass', false).process!,
        identity: `process:rust-${index}`,
        commandIdentity: createVerifyCommandIdentity(step.command, f.root),
      },
    }));
    await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: { ...report(f.root, results), plan },
      }),
    });
    const history = readFileSync(f.ticket, 'utf8');
    assert.equal(hasHistoricalFullRustAttempt(f.root, history, 'P1', plan), true);
    assert.equal(
      hasHistoricalFullRustAttempt(
        f.root,
        history.replace('| P1 | unit | — | [x] |', '| P1 | unit | — | [ ] |'),
        'P1',
        plan
      ),
      false
    );
    const changed = {
      ...plan,
      steps: plan.steps.map((step, index) =>
        index === 3 ? { ...step, command: { ...step.command, argv: ['cargo', 'changed'] } } : step
      ),
    };
    assert.equal(hasHistoricalFullRustAttempt(f.root, history, 'P1', changed), false);
  } finally {
    f.cleanup();
  }
});

it('stales a recheck after a semantic edit to its own execution log', async () => {
  const f = fixture();
  try {
    await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P1',
      mode: 'recheck',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(f.root, [result('pass', true)]),
      }),
    });
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, true);
    const ticket = readFileSync(f.ticket, 'utf8');
    writeFileSync(
      f.ticket,
      ticket.replace(
        '<!--/SECTION:EXECUTION_LOG-->',
        'semantic event\n<!--/SECTION:EXECUTION_LOG-->'
      )
    );
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, false);
  } finally {
    f.cleanup();
  }
});

it('rejects recheck input drift after successful execution and during final rename', async () => {
  for (const point of ['terminal', 'rename'] as const) {
    const f = fixture();
    try {
      let renames = 0;
      const run = () =>
        runWithSddAttemptJournal({
          root: f.root,
          ticketPath: f.ticket,
          sddPhase: 'P1',
          mode: 'recheck',
          terminalIssue: () => {
            if (point === 'terminal') writeFileSync(join(f.root, 'source.ts'), 'changed\n');
            return null;
          },
          runtime: {
            beforeTicketRename: () => {
              if (++renames === 2 && point === 'rename')
                writeFileSync(join(f.root, 'source.ts'), 'changed\n');
            },
          },
          run: async () => ({
            exitCode: 0,
            stdout: '',
            stderr: '',
            report: report(f.root, [result('pass', true)]),
          }),
        });
      if (point === 'rename') await assert.rejects(run(), /recheck inputs changed/);
      else assert.notEqual((await run()).exitCode, 0);
      assert.notEqual(allEvidence(f.ticket).at(-1)!.state, 'PASS');
      assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, false);
    } finally {
      f.cleanup();
    }
  }
});

it('invalidates on semantic journal, requirement, image, Swift, Rust, lock, config and Markdown input edits', () => {
  const f = fixture();
  try {
    const files = [
      'specs/requirements.md',
      'assets/image.png',
      'Sources/View.swift',
      'src/lib.rs',
      'Cargo.lock',
      '.cargo/config.toml',
      'tests/fixture.md',
    ];
    for (const name of files) {
      const file = join(f.root, name);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, Buffer.from([1, 2, 3, 4]));
    }
    const foreignTicket = join(f.root, 'specs', 'other.task.OTHER.md');
    writeFileSync(
      foreignTicket,
      '<!--SECTION:EXECUTION_LOG-->\noriginal event\n<!--/SECTION:EXECUTION_LOG-->\n'
    );
    git(f.root, 'add', '.');
    git(f.root, 'commit', '-qm', 'inputs');
    const digest = () => currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    const before = digest();
    for (const name of files) {
      const file = join(f.root, name);
      const original = readFileSync(file);
      writeFileSync(file, Buffer.from([1, 2, 3, 5]));
      assert.notEqual(digest(), before, name);
      writeFileSync(file, original);
      assert.equal(digest(), before, name);
    }
    writeFileSync(
      foreignTicket,
      '<!--SECTION:EXECUTION_LOG-->\nchanged event\n<!--/SECTION:EXECUTION_LOG-->\n'
    );
    assert.notEqual(digest(), before, 'foreign semantic journal edit');
  } finally {
    f.cleanup();
  }
});

it('opens both wave attempts before execution and does not leave a PASS when the second fails', async () => {
  const f = fixture();
  try {
    let seenDuringRun: unknown;
    const text = readFileSync(f.ticket, 'utf8');
    const section = text.match(/<!--SECTION:PHASE_P1-->[\s\S]*?<!--\/SECTION:PHASE_P1-->/)![0];
    writeFileSync(
      f.ticket,
      text
        .replace('| P1 | unit | — | [ ] |', '| P1 | unit | — | [ ] |\n| P2 | unit | P1 | [ ] |')
        .replace(section, `${section}\n${section.replaceAll('PHASE_P1', 'PHASE_P2')}`)
    );
    const outcomes = await runWithSddAttemptJournalWave({
      root: f.root,
      ticketPath: f.ticket,
      phases: ['P1', 'P2'],
      run: async () => {
        seenDuringRun = allEvidence(f.ticket).map((entry) => [entry.sddPhase, entry.state]);
        return [
          { exitCode: 0, stdout: '', stderr: '', report: report(f.root, [result('pass', true)]) },
          {
            exitCode: 1,
            stdout: '',
            stderr: '',
            report: { ...report(f.root, [result('fail', true)]), verdict: 'fail' },
          },
        ];
      },
    });
    assert.deepEqual(seenDuringRun, [
      ['P1', 'RUNNING'],
      ['P2', 'RUNNING'],
    ]);
    assert.ok(outcomes.every((outcome) => outcome.exitCode !== 0));
    assert.ok(allEvidence(f.ticket).every((entry) => entry.state !== 'PASS'));
  } finally {
    f.cleanup();
  }
});

it('commits a successful same-ticket wave together and rejects source drift', async () => {
  for (const mutate of [false, true]) {
    const f = fixture();
    try {
      const text = readFileSync(f.ticket, 'utf8');
      const section = text.match(/<!--SECTION:PHASE_P1-->[\s\S]*?<!--\/SECTION:PHASE_P1-->/)![0];
      writeFileSync(
        f.ticket,
        text
          .replace('| P1 | unit | — | [ ] |', '| P1 | unit | — | [ ] |\n| P2 | unit | P1 | [ ] |')
          .replace(section, `${section}\n${section.replaceAll('PHASE_P1', 'PHASE_P2')}`)
      );
      const outcomes = await runWithSddAttemptJournalWave({
        root: f.root,
        ticketPath: f.ticket,
        phases: ['P1', 'P2'],
        run: async () => {
          if (mutate) writeFileSync(join(f.root, 'source.ts'), 'export const value = 2;\n');
          return [0, 1].map(() => ({
            exitCode: 0,
            stdout: '',
            stderr: '',
            report: report(f.root, [result('pass', true)]),
          }));
        },
      });
      assert.deepEqual(
        outcomes.map((entry) => entry.exitCode),
        mutate ? [1, 1] : [0, 0]
      );
      assert.deepEqual(
        allEvidence(f.ticket).map((entry) => entry.state),
        mutate ? ['VIOLATION', 'VIOLATION'] : ['PASS', 'PASS']
      );
    } finally {
      f.cleanup();
    }
  }
});

it('never overwrites a competing journal edit or confirms the wave', async () => {
  const f = fixture();
  try {
    await assert.rejects(
      runWithSddAttemptJournalWave({
        root: f.root,
        ticketPath: f.ticket,
        phases: ['P1'],
        run: async () => {
          writeFileSync(
            f.ticket,
            readFileSync(f.ticket, 'utf8').replace(
              '<!--/SECTION:EXECUTION_LOG-->',
              'external note\n<!--/SECTION:EXECUTION_LOG-->'
            )
          );
          return [
            { exitCode: 0, stdout: '', stderr: '', report: report(f.root, [result('pass', true)]) },
          ];
        },
      }),
      /ticket changed during wave/
    );
    assert.match(readFileSync(f.ticket, 'utf8'), /external note/);
    assert.notEqual(allEvidence(f.ticket)[0]!.state, 'PASS');
  } finally {
    f.cleanup();
  }
});

it('atomically installs a prepared canonical edit and rejects a stale expected ticket', async () => {
  const f = fixture();
  try {
    const original = readFileSync(f.ticket, 'utf8');
    const next = original + '\nDecision example\n';
    await withSddTicketMutation(f.root, f.ticket, (replace) => replace(original, next));
    assert.equal(readFileSync(f.ticket, 'utf8'), next);
    await assert.rejects(
      withSddTicketMutation(f.root, f.ticket, (replace) => replace(original, 'stale replacement')),
      /ticket changed since/
    );
    assert.equal(readFileSync(f.ticket, 'utf8'), next);
  } finally {
    f.cleanup();
  }
});

it('rejects a stale facade preflight under the lease before starting any gate or modifying the newer plan', async () => {
  const f = fixture();
  try {
    const preflight = readFileSync(f.ticket, 'utf8');
    const changed = preflight.replace('  - source.ts', '  - replacement.ts');
    writeFileSync(f.ticket, changed);
    let calls = 0;
    await assert.rejects(
      runWithSddAttemptJournal({
        root: f.root,
        ticketPath: f.ticket,
        sddPhase: 'P1',
        expectedTicketContent: preflight,
        run: async () => {
          calls++;
          return {
            exitCode: 0,
            stdout: '',
            stderr: '',
            report: report(f.root, [result('pass', true)]),
          };
        },
      }),
      /SDD_VERIFY_CONTEXT_STALE/
    );
    assert.equal(calls, 0, 'a stale plan must not execute a single old gate');
    assert.equal(
      readFileSync(f.ticket, 'utf8'),
      changed,
      'no obsolete attempt is persisted over the new plan'
    );
    assert.equal(allEvidence(f.ticket).length, 0);
    // The failed precondition releases its lease instead of blocking a fresh context forever.
    await withSddTicketMutation(f.root, f.ticket, () => null);
  } finally {
    f.cleanup();
  }
});

it('preserves a concurrent task edit but never stamps old gates as a current PASS', async () => {
  const f = fixture();
  try {
    const outcome = await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P1',
      run: async () => {
        const oldReport = report(f.root, [result('pass', true)]);
        writeFileSync(
          f.ticket,
          readFileSync(f.ticket, 'utf8').replace('  - source.ts', '  - replacement.ts')
        );
        return { exitCode: 0, stdout: '', stderr: '', report: oldReport };
      },
    });
    assert.equal(outcome.exitCode, 1);
    assert.match(outcome.stderr, /task changed during verification/);
    assert.match(readFileSync(f.ticket, 'utf8'), /  - replacement\.ts/);
    const attempts = allEvidence(f.ticket);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0]!.state, 'VIOLATION');
    assert.equal(attempts[0]!.trust.source, 'ticket-context-drift');
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, false);
    await withSddTicketMutation(f.root, f.ticket, () => null);
  } finally {
    f.cleanup();
  }
});

it('keeps the original ticket after a pre-rename fault and preserves a competing edit', async () => {
  const f = fixture();
  try {
    const original = readFileSync(f.ticket, 'utf8');
    let temporary = '';
    await assert.rejects(
      withSddTicketMutation(f.root, f.ticket, (replace) => replace(original, 'candidate'), {
        beforeRename: (_ticket, temp) => {
          temporary = temp;
          throw new Error('injected pre-rename failure');
        },
      }),
      /injected pre-rename failure/
    );
    assert.equal(readFileSync(f.ticket, 'utf8'), original);
    assert.equal(existsSync(temporary), false, 'owned temporary must be cleaned on failure');
    await assert.rejects(
      withSddTicketMutation(f.root, f.ticket, (replace) => replace(original, 'candidate'), {
        beforeRename: () => {
          writeFileSync(f.ticket, 'competing edit');
        },
      }),
      /ticket bytes changed before atomic rename/
    );
    assert.equal(readFileSync(f.ticket, 'utf8'), 'competing edit');
  } finally {
    f.cleanup();
  }
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();
}

function fixture(canonicalOwner = false): {
  readonly root: string;
  readonly ticket: string;
  readonly cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), 'sdd-attempt-journal-'));
  mkdirSync(join(root, 'specs'));
  const ticket = join(root, 'specs', canonicalOwner ? 'demo.task.work.md' : 'task.md');
  if (canonicalOwner) {
    writeFileSync(
      join(root, 'specs/demo.spec.md'),
      '<!--SECTION:SPEC_ID-->\nDEM\n<!--/SECTION:SPEC_ID-->\n'
    );
  }
  writeFileSync(
    ticket,
    [
      '# Task',
      '<!--SECTION:PHASES_OVERVIEW-->',
      '| ID | Kind | Deps | Status |',
      '|---|---|---|---|',
      '| P1 | unit | — | [ ] |',
      '<!--/SECTION:PHASES_OVERVIEW-->',
      '<!--SECTION:PHASE_P1-->',
      '### P1',
      '- **Target Files:**',
      '  - source.ts',
      '- **Deleted Files:**',
      '  - none',
      '<!--/SECTION:PHASE_P1-->',
      '<!--SECTION:EXECUTION_LOG-->',
      '<!--/SECTION:EXECUTION_LOG-->',
      '',
    ].join('\n')
  );
  writeFileSync(
    join(root, 'source.ts'),
    `${canonicalOwner ? '// @spec: DEM\n' : ''}export const value = 1;\n`
  );
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'fixture');
  return { root, ticket, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

it('does not stale a PASS when a sanctioned .claude/tmp payload appears afterwards (N12)', async () => {
  const f = fixture();
  try {
    const verify = () =>
      runWithSddAttemptJournal({
        root: f.root,
        ticketPath: f.ticket,
        sddPhase: 'P1',
        run: async () => ({
          exitCode: 0,
          stdout: '',
          stderr: '',
          report: report(f.root, [result('pass', true)]),
        }),
      });
    await verify();
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, true);
    mkdirSync(join(f.root, '.claude/tmp'), { recursive: true });
    writeFileSync(join(f.root, '.claude/tmp/p1-handoff.txt'), 'handoff payload');
    assert.equal(
      validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok,
      true,
      'a one-shot CLI payload is not verified scope'
    );
    writeFileSync(join(f.root, 'source.ts'), 'export const value = 2;\n');
    const stale = validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1');
    assert.equal(stale.ok, false, 'a real code edit still stales the receipt');
    if (!stale.ok) {
      assert.match(stale.issue, /stale after worktree changed/);
      assert.match(stale.issue, /\.claude\/tmp\//, 'the diagnostic names the exclusion (N13/P8)');
      assert.match(stale.issue, /sdd-verify/, 'the diagnostic names the recovery command');
    }
  } finally {
    f.cleanup();
  }
});

it('still hashes a TRACKED .claude/tmp file — only untracked scratch payloads are excluded (N12)', () => {
  const f = fixture();
  try {
    mkdirSync(join(f.root, '.claude/tmp'), { recursive: true });
    writeFileSync(join(f.root, '.claude/tmp/tracked.txt'), 'v1');
    git(f.root, 'add', '.claude/tmp/tracked.txt');
    git(f.root, 'commit', '-qm', 'tracked scratch');
    const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    writeFileSync(join(f.root, '.claude/tmp/tracked.txt'), 'v2');
    const after = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    assert.notEqual(before, after, 'tracked bytes under .claude/tmp stay verified scope');
  } finally {
    f.cleanup();
  }
});

it('keeps an earlier phase identity stable across a declared later literal-bracket deletion', () => {
  const f = fixture();
  try {
    const later = join(f.root, '[old].ts');
    writeFileSync(later, 'export const old = 1;\n');
    writeFileSync(
      f.ticket,
      readFileSync(f.ticket, 'utf8')
        .replace('| P1 | unit | — | [ ] |', '| P1 | unit | — | [ ] |\n| P2 | code | P1 | [ ] |')
        .replace(
          '<!--SECTION:EXECUTION_LOG-->',
          '<!--SECTION:PHASE_P2-->\n- **Target Files:** none\n- **Deleted Files:** `[old].ts`\n<!--/SECTION:PHASE_P2-->\n<!--SECTION:EXECUTION_LOG-->'
        )
    );
    git(f.root, 'add', '.');
    git(f.root, 'commit', '-qm', 'declare later deletion');
    const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    unlinkSync(later);
    assert.equal(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before);
    writeFileSync(join(f.root, 'source.ts'), 'export const value = 2;\n');
    assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before);
  } finally {
    f.cleanup();
  }
});

function evidence(ticket: string): Record<string, unknown> {
  const match = /<!--SDD_VERIFY_EVIDENCE:([A-Za-z0-9_-]+)-->/.exec(readFileSync(ticket, 'utf8'));
  assert.ok(match);
  return JSON.parse(Buffer.from(match[1]!, 'base64url').toString('utf8'));
}

function allEvidence(ticket: string): readonly Record<string, any>[] {
  return [
    ...readFileSync(ticket, 'utf8').matchAll(/<!--SDD_VERIFY_EVIDENCE:([A-Za-z0-9_-]+)-->/g),
  ].map((match) => JSON.parse(Buffer.from(match[1]!, 'base64url').toString('utf8')));
}

function lockOwnerPath(root: string, ticket: string): string {
  const id = createHash('sha256').update('specs/task.md').digest('hex');
  return join(root, '.git', 'gennady', 'sdd-attempts', id, 'owner.json');
}

it('releases the lease when initial freshness calculation fails, allowing a corrected retry', async () => {
  const f = fixture();
  try {
    const original = readFileSync(f.ticket, 'utf8');
    writeFileSync(f.ticket, original.replace('SECTION:PHASES_OVERVIEW', 'SECTION:BROKEN_OVERVIEW'));
    let calls = 0;
    const verify = () =>
      runWithSddAttemptJournal({
        root: f.root,
        ticketPath: f.ticket,
        sddPhase: 'P1',
        run: async () => {
          calls++;
          return {
            exitCode: 0,
            stdout: '',
            stderr: '',
            report: report(f.root, [result('pass', true)]),
          };
        },
      });
    await assert.rejects(verify(), /SDD_VERIFY_ATTEMPT_SCOPE_INVALID/);
    assert.equal(calls, 0);
    assert.equal(existsSync(lockOwnerPath(f.root, f.ticket)), false);
    assert.equal(readFileSync(f.ticket, 'utf8').includes('SDD_VERIFY_EVIDENCE:'), false);
    writeFileSync(f.ticket, original);
    assert.equal((await verify()).exitCode, 0);
    assert.equal(calls, 1);
  } finally {
    f.cleanup();
  }
});

it('does not block a current attempt or exclude files using malformed downstream declarations', async () => {
  for (const later of [
    '<!--SECTION:PHASE_P2-->\n- **Target Files:** `src/`, `source.ts`\n<!--/SECTION:PHASE_P2-->\n',
    '',
  ]) {
    const f = fixture();
    try {
      writeFileSync(
        f.ticket,
        readFileSync(f.ticket, 'utf8')
          .replace('| P1 | unit | — | [ ] |', '| P1 | unit | — | [ ] |\n| P2 | code | P1 | [ ] |')
          .replace('<!--SECTION:EXECUTION_LOG-->', later + '<!--SECTION:EXECUTION_LOG-->')
      );
      const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
      const outcome = await runWithSddAttemptJournal({
        root: f.root,
        ticketPath: f.ticket,
        sddPhase: 'P1',
        run: async () => ({
          exitCode: 0,
          stdout: '',
          stderr: '',
          report: report(f.root, [result('pass', true)]),
        }),
      });
      assert.equal(outcome.exitCode, 0);
      assert.equal(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before);
      writeFileSync(join(f.root, 'source.ts'), 'export const value = 2;\n');
      assert.notEqual(
        currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'),
        before,
        'a partially parsed future list must not suppress source freshness'
      );
    } finally {
      f.cleanup();
    }
  }
});

it('replan stales old prerequisite proof and can recover by re-verifying DONE without erasing any attempt', async () => {
  const f = fixture(true);
  try {
    mkdirSync(join(f.root, 'src'));
    writeFileSync(join(f.root, 'src/source.ts'), '// @spec: DEM\nexport const value = 1;\n');
    const initial = readFileSync(f.ticket, 'utf8')
      .replace(
        '# Task',
        '# Task\n<!--SECTION:META-->\n- **Task-ID:** DEM-work\n- **Status:** [~] IN_PROGRESS\n<!--/SECTION:META-->'
      )
      .replace('| P1 | unit | — | [ ] |', '| P1 | unit | — | [ ] |\n| P2 | code | P1 | [ ] |')
      .replace('  - source.ts', '  - src/source.ts')
      .replace(
        '<!--SECTION:EXECUTION_LOG-->',
        '<!--SECTION:PHASE_P2-->\n- **Target Files:**\n  - src/later.ts\n- **Inputs:** P1 handoff\n<!--/SECTION:PHASE_P2-->\n<!--SECTION:EXECUTION_LOG-->\n### Round 1 — active\n#### P1\n- [ ] `<ts>` DONE\n**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]\n#### P2\n- [ ] `<ts>` DONE\n**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]'
      );
    writeFileSync(f.ticket, initial);
    const verify = (phase: string) =>
      runWithSddAttemptJournal({
        root: f.root,
        ticketPath: f.ticket,
        sddPhase: phase,
        run: async () => ({
          exitCode: 0,
          stdout: '',
          stderr: '',
          report: report(f.root, [result('pass', true)]),
        }),
      });
    await verify('P1');
    const done = runCli(
      [
        'sdd-log',
        relative(f.root, f.ticket),
        'complete',
        'artifacts: [src/source.ts]; decisions: []; open: []; deviations: []',
        '--phase',
        'P1',
      ],
      f.root
    );
    assert.equal(done.exitCode, 0, done.stdout + done.stderr);
    const before = readFileSync(f.ticket, 'utf8');
    const oldAttempt = allEvidence(f.ticket)[0];
    mkdirSync(join(f.root, '.claude/tmp'), { recursive: true });
    writeFileSync(
      join(f.root, '.claude/tmp/replan.json'),
      JSON.stringify({
        id: 'RP-helper',
        base: technicalReplanBase(before),
        reason: 'Extract a helper',
        evidence: 'The downstream caller needs normalization',
        addTargets: ['src/helper.ts'],
        dependencies: ['P1'],
      })
    );
    const replan = runCli(
      [
        'sdd-log',
        relative(f.root, f.ticket),
        'replan',
        '--phase',
        'P2',
        '--payload-file',
        '.claude/tmp/replan.json',
      ],
      f.root
    );
    assert.equal(replan.exitCode, 0, replan.stdout + replan.stderr);
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, false);
    assert.deepEqual(
      allEvidence(f.ticket)[0],
      oldAttempt,
      'stale history remains byte-semantic intact'
    );
    await verify('P1');
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, true);
    assert.match(readFileSync(f.ticket, 'utf8'), /\| P1 \| unit \| — \| \[x\] \|/);
    assert.equal(allEvidence(f.ticket).length, 2);
    writeFileSync(join(f.root, 'src/helper.ts'), 'export const helper = 1;\n');
    writeFileSync(join(f.root, 'src/later.ts'), 'export const later = 2;\n');
    assert.equal(
      validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok,
      true,
      'downstream owned creation does not deadlock the prefix'
    );
    await verify('P2');
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P2').ok, true);
    assert.equal(allEvidence(f.ticket).length, 3);
    assert.deepEqual(allEvidence(f.ticket)[0], oldAttempt);
  } finally {
    f.cleanup();
  }
});

it('keeps P1 proof current after a downstream decision and operator verdict, but not semantic decision or plan edits', async () => {
  const f = fixture(true);
  try {
    const decision = {
      id: 'DEM-DL-1',
      what: 'Bound retry',
      why: 'Preserve the caller contract',
      where: 'source.ts',
      evidence: 'Caller needs bounded recovery',
      alternative: 'Unbounded retries violate behavior',
      verify: 'Run phase verification',
    };
    const initial =
      readFileSync(f.ticket, 'utf8')
        .replace(
          '# Task',
          '# Task\n<!--SECTION:META-->\n- **Task-ID:** DEM-work\n- **Status:** [~] IN_PROGRESS\n<!--/SECTION:META-->'
        )
        .replace('| P1 | unit | — | [ ] |', '| P1 | unit | — | [ ] |\n| P2 | code | P1 | [ ] |')
        .replace(
          '<!--SECTION:EXECUTION_LOG-->',
          '<!--SECTION:PHASE_P2-->\n### P2\n- **Target Files:**\n  - later.ts\n<!--/SECTION:PHASE_P2-->\n<!--SECTION:EXECUTION_LOG-->\n### Round 1 — active\n#### P1\n- [ ] `<ts>` DONE\n**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]\n#### P2\n- [ ] `<ts>` DONE\n**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]'
        ) + '\n<!--SECTION:DECISION_LOG-->\n<!--/SECTION:DECISION_LOG-->\n';
    const prepared = appendExecutionDecision(initial, decision, 'P1', '2026-10-26');
    assert.equal(prepared.ok, true);
    if (!prepared.ok) return;
    writeFileSync(f.ticket, prepared.content);
    await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(f.root, [result('pass', true)]),
      }),
    });
    const complete = runCli(
      [
        'sdd-log',
        relative(f.root, f.ticket),
        'complete',
        'artifacts: [source.ts]; decisions: [bounded retry]; open: []; deviations: [DEM-DL-1]',
        '--phase',
        'P1',
      ],
      f.root
    );
    assert.equal(complete.exitCode, 0, complete.stdout + complete.stderr);
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, true);
    mkdirSync(join(f.root, '.claude/tmp'), { recursive: true });
    writeFileSync(
      join(f.root, '.claude/tmp/decision.json'),
      JSON.stringify({ ...decision, id: 'DEM-DL-2', what: 'Implement the downstream phase' })
    );
    const downstream = runCli(
      [
        'sdd-log',
        relative(f.root, f.ticket),
        'decision',
        '--phase',
        'P2',
        '--payload-file',
        '.claude/tmp/decision.json',
      ],
      f.root
    );
    assert.equal(downstream.exitCode, 0, downstream.stdout + downstream.stderr);
    assert.deepEqual(
      validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1'),
      { ok: true },
      'a downstream choice must not stale P1'
    );
    writeFileSync(join(f.root, 'later.ts'), '// @spec: DEM\nexport const later = 2;\n');
    await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P2',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(f.root, [result('pass', true)]),
      }),
    });
    const completeP2 = runCli(
      [
        'sdd-log',
        relative(f.root, f.ticket),
        'complete',
        'artifacts: [later.ts]; decisions: [downstream]; open: []; deviations: [DEM-DL-2]',
        '--phase',
        'P2',
      ],
      f.root
    );
    assert.equal(completeP2.exitCode, 0, completeP2.stdout + completeP2.stderr);
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P2'), { ok: true });
    const verdict = runCli(
      ['sdd-log', relative(f.root, f.ticket), 'deviation-verdict', 'DEM-DL-1', 'accepted'],
      f.root
    );
    assert.equal(verdict.exitCode, 0, verdict.stdout + verdict.stderr);
    assert.deepEqual(
      validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1'),
      { ok: true },
      'review metadata must not stale code proof'
    );
    assert.deepEqual(
      validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P2'),
      { ok: true },
      'end-of-batch upstream acceptance must not stale completed downstream proof'
    );
    const stable = readFileSync(f.ticket, 'utf8');
    for (const tampered of [
      stable.replace('what: Bound retry;', 'what: Unbounded retry;'),
      stable.replace('[verdict: accepted]', '[verdict: rework]'),
      stable.replace('[verdict: accepted]', '[verdict: rolled-back]'),
      stable.replace('  - source.ts', '  - other.ts'),
      stable.replace('DEM-DL-2 ', 'DEM-DL-2 malformed '),
      stable.replace(
        '<!--/SECTION:DECISION_LOG-->',
        'DEM-DL-2 ordinary duplicate\n<!--/SECTION:DECISION_LOG-->'
      ),
      stable.replace(
        '<!--/SECTION:DECISION_LOG-->',
        'DEM-DL-9 global product change\n<!--/SECTION:DECISION_LOG-->'
      ),
    ]) {
      writeFileSync(f.ticket, tampered);
      assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, false);
      assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P2').ok, false);
      writeFileSync(f.ticket, stable);
    }
  } finally {
    f.cleanup();
  }
});

it('serializes a competing mutation after final validation and shares the Verify lock', async () => {
  const f = fixture();
  try {
    const original = readFileSync(f.ticket, 'utf8');
    let overlap: Promise<unknown> | undefined;
    let secondEntered = false;
    await withSddTicketMutation(
      f.root,
      f.ticket,
      (replace) => replace(original, original + '\nA\n'),
      {
        afterValidation: () => {
          overlap = assert.rejects(
            withSddTicketMutation(f.root, f.ticket, (replace) => {
              secondEntered = true;
              replace(original, 'B');
            }),
            /SDD_VERIFY_ATTEMPT_ACTIVE/
          );
        },
      }
    );
    await overlap;
    assert.equal(secondEntered, false);
    assert.equal(readFileSync(f.ticket, 'utf8'), original + '\nA\n');
    await assert.rejects(
      withSddTicketMutation(f.root, f.ticket, (replace) => replace(original, 'stale B')),
      /changed since/
    );
    writeFileSync(f.ticket, original);
    await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P1',
      run: async () => {
        await assert.rejects(
          withSddTicketMutation(f.root, f.ticket, () => {
            throw new Error('must not enter');
          }),
          /SDD_VERIFY_ATTEMPT_ACTIVE/
        );
        return {
          exitCode: 0,
          stdout: '',
          stderr: '',
          report: report(f.root, [result('pass', true)]),
        };
      },
    });
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1'), { ok: true });
  } finally {
    f.cleanup();
  }
});

it('shares the same ticket lease from a nested cwd and allows nested decision writes after release', async () => {
  const f = fixture();
  try {
    const initial =
      readFileSync(f.ticket, 'utf8').replace(
        '<!--SECTION:EXECUTION_LOG-->',
        '<!--SECTION:EXECUTION_LOG-->\n### Round 1 — active\n#### P1\n- [ ] `<ts>` DONE\n**Handoff →** artifacts: [...]; decisions: [...]; open: [...]; deviations: [...]'
      ) + '\n<!--SECTION:DECISION_LOG-->\n<!--/SECTION:DECISION_LOG-->\n';
    writeFileSync(f.ticket, initial);
    const nested = join(f.root, 'specs');
    await withSddTicketMutation(f.root, f.ticket, async () => {
      await assert.rejects(
        withSddTicketMutation(nested, f.ticket, () => assert.fail('second lease')),
        /SDD_VERIFY_ATTEMPT_ACTIVE/
      );
      const blocked = runCli(['sdd-log', 'task.md', 'line', 'bounded progress'], nested);
      assert.equal(blocked.exitCode, 1, blocked.stdout + blocked.stderr);
      assert.match(blocked.stdout, /SDD_VERIFY_ATTEMPT_ACTIVE/);
      assert.equal(readFileSync(f.ticket, 'utf8'), initial);
    });
    mkdirSync(join(nested, '.claude/tmp'), { recursive: true });
    writeFileSync(
      join(nested, '.claude/tmp/decision.json'),
      JSON.stringify({
        id: 'DEM-DL-1',
        what: 'Bound retry',
        why: 'Preserve caller',
        where: 'source.ts',
        evidence: 'Caller expectation',
        alternative: 'Unbounded retry breaks behavior',
        verify: 'Phase verification',
      })
    );
    const recorded = runCli(
      [
        'sdd-log',
        'task.md',
        'decision',
        '--phase',
        'P1',
        '--payload-file',
        '.claude/tmp/decision.json',
      ],
      nested
    );
    assert.equal(recorded.exitCode, 0, recorded.stdout + recorded.stderr);
    assert.match(readFileSync(f.ticket, 'utf8'), /DEM-DL-1.*phase: P1/);
    assert.equal(existsSync(join(nested, '.claude/tmp/decision.json')), false);
  } finally {
    f.cleanup();
  }
});

it('renews the mutation lease timestamp without changing its owner identity', async () => {
  const f = fixture();
  try {
    await withSddTicketMutation(
      f.root,
      f.ticket,
      async () => {
        const before = JSON.parse(readFileSync(lockOwnerPath(f.root, f.ticket), 'utf8'));
        await new Promise((resolve) => setTimeout(resolve, 40));
        const after = JSON.parse(readFileSync(lockOwnerPath(f.root, f.ticket), 'utf8'));
        assert.ok(
          Date.parse(after.heartbeatAt) > Date.parse(before.heartbeatAt),
          'heartbeat must renew lease time'
        );
        assert.equal(after.token, before.token);
        assert.equal(after.runId, before.runId);
      },
      { heartbeatMs: 5 }
    );
  } finally {
    f.cleanup();
  }
});

function result(status: VerifyStepResult['status'], withStats: boolean): VerifyStepResult {
  return {
    stepId: 'node:unit',
    plugin: 'node',
    status,
    exitCode: status === 'pass' ? 0 : 1,
    durationMs: 4,
    output: '',
    process: {
      schema: 'gennady.verify-process.v1',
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
    ...(withStats
      ? {
          testStats: {
            schema: 'gennady.verify-test-stats.v1' as const,
            policy: 'required' as const,
            protocol: 'node-test-summary-v1',
            runner: 'node:test',
            source: 'fixture:node-test',
            executed: 1,
            passed: status === 'pass' ? 1 : 0,
            failed: status === 'pass' ? 0 : 1,
            skipped: 0,
          },
        }
      : {}),
  };
}

function report(root: string, results: readonly VerifyStepResult[]): VerifyRunReport {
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
            protocol: 'node-test-summary-v1',
            runner: 'node:test',
            source: 'fixture:node-test',
          },
          timeoutMs: 1_000,
          onFailure: 'stop-phase',
        },
      ],
    },
    results,
    mutations: [],
    evidence: [],
    rules: { digest: `sha256:${'b'.repeat(64)}`, required: [], suggested: [], skipped: [] },
    verdict: 'pass',
  };
}

it('normalizes repeated test-step attempts to the latest plan-ordered stats record', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const outcome = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('fail', true), result('pass', true)]),
      }),
    });
    assert.equal(outcome.exitCode, 0);
    const record = evidence(ticket);
    assert.equal(record.state, 'PASS');
    assert.deepEqual(record.testStats, [
      { stepId: 'node:unit', ...result('pass', true).testStats },
    ]);
    assert.deepEqual(
      record.processes.map((process: { status: string }) => process.status),
      ['fail', 'pass']
    );
    assert.equal(record.projection.totalProcesses, 2);
    assert.match(record.processes[0].identity, /^process:/u);
    assert.equal(
      record.processes[0].commandIdentity,
      createVerifyCommandIdentity({ argv: ['node', '--test'], cwd: root, timeoutMs: 1_000 }, root)
    );
    assert.notEqual(record.processes[0].identity, record.processes[0].commandIdentity);
  } finally {
    cleanup();
  }
});

it('keeps historical attempts without commandIdentity readable while new attempts persist it', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('pass', true)]),
      }),
    });
    const ticketText = readFileSync(ticket, 'utf8');
    const matches = [...ticketText.matchAll(/<!--SDD_VERIFY_EVIDENCE:([A-Za-z0-9_-]+)-->/g)];
    const latest = matches.at(-1)!;
    const record = JSON.parse(Buffer.from(latest[1]!, 'base64url').toString('utf8'));
    delete record.processes[0].commandIdentity;
    const historical = ticketText.replace(
      latest[0],
      `<!--SDD_VERIFY_EVIDENCE:${Buffer.from(JSON.stringify(record)).toString('base64url')}-->`
    );
    writeFileSync(ticket, historical);
    assert.deepEqual(inspectSddPhaseAttempt(historical, 'P1'), { ok: true, state: 'PASS' });
  } finally {
    cleanup();
  }
});

it('preserves remote/command-less results and never invents identity from authored plan argv', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const processResult = result('pass', true);
    const process = { ...processResult.process! };
    delete process.commandIdentity;
    const original = report(root, [{ ...processResult, process }]);
    const commandless = {
      ...original,
      plan: {
        ...original.plan,
        steps: original.plan.steps.map(({ command: _command, ...step }) => step),
      },
    };
    const outcome = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', report: commandless }),
    });
    assert.equal(outcome.exitCode, 0);
    const record = evidence(ticket);
    assert.equal(record.state, 'PASS');
    assert.equal(record.processes[0].identity, process.identity);
    assert.equal(record.processes[0].commandIdentity, undefined);
  } finally {
    cleanup();
  }
});

it('proves only the latest PASS attempt while its final repository identity is current', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('pass', true)]),
      }),
    });
    assert.deepEqual(inspectSddPhaseAttempt(readFileSync(ticket, 'utf8'), 'P1'), {
      ok: true,
      state: 'PASS',
    });
    assert.deepEqual(validateCurrentSddPhaseAttempt(root, ticket, 'P1'), { ok: true });

    writeFileSync(join(root, 'source.ts'), 'export const value = 2;\n');
    const stale = validateCurrentSddPhaseAttempt(root, ticket, 'P1');
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.match(stale.issue, /stale after worktree changed/);
  } finally {
    cleanup();
  }
});

it('does not self-stale after the CLI-owned phase completion transition', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    writeFileSync(
      ticket,
      [
        '# Task',
        '<!--SECTION:META-->',
        '- **Status:** [~] IN_PROGRESS',
        '<!--/SECTION:META-->',
        '<!--SECTION:PHASES_OVERVIEW-->',
        '| ID | Kind | Deps | Status |',
        '|---|---|---|---|',
        '| P1 | impl | — | [ ] |',
        '<!--/SECTION:PHASES_OVERVIEW-->',
        '<!--SECTION:EXECUTION_LOG-->',
        '### Round 1 — active',
        '#### P1',
        '- [ ] `<ts>` DONE',
        '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]',
        '<!--/SECTION:EXECUTION_LOG-->',
        '',
      ].join('\n')
    );
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('pass', true)]),
      }),
    });
    const completed = readFileSync(ticket, 'utf8')
      .replace('| P1 | impl | — | [ ] |', '| P1 | impl | — | [x] |')
      .replace('- [ ] `<ts>` DONE', '- [x] `2026-01-01T00:00:00.000Z` DONE')
      .replace(
        '**Handoff →** artifacts: [...]; decisions: [...]; open: [...]',
        '**Handoff →** artifacts: [source.ts]; decisions: [none]; open: [none]'
      );
    writeFileSync(ticket, completed);
    assert.deepEqual(validateCurrentSddPhaseAttempt(root, ticket, 'P1'), { ok: true });
    git(root, 'add', 'specs/task.md');
    assert.deepEqual(validateCurrentSddPhaseAttempt(root, ticket, 'P1'), { ok: true });

    git(root, 'add', '.');
    git(root, 'commit', '-m', 'complete verified phase');
    assert.deepEqual(validateCurrentSddPhaseAttempt(root, ticket, 'P1'), { ok: true });

    writeFileSync(join(root, 'source.ts'), 'export const value = 2;\n');
    const stale = validateCurrentSddPhaseAttempt(root, ticket, 'P1');
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.match(stale.issue, /stale after worktree changed/);
  } finally {
    cleanup();
  }
});

it('keeps a verified deletion current across its exact commit and stales on reappearance', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    unlinkSync(join(root, 'source.ts'));
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('pass', true)]),
      }),
    });
    assert.deepEqual(validateCurrentSddPhaseAttempt(root, ticket, 'P1'), { ok: true });

    git(root, 'add', '-A');
    git(root, 'commit', '-m', 'commit verified deletion and evidence');
    assert.deepEqual(validateCurrentSddPhaseAttempt(root, ticket, 'P1'), { ok: true });

    writeFileSync(join(root, 'source.ts'), 'export const value = 1;\n');
    const stale = validateCurrentSddPhaseAttempt(root, ticket, 'P1');
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.match(stale.issue, /stale after worktree changed/);
  } finally {
    cleanup();
  }
});

it('turns a promised required test step without normalized stats into VIOLATION', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const outcome = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('pass', false)]),
      }),
    });
    assert.equal(outcome.exitCode, 1);
    assert.match(outcome.stderr, /SDD_VERIFY_ATTEMPT_EVIDENCE_INVALID/);
    assert.equal(evidence(ticket).state, 'VIOLATION');
  } finally {
    cleanup();
  }
});

it('persists an unexpected runner exception as VIOLATION instead of a readiness BLOCKED claim', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const outcome = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => {
        throw new Error('injected runner defect');
      },
    });
    assert.equal(outcome.exitCode, 1);
    assert.match(outcome.stderr, /injected runner defect/);
    assert.equal(evidence(ticket).state, 'VIOLATION');
  } finally {
    cleanup();
  }
});

it('recomputes normalized terminal freshness after repairs without self-staling on its journal', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => {
        writeFileSync(join(root, 'source.ts'), 'export const value = 2;\n');
        return {
          exitCode: 0,
          stdout: '',
          stderr: '',
          report: report(root, [result('pass', true)]),
        };
      },
    });
    const first = allEvidence(ticket)[0]!;
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('pass', true)]),
      }),
    });
    const second = allEvidence(ticket)[1]!;
    assert.equal(second.identity.worktreeDigest, first.identity.worktreeDigest);

    writeFileSync(join(root, 'source.ts'), 'export const value = 3;\n');
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(root, [result('pass', true)]),
      }),
    });
    const third = allEvidence(ticket)[2]!;
    assert.notEqual(third.identity.worktreeDigest, first.identity.worktreeDigest);
  } finally {
    cleanup();
  }
});

it('refuses to overwrite a ticket replaced immediately before atomic rename', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const original = `${ticket}.original`;
    await assert.rejects(
      runWithSddAttemptJournal({
        root,
        ticketPath: ticket,
        sddPhase: 'P1',
        runtime: {
          beforeTicketRename: () => {
            renameSync(ticket, original);
            writeFileSync(ticket, 'foreign replacement\n');
          },
        },
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      }),
      /SDD_VERIFY_ATTEMPT_UNSAFE/
    );
    assert.equal(readFileSync(ticket, 'utf8'), 'foreign replacement\n');
    assert.match(readFileSync(original, 'utf8'), /SECTION:EXECUTION_LOG/);
  } finally {
    cleanup();
  }
});

it('never removes a substituted ticket temporary path during failed cleanup', async () => {
  const { root, ticket, cleanup } = fixture();
  let substituted = '';
  try {
    await assert.rejects(
      runWithSddAttemptJournal({
        root,
        ticketPath: ticket,
        sddPhase: 'P1',
        runtime: {
          beforeTicketRename: (_ticketPath, temporaryPath) => {
            substituted = temporaryPath;
            unlinkSync(temporaryPath);
            writeFileSync(temporaryPath, 'foreign temporary\n');
          },
        },
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      }),
      /temporary file identity changed/
    );
    assert.notEqual(substituted, '');
    assert.equal(readFileSync(substituted, 'utf8'), 'foreign temporary\n');
    assert.match(readFileSync(ticket, 'utf8'), /^# Task/);
  } finally {
    cleanup();
  }
});

it('fails freshness normalization on malformed or mismatched attempt markers', async () => {
  for (const marker of [
    '<!--SDD_VERIFY_ATTEMPT:a:BEGIN-->\nunsafe\n<!--SDD_VERIFY_ATTEMPT:b:END-->',
    '<!--SDD_VERIFY_ATTEMPT:a:BEGIN',
  ]) {
    const { root, ticket, cleanup } = fixture();
    try {
      const corrupted = readFileSync(ticket, 'utf8').replace(
        '<!--/SECTION:EXECUTION_LOG-->',
        `${marker}\n<!--/SECTION:EXECUTION_LOG-->`
      );
      writeFileSync(ticket, corrupted);
      await assert.rejects(
        runWithSddAttemptJournal({
          root,
          ticketPath: ticket,
          sddPhase: 'P1',
          run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        }),
        /SDD_VERIFY_ATTEMPT_CORRUPT/
      );
      assert.equal(readFileSync(ticket, 'utf8'), corrupted);
    } finally {
      cleanup();
    }
  }
});

it('rechecks a remote stale owner immediately before recovery deletion', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const ownerPath = lockOwnerPath(root, ticket);
    mkdirSync(join(ownerPath, '..'), { recursive: true });
    const stale = {
      schema: 'gennady.sdd-verify-attempt-lock.v1',
      runId: 'remote-run',
      token: 'remote-token',
      hostname: 'other-host',
      pid: 1,
      heartbeatAt: '2020-01-01T00:00:00.000Z',
    };
    writeFileSync(ownerPath, `${JSON.stringify(stale)}\n`);
    await assert.rejects(
      runWithSddAttemptJournal({
        root,
        ticketPath: ticket,
        sddPhase: 'P1',
        runtime: {
          beforeStaleOwnerRecheck: () =>
            writeFileSync(
              ownerPath,
              `${JSON.stringify({ ...stale, heartbeatAt: new Date().toISOString() })}\n`
            ),
        },
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      }),
      /SDD_VERIFY_ATTEMPT_ACTIVE/
    );
    assert.equal(JSON.parse(readFileSync(ownerPath, 'utf8')).token, 'remote-token');
  } finally {
    cleanup();
  }
});

it('does not let a heartbeat atomic rename overwrite a replacement owner token', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const ownerPath = lockOwnerPath(root, ticket);
    let replaced = false;
    const outcome = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      runtime: {
        heartbeatMs: 5,
        beforeOwnerRename: () => {
          if (replaced) return;
          replaced = true;
          const current = JSON.parse(readFileSync(ownerPath, 'utf8')) as Record<string, unknown>;
          writeFileSync(
            ownerPath,
            `${JSON.stringify({
              ...current,
              token: 'replacement-token',
              hostname: os.hostname(),
              pid: process.pid,
              heartbeatAt: new Date().toISOString(),
            })}\n`
          );
        },
      },
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
          exitCode: 0,
          stdout: '',
          stderr: '',
          report: report(root, [result('pass', true)]),
        };
      },
    });
    assert.equal(outcome.exitCode, 1);
    assert.equal(JSON.parse(readFileSync(ownerPath, 'utf8')).token, 'replacement-token');
    assert.equal(evidence(ticket).state, 'VIOLATION');
  } finally {
    cleanup();
  }
});

it('does not remove a substituted owner temporary path during heartbeat cleanup', async () => {
  const { root, ticket, cleanup } = fixture();
  let substituted = '';
  try {
    const ownerPath = lockOwnerPath(root, ticket);
    let replaced = false;
    const outcome = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      runtime: {
        heartbeatMs: 5,
        beforeOwnerRename: (temporaryPath) => {
          if (replaced) return;
          replaced = true;
          substituted = temporaryPath;
          unlinkSync(temporaryPath);
          writeFileSync(temporaryPath, 'foreign temporary\n');
          const current = JSON.parse(readFileSync(ownerPath, 'utf8')) as Record<string, unknown>;
          writeFileSync(
            ownerPath,
            `${JSON.stringify({ ...current, token: 'replacement-token' })}\n`
          );
        },
      },
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
          exitCode: 0,
          stdout: '',
          stderr: '',
          report: report(root, [result('pass', true)]),
        };
      },
    });
    assert.equal(outcome.exitCode, 1);
    assert.notEqual(substituted, '');
    assert.equal(existsSync(substituted), true);
    assert.equal(readFileSync(substituted, 'utf8'), 'foreign temporary\n');
    assert.equal(JSON.parse(readFileSync(ownerPath, 'utf8')).token, 'replacement-token');
  } finally {
    cleanup();
  }
});

it('rejects unsafe persisted scalars without leaking authored values', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const before = readFileSync(ticket, 'utf8');
    await assert.rejects(
      runWithSddAttemptJournal({
        root,
        ticketPath: ticket,
        sddPhase: 'P1\nforged',
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      }),
      /sddPhase contains control characters/
    );
    assert.equal(readFileSync(ticket, 'utf8'), before);

    const unsafeReports: VerifyRunReport[] = [];
    const unsafeTrust = report(root, [result('pass', true)]);
    unsafeReports.push({
      ...unsafeTrust,
      plan: {
        ...unsafeTrust.plan,
        trust: { level: 'local-runner', source: '/Users/operator/private-config' },
      },
    });
    const unsafeStep = report(root, [result('pass', true)]);
    unsafeReports.push({
      ...unsafeStep,
      plan: {
        ...unsafeStep.plan,
        steps: [{ ...unsafeStep.plan.steps[0]!, id: 'x'.repeat(257) }],
      },
      results: [{ ...unsafeStep.results[0]!, stepId: 'x'.repeat(257) }],
    });
    const unsafeStats = report(root, [result('pass', true)]);
    unsafeReports.push({
      ...unsafeStats,
      plan: {
        ...unsafeStats.plan,
        steps: [
          {
            ...unsafeStats.plan.steps[0]!,
            testStats: {
              ...unsafeStats.plan.steps[0]!.testStats!,
              source: 'password=hunter2',
            },
          },
        ],
      },
      results: [
        {
          ...unsafeStats.results[0]!,
          testStats: { ...unsafeStats.results[0]!.testStats!, source: 'password=hunter2' },
        },
      ],
    });
    for (const unsafeReport of unsafeReports) {
      const outcome = await runWithSddAttemptJournal({
        root,
        ticketPath: ticket,
        sddPhase: 'P1',
        run: async () => ({ exitCode: 0, stdout: '', stderr: '', report: unsafeReport }),
      });
      assert.equal(outcome.exitCode, 1);
    }
    const persisted = readFileSync(ticket, 'utf8');
    assert.doesNotMatch(persisted, /hunter2|private-config|x{64}/);
    const records = allEvidence(ticket);
    assert.equal(records.length, 3);
    for (const record of records) {
      assert.equal(record.state, 'VIOLATION');
      assert.equal(record.projection.complete, false);
      assert.deepEqual(record.testStats, []);
      assert.deepEqual(record.processes, []);
      assert.equal(record.trust.source, 'unsafe-evidence-projection');
    }
  } finally {
    cleanup();
  }
});

it('persists remote-required BLOCKED, rejects local PASS, and accepts exact-SHA provider proof', async () => {
  const { root, ticket, cleanup } = fixture();
  try {
    const local = report(root, []);
    const remoteBlocked: VerifyRunReport = {
      ...local,
      readiness: { status: 'BLOCKED', entries: [] },
      plan: {
        ...local.plan,
        trust: { level: 'remote-provider', source: 'gennady.yaml#verify.presets.node.phases.ci' },
      },
      verdict: 'blocked',
    };
    await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({ exitCode: 1, stdout: '', stderr: '', report: remoteBlocked }),
    });
    const blocked = allEvidence(ticket)[0]!;
    assert.equal(blocked.state, 'BLOCKED');
    assert.deepEqual(blocked.trust, {
      level: 'remote-provider',
      source: 'gennady.yaml#verify.presets.node.phases.ci',
      resolved: false,
    });
    assert.deepEqual(blocked.processes, []);

    const invalidPass: VerifyRunReport = {
      ...remoteBlocked,
      readiness: { status: 'READY', entries: [] },
      results: [result('pass', true)],
      verdict: 'pass',
    };
    const outcome = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', report: invalidPass }),
    });
    assert.equal(outcome.exitCode, 1);
    assert.equal(allEvidence(ticket)[1]?.state, 'VIOLATION');

    const head = git(root, 'rev-parse', 'HEAD');
    const remotePass: VerifyRunReport = {
      ...invalidPass,
      remote: {
        schema: 'gennady.verify-remote-proof.v1',
        provider: 'gitlab',
        project: 'group/repo',
        definitionId: 'source:push',
        sourceSha: head,
        pipelineId: '88',
        pipelineSha: head,
        rawStatus: 'success',
        terminalState: 'REMOTE_SUCCESS',
        observedAt: '2026-09-29T10:00:00.000Z',
        jobs: [],
      },
    };
    writeFileSync(join(root, 'source.ts'), 'export const value = 9;\n');
    const mismatched = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', report: remotePass }),
    });
    assert.equal(mismatched.exitCode, 1);
    assert.equal(allEvidence(ticket)[2]?.state, 'VIOLATION');
    writeFileSync(join(root, 'source.ts'), 'export const value = 1;\n');

    const accepted = await runWithSddAttemptJournal({
      root,
      ticketPath: ticket,
      sddPhase: 'P1',
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', report: remotePass }),
    });
    assert.equal(accepted.exitCode, 0);
    assert.deepEqual(allEvidence(ticket)[3]?.trust, {
      level: 'remote-provider',
      source: 'gennady.yaml#verify.presets.node.phases.ci',
      resolved: true,
      provider: 'gitlab',
      exactSha: head,
      pipelineId: '88',
    });
    git(root, 'add', '.');
    git(root, 'commit', '-m', 'persist remote evidence');
    assert.deepEqual(validateCurrentSddPhaseAttempt(root, ticket, 'P1'), { ok: true });

    writeFileSync(join(root, 'source.ts'), 'export const value = 2;\n');
    const staleRemote = validateCurrentSddPhaseAttempt(root, ticket, 'P1');
    assert.equal(staleRemote.ok, false);
    if (!staleRemote.ok) assert.match(staleRemote.issue, /stale after worktree changed/);
  } finally {
    cleanup();
  }
});

it('masks only the tracker Status and rollup ratio columns that sdd-sync rewrites', () => {
  const f = fixture();
  try {
    const index = join(f.root, 'specs', 'demo.3-tasks.md');
    const tracker = (status: string, title: string, deps: string, done: string) =>
      [
        '| Task-ID | Title | Deps | Status |',
        '|---|---|---|---|',
        `| TSK-1 | ${title} | ${deps} | ${status} |`,
        '',
        '| Index | Tasks | Done |',
        '|---|---|---|',
        `| [3-tasks](./demo.3-tasks.md) | 1 | ${done} |`,
        '',
      ].join('\n');
    writeFileSync(index, tracker('[ ] TODO', 'Build it', '—', '0/1'));
    const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    writeFileSync(index, tracker('[x] DONE', 'Build it', '—', '1/1'));
    assert.equal(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before, 'sync bookkeeping');
    writeFileSync(index, tracker('[x] DONE', '[x] DONE', '—', '1/1'));
    assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before, 'title cell');
    writeFileSync(index, tracker('[x] DONE', 'Build it', '1/2', '1/1'));
    assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before, 'deps cell');
  } finally {
    f.cleanup();
  }
});

it('drops only receipt blocks whose JSON is a valid receipt of the marker kind', () => {
  const f = fixture();
  try {
    const spec = join(f.root, 'specs', 'demo.spec.md');
    writeFileSync(spec, '# Demo\n\nRequirement A.\n');
    const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    const block = (marker: string, body: string) =>
      `\n\n<!--${marker}-->\n\`\`\`json\n${body}\n\`\`\`\n<!--/${marker}-->\n`;
    const receipt = (kind: string) =>
      JSON.stringify(
        {
          schema: 1,
          kind,
          group: 'specs/demo.spec.md',
          members: ['task.md'],
          gitRef: 'no-head',
          verdict: 'PASS',
          ts: '2026-11-02T00:00:00.000Z',
          signature: 'sha256:x',
        },
        null,
        2
      );
    const base = '# Demo\n\nRequirement A.';
    writeFileSync(spec, base + block('SDD_AUDIT_RECEIPT', receipt('audit')));
    assert.equal(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before, 'valid receipt');
    for (const [label, forged] of [
      ['invalid JSON', block('SDD_AUDIT_RECEIPT', 'Requirement B replaces A.')],
      ['wrong kind', block('SDD_AUDIT_RECEIPT', receipt('review'))],
      [
        'audit BEGIN only',
        block('SDD_AUDIT_RECEIPT', receipt('audit')).replace('<!--/SDD_AUDIT_RECEIPT-->', ''),
      ],
      [
        'audit END only',
        block('SDD_AUDIT_RECEIPT', receipt('audit')).replace('<!--SDD_AUDIT_RECEIPT-->', ''),
      ],
      [
        'review BEGIN only',
        block('SDD_REVIEW_RECEIPT', receipt('review')).replace('<!--/SDD_REVIEW_RECEIPT-->', ''),
      ],
      [
        'review END only',
        block('SDD_REVIEW_RECEIPT', receipt('review')).replace('<!--SDD_REVIEW_RECEIPT-->', ''),
      ],
      ['text in a receipt shell', block('SDD_REVIEW_RECEIPT', '{"note": "Requirement B"}')],
    ] as const) {
      writeFileSync(spec, base + forged);
      assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before, label);
    }
  } finally {
    f.cleanup();
  }
});

/** @purpose Add exact downstream fixture declarations without rewriting historical evidence. */
function withDownstreamClaims(ticket: string, laterTarget: string, thirdTarget?: string): void {
  const text = readFileSync(ticket, 'utf8');
  writeFileSync(
    ticket,
    text
      .replace(
        '| P1 | unit | — | [ ] |',
        '| P1 | unit | — | [ ] |\n| P2 | code | P1 | [ ] |' +
          (thirdTarget ? '\n| P3 | code | P2 | [ ] |' : '')
      )
      .replace(
        '<!--SECTION:EXECUTION_LOG-->',
        `<!--SECTION:PHASE_P2-->\n- **Target Files:** \`${laterTarget}\`\n- **Deleted Files:** none\n<!--/SECTION:PHASE_P2-->\n` +
          (thirdTarget
            ? `<!--SECTION:PHASE_P3-->\n- **Target Files:** \`${thirdTarget}\`\n- **Deleted Files:** none\n<!--/SECTION:PHASE_P3-->\n`
            : '') +
          '<!--SECTION:EXECUTION_LOG-->'
      )
  );
}

it('an overlapping downstream target cannot keep an edited current phase PASS current', async () => {
  const f = fixture();
  try {
    withDownstreamClaims(f.ticket, 'source.ts');
    await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P1',
      run: async () => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        report: report(f.root, [result('pass', true)]),
      }),
    });
    assert.deepEqual(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1'), { ok: true });
    writeFileSync(join(f.root, 'source.ts'), 'export const value = 999;\n');
    assert.equal(validateCurrentSddPhaseAttempt(f.root, f.ticket, 'P1').ok, false);
  } finally {
    f.cleanup();
  }
});

it('a later claim cannot exclude upstream-owned source from the current phase identity', () => {
  const f = fixture();
  try {
    withDownstreamClaims(f.ticket, 'middle.ts', 'source.ts');
    writeFileSync(join(f.root, 'middle.ts'), 'export const middle = 1;\n');
    const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P2');
    writeFileSync(join(f.root, 'source.ts'), 'export const value = 2;\n');
    assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P2'), before);
  } finally {
    f.cleanup();
  }
});

it('remote overlap cannot authorize provider evidence for changed current-owned bytes', async () => {
  const f = fixture();
  try {
    withDownstreamClaims(f.ticket, 'source.ts');
    git(f.root, 'add', '.');
    git(f.root, 'commit', '-qm', 'overlap declarations');
    const head = git(f.root, 'rev-parse', 'HEAD');
    const base = report(f.root, [result('pass', true)]);
    const remote: VerifyRunReport = {
      ...base,
      plan: { ...base.plan, trust: { level: 'remote-provider', source: 'fixture:exact-source' } },
      remote: {
        schema: 'gennady.verify-remote-proof.v1',
        provider: 'gitlab',
        project: 'group/repo',
        definitionId: 'source:push',
        sourceSha: head,
        pipelineId: '88',
        pipelineSha: head,
        rawStatus: 'success',
        terminalState: 'REMOTE_SUCCESS',
        observedAt: '2026-11-02T00:00:00.000Z',
        jobs: [],
      },
    };
    writeFileSync(join(f.root, 'source.ts'), 'export const value = 9;\n');
    const outcome = await runWithSddAttemptJournal({
      root: f.root,
      ticketPath: f.ticket,
      sddPhase: 'P1',
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', report: remote }),
    });
    assert.equal(outcome.exitCode, 1);
    assert.equal(allEvidence(f.ticket).at(-1)?.state, 'VIOLATION');
  } finally {
    f.cleanup();
  }
});

it('keeps derived rollup repairs current while every semantic tracker cell stays hashed', () => {
  const f = fixture();
  try {
    const index = join(f.root, 'specs', 'demo.3-tasks.md');
    const original = [
      '| Task-ID | Title | Deps | Status |',
      '|---|---|---|---|',
      '| APP-one | Keep requirements | APP-dep | [ ] TODO |',
      '',
      '| Index | Tasks | Done |',
      '|---|---|---|',
      '| [tasks](./demo.3-tasks.md) | 9 | 0/9 |',
      '',
    ].join('\n');
    writeFileSync(index, original);
    const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    const status = updateTrackerStatus(original, 'APP-one', '[x] DONE');
    assert.equal(status.ok, true);
    if (!status.ok) throw new Error(status.reason);
    const synced = recomputeRollupProgress(status.text, () => parseTrackerRows(status.text)).text;
    assert.match(synced, /\| 1 \| 1\/1 \|/);
    writeFileSync(index, synced);
    assert.equal(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before);
    for (const [label, changed] of [
      ['Task-ID', synced.replace('APP-one', 'APP-two')],
      ['title', synced.replace('Keep requirements', 'Drop requirements')],
      ['dependency', synced.replace('APP-dep', 'APP-other')],
      ['index link', synced.replace('./demo.3-tasks.md', './missing.3-tasks.md')],
    ]) {
      writeFileSync(index, changed);
      assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before, label);
    }
  } finally {
    f.cleanup();
  }
});

it('normalizes a safe noncanonical linked index already included in the digest without masking Notes or new tickets', () => {
  const f = fixture();
  try {
    const linked = join(f.root, 'specs', 'custom-progress.md');
    const rows = '| Task-ID | Status |\n|---|---|\n| APP-one | [x] DONE |\n';
    writeFileSync(linked, rows);
    const index = join(f.root, 'specs', 'demo.3-tasks.md');
    const original =
      '| Index | Tasks | Done | Notes |\n|---|---|---|---|\n| [custom](./custom-progress.md) | 9 | 0/9 | preserve requirement A |\n';
    writeFileSync(index, original);
    const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
    const synced = recomputeRollupProgress(original, () => parseTrackerRows(rows)).text;
    writeFileSync(index, synced);
    assert.equal(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before);
    writeFileSync(index, synced.replace('requirement A', 'requirement B'));
    assert.notEqual(
      currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'),
      before,
      'Notes stays semantic'
    );
    writeFileSync(index, synced);
    writeFileSync(join(f.root, 'specs', 'new.task.APP-two.md'), '# New task\n');
    assert.notEqual(
      currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'),
      before,
      'a real new task is not bookkeeping'
    );
  } finally {
    f.cleanup();
  }
});

it('does not read ignored or outside linked index context to suppress semantic rollup changes', () => {
  for (const outside of [false, true]) {
    const f = fixture();
    const external = mkdtempSync(join(tmpdir(), 'journal-outside-index-'));
    try {
      const linked = outside
        ? join(external, 'custom.md')
        : join(f.root, 'specs', 'ignored-progress.md');
      writeFileSync(linked, '| Task-ID | Status |\n|---|---|\n| APP-one | [x] DONE |\n');
      if (!outside) writeFileSync(join(f.root, '.gitignore'), 'specs/ignored-progress.md\n');
      const href = relative(join(f.root, 'specs'), linked).split('\\').join('/');
      const index = join(f.root, 'specs', 'demo.3-tasks.md');
      const original = `| Index | Tasks | Done |\n|---|---|---|\n| [context](${href}) | 9 | 0/9 |\n`;
      writeFileSync(index, original);
      const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
      writeFileSync(index, original.replace('0/9', '1/9'));
      assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before);
    } finally {
      f.cleanup();
      rmSync(external, { recursive: true, force: true });
    }
  }
});

for (const [label, stored, alternate] of [
  ['case', 'Foo.ts', 'foo.ts'],
  ['Unicode normalization', '\u00e9.ts', 'e\u0301.ts'],
] as const)
  it(`literal ${label} aliases cannot erase current-owned bytes from freshness`, (context) => {
    const f = fixture(true);
    try {
      mkdirSync(join(f.root, 'src'));
      const actual = `src/${stored}`;
      const alias = `src/${alternate}`;
      const source = '// @spec: DEM\nexport const value = 1;\n';
      writeFileSync(join(f.root, actual), source);
      const aliasExists = existsSync(join(f.root, alias));
      if (!aliasExists) writeFileSync(join(f.root, alias), source);
      const sameFile = lstatSync(join(f.root, actual)).ino === lstatSync(join(f.root, alias)).ino;
      context.diagnostic(
        `Host treats ${label} variants as ${sameFile ? 'one physical file' : 'distinct files'}`
      );
      writeFileSync(
        f.ticket,
        '<!--SECTION:META-->\n**Task-ID:** DEM-work\n**Status:** [ ] TODO\n<!--/SECTION:META-->\n' +
          readFileSync(f.ticket, 'utf8').replace('  - source.ts', `  - ${alias}`)
      );
      withDownstreamClaims(f.ticket, actual);
      writeFileSync(
        join(f.root, 'specs/demo.spec.md'),
        `<!--SECTION:SPEC_ID-->\nDEM\n<!--/SECTION:SPEC_ID-->\n<!--SECTION:FILE_STRUCTURE-->\n**File Mapping:**\n- \`${actual}\`: implementation\n- \`${alias}\`: implementation\n<!--/SECTION:FILE_STRUCTURE-->\n`
      );
      git(f.root, 'add', '-A');
      const coverage = readSddCoverage(f.root, { kind: 'project' }, 'audit');
      assert.equal(coverage.coverage.complete, true, JSON.stringify(coverage.coverage.findings));
      const before = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
      writeFileSync(join(f.root, actual), '// @spec: DEM\nexport const value = 999;\n');
      const after = currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1');
      if (sameFile)
        assert.notEqual(after, before, 'a spelling alias is still the current phase source');
      else {
        assert.equal(after, before, 'a distinct truly-later file remains excluded');
        writeFileSync(join(f.root, alias), '// @spec: DEM\nexport const value = 2;\n');
        assert.notEqual(currentSddPhaseWorktreeDigest(f.root, f.ticket, 'P1'), before);
      }
    } finally {
      f.cleanup();
    }
  });
