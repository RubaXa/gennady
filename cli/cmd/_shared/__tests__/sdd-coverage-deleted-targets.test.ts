// @file: D-2 coverage-preflight regression tests — declared, history-backed deletions vs undeclared disappearances.
// @spec: CLI
// @consumers: SDD coverage qualification

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readSddCoverage } from '../../../../shared/sdd/coverage-repository.ts';

const section = (name: string, content: string) =>
  `<!--SECTION:${name}-->\n${content}\n<!--/SECTION:${name}-->\n`;

function spec(id: string, files: string[]): string {
  return (
    section('SPEC_ID', id) +
    section('MODULE_MAP', '') +
    section(
      'FILE_STRUCTURE',
      '**File Mapping:**\n' + files.map((path) => `- \`${path}\`: implementation`).join('\n')
    )
  );
}

function ticket(
  taskId: string,
  phases: { id: string; writes?: string[]; deletes?: string[]; deps?: string }[],
  status = '[ ] TODO'
): string {
  return (
    section(
      'META',
      `**Task-ID:** ${taskId}\n**Status:** ${status}\n**Owning Spec:** [owner](./core.spec.md)`
    ) +
    section(
      'PHASES_OVERVIEW',
      '| ID | Kind | Deps | Status |\n|---|---|---|---|\n' +
        phases.map((phase) => `| ${phase.id} | impl | ${phase.deps ?? '—'} | [ ] |`).join('\n')
    ) +
    phases
      .map((phase) =>
        section(
          `PHASE_${phase.id}`,
          '- **Target Files:**\n' +
            (phase.writes ?? []).map((path) => `  - \`${path}\``).join('\n') +
            '\n- **Deleted Files:**\n' +
            (phase.deletes ?? []).map((path) => `  - \`${path}\``).join('\n')
        )
      )
      .join('')
  );
}

function run(root: string, args: string[]): string {
  return execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  }).trim();
}

function fixture(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'sdd-coverage-d2-'));
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  put(
    'specs/core/core.spec.md',
    spec('CORE', ['src/a.ts', 'src/b.toml', 'src/keep.ts', 'src/new.ts'])
  );
  put('src/a.ts', '// @spec: CORE\nexport const a = 1;\n');
  put('src/b.toml', 'name = "b"\n');
  put('src/keep.ts', '// @spec: CORE\nexport const keep = 1;\n');
  put('src/new.ts', '// @spec: CORE\nexport const fresh = 1;\n');
  put(
    'specs/core/core.task.APP-old.md',
    ticket('APP-old', [
      { id: 'P1', writes: ['src/a.ts', 'src/b.toml'] },
      { id: 'P2', writes: ['src/keep.ts'], deps: 'P1' },
    ])
  );
  put(
    'specs/core/core.task.APP-new.md',
    ticket('APP-new', [{ id: 'P1', writes: ['src/new.ts'], deletes: ['src/a.ts', 'src/b.toml'] }])
  );
  run(root, ['init', '-q', '-b', 'main']);
  run(root, ['add', '.']);
  run(root, ['commit', '-qm', 'fixture']);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const codes = (
  root: string,
  selection: Parameters<typeof readSddCoverage>[1],
  stage: 'preflight' | 'phase-exit' | 'audit'
) => readSddCoverage(root, selection, stage).coverage.findings.map((finding) => finding.code);

test('a later deletion claim cannot conceal a stripped header or a missing untracked file', () => {
  const f = fixture();
  try {
    const selection = { kind: 'phase', task: 'APP-old', phase: 'P1' } as const;
    assert.equal(readSddCoverage(f.root, selection, 'phase-exit').coverage.complete, true);
    writeFileSync(join(f.root, 'src/a.ts'), 'export const a = 1;\n');
    assert.equal(readSddCoverage(f.root, selection, 'phase-exit').coverage.complete, false);
    writeFileSync(join(f.root, 'src/a.ts'), '// @spec: CORE\nexport const a = 1;\n');
    writeFileSync(
      join(f.root, 'specs/core/core.task.APP-old.md'),
      ticket('APP-old', [{ id: 'P1', writes: ['src/never-tracked.ts'] }])
    );
    writeFileSync(
      join(f.root, 'specs/core/core.task.APP-new.md'),
      ticket('APP-new', [{ id: 'P1', writes: ['src/new.ts'], deletes: ['src/never-tracked.ts'] }])
    );
    const missing = readSddCoverage(f.root, selection, 'phase-exit');
    assert.equal(missing.coverage.complete, false);
    assert.ok(
      missing.coverage.rows.some(
        (row) => row.path === 'src/never-tracked.ts' && row.state !== 'deleted'
      )
    );
  } finally {
    f.cleanup();
  }
});

test('declared deletion of earlier-phase targets is accepted before and after the deletion commit (D-2)', () => {
  const f = fixture();
  try {
    unlinkSync(join(f.root, 'src/a.ts'));
    unlinkSync(join(f.root, 'src/b.toml'));
    for (const stage of ['uncommitted', 'committed'] as const) {
      if (stage === 'committed') {
        run(f.root, ['add', '-A']);
        run(f.root, ['commit', '-qm', 'delete legacy files']);
      }
      const result = readSddCoverage(
        f.root,
        { kind: 'phase', task: 'APP-old', phase: 'P1' },
        'phase-exit'
      );
      assert.equal(
        result.coverage.complete,
        true,
        `${stage}: ${JSON.stringify(result.coverage.findings)}`
      );
      assert.deepEqual(
        result.coverage.rows.map((row) => [row.path, row.state]),
        [
          ['src/a.ts', 'deleted'],
          ['src/b.toml', 'deleted'],
        ]
      );
      // The later ticket's own deletion claims remain valid after the commit (history baseline).
      assert.deepEqual(
        codes(f.root, { kind: 'phase', task: 'APP-new', phase: 'P1' }, 'phase-exit'),
        []
      );
      // The unrelated P2 target is untouched.
      assert.deepEqual(
        readSddCoverage(f.root, { kind: 'phase', task: 'APP-old', phase: 'P2' }, 'phase-exit')
          .coverage.complete,
        true
      );
    }
  } finally {
    f.cleanup();
  }
});

test('declaration-only targets (.sh, .swiftformat, .modulemap, .lock, .txt) pass coverage preflight/ownership', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-coverage-declared-'));
  try {
    const put = (path: string, content: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    };
    const targets = [
      'scripts/build-app.sh',
      'crates/shell-contract/scripts/generate-bindings.sh',
      'tray-app/.swiftformat',
      'tray-app/Generated/WiseHubCore/wisehub_coreFFI.modulemap',
      'Cargo.lock',
      'tray-app/notes.txt',
    ];
    put('specs/core/core.spec.md', spec('CORE', targets));
    for (const path of targets)
      put(path, path.endsWith('.sh') ? '#!/bin/sh\nexit 0\n' : 'content\n');
    put('specs/core/core.task.TA-build.md', ticket('TA-build', [{ id: 'P1', writes: targets }]));
    run(root, ['init', '-q', '-b', 'main']);
    run(root, ['add', '.']);
    run(root, ['commit', '-qm', 'fixture']);
    for (const stage of ['preflight', 'phase-exit'] as const) {
      const result = readSddCoverage(root, { kind: 'phase', task: 'TA-build', phase: 'P1' }, stage);
      const forbidden = result.coverage.findings
        .map((finding) => finding.code)
        .filter((code) =>
          ['UNSUPPORTED_HEADER_FORMAT', 'UNSAFE_PATH', 'INVALID_PATH', 'MAPPING_REQUIRED'].includes(
            code
          )
        );
      assert.deepEqual(forbidden, [], `${stage}: ${JSON.stringify(result.coverage.findings)}`);
      assert.equal(
        result.coverage.complete,
        true,
        `${stage}: ${JSON.stringify(result.coverage.findings)}`
      );
      assert.deepEqual(
        result.coverage.rows.map((row) => row.path),
        [...targets].sort()
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('undeclared committed disappearance of an owned target stays an error (D-2)', () => {
  const f = fixture();
  try {
    unlinkSync(join(f.root, 'src/keep.ts'));
    assert.deepEqual(
      codes(f.root, { kind: 'phase', task: 'APP-old', phase: 'P2' }, 'phase-exit').filter((code) =>
        ['UNEXPECTED_MISSING', 'MISSING_TARGET', 'PLANNED_FILE'].includes(code)
      ),
      ['UNEXPECTED_MISSING']
    );
    run(f.root, ['add', '-A']);
    run(f.root, ['commit', '-qm', 'undeclared deletion']);
    // After the commit HEAD no longer holds the file; the history baseline still proves prior ownership.
    assert.deepEqual(
      codes(f.root, { kind: 'phase', task: 'APP-old', phase: 'P2' }, 'phase-exit').filter((code) =>
        ['UNEXPECTED_MISSING', 'MISSING_TARGET', 'PLANNED_FILE'].includes(code)
      ),
      ['UNEXPECTED_MISSING']
    );
  } finally {
    f.cleanup();
  }
});

test('a declared deletion without a tracked baseline cannot hide a missing required target (D-2)', () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.root, 'specs/core/core.task.APP-old.md'),
      ticket('APP-old', [{ id: 'P1', writes: ['src/ghost.toml'] }])
    );
    writeFileSync(
      join(f.root, 'specs/core/core.task.APP-new.md'),
      ticket('APP-new', [{ id: 'P1', writes: ['src/new.ts'], deletes: ['src/ghost.toml'] }])
    );
    const codesAfter = codes(f.root, { kind: 'phase', task: 'APP-old', phase: 'P1' }, 'phase-exit');
    assert.ok(
      codesAfter.includes('MISSING_TARGET'),
      `unbacked claim must not excuse a required output: ${JSON.stringify(codesAfter)}`
    );
  } finally {
    f.cleanup();
  }
});

test('write+delete conflict and undeclared deletion remain errors in the same projection (D-2)', () => {
  const f = fixture();
  try {
    unlinkSync(join(f.root, 'src/a.ts'));
    writeFileSync(
      join(f.root, 'specs/core/core.task.APP-old.md'),
      ticket('APP-old', [
        { id: 'P1', writes: ['src/a.ts'], deletes: ['src/a.ts'] },
        { id: 'P2', writes: ['src/keep.ts'], deps: 'P1' },
      ])
    );
    assert.ok(
      codes(f.root, { kind: 'phase', task: 'APP-old', phase: 'P1' }, 'phase-exit').includes(
        'WRITE_DELETE_CONFLICT'
      )
    );
    // Malformed declarations in another ticket authorize nothing.
    unlinkSync(join(f.root, 'src/keep.ts'));
    writeFileSync(
      join(f.root, 'specs/core/core.task.APP-new.md'),
      ticket('APP-new', [{ id: 'P1', writes: ['src/new.ts'], deletes: ['src/*.ts'] }])
    );
    assert.ok(
      codes(f.root, { kind: 'phase', task: 'APP-old', phase: 'P2' }, 'phase-exit').includes(
        'UNEXPECTED_MISSING'
      )
    );
  } finally {
    f.cleanup();
  }
});
