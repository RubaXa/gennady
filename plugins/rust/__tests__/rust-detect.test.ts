// @file: Unit tests for Rust project detection — workspace shape, members, configs, tools.
// @spec: CLI-VERIFY
// @consumers: CI

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectRustProject } from '../rust-detect.logic.ts';
import { rustPlugin } from '../rust-plugin.ts';
import { WORKSPACE_FILES, withRustRepo } from './rust-fixture.ts';

describe('detectRustProject', () => {
  it('returns null without a root Cargo.toml, even when a nested crate exists', () => {
    withRustRepo({ 'crates/core/Cargo.toml': '[package]\nname = "x"\n' }, ['cargo'], (root) => {
      assert.equal(detectRustProject(root), null);
      assert.equal(rustPlugin.detect(root), null);
    });
  });

  it('expands a multi-line `crates/*` members glob and skips directories without a manifest', () => {
    withRustRepo(WORKSPACE_FILES, ['cargo', 'rustfmt'], (root) => {
      const project = detectRustProject(root);
      assert.equal(project?.kind, 'workspace');
      assert.deepEqual(project?.members, [
        { dir: 'crates/cli', name: 'app-cli' },
        { dir: 'crates/core', name: 'app-core' },
      ]);
    });
  });

  it('honours literal members and workspace.exclude', () => {
    withRustRepo(
      {
        ...WORKSPACE_FILES,
        'Cargo.toml':
          '[workspace]\nmembers = ["crates/*", "tools/xtask"]\nexclude = ["crates/cli"]\n\n[workspace.dependencies]\nserde = "1"\n',
        'tools/xtask/Cargo.toml': "[package]\nname = 'xtask'\n",
      },
      ['cargo'],
      (root) => {
        assert.deepEqual(detectRustProject(root)?.members, [
          { dir: 'crates/core', name: 'app-core' },
          { dir: 'tools/xtask', name: 'xtask' },
        ]);
      }
    );
  });

  it('describes a single crate, and a workspace whose root is also a package', () => {
    withRustRepo({ 'Cargo.toml': '[package]\nname = "solo"\n' }, ['cargo'], (root) => {
      const project = detectRustProject(root);
      assert.equal(project?.kind, 'crate');
      assert.deepEqual(project?.members, [{ dir: '.', name: 'solo' }]);
    });
    withRustRepo(
      {
        ...WORKSPACE_FILES,
        'Cargo.toml': '[package]\nname = "root"\n\n[workspace]\nmembers = ["crates/core"]\n',
      },
      ['cargo'],
      (root) => {
        const project = detectRustProject(root);
        assert.equal(project?.kind, 'workspace');
        assert.deepEqual(project?.members, [
          { dir: '.', name: 'root' },
          { dir: 'crates/core', name: 'app-core' },
        ]);
      }
    );
  });

  it('records toolchain pin, deny, nextest, clippy and rustfmt configs', () => {
    withRustRepo(WORKSPACE_FILES, ['cargo'], (root) => {
      const bare = detectRustProject(root);
      assert.deepEqual(
        [
          bare?.toolchainFile,
          bare?.denyConfig,
          bare?.nextestConfig,
          bare?.clippyConfig,
          bare?.rustfmtConfig,
        ],
        [null, false, false, null, null]
      );
    });
    withRustRepo(
      {
        ...WORKSPACE_FILES,
        'rust-toolchain.toml': '[toolchain]\nchannel = "1.83.0"\n',
        'deny.toml': '[advisories]\n',
        '.config/nextest.toml': '[profile.default]\n',
        'clippy.toml': 'msrv = "1.83"\n',
        '.rustfmt.toml': 'edition = "2021"\n',
      },
      ['cargo'],
      (root) => {
        const project = detectRustProject(root);
        assert.deepEqual(
          [
            project?.toolchainFile,
            project?.denyConfig,
            project?.nextestConfig,
            project?.clippyConfig,
            project?.rustfmtConfig,
          ],
          ['rust-toolchain.toml', true, true, 'clippy.toml', '.rustfmt.toml']
        );
      }
    );
  });

  it('resolves tools from PATH only and names rustup when the toolchain is missing', () => {
    withRustRepo(WORKSPACE_FILES, [], (root) => {
      const project = detectRustProject(root);
      assert.equal(project?.tools.cargo.bin, null);
      assert.equal(project?.tools.rustfmt.bin, null);
      const blocking = project?.diagnostics.find((entry) => entry.code === 'TOOLCHAIN_MISSING');
      assert.equal(blocking?.blocking, true);
      assert.match(blocking?.fix ?? '', /rustup/);
      assert.match(
        project?.diagnostics.find((entry) => entry.code === 'RUSTFMT_MISSING')?.fix ?? '',
        /rustup component add rustfmt/
      );
    });
    withRustRepo(WORKSPACE_FILES, ['cargo', 'rustfmt'], (root) => {
      const project = detectRustProject(root);
      assert.match(project?.tools.cargo.bin ?? '', /\/cargo$/);
      assert.deepEqual(project?.diagnostics, []);
    });
  });

  it('plugin detection carries the marker, a readable summary and never needs cargo', () => {
    withRustRepo(WORKSPACE_FILES, [], (root) => {
      const detection = rustPlugin.detect(root);
      assert.equal(rustPlugin.marker, 'Cargo.toml');
      assert.equal(detection?.stack, 'rust');
      assert.ok(detection?.summary.some((line) => /members:\s+app-cli, app-core/.test(line)));
    });
  });
});
