// @file: Contract tests for the Rust target DAG, readiness, and the mixed Cargo + package.json repo.
// @spec: CLI-VERIFY
// @consumers: CI

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { BUILTIN_PLUGINS } from '../../index.ts';
import { resolveReadinessAdapter } from '../../../shared/sdd/readiness.ts';
import { verificationGateNames } from '../../../shared/sdd/phase-verification-plan.ts';
import { loadStackConfig } from '../../../shared/verify/stack-config.ts';
import { detectRepoStack, primaryStackOf } from '../../../shared/verify/stack-detection.ts';
import { BUILTIN_GATE_IDS } from '../../../shared/verify/stack-registry.ts';
import { resolveMultistackVerifyPlan } from '../../../shared/verify/planning/resolve-multistack.ts';
import { resolvePreset } from '../../../shared/verify/presets/node.ts';
import { runLocalVerifyPlan } from '../../../shared/verify/execution/repair-loop.ts';
import { rustPlugin } from '../rust-plugin.ts';
import {
  WORKSPACE_FILES,
  commandLine,
  withGitRustRepo,
  withRustRepo,
  type FakeRustTool,
} from './rust-fixture.ts';

const TOOLS: readonly FakeRustTool[] = ['cargo', 'rustfmt', 'cargo-clippy'];

/** A Cargo workspace that also carries a script-less package.json (gennady as an npm devDependency). */
const MIXED_FILES: Readonly<Record<string, string>> = {
  ...WORKSPACE_FILES,
  'package.json': '{ "name": "mixed", "private": true, "devDependencies": { "gennady": "*" } }\n',
};
const USE_RUST = 'stack:\n  use: [rust]\n';

function resolve(
  root: string,
  phase: string,
  files: readonly string[] = []
): ReturnType<typeof resolveMultistackVerifyPlan> {
  return resolveMultistackVerifyPlan(root, phase, {
    homeDirectory: root,
    scope: files.length === 0 ? { mode: 'all', files: [] } : { mode: 'files', files },
  });
}

function planned(result: ReturnType<typeof resolve>): Record<string, string | null> {
  return Object.fromEntries(
    result.plan.steps.map((step) => [
      step.id,
      step.command === undefined ? null : commandLine(step.command.argv),
    ])
  );
}

describe('Rust target StackPlugin', () => {
  it('is registered as a built-in plugin with a target facet', () => {
    assert.strictEqual(
      BUILTIN_PLUGINS.find((plugin) => plugin.id === 'rust'),
      rustPlugin
    );
    assert.ok(rustPlugin.target);
    assert.deepEqual(BUILTIN_GATE_IDS['rust'], ['fmt', 'check', 'clippy', 'test', 'deny']);
  });

  it('full is clippy-fix → format-fix → fmt → check → clippy → test → deny, ready without YAML', () => {
    withRustRepo(
      { ...WORKSPACE_FILES, 'deny.toml': '[advisories]\n' },
      [...TOOLS, 'cargo-deny'],
      (root) => {
        const result = resolve(root, 'full');
        assert.deepEqual(planned(result), {
          'rust:clippy-fix':
            'cargo clippy --fix --allow-dirty --allow-staged --allow-no-vcs --workspace --all-targets',
          'rust:format-fix': 'cargo fmt --all',
          'rust:fmt': 'cargo fmt --all -- --check',
          'rust:check': 'cargo check --workspace --all-targets --locked',
          'rust:clippy': 'cargo clippy --workspace --all-targets --locked -- -D warnings',
          'rust:test': 'cargo test --workspace --locked',
          'rust:deny': 'cargo deny check bans licenses sources',
        });
        assert.equal(result.readiness.status, 'READY');
        assert.deepEqual(
          result.plan.steps.map((step) => step.id),
          [
            'rust:clippy-fix',
            'rust:format-fix',
            'rust:fmt',
            'rust:check',
            'rust:clippy',
            'rust:test',
            'rust:deny',
          ],
          'full repairs first, then observes in fmt → check → clippy → test → deny order'
        );
        assert.deepEqual(
          result.plan.steps.filter((step) => step.writes !== undefined).map((step) => step.id),
          ['rust:clippy-fix', 'rust:format-fix'],
          'only the two repair steps may write during full'
        );
        const effects = Object.fromEntries(result.plan.steps.map((step) => [step.id, step.effect]));
        assert.equal(effects['rust:clippy-fix'], 'repair');
        assert.equal(effects['rust:format-fix'], 'repair');
        assert.ok(
          result.plan.steps
            .filter((step) => step.effect !== 'repair')
            .every((step) => step.effect === 'observe' && step.writes === undefined)
        );
      }
    );
  });

  it('code and unit are dependency-closed slices; deny is not applicable without deny.toml', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      assert.deepEqual(Object.keys(planned(resolve(root, 'code'))), [
        'rust:clippy-fix',
        'rust:format-fix',
        'rust:fmt',
        'rust:check',
        'rust:clippy',
      ]);
      assert.deepEqual(Object.keys(planned(resolve(root, 'unit'))).at(-1), 'rust:test');
      const full = resolve(root, 'full');
      assert.equal(planned(full)['rust:deny'], null);
      assert.equal(full.readiness.status, 'READY');
      assert.equal(
        full.readiness.entries.find((entry) => entry.stepId === 'rust:deny')?.disposition,
        'not-applicable'
      );
    });
  });

  it('uses nextest only with .config/nextest.toml and then requires cargo-nextest', () => {
    withRustRepo({ ...WORKSPACE_FILES, '.config/nextest.toml': '' }, TOOLS, (root) => {
      const result = resolve(root, 'unit');
      assert.equal(planned(result)['rust:test'], 'cargo nextest run --workspace --locked');
      const blocked = result.readiness.entries.filter((entry) => entry.status === 'BLOCKED');
      assert.deepEqual(
        blocked.map((entry) => entry.requirementId),
        ['rust:tool:cargo-nextest:test']
      );
      assert.match(blocked[0]?.fix ?? '', /cargo install cargo-nextest/);
    });
  });

  it('narrows exact .rs phase files to -p <crate> and widens when a manifest is in scope', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const narrowed = planned(resolve(root, 'unit', ['crates/core/src/lib.rs']));
      assert.equal(narrowed['rust:check'], 'cargo check -p app-core --all-targets --locked');
      assert.equal(narrowed['rust:test'], 'cargo test -p app-core --locked');
      assert.equal(narrowed['rust:format-fix'], 'cargo fmt -p app-core');
      const widened = planned(
        resolve(root, 'unit', ['crates/core/src/lib.rs', 'crates/core/Cargo.toml'])
      );
      assert.equal(widened['rust:test'], 'cargo test --workspace --locked');
    });
  });

  it('narrows a root package boundary to root-owned sources and excludes member directories', () => {
    const rootPackageFiles = {
      ...WORKSPACE_FILES,
      'Cargo.toml':
        '[package]\nname = "root-app"\nversion = "0.1.0"\n\n[workspace]\nresolver = "2"\nmembers = [\n  "crates/*",\n]\n',
      'src/lib.rs': 'pub fn root() {}\n',
    };
    withRustRepo(rootPackageFiles, TOOLS, (root) => {
      const plan = resolve(root, 'code', ['src/lib.rs']);
      const fmt = plan.plan.steps.find((step) => step.id === 'rust:format-fix');
      assert.ok(fmt?.writes, 'the root-package repair must declare a write boundary');
      const include = fmt!.writes!.include;
      const exclude = fmt!.writes!.exclude ?? [];
      assert.ok(include.includes('src/**/*.rs'));
      assert.ok(!include.includes('**/*.rs'), 'root package must not claim a workspace-wide glob');
      assert.ok(
        exclude.some((glob) => glob.startsWith('crates/')),
        'member directories belong to their own packages'
      );
    });
  });

  it('keeps repair write boundaries inside the resolved package scope', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const narrowed = resolve(root, 'code', ['crates/core/src/lib.rs']);
      const narrowedSteps = Object.fromEntries(
        narrowed.plan.steps.map((step) => [step.id, step.writes?.include])
      );
      assert.deepEqual(narrowedSteps['rust:format-fix'], ['crates/core/**/*.rs']);
      assert.deepEqual(narrowedSteps['rust:clippy-fix'], ['crates/core/**/*.rs', 'Cargo.lock']);
      const wide = Object.fromEntries(
        resolve(root, 'code').plan.steps.map((step) => [step.id, step.writes?.include])
      );
      assert.deepEqual(wide['rust:format-fix'], ['**/*.rs']);
    });
  });

  it('readiness requires cargo-clippy because the fix ladder runs clippy --fix', () => {
    withRustRepo(WORKSPACE_FILES, ['cargo', 'rustfmt'], (root) => {
      const detected = detectRepoStack(root, null);
      const adapter = resolveReadinessAdapter(primaryStackOf(detected));
      assert.equal(adapter?.stack, 'rust');
      const readiness = adapter!.evaluate(adapter!.gather(root));
      assert.equal(readiness.ready, false);
      assert.match(readiness.missing.join('; '), /clippy \(rustup component add clippy\)/);
    });
  });

  it('blocks the selected slice with rustup guidance when the toolchain is absent', () => {
    withRustRepo(WORKSPACE_FILES, [], (root) => {
      const result = resolve(root, 'code');
      assert.equal(result.readiness.status, 'BLOCKED');
      assert.ok(Object.values(planned(result)).every((command) => command === null));
      const fixes = result.readiness.entries.flatMap((entry) => (entry.fix ? [entry.fix] : []));
      assert.ok(fixes.some((fix) => /rustup \(https:\/\/rustup\.rs\)/.test(fix)));
      assert.ok(fixes.some((fix) => /rustup component add rustfmt/.test(fix)));
    });
  });

  it('integration and coverage stay visibly blocked until the project declares a command', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const coverage = resolve(root, 'coverage');
      assert.equal(coverage.readiness.status, 'BLOCKED');
      assert.deepEqual(
        coverage.readiness.entries
          .filter((entry) => entry.status === 'BLOCKED')
          .map((entry) => entry.requirementId),
        ['rust:command:coverage']
      );
      assert.ok(!Object.keys(planned(resolve(root, 'full'))).includes('rust:coverage'));
    });
    withRustRepo(
      {
        ...WORKSPACE_FILES,
        'gennady.yaml':
          'verify:\n  presets:\n    rust:\n      steps:\n        coverage:\n          command:\n            argv: [cargo, llvm-cov, --workspace]\n            cwd: .\n',
      },
      TOOLS,
      (root) => {
        const coverage = resolve(root, 'coverage');
        assert.equal(coverage.readiness.status, 'READY');
        assert.equal(planned(coverage)['rust:coverage'], 'cargo llvm-cov --workspace');
      }
    );
  });
});

describe('mixed repository: Cargo.toml + package.json without gate scripts', () => {
  it('stack.use: [rust] resolves sdd-state readiness to rust and demands no npm bricks', () => {
    withRustRepo({ ...MIXED_FILES, 'gennady.yaml': USE_RUST }, TOOLS, (root) => {
      const loaded = loadStackConfig(root, BUILTIN_GATE_IDS, { homeDirectory: root });
      assert.deepEqual(loaded.errors, []);
      const detected = detectRepoStack(root, loaded.config);
      assert.deepEqual(detected.stacks, ['rust']);
      assert.equal(detected.source, 'config:stack.use');

      const adapter = resolveReadinessAdapter(primaryStackOf(detected));
      assert.equal(adapter?.stack, 'rust');
      const readiness = adapter!.evaluate(adapter!.gather(root));
      assert.equal(readiness.ready, true);
      assert.equal(readiness.level, 'ready');
      assert.deepEqual(readiness.missing, []);
      assert.equal(readiness.packageJsonPresent, false);
      assert.deepEqual(
        readiness.required.map((gate) => gate.name),
        ['fix', 'type-check', 'test']
      );
    });
  });

  it('stack.use: [rust] gives the rust phase ladder: clippy autofix, then cargo fmt', () => {
    withRustRepo({ ...MIXED_FILES, 'gennady.yaml': USE_RUST }, TOOLS, (root) => {
      const config = loadStackConfig(root, BUILTIN_GATE_IDS, { homeDirectory: root }).config;
      assert.deepEqual(verificationGateNames('code', false, 'rust', config), [
        'fix',
        'type-check',
        'test',
      ]);
      const preset = resolvePreset('rust', 'code', root, config)!;
      const strip = (command: string | null) =>
        (command ?? '').replaceAll(`${process.env['PATH']}/`, '');
      assert.equal(
        strip(preset.commandForGate('fix', {}, ['crates/core/src/lib.rs'])),
        'cargo clippy --fix --allow-dirty --allow-staged --allow-no-vcs -p app-core --all-targets && cargo fmt -p app-core'
      );
      assert.equal(
        strip(preset.commandForGate('type-check', {}, [])),
        'cargo check --workspace --all-targets --locked'
      );
      assert.equal(strip(preset.commandForGate('test', {}, [])), 'cargo test --workspace --locked');
    });
  });

  it('stack.use: [rust] plans full verify with rust steps only — no node step or requirement', () => {
    withRustRepo({ ...MIXED_FILES, 'gennady.yaml': USE_RUST }, TOOLS, (root) => {
      const result = resolve(root, 'full');
      assert.deepEqual(
        result.stacks.map((stack) => stack.plugin),
        ['rust']
      );
      assert.ok(result.plan.steps.every((step) => step.plugin === 'rust'));
      assert.ok(result.readiness.entries.every((entry) => entry.plugin === 'rust'));
      assert.equal(result.readiness.status, 'READY');
    });
  });

  it('accepts stack.rust.* in gennady.yaml and rejects an unknown rust gate id', () => {
    withRustRepo(
      { ...MIXED_FILES, 'gennady.yaml': `${USE_RUST}  rust:\n    skipGates: [clippy]\n` },
      TOOLS,
      (root) => {
        const loaded = loadStackConfig(root, BUILTIN_GATE_IDS, { homeDirectory: root });
        assert.deepEqual(loaded.errors, []);
      }
    );
    withRustRepo(
      { ...MIXED_FILES, 'gennady.yaml': `${USE_RUST}  rust:\n    skipGates: [vet]\n` },
      TOOLS,
      (root) => {
        const loaded = loadStackConfig(root, BUILTIN_GATE_IDS, { homeDirectory: root });
        assert.match(loaded.errors[0]?.path ?? '', /^stack\.rust\.skipGates/);
      }
    );
  });

  it('WITHOUT gennady.yaml rust is primary, node still participates, and the report names the stack.use fix', () => {
    withRustRepo(MIXED_FILES, TOOLS, (root) => {
      const detected = detectRepoStack(root, null);
      assert.deepEqual(detected.stacks, ['rust', 'node']);
      assert.equal(primaryStackOf(detected), 'rust');
      assert.equal(detected.source, 'marker:Cargo.toml,marker:package.json');

      // D-68 keeps the node stack blocking while it is detected; the run itself is honest, but the
      // cause used to be invisible. N2 adds a non-blocking, actionable narrowing hint.
      const result = resolve(root, 'full');
      assert.deepEqual(result.stacks.map((stack) => stack.plugin).sort(), ['node', 'rust']);
      assert.equal(result.readiness.status, 'BLOCKED');
      assert.ok(
        result.readiness.entries
          .filter((entry) => entry.status === 'BLOCKED')
          .every((entry) => entry.plugin === 'node')
      );
      const hint = result.readiness.entries.find(
        (entry) => entry.requirementId === 'node:policy:stack-use-hint'
      );
      assert.ok(hint, 'the report must explain how to narrow the detected stacks');
      assert.equal(hint.blocking, false);
      assert.match(hint.message, /multiple stacks detected \(rust, node\)/);
      assert.match(hint.fix ?? '', /stack\.use: \[rust\]/);
      assert.equal(fs.existsSync(path.join(root, 'gennady.yaml')), false);
    });
  });

  it('advisories are an opt-in network slice and never part of the offline-safe full gate', () => {
    withRustRepo(
      { ...WORKSPACE_FILES, 'deny.toml': '[advisories]\n' },
      [...TOOLS, 'cargo-deny'],
      (root) => {
        const full = resolve(root, 'full');
        assert.ok(!Object.keys(planned(full)).includes('rust:advisories'));
        assert.equal(planned(full)['rust:deny'], 'cargo deny check bans licenses sources');

        const network = resolve(root, 'network');
        assert.equal(
          planned(network)['rust:advisories'],
          'cargo deny check advisories',
          'the network slice is the only selector that runs advisories'
        );
        assert.equal(network.readiness.status, 'READY');
      }
    );
    // Without deny.toml the network slice is not-applicable, exactly like deny.
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const network = resolve(root, 'network');
      assert.equal(planned(network)['rust:advisories'], null);
    });
    // A mixed repo has no node `network` selector: only the declaring rust preset contributes
    // seeds, so the opt-in slice stays reachable without a bogus unknown-phase error.
    withRustRepo(
      { ...MIXED_FILES, 'deny.toml': '[advisories]\n' },
      [...TOOLS, 'cargo-deny'],
      (root) => {
        const network = resolve(root, 'network');
        assert.ok(Object.keys(planned(network)).every((id) => id.startsWith('rust:')));
        assert.equal(planned(network)['rust:advisories'], 'cargo deny check advisories');
      }
    );
  });
  it('network slice without deny.toml is not-applicable and executes to pass, not a missing command', async () => {
    await withGitRustRepo(WORKSPACE_FILES, [...TOOLS, 'cargo-deny'], async (root) => {
      const network = resolve(root, 'network');
      const disposition = network.readiness.entries.find(
        (entry) => entry.requirementId === 'rust:advisories:not-applicable'
      );
      assert.ok(disposition, 'readiness must declare advisories not-applicable without deny.toml');
      assert.equal(disposition.disposition, 'not-applicable');
      assert.equal(network.readiness.status, 'READY');

      const execution = await runLocalVerifyPlan(root, network.plan, network.readiness, {
        signalHandlers: false,
      });
      assert.equal(execution.problem, undefined);
      assert.equal(execution.verdict, 'pass');
      assert.deepEqual(
        execution.results.find((result) => result.stepId === 'rust:advisories')?.status,
        'skipped'
      );
    });
  });

  it('a node-only changed scope still reaches the rust-declared network selector', () => {
    withRustRepo(
      { ...MIXED_FILES, 'deny.toml': '[advisories]\n' },
      [...TOOLS, 'cargo-deny'],
      (root) => {
        const network = resolve(root, 'network', ['package.json']);
        assert.equal(
          planned(network)['rust:advisories'],
          'cargo deny check advisories',
          'the declaring rust preset must seed the network phase even when node owns the scope'
        );
        assert.ok(
          network.plan.steps.every((step) => step.plugin === 'rust'),
          'only the declaring preset contributes network steps'
        );
        assert.ok(
          network.stacks.some(
            (stack) => stack.plugin === 'rust' && stack.participation === 'dependency'
          )
        );
      }
    );
  });
});
