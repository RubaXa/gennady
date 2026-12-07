// @file: Acceptance tests for the Rust lint observation/repair runner.
// @spec: CLI-LINT
// @consumers: LintCommand

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  ERR_CLI_LINT_RUST_CLIPPY,
  ERR_CLI_LINT_RUSTFMT,
  ERR_CLI_LINT_RUST_MANIFEST,
  ERR_CLI_LINT_RUST_MODULE_GRAPH,
  ERR_CLI_LINT_RUST_TOOLCHAIN,
} from '../lint.types.ts';
import {
  cargoContextFor,
  groupByWorkspace,
  lintRustFiles,
  type RustLintExecutor,
  type RustLintProcessResult,
} from '../rust-lint.ts';

type Call = { command: string; args: readonly string[]; cwd: string };
type CannedResult = (call: Call) => RustLintProcessResult;

class FakeExecutor implements RustLintExecutor {
  readonly calls: Call[] = [];
  constructor(private readonly answer: CannedResult) {}
  run(command: string, args: readonly string[], cwd: string): RustLintProcessResult {
    const call = { command, args, cwd };
    this.calls.push(call);
    return this.answer(call);
  }
}

const ok: RustLintProcessResult = { status: 0, stdout: '', stderr: '' };

function dirnameOf(file: string): string {
  return dirname(file);
}
const failure = (stdout: string, stderr = ''): RustLintProcessResult => ({
  status: 1,
  stdout,
  stderr,
});

describe('Rust lint runner', () => {
  let root: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'rust-lint-'));
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function cargoPackage(name: string, extra = ''): { dir: string; file: string } {
    const dir = join(root, name);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'Cargo.toml'),
      `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\n${extra}`
    );
    const file = join(dir, 'src', 'lib.rs');
    writeFileSync(file, '//! test\n');
    return { dir, file };
  }

  it('maps rustfmt and clippy diagnostics to typed lint errors', () => {
    const { file } = cargoPackage('single');
    const executor = new FakeExecutor((call) => {
      if (call.command === 'rustfmt') return failure('', `Diff in ${file} at line 3:\n-a\n+b\n`);
      return failure(`${file}:2:5: error[clippy::unwrap_used]: used unwrap\n`);
    });
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.deepEqual(
      result.errors.map(({ code }) => code),
      [ERR_CLI_LINT_RUSTFMT, ERR_CLI_LINT_RUST_CLIPPY]
    );
    assert.equal(result.errors[0]!.line, 3);
    assert.equal(result.errors[1]!.line, 2);
    assert.equal(result.autoFixed, 0);
  });

  it('fails closed when rustfmt exits non-zero without a parsed diff', () => {
    const { file } = cargoPackage('fmt-fail-closed');
    const executor = new FakeExecutor((call) =>
      call.command === 'rustfmt' ? failure('', 'error: cannot find rustfmt config\n') : ok
    );
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUSTFMT);
    assert.match(result.errors[0]!.message, /never clean/);
  });

  it('never attributes a peer diagnostic to the selected file but still fails on it', () => {
    const { dir, file } = cargoPackage('scope');
    const other = join(dir, 'src', 'other.rs');
    writeFileSync(other, '//! other\n');
    const executor = new FakeExecutor((call) => {
      if (call.command === 'rustfmt') {
        assert.equal(
          call.args.at(-1),
          realpathSync(file),
          'rustfmt must observe the selected file only'
        );
        return ok;
      }
      return failure(`${other}:1:1: error[clippy::nope]: peer file lint\n`);
    });
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.equal(result.errors.length, 1, 'a failing package observation is never clean');
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_CLIPPY);
    assert.equal(
      result.errors[0]!.file.endsWith('other.rs'),
      false,
      'error is not authored by the peer'
    );
    assert.match(result.errors[0]!.message, /outside the selected set/);
  });

  it('repairs formatting from --emit stdout and re-observes, never the whole workspace', () => {
    const { file } = cargoPackage('repair');
    let checks = 0;
    const formatted = '//! test\n\npub fn demo() {}\n';
    const executor = new FakeExecutor((call) => {
      if (call.command !== 'rustfmt') return ok;
      if (call.args.includes('--check')) {
        checks += 1;
        return ok;
      }
      return { status: 0, stdout: `${file}:\n\n${formatted}`, stderr: '' };
    });
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor });
    assert.equal(result.autoFixed, 1);
    assert.equal(result.errors.length, 0);
    assert.equal(readFileSync(file, 'utf8'), formatted);
    const fmtCalls = executor.calls.filter(({ command }) => command === 'rustfmt');
    const absolute = realpathSync(file);
    assert.ok(fmtCalls.some(({ args }) => args.includes('--emit') && args.includes('stdout')));
    assert.ok(fmtCalls.some(({ args }) => args.includes('--check')));
    assert.ok(fmtCalls.every(({ args }) => args.at(-1) === absolute));
    const order = executor.calls.map(({ command, args }) => {
      if (command === 'rustfmt') return args.includes('--check') ? 'fmt-check' : 'fmt-repair';
      return args[0] === 'clippy'
        ? args.includes('--fix')
          ? 'clippy-fix'
          : 'clippy-obs'
        : 'metadata';
    });
    const lastRepair = order.lastIndexOf('fmt-repair');
    assert.ok(order.indexOf('clippy-fix') > 0, 'clippy fix runs after the first rustfmt repair');
    assert.ok(lastRepair > order.indexOf('clippy-fix'), 'rustfmt re-runs after clippy fix');
    assert.ok(order.indexOf('fmt-check') > lastRepair, 'observation starts after the last repair');
  });

  it('never truncates a file whose doc lines end with a colon (header-shaped content)', () => {
    const { file } = cargoPackage('colon-doc');
    const original =
      '//! test\n\n/// Returns the answer:\n/// see the note:\npub fn answer() -> u32 {\n    42\n}\n';
    writeFileSync(file, original);
    const executor = new FakeExecutor((call) => {
      if (call.command !== 'rustfmt') return ok;
      if (call.args.includes('--check')) return ok;
      return { status: 0, stdout: `${file}:\n\n${original}`, stderr: '' };
    });
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor });
    assert.equal(
      readFileSync(file, 'utf8'),
      original,
      'autofix must not truncate header-shaped content'
    );
    assert.equal(result.errors.length, 0);
  });

  it('fails closed when the emitted section header is another file', () => {
    const { file } = cargoPackage('foreign-section');
    const before = readFileSync(file, 'utf8');
    const executor = new FakeExecutor((call) => {
      if (call.command !== 'rustfmt') return ok;
      if (call.args.includes('--check')) return ok;
      return { status: 0, stdout: '/tmp/other.rs:\n\npub fn other() {}\n', stderr: '' };
    });
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor });
    assert.equal(
      readFileSync(file, 'utf8'),
      before,
      'a foreign section must never be written back'
    );
    assert.ok(result.errors.length >= 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUSTFMT);
    assert.match(result.errors[0]!.message, /did not print a section/);
  });

  it('flags a selected Rust file that no crate module graph reaches', () => {
    const { dir, file } = cargoPackage('orphan');
    writeFileSync(file, '//! test\n');
    const orphan = join(dir, 'src', 'orphan.rs');
    writeFileSync(orphan, '//! orphan\n');
    const executor = new FakeExecutor(() => ok);
    const result = lintRustFiles([orphan], {
      autofix: false,
      cwd: root,
      executor,
      clippy: false,
      fmt: false,
    });
    assert.ok(
      result.errors.some(({ code }) => code === ERR_CLI_LINT_RUST_MODULE_GRAPH),
      JSON.stringify(result.errors)
    );
    assert.match(result.errors[0]!.message, /not part of the crate module graph/);

    const reachable = lintRustFiles([file], {
      autofix: false,
      cwd: root,
      executor,
      clippy: false,
      fmt: false,
    });
    assert.equal(reachable.errors.length, 0);
  });

  it('accepts a selected Rust module reachable through a mod declaration', () => {
    const { dir, file } = cargoPackage('connected');
    const peer = join(dir, 'src', 'peer.rs');
    writeFileSync(file, '//! test\n\nmod peer;\n');
    writeFileSync(peer, '//! peer\n');
    const executor = new FakeExecutor(() => ok);
    const result = lintRustFiles([peer], {
      autofix: false,
      cwd: root,
      executor,
      clippy: false,
      fmt: false,
    });
    assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
  });

  it('fails closed when rustfmt reports child-module diffs despite skip_children', () => {
    const { dir, file } = cargoPackage('child-scope');
    const peer = join(dir, 'src', 'peer.rs');
    writeFileSync(peer, '//! peer\n');
    const executor = new FakeExecutor((call) => {
      if (call.command !== 'rustfmt') return ok;
      if (call.args.includes('--check')) {
        return failure('', `Diff in ${peer} at line 1:\n-a\n+b\n`);
      }
      return { status: 0, stdout: `${file}:\n\n//! test\n`, stderr: '' };
    });
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUSTFMT);
    assert.match(result.errors[0]!.message, /BLOCKED|outside the selected set/);
  });

  it('fails closed when clippy dirties only files outside the selected set', () => {
    const { dir, file } = cargoPackage('peer-compile-error');
    const peer = join(dir, 'src', 'peer.rs');
    writeFileSync(peer, '//! peer\n');
    const executor = new FakeExecutor((call) => {
      if (call.command === 'rustfmt') return ok;
      if (call.args[0] === 'metadata') return ok;
      return failure(
        `${peer}:3:9: error[E0308]: mismatched types\nerror: could not compile \`peer-compile-error\`\n`
      );
    });
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.equal(result.errors.length, 1, 'a package compile error is never a clean verdict');
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_CLIPPY);
    assert.match(result.errors[0]!.message, /never a clean verdict/);
  });

  it('asks cargo metadata at most once per package', () => {
    const workspace = join(root, 'ws-memo');
    mkdirSync(join(workspace, 'member', 'src'), { recursive: true });
    writeFileSync(join(workspace, 'Cargo.toml'), '[workspace]\nmembers = ["member"]\n');
    writeFileSync(
      join(workspace, 'member', 'Cargo.toml'),
      '[package]\nname = "member"\nversion = "0.0.0"\n'
    );
    const first = join(workspace, 'member', 'src', 'lib.rs');
    const second = join(workspace, 'member', 'src', 'peer.rs');
    writeFileSync(first, '//! one\n');
    writeFileSync(second, '//! two\n');
    let metadataCalls = 0;
    const executor = new FakeExecutor((call) => {
      if (call.args[0] === 'metadata') {
        metadataCalls += 1;
        return {
          status: 0,
          stdout: JSON.stringify({
            packages: [
              {
                id: 'path+member',
                name: 'member',
                edition: '2021',
                manifest_path: join(workspace, 'member', 'Cargo.toml'),
              },
            ],
            workspace_members: ['path+member'],
          }),
          stderr: '',
        };
      }
      return ok;
    });
    lintRustFiles([first, second], { autofix: false, cwd: root, executor });
    assert.equal(metadataCalls, 1);
  });

  it('writes back only the selected section when stdout also carries a child module', () => {
    const { dir, file } = cargoPackage('emit-sections');
    const peer = join(dir, 'src', 'peer.rs');
    const peerBefore = 'pub fn  peer( x:u8)->u8{x}\n';
    writeFileSync(peer, peerBefore);
    const own = '//! selected\n';
    const executor = new FakeExecutor((call) => {
      if (call.command !== 'rustfmt') return ok;
      if (call.args.includes('--check')) return ok;
      return {
        status: 0,
        stdout: `${file}:\n\n${own}${peer}:\n\n//! formatted peer\n`,
        stderr: '',
      };
    });
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor, clippy: false });
    assert.equal(result.errors.length, 0);
    assert.equal(readFileSync(file, 'utf8'), own);
    assert.equal(readFileSync(peer, 'utf8'), peerBefore, 'a child module is never rewritten');
  });

  it('fails closed when rustfmt --emit stdout prints no section for the selected file', () => {
    const { file } = cargoPackage('emit-missing');
    const other = join(dirnameOf(file), 'other.rs');
    writeFileSync(other, '//! other\n');
    const executor = new FakeExecutor((call) => {
      if (call.command !== 'rustfmt') return ok;
      if (call.args.includes('--check')) return ok;
      return { status: 0, stdout: `${other}:\n\n//! other\n`, stderr: '' };
    });
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor, clippy: false });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUSTFMT);
    assert.match(result.errors[0]!.message, /did not print a section/);
  });

  it('skips the package-scoped clippy fix while staged and says so', () => {
    const { file } = cargoPackage('staged-repair');
    const executor = new FakeExecutor((call) =>
      call.command === 'rustfmt' && !call.args.includes('--check')
        ? { status: 0, stdout: `${file}:\n\n//! test\n`, stderr: '' }
        : ok
    );
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor, staged: true });
    assert.equal(
      executor.calls.some(({ args }) => args.includes('--fix')),
      false
    );
    assert.equal(result.notes.length, 1);
    assert.match(result.notes[0]!, /clippy --fix skipped in staged mode/);
  });

  it('passes --locked to clippy BEFORE the -- separator', () => {
    const { dir, file } = cargoPackage('locked');
    writeFileSync(join(dir, 'Cargo.lock'), 'version = 4\n');
    const executor = new FakeExecutor(() => ok);
    lintRustFiles([file], { autofix: false, cwd: root, executor });
    const clippy = executor.calls.find(({ args }) => args[0] === 'clippy');
    assert.ok(clippy);
    const lockedAt = clippy!.args.indexOf('--locked');
    const separatorAt = clippy!.args.indexOf('--');
    assert.ok(lockedAt >= 0, '--locked must be present when a lockfile exists');
    assert.ok(separatorAt > -1, 'clippy forwards -D warnings after --');
    assert.ok(lockedAt < separatorAt, '--locked must be a cargo flag, not a clippy-driver flag');
    assert.ok(clippy!.args.includes('--package'));
  });

  it('fails closed when the package is excluded from its workspace members', () => {
    const workspace = join(root, 'ws-excluded');
    mkdirSync(join(workspace, 'member', 'src'), { recursive: true });
    writeFileSync(join(workspace, 'Cargo.toml'), '[workspace]\nmembers = ["other"]\n');
    writeFileSync(
      join(workspace, 'member', 'Cargo.toml'),
      '[package]\nname = "member"\nversion = "0.0.0"\n'
    );
    const file = join(workspace, 'member', 'src', 'lib.rs');
    writeFileSync(file, '//! member\n');
    const result = lintRustFiles([file], {
      autofix: false,
      cwd: root,
      executor: new FakeExecutor(() => ok),
    });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_MANIFEST);
    assert.match(result.errors[0]!.message, /not a member of the workspace/);
  });

  it('resolves a workspace member package with edition and package name', () => {
    const workspace = join(root, 'ws-ok');
    mkdirSync(join(workspace, 'member', 'src'), { recursive: true });
    writeFileSync(join(workspace, 'Cargo.toml'), '[workspace]\nmembers = ["member"]\n');
    writeFileSync(
      join(workspace, 'member', 'Cargo.toml'),
      '[package]\nname = "member"\nversion = "0.0.0"\nedition = "2024"\n'
    );
    const file = join(workspace, 'member', 'src', 'lib.rs');
    writeFileSync(file, '//! member\n');
    assert.deepEqual(cargoContextFor(realpathSync(file)), {
      workspaceRoot: realpathSync(workspace),
      packageRoot: realpathSync(join(workspace, 'member')),
      packageName: 'member',
      edition: '2024',
    });
  });

  it('rejects a file whose nearest manifest is a virtual workspace', () => {
    const workspace = join(root, 'ws-virtual');
    mkdirSync(join(workspace, 'src'), { recursive: true });
    writeFileSync(join(workspace, 'Cargo.toml'), '[workspace]\nmembers = []\n');
    const file = join(workspace, 'src', 'lib.rs');
    writeFileSync(file, '//! stray\n');
    const result = lintRustFiles([file], {
      autofix: false,
      cwd: root,
      executor: new FakeExecutor(() => ok),
    });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_MANIFEST);
    assert.match(result.errors[0]!.message, /virtual workspace manifest/);
  });

  it('reports a blocked toolchain instead of clean when rustfmt is missing', () => {
    const { file } = cargoPackage('no-rustfmt');
    const executor = new FakeExecutor((call) =>
      call.command === 'rustfmt' ? { status: null, stdout: '', stderr: '', error: 'ENOENT' } : ok
    );
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.deepEqual(
      result.errors.map(({ code }) => code),
      [ERR_CLI_LINT_RUST_TOOLCHAIN]
    );
  });

  it('reports a generic clippy failure when the output carries no diagnostic lines', () => {
    const { file } = cargoPackage('clippy-generic');
    const executor = new FakeExecutor((call) =>
      call.args[0] === 'clippy' ? failure('', 'error: could not compile `nope`\n') : ok
    );
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_CLIPPY);
  });

  it('fails closed when cargo cannot be spawned or is killed (null status)', () => {
    const { file } = cargoPackage('spawn-killed');
    const executor = new FakeExecutor((call) => {
      if (call.command !== 'cargo') return ok;
      return { status: null, stdout: '', stderr: '', signal: 'SIGKILL' };
    });
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor, fmt: false });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_TOOLCHAIN);
    assert.match(result.errors[0]!.message, /SIGKILL|BLOCKED/);
  });

  it('reports a blocked toolchain when cargo itself is missing', () => {
    const { file } = cargoPackage('no-cargo-clippy');
    const executor = new FakeExecutor((call) =>
      call.command === 'cargo' ? { status: null, stdout: '', stderr: '', error: 'ENOENT' } : ok
    );
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor, fmt: false });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_TOOLCHAIN);
  });

  it('does not pass --locked when the workspace has no lockfile', () => {
    const { file } = cargoPackage('no-lock');
    const executor = new FakeExecutor(() => ok);
    lintRustFiles([file], { autofix: false, cwd: root, executor });
    const clippy = executor.calls.find(({ args }) => args[0] === 'clippy');
    assert.ok(clippy);
    assert.equal(clippy!.args.includes('--locked'), false);
  });

  it('reports a manifest error for a Rust file outside any Cargo package', () => {
    const stray = join(root, 'stray-lib', 'lib.rs');
    mkdirSync(join(root, 'stray-lib'), { recursive: true });
    writeFileSync(stray, '//! stray\n');
    const result = lintRustFiles([stray], {
      autofix: false,
      cwd: root,
      executor: new FakeExecutor(() => ok),
    });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_MANIFEST);
    assert.match(result.errors[0]!.message, /no Cargo\.toml/);
  });

  it('accepts an auto-included path dependency proven by cargo metadata', () => {
    const workspace = join(root, 'ws-pathdep');
    mkdirSync(join(workspace, 'app', 'src'), { recursive: true });
    mkdirSync(join(workspace, 'dep', 'src'), { recursive: true });
    writeFileSync(join(workspace, 'Cargo.toml'), '[workspace]\nmembers = ["app"]\n');
    writeFileSync(
      join(workspace, 'app', 'Cargo.toml'),
      '[package]\nname = "app"\nversion = "0.0.0"\n'
    );
    writeFileSync(
      join(workspace, 'dep', 'Cargo.toml'),
      '[package]\nname = "dep"\nversion = "0.0.0"\n'
    );
    const file = join(workspace, 'dep', 'src', 'lib.rs');
    writeFileSync(file, '//! dep\n');
    const executor = new FakeExecutor((call) => {
      if (call.args.includes('metadata')) {
        return {
          status: 0,
          stdout: JSON.stringify({
            packages: [
              {
                id: 'path+file:///ws/dep#0.0.0',
                name: 'dep',
                edition: '2024',
                manifest_path: join(workspace, 'dep', 'Cargo.toml'),
              },
            ],
            workspace_members: ['path+file:///ws/dep#0.0.0'],
          }),
          stderr: '',
        };
      }
      return ok;
    });
    const context = cargoContextFor(file, executor);
    assert.ok(!('error' in context));
    assert.equal(context.packageName, 'dep');
    assert.equal(context.edition, '2024');
  });

  it('rejects a package that cargo metadata excludes from workspace members', () => {
    const workspace = join(root, 'ws-meta-excluded');
    mkdirSync(join(workspace, 'member', 'src'), { recursive: true });
    writeFileSync(join(workspace, 'Cargo.toml'), '[workspace]\nmembers = ["member"]\n');
    writeFileSync(
      join(workspace, 'member', 'Cargo.toml'),
      '[package]\nname = "member"\nversion = "0.0.0"\n'
    );
    const file = join(workspace, 'member', 'src', 'lib.rs');
    writeFileSync(file, '//! member\n');
    const executor = new FakeExecutor((call) => {
      if (call.args.includes('metadata')) {
        return {
          status: 0,
          stdout: JSON.stringify({
            packages: [
              {
                id: 'path+file:///ws/member#0.0.0',
                name: 'member',
                edition: '2021',
                manifest_path: join(workspace, 'member', 'Cargo.toml'),
              },
            ],
            workspace_members: ['path+file:///ws/other#0.0.0'],
          }),
          stderr: '',
        };
      }
      return ok;
    });
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor, fmt: false });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.code, ERR_CLI_LINT_RUST_MANIFEST);
    assert.match(result.errors[0]!.message, /cargo metadata/);
  });

  it('keeps manifest errors when an autofix repair runs for another file', () => {
    const { file } = cargoPackage('autofix-keeps');
    const strayDir = join(root, 'stray-autofix');
    mkdirSync(strayDir, { recursive: true });
    const stray = join(strayDir, 'stray.rs');
    writeFileSync(stray, '//! stray\n');
    const executor = new FakeExecutor((call) => {
      if (call.command === 'rustfmt' && !call.args.includes('--check')) {
        return { status: 0, stdout: `${file}:\n\n//! test\n`, stderr: '' };
      }
      return ok;
    });
    const result = lintRustFiles([stray, file], {
      autofix: true,
      cwd: root,
      executor,
      clippy: false,
    });
    assert.ok(
      result.errors.some(({ code }) => code === ERR_CLI_LINT_RUST_MANIFEST),
      'a manifest error collected before the repair pass must never be cleared'
    );
  });

  it('flags clippy --fix writes outside the lint selection as a typed scope leak', () => {
    const { dir, file } = cargoPackage('fix-leak');
    const peer = join(dir, 'src', 'peer.rs');
    writeFileSync(peer, '//! peer\n');
    const executor = new FakeExecutor((call) => {
      if (call.command === 'rustfmt') {
        return call.args.includes('--check')
          ? ok
          : { status: 0, stdout: `${file}:\n\n//! test\n`, stderr: '' };
      }
      if (call.args.includes('--fix')) writeFileSync(peer, '//! repaired peer\n');
      return ok;
    });
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor });
    assert.ok(
      result.errors.some(
        ({ code, message }) =>
          code === ERR_CLI_LINT_RUST_CLIPPY && /outside the lint selection/.test(message)
      ),
      'a package-scoped fixer write outside the selection must be typed, never silent'
    );
  });

  it('groups selected files by owning Cargo package', () => {
    const first = cargoPackage('group-a').file;
    const second = cargoPackage('group-b').file;
    const groups = groupByWorkspace([first, second], root);
    assert.equal(groups.length, 2);
    assert.ok(groups.every(({ files }) => files.length === 1));
    assert.ok(groups.every(({ packageName }) => packageName !== ''));
  });
});
