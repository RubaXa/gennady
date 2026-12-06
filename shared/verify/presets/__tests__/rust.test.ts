// @file: shared/verify/presets/__tests__/rust.test.ts
// @spec: SHARED
// @consumers: N/A
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import {
  WORKSPACE_FILES,
  commandLine,
  withRustRepo,
} from '../../../../plugins/rust/__tests__/rust-fixture.ts';
import { resolveRustPreset, rustPluginGates, rustVerificationEnvironmentState } from '../rust.ts';

const TOOLS = ['cargo', 'rustfmt', 'cargo-clippy'] as const;

function strip(command: string | null): string {
  return (command ?? '').replaceAll(`${process.env['PATH']}/`, '');
}

describe('rust preset', () => {
  it('maps phases to the shared ladder and reserves plugin gates for full', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const preset = resolveRustPreset(root);
      assert.equal(preset.stack, 'rust');
      assert.deepEqual(preset.gateNames('setup', false), []);
      assert.deepEqual(preset.gateNames('code', false), ['fix', 'type-check', 'test']);
      assert.deepEqual(preset.gateNames('test', true), ['fix', 'type-check', 'test']);
      assert.deepEqual(preset.gateNames('full', false), ['fmt', 'check', 'clippy', 'test', 'deny']);
      assert.deepEqual(preset.requiredGateNames('full', false), ['fmt', 'check', 'clippy', 'test']);
      assert.ok(preset.fullGates?.().every((gate) => gate.stack === 'rust'));
    });
  });

  it('renders fix as clippy autofix THEN cargo fmt — lint-fix before format', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const preset = resolveRustPreset(root);
      assert.equal(
        strip(preset.commandForGate('fix', {}, [])),
        'cargo clippy --fix --allow-dirty --allow-staged --allow-no-vcs --workspace --all-targets && cargo fmt --all'
      );
      assert.equal(
        strip(preset.commandForGate('type-check', {}, ['crates/cli/src/main.rs'])),
        'cargo check -p app-cli --all-targets --locked'
      );
      assert.equal(
        strip(preset.commandForGate('test', {}, ['README.md'])),
        'cargo test --workspace --locked'
      );
    });
  });

  it('has no runnable phase command without the toolchain', () => {
    withRustRepo(WORKSPACE_FILES, [], (root) => {
      const preset = resolveRustPreset(root);
      for (const gate of ['fix', 'type-check', 'test']) {
        assert.equal(preset.commandForGate(gate, {}, []), null, gate);
      }
    });
    withRustRepo(WORKSPACE_FILES, ['cargo'], (root) => {
      const preset = resolveRustPreset(root);
      assert.equal(preset.commandForGate('fix', {}, []), null);
      assert.notEqual(preset.commandForGate('type-check', {}, []), null);
    });
  });

  it('applies the standard stack-config transforms: skipGates and overrideGates', () => {
    withRustRepo({ ...WORKSPACE_FILES, 'deny.toml': '' }, TOOLS, (root) => {
      const config = {
        rust: {
          skipGates: ['clippy'],
          overrideGates: { test: { argv: ['cargo', 'test', '--workspace', '--locked'] } },
        },
      };
      const gates = rustPluginGates(root, config);
      assert.match(gates.find((gate) => gate.id === 'clippy')?.skipped ?? '', /skipGates/);
      assert.equal(
        commandLine(gates.find((gate) => gate.id === 'test')?.argv ?? []),
        'cargo test --workspace --locked'
      );
      const preset = resolveRustPreset(root, config);
      assert.equal(preset.commandForGate('test', {}, []), 'cargo test --workspace --locked');
      assert.equal(preset.commandForGate('clippy', {}, []), null);
    });
  });

  it('skips each half of `fix` independently instead of disabling both repairs', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const withoutClippy = resolveRustPreset(root, { rust: { skipGates: ['clippy'] } });
      assert.equal(strip(withoutClippy.commandForGate('fix', {}, [])), 'cargo fmt --all');
      const withoutFmt = resolveRustPreset(root, { rust: { skipGates: ['fmt'] } });
      assert.equal(
        strip(withoutFmt.commandForGate('fix', {}, [])),
        'cargo clippy --fix --allow-dirty --allow-staged --allow-no-vcs --workspace --all-targets'
      );
      const withoutBoth = resolveRustPreset(root, {
        rust: { skipGates: ['clippy', 'fmt'] },
      });
      assert.equal(withoutBoth.commandForGate('fix', {}, []), null);
    });
  });

  it('fingerprints manifests, lock, toolchain pin, tool configs and every member manifest', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      const state = () => rustVerificationEnvironmentState(root);
      const baseline = state();
      assert.equal(baseline.ok, true);
      assert.deepEqual(state(), baseline);

      const inputs: readonly (readonly [string, string])[] = [
        ['Cargo.lock', '# lock v2\n'],
        ['rust-toolchain.toml', '[toolchain]\nchannel = "1.83.0"\n'],
        ['rust-toolchain', '1.82.0\n'],
        ['.cargo/config.toml', '[build]\nrustflags = ["-D", "warnings"]\n'],
        ['clippy.toml', 'msrv = "1.83"\n'],
        ['rustfmt.toml', 'max_width = 100\n'],
        ['deny.toml', '[advisories]\n'],
        ['.config/nextest.toml', '[profile.default]\n'],
        ['crates/core/Cargo.toml', '[package]\nname = "app-core"\nversion = "0.2.0"\n'],
      ];
      let previous = baseline;
      for (const [file, content] of inputs) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), content);
        const next = state();
        assert.equal(next.ok, true, file);
        assert.notDeepEqual(next, previous, `${file} must change the fingerprint`);
        previous = next;
      }

      writeFileSync(join(root, 'crates/core/src/lib.rs'), 'pub fn answer() -> u32 {\n    43\n}\n');
      writeFileSync(join(root, 'README.md'), '# unrelated\n');
      assert.deepEqual(state(), previous, 'sources and docs are not environment state');
    });
  });

  it('fails closed when the root Cargo.toml is missing', () => {
    withRustRepo(WORKSPACE_FILES, TOOLS, (root) => {
      rmSync(join(root, 'Cargo.toml'));
      const state = rustVerificationEnvironmentState(root);
      assert.equal(state.ok, false);
      assert.match(state.ok ? '' : state.issue, /'Cargo\.toml' is missing/);
    });
  });
});
