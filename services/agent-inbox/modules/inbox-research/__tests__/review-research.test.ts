// @file: Integration tests for the markdown review-research graph, index, search, brief, ingest and validation.
// @consumers: node:test runner
// @tasks: N/A

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  briefResearch,
  buildResearchIndex,
  loadResearchIndex,
  neighborsOf,
  searchResearch,
  showResearchNote,
} from '../review-research-indexer.ts';
import {
  addResearchNode,
  importResearchPath,
  ingestResearchFile,
  linkResearchNodes,
  upsertResearchNode,
} from '../review-research-writer.ts';
import { validateResearchVault } from '../review-research-validator.ts';
import { initResearchVault, resolveReviewResearchRoot } from '../review-research-vault.ts';

function withRoot(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'review-research-test-'));
  try {
    initResearchVault(root);
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('review-research vault and index', () => {
  it('initializes the markdown graph scaffold and deterministic empty index', () => {
    withRoot((root) => {
      assert.ok(readFileSync(join(root, 'README.md'), 'utf8').includes('Review Research Base'));
      const taxonomy = readFileSync(join(root, 'taxonomy.md'), 'utf8');
      assert.match(taxonomy, /## Синонимы/);
      const index = buildResearchIndex(root);
      assert.equal(index.stats.nodes, 0);
      assert.equal(index.manifest.schemaVersion, 1);
      assert.ok(readFileSync(join(root, 'index.md'), 'utf8').includes('Review Research Index'));
    });
  });

  it('adds nodes, normalizes RU/EN queries, ranks fields and expands aliases', () => {
    withRoot((root) => {
      const created = addResearchNode(root, {
        type: 'pattern',
        title: 'Идемпотентность повторов',
        summary: 'Повтор должен быть идемпотентен по ключу операции.',
        tags: ['architecture', 'reliability'],
        aliases: ['idempotent retry', 'идемпотентный повтор', 'ёмкость'],
        confidence: 'high',
        sources: [{ url: 'https://example.com/retry', title: 'Retry guide', date: '2026-01-01' }],
      });
      assert.deepEqual(created.ids, ['PAT-0001']);
      addResearchNode(root, {
        type: 'pitfall',
        title: 'Повтор без ключа',
        summary: 'Повтор без ключа создаёт дубль.',
        tags: ['reliability'],
        relations: [{ rel: 'contradicts', to: 'PAT-0001' }],
      });

      const byAlias = searchResearch(root, 'idempotent');
      assert.equal(byAlias.total, 1);
      assert.equal(byAlias.hits[0]!.id, 'PAT-0001');
      assert.ok(byAlias.hits[0]!.matchedFields.includes('aliases'));

      const normalized = searchResearch(root, 'ЕМКОСТЬ');
      assert.equal(normalized.total, 1);
      assert.equal(normalized.hits[0]!.id, 'PAT-0001');

      const partial = searchResearch(root, 'повтор таймаут');
      assert.equal(partial.mode, 'any');
      assert.equal(partial.total, 2);
      assert.deepEqual(partial.missingTerms, ['таймаут']);

      const phrase = searchResearch(root, '"ключу операции"');
      assert.equal(phrase.mode, 'all');
      assert.equal(phrase.total, 1);

      const filtered = searchResearch(root, 'tag:reliability type:pitfall');
      assert.equal(filtered.mode, 'filter');
      assert.equal(filtered.total, 1);

      const excluded = searchResearch(root, 'повтор -дубль');
      assert.equal(excluded.total, 1);
      assert.equal(excluded.hits[0]!.id, 'PAT-0001');

      const multiplePhrases = searchResearch(root, '"ключу операции" "повтор должен"');
      assert.equal(multiplePhrases.total, 1);
      assert.equal(multiplePhrases.hits[0]!.id, 'PAT-0001');

      const optionsFiltered = searchResearch(root, 'повтор', {
        tags: ['reliability'],
        types: ['pattern'],
      });
      assert.equal(optionsFiltered.total, 1);
      assert.equal(optionsFiltered.hits[0]!.id, 'PAT-0001');
    });
  });

  it('expands taxonomy synonyms in both directions (alias → canonical)', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Idempotency',
        summary: 'Repeated calls are safe.',
        tags: ['reliability'],
        sources: [{ url: 'https://example.com/idempotency' }],
      });
      const result = searchResearch(root, 'идемпотентность');
      assert.equal(result.total, 1);
      assert.equal(result.hits[0]!.id, 'PAT-0001');
      assert.ok(result.expandedTerms['идемпотентность']!.includes('idempotency'));
    });
  });

  it('derives dynamic clusters from knowledge and excludes precedents from default search scope', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Singleflight retry queue',
        summary: 'Retry and queue dedup.',
        tags: ['dedup'],
        sources: [{ url: 'https://example.com/a' }],
      });
      addResearchNode(root, {
        type: 'pattern',
        title: 'Singleflight retry queue lock',
        summary: 'Retry and queue lock.',
        tags: ['dedup'],
        sources: [{ url: 'https://example.com/b' }],
      });
      addResearchNode(root, {
        type: 'case',
        title: 'Прецедент: Singleflight retry',
        summary: 'Precedent.',
        origin: { mr: 'group/project!99', topic: 'T-01' },
        sources: [{ url: 'https://example.com/c' }],
      });
      buildResearchIndex(root);
      const index = loadResearchIndex(root)!;
      assert.equal(index.clusters.length, 1);
      assert.equal(index.clusters[0]!.knowledgeIds.length, 2);
      assert.match(index.clusters[0]!.label, /singleflight/i);
      const defaultSearch = searchResearch(root, 'singleflight');
      assert.equal(defaultSearch.scope, 'knowledge');
      assert.equal(defaultSearch.total, 2);
      assert.ok(defaultSearch.hits.every((h) => h.type !== 'case'));
      const precedents = searchResearch(root, 'singleflight', { scope: 'precedents' });
      assert.equal(precedents.scope, 'precedents');
      assert.equal(precedents.total, 1);
      assert.equal(precedents.hits[0]!.type, 'case');
    });
  });

  it('rejects path-traversal or malformed explicit IDs', () => {
    withRoot((root) => {
      assert.throws(
        () =>
          addResearchNode(root, {
            id: 'PAT-../../../../escaped',
            type: 'pattern',
            title: 'Escaped',
            summary: 'Attempted escape.',
          }),
        /invalid ID/
      );
      assert.throws(
        () =>
          addResearchNode(root, {
            id: 'PAT-1',
            type: 'pattern',
            title: 'Malformed',
            summary: 'Malformed ID.',
          }),
        /invalid ID/
      );
      assert.equal(validateResearchVault(root).stats.nodes, 0);
    });
  });

  it('rebuilds the index deterministically and exposes graph neighbors', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Идемпотентность',
        summary: 'Повтор идемпотентен.',
        tags: ['reliability'],
      });
      addResearchNode(root, {
        type: 'pitfall',
        title: 'Дубль при повторе',
        summary: 'Без ключа возникает дубль.',
        tags: ['reliability'],
        relations: [{ rel: 'contradicts', to: 'PAT-0001' }],
      });
      const first = buildResearchIndex(root);
      const terms1 = readFileSync(join(root, '.index', 'terms.json'), 'utf8');
      const links1 = readFileSync(join(root, '.index', 'links.json'), 'utf8');
      const notes1 = readFileSync(join(root, '.index', 'notes.jsonl'), 'utf8');
      const second = buildResearchIndex(root);
      assert.equal(second.manifest.sourceHash, first.manifest.sourceHash);
      assert.equal(readFileSync(join(root, '.index', 'terms.json'), 'utf8'), terms1);
      assert.equal(readFileSync(join(root, '.index', 'links.json'), 'utf8'), links1);
      assert.equal(readFileSync(join(root, '.index', 'notes.jsonl'), 'utf8'), notes1);
      const neighbors = neighborsOf(loadResearchIndex(root)!, 'PAT-0001', 2);
      assert.ok(neighbors.some((n) => n.id === 'PIT-0001' && n.rel === 'contradicts'));
    });
  });

  it('builds a bounded brief with compressed claim, gaps and exact retrieval commands', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Идемпотентность повторов',
        summary: 'Повтор должен быть идемпотентен по ключу операции.',
        tags: ['reliability'],
        confidence: 'high',
        sources: [{ url: 'https://example.com/idempotency' }],
      });
      addResearchNode(root, {
        type: 'pitfall',
        title: 'Повтор без ключа',
        summary: 'Повтор без ключа создаёт дубль.',
        tags: ['reliability'],
      });
      const brief = briefResearch(root, 'повтор и таймаут', { budget: 500 });
      assert.equal(brief.matched, 2);
      assert.deepEqual(brief.coverage.missingTerms, ['таймаут']);
      assert.ok(brief.summary.length >= 1);
      assert.ok(brief.howToGet.some((x) => x.cmd?.includes('research show')));
      assert.ok(brief.howToGet.some((x) => x.path?.endsWith('.md')));
      assert.match(brief.summaryText, /## База знаний/);
      assert.match(brief.summaryText, /research show/);
      assert.ok(brief.estimatedTokens <= 500);
      assert.ok(brief.suggestedResearchTopics.some((t) => t.includes('таймаут')));
    });
  });

  it('upserts by id/title/source URL and links existing nodes', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Идемпотентность повторов',
        summary: 'Повтор идемпотентен по ключу.',
        tags: ['architecture'],
        sources: [{ url: 'https://example.com/retry', title: 'Retry' }],
      });
      addResearchNode(root, {
        type: 'pitfall',
        title: 'Повтор без ключа',
        summary: 'Дубль.',
        tags: ['reliability'],
      });
      const updated = upsertResearchNode(root, {
        type: 'pattern',
        title: 'Идемпотентность повторов',
        summary: 'Обновлённое описание.',
        tags: ['reliability'],
        confidence: 'high',
      });
      assert.equal(updated.action, 'updated');
      assert.equal(updated.deduplicatedBy, 'title/alias');
      assert.deepEqual(updated.ids, ['PAT-0001']);
      const linked = linkResearchNodes(root, 'PAT-0001', 'mitigates', 'PIT-0001');
      assert.equal(linked.action, 'linked');
      const shown = showResearchNote(root, 'PAT-0001');
      assert.equal(shown.ok, true);
      assert.ok(shown.note!.relations.some((r) => r.rel === 'mitigates' && r.to === 'PIT-0001'));
      assert.ok(shown.neighbors!.some((n) => n.id === 'PIT-0001'));
      assert.ok(shown.markdown!.includes('mitigates') && shown.markdown!.includes('[[PIT-0001]]'));
      assert.equal(
        linkResearchNodes(root, 'PAT-0001', 'mitigates', 'PIT-0001').action,
        'unchanged'
      );

      assert.throws(
        () =>
          upsertResearchNode(root, {
            id: 'PAT-../../escaped',
            title: 'Идемпотентность повторов',
          }),
        /invalid ID/
      );
      assert.throws(
        () => upsertResearchNode(root, { id: 'PAT-0001', type: 'pitfall' }),
        /prefix does not match/
      );

      const statusUpdate = upsertResearchNode(root, { id: 'PAT-0001', status: 'needs-review' });
      assert.equal(statusUpdate.action, 'updated');
      assert.equal(showResearchNote(root, 'PAT-0001').note!.status, 'needs-review');
      const titleUpdate = upsertResearchNode(root, {
        id: 'PAT-0001',
        title: 'Идемпотентность повторов (обновлено)',
      });
      assert.equal(titleUpdate.action, 'updated');
      assert.equal(
        showResearchNote(root, 'PAT-0001').note!.title,
        'Идемпотентность повторов (обновлено)'
      );
      const sourceUpdate = upsertResearchNode(root, {
        id: 'PAT-0001',
        sources: [{ url: 'https://example.com/extra', title: 'Extra' }],
      });
      assert.equal(sourceUpdate.action, 'updated');
      const updatedMarkdown = showResearchNote(root, 'PAT-0001').markdown!;
      const sourcesSection =
        /^## Источники и происхождение\n\n([\s\S]*?)(?=\n## )/m.exec(updatedMarkdown)?.[1] ?? '';
      assert.ok(sourcesSection.includes('https://example.com/extra'));
      assert.ok(sourcesSection.includes('https://example.com/retry'));
      assert.ok(!sourcesSection.includes('n/a — внешние источники не указаны.'));
    });
  });

  it('validates schema, duplicate aliases and broken links', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Повтор',
        summary: 'Описание.',
        tags: ['reliability'],
        aliases: ['repeated'],
      });
      addResearchNode(root, {
        type: 'pitfall',
        title: 'Другое имя',
        summary: 'Описание.',
        tags: ['reliability'],
        aliases: ['repeated'],
      });
      const invalid = validateResearchVault(root, { lint: true });
      assert.equal(invalid.ok, false);
      assert.ok(invalid.issues.some((i) => i.code === 'DUPLICATE_ALIAS'));
      assert.ok(invalid.issues.some((i) => i.code === 'MISSING_PROVENANCE'));
      const file = join(root, 'nodes', 'patterns', 'PAT-0001-повтор.md');
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(
          'relations: []',
          'relations:\n  - rel: supports\n    to: PAT-9999'
        )
      );
      const broken = validateResearchVault(root);
      assert.ok(broken.issues.some((i) => i.code === 'BROKEN_RELATION'));
    });
  });

  it('ingests research.md into case/source nodes idempotently and validates', () => {
    withRoot((root) => {
      addResearchNode(root, {
        type: 'pattern',
        title: 'Идемпотентность повторов',
        summary: 'Повтор идемпотентен по ключу.',
        tags: ['architecture'],
        confidence: 'high',
        sources: [{ url: 'https://example.com/retry' }],
      });
      const reportDir = mkdtempSync(join(tmpdir(), 'review-research-report-'));
      try {
        const researchPath = join(reportDir, 'research.md');
        writeFileSync(
          researchPath,
          `# Исследование — group/project!1

## Фактура MR

Нужны повторы.

## База знаний

Использовано: PAT-0001 — повтор идемпотентен по ключу. Как получить: research show PAT-0001 --json.

## Темы ресерча

| Тема | Из каких фактов / узлов следует | Что ищем | Зачем | Решение оператора |
| --- | --- | --- | --- | --- |
| T-01 — идемпотентность повторов | PAT-0001 | практики | зависит надёжность | selected |

## Решение оператора

Выбрана T-01.

## Результаты

### T-01 — идемпотентность повторов

- Зачем (что в MR зависит): надёжность повторов.
- Что нашли: Ключ идемпотентности стабилен на границе повтора — https://example.org/idempotency (2026).
- Применимость к MR: Проверить ключ на всех путях повтора.
- Альтернативы и риски: Памяти недостаточно.
- Открытые вопросы: Где хранить ключ?
`
        );
        const first = ingestResearchFile(root, researchPath, {
          ref: 'group/project!1',
          reportDir,
        });
        assert.equal(first.action, 'ingested');
        assert.ok(first.ids.includes('CASE-0001'));
        assert.ok(first.ids.includes('SRC-0001'));
        assert.equal(first.sources, 1);
        const second = ingestResearchFile(root, researchPath, {
          ref: 'group/project!1',
          reportDir,
        });
        assert.deepEqual(second.ids, first.ids);
        assert.equal(second.nodes?.filter((n) => n.action === 'created').length, 0);
        assert.ok(second.nodes?.every((n) => n.action === 'unchanged'));
        const filesBefore = first.paths.map((p) => readFileSync(join(root, p), 'utf8'));
        const third = ingestResearchFile(root, researchPath, {
          ref: 'group/project!1',
          reportDir,
        });
        assert.ok(third.nodes?.every((n) => n.action === 'unchanged'));
        assert.deepEqual(
          first.paths.map((p) => readFileSync(join(root, p), 'utf8')),
          filesBefore
        );
        assert.equal(validateResearchVault(root).ok, true);
        const shown = showResearchNote(root, 'CASE-0001');
        assert.ok(
          shown.note!.relations.some((r) => r.rel === 'informed_by' && r.to === 'PAT-0001')
        );
      } finally {
        rmSync(reportDir, { recursive: true, force: true });
      }
    });
  });

  it('ignores unknown and self-referential base IDs during ingest', () => {
    withRoot((root) => {
      const reportDir = mkdtempSync(join(tmpdir(), 'review-research-report-'));
      try {
        const researchPath = join(reportDir, 'research.md');
        const writeResearch = (baseLine: string): void =>
          writeFileSync(
            researchPath,
            `# Исследование — group/project!3

## Фактура MR

Повторы.

## База знаний

${baseLine}

## Темы ресерча

| Тема | Из каких фактов / узлов следует | Что ищем | Зачем | Решение оператора |
| --- | --- | --- | --- | --- |
| T-01 — повторы | факт MR | практики | надёжность | selected |

## Решение оператора

Выбрана T-01.

## Результаты

### T-01 — повторы

- Что нашли: Ключ стабилен — https://example.org/key (2026).
- Применимость к MR: Проверить пути повтора.
`
          );
        writeResearch('Использован PAT-0099 и CASE-0001.');
        const first = ingestResearchFile(root, researchPath, {
          ref: 'group/project!3',
          reportDir,
        });
        assert.equal(validateResearchVault(root).ok, true);
        assert.equal(first.ids.length, 3);
        writeResearch('Использованы PAT-0099, CASE-0001 и SRC-0001.');
        const second = ingestResearchFile(root, researchPath, {
          ref: 'group/project!3',
          reportDir,
        });
        assert.equal(second.ids.length, 3);
        assert.equal(validateResearchVault(root).ok, true);
        const caseNote = showResearchNote(root, 'CASE-0001').note!;
        assert.ok(
          !caseNote.relations.some(
            (r) =>
              r.rel === 'informed_by' &&
              (r.to === 'CASE-0001' || r.to === 'SRC-0001' || r.to === 'PAT-0099')
          )
        );
        assert.ok(caseNote.relations.some((r) => r.rel === 'informed_by'));
      } finally {
        rmSync(reportDir, { recursive: true, force: true });
      }
    });
  });

  it('ingests legacy top-level topic sections and keeps source nodes unique per URL', () => {
    withRoot((root) => {
      const reportDir = mkdtempSync(join(tmpdir(), 'review-research-legacy-'));
      try {
        const researchPath = join(reportDir, 'research.md');
        writeFileSync(
          researchPath,
          `## T-01. Надёжность кэша

- **Что нашли:** Инкрементальный кэш ломается на смене props Child.
- **Применимость к MR:** Проверить инвалидацию.
### Источники (2)
1. https://github.com/org/repo-one
2. https://github.com/org/repo-two

## T-02 — Второй вопрос

- Что нашли: Ответ второй — https://example.org/other.
- Открытые вопросы: нет.
`
        );
        const result = ingestResearchFile(root, researchPath, {
          ref: 'group/project!5',
          reportDir,
        });
        assert.equal(result.action, 'ingested');
        assert.equal(result.sources, 3);
        assert.equal(result.ids.length, 7);
        assert.equal(validateResearchVault(root).ok, true);
        const case1 = showResearchNote(root, 'CASE-0001').note!;
        assert.equal(case1.title, 'Прецедент: Надёжность кэша');
        assert.ok(case1.summary.includes('Инкрементальный кэш'));
        assert.ok(case1.summary !== '####');
        const sourceTitles = result.ids
          .filter((id) => id.startsWith('SRC-'))
          .map((id) => showResearchNote(root, id).note!.title);
        assert.equal(new Set(sourceTitles).size, 3);
        const sourceMarkdown = showResearchNote(root, 'SRC-0001').markdown!;
        assert.ok(!sourceMarkdown.includes('Инкрементальный кэш ломается'));
        assert.equal(case1.relations.filter((r) => r.rel === 'cites').length, 2);
        const knowledgeId = case1.relations.find((r) => r.rel === 'informed_by')!.to;
        const knowledge = showResearchNote(root, knowledgeId).note!;
        assert.equal(knowledge.title, 'Надёжность кэша');
        assert.ok(!knowledge.title.includes('group/project!5'));
      } finally {
        rmSync(reportDir, { recursive: true, force: true });
      }
    });
  });

  it('reuses a shared source node across reports without rewriting provenance or bloating content', () => {
    withRoot((root) => {
      const reportDir = mkdtempSync(join(tmpdir(), 'review-research-reuse-'));
      try {
        const writeReport = (name: string, ref: string, url: string): string => {
          const file = join(reportDir, name);
          writeFileSync(
            file,
            `## T-01 — Общая тема

- Что нашли: Вывод — ${url}.
- Применимость к MR: Проверить.
`
          );
          return file;
        };
        const sharedUrl = 'https://github.com/org/shared-source';
        const first = ingestResearchFile(root, writeReport('a.md', 'group/project!10', sharedUrl), {
          ref: 'group/project!10',
          reportDir,
        });
        const sourceId = first.ids.find((id) => id.startsWith('SRC-'))!;
        const before = showResearchNote(root, sourceId).note!;
        const second = ingestResearchFile(
          root,
          writeReport('b.md', 'group/project!11', sharedUrl),
          { ref: 'group/project!11', reportDir }
        );
        const sourceIds = second.ids.filter((id) => id.startsWith('SRC-'));
        assert.deepEqual(sourceIds, [sourceId]);
        const after = showResearchNote(root, sourceId).note!;
        assert.deepEqual(after.origin, before.origin);
        assert.equal(after.relations.filter((r) => r.rel === 'informs').length, 2);
        assert.ok(!after.body.includes('Вывод —'));
        const caseIds = second.ids.filter((id) => id.startsWith('CASE-'));
        assert.deepEqual(caseIds, ['CASE-0002']);
        assert.equal(showResearchNote(root, 'CASE-0001').note!.title, 'Прецедент: Общая тема');
        assert.equal(showResearchNote(root, 'CASE-0002').note!.title, 'Прецедент: Общая тема');
        const knowledgeIds = second.ids.filter(
          (id) => !id.startsWith('CASE-') && !id.startsWith('SRC-')
        );
        assert.equal(knowledgeIds.length, 1);
        const knowledge = showResearchNote(root, knowledgeIds[0]!).note!;
        assert.ok(!knowledge.title.includes('group/project'));
        assert.equal(validateResearchVault(root).ok, true);
      } finally {
        rmSync(reportDir, { recursive: true, force: true });
      }
    });
  });

  it('handles heading-style findings without treating headings as summary values', () => {
    withRoot((root) => {
      const reportDir = mkdtempSync(join(tmpdir(), 'review-research-heading-'));
      try {
        const researchPath = join(reportDir, 'research.md');
        writeFileSync(
          researchPath,
          `# Исследование — group/project!6

## Результаты

### T-01. Надёжность кэша

#### Что нашли

Текст находки без маркированного списка и http-ссылок.

#### Альтернативы и риски

Текст рисков.

#### Открытые вопросы

Текст вопросов.
`
        );
        const result = ingestResearchFile(root, researchPath, {
          ref: 'group/project!6',
          reportDir,
        });
        assert.equal(result.action, 'ingested');
        assert.equal(validateResearchVault(root).ok, true);
        const note = showResearchNote(root, 'CASE-0001').note!;
        assert.equal(note.title, 'Прецедент: Надёжность кэша');
        assert.ok(note.summary.includes('Текст находки'));
        assert.ok(!note.body.includes('\n####\n'));
        const knowledgeId = note.relations.find((r) => r.rel === 'informed_by')!.to;
        const knowledge = showResearchNote(root, knowledgeId).note!;
        assert.ok(knowledge.summary.includes('Текст находки'));
        assert.ok(!knowledge.body.includes('\n####\n'));
      } finally {
        rmSync(reportDir, { recursive: true, force: true });
      }
    });
  });

  it('imports existing markdown research artifacts as case nodes', () => {
    withRoot((root) => {
      const dir = mkdtempSync(join(tmpdir(), 'review-research-import-'));
      try {
        mkdirSync(join(dir, 'nested'), { recursive: true });
        writeFileSync(
          join(dir, 'nested', 'analysis.md'),
          '# Old analysis\n\nUseful finding https://example.net/source\n'
        );
        const result = importResearchPath(root, dir, { ref: 'group/project!2' });
        assert.equal(result.action, 'imported');
        assert.equal(result.ids.length, 1);
        assert.equal(validateResearchVault(root).ok, true);
        const repeated = importResearchPath(root, dir, { ref: 'group/project!2' });
        assert.equal(repeated.ids.length, 1);
        assert.ok(repeated.nodes?.every((n) => n.action === 'unchanged'));
        assert.equal(validateResearchVault(root).ok, true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('review-research root resolution', () => {
  it('resolves explicit root override and default ~/.gennady/review-research', () => {
    assert.equal(resolveReviewResearchRoot('/tmp/custom-research'), '/tmp/custom-research');
    assert.match(resolveReviewResearchRoot(), /\.gennady\/review-research$/);
  });
});
