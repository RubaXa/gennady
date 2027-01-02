# AGENTS — Router

## Directive markup — mandatory

`ai/directives/**/*.xml` is prompt markup for an LLM to read, not an XML document. The `<Tag>…</Tag>`
pairs are attention anchors — findable start/end boundaries for a model reading long context — not
parser syntax; `id` values (`AX_*`, `STEP_*`, contract ids) are reference handles, not schema
identifiers. Body text is ordinary markdown/prose: `&`, `<`, `>` are written as-is, never escaped.

**Do not run an XML parser or validator (`xmllint` and analogues) against `ai/directives/**`.** A
directive that "fails to parse" as XML is not broken — treating it as one and "fixing" its
escaping corrupts the actual prompt text an agent reads. See `ai/kit/AUTHORING.md` §1 for the full
authoring convention these files follow.

## Project description

_(Обновляется по мере развития проекта; агент должен ориентироваться на этот блок.)_

- **Цель**: инструмент для агентов (удобный, максимально lazy). Чистая архитектура.
- **Стек**: TypeScript 5+, Node.js 22+. Зависимости только dev; всё бандлится в чанки (Vite).

---

## Структура и навигация

- **shared/** — общее: `common/` (logger, exec, files, style, xml, parse-args, language, tokens, think, unguard), `backend/` (git, rc).
- **services/** — сервисы (vcs-client).
- **cli/** — команды: `gennady.ts`, `cmd/*`, `utils/*` (commit-gen, review-gen, cat-gen, prompts, ai-legacy) в [cli/AGENTS.md](cli/AGENTS.md).

---

## MANDATORY VISUAL PROOF (обязательно для любой законченной работы)

Оператор явно и неоднократно требовал это правило (2026-07-22) — молчаливое завершение работы без
доказательства недопустимо, даже если тесты прошли и код смёржен.

**По завершении любой задачи/тикета/теста, где есть что показать наблюдаемо** (UI-изменение, e2e-тест,
живой прогон, работа с браузером/симулятором) — обязателен визуальный отчёт в конце ответа оператору:

- Скриншот(ы) КАЖДОЙ ключевой точки, не одна общая картинка «всё работает». Если тест проходит N
  шагов (t1, t2, t3...) — по скриншоту на шаг, не один финальный.
- Под каждым скриншотом — что именно на нём видно и что это доказывает (не подпись-название файла).
- Если скриншот физически невозможен (чистая backend-логика, unit-тест без UI) — явно сказать это
  прямым текстом («визуального артефакта нет — это backend-модуль без UI»), не молчать и не
  подменять текстовым пересказом лога.
- Ссылки на изменённые файлы — markdown-ссылками (см. системное правило форматирования), не голым
  текстом пути.
- Это НЕ заменяет текстовое summary — оно идёт ДОПОЛНИТЕЛЬНО к нему, в конце ответа, а не вместо.

Нарушение этого правила = невыполненная задача, даже если код корректен.

**Реальные данные, не mock/demo-сидинг (усилено 2026-07-22 после реального инцидента).** В agent-inbox
(и любом проекте, где действует D-116 «нет фикстур») визуальное доказательство обязано идти на
реальном GitLab/реальном `~/.gennady`/`gennady inbox serve` (не mock-режим, не искусственный demo-MR
в dev-seed) — если только оператор явно не попросил показать именно мок. Причина: mock и dev-seed
маскируют реальные дефекты — в этой сессии demo на моке скрыл два реальных бага (потерянная роль в
disk-fallback, устаревший прод-бандл), которые вскрылись только на реальном MR. Перед демонстрацией
проверить: (а) сервер поднят в реальном режиме, (б) прод-бандл дашборда пересобран (`npm run
inbox-serve:build`), если тестируется через `gennady inbox serve`, а не через dev vite-сервер.

---

## MANDATORY HANDOFF PROTOCOL (`@Agent`)

Если пользователь вызывает конкретного агента через `@AgentName`:

1. Родительский процесс не выполняет pre-read/pre-check целевого артефакта.
2. Запрещено в родителе до ответа сабагента:

- `read_file`, `cat`, `sed`, `rg`, `ls` по целевому пути,
- запуск parser/validator (включая `xmllint`) по целевому пути,
- самостоятельный анализ содержимого, который должен делать сабагент.

3. Родитель делает только:

- нормализацию интента (без чтения файла),
- spawn нужного сабагента,
- wait результата,
- relay результата пользователю.

4. Исключение только одно: пользователь явно просит родителя прочитать файл в текущей сессии.

Цель: не засорять контекст главной сессии и не тратить токены на дублирующий анализ.

Для `@PromptAuditor` дополнительно обязательно:

- передавать в handoff требование `Runtime Proof` (core_loaded + loaded_files с абсолютными путями),
- если `Runtime Proof` не подтверждён, считать запуск невалидным и вернуть `BLOCKED`.

---

## Commit rules

- Для полной локальной проверки используйте `npm run check:local`. Хук сверит результат на тех же входах. При готовом индексе можно сразу сделать коммит. Отдельный холодный `npm run check` нужен для профилирования или независимой проверки.

- `git commit --no-verify` / `-n` запрещён. Полная инструкция (что делать при красном
  pre-commit, почему обход недопустим) печатается самим хуком при падении —
  `scripts/git-hooks/pre-commit`. Хук подключается автоматически (`npm install` → `prepare` →
  `core.hooksPath scripts/git-hooks`).

---

## Naming rules (review core)

- Для review-домена использовать именование сущностей и файлов в стиле `Review[(Context)?Name]`.
- Примеры сущностей: `ReviewIntent`, `ReviewContextGit`, `ReviewContextMr`, `ReviewArtifact`, `ReviewCommandResult`.
- Типы хранить только как отдельные файлы `*.type.ts` в `types/` (например: `review-intent.type.ts`, `review-context-git.type.ts`).
- Не использовать агрегирующие `types.ts` для review core.

---

## By trigger (quick lookup)

Открывай нужный файл и следуй инструкциям в зависимости от твоей задачи.

| Задача агента                                                   | Читать                                                                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SDD workflow / skills                                           | [ai/skills/README.md](ai/skills/README.md)                                                                                                             |
| Логирование в коде (console, logger)                            | [ai/directives/coding/typescript-rules.xml#AX_STRUCTURED_LOGGING](ai/directives/coding/typescript-rules.xml#AX_STRUCTURED_LOGGING)                     |
| Ошибки: throw, rethrow, формат Error                            | [ai/directives/coding/typescript-rules.xml#AX_ERROR_CHAINING_CAUSE](ai/directives/coding/typescript-rules.xml#AX_ERROR_CHAINING_CAUSE)                 |
| TypeScript: enum, private, конструктор                          | [ai/directives/coding/typescript-rules.xml#AX_NO_TRANSPILE_ONLY_CONSTRUCTS](ai/directives/coding/typescript-rules.xml#AX_NO_TRANSPILE_ONLY_CONSTRUCTS) |
| Добавление/изменение CLI-команды (help, switch, таблица команд) | [cli/AGENTS.md](cli/AGENTS.md)                                                                                                                         |
| Разбор MR / конвейер ревью / финализация                        | [ai/directives/agent-inbox/inbox-flow.directive.xml](ai/directives/agent-inbox/inbox-flow.directive.xml)                                               |
| Постинг замечаний после согласования                            | [ai/directives/agent-inbox/posting-rules.directive.xml](ai/directives/agent-inbox/posting-rules.directive.xml)                                         |

---

## What exists (implementation pointers)

- **Логирование и ошибки**: правила в flow. Логгер — `#logger` (мапится на `services/logger/logger.ts`).
- **Сборка**: `npm run build` (Vite) → `dist/` с чанками.
- **Форматирование**: Prettier (2 пробела, singleQuote, trailingComma es5). `npm run format`, `npm run format:check`. Конфиг `.prettierrc.json`.
