# AGENTS — cli (продолжение корневого)

**Точка входа:** [gennady.ts](gennady.ts) — разбор команды и динамический импорт из `cmd/`.

**Команды (cmd/):** каждая команда — папка `cmd/<name>/` с `index.ts`, `<name>.cmd.ts`. Единый `cmd/README.md` содержит use cases и таблицу команд. При добавлении/изменении команды синхронно обновить: `cmd/README.md`, help в [gennady.ts](gennady.ts) (блок Commands + switch) и эту таблицу.

| Команда           | Папка                                            | Назначение                                                                                       |
| ----------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| commit            | [cmd/commit/](cmd/commit/)                       | Генерация commit из staged → cli/utils/commit-gen                                                |
| cat               | [cmd/cat/](cmd/cat/)                             | Вывод файлов XML/MD → cli/utils/cat-gen                                                          |
| review            | [cmd/review/](cmd/review/)                       | Ревью staged изменений через AI-модели                                                           |
| vcs-reply         | [cmd/vcs-reply/](cmd/vcs-reply/)                 | Постинг ответов в GitLab MR discussions                                                          |
| vcs-draft-note    | [cmd/vcs-draft-note/](cmd/vcs-draft-note/)       | Управление черновиками (draft notes) в GitLab MR                                                 |
| vcs-approve       | [cmd/vcs-approve/](cmd/vcs-approve/)             | Approve GitLab MR через API                                                                      |
| vcs-mr-create     | [cmd/vcs-mr-create/](cmd/vcs-mr-create/)         | Создание MR/PR из текущей ветки (GitLab + GitHub)                                                |
| vcs-mr-edit       | [cmd/vcs-mr-edit/](cmd/vcs-mr-edit/)             | Редактирование MR/PR (title, draft/ready, labels)                                                |
| vcs-discussions   | [cmd/vcs-discussions/](cmd/vcs-discussions/)     | Человекочитаемый вывод дискуссий MR/PR                                                           |
| vcs-react         | [cmd/vcs-react/](cmd/vcs-react/)                 | Emoji реакции на комментарии (👍 🚀 ❤️)                                                          |
| vcs-diff          | [cmd/vcs-diff/](cmd/vcs-diff/)                   | Список изменённых файлов MR или содержимое файла на head                                         |
| vcs-todo          | [cmd/vcs-todo/](cmd/vcs-todo/)                   | Закрытие pending-todo GitLab (финализация MR)                                                    |
| vcs-pipeline      | [cmd/vcs-pipeline/](cmd/vcs-pipeline/)           | Статус пайплайна MR: сводка джоб, логи упавших                                                   |
| vcs-job           | [cmd/vcs-job/](cmd/vcs-job/)                     | Управление джобой пайплайна (status/play/cancel/retry)                                           |
| vcs-job-log       | [cmd/vcs-job-log/](cmd/vcs-job-log/)             | Сырой/фильтрованный лог джобы пайплайна                                                          |
| vcs-worktree      | [cmd/vcs-worktree/](cmd/vcs-worktree/)           | Подготовка read-only git worktree для MR review                                                  |
| inbox             | [cmd/inbox/](cmd/inbox/)                         | Интерактивный разбор входящих GitLab MR                                                          |
| review-verify     | [cmd/review-verify/](cmd/review-verify/)         | Верификация по MR (общий core: [cmd/review/](cmd/review/))                                       |
| review-issues     | [cmd/review-issues/](cmd/review-issues/)         | XML-артефакт issues по MR (общий core: [cmd/review/](cmd/review/))                               |
| resolve-conflicts | [cmd/resolve-conflicts/](cmd/resolve-conflicts/) | Генерация prompt для confidence-aware разрешения merge-конфликтов                                |
| remote-console    | [cmd/remote-console/](cmd/remote-console/)       | Проксирование browser console в локальный stdout через HTTP sink                                 |
| lint              | [cmd/lint/](cmd/lint/)                           | Линтинг JS/TS — заголовки, контракты, явная политика, `--scope all` и scoped decision exceptions |
| mr-stats          | [cmd/mr-stats/](cmd/mr-stats/)                   | Статистика по GitLab MR: категории, строки, сущности                                             |
| vcs-mr-view       | [cmd/vcs-mr-view/](cmd/vcs-mr-view/)             | Метаданные MR/PR по URL (JSON), read-only                                                        |
| peer              | [cmd/peer/](cmd/peer/)                           | Peer-messaging между Claude Code / Codex / opencode                                              |
| sync              | [cmd/sync/](cmd/sync/)                           | Синхронизация ai/directives/ из npm-пакета в текущий проект                                      |
| sync-skills       | [cmd/sync-skills/](cmd/sync-skills/)             | Sync ai/directives/ (in full) then SDD skills from ai/skills/ to .claude/skills/                 |
| agent-mon         | [cmd/agent-mon/](cmd/agent-mon/)                 | Интерактивный терминальный дашборд для мониторинга AI-агентов                                    |
| orient            | [cmd/orient/](cmd/orient/)                       | Owner/task relations; --coverage: bounded declared SDD map, no source-tree scan                  |
| sdd-orient        | [cmd/sdd-orient/](cmd/sdd-orient/)               | SDD-граф; legacy numbered headings — labelled read-only migration context                        |
| sdd-state         | [cmd/sdd-state/](cmd/sdd-state/)                 | Снимок SDD, --handoff, --package-update                                                          |
| sdd-check         | [cmd/sdd-check/](cmd/sdd-check/)                 | SDD checks; --all --authoring permits pending headers; --coverage is not Verify evidence         |
| sdd-extract       | [cmd/sdd-extract/](cmd/sdd-extract/)             | Извлечение одной anchored-секции SDD-артефакта                                                   |
| sdd-new           | [cmd/sdd-new/](cmd/sdd-new/)                     | Scaffold одного SDD v2 артефакта                                                                 |
| sdd-verify        | [cmd/sdd-verify/](cmd/sdd-verify/)               | Queue preflight, live phase/batch progress, STOP on first failure, operator-controlled beta      |
| sdd-artifacts     | [cmd/sdd-artifacts/](cmd/sdd-artifacts/)         | Read-only resource status and explicit synchronous disposable subprocess adapter                 |
| verify            | [cmd/verify/](cmd/verify/)                       | Unified phases, `--actions` discovery and scoped `--action` execution. `--plan` stays read-only  |
| rules             | [cmd/rules/](cmd/rules/)                         | Read-only embedded rule inventory/detail and explicit-scope resolver                             |
| sdd-log           | [cmd/sdd-log/](cmd/sdd-log/)                     | V2 lifecycle, proposals, bounded replan, exact reviewer conclusions, read-only history           |
| sdd-sync          | [cmd/sdd-sync/](cmd/sdd-sync/)                   | V2 tracker synchronization; V1 scope requires migration before writes                            |
| sdd-task          | [cmd/sdd-task/](cmd/sdd-task/)                   | Phase-aware V2 map/context; project-selector routing; legacy scopes migration-blocked            |
| sdd-migrate       | [cmd/sdd-migrate/](cmd/sdd-migrate/)             | Детерминированная миграция SDD v1 → v2                                                           |
| agents-rules      | [cmd/agents-rules/](cmd/agents-rules/)           | Вывод инструкции по orient для AI-агентов                                                        |
| run               | [cmd/run/](cmd/run/)                             | Запуск задания через AI-движок (opencode) — тонкая обёртка над agent-run                         |
| testcov           | [cmd/testcov/](cmd/testcov/)                     | Визуальное дерево покрытия (istanbul, xccov, llvm-cov)                                           |
| yagni             | [cmd/yagni/](cmd/yagni/)                         | Находки YAGNI: символы диффа с < 2 использований в прод-коде, гейт по Usage Waiver               |

**cli/utils/**: commit-gen, review-gen, cat-gen, prompts, ai-legacy, review-verifier (README.arch). Импорты из `shared/`, `services/`.

Вверх: [AGENTS.md](../AGENTS.md).
