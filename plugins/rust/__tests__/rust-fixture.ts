// @file: Temp-dir Cargo fixtures for rust plugin tests — no real toolchain is ever executed.
// @spec: CLI-VERIFY
// @consumers: rust-detect.test, rust-plan.test, rust-target.test, presets/rust.test

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Tools a fixture may place on the fake PATH; every one is a no-op shell script. */
export type FakeRustTool = 'cargo' | 'rustfmt' | 'cargo-clippy' | 'cargo-nextest' | 'cargo-deny';

/** Virtual workspace with two member crates and one directory that is not a crate. */
export const WORKSPACE_FILES: Readonly<Record<string, string>> = {
  'Cargo.toml': '[workspace]\nresolver = "2"\nmembers = [\n  "crates/*", # every crate\n]\n',
  'Cargo.lock': '# lock\n',
  'crates/core/Cargo.toml': '[package]\nname = "app-core"\nversion = "0.1.0"\n',
  'crates/core/src/lib.rs': 'pub fn answer() -> u32 {\n    42\n}\n',
  'crates/cli/Cargo.toml': '[package]\nname = "app-cli"\nversion = "0.1.0"\n',
  'crates/cli/src/main.rs': 'fn main() {}\n',
  'crates/notes/README.md': '# not a crate\n',
};

/**
 * @purpose Run a callback inside a temp Cargo repository with a controlled PATH.
 * @invariant PATH holds only the fixture's fake tools while `run` executes and is always restored,
 *   so the outcome never depends on whether the machine has a Rust toolchain.
 * @param files Repo-relative files to write.
 * @param tools Fake executables to expose on PATH.
 * @param run Test body receiving the repository root.
 */
export function withRustRepo(
  files: Readonly<Record<string, string>>,
  tools: readonly FakeRustTool[],
  run: (root: string) => void
): void {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rust-plugin-')));
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rust-plugin-bin-')));
  const previousPath = process.env['PATH'];
  try {
    for (const [relative, content] of Object.entries(files)) {
      const target = path.join(root, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    for (const tool of tools) {
      const executable = path.join(bin, tool);
      fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
      fs.chmodSync(executable, 0o755);
    }
    process.env['PATH'] = bin;
    run(root);
  } finally {
    if (previousPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
}

/**
 * @purpose Drop the absolute fake-bin prefix so assertions read as the literal cargo command.
 * @param argv Planned argv whose first token is an absolute tool path.
 * @returns The command as a human would type it.
 */
export function commandLine(argv: readonly string[]): string {
  return [path.basename(argv[0] ?? ''), ...argv.slice(1)].join(' ');
}

/**
 * @purpose Run an async callback inside a temp Cargo repository that is also a clean git repository.
 * @invariant Fake tools are first on PATH; the host PATH stays reachable so the verify workspace
 *   guard can spawn `git`. Every fixture file is committed, so a read-only plan starts clean.
 * @param files Repo-relative files to write.
 * @param tools Fake executables to expose first on PATH.
 * @param run Async test body receiving the repository root.
 */
export async function withGitRustRepo(
  files: Readonly<Record<string, string>>,
  tools: readonly FakeRustTool[],
  run: (root: string) => Promise<void>
): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rust-plugin-git-')));
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rust-plugin-git-bin-')));
  const previousPath = process.env['PATH'];
  try {
    for (const [relative, content] of Object.entries(files)) {
      const target = path.join(root, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    for (const tool of tools) {
      const executable = path.join(bin, tool);
      fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
      fs.chmodSync(executable, 0o755);
    }
    execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
    execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A']);
    execFileSync('git', [
      '-C',
      root,
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=t',
      'commit',
      '-qm',
      'fixture',
    ]);
    process.env['PATH'] = `${bin}:${previousPath ?? ''}`;
    await run(root);
  } finally {
    if (previousPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
}
