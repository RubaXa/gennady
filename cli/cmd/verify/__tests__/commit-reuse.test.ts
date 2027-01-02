// @file: Count real plugin executions across the Git boundary.
// @spec: CLI-VERIFY
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliNodeArgs } from '../../../__tests__/tool-behavior/run-cli.ts';
function fixture(t: import('node:test').TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ready ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = cliNodeArgs([]);
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GENNADY_NO_UPDATE_CHECK: '1',
    CLI: entry[entry.length - 1],
    LOADER: entry.length === 1 ? '' : entry[1],
    NODE_BIN: process.execPath,
  };
  const run = (bin: string, ...args: string[]) =>
    execFileSync(bin, args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' });
  const git = (...args: string[]) => run('git', ...args);
  const verify = () =>
    run(process.execPath, ...entry, 'verify', '--phase', 'ready', '--incremental');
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
    '#!/bin/sh\nexport GENNADY_INTERNAL_PRECOMMIT_INDEX=1\nexec "$NODE_BIN" ${LOADER:+--import "$LOADER"} "$CLI" verify --phase ready --incremental\n',
    { mode: 0o755 }
  );
  return { root, write, git, verify, env, entry };
}
test('ready, normal commit and post-commit verification run a local check once and a changed input fails', (t) => {
  const { root, write, git, verify } = fixture(t);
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

test('handoff retries keep the full branch plan and metadata-only amend retains the proven candidate', (t) => {
  const { root, write, git, verify, env, entry } = fixture(t);
  mkdirSync(join(root, 'tray-app/Sources'), { recursive: true });
  write('tray-app/Sources/Panel.swift', '// panel');
  write('lib.rs', '// mixed');
  write(
    'swift.js',
    "require('fs').appendFileSync('.git/swift','s');if(process.env.FAIL_PANEL)process.exit(1)"
  );
  const count = () => readFileSync(join(root, '.git/swift'), 'utf8');
  const handoff = (fail: boolean) =>
    execFileSync(process.execPath, [...entry, 'sdd-state', '--handoff', 'main'], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      env: fail ? { ...env, FAIL_PANEL: '1' } : env,
    });
  const blocked = () =>
    assert.throws(
      () => handoff(true),
      (err: Error & { stdout: string; stderr: string; status: number }) => {
        assert.equal(err.status, 1);
        assert.doesNotMatch(err.stdout, /VERIFIED/);
        assert.match(err.stderr, /ready-swift/);
        return true;
      }
    );
  git('add', '.');
  verify();
  git('commit', '-qm', 'mixed');
  blocked();
  blocked();
  assert.equal(count(), 'sss');
  git('commit', '--amend', '-qm', 'mixed with trailer');
  assert.match(verify(), /0 checks started/);
  assert.match(handoff(false), /VERIFIED/);
  assert.equal(count(), 'sss');
  assert.equal(readFileSync(join(root, '.git/count'), 'utf8'), 'xxx');
  write('lib.rs', '// later');
  git('add', '.');
  git('commit', '-qm', 'core only');
  rmSync(join(root, '.git/gennady/development'), { recursive: true, force: true });
  blocked();
  assert.equal(count(), 'ssss');
  assert.match(handoff(false), /VERIFIED/);
  assert.equal(count(), 'sssss');
  assert.match(handoff(false), /VERIFIED/);
  assert.equal(count(), 'sssss');
});

test('a revision-sensitive check runs again on a new HEAD, then reuses that exact revision', (t) => {
  const { root, write, git, verify } = fixture(t);
  write(
    'gennady.yaml',
    readFileSync(join(root, 'gennady.yaml'), 'utf8').replace(
      'tags: [commit]',
      'tags: [commit, revision-sensitive]'
    )
  );
  git('add', '.');
  git('commit', '-qm', 'history gate');
  assert.doesNotMatch(verify(), /0 checks started/);
  assert.match(verify(), /0 checks started/);
  git('commit', '--amend', '-qm', 'replacement');
  assert.doesNotMatch(verify(), /0 checks started/);
  assert.equal(readFileSync(join(root, '.git/count'), 'utf8'), 'xxx');
});
