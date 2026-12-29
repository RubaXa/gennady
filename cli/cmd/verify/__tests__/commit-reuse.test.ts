// @file: Count real plugin executions across the Git boundary.
// @spec: CLI-VERIFY
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
test('ready, normal commit and post-commit verification run a local check once and a changed input fails', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ready ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GENNADY_NO_UPDATE_CHECK: '1',
    CLI: fileURLToPath(new URL('../../../gennady.ts', import.meta.url)),
    LOADER: import.meta.resolve('tsx'),
    NODE_BIN: process.execPath,
  };
  const run = (bin: string, ...args: string[]) =>
    execFileSync(bin, args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' });
  const git = (...args: string[]) => run('git', ...args);
  const verify = () =>
    run(
      process.execPath,
      '--import',
      env.LOADER,
      env.CLI,
      'verify',
      '--phase',
      'ready',
      '--incremental'
    );
  const write = (name: string, body: string) => writeFileSync(join(root, name), body);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.org');
  write(
    'gennady.yaml',
    `stack:
  use: [anystack]
delivery:
  swiftPackage: tray-app
verify:
  presets:
    anystack:
      phases:
        ready:
          include: [commit]
        ready-swift:
          include: [swift]
      steps:
        swift:
          tags: [swift]
          executor: local
          effect: observe
          command:
            argv: [node, swift.js]
            cwd: .
          timeout: 1m
          onFailure: stop-phase
        quality:
          tags: [commit]
          executor: local
          effect: observe
          command:
            argv: [node, check.js]
            cwd: .
          timeout: 1m
          onFailure: stop-phase
`
  );
  write(
    'check.js',
    "require('fs').appendFileSync('.git/count','x');if(require('fs').existsSync('bad')) process.exit(1)"
  );
  write('swift.js', "require('fs').appendFileSync('.git/swift','s')");
  git('add', '.');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'task');
  writeFileSync(
    join(root, '.git/hooks/pre-commit'),
    '#!/bin/sh\nexport GENNADY_INTERNAL_PRECOMMIT_INDEX=1\nexec "$NODE_BIN" --import "$LOADER" "$CLI" verify --phase ready --incremental\n',
    { mode: 0o755 }
  );
  write('good', 'ok');
  verify();
  git('add', '.');
  git('commit', '-qm', 'feature');
  assert.match(verify(), /0 checks started/);
  assert.equal(readFileSync(join(root, '.git/count'), 'utf8'), 'x');
  mkdirSync(join(root, 'tray-app/Sources'), { recursive: true });
  mkdirSync(join(root, 'specs'));
  write('specs/panel.md', 'new scenario');
  write('tray-app/Sources/Panel.swift', '// UI');
  assert.match(verify(), /ready-swift/);
  git('add', '.');
  git('commit', '-qm', 'panel');
  assert.match(verify(), /0 checks started/);
  assert.equal(readFileSync(join(root, '.git/swift'), 'utf8'), 's');
  assert.equal(readFileSync(join(root, '.git/count'), 'utf8'), 'x');
  // Same tree as the tested topic tip but a different base cannot inherit the receipt.
  git('switch', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'two topic commits', 'task');
  assert.doesNotMatch(verify(), /0 checks started/);
  assert.equal(readFileSync(join(root, '.git/count'), 'utf8'), 'xx');
  git('switch', '-qc', 'panel-only');
  write('tray-app/Sources/Panel.swift', '// next');
  git('add', '.');
  git('commit', '-qm', 'single checked topic');
  git('switch', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'unchanged base and tree', 'panel-only');
  assert.match(verify(), /0 checks started/);
  assert.equal(readFileSync(join(root, '.git/swift'), 'utf8'), 'ss');
  assert.equal(readFileSync(join(root, '.git/count'), 'utf8'), 'xx');
  write('tray-app/Sources/Panel.swift', '// UI changed');
  write('lib.rs', '// mixed');
  write('bad', 'invalid');
  assert.throws(verify);
  assert.equal(readFileSync(join(root, '.git/count'), 'utf8'), 'xxx');
});
