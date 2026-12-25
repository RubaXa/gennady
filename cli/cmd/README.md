# cli/cmd — Команды CLI

36 команд в таблице для AI-агентов (основные сценарии; полная регистрация — в `gennady.ts`): работа с git, генерация commit-сообщений, ревью, merge-конфликты, линтинг, навигация по коду, база ресерча, синхронизация, мониторинг, покрытие тестами, VCS-операции (GitLab MR).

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

# Только staged .ts файлы
npx gennady lint --staged

# Автофикс DbC-контрактов
npx gennady lint ./src --autofix
```

### 3. Навигация по проекту

```bash
# Карта проекта (все файлы с аннотациями)
npx gennady orient

# Найти файлы по задаче
npx gennady orient --task=TSK-03

# Кто потребляет модуль
npx gennady orient --consumer=DbcTsLinter

# Граф зависимостей
npx gennady orient --graph

# Детальный просмотр файла
npx gennady orient --file=path/to/file.ts

# Встроить orient-инструкции в AGENTS.md
npx gennady agents-rules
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

# Проверить читаемость текста перед постингом/выводом в чат
npx gennady readability --surface gitlab --file comment.md
npx gennady readability --surface chat --text '...'

# Ответить на discussion-треды
echo '[{"discussionId":"abc","body":"Fixed"}]' | \
  npx gennady vcs-reply --project=group/repo --iid=42

# Кластер: корневой summary-тред + детали ответами в нём (GitLab)
echo '[{"body":"Группа 1 — summary","replies":["[F-01] деталь 1","[F-02] деталь 2"]}]' | \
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

### 9. Мульти-модельный анализ

```bash
# Мнение двух моделей с синтезом
npx gennady alt-opinion \
  --model="llmproxy/kimi-k2.6" \
  --model="llmproxy/glm-5.1" \
  --synthModel="llmproxy/deepseek-v4-pro" \
  --file="./spec.md"
```

### 10. Мониторинг AI-агентов

```bash
# Live-дашборд
npx gennady agent-mon

# Одноразовый снапшот
npx gennady agent-mon --once
```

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

### 12. Управление агентскими сессиями (peer)

```bash
# Кто доступен: Claude.app (живые сессии), OpenCode (opencode.db), Codex (read-only)
npx gennady peer list

# Прочитать, что сделано в сессии/треде (Claude/OpenCode/Codex)
npx gennady peer read "Loading 381"
npx gennady peer read "Проверить растения для гостиной"

# Адресация: <runtime>:<name> — claude: / oc: / codex: (иначе имя должно быть уникально)
npx gennady peer ask claude:FableResearch "…"
npx gennady peer read opencode:"Loading 381"

# Группа (лидер → N): зарегистрировать участников и разослать задачу, собрав все ответы
npx gennady peer init opencode:ses_xxx --name demoA --group demo
npx gennady peer fanout demo "Собери статус"

# Аудит диалога и живой стрим
npx gennady peer ledger --group demo --limit 20
npx gennady peer watch --group demo --seconds 30

# Зарегистрировать стабильный alias (sessionId переживает переименование/рестарт)
npx gennady peer init TestClaudeSess --role subordinate --group demo

# Поставить задачу и дождаться отчёта:
#   Claude.app — handshake (каким инструментом ответить) + <peer-task>, ответ из SendMessage/транскрипта;
#   OpenCode — POST /session/:id/message в живой сервер десктопа (creds из env);
#   Codex — codex queue + чтение нового agent-message из thread-store
npx gennady peer ask TestClaudeSess "Посчитай 17*23 и ответь только числом"
npx gennady peer ask "Loading 381" "Сделай краткое резюме статуса MR"

# Односторонняя задача без ожидания ответа
npx gennady peer send TestClaudeSess "Начни рефакторинг модуля X"
```

### 13. База ресерча (markdown-граф + CLI)

```bash
# Инициализировать ~/.gennady/review-research (или --root <dir>)
npx gennady research init

# Детерминированный поиск/сжатый бриф с командами на детали
npx gennady research brief "повторы и таймауты" --json
npx gennady research search "tag:idempotency" --json --neighbors
npx gennady research search "singleflight" --scope precedents --json
npx gennady research clusters
npx gennady research show PAT-0001 --json
npx gennady research links PAT-0001 --depth 2

# Обогатить базу из research.md или добавить/связать узел
# (placeholder/FILL-блоки пропускаются; URL хранятся в knowledge/case, source-заглушки не плодятся)
npx gennady research ingest <report>/research.md --report <report> --ref group/proj!1
npx gennady research add --type pattern --title "..." --summary "..."
# Актуальность: дата ресерча обязательна; пороги неагрессивные (verify >30д, stale >90д),
# плюс проверка изменившихся файлов-якорей репозитория (git diff/log по origin.repo/commit)
npx gennady research freshness --json
npx gennady research verify PAT-0001 --date 2026-12-25T00:00:00.000Z
# Обслуживание: архив source/placeholder/legacy-узлов, чистка связей/дублей/тегов
npx gennady research repair --dry-run
npx gennady research validate
```

---

## Все команды

| Команда             | Назначение                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `commit`            | Генерация commit message из staged-изменений через AI                                                                                                                          |
| `cat`               | Вывод файлов в XML/Markdown для AI-контекста                                                                                                                                   |
| `review`            | AI-ревью staged изменений                                                                                                                                                      |
| `review-verify`     | Сборка промпта для верификации MR/PR discussions                                                                                                                               |
| `review-issues`     | XML-артефакт issues из MR/PR                                                                                                                                                   |
| `vcs-reply`         | Постинг ответов в GitLab MR discussions                                                                                                                                        |
| `readability`       | Проверка читаемости текста для чата/GitLab (длина, пути, жаргон, цепочки)                                                                                                      |
| `research`          | Markdown-граф базы ресерча: знания + прецеденты, динамические кластеры: init/reindex/search/brief/clusters/show/links/add/upsert/link/ingest/repair/import/validate/lint/stats |
| `vcs-draft-note`    | Управление черновиками (draft notes) в GitLab MR                                                                                                                               |
| `vcs-approve`       | Approve / отзыв approve GitLab MR через API                                                                                                                                    |
| `vcs-diff`          | Список изменённых файлов или содержимое файла в MR                                                                                                                             |
| `vcs-mr-view`       | Базовая информация о MR: title, description, reviewers, approvers, labels, state                                                                                               |
| `vcs-todo`          | Закрытие pending-todo GitLab (финализация MR)                                                                                                                                  |
| `vcs-pipeline`      | Пайплайн MR/ветки: метаданные (sha, iid, время, url), джобы, логи, `--list`, `--watch`                                                                                         |
| `vcs-job`           | Управление джобой (status/play/cancel/retry)                                                                                                                                   |
| `vcs-job-log`       | Сырой или фильтрованный лог джобы пайплайна (`--test` для одного упавшего теста)                                                                                               |
| `vcs-worktree`      | Подготовка read-only git worktree для MR review                                                                                                                                |
| `inbox`             | Интерактивный разбор входящих GitLab MR                                                                                                                                        |
| `inbox-context`     | Атомарный сбор контекста MR (worktree+changeset+threads)                                                                                                                       |
| `inbox-review-plan` | План ревью, `--validate` (структура/диаграммы/примеры), `--scaffold-research`/`--validate-topic` (секции и гейт тем ресёрча), `--validate-description`                         |
| `dup-check`         | Дубли (jscpd) + прирост SLOC в изменённых файлах MR                                                                                                                            |
| `run`               | Запуск задания через AI-движок (opencode)                                                                                                                                      |
| `resolve-conflicts` | Промпт для AI-разрешения merge-конфликтов                                                                                                                                      |
| `remote-console`    | Зеркалирование браузерной консоли в stdout                                                                                                                                     |
| `lint`              | Валидация .ts файлов: headers, anchors, DbC, invariants                                                                                                                        |
| `mr-stats`          | Статистика по GitLab MR: категории, строки, сущности                                                                                                                           |
| `alt-opinion`       | Мульти-модельные мнения с синтезом                                                                                                                                             |
| `sync`              | Синхронизация `ai/directives/` из npm-пакета                                                                                                                                   |
| `sync-skills`       | Синхронизация SDD-навыков в `.claude/skills/`                                                                                                                                  |
| `agent-mon`         | Интерактивный дашборд мониторинга AI-агентов                                                                                                                                   |
| `orient`            | Навигация по file-header и DBC-контрактам                                                                                                                                      |
| `agents-rules`      | Инструкция по orient для AI-агентов                                                                                                                                            |
| `testcov`           | Визуальное дерево покрытия (vitest/jest/node:test)                                                                                                                             |
| `verify`            | Стек-агностичные гейты из `gennady.yaml`                                                                                                                                       |
| `fix`               | Мутирующие fixer-команды для рабочего дерева                                                                                                                                   |
| `peer`              | Агентские сессии: list/read/init/send/ask (Claude.app/OpenCode/Codex)                                                                                                          |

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
- `specs/cli/alt-opinion/alt-opinion.spec.md` — alt-opinion
- `specs/cli/cat/cat.spec.md` — cat
- `specs/cli/sync/sync.spec.md` — sync
- `specs/cli/sync-skills/sync-skills.spec.md` — sync-skills
- `specs/cli/agents-rules/agents-rules.spec.md` — agents-rules
- `specs/cli/e2e/e2e.spec.md` — e2e-тестирование
- `specs/cli/testcov/testcov.spec.md` — testcov
