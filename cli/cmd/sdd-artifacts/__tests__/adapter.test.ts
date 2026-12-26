// @file: Real CLI disposable adapter and protected inherited Cargo target tests.
// @spec: CLI-SDD-VERIFY
// @consumers: node:test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const repo = resolve(import.meta.dirname, '../../../..');
const loader = join(repo, 'node_modules/tsx/dist/loader.mjs');
const cli = join(repo, 'cli/gennady.ts');

test(
  'explicit Cargo adapter removes only its own target and preserves inherited target',
  { skip: process.platform !== 'darwin' },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'sdd-adapter-test-'));
    try {
      const bin = join(root, 'bin');
      mkdirSync(bin);
      const notice = join(root, 'notice');
      const program = join(bin, 'cargo');
      writeFileSync(
        program,
        '#!/bin/sh\nmkdir -p "$CARGO_TARGET_DIR"\nprintf "%s" "$CARGO_TARGET_DIR" > "$PROOF_NOTICE"\nprintf x > "$CARGO_TARGET_DIR/product"\nexit "${PROOF_EXIT:-0}"\n'
      );
      chmodSync(program, 0o755);
      const base = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GENNADY_NO_UPDATE_CHECK: '1',
        PROOF_NOTICE: notice,
      };
      delete base.CARGO_TARGET_DIR;
      const run = (extra: NodeJS.ProcessEnv = {}) =>
        spawnSync(
          process.execPath,
          [
            '--import',
            loader,
            cli,
            'sdd-artifacts',
            'run',
            '--disposable-cargo',
            '--',
            'cargo',
            '--help',
          ],
          { cwd: root, env: { ...base, ...extra }, encoding: 'utf8', timeout: 30000 }
        );
      const first = run();
      assert.equal(first.status, 0, first.stderr);
      const target = readFileSync(notice, 'utf8');
      assert.equal(existsSync(target), false);
      assert.match(first.stderr, /cargoTarget=disposable/);
      assert.match(first.stderr, /"cleanup":"removed"/);
      const external = join(root, 'external-target');
      mkdirSync(external);
      writeFileSync(join(external, 'keep'), 'user');
      const second = run({ CARGO_TARGET_DIR: external, PROOF_EXIT: '7' });
      assert.equal(second.status, 7, second.stderr);
      assert.equal(readFileSync(join(external, 'keep'), 'utf8'), 'user');
      assert.equal(readFileSync(notice, 'utf8'), external);
      assert.match(second.stderr, /cargoTarget=external-inherited/);
      assert.match(second.stderr, /"cleanup":"removed"/);
      const status = spawnSync(
        process.execPath,
        ['--import', loader, cli, 'sdd-artifacts', 'status', '--json'],
        { cwd: root, env: base, encoding: 'utf8' }
      );
      assert.equal(status.status, 0, status.stderr);
      assert.equal(JSON.parse(status.stdout).schema, 'gennady.sdd-artifacts-status.schema-1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);
