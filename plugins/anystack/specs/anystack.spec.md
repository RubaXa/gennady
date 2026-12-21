# Module: plugins/anystack

## 1. Module Vision

`StackPlugin`-заглушка для репозиториев, у которых плагина нет: собственных гейтов не приносит, а весь список гейтов автор пишет в `stack.anystack.extraGates`. Термины (Gate, Scope, Capability, ENV_FAIL, VIOLATION, Run replica) — [stack.spec.md §2](../../../specs/stack/stack.spec.md).

Этот текст описывает frozen legacy runtime до U4. UV-07 target path регистрирует тот же plugin id как
пустой `VerifyPreset`: unowned file scope получает его только без explicit `stack.use`, readiness
остаётся visibly `BLOCKED` по `anystack:declarative-steps`, а произвольные target steps/phases
появятся в UV-22. Пустой preset никогда не является zero-step success.

**Parent scope:** [`stack`](../../../specs/stack/stack.spec.md) · **Локальность:** [`plugins`](../../../specs/plugins/plugins.spec.md) · **E2E-механизм:** [`stack/e2e`](../../../specs/stack/e2e/e2e.spec.md)

Зачем это нужно: экзотический стек (или монорепа с самодельным `make`-пайплайном) сегодня упирается в `NO_STACK_DETECTED` — `verify` отказывается работать, пока кто-нибудь не напишет плагин. Но всё, что репозиторию реально нужно от gennady, — это **исполнитель гейтов**: реплика прогона, вердикты, `envFail`-правила, таймауты, отчёт, JSON для оркестратора. Заглушка отдаёт это всё, не изобретая детекции. Цена: `id` плагина остаётся обязательным — это пространство имён гейтов (`anystack:build`) и ключ конфиг-секции.

Золотой пример:

```yaml
stack:
  anystack:
    extraGates:
      - id: build
        argv: [make, build]
      - id: test
        argv: [make, test]
        timeout: 20m
```

`stack.use` не нужен: плагин определяется в любом репозитории. Он остаётся полезен, когда нужно **исключить** остальные стеки — `use: [anystack]` в npm-репозитории отключит гейты node.

## 2. Capability Support

| Capability | Поддержка       | Комментарий                                                               |
| ---------- | --------------- | ------------------------------------------------------------------------- |
| `detect`   | ✅ всегда       | Возвращает detection для любого корня (§3)                                |
| `verify`   | ✅ обязательный | `planGates` возвращает пустой список; гейты добавляет конфиг              |
| `fix`      | ➖ не объявляет | Фиксер задаётся полем `fixer` у своего гейта (stack.spec §4.4)            |
| `gateIds`  | ✅ пустой       | Словарь гейтов пуст: `extraGates` не проверяются по нему (config.spec §3) |
| `target`   | ⚠️ blocked      | Empty DAG + required declarative-steps readiness до UV-22                 |

## 3. Detection

**Плагин определяется в любом репозитории** — и это осознанный выбор в пользу мультистековости: `anystack` не заменяет реальный стек, а сосуществует с ним. `anystack + node` — нормальный прогон: гейты из конфига исполняются рядом с npm-гейтами, и ничего не нужно объявлять в `stack.use`.

Что из этого следует и чем за это заплачено:

- **`NO_STACK_DETECTED` перестаёт достигаться по умолчанию.** Репозиторий, который не опознал ни один реальный плагин, теперь получает активный `anystack` без гейтов, то есть `ZERO_GATES` и код 1 вместо кода 5. Прогон, ничего не исполнивший, по-прежнему не успех, но **сообщение обязано нести подсказку**, которую раньше давал код 5, — иначе диагностика деградирует. Она перенесена в `ZERO_GATES` (stack.spec §8).
- **Код 5 остаётся достижимым через `use`**: `use: [golang]` в репозитории без `go.mod` даёт пустой набор активных плагинов. То есть «стек не найден» продолжает существовать там, где автор назвал ожидаемый стек явно.
- **Плагин обязан молчать, когда ему нечего запускать.** Он активен везде, поэтому его `summary` и `scope` в отчёте были бы шумом в каждом репозитории. Отчёт опускает стек, который не запланировал ни одного гейта, — правило общее, не про `anystack`: стек без гейтов не сообщает читателю ничего.
- `detect` не читает диск и не запускает процессов: возвращать нечего, кроме факта, что гейты придут из конфига.

## 4. Scope Resolution

`resolveScope` возвращает запрошенный режим как есть с примечанием, что скоуп ничего не сужает. Причина: гейт из конфига — это фиксированный `argv`, и что он прочитает, решает только его собственная команда. Флаги `--all`/`--only`/позиционные цели продолжают работать как фильтры **гейтов** (это уровень `verify`), но не превращаются в аргументы команды.

Target multistack planner считает `anystack` affected для unowned scope, но не добавляет его рядом с
реальным owner по умолчанию. Явный `stack.use` остаётся detected intersection: если он исключил
`anystack` и ни один selected plugin не владеет file scope, target planning fail-closed.

### 4a. Scope declaration (`stack.anystack.scope`)

In the target planner an explicit `stack.use: [<concrete>, anystack]` keeps anystack out of scopes it does not own: optional `stack.anystack.scope` is an array of repo-relative globs, and anystack participates in a files-scope only when at least one scope file matches one of them. An unset/empty list keeps the legacy always-affects behaviour; a scope without a file signal (`mode: all`, empty files) always includes anystack. Explicit globs narrow participation even when a root config file (`gennady.yaml`/`.gennadyrc`) is in scope, so config-only phases stay on their owning stack unless a glob matches. This lets a repository verify Swift/other unowned files through `verify.presets.anystack` without making every Rust/config-only phase pay for those gates. Malformed values are rejected at config load (`stack.anystack.scope: must be an array of non-empty repo-relative glob strings`).

## 5. Gates

**Gitignored-пути — рабочая зона гейтов.** Гейты исполняются в реальном дереве (stack.spec D-STACK-017), поэтому кэши сборки, сгенерированные проекты и прочие ignored-артефакты доступны гейту как есть — без деклараций и симлинков. Guard их не откатывает: они локальны по определению. Фикстура `any-ignored-workspace` закрепляет, что гейт видит ignored-путь; `any-dirty-tree` — что незакоммиченное состояние отвергается до исполнения (`DIRTY_TREE`, exit 4).

Собственных гейтов нет — `planGates` возвращает `[]`. Всё остальное приходит из `applyStackConfig` (stack.spec §4.6, FR-STACK-05) и получает полный паритет с built-in-гейтами (FR-STACK-15): `timeout`, `env`, `cwd`, `requires`, `fixer`, `envFail`, `outputMeansFailure`, `driftMeansFailure`.

**Выбран, но гейтов нет.** Прогон завершается `ZERO_GATES` и кодом 1: прогон, который ничего не исполнил, не является успехом. Синтетического «гейта-заглушки» здесь нет намеренно — гейт означает проверку, а отсутствие конфигурации проверкой не является.

## 6. Use Cases to Test (E2E-матрица)

| #   | Случай                                 | Ожидание                                                                                                   |
| --- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | Только `extraGates`, других стеков нет | гейты исполняются, `exit 0` (`any-extra-gates-only`)                                                       |
| 2   | Конфига нет вовсе                      | плагин активен, но гейтов нет: `ZERO_GATES`, `exit 1`, в `--json` `ok: false` (`any-detected-everywhere`)  |
| 3   | Выбран, `extraGates` пуст              | `ZERO_GATES`, `exit 1` (`any-no-gates-configured`)                                                         |
| 4   | `envFail`-правило на гейте из конфига  | `env-fail` + `hint` (`any-env-fail-rule`)                                                                  |
| 5   | Гейту доступен gitignored-путь (кэш)   | гейт читает ignored-файл в реальном дереве — `pass`, деклараций не требуется (§5, `any-ignored-workspace`) |
| 6   | Сосуществование с реальным стеком      | npm-репозиторий: гейты `anystack` и `node` исполняются в одном прогоне, `exit 0` (`any-with-node-stack`)   |
| 7   | Незакоммиченные изменения в дереве     | `DIRTY_TREE`, exit 4, ни один гейт не исполнен (`any-dirty-tree`)                                          |

## 7. Inter-Module Dependencies

- **Depends on:** [`stack`](../../../specs/stack/stack.spec.md) (`StackPlugin`, реестр, раннер), [`config`](../../../specs/config/config.spec.md) (`extraGates` и их валидация)
- **Sibling:** [`plugins/golang`](../../golang/specs/golang.spec.md), [`plugins/node`](../../node/specs/node.spec.md) — независимые зоны ответственности
- **Amends:** ничего — поведение «anystack распознаёт всё» уже вписано в `stack.spec` §3 (exit 5 недостижим без `use`/`--stack`) и §8.4 (`ZERO_GATES` несёт подсказку). Никакого признака `optIn` нет: плагин определяется всегда, opt-out — через `stack.use`

## 8. Handoff to Task Scaffolding

**Structural changes:** `StackId` пополняется `'anystack'`; `plugins/index.ts` регистрирует плагин; отчёт опускает стек без гейтов; `ZERO_GATES` получает подсказку.

**Поведение на границах** (как реализовано в `verify.cmd.ts` / `stack-registry.ts`):

- **`--stack=anystack` в репозитории без единого маркера** — работает: флаг действует как разовый `stack.use`, а `anystack` детектится в любом корне, поэтому exit 5 с ним недостижим. Без `extraGates` это `ZERO_GATES` и exit 1, с гейтами — обычный прогон.
- **`--only anystack:test` в мультистековом репозитории** — `--only` фильтрует гейты плана: гейты остальных стеков выпадают, а стек, у которого не осталось ни одного гейта, опускается из плана, отчёта и JSON. Селектор, не совпавший ни с одним гейтом плана, — `BAD_INVOCATION`, exit 4.
- **`use: [golang]` без `go.mod`** — валидно для строгой валидации конфига (FR-STACK-12 ловит только id, неизвестные реестру), но `detect` у `golang` вернёт null, активных плагинов не останется, и это `NO_STACK_DETECTED`, exit 5 (см. §3). `anystack` в такой `use`-список не входит, поэтому не спасает.

**Open risks:**

- **Подсказка в `ZERO_GATES` общая, а не про `anystack`.** Она называет `stack.<id>.extraGates`, потому что раннер не должен знать про конкретный плагин. Для автора, который ещё не написал гейты, этого достаточно; более адресный текст потребовал бы либо синтетического гейта (§5 — отклонено), либо доступа `detect` к конфигу.
- **Отчёт может стать пустым.** Если единственный активный стек — `anystack` без гейтов, в отчёте не останется ни строки про стеки: только `ZERO_GATES` с подсказкой. Правило одно на все поверхности — человеческий отчёт, `--plan` и `--json`, — поэтому «какие стеки определились» в этом случае не видно нигде. Это осознанный компромисс: стек, ничего не проверивший, не является частью прогона.
