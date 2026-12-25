// @file: Tests for research freshness windows, repository-anchor checks, research date and verification CLI.
// @consumers: node:test runner
// @tasks: N/A

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assessNoteFreshness,
  buildResearchFreshnessReport,
  extractResearchAnchors,
} from '../review-research-freshness.ts';
import { showResearchNote } from '../review-research-indexer.ts';
import { repairResearchVault } from '../review-research-maintenance.ts';
import { validateResearchVault } from '../review-research-validator.ts';
import { initResearchVault } from '../review-research-vault.ts';
import {
  addResearchNode,
  ingestResearchFile,
  verifyResearchNode,
} from '../review-research-writer.ts';

const GIT = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;

function withRoot(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'review-research-freshness-'));
  try {
    initResearchVault(root);
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Freshness Test',
      GIT_AUTHOR_EMAIL: 'freshness@example.test',
      GIT_COMMITTER_NAME: 'Freshness Test',
      GIT_COMMITTER_EMAIL: 'freshness@example.test',
    },
  }).trim();
}

function nodeFile(root: string, dir: string, prefix: string): string {
  const folder = join(root, 'nodes', dir);
  const name = readdirSync(folder).find((entry) => entry.startsWith(prefix));
  assert.ok(name, `node file ${prefix} not found`);
  return join(folder, name!);
}

function createGitRepo(): { dir: string; sha: string } {
  const dir = mkdtempSync(join(tmpdir(), 'review-research-repo-'));
  git(dir, 'init', '-q');
  writeFileSync(join(dir, 'src-a-placeholder.txt'), 'placeholder\n');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'initial');
  return { dir, sha: git(dir, 'rev-parse', 'HEAD') };
}

describe('review-research freshness', () => {
  it('assesses age windows non-aggressively and lets verification refresh effective date', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Свежий узел',
        summary: 'Свежий узел с недавним исследованием.',
        researched: '2026-12-20T00:00:00.000Z',
        sources: [{ url: 'https://example.org/fresh' }],
      });
      addResearchNode(root, {
        type: 'pitfall',
        title: 'Средний узел',
        summary: 'Узел среднего возраста для проверки окна verify.',
        researched: '2026-11-10T00:00:00.000Z',
        sources: [{ url: 'https://example.org/verify' }],
      });
      addResearchNode(root, {
        type: 'concept',
        title: 'Старый узел',
        summary: 'Узел старше трёх месяцев для проверки stale.',
        researched: '2026-08-01T00:00:00.000Z',
        sources: [{ url: 'https://example.org/stale' }],
      });
      const now = '2026-12-25T00:00:00.000Z';
      const fresh = assessNoteFreshness(showResearchNote(root, 'PAT-0001').note!, {
        now,
        checkRepo: false,
      });
      assert.equal(fresh.state, 'fresh');
      assert.equal(fresh.ageDays, 5);
      const verify = assessNoteFreshness(showResearchNote(root, 'PIT-0001').note!, {
        now,
        checkRepo: false,
      });
      assert.equal(verify.state, 'verify');
      assert.deepEqual(verify.reasons, ['age>30d']);
      const stale = assessNoteFreshness(showResearchNote(root, 'CON-0001').note!, {
        now,
        checkRepo: false,
      });
      assert.equal(stale.state, 'stale');
      assert.ok(stale.ageDays! > 90);
      const report = buildResearchFreshnessReport(root, { now, checkRepo: false });
      assert.deepEqual(report.counts, { fresh: 1, verify: 1, stale: 1, unknown: 0 });

      const verified = verifyResearchNode(root, 'PIT-0001', { date: '2026-12-24T00:00:00.000Z' });
      assert.equal(verified.action, 'updated');
      const after = assessNoteFreshness(showResearchNote(root, 'PIT-0001').note!, {
        now,
        checkRepo: false,
      });
      assert.equal(after.state, 'fresh');
      assert.equal(after.verified, '2026-12-24T00:00:00.000Z');
      assert.equal(after.ageDays, 1);
      assert.equal(showResearchNote(root, 'PIT-0001').freshness?.state, 'fresh');
    });
  });

  it('requires a valid researched date for active nodes in validator', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Узел с датой',
        summary: 'Нормальный узел с датой исследования.',
      });
      const file = nodeFile(root, 'patterns', 'PAT-0001');
      const original = readFileSync(file, 'utf8');
      writeFileSync(file, original.replace(/^researched:.*\n/m, ''));
      const missing = validateResearchVault(root);
      assert.equal(missing.ok, false);
      assert.ok(missing.issues.some((i) => i.code === 'MISSING_RESEARCH_DATE'));
      writeFileSync(file, original.replace(/^researched:.*$/m, 'researched: not-a-date'));
      const invalid = validateResearchVault(root);
      assert.equal(invalid.ok, false);
      assert.ok(invalid.issues.some((i) => i.code === 'INVALID_RESEARCH_DATE'));
    });
  });

  it(
    'extracts repository anchors and detects changed anchors without making node stale aggressively',
    { skip: !GIT },
    () => {
      const { dir, sha } = createGitRepo();
      try {
        assert.deepEqual(
          extractResearchAnchors('Правка в `src/a.ts:10` и https://example.org/foo.ts.'),
          ['src/a.ts']
        );
        withRoot((root) => {
          addResearchNode(root, {
            type: 'pattern',
            title: 'Исследование по коду',
            summary: 'Изменение в `src/a.ts:10` важно для инварианта.',
            researched: new Date().toISOString(),
            origin: { mr: 'group/repo!1', repo: dir, commit: sha },
            sources: [{ url: 'https://example.org/code' }],
          });
          const before = assessNoteFreshness(showResearchNote(root, 'PAT-0001').note!, {
            now: new Date().toISOString(),
          });
          assert.equal(before.repo.status, 'checked');
          assert.deepEqual(before.anchors, ['src/a.ts']);
          assert.deepEqual(before.repo.changedAnchors, []);
          assert.equal(before.state, 'fresh');

          writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 2;\n');
          git(dir, 'add', '.');
          git(dir, 'commit', '-q', '-m', 'change anchor');
          const after = assessNoteFreshness(showResearchNote(root, 'PAT-0001').note!, {
            now: new Date(Date.now() + 1000).toISOString(),
          });
          assert.equal(after.repo.status, 'checked');
          assert.deepEqual(after.repo.changedAnchors, ['src/a.ts']);
          assert.ok(after.reasons.includes('repo-anchors-changed'));
          assert.equal(after.state, 'verify');
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it(
    'ingests researched date and repo/commit provenance from report context',
    { skip: !GIT },
    () => {
      const { dir, sha } = createGitRepo();
      const reportDir = mkdtempSync(join(tmpdir(), 'review-research-context-'));
      try {
        writeFileSync(
          join(reportDir, 'context.json'),
          JSON.stringify({
            ref: 'group/repo!2',
            worktree: { path: dir, diffRefs: { head_sha: sha } },
          })
        );
        const researchPath = join(reportDir, 'research.md');
        writeFileSync(
          researchPath,
          [
            '## Результаты',
            '',
            '### T-01 — Контракт повторов',
            '',
            '- Зачем (что в MR зависит): зависит от `src/a.ts:10`.',
            '- Что нашли: Инвариант подтверждён в `src/a.ts:10` — https://example.org/a (2026).',
            '- Применимость к MR: Проверить `src/a.ts`.',
            '- Альтернативы и риски: Риск устаревания.',
            '- Открытые вопросы: нет.',
          ].join('\n')
        );
        withRoot((root) => {
          const result = ingestResearchFile(root, researchPath, {
            ref: 'group/repo!2',
            reportDir,
            researched: '2026-12-24T12:00:00.000Z',
          });
          assert.equal(result.action, 'ingested');
          const knowledgeId = result.ids.find((id) => id.startsWith('PAT-'))!;
          const knowledge = showResearchNote(root, knowledgeId).note!;
          assert.equal(knowledge.researched, '2026-12-24T12:00:00.000Z');
          assert.equal(knowledge.origin.repo, realpathSync(dir));
          assert.equal(knowledge.origin.commit, sha);
          const caseNote = showResearchNote(root, 'CASE-0001').note!;
          assert.equal(caseNote.researched, '2026-12-24T12:00:00.000Z');
          assert.equal(caseNote.origin.repo, realpathSync(dir));
          assert.equal(caseNote.origin.commit, sha);
          const fresh = buildResearchFreshnessReport(root, {
            now: '2026-12-25T00:00:00.000Z',
          });
          assert.equal(fresh.items[0]!.state, 'fresh');
          assert.equal(fresh.items[0]!.repo.status, 'checked');
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(reportDir, { recursive: true, force: true });
      }
    }
  );

  it('repair backfills researched date for legacy nodes', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Старый узел без даты',
        summary: 'Узел, созданный до введения обязательной даты ресерча.',
      });
      const file = nodeFile(root, 'patterns', 'PAT-0001');
      const original = readFileSync(file, 'utf8');
      writeFileSync(file, original.replace(/^researched:.*\n/m, ''));
      assert.equal(validateResearchVault(root).ok, false);
      const repaired = repairResearchVault(root);
      assert.equal(repaired.counts.datedNodes, 1);
      assert.equal(validateResearchVault(root).ok, true);
      const researched = /^researched:\s*(.+)$/m.exec(readFileSync(file, 'utf8'))?.[1];
      assert.ok(researched && Number.isFinite(Date.parse(researched.trim())));
    });
  });
});
