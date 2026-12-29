// @file: UV-07 contract tests for scope-aware target multistack orchestration.
// @consumers: CI
// @spec: CLI-VERIFY

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { VerifyConfigError } from '../config/verify-config.error.ts';
import { resolveMultistackVerifyPlan } from '../planning/resolve-multistack.ts';

const HOST_GIT = (process.env.PATH ?? '')
  .split(path.delimiter)
  .map((directory) => path.join(directory, 'git'))
  .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile())!;

function trackedDeletion(root: string, file: string): string {
  // withRepo restores PATH in finally. Keep its fake tools first, but let the planner find real Git.
  process.env.PATH = `${process.env.PATH}${path.delimiter}${path.dirname(HOST_GIT)}`;
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), 'export {};\n');
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];
  const git = (...args: string[]) =>
    execFileSync(
      HOST_GIT,
      ['-C', root, '-c', 'user.name=scope-test', '-c', 'user.email=scope@test', ...args],
      { encoding: 'utf8', env }
    ).trim();
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'tracked deletion baseline');
  const base = git('rev-parse', 'HEAD');
  fs.rmSync(path.join(root, file));
  return base;
}

function executable(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, 0o755);
}

function withRepo(
  run: (root: string, home: string) => void,
  options: {
    readonly yaml?: string;
    readonly tools?: readonly string[];
    readonly markers?: 'all' | 'node-go' | 'none';
  } = {}
): void {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-multistack-'));
  const root = path.join(top, 'repo');
  const home = path.join(top, 'home');
  const bin = path.join(top, 'bin');
  const previousPath = process.env['PATH'];
  try {
    fs.mkdirSync(root);
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(root, 'src'));
    fs.mkdirSync(path.join(root, 'src', '__tests__'));
    fs.mkdirSync(path.join(root, 'src', 'fixtures'));
    fs.mkdirSync(path.join(root, 'plugins'));
    fs.mkdirSync(path.join(root, 'pkg'));
    fs.mkdirSync(path.join(root, 'Sources'));
    fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const app = 1;\n');
    fs.writeFileSync(path.join(root, 'src', '__tests__', 'app.test.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'src', 'fixtures', 'parser.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'plugins', 'plugin.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'pkg', 'app.go'), 'package pkg\n');
    fs.writeFileSync(path.join(root, 'Sources', 'App.swift'), 'print("hello")\n');
    fs.writeFileSync(path.join(root, 'README.md'), '# repo\n');
    fs.writeFileSync(path.join(root, 'main.exotic'), 'opaque\n');
    if ((options.markers ?? 'all') !== 'none') {
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({
          scripts: {
            'type-check': 'tsc --noEmit',
            'lint:fix': 'gennady lint --autofix',
            lint: 'npm run lint:contracts',
            'lint:contracts': 'gennady lint src',
            'format:fix': 'prettier --write',
            format: 'prettier --check src',
            unit: 'node --test',
          },
        })
      );
      fs.writeFileSync(path.join(root, 'go.mod'), 'module example.com/multi\n\ngo 1.22\n');
    }
    if ((options.markers ?? 'all') === 'all') {
      fs.writeFileSync(path.join(root, 'Package.swift'), '// swift-tools-version: 6.0\n');
    }
    for (const tool of options.tools ?? [
      'go',
      'gofmt',
      'golangci-lint',
      'swift',
      'swiftformat',
      'swiftlint',
    ]) {
      executable(path.join(bin, tool));
      if (tool === 'go' || tool === 'gofmt' || tool === 'golangci-lint') {
        executable(path.join(root, 'bin', tool));
      }
    }
    const which = path.join(bin, 'which');
    fs.writeFileSync(
      which,
      '#!/bin/sh\ncandidate="${0%/*}/$1"\n[ -x "$candidate" ] && printf "%s\\n" "$candidate"\n'
    );
    fs.chmodSync(which, 0o755);
    if (options.yaml !== undefined) fs.writeFileSync(path.join(root, 'gennady.yaml'), options.yaml);
    process.env['PATH'] = bin;
    run(root, home);
  } finally {
    if (previousPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = previousPath;
    fs.rmSync(top, { recursive: true, force: true });
  }
}

function resolve(
  root: string,
  homeDirectory: string,
  files: readonly string[],
  mode: 'files' | 'changed' | 'all' = 'files',
  changedFrom?: string
) {
  return resolveMultistackVerifyPlan(root, 'code', {
    homeDirectory,
    scope: { mode, files, ...(changedFrom === undefined ? {} : { changedFrom }) },
  });
}

describe('scope-aware multistack target planner', () => {
  it('seeds only the stack owning the selected file and never emits an unaffected tail', () => {
    withRepo((root, home) => {
      const result = resolve(root, home, ['src/app.ts']);

      assert.deepStrictEqual(
        result.stacks.map(({ plugin, participation }) => [plugin, participation]),
        [
          ['swift', 'unaffected'],
          ['golang', 'unaffected'],
          ['node', 'affected'],
        ]
      );
      assert.ok(result.plan.steps.length > 0);
      assert.ok(result.plan.steps.every((step) => step.plugin === 'node'));
      assert.ok(result.readiness.entries.every((entry) => entry.plugin === 'node'));
      assert.deepStrictEqual(
        result.plan.steps.find((step) => step.id === 'node:lint-fix')?.command?.argv.slice(-2),
        ['--', 'src/app.ts']
      );
    });
  });

  it('treats empty targets as conservative all-scope, never a vacuous pass', () => {
    withRepo((root, home) => {
      const result = resolve(root, home, []);

      assert.deepStrictEqual(
        result.stacks.map(({ plugin, participation, blocking }) => [
          plugin,
          participation,
          blocking,
        ]),
        [
          ['swift', 'affected', true],
          ['golang', 'affected', true],
          ['node', 'affected', true],
        ]
      );
      assert.ok(new Set(result.plan.steps.map((step) => step.plugin)).size === 3);
    });
  });

  it('bounds all-scope Gennady repair to the project-declared read-only lint domain', () => {
    withRepo((root, home) => {
      const result = resolve(root, home, [], 'all');
      const lintFix = result.plan.steps.find((step) => step.id === 'node:lint-fix');
      const separator = lintFix?.command?.argv.indexOf('--') ?? -1;
      assert.deepStrictEqual(lintFix?.command?.argv.slice(separator + 1), ['src/app.ts']);
    });
  });

  it('makes a root verify config path affect every selected detected stack', () => {
    withRepo(
      (root, home) => {
        fs.writeFileSync(path.join(root, '.gennadyrc'), '{"verify":{"presets":{}}}\n');
        for (const configPath of ['gennady.yaml', '.gennadyrc']) {
          const result = resolve(root, home, [configPath]);
          assert.ok(result.stacks.every((stack) => stack.participation === 'affected'));
          assert.deepStrictEqual(
            [...new Set(result.plan.steps.map((step) => step.plugin))].sort(),
            ['golang', 'node', 'swift']
          );
        }
      },
      { yaml: 'verify:\n  presets: {}\n' }
    );
  });

  it('lets every affected stack block instead of restoring the D-64 tail', () => {
    withRepo(
      (root, home) => {
        const result = resolve(root, home, ['src/app.ts', 'pkg/app.go']);
        assert.strictEqual(result.readiness.status, 'BLOCKED');
        assert.ok(
          result.readiness.entries.some(
            (entry) =>
              entry.plugin === 'golang' && entry.status === 'BLOCKED' && entry.blocking === true
          )
        );
        assert.strictEqual(
          result.stacks.find((stack) => stack.plugin === 'golang')?.blocking,
          true
        );
      },
      { tools: ['swift', 'swiftformat', 'swiftlint'] }
    );
  });

  it('allows only explicit reasoned non-blocking policy and keeps it visible with provenance', () => {
    withRepo(
      (root, home) => {
        const result = resolve(root, home, ['src/app.ts', 'pkg/app.go']);
        const golang = result.stacks.find((stack) => stack.plugin === 'golang');
        assert.deepStrictEqual(
          golang && {
            blocking: golang.blocking,
            reason: golang.policyReason,
            source: golang.policySource,
          },
          {
            blocking: false,
            reason: 'generated SDK is advisory during migration',
            source: 'gennady.yaml',
          }
        );
        assert.strictEqual(result.readiness.status, 'DEGRADED');
        assert.ok(
          result.readiness.entries.some(
            (entry) =>
              entry.plugin === 'golang' &&
              entry.blocking === false &&
              entry.policyReason === 'generated SDK is advisory during migration' &&
              entry.policySource === 'gennady.yaml'
          )
        );
        assert.strictEqual(
          result.composed.provenance.get('verify.presets.golang.blocking'),
          'gennady.yaml'
        );
      },
      {
        tools: ['swift', 'swiftformat', 'swiftlint'],
        yaml: [
          'verify:',
          '  presets:',
          '    golang:',
          '      blocking: false',
          '      reason: generated SDK is advisory during migration',
          '',
        ].join('\n'),
      }
    );
  });

  it('rejects non-blocking policy without a non-empty reason', () => {
    withRepo(
      (root, home) => {
        assert.throws(
          () => resolve(root, home, ['pkg/app.go']),
          (error: unknown) => {
            assert.ok(error instanceof VerifyConfigError);
            assert.strictEqual(error.code, 'VERIFY_CONFIG_DISABLE_REASON_REQUIRED');
            assert.strictEqual(error.path, 'verify.presets.golang.reason');
            return true;
          }
        );
      },
      {
        yaml: 'verify:\n  presets:\n    golang:\n      blocking: false\n',
      }
    );
  });

  it('keeps distinct winning provenance for blocking and its inherited reason', () => {
    withRepo(
      (root, home) => {
        fs.writeFileSync(
          path.join(root, '.gennadyrc'),
          '{"verify":{"presets":{"golang":{"blocking":false}}}}\n'
        );
        const result = resolve(root, home, ['pkg/app.go']);
        const golang = result.stacks.find((stack) => stack.plugin === 'golang');
        assert.strictEqual(golang?.policySource, '.gennadyrc');
        assert.strictEqual(golang?.policyReasonSource, 'gennady.yaml');
        assert.ok(
          result.readiness.entries.some(
            (entry) =>
              entry.plugin === 'golang' &&
              entry.policySource === '.gennadyrc' &&
              entry.policyReasonSource === 'gennady.yaml'
          )
        );
      },
      {
        yaml: [
          'verify:',
          '  presets:',
          '    golang:',
          '      blocking: false',
          '      reason: inherited explanation',
          '',
        ].join('\n'),
      }
    );
  });

  it('uses stack.use only as detected intersection and preserves its ordering', () => {
    withRepo(
      (root, home) => {
        const result = resolve(root, home, ['src/app.ts', 'pkg/app.go']);
        assert.deepStrictEqual(
          result.stacks.map((stack) => stack.plugin),
          ['node', 'golang']
        );
        assert.ok(!result.stacks.some((stack) => stack.plugin === 'swift'));
      },
      {
        markers: 'node-go',
        yaml: 'stack:\n  use: [node, swift, golang]\n',
      }
    );
  });

  it('does not smuggle anystack back when stack.use excludes every owner', () => {
    withRepo(
      (root, home) => {
        assert.throws(
          () => resolve(root, home, ['main.exotic']),
          (error: unknown) => {
            assert.ok(error instanceof VerifyConfigError);
            assert.strictEqual(error.code, 'VERIFY_CONFIG_INVALID_PLAN');
            assert.strictEqual(error.path, 'scope.files');
            return true;
          }
        );
      },
      { markers: 'node-go', yaml: 'stack:\n  use: [node]\n' }
    );
  });

  it('scopes anystack participation to stack.anystack.scope globs', () => {
    withRepo(
      (root, home) => {
        const nodeOwned = resolve(root, home, ['src/app.ts']);
        assert.notStrictEqual(
          nodeOwned.stacks.find((entry) => entry.plugin === 'anystack')?.participation,
          'affected',
          'scope: [Sources/**] must keep anystack out of a node-owned target scope'
        );
        assert.ok(
          nodeOwned.plan.steps.every((step) => step.plugin === 'node'),
          'an unrelated scope must keep only the owning stack steps'
        );
        const scoped = resolve(root, home, ['Sources/App.swift']);
        assert.strictEqual(
          scoped.stacks.find((entry) => entry.plugin === 'anystack')?.participation,
          'affected',
          'a target file matching stack.anystack.scope must include anystack'
        );
        const rootConfig = resolve(root, home, ['gennady.yaml']);
        assert.notStrictEqual(
          rootConfig.stacks.find((entry) => entry.plugin === 'anystack')?.participation,
          'affected',
          'explicit stack.anystack.scope must narrow even a root-config files-scope'
        );
        assert.ok(
          rootConfig.plan.steps.every((step) => step.plugin === 'node'),
          'a root-config scope excluded by stack.anystack.scope must keep only the owning stack steps'
        );
        const rootConfigAndSwift = resolve(root, home, ['gennady.yaml', 'Sources/App.swift']);
        assert.strictEqual(
          rootConfigAndSwift.stacks.find((entry) => entry.plugin === 'anystack')?.participation,
          'affected',
          'a root-config scope that also matches stack.anystack.scope must include anystack'
        );
      },
      {
        markers: 'node-go',
        yaml: 'stack:\n  use: [node, anystack]\n  anystack:\n    scope: ["Sources/**"]\n',
      }
    );
  });

  it('keeps the always-affects anystack behaviour when stack.anystack.scope is unset', () => {
    withRepo(
      (root, home) => {
        const result = resolve(root, home, ['src/app.ts']);
        assert.strictEqual(
          result.stacks.find((entry) => entry.plugin === 'anystack')?.participation,
          'affected'
        );
      },
      { markers: 'node-go', yaml: 'stack:\n  use: [node, anystack]\n' }
    );
  });

  it('rejects a malformed stack.anystack.scope', () => {
    withRepo(
      (root, home) => {
        assert.throws(
          () => resolve(root, home, ['src/app.ts']),
          (error: unknown) => {
            assert.ok(error instanceof VerifyConfigError);
            assert.strictEqual(error.path, 'stack.anystack.scope');
            return true;
          }
        );
      },
      {
        markers: 'node-go',
        yaml: 'stack:\n  use: [node, anystack]\n  anystack:\n    scope: "Sources/**"\n',
      }
    );
  });

  it('keeps one composed DAG so an explicit cross-plugin dependency pulls closure', () => {
    withRepo(
      (root, home) => {
        const result = resolve(root, home, ['src/app.ts']);
        assert.strictEqual(
          result.stacks.find((stack) => stack.plugin === 'golang')?.participation,
          'dependency'
        );
        assert.deepStrictEqual(
          result.plan.steps.slice(0, 4).map((step) => step.id),
          ['golang:generate', 'golang:build', 'golang:vet', 'node:type-check']
        );
        assert.deepStrictEqual(
          result.plan.steps.find((step) => step.id === 'golang:vet')?.command?.argv,
          [path.join(root, 'bin', 'go'), 'vet', './...']
        );
      },
      {
        yaml: [
          'verify:',
          '  presets:',
          '    node:',
          '      steps:',
          '        type-check:',
          '          needs: [golang:vet]',
          '',
        ].join('\n'),
      }
    );
  });

  it('selects an arbitrary selector only for the affected plugin and keeps dependency closure', () => {
    withRepo(
      (root, home) => {
        const result = resolveMultistackVerifyPlan(root, 'release-check', {
          homeDirectory: home,
          scope: { mode: 'files', files: ['src/app.ts'] },
        });

        assert.strictEqual(
          result.stacks.find((stack) => stack.plugin === 'golang')?.participation,
          'unaffected'
        );
        assert.deepStrictEqual(
          result.plan.steps.map((step) => step.id),
          [
            'node:type-check',
            'node:lint-fix',
            'node:lint',
            'node:format-fix',
            'node:format',
            'node:unit',
            'node:release-proof',
          ]
        );
      },
      {
        markers: 'node-go',
        yaml: [
          'verify:',
          '  presets:',
          '    node:',
          '      phases:',
          '        release-check:',
          '          include: [release]',
          '      steps:',
          '        release-proof:',
          '          tags: [release]',
          '          needs: [unit]',
          '          executor: local',
          '          effect: observe',
          '          command:',
          '            argv: [node, verify-release.mjs]',
          '            cwd: .',
          '          timeout: 2m',
          '          onFailure: stop-phase',
          '',
        ].join('\n'),
      }
    );
  });

  it('does not require a phantom phase from a second stack for a named project diagnostic', () => {
    withRepo(
      (root, home) => {
        const options = { homeDirectory: home, scope: { mode: 'all' as const, files: [] } };
        const exam = resolveMultistackVerifyPlan(root, 'repo-doctor', options);
        assert.deepEqual(
          exam.plan.steps.map((step) => step.id),
          ['node:health']
        );
        assert.equal(
          exam.readiness.entries.some(
            (entry) => entry.requirementId === 'anystack:declarative-steps'
          ),
          false
        );
        assert.equal(
          exam.stacks.find((stack) => stack.plugin === 'anystack')?.participation,
          'unaffected'
        );
        const full = resolveMultistackVerifyPlan(root, 'full', options);
        assert.equal(
          full.readiness.entries.some(
            (entry) =>
              entry.requirementId === 'anystack:declarative-steps' && entry.status === 'BLOCKED'
          ),
          true
        );
      },
      {
        markers: 'node-go',
        yaml: `stack:
  use: [node, anystack]
verify:
  presets:
    node:
      phases:
        repo-doctor:
          include: [health]
      steps:
        health:
          tags: [health]
          executor: local
          effect: observe
          command:
            argv: [node, scripts/doctor.mjs]
            cwd: .
          timeout: 2m
          onFailure: stop-phase
`,
      }
    );
  });
  it('lets anystack provide config-only arbitrary selectors without loading external code', () => {
    withRepo(
      (root, home) => {
        const result = resolveMultistackVerifyPlan(root, 'deploy', {
          homeDirectory: home,
          scope: { mode: 'files', files: ['main.exotic'] },
        });

        assert.deepStrictEqual(
          result.plan.steps.map((step) => step.id),
          ['anystack:deploy-proof']
        );
        assert.strictEqual(result.readiness.status, 'READY');
      },
      {
        markers: 'none',
        yaml: [
          'stack:',
          '  use: [anystack]',
          'verify:',
          '  presets:',
          '    anystack:',
          '      phases:',
          '        deploy:',
          '          include: [deploy]',
          '      steps:',
          '        deploy-proof:',
          '          tags: [deploy]',
          '          executor: local',
          '          effect: observe',
          '          command:',
          '            argv: [node, verify-deploy.mjs]',
          '            cwd: .',
          '          timeout: 2m',
          '          onFailure: stop-phase',
          '',
        ].join('\n'),
      }
    );
  });

  it('leaves remote-trust selectors blocked until runtime supplies an exact provider observer', () => {
    withRepo(
      (root, home) => {
        const result = resolveMultistackVerifyPlan(root, 'deploy', {
          homeDirectory: home,
          scope: { mode: 'files', files: ['main.exotic'] },
        });
        assert.deepStrictEqual(result.plan.trust, {
          level: 'remote-provider',
          source: 'gennady.yaml',
        });
        assert.strictEqual(result.readiness.status, 'BLOCKED');
        assert.ok(
          result.readiness.entries.some(
            (entry) =>
              entry.requirementId === 'anystack:selector-trust' && entry.status === 'BLOCKED'
          )
        );
      },
      {
        markers: 'none',
        yaml: [
          'stack:',
          '  use: [anystack]',
          'verify:',
          '  presets:',
          '    anystack:',
          '      phases:',
          '        deploy:',
          '          include: [deploy]',
          '          trust: remote-provider',
          '      steps:',
          '        deploy-proof:',
          '          tags: [deploy]',
          '          executor: local',
          '          effect: observe',
          '          command:',
          '            argv: [node, verify-deploy.mjs]',
          '            cwd: .',
          '          timeout: 2m',
          '          onFailure: stop-phase',
          '',
        ].join('\n'),
      }
    );
  });

  it('routes an unowned target to a visible blocked anystack instead of a zero-step pass', () => {
    withRepo((root, home) => {
      const result = resolve(root, home, ['main.exotic']);
      assert.deepStrictEqual(
        result.stacks.map(({ plugin, participation }) => [plugin, participation]),
        [
          ['swift', 'unaffected'],
          ['golang', 'unaffected'],
          ['node', 'unaffected'],
          ['anystack', 'affected'],
        ]
      );
      assert.deepStrictEqual(result.plan.steps, []);
      assert.strictEqual(result.readiness.status, 'BLOCKED');
      assert.ok(
        result.readiness.entries.some(
          (entry) => entry.requirementId === 'anystack:declarative-steps'
        )
      );
    });
  });

  it('is deterministic across repeated planning regardless of registry/map insertion concerns', () => {
    withRepo((root, home) => {
      const first = resolve(root, home, ['src/app.ts', 'pkg/app.go', 'Sources/App.swift']);
      const second = resolve(root, home, [
        'Sources/App.swift',
        'pkg/app.go',
        'src/app.ts',
        'src/app.ts',
      ]);
      assert.deepStrictEqual(
        first.stacks.map((stack) => stack.plugin),
        second.stacks.map((stack) => stack.plugin)
      );
      assert.deepStrictEqual(
        first.plan.steps.map((step) => step.id),
        second.plan.steps.map((step) => step.id)
      );
      assert.deepStrictEqual([...first.composed.provenance], [...second.composed.provenance]);
    });
  });

  it('keeps exact SDD bracket tombstones while rejecting authored absent masks and unsafe tombstones', () => {
    withRepo((root, home) => {
      const file = 'pages/[id].tsx';
      const result = resolveMultistackVerifyPlan(root, 'code', {
        homeDirectory: home,
        scope: { mode: 'files', files: [file] },
        knownDeletedFiles: [file],
      });
      assert.deepEqual(result.scope.files, [file]);
      assert.equal(
        result.stacks.find((stack) => stack.plugin === 'node')?.participation,
        'affected'
      );
      assert.throws(() => resolve(root, home, [file]), VerifyConfigError);
      for (const invalid of ['src/*.ts', '../escape.ts', '/tmp/escape.ts']) {
        assert.throws(
          () =>
            resolveMultistackVerifyPlan(root, 'code', {
              homeDirectory: home,
              scope: { mode: 'files', files: [invalid] },
              knownDeletedFiles: [invalid],
            }),
          VerifyConfigError,
          invalid
        );
      }
      fs.mkdirSync(path.join(root, 'real'));
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'));
      const alias = 'alias/[id].tsx';
      assert.throws(
        () =>
          resolveMultistackVerifyPlan(root, 'code', {
            homeDirectory: home,
            scope: { mode: 'files', files: [alias] },
            knownDeletedFiles: [alias],
          }),
        VerifyConfigError
      );
    });
  });

  it('plans existing files whose names hold glob metacharacters as exact Target Files', () => {
    withRepo((root, home) => {
      fs.mkdirSync(path.join(root, 'pages'));
      fs.mkdirSync(path.join(root, 'a'));
      fs.writeFileSync(path.join(root, 'pages', '[...slug].tsx'), 'export {};\n');
      fs.writeFileSync(path.join(root, 'a', '{b}.ts'), 'export {};\n');
      assert.doesNotThrow(() => resolve(root, home, [], 'all'));
      const result = resolve(root, home, ['pages/[...slug].tsx', 'a/{b}.ts']);
      assert.deepStrictEqual(result.scope.files, ['a/{b}.ts', 'pages/[...slug].tsx']);
      assert.strictEqual(
        result.stacks.find((stack) => stack.plugin === 'node')?.participation,
        'affected'
      );
    });
  });

  it('keeps a VCS-reported deleted path literal but rejects an absent authored mask', () => {
    withRepo((root, home) => {
      const base = trackedDeletion(root, 'pages/[id].tsx');
      const changed = resolve(root, home, ['pages/[id].tsx'], 'changed', base);
      assert.deepStrictEqual(changed.scope.files, ['pages/[id].tsx']);
      for (const mask of ['pages/[id].tsx', 'src/*.ts', 'a/{b}.ts']) {
        assert.throws(
          () => resolve(root, home, [mask]),
          (error: unknown) => {
            assert.ok(error instanceof VerifyConfigError);
            assert.strictEqual(error.code, 'VERIFY_CONFIG_INVALID_TYPE');
            assert.match(error.message, /is not repo-relative|is not an exact repo-relative path/);
            return true;
          }
        );
      }
    });
  });

  it('rejects changed-mode missing paths without VCS deletion evidence and unsafe tombstone parents', () => {
    withRepo((root, home) => {
      const base = trackedDeletion(root, 'deleted.ts');
      assert.throws(
        () => resolve(root, home, ['never-tracked/[id].tsx'], 'changed', base),
        /VCS|deleted|deletion|tracked/
      );
      assert.throws(
        () => resolve(root, home, ['deleted.ts'], 'changed', 'missing-branch'),
        /Cannot prove VCS deletions/
      );
      fs.symlinkSync(home, path.join(root, 'linked'), 'dir');
      assert.throws(
        () => resolve(root, home, ['linked/[id].tsx'], 'changed', 'HEAD'),
        /symlink|unsafe/
      );
    });
  });

  it('canonicalizes deleted-file paths before scope ownership and reporting', () => {
    withRepo((root, home) => {
      const base = trackedDeletion(root, 'deleted.ts');
      const result = resolve(root, home, ['src/../deleted.ts', 'deleted.ts'], 'changed', base);
      assert.deepStrictEqual(result.scope.files, ['deleted.ts']);
      assert.strictEqual(result.scope.changedFrom, base);
      assert.strictEqual(
        result.stacks.find((stack) => stack.plugin === 'node')?.participation,
        'affected'
      );
    });
  });

  it('requires and preserves exact changed-base identity as part of deterministic scope', () => {
    withRepo((root, home) => {
      for (const invalid of [
        undefined,
        '',
        ' origin/main',
        'origin/main\n',
        'main..other',
        'HEAD~1',
      ]) {
        assert.throws(
          () => resolve(root, home, ['src/app.ts'], 'changed', invalid),
          (error: unknown) => {
            assert.ok(error instanceof VerifyConfigError);
            assert.strictEqual(error.path, 'scope.changedFrom');
            return true;
          }
        );
      }

      const main = resolve(root, home, ['src/app.ts'], 'changed', 'origin/main');
      const release = resolve(root, home, ['src/app.ts'], 'changed', 'release/v2');
      assert.deepStrictEqual(main.scope, {
        mode: 'changed',
        files: ['src/app.ts'],
        changedFrom: 'origin/main',
      });
      assert.deepStrictEqual(release.scope, {
        mode: 'changed',
        files: ['src/app.ts'],
        changedFrom: 'release/v2',
      });
      assert.notDeepStrictEqual(main.scope, release.scope);
      assert.deepStrictEqual(
        main.plan.steps.map((step) => step.id),
        release.plan.steps.map((step) => step.id)
      );

      const empty = resolve(root, home, [], 'changed', 'origin/main');
      assert.deepStrictEqual(empty.scope, {
        mode: 'changed',
        files: [],
        changedFrom: 'origin/main',
      });
      assert.ok(empty.stacks.every((stack) => stack.participation === 'affected'));
      const replay = resolveMultistackVerifyPlan(root, 'code', {
        homeDirectory: home,
        scope: empty.scope,
      });
      assert.deepStrictEqual(replay.scope, empty.scope);
      assert.deepStrictEqual(
        replay.plan.steps.map((step) => step.id),
        empty.plan.steps.map((step) => step.id)
      );
      assert.deepStrictEqual(replay.stacks, empty.stacks);

      const files = resolve(root, home, [], 'files');
      assert.deepStrictEqual(files.scope, { mode: 'files', files: [] });
      assert.ok(files.stacks.every((stack) => stack.participation === 'affected'));
    });
  });
});
