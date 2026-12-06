# Module: dbc-linter

<!--SECTION:SPEC_ID-->

DBC-DBC-LINTER

<!--/SECTION:SPEC_ID-->

## 1. Module Vision

Модуль линтинга: проверка покрытия кодовых сущностей DBC-контрактами, валидация контрактов через `dbc-parser`, сверка сигнатур контракта с реальным кодом, генерация ESLint-совместимого отчёта и autofix исправимых ошибок.

→ Parent scope: [../dbc.spec.md](../dbc.spec.md)

## 2. Entity Inventory (Closed-World)

_Это полный список сущностей модуля. Любое введение сущности execution-агентом помимо этого списка считается drift'ом и требует обновления spec._

| Name                        | Type         | Purpose                                                                                                                                                                                                                |
| --------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DbcAstAdapter`             | Port         | Абстракция парсинга исходного файла: извлечение экспортируемых сущностей, их членов, сигнатур и ассоциированных JSDoc-контрактов                                                                                       |
| `DbcLinter`                 | Port         | Абстракция линтинга: проверка покрытия контрактами + валидация + сверка сигнатур + autofix                                                                                                                             |
| `DbcTsAstAdapter`           | Adapter      | Реализация `DbcAstAdapter` для TypeScript через tree-sitter                                                                                                                                                            |
| `DbcRustAstAdapter`         | Adapter      | AST-lite реализация перечисления `pub`-экспортов Rust (в т.ч. многострочный `pub use`) для двусторонней сверки Entity Inventory; границы `#[cfg(test)]` снимаются по attr-item                                         |
| `DbcTsLinter`               | Adapter      | Реализация `DbcLinter` для TypeScript: pass 1–4                                                                                                                                                                        |
| `DbcParseResult`            | Value Object | Результат `DbcAstAdapter.parseFile()`: discriminated union                                                                                                                                                             |
| `DbcExportNames`            | Value Object | Имена ES-экспорта файла: `local`, `reexported`, `hasDefault`, `starReexport` — результат `DbcTsAstAdapter.parseExportNames()` (D-021)                                                                                  |
| `DbcExportedEntity`         | Value Object | Экспортируемая сущность: имя, kind, члены, контракт, сигнатура                                                                                                                                                         |
| `DbcMember`                 | Value Object | Член сущности: имя, kind, контракт, сигнатура                                                                                                                                                                          |
| `DbcSignatureInfo`          | Value Object | Сигнатура: параметры + возвращаемый тип; `implicitReturn` (нет аннотации возврата), `valueFunction` (функция в `const`)                                                                                                |
| `DbcParamInfo`              | Value Object | Параметр: имя, тип, optional, isRest                                                                                                                                                                                   |
| `DbcLintOptions`            | Value Object | Опции линтинга: `strategy?: 'full'`, `content?: string` (предварительно прочитанный контент)                                                                                                                           |
| `DbcLintReport`             | Value Object | Результат `lint()`: ошибки + `format()`                                                                                                                                                                                |
| `DbcLintFixReport`          | Value Object | Результат `lintAndFix()`: оставшиеся ошибки + `autoFixed` + `format()`                                                                                                                                                 |
| `DbcLintError`              | Value Object | Одна ошибка: file, line, col, severity, code, message                                                                                                                                                                  |
| `DbcLintIssueCode`          | Value Object | Union 10 констант кодов ошибок линтера                                                                                                                                                                                 |
| `ERR_DBC_LINT_*` ×10        | Constant     | Стабильные строковые коды ошибок линтера                                                                                                                                                                               |
| `DbcContractMatchValidator` | Service      | Сервис сверки контракта с сигнатурой: проверка param-ов, returns, порядка, избыточных типов, implements+@see redundancy                                                                                                |
| `DbcValidateContext`        | Value Object | Контекст для `validate()`: `implementsInterfaces?: string[]` (имена интерфейсов), `memberName?: string` (имя метода для @see-матчинга внутри validate())                                                               |
| `DbcRustDocLinter`          | Service      | Rust-реализация тех же DBC-правил: структурный парсер `///`-контрактов экспортируемых итемов (fn, trait-методы, `pub`-поля struct), маскирование литералов, `cfg(test)`-пропуск; `parseRustEntities` + `lintRustDocs`. |
| `bindContractParams`        | Function     | Связывает деструктурированные параметры сигнатуры с позиционными именами `@param` контракта; общая для валидатора и autofix                                                                                            |

## 3. Entity Surfaces

### `DbcAstAdapter`

- **Type:** Port
- **Purpose:** Абстракция парсинга исходного файла. Скрывает грамматику языка, движок парсинга и маппинг комментарий→узел.
- **Public Properties:** N/A
- **Public Operations:**
  - `parseFile(filePath: string, content?: string) → Promise<DbcParseResult>` — принять путь к файлу и опционально предварительно прочитанный контент. Если `content` передан — использовать его; иначе читать с диска
- **Lifecycle:** stateless; создаётся один раз, `parseFile` идемпотентен
- **Events Emitted:** N/A
- **Errors & Degradation:** Не кидает исключений. Файл не найден → `{ ok: false, error }`. Синтаксически битый → `{ ok: false, error }`.
- **Consumers:**
  - Internal: `DbcTsLinter`
  - External: N/A (v1)

### `DbcLinter`

- **Type:** Port
- **Purpose:** Абстракция линтинга: проверка покрытия кода контрактами, валидация, сверка сигнатур, отчёт, autofix.
- **Public Properties:** N/A
- **Public Operations:**
  - `lint(filePath: string, options?: DbcLintOptions) → Promise<DbcLintReport>` — проверить файл, вернуть отчёт
  - `lintAndFix(filePath: string, options?: DbcLintOptions) → Promise<DbcLintFixReport>` — проверить, autofix, вернуть остаток
- **Lifecycle:** stateless; constructor injection `(parser: DbcParser, astAdapter: DbcAstAdapter)`
- **Events Emitted:** N/A
- **Errors & Degradation:** Не кидает исключений. Все проблемы — в `errors`. Пустой/бинарный/без экспортов файл → пустой отчёт.
- **Consumers:**
  - Internal: CLI-команда `dbc lint`, `cli` scope (`lint-command`)
  - External: N/A

### `DbcTsAstAdapter`

- **Type:** Adapter
- **Purpose:** Реализация `DbcAstAdapter` для TypeScript через tree-sitter: обход AST, сбор export-сущностей, членов, сигнатур и JSDoc-контрактов. Извлекает члены из type alias с объектным литералом и различает function-typed interface property (→ interface-method).
- **Public Properties:** N/A
- **Public Operations:**
  - `parseFile(filePath: string, content?: string) → Promise<DbcParseResult>` — реализация контракта `DbcAstAdapter`. Если `content` передан — использовать его; иначе читать с диска через `readFileSync`
  - `parseExportNames(filePath: string, content?: string) → Promise<{ ok: true; names: DbcExportNames } | { ok: false; error: string }>` — имена всех форм ES-экспорта для сверки описи (D-021). Не бросает: битый или нечитаемый файл → `{ ok: false }`
- **Lifecycle:** stateless; инициализирует tree-sitter с TS-грамматикой один раз
- **Events Emitted:** N/A
- **Errors & Degradation:** Синтаксически битый файл → `{ ok: false, error }`. Файл не найден → `{ ok: false, error }`.
- **Consumers:**
  - Internal: `DbcTsLinter`
  - External: N/A

### `DbcRustAstAdapter`

- **Type:** Adapter
- **Purpose:** AST-lite реализация перечисления `pub`-экспортов Rust для двусторонней сверки Entity Inventory: `pub fn`/`pub struct`/`enum`/`trait`/`union`/`type`/`const`/`static`/`mod`, `pub use` (включая многострочные и вложенные brace-группы, aliases и `*`), с корректным снятием test-only cfg-элементов (`cfg(test)`, `cfg(all(test, …))`) и сохранением production-cfg (`feature`, `unix`, `not(test)`, `any(test, …)`); raw identifiers нормализуются к объявленным именам.
- **Public Properties:** N/A
- **Public Operations:**
  - `parseExportNames(filePath: string, content?: string) → Promise<RustExportNamesResult>` — вернуть `{ ok: true; names: DbcExportNames }` или `{ ok: false; error }`; не бросает на нечитаемом файле
- **Lifecycle:** stateless
- **Events Emitted:** N/A
- **Errors & Degradation:** нечитаемый файл → `{ ok: false, error }`. Предел AST-lite: `pub(crate)`/`r#`/макрогенерация и многострочные comma-item поля не видны; это не создаёт ложных имён, но может пропустить экспорт — forward-сверка остаётся честной (D-025).
- **Consumers:**
  - Internal: `InventorySyncCheck` (`lint --spec`/`--inventory-reverse`)
  - External: N/A

### `DbcTsLinter`

- **Type:** Adapter
- **Purpose:** Реализация `DbcLinter` для TypeScript. Pass 1: сбор сущностей. Pass 2: проверка контрактов + сверка сигнатур. Pass 3: ESLint-отчёт. Pass 4: autofix.
- **Public Properties:** N/A
- **Public Operations:**
  - `lint(filePath, options?) → Promise<DbcLintReport>` — реализация `DbcLinter.lint()`
  - `lintAndFix(filePath, options?) → Promise<DbcLintFixReport>` — реализация `DbcLinter.lintAndFix()`
- **Lifecycle:** stateless; constructor injection: `new DbcTsLinter(parser: DbcParser, astAdapter: DbcAstAdapter)`
- **Events Emitted:** N/A
- **Errors & Degradation:** Не кидает исключений. Все ошибки — в отчёте.
- **Consumers:**
  - Internal: CLI-команда `dbc lint`, `cli` scope (`lint-command`)
  - External: N/A

### `DbcContractMatchValidator`

- **Type:** Service
- **Purpose:** Сверка контракта (`DbcEntrySchema[]`) с сигнатурой кода (`DbcSignatureInfo`). Определяет несоответствия по param-ам, returns, порядку, избыточным `{type}`, implements+@see redundancy. **Реализован как экспортируемая чистая функция (не класс).**
- **Public Properties:** N/A
- **Public Operations:**
  - `validate(entries: DbcEntrySchema[], signature: DbcSignatureInfo, kind: string, context?: DbcValidateContext) → DbcLintError[]` — вернуть массив ошибок несоответствия (пустой если всё ок). `context` — опциональный контекст implements+@see (caller pre-resolves match). Без context — проверка без implements-логики.
- **Lifecycle:** stateless; pure function, не зависит от внешнего состояния
- **Events Emitted:** N/A
- **Errors & Degradation:** Не кидает исключений. Неизвестный `kind` сущности → пустой массив ошибок.
- **Consumers:**
  - Internal: `DbcTsLinter` (pass 2)
  - External: N/A

### `DbcRustDocLinter`

- **Type:** Service
- **Purpose:** Собрать экспортируемые Rust-итемы и проверить их `///`-контракты: та же матрица `@param`/`@returns`, что у TypeScript, поверх структурного парсера.
- **Public Operations:**
  - `parseRustEntities(content: string) → RustEntity[]`
  - `lintRustDocs(content: string, filePath: string) → DbcLintError[]`
- **Lifecycle:** stateless; pure functions
- **Errors & Degradation:** Не кидает исключений; `ERR_DBC_LINT_PARSE_FAILED` для непарсибельных `pub`-деклараций
- **Consumers:**
  - Internal: `RustDbcContractCheck` (CLI-LINT)
  - External: N/A

### Value Objects

| Name                 | Key Properties                                                                                                                                                                                                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DbcParseResult`     | discriminated: `{ ok: true, exported: DbcExportedEntity[] }` \| `{ ok: false, error: string }`                                                                                                                                                                                           |
| `DbcExportedEntity`  | `name: string`, `kind: string`, `members: DbcMember[]`, `contract?: { text, startLine, startCol }`, `signature: DbcSignatureInfo`, `implementsInterfaces?: string[]` (имена реализуемых интерфейсов, извлекаются AST-адаптером из `implements` clause; `[]`/`undefined` = не implements) |
| `DbcMember`          | `name: string`, `kind: string`, `contract?: { text, startLine, startCol }`, `signature: DbcSignatureInfo`                                                                                                                                                                                |
| `DbcSignatureInfo`   | `params: DbcParamInfo[]`, `returnType: string`                                                                                                                                                                                                                                           |
| `DbcParamInfo`       | `name: string`, `type: string`, `optional: boolean`, `isRest: boolean`                                                                                                                                                                                                                   |
| `DbcLintOptions`     | `strategy?: 'full'`, `content?: string`                                                                                                                                                                                                                                                  |
| `DbcLintReport`      | `errors: DbcLintError[]`, `format(): string`                                                                                                                                                                                                                                             |
| `DbcLintFixReport`   | `errors: DbcLintError[]`, `autoFixed: number`, `format(): string`                                                                                                                                                                                                                        |
| `DbcLintError`       | `file: string`, `line: number`, `col: number`, `severity: 'error'`, `code: string`, `message: string`                                                                                                                                                                                    |
| `DbcLintIssueCode`   | Union: `typeof ERR_DBC_LINT_MISSING_CONTRACT \| ... \| typeof ERR_DBC_LINT_TYPE_REDUNDANT \| typeof ERR_DBC_LINT_PARAM_OPTIONAL_MISMATCH \| typeof ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS`                                                                                           |
| `DbcValidateContext` | `implementsInterfaces?: string[]`, `hasSeeTag?: boolean`, `seeSpecifier?: string`                                                                                                                                                                                                        |

### Constants

```
ERR_DBC_LINT_MISSING_CONTRACT = 'ERR_DBC_LINT_MISSING_CONTRACT'
ERR_DBC_LINT_PARSE_FAILED     = 'ERR_DBC_LINT_PARSE_FAILED'
ERR_DBC_LINT_PARAM_MISSING    = 'ERR_DBC_LINT_PARAM_MISSING'
ERR_DBC_LINT_PARAM_EXTRA      = 'ERR_DBC_LINT_PARAM_EXTRA'
ERR_DBC_LINT_PARAM_ORDER      = 'ERR_DBC_LINT_PARAM_ORDER'
ERR_DBC_LINT_PARAM_OPTIONAL_MISMATCH = 'ERR_DBC_LINT_PARAM_OPTIONAL_MISMATCH'
ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS = 'ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS'
ERR_DBC_LINT_RETURNS_MISSING  = 'ERR_DBC_LINT_RETURNS_MISSING'
ERR_DBC_LINT_RETURNS_UNEXPECTED = 'ERR_DBC_LINT_RETURNS_UNEXPECTED'
ERR_DBC_LINT_TYPE_REDUNDANT   = 'ERR_DBC_LINT_TYPE_REDUNDANT'
```

## 4. Module Contracts (DbC)

### 4.1 Ports

#### Port: `DbcAstAdapter`

- **Purpose:** Абстракция парсинга исходного файла — сбор экспортируемых сущностей с сигнатурами и JSDoc-контрактами.
- **Consumers:**
  - Internal: `DbcTsLinter`
  - External: N/A
- **Supporting Artifacts:** `dbc-ast-adapter.types.ts`
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `contract`, `unit`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `filePath` — абсолютный или относительный путь к существующему файлу
  - `content` — опционально: предварительно прочитанный контент файла. Если передан — используется вместо чтения с диска
- Postconditions:
  - Файл существует и парсится → `{ ok: true, exported: DbcExportedEntity[] }`
  - Файл не найден или синтаксически невалиден → `{ ok: false, error: string }`
  - No throw
- Invariants:
  - `exported` содержит все экспортируемые сущности файла (без re-export)
  - Каждая сущность имеет `kind` из закрытого списка
  - `members` непуст только для class, interface, enum
  - Для сущности с JSDoc-контрактом `contract` содержит текст между `/**` и `*/`

#### Port: `DbcLinter`

- **Purpose:** Абстракция линтинга: проверка покрытия + валидация + сверка сигнатур + отчёт + autofix.
- **Consumers:**
  - Internal: CLI-команда `dbc lint`
  - External: N/A
- **Supporting Artifacts:** `dbc-linter.types.ts`
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `contract`, `unit`, `integration`
- **Deferred Runtime Scope:** Diff-стратегия, не-TS языки

**Contract (DbC):**

- Preconditions:
  - `parser: DbcParser` — валидный экземпляр парсера
  - `astAdapter: DbcAstAdapter` — валидный экземпляр адаптера
  - `filePath` — путь к существующему файлу (обязателен, используется в сообщениях об ошибках)
  - `options.content` — если передан, используется вместо чтения с диска
  - `options.strategy` ∈ `{'full'}`
- Postconditions:
  - `lint()` → `DbcLintReport` с `errors` (всегда массив, пустой при отсутствии ошибок)
  - `lintAndFix()` → `DbcLintFixReport`: файл мутирован, `autoFixed ≥ 0`, `errors` — только неисправимые
  - No throw
- Invariants:
  - Каждая ошибка имеет `severity: 'error'`
  - `format()` — ESLint-совместимый вывод
  - `autoFixed` = errors_before.length - errors_after.length
  - Порядок ошибок стабилен (сверху вниз по файлу)

### 4.2 Adapters

#### Adapter: `DbcTsAstAdapter`

- **Implements:** `DbcAstAdapter`
- **Purpose:** Парсинг TypeScript-файла через tree-sitter.
- **Supporting Artifacts:** `dbc-ts-ast-adapter.ts`
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`
- **Deferred Runtime Scope:** None

**Side Effects:**

- Инициализация tree-sitter (one-time на грамматику): `.ts`/`.mts`/`.cts` разбираются грамматикой TypeScript, `.tsx` — TSX, `.js`/`.jsx`/`.mjs`/`.cjs` — JavaScript с JSX. JavaScript не принимает TypeScript-only синтаксис; `<T>(x)` допустимо только в TypeScript вне TSX.
- Чтение файла с диска
- Логирование через `#logger`

**Извлечение сигнатуры:**

- Параметр `this: T` типизирует получатель и не является параметром времени выполнения: в `params` не попадает, `@param` для него не нужен (`@param this` — `PARAM_EXTRA`).
- Деструктурированный параметр (`{ request, xray }: Options`) попадает в `params` с исходным текстом паттерна как именем; имя для сверки выбирает `DbcContractMatchValidator` (см. ниже).
- Вызываемая сущность без аннотации типа возврата получает `implicitReturn: true`: тип выводить из тела без type checker нельзя, поэтому `@returns` необязателен и не считается лишним.
- `export const f = (a) => …` и `= function (a) {…}` с одним декларатором: сигнатура берётся из значения, `valueFunction: true`. Kind остаётся `const`.
- Строки-директивы инструментов между JSDoc и объявлением (`// eslint-disable-next-line`, `// eslint-disable-line`, `// eslint-disable`, `// eslint-enable`, `// @ts-expect-error`, `// @ts-ignore`, `// @ts-nocheck`, `// prettier-ignore`) не отрывают контракт от объявления. Любой другой `//`-комментарий по-прежнему отрывает.

#### Adapter: `DbcTsLinter`

- **Implements:** `DbcLinter`
- **Purpose:** Реализация линтера для TypeScript. Pass 1–4.
- **Supporting Artifacts:** `dbc-ts-linter.ts`
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`
- **Deferred Runtime Scope:** Diff-стратегия, не-TS языки

**Side Effects:**

- Чтение файла с диска только если `options.content` не передан
- Парсинг через `DbcAstAdapter`: если `content` передан — использовать его; иначе `DbcAstAdapter` читает файл сам
- Запись файла при autofix
- Логирование через `#logger`

**Autofix chain (приватные):**

1. `_expandToMultiline(source, signature) → string` — разворачивает pipe-формат в multi-line для вызываемых сущностей и контрактов с >3 тегами
2. `_removeRedundantInImplements(source, entry, member) → string` **(@deferred — будет реализован отдельной задачей; спецификация актуализирована, реализация через sdd-scaffold + sdd-critic + sdd-execute)** — удаляет `@param`/`@returns` в методах класса с `implements Interface` + `@see {Interface#method}` (см. BDD-сценарии в parent spec FR-24).
   - **Сигнатура:** `(source: string, entry: DbcExportedEntity, member: DbcMember) → string`
   - **Контекст:** `entry.implementsInterfaces` содержит имена интерфейсов; `member.contract.text` — JSDoc метода; функция сама парсит `@see` из контракта и сравнивает `specifier` с `entry.implementsInterfaces` и `methodName` с `member.name`. При совпадении — удаляет строки `@param`/`@returns` из `member.contract.text`.
   - **Локализация:** `source` — полный текст файла. Функция находит JSDoc-блок по `member.contract.startLine/startCol`, модифицирует его, собирает файл обратно.
   - **Data-flow:** `DbcTsLinter.lintAndFix()` (pass 4) вызывает `_removeRedundantInImplements` для каждого method-члена, у которого `entry.implementsInterfaces.length > 0` И `member.contract.text` содержит `@see`. Валидатор (`validate()`) независимо проверяет этот же condition с тем же `context` — единый detection logic, дублирование нежелательно (см. решение D-019 ниже).
3. `_removeRedundantTypes(source) → string` — удаляет избыточные `{type}` в `@param` и `@returns`
4. `_normalizeParamBrackets(source, signature) → string` — добавляет/убирает `[]` в `@param` для соответствия опциональности сигнатуры
5. `_removeExtraParams(source, signature) → string` — удаляет @param, которых нет в сигнатуре. Вложенные `@param options.request` при параметре `options` сохраняет. НЕ трогает `*/` (closing marker) — никогда не удаляется, даже при активном skipMode.
6. `_removeUnexpectedReturns(source, signature) → string` — удаляет @returns, где он не нужен: kind без возврата (кроме `const` с `valueFunction`) или явная аннотация `void`. При `implicitReturn` не удаляет. НЕ трогает `*/`.
7. `_reorderParams(source, signature) → string` — пересортировывает @param в порядке сигнатуры; вложенные `@param options.request` идут сразу за своим корнем в записанном порядке

8. `_reorderTags(source) → string` — пересортировывает теги в канонический порядок (implements → invariant → pre → param → throws → returns → post → sideEffect)
9. `_normalizeMultiLine(source) → string` — исправляет malformed формат: (a) если `/**` содержит контент на той же строке → переносит контент на новую строку, (b) если `*/` и контент на одной строке → разделяет. НЕ реконструирует блок с нуля — сохраняет исходные отступы и форматирование. Single-line не трогает. Канонические контракты (bare `/**`, bare ` */`, `* content`) проходят без изменений.

Шаги 4–7 получают сигнатуру после `bindContractParams` — те же имена деструктурированных параметров, что видит валидатор.

### 4.3 Services

#### Service: `DbcContractMatchValidator`

- **Purpose:** Чистая функция сверки `DbcEntrySchema[]` с `DbcSignatureInfo`. Не имеет зависимостей, не делает I/O.
- **Consumers:**
  - Internal: `DbcTsLinter` (pass 2)
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `contract`
- **Deferred Runtime Scope:** None

**Contract (DbC):**

- Preconditions:
  - `entries` — результат `DbcParser.parse()` (всегда массив)
  - `signature` — извлечён из AST
  - `kind` — валидный kind экспортируемой сущности
  - `context?: DbcValidateContext` — опциональный контекст implements+@see. **Caller (DbcTsLinter) pre-resolves match**: если класс имеет `implements Interface` И контракт метода содержит `@see {T#methodName}` где T ∈ implementsInterfaces И methodName === member.name → `context.hasSeeTag = true`. Без context — проверка без implements-логики.
- Postconditions:
  - Возвращает `DbcLintError[]` (пустой если контракт соответствует сигнатуре)
  - Каждая ошибка содержит `code` из `DbcLintIssueCode`
  - При `context.hasSeeTag && context.implementsInterfaces.length > 0`: `@param`/`@returns` → `ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS` (валидатор НЕ генерирует `ERR_DBC_LINT_RETURNS_UNEXPECTED` для того же @returns — приоритет у redundancy). Если `@see` не содержит валидный `{specifier}` (например, `ERR_DBC_SEE_FORMAT_INVALID`) — implements+@see redundancy не срабатывает, метод проверяется как обычный.
  - Деструктурированный параметр сверяется с `@param`, записанным на той же позиции среди `@param` верхнего уровня (`@param options`); `@param` с точным текстом паттерна (`@param [{a = 1}]`) работает как раньше. Имя, совпадающее с другим параметром сигнатуры, в псевдоним не берётся. Связывание — экспортируемая чистая функция `bindContractParams(signature, specifiers)`, ей пользуется и autofix.
  - `@param options.request` при параметре `options` описывает свойство параметра и не участвует в `PARAM_MISSING` / `PARAM_EXTRA` / `PARAM_ORDER`.
  - `implicitReturn`: ни `RETURNS_MISSING`, ни `RETURNS_UNEXPECTED`.
  - `const` с `valueFunction`: `@param` и `@returns` необязательны; если записан хотя бы один `@param`, параметры сверяются как у функции; `@returns` при явной аннотации `void` — `RETURNS_UNEXPECTED`. `@param` у `const` без функции — по-прежнему `PARAM_EXTRA`.
- Invariants:
  - Не кидает исключений
  - Не мутирует входные данные
  - Ошибки возвращаются в порядке: `PARAM_REDUNDANT_IN_IMPLEMENTS` → `PARAM_MISSING` → `PARAM_EXTRA` → `PARAM_OPTIONAL_MISMATCH` → `PARAM_ORDER` → `RETURNS_MISSING` → `RETURNS_UNEXPECTED` → `TYPE_REDUNDANT`

#### Service: `DbcRustDocLinter`

- **Purpose:** DBC-контракты Rust-итемов.
- **Consumers:**
  - Internal: `RustDbcContractCheck` (CLI-LINT)
  - External: N/A
- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`

**Contract (DbC):**

- Preconditions:
  - `content` — текст `.rs`-файла
- Postconditions:
  - Каждый экспортируемый итем (`pub fn/struct/enum/trait/type/const/static/mod`, trait-метод, `pub`-поле struct) без контракта → `ERR_DBC_LINT_MISSING_CONTRACT`
  - `@param`/`@returns`/порядок проверяются как в TypeScript; `@returns` на не-функции → `ERR_DBC_LINT_RETURNS_UNEXPECTED`
  - `#[doc(hidden)]` и `#[cfg(test)]`-итемы контракта не требуют
- Invariants:
  - Семейство кодов `ERR_DBC_LINT_*` общее с TypeScript-линтером
  - Внутренности `impl`-блоков не сканируются (отличие от TS, зафиксировано в CLI-LINT D-029)

## 5. Public Options & Policies

| Option             | Bound to                                     | Status        |
| ------------------ | -------------------------------------------- | ------------- |
| `strategy: 'full'` | `DbcLinter.lint()`, `DbcLinter.lintAndFix()` | active (v1)   |
| `content`          | `DbcLinter.lint()`, `DbcLinter.lintAndFix()` | active (v1)   |
| `strategy: 'diff'` | —                                            | deferred (v2) |

## 6. File Structure

```
services/dbc/linter/
├── dbc-linter.types.ts            # Port DbcLinter + VO + константы
├── dbc-ast-adapter.types.ts       # Port DbcAstAdapter + VO
└── implementations/
    └── ts/
        ├── dbc-ts-linter.ts       # Adapter DbcTsLinter + DbcContractMatchValidator
        ├── dbc-ts-ast-adapter.ts  # Adapter DbcTsAstAdapter
        └── __tests__/
            ├── dbc-ts-linter.test.ts
            └── fixtures/
                ├── happy/
                │   └── user.service.ts
                ├── errors/
                │   ├── missing-contract/
                │   ├── param-extra/
                │   ├── param-order/
                │   ├── returns-missing/
                │   ├── returns-unexpected/
                │   ├── type-redundant/
                │   ├── parse-failed/
                │   └── autofix-combined/
                └── edge/
                    ├── empty.ts
                    └── no-exports.ts
```

**File Mapping:**

- `dbc-linter.types.ts`: `DbcLinter`, `DbcLintReport`, `DbcLintFixReport`, `DbcLintError`, `DbcLintOptions`, `DbcLintIssueCode`, 10 × `ERR_DBC_LINT_*`
- `dbc-ast-adapter.types.ts`: `DbcAstAdapter`, `DbcParseResult`, `DbcExportedEntity`, `DbcMember`, `DbcSignatureInfo`, `DbcParamInfo`
- `dbc-ts-linter.ts`: `DbcTsLinter`, `DbcContractMatchValidator` + autofix chain (приватные)
- `dbc-ts-ast-adapter.ts`: `DbcTsAstAdapter` + tree-sitter инициализация
- `__tests__/dbc-ts-linter.test.ts`: тесты через fixture-файлы
- `__tests__/fixtures/`: по одному `.ts`-файлу на каждый тестовый случай

## 7. Module Decision Log

### D-014 — `DbcContractMatchValidator` как отдельный Service

- **Status:** active
- **Recorded:** session ModuleDecomposition, dbc, add-module dbc-linter
- **Why:** Сверка контракта с сигнатурой — чистая функция без зависимостей. Выделение в отдельный Service упрощает unit-тестирование (не нужно инстанцировать весь линтер).
- **Risk accepted:** —
- **Rejected alternatives:** Держать валидацию сигнатур внутри `DbcTsLinter` — смешивает pass 2 логику с чистой функцией, усложняет тестирование.

### D-016 — Проверка type alias (объектный литерал) и interface property (function-typed)

- **Status:** active
- **Recorded:** session Execution, dbc, DL-objprop
- **Why:** `type SimpleLogger = { debug: (m: string) => void }` — методы внутри type alias не проверялись. `interface property` с function type не проверялась. Адаптер расширен: `_extractTypeAliasMembers` (извлечение членов из object_type), `_isFunctionTypedProperty` (классификация function-typed property как interface-method). `_extractSignature` обновлён для `function_type` узлов.
- **Risk accepted:** Только type alias с объектным литералом. Mapped types, intersection types, union types — не поддерживаются (v1).
- **Rejected alternatives:** Полный парсинг всех вариантов type alias — overengineered для v1.

### D-017 — Fix `_reorderTags`: `*/` closing boundary

- **Status:** active
- **Recorded:** session Execution, dbc, DL-tags
- **Why:** `_reorderTags` обрабатывал `*/` как continuation-строку последнего тега. После сортировки `*/` уезжал в середину, а теги с order=99 выпадали за границы JSDoc — синтаксис TypeScript ломался. Исправлено: `*/` детектится до разбора тегов и добавляется последней строкой. 7 тестов покрывают edge cases (нет тегов, один тег, обратный порядок, неизвестные теги, multi-line значения).
- **Risk accepted:** —
- **Rejected alternatives:** Игнорировать — баг воспроизводился на vcs-client с тегом `@consumer` (старый формат).

### D-018 — Autofix: normalizeMultiLine + single-tag inline + always-run formatting

- **Status:** active
- **Recorded:** session Execution, dbc, DL-jsdoc-fx
- **Why:** (1) Добавлен `_normalizeMultiLine` — реконструирует любой multi-line JSDoc в канонический вид (`/**` отдельно, `*` префикс, ` */` отдельно). (2) `_inlineIfSafe` инлайнит однотеговые контракты, сохраняя исходный отступ. (3) `lintAndFix` всегда парсит и нормализует (убран ранний return при `initialCount === 0`).
- **Risk accepted:** Однотеговые контракты становятся длинными inline-строками — допустимо для v1.
- **Rejected alternatives:** Реконструкция JSDoc с нуля без сохранения отступов — теряет форматирование в IDE.
- **Risk accepted:** Многотеговые контракты с `|` разделителем становятся длинными строками — допустимо для v1.
- **Rejected alternatives:** Инлайнить многотеговые через `|` — невалидный JSDoc, ломает подсветку в IDE.

### D-019 — Data-flow `removeRedundantInImplements`: shared detection, autofix reuses validator context

- **Status:** active
- **Recorded:** session sdd-critic, dbc-linter, 2026-06-28
- **Why:** Detection logic для implements+@see должна быть единой. Валидатор (`validate()`) проверяет condition и генерирует `ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS`. Autofix-функция `_removeRedundantInImplements` **самостоятельно** определяет redundant-теги (не получает ошибки от валидатора), используя те же данные: `entry.implementsInterfaces`, `member.contract.text`, `member.name`. Это гарантирует что autofix-шаг работает даже при запуске без предварительного lint-прохода (lintAndFix вызывает оба).
- **Why autofix не получает `DbcLintError[]`:** autofix-функции не должны зависеть от результатов валидации — это позволяет запускать autofix изолированно (в тестах) и гарантирует идемпотентность (повторный autofix = no-op, даже если lint-проход был пропущен).
- **Shared data:** `DbcExportedEntity.implementsInterfaces: string[]` — единый источник для валидатора и autofix.
- **Risk accepted:** Дублирование detection-логики между `validate()` и `_removeRedundantInImplements`. Принято осознанно: autofix-функции — приватные, покрываются теми же тестовыми фикстурами. Изменение detection-логики → обновляются обе функции → тесты ловят расхождение.
- **Rejected alternatives:** Передавать `DbcLintError[]` в autofix → coupling autofix к lint-проходу, усложняет тестирование; autofix должен работать standalone.

### D-020 — Контракты существующего TypeScript-кода: `this`, деструктуризация, стрелки, неявный возврат

- **Status:** active
- **Recorded:** 2026-11-02, dbc-linter
- **Why:** В большом существующем TS-коде часть функций нельзя было описать контрактом, который пройдёт lint: `this: T` давал параметр с пустым именем, обязательный деструктурированный параметр требовал `@param {request, xray}` (имя до пробела — невозможно), функция без аннотации считалась `void` и `@returns` у неё был ошибкой, у `export const f = (a) => …` нельзя было описать `@param`, а `// eslint-disable-next-line` отрывал JSDoc. Файл с `<T>(x)` не разбирался, потому что `.ts` читался TSX-грамматикой. Исправление делает эти формы описуемыми, не ослабляя сверку там, где контракт уже записан.
- **Rejected alternatives:** выводить тип возврата из тела (`return expr` → обязательный `@returns`) — без type checker это эвристика, и она сделала бы красными уже чистые функции без аннотации; сделать `@param`/`@returns` обязательными у стрелочных `const` (kind `function`) — тоже новые ошибки во всём существующем коде; пускать в псевдоним деструктуризации любое имя без позиции — ломает обнаружение опечаток в соседних `@param`.
- **Risk accepted:** функция без аннотации может вернуть значение, а `@returns` у неё не потребуется. Явная аннотация по-прежнему включает строгую проверку.

### D-021 — Имена экспорта для сверки описи

- **Status:** active
- **Recorded:** 2026-11-02, dbc-linter
- **Why:** обратная сверка Entity Inventory брала экспорты из `parseFile`, который собирает только декларации с контрактами. `export { a }`, `export default x`, реэкспорты и второй декларатор `export const a = 1, b = 2` в реализованное не попадали. `parseExportNames` перечисляет имена каждой формы; файл `.js` разбирается TSX-грамматикой.
- **Rejected alternatives:** расширять `parseFile` — его сущности требуют контракт и сигнатуру, и новые формы дали бы ложные ошибки DbC.
- **Risk accepted:** `export *` не раскрывается — помечается `starReexport`, решение оставлено потребителю.

### D-022 — JavaScript grammar rejects TypeScript-only syntax

- **Status:** active, 2026-11-03. Уточняет grammar-часть D-021; её исходная запись сохранена.
- **Why:** TSX — надмножество JavaScript. Типизированный `export const value: number = 1` проходил `.js` lint и syntax check при принятом DbC-исключении, хотя JavaScript runtime его отвергает.
- **Decision:** JavaScript family использует настоящую JavaScript grammar с JSX; `.ts/.mts/.cts` и `.tsx` сохраняют соответствующие TypeScript grammar. `parseFile` и `parseExportNames` выбирают одну grammar по расширению. Native JavaScript dependency резолвится относительно `tree-sitter-typescript`, который явно её объявляет: hoisting не требуется.
- **Evidence:** `dbc-source-grammar.test.ts` — TypeScript-only syntax rejected in JS family, typed TS positive, JSX/CommonJS positive, accepted DbC exemption retains syntax rejection. Project compiler/tests остаются отдельными обязательствами.

### D-023 — Rust DBC-контракты

- **Status:** active
- **Recorded:** session Execution, dbc, rust-parity
- **Why:** Rust-проект (wisehub-app) не мог пройти SDD-аудит: `gennady lint` видел `.rs` только через `cargo fmt/clippy`, а `///`-контракты не проверялись. Добавлен `DbcRustDocLinter` — структурный парсер с маскированием литералов/комментариев, балансом скобок (многострочные сигнатуры, generics, raw idents), token-осознанным `cfg(test)` и явным `ERR_DBC_LINT_PARSE_FAILED`.
- **Risk accepted:** Inherent `impl`-методы не считаются контрактными сущностями в первом раунде; trait-методы и `pub`-поля struct проверяются.
- **Rejected alternatives:** Регулярки по первой строке (audit показал ложные находки и fail-open); tree-sitter Rust-грамматика (тяжёлая зависимость, структурного парсера достаточно для контрактного уровня).

### D-025 — Rust AST-lite: только точный `pub` и честные границы

- **Status:** active, 2026-12-06. Расширяет D-021 на Rust-семейство.
- **Why:** Rust-инвентарь аудита/`sdd-task` требует перечислять экспорты `.rs`. Полный tree-sitter Rust не подключён, поэтому адаптер лексический; наивная версия ломалась на rustfmt-переносах `pub use`, на `#[cfg(test)] mod tests;` (срезала остаток файла), на comma-items и `cfg(all(test, …))`.
- **Decision:** `DbcRustAstAdapter` перечисляет только точный `pub` (не `pub(crate)`/`pub(super)`), склеивает многострочные `pub use`, рекурсивно разбирает вложенные brace-группы, нормализует raw identifiers (`r#match` → `match`) и снимает ровно test-only `cfg`-item (`cfg(test)`, `cfg(all(test, …))`) без потери production-строк после него; production-cfg (`feature`, `unix`, `not(test)`, `any(test, …)`) не снимается. Пределы (макрогенерация, многострочные comma-item, cfg-атрибут, разнесённый на несколько строк) задокументированы как fail-closed по смыслу.
- **Rejected alternatives:** подключить тяжёлый Rust-парсер только ради имён — не окупается против reverse/forward-сверки; считать любой текст после `pub` экспортом — фабрикует сущности и валит легальные модули.
- **Evidence:** `services/dbc/linter/implementations/rust/__tests__/dbc-rust-ast-adapter.test.ts` — multiline/nested `pub use`, `cfg(test)`, `cfg(all(test, …))`, same-line `mod tests`, comma-item поля, production после снятия.

## 8. Inter-Module Dependencies

- **Depends on:** [`dbc-parser`](../dbc-parser/dbc-parser.spec.md) — `DbcParser`, `DbcSchema`, `DbcEntrySchema`, `DbcDbcEntryIssue`, `DbcIssueCode`, константы `ERR_DBC_*`
- **Scope Reference (cross-scope):** None
- **Provides to:** N/A (других модулей в скоупе кроме dbc-parser нет); cross-scope: `cli` scope (`lint-command`)

```mermaid
graph TD
    dbc-linter --> dbc-parser
```

## 9. Handoff to Task Scaffolding

- **Implementation files to be created:** все файлы новые:
  - `services/dbc/linter/dbc-linter.types.ts`
  - `services/dbc/linter/dbc-ast-adapter.types.ts`
  - `services/dbc/linter/implementations/ts/dbc-ts-linter.ts`
  - `services/dbc/linter/implementations/ts/dbc-ts-ast-adapter.ts`
- **Test files to be created:**
  - `services/dbc/linter/implementations/ts/__tests__/dbc-ts-linter.test.ts`
  - `services/dbc/linter/implementations/ts/__tests__/fixtures/` — 10+ fixture-файлов
- **Stack dependencies:**
  - Language: `TypeScript` (resolves to `ai/directives/coding/typescript-rules.xml`)
  - Test framework: `node:test` (resolves to `ai/directives/testing/node-test.xml`)
  - Runtime: `tree-sitter`, `tree-sitter-typescript`
- **Module Rules Additions:** None (scope-wide baseline достаточен)

- **Open risks & validation needs:**
  - `tree-sitter` + Vite: нативные биндинги должны быть помечены как external в `vite.config.ts`
  - Связь комментарий→узел через позицию — эвристика, требует fixture-покрытия включая случай «комментарий → export → узел»
  - `DbcContractMatchValidator` — отдельный Service, должен тестироваться независимо от `DbcTsLinter`

- **Обязательная матрица покрытия тестами (каждый пункт = fixture-файл):**

  **A. Happy path (контракты валидны, ошибок нет):**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | A1 | `happy/const.ts` | `export const` с валидным контрактом |
  | A2 | `happy/function.ts` | `export function` с полным контрактом (@param + @returns) |
  | A3 | `happy/function-void.ts` | `export function` возвращает void, без @returns |
  | A4 | `happy/class.ts` | `export class` с контрактом, все члены (field, method, getter, setter, constructor) покрыты |
  | A5 | `happy/interface.ts` | `export interface` с контрактом, все члены (property, method) покрыты |
  | A6 | `happy/type.ts` | `export type` с контрактом |
  | A7 | `happy/enum.ts` | `export enum` с контрактом, все члены покрыты |
  | A8 | `happy/export-default.ts` | именованный `export default function/class` с контрактом |
  | A8b | `happy/export-default-anon-fn.ts`, `happy/export-default-arrow.ts`, `happy/export-default-anon-class.ts` | АНОНИМНЫЙ `export default function/arrow/class` с контрактом — тоже контракт-сущность |
  | A8c | `happy/export-default-expr.ts` | `export default <expr>` (object/call/identifier/literal) — module wiring, контракт НЕ нужен |
  | A9 | `happy/comment-before-export.ts` | Комментарий перед `export` (не перед сущностью) — должен найтись |
  | A10 | `happy/multi-export.ts` | Файл с несколькими экспортами, все покрыты |

  **B. ERR_DBC_LINT_MISSING_CONTRACT — сущность без контракта:**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | B1 | `missing-contract/const.ts` | `export const` без контракта |
  | B2 | `missing-contract/function.ts` | `export function` без контракта |
  | B3 | `missing-contract/class.ts` | `export class` без контракта |
  | B4 | `missing-contract/interface.ts` | `export interface` без контракта |
  | B5 | `missing-contract/type.ts` | `export type` без контракта |
  | B6 | `missing-contract/enum.ts` | `export enum` без контракта |
  | B7 | `missing-contract/export-default.ts` | именованный `export default function` без контракта |
  | B7b | `missing-contract/export-default-anon-fn.ts`, `…-arrow.ts`, `…-anon-class.ts` | АНОНИМНЫЙ `export default function/arrow/class` без контракта — контракт обязателен (правило: function/arrow/class — контракт-поверхность даже без имени; чистое выражение — нет) |
  | B8 | `missing-contract/member-field.ts` | class: поле без контракта |
  | B9 | `missing-contract/member-method.ts` | class: метод без контракта |
  | B10 | `missing-contract/member-getter.ts` | class: геттер без контракта |
  | B11 | `missing-contract/member-setter.ts` | class: сеттер без контракта |
  | B12 | `missing-contract/member-constructor.ts` | class: конструктор без контракта |
  | B13 | `missing-contract/member-interface-property.ts` | interface: свойство без контракта |
  | B14 | `missing-contract/member-interface-method.ts` | interface: метод без контракта |
  | B15 | `missing-contract/member-enum.ts` | enum: член без контракта |
  | B16 | `missing-contract/class-all-members.ts` | class: все члены без контрактов (5 ошибок) |

  **C. ERR_DBC_LINT_PARSE_FAILED — синтаксически битый файл:**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | C1 | `parse-failed/syntax-error.ts` | Файл с синтаксической ошибкой (невалидный TS) |
  | C2 | `parse-failed/binary-or-empty.ts` | Пустой файл или бинарный контент |

  **D. ERR_DBC_LINT_PARAM_MISSING — параметр есть в сигнатуре, нет в контракте:**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | D1 | `param-missing/function-single.ts` | Функция с 1 параметром, контракт без @param |
  | D2 | `param-missing/function-multiple.ts` | Функция с 3 параметрами, контракт с 1 @param (2 missing) |
  | D3 | `param-missing/function-all.ts` | Функция с параметрами, контракт без @param вообще |
  | D4 | `param-missing/method.ts` | Метод класса с параметрами, без @param |
  | D5 | `param-missing/constructor.ts` | Конструктор с параметрами, без @param |

  **E. ERR_DBC_LINT_PARAM_EXTRA — @param в контракте, нет в сигнатуре (autofix):**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | E1 | `param-extra/single.ts` | Сигнатура без параметров, контракт с 1 лишним @param |
  | E2 | `param-extra/multiple.ts` | Сигнатура: 2 параметра, контракт: 4 @param (2 лишних) |
  | E3 | `param-extra/renamed.ts` | Сигнатура: `x`, контракт: @param y (по факту y — лишний) |
  | E4 | `param-extra/autofix.ts` | После autofix лишние @param удалены |

  **F. ERR_DBC_LINT_PARAM_ORDER — порядок @param не совпадает с сигнатурой (autofix):**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | F1 | `param-order/reversed.ts` | Сигнатура a, b, c при обратном порядке @param c, b, a |
  | F2 | `param-order/partial.ts` | Порядок нарушен частично (2 из 3 не на месте) |
  | F3 | `param-order/autofix.ts` | После autofix порядок исправлен |

  **G. ERR_DBC_LINT_RETURNS_MISSING — не-void без @returns:**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | G1 | `returns-missing/function.ts` | Функция возвращает string, контракт без @returns |
  | G2 | `returns-missing/method.ts` | Метод возвращает объект, контракт без @returns |
  | G3 | `returns-missing/getter.ts` | Геттер без @returns |

  **H. ERR_DBC_LINT_RETURNS_UNEXPECTED — @returns где не нужен (autofix):**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | H1 | `returns-unexpected/function-void.ts` | void-функция с @returns |
  | H2 | `returns-unexpected/constructor.ts` | Конструктор с @returns |
  | H3 | `returns-unexpected/setter.ts` | Сеттер с @returns |
  | H4 | `returns-unexpected/field.ts` | Поле с @returns |
  | H5 | `returns-unexpected/const.ts` | const с @returns |
  | H6 | `returns-unexpected/autofix.ts` | После autofix @returns удалены |

  **I. ERR_DBC_LINT_TYPE_REDUNDANT — {type} в @param / @returns (autofix):**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | I1 | `type-redundant/param.ts` | `@param {string} x` — {string} лишнее |
  | I2 | `type-redundant/returns.ts` | `@returns {User}` — {User} лишнее |
  | I3 | `type-redundant/multiple.ts` | Несколько @param с {type} |
  | I4 | `type-redundant/autofix.ts` | После autofix {type} удалены |

  **J. Ошибки парсера (транслируются из DbcParser):**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | J1 | `parser-order.ts` | ERR_DBC_ORDER: теги не в каноническом порядке (autofix) |
  | J2 | `parser-purpose-conflict.ts` | ERR_DBC_PURPOSE_CONFLICT: @purpose + @see |
  | J3 | `parser-param-name-missing.ts` | ERR_DBC_PARAM_NAME_MISSING: @param без имени |
  | J4 | `parser-see-format-invalid.ts` | ERR_DBC_SEE_FORMAT_INVALID: @see без {specifier} |

  **K. Autofix — комбинированные случаи:**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | K1 | `autofix-combined/all-fixable.ts` | Все autofix-абельные ошибки в одном файле → после autofix только неисправимые |
  | K2 | `autofix-combined/multi-line-to-inline.ts` | Multi-line контракт с 2+ тегами → остаётся multi-line (однотеговое правило) |
  | K3 | `autofix-combined/multi-line-cannot-inline.ts` | Multi-line контракт с конфликтами → НЕ сжат (dry-run показал новые ошибки) |
  | K4 | `autofix-combined/order-tags.ts` | ERR_DBC_ORDER + ERR_DBC_LINT_PARAM_ORDER одновременно |
  | K5 | `autofix-combined/malformed-multi-line.ts` | Multi-line контракт с `*/` на одной строке с последним тегом → нормализован: `*/` на отдельной строке |
  | K6 | `autofix-combined/malformed-opening.ts` | Multi-line контракт с `/** @tag content` на первой строке → нормализован: `/**` и контент разделены |
  | K7 | `autofix-combined/indented-multi-tag.ts` | Индентированные контракты (class methods): canonical остаётся без изменений, malformed closing нормализуется с сохранением отступов, single-tag инлайнится с отступом |

  **L. Edge cases:**
  | # | Fixture | Что проверяется |
  |---|---------|-----------------|
  | L1 | `edge/empty-file.ts` | Пустой файл → пустой отчёт, без ошибок |
  | L2 | `edge/no-exports.ts` | Файл с кодом, но без export → пустой отчёт |
  | L3 | `edge/re-export.ts` | `export { x } from './other'` → пропустить, не ошибка |
  | L4 | `edge/all-exports.ts` | `export * from './other'` → пропустить |
  | L5 | `edge/private-class.ts` | Класс с private полями/методами → все должны быть покрыты |
  | L6 | `edge/nested-class.ts` | Класс внутри класса — члены внешнего покрыты, внутренний класс — отдельная сущность |
  | L7 | `edge/decorators.ts` | Файл с декораторами — не должен падать |
  | L8 | `edge/optional-param.ts` | `x?: string` → @param [x] |
  | L8a | `edge/default-param.ts` | `x: string = "default"` → @param [x] |
  | L9 | `edge/rest-param.ts` | `...args: string[]` → @param ...args |
  | L10 | `edge/comment-style.ts` | Комментарий с пробелами/звёздочками разного форматирования внутри /\*\* \*/ |

  **M. DbcContractMatchValidator (unit-тесты, без файлов):**
  | # | Тест | Что проверяется |
  |---|------|-----------------|
  | M1 | Все параметры совпадают | Пустой массив ошибок |
  | M2 | Параметр отсутствует | `ERR_DBC_LINT_PARAM_MISSING` |
  | M3 | Лишний @param | `ERR_DBC_LINT_PARAM_EXTRA` |
  | M4 | Порядок нарушен | `ERR_DBC_LINT_PARAM_ORDER` |
  | M5 | Не-void без @returns | `ERR_DBC_LINT_RETURNS_MISSING` |
  | M6 | Void с @returns | `ERR_DBC_LINT_RETURNS_UNEXPECTED` |
  | M7 | Конструктор с @returns | `ERR_DBC_LINT_RETURNS_UNEXPECTED` |
  | M8 | Геттер без @returns | `ERR_DBC_LINT_RETURNS_MISSING` |
  | M9 | Setter с @returns | `ERR_DBC_LINT_RETURNS_UNEXPECTED` |
  | M10 | Поле с @param | `ERR_DBC_LINT_PARAM_EXTRA` |
  | M11 | Поле с @returns | `ERR_DBC_LINT_RETURNS_UNEXPECTED` |
  | M12 | Const с @param | `ERR_DBC_LINT_PARAM_EXTRA` |
  | M13 | {type} в @param | `ERR_DBC_LINT_TYPE_REDUNDANT` |
  | M14 | {type} в @returns | `ERR_DBC_LINT_TYPE_REDUNDANT` |
  | M15 | Optional параметр: `x?` ↔ `@param [x]` | Нет ошибок |
  | M16 | Rest параметр: `...args` ↔ `@param ...args` | Нет ошибок |
  | M17 | Неизвестный kind сущности | Пустой массив ошибок (не падает) |
  | M18 | Optional param без скобок: `x?` + `@param x` | `ERR_DBC_LINT_PARAM_OPTIONAL_MISMATCH` |
  | M19 | Required param со скобками: `x` + `@param [x]` | `ERR_DBC_LINT_PARAM_OPTIONAL_MISMATCH` |
  | M20 | Default-value param с `[x]`: `x = default` + `@param [x]` | Нет ошибок |

  **K. Autofix combined (continued):**
  | # | Тест | Что проверяется |
  |---|------|-----------------|
  | K7 | `autofix-combined/bracket-mismatch.ts` | Autofix добавляет `[brackets]` для default-value param |

  **S. Snapshot tests (byte-level comparison, 20 fixtures с идемпотентностью):**
  | # | Fixture | Формат |
  |---|---------|--------|
  | S1 | content-on-opening | `/**` + контент → multi-line |
  | S2 | content-on-closing | контент + `*/` → `*/` отдельно |
  | S3 | no-star-prefix | строки без `* ` → `* ` |
  | S4 | mixed-star-prefix | часть строк с `*`, часть без |
  | S5 | indented-method | класс с 2-пробельным отступом |
  | S6 | pipe-function | pipe → multi-line (функция) |
  | S7 | pipe-four-tags | pipe >3 тегов → multi-line |
  | S8 | pipe-const-stays | pipe ≤3 тегов → без изменений |
  | S9 | extra-spaces | лишние пробелы в JSDoc |
  | S10 | malformed-closing | `*/` на строке с тегом |
  | S11 | crlf-endings | `\r\n` (CRLF) |
  | S12 | bom-header | UTF-8 BOM |
  | S13 | tab-indent | табуляция |
  | S14 | mixed-tabs-spaces | табы + пробелы |
  | S15 | destructured-param | `@param props.a` |
  | S16 | rest-param | `@param ...args` |
  | S17 | property-only-purpose | только `@purpose` |
  | S18 | empty-jsdoc | пустой `/** */` |
  | S19 | multiple-blocks | 2 функции в файле |
  | S20 | trailing-spaces | пробелы в конце строк |

  **N. ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS (@deferred — включается в отдельную TSK для `removeRedundantInImplements`):**

  | #   | Fixture                                           | Что проверяется                                                                                                                                                                                                                                       |
  | --- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
  | N1  | `implements-see/happy.ts`                         | `class Impl implements Agent`, method с `@see {Agent#scan}`, `@param x`, `@returns` → оба `ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS` (2 ошибки). Autofix: удалены `@param x` и `@returns`, остальные теги сохранены                                 |
  | N2  | `implements-see/no-see.ts`                        | `class Impl implements Agent`, method без `@see` → обычный method, ошибок `ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS` нет                                                                                                                            |
  | N3  | `implements-see/see-no-implements.ts`             | `class Helper` (без implements), method с `@see {Agent#scan}` → обычный method, ошибок нет                                                                                                                                                            |
  | N4  | `implements-see/see-wrong-interface.ts`           | `class Impl implements Agent`, method `scan` с `@see {Other#scan}` → `Other` не в implements → обычный method, ошибок нет                                                                                                                             |
  | N5  | `implements-see/see-wrong-method.ts`              | `class Impl implements Agent`, method `scan` с `@see {Agent#otherMethod}` → methodName не совпадает → обычный method, ошибок нет                                                                                                                      |
  | N6  | `implements-see/only-param-redundant.ts`          | `class Impl implements Agent`, void-method `getInfo` с `@see {Agent#getInfo}`, `@param id` → 1 ошибка `ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS`, @returns отсутствует — без ошибки                                                                 |
  | N7  | `implements-see/multiple-params.ts`               | `class Impl implements Agent`, method с `@see {Agent#scan}`, `@param x`, `@param y`, `@returns` → 3 ошибки. Autofix: удалены все три тега                                                                                                             |
  | N8  | `implements-see/autofix.ts`                       | `class Impl implements Agent`, method с `@see {Agent#scan}`, `@param x`, `@returns`. Autofix удаляет оба тега, сохраняя `@see` и прочие теги на месте. `format()` содержит 2 исправленные ошибки с кодом `ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS` |
  | N9  | `implements-see/autofix-idempotent.ts`            | Повторный autofix после N8: ошибок нет, файл не изменился (идемпотентность)                                                                                                                                                                           |
  | N10 | `implements-see/extends-not-redundant.ts`         | `class Child extends Base`, method с `@see {Base#calculate}`, `@param x`, `@returns` → extends ≠ implements, НЕ redundant. Проверяется как обычный method                                                                                             |
  | N11 | `implements-see/override-not-redundant.ts`        | `class Child extends Base`, method с ключевым словом `override`, `@see {Base#calculate}`, изменённая сигнатура (добавлен параметр) → НЕ redundant, свой контракт                                                                                      |
  | N12 | `implements-see/extends-and-implements.ts`        | `class Impl extends Base implements Agent`, method с `@see {Agent#scan}` → implements срабатывает, несмотря на extends. `@param x` → redundant                                                                                                        |
  | N13 | `implements-see/see-on-extends-not-implements.ts` | `class Impl extends Base implements Agent`, method с `@see {Base#scan}` → Base не в implements, НЕ redundant. Обычный method                                                                                                                          |
  | N14 | `implements-see/multiple-implements.ts`           | `class Impl implements Agent, Stoppable`, method с `@see {Agent#scan}` → Agent в списке implements, redundant                                                                                                                                         |
  | N15 | `implements-see/extends-no-see.ts`                | `class Child extends Base`, method с контрактом `@param x                                                                                                                                                                                             | @returns r` (без @see) → обычный method, implementsInterfaces пуст |
  | N16 | `implements-see/autofix-preserves-purpose.ts`     | `class Impl implements Agent`, method с `@see {Agent#scan}`, `@purpose Сканирует`, `@param x`, `@returns r` → autofix удаляет @param/@returns, сохраняет @purpose                                                                                     |
  | N17 | `implements-see/priority-returns-only.ts`         | `class Impl implements Agent`, method с `@see {Agent#scan}`, только `@returns result` (без @param) → 1 ошибка `ERR_DBC_LINT_PARAM_REDUNDANT_IN_IMPLEMENTS`. `ERR_DBC_LINT_RETURNS_UNEXPECTED` НЕ генерируется (приоритет у redundancy)                |

  **Итого: 10 happy + 16 missing-contract + 2 parse-failed + 5 param-missing + 4 param-extra + 3 param-order + 3 returns-missing + 6 returns-unexpected + 4 type-redundant + 4 parser-errors + 8 autofix-combined + 11 edge + 20 unit-validator + 20 snapshots + 17 implements-redundant (@deferred) = 133 тестовых случая.**

### Смешанные JS/TS исходники

Контрактный adapter читает JS/TS family; статические CommonJS callable assignments являются
контрактной поверхностью, включая unparenthesized arrow argument. CommonJS object exports
учитываются по статическим именам; динамические/nested writes явно оставляют inventory неполным.
Типы JSDoc полезны в JavaScript: lint/autofix сохраняют их. В TypeScript правило redundant types
сохраняется. Это extraction capability, не замена синтаксическим/типовым проверкам проекта.
