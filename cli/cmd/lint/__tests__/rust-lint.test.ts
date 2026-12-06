// @file: Acceptance tests for the Rust lint observation/repair runner.
// @spec: CLI-LINT
// @consumers: LintCommand

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  ERR_CLI_LINT_RUST_CLIPPY,
  ERR_CLI_LINT_RUSTFMT,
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

function failure(stdout: string, stderr = ''): RustLintProcessResult {
  return { status: 1, stdout, stderr };
}

describe('Rust lint runner', () => {
  let root: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'rust-lint-'));
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function cargoPackage(
    name: string,
    files: Record<string, string> = {}
  ): { dir: string; file: string } {
    const dir = join(root, name);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "${name}"\nversion = "0.0.0"\n`);
    const file = join(dir, 'src', 'lib.rs');
    writeFileSync(file, files['src/lib.rs'] ?? '//! test\n');
    return { dir, file };
  }

  it('maps rustfmt diffs and clippy diagnostics to typed lint errors', () => {
    const { file } = cargoPackage('single');
    const executor = new FakeExecutor((call) => {
      if (call.args[0] === 'fmt') {
        return failure('', `Diff in ${file} at line 3:\n-unformatted\n+formatted\n`);
      }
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

  it('ignores rustfmt diffs outside the selected file set', () => {
    const { file } = cargoPackage('scope');
    const other = join(root, 'scope', 'src', 'other.rs');
    writeFileSync(other, '//! other\n');
    const executor = new FakeExecutor((call) =>
      call.args[0] === 'fmt' ? failure('', `Diff in ${other} at line 1:\n-a\n+b\n`) : ok
    );
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.equal(result.errors.length, 0);
  });

  it('repairs formatting with cargo fmt and counts the applied files, then re-observes', () => {
    const { file } = cargoPackage('repair');
    let fmtChecks = 0;
    const executor = new FakeExecutor((call) => {
      if (call.args[0] === 'fmt' && call.args.includes('--check')) {
        fmtChecks += 1;
        return fmtChecks === 1 ? failure('', `Diff in ${file} at line 1:\n-a\n+b\n`) : ok;
      }
      return ok;
    });
    const result = lintRustFiles([file], { autofix: true, cwd: root, executor });
    assert.equal(result.autoFixed, 1);
    assert.equal(result.errors.length, 0);
    const commands = executor.calls.map(({ args }) => args.join(' '));
    assert.ok(commands.includes('fmt --all'));
    assert.ok(commands.includes('fmt --all -- --check'));
    assert.ok(commands.some((command) => command.startsWith('clippy --fix')));
  });

  it('uses the workspace root for cargo commands when the package is a member', () => {
    const workspace = join(root, 'workspace');
    mkdirSync(join(workspace, 'member', 'src'), { recursive: true });
    writeFileSync(join(workspace, 'Cargo.toml'), '[workspace]\nmembers = ["member"]\n');
    writeFileSync(
      join(workspace, 'member', 'Cargo.toml'),
      '[package]\nname = "member"\nversion = "0.0.0"\n'
    );
    const file = join(workspace, 'member', 'src', 'lib.rs');
    writeFileSync(file, '//! member\n');
    const context = cargoContextFor(realpathSync(file));
    assert.deepEqual(context, { workspaceRoot: realpathSync(workspace) });
    const executor = new FakeExecutor(() => ok);
    lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.equal(executor.calls[0]!.cwd, realpathSync(workspace));
  });

  it('includes --locked when the workspace has a lockfile', () => {
    const { dir, file } = cargoPackage('locked');
    writeFileSync(join(dir, 'Cargo.lock'), 'version = 4\n');
    const executor = new FakeExecutor(() => ok);
    lintRustFiles([file], { autofix: false, cwd: root, executor, clippy: true });
    const clippy = executor.calls.find(({ args }) => args[0] === 'clippy');
    assert.ok(clippy);
    assert.ok(clippy!.args.includes('--locked'));
  });

  it('reports a blocked toolchain instead of a clean verdict when cargo is missing', () => {
    const { file } = cargoPackage('no-cargo');
    const executor = new FakeExecutor(() => ({
      status: null,
      stdout: '',
      stderr: '',
      error: 'ENOENT',
    }));
    const result = lintRustFiles([file], { autofix: false, cwd: root, executor });
    assert.deepEqual(
      result.errors.map(({ code }) => code),
      [ERR_CLI_LINT_RUST_TOOLCHAIN]
    );
  });

  it('reports a manifest error for a Rust file outside any Cargo package', () => {
    const stray = join(root, 'stray', 'lib.rs');
    mkdirSync(join(root, 'stray'), { recursive: true });
    writeFileSync(stray, '//! stray\n');
    const executor = new FakeExecutor(() => ok);
    const result = lintRustFiles([stray], { autofix: false, cwd: root, executor });
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!.message, /no Cargo\.toml/);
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

  it('groups selected files by owning workspace', () => {
    const first = cargoPackage('group-a').file;
    const second = cargoPackage('group-b').file;
    const groups = groupByWorkspace([first, second], root);
    assert.equal(groups.length, 2);
    assert.ok(groups.every(({ files }) => files.length === 1));
  });
});
