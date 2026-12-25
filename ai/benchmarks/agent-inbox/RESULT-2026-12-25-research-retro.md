# Ретро и очистка research-базы (2026-12-25)

Ретро по `~/.gennady/review-research` показало: база хорошо работала как журнал прецедентов,
но накапливала структурный шум (408 source-заглушек, 3 placeholder-узла, дубли секций, мусорные
теги, потеря provenance, перекос классификации в `pitfall`). Изменения исправляют ingest,
валидатор, индекс и добавляют идемпотентный `research repair`, затем база очищена и прогнана
несколько раз для проверки сходимости.

## Что изменено

- `review-research-writer.ts`:
  - placeholder/FILL-блоки research-карточки не засасываются в базу (возвращаются в `skippedTopics`);
  - cited base-ID (`## База знаний`) отделены от knowledge-узла темы; повторный ingest обновляет
    knowledge темы, даже если case уже имеет связи;
  - knowledge получает provenance `mr/report/topic/run/worker`; общий knowledge по одинаковому
    заголовку из другого MR переиспользуется без перезаписи контента;
  - поля карточки маппятся без дублей (`Практика / решение` больше не копирует `Риски и
компромиссы`; MR-контекст `Зачем`/`Применимость к MR` уходит в case, а не в knowledge);
  - URL остаются в `sources` knowledge/case; 1:1 source-узлы по умолчанию не создаются
    (`--with-sources` оставлен как явный legacy-режим);
  - классификация типа knowledge не сводит всё к `pitfall`; теги фильтруют question-слова и числа.
- `review-research-validator.ts`: ошибки `PLACEHOLDER_CONTENT`/`PLACEHOLDER_SECTION`,
  `DUPLICATE_SECTION_CONTENT`, `UNKNOWN_RELATION`.
- `review-research-maintenance.ts` + `gennady research repair`:
  - архив stub-source / placeholder / legacy-import узлов в `.archive/`;
  - чистка битых и лишних связей, дублей секций, мусорных тегов;
  - перенос старых MR-полей knowledge обратно в case и восстановление provenance из связанного case;
  - идемпотентность (второй прогон — zero changes).
- `review-research-indexer.ts`: `## Связи` wikilinks больше не считаются дважды; кластеризация
  не тянет body-токены и использует порог overlap 0.12 (мегакластер распался); `brief` ограничивает
  precedents топ-3 summary, ранжирует по числу совпадений и фильтрует neighbors только knowledge.
- `review-research-vault.ts` / `taxonomy.md`: `supported_by` добавлен в словарь связей.
- `cli/cmd/research/*`, `cli/cmd/README.md`, golden example: `repair`, `--with-sources`, описание.

## Очистка реальной базы: 3 прогона

Бэкап до изменений: `~/.gennady/review-research.baseline-2026-12-25`.
Архив удалённых из активного графа узлов: `~/.gennady/review-research/.archive/`.

| Прогон | Reingest (19 валидных research.md)                               | Repair                                                                                                    |
| ------ | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1      | 92 updated (46 case + 46 knowledge), 0 created, 0 skipped topics | archived: 408 source + 7 legacy; updated 136; removed relations 888; deduped sections 28; cleaned tags 44 |
| 2      | 35 updated, 57 unchanged                                         | 0 archived, 0 updated                                                                                     |
| 3      | 0 updated, 92 unchanged                                          | 0 archived, 0 updated                                                                                     |

Итог после 3-го прогона: `research validate` — `ok: true`, `errors: 0`, `warnings: 0`;
`research lint` — `ok: true`, 0 warnings. Повторные прогоны показывают сходимость (прогон 3 —
полностью no-op).

5 `research.md` — шаблоны без тем/результатов или без валидных `T-NN` — пропущены как
`skippedReports` (не считаются ошибкой ingest).

## Метрики базы до / после

| Метрика                                     |                                                До |                            После |
| ------------------------------------------- | ------------------------------------------------: | -------------------------------: |
| Активные узлы                               |                                               568 |                          **153** |
| `source`-заглушки                           |                                               408 | **0** (408 в `.archive/sources`) |
| legacy-импорт `CASE-0036..0042` (orphan)    |                                                 7 |      **0** (в `.archive/legacy`) |
| Placeholder-узлы (`<!-- FILL -->`)          |                                                 3 |                            **0** |
| Узлы с дублирующимися секциями (validator)  |                               70 (+3 placeholder) |                            **0** |
| Junk-теги (question-слова/числа)            |                               17 типов у 26 узлов |                            **0** |
| Knowledge с provenance `mr/topic/report`    |                                            0 / 77 |                      **77 / 77** |
| Старые mis-mapped поля `Признаки`/`Границы` |                                                26 |        **0** (перенесены в case) |
| Рёбра графа                                 |                                              1706 |   **414** (только `informed_by`) |
| Типы связей                                 | `supported_by`, `cites`, `informs`, `informed_by` |                    `informed_by` |
| Размер markdown-узлов                       |                                           2.46 MB |               **1.42 MB (−42%)** |
| Кластеры: макс. размер knowledge            |                                  51 (мегакластер) |                           **12** |
| `research validate` (новый валидатор)       |                             76 errors на baseline |                     **0 errors** |
| `research lint`                             |                        7 warning (legacy orphans) |                            **0** |

Старый валидатор на baseline: `ok: true, 0 errors` — новые проверки находят 76 дефектов
(70 duplicate-section, 3 placeholder-content, 3 placeholder-section).

## Синтетический прогон ingest: old vs new

Фикстура: base `PAT-0001`, research-карточка с двумя темами — `T-01` заполнена (2 URL,
полный набор полей) и `T-02` — scaffold с `<!-- FILL: research worker -->`; затем повторный
ingest той же карточки с изменённым `Что нашли`.

| Метрика                                  |                            Old ingest |                                New ingest |
| ---------------------------------------- | ------------------------------------: | ----------------------------------------: |
| Узлов после ingest #1                    |                                     7 |           **3** (base + knowledge + case) |
| Placeholder-узлы из T-02                 |                                     2 |         **0** (`skippedTopics: ['T-02']`) |
| Source-заглушки                          |                                     2 | **0** (URL в `sources`, `sourceCount: 2`) |
| Узлы с дублем секций                     |                                     2 |                                     **0** |
| Junk-теги (`каков`)                      |                                     1 |                                     **0** |
| Тип нового knowledge                     | `pitfall` (эвристика по слову «риск») |         `pattern` (по «контракт» в title) |
| Provenance `mr/topic/report` у knowledge |                                     0 |                                     **1** |
| Повторный ingest обновил knowledge       |   **нет** (осталась «Первая находка») |                 **да** («Вторая находка») |

## Тесты

- `node --import tsx --test services/agent-inbox/modules/inbox-research/__tests__/review-research.test.ts cli/cmd/research/research.test.ts` — 23/23 pass.
- Добавлены регрессии: placeholder/FILL skip, обновление knowledge при наличии cited base-ID,
  mapping полей без дублей, provenance, validator (placeholder/duplicate/unknown relation),
  repair (архив, prune, dedupe, tags, legacy migration, idempotent second pass).
- Changeset `ai/directives/agent-inbox/golden-chat-output.example.md`: leak-scan clean; audit
  record — `Audit: PASS (independent, 2026-12-25, scan clean)`.

## Ограничения

- 31 knowledge-узел старого формата получает provenance из самого раннего связанного case;
  исходные отчёты для них в `~/.gennady/agent-inbox/mrs/**` отсутствуют, поэтому поля
  `Признаки`/`Границы применимости`/`Практика / решение` мигрированы консервативно (n/a, MR-контекст
  перенесён в case), а не пересчитаны из исходного research.md.
- Схема knowledge по-прежнему 9-секционная, а research-карточка — 5-полная; ingest честно
  оставляет неприменимые секции `n/a`, не дублируя поля.
- Кластеров стало 48 (много singleton-кластеров) вместо 14 с мегакластером; это ожидаемо для
  разнородных тем, но MOC-карты в `maps/` пока не генерируются.
