// @file: Exercise the packaged npm entry, real hook and changed input on the same project.
// @spec: CLI-VERIFY
// @consumers: node:test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliNodeArgs } from '../../../__tests__/tool-behavior/run-cli.ts';

test('npm, hook and handoff reuse a mixed Swift package plan and observe runtime changes', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mixed-ready-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = cliNodeArgs([]);
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GENNADY_NO_UPDATE_CHECK: '1',
    CLI: entry[entry.length - 1],
    LOADER: entry.length === 1 ? '' : entry[1],
    NODE_BIN: process.execPath,
    PRODUCT_MODE: 'one',
  };
  const run = (bin: string, ...args: string[]) =>
    execFileSync(bin, args, {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const git = (...args: string[]) => run('git', ...args);
  const write = (name: string, body: string) =>
    writeFileSync(join(root, name), body, { mode: 0o755 });
  const verify = () =>
    run('npx', '--no-install', 'gennady', 'verify', '--phase', 'ready', '--incremental');
  const results = () => readFileSync(join(root, '.git/count'), 'utf8').trim().split('\n');
  for (const d of ['node_modules/.bin', '.cargo/bin', 'tray/Sources', 'scripts', 'docs'])
    mkdirSync(join(root, d), { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.org');
  write('.gitignore', 'node_modules/\n.npm/\n');
  // A GUI shell may lack Cargo until project discovery adds the local tool directory.
  write('Cargo.toml', '[workspace]\n');
  write('.cargo/bin/cargo', '#!/bin/sh\nexit 91\n');
  write('package.json', '{"name":"fixture"}');
  write(
    'node_modules/.bin/gennady',
    '#!/bin/sh\nexec "$NODE_BIN" ${LOADER:+--import "$LOADER"} "$CLI" "$@"\n'
  );
  write('record.cjs', "require('fs').appendFileSync('.git/count',process.argv[2]+'\\n')");
  write(
    'gennady.yaml',
    `stack:
  use: [anystack]
  anystack:
    scope: ["tray/**", "scripts/build.sh"]
delivery:
  swiftPackage: tray
verify:
  presets:
    anystack:
      phases:
        ready:
          include: [commit, specs]
        ready-swift:
          include: [swift, specs]
      steps:
` +
      ['commit', 'swift', 'specs']
        .map(
          (name) => `        ${name}:
          tags: [${name}]
          executor: local
          effect: observe
          command:
            argv: [node, record.cjs, ${name}]
            cwd: .
          timeout: 1m
          onFailure: stop-phase
`
        )
        .join('')
  );
  git('add', '.');
  git('commit', '-qm', 'base');
  write(
    '.git/hooks/pre-commit',
    '#!/bin/sh\nexport GENNADY_INTERNAL_PRECOMMIT_INDEX=1\nexec ./node_modules/.bin/gennady verify --phase ready --incremental\n'
  );
  write('tray/Sources/Panel.swift', '// UI');
  write('docs/RELEASES.md', 'draft');
  write('scripts/build.sh', 'echo draft');
  verify();
  assert.deepEqual(results().sort(), ['commit', 'specs', 'swift']);
  git('add', '.');
  git('commit', '-qm', 'draft');
  assert.match(verify(), /0 checks started/);
  assert.equal(results().length, 3);
  env.PRODUCT_MODE = 'two';
  verify();
  assert.ok(results().length > 3);
  write('tray/Sources/Panel.swift', '// UI changed');
  write('core.rs', '// other stack');
  verify();
  assert.deepEqual(results().slice(-3).sort(), ['commit', 'specs', 'swift']);
  // Reproduce a package-only edit and a mixed edit with a resource and build script.
  const plan = () =>
    JSON.parse(
      run(
        'npx',
        '--no-install',
        'gennady',
        'verify',
        '--phase',
        'ready',
        '--incremental',
        '--plan',
        '--json'
      )
    );
  const prior = results().length;
  mkdirSync(join(root, 'tray/Resources'));
  write('tray/Resources/AppIcon.icns', 'icon');
  write('scripts/build.sh', 'echo rebuild');
  const mixed = plan();
  assert.equal(mixed.evidence, false);
  assert.equal(mixed.incremental.checksToRun, 3);
  assert.equal(results().length, prior);
  verify();
  assert.deepEqual(results().slice(prior).sort(), ['commit', 'specs', 'swift']);
  assert.deepEqual(plan().incremental, { reusable: true, checksToRun: 0 });
  assert.match(verify(), /0 checks started/);
  git('add', '.');
  git('commit', '-qm', 'mixed');
  write('tray/Resources/AppIcon.icns', 'replacement');
  const resource = plan();
  assert.equal(resource.plan.phase, 'ready-swift');
  assert.equal(resource.incremental.checksToRun, 2);
  assert.equal(results().length, prior + 3);
  write(
    'gennady.yaml',
    readFileSync(join(root, 'gennady.yaml'), 'utf8').replace(
      '  swiftPackage: tray',
      '  swiftPackage: tray\n  readyInputs:\n    ready-swift: ["scripts/*.sh"]'
    )
  );
  git('add', '.');
  git('commit', '-qm', 'inputs');
  write('scripts/build.sh', 'echo packaging');
  const packaging = plan();
  assert.equal(packaging.incremental.checksToRun, 3);
  const offset = results().length;
  verify();
  assert.deepEqual(results().slice(offset).sort(), ['commit', 'specs', 'swift']);
});

test('the project hook passes the same full incremental npm check and propagates failure', () => {
  const hook = fileURLToPath(new URL('../../../../scripts/git-hooks/pre-commit', import.meta.url));
  const helper = '/git-tools';
  const userPath = `/custom:${helper}:${process.env.PATH}`;
  const invoke = (exit: number) =>
    execFileSync(
      '/bin/sh',
      [
        '-c',
        `git() { test "$1" = status; }
         npm() {
           echo "npm $*"
           if [ "$2" = check ]; then
             echo "$GENNADY_INTERNAL_PRECOMMIT_INDEX $PATH"
             return "$CHECK_EXIT"
           fi
         }
         . "$1"`,
        'test-hook',
        hook,
      ],
      {
        env: { PATH: helper + ':' + userPath, GIT_EXEC_PATH: helper, CHECK_EXIT: String(exit) },
        encoding: 'utf8',
        stdio: 'pipe',
      }
    );
  const observed = invoke(0).split('\n');
  assert.ok(observed.includes('npm run check -- --incremental'));
  assert.ok(observed.includes('1 ' + userPath));
  assert.ok(observed.includes('npm run check:directives-fresh'));
  assert.ok(observed.includes('npm run check:directive-budgets'));
  assert.throws(() => invoke(1), { status: 1 });
});
