# Research freshness и дата исследования (2026-12-25)

## Что добавлено

- Обязательное поле `researched` (ISO) в frontmatter активных узлов; опциональное `verified`
  (дата последней проверки актуальности). Валидатор: `MISSING_RESEARCH_DATE`,
  `INVALID_RESEARCH_DATE`, `INVALID_VERIFY_DATE`.
- `origin.repo` + `origin.commit` для code-grounded узлов: `research ingest` читает
  `report/context.json` (`worktree.path`, `worktree.diffRefs.head_sha`) и резолвит главный
  репозиторий (включая linked worktree -> common repo root). `researched` берётся из mtime
  `research.md` (или явного `--researched`), поэтому повторный ingest того же файла идемпотентен.
- `review-research-freshness.ts`:
  - возрастные окна (неагрессивные): `<=30д` — `fresh`, `31–90д` — `verify` («проверить
    актуальность, не блокер»), `>90д` — `stale` («проверить/обновить перед использованием»);
  - для repo-grounded узлов извлекаются файлы-якоря из текста (`src/...:line`, `packages/...`);
    проверяется `git diff recordedCommit..HEAD` и свежесть якорей; изменившиеся файлы поднимают
    `fresh` до `verify`, но не помечают узел `stale` и не меняют `status`;
  - если путь/worktree недоступен — fallback на локальный клон по `origin.mr` (с проверкой remote),
    иначе `repo.status = unavailable` (возрастное правило продолжает работать).
- CLI: `research freshness [--scope …] [--now ISO] [--verify-days 30] [--stale-days 90] [--no-repo]`
  и `research verify <ID> [--date ISO]` (фиксирует фактическую перепроверку без переписывания
  контента). `research ingest` принимает `--repo/--commit/--researched`.
- `research brief` и `research show` показывают дату ресерча и метку актуальности; в `brief`
  добавляется мягкая подсказка «Проверить актуальность перед использованием (не блокер): …» для
  `verify`/`stale`, но она не влияет на ранжирование/блокировку. `research repair` бэкфиллит
  `researched` и `origin.repo/commit` из `origin.run`/`context.json` для существующих узлов.
- Правило `AX_RESEARCH_BASE` в `inbox-flow.directive.xml`: freshness трактуется неагрессивно —
  `verify`/`stale` требуют оговорки/проверки актуальности, а не удаления узла или блокировки MR.

## Бэкфилл реальной базы (153 активных узла)

| Метрика                              |                                               Значение |
| ------------------------------------ | -----------------------------------------------------: |
| Узлов с `researched`                 |                                          **153 / 153** |
| `origin.repo` заполнен               |                                          **153 / 153** |
| `origin.commit` заполнен             | 123 / 153 (у остальных отчёт/context.json отсутствует) |
| Knowledge с проверенным репозиторием |                                            **77 / 77** |
| `fresh`                              |                                                 **68** |
| `verify` (repo-anchors-changed)      |                                                  **9** |
| `stale`                              |                                                      0 |
| `unknown`                            |                                                      0 |

Проверка на `2026-12-25` (пороги 30/90) нашла 9 узлов, чьи файлы-якоря изменились в
репозитории после исследования (все — `verify`, status остался `active`):

| Узел                                   | Изменившиеся якоря (пример)                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| CON-0002                               | `src/app/config/app-feature-config.ts`                                                                          |
| PIT-0003                               | `specs/infra-ui/infra-ui.spec.md`                                                                               |
| PIT-0031, PIT-0032, PIT-0034, PIT-0036 | `src/app/create-runtime-stores-context.ts` (+ `src/stores/data/avatar.store.ts` у PIT-0034)                     |
| PIT-0037                               | `packages/vkt-messenger/provider-v1/handlers/events/hist-dlg-state.handler.ts`, `.../shared/merge-chat-info.ts` |
| CON-0004, PIT-0043                     | `packages/vkt-messenger/provider-v1/services/data-preload-service.ts` (+ reaction-service/spec у PIT-0043)      |

Повторный `research repair --dry-run`: все счётчики 0, `research validate` — `ok: true`,
`errors: 0`, `warnings: 0`. Бэкап до freshness-миграции:
`~/.gennady/review-research.baseline-2026-12-25-pre-freshness`.

## Проверки

- Юнит/интеграционные тесты: `review-research.test.ts` + `review-research-freshness.test.ts` +
  `research.test.ts` — 28/28 pass (2 прогона).
- Покрыты сценарии: окна fresh/verify/stale; `research verify` сдвигает effective date и делает
  узел fresh; обязательность `researched` в валидаторе; извлечение якорей (без URL-ложных
  срабатываний); реальный git-репозиторий — изменение якоря переводит узел в `verify` с
  `repo.changedAnchors`, без изменения `status`; ingest берёт `researched`/`repo`/`commit` из
  `context.json`; repair бэкфиллит дату.
- Leak-scan review-skill и независимый аудит изменённого `inbox-flow.directive.xml`: PASS (см.
  коммит).

## Ограничения

- Для 30 узлов без `context.json` `origin.commit` не восстановить; repo-проверка использует
  fallback по `origin.mr` и `git log --since`, либо возвращает `repo.status=unavailable`
  (возрастная оценка при этом остаётся).
- У пороговых значений 30/90 дней граница включительная (свежий при `ageDays <= 30`); пороги
  настраиваются в `research freshness --verify-days/--stale-days`.
