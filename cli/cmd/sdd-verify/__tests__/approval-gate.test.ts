// @file: Autonomous-mode gate tests — sdd-verify / sdd-task acceptance and sdd-check marker validation on a real CLI fixture.
// @spec: CLI-SDD-VERIFY
// @consumers: CI

import { execFileSync } from 'node:child_process';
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
import { dirname, join, resolve } from 'node:path';
import { it } from 'node:test';
import { BUILTIN_RULE_SOURCES } from '../../../../shared/rules/builtin-rule-sources.ts';
import { runSddVerifyFacade } from '../sdd-verify.facade.ts';
import { runCli } from '../../../__tests__/tool-behavior/run-cli.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const TICKET = 'specs/app/app.task.APP-rules.md';
const SPEC = 'specs/app/app.spec.md';
const INDEX = 'specs/app/app.3-tasks.md';
const RULE = 'ai/directives/coding/typescript-rules.xml';

function approval1(decision: string, review: string, status: string): string {
  return [
    '### Approval #1 — current specification set',
    `- **Status:** ${status}`,
    `- **Reviewed set:** \`${SPEC}\``,
    `- **Independent review:** ${review}`,
    `- **Operator decision:** ${decision}`,
    '- **Recorded:** 2026-12-19',
    '',
    '',
  ].join('\n');
}

function approval2(
  decision: string,
  review: string,
  status: string,
  tickets = `\`${TICKET}\``
): string {
  return [
    '## Approval #2 — decomposition and test plan',
    `- **Status:** ${status}`,
    `- **Reviewed tickets:** ${tickets}`,
    `- **Independent review:** ${review}`,
    `- **Operator decision:** ${decision}`,
    '- **Recorded:** 2026-12-19',
    '',
    '',
  ].join('\n');
}

function delegation(
  root: string,
  options: { status?: string; expires?: string; scope?: string } = {}
): string {
  return [
    '# Delegation — App',
    '',
    '- **Delegation-ID:** `WHA-DEL-1`',
    `- **Project:** \`${root}\` (App)`,
    '- **Granted:** 2026-12-19',
    `- **Status:** ${options.status ?? 'active (until Alpha 0.1)'}`,
    ...(options.expires ? [`- **Expires:** ${options.expires}`] : []),
    '- **Scope (allowed artifacts and decisions):**',
    options.scope ?? '  - authoring спек и тикетов `app`',
    '- **Boundaries (return to operator):**',
    '  - external publication',
    '- **Evidence required:**',
    '  - current independent review; mechanical checks',
    '- **Out-of-scope:** other projects',
    '',
  ].join('\n');
}

const validDelegated1 = (specs = `\`${SPEC}\``): string =>
  `delegated — WHA-DEL-1 (2026-12-19; область: app; basis: независимое ревью + механические проверки; artifacts: ${specs})`;
const validDelegated2 = (artifacts = `\`${INDEX}\`, \`${TICKET}\``): string =>
  `delegated — WHA-DEL-1 (2026-12-19; область: app; basis: независимое ревью + механические проверки; artifacts: ${artifacts})`;

function fixture(): {
  readonly root: string;
  readonly write: (path: string, content: string) => void;
  readonly read: (path: string) => string;
  readonly git: (...args: string[]) => void;
  readonly cleanup: () => void;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-approval-gate-')));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'specs/app'), { recursive: true });
  symlinkSync(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(join(root, '.gitignore'), 'node_modules\n');
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'sdd-approval-fixture', private: true, scripts: {} })
  );
  writeFileSync(join(root, 'src/app.ts'), '// @spec: APP\nexport const app = true;\n');
  writeFileSync(
    join(root, 'specs/app/app.spec.md'),
    '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n'
  );
  for (const source of BUILTIN_RULE_SOURCES) {
    mkdirSync(dirname(join(root, source)), { recursive: true });
    writeFileSync(join(root, source), readFileSync(join(REPO_ROOT, source), 'utf8'));
  }
  writeFileSync(
    join(root, 'gennady.yaml'),
    [
      'verify:',
      '  sdd:',
      '    mapping:',
      '      ReleaseCandidate: release-check',
      '  presets:',
      '    node:',
      '      phases:',
      '        release-check: { include: [release] }',
      '      steps:',
      '        release-proof:',
      '          tags: [release]',
      '          needs: []',
      '          executor: local',
      '          effect: observe',
      '          command:',
      '            argv: [node, -e, "process.exit(0)"]',
      '            cwd: .',
      '          timeout: 10s',
      '          onFailure: stop-phase',
      '',
    ].join('\n')
  );
  writeFileSync(
    join(root, TICKET),
    [
      '# Task: APP-rules — approval fixture',
      '<!--SECTION:META-->',
      '- **Task-ID:** APP-rules',
      '- **Status:** [ ] TODO',
      '- **Scope:** app',
      '- **Dependencies:** None',
      '<!--/SECTION:META-->',
      '<!--SECTION:PHASES_OVERVIEW-->',
      '| ID | Kind | Deps | Status |',
      '|---|---|---|---|',
      '| P1 | ReleaseCandidate | — | [ ] |',
      '<!--/SECTION:PHASES_OVERVIEW-->',
      '<!--SECTION:PHASE_P1-->',
      '- **Objective:** verify approval gate',
      '- **Rules:**',
      `  - [typescript](${RULE})`,
      '- **Target Files:**',
      '  - src/app.ts',
      '- **Deleted Files:**',
      '  - none',
      '- **Inputs:** none',
      '- **Exit:** proof passes',
      '<!--/SECTION:PHASE_P1-->',
      '<!--SECTION:VERIFICATION-->',
      '| Command | Required by | Role |',
      '|---|---|---|',
      '<!--/SECTION:VERIFICATION-->',
      '<!--SECTION:EXECUTION_LOG-->',
      '## Execution Log',
      '<!--/SECTION:EXECUTION_LOG-->',
      '',
    ].join('\n')
  );
  const git = (...args: string[]) => {
    execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      encoding: 'utf8',
    });
  };
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  return {
    root,
    write: (path, content) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    },
    read: (path) => readFileSync(join(root, path), 'utf8'),
    git,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function verify(root: string): Promise<Awaited<ReturnType<typeof runSddVerifyFacade>>> {
  return runSddVerifyFacade(root, TICKET, 'P1', { homeDirectory: root });
}

function markerCodes(output: string): string[] {
  return [...output.matchAll(/SDD_APPROVAL_[A-Z_]+|SDD_DELEGATION_[A-Z_]+/g)].map((m) => m[0]!);
}

it('manual mode is unchanged and unmarked fixtures still verify (approval gate compatibility)', async () => {
  const f = fixture();
  try {
    // No approval markers at all: legacy/unmarked project keeps working.
    const unmarked = await verify(f.root);
    assert.equal(unmarked.exitCode, 0, unmarked.stderr || unmarked.stdout);

    // Complete manual approval markers (spec + scope index) authorize execution.
    f.write(
      SPEC,
      '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n\n' +
        approval1(
          'approved — operator approved the set',
          'clean — independent reviewer',
          'approved'
        )
    );
    f.write(
      INDEX,
      '# Tasks: app\n\n## Tracker\n| Task-ID | Title | Dependencies | Status |\n|---|---|---|---|\n| APP-rules | First | — | [ ] TODO |\n\n' +
        approval2(
          'approved — operator approved the tickets',
          'clean — independent reviewer',
          'approved'
        )
    );
    f.git('add', '-A');
    f.git('commit', '-qm', 'manual approval');
    const manual = await verify(f.root);
    assert.equal(manual.exitCode, 0, manual.stderr || manual.stdout);
    const task = runCli(['sdd-task', TICKET, '--phase', 'P1'], f.root);
    assert.equal(task.exitCode, 0, task.stdout + task.stderr);
    assert.match(task.stdout, /READ files:\s+src\/app\.ts/);
  } finally {
    f.cleanup();
  }
});

it('delegated approval is accepted only with current review, active in-scope record and unchanged reviewed content', async () => {
  const f = fixture();
  try {
    const markDelegated = () => {
      f.write(
        SPEC,
        '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n\n' +
          approval1(validDelegated1(), 'clean — independent reviewer', 'approved')
      );
      f.write(
        INDEX,
        '# Tasks: app\n\n## Tracker\n| Task-ID | Title | Dependencies | Status |\n|---|---|---|---|\n| APP-rules | First | — | [ ] TODO |\n\n' +
          approval2(validDelegated2(), 'clean — independent reviewer', 'approved')
      );
      f.write('specs/DELEGATION.md', delegation(f.root));
    };
    const markPending = () => {
      f.write(
        SPEC,
        '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n\n' +
          approval1(validDelegated1(), 'pending — ожидает перекрёстного ревью', 'pending')
      );
      f.write(
        INDEX,
        '# Tasks: app\n\n## Tracker\n| Task-ID | Title | Dependencies | Status |\n|---|---|---|---|\n| APP-rules | First | — | [ ] TODO |\n\n' +
          approval2(validDelegated2(), 'pending — ожидает перекрёстного ревью', 'pending')
      );
      f.write('specs/DELEGATION.md', delegation(f.root));
    };

    // Pending delegated marker: sdd-check stays clean (in-progress authoring), execution is refused.
    markPending();
    f.git('add', '-A');
    f.git('commit', '-qm', 'pending delegated markers');
    const pendingCheck = runCli(['sdd-check', '--all', '.'], f.root);
    assert.deepEqual(markerCodes(pendingCheck.stdout + pendingCheck.stderr), []);
    const pendingVerify = await verify(f.root);
    assert.notEqual(pendingVerify.exitCode, 0);
    assert.match(pendingVerify.stderr, /approval gate/);
    assert.match(pendingVerify.stderr, /not effective/);
    const pendingTask = runCli(['sdd-task', TICKET, '--phase', 'P1'], f.root);
    assert.notEqual(pendingTask.exitCode, 0);
    assert.match(pendingTask.stdout + pendingTask.stderr, /approval gate/);

    // Valid delegated approval: commit the reviewed content with the delegated markers.
    markDelegated();
    f.git('add', '-A');
    f.git('commit', '-qm', 'delegated approval at reviewed content');
    const validCheck = runCli(['sdd-check', '--all', '.'], f.root);
    assert.deepEqual(
      markerCodes(validCheck.stdout + validCheck.stderr),
      [],
      validCheck.stdout + validCheck.stderr
    );
    const validVerify = await verify(f.root);
    assert.equal(validVerify.exitCode, 0, validVerify.stderr || validVerify.stdout);
    const validTask = runCli(['sdd-task', TICKET, '--phase', 'P1'], f.root);
    assert.equal(validTask.exitCode, 0, validTask.stdout + validTask.stderr);

    // Semantic edit after approval: delegated marker is stale and execution returns to the operator.
    f.write(SPEC, `${f.read(SPEC)}\nA new semantic requirement appeared after approval.\n`);
    const staleVerify = await verify(f.root);
    assert.notEqual(staleVerify.exitCode, 0);
    assert.match(staleVerify.stderr, /approval gate/);
    assert.match(staleVerify.stderr, /stale/);
    f.git('checkout', '--', SPEC);

    // Revoked / expired / out-of-scope / unrecorded delegations refuse the same markers.
    f.write('specs/DELEGATION.md', delegation(f.root, { status: 'revoked (operator withdrew)' }));
    assert.match((await verify(f.root)).stderr, /inactive|not valid|approval gate/);
    f.write('specs/DELEGATION.md', delegation(f.root, { expires: '2000-01-01' }));
    assert.match((await verify(f.root)).stderr, /expired/);
    f.write('specs/DELEGATION.md', delegation(f.root));
    f.write(
      'specs/other/other.spec.md',
      '<!--SECTION:SPEC_ID-->\nOTHER\n<!--/SECTION:SPEC_ID-->\n'
    );
    f.write(
      SPEC,
      '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n\n' +
        approval1(
          validDelegated1(`\`${SPEC}\`, \`specs/other/other.spec.md\``),
          'clean — independent reviewer',
          'approved'
        )
    );
    assert.match((await verify(f.root)).stderr, /outside delegation/);
    f.git('checkout', '--', SPEC);
    rmSync(join(f.root, 'specs/DELEGATION.md'));
    assert.match((await verify(f.root)).stderr, /unknown delegation/);

    // A new ticket not listed in Reviewed tickets invalidates Approval #2 membership.
    f.write('specs/DELEGATION.md', delegation(f.root));
    f.write('specs/app/app.task.APP-extra.md', f.read(TICKET).replace('APP-rules', 'APP-extra'));
    assert.match((await verify(f.root)).stderr, /Reviewed tickets|approval gate/);
    rmSync(join(f.root, 'specs/app/app.task.APP-extra.md'));

    // Fabricated user approval (`approved` + pending review) fails the mechanical check and gate.
    f.write(
      SPEC,
      '<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n\n' +
        approval1(
          'approved — no operator actually approved this',
          'pending — not reviewed',
          'approved'
        )
    );
    f.write(
      INDEX,
      '# Tasks: app\n\n## Tracker\n| Task-ID | Title | Dependencies | Status |\n|---|---|---|---|\n| APP-rules | First | — | [ ] TODO |\n\n'
    );
    const fakeCheck = runCli(['sdd-check', '--all', '.'], f.root);
    assert.ok(
      markerCodes(fakeCheck.stdout + fakeCheck.stderr).includes('SDD_APPROVAL_MARKER_INVALID'),
      fakeCheck.stdout + fakeCheck.stderr
    );
    const fakeVerify = await verify(f.root);
    assert.notEqual(fakeVerify.exitCode, 0);
    assert.match(fakeVerify.stderr, /approval gate/);
    assert.match(fakeVerify.stderr, /fake approval|not effective|cannot refuse/);
  } finally {
    f.cleanup();
  }
});
