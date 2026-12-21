// @file: D-2 regression tests — declared deletions explain absent earlier-phase targets; undeclared disappearances stay errors.
// @consumers: CI
// @spec: SHARED

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'node:test';
import { validateTicketReviewPaths } from '../audit-group.ts';
import { collectDeclaredDeletionClaims, readDeletedBaseline } from '../deletion-claims.ts';

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function ticket(options: {
  id: string;
  phases: { id: string; targets: string[]; deletes: string[]; deps?: string }[];
  status?: string;
}): string {
  return [
    `# Task: ${options.id} — fixture`,
    '<!--SECTION:META-->',
    `- **Task-ID:** ${options.id}`,
    `- **Status:** ${options.status ?? '[ ] TODO'}`,
    '<!--/SECTION:META-->',
    '<!--SECTION:PHASES_OVERVIEW-->',
    '| ID | Kind | Deps | Status |',
    '|---|---|---|---|',
    ...options.phases.map((phase) => `| ${phase.id} | impl | ${phase.deps ?? '—'} | [ ] |`),
    '<!--/SECTION:PHASES_OVERVIEW-->',
    ...options.phases.flatMap((phase) => [
      `<!--SECTION:PHASE_${phase.id}-->`,
      `### ${phase.id}`,
      '- **Target Files:**',
      ...(phase.targets.length > 0 ? phase.targets.map((path) => `  - ${path}`) : ['  - none']),
      '- **Deleted Files:**',
      ...(phase.deletes.length > 0 ? phase.deletes.map((path) => `  - ${path}`) : ['  - none']),
      '<!--/SECTION:PHASE_' + phase.id + '-->',
    ]),
    '<!--SECTION:EXECUTION_LOG-->',
    '## Execution Log',
    '<!--/SECTION:EXECUTION_LOG-->',
    '',
  ].join('\n');
}

function fixture(): {
  readonly root: string;
  readonly oldTicket: string;
  readonly newTicket: string;
  readonly cleanup: () => void;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-deleted-targets-')));
  write(root, 'src/a.ts', '// @spec: CORE\nexport const a = 1;\n');
  write(root, 'src/b.toml', 'name = "b"\n');
  write(root, 'src/keep.ts', '// @spec: CORE\nexport const keep = 1;\n');
  write(root, 'src/new.ts', '// @spec: CORE\nexport const fresh = 1;\n');
  write(
    root,
    'specs/core/core.task.APP-old.md',
    ticket({
      id: 'APP-old',
      phases: [
        { id: 'P1', targets: ['src/a.ts', 'src/b.toml'], deletes: [] },
        { id: 'P2', targets: ['src/keep.ts'], deletes: [], deps: 'P1' },
      ],
    })
  );
  write(
    root,
    'specs/core/core.task.APP-new.md',
    ticket({
      id: 'APP-new',
      phases: [{ id: 'P1', targets: ['src/new.ts'], deletes: ['src/a.ts', 'src/b.toml'] }],
    })
  );
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'fixture');
  return {
    root,
    oldTicket: join(root, 'specs/core/core.task.APP-old.md'),
    newTicket: join(root, 'specs/core/core.task.APP-new.md'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function reviewOld(root: string, content: string, phaseIds: string[] = ['P1']) {
  return validateTicketReviewPaths(root, content, {
    phaseIds,
    targetExpectation: 'existing',
    deletedPhaseIds: phaseIds,
    handoffPhaseIds: [],
    ticket: 'specs/core/core.task.APP-old.md',
  });
}

it('reads Deleted Files baselines from HEAD before commit and from history after the deletion commit (D-2)', () => {
  const f = fixture();
  try {
    assert.deepEqual(
      collectDeclaredDeletionClaims(f.root)
        .map((claim) => claim.path)
        .sort(),
      ['src/a.ts', 'src/b.toml']
    );
    unlinkSync(join(f.root, 'src/a.ts'));
    unlinkSync(join(f.root, 'src/b.toml'));
    const beforeCommit = readDeletedBaseline(f.root, 'src/a.ts');
    assert.equal(beforeCommit.status, 'ok');
    if (beforeCommit.status === 'ok') {
      assert.equal(beforeCommit.commit, 'HEAD');
      assert.match(beforeCommit.content, /export const a = 1/);
    }
    git(f.root, 'add', '-A');
    git(f.root, 'commit', '-qm', 'delete legacy files');
    const deletion = git(f.root, 'rev-parse', 'HEAD');
    const afterCommit = readDeletedBaseline(f.root, 'src/a.ts');
    assert.equal(afterCommit.status, 'ok', 'committed deletion keeps a history baseline');
    if (afterCommit.status === 'ok') {
      assert.notEqual(afterCommit.commit, 'HEAD');
      assert.notEqual(
        afterCommit.commit,
        deletion,
        'baseline is a commit where the file still existed'
      );
      assert.match(afterCommit.content, /export const a = 1/);
    }
    assert.deepEqual(readDeletedBaseline(f.root, 'src/never-existed.ts'), { status: 'missing' });
  } finally {
    f.cleanup();
  }
});

it('excuses missing earlier-phase targets declared by a later ticket before and after the deletion commit (D-2)', () => {
  const f = fixture();
  try {
    const content = readFileSync(f.oldTicket, 'utf8');
    unlinkSync(join(f.root, 'src/a.ts'));
    unlinkSync(join(f.root, 'src/b.toml'));
    for (const stage of ['uncommitted', 'committed'] as const) {
      if (stage === 'committed') {
        git(f.root, 'add', '-A');
        git(f.root, 'commit', '-qm', 'delete legacy files');
      }
      // P1's targets are gone: they become tombstones, not errors; P2's own target still exists.
      const p1 = reviewOld(f.root, content, ['P1']);
      assert.equal(p1.ok, true, `${stage}: ${p1.ok ? '' : `${p1.path}: ${p1.detail}`}`);
      if (p1.ok) {
        assert.deepEqual(p1.paths.targets, []);
        assert.deepEqual(p1.paths.deleted, ['src/a.ts', 'src/b.toml']);
      }
      const p2 = reviewOld(f.root, content, ['P2']);
      assert.equal(p2.ok, true, `${stage}: ${p2.ok ? '' : `${p2.path}: ${p2.detail}`}`);
      if (p2.ok) assert.deepEqual(p2.paths.targets, ['src/keep.ts']);
    }
    // After the commit, the later ticket's own Deleted Files also keep a history baseline.
    const newer = readFileSync(f.newTicket, 'utf8');
    const own = validateTicketReviewPaths(f.root, newer, {
      phaseIds: ['P1'],
      targetExpectation: 'existing',
      deletedPhaseIds: ['P1'],
      handoffPhaseIds: [],
      ticket: 'specs/core/core.task.APP-new.md',
    });
    assert.equal(own.ok, true, own.ok ? '' : `${own.path}: ${own.detail}`);
    if (own.ok) {
      assert.deepEqual(own.paths.targets, ['src/new.ts']);
      assert.deepEqual(own.paths.deleted, ['src/a.ts', 'src/b.toml']);
    }
  } finally {
    f.cleanup();
  }
});

it('keeps undeclared disappearances, self-excusing claims and unbacked claims as errors (D-2)', () => {
  const f = fixture();
  try {
    const content = readFileSync(f.oldTicket, 'utf8');
    // Undeclared: keep.ts is not in any Deleted Files.
    unlinkSync(join(f.root, 'src/keep.ts'));
    for (const stage of ['uncommitted', 'committed'] as const) {
      if (stage === 'committed') {
        git(f.root, 'add', '-A');
        git(f.root, 'commit', '-qm', 'undeclared deletion');
      }
      const result = reviewOld(f.root, content, ['P2']);
      assert.equal(result.ok, false, `${stage}: undeclared deletion must stay an error`);
    }
    // Restore keep.ts; a declaration from the phase's own target list cannot excuse itself.
    writeFileSync(join(f.root, 'src/keep.ts'), '// @spec: CORE\nexport const keep = 1;\n');
    const selfExcusing = ticket({
      id: 'APP-self',
      phases: [{ id: 'P1', targets: ['src/keep.ts'], deletes: ['src/keep.ts'] }],
    });
    unlinkSync(join(f.root, 'src/keep.ts'));
    const self = validateTicketReviewPaths(f.root, selfExcusing, {
      phaseIds: ['P1'],
      targetExpectation: 'existing',
      deletedPhaseIds: ['P1'],
      handoffPhaseIds: [],
      ticket: 'specs/core/core.task.APP-self.md',
    });
    assert.equal(self.ok, false);
    // A claim for a path that never existed in tracked history excuses nothing.
    writeFileSync(join(f.root, 'src/keep.ts'), '// @spec: CORE\nexport const keep = 1;\n');
    write(
      f.root,
      'specs/core/core.task.APP-new.md',
      ticket({
        id: 'APP-new',
        phases: [
          {
            id: 'P1',
            targets: ['src/new.ts'],
            deletes: ['src/a.ts', 'src/b.toml', 'src/ghost.toml'],
          },
        ],
      })
    );
    const ghostTarget = ticket({
      id: 'APP-ghost',
      phases: [{ id: 'P1', targets: ['src/ghost.toml'], deletes: [] }],
    });
    const ghost = validateTicketReviewPaths(f.root, ghostTarget, {
      phaseIds: ['P1'],
      targetExpectation: 'existing',
      deletedPhaseIds: ['P1'],
      handoffPhaseIds: [],
      ticket: 'specs/core/core.task.APP-ghost.md',
    });
    assert.equal(
      ghost.ok,
      false,
      'a declared deletion without tracked baseline cannot hide a missing target'
    );
    // Deleting a declared file itself still requires a tracked baseline.
    const missingGhost = validateTicketReviewPaths(
      f.root,
      ticket({
        id: 'APP-ghost',
        phases: [{ id: 'P1', targets: ['src/new.ts'], deletes: ['src/ghost.toml'] }],
      }),
      {
        phaseIds: ['P1'],
        targetExpectation: 'existing',
        deletedPhaseIds: ['P1'],
        handoffPhaseIds: [],
        ticket: 'specs/core/core.task.APP-ghost.md',
      }
    );
    assert.equal(missingGhost.ok, false);
    if (!missingGhost.ok) {
      assert.match(missingGhost.detail, /Deleted File has no tracked HEAD baseline/);
      assert.equal(missingGhost.path, 'src/ghost.toml');
    }
  } finally {
    f.cleanup();
  }
});
