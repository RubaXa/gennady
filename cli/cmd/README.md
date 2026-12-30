# cli/cmd — Команды CLI

28 команд для AI-агентов: работа с git, генерация commit-сообщений, ревью, merge-конфликты, линтинг, навигация по коду, синхронизация, мониторинг, покрытие тестами, VCS-операции (GitLab MR).

---

## Типовые сценарии

### 1. Сделать коммит

```bash
# Сгенерировать commit message из staged-изменений
npx gennady commit

# One-line + сразу применить
npx gennady commit --mode=oneline --apply

# С указанием задачи
npx gennady commit --task=MAILCORE-123
```

### 2. Проверить качество кода

```bash
# Линтинг директории
npx gennady lint ./src

# Existing staged ACMR + untracked .ts/.tsx; staged deletions ignored
npx gennady lint --staged

# Автофикс DbC-контрактов
npx gennady lint ./src --autofix
```

### 3. Навигация по проекту

```bash
# Карта проекта (все файлы с аннотациями)
npx gennady orient

# Найти файлы по задаче
npx gennady orient --task=DP-snaps

# Кто потребляет модуль
npx gennady orient --consumer=DbcTsLinter

# Граф зависимостей
npx gennady orient --graph

# Детальный просмотр файла
npx gennady orient --file=path/to/file.ts

# Встроить orient-инструкции в AGENTS.md
npx gennady agents-rules
```

`agents-rules` teaches agents how to navigate code entities. The separate `rules` command projects
the embedded prompt-rule registry and resolver:

```bash
npx gennady rules list --format json
npx gennady rules show typescript-rules --format text
npx gennady rules resolve --phase code --files 'src/**/*.ts' --format json
```

### 4. Ревью MR/PR

```bash
# Верификация MR по текущей ветке
npx gennady review-verify

# По URL
npx gennady review-verify --url="https://gitlab.com/group/repo/-/merge_requests/42"

# По ref
npx gennady review-verify group/repo!42

# Только XML issues
npx gennady review-issues --ref=group/repo!42

# Ответить на discussion-треды
echo '[{"discussionId":"abc","body":"Fixed"}]' | \
  npx gennady vcs-reply --project=group/repo --iid=42
```

### 5. AI-ревью staged-изменений

```bash
npx gennady review
npx gennady review --branch=develop
```

### 6. Разрешить merge-конфликты

```bash
# После git merge с конфликтами
npx gennady resolve-conflicts
npx gennady resolve-conflicts --branch=main --incoming=feature/x
```

### 7. Собрать файлы для AI-контекста

```bash
# XML (по умолчанию)
npx gennady cat "./src/**/*.ts"

# Markdown, без цвета
npx gennady cat "./src/**/*.ts" --output=md --plain | pbcopy

# Из удалённого MR
npx gennady cat --url="https://gitlab.com/.../-/merge_requests/123"
```

### 8. Синхронизировать директивы и навыки

```bash
# Директивы
npx gennady sync
npx gennady sync --dry-run

# Навыки
npx gennady sync-skills
npx gennady sync-skills --dry-run
```

### 9. Мониторинг AI-агентов

```bash
# Live-дашборд
npx gennady agent-mon

# Одноразовый снапшот
npx gennady agent-mon --once
```

### 10. Unified Verify

```bash
# Выполнить выбранный срез; человекочитаемый отчёт по умолчанию
npx gennady verify --actions
npx gennady verify --action local:workspace
npx gennady verify --action PHASE --plan
npx gennady verify --phase=code

# Стабильный machine-readable отчёт
npx gennady verify --phase=unit --json

# Только спланировать, не запускать шаги и не менять workspace
npx gennady verify --plan --json --phase=full

# SDD phase получает selector из preset defaults + verify.sdd.mapping override
npx gennady sdd-task CLI-example --phase P2

# Карта согласована с --phase: project selector не наследует чужой builtin readiness;
# PROJECT_SELECTOR_QUEUE — маршрут, не Verify PASS. Zero-YAML сохраняет GATE_QUEUE guard.
npx gennady sdd-task

# Worker исполняет ровно выданную SDD-facade команду; facade доказывает ticket/phase/scope/selector,
# вызывает общий Verify engine и сохраняет append-only attempt evidence
# Operator-assigned beta tester. Run each authorized command once on the installed CLI.
# On STOP, approval, failure or missing terminal event, report known facts and await operator.
GENNADY_SDD_BETA=1 npx --no-install gennady sdd-verify --task=specs/app/app.task.CLI-example.md --phase=P2

npx gennady sdd-verify --task=specs/app/app.task.CLI-example.md --phase=P2

# Явный упорядоченный пакет; каждая фаза сохраняет собственную квитанцию
npx gennady sdd-verify --batch '[{"task":"specs/app/app.task.CLI-example.md","phase":"P1"},{"task":"specs/app/app.task.CLI-example.md","phase":"P2"}]'

# Для допущенных DONE Rust-фаз: наблюдающий recheck; при ошибке возможен полный Verify с repair
npx gennady sdd-verify --batch '[{"task":"specs/app/app.task.CLI-example.md","phase":"P1"}]' --recheck

```

For incremental ready checks define an optional observe-only phase named `ready-preflight`. Before changing a local package use `sdd-state --package-update FILE.tgz`. For audited groups enable `delivery.receiptSources` and supply the worker record via `sdd-log --content-file`.

Choose a phase from `verify --actions`. Append `--at ABSOLUTE_ROOT FULL_HEAD` to compare with the assigned checkout. For an offline observation use `verify --action PHASE --isolated --plan --at ABSOLUTE_ROOT FULL_HEAD`, then omit only `--plan`. Unsupported isolation blocks execution. Preflight `sdd-log complete` with `--plan` before requesting a write. Use `verify --action PHASE` for an exact local observation in the existing sandbox. Phases with repairs, remote steps or indirect commands require their normal workflow. Only the executed Verify verdict is evidence. Keep required SDD gates, incremental ready plans and existing filters. Exit 3 for a workspace guard or build slot means the sandbox cannot maintain the mandatory lock. Use the authorized project runner. Never disable the guard or grant broad Git access.

External integrations may declare bounded preflight hints in gennady.yaml under delivery.hostActions. For example, `demo: {kind: preview, tools: [node], artifact: build/demo}` declares `host:demo`. Kinds are preview, inspect, diagnostics and publish. Supply a list of executable names and an optional relative artifact (required for preview). Neither arbitrary commands nor permission grants are accepted. `verify --action host:demo` checks availability without running a tool. Exit 4 means fix the prerequisite, exit 3 identifies an external boundary. The host must independently authorize and validate the actual target and operation. A checkout cannot grant itself access.

### 11. Визуализация покрытия тестами

```bash
# Дерево директорий с покрытием
npx gennady testcov

# Дерево с файлами
npx gennady testcov --files

# Авто-запуск тестов с покрытием
npx gennady testcov --run

# Диагностика конфигурации
npx gennady testcov --check

# JSON для CI/агентов
npx gennady testcov --check --json
npx gennady testcov --flat --json

# Конкретная директория
npx gennady testcov src/core --files
```

### 12. YAGNI-проверка диффа

```bash
# Символы диффа с < 2 использований в прод-коде (тесты не считаются)
npx gennady yagni

# Против конкретного корня
npx gennady yagni /path/to/repo
```

---

## Все команды

| Команда             | Назначение                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `commit`            | Генерация commit message из staged-изменений через AI                                               |
| `cat`               | Вывод файлов в XML/Markdown для AI-контекста                                                        |
| `review`            | AI-ревью staged изменений                                                                           |
| `review-verify`     | Сборка промпта для верификации MR/PR discussions                                                    |
| `review-issues`     | XML-артефакт issues из MR/PR                                                                        |
| `vcs-reply`         | Постинг ответов в GitLab MR discussions                                                             |
| `vcs-draft-note`    | Управление черновиками (draft notes) в GitLab MR                                                    |
| `vcs-approve`       | Approve / отзыв approve GitLab MR через API                                                         |
| `vcs-diff`          | Список изменённых файлов или содержимое файла в MR                                                  |
| `vcs-todo`          | Закрытие pending-todo GitLab (финализация MR)                                                       |
| `vcs-pipeline`      | Статус пайплайна MR: сводка джоб, логи упавших                                                      |
| `vcs-job`           | Управление джобой (status/play/cancel/retry)                                                        |
| `vcs-job-log`       | Сырой или фильтрованный лог джобы пайплайна                                                         |
| `vcs-worktree`      | Подготовка read-only git worktree для MR review                                                     |
| `inbox`             | Интерактивный разбор входящих GitLab MR                                                             |
| `inbox-context`     | Атомарный сбор контекста MR (worktree+changeset+threads)                                            |
| `run`               | Запуск задания через AI-движок (opencode)                                                           |
| `resolve-conflicts` | Промпт для AI-разрешения merge-конфликтов                                                           |
| `remote-console`    | Зеркалирование браузерной консоли в stdout                                                          |
| `lint`              | Валидация .ts; references из canonical owner/active task relations                                  |
| `mr-stats`          | Статистика по GitLab MR: категории, строки, сущности                                                |
| `vcs-mr-view`       | Метаданные MR/PR по URL (JSON) — read-only, без мутаций                                             |
| `peer`              | Peer-messaging между Claude Code / Codex / opencode                                                 |
| `sync`              | V2-синхронизация `ai/directives/`; V1 отказывает до записи                                          |
| `sync-skills`       | V2-навыки в `.claude/skills/`; V1 отказывает до записи                                              |
| `agent-mon`         | Интерактивный дашборд мониторинга AI-агентов                                                        |
| `orient`            | V2 resolver relations; legacy headers — read-only migration evidence                                |
| `sdd-orient`        | SDD-граф; legacy headings — read-only migration context                                             |
| `sdd-state`         | Детерминированный снимок SDD-состояния проекта                                                      |
| `sdd-check`         | Declared ownership checks; --all --authoring permits pending headers, strict phase/audit exit       |
| `sdd-extract`       | Извлечение одной anchored-секции SDD-артефакта                                                      |
| `sdd-new`           | Scaffold одного SDD v2 артефакта                                                                    |
| `sdd-verify`        | SDD task/phase facade and ordered phase batch over the universal Verify engine                      |
| `sdd-artifacts`     | Read-only scratch status and explicit synchronous disposable subprocess adapter                     |
| `verify`            | SDD-agnostic unified Verify; no task state/persistence; --plan read-only.                           |
| `rules`             | Embedded rules: inventory/detail/explicit-scope resolve                                             |
| `sdd-log`           | V2 lifecycle, pending ticket/module decisions + operator verdict, bounded replan; history read-only |
| `sdd-sync`          | V2 tracker writes; legacy scope requires migration                                                  |
| `sdd-task`          | V2 execution map/phase + bounded blocker triage; legacy scopes migration-blocked                    |
| `sdd-migrate`       | SDD v1 → v2: bootstrap, anchors, IDs, move и headers                                                |
| `agents-rules`      | Инструкция по orient для AI-агентов                                                                 |
| `testcov`           | Визуальное дерево покрытия (JS/TS/istanbul, Swift/xccov, Rust/llvm-cov)                             |
| `yagni`             | Символы диффа с < 2 использований, гейт по Usage Waiver                                             |

---

## Структура команды

```
cli/cmd/<name>/
├── <name>.cmd.ts     # Исполняемая логика команды
├── index.ts          # Точка входа для динамического импорта
├── help.ts           # help-вывод (опционально)
└── README.md         # Документация (есть только у orient — канонический источник для agents-rules)
```

При добавлении команды обновить: `cli/cmd/README.md` (этот файл), `cli/AGENTS.md`, `cli/gennady.ts`.

---

## Связанные спеки

- `specs/cli/cli.spec.md` — общая спека CLI
- `specs/cli/lint/lint.spec.md` — линтинг
- `specs/cli/cat/cat.spec.md` — cat
- `specs/cli/sync/sync.spec.md` — sync
- `specs/cli/sync-skills/sync-skills.spec.md` — sync-skills
- `specs/cli/agents-rules/agents-rules.spec.md` — agents-rules
- `specs/cli/sdd-orient/sdd-orient.spec.md` — sdd-orient
- `specs/cli/sdd-state/sdd-state.spec.md` — sdd-state
- `specs/cli/sdd-check/sdd-check.spec.md` — sdd-check
- `specs/cli/sdd-extract/sdd-extract.spec.md` — sdd-extract
- `specs/cli/sdd-new/sdd-new.spec.md` — sdd-new
- `specs/cli/sdd-verify/sdd-verify.spec.md` — sdd-verify
- `specs/cli/rules/rules.spec.md` — rules
- `specs/cli/sdd-log/sdd-log.spec.md` — sdd-log
- `specs/cli/sdd-sync/sdd-sync.spec.md` — sdd-sync
- `specs/cli/sdd-task/sdd-task.spec.md` — sdd-task
- `specs/cli/sdd-migrate/sdd-migrate.spec.md` — sdd-migrate
- `specs/cli/e2e/e2e.spec.md` — e2e-тестирование
- `specs/cli/testcov/testcov.spec.md` — testcov
- `specs/cli/yagni/yagni.spec.md` — yagni

## Declared SDD coverage

Read-only; no unclaimed-source scan:

```bash
npx gennady orient --coverage --spec specs/README.md --json
npx gennady sdd-check --coverage --task CORE-work --phase P1 --stage preflight --format json
```

The same adapter supplies both commands. Omit the selection for project declarations, use an exact
Spec-ID/path for a structural subtree, or a Task-ID/path plus phase for one phase. Default stage is
`audit`; `authoring`/`preflight` permit visible pending ownership, not completed coverage.
This is a query, not a gate: exit 0 permits only the selected ownership boundary. These queries
execute no tests and produce no Verify receipts. `--coverage` does not combine with
ordinary query/check flags. Existing lifecycle/default check behavior changes only in reviewed SC3.
JSON declarations are syntax-checked without inserting comments; source files still require a
canonical leading `@spec` at the strict ownership boundary.

`lint --scope all` явно усиливает project `lint.scope: owned` для выбранных целей, не меняя config.
Модульное исключение: `sdd-log <module.spec.md> decision --payload-file .claude/tmp/exception.json`,
затем отдельный операторский `deviation-verdict`. Предложение pending не отключает проверки.

For explicit synchronous disposable Cargo/Swift adapters and read-only scratch diagnostics, see
[sdd-artifacts](sdd-artifacts/README.md). Existing project caches and paths remain external.
