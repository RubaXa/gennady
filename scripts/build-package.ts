// @file: Build the public CLI and declarations or pack them in a private empty directory.
// @spec: INFRA-NPM-PUBLISH
// @consumers: build:publish, pack:local, pack-draft
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const exec = promisify(execFile);
const start = performance.now();
const { values } = parseArgs({
  options: { pack: { type: 'boolean' }, 'pack-destination': { type: 'string' } },
});
const destination = resolve(values['pack-destination'] ?? root);
const packing = values.pack || values['pack-destination'] !== undefined;
const output = packing ? mkdtempSync(join(tmpdir(), 'gennady-pack-')) : root;
const dist = join(output, 'dist');

async function run(stage: string, program: string, args: string[], cwd = root) {
  const at = performance.now();
  try {
    const result = await exec(program, args, { cwd, maxBuffer: 16 * 1024 * 1024 });
    if (result.stderr) process.stderr.write(result.stderr);
    return result.stdout;
  } catch (error) {
    if (error instanceof Error && 'stdout' in error) console.error(error.stdout);
    throw error;
  } finally {
    console.error('[package]', stage, Math.round(performance.now() - at), 'ms');
  }
}

async function declarations() {
  await run('tsc', process.execPath, [
    join(root, 'node_modules/typescript/bin/tsc'),
    '-p',
    'tsconfig.types.json',
    '--outDir',
    dist,
  ]);
  await run('normalize', process.execPath, [
    '--import',
    'tsx',
    'scripts/normalize-dts-imports.ts',
    dist,
  ]);
}
function javascript() {
  return run('vite', process.execPath, [
    join(root, 'node_modules/vite/bin/vite.js'),
    'build',
    '--outDir',
    dist,
  ]);
}

try {
  // Neither compiler consumes the other's output. Join both even if one fails.
  if (availableParallelism() >= 4) {
    const results = await Promise.allSettled([javascript(), declarations()]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } else {
    await javascript();
    await declarations();
  }
  await run('assets', process.execPath, [
    '--import',
    'tsx',
    'scripts/prepare-publish-artifacts.ts',
    output,
  ]);
  if (packing) {
    for (const file of [
      'package.json',
      '.npmignore',
      'README.md',
      'cli/cmd/README.md',
      'cli/cmd/orient/README.md',
      'ai',
    ]) {
      const target = join(output, file);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(join(root, file), target, { recursive: true });
    }
    const archive = await run(
      'pack',
      'npm',
      ['pack', '--json', '--ignore-scripts', '--offline', '--pack-destination', destination],
      output
    );
    process.stdout.write(archive);
  }
} finally {
  if (packing) rmSync(output, { recursive: true, force: true });
  console.error('[package] total', Math.round(performance.now() - start), 'ms');
}
