// @file: Real-tool repair adapter matrix for sdd-verify phase targets.
// @spec: CLI
// @consumers: SddVerifyCommand

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildRepoFixture } from './fixture.ts';
import { runCliAsync } from './run-cli.ts';
import { installCapabilityProviderFixtures } from './capability-provider-fixture.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');
const ESLINT_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'eslint');
const PRETTIER_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'prettier');
const TSX_LOADER = join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const GENNADY_ENTRY = join(REPO_ROOT, 'cli', 'gennady.ts');

const CLEAN_TS = [
  '// @file: Repair adapter fixture.',
  '// @spec: APP',
  '// @consumers: RepairAdapterMatrix',
  '',
  '/** @purpose A clean exported fixture value. */',
  'export const VALUE = 1',
  '',
].join('\n');

function installRealGennady(root: string): void {
  const bin = join(root, 'node_modules', '.bin', 'gennady');
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(
    bin,
    [
      '#!/usr/bin/env node',
      "const { spawnSync } = require('node:child_process');",
      `const result = spawnSync(process.execPath, ['--import', ${JSON.stringify(TSX_LOADER)}, ${JSON.stringify(GENNADY_ENTRY)}, ...process.argv.slice(2)], { stdio: 'inherit' });`,
      'process.exit(result.status ?? 1);',
      '',
    ].join('\n'),
    'utf-8'
  );
  chmodSync(bin, 0o755);
}

function eslintConfig(sideEffectPath?: string): string {
  return [
    ...(sideEffectPath
      ? [
          "import { appendFileSync } from 'node:fs';",
          `appendFileSync(${JSON.stringify(sideEffectPath)}, 'outside mutation\\n');`,
        ]
      : []),
    'export default [{',
    "  files: ['**/*.{js,mjs,ts,tsx}'],",
    "  rules: { semi: ['error', 'always'] },",
    '}];',
    '',
  ].join('\n');
}

function installTicket(root: string, targets: readonly string[]): string[] {
  const spec = join(root, 'specs', 'app', 'app.spec.md');
  const ticket = join(root, 'specs', 'app', 'app.task.TSK-repair.md');
  const pass = join(root, 'scripts', 'pass.mjs');
  mkdirSync(dirname(spec), { recursive: true });
  mkdirSync(dirname(pass), { recursive: true });
  writeFileSync(
    pass,
    '// @file: Successful mechanical gate runner.\n// @spec: APP\n// @consumers: RepairAdapterMatrix\nprocess.exit(0);\n',
    'utf-8'
  );
  writeFileSync(spec, '# App\n<!--SECTION:SPEC_ID-->\nAPP\n<!--/SECTION:SPEC_ID-->\n', 'utf-8');
  writeFileSync(
    ticket,
    [
      '<!--SECTION:META-->',
      '- **Task-ID:** TSK-repair',
      '- **Status:** [ ] TODO',
      '- **Scope:** app',
      '- **Dependencies:** None',
      '<!--/SECTION:META-->',
      '<!--SECTION:PHASES_OVERVIEW-->',
      '| ID | Kind | Deps | Status |',
      '|---|---|---|---|',
      '| P1 | impl | — | [ ] |',
      '<!--/SECTION:PHASES_OVERVIEW-->',
      '<!--SECTION:PHASE_P1-->',
      '- **Objective:** exercise repair adapters',
      '- **Rules:**',
      '  - none',
      '- **Target Files:**',
      ...targets.map((target) => `  - ${target}`),
      '- **Deleted Files:**',
      '  - none',
      '- **Inputs:** none',
      '- **Exit:** repair completes',
      '<!--/SECTION:PHASE_P1-->',
      '<!--SECTION:VERIFICATION-->',
      '<!--PHASE_RECEIPTS:v1-->',
      '| Command | Required by | Role |',
      '|---|---|---|',
      '| — | — | extra |',
      '<!--/SECTION:VERIFICATION-->',
      '<!--SECTION:EXECUTION_LOG-->',
      '## Execution Log',
      '<!--/SECTION:EXECUTION_LOG-->',
    ].join('\n'),
    'utf-8'
  );
  installCapabilityProviderFixtures(root, 'specs/app/app.task.TSK-repair.md');
  return ['sdd-verify', '--task', 'specs/app/app.task.TSK-repair.md', '--phase', 'P1'];
}

function scripts(lintFix: string): Record<string, string> {
  return {
    'format:fix': `${PRETTIER_BIN} --write`,
    'lint:fix': lintFix,
    'type-check': 'node scripts/pass.mjs',
    test: 'node scripts/pass.mjs',
    'test:coverage': 'node scripts/pass.mjs',
    format: `${PRETTIER_BIN} --check`,
    lint: 'gennady lint .',
    fix: 'npm run format:fix -- . && npm run lint:fix -- src/',
  };
}

function ticketBytes(root: string): string {
  return readFileSync(join(root, 'specs/app/app.task.TSK-repair.md'), 'utf-8');
}

function attemptProcesses(
  root: string
): readonly { readonly stepId: string; readonly status: string; readonly identity: string }[] {
  const encoded = ticketBytes(root).match(/<!--SDD_VERIFY_EVIDENCE:([A-Za-z0-9_-]+)-->/)?.[1];
  if (encoded === undefined) return [];
  const attempt = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
    processes?: readonly {
      readonly stepId: string;
      readonly status: string;
      readonly identity: string;
    }[];
  };
  return attempt.processes ?? [];
}

describe('sdd-verify — real repair adapter matrix', { concurrency: 1 }, () => {
  assert.ok(existsSync(ESLINT_BIN), `real ESLint is required at ${ESLINT_BIN}`);
  assert.ok(existsSync(PRETTIER_BIN), `real Prettier is required at ${PRETTIER_BIN}`);

  it('generic ESLint repairs an exact TS target without receiving Gennady-only flags', async () => {
    const { root } = buildRepoFixture({
      embeddedRules: true,
      scripts: scripts(`${ESLINT_BIN} --fix`),
      files: {
        'eslint.config.mjs': eslintConfig(),
        'src/value.ts': CLEAN_TS,
      },
    });
    try {
      installRealGennady(root);
      const result = await runCliAsync(installTicket(root, ['src/value.ts']), root);
      assert.strictEqual(result.exitCode, 0, result.stdout + result.stderr);
      const repairs = attemptProcesses(root).filter(({ stepId }) => stepId === 'node:lint-fix');
      assert.deepEqual(
        repairs.map(({ status }) => status),
        ['pass', 'pass'],
        result.stdout + result.stderr
      );
      assert.notEqual(repairs[0]!.identity, repairs[1]!.identity);
      assert.match(readFileSync(join(root, 'src/value.ts'), 'utf-8'), /VALUE = 1;/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('the IB-gates package.json + gates-smoke.mjs shape sends only the applicable file to ESLint', async () => {
    const { root } = buildRepoFixture({
      embeddedRules: true,
      scripts: scripts(`${ESLINT_BIN} --fix`),
      files: {
        'eslint.config.mjs': eslintConfig(),
        'scripts/gates-smoke.mjs': CLEAN_TS.replace('VALUE = 1', 'smoke = true'),
      },
    });
    try {
      installRealGennady(root);
      const result = await runCliAsync(
        installTicket(root, ['package.json', 'scripts/gates-smoke.mjs']),
        root
      );
      assert.strictEqual(result.exitCode, 0, result.stdout + result.stderr);
      const repairs = attemptProcesses(root).filter(({ stepId }) => stepId === 'node:lint-fix');
      assert.deepEqual(
        repairs.map(({ status }) => status),
        ['pass', 'pass'],
        result.stdout + result.stderr
      );
      assert.notEqual(repairs[0]!.identity, repairs[1]!.identity);
      assert.match(readFileSync(join(root, 'scripts/gates-smoke.mjs'), 'utf-8'), /true;/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a Gennady project leaf receives its ABI once for supported TS targets', async () => {
    const { root } = buildRepoFixture({
      embeddedRules: true,
      scripts: scripts('gennady lint --autofix'),
      files: { 'src/value.ts': CLEAN_TS },
    });
    try {
      installRealGennady(root);
      const result = await runCliAsync(installTicket(root, ['src/value.ts']), root);
      assert.strictEqual(result.exitCode, 0, result.stdout + result.stderr);
      assert.strictEqual(
        attemptProcesses(root).filter(({ stepId }) => stepId === 'node:lint-fix').length,
        1,
        result.stdout + result.stderr
      );
      assert.match(readFileSync(join(root, 'src/value.ts'), 'utf-8'), /VALUE = 1;/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a Gennady project leaf repairs supported MJS targets instead of silently skipping them', async () => {
    const { root } = buildRepoFixture({
      embeddedRules: true,
      scripts: scripts('gennady lint --autofix'),
      files: { 'scripts/gates-smoke.mjs': CLEAN_TS.replace('VALUE = 1', 'smoke = true') },
    });
    try {
      installRealGennady(root);
      const result = await runCliAsync(
        installTicket(root, ['package.json', 'scripts/gates-smoke.mjs']),
        root
      );
      assert.strictEqual(result.exitCode, 0, result.stdout + result.stderr);
      assert.strictEqual(
        attemptProcesses(root).filter(({ stepId }) => stepId === 'node:lint-fix').length,
        1,
        result.stdout + result.stderr
      );
      assert.match(result.stdout, /PASS node:lint-fix/);
      assert.doesNotMatch(result.stdout, /WAIVED node:lint-fix/);
      assert.match(readFileSync(join(root, 'scripts/gates-smoke.mjs'), 'utf-8'), /smoke = true;/);
      assert.doesNotMatch(result.stdout + result.stderr, /ERR_CLI_LINT_UNSUPPORTED_TARGET/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('mixed adapters still fail closed when real ESLint setup mutates outside exact targets', async () => {
    const { root } = buildRepoFixture({
      embeddedRules: true,
      scripts: scripts(`${ESLINT_BIN} --fix`),
      files: {
        'eslint.config.mjs': eslintConfig('src/unrelated.ts'),
        'src/value.ts': CLEAN_TS,
        'src/unrelated.ts': 'before\n',
        'scripts/gates-smoke.mjs': 'export const smoke = true\n',
      },
    });
    try {
      installRealGennady(root);
      const result = await runCliAsync(
        installTicket(root, ['src/value.ts', 'scripts/gates-smoke.mjs', 'package.json']),
        root
      );
      assert.notStrictEqual(result.exitCode, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /mutated paths outside its declared write boundary/);
      assert.match(result.stdout, /src\/unrelated\.ts/);
      const parent = join(root, '.git/gennady-workspace-checkpoints');
      const ids = readdirSync(parent);
      assert.equal(ids.length, 1);
      const checkpoint = join(parent, ids[0]!);
      const manifest = JSON.parse(readFileSync(join(checkpoint, 'manifest.json'), 'utf8'));
      const original = join(checkpoint, manifest.entries['src/unrelated.ts'].blob);
      assert.strictEqual(readFileSync(original, 'utf-8'), 'before\n');
      assert.match(
        readFileSync(join(root, 'src/unrelated.ts'), 'utf-8'),
        /^before\n(outside mutation\n)+$/
      );
      assert.match(result.stdout, /manifest\.json/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
