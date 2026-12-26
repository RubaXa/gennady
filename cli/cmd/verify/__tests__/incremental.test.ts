// @file: Local development feedback and cache invalidation without a Git dependency.
// @spec: CLI-VERIFY
// @consumers: CI
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
it('reuses successful unchanged inputs, catches a broken test and verifies recovery outside Git', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'incremental-verify-')));
  try {
    const root = path.join(dir, 'project');
    fs.mkdirSync(root);
    fs.writeFileSync(
      path.join(root, 'gennady.yaml'),
      `stack:
  use: [anystack]
verify:
  presets:
    anystack:
      phases:
        local:
          include: [local]
      steps:
        syntax:
          tags: [local]
          effect: observe
          executor: local
          command:
            argv: [node, --check, example.test.js]
            cwd: .
          timeout: 1m
          onFailure: stop-phase
`
    );
    const check = () =>
      spawnSync(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          fileURLToPath(new URL('../../../gennady.ts', import.meta.url)),
          'verify',
          '--phase',
          'local',
          '--incremental',
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: dir, GENNADY_NO_UPDATE_CHECK: '1' },
        }
      );
    const file = path.join(root, 'example.test.js');
    fs.writeFileSync(file, 'void 0');
    const first = check();
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /syntax pass/);
    assert.match(check().stdout, /0 checks started/);
    fs.writeFileSync(file, 'void (');
    assert.equal(check().status, 1);
    assert.equal(check().status, 1);
    fs.writeFileSync(file, 'void 0');
    assert.match(check().stdout, /syntax pass/);
    assert.equal(fs.existsSync(path.join(root, '.git')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
