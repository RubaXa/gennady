# Настройка проекта под SDD v2

> Когда нужно: `gennady sdd-state .` показал `READINESS=not-ready` — нет обязательных npm-скриптов (Node) или тулчейна стека (Go/Rust/Swift), и флоу остановился, не найдя чем верифицировать код.

Требования readiness зависят от стека, который `sdd-state` печатает в `[READINESS]` строкой `STACK=`. Стек определяется по маркеру в корне (`Package.swift`/Xcode → `swift`, `go.mod` → `golang`, `Cargo.toml` → `rust`, `package.json` → `node`) в порядке `swift > golang > rust > node`; явный `stack.use` в `gennady.yaml` сужает выбор. npm-скрипты нужны **только Node-проекту** — остальные стеки описаны в разделе [«Не-Node стеки»](#не-node-стеки) ниже.

Node-проект обязан объявить в `package.json#scripts` восемь точных «кирпичей» readiness:

| скрипт          | назначение                                                                   |
| --------------- | ---------------------------------------------------------------------------- |
| `type-check`    | проверка типов без эмита (`tsc --noEmit`); принимается написание `typecheck` |
| `test`          | прогон тестов                                                                |
| `test:coverage` | тесты с покрытием, пишет отчёт в `coverage/`                                 |
| `format`        | форматтер в режиме **проверки** — read-only, без записи                      |
| `format:fix`    | форматтер в режиме записи — обязан нести `--write`/`--fix`/`--autofix`       |
| `lint`          | линт, **в цепочке которого вызывается `gennady` lint** (DbC), read-only      |
| `lint:fix`      | автофикс линтера — обязан нести `--write`/`--fix`/`--autofix`                |
| `fix`           | единая whole-project починка: `format:fix`, затем `lint:fix`, с roots здесь  |

Ключевая пара — `format` / `format:fix` (и так же `lint` / `lint:fix`): проверяющий скрипт не должен ничего переписывать, а чинящий обязан. Скрипт `format`, который на самом деле пишет (`prettier --write .`), — ошибка конфигурации, а не мелочь: лестница использует его как read-only ступень финального вердикта.

Фаза передаёт `sdd-verify` точные Target Files через проектные repair bricks. Поэтому реальные `format:fix`/`lint:fix` объявляются как command prefixes: write-switch стоит последним, а цели добавляет вызывающий. Статическая проверка честно ловит shell-chain и очевидные `.`/directory/glob operands, но не может универсально отличить точечный baked target от tool config/subcommand. Обязательный whole-project `fix` сам передаёт широкие roots. Затем types/tests запускаются один раз.

## Минимальный пример

```json
{
  "scripts": {
    "type-check": "tsc --noEmit",
    "test": "node --import tsx --test",
    "test:coverage": "c8 --reporter=json node --import tsx --test",
    "format": "prettier --check .",
    "format:fix": "prettier --write",
    "lint": "gennady lint src/",
    "lint:fix": "eslint --fix",
    "check": "npx gennady verify --phase full",
    "fix": "npm run format:fix -- . && npm run lint:fix -- src/"
  }
}
```

`lint` может достигать `gennady` напрямую или через `npm run <x>`-цепочку — это и проверяет sdd-state (`lint→gennady`).

## Не-Node стеки

Go, Rust и Swift не используют npm-скрипты: гейты берутся из встроенного плагина стека, а `READINESS` зависит только от наличия тулчейна в `PATH`.

| стек     | маркер в корне          | `READINESS=ready`, когда                                                                       |
| -------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| `golang` | `go.mod`                | в `PATH` есть `go` и `gofmt`                                                                   |
| `rust`   | `Cargo.toml`            | в `PATH` есть `cargo`, `rustfmt` и `cargo-clippy` (ставятся через [rustup](https://rustup.rs)) |
| `swift`  | `Package.swift` / Xcode | работают `swift`/`xcodebuild` и доступны format/build/test гейты                               |

Rust-плагин планирует `cargo fmt --all -- --check` → `cargo check --workspace --all-targets --locked` → `cargo clippy --workspace --all-targets --locked -- -D warnings` → `cargo test --workspace --locked` (или `cargo nextest run --workspace --locked`, если есть `.config/nextest.toml`) → `cargo deny check bans licenses sources` (только при наличии `deny.toml`; офлайн-безопасно). Проверка уязвимостей — отдельный opt-in шаг `cargo deny check advisories` в слайсе `network`, в `full` не входит. `--locked` есть только у read-only-гейтов: устаревший `Cargo.lock` валит гейт, а не перезаписывается. Полный профиль (`full`) сначала чинит, затем наблюдает — как и у Node: «сначала линтер, потом форматтер» — `cargo clippy --fix`, затем `cargo fmt`.

Если рядом с `Cargo.toml` лежит `package.json` (например, только ради `gennady` в `devDependencies`), Node-плагин тоже детектится и `gennady verify` потребует его npm-скрипты. Объявите стек явно в `gennady.yaml` — после этого readiness, фазовая лестница и полный verify идут только по Rust:

```yaml
stack:
  use: [rust]
```

Имя Rust-теста не может нести `[<ACR>-REQ-N]`, поэтому для трассировки BDD-сценария каноническим именем теста служит строка `///` (или `//`) непосредственно над блоком атрибутов; без комментария — имя функции:

```rust
/// [IB-REQ-3] doctor reports a missing toolchain
#[test]
fn doctor_reports_missing_toolchain() {}
```

В Test Scenario Coverage это строка:

```markdown
- <сценарий> → `crates/core/src/doctor.rs` :: `[IB-REQ-3] doctor reports a missing toolchain`
```

## Три уровня готовности

Уровни ниже описывают Node-кирпичи; у не-Node стеков заглушек нет — только `ready` или `not-ready` со списком недостающих инструментов.

`sdd-state` различает три состояния, а не два:

- `not-ready` — каких-то кирпичей нет вовсе (включая public `fix`), `format`/`lint` пишут, repair leaf не мутирует/содержит очевидный broad target, либо `fix` нарушает formatter→linter order. Кодовые фазы не идут.
- `provisional` — все восемь объявлены, но часть из них — заглушки. Bootstrap/config/doc-фазы и `scaffold` идут; кодовые фазы ждут реальные инструменты.
- `ready` — все восемь реальные. Только здесь исполняются кодовые фазы.

Заглушки — легальный промежуточный шаг: они позволяют разложить проект по спекам и нарезать тикеты до того, как выбран тулинг. Заменяет их infra-флоу, и `sdd-state` печатает список оставшихся заглушек — это и есть его список работ.

## Проверка

```bash
gennady sdd-state .
```

`[READINESS]` покажет `✔` по каждому требуемому скрипту, `lint→gennady ✔` и итоговую строку `READINESS=ready` (либо `provisional` со списком заглушек).

Если тулинга ещё нет вообще — заведите infrastructure-scope: `gennady` → роутер → infra-флоу (ставит TS / тест-раннер / линт / формат целиком, со спекой). Этот гайд — быстрый фикс под уже существующий тулинг.
