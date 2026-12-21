# Rust stack plugin

## Contract boundary

The active Rust path is the target `StackPlugin.target` / `VerifyPreset` contract below — the one
`gennady verify` and `gennady sdd-verify` execute. The literal gate plan (`planRustGates`) and the
phase ladder (`shared/verify/presets/rust.ts`) are the compatibility facet that `sdd-state` /
`sdd-task` readiness, phase plans and receipt fingerprints read; both facets are built from the
same `rustCommands` argv set, so they cannot drift apart.

Rust is an **UNVERIFIED prototype**: the contracts are covered by temp-dir unit tests that never
execute `cargo`. No real toolchain run is part of the test suite or a release bar.

## Detection

The plugin detects a literal root `Cargo.toml` (`marker: Cargo.toml`). A nested manifest alone never
assigns the Rust plugin. `detect()` runs **no processes**: it reads manifests, checks config file
names and scans `PATH` entries, so planning works on a machine without a Rust toolchain.

Detected facts:

- `kind`: `workspace` when the root manifest has a `[workspace]` table, otherwise `crate`.
- `members`: `[workspace] members` minus `exclude`, read with a line-based parser (single- or
  multi-line string arrays). `*`/`?` globs such as `crates/*` are expanded through the file system
  within one path segment; a directory without its own `Cargo.toml` is dropped. A root `[package]`
  is the member `.`. Each member carries its literal `[package] name`.
- `toolchainFile` (`rust-toolchain.toml` or legacy `rust-toolchain`), `denyConfig` (`deny.toml`),
  `nextestConfig` (`.config/nextest.toml`), `clippyConfig` (`clippy.toml`/`.clippy.toml`),
  `rustfmtConfig` (`rustfmt.toml`/`.rustfmt.toml`).
- `tools`: `cargo`, `rustfmt`, `cargo-clippy`, `cargo-nextest`, `cargo-deny` resolved from `PATH`.

Missing `cargo` is a blocking `TOOLCHAIN_MISSING` diagnostic; missing `rustfmt` is
`RUSTFMT_MISSING`. Both name the `rustup` command that repairs the environment.

## Stack priority

Without `stack.use` detected stacks are ordered `swift > golang > rust > node > anystack`. A
repository that carries both `Cargo.toml` and a `package.json` (for example because gennady is an
npm devDependency) therefore has `rust` as its primary SDD stack, but `gennady verify` still plans
every detected stack: an undeclared `package.json` keeps participating and its missing npm scripts
block the run. Declare the intent once:

```yaml
stack:
  use: [rust]
```

With that, `sdd-state` readiness, phase plans and `verify` resolve to Rust only and no Node
npm-script brick is required.

## Scope

`all` and `changed` requests cover the whole workspace. A `files` request narrows cargo to
`-p <crate>` only when every `.rs` target sits inside a named member and no build definition
(`Cargo.toml`, `Cargo.lock`, toolchain pin, `.cargo/config.toml`, clippy/rustfmt/deny/nextest
config) is in scope. Any doubt widens to the whole workspace; a crate is never silently dropped.
Narrowing checks the owning crates only — dependents are covered by the whole-workspace `full` run.

## Full-profile gate plan (compatibility facet)

`rustPluginGates` and `resolveRustPreset(...).gateNames('full')` expose exactly the five
compatibility gates (`fmt`, `check`, `clippy`, `test`, `deny`) in order. The table also records the
opt-in `advisories` observation: it is not a compatibility gate and never appears in `full`. Every
gate argv below is a read-only observation; the only writer they declare is the `fmt` gate's
separate `fixer`, which runs only when the `fix` phase-ladder command is asked for.

| gate         | command                                                          | notes                                                                                     |
| ------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `fmt`        | `cargo fmt --all -- --check`                                     | fixer: `cargo fmt --all`                                                                  |
| `check`      | `cargo check --workspace --all-targets --locked`                 |                                                                                           |
| `clippy`     | `cargo clippy --workspace --all-targets --locked -- -D warnings` |                                                                                           |
| `test`       | `cargo test --workspace --locked`                                | `cargo nextest run --workspace --locked` with nextest                                     |
| `deny`       | `cargo deny check bans licenses sources`                         | planned only when a root `deny.toml` exists; offline-safe                                 |
| `advisories` | `cargo deny check advisories`                                    | opt-in `network` slice only; needs the advisory DB over the network; never part of `full` |

The read-only cargo gates pass `--locked` (via `-p <crate>` when narrowed): a stale or missing
`Cargo.lock` fails the gate instead of being silently created or rewritten. `fmt` cannot take it —
`cargo fmt` forwards unknown options to rustfmt and rejects `--locked`. The repair commands stay
unlocked (`clippy --fix` may legitimately refresh the lock, which is inside its write boundary; see
the target preset below).

An unrunnable gate stays visible with a skip reason. `stack.rust.skipGates` / `overrideGates` /
`extraGates` receive the standard `applyStackConfig` transform in the compatibility facet; the
target path rejects those removed pipeline fields and takes project commands and waivers from
`verify.presets.rust`.

## Target preset

One immutable DAG:

```text
clippy-fix → format-fix → fmt → check → clippy → test ─┬→ deny
                                                       ├→ advisories   (opt-in, network)
                                                       ├→ integration
                                                       └→ coverage
```

- `clippy-fix` (`cargo clippy --fix --allow-dirty --allow-staged --allow-no-vcs …`) and
  `format-fix` (`cargo fmt …`) are the only repair nodes. Rust repairs **lint first, then format**
  — the opposite of Node — because a clippy autofix can leave code that rustfmt still has to
  settle. Their write boundary is `**/*.rs` (plus `Cargo.lock` for clippy), never `target/`.
- Phase selection is dependency-closed, so the step lists are exact. `code` = `clippy-fix` →
  `format-fix` → `fmt` → `check` → `clippy` (5 steps); `unit` adds `test` (6); `full` adds
  `supply-chain`, i.e. `clippy-fix` → `format-fix` → `fmt` → `check` → `clippy` → `test` → `deny`
  (7 steps). Exactly the first two steps may write; the five that follow are read-only
  observations.
- `full` therefore is **not read-only**: it repairs before it observes, the same shape as Node's
  `full`, whose `code` tag also starts with `lint-fix`/`format-fix`. It stays zero-config and
  READY without YAML when the tools are present; the five read-only gate argv above are exactly
  its observation part.
- `deny` and `advisories` are `not-applicable` (declared disposition, skipped, not blocked)
  without a root `deny.toml`; neither may reach the executor as a missing command.
- `advisories` is the single rust observation that needs the network (the advisory database).
  It is deliberately **outside every default selector** — `code`, `unit`, `supply-chain` and
  `full` never select it — so the blocking SDD gate stays offline-safe. It runs only through the
  explicit opt-in `network` slice (`gennady verify --phase network`, or a project overlay that
  selects the `network` tag), and it is `not-applicable` without a root `deny.toml`. Phase
  selection is dependency-closed, so the planned `network` slice also carries `advisories`'
  already-declared prerequisites (`fmt`/`check`/`clippy`/`test`/`deny`); only the `advisories`
  step itself talks to the network.
- `integration` and `coverage` have no universal cargo identity: they are commandless and
  `BLOCKED` until the project sets `verify.presets.rust.steps.<id>.command`, and they stay outside
  `full`.
- `test` declares optional `cargo-test-summary-v1`/`cargo-test` statistics: libtest
  `test result:` lines are summed across test binaries and doctests, or the single cargo-nextest
  `Summary` line is read. Output with neither shape yields no statistics, never a fabricated count.

The legacy phase ladder maps the same commands: `fix` = `clippy-fix && format-fix`, `type-check` =
`check`, `test` = `test`.

Readiness derives from the selected dependency-closed slice and `PATH` facts only: `cargo` for
every step, `rustfmt` for the fmt steps, `cargo-clippy` for the clippy steps, `cargo-nextest` only
when nextest is configured, `cargo-deny` only when `deny.toml` exists. A missing tool is `BLOCKED`
with its `rustup`/`cargo install` hint. `sdd-state` readiness is the narrower phase-ladder duty:
ready when `cargo`, `rustfmt` **and** `cargo-clippy` are on `PATH` — the ladder's `fix` command
runs `cargo clippy --fix`, so cargo+rustfmt alone would claim a repair that cannot work.

A missing cargo subcommand or rustup component, a pinned toolchain that is not installed, and an
unreachable crates registry are `ENV_FAIL` signatures with a concrete repair; an ordinary compile,
lint or test failure is `FAIL`.

## Offline contract

The default zero-YAML gate — including the SDD phase ladder and `full` — runs no gate-owned
network check: `cargo fmt/check/clippy/test|nextest` run `--locked` against the existing lockfile,
and `deny` checks only `bans`, `licenses` and `sources`, which read local manifests and the local
`deny.toml`. Two honest caveats: `--locked` pins the lockfile, not the network — a cold local
cargo cache can still make cargo fetch crates from the registry (project-owned hardening:
`cargo --offline`/vendoring); and these commands never query the vulnerability database.

The vulnerability database is the one check that cannot be honest offline. It is therefore a
separate, explicit step (`advisories`, `network` slice), never selected silently:

- running the `network` slice offline fails at the environment level with a dedicated hint
  (advisory DB unreachable) — a visible `ENV_FAIL`, never a fabricated pass;
- a project that wants advisories as a normal gate opts in with a selector/phase overlay, and a
  project that does not want them can record an explicit waiver:
  `verify.presets.rust.steps.advisories.enabled: false` with a `reason` — the standard visible
  `WAIVED`/`DEGRADED` projection, no silent skip;
- the blocking SDD gate never depends on the network because it never selects `network`.

## Receipt environment

The phase-receipt fingerprint covers `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` /
`rust-toolchain`, `.cargo/config.toml`, `clippy.toml` / `.clippy.toml`, `rustfmt.toml` /
`.rustfmt.toml`, `deny.toml`, `.config/nextest.toml` and every workspace member's `Cargo.toml`.
A missing root `Cargo.toml` fails closed. Tool versions are not probed (no process is spawned).

## BDD scenario tracing

A Rust identifier cannot carry `[<ACR>-REQ-N] …`, so a Rust test's traceable name is the `///`
(or `//`) comment block immediately above its attribute block:

```rust
/// [IB-REQ-3] doctor reports a missing toolchain
#[test]
fn doctor_reports_missing_toolchain() {}
```

Every non-empty line of that contiguous block is a case name; a blank line breaks the block.
Without such a comment the function name is the case name. A test is a `fn` whose stacked
attributes include one whose path ends in `test`, `rstest`, `test_case`, `test_matrix` or
`wasm_bindgen_test` (so `#[tokio::test]` and friends qualify); `#[ignore]` makes it inactive.
Because unit tests live inline (`#[cfg(test)] mod tests`), every `.rs` file is a candidate for a
Test Scenario Coverage row, and Cargo's own `target/` directory (marked by `CACHEDIR.TAG`) is never
walked.

## Not covered

- No Rust verify-preset coverage command: `gennady testcov` reads Rust LCOV through the
  `llvm-cov-rust` adapter, but the rust preset's `coverage` step stays commandless/`BLOCKED` until
  the project declares its own command — testcov does not inject itself into gate planning.
- No Rust coding-rule file: a `.rs`-only phase selects no language rule (and not the frozen
  language-listed coding baseline).
- `gennady lint` inspects the JS/TS family only and `yagni` reports Rust symbols as
  unknown-visibility approximations without an accusation.

## Acceptance

### Opt-in completed-phase recheck

`sdd-verify --batch ... --recheck` is a separate, explicitly selected mode for DONE phases with
historical evidence of a successful full built-in Rust plan. It must run the built-in `fmt --check`,
`check`, strict `clippy -D warnings` and selected tests with their original scope and flags. Its
receipt identifies `recheck` and records only processes actually executed; historical evidence is
an eligibility prerequisite, never the new PASS. A custom, missing or uncertain plan falls back
to normal repair-first Verify. A failed recheck remains recorded and triggers a full Verify; the
batch still reports failure. Ordinary code/unit selectors, staged-candidate policy and hooks retain
their existing contracts.

- A root `Cargo.toml` workspace with `cargo`, `rustfmt` and `cargo-clippy` on `PATH` plans `code`,
  `unit` and `full` without YAML; nothing is executed during planning.
- `Cargo.toml` + script-less `package.json` + `stack.use: [rust]` resolves readiness, the phase
  ladder and full verify to Rust alone.
- On that same polyglot root `gennady testcov` selects `llvm-cov-rust` because the JS adapter has no
  available producer; if both platforms have an available producer the selection stays ambiguous.
  A polyglot root whose Rust match is blocked only by a project precondition (e.g. missing
  committed `Cargo.lock`) still selects `llvm-cov-rust`, so the honest `CARGO_LOCK_MISSING`
  diagnostic is shown instead of an ambiguity placeholder.
- Exact `.rs` Target Files narrow to `-p <crate>`; a manifest in scope widens to the workspace.
- A stale `Cargo.lock` fails `check`/`clippy`/`test` via `--locked` instead of being rewritten; only
  `clippy-fix` and `format-fix` may write.
- Missing tools block the selected slice with `rustup` guidance instead of a fabricated PASS.
