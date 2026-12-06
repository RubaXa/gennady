// @file: Turn a detected Cargo project plus a scope into an ordered, non-mutating gate plan.
// @spec: CLI-VERIFY
// @consumers: rust-plugin, rust-target.logic, presets/rust, stack-config (gate id list)

import type { EnvFailPredicate, Gate, GatePlanOptions } from 'gennady/stack';
import { outputMatches } from '../../shared/verify/plugin-api.ts';
import type { RustProject } from './rust-detect.logic.ts';
import type { RustScope } from './rust-scope.logic.ts';

/** Identifier of a built-in rust gate. */
export type RustGateId = 'fmt' | 'check' | 'clippy' | 'test' | 'deny';

/** Built-in rust gates in run order — the cheapest verdict first, the supply-chain audit last. */
export const RUST_GATE_ORDER: readonly RustGateId[] = ['fmt', 'check', 'clippy', 'test', 'deny'];

/** Default per-gate timeouts in ms — a cold `cargo` build dominates check, clippy and test. */
export const RUST_GATE_TIMEOUTS_MS: Readonly<Record<RustGateId, number>> = {
  fmt: 2 * 60_000,
  check: 15 * 60_000,
  clippy: 15 * 60_000,
  test: 30 * 60_000,
  deny: 5 * 60_000,
};

/**
 * Environment failures shared by every cargo gate: a missing subcommand/component, a missing
 * pinned toolchain, or an unreachable registry. None of them is a finding about the code.
 */
export const RUST_ENV_FAIL_SIGNATURES: readonly {
  /** @purpose Multi-line regular expression source matched against combined output. */
  readonly pattern: string;
  /** @purpose Concrete repair of the environment. */
  readonly hint: string;
}[] = [
  {
    pattern:
      "^error: no such (?:sub)?command: `?(?:fmt|clippy)`?|'cargo-(?:fmt|clippy)(?:\\.exe)?' is not installed for the toolchain",
    hint: 'install the missing component: `rustup component add rustfmt clippy`',
  },
  {
    pattern: '^error: no such (?:sub)?command: `?nextest`?',
    hint: 'install the runner: `cargo install cargo-nextest --locked` (or remove .config/nextest.toml to fall back to cargo test)',
  },
  {
    pattern: '^error: no such (?:sub)?command: `?deny`?',
    hint: 'install the auditor: `cargo install cargo-deny --locked`',
  },
  {
    pattern:
      "^error: toolchain '[^']+' is not installed|rustup could not choose a version of cargo",
    hint: 'install the pinned toolchain: `rustup toolchain install` in the repository root',
  },
  {
    pattern:
      'failed to (?:update|load|fetch|get|download) .*(?:advisory|advisories|advisory-db|vulnerability)|(?:unable to|could not) (?:update|load|fetch) (?:the )?(?:advisory|advisories|vulnerability)(?: database)?|error (?:fetching|loading|updating) (?:the )?(?:advisory|advisories)',
    hint: 'the advisory database needs network: run `cargo deny check advisories` online, or keep it opt-in/waived via verify.presets.rust.steps.advisories.enabled: false with a reason — the default SDD gate never selects it',
  },
  {
    pattern:
      'failed to (?:download|fetch|get) .*(?:registry|index|crates\\.io)|[Cc]ould not resolve host|spurious network error|failed to query replaced source registry|unable to update registry',
    hint: 'restore access to the configured crates registry or mirror and retry',
  },
];

const RUST_ENV_FAIL: readonly EnvFailPredicate[] = RUST_ENV_FAIL_SIGNATURES.map((signature) =>
  outputMatches(new RegExp(signature.pattern, 'm'), signature.hint)
);

/**
 * @purpose Every cargo argv the rust stack runs, for one project and scope.
 * @invariant Read-only verdicts pass `--locked`, so a stale lockfile fails instead of being
 *   rewritten. Repairs stay unlocked: `clippy --fix` may refresh the lock, `cargo fmt` rejects the
 *   flag.
 * @consumer rust-plan.logic, rust-target.logic, presets/rust (through `rustCommands`)
 */
type RustCommands = {
  /** @purpose `cargo fmt … -- --check` — read-only formatting verdict. */
  readonly fmt: readonly string[];
  /** @purpose `cargo fmt …` — the formatting repair. */
  readonly fmtFix: readonly string[];
  /** @purpose `cargo check … --all-targets --locked`. */
  readonly check: readonly string[];
  /** @purpose `cargo clippy … --all-targets --locked -- -D warnings` — read-only lint verdict. */
  readonly clippy: readonly string[];
  /** @purpose `cargo clippy --fix …` — the lint repair; runs BEFORE `fmtFix`. */
  readonly clippyFix: readonly string[];
  /** @purpose `cargo nextest run …` when nextest is configured, else `cargo test …`, both `--locked`. */
  readonly test: readonly string[];
  /** @purpose `cargo deny check bans licenses sources` — always workspace-wide, offline-safe. */
  readonly deny: readonly string[];
  /** @purpose `cargo deny check advisories` — opt-in network step for the vulnerability database. */
  readonly advisories: readonly string[];
};

/**
 * @purpose Build the cargo argv set for a scope; `-p <crate>` replaces `--workspace`/`--all`.
 * @param project Detected project.
 * @param scope Resolved scope.
 * @returns The argv set, or null when cargo itself is not on PATH.
 */
export function rustCommands(project: RustProject, scope: RustScope): RustCommands | null {
  const cargo = project.tools.cargo.bin;
  if (cargo === null) return null;
  const selected = scope.packages?.flatMap((name) => ['-p', name]) ?? null;
  const build = selected ?? ['--workspace'];
  const format = selected ?? ['--all'];
  return {
    fmt: [cargo, 'fmt', ...format, '--', '--check'],
    fmtFix: [cargo, 'fmt', ...format],
    check: [cargo, 'check', ...build, '--all-targets', '--locked'],
    clippy: [cargo, 'clippy', ...build, '--all-targets', '--locked', '--', '-D', 'warnings'],
    clippyFix: [
      cargo,
      'clippy',
      '--fix',
      '--allow-dirty',
      '--allow-staged',
      '--allow-no-vcs',
      ...build,
      '--all-targets',
    ],
    test: project.nextestConfig
      ? [cargo, 'nextest', 'run', ...build, '--locked']
      : [cargo, 'test', ...build, '--locked'],
    deny: [cargo, 'deny', 'check', 'bans', 'licenses', 'sources'],
    advisories: [cargo, 'deny', 'check', 'advisories'],
  };
}

const GATE_LABELS: Readonly<Record<RustGateId, string>> = {
  fmt: 'cargo fmt --check',
  check: 'cargo check',
  clippy: 'cargo clippy -D warnings',
  test: 'cargo test',
  deny: 'cargo deny check bans licenses sources',
};

function gate(
  project: RustProject,
  id: RustGateId,
  argv: readonly string[] | null,
  skipReason: string | null,
  extra: Partial<Gate> = {}
): Gate {
  return {
    id,
    stack: 'rust',
    label: id === 'test' && project.nextestConfig ? 'cargo nextest run' : GATE_LABELS[id],
    argv: skipReason === null && argv !== null ? argv : [],
    cwd: project.root,
    timeoutMs: RUST_GATE_TIMEOUTS_MS[id],
    outputMeansFailure: false,
    envFail: RUST_ENV_FAIL,
    ...(skipReason === null ? extra : {}),
    skipped: skipReason,
  };
}

/**
 * @purpose Plan the rust gate list for a project and scope.
 * @invariant Gates never mutate: `fmt` is `--check`, clippy has no `--fix`, lockable verdicts pass
 *   `--locked` so a stale lockfile fails, not rewritten. Only the `fmt` fixer repairs; unrunnable
 *   gates keep skip reasons; `deny` needs `deny.toml`.
 * @param project Detected Rust project.
 * @param scope Resolved scope deciding `--workspace` versus `-p <crate>`.
 * @param _options Config is applied by the shared stack-config engine after planning.
 * @returns Ordered gate plan.
 */
export function planRustGates(
  project: RustProject,
  scope: RustScope,
  _options: GatePlanOptions
): Gate[] {
  const commands = rustCommands(project, scope);
  const noCargo =
    commands === null
      ? 'cargo not found in PATH — install the Rust toolchain with rustup (https://rustup.rs)'
      : null;
  const noRustfmt =
    project.tools.rustfmt.bin === null
      ? 'rustfmt not found in PATH — run `rustup component add rustfmt`'
      : null;

  return RUST_GATE_ORDER.map((id) => {
    if (id === 'fmt') {
      return gate(
        project,
        id,
        commands?.fmt ?? null,
        noCargo ?? noRustfmt,
        commands === null
          ? {}
          : {
              fixer: {
                argv: commands.fmtFix,
                cwd: project.root,
                timeoutMs: RUST_GATE_TIMEOUTS_MS.fmt,
              },
            }
      );
    }
    if (id === 'deny') {
      return gate(
        project,
        id,
        commands?.deny ?? null,
        noCargo ?? (project.denyConfig ? null : 'no deny.toml at the repository root')
      );
    }
    return gate(project, id, commands?.[id] ?? null, noCargo);
  });
}
