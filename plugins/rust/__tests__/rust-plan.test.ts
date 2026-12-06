// @file: Unit tests for Rust scope resolution and the literal full-profile gate plan.
// @spec: CLI-VERIFY
// @consumers: CI

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Gate } from 'gennady/stack';
import { detectRustProject, type RustProject } from '../rust-detect.logic.ts';
import { outputMatches } from '../../../shared/verify/plugin-api.ts';
import { RUST_GATE_ORDER, planRustGates } from '../rust-plan.logic.ts';
import { rustPlugin } from '../rust-plugin.ts';
import { isRustScopePath, resolveRustScope } from '../rust-scope.logic.ts';
import { WORKSPACE_FILES, commandLine, withRustRepo, type FakeRustTool } from './rust-fixture.ts';

const ALL_TOOLS: readonly FakeRustTool[] = ['cargo', 'rustfmt', 'cargo-clippy'];

function plan(root: string, targets: readonly string[] = []): Gate[] {
  const project = detectRustProject(root) as RustProject;
  const scope = resolveRustScope(project, {
    mode: targets.length > 0 ? 'files' : 'all',
    targets,
  });
  return planRustGates(project, scope, { pluginConfig: null });
}

function commands(gates: readonly Gate[]): Record<string, string | null> {
  return Object.fromEntries(
    gates.map((gate) => [gate.id, gate.skipped === null ? commandLine(gate.argv) : null])
  );
}

describe('resolveRustScope', () => {
  it('narrows exact .rs files to their owning crates and widens on any doubt', () => {
    withRustRepo(WORKSPACE_FILES, ALL_TOOLS, (root) => {
      const project = detectRustProject(root) as RustProject;
      const files = (targets: readonly string[]) =>
        resolveRustScope(project, { mode: 'files', targets }).packages;
      assert.deepEqual(files(['crates/core/src/lib.rs', 'README.md']), ['app-core']);
      assert.deepEqual(files(['crates/core/src/lib.rs', './crates/cli/src/main.rs']), [
        'app-cli',
        'app-core',
      ]);
      assert.equal(files(['crates/core/src/lib.rs', 'crates/core/Cargo.toml']), null);
      assert.equal(files(['crates/core/src/lib.rs', 'Cargo.lock']), null);
      assert.equal(files(['scripts/gen.rs']), null);
      assert.equal(files(['README.md']), null);
      assert.equal(resolveRustScope(project, { mode: 'all', targets: [] }).packages, null);
      assert.equal(resolveRustScope(project, { mode: 'changed', targets: [] }).packages, null);
    });
  });

  it('attributes root-package files to the root crate and nested ones to the deepest member', () => {
    withRustRepo(
      {
        ...WORKSPACE_FILES,
        'Cargo.toml': '[package]\nname = "root"\n\n[workspace]\nmembers = ["crates/*"]\n',
      },
      ALL_TOOLS,
      (root) => {
        const project = detectRustProject(root) as RustProject;
        const scope = resolveRustScope(project, {
          mode: 'files',
          targets: ['src/main.rs', 'crates/core/src/lib.rs'],
        });
        assert.deepEqual(scope.packages, ['app-core', 'root']);
      }
    );
  });

  it('classifies Rust sources and build definitions as stack scope paths', () => {
    for (const file of [
      'src/lib.rs',
      'Cargo.toml',
      'crates/core/Cargo.toml',
      'Cargo.lock',
      'rust-toolchain.toml',
      '.cargo/config.toml',
      'deny.toml',
      '.config/nextest.toml',
    ]) {
      assert.equal(isRustScopePath(file), true, file);
    }
    for (const file of ['package.json', 'README.md', 'src/app.swift', 'docs/Cargo.md']) {
      assert.equal(isRustScopePath(file), false, file);
    }
  });
});

describe('planRustGates', () => {
  it('plans fmt → check → clippy → test → deny with the exact whole-workspace commands', () => {
    withRustRepo({ ...WORKSPACE_FILES, 'deny.toml': '[advisories]\n' }, ALL_TOOLS, (root) => {
      const gates = plan(root);
      assert.deepEqual(
        gates.map((gate) => gate.id),
        ['fmt', 'check', 'clippy', 'test', 'deny']
      );
      assert.deepEqual(rustPlugin.gateIds, RUST_GATE_ORDER);
      assert.deepEqual(commands(gates), {
        fmt: 'cargo fmt --all -- --check',
        check: 'cargo check --workspace --all-targets --locked',
        clippy: 'cargo clippy --workspace --all-targets --locked -- -D warnings',
        test: 'cargo test --workspace --locked',
        deny: 'cargo deny check bans licenses sources',
      });
      assert.ok(gates.every((gate) => gate.stack === 'rust' && gate.cwd === root));
    });
  });

  it('skips deny without deny.toml and switches to nextest only with .config/nextest.toml', () => {
    withRustRepo(WORKSPACE_FILES, ALL_TOOLS, (root) => {
      const gates = plan(root);
      assert.match(gates.find((gate) => gate.id === 'deny')?.skipped ?? '', /no deny\.toml/);
      assert.equal(commands(gates)['test'], 'cargo test --workspace --locked');
    });
    withRustRepo(
      { ...WORKSPACE_FILES, '.config/nextest.toml': '[profile.default]\n' },
      ALL_TOOLS,
      (root) => {
        const test = plan(root).find((gate) => gate.id === 'test');
        assert.equal(commandLine(test?.argv ?? []), 'cargo nextest run --workspace --locked');
        assert.equal(test?.label, 'cargo nextest run');
      }
    );
  });

  it('replaces --workspace/--all with -p <crate> for exact phase files', () => {
    withRustRepo(
      { ...WORKSPACE_FILES, 'deny.toml': '', '.config/nextest.toml': '' },
      ALL_TOOLS,
      (root) => {
        assert.deepEqual(commands(plan(root, ['crates/core/src/lib.rs'])), {
          fmt: 'cargo fmt -p app-core -- --check',
          check: 'cargo check -p app-core --all-targets --locked',
          clippy: 'cargo clippy -p app-core --all-targets --locked -- -D warnings',
          test: 'cargo nextest run -p app-core --locked',
          deny: 'cargo deny check bans licenses sources',
        });
      }
    );
  });

  it('never mutates: the only repair is the fmt gate fixer', () => {
    withRustRepo(WORKSPACE_FILES, ALL_TOOLS, (root) => {
      const gates = plan(root);
      assert.equal(commandLine(gates[0]?.fixer?.argv ?? []), 'cargo fmt --all');
      for (const gate of gates) {
        assert.ok(!gate.argv.includes('--fix'), gate.id);
        if (gate.id !== 'fmt') assert.equal(gate.fixer, undefined, gate.id);
      }
    });
  });

  it('locks the lockfile on every read-only cargo verdict and never on a repair', () => {
    withRustRepo(WORKSPACE_FILES, ALL_TOOLS, (root) => {
      const gates = plan(root);
      for (const id of ['check', 'clippy', 'test'] as const) {
        const gate = gates.find((candidate) => candidate.id === id);
        assert.ok(gate?.argv.includes('--locked'), `${id} must pass --locked`);
      }
      // `cargo fmt` rejects --locked (it forwards unknown options to rustfmt), and `deny` is a
      // separate tool outside this finding's scope; neither gate may pretend to take it.
      assert.ok(!(gates.find((gate) => gate.id === 'fmt')?.argv ?? []).includes('--locked'));
      assert.ok(!(gates.find((gate) => gate.id === 'deny')?.argv ?? []).includes('--locked'));
      // The fmt fixer is a repair with no --locked option at all.
      assert.ok(!(gates[0]?.fixer?.argv ?? []).includes('--locked'));
    });
    withRustRepo(
      { ...WORKSPACE_FILES, '.config/nextest.toml': '' },
      [...ALL_TOOLS, 'cargo-nextest'],
      (root) => {
        const test = plan(root).find((gate) => gate.id === 'test');
        assert.ok(test?.argv.includes('--locked'), 'cargo nextest run must pass --locked');
      }
    );
  });

  it('keeps every gate visible but skipped, naming rustup, when cargo or rustfmt is missing', () => {
    withRustRepo(WORKSPACE_FILES, [], (root) => {
      const gates = plan(root);
      assert.equal(gates.length, 5);
      for (const gate of gates) {
        assert.match(gate.skipped ?? '', /rustup/, gate.id);
        assert.deepEqual(gate.argv, []);
      }
    });
    withRustRepo(WORKSPACE_FILES, ['cargo'], (root) => {
      const gates = plan(root);
      assert.match(gates[0]?.skipped ?? '', /rustup component add rustfmt/);
      assert.equal(gates[1]?.skipped, null);
    });
  });

  it('classifies a missing cargo subcommand or unreachable registry as the environment', () => {
    withRustRepo(WORKSPACE_FILES, ALL_TOOLS, (root) => {
      const test = plan(root).find((gate) => gate.id === 'test');
      const matches = (output: string) =>
        test?.envFail?.find((predicate) =>
          predicate({ exitCode: 101, timedOut: false, stdout: '', stderr: output, output })
        );
      assert.match(matches('error: no such command: `nextest`')?.hint ?? '', /cargo-nextest/);
      assert.match(
        matches("error: 'cargo-clippy' is not installed for the toolchain 'stable'")?.hint ?? '',
        /rustup component add/
      );
      assert.match(
        matches("error: toolchain '1.83.0-aarch64-apple-darwin' is not installed")?.hint ?? '',
        /rustup toolchain install/
      );
      assert.ok(matches('warning: spurious network error (3 tries remaining)'));
      assert.equal(matches('test tests::answer ... FAILED\nassertion failed'), undefined);
    });
  });
});

describe('offline supply-chain policy', () => {
  it('real advisory-database offline texts map to the opt-in/waive hint, not to the registry predicate', async () => {
    const plan = await import('../rust-plan.logic.ts');
    const advisoryIndex = plan.RUST_ENV_FAIL_SIGNATURES.findIndex((entry) =>
      /advisory/i.test(entry.pattern)
    );
    const registryIndex = plan.RUST_ENV_FAIL_SIGNATURES.findIndex((entry) =>
      /registry/i.test(entry.pattern)
    );
    assert.ok(advisoryIndex >= 0, 'a dedicated advisory-database network predicate must exist');
    assert.ok(registryIndex >= 0, 'the generic registry predicate must still exist');
    assert.ok(
      advisoryIndex < registryIndex,
      'the advisory predicate must precede the generic registry predicate'
    );
    const advisory = plan.RUST_ENV_FAIL_SIGNATURES[advisoryIndex]!;
    const registry = plan.RUST_ENV_FAIL_SIGNATURES[registryIndex]!;
    const realSamples = [
      'error: failed to fetch advisory database: error sending request for url (https://api.osv.dev)',
      'failed to update advisory database',
      'Error: failed to load advisory database',
      'unable to update advisory database',
      'could not load the advisory database',
      'error loading advisory database',
    ];
    for (const sample of realSamples) {
      assert.match(
        sample,
        new RegExp(advisory.pattern, 'm'),
        `advisory predicate missed: ${sample}`
      );
      assert.doesNotMatch(
        sample,
        new RegExp(registry.pattern, 'm'),
        `registry predicate captured an advisory failure: ${sample}`
      );
    }
    assert.match(advisory.hint, /opt-in|waived/);

    // First-match resolution over the ordered predicate list must pick the advisory hint.
    const predicates = plan.RUST_ENV_FAIL_SIGNATURES.map((signature) =>
      outputMatches(new RegExp(signature.pattern, 'm'), signature.hint)
    );
    const stderr = 'error: failed to update advisory database';
    const matched = predicates.find((predicate) =>
      predicate({ exitCode: 1, timedOut: false, stdout: '', stderr, output: stderr })
    );
    assert.match(matched?.hint ?? '', /opt-in|waived/);

    const commands = plan.RUST_ENV_FAIL_SIGNATURES.every(
      (entry) => !/cargo deny check bans licenses sources|deny\.toml/.test(entry.pattern)
    );
    assert.ok(commands, 'offline supply-chain argv never enters an env-fail predicate');
  });
});
