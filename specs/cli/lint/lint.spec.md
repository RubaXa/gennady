# Module: lint

<!--SECTION:SPEC_ID-->

CLI-LINT

<!--/SECTION:SPEC_ID-->

## 1. Module Vision

Модуль `lint` — команда `gennady lint`: многослойная валидация TypeScript-файлов (file header, anchor-разметка, язык контрактов/хедеров, DBC-контракты, дисциплина отключений, лимит инвариантов, запрет anchor-разделителей в теле класса, минимальная наполненность регионов) с ESLint-совместимым выводом и autofix. Принимает файлы и директории — директории обходятся рекурсивно, собираются файлы поддерживаемых расширений (`.ts`, `.tsx`, `.rs`). Файлы Rust (`.rs`) проходят те же исходные контракты, что и TypeScript: заголовок, якоря, язык контрактов, дисциплина отключений, region-лимиты и `///`-DBC-контракты; `cargo fmt`/`cargo clippy` добавляются как внешняя наблюдаемость и не подменяют эти находки.

→ Parent scope: [../cli.spec.md](../cli.spec.md)

References в отчёте ошибок происходят из canonical `@spec` semantic owner и resolver-confirmed
`active` ticket relations. Legacy `@tasks` и отдельное `tasks/` tree не назначают владельца;
неразрешённая ownership evidence не подменяется Task-ID из header. Диагностика самих lint checks
и существующий grandfathering при этом сохраняются.

## 2. Entity Inventory (Closed-World)

_Это полный список сущностей модуля. Любое введение сущности execution-агентом помимо этого списка считается drift'ом и требует обновления spec._

| Name                    | Type         | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LintCommand`           | Service      | CLI-обвязка: parseArgs, сбор файлов из директорий (рекурсивно), git scan (`--staged`), цикл по файлам, агрегация ошибок, резолвинг связанных spec/task файлов для ошибочных файлов, вывод в ESLint-формате                                                                                                                                                                                                                                                                                                                                                                                      |
| `LintError`             | Value Object | Единый тип ошибки: `file`, `line`, `col`, `severity`, `code`, `message`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `LintOptions`           | Value Object | Опции запуска: `files` (абсолютные пути после `resolveTargets`), `autofix`, `gitMode`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `LintReport`            | Value Object | Результат линтинга: `errors`, `autoFixed`, `taskPaths`, `specPaths`, `exitCode`, `format()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `FileHeaderCheck`       | Service      | Проверка `// @file:` и `// @consumers:` в начале файла; параметр `family` задаёт границу заголовка (`import` для TS, `use`/`mod` включая `pub(crate) use` для Rust)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `LanguageCheck`         | Service      | Проверка языка JSDoc-контрактов и file headers (`@file:`, `@consumers:`) по `lint.commentLanguage`: `en` (по умолчанию) — кириллица → `ERR_CLI_LINT_NON_ENGLISH`; `ru`, `any` — без ошибок. В Rust дополнительно проверяются `///` и `//!` doc-комментарии (`family='rust'`).                                                                                                                                                                                                                                                                                                                   |
| `LintConfig`            | Service      | Секция `lint` в `gennady.yaml` / `.gennadyrc`: строгая схема (`commentLanguage: en \| ru \| any`, `scope: all \| owned`), по умолчанию `en` / `all`; неизвестный ключ или значение → `ERR_CLI_LINT_BAD_CONFIG`, exit 4 до линтинга.                                                                                                                                                                                                                                                                                                                                                             |
| `LintScope`             | Service      | `lint.scope: owned`: оставляет в выборке только файлы, которыми владеет SDD — заголовок `@spec`, запись File Mapping или Target File тикета; остальные пропускаются с одной строкой-счётчиком. Экспорт `selectOwnedLintFiles`, `OwnedLintSelection`, `LINT_SCOPES`, `LintScope`.                                                                                                                                                                                                                                                                                                                |
| `AnchorCheck`           | Service      | Проверка парности и вложенности `// #region START/END`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DbcContractCheck`      | Service      | Адаптер к `DbcTsLinter`: вызов `lint()` / `lintAndFix()` с контентом                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `DisablesCheck`         | Service      | Проверка дисциплины отключений TypeScript / линтера (`@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable*`, `gennady-lint-disable`): каждый маркер обязан в той же строке нести (a) ссылку `D-\d+` на Decision Log, (b) purpose (≥ 8 непробельных символов после удаления маркера и токена `D-NNN`). Реализация политики D-007 из `cli.spec.md`.                                                                                                                                                                                                                                   |
| `FileLintDisable`       | Service      | Файловый маркер `// gennady-lint-disable: <ACR>-DL-N <причина>` в ведущем блоке `//`-комментариев: предлагает исключение; только уникальное accepted решение декларационного владельца с exact file/checks разрешает соответствующие `DbcContractCheck`/`InventorySyncCheck`; остальные проверки, заголовок и `sdd-check` остаются. Экспорт `findFileLintDisable`, `FILE_LINT_DISABLE_MARKER`, `DECISION_LOG_REF_RE`, `MIN_DISABLE_PURPOSE_CHARS`.                                                                                                                                              |
| `InvariantCountCheck`   | Service      | Проверка лимита инвариантов: подсчитывает `@invariant` в JSDoc-контрактах и `invariant:` в регион-комментариях на каждую экспортируемую сущность. Превышение порога → `ERR_CLI_LINT_TOO_MANY_INVARIANTS`.                                                                                                                                                                                                                                                                                                                                                                                       |
| `AnchorClassBodyCheck`  | Service      | Проверка, что `// #region START` / `// #endregion END` не находятся на уровне тела класса (между декларациями методов). Допустимы только внутри тел методов/функций/геттеров/сеттеров. Нарушение → `ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY`.                                                                                                                                                                                                                                                                                                                                                         |
| `AnchorThinCheck`       | Service      | Проверка минимальной наполненности регионов: внутри `#region START` / `#endregion END` должно быть ≥ 2 meaningful строк кода (не пустых, не комментариев, не маркеров региона). Регионы, оборачивающие только комментарии — ошибка с предложением оставить комментарий и убрать обёртку. Нарушение → `ERR_CLI_LINT_ANCHOR_TOO_THIN`.                                                                                                                                                                                                                                                            |
| `WordCountCheck`        | Service      | Два семантических prose-budget: file headers (24) и JSDoc contracts (30). Синтаксис тега/параметра/типа и голые URL/path/reference/identifier не считаются прозой; multiline-описание принадлежит тегу до следующего тега/`*/`. Typed override имеет приоритет над legacy `--max-words`.                                                                                                                                                                                                                                                                                                        |
| `RegionCommentCheck`    | Service      | Проверка количества комментариев в теле региона и длины START-аннотации. Считает любые `//` и `/*` строки внутри региона (исключая маркеры `#region`/`#endregion`). Аннотация на START-строке проверяется на лимит слов (по умолчанию 30, не настраивается). Комментарии в теле — абсолютный лимит (по умолчанию 3), настраивается через `--max-region-comments <n>`. Нарушения → `ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS`, `ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG`. Вложенные регионы: комментарии внутренних регионов засчитываются внешним. Дополняет `AnchorThinCheck`, не заменяет. |
| `RustFileContractCheck` | Service      | Bundle исходных контрактов для `.rs`: заголовок (`family='rust'`), якоря, язык, дисциплина отключений, region-лимиты и `///`-DBC; DBC-часть можно отключить только разрешённым файловым исключением (`dbcEnabled: false`).                                                                                                                                                                                                                                                                                                                                                                      |
| `RustDbcContractCheck`  | Service      | Адаптер к `lintRustDocs`: переводит находки Rust-контрактов в `LintError`; переиспользует те же коды `ERR_DBC_LINT_*`, что и TypeScript.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `InventorySyncCheck`    | Service      | Активируется с `--spec=<module-spec>` только для production targets. Recognized test targets продолжают обычный lint, но не участвуют в production Entity Inventory. Прямое направление: production-экспорт вне inventory → `ERR_CLI_LINT_INVENTORY_UNDECLARED`. Обратное: каждая сущность обязана иметь production-реализацию → `ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED`; test-only export её не удовлетворяет. Deferral — только валидный active same-scope structural owner (D-018, D-019). Учитываются все формы ES-экспорта (D-027).                                                         |

## 3. Entity Surfaces

### `LintCommand`

- **Type:** Service
- **Purpose:** Точка входа `gennady lint`: резолвинг целей, оркестрация проверок и вывод. В `--autofix` сначала применяет DbC fixes, затем перечитывает файл с диска и запускает полный read-only набор проверок над post-state; exit 0 означает чистый post-state.
- **Public Operations:**
  - `run(args: string[]) → Promise<LintReport>` — выполнить линтинг
  - `resolveTargets(targets: string[]) → { files: string[]; errors: LintError[] }` — рекурсивно обойти директории, собрать файлы поддерживаемых расширений. `files` — уникальный, отсортированный список абсолютных путей к `.ts`/`.tsx`. `errors` — ошибки для целей, которые не удалось обработать (ENOENT, EACCES). Файлы других расширений молча игнорируются
- **Lifecycle:** stateless; создаётся и вызывается один раз на запуск
- **Errors & Degradation:** Не кидает исключений. Отсутствие git → ошибка при `--staged`. Нет целей → пустой отчёт.
- **Consumers:**
  - Internal: `cli/gennady.ts` (dispatch `case 'lint'`)
  - External: CLI (агент / оператор)

### `LintError`

- **Type:** Value Object
- **Purpose:** Единая модель ошибки для всех трёх проверок. ESLint-совместимый формат.
- **Public Properties:**
  - `file: string` — путь к файлу
  - `line: number` — строка (1-based)
  - `col: number` — колонка (1-based)
  - `severity: 'error'`
  - `code: string` — `ERR_CLI_LINT_*` или `ERR_DBC_LINT_*`
  - `message: string` — описание + конкретное действие
- **Lifecycle:** immutable value object
- **Consumers:**
  - Internal: `LintReport`, `FileHeaderCheck`, `AnchorCheck`, `DbcContractCheck`, `LanguageCheck`
  - External: N/A

### `LintOptions`

- **Type:** Value Object
- **Purpose:** Конфигурация одного запуска линтинга.
- **Public Properties:**
  - `files: string[]` — абсолютные пути после `resolveTargets`
  - `autofix: boolean` — включить autofix (dbc)
  - `gitMode?: 'staged'` — режим сбора файлов из git
- **Lifecycle:** immutable value object; создаётся `LintCommand` из аргументов
- **Consumers:**
  - Internal: `LintCommand`, `DbcContractCheck`
  - External: N/A

### `LintReport`

- **Type:** Value Object
- **Purpose:** Агрегированный результат линтинга.
- **Public Properties:**
  - `errors: LintError[]` — все ошибки (пустой массив = чисто)
  - `autoFixed: number` — количество авто-исправленных ошибок
  - `taskPaths: string[]` — пути к task-файлам, связанным с ошибочными файлами
  - `specPaths: string[]` — пути к spec-файлам, связанным с ошибочными файлами
  - `exitCode: 0 | 1 | 4` (`4` — argv rejected before linting)
  - `guidance?: string` — agent guidance, генерируется `buildGuidance()`
- **Public Operations:**
  - `format() → string` — ESLint-формат: `file:line:col: severity: code: message`. Если есть ошибки — также выводит блок `Relevant specs & tasks for errors above:` с путями к связанным spec/task файлам. Если `autoFixed > 0` — первую строку `Auto-fixed: N error(s)`. | `LintReport` | `errors: LintError[]`, `autoFixed: number`, `taskPaths: string[]`, `specPaths: string[]`, `exitCode: 0 \| 1 \| 4`, `guidance?: string`, `format(): string` |
- **Lifecycle:** immutable value object
- **Consumers:**
  - Internal: `LintCommand` (вывод в stdout)
  - External: N/A

### `FileHeaderCheck`

- **Type:** Service
- **Purpose:** Проверка наличия `// @file:` и `// @consumers:` в начале файла (до первой зависимости выбранного семейства).
- **Public Operations:**
  - `check(content: string, filePath: string, family?: 'ts' \| 'rust') → LintError[]` — проверить контент файла; `rust` завершает заголовок на `use`/`mod`, включая `pub(crate) use` и `pub(super) use`
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. Отсутствие `// @file:` → `ERR_CLI_LINT_MISSING_FILE`. Отсутствие `// @consumers:` → `ERR_CLI_LINT_MISSING_CONSUMERS`.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `AnchorCheck`

- **Type:** Service
- **Purpose:** Проверка парности и вложенности `// #region START_<NAME>` / `// #endregion END_<NAME>`. Стековый алгоритм. Детектит bare `#region`/`#endregion` без `START_`/`END_` как malformed.
- **Public Operations:**
  - `check(content: string, filePath: string) → LintError[]` — проверить контент файла
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. Непарный START → `ERR_CLI_LINT_ANCHOR_UNPAIRED_START`. Непарный END → `ERR_CLI_LINT_ANCHOR_UNPAIRED_END`. Нарушение вложенности → `ERR_CLI_LINT_ANCHOR_NESTING`. Bare `#region`/`#endregion` без `START_`/`END_` → `ERR_CLI_LINT_ANCHOR_MALFORMED`. Bare `#endregion` с непустым стеком — auto-close по вершине стека (autofix).
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `DbcContractCheck`

- **Type:** Service
- **Purpose:** Адаптер к `DbcTsLinter` из scope `dbc`. Создаёт экземпляр, вызывает `lint()` или `lintAndFix()` с предварительно прочитанным контентом.
- **Public Operations:**
  - `check(content: string, filePath: string, autofix: boolean) → Promise<LintError[]>` — запустить dbc-линтер
- **Lifecycle:** stateless
- **Errors & Degradation:** Не кидает исключений. Ошибки dbc транслируются в `LintError[]`.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `LanguageCheck`

- **Type:** Service
- **Purpose:** Проверка языка: JSDoc-контракты (DbC: `@purpose`, `@implements`, `@invariant`, `@param`, `@returns`, `@consumer`, `@sideEffect`) и file headers (`// @file:`, `// @consumers:`) по языку комментариев проекта `lint.commentLanguage`. При `en` (по умолчанию) кириллица → ошибка; при `ru` разрешены русский и английский; при `any` проверка не выполняется.
- **Public Operations:**
  - `check(content: string, filePath: string, commentLanguage?: CommentLanguage, family?: 'ts' \| 'rust') → LintError[]` — `rust` дополнительно считает `///` и `//!` контрактами — проверить контент файла; `commentLanguage` по умолчанию `en`
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. При `en` каждый кириллический символ в file header и первый кириллический символ в каждой строке JSDoc-блока → `ERR_CLI_LINT_NON_ENGLISH`; при `ru` и `any` ошибок нет. Обычные `//` комментарии и строковые литералы не проверяются.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `LintConfig`

- **Type:** Service
- **Purpose:** Читает секцию `lint` проектного конфига через общий `loadConfigSection` (те же источники и приоритет, что у остальных секций: repo `.gennadyrc` > `gennady.yaml` > `~/.gennadyrc`) и строго её валидирует.
- **Public Operations:**
  - `loadLintConfig(root: string, homeDirectory?: string) → { commentLanguage, scope, errors, sources }`
  - `COMMENT_LANGUAGES = ['en', 'ru', 'any']`, тип `CommentLanguage`; `LINT_SCOPES = ['all', 'owned']`, тип `LintScope`
- **Lifecycle:** stateless; читает до трёх файлов конфига
- **Errors & Degradation:** Нет секции или ключа → `commentLanguage: 'en'`, `scope: 'all'`, поведение lint не меняется. Неизвестный ключ → ошибка со списком известных ключей и подсказкой «did you mean» для близкой опечатки; значение вне допустимых → `must be one of: <значения> — received <value>`. `LintCommand` превращает каждую ошибку в `ERR_CLI_LINT_BAD_CONFIG` (`file` — конфиг с наивысшим приоритетом) и завершается с exit 4 до линтинга. Остальные секции конфига (`verify` и др.) секцию `lint` не валидируют и не отвергают.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `LintScope`

- **Type:** Service
- **Purpose:** Внедрение SDD в большой существующий проект без разметки всего кода: при `lint.scope: owned` lint проверяет только файлы, которыми уже владеет SDD.
- **Public Operations:**
  - `selectOwnedLintFiles(root: string, files: string[]) → { files, skipped }`
- **Lifecycle:** stateless; одно declaration-only чтение `readSddCoverage(root, { kind: 'project' }, 'audit', { observeSources: false })` и чтение начала невладеемых файлов
- **Errors & Degradation:** Файл остаётся в выборке, если у него есть строка `// @spec:` в ведущем блоке `//`-комментариев, или он указан в File Mapping какой-либо спеки, или в Target Files тикета. Поэтому новый код с заголовком не пропускается, а удаление заголовка не прячет файл, который спека или тикет по-прежнему объявляет. `// @spec:` внутри кода владельца не задаёт. Непрочитанный файл остаётся в выборке (lint сообщит `ERR_CLI_LINT_READ_FAILED`). Если чтение деклараций дало ошибку (`READ_FAILED`, `GIT_READ_FAILED`, `INVALID_*`, `UNSAFE_*`, `DUPLICATE_TASK_ID`), часть владельцев неизвестна: фильтр на этот запуск выключается, проверяются все файлы, а `LintCommand` печатает предупреждение с первой ошибкой. Пропуск по неполным данным невозможен. Пропущенные файлы не дают ошибок; `LintCommand` печатает одну строку `lint.scope=owned: skipped N file(s) …`.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `DisablesCheck`

- **Type:** Service
- **Purpose:** Проверка дисциплины отключений TypeScript / линтера (политика D-007 из `cli.spec.md`). Каждый маркер отключения в комментарии обязан в той же строке нести три части: (a) сам маркер, (b) `D-\d+` ссылку на Decision Log, (c) purpose-обоснование (≥ 8 непробельных символов после удаления маркера и токена `D-NNN`). Чек ортогонален ESLint и TypeScript: нельзя обойти inline-комментарием отключения, потому что сам комментарий И есть искомый паттерн.
- **Public Operations:**
  - `check(content: string, filePath: string) → LintError[]` — проверить контент файла
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений.
  - Маркер без `D-\d+` в той же строке → `ERR_CLI_LINT_UNAUTHORIZED_DISABLE`
  - Маркер с `D-\d+` но без достаточного purpose-обоснования → `ERR_CLI_LINT_DISABLE_MISSING_PURPOSE`
  - Файловый `gennady-lint-disable` подчиняется тем же двум правилам; без них он не действует (см. `FileLintDisable`)
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `FileLintDisable`

- **Type:** Service
- **Purpose:** Исключение для файла, который нельзя и не нужно приводить к модульной описи и контрактам: исторический реестр (сотни констант с `//`-описаниями), сгенерированный код. Пишется в ведущем блоке `//`-комментариев файла: `// gennady-lint-disable: AC-DL-14 исторический реестр флагов, закрыт для новых записей`.
- **Public Operations:**
  - `findFileLintDisable(content: string) → { line, ref } | null` — найти синтаксически корректный маркер
  - `FILE_LINT_DISABLE_MARKER`, `DECISION_LOG_REF_RE`, `MIN_DISABLE_PURPOSE_CHARS` — общие с `DisablesCheck` правила ссылки и обоснования
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. Действует только каноническая строка `// gennady-lint-disable: <ссылка> <обоснование>`: маркер открывает комментарий, за ним `:`; строка стоит в ведущем блоке `//`-строк (до первой строки кода), со ссылкой `<ACR>-DL-N` / `D-N` и обоснованием ≥ 8 непробельных символов. Упоминание маркера в тексте комментария, более длинное слово (`gennady-lint-disablement`) или форма без `:` файл не исключают. Иначе — `null`, файл проверяется полностью, а `DisablesCheck` сообщает о нарушении. После отдельной canonical authorization: `DbcContractCheck` возвращает `[]` и не делает autofix, `InventorySyncCheck.check` (прямая сверка) возвращает `[]`; `collectExports` по-прежнему отдаёт экспорты файла, поэтому обратная сверка не объявляет его сущности нереализованными. `FileHeaderCheck`, `LanguageCheck`, `AnchorCheck`, `DisablesCheck` и прочие проверки, а также `sdd-check` и ownership-заголовок файла продолжают работать.
- **Consumers:**
  - Internal: `DisablesCheck`, `DbcContractCheck`, `InventorySyncCheck`
  - External: N/A

### `RustFileContractCheck`

- **Type:** Service
- **Purpose:** Прогнать над одним `.rs` тот же набор исходных контрактов, что TypeScript получает в `LintCommand`: `FileHeaderCheck(family='rust')`, `AnchorCheck`, `LanguageCheck(family='rust')`, `DisablesCheck`, `AnchorThinCheck`, `RegionCommentCheck` и `RustDbcContractCheck`.
- **Public Operations:**
  - `check(content: string, filePath: string, options: RustFileContractOptions) → LintError[]` — `options.maxRegionComments`, `options.commentLanguage`, `options.dbcEnabled`
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений; находки — обычные `LintError`
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `RustDbcContractCheck`

- **Type:** Service
- **Purpose:** Тонкий адаптер `lintRustDocs` → `LintError[]`: те же правила контрактов, что у TypeScript (missing contract, `@param`/`@returns`, порядок), поверх структурного Rust-парсера.
- **Public Operations:**
  - `check(content: string, filePath: string) → LintError[]`
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений; непарсибельная экспортируемая декларация даёт `ERR_DBC_LINT_PARSE_FAILED`, а не тихий clean
- **Consumers:**
  - Internal: `RustFileContractCheck`
  - External: N/A

### Value Objects

| Name                      | Key Properties                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LintError`               | `file: string`, `line: number`, `col: number`, `severity: 'error'`, `code: string`, `message: string`                                                          |
| `LintOptions`             | `files: string[]`, `autofix: boolean`, `gitMode?: 'staged'`                                                                                                    |
| `LintReport`              | `errors: LintError[]`, `autoFixed: number`, `taskPaths: string[]`, `specPaths: string[]`, `exitCode: 0 \| 1 \| 4`, `guidance?: string`, `format(): string`     |
| `ReverseSweepResult`      | `errors: LintError[]`, `deferred: DeferredInventoryEntity[]`, `unverifiable: {name, files}[]` — результат обратной сверки `--inventory-reverse` (D-016, D-027) |
| `DeferredInventoryEntity` | `name: string`, `taskId: string` — declared-сущность с маркером `Deferred Implementation: <TSK-id>`                                                            |

### Error Codes

```
ERR_CLI_LINT_MISSING_FILE     = 'ERR_CLI_LINT_MISSING_FILE'
ERR_CLI_LINT_MISSING_CONSUMERS = 'ERR_CLI_LINT_MISSING_CONSUMERS'
ERR_CLI_LINT_ANCHOR_UNPAIRED_START = 'ERR_CLI_LINT_ANCHOR_UNPAIRED_START'
ERR_CLI_LINT_ANCHOR_UNPAIRED_END   = 'ERR_CLI_LINT_ANCHOR_UNPAIRED_END'
ERR_CLI_LINT_ANCHOR_NESTING        = 'ERR_CLI_LINT_ANCHOR_NESTING'
ERR_CLI_LINT_ANCHOR_MALFORMED      = 'ERR_CLI_LINT_ANCHOR_MALFORMED'
ERR_CLI_LINT_NON_ENGLISH           = 'ERR_CLI_LINT_NON_ENGLISH'
ERR_CLI_LINT_RESOLVE_FAILED        = 'ERR_CLI_LINT_RESOLVE_FAILED'
ERR_CLI_LINT_STAGED_CONFLICT       = 'ERR_CLI_LINT_STAGED_CONFLICT'
ERR_CLI_LINT_UNAUTHORIZED_DISABLE  = 'ERR_CLI_LINT_UNAUTHORIZED_DISABLE'
ERR_CLI_LINT_DISABLE_MISSING_PURPOSE = 'ERR_CLI_LINT_DISABLE_MISSING_PURPOSE'
ERR_CLI_LINT_TOO_MANY_INVARIANTS     = 'ERR_CLI_LINT_TOO_MANY_INVARIANTS'
ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY    = 'ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY'
ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START = 'ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START'
ERR_CLI_LINT_ANCHOR_TOO_THIN        = 'ERR_CLI_LINT_ANCHOR_TOO_THIN'
ERR_CLI_LINT_TAG_TOO_MANY_WORDS      = 'ERR_CLI_LINT_TAG_TOO_MANY_WORDS'
ERR_CLI_LINT_BAD_WORD_LIMIT           = 'ERR_CLI_LINT_BAD_WORD_LIMIT'
ERR_CLI_LINT_BAD_INVOCATION           = 'ERR_CLI_LINT_BAD_INVOCATION'
ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS = 'ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS'
ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG = 'ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG'
ERR_CLI_LINT_INVENTORY_UNDECLARED  = 'ERR_CLI_LINT_INVENTORY_UNDECLARED'
ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED = 'ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED'
ERR_CLI_LINT_UNKNOWN_FLAG          = 'ERR_CLI_LINT_UNKNOWN_FLAG'
ERR_CLI_LINT_SPEC_NOT_FOUND        = 'ERR_CLI_LINT_SPEC_NOT_FOUND'
ERR_CLI_LINT_INVENTORY_REVERSE_NEEDS_SPEC = 'ERR_CLI_LINT_INVENTORY_REVERSE_NEEDS_SPEC'
ERR_CLI_LINT_RUSTFMT                   = 'ERR_CLI_LINT_RUSTFMT'
ERR_CLI_LINT_RUST_CLIPPY               = 'ERR_CLI_LINT_RUST_CLIPPY'
ERR_CLI_LINT_RUST_MANIFEST             = 'ERR_CLI_LINT_RUST_MANIFEST'
ERR_CLI_LINT_RUST_MODULE_GRAPH         = 'ERR_CLI_LINT_RUST_MODULE_GRAPH'
ERR_CLI_LINT_RUST_TOOLCHAIN            = 'ERR_CLI_LINT_RUST_TOOLCHAIN'
```

## 4. Module Contracts (DbC)

### 4.3 Services

#### Service: `FileHeaderCheck`

- **Purpose:** Проверка file header: наличие `// @file:` и `// @consumers:`; граница заголовка задаётся семейством.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
- Postconditions:
  - Возвращает `LintError[]` (пустой если обе директивы на месте)
  - Отсутствие `// @file:` → `ERR_CLI_LINT_MISSING_FILE`
  - Отсутствие `// @consumers:` → `ERR_CLI_LINT_MISSING_CONSUMERS`
- Invariants:
  - `family='ts'`: проверяет только строки до первого `import`
  - `family='rust'`: проверяет только строки до первого `use`/`mod`, включая `pub(crate) use` и `pub(super) use`
  - Не кидает исключений

#### Service: `AnchorCheck`

- **Purpose:** Проверка парности и вложенности `// #region START_<NAME>` / `// #endregion END_<NAME>`.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
- Postconditions:
  - Каждый `START_X` → push в стек
  - Каждый `END_X` → pop, сверка имени с вершиной стека
  - Несовпадение → `ERR_CLI_LINT_ANCHOR_NESTING`
  - Непустой стек в конце → `ERR_CLI_LINT_ANCHOR_UNPAIRED_START` для каждого
  - `END` без соответствующего `START` → `ERR_CLI_LINT_ANCHOR_UNPAIRED_END`
  - Bare `#endregion` без `END_<NAME>` → `ERR_CLI_LINT_ANCHOR_MALFORMED`. Если стек не пуст: auto-close (pop) + в сообщении указано ожидаемое `END_<NAME>` из вершины стека
  - Bare `#region` без `START_<NAME>` → `ERR_CLI_LINT_ANCHOR_MALFORMED`
  - Два `#region START` на одном уровне вложенности (brace depth), идущих подряд без промежуточного `#endregion END` на том же уровне → `ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START`. Второй START — ошибка. Агент должен либо объединить регионы, либо закрыть первый перед открытием второго.
- Invariants:
  - Чистая функция, не зависит от внешнего состояния
  - Ошибки возвращаются в порядке сверху вниз по файлу
  - Последовательные START проверяются для одного уровня brace depth; вложенные START на разных глубинах (легитимный nesting) ошибкой не являются

#### Service: `DbcContractCheck`

- **Purpose:** Адаптер к `DbcTsLinter`. Передаёт предварительно прочитанный контент, избегая двойного чтения файла.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `integration`
- **Deferred Runtime Scope:** None
- **Scope Reference:** `dbc` — `DbcLinter`, `DbcLintError` (`../../dbc/dbc.spec.md`)

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
  - `dbc` scope предоставляет `DbcTsLinter` с опцией `content`
- Postconditions:
  - `autofix = false` → `DbcTsLinter.lint(filePath, { content })`
  - `autofix = true` → `DbcTsLinter.lintAndFix(filePath, { content })`
  - Ошибки `DbcLintError` транслируются в `LintError`
- Invariants:
  - `filePath` в ошибках — исходный путь (не подменяется)
  - `severity: 'error'` для всех ошибок

#### Service: `LanguageCheck`

- **Purpose:** Проверка языка контрактов и хедеров по `lint.commentLanguage`: при `en` в JSDoc-блоках и `// @file:` / `// @consumers:` допустим только английский, кириллица → ошибка; при `ru` и `any` ошибок нет.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
  - `commentLanguage` — `en | ru | any`, по умолчанию `en`
- Postconditions:
  - `ru` или `any` → `[]`
  - `en`: возвращает `LintError[]` (пустой — кириллицы нет)
  - `en`: каждый кириллический символ в file header (`// @file:`, `// @consumers:`) → `ERR_CLI_LINT_NON_ENGLISH`
  - `en`: кириллица в строке JSDoc-блока (`/** ... */`) → `ERR_CLI_LINT_NON_ENGLISH` (одна ошибка на строку)
- Invariants:
  - Проверяет ТОЛЬКО строки file header (до первого `import`) и строки внутри `/** ... */` блоков
  - Обычные `//` комментарии и строковые литералы — вне зоны проверки
  - Чистая функция, не зависит от внешнего состояния
  - Не кидает исключений

#### Service: `DisablesCheck`

- **Purpose:** Enforcement политики D-007: каждое отключение TypeScript / линтера обязано в той же строке комментария содержать ссылку `D-\d+` на Decision Log запись.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
- Postconditions:
  - Возвращает `LintError[]` (пустой — все отключения корректно оформлены, либо отключений нет)
  - Маркер (`@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable[*]`, `gennady-lint-disable`) в комментарии БЕЗ `D-\d+` в той же строке → `ERR_CLI_LINT_UNAUTHORIZED_DISABLE`. Сообщение содержит маркер и инструкцию добавить `D-NNN` со ссылкой на Decision Log.
  - Маркер С `D-\d+`, НО purpose-text после удаления маркера и токена `D-NNN` короче 8 непробельных символов → `ERR_CLI_LINT_DISABLE_MISSING_PURPOSE`. Сообщение содержит маркер, обнаруженный D-NNN, и инструкцию добавить purpose (≥ 8 символов).
- Invariants:
  - Маркер засчитывается ТОЛЬКО если предшествует комментарий-открывашка (`//` или `/*`) на той же строке (защита от ложноположительных в строковых литералах с похожим текстом)
  - `D-\d+` распознаётся в любой части той же строки после открывашки комментария
  - Purpose-длина считается так: из строки удаляются (1) text комментария-открывашки `//` или `/*`, (2) первое вхождение маркера, (3) первое вхождение `D-\d+` токена. Остаток нормализуется (whitespace ужимается), считаются непробельные символы. Threshold ≥ 8 — отсекает «fix», «todo», «.» и т.п., пропускает реальные обоснования вроде «abstract class instantiation gate».
  - Чистая функция, не зависит от внешнего состояния
  - Не кидает исключений
  - Multi-line `/* ... */` блоки: проверяется только строка с маркером; `D-\d+` и purpose обязаны быть на той же строке (упрощение MVP — расширение области поиска — отдельная итерация)
  - Распознавание открывашки комментария вне строковых литералов: state-machine отслеживает single-quote / double-quote / backtick с escape-rule `\` отменяет следующий символ. **Не моделируется:** template-literal interpolation `${...}`
  - Распознавание открывашки комментария вне строковых литералов: state-machine отслеживает single-quote / double-quote / backtick с escape-rule `\` отменяет следующий символ. **Не моделируется:** template-literal interpolation `${...}` (внутри которого может быть отдельный nested literal или код). Граничный кейс: `` `foo ${'bar' + // @ts-ignore`} `` потенциально может дать false-positive или false-negative; в текущей кодовой базе таких паттернов нет. Полная поддержка interpolation — отдельная итерация при появлении реальных кейсов.

#### Service: `InvariantCountCheck`

- **Purpose:** Подсчёт инвариантов на экспортируемую сущность. Суммирует `@invariant` в JSDoc и `invariant:` в регион-комментариях. Если количество > порога — сигнал агенту пересмотреть декомпозицию сущности.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
  - `maxInvariants` — целое число ≥ 1 (порог)
- Postconditions:
  - Возвращает `LintError[]` (пустой — все сущности в пределах лимита)
  - Для каждой экспортируемой сущности подсчитываются инварианты двух видов **раздельно**:
    - `@invariant` в JSDoc-блоке сущности — счётчик `jsdocCount`
    - `#region START_<NAME> — invariant:` в регион-комментариях внутри сущности — счётчик `regionCount`
  - Если `jsdocCount > maxInvariants` → `LintError` с указанием типа «JSDoc @invariant tags»
  - Если `regionCount > maxInvariants` → `LintError` с указанием типа «region invariants»
  - Каждый тип проверяется независимо; если оба превышают → две ошибки на одну сущность
- Invariants:
  - JSDoc и регион-инварианты считаются раздельно (не суммируются)
  - Чистая функция, не зависит от внешнего состояния
  - Не кидает исключений

#### Service: `AnchorClassBodyCheck`

- **Purpose:** Запрет `#region START` / `#endregion END` на уровне тела класса/namespace. Регионы на top-level (вне класса) разрешены — они оборачивают функции/константы модуля. Регионы внутри тел методов/функций/геттеров/сеттеров разрешены — они оборачивают логические блоки. Запрещены только регионы, находящиеся в теле класса между декларациями членов.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
- Postconditions:
  - Возвращает `LintError[]` (пустой — нарушений нет)
  - `#region START` или `#endregion END` на уровне тела класса/namespace (вне тела метода/функции/геттера/сеттера) → `ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY`
  - Регионы, находящиеся внутри `{ }` тела метода/функции/геттера/сеттера → не ошибка
  - Регионы на top-level (вне какого-либо класса/namespace) → не ошибка
- Invariants:
  - Отслеживает вложенность фигурных скобок для определения контекста: тело класса vs тело метода vs top-level
  - Класс/namespace начинает новый уровень вложенности `{}`; метод/функция/геттер/сеттер внутри класса — ещё один уровень
  - Регион на уровне 1 (тело класса) → ошибка; регион на уровне ≥ 2 (тело метода) → ок; регион на уровне 0 (top-level) → ок
  - Чистая функция, не зависит от внешнего состояния
  - Не кидает исключений

#### Service: `AnchorThinCheck`

- **Purpose:** Проверка минимальной наполненности регионов: внутри `#region START` / `#endregion END` должно быть ≥ 2 meaningful строк кода. Регионы-обёртки вокруг единственного комментария — ошибка.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
- Postconditions:
  - Возвращает `LintError[]` (пустой — все регионы достаточно наполнены)
  - Регион с 0 meaningful строк и наличием аннотации/комментария → `ERR_CLI_LINT_ANCHOR_TOO_THIN` с сообщением «keep the comment(s) and remove the region wrapper»
  - Регион с 0 meaningful строк без комментариев → `ERR_CLI_LINT_ANCHOR_TOO_THIN` с сообщением «remove the empty region»
  - Регион с 1 meaningful строкой и аннотацией на START → `ERR_CLI_LINT_ANCHOR_TOO_THIN` с сообщением «keep the annotation as a plain comment»
  - Регион с 1 meaningful строкой без аннотации → `ERR_CLI_LINT_ANCHOR_TOO_THIN` с сообщением «regions need at least 2 lines»
  - Непарные START/END → не проверяются (делегируются в `AnchorCheck`)
- Invariants:
  - Meaningful строка = не пустая, не начинается с `//`, не маркер региона
  - Аннотация = любой текст на строке START после маркера региона (напр. `— invariant: ...`, `— описание`)
  - Вложенные регионы: meaningful строки внутреннего региона засчитываются внешнему
  - Чистая функция, не зависит от внешнего состояния
  - Не кидает исключений

### `InvariantCountCheck`

- **Type:** Service
- **Purpose:** Подсчёт инвариантов на экспортируемую сущность (функция, класс, интерфейс). Инварианты распознаются двух видов: (a) `@invariant <текст>` в JSDoc-контракте, (b) `// #region START_<NAME> — invariant: <текст>` в регион-комментариях. Каждый вид считается **раздельно** (свой счётчик). Если количество любого вида превышает настроенный порог → ошибка. Высокое количество инвариантов — сигнал, что сущность перегружена и требует декомпозиции.
- **Public Operations:**
  - `check(content: string, filePath: string, maxInvariants: number) → LintError[]` — проверить файл на превышение лимита инвариантов
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. Количество инвариантов > `maxInvariants` → `ERR_CLI_LINT_TOO_MANY_INVARIANTS`. При подсчёте оба вида инвариантов суммируются в общий счётчик на сущность.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `AnchorClassBodyCheck`

- **Type:** Service
- **Purpose:** Запрет `// #region START` / `// #endregion END` на уровне тела класса. Регионы допустимы только внутри тел методов/функций/геттеров/сеттеров — для оборачивания логических блоков. Регионы между декларациями методов (на уровне тела класса) запрещены.
- **Public Operations:**
  - `check(content: string, filePath: string) → LintError[]` — проверить файл на наличие anchor-разделителей в теле класса
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. `#region START` или `#endregion END` на уровне тела класса (вне тела метода/функции/геттера/сеттера) → `ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY`.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `AnchorThinCheck`

- **Type:** Service
- **Purpose:** Проверка минимальной наполненности регионов. Каждый регион `#region START` / `#endregion END` должен содержать ≥ 2 meaningful строк кода. Meaningful строка = не пустая, не начинается с `//`, не маркер региона. Пустой регион (0 строк) или регион с 1 строкой кода — ошибка. Регион, оборачивающий только комментарии (включая аннотацию `— invariant:` / `— описание` на строке START) — ошибка с предложением оставить комментарий и убрать обёртку. Вложенные регионы: код внутри внутреннего региона засчитывается внешнему.
- **Public Operations:**
  - `check(content: string, filePath: string) → LintError[]` — проверить файл на thin-регионы
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. Только корректно закрытые регионы проверяются; непарные START/END делегируются в `AnchorCheck`.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

### `WordCountCheck`

- **Type:** Service
- **Purpose:** Проверка двух разных когнитивных бюджетов: file-header prose и JSDoc contract prose. Считает семантические слова описания, а не синтаксис тега, имя/type параметра или голый URL/path/reference/identifier. Граница multiline-описания — до следующего поддерживаемого тега или `*/`; file-header строки проверяются до первого `import`.
- **Public Operations:**
  - `check(content: string, filePath: string, limits: WordBudgetLimits | number) → LintError[]` — проверить typed budgets; число сохраняет legacy direct-call semantics для обеих категорий
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. Превышение applicable category limit → `ERR_CLI_LINT_TAG_TOO_MANY_WORDS` с category/count/limit и просьбой переписать контракт целиком; autofix прозу не меняет.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
  - category limits — целые числа ≥ 1 (defaults: header 24, contract 30)
- Postconditions:
  - Возвращает `LintError[]` (пустой — все описания в пределах лимита)
  - Каждый поддерживаемый JSDoc contract с semantic prose > contract limit → `ERR_CLI_LINT_TAG_TOO_MANY_WORDS`
  - Каждая file-header строка (`// @file:`, `// @consumers:`) с semantic prose > header limit → та же category-specific ошибка
- Invariants:
  - Tag/type/param syntax и голые URL/path/reference/exact identifiers не расходуют prose budget
  - Граница описания JSDoc-тега: от имени тега до следующего `@`-тега или закрытия `*/`
  - File-header: проверяет только строки до первого `import`
  - Чистая функция, не зависит от внешнего состояния
  - Не кидает исключений

### `RegionCommentCheck`

- **Type:** Service
- **Purpose:** Проверка количества комментариев в теле региона и длины аннотации на START-строке. Комментарий = любая строка, начинающаяся с `//` или `/*`, не являющаяся маркером региона. Аннотация = текст после `#region START_<NAME>` на той же строке.
- **Public Operations:**
  - `check(content: string, filePath: string, maxComments: number) → LintError[]` — проверить файл на превышение лимита комментариев в регионах
- **Lifecycle:** stateless; pure function
- **Errors & Degradation:** Не кидает исключений. Превышение `maxComments` в теле региона → `ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS`. Превышение 30 слов в аннотации START → `ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG`.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A

**Contract (DbC):**

- Preconditions:
  - `content` — непустая строка
  - `filePath` — путь к файлу (для сообщений об ошибках)
  - `maxComments` — целое число ≥ 0 (порог, по умолчанию 3)
- Postconditions:
  - Возвращает `LintError[]` (пустой — все регионы в пределах лимитов)
  - Регион с > `maxComments` комментариев в теле → `ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS`
  - START-аннотация с > 30 слов → `ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG`
- Invariants:
  - Только корректно закрытые регионы проверяются; непарные START/END делегируются в `AnchorCheck`
  - Вложенные регионы: комментарии внутренних регионов засчитываются внешним
  - Чистая функция, не зависит от внешнего состояния
  - Не кидает исключений

#### Service: `RustFileContractCheck`

- **Purpose:** Полный набор исходных контрактов для одного расшаренного `.rs`-файла.
- **Consumers:**
  - Internal: `LintCommand`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`

**Contract (DbC):**

- Preconditions:
  - `content` — текст `.rs`-файла
  - `filePath` — путь для диагностик
  - `options.dbcEnabled` по умолчанию `true`
- Postconditions:
  - Заголовок, якоря, язык, disables, region-лимиты и `///`-DBC выполняются в порядке, перечисленном в Entity Inventory
  - `options.dbcEnabled === false` убирает только `ERR_DBC_LINT_*`, остальные контракты остаются
  - Cyrillic в `///`/`//!` при `commentLanguage='en'` → `ERR_CLI_LINT_NON_ENGLISH`
- Invariants:
  - Чистая функция, не кидает исключений
  - Не читает файл с диска

#### Service: `RustDbcContractCheck`

- **Purpose:** DBC-контракты для Rust.
- **Consumers:**
  - Internal: `RustFileContractCheck`
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`

**Contract (DbC):**

- Preconditions:
  - `content` — текст `.rs`-файла
- Postconditions:
  - Экспортируемая сущность без `///`/`/**`/`#[doc = "..."]` → `ERR_DBC_LINT_MISSING_CONTRACT`
  - Функции требуют `@param` для именованных параметров и `@returns` для не-unit возврата; trait-методы и `pub`-поля struct — сущности с контрактами
  - `@param`-порядок сверяется только при равных наборах (как в TypeScript)
- Invariants:
  - Структурный парсер маскирует литералы/комментарии и балансирует скобки, поэтому многострочные сигнатуры и generics не дают ложных находок
  - `#[cfg(test)]`, `#[cfg(any(test…))]`, `#[cfg(all(test…))]`-блоки пропускаются целиком

## 5. Public Options & Policies

| Option                  | Bound to                                        | Status        |
| ----------------------- | ----------------------------------------------- | ------------- |
| `--autofix`             | `LintCommand.run()` → `DbcContractCheck`        | active (v1)   |
| `--include-tests`       | `LintCommand.run()` → file filtering            | active (v2)   |
| `--staged`              | `LintCommand.run()` → git scan                  | active (v1)   |
| `--max-invariants`      | `LintCommand.run()` → `InvariantCountCheck`     | active (v1)   |
| `--exclude`             | `LintCommand.run()` → file filtering            | active (v1)   |
| `--max-words`           | `LintCommand.run()` → `WordCountCheck`          | active (v1)   |
| `--max-header-words`    | `LintCommand.run()` → `WordCountCheck`          | active (v2)   |
| `--max-contract-words`  | `LintCommand.run()` → `WordCountCheck`          | active (v2)   |
| `--max-region-comments` | `LintCommand.run()` → `RegionCommentCheck`      | active (v1)   |
| `--spec`                | `LintCommand.run()` → `InventorySyncCheck`      | active (v2)   |
| `--inventory-reverse`   | `LintCommand.run()` → `InventorySyncCheck`      | active (v2)   |
| `--changed`             | —                                               | deferred (v2) |
| `lint.commentLanguage`  | `gennady.yaml` → `LintConfig` → `LanguageCheck` | active (v2)   |
| `lint.scope`            | `gennady.yaml` → `LintConfig` → `LintScope`     | active (v2)   |

**`lint.scope` contract (проектный конфиг, не флаг):**

```yaml
lint:
  scope: all # all (по умолчанию) | owned
```

- `all` — прежнее поведение: проверяется каждый выбранный файл.
- `owned` — проверяются только файлы с `// @spec:`, из File Mapping какой-либо спеки или из Target
  Files тикета; остальные пропускаются, lint печатает их число. Для существующего проекта это
  убирает массовую разметку чужого легаси-кода из первого внедрения SDD.
- Нет конфига или ключа → `all`. Неизвестное значение → `ERR_CLI_LINT_BAD_CONFIG`, exit 4.

**`lint.commentLanguage` contract (проектный конфиг, не флаг):**

```yaml
lint:
  commentLanguage: en # en (по умолчанию) | ru | any
```

- `en` — прежнее поведение: кириллица в JSDoc и `// @file:` / `// @consumers:` → `ERR_CLI_LINT_NON_ENGLISH`.
- `ru` — русский и английский текст в этих местах разрешён; остальные проверки lint не меняются.
  Агенты пишут новые JSDoc и заголовки по-русски и не переводят существующие.
- `any` — проверка языка не выполняется; язык не предписан, агенты следуют языку окружающего кода.
- Нет конфига или ключа → `en`. Неизвестный ключ или значение → `ERR_CLI_LINT_BAD_CONFIG`, exit 4
  до линтинга.

**`--max-invariants` contract:**

- Тип: `number`, целое ≥ 1
- По умолчанию: `3`
- Если не указан явно — используется значение по умолчанию
- Передаётся в `InvariantCountCheck.check(content, filePath, maxInvariants)`

**`--exclude` contract:**

Все scalar/boolean options допускаются ровно один раз; scalar обязан иметь непустое значение.
Единственное repeatable-исключение — `--exclude`, причём каждое его значение непустое. Ошибка формы
argv останавливает команду до resolve/read/lint, печатает canonical usage и возвращает exit `4`.
`--max-invariants` принимает safe integer ≥ 1, `--max-region-comments` — safe integer ≥ 0;
частичный `parseInt` (`4x`), дробь, знак, `Infinity` и overflow недопустимы.

- Тип: `string` (glob-паттерн), можно указывать несколько раз
- Назначение: исключить файлы из линтинга по glob-паттерну, применённому к относительному пути от `cwd`
- Множественное указание: `--exclude "**/*.test.ts" --exclude "**/fixtures/**"` → оба паттерна активны
- Дефолтные паттерны (всегда активны, даже без явного `--exclude`):
  - `**/node_modules/**`
  - `**/__tests__/**`
  - `**/fixtures/**`
  - `**/dist/**`
  - `**/coverage/**`
  - `**/build/**`
  - `**/out/**`
- Пользовательские паттерны добавляются поверх дефолтных
- Фильтрация применяется после сбора файлов (`resolveTargets` / `--staged`), перед линтингом
- Glob-синтаксис: `*` (кроме `/`), `**` (включая `/`), `?` (один символ), `[...]` (класс символов)

**`--include-tests` contract:** включает `**/__tests__/**` в полный lint/autofix pass. Fixtures,
mocks и config-файлы остаются исключены; `--include-all` остаётся более широким режимом.
Whole-project `lint`/`lint:fix` намеренно не используют этот флаг: оба имеют одинаковый production
scope и не линтят intentional negative fixtures. Фазовый `sdd-verify` применяет `--include-tests`
только к Target Files, структурно прочитанным из `--task ... --phase ...`, поэтому новый test-файл
получает обычные header/DbC/word rules без захвата чужих тестов. При `--spec` recognized test targets
структурно исключены только из production Entity Inventory forward/reverse accounting; production
targets в том же вызове продолжают closed-world inventory check.

**`--staged` contract:** собирает NUL-delimited пути двумя argv-safe вызовами Git: staged
`ACMR` через `git diff --cached --name-only --diff-filter=ACMR -z --` и untracked через
`git ls-files --others --exclude-standard -z --`. Существующие `.ts`/`.tsx` дедуплицируются;
staged deletion не является lint target. Пользовательский `status.showUntrackedFiles` не влияет на выборку.

**`--max-words` contract:**

- Тип: `number`, целое ≥ 1
- Назначение: legacy/global override обоих typed limits; без флага не подменяет defaults
- Typed `--max-header-words` / `--max-contract-words` имеют приоритет над ним для своей категории
- Defaults без overrides: header 24, contract 30
- Любое значение обязано быть целым ≥ 1; `4x`, `0`, отрицательное значение → `ERR_CLI_LINT_BAD_WORD_LIMIT`

**`--max-region-comments` contract:**

- Тип: `number`, целое ≥ 0
- По умолчанию: `3`
- Назначение: максимальное количество комментариев (`//` или `/*`) в теле одного `#region` блока
- Передаётся в `RegionCommentCheck.check(content, filePath, maxComments)`
- START-аннотация проверяется отдельно с фиксированным лимитом 30 слов (не настраивается через CLI)

**`--spec` contract:**

- Тип: `string` — путь к module-спеке (`*.spec.md`) с секцией `ENTITY_INVENTORY`
- Назначение: активирует `InventorySyncCheck` в прямом направлении — declared-инвентарь читается через `parseEntityInventory` один раз, затем на каждом линтуемом файле проверяются экспорты
- Недоступный `--spec` путь → `ERR_CLI_LINT_SPEC_NOT_FOUND`; остальные чеки продолжают выполняться
- Каждый экспорт, отсутствующий в инвентаре → `ERR_CLI_LINT_INVENTORY_UNDECLARED`

**`--inventory-reverse` contract:**

- Тип: `string` — директория модуля для полного обратного обхода
- Требует `--spec`; без него — `ERR_CLI_LINT_INVENTORY_REVERSE_NEEDS_SPEC`, canonical usage и exit 4 до lint
- Без явных позиционных целей директория из `--inventory-reverse` используется и как цель обхода (обычные чеки + прямой инвентарь), и как корень обратного обхода
- Явно переданный JS-файл (`.js`, `.mjs`, `.cjs`, `.jsx`) только добавляет свои экспорты в реализованное (D-028); ошибка чтения — `lintReadError`
- После обхода: инвентарные сущности, не экспортированные ни одним просканированным файлом → `ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED` (ошибка на файле спеки)
- Сущность, помеченная маркером `Deferred Implementation: <TSK-id>`, исключается из ошибок ТОЛЬКО когда цитируемый тикет ВАЛИДНО ей владеет (D-016); иначе маркер — это drift, а не исключение. Валидность (`checkDeferral` + `ticketOwnsEntity`, D-018) требует: тикет существует в графе; его статус АКТИВНЫЙ — строго `TODO`/`IN_PROGRESS` (DONE/CANCELLED/BLOCKED/нераспознанный → drift); его скоуп совпадает со скоупом спеки, когда тот известен; и он СТРУКТУРНО владеет сущностью — её имя есть в поле `Entities:`/`Provides:`/`Implements:`/`Entity:` тикета ИЛИ в пути его Target Files (не в произвольной прозе). Валидно отложенная сущность собирается в `ReverseSweepResult.deferred` и печатается info-строкой; невалидная — `ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED` с конкретной причиной. Отдельно: сущность, которая УЖЕ реализована, но всё ещё несёт маркер, — устаревший маркер → `ERR_CLI_LINT_INVENTORY_STALE_DEFERRAL`
- Имена экспорта (D-027): `export const/let/function/class/type/interface/enum` (все деклараторы), `export { a, b as c }`, `export default <идентификатор>` и `export { x as default }` (засчитывается локальное имя), `export default` именованной декларации, реэкспорты `export { x } from` и `export * as ns from`. Обёртки `as`/`satisfies`/скобки/`!` вокруг default-идентификатора снимаются. Прямая сверка (`UNDECLARED`) смотрит только на локальные имена, реэкспорты на ней не учитываются
- Безымянный default (`export default new X()`, литерал) засчитывается сущности, у которой в строке Entity Inventory стоит пометка `Default Export: <repo-relative путь>` (`parseDefaultExportEntities`), и только если этот файл действительно имеет default-экспорт
- Если сущность не найдена, но среди просканированных есть файл, чьи имена перечислить нельзя (`export * from`, ошибка разбора), — это не `UNIMPLEMENTED`, а предупреждение `ERR_CLI_LINT_INVENTORY_UNVERIFIABLE` с перечнем таких файлов; на код выхода оно не влияет

### Supported Extensions

Линтер объявляет поддерживаемые расширения: `.ts`, `.tsx`. При обходе директорий и явной передаче файлов — линтер собирает ТОЛЬКО файлы этих расширений. Файлы с другими расширениями молча игнорируются — это не ошибка, а штатная фильтрация. Линтер линтит только то, что умеет. Исключение — `--inventory-reverse` (D-028): явно переданные файлы `.js`, `.mjs`, `.cjs`, `.jsx` принимаются только как источники экспорта для обратной сверки описи, контрактные и прочие проверки к ним не применяются. Без `--inventory-reverse` такой файл по-прежнему даёт `ERR_CLI_LINT_UNSUPPORTED_TARGET`.

Сравнение расширений — **регистро-независимое** (`.TS` ≡ `.ts`, `.Tsx` ≡ `.tsx`).

Для `.rs` действует отдельный fail-closed контракт `RustLintRunner` (D-029): файл обязан принадлежать
Cargo-пакету; членство в workspace доказывается `cargo metadata --no-deps` (auto-included path-зависимости
принимаются), без него — эвристика `[workspace].members`/`exclude` с учётом single/double-quoted TOML.
Пакет вне workspace — `ERR_CLI_LINT_RUST_MANIFEST`, а не тихий clean. Файл, до которого не доходит ни одно
`mod`-объявление от crate-root (и который не является crate-root самостоятельной цели), clippy никогда не
компилирует: наблюдение только форматирования дало бы ложный clean, поэтому он отклоняется
`ERR_CLI_LINT_RUST_MODULE_GRAPH` (граф модулей доказывается целями `cargo metadata`, при их отсутствии —
конвенциональными корнями). Форматирование наблюдается пофайлово
(`rustfmt --edition <edition> --check --config skip_children=true <file>`): diff-строки сверяются с
каноническим путём выбранного файла — чужой diff не приписывается ему; если rustfmt всё же напечатал
diff дочернего модуля (отказ/игнорирование `skip_children`), per-file scope недоказуем и наблюдение
блокируется `ERR_CLI_LINT_RUSTFMT`, а не становится clean. Ремонт — `rustfmt --emit stdout --config
skip_children=true <file>`: из секционированного вывода берётся только секция выбранного файла и пишется
этим процессом, так что `--staged --autofix` не может переписать unstaged сосед или out-of-line модуль;
пустая/чужая секция — типизированная ошибка, а не перезапись. Любой ненулевой exit форматтера без
объясняющего diff — `ERR_CLI_LINT_RUSTFMT`. Clippy запускается по owning-пакету (`cargo clippy --package
<name> … --locked -- -D warnings`; `--locked` до `--`): фильтр выборки влияет только на атрибуцию
диагностик, а любой ненулевой exit — `ERR_CLI_LINT_RUST_CLIPPY` даже если все диагностики относятся к
файлам вне выборки (несобравшийся пакет не даёт clean). `cargo metadata` кэшируется на пакет в пределах
одного прогона. Ремонт идёт до единственного наблюдения: per-file rustfmt →
`clippy --fix` (вне `--staged`) → повторный rustfmt → наблюдение; успешный `clippy --fix` молчит (доказательство — наблюдение), а в `--staged` пакетный ремонт пропускается с явной записью. spawn-фейл,
kill или timeout (stdout buffer 16 MiB, timeout 120 s) — `ERR_CLI_LINT_RUST_TOOLCHAIN`, никогда не
clean; отсутствие cargo/rustfmt — тот же код.

### Directory Resolution Contract (`resolveTargets`)

**Правила обхода директорий:**

| Правило                                   | Поведение                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Рекурсивность                             | По умолчанию, без флага `--recursive`                                                                        |
| Фильтр расширений                         | Только `.ts`, `.tsx`; остальные файлы молча игнорируются                                                     |
| Дедупликация                              | Каждый файл возвращается один раз независимо от способа обнаружения                                          |
| Сортировка                                | Результат отсортирован по абсолютному пути (детерминированный порядок)                                       |
| Относительные пути                        | Нормализуются в абсолютные через `path.resolve()`                                                            |
| Символические ссылки                      | Явная symlink-цель и symlink `.ts`/`.tsx` под выбранной директорией → `ERR_CLI_LINT_READ_FAILED`; не следуем |
| Скрытые директории (`.`-префикс)          | Скрытые директории и файлы пропускаются                                                                      |
| `node_modules`                            | Пропускается при рекурсивном обходе                                                                          |
| `dist`, `coverage`, `build`, `out`        | Пропускаются при рекурсивном обходе                                                                          |
| `target`                                  | Пропускается при рекурсивном обходе (артефакты cargo)                                                        |
| Пустая директория                         | Ошибок нет, файлов нет                                                                                       |
| Несуществующий путь (`ENOENT`)            | Ошибка `ERR_CLI_LINT_RESOLVE_FAILED` в `errors[]`, цель пропускается                                         |
| Нет прав на чтение (`EACCES`)             | Ошибка `ERR_CLI_LINT_RESOLVE_FAILED` в `errors[]`, цель пропускается                                         |
| Спецсимволы / пробелы / кириллица в путях | Корректная обработка через `fs` API                                                                          |

**Контракт `resolveTargets`:**

- **Preconditions:**
  - `targets` — массив строк (пути к файлам или директориям, относительные или абсолютные)
- **Postconditions:**
  - `files` — уникальный, отсортированный список **абсолютных** путей к `.ts`/`.tsx` файлам
  - `errors` — `LintError[]` для целей, которые не удалось обработать
  - Если после фильтрации не осталось валидных файлов → `files: []`, ошибки в `errors[]`. Команда завершается с пустым отчётом и `exitCode: 0`
  - Если есть и валидные файлы, и ошибки → валидные линтятся, ошибки выводятся в stderr
- **Invariants:**
  - Не кидает исключений (все ошибки — в возвращаемом `errors[]`)
  - Порядок `errors[]` соответствует порядку `targets[]`
  - Файлы в `node_modules` не попадают в результат даже при явной передаче директории `node_modules/`
  - Не следует по симлинкам: `lstat` на каждом элементе. Явная symlink file/dir цель и symlink `.ts`/`.tsx`, выбранный обходом директории, дают `ERR_CLI_LINT_READ_FAILED`, чтобы уменьшенный набор не стал clean. Вложенная symlink-директория и symlink с неподдерживаемым расширением не обходятся и игнорируются по явной политике как не входящие в реализованный lint source-set

## 6. File Structure

```
cli/cmd/lint/
├── index.ts                    # import './lint.cmd.ts'
├── lint.cmd.ts                 # LintCommand.run()
├── lint.types.ts               # LintError, LintOptions, LintReport, константы ошибок
├── lint-config.ts              # LintConfig: loadLintConfig(), COMMENT_LANGUAGES
├── lint-scope.ts               # LintScope: selectOwnedLintFiles()
├── checks/
│   ├── file-header.check.ts    # FileHeaderCheck.check()
│   ├── language.check.ts       # LanguageCheck.check()
│   ├── anchor.check.ts         # AnchorCheck.check()
│   ├── disables.check.ts       # DisablesCheck.check()
│   ├── dbc-contract.check.ts   # DbcContractCheck.check()
│   ├── invariant-count.check.ts # InvariantCountCheck.check()
│   ├── anchor-class-body.check.ts # AnchorClassBodyCheck.check()
│   └── anchor-thin.check.ts       # AnchorThinCheck.check()
│   ├── word-count.check.ts        # WordCountCheck.check()
│   └── region-comment.check.ts    # RegionCommentCheck.check()
│   └── utils/
│       └── file-lint-disable.ts   # FileLintDisable: findFileLintDisable()
├── utils/
│   └── resolve-references.fn.ts # loadTaskReferences(), extractTaskIdsFromHeader(), resolveReferencesForTasks()
└── __tests__/
    ├── lint.cmd.test.ts
    ├── file-header.check.test.ts
    ├── language.check.test.ts
    ├── lint-config.test.ts
    ├── anchor.check.test.ts
    ├── disables.check.test.ts
    ├── file-lint-disable.test.ts
    ├── dbc-contract.check.test.ts
    ├── invariant-count.check.test.ts
    ├── anchor-class-body.check.test.ts
    └── anchor-thin.check.test.ts
```

**File Mapping:**

- `lint.cmd.ts`: `LintCommand`
- `lint.types.ts`: `LintError`, `LintOptions`, `LintReport`, 10 × `ERR_CLI_LINT_*`
- `checks/file-header.check.ts`: `FileHeaderCheck`
- `checks/language.check.ts`: `LanguageCheck`
- `lint-config.ts`: `LintConfig`
- `lint-scope.ts`: `LintScope`
- `checks/anchor.check.ts`: `AnchorCheck`
- `checks/disables.check.ts`: `DisablesCheck`
- `checks/utils/file-lint-disable.ts`: `FileLintDisable`
- `checks/dbc-contract.check.ts`: `DbcContractCheck`
- `checks/invariant-count.check.ts`: `InvariantCountCheck`
- `checks/anchor-class-body.check.ts`: `AnchorClassBodyCheck`
- `checks/anchor-thin.check.ts`: `AnchorThinCheck`
- `checks/word-count.check.ts`: `WordCountCheck`
- `checks/region-comment.check.ts`: `RegionCommentCheck`
- `utils/resolve-references.fn.ts`: `ResolvedReference`, `loadTaskReferences()`, `extractTaskIdsFromHeader()`, `resolveReferencesForTasks()`

## 6.1 Test Scenarios

### Unit: `resolveTargets()` (изолированно, с моком `fs`)

| ID    | Сценарий                                                              | Ожидаемый результат                                                                 |
| ----- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| UT-01 | Пустой массив целей                                                   | `{ files: [], errors: [] }`                                                         |
| UT-02 | Один `.ts` файл (существует)                                          | `{ files: [absPath], errors: [] }`                                                  |
| UT-03 | Один `.tsx` файл (существует)                                         | `{ files: [absPath], errors: [] }`                                                  |
| UT-04 | Один `.js` файл (явно передан)                                        | `{ files: [], errors: [] }` — молча игнорируется                                    |
| UT-05 | Директория с `.ts`, `.tsx`, `.js`, `.json`                            | `files` содержит только `.ts`/`.tsx`; `.js`/`.json` молча пропущены                 |
| UT-06 | Вложенные директории (2 уровня)                                       | Рекурсивный сбор всех `.ts`/`.tsx` на всех уровнях                                  |
| UT-07 | Расширение в верхнем регистре (`.TS`, `.TSX`)                         | Файлы попадают в `files` (регистро-независимое сравнение)                           |
| UT-08 | Дубликат: файл + директория с этим же файлом                          | Файл в `files` ровно один раз                                                       |
| UT-09 | Два одинаковых файла разными путями (symlink / relative vs absolute)  | Дедупликация по `realpath`; один экземпляр                                          |
| UT-10 | Несуществующий путь (`ENOENT`)                                        | `{ files: [], errors: [ERR_CLI_LINT_RESOLVE_FAILED] }`                              |
| UT-11 | Нет прав на чтение (`EACCES`)                                         | `{ files: [], errors: [ERR_CLI_LINT_RESOLVE_FAILED] }`                              |
| UT-12 | Смешанные цели: валидный файл + несуществующий + EACCES               | Валидный в `files`, ошибки в `errors[]`, порядок ошибок соответствует порядку целей |
| UT-13 | Явно переданная symlink-директория                                    | `ERR_CLI_LINT_READ_FAILED`, не empty-clean                                          |
| UT-14 | Явно переданный или найденный под выбранной директорией symlink `.ts` | `ERR_CLI_LINT_READ_FAILED`, victim не читается                                      |
| UT-15 | Директория с циклическим symlink                                      | Не зависает; symlink не обходится                                                   |
| UT-16 | Пустая директория                                                     | `{ files: [], errors: [] }`                                                         |
| UT-17 | Директория только с неподдерживаемыми расширениями                    | `{ files: [], errors: [] }`                                                         |
| UT-18 | `node_modules/` — передан явно                                        | `files: []`, содержимое `node_modules` не обходится                                 |
| UT-19 | Скрытая директория (`.git/`)                                          | Пропускается при рекурсивном обходе                                                 |
| UT-20 | `dist/`, `coverage/`, `build/`, `out/`                                | Пропускаются при рекурсивном обходе                                                 |
| UT-21 | Сортировка: файлы из разных директорий                                | `files` отсортирован по абсолютному пути                                            |
| UT-22 | Относительный путь → нормализация                                     | Все пути в `files` — абсолютные                                                     |
| UT-23 | Пробелы в путях                                                       | Корректная обработка                                                                |
| UT-24 | Кириллица в путях                                                     | Корректная обработка                                                                |

### Unit: Rust source contracts (`rust-file-contract.check.test.ts`, `dbc-rust-doc-linter.test.ts`)

| ID    | Сценарий                                      | Ожидаемый результат                              |
| ----- | --------------------------------------------- | ------------------------------------------------ |
| RT-01 | `pub fn` без `///`                            | `ERR_DBC_LINT_MISSING_CONTRACT`                  |
| RT-02 | Многострочная сигнатура с `@param`/`@returns` | ошибок нет                                       |
| RT-03 | Generics, `impl Fn(...)->...` и `where`       | параметры и возврат разобраны без ложных находок |
| RT-04 | raw identifier `r#match`/`r#type`             | имя и параметр без `r#`                          |
| RT-05 | `#[cfg(test)]`-блок со скобками в строках     | остаток файла не скрыт, ложных ошибок нет        |
| RT-06 | stacked attrs и `{` на следующей строке       | блок пропущен                                    |
| RT-07 | `cfg(any(test,…))`/`cfg(all(test,…))`         | блок пропущен; `cfg(not(test))` не пропускается  |
| RT-08 | trait-метод без контракта                     | `ERR_DBC_LINT_MISSING_CONTRACT`                  |
| RT-09 | `pub`-поле struct без контракта               | `ERR_DBC_LINT_MISSING_CONTRACT`                  |
| RT-10 | `/** */` и `#[doc = "..."]`                   | считаются контрактом                             |
| RT-11 | `_`-параметр и tuple-паттерн                  | не требуют `@param`                              |
| RT-12 | дубликат `@param`                             | без лишнего `PARAM_ORDER`                        |
| RT-13 | непарсибельный `pub`-итем                     | `ERR_DBC_LINT_PARSE_FAILED`, не clean            |
| RT-14 | `--exclude` для `.rs`                         | исключённый файл не проверяется                  |
| RT-15 | `pub(crate) use` в header                     | заголовок после него не засчитывается            |

### Integration: `lint.cmd.test.ts` (CLI-обвязка)

| ID    | Сценарий                                       | Ожидаемый результат                                                                   |
| ----- | ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| IT-01 | Запуск без аргументов                          | Пустой отчёт, exit 0                                                                  |
| IT-02 | Один `.ts` файл с ошибками                     | ESLint-формат ошибок в stdout, exit 1                                                 |
| IT-03 | Один `.ts` файл без ошибок                     | Пустой stdout, exit 0                                                                 |
| IT-04 | Явно передан `.js` файл                        | Пустой отчёт, exit 0 (молча игнорируется)                                             |
| IT-05 | Директория с `.ts`/`.tsx` (есть ошибки)        | Все файлы пролинчены, агрегированный вывод ошибок, exit 1                             |
| IT-06 | Директория без поддерживаемых файлов           | Пустой отчёт, exit 0                                                                  |
| IT-07 | Смешанный ввод: файл + директория              | Дедупликация (если файл в директории — один экземпляр), exit по наличию ошибок        |
| IT-08 | Несуществующий файл                            | `ERR_CLI_LINT_RESOLVE_FAILED` в stderr, exit 0                                        |
| IT-09 | Файл без прав на чтение                        | `ERR_CLI_LINT_RESOLVE_FAILED` в stderr, exit 0                                        |
| IT-10 | Частичный сбой: 1 валидный + 1 несуществующий  | Валидный пролинчен, ошибка для несуществующего в stderr, exit по ошибкам линтинга     |
| IT-11 | `--staged` без git-репозитория                 | Ошибка в stderr, exit 0                                                               |
| IT-12 | `--staged`: staged ACMR + untracked `.ts/.tsx` | Оба набора линтятся NUL-safe; staged deletions игнорируются, exit по ошибкам          |
| IT-13 | `--staged` + позиционные цели                  | Ошибка: флаги взаимоисключающие, exit 1                                               |
| IT-14 | `--autofix` с директорией                      | Исправлены dbc-ошибки во всех файлах, вывод `Auto-fixed: N error(s)`, exit по остатку |
| IT-15 | `--staged --autofix`                           | Autofix применён к staged файлам, exit по остатку                                     |
| IT-16 | Директория с 1000+ файлов (дымовой тест)       | Завершается без падения, в разумное время                                             |
| IT-17 | Директория `node_modules/` передана явно       | Пустой отчёт (содержимое не обходится), exit 0                                        |
| IT-18 | Все цели невалидны (3 несуществующих пути)     | 3 ошибки в stderr, пустой отчёт, exit 0                                               |
| IT-19 | Пути с пробелами и кириллицей                  | Корректная обработка, ошибки линтинга с правильными путями                            |

### Unit: `DisablesCheck` (`disables.check.test.ts`)

| ID    | Сценарий                                                              | Ожидаемый результат                                                                         |
| ----- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| DC-01 | Contract typing — shape `check(content, filePath) → LintError[]`      | Compile-pass; tsc возвращает `LintError[]` без `as any` в тесте                             |
| DC-02 | Пустой контент                                                        | `[]`                                                                                        |
| DC-03 | `// @ts-expect-error: D-042 — reason` (валидный)                      | `[]`                                                                                        |
| DC-04 | `// @ts-expect-error: Cannot instantiate abstract class` (нет D-NNN)  | 1 error `ERR_CLI_LINT_UNAUTHORIZED_DISABLE`                                                 |
| DC-05 | `// @ts-ignore` без D-NNN                                             | 1 error                                                                                     |
| DC-06 | `// @ts-nocheck` без D-NNN                                            | 1 error                                                                                     |
| DC-07 | `// eslint-disable-next-line no-explicit-any -- D-017` (валидный)     | `[]`                                                                                        |
| DC-08 | `// eslint-disable-next-line no-explicit-any` (нет D-NNN)             | 1 error                                                                                     |
| DC-09 | `// eslint-disable` (файловый, нет D-NNN)                             | 1 error                                                                                     |
| DC-10 | `/* @ts-ignore: D-099 */` block (валидный)                            | `[]`                                                                                        |
| DC-11 | `/* @ts-ignore */` block без D-NNN                                    | 1 error                                                                                     |
| DC-12 | Inline trailing: `code(); // @ts-expect-error D-042`                  | `[]`                                                                                        |
| DC-13 | Inline trailing без D-NNN: `code(); // @ts-expect-error`              | 1 error                                                                                     |
| DC-14 | Строковый литерал содержит `@ts-ignore`                               | `[]` (нет открывашки комментария перед маркером)                                            |
| DC-15 | Несколько маркеров в файле: 2 валидных, 1 невалидный                  | 1 error                                                                                     |
| DC-16 | `D-7` (одна цифра)                                                    | Валидный — `\bD-\d+\b` матчит                                                               |
| DC-17 | `D-042` в комментарии БЕЗ маркера отключения                          | `[]` — чек не активен                                                                       |
| DC-18 | Маркер в file-header `// @file: … D-042`                              | `[]` — file-header не несёт маркер отключения                                               |
| DC-19 | Капитализация D-NNN: `d-042`, `D-NNN`, `d42`                          | `d-042` валидный (case-insensitive `D`); `D-NNN` невалидный (нужны цифры); `d42` невалидный |
| DC-20 | Колонка ошибки указывает на позицию маркера                           | `col` = индекс начала маркера в строке + 1                                                  |
| DC-21 | `// @ts-expect-error: D-042` — D-NNN есть, purpose отсутствует        | 1 error `ERR_CLI_LINT_DISABLE_MISSING_PURPOSE`                                              |
| DC-22 | `// @ts-ignore D-042 fix` — purpose только 3 непробельных символа     | 1 error `ERR_CLI_LINT_DISABLE_MISSING_PURPOSE`                                              |
| DC-23 | `// @ts-ignore: D-042 — abstract class gate` — 26+ символов purpose   | `[]`                                                                                        |
| DC-24 | `// eslint-disable-next-line foo -- D-017` — purpose только rule name | 1 error `ERR_CLI_LINT_DISABLE_MISSING_PURPOSE` (rule `foo` — часть конструкции, не purpose) |
| DC-25 | `/* @ts-ignore: D-099 */` — purpose пуст                              | 1 error `ERR_CLI_LINT_DISABLE_MISSING_PURPOSE`                                              |

### Unit: `AnchorCheck` — consecutive START (`anchor.check.test.ts`)

**Правило**: два `#region START` на одном уровне brace depth, идущих подряд без промежуточного `#endregion END` на том же уровне → `ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START` на втором START. Вложенные START на разных глубинах (легитимный nesting) — не ошибка.

| ID    | Сценарий                                                                                                | Результат                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| CS-01 | Один `#region START` с парным END — без ошибок                                                          | `[]`                                                                                                              |
| CS-02 | `START_A` → `END_A` → `START_B` → `END_B` (последовательно, не подряд)                                  | `[]`                                                                                                              |
| CS-03 | `START_A` → `START_B` на соседних строках, один уровень (top-level)                                     | 1 error `ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START` на START_B                                                        |
| CS-04 | `START_A` → `START_B` на соседних строках, внутри метода класса (оба на глубине метода)                 | 1 error на START_B                                                                                                |
| CS-05 | `START_A` → пустая строка → `START_B` (одна пустая строка между)                                        | 1 error на START_B                                                                                                |
| CS-06 | `START_A` → `// комментарий` → `START_B` (комментарий между, один уровень)                              | 1 error на START_B                                                                                                |
| CS-07 | `START_A` на top-level → `START_B` внутри функции (разные глубины) — легитимный nesting                 | `[]`                                                                                                              |
| CS-08 | `START_A` на top-level → `START_B` внутри метода класса (разные глубины) — легитимный nesting           | `[]`                                                                                                              |
| CS-09 | `START_A` внутри метода → `START_B` глубже (внутри if внутри того же метода) — легитимный nesting       | `[]`                                                                                                              |
| CS-10 | `START_A` → код (не регион) → `START_B` (есть значимый код между)                                       | `[]` (между ними есть тело региона)                                                                               |
| CS-11 | `START_A` → `END_A` → `START_B` → `START_C` (C подряд после закрытого A)                                | 1 error на START_C (B и C на одном уровне подряд, B не закрыт)                                                    |
| CS-12 | `START_A` → `START_B` (ошибка на B) → `END_B` → `END_A` (вложенность корректна после ошибки)            | 1 error (только consecutive START)                                                                                |
| CS-13 | `START_A` → `START_B` → `START_C` (три подряд на одном уровне)                                          | 2 errors (на START_B и START_C)                                                                                   |
| CS-14 | `START_A` → `START_B` ошибка → `START_C` ошибка → `END_C` → `END_B` → `END_A` (triple consecutive)      | 2 errors                                                                                                          |
| CS-15 | `START_A` внутри метода класса → `START_B` на уровне тела класса (разные глубины) — nesting разрешён    | `[]` (разные глубины)                                                                                             |
| CS-16 | `START_A` на уровне тела класса → `START_B` на уровне тела класса (одинаковая глубина)                  | 2 errors: ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY (оба на уровне тела) + ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START (подряд) |
| CS-17 | `START_A` → `START_B` на разных глубинах, но обе внутри одного метода: A в методе, B в if внутри метода | `[]` (разные глубины — легитимный nesting)                                                                        |
| CS-18 | `START_A` → `START_B` где A и B имеют одинаковую глубину, но между ними `END_X` другого региона         | `[]` (END_X другого региона между ними — не consecutive)                                                          |
| CS-19 | `START_A` → `START_B` с одинаковой глубиной, но A на строке 5, B на строке 100 (много кода между)       | `[]` (между ними тело региона A с кодом)                                                                          |

### Unit: `InvariantCountCheck` (`invariant-count.check.test.ts`)

**Инварианты считаются на каждую экспортируемую сущность отдельно** (функция, класс, интерфейс). Источники: `@invariant` в JSDoc + `#region START_<NAME> — invariant:` в регион-комментариях внутри тела сущности. Регион-инварианты относятся к ближайшей объемлющей экспортируемой сущности.

| ID    | Сценарий                                                                                 | Ожидаемый результат                                    |
| ----- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| IC-01 | Пустой файл                                                                              | `[]`                                                   |
| IC-02 | Файл без экспортируемых сущностей                                                        | `[]`                                                   |
| IC-03 | Экспортируемая функция без инвариантов                                                   | `[]`                                                   |
| IC-04 | Экспортируемый класс без инвариантов                                                     | `[]`                                                   |
| IC-05 | Экспортируемый интерфейс без инвариантов                                                 | `[]`                                                   |
| IC-06 | 1 `@invariant` на функцию (порог 3)                                                      | `[]`                                                   |
| IC-07 | 2 `@invariant` на класс (порог 3)                                                        | `[]`                                                   |
| IC-08 | 3 `@invariant` на функцию (порог 3, равно порогу)                                        | `[]`                                                   |
| IC-09 | 4 `@invariant` на класс (порог 3, превышение)                                            | 1 error                                                |
| IC-10 | 5 `@invariant` на функцию (порог 3)                                                      | 1 error                                                |
| IC-11 | 1 регион-инвариант внутри тела функции (порог 3)                                         | `[]`                                                   |
| IC-12 | 3 регион-инварианта внутри тела класса (порог 3, равно порогу)                           | `[]`                                                   |
| IC-13 | 4 регион-инварианта внутри тела функции (порог 3, превышение)                            | 1 error                                                |
| IC-14 | 2 `@invariant` + 2 регион-инварианта = 4, класс (порог 3, превышение)                    | 1 error                                                |
| IC-15 | 1 `@invariant` + 1 регион-инвариант = 2, функция (порог 3)                               | `[]`                                                   |
| IC-16 | Три экспортируемые функции: 2 инв., 4 инв., 1 инв. (порог 3)                             | 1 error (только для функции с 4 инв.)                  |
| IC-17 | Два класса: оба превышают порог (5 и 6 инв., порог 3)                                    | 2 errors                                               |
| IC-18 | Класс + функция: класс превышает (5 инв.), функция нет (2 инв., порог 3)                 | 1 error (только класс)                                 |
| IC-19 | Порог = 1, функция с 1 инвариантом (равно)                                               | `[]`                                                   |
| IC-20 | Порог = 1, функция с 2 инвариантами (превышение)                                         | 1 error                                                |
| IC-21 | Порог = 5, функция с 5 инвариантами (равно)                                              | `[]`                                                   |
| IC-22 | Порог = 5, функция с 6 инвариантами (превышение)                                         | 1 error                                                |
| IC-23 | Порог = 10, класс с 10 регион-инвариантами (равно)                                       | `[]`                                                   |
| IC-24 | Регион без `invariant:` — не считается                                                   | Не влияет на счётчик                                   |
| IC-25 | Регион с `invariant:` но без текста после `:` — считается (присутствует)                 | Засчитывается как 1 инвариант                          |
| IC-26 | Регион-инвариант внутри метода класса — относится к классу                               | Засчитывается в счётчик класса                         |
| IC-27 | Регион-инвариант вне экспортируемой сущности (на top-level) — не относится ни к кому     | Игнорируется (нет объемлющей экспортируемой сущности)  |
| IC-28 | `@invariant` на не-экспортируемой функции — не считается                                 | Игнорируется                                           |
| IC-29 | Регион-инвариант внутри не-экспортируемой функции — не считается                         | Игнорируется                                           |
| IC-30 | 3 сущности, все на грани порога: 3, 3, 3 (порог 3)                                       | `[]` (ни одна не превышает)                            |
| IC-31 | 3 сущности: 4, 4, 4 (порог 3)                                                            | 3 errors                                               |
| IC-32 | Интерфейс с 4 `@invariant` (порог 3)                                                     | 1 error                                                |
| IC-33 | Экспортируемая `const` (не функция/класс/интерфейс) с `@invariant` — не считается        | `[]` (не поддерживаемый тип сущности для подсчёта)     |
| IC-34 | Регион-инвариант внутри вложенной функции (функция внутри функции) — относится к внешней | Засчитывается в счётчик внешней экспортируемой функции |
| IC-35 | Регион-инвариант внутри замыкания (стрелочная функция) внутри метода класса              | Засчитывается в счётчик класса                         |
| IC-36 | Порог не указан — используется дефолт 3                                                  | Порог = 3                                              |

### Unit: `AnchorClassBodyCheck` (`anchor-class-body.check.test.ts`)

**Правило**: `#region START` / `#endregion END` запрещены на уровне тела класса/namespace. Допустимы только внутри тел методов/функций/геттеров/сеттеров (brace depth >= 2 относительно начала класса). Top-level функции (вне класса) — регионы допустимы.

Обозначения: ✅ = ошибок нет, ❌ = `ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY`.

#### Группа A: Top-level (нет класса)

| ID    | Сценарий                                                           | Результат |
| ----- | ------------------------------------------------------------------ | --------- |
| AB-01 | Top-level функция без регионов                                     | ✅        |
| AB-02 | Регион оборачивает одну top-level функцию (START перед, END после) | ✅        |
| AB-03 | Регион оборачивает несколько top-level функций                     | ✅        |
| AB-04 | START и END оба внутри одной top-level функции                     | ✅        |
| AB-05 | START вне функции, END внутри той же функции (рассечение)          | ✅        |

#### Группа B: Класс — регионы внутри методов (валидные)

| ID    | Сценарий                                                                           | Результат |
| ----- | ---------------------------------------------------------------------------------- | --------- |
| AB-06 | Класс без регионов                                                                 | ✅        |
| AB-07 | Регион внутри тела метода (START и END внутри `{ }` метода)                        | ✅        |
| AB-08 | Регион внутри геттера                                                              | ✅        |
| AB-09 | Регион внутри сеттера                                                              | ✅        |
| AB-10 | Регион внутри конструктора                                                         | ✅        |
| AB-11 | Регион внутри статического метода                                                  | ✅        |
| AB-12 | Регион внутри асинхронного метода (`async`)                                        | ✅        |
| AB-13 | Регион внутри метода с модификатором доступа (`private`, `protected`)              | ✅        |
| AB-14 | Два региона внутри одного метода (последовательные, не вложенные)                  | ✅        |
| AB-15 | Вложенные регионы внутри одного метода (один внутри другого)                       | ✅        |
| AB-16 | Регион внутри стрелочной функции — свойства класса (`foo = () => { ... }`)         | ✅        |
| AB-17 | Регион внутри `if` блока внутри метода                                             | ✅        |
| AB-18 | Регион внутри `for` цикла внутри метода                                            | ✅        |
| AB-19 | Регион внутри `while` цикла внутри метода                                          | ✅        |
| AB-20 | Регион внутри `try/catch` внутри метода                                            | ✅        |
| AB-21 | Регион внутри `switch` блока внутри метода                                         | ✅        |
| AB-22 | Регион внутри вложенной функции внутри метода (function declaration внутри метода) | ✅        |
| AB-23 | Регион внутри вложенной стрелочной функции внутри метода                           | ✅        |
| AB-24 | Регион на нескольких уровнях вложенности: метод → if → for → регион                | ✅        |

#### Группа C: Класс — регионы на уровне тела класса (ошибки)

| ID    | Сценарий                                                                            | Результат                                                                    |
| ----- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| AB-25 | START и END на уровне тела класса (между методами)                                  | ❌                                                                           |
| AB-26 | START и END на уровне тела класса, оборачивают один метод полностью                 | ❌                                                                           |
| AB-27 | START и END на уровне тела класса, оборачивают несколько методов                    | ❌                                                                           |
| AB-28 | START и END на уровне тела класса, пустой регион (ничего между ними)                | ❌                                                                           |
| AB-29 | START и END на уровне тела класса, оборачивают свойство (не метод)                  | ❌                                                                           |
| AB-30 | START между методами, END между методами ниже (разные позиции, оба на уровне тела)  | ❌                                                                           |
| AB-31 | Только START на уровне тела класса (без END в файле)                                | ❌ (START; также возможен ERR_CLI_LINT_ANCHOR_UNPAIRED_START от AnchorCheck) |
| AB-32 | Только END на уровне тела класса (без START в файле)                                | ❌ (END; также возможен ERR_CLI_LINT_ANCHOR_UNPAIRED_END от AnchorCheck)     |
| AB-33 | Три региона на уровне тела класса в одном классе                                    | 3 errors                                                                     |
| AB-34 | Регион на уровне тела класса с `extends`                                            | ❌                                                                           |
| AB-35 | Регион на уровне тела класса с `implements`                                         | ❌                                                                           |
| AB-36 | Регион на уровне тела абстрактного класса (`abstract class`)                        | ❌                                                                           |
| AB-37 | Регион на уровне тела класса, экспортируемого по умолчанию (`export default class`) | ❌                                                                           |

#### Группа D: Класс — рассечение метода (ошибки на одной из границ)

| ID    | Сценарий                                                                                              | Результат                        |
| ----- | ----------------------------------------------------------------------------------------------------- | -------------------------------- |
| AB-38 | START на уровне тела класса, END внутри метода (регион рассекает метод: начало снаружи, конец внутри) | ❌ (только START на уровне тела) |
| AB-39 | START внутри метода, END на уровне тела класса (регион рассекает метод: начало внутри, конец снаружи) | ❌ (только END на уровне тела)   |
| AB-40 | START на уровне тела класса, END внутри метода другого класса (файл с 2 классами)                     | ❌ (только START)                |
| AB-41 | START на уровне тела класса → пустая строка → декларация метода → тело метода → END внутри тела       | ❌ (START) + метод рассечён      |

#### Группа E: Namespace

| ID    | Сценарий                                             | Результат |
| ----- | ---------------------------------------------------- | --------- |
| AB-42 | Namespace без регионов                               | ✅        |
| AB-43 | Регион на уровне тела namespace (между функциями)    | ❌        |
| AB-44 | Регион внутри функции внутри namespace               | ✅        |
| AB-45 | Класс внутри namespace, регион на уровне тела класса | ❌        |
| AB-46 | Класс внутри namespace, регион внутри метода класса  | ✅        |

#### Группа F: Несколько классов / смешанные сценарии

| ID    | Сценарий                                                                              | Результат                     |
| ----- | ------------------------------------------------------------------------------------- | ----------------------------- |
| AB-47 | Два класса в одном файле: оба с регионами на уровне тела                              | 2 errors (по одному на класс) |
| AB-48 | Два класса: один с регионом внутри метода (✅), другой с регионом на уровне тела (❌) | 1 error                       |
| AB-49 | Три класса: все с регионами на уровне тела                                            | 3 errors                      |
| AB-50 | Класс с регионом внутри метода (✅) + top-level функция с регионом (✅)               | ✅                            |
| AB-51 | Класс с регионом на уровне тела (❌) + top-level функция с регионом (✅)              | 1 error (только класс)        |
| AB-52 | Класс с 2 регионами внутри методов (✅) и 2 регионами на уровне тела (❌)             | 2 errors                      |

#### Группа G: Краевые случаи парсинга `{ }`

| ID    | Сценарий                                                                                 | Результат                                                                            |
| ----- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| AB-53 | `{` в строковом литерале внутри метода (`const x = "{"`) — не влияет на подсчёт глубины  | ✅ (регион внутри метода корректен)                                                  |
| AB-54 | `}` в строковом литерале внутри метода (`const x = "}"`) — не влияет                     | ✅                                                                                   |
| AB-55 | `{` в строковом литерале на уровне тела класса — не влияет                               | ✅ (нет ложного входа в тело метода)                                                 |
| AB-56 | Объектный литерал в свойстве класса (`private foo = { bar: 1 }`) — не создаёт «метод»    | ✅ (регион после такого свойства — всё ещё уровень тела класса → ❌ если регион там) |
| AB-57 | Деструктуризация в параметре метода (`function foo({ a, b }: T)`) — не влияет на глубину | ✅ (регион внутри метода корректен)                                                  |
| AB-58 | Деструктуризация на уровне тела класса (`private { a, b } = obj`) — не влияет            | ✅ (не создаёт ложного тела метода)                                                  |
| AB-59 | Шаблонная строка с `${}` внутри метода — не влияет на подсчёт                            | ✅                                                                                   |
| AB-60 | `{` в комментарии на уровне тела класса — не влияет                                      | ✅                                                                                   |
| AB-61 | `}` в комментарии внутри метода — не влияет                                              | ✅                                                                                   |
| AB-62 | Пустой метод (`foo() {}`) — регион «внутри» невозможен (нет тела)                        | Если регион между `()` и `{}` → ❌ (на уровне тела)                                  |
| AB-63 | Абстрактный метод (`abstract foo(): void`) — нет тела, регион рядом → уровень тела       | ❌ (регион на уровне тела)                                                           |
| AB-64 | Метод с телом на следующей строке после сигнатуры                                        | ✅ (регион внутри тела на следующей строке — ок)                                     |
| AB-65 | Класс с телом на следующей строке после `class Foo`                                      | ✅ / ❌ (корректное определение входа в тело класса)                                 |
| AB-66 | Generic-класс (`class Foo<T> { ... }`)                                                   | ✅ / ❌ (корректное определение класса с generic-параметром)                         |
| AB-67 | Generic-метод (`foo<T>(x: T): void { ... }`)                                             | ✅ (регион внутри — ок)                                                              |

### Unit: Exclude glob filtering (`lint.cmd.test.ts`)

| ID    | Сценарий                                                                          | Ожидаемый результат                                      |
| ----- | --------------------------------------------------------------------------------- | -------------------------------------------------------- |
| EX-01 | Без `--exclude` — дефолтные паттерны активны, `__tests__/` файлы исключены        | Файлы из `__tests__/` не линтятся                        |
| EX-02 | Без `--exclude` — дефолтные паттерны активны, `fixtures/` файлы исключены         | Файлы из `fixtures/` не линтятся                         |
| EX-03 | `--exclude "**/*.test.ts"` — исключает тестовые файлы по расширению               | `.test.ts` файлы не линтятся                             |
| EX-04 | `--exclude "**/*.special.ts"` — исключает конкретный файл по имени                | `special.ts` файл не линтится                            |
| EX-05 | Два `--exclude`: `--exclude "**/a/**" --exclude "**/b/**"` — оба активны          | Файлы из `a/` и `b/` исключены, `c/` линтится            |
| EX-06 | `--exclude "**/dir/**"` — исключает все файлы в конкретной директории             | Файлы в `dir/` и её поддиректориях исключены             |
| EX-07 | `--exclude` с паттерном, который ничему не соответствует                          | Все файлы линтятся (нет ложных исключений)               |
| EX-08 | `--staged --exclude "**/*.test.ts"` — exclude работает вместе с --staged          | Staged `.test.ts` файлы исключены                        |
| EX-09 | Дефолтный `**/node_modules/**` исключает файлы даже при явной передаче директории | Файлы из `node_modules/` не линтятся                     |
| EX-10 | Пользовательский `--exclude` не отменяет дефолтные — оба набора работают          | И дефолтные, и пользовательские паттерны исключают файлы |

## 7. Module Decision Log

- D-005 (scope) — Поддержка директорий: рекурсивный обход, `.ts`/`.tsx`, без флага `--recursive`
- D-006 (scope) — resolveTargets: дедупликация, сортировка, игнор node_modules/скрытых/symlink, регистро-независимые расширения, ENOENT/EACCES → ошибки в errors[]
- D-007 (scope) — TypeScript/Linter Disable Discipline: `DisablesCheck` реализует enforcement; каждое отключение обязано нести `D-\d+` ссылку
- D-008 (module) — Invariant limit: `InvariantCountCheck` с порогом `--max-invariants=3` по умолчанию. JSDoc `@invariant` и регион `invariant:` считаются **раздельно** (разный scope). Каждый тип сравнивается с порогом независимо. Превышение → `ERR_CLI_LINT_TOO_MANY_INVARIANTS` (error) с указанием типа (JSDoc / region).
- D-009 (module) — Anchor class body boundary: `AnchorClassBodyCheck` запрещает `#region START` / `#endregion END` на уровне тела класса. Регионы допустимы внутри тел методов и на top-level. Top-level регионы оборачивают функции модуля.
- D-010 (module) — Anchor consecutive START: `AnchorCheck` детектит два `#region START` подряд на одном уровне brace depth без промежуточного `#endregion END`. Ошибка на втором START → `ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START`. Агент должен либо объединить регионы, либо закрыть первый.
- D-011 (module) — Exclude glob filtering: `--exclude` опция с glob-паттернами для исключения файлов из линтинга. Дефолтные паттерны: `node_modules`, `__tests__`, `fixtures`, `dist`, `coverage`, `build`, `out`. Можно указать несколько пользовательских паттернов, они добавляются поверх дефолтных.
- D-012 (module) — Anchor thinness: `AnchorThinCheck` проверяет, что регион содержит ≥ 2 meaningful строк кода. Регион с 0–1 строками кода — ошибка `ERR_CLI_LINT_ANCHOR_TOO_THIN`. Если регион оборачивает только комментарий (аннотацию на строке START или body-комментарии) — сообщение предлагает оставить комментарий и убрать обёртку. Порог 2 — осознанный минимум: одна строка кода не оправдывает накладных расходов региона (2 строки маркеров + контекст).
- D-013 (module) — `InventorySyncCheck` ожил за `--spec`/`--inventory-reverse`. **Was:** `checks/inventory-sync.check.ts` существовал, но `--spec`/`--inventory-reverse` не были зарегистрированы в `parseArgs` — оба флага молча падали в позиционные аргументы, чек никогда не запускался (мёртвый код, при этом директивы `audit`/`recover-from-code`/`migration` требуют его как гейт). **Now:** оба флага зарегистрированы; прямая сверка (`--spec`) запускается на каждом линтуемом файле; обратная сверка (`--inventory-reverse`, требует `--spec`) — после полного обхода директории. **Risk:** нет (чек — чистая добавка, старое поведение без флагов не меняется).
- D-014 (module) — `parseArgs` строгий режим для `lint`. **Was:** неизвестный флаг (например опечатка) молча падал: либо терялся полностью, либо его значение становилось позиционной целью — источник ложно-зелёных прогонов. **Now:** `lint` вызывает `parseArgs(..., { strict: true })` (опция добавлена в `shared/common/parse-args.ts`, остальные команды не переведены — не разъезжаются); неизвестный флаг → `ERR_CLI_LINT_UNKNOWN_FLAG`. **Risk:** нет для `lint`; для остальных команд поведение не меняется (strict — opt-in).
- D-015 (module) — `InventorySyncCheck` вакуумный случай: спека без секции Entity Inventory (или с пустой таблицей). **Was:** `parseEntityInventory` возвращает `[]` и для «нет секции», и для «секция есть, но пустая»; `LintCommand` кормил этот пустой список в `checkInventorySync`/`reverseUnimplemented` как если бы это было реальное closed-world-объявление — каждый экспорт кода трактовался как undeclared (`ERR_CLI_LINT_INVENTORY_UNDECLARED` на каждый), и то же самое ждало reverse-свип. **Now:** `LintCommand` детектит `declaredInventory.length === 0` как `inventoryVacuous` и пропускает оба чека (прямой и `--inventory-reverse`) для этой спеки — печатает одну info-строку «has no Entity Inventory section — nothing to verify», errors[] остаётся пуст, exit=0 (вакуумно-истинный гейт: нечего сверять — сверка не может провалиться). **Risk:** нет — спека с реально заполненным Entity Inventory продолжает сверяться как раньше; меняется только поведение на пустом/отсутствующем инвентаре.
- D-016 (module) — `InventorySyncCheck` обратная сверка уважает `Deferred Implementation: <TSK-id>`. **Was:** `reverseUnimplemented` считал любую declared-сущность без хотя бы одного экспорта расхождением (`ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED`) независимо от того, отложена ли её реализация намеренным решением (запись в тикете) или просто забыта. Спеки, честно фиксирующие «реализация отложена до TSK-N», получали тот же шум, что и настоящий дрифт. **Now:** сущность, у которой строка инвентаря несёт маркер `Deferred Implementation: <TSK-id>`, распознаётся `reverseUnimplemented` как отложенная — уходит в `ReverseSweepResult.deferred` (`{name, taskId}[]`) и печатается информационной строкой, не ошибкой; `ReverseSweepResult = { errors: LintError[]; deferred: DeferredInventoryEntity[] }` — новый экспортируемый тип. **Risk:** нет — маркер должен быть явно написан в спеке; необорудованная сущность продолжает считаться расхождением как раньше.
- D-018 (module) — `Deferred Implementation` маркер ВАЛИДИРУЕТСЯ против графа тикетов, а не просто исключается. **Расширяет:** D-016. **Was:** D-016 выводил из ошибок ЛЮБУЮ сущность с маркером `Deferred Implementation: <TSK-id>` — достаточно было написать маркер, тикет не проверялся; можно было «отложить» на выдуманный/закрытый/чужой тикет и sweep оставался зелёным. **Now:** маркер honored только когда цитируемый тикет ВАЛИДНО владеет сущностью — `checkDeferral` (в `inventory-sync.check.ts`) + `ticketOwnsEntity` (в `shared/sdd/audit-group.ts`) требуют: (1) тикет существует в графе (`collectTicketRefs`); (2) статус АКТИВНЫЙ — строго `TODO`/`IN_PROGRESS` (DONE/CANCELLED/BLOCKED/пустой → drift); (3) скоуп совпадает со скоупом спеки, когда тот известен (иначе drift); (4) СТРУКТУРНОЕ владение — имя сущности в поле `Entities:`/`Provides:`/`Implements:`/`Entity:` тикета или в пути его Target Files (не в прозе; имя файла может отличаться, поэтому поле — первичный источник). Невалидный маркер → `ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED` с причиной. **Плюс stale-marker:** сущность, уже реализованная, но всё ещё несущая маркер → `ERR_CLI_LINT_INVENTORY_STALE_DEFERRAL` (built entity не бывает отложенной). **Risk accepted:** тикеты обязаны нести структурное поле `Entities:` для владения (scaffold заполняет его из Entity Inventory) — маркер без реального открытого same-scope владельца больше не глушит sweep.
- D-019 (module) — Entity Inventory описывает production surface, не test helpers. **Extends:** D-013/D-018. При `--spec` recognized `.test.*`/`.spec.*` и файлы под `__tests__/` проходят обычные file-header/DbC/word checks, но не подаются в `checkInventorySync` и не пополняют `implementedUnion` reverse-sweep. Production export по-прежнему обязан быть declared; test-only export не вызывает `INVENTORY_UNDECLARED` и не может ложно реализовать production entity.
- D-020 (module) — Word budgets разделены по смыслу и считают semantic prose. **Supersedes:** общий default 25 из первоначального `WordCountCheck`. Production corpus после удаления tag/type/param/path/URL/reference boilerplate: headers `n=1306, P90=11, P95=13, max=23`; contracts `n=13872, P90=13, P95=16, max=24` (2026-08-29). Defaults выбраны 24 для header и 30 для contract: первый остаётся плотным над наблюдаемым максимумом, второй оставляет умеренный запас для связного multiline DbC. Legacy `--max-words` остаётся global override; typed category override выше него. Autofix прозу не режет.
- D-021 (module) — CLI cardinality is fail-closed. Все scalar/boolean options принимаются не более одного раза и scalar требует непустое значение; только `--exclude` repeatable. Numeric options разбираются целиком как safe integers в документированном домене, без `parseInt`-усечения. Malformed argv, включая `--inventory-reverse` без `--spec` и `--staged` вместе с targets, возвращает exit 4 с canonical usage до filesystem/lint work; lint findings сохраняют exit 1.
- D-022 (module) — Standalone lint selection is fail-closed at symlink boundaries. Явно выбранные symlink file/dir и symlink `.ts`/`.tsx`, найденные внутри выбранной директории, больше не превращаются в ноль файлов и clean: shared `inspectRepoPath` даёт `ERR_CLI_LINT_READ_FAILED` с teaching fix. Вложенные symlink-директории и unsupported-extension symlink не обходятся и могут быть проигнорированы только потому, что не входят в реализованный `.ts`/`.tsx` source-set.
- D-023 (module) — `--staged` соответствует публичному staged+untracked контракту: argv-safe Git + NUL-delimited paths, staged `ACMR` и untracked неignored `.ts/.tsx`; staged deletions исключаются до чтения. Имена с whitespace/newline не дробятся shell/string parsing.
- D-024 (module) — Язык комментариев — настройка проекта, а не жёсткое правило. **Was:** `LanguageCheck` всегда требовал английский в JSDoc и `// @file:` / `// @consumers:`. В проекте с русскими комментариями по конвенции механика аудита (`lint --include-tests --spec=<module> <files>`) отклоняла правку одной строки в старом файле из-за всех его русских JSDoc, и агент переводил чужие комментарии. **Now:** `lint.commentLanguage: en | ru | any` в `gennady.yaml`; по умолчанию `en`, без конфига поведение не меняется. Значение читает `LintCommand` и передаёт в `LanguageCheck`, которая остаётся чистой функцией. **Rejected:** CLI-флаг — `lint` вызывают механика аудита и pre-commit, они не знают проектных флагов, а конвенция должна жить в проекте; чтение конфига внутри `LanguageCheck` — ломает её контракт без I/O. Для lint `ru` и `any` сейчас дают одинаковый результат; разница в указании агентам (`AX_OPERATOR_LANGUAGE`, `typescript-rules.xml`): `ru` предписывает русский, `any` не предписывает язык.
- D-025 (module) — Файловое исключение из контрактов и описи. **Was:** файл-реестр (например, ~1800 констант фича-флагов с `//`-описаниями) нельзя было довести до зелёного lint: каждая константа требовала JSDoc-контракт и строку Entity Inventory, `@see DEMO-123` без фигурных скобок давал `SEE_FORMAT_INVALID`; любая правка такого файла краснела на аудите. **Now:** маркер `// gennady-lint-disable: <ACR>-DL-N <причина>` в ведущем блоке `//`-комментариев ссылается на уникальное accepted решение декларационного владельца; JSON `lint-exemption` обязан назвать exact file и разрешённые checks. Только названные `DbcContractCheck`/`InventorySyncCheck` могут быть исключены, синтаксис остаётся обязательным. Маркер подчиняется дисциплине D-007 (ссылка на Decision Log и обоснование в той же строке), без неё не действует; заголовок файла, язык, якоря, `sdd-check` и ownership не выключаются. **Rejected:** исключение через конфиг или CLI-флаг — решение невидимо в самом файле и не требует записи в Decision Log; выключение всего lint для файла — потеряли бы проверку заголовка и дисциплины отключений; маркер в любом месте файла — легко потерять при правке, и исключение переставало бы быть явным решением о файле.
- D-026 (module) — Проверка только файлов, которыми владеет SDD. **Was:** lint проверял каждый выбранный файл, поэтому в существующем большом проекте `gennady lint <каталог>` (и `npm run check`) краснел на сотнях неразмеченных файлов, которые ещё никто не взял в SDD; внедрение начиналось с огромного диффа с заголовками и контрактами чужого кода. **Now:** `lint.scope: owned` в `gennady.yaml` оставляет только файлы с `// @spec:`, из File Mapping или из Target Files тикета; по умолчанию `all`, без конфига поведение не меняется. **Rejected:** пропускать файл просто по отсутствию `@spec` — удаление одной строки выключало бы lint для файла, который спека по-прежнему объявляет, а новый файл без заголовка молча выпадал бы; делать `owned` поведением по умолчанию — самому gennady и новым проектам нужна строгая проверка. Файл, который уже принадлежит модулю, но слишком дорог для полной разметки, по-прежнему исключается явным маркером `gennady-lint-disable` с ссылкой на Decision Log.
- D-027 (module) — Обратная сверка понимает все формы ES-экспорта. **Was:** экспорты брались из сущностей DbC-адаптера, поэтому `export { a }`, `export default x`, реэкспорты, второй декларатор `export const a = 1, b = 2` и безымянный default не попадали в реализованное; сверка требовала удалить из Entity Inventory реально существующие сущности, а агент удалял строки. **Now:** `DbcTsAstAdapter.parseExportNames` перечисляет имена всех форм; безымянный default сопоставляется по пометке `Default Export: <path>`; файл с `export *` или ошибкой разбора даёт предупреждение `INVENTORY_UNVERIFIABLE` вместо ошибки; текст `UNIMPLEMENTED` прямо говорит проверить формы экспорта до удаления строки. **Rejected:** разрешать `export *` по графу модулей — нужен резолвер путей и алиасов, а цель сверки — расхождение спеки, а не сборка; сопоставлять безымянный default по имени файла — неоднозначно и молча засчитывает чужое. **Risk accepted:** сущность, которую может реэкспортировать `export *`, не проверяется, пока файл с `export *` в сканировании.
- D-028 (module) — JS-файлы модуля участвуют в обратной сверке описи. **Was:** lint принимал только `.ts`/`.tsx`, поэтому сущности из `.js`-файлов File Mapping (легаси-хелперы в смешанном проекте) никогда не считались реализованными, и `--inventory-reverse` требовал удалить их строки из Entity Inventory. **Now:** при `--inventory-reverse` явно переданные `.js`/`.mjs`/`.cjs`/`.jsx` читаются только ради имён экспорта; заголовок, контракты и прочие проверки к ним не применяются, поэтому легаси-код не нужно размечать. **Rejected:** линтить JS как TS — контракты и заголовки в легаси-JS никто не писал, сверка стала бы красной на каждом файле; убирать JS-строки из Entity Inventory — опись перестала бы описывать модуль. **Risk accepted:** JS-файл, переданный без `--inventory-reverse`, остаётся неподдерживаемой целью.
- D-029 (module) — Rust-файлы получают те же исходные контракты, что TypeScript. **Was:** `.rs` обрабатывался только внешней наблюдаемостью (`cargo fmt`/`clippy`), а собственные проверки (`@file`/`@consumers`, якоря, язык, дисциплина отключений, region-лимиты, DBC) на Rust не распространялись, и `--exclude`/`scope=owned` фильтровали только `files`, не `rustFiles`. **Now:** `RustFileContractCheck` собирает тот же bundle; Rust-DBC — структурный парсер `parseRustEntities`/`lintRustDocs` с маскированием литералов и комментариев, балансом скобок (многострочные сигнатуры, generics, raw identifiers, same-line attributes), token-осознанным `cfg(test)` и явным `ERR_DBC_LINT_PARSE_FAILED` вместо skip. **Rejected:** игнорировать Rust в lint — тогда `gennady lint` на Rust-проекте даёт ложный clean. **Risk accepted:** inherent `impl`-методы пока не считаются контрактными сущностями (trait-методы и `pub`-поля — да); отступление зафиксировано здесь. **Diagnostics:** находки по тегам указывают на строку контракта, `MISSING_CONTRACT` — на строку декларации.
- D-030 (module) — Файловое исключение действует и на Rust-DBC. **Was:** `authorizeFileLintDisable` возвращал `dbc`-разрешение, но Rust-путь его не читал, поэтому разрешённый файл всё равно краснел на `///`-контрактах. **Now:** разрешение резолвится один раз (`resolveFilePermissions`) до обоих циклов и передаётся в `dbcEnabled`; остальные Rust-контракты остаются обязательными. **Risk:** нет — разрешение по-прежнему требует canonical accepted decision с exact file/checks.
- D-031 (module) — Rust-наблюдение fail-closed, ремонт с ограниченной областью. **Was:** clippy запускался с `--workspace`, а `--locked` дописывался после `--` (`cargo clippy … -- -D warnings --locked` → `Unrecognized option 'locked'`, любой workspace с lockfile всегда красный); ненулевой exit `cargo fmt --all -- --check` без разобранных diff-строк давал ноль ошибок и clippy-clean ран считался clean; `--exclude`/`lint.scope=owned` не применялись к `.rs`, `--autofix` переписывал весь workspace, `target/` обходился как исходники, а крейт, исключённый из `members`, молча не наблюдался. Второй раунд аудита вскрыл глубже: `rustfmt <file>` по умолчанию рекурсивно переформатирует out-of-line модули (`skip_children=false`, отключение через `--emit`-режимы), поэтому `--staged --autofix` перезаписывал unstaged `peer.rs`, а diff дочернего модуля приписывался выбранному файлу; `clippy` при `status===null` (kill/spawn error, не только ENOENT) давал clean; `spawnSync` был без `maxBuffer`/`timeout`. **Now:** наблюдение — `rustfmt --check --config skip_children=true <file>` с отбрасыванием diff-строк по каноническому пути (чужой модуль не может быть приписан выбранному файлу); ремонт — `rustfmt --emit stdout --config skip_children=true <file>`, из секционированного вывода берётся только секция выбранного файла и пишется процессом (unstaged peer и дети не мутируются; пустая/чужая секция — typed error); любой необъяснённый ненулевой exit — `ERR_CLI_LINT_RUSTFMT`; `status===null`/spawn error/kill/timeout — `ERR_CLI_LINT_RUST_TOOLCHAIN`; `spawnSync` получил `maxBuffer: 16 MiB` и `timeout: 120 s`. Ремонт выполняется до единственного наблюдения (rustfmt → clippy --fix вне staged → повторный rustfmt → наблюдение), поэтому `clippy --fix`, оставивший неотформатированный код, не даёт ложный clean; успешный `clippy --fix` намеренно молчит (доказательство — финальное наблюдение). Членство доказывается `cargo metadata --no-deps` (auto-included path-зависимости легальны), эвристика — резерв с single/double-quoted TOML; `--exclude`/`owned` применяются к Rust; `target/` системно исключён; пакет вне workspace — `ERR_CLI_LINT_RUST_MANIFEST`. **Третий раунд:** обнаружено, что после фильтра «диагностики только вне выборки» ненулевой clippy-exit давал clean (чистый выбранный файл при несобирающемся соседе в пакете) — теперь любой ненулевой exit всегда typed error, фильтр лишь сужает атрибуцию; child-diff от rustfmt при работающем `skip_children` означает отказ конфигурации и даёт blocked `ERR_CLI_LINT_RUSTFMT` вместо тихого отбрасывания; `cargo metadata` мемоизируется на пакет. **Rejected:** оставить workspace-wide fmt ради простоты — он маскирует чужой diff и ломает `--staged --autofix`; пофайловый clippy невозможен (clippy не принимает файл), поэтому ремонт остаётся пакетным и его область объявляется. **Risk accepted:** `clippy --fix` вне `--staged` правит owning-пакет, а не только выбранный файл — это сказано в сообщении, а вердикт даёт наблюдение; `skip_children` может быть отвергнут будущим rustfmt — тогда секционный парсер вывода всё равно выбирает только секцию выбранного файла.
- D-032 (module) — Rust участвует в описи в обе стороны; AST-lite честно ограничен. **Was:** прямая сверка описи вызывалась только для TS-файлов, поэтому Rust-модуль мог объявить Entity Inventory, с которым ни один экспорт не сверялся (forward-путь юнит-теста был недостижим в проде); многострочный `pub use` (rustfmt переносит длинные) не распознавался и давал ложный `ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED`, а `stripTestBlocks` на `#[cfg(test)] mod tests;` / `use super::*;` выстригал остаток файла, теряя production-экспорты. Второй раунд аудита вскрыл: comma-items (`#[cfg(test)]` на поле/варианте), `cfg(all(test, …))`, same-line `mod tests {` и вложенные группы `pub use a::{b::{c,d},e}` давали мусорные имена. **Now:** Rust-выборка проходит ту же прямую сверку с тем же permission-proof, что TS (authorized `gennady-lint-disable` работает), и участвует в обратном sweep; adapter склеивает многострочные `pub use` и рекурсивно разбирает вложенные brace-группы; `#[cfg(test)]`/`cfg(all(test, …))` снимают ровно атрибутированный item — блок, brace-less `;`-инструкцию, однострочный item или comma-item поля/варианта (состояние `awaitComma` не съедает следующие поля); same-line атрибут обрабатывается в той же строке, а production-cfg (`feature=`, `unix`, `not(test)`, `any(test, …)`) никогда не снимается — иначе `#[cfg(feature = "serde")] pub fn` исчезал из описи; raw identifiers (`pub fn r#match`, `pub struct r#Type`, `pub use x::r#yield`) нормализуются к объявленному имени. **Rejected:** оставить Rust reverse-only — закрытая опись модуля перестаёт быть двусторонней; чинить только сплит строк без cfg(test)-границ — теряются настоящие экспорты. **Risk accepted:** AST-lite не видит `pub(crate)`/`r#`/макрогенерацию; многострочный comma-item и «мусорные» пути в нестандартных группах не дают ложных имён, но могут не увидеть экспорт — это документированный предел, а не тихий clean (forward-сверка при этом не выдумывает сущности).
- D-033 (module) — Scope ремонта проверяется постфактум, а не только декларируется. **Was:** после раундов 2-3 `clippy --fix` остаётся пакетно-scope и по D-031 вправе править peers owning-пакета (risk accepted), но фактическая запись вне выбранного набора не детектировалась: успешный `clippy --fix` намеренно молчит, а финальное наблюдение проверяет только выбранные файлы, поэтому тихая правка соседа по пакету проходила как clean. **Now:** перед repair-проходами снимается sha256-снимок всех `.rs` под owning-пакетами, после проходов — сравнение: любая изменённая/удалённая запись вне selected set даёт typed `ERR_CLI_LINT_RUST_CLIPPY` со списком путей (выбранные файлы при этом отремонтированы, но scope leak не молчит); ошибки manifest/toolchain и ошибки других файлов или пакетов не очищаются repair-проходами (per-package buckets); `clippy --fix` получает `--allow-no-vcs`, чтобы легально работать в каталоге без Git. Отдельно закрыт ложный clean для `.rs` вне module-graph: выбранный файл, недостижимый от crate-root ни одним `mod`-объявлением (и не являющийся корнем самостоятельной цели), clippy не компилирует вовсе, поэтому наблюдение только `rustfmt` отклоняется `ERR_CLI_LINT_RUST_MODULE_GRAPH` с указанием объявить модуль или линтовать его owning-целью. **Rejected:** полагаться только на объявленную область — пакетный scope не ловит фактическую утечку; очищать накопленные ошибки перед repair — терялись manifest/toolchain findings (HIGH аудита раунда 2). **Risk accepted:** снимок покрывает только `.rs` под owning-пакетами; не-Rust артефакты этих проходов (например `Cargo.lock`) остаются вне сравнения и легальны по D-031.
- Все архитектурные решения — на уровне scope (D-001, D-002 в `cli.spec.md`).

## 8. Inter-Module Dependencies

- **Depends on:** N/A (единственный модуль в scope)
- **Scope Reference (cross-scope):** [`dbc`](../../dbc/dbc.spec.md) — `DbcLinter`, `DbcLintError`, `DbcLintReport`
- **Provides to:** N/A

```mermaid
graph TD
    lint -. Scope Reference .-> dbc
```

## 9. Handoff to Task Scaffolding

- **Implementation files to be created:**
  - `cli/cmd/lint/index.ts`
  - `cli/cmd/lint/lint.cmd.ts`
  - `cli/cmd/lint/lint.types.ts`
  - `cli/cmd/lint/checks/file-header.check.ts`
  - `cli/cmd/lint/checks/language.check.ts`
  - `cli/cmd/lint/checks/anchor.check.ts`
  - `cli/cmd/lint/checks/dbc-contract.check.ts`
  - `cli/cmd/lint/checks/disables.check.ts`
  - `cli/cmd/lint/checks/invariant-count.check.ts`
  - `cli/cmd/lint/checks/anchor-class-body.check.ts`
  - `cli/cmd/lint/checks/anchor-thin.check.ts`
- **Test files to be created:**
  - `cli/cmd/lint/__tests__/lint.cmd.test.ts` (19 интеграционных сценариев — см. 6.1)
  - `cli/cmd/lint/__tests__/file-header.check.test.ts`
  - `cli/cmd/lint/__tests__/language.check.test.ts`
  - `cli/cmd/lint/__tests__/anchor.check.test.ts`
  - `cli/cmd/lint/__tests__/dbc-contract.check.test.ts`
  - `cli/cmd/lint/__tests__/disables.check.test.ts` (25 юнит-сценариев — см. 6.1)
  - `cli/cmd/lint/__tests__/resolve-targets.test.ts` (24 юнит-сценария — см. 6.1)
  - `cli/cmd/lint/__tests__/invariant-count.check.test.ts` (36 юнит-сценариев — см. 6.1)
  - `cli/cmd/lint/__tests__/anchor-class-body.check.test.ts` (67 юнит-сценариев — см. 6.1)
  - `cli/cmd/lint/__tests__/anchor-thin.check.test.ts` (см. 6.1)
- **Stack dependencies:**
  - Language: `TypeScript` (resolves to `ai/directives/coding/typescript-rules.xml`)
  - Test framework: `node:test` (resolves to `ai/directives/testing/node-test.xml`)
- **Module Rules Additions:** None (scope-wide baseline достаточен)

- **Open risks & validation needs:**
  - `refine dbc` (DL-content) должен быть выполнен до реализации `DbcContractCheck`
  - Anchor-парсер — новая логика, без существующей реализации; требует тщательного тестирования краевых случаев
  - Git-интеграция: поведение при отсутствии git-репозитория
  - `cli/gennady.ts` и `cli/AGENTS.md` требуют обновления для регистрации команды
  - `resolveTargets`: тестирование symlink-циклов требует осторожной настройки временной FS в тестах
  - `resolveTargets`: поведение на Windows (регистр, слеши, скрытые файлы) требует верификации
  - `InvariantCountCheck`: парсинг JSDoc-контрактов требует интеграции с DbC-парсером или собственного легковесного извлечения `@invariant`; избежать дублирования логики парсинга
  - `AnchorClassBodyCheck`: детекция тела класса через отслеживание `{}`-вложенности; краевые случаи — стрелочные функции с `{}`, деструктуризация, object literals
  - `--max-invariants`: параметр нужно зарегистрировать в `parseArgs` (`lint.cmd.ts`) и в help-сообщении `gennady.ts`
  - Интеграционные тесты `lint.cmd.test.ts` должны покрыть новые чеки в общем пайплайне
  - `--staged` + позиционные цели: запрет должен быть реализован на уровне парсинга аргументов

## Интеграция существующих проектов: общий контракт

- Поддержанные исходники: `.js/.jsx/.mjs/.cjs/.ts/.tsx/.mts/.cts`. ES exports и статические CommonJS
  assignments участвуют в inventory; динамическая неоднозначность не даёт полного reverse PASS.
  Inventory-only sweep не равен contract lint. В JS типы JSDoc не избыточны и autofix их сохраняет;
  в TypeScript прежняя проверка избыточных типов сохраняется.
- `lintConfigRoot` находит Git root для политики; сами выбранные пути остаются относительными cwd.
  `loadLintConfig` возвращает effective value и provenance, `lintLanguageGuidance` предлагает точную
  правку эффективного источника с согласованием и повторной проверкой. CLI сам config не меняет.
- Owned header-probe использует канонический parser, включая shebang/license, читает максимум
  4096 bytes на файл; неизвестность после длинного пролога означает keep, а не skip.
- `findFileLintDisable` проверяет только синтаксис; `authorizeFileLintDisable` разрешает исключение
  только через один accepted record в MODULE_DECISION_LOG владельца. Предложение записывается `sdd-log <module.spec.md> decision --payload-file .claude/tmp/exception.json`
  без `--phase`: семь полей решения `id/what/why/where/evidence/alternative/verify` плюс
  `lintExemption: {"file":"src/registry.ts","checks":["dbc","inventory"]}`, `where` равен file.
  CLI всегда ставит `pending-operator`; отдельный операторский `deviation-verdict` меняет verdict.
  Исполнитель сам не принимает исключение. Старый bare `lint-exemption`-текст не является proposal.
  Это ролевая модель без удостоверения личности: идентичный canonical JSON можно написать вручную,
  поэтому формат не доказывает авторство и не заменяет независимое review.
  Поля closed, file точный, checks из dbc/inventory. Pending/rejected/foreign/fake record не действует.
  EXEMPTED показывает проверяемую область и ID решения. Сам marker не является operator ACK.
  Header/ownership, syntax, compiler и project tests остаются обязательными; reverse inventory
  продолжает видеть существующие экспорты. Component APIs получают authorization явно от caller.
- Ошибки config указывают фактический источник, в том числе malformed нижеприоритетную секцию.
  Неверная настройка не лечится безусловным переводом комментариев или молчаливым отключением lint.

- Явный `lint --scope all` усиливает проектную `lint.scope: owned` для выбранных positional/`--spec`/`--staged` целей.
  `--scope owned` не поддерживается: CLI не ослабляет project policy. Effective scope/source выводятся явно;
  config не переписывается, при явном all не предлагается противоречащее переключение на owned.
