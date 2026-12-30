# Module: `sdd-log`

<!--SECTION:SPEC_ID-->

CLI-SDD-LOG

<!--/SECTION:SPEC_ID-->

<!--SECTION:OVERVIEW-->

## Обзор

При `delivery.receiptSources: true` исполнитель передаёт через `--content-file` точную строку проверяющего с видом проверки, путём спецификации, HEAD и вердиктом. Несовпадение блокирует запись. Личность проверяющего подтверждает хост.

Execution Log, authoring-complete и group receipts записываются только для V2 owning scope.
Anchored V1 intermediate tickets и исторические evidence paths остаются read-only input;
до записи требуется `sdd-migrate bootstrap` и завершённая V1→V2 scope migration. Mixed repo
не блокирует уже мигрированного V2 владельца. Inspection/grandfathering не разрешает writes.
Нормальный `close` требует читаемый непустой parseable `PHASES_OVERVIEW` до изменения
META/Status или Round DONE; отсутствие/повреждение даёт `ERR_CLI_SDD_LOG_CLOSE_STATE`
с repair/migration guidance и оставляет файл byte-identical. Historical read-only parsing
и marker-only receipt validation не меняются.

```mermaid
flowchart LR
  Contract[Контракт] --> Implementation[Реализация]
  Implementation --> Verification[Проверка]
```

_Обзор пути от контракта к реализации и проверке._

<!--/SECTION:OVERVIEW-->

**Module:** sdd-log · **Parent scope:** [cli](../cli.spec.md) · **Task:** bootstrap — SDD v2 tooling (без тикета; см. ai/sdd-v2-plan.md (удалён))

<!--SECTION:MODULE_VISION-->

## 1. Module Vision

SC3: `complete` дополнительно перечитывает ownership выбранной фазы на границе `phase-exit`.
`close` проверяет финальные обязательства этого тикета с учётом более поздних write/delete, а не
блокируется будущими выходами других тикетов. Положительный `audit-receipt` требует строгую карту
владеющей спеки: существующие точные выходы завершённых тикетов сохраняют membership без выдачи
новой write-authority; отсутствующие исторические outputs не становятся вечным обязательством.
Новый существующий output обязан попасть в File Mapping к аудиту, даже после META DONE.
Отрицательный audit verdict можно записать без ложного положительного ownership proof.

Запись событий в `EXECUTION_LOG` и единый переход проверенной фазы в завершённое состояние. `execute` открывает/закрывает Round через `sdd-log`; фазовый агент добавляет event-строки и форматные блоки. Append-режимы не меняют прошлые события. Режим `complete` после успешного `sdd-verify` проверяет current PASS attempt выбранной фазы (или historical CLI-owned receipt), текущий Round, незакрытый skeleton и typed Handoff, затем одной записью: ставит реальный timestamp в DONE, заменяет Handoff-placeholder и отмечает только эту фазу `[x]` в `Phases Overview`. Так evidence и доступность зависимой фазы больше не расходятся из-за трёх ручных правок.

**Key properties:**

- Append-only event modes — `findSectionBounds` находит close-маркер, новые события вставляются перед ним; прошлые event-строки не меняются. `close` — отдельный структурный переход: заменяет подготовленный Round-close skeleton, а для динамически открытого Round добавляет блок ровно один раз
- Atomic phase close — `complete --plan` проверяет те же условия без записи, блокировки и расходования файла. При записи проверяет всё заново. `complete` сначала валидирует все предусловия в памяти и только затем одной записью меняет три CLI-owned точки текущей фазы
- Evidence before completion — без current PASS Verify attempt или historical `SDD_PHASE_RECEIPT:<PhaseID>` завершение отклоняется без изменения файла
- Post-completion freshness — CLI-owned DONE/Handoff/overview/Meta transitions не self-stale attempt; любой последующий source/plan/rule drift либо latest non-PASS блокирует dependency dispatch/check/close
- No fabricated DONE — `<…>`-плейсхолдер в контенте → отказ (exit 2); это audit-BLOCKER в ручном режиме
- Timestamped where the format calls for it — `round`/`line`/`close`/`blocker` ставят реальное время; `phase`/`handoff` — без метки времени (формат этого не требует); часы инъектируются (детерминизм в тестах)
- Human compatibility keeps positional content, but directives use one-shot `--content-file` / typed
  blocker `--payload-file`: arbitrary prose never crosses a shell argument boundary
- Verbatim pass-through — payload bytes are never executed, url-encoded, or escaped; quotes, `$()`,
  backticks, newlines, `%`, `**`, `####`, and emoji reach the builder literally (см. D-SL005)

**Invariants:**

- Ровно один режим: `round` | `line` | `close` | `phase` | `handoff` | `blocker` | `resolved` | `complete` | `authoring-complete` | `audit-receipt` | `review-receipt` | `deviation-verdict` | `deviation-auto-close` | `decision` | `replan` (см. `MODES`)
- `complete` требует `--phase P<N>`, typed payload с `artifacts` / `decisions` / `open` / `deviations`, receipt этой фазы и ровно один её skeleton в последнем Round
- `authoring-complete` требует exact `*.spec.md` путь (не Task-ID), чистый `checkSpecAuthoringDraft` и записывает draft/final authoring receipt на саму спеку — `sdd-log` для тикетов и этот режим для спек делят одну команду, не парсер журнала
- `audit-receipt`/`review-receipt` требуют single-line `<verdict>` (≤120 символов, без плейсхолдера; терминальный токен: `PASS`, `PASS_RISK [<note>]`, `reopened-Round-N`, а для audit также `PASS [tool-gap: <id>]`) и группу, где каждый член резолвится и стоит `[x]` DONE; пишут group-completion receipt на владеющую спеку, не в `EXECUTION_LOG` тикета. Audit-verdict с явным `[tool-gap: <id>]` (в любом verdict, включая `PASS`), чей `id` зарегистрирован в `gennady.tool-gaps.json` со статусом `open|tracked`, детерминированно нормализуется в `PASS [tool-gap: <id>]` и пишется в receipt с `tracking`-ссылкой — оператор не подписывает ограничение инструмента. Незарегистрированный/`resolved` id, marker-shaped typo (`[toolgap: …]`, `[tool-gap : …]`, `[tool_gap: …]`), неверный verdict-контекст и остаточный риск сверх известного gap отклоняются с actionable сообщением (риск остаётся операторским). Реестр читается для любого verdict, который может нести tool-gap-факт: gate-risk (`PASS_RISK`/`ENVIRONMENT_GATE_UNAVAILABLE`, даже без marker) или наличие marker-shaped token; поэтому битый реестр отклоняет и marker-free gate-risk. Чистый `PASS` без marker реестр НЕ читает и не блокируется им; `FAIL` и произвольный текст отклоняются валидацией терминального токена до любой записи. `review-receipt` не принимает tool-gap marker вовсе (риск инструмента — аудиторский факт, не code-review)
- `deviation-auto-close` механически закрывает только `pending-operator` записи с ЯВНЫМ маркером: `[category: technical]` → `accepted`, `[superseded: <D-id>]`/`[superseded-by: <D-id>]`/`[obsolete]` → `rolled-back`; добавляет provenance `[auto-closed: <reason>]`. `[superseded: <D-id>]` закрывает запись только когда target — канонический DL-ID, не совпадает с самой записью и резолвится в существующую запись ТОГО ЖЕ лога; dangling/self/non-canonical target не закрывается, остаётся `pending-operator` и попадает в `skipped` с причиной. Без маркера запись остаётся открытой и является единственным материалом операторского review; текст (проза) маркером не считается. Владельцы те же, что у `deviation-verdict`.
- `deviation-verdict <D-id> <accepted|rework|rolled-back>` переводит ровно одну существующую Decision Log запись из `pending-operator` в terminal verdict (повтор того же terminal — byte-no-op; другой terminal не переписывает историю); sidecar/новую запись не создаёт. Владельцы: ticket `DECISION_LOG`, module-spec `MODULE_DECISION_LOG`, canonical `specs/3-tasks.md` или `specs/<scope>/<module...>/<name>.3-tasks.md` с `## Decision Log (project task level|scope task level|module-task level)`. Audit/review receipt фиксирует уже полученный реальный verdict до финального deviation review, а окончательное закрытие группы блокирует `sdd-check --all`, пока остаётся `SDD_DEVIATION_VERDICT_MISSING`.
- ticket `decision` принимает то же file-backed JSON с одним опциональным ключом `category: technical|product`. `technical` (bookkeeping: File Mapping, `@file/@spec`-заголовки, форматирование, тексты, dependency hygiene) сразу пишется как `accepted` с provenance `[category: technical] [auto-closed: technical]` — операторская deviation-карточка не создаётся; `product`/поле отсутствует остаются `pending-operator`. `technical` никогда не выбирается догадкой по тексту и не может быть задан для semantic/product-изменения.
- `decision` для implementation module `*.spec.md` принимает file-backed JSON без `--phase`: семь полей
  решения плюс `lintExemption: {file, checks}` (`where=file`, checks только `dbc/inventory`). Под тем же
  artifact lease создаёт canonical `MODULE_DECISION_LOG` proposal со статусом `pending-operator`;
  retry идемпотентен, payload не может задать verdict или изменить scope существующего ID.
  Согласование идёт отдельным существующим `deviation-verdict`; pending/rework/rolled-back не выключают lint.
  Это обычное разделение ролей, не техническое подтверждение личности оператора.
- Round-номер авто-инкремент по числу `### Round N`
- exit `0` записано · `1` файл · `2` нет секции / receipt / согласованного phase-state / group-receipt state · `4` плохой вызов / обязательный флаг / authoring state
<!--/SECTION:MODULE_VISION-->

<!--SECTION:MODULE_USAGE_EXAMPLE-->

## 2. Module Usage Example

```bash
$ npx gennady sdd-log ticket.md round "initial"
[sdd-log] appended to EXECUTION_LOG:
### Round 1 — 2026-06-21, initial

$ npx gennady sdd-log ticket.md line 'ver `npm run check` → pass exit=0'
[sdd-log] appended to EXECUTION_LOG:
- [x] `2026-06-21T10:00:00.000Z` ver `npm run check` → pass exit=0

$ npx gennady sdd-log ticket.md phase P1
[sdd-log] appended to EXECUTION_LOG:
#### P1

$ npx gennady sdd-log ticket.md phase P1 "— re-run: F-003"
[sdd-log] appended to EXECUTION_LOG:
#### P1 — re-run: F-003

$ npx gennady sdd-log ticket.md handoff "artifacts: [a.ts]; decisions: [x=1]; open: []"
[sdd-log] appended to EXECUTION_LOG:
**Handoff →** artifacts: [a.ts]; decisions: [x=1]; open: []

$ npx gennady sdd-log ticket.md blocker "network blocked" --axiom AX_BLOCKER_ESCALATION --unblock "grant network access"
[sdd-log] appended to EXECUTION_LOG:
- 🛑 `2026-06-21T10:00:00.000Z` BLOCKED: network blocked
  - 🔗 axiom: AX_BLOCKER_ESCALATION
  - 💬 unblock: grant network access

$ npx gennady sdd-log ticket.md complete \
  "artifacts: [src/a.ts]; decisions: [api=stable]; open: [none]; deviations: []" --phase P1
[sdd-log] completed P1:
- [x] `2026-06-21T10:00:00.000Z` DONE
**Handoff →** artifacts: [src/a.ts]; decisions: [api=stable]; open: [none]; deviations: []
[sdd-log] phase status → [x]

$ npx gennady sdd-log ticket.md close
[sdd-log] closed current Round:
#### Round close
- [x] `2026-06-21T10:00:00.000Z` DONE

# --- фабрикованный DONE отклонён ---
$ npx gennady sdd-log ticket.md line 'ver `<cmd>` → pass'
[sdd-log] ERR_CLI_SDD_LOG_PLACEHOLDER: "ver `<cmd>` → pass"
  ...
# exit 2
```

<!--/SECTION:MODULE_USAGE_EXAMPLE-->

<!--SECTION:ENTITY_INVENTORY-->

## 3. Entity Inventory (Closed-World)

| Name                                                                                  | Type         | Purpose                                                                                                            |
| ------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------ |
| `run`                                                                                 | Command      | Парс режима, чтение, валидация, append/complete, одна запись                                                       |
| `findSectionBounds`                                                                   | Utility      | (`shared/sdd/section`) индексы маркеров секции — точка вставки                                                     |
| `hasPlaceholder`                                                                      | Utility      | Детект неподставленного `<…>`-плейсхолдера                                                                         |
| `nextRoundNumber`                                                                     | Utility      | Следующий номер Round по существующим `### Round N`                                                                |
| `buildRoundHeader`                                                                    | Utility      | Текст заголовка Round                                                                                              |
| `buildEventLine`                                                                      | Utility      | Строка `- [x] \`<ts>\` <content>`                                                                                  |
| `buildCloseBlock` / `closeCurrentRound`                                               | Utility      | Блок Round-close и его одноразовый переход skeleton → DONE                                                         |
| `buildPhaseHeader`                                                                    | Utility      | `#### <PhaseID>` [+ ` — re-run: <reason>`], verbatim                                                               |
| `buildHandoffLine`                                                                    | Utility      | `**Handoff →** <payload>`, verbatim, без ts                                                                        |
| `completePhase`                                                                       | Utility      | Чистый all-or-nothing переход receipt+skeleton+overview                                                            |
| `isCompleteHandoffPayload`                                                            | Utility      | Проверка четырёх typed Handoff-полей                                                                               |
| `buildBlockerBlock`                                                                   | Utility      | Полный BLOCKER_FORMAT блок (🛑/🔗/💬)                                                                              |
| `buildResolvedLine`                                                                   | Utility      | Строка `resolved`: закрывает открытый блокер по фазе, verbatim, с ts                                               |
| `findPhaseBlockBounds`                                                                | Utility      | Границы блока `#### <PhaseID>` для `--phase`-адресуемых режимов (`line`/`handoff`/`blocker`/`resolved`/`complete`) |
| `setMetaStatus`                                                                       | Utility      | Синхронизирует `META/Status` при `round`/`close` (tolerant — нет строки ⇒ `changed:false`)                         |
| `completeSpecAuthoring`                                                               | Utility      | (`sdd-log.types.ts`) заменяет draft-маркер спеки на final authoring receipt (режим `authoring-complete`)           |
| `checkSpecAuthoringDraft`                                                             | Utility      | (`shared/sdd/check.ts`) precondition-проверка спеки перед `authoring-complete`; внедряема в тестах                 |
| `resolveAuditGroup`                                                                   | Utility      | (`shared/sdd/audit-group.ts`) резолвит тикет к group-владельцу + спеке для `audit-receipt`/`review-receipt`        |
| `buildGroupReceipt` / `upsertGroupReceipt`                                            | Utility      | (`shared/sdd/group-receipt.ts`) строит и записывает (upsert по `kind`) group-completion receipt на спеку           |
| `GroupReceiptKind`                                                                    | Type         | `'audit' \| 'review'` — тип group-receipt режима                                                                   |
| `badInvocation` / `fileError` / `noLogSection` / `placeholderError` / `missingFlag`   | Utility      | Билдеры диагностик (`ERR_CLI_SDD_LOG_BAD_INVOCATION`/`_FILE`/`_NO_LOG_SECTION`/`_PLACEHOLDER`/`_MISSING_FLAG`)     |
| `phaseNotOpenError` / `payloadFileError` / `roundCloseError` / `phaseCompletionError` | Utility      | Билдеры диагностик (`_PHASE_NOT_OPEN`/`_PAYLOAD_FILE`/`_CLOSE_STATE`/`_COMPLETE_STATE`)                            |
| `authoringCompletionError` / `groupReceiptError`                                      | Utility      | Билдеры диагностик (`_AUTHORING_STATE`/`_GROUP_RECEIPT_STATE`)                                                     |
| `unknownIdError` / `ambiguousIdError`                                                 | Utility      | Билдеры диагностик Task-ID-резолва (`_UNKNOWN_ID`/`_AMBIGUOUS_ID`)                                                 |
| `PLACEHOLDER_RE`                                                                      | Value Object | `/<[^>\s]+>/` — паттерн плейсхолдера                                                                               |
| `LogOutcome`                                                                          | Type         | `{ok:true,text}` либо `{ok:false,code,exitCode,message}`                                                           |
| `ExecutionDecision`                                                                   | Value Object | Bounded id/what/why/where/evidence/alternative/verify input                                                        |
| `appendExecutionDecision` / `decisionReferenceIssue`                                  | Utility      | Canonical pending append, idempotency and exact Handoff references                                                 |
| `withSddTicketMutation`                                                               | Utility      | Shared ticket/Verify lease and atomic expected-content writer                                                      |

<!--/SECTION:ENTITY_INVENTORY-->

<!--SECTION:MODULE_CONTRACTS-->

## 4. Module Contracts (DbC)

<details><summary>Подробности</summary>

### 4.1 Append-Only Log Write

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `e2e`

**Contract (DbC):**

- Preconditions:
  - `<ticket>` + ровно один append-режим (`round`/`line`/`close`/`phase`/`handoff`/`blocker`/`resolved`); все режимы кроме `close` требуют контент. `complete` (4.3), `authoring-complete` (4.4) и `audit-receipt`/`review-receipt` (4.5) — отдельные контракты, вне append-only секции журнала
  - `blocker`/`resolved` дополнительно требуют `--phase P<N>`; `blocker` также требует `--axiom <AX_NAME>` и `--unblock "<action>"` (или строгий `--payload-file`)
  - Тикет содержит ровно одну чистую пару маркеров `EXECUTION_LOG`
- Postconditions:
  - Новые строки вставлены строго перед `<!--/SECTION:EXECUTION_LOG-->`; прочие байты файла не изменены
  - Контент любого режима с `<…>`-плейсхолдером → отказ, файл не тронут (exit 2)
  - Round-номер = (число существующих Round) + 1
  - `phase`/`handoff`/`blocker` пишут контент байт-в-байт — без timestamp-обёртки `line`, без url-encoding/эскейпинга
- Invariants:
  - Append-режимы не меняют прошлые события (вставка перед close-маркером)
  - Timestamp детерминирован при инъекции часов

### 4.2 Atomic Round Close

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`

**Contract (DbC):**

- Preconditions:
  - нормальный CLI writer имеет читаемый непустой parseable `PHASES_OVERVIEW`; иначе repair/migration guidance без записи
  - текущий Round содержит не более одного `#### Round close`
  - существующий блок содержит ровно `- [ ] \`<ts>\` DONE`; уже закрытый или повреждённый блок отклоняется
- Postconditions:
  - scaffolded skeleton заменён in-place реальным `[x]` timestamp без второго заголовка
  - Round, открытый командой `round` без skeleton, получает ровно один close-блок
  - повторный `close` отклоняется, файл byte-identical
- Invariants:
  - Meta Status и Round close меняются одной записью либо не меняются вовсе

### 4.3 Verified Phase Completion

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`

**Contract (DbC):**

- Preconditions:
  - режим `complete` получил `--phase P<N>` и canonical typed Handoff: `artifacts`, `decisions`, `open`, `deviations`
  - в тикете есть current PASS Verify attempt этой фазы или валидный historical CLI-owned `SDD_PHASE_RECEIPT`
  - последний Round содержит ровно один блок фазы с незакрытыми DONE и Handoff skeleton
  - `Phases Overview` содержит ровно одну строку фазы со статусом `[ ]`
- Postconditions:
  - в текущем блоке фазы DONE заменён на `[x]` с реальным timestamp
  - Handoff-placeholder заменён canonical typed payload
  - только status-cell выбранной фазы заменён на `[x]`; Meta, другие фазы и старые Round byte-identical
  - все три изменения попадают в одну запись файла; при любой ошибке файл byte-identical
- Invariants:
  - повторный `complete` отклоняется до записи
  - receipt не создаётся и не подделывается `sdd-log`; его владельцем остаётся `sdd-verify`

### 4.4 Spec Authoring Completion

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`

**Contract (DbC):**

- Preconditions:
  - режим `authoring-complete` получил exact `*.spec.md` путь (Task-ID не резолвится — файл может ещё не быть проиндексирован)
  - `checkSpecAuthoringDraft` на текущем содержимом даёт ноль находок
- Postconditions:
  - `completeSpecAuthoring` заменяет draft-маркер на final authoring receipt одной identity-preserving записью (`writeProvenRepoFile`)
  - при ≥1 находке — отказ (`ERR_CLI_SDD_LOG_AUTHORING_STATE`, exit 4) с текстом первой находки; файл не тронут
- Invariants:
  - Спека вне `EXECUTION_LOG`/тикетного журнала — этот режим не парсит и не пишет секцию `EXECUTION_LOG`

### 4.5 Group Completion Receipt

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`

**Contract (DbC):**

- Preconditions:
  - режим `audit-receipt` (kind `audit`) или `review-receipt` (kind `review`) получил single-line `<verdict>` (≤120 символов, без `<…>`-плейсхолдера) с валидным терминальным токеном (`PASS`, `PASS_RISK [<note>]`, `reopened-Round-N`; audit также `PASS [tool-gap: <id>]`)
  - `resolveAuditGroup(ticket, root)` резолвит `<ticket>` к группе-владельцу и её спеке; каждый член группы — `[x]` DONE
- Postconditions:
  - `buildGroupReceipt` строит receipt (kind, groupId, git-ref, verdict, timestamp, участники); отказ, если хотя бы один член не DONE — файл не тронут
  - `upsertGroupReceipt` пишет receipt на владеющую спеку (не на тикет и не в `EXECUTION_LOG`) одной записью
- Invariants:
  - Receipt воспроизводим: тот же verdict/участники/git-ref дают тот же текст блока (upsert заменяет предыдущий receipt того же kind, не дублирует)

### 4.6 Bounded Deviation Verdict

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`

**Contract (DbC):**

- Preconditions: one exact live repo-local artifact path (or existing ticket Task-ID), one canonical DL-ID, and one terminal verdict; one unambiguous owning log boundary and exactly one matching entry carrying exactly one verdict token. Legacy/evidence paths and unsafe aliases remain read-only.
- Postconditions: only the selected entry's `[verdict: pending-operator]` token becomes the requested terminal token; newline style, adjacent entries, fenced examples and all other sections remain byte-identical. Same-terminal retry is a byte-no-op; any other terminal rewrite is refused.
- Invariants: no generic document-wide token replacement; duplicate sections/headings, duplicate exact IDs (including an ordinary entry with that ID), duplicate verdict tokens, unknown IDs/verdicts and malformed boundaries fail before the identity-preserving write. Tasks-index headings stop at the next same-or-higher-level heading; arbitrary Markdown files do not gain heading-based write authority.

### 4.7 Canonical Execution Decision

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`
- Preconditions: initialized Git repository, exact live ticket; `decision --phase P<N> --payload-file .claude/tmp/<name>.json`;
  exact JSON keys `id, what, why, where, evidence, alternative, verify`, all non-empty single-line
  strings without reserved markup. A new record requires one incomplete phase and its block in
  the current open Round, plus one canonical Decision Log.
- Postconditions: append one CLI-dated, phase-bound `pending-operator` record to that log before
  acknowledgement. The identity-checked atomic ticket writer preserves every other byte. Same
  ID/payload retries reuse date and pending/accepted verdict; rejected choices (`rework`/`rolled-back`)
  cannot receive an actionable retry acknowledgement. A conflicting payload/phase never overwrites history.
- Invariants: no verdict field, new targets, product acceptance or external authority is granted.
  Scratch payload is consumed after success, retained on rejection. Git-backed same-ticket lifecycle
  commands and Verify serialize read/prepare/write/ack with the same owner lease. The decision write
  checks expected bytes and atomically replaces the ticket; a stale choice cannot overwrite a newer
  one. Arbitrary external editors do not participate in that lock and remain outside its guarantee.
- Completion validates deviation references against exactly one canonical record; missing,
  ambiguous, invalid or foreign-phase references cannot become DONE. Mechanical ticket checking
  exposes persisted orphans (warning during work, error at DONE), preserving the owning-scope
  grandfather boundary. Final Handoff/record existence alone does not prove live before-action order.

The shared functions `appendExecutionDecision` / `decisionReferenceIssue` own this record grammar;
`withSddTicketMutation` reuses the existing Verify-journal lock and filesystem primitive without
creating a Verify attempt or receipt. Earlier phase proof excludes later phase canonical decision
records; own-phase decision content remains identity-bearing. An operator's acceptance alone does
not stale the proof, but rejection, malformed/ambiguous records and semantic plan edits do.

### 4.8 Bounded Technical Replan (EA-2)

- **Runtime Backing:** `real-runtime`
- **Verification Levels:** `unit`, `integration`
- Preconditions: orchestrator has stopped the previous worker; Git worktree, incomplete phase in an
  open Round; exact `replan --phase P<N> --payload-file .claude/tmp/<name>.json`. JSON keys are exactly
  `id, base, reason, evidence, addTargets, dependencies`: stable `RP-...` ID, exact observed ticket
  `REPLAN_BASE`, reason/evidence, additive exact implementation paths and complete local dependency list.
  Extended form adds BOTH `insertPhase` and `moveTests`: insertion keys exactly
  `id, objective, targets, dependencies`; moveTests is an array of existing exact covered test paths
  (possibly empty). Insert one provider immediately before the selected incomplete phase, inheriting
  its kind/rules/exit/inputs/spec references. Original prerequisites remain prerequisites of the provider;
  selected dependencies include the provider. Existing phase IDs/history cannot be reused.
- Postconditions: preserve existing targets except explicitly transferred test ownership, kinds, rules, Meta/product/BDD/Verification/Test
  Coverage declarations and old attempts. Record the readable delta with payload/result identities
  in Execution Log in the same expected-content atomic replacement. Success consumes scratch;
  rejection changes no ticket bytes and retains scratch. Same payload/ID with unchanged resulting
  plan is byte-idempotent, not fresh worker write authority.
- Invariants: no cycles, detached explicit inputs, root/path escape, symlinks, protected/evidence
  paths, no unrelated directory expansion, no unordered shared writers. Ordered shared writers are
  allowed. Corpus claim-check/write is serialized among replan calls; the ticket lease also excludes
  Verify/lifecycle writes. External editors and unrelated authoring do not participate in that lease.
- Context: ACK requires fresh `sdd-task --phase` before work beyond the previous boundary. Rules,
  selector and Verify are re-resolved by the existing dispatch/facade, not copied by another runner.
  Plan changes stale old proof; completed prerequisites may be reverified without rewriting DONE
  or erasing attempts. Declaration preservation is not mechanical proof of preserved business meaning;
  independent scenario oracle/review remains required.
- Current scope: additive targets within an existing non-root implementation boundary, local edges,
  one inherited provider phase and transfer of covered test targets from selected phase to provider.
  Preserve coverage mappings byte-for-byte; resolve basename references uniquely and retain at least
  one mapped source-phase test target. Refuse ambiguous ownership, deletion/readiness-provider splitting,
  duplicate/moved/missing live provider log blocks on replay, arbitrary phase removal/rename, changed
  test scenario/level, or weaker kind/checks. This is not arbitrary Markdown or an approval bypass.

</details>
<!--/SECTION:MODULE_CONTRACTS-->

<!--SECTION:PUBLIC_OPTIONS-->

## 5. Public Options & Policies

| Argument                                                            | Type   | Description                                                                                            |
| ------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------ |
| `<ticket>`                                                          | string | Путь к тикету (или Task-ID — резолвится через `resolveTicketArg`)                                      |
| `round "<reason>"`                                                  | mode   | Открыть Round (авто-номер, дата)                                                                       |
| `line "<content>" [--phase P<N>]`                                   | mode   | Дописать timestamped event-строку (в конец журнала либо в блок фазы)                                   |
| `close`                                                             | mode   | Атомарно закрыть текущий Round без дублирования skeleton                                               |
| `phase <P-ID> ["— re-run: <reason>"]`                               | mode   | Дописать заголовок фазы `#### <P-ID>` per `PHASE_BLOCK_FORMAT`                                         |
| `handoff "<payload>" [--phase P<N>]`                                | mode   | Дописать `**Handoff →** <payload>` per `HANDOFF_FORMAT`                                                |
| `blocker "<reason>" --phase P<N> --axiom <AX> --unblock "<action>"` | mode   | Human-compatible inline form; фаза обязательна                                                         |
| `resolved "<content>" --phase P<N>`                                 | mode   | Дописать timestamped строку закрытия блокера в блок фазы                                               |
| `complete "<typed payload>" --phase P<N>`                           | mode   | Одной записью закрыть проверенную фазу                                                                 |
| `authoring-complete <spec.md>`                                      | mode   | Заменить draft-маркер спеки на final authoring receipt (см. 4.4)                                       |
| `audit-receipt "<verdict>"` / `review-receipt "<verdict>"`          | mode   | Записать group-completion receipt на владеющую спеку (см. 4.5)                                         |
| `deviation-verdict <D-id> <accepted\|rework\|rolled-back>`          | mode   | Exact ticket/module/tasks-index DL-запись (см. 4.6)                                                    |
| `replan --phase P<N> --payload-file <path>`                         | mode   | Orchestrator-owned bounded targets/phases/test ownership/local dependencies, then fresh dispatch (4.8) |
| `--content-file .claude/tmp/<name>`                                 | flag   | One-shot literal payload for round/line/phase/handoff/resolved                                         |
| `--payload-file .claude/tmp/<name>.json`                            | flag   | Strict `{reason,axiom,unblock}` blocker payload                                                        |

<!--/SECTION:PUBLIC_OPTIONS-->

<!--SECTION:FILE_STRUCTURE-->

## 6. File Structure

```
cli/cmd/sdd-log/
├── index.ts             # Entry point for dynamic import
├── sdd-log.cmd.ts       # Command: parse mode, read, validate, splice before close marker, write
├── sdd-log.types.ts     # error codes, LogOutcome, pure builders (round/line/close, placeholder)
├── help.ts              # Help text output
└── __tests__/sdd-log.cmd.test.ts
```

Переиспользует `shared/sdd/section.ts` (`findSectionBounds`, добавлен в этой итерации).
Переиспользует `shared/common/scratch-payload-file.ts`: exact repo-local path, regular non-symlink,
`.claude/tmp/` boundary, fatal UTF-8, 32768-byte cap, consume-after-success.

**Registration points (4 files):** `cli/gennady.ts` · `cli/cmd/help/help.cmd.ts` · `cli/AGENTS.md` · `cli/cmd/README.md`.
**E2E:** отложен (прокси-блок в песочнице). Покрытие: unit + lint + typecheck + ручной smoke (round→line→close).

<!--/SECTION:FILE_STRUCTURE-->

<!--SECTION:MODULE_DECISION_LOG-->

## 7. Module Decision Log

<details><summary>Подробности</summary>

### D-SL001 — Append-only через вставку перед close-маркером

- **Status:** active
- **Why:** Audit требует append-only журнал (правка прошлого раунда = `EXECUTION_LOG_INCOMPLETE`). Тул не предоставляет операции правки вообще — только вставку перед `<!--/SECTION:EXECUTION_LOG-->`. Безопасность по конструкции, не по проверке.
- **Risk accepted:** Нет.

### D-SL002 — Позиционные аргументы вместо флагов

- **Status:** active
- **Why:** `parseArgs` режет значение по первому `=`, а контент журнала постоянно содержит `exit=0`. Режим+контент позиционны → `=` сохраняется. Проверено e2e-смоком и unit-тестом.
- **Risk accepted:** Нет.

### D-SL003 — Отклонение `<…>`-плейсхолдера (фабрикованный DONE)

- **Status:** active
- **Why:** `[x]`-строка с неподставленным `<…>` — это fabricated done (audit BLOCKER). Тул ловит механически до записи; `<ts>` ставит сам.
- **Risk accepted:** Реальный `<` с пробелом (редирект `cmd < file`) не матчится (`/<[^>\s]+>/` требует отсутствие пробела) — ложных срабатываний на командах нет.

### D-SL004 — Собственные режимы под форматные контракты, verbatim без escaping

- **Status:** active
- **Why:** До этой итерации единственный "структурный" режим для фазовых агентов был `line`, который безусловно оборачивает контент в `- [x] <ts> <content>` — заголовок фазы (`#### P1`), `**Handoff →**`-строка и BLOCKER-блок (эмодзи-маркеры) при этом превращались в мусор. Добавлены `phase`/`handoff`/`blocker` — каждый пишет контент строго по своему `OutputContracts`-контракту (`PHASE_BLOCK_FORMAT`/`HANDOFF_FORMAT`/`BLOCKER_FORMAT` в `phase-execution-protocol.directive.xml`), без обёртки `line`.
- **`%25`-порча:** аудит кода sdd-log/parse-args не нашёл ни одного `encodeURIComponent`/`decodeURIComponent`/percent-escaping в тракте sdd-log — контент проходит `argv → parseArgs → join(' ') → writeFileSync` без трансформаций (проверено юнит-тестом на `%`, `**`, `####`, эмодзи побайтово). Порча `%` в `%25`, если она наблюдалась, возникает до передачи в sdd-log (двойное экранирование на стороне вызывающего — шелл/агент, который строит команду), не в самом тулле.
- **Risk accepted:** Нет — операторская заметка: контент передавать одним shell-quoted аргументом, не через двойную интерполяцию.

### D-SL005 — File-backed payload вместо shell-escaping агентского текста

- **Status:** active; supersedes the agent-call part of D-SL002/D-SL004 (inline remains human compatibility)
- **Why:** Shell quoting cannot safely and compactly carry model-produced quotes, `$()`, backticks and
  multiline handoffs. The agent writes exact bytes with its file-write tool under pre-existing
  `.claude/tmp/`; the CLI opens a regular non-symlink file with `O_NOFOLLOW`, validates size/UTF-8,
  treats bytes only as data, updates the log, then unlinks that exact file. A failed append keeps the
  payload for retry; a failed post-write unlink is reported with an exact cleanup instruction.
- **Blocker schema:** `--payload-file` accepts exactly JSON keys `reason`, `axiom`, `unblock`;
  `reason`/`unblock` are non-empty one-line strings and `axiom` matches `AX_[A-Z0-9_]+`.
- **Risk accepted:** Inline forms remain for direct human use, but no SDD directive may interpolate
  free-form model text into them.

### D-SL006 — Receipt и закрытие фазы — два последовательных CLI-перехода

- **Status:** active
- **Why:** `sdd-verify` корректно и атомарно записывал доказательство, но статус фазы, DONE и Handoff оставались ручными независимыми правками. В живом прогоне receipt P1 существовал, однако P1 оставался `[ ]`, поэтому общий dependency preflight законно блокировал P2. `sdd-log complete` не совмещён с verifier: receipt остаётся отдельным наблюдаемым результатом реальных гейтов. Следующий вызов лишь проверяет этот receipt и одним fail-closed переходом закрывает три CLI-owned точки фазы.
- **Rejected:** автоматически отмечать фазу внутри `sdd-verify` — это смешивает механическое доказательство с семантическим Handoff, которого verifier не знает.
- **Risk accepted:** два CLI-вызова остаются, но между ними фаза честно остаётся незавершённой; второй вызов не может частично закрыть её.

### D-SL007 — Technical deviations авто-принимаются по явному `category: technical`, без карточки оператору (P2)

- **Status:** active
- **Why:** в живом прогоне оператор выбирал `accepted/rework/rolled-back` для bookkeeping-записи (File Mapping и `@file/@spec`-заголовки). Это не решение о продукте: выбор восстанавливается из гейта и спеки, а оператор не должен тратить вердикт на механику. Явный маркер в payload — единственная надёжная классификация: прозу (`где:`, тип правки) нельзя угадывать, иначе semantic-изменение может тихо проскочить.
- **Decision:** опциональный ключ payload `category: technical|product` (см. `EXECUTION_DECISION_KEYS` + `DECISION_CATEGORY_KEY`). `technical` пишет запись сразу `accepted` с `[category: technical] [auto-closed: technical]`; Handoff-ссылка и freshness-нормализация продолжают работать, потому что `verify: …` остаётся последним полем перед маркером. `product`/отсутствие поля сохраняют текущий `pending-operator`. В authoring-логе тот же маркер ставится человеком/агентом в тексте и закрывается D-SL008.
- **Rejected:** эвристика по типу правки/тексту (`File Mapping` в `where`, слова «форматирование») — ненадёжна и может авто-принять semantic-изменение; отдельный новый verdict-токен для technical — ломает закрытый словарь и Handoff-контракт.
- **Risk accepted:** автор может ошибочно поставить `technical` на semantic-изменение; маркер остаётся в Decision Log, поэтому ошибка видна в аудите, а не молча принята. `deviation-auto-close` бесплатно закрывает только уже помеченные записи.

### D-SL008 — Mechanical auto-close superseded/obsolete/technical `pending-operator` (P3)

- **Status:** active
- **Why:** висящие `pending-operator` от устаревших/технических записей (IB-DL-15 superseded, IB-DL-16 политика покрытия) закрывал оператор вручную, хотя статус выводится из истории решений: запись либо заменена более поздней, либо это bookkeeping. Требование «не угадывать по тексту» выполняется явными маркерами.
- **Decision:** режим `deviation-auto-close` закрывает `pending-operator` записи с маркером `[category: technical]` → `accepted`, `[superseded: <D-id>]`/`[superseded-by: <D-id>]`/`[obsolete]` → `rolled-back`, добавляя `[auto-closed: <reason>]`; владельцы логики — ticket/module/tasks-index, как у `deviation-verdict`. Приоритет при нескольких маркерах: superseded → obsolete → technical. `[superseded: <D-id>]` требует, чтобы target резолвился в ДРУГУЮ существующую запись того же лога (не себя, не canonically-invalid id); иначе запись не закрывается и остаётся `pending-operator`. `sdd-check` переиспользует тот же resolution-предикат: для валидного target печатает `deviation-auto-close`, а для dangling/self — `cannot auto-close` с причиной и `deviation-verdict` как ручным путём (не советует шаг, который ничего не закроет). Severity по-прежнему ERROR у DONE, пока запись не закрыта.
- **Rejected:** авто-закрытие по прозе («устарело», «заменено») — ровно тот класс догадок, который запрещён; закрытие при парсинге/чтении (без явного CLI-перехода) — скрытая мутация без наблюдаемого шага и без provenance.
- **Risk accepted:** маркер может быть поставлен ошибочно; provenance `[auto-closed: …]` и исходный текст сохраняются, поэтому аудит видит причину закрытия. Повторный вызов byte-idempotent.

### D-SL009 — Известный tool-gap даёт PASS-ссылку, а не операторский `PASS_RISK` (P5)

- **Status:** active
- **Why:** `PASS_RISK` за известное ограничение инструмента (N6, обратная опись Rust) заставлял оператора подписывать риск заказчика, хотя это tool fact с уже заведённой задачей. Процесс должен сам связать аудит с задачей на инструмент, а не просить владельца продукта.
- **Decision:** проект ведёт tracked-реестр `gennady.tool-gaps.json` (`{version:1, gaps:[{id,title,status,tracking}]}`). Явный `[tool-gap: <id>]` валидируется в ЛЮБОМ verdict — и в gate-risk (`PASS_RISK`/`ENVIRONMENT_GATE_UNAVAILABLE`), и в чистом `PASS`, который предписывает директива аудита: зарегистрированный `open|tracked` gap нормализуется в `PASS [tool-gap: <id>]`; `tracking` попадает в receipt-вывод, durable link — сам receipt на владеющей спеке. Отклоняются без записи (риск остаётся операторским): незарегистрированный/`resolved` id, malformed marker (включая marker-shaped typo `[toolgap: …]`, `[tool-gap : …]`, `[tool_gap: …]`), marker на неверном verdict-контексте (не PASS/gate-risk), marker в `review-receipt` (аудит-only) и gate-risk с остаточным риском сверх известного gap (нельзя молча потерять хвост — его пишут как операторский verdict без marker). Verdict без marker маркер-free пишется как раньше — единственный путь «оператор подтверждает риск». Реестр читается fail-closed в `shared/sdd/tool-gap.ts` для verdict, который может нести tool-gap-факт: gate-risk префикс (даже без marker) или marker-shaped token; битый реестр поэтому не блокирует честный чистый PASS без marker. После tool-gap-нормализации verdict обязан быть терминальным токеном: `PASS`, `PASS_RISK [<note>]`, `reopened-Round-N` (audit — также `PASS [tool-gap: <id>]`); `FAIL`, произвольный текст и ненормализованный `PASS_RISK [tool-gap: …]` отклоняются до записи (`ERR_CLI_SDD_LOG_BAD_INVOCATION`).
- **Rejected:** операторская подпись для любого `PASS_RISK` — воспроизводит P5; автоматически заводить issue в трекере — у CLI нет авторитетного трекера, а `tracking` в реестре и есть durable-ссылка на задачу; угадывать gap по тексту — запрещено, нужен явный id.
- **Risk accepted:** проект может зарегистрировать gap, который на деле уже закрыт, и получить ложный PASS — поэтому `status: resolved` отклоняется, а реальность gap проверяется аудитом (реестр — декларация, не доказательство). Marker валидируется и на `PASS`, поэтому ранняя «PASS-ссылка» не обходит реестр. Receipt остаётся видимым в Decision Log/аудите как `[tool-gap: …]`.

</details>
<!--/SECTION:MODULE_DECISION_LOG-->

<!--SECTION:INTER_MODULE_DEPENDENCIES-->

## 8. Inter-Module Dependencies

- **Depends on:** `shared/common/parse-args.ts`, `shared/common/scratch-payload-file.ts`, `shared/sdd/section.ts`, `shared/sdd/ticket-resolve.ts`, `shared/sdd/audit-group.ts`, `shared/sdd/group-receipt.ts`, `shared/sdd/check.ts` (`checkSpecAuthoringDraft`), `shared/common/repo-file-identity.ts`, `shared/common/changed-files.ts` (`getHeadRef`), `shared/sdd/tool-guidance.ts`, `#logger`
- **Provides to:** `gennady.ts`; вызывается из `execute` (open/close Round), `phase-execution-protocol` (event-строки), scaffold/close-скиллов (`authoring-complete`, `audit-receipt`/`review-receipt`)
<!--/SECTION:INTER_MODULE_DEPENDENCIES-->
