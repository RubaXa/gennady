# Module: `sdd-task`

<!--SECTION:SPEC_ID-->

CLI-SDD-TASK

<!--/SECTION:SPEC_ID-->

<!--SECTION:OVERVIEW-->

## Обзор

Карта сохраняет V1 tickets как read-only migration context и помечает их migration-blocked;
они не входят в pickable. Phase/task dispatch требует V2 owning scope, включая anchored V1
intermediate tickets. Уже мигрированный V2 scope остаётся доступным в mixed repository.
Исторические `ai/flow-sim`, `ai/flow-eval` и `migration` paths не являются live corpus или
execution authority даже при прямом path-аргументе; read-only inspection сохраняется.

```mermaid
flowchart LR
  Contract[Контракт] --> Implementation[Реализация]
  Implementation --> Verification[Проверка]
```

_Обзор пути от контракта к реализации и проверке._

<!--/SECTION:OVERVIEW-->

**Module:** sdd-task · **Parent scope:** [cli](../cli.spec.md) · **Task:** bootstrap — SDD v2 tooling (без тикета; см. ai/sdd-v2-plan.md (удалён))

<!--SECTION:MODULE_VISION-->

## 1. Module Vision

SC3: dispatch проверяет общую declaration-backed карту выбранной фазы на стадии `preflight`.
Отсутствующий новый заголовок допускается как pending, но чужое/снятое владение и небезопасный путь
блокируют выдачу контекста. Существующий tracked `Deleted File` текущей фазы доступен worker для
удаления; отсутствие обязательно перед Verify, а удаления prerequisites уже должны быть выполнены.
Manifest включает существующие точные delete-targets; остальные write/command/rule границы не меняются.

Планировочная поверхность тикета для оркестратора `execute`. `sdd-task <ticket-path|Task-ID>` извлекает ТОЛЬКО планировочные секции (Meta + Phases Overview + тело каждой фазы + Verification), машинно поверхностит `[BLOCKERS]` и `[DEVIATIONS]` (`pending-operator` из ticket-local Decision Log) и собирает per-phase read-manifest (`AX_READ_PER_MANIFEST`): что фаза читает (rules / specs / ticket-секции / target-файлы / gates) и **что НЕ читает**. В `--phase` этот manifest становится lifecycle-aware: существующие targets остаются в `READ files`, а отсутствующие exact repo-local targets отделяются в `CREATE files`. Аргумент — путь ИЛИ голый Task-ID (резолвится сканом по Meta, `AX_TASK_RESOLUTION`, D-TK006). Оркестратор читает этот вывод вместо всего тикета и не лезет в тела фаз, BDD, спеки, код. **Без Task-ID** `sdd-task` отдаёт **карту исполнения** — детерминированный pickable-набор + заблокированные + строка `root:`. При `EXECUTION_READY=yes` pickable совпадает с graph-ready (`pickableTasks`); при `no` он включает dependency-ready exact active owners из `GATE_QUEUE` и graph-ready тикеты с project-authored selector именно первой незавершённой фазы (D-TK019/D-TK023). Последние явно помечаются `PROJECT_SELECTOR_QUEUE`: это отдельная маршрутизация, не Verify PASS и не разрешение пропустить выбранные фазовые проверки. Карта печатает все `GATE_QUEUE_DIAG`, включая отсутствующий/неоднозначный owner и неполный Bootstrap contract. Парсеры тикета вынесены в `shared/sdd/ticket.ts` (переиспользует `sdd-check`).

Target dispatch дополнительно строит open-vocabulary `PhaseFacts`, до agent work разрешает и
замораживает exact `RuleSnapshot` (prompt bodies + digest), затем печатает одну существующую SDD
facade invocation: `npx gennady sdd-verify --task <ticket> --phase <PhaseID>`. Agent не выбирает
individual gates. Facade повторно проверяет selector/scope, вызывает universal SDD-agnostic Verify
engine и владеет SDD journal/receipt sinks; standalone `gennady verify` task flags не принимает.

По D-21/B2-13 V2 cross-spec dependency считается graph-ready только после валидной текущей групповой audit-квитанции владеющей спеки. Та же зависимость в V1 остаётся status-only до самомиграции; same-spec dependency не требует групповой квитанции между тикетами одной группы.

`--group-scope <Task-ID>` выдаёт готовый review-context всей sibling-группы (ровно тикеты одного
owning spec, а не все тикеты его каталога), а
`--task-scope <Task-ID>` — те же поля для одного тикета: `spec`, tickets, bounded `files`,
`contract-anchors`, source-only `lint-files`, `code-roots`, `inventory-files` (существующие lint-цели
и JS-источники из File Mapping owning spec — файлы модуля для обратной сверки описи, D-TK024), git provenance, Handoff artifacts и
`coverage-gates`. Блок `coverage-gates:` переносит по одной структурной политике на тикет прямо из
§Verification: `required — <verbatim command>`, `not-applicable — <reason>`, `legacy-unset` либо
`INVALID`. Инструмент не выводит применимость из kind/path/extension, не придумывает платформу,
`testcov`, файлы или default threshold и не смешивает тикеты. Audit исполняет только required-команды
verbatim; N/A и grandfathered legacy пропускает, INVALID блокирует до scaffold/reconcile.
Перед выдачей контекста команда атомарно читает весь v2 ticket corpus, валидирует exact
repo-relative Target/Deleted/Handoff paths и получает git evidence без shell. В `--phase` обычный
отсутствующий repo-local Target резервируется как `CREATE files`, но не попадает в `READ files`;
group/task review и verifier остаются fail-closed и требуют созданный Target. Unborn HEAD — явный
fallback к declared files; любой другой git/corpus/path failure блокирует контекст, а не становится
пустым списком. Отсутствующий `Deleted Files` допустим только как tombstone с HEAD-базисом.

`--audit-group <ticket>` печатает `audit: due` только когда все тикеты группы `[x] DONE` и на owning spec нет валидной текущей audit-квитанции; при наличии квитанции печатает `audit: recorded (<verdict>)` / `review: recorded (<verdict>)` (включая `PASS_RISK`, audit `PASS [tool-gap: <id>]` и `reopened-Round-N`), а `review: due` — только если валидной текущей review-квитанции ещё нет. Квитанции перепроверяются тем же re-derivation, что и `sdd-check`: `FAIL`/произвольный текст или устаревшая подпись квитанцией не считаются и дают `due`.

**Key properties:**

- Planning-only — Meta, Phases Overview, gates, и per-phase manifest; никогда не тела фаз/код
- Manifest-per-phase — full plan сохраняет rules + specs + ticket sections + declared targets; `--phase` разделяет существующие targets в `READ files` и отсутствующие exact repo-local targets в `CREATE files`, сохраняя DO-NOT-READ
- Gate-matching — каждой фазе сопоставляются gate, чей `Required by` пересекается с rule-id фазы (basename без `.xml`)
- Fail-closed Verification — a missing section/table or malformed/non-three-column table rejects task, `--phase`, `--group-scope`, and `--task-scope` before emitting any worker/reviewer context; a command code span is unwrapped to its exact runtime bytes
- Fail-closed review evidence — `../`, absolute paths, globs, missing Target/Handoff files and canonical symlink escapes are rejected in review/verification; dispatch permits only an ordinary absent exact repo-local Target as `CREATE`; corrupt git and unreadable/malformed v2 ticket members never become an empty clean scope

**Invariants:**

- Active blocker guidance classifies the cause before escalation: recoverable technical failures
  permit investigation and repair within the current targets/authority, followed by recorded
  resolution and a fresh check. Product-goal conflict or unavailable external authority requires
  a concrete operator decision. A hint never expands write scope, invents a retry budget or permits
  dependent execution while its blocker remains active.
- Тело каждой фазы извлекается отдельной секцией `PHASE_P<n>` — не общим чтением
- Ticket/phase output includes `REPLAN_BASE: sha256:...` of exact observed ticket bytes for an
  orchestrator's bounded `sdd-log replan` request. This is a stale-read precondition, not approval,
  a hidden session checkpoint or permission to reuse an old phase dispatch after a plan change.
- exit `0` поверхность · `1` файл · `2` не тикет (нет Meta) · `4` нет пути
<!--/SECTION:MODULE_VISION-->

<!--SECTION:MODULE_USAGE_EXAMPLE-->

## 2. Module Usage Example

```bash
$ npx gennady sdd-task specs/cli/core/core.task-foo.md
[sdd-task] cli-foo — [ ] TODO
Purpose: Build foo
Scope/Module: cli / core
Dependencies: none
Spec References:
  - Contract: FooPort (specs/cli/core/core.spec.md#fooport)

Phases Overview:
  P1 impl  deps=—  status=[ ]

Per-phase read-manifest (AX_READ_PER_MANIFEST):

▸ P1 — impl  [ ]
  objective:   implement foo
  READ rules:  ai/directives/coding/typescript-rules.xml
  READ specs:  specs/cli/core/core.spec.md#fooport
  READ ticket: PHASE_P1, BDD, VERIFICATION
  READ files:  src/foo.ts
  gates:       npm run type-check
  inputs:      none
  RELATED READS: exact project files/sections only for a concrete unresolved import, caller, assertion, diagnostic or spec reference; report path + gap in Handoff decisions; no operator approval needed.
  DO NOT READ: unrelated repository areas · secrets · paths resolving outside checkout · protected tool internals; related reads never expand WRITE/DELETE, selected rules or Verify scope.

Gates (all):
  npm run type-check  ← typescript-rules
```

<!--/SECTION:MODULE_USAGE_EXAMPLE-->

<!--SECTION:ENTITY_INVENTORY-->

## 3. Entity Inventory (Closed-World)

| Name                                                                                                            | Type         | Purpose                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run`                                                                                                           | Command      | Точка входа CLI: извлечение планировочных секций, сборка, формат (или `--phase`)                                                                                                             |
| `formatPlan`                                                                                                    | Utility      | Рендер планировочной поверхности + per-phase manifest + DO-NOT-READ                                                                                                                          |
| `formatPhase`                                                                                                   | Utility      | Рендер одной фазы: resolved Verify selector/source, one canonical invocation, exit, READ/CREATE manifest, `[HANDOFF]`                                                                        |
| `gateHint`                                                                                                      | Utility      | Однострочник «как удовлетворить» для gate-команды, по ключевому слову                                                                                                                        |
| `phaseNotFound`                                                                                                 | Utility      | Билдер диагностики: неизвестный `--phase`, exit 2                                                                                                                                            |
| `ruleId`                                                                                                        | Utility      | rule-link → rule-id (basename без `.xml`) для матчинга gate                                                                                                                                  |
| `parseMetaInfo`                                                                                                 | Utility      | (`shared/sdd/ticket`) Meta → taskId/status/purpose/scope/module/deps/specRefs                                                                                                                |
| `parsePhasesOverview`                                                                                           | Utility      | (`shared/sdd/ticket`) таблица фаз → `PhaseOverview[]`                                                                                                                                        |
| `parsePhaseDetail`                                                                                              | Utility      | (`shared/sdd/ticket`) тело фазы → objective/rules/specRefs/targetFiles/deletedFiles/inputs/exit                                                                                              |
| `parseVerificationTable`                                                                                        | Utility      | (`shared/sdd/ticket`) strict 3-cell таблица gate → gates или teaching issues                                                                                                                 |
| `parseTicketCoveragePolicy`                                                                                     | Utility      | (`shared/sdd/ticket`) структурная coverage policy → required command / N/A reason / legacy / invalid                                                                                         |
| `parsePhaseHandoffs`                                                                                            | Utility      | (`shared/sdd/check`) EXECUTION_LOG → phase id → дословная `**Handoff →**`-строка                                                                                                             |
| `collectTicketCorpus`                                                                                           | Utility      | Полный typed snapshot тикетов + exact bytes; любой unreadable/symlinked member возвращает failure вместо частичного graph/map                                                                |
| `resolveTicketArg`                                                                                              | Utility      | Аргумент → содержимое: безопасный путь либо (похож на ID) полный fail-closed скан по Meta Task-ID (D-TK006/D-TK016)                                                                          |
| `collectGroupRefs` / `boundGroupChangedFiles`                                                                   | Utility      | Exact-owning-spec группа + git-изменения, атрибутируемые только этой группе (D-TK013)                                                                                                        |
| `validateTicketReviewPaths` / `validateTicketTargetClaims`                                                      | Utility      | Exact repo-contained Target/Deleted/Handoff evidence; dispatch-only classification of ordinary absent Targets as CREATE (D-TK014/D-TK018)                                                    |
| `withResolutionLine`                                                                                            | Utility      | Добавляет строку резолва `[sdd-task] <id> → <path>` к успешному outcome, когда аргумент был ID                                                                                               |
| `looksLikeTaskId`                                                                                               | Utility      | (`shared/sdd/task-id`) грамматика `<ACR>-<slug>` без проверки длины — есть ли смысл резолвить как ID                                                                                         |
| `queuedInfraGateTicketIds`                                                                                      | Utility      | (`shared/sdd/gate-queue`) missing gate → exact Bootstrap Requirement/ticket/phase owner; zero/ambiguous mapping fails closed                                                                 |
| `GateQueueDiagnostic`                                                                                           | Value Object | (`shared/sdd/gate-queue`) advisory portal/ticket diagnostics plus fail-closed `gate-contract-missing`, `gate-owner-missing`, `gate-owner-ambiguous`; готовое `message` для `GATE_QUEUE_DIAG` |
| `badInvocation` / `fileError` / `notATicket` / `unknownIdError` / `ambiguousIdError` / `verificationTableError` | Utility      | Билдеры диагностик, включая fail-before-context malformed Verification                                                                                                                       |
| `MetaInfo` / `SpecRef` / `PhaseOverview` / `PhaseDetail` / `Gate`                                               | Value Object | Структуры тикета (`shared/sdd/ticket`)                                                                                                                                                       |
| `TicketCoveragePolicy` / `CoverageGate`                                                                         | Value Object | Пер-тикет политика покрытия и её task-scoped транспорт без реконструкции                                                                                                                     |
| `resolveProjectSddVerifySelector`                                                                               | Service      | Composed zero-YAML/project mapping from open SDD kind to a selector declared by scope-participating presets                                                                                  |
| `TaskOutcome`                                                                                                   | Type         | `{ok:true,text}` либо `{ok:false,code,exitCode,message}`                                                                                                                                     |

<!--/SECTION:ENTITY_INVENTORY-->

<!--SECTION:MODULE_CONTRACTS-->

## 4. Module Contracts (DbC)

<details><summary>Подробности</summary>

### 4.1 Planning Surface

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `e2e`

**Contract (DbC):**

- Preconditions:
  - `<ticket-path>` задан и читается; есть секция `META`
- Postconditions:
  - Вывод содержит Meta-сводку, Phases Overview, per-phase manifest, и все gate
  - Каждой фазе сопоставлены только gate с пересечением `Required by` ∩ rule-id фазы
  - Нет тел фаз / BDD / кода в выводе
- Invariants:
  - Каждая фаза извлекается своей секцией `PHASE_P<n>`
  - Отсутствие секции фазы помечается, не падает
  - Verification принимает ровно `Command | Required by | Role`; raw shell pipe must be inside a code span whose outer backtick run is longer than every inner run
  - V2-тикет другой спеки не становится pickable через DONE-зависимость, пока её owning spec не несёт валидный текущий `SDD_AUDIT_RECEIPT`; V1-граф остаётся status-only

</details>
<!--/SECTION:MODULE_CONTRACTS-->

<!--SECTION:PUBLIC_OPTIONS-->

## 5. Public Options & Policies

| Argument                              | Type   | Description                                                                           |
| ------------------------------------- | ------ | ------------------------------------------------------------------------------------- |
| `<ticket-path\|Task-ID>`              | string | Путь к тикету ИЛИ голый Task-ID → планировочная поверхность одного тикета             |
| `<ticket-path\|Task-ID> --phase P<n>` | string | Компактный контекст ОДНОЙ фазы вместо полной поверхности — см. 5.1                    |
| _(без аргумента)_                     | —      | **Карта исполнения**: pickable-набор + заблокированные (детерминированно из трекеров) |

`<ticket-path|Task-ID>` → поверхность одного тикета. Путь читается как раньше; голый Task-ID (грамматика `shared/sdd/task-id.ts`) резолвится сканом дерева по Meta Task-ID (`AX_TASK_RESOLUTION`, D-TK006) — ровно один матч печатает строку резолва `[sdd-task] <id> → <относительный путь>` и продолжает как обычно; несколько матчей → exit 2 со списком кандидатов+путей; ноль → exit 2 со списком известных Task-ID (или «очередь пуста»). Без аргумента → карта исполнения. Graph-ready вычисляет `pickableTasks` (D-TK004), а runtime pickable дополнительно фильтруется тем же readiness/owner snapshot: `EXECUTION_READY=yes` оставляет graph-ready; `no` оставляет dependency-ready IDs из accepted `GATE_QUEUE` и graph-ready тикеты, чья первая незавершённая фаза разрешает project-authored selector (D-TK023). Более поздний custom selector не обходит незавершённую builtin-фазу. Каждая строка несёт относительный путь и общую `root:`. Карта печатает каждую advisory или blocking `GATE_QUEUE_DIAG`; zero/ambiguous/mismatched owner не даёт bootstrap exemption и не блокирует независимый корректно разрешённый project selector. Exact phase dispatch и Verify по-прежнему проверяют зависимости, paths, rules и выбранные гейты; глобальный флаг не подменяется успехом.

Для D-TK021 обычная незакрытая зависимость печатается своим Task-ID; завершённая V2 cross-spec dependency без текущего audit receipt печатается как `<Task-ID> (group audit receipt)`. V1 и same-spec dependencies остаются status-only.

### 5.1 `--phase P<n>` — компактный контекст одной фазы

Печатает только то, что фаза читает: `objective`, composed Verify `selector` и provenance, ровно одну
canonical invocation `gennady sdd-verify --task=<ticket> --phase=<P>`, `exit`,
read-манифест (rules · specs · ticket-секции · target-файлы), и, если это не первая фаза,
`[HANDOFF]` — дословные `**Handoff →**`-строки из `EXECUTION_LOG` предыдущих завершённых (`[x]`)
фаз, с префиксом `Handoff ←P<k>:`. `READ specs` берёт фазовое поле `Spec Refs` (см.
`PHASE_P<n>` в task-ticket-structure), если оно объявлено; иначе — весь список Meta Spec References
(обратная совместимость со старыми тикетами без этого поля). SDD kind is open vocabulary: presets
provide zero-YAML mappings and `verify.sdd.mapping` overrides them with provenance. The exact phase
Target/Deleted scope decides which detected presets participate; unresolved kind or undeclared
selector fails before emitting a worker command. The agent never selects individual gates. Output
renders every invocation token with deterministic POSIX-shell quoting, so a valid ticket path with
spaces or metacharacters remains one exact `--task` argument. It includes `next:` directing the
worker to execute exactly that invocation. Неизвестный `--phase` → exit 2 с перечнем известных фаз.

<!--/SECTION:PUBLIC_OPTIONS-->

<!--SECTION:FILE_STRUCTURE-->

## 6. File Structure

```
cli/cmd/sdd-task/
├── index.ts             # Entry point for dynamic import
├── sdd-task.cmd.ts      # Command: extract planning sections, parse, assemble, format
├── sdd-task.types.ts    # error codes, TaskOutcome, ruleId, formatPlan
├── help.ts              # Help text output
└── __tests__/sdd-task.cmd.test.ts

shared/sdd/ticket.ts     # parseMetaInfo / parsePhasesOverview / parsePhaseDetail / parseVerification + __tests__/ticket.test.ts
```

**Registration points (4 files):** `cli/gennady.ts` · `cli/cmd/help/help.cmd.ts` · `cli/AGENTS.md` · `cli/cmd/README.md`.
**E2E:** отложен (прокси-блок в песочнице). Покрытие: unit (parsers + run) + lint + typecheck + ручной smoke.

<!--/SECTION:FILE_STRUCTURE-->

<!--SECTION:MODULE_DECISION_LOG-->

## 7. Module Decision Log

<details><summary>Подробности</summary>

### D-TK001 — Парсеры тикета в `shared/sdd/ticket.ts`

- **Status:** active
- **Why:** `sdd-check` (аудит) парсит те же секции (Meta, Phases, Verification, Spec References). Общее ядро избегает двух расходящихся парсеров одного формата.
- **Risk accepted:** Низкий.

### D-TK002 — Приём пути тикета, не task-id

- **Status:** superseded by D-TK006
- **Why:** Резолв id → путь — отдельная забота оркестратора (`AX_TASK_RESOLUTION`). К моменту вызова путь известен. Тул остаётся узким и детерминированным.
- **Risk accepted:** Прямой вызов «по id» из CLI не сработает; для флоу это не нужно (оркестратор даёт путь).
- **Update:** часть «выбор pickable-таска — забота оркестратора» СУПЕССИРОВАНА D-TK004 — pickable теперь даёт сам тул (режим-карта), оркестратор не читает трекеры глазами. «Прямой вызов по id не сработает» СУПЕССИРОВАНО D-TK006 — живой инцидент показал, что карта сама учит агента звать `sdd-task <id>`, а `run()` это не понимал; тул теперь резолвит id сам.

### D-TK004 — Режим-карта (без аргумента): детерминированный pickable

- **Status:** active
- **Why:** оркестратор не должен «глазами» читать трекеры, чтобы понять, что готово (детерминизм > догадки — общий принцип флоу). `sdd-task` без Task-ID обходит тикеты → `ticketRef` (status+deps) → `pickableTasks` (`shared/sdd/check`: TODO + все deps DONE; placeholder «None…» = нет deps) → карта (pickable + заблокированные, чем). `execute` LOGIC_SWITCH (next / specific / batch) берёт карту тулом. Снимает нагрузку догадок с агента.
- **Risk accepted:** Meta с прозой в Dependencies (запятые) даёт мусор-deps → тикет ложно blocked; чинится на стороне данных (находка: ORI-command несёт прозу в deps).

### D-TK003 — Поэтапное извлечение секций фаз

- **Status:** active
- **Why:** Цель тула — не дать оркестратору прочитать весь тикет. Сам тул тоже извлекает каждую фазу отдельной секцией `PHASE_P<n>`, а не общим чтением — выходные manifest'ы по конструкции узкие.
- **Risk accepted:** Нет.

### D-TK005 — `--phase P<n>`: компактный контекст фазы, READ specs фазой, Handoff из EXECUTION_LOG

- **Status:** active
- **Why:** живые воркеры реверсили минифицированный `node_modules/gennady`, потому что полная поверхность (`sdd-task <ticket>`) печатала ОДИН список spec-якорей на все фазы и не передавала решения предыдущей фазы (Handoff-строки тонули в `EXECUTION_LOG`). `--phase` даёт узкий, per-phase контекст: gates с однострочным «как удовлетворить», `READ specs` из фазового `Spec Refs` (fallback на весь Meta-список для тикетов без этого поля — обратная совместимость), и `[HANDOFF]` — дословные `**Handoff →**` завершённых фаз, склеенные `parsePhaseHandoffs` (`shared/sdd/check.ts`).
- **Risk accepted:** `Spec Refs` — новое опциональное поле в `PHASE_P<n>`; старые тикеты без него получают фоллбек на полный список, не пустоту.

### D-TK006 — Голый Task-ID резолвится сам (`AX_TASK_RESOLUTION`)

- **Status:** active
- **Why:** живой инцидент — карта (режим без аргумента) отдаёт Task-ID и учит агента «вызови `sdd-task <id>`», но `run()` трактовал любой аргумент как путь: `readFileSync(resolve(ticket))` на голом ID падал file-not-found, агент в панике grep'ал репозиторий. Тул сам заводил в тупик. Фикс: аргумент, не прочитавшийся как путь и совпадающий с грамматикой Task-ID (`shared/sdd/task-id.ts#looksLikeTaskId`), резолвится сканом того же дерева тикетов, что и карта, по Meta Task-ID. Ровно один матч → работает, первой строкой печатает резолв `[sdd-task] <id> → <путь>`; несколько → exit 2 со списком кандидатов+путей; ноль → exit 2 со списком известных ID. Карта дополнительно печатает `root:` и путь на каждой pickable/blocked строке — самодостаточна и без резолва.
- **Risk accepted:** Резолв сканирует всё дерево на каждый вызов с голым ID (как и режим-карта) — цена уже принята D-TK004; коллизия Task-ID (два тикета с одним ID) уже ловится `SDD_TASK_ID_COLLISION` в `sdd-check`, здесь просто не падает необработанно.

### D-TK007 — Карта исполнения печатает `GATE_QUEUE_DIAG` для несостыковок портал↔тикеты

- **Status:** extended by D-TK017
- **Why:** `queuedInfraGateTicketIds` (`shared/sdd/gate-queue.ts`) уже вычисляла `ticketIds` для карты, но расхождения, из-за которых infra-тикет НЕ попадал в очередь, были не видны оператору/агенту — приходилось лезть в портал и тикеты руками. Функция вернула `{ticketIds, diagnostics}`: `diagnostics` — по одной записи на найденную несостыковку: `'infra-spec-no-tickets'` (область одобрена, тикетов нет — нарезай scaffold'ом) и `'scope-name-mismatch'` (имя области в тикете не совпало с порталом; сравнение регистро- и дефис-независимое, похожие имена подсказываются в сообщении). Карта (`sdd-task` без Task-ID) печатает по строке `GATE_QUEUE_DIAG: <message>` на каждую диагностику. На момент решения `sdd-state` брал только `ticketIds`; D-TK017 расширил общий снимок typed readiness и теми же diagnostics.
- **Risk accepted:** Диагностики считаются только пока readiness не `ready` (на `ready` функция возвращает `{ticketIds: [], diagnostics: []}` сразу) — на готовом проекте несостыковка портал↔тикеты этим механизмом не обнаруживается; не новый риск, тот же охват, что был у `ticketIds` раньше.

### D-TK010 — Infra setup exemption требует exact phase ownership

- **Status:** active · **Extends:** D-TK007
- **Why:** execution map, `sdd-task --phase` и `sdd-verify` используют один `GateQueueResult.owners`. Phase получает setup только если она сама объявляет конкретный missing gate и её Target Files покрывают Gate Artifacts из infra Bootstrap Requirements; unrelated phase того же ticket и второй claimant блокируются.
- **Risk accepted:** На `ready` mapping не нужен и не вычисляется.

### D-TK008 — Coverage applicability is ticket-owned structured data

- **Status:** active
- **Why:** path extensions, phase kind and default `80` invented a Node `testcov` gate for config/infra work. `COVERAGE_POLICY:v1` now carries exactly `required` + one owner Phase-ID + one Role=`coverage` command or `not-applicable` + reason. Group/task scope transports owner and command verbatim; pre-schema tickets are explicitly `legacy-unset` and never inferred.
- **Risk accepted:** a manually authored new ticket that removes both marker and fields is indistinguishable from legacy; canonical scaffold always emits the marker, and review/check of new output owns that boundary.

### D-TK011 — Phase dispatch requires current dependency receipts

- **Status:** superseded by D-TK012
- **Why:** verifier-side dependency validation stopped mutation, but `sdd-task --phase` could already hand a worker stale inputs. The shared dependency preflight now runs before phase context is emitted: every dependency exists and is `[x]`; receipt-aware tickets additionally require current CLI evidence. `sdd-verify` repeats the same check as defense in depth.
- **Risk accepted:** legacy tickets without `PHASE_RECEIPTS:v1` retain checked-status compatibility until scaffold rewrites them.

### D-TK012 — Dependency preflight closes the transitive graph

- **Status:** active · **Supersedes:** D-TK011
- **Why:** direct-only validation let P3 dispatch through a current P2 while P1 was stale. The shared preflight now walks the complete dependency closure deterministically, rejects missing phases/cycles, and validates ancestors leaf-first in both `sdd-task --phase` and `sdd-verify`.
- **Compatibility:** without `PHASE_RECEIPTS:v1`, an ancestor with no receipt remains grandfathered; any receipt that does exist is validated and cannot be disabled by deleting the schema marker. With the marker, every ancestor requires current CLI evidence.

### D-TK013 — Group audit consumes only changes attributable to its exact owning spec

- **Status:** active
- **Why:** repository-wide `git diff` made `--group-scope B` include dirty files and tickets from an unrelated concurrently implemented spec A. A sibling group is now identified by exact `<name>.spec.md` ownership, not directory co-location. Its bounded git slice always includes the selected spec/tickets and exact declared Target Files (including deleted paths and targets shared by multiple groups). An undeclared new neighbour is included only below a target directory private to this group; if another ticket claims an equal/ancestor/descendant target directory, the neighbour is ambiguous and omitted until a ticket declares it. `--task-scope` retains its existing one-ticket same-directory filter for compatibility.
- **Risk accepted:** an undeclared file created in a directory shared by multiple groups cannot be attributed mechanically. Omitting it is safer than silently auditing it under the wrong spec; scaffold/execute must add it to Target Files, after which exact-target inclusion makes it visible.

### D-TK014 — Group context is an evidence transaction, not a best-effort list

- **Status:** active · **Extends:** D-TK013
- **Why:** shell-interpolated git and catch-to-empty ticket/path reads could emit a clean-looking partial scope after corrupt HEAD, an unreadable sibling, or an escaping path. Git now runs by argv and returns `ok` / proven `no-head` / `error` with status+stderr. The command snapshots every v2-named ticket before attribution, rejects malformed/unreadable members, and validates declared paths lexically and canonically. Target/Handoff paths are exact existing files; a missing path is valid only under `Deleted Files` with a HEAD baseline.
- **Compatibility:** a genuinely unborn symbolic branch remains usable and reports an explicit empty-tree baseline: cached/index entries (including intent-to-add) plus untracked paths are attributable to the group instead of being silently dropped. With no parent tree there is no deletion baseline; once HEAD exists, staged/unstaged deletions remain in `git diff HEAD`. Globs were never valid phase Target Files; group audit now enforces the same rule instead of widening them heuristically.

### D-TK015 — Phase dispatch uses the same fail-closed path evidence

- **Status:** active · **Extends:** D-TK011/D-TK014
- **Why:** `--group-scope` rejected an escaping or symlinked Target/Handoff, but `--phase` could print that same unsafe path as `READ files` and tell a worker to execute it. Before rendering any phase context, `sdd-task --phase` now structurally validates every anchored Target File as an existing regular repo file, every Deleted File as an absent tracked HEAD tombstone, and every parsed prior Handoff artifact against the same exact no-glob/no-traversal/no-symlink policy. A failure emits a teaching nonzero diagnostic without `READ` or `next` execution instructions.

### D-TK016 — Execution map and GATE_QUEUE share one complete ticket snapshot

- **Status:** active · **Extends:** D-TK006/D-TK010
- **Why:** the old array scan silently skipped unreadable directories and Markdown. That could remove a competing infra owner, print a plausible `0/0` map, and grant a uniquely-looking setup exemption from partial evidence. `collectTicketCorpus` now returns either every non-skipped ticket with its exact observed bytes or one teaching failure. Map, state and verifier consumers pass those bytes to `queuedInfraGateTicketIds`; the queue never re-reads or silently skips a ticket. The legacy `collectTicketRefs` export remains only as a throwing compatibility facade, so it cannot restore best-effort behavior.

### D-TK017 — Execution map names runtime permission independently

- **Status:** active · **Extends:** D-TK010/D-TK016
- **Why:** legacy `READINESS=not-ready` mixed an authoring-time absence (bootstrap tickets still need to be scaffolded) with runtime permission. The map now prints `EXECUTION_READY=yes|no` from the same readiness snapshot used by `GATE_QUEUE`. Execute consumes this exact field once: ordinary product phases require `yes`; on `no`, only the exact active infrastructure phase proved by `GateQueueResult.owners` gets setup exemption. DONE owners and product tickets cannot inherit it.
- **Compatibility:** `READINESS=` remains in output for older readers; it no longer carries the authorization decision in current directives.

### D-TK018 — Phase Target Files have an explicit dispatch lifecycle

- **Status:** active · **Extends:** D-TK015
- **Why:** scaffold legitimately declares new files before they exist, while D-TK015 treated every Target as a pre-existing read dependency and made such a ticket impossible to dispatch. `sdd-task --phase` now classifies existing regular Targets as `READ files` and ordinary absent exact repo-local Targets as `CREATE files`. CREATE entries are write reservations, never read instructions. Review/group scope and `sdd-verify` retain strict existing-file evidence, so verification before creation fails closed and succeeds only after the Target exists.
- **Safety:** the exception is dispatch-only and only for the validator's exact `path is missing` result. Globs, repo root, traversal/outside paths, existing directories, direct symlinks, and missing paths below a symlink ancestor remain invalid.

### D-TK019 — Runtime readiness filters the execution map itself

- **Status:** active for builtin selectors; project-selector boundary clarified by D-TK023 · **Extends:** D-TK010/D-TK016/D-TK017
- **Why:** printing `EXECUTION_READY=no` beside an unfiltered graph-pickable list still let `next` choose an unrelated product/config ticket before its missing gate owner. The map now derives readiness and `GateQueueResult` once, then exposes only dependency-ready accepted queue owners while runtime is red. `TODO` and already-open `IN_PROGRESS` owners are actionable; DONE, ambiguous, artifact-mismatched, or absent owners yield an empty queue plus diagnostics. State, task phase dispatch and verify already consume the same canonical `missingGates` and structural owner contract.
- **Safety:** readiness projection includes declared-prefix failures (`format:fix`/`lint:fix`) as their exact canonical IDs and de-duplicates aliases, so a present but broad-root repair script cannot collapse to `GATE_QUEUE=none`.

### D-TK020 — Empty execution map routes by observed state

- **Status:** active · **Extends:** D-TK007/D-TK019
- **Why:** the map printed “unblock blocked” before scaffold, contradicting its own `infra-spec-no-tickets` diagnostic and `sdd-state`. The final hint now gives that typed diagnostic priority and routes to `/sdd-scaffold`; a genuinely non-empty blocked set without the diagnostic keeps the dependency repair hint, while no active TODO and no scaffold diagnostic routes back to `sdd-state`.

### D-TK023 — Project selectors use the same readiness boundary in map and explicit phase

- **Status:** implemented; discovered during EA-3 qualification, independent review pending.
- **Cause:** on both frozen runtimes a prepared project-authored phase was dispatchable by exact
  ticket/phase, while the execution map hid that same graph-ready ticket behind unrelated builtin
  npm-script readiness. Help incorrectly said only GATE_QUEUE could run at `EXECUTION_READY=no`.
- **Boundary:** when global builtin readiness is red, graph-ready tickets whose **first unfinished**
  phase resolves a project-authored selector also enter pickable. The exact phase kind and its
  target/deleted-file scope use the same selector resolver as explicit dispatch. Never skip an
  unfinished builtin phase to expose a later custom one. Missing/malformed/unresolved config or
  selector stays blocked; graph dependencies, ownership and cross-spec audit evidence are unchanged.
- **No weaker checks:** `EXECUTION_READY` retains its builtin meaning and is not rewritten to yes.
  `PROJECT_SELECTOR_QUEUE` explains the independent configured-phase route, not a Verify PASS.
  Dispatch still validates paths/rules/dependency receipts and Verify still runs the actual selected
  gates. Zero-YAML builtin readiness and exact GATE_QUEUE ownership remain unchanged. Merely having
  a YAML file never grants an exemption. This reconciles the existing selector contract; it does not
  add authority, an empty success gate or permission to alter accepted obligations.
- **Evidence:** causal RED map/explicit-phase disagreement plus GREEN routing and negative controls.
  Previous live records remain unmodified; no behavioral improvement is inferred from unit tests.

### D-TK021 — V2 cross-spec DONE dependency requires a current group audit receipt

- **Status:** active · **Extends:** D-TK004 · **Source:** D-21/B2-13
- **Why:** `[x] DONE` in V2 is the mechanical close before group audit. Treating it as sufficient let another spec consume an unaudited result, contradicting `AX_AUDIT_HOOK`. The map now resolves exact owning specs, re-derives the dependency group from the same immutable ticket snapshot, and accepts only the same structurally valid, non-stale `SDD_AUDIT_RECEIPT` used by `sdd-check`.
- **Fail-closed ownership:** with audit context, every V2 candidate must have a resolvable owning spec. A DONE V2 dependency without one blocks as `<Task-ID> (owning spec)`; when both owners resolve, same-spec remains status-only and cross-spec requires the dependency owner's current receipt. An unresolved owner is never evidence that the dependency is satisfied.
- **Grandfathering:** the shared per-ticket flow classifier applies this only to V2 candidates and V2 dependencies. V1 remains status-only until self-migration; no current V1 ticket or baseline is rewritten or newly graded.

### D-TK022 — Dispatch freezes rules and emits one SDD facade invocation

- **Status:** accepted target contract; implementation ordered before UV-12E/UV-13.
- **Why:** standalone `gennady verify` must not own task flags or SDD persistence. `sdd-task --phase`
  classifies exact target/planned artifacts, operations, intents, platform/tool/project facts;
  resolves composed preset-default → project selector mapping and one immutable `RuleSnapshot`; then
  emits `npx gennady sdd-verify --task <ticket> --phase <PhaseID>`. The facade invokes the same Verify
  planner/runner and owns EXECUTION_LOG sinks. The mandatory command, lifecycle manifest and worker
  contract precede the bounded rule projection and cannot be displaced by large prompt bodies. That
  projection contains stable rule id/source/body digest/provenance; the worker MUST read each exact
  source before work, while the in-process immutable snapshot retains the exact selected body bytes.
  It never reconstructs individual gates.
- **READ identity:** `READ rules` is projected from the actual snapshot `required + suggested`
  selections after dependency closure (stable unique source order), not copied from ticket-declared
  additions. Therefore every `RULE_SELECTED` source and every transitive dependency source appears
  in the same mandatory read manifest, with no unselected declaration presented as selected work.
- **Freshness:** snapshot digest passes unchanged through Verify report and SDD journal. Rule/config/
  scope drift invalidates prior phase evidence. Unresolved selector, malformed embedded metadata,
  skipped required dependency or missing required provider fails before agent work.
- **Atomic UV-20S+UV-21 boundary:** the complete embedded corpus produces one canonical snapshot and
  exact selected bodies before every worker dispatch. Text dispatch does not inline or truncate
  bodies: it identifies every selected source and digest and requires an exact-source read. Missing,
  malformed, partial, unreadable, drifted or non-manifest sources fail closed; there is no
  rules-layer compatibility mode. The thin facade passes the same frozen snapshot directly to
  Verify; standalone Verify never reads these sources.

### D-TK023 — Reverse inventory sweeps the module File Mapping, not its directory

- **Status:** active, 2026-11-02 (issue #1, P4).
- **Why:** audit ran `lint --spec=<module> --inventory-reverse <code-root>`, which lints every file
  of the directory. A module that lives in a shared directory (`app/helpers` holds files of dozens
  of modules) got other modules' exports as `ERR_CLI_LINT_INVENTORY_UNDECLARED` and their unmarked
  headers as `MISSING_FILE` / `MISSING_CONSUMERS`, so every audit there was red. Moving each module
  into its own directory just to satisfy the tool is not acceptable.
- **Decision:** `--group-scope` / `--task-scope` print `inventory-files:` — the existing lint targets
  of the owning spec's File Mapping, read declaration-only through `readSddCoverage` (no source
  observation, no directory walk). Audit passes them positionally:
  `lint --spec=<spec> --inventory-reverse <code-root> <inventory-file...>`; with positional files
  lint never scans the directory, so both the forward undeclared check and the reverse
  unimplemented sweep cover exactly the module. The set comes only from rows whose source is the
  spec's File Mapping; ticket Target Files alone do not define the module. Three states: a spec
  without File Mapping prints `—`, and audit keeps the per-`code-root` directory form for modules
  that own their directory; a readable mapping prints its existing lint targets; a declaration-read
  failure (`READ_FAILED`, `INVALID_MAPPING`, `UNSAFE_PATH`, …) or a mapping with no existing lint
  target prints `inventory-files: INVALID — <reason>`, and audit records a FAIL instead of widening
  the sweep to the directory.
- **Rejected alternatives:** a lint flag such as `--inventory-reverse=mapping` — the same effect
  with a second File Mapping reader inside `lint`; relocating modules into private directories.
- **Evidence:** `cli/__tests__/tool-behavior/inventory-file-mapping.test.ts` — a foreign unmarked file
  in the module's directory is absent from `inventory-files`, the mapped sweep is clean, and the
  directory form still reports it.

### D-TK024 — inventory-files keeps JavaScript sources and rejects masks

- **Status:** active, 2026-11-02. **Extends:** D-TK023.
- **Why:** `inventory-files` kept only lint targets (`.ts`/`.tsx`), so a mixed module lost its `.js`
  files from the sweep and their entities were reported as unimplemented. A File Mapping row with a
  mask (`src/radars/*`) was dropped by the declaration read as `INVALID_PATH` while the other rows
  still made a `valid` set — the module was swept partially and stayed green.
- **Decision:** existing `.js`/`.mjs`/`.cjs`/`.jsx` mapping files are listed with the lint targets;
  lint reads them only for export names (CLI-LINT D-028). A File Mapping `INVALID_PATH` finding makes
  the set `INVALID — <reason>`, like any other declaration-read failure.
- **Rejected alternatives:** expanding masks against the file system — File Mapping is the exact
  declaration of the module, and a mask silently takes in files added later.
- **Evidence:** `cli/__tests__/tool-behavior/inventory-file-mapping.test.ts` (JS listed, mask → INVALID),
  `cli/__tests__/tool-behavior/inventory-js-sources.test.ts` (the sweep counts JS exports).

</details>
<!--/SECTION:MODULE_DECISION_LOG-->

<!--SECTION:INTER_MODULE_DEPENDENCIES-->

## 8. Inter-Module Dependencies

- **Depends on:** `shared/common/parse-args.ts`, `shared/sdd/section.ts`, `shared/sdd/ticket.ts`, `#logger`
- **Provides to:** `gennady.ts`; вызывается из `execute` (STEP_1)
<!--/SECTION:INTER_MODULE_DEPENDENCIES-->

### Ранний mapping preflight

Для каждого write/create target до исполнения возвращается pending MAPPING_REQUIRED с владельцем,
если File Mapping ещё не содержит путь. Это относится и к пока отсутствующему тесту. Подготовка
может продолжаться; запрос не изменяет spec, не расширяет write-authority и не даёт audit PASS.
`sdd-task --phase` выводит первые восемь таких действий и число остальных. Полный audit остаётся
строгим; смысловая правка mapping по-прежнему влияет на freshness. Невалидный или отсутствующий
элемент полного inventory набора не должен превращаться в directory fallback.

### D-TK025 — inventory capability follows the language adapters; forward sweep stays lint-owned

- **Status:** accepted
- **Context:** `inventory-files:` must never claim coverage it cannot prove. After Rust support landed
  the capability gate accepted `.rs`, but `lintFiles`/`codeRoots` still describe TS-only sources, and
  the forward (code→spec) sweep lives in `lint`, not in `sdd-task`.
- **Decision:** `isInventoryCapableSource` accepts exactly the families with a symbol adapter — the
  JS/TS family and Rust; other SDD source extensions stay INVALID instead of silently degrading.
  `sdd-task` owns the reverse sweep only (declared entity → implemented source); the forward sweep
  (exported entity → declared inventory) is owned by `gennady lint`, which now covers Rust too.
- **Rejected alternatives:** widen `lintFiles` to arbitrary SDD languages without an adapter — that is
  the silent-degradation failure this gate exists to prevent.
- **Evidence:** `cli/cmd/sdd-task/__tests__/inventory-source.test.ts`; `sdd-task --group-scope` on a
  Rust module prints a valid `inventory-files:` list (was `INVALID … requires a language adapter`).
