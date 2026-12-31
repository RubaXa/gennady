// @file: Real local build/pack/install acceptance for the four declared package entrypoints.
// @spec: INFRA-NPM-PUBLISH
// @consumers: deterministic package regression suite

import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { isBuiltin, createRequire } from 'node:module';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import ts from 'typescript';
import { pathToFileURL } from 'node:url';
import { cleanTestChildEnv } from '../../cli/__tests__/tool-behavior/run-cli.ts';

const packageStart = performance.now();
function timing(name: string, at: number) {
  console.log('[package-test]', name, Math.round(performance.now() - at), 'ms');
}
const ROOT = resolve(import.meta.dirname, '../..');
const ENTRIES = {
  '.': ['createMonitor', 'diff', 'observe', 'DuplicateProviderError', 'ProviderNotFoundError'],
  './providers/claude': [
    'ClaudeProvider',
    'psInfo',
    'parseClaudeArgs',
    'readSessionJson',
    'readSessionTitle',
  ],
  './providers/opencode': [
    'OpenCodeProvider',
    'querySessions',
    'queryLastMessage',
    'parseModelJson',
  ],
  './stack': [
    'loadVerifyConfig',
    'VerifyConfigError',
    'composePresets',
    'resolveSddVerifySelector',
    'selectPhase',
    'resolveDependencies',
    'validatePlan',
    'VerifyPlanError',
    'allOf',
    'exitCodeMatches',
    'outputMatches',
    'streamMatches',
    'parseDuration',
    'execFileTrimSafe',
  ],
} as const;

type PackageShape = {
  main: string;
  types: string;
  dependencies: Record<string, string>;
  exports: Record<string, string | { types: string; import: string; default: string }>;
};
const context = {
  fixture: '',
  build: '',
  consumer: '',
  installed: '',
  manifest: null as PackageShape | null,
  files: new Set<string>(),
};

function commandOptions(cwd: string, overrides: NodeJS.ProcessEnv = {}) {
  const { fixture } = context;
  return {
    cwd,
    encoding: 'utf8' as const,
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...cleanTestChildEnv(process.env),
      // This port builds and imports production artifacts, even under NODE_ENV=test topology.
      NODE_ENV: 'production',
      HOME: join(fixture, 'home'),
      NODE_PATH: '',
      NODE_OPTIONS: '',
      NODE_NO_WARNINGS: '1',
      npm_config_cache: join(fixture, 'cache'),
      npm_config_userconfig: join(fixture, 'empty.npmrc'),
      npm_config_offline: 'true',
      ...overrides,
    },
  };
}

function run(
  command: string,
  args: string[],
  cwd: string,
  overrides: NodeJS.ProcessEnv = {}
): string {
  const result = spawnSync(command, args, commandOptions(cwd, overrides));
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(' ')}\n${result.error ?? ''}\n${result.stdout}\n${result.stderr}`
  );
  return result.stdout;
}

function targets(entry: string): { js: string; types: string } {
  const { manifest } = context;
  assert.ok(manifest);
  const target = manifest.exports[entry];
  return typeof target === 'string'
    ? { js: target, types: target }
    : { js: target.import, types: target.types };
}

function assertClosure(path: string, declarations = true, visited = new Set<string>()): void {
  if (visited.has(path)) return;
  visited.add(path);
  const { installed, manifest, files } = context;
  const shippedPath = relative(installed, path).split('\\').join('/');
  assert.ok(!shippedPath.startsWith('../'), `package closure escaped to ${path}`);
  assert.ok(files.has(shippedPath), `not shipped in tarball: ${shippedPath}`);
  assert.ok(existsSync(path), `dangling package reference: ${path}`);
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  const imports: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      imports.push(node.moduleSpecifier.text);
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    )
      imports.push(node.argument.literal.text);
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    )
      imports.push(node.arguments[0].text);
    if (
      ts.isExternalModuleReference(node) &&
      node.expression &&
      ts.isStringLiteral(node.expression)
    )
      imports.push(node.expression.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const specifier of imports) {
    assert.doesNotMatch(
      specifier,
      /\.ts$|^#/,
      `source-only package import in ${path}: ${specifier}`
    );
    if (specifier.startsWith('.')) {
      assertClosure(
        resolve(dirname(path), declarations ? specifier.replace(/\.js$/, '.d.ts') : specifier),
        declarations,
        visited
      );
    } else if (!declarations && !isBuiltin(specifier)) {
      const name = specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0];
      assert.ok(manifest?.dependencies[name], `unbundled non-runtime dependency: ${specifier}`);
      assert.ok(
        existsSync(join(context.consumer, 'node_modules', name, 'package.json')),
        `missing installed runtime dependency: ${name}`
      );
    }
  }
}

// Optional read-only fast path. Consume only content addressed by the checked-in lock,
// never npm metadata/config. npm install still has a private empty cache and local files.
// Different npm versions/layouts or missing objects use the installed package as before.
function lockedArchive(cache: string, integrity?: string): Buffer | undefined {
  if (!integrity || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) return undefined;
  const key = Buffer.from(integrity.slice(7), 'base64').toString('hex');
  const path = join(
    cache,
    '_cacache',
    'content-v2',
    'sha512',
    key.slice(0, 2),
    key.slice(2, 4),
    key.slice(4)
  );
  try {
    if (!lstatSync(path).isFile()) return undefined;
    const bytes = readFileSync(path);
    if ('sha512-' + createHash('sha512').update(bytes).digest('base64') === integrity) return bytes;
  } catch {
    // The optional cache may be unreadable or concurrently evicted.
  }
  return undefined;
}

it('only reuses physical npm archives matching the lockfile integrity', () => {
  const cache = mkdtempSync(join(tmpdir(), 'gennady-archive-test-'));
  try {
    const bytes = readFileSync(join(ROOT, 'package.json'));
    const digest = createHash('sha512').update(bytes).digest();
    const key = digest.toString('hex');
    const integrity = 'sha512-' + digest.toString('base64');
    const file = join(
      cache,
      '_cacache',
      'content-v2',
      'sha512',
      key.slice(0, 2),
      key.slice(2, 4),
      key.slice(4)
    );
    mkdirSync(dirname(file), { recursive: true });
    assert.equal(lockedArchive(cache, integrity), undefined);
    writeFileSync(file, bytes);
    assert.deepEqual(lockedArchive(cache, integrity), bytes);
    assert.equal(lockedArchive(cache, 'sha512-../'), undefined);
    writeFileSync(file, 'changed');
    assert.equal(lockedArchive(cache, integrity), undefined);
    rmSync(file);
    symlinkSync(join(ROOT, 'package.json'), file);
    assert.equal(lockedArchive(cache, integrity), undefined);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

function prepareRuntime(fixture: string): Record<string, unknown> {
  // Reuse verified package bytes if available. Never require the caller's npm cache.
  const cache = process.env.npm_config_cache || join(homedir(), '.npm');
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { dev?: boolean; optional?: boolean; integrity?: string }>;
  };
  const runtimePackages: Record<string, unknown> = {};
  for (const [path, info] of Object.entries(lock.packages)) {
    if (
      !path.startsWith('node_modules/') ||
      info.dev ||
      info.optional ||
      !existsSync(join(ROOT, path))
    )
      continue;
    const archiveRoot = join(fixture, 'runtime', String(Object.keys(runtimePackages).length));
    const localSource = join(archiveRoot, 'package');
    mkdirSync(archiveRoot, { recursive: true });
    const archive = join(archiveRoot, 'installed.tgz');
    const packed = lockedArchive(cache, info.integrity);
    if (packed) {
      writeFileSync(archive, packed);
      runtimePackages[path] = { ...info, resolved: `file:${archive}` };
      continue;
    }
    cpSync(join(ROOT, path), localSource, { recursive: true, dereference: true });
    // A directory file: dependency triggers npm's prepare lifecycle even with ignore-scripts
    // on some npm versions. Installed registry packages lack those development-only sources.
    // Rewrap the already-installed bytes as a registry-like tarball, not a source dependency.
    run('tar', ['-czf', archive, '-C', archiveRoot, 'package'], fixture);
    runtimePackages[path] = { ...info, resolved: `file:${archive}`, integrity: undefined };
  }
  return runtimePackages;
}

describe('declared local package exports (R3)', () => {
  before(async () => {
    context.fixture = mkdtempSync(join(tmpdir(), 'gennady-declared-exports-'));
    const { fixture } = context;
    const build = (context.build = join(fixture, 'build'));
    const consumer = (context.consumer = join(fixture, 'consumer'));
    mkdirSync(build);
    mkdirSync(consumer);
    writeFileSync(join(fixture, 'empty.npmrc'), '');
    for (const path of [
      'package.json',
      'package-lock.json',
      '.npmignore',
      'vite.config.ts',
      'tsconfig.json',
      'tsconfig.types.json',
      'index.ts',
      'README.md',
      'cli',
      'services',
      'shared',
      'plugins',
      'utils',
      'scripts',
      'ai',
    ]) {
      cpSync(join(ROOT, path), join(build, path), {
        recursive: true,
        filter: (source) =>
          !source.includes('/__tests__/') &&
          !source.endsWith('.test.ts') &&
          !source.includes('/drafts/'),
      });
    }
    symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(build, 'node_modules'), 'dir');
    // The runtime archives use the locked dependency tree, never files in build/dist.
    // Always join the compiler before a failure can release the fixture.
    const stale = join(build, 'dist/chunks/retired-fixture.js');
    mkdirSync(dirname(stale), { recursive: true });
    writeFileSync(stale, 'old build');
    mkdirSync(join(build, 'dist/inbox-serve'));
    writeFileSync(join(build, 'dist/inbox-serve/index.html'), 'dashboard');
    timing('prepare', packageStart);
    const compile = promisify(execFile)(
      'npm',
      ['run', '--silent', 'pack:local', '--', '--pack-destination', fixture],
      commandOptions(build)
    );
    if (availableParallelism() <= 2) await compile;
    let runtimePackages;
    const runtimeStart = performance.now();
    try {
      runtimePackages = prepareRuntime(fixture);
      timing('runtime', runtimeStart);
    } finally {
      await compile;
    }
    const result = await compile;
    for (const line of result.stderr.split('\n'))
      if (line.startsWith('[package]')) console.log(line);
    const [pack] = JSON.parse(result.stdout) as Array<{
      filename: string;
      files: Array<{ path: string }>;
    }>;
    context.files = new Set(pack.files.map(({ path }) => path));

    assert.ok(!context.files.has('dist/chunks/retired-fixture.js'));
    assert.ok(!context.files.has('dist/inbox-serve/index.html'));
    assert.equal(readFileSync(stale, 'utf8'), 'old build');
    assert.equal(readFileSync(join(build, 'dist/inbox-serve/index.html'), 'utf8'), 'dashboard');
    for (const asset of [
      'cli/cmd/README.md',
      'cli/cmd/orient/README.md',
      'dist/ai/agents/agent-review-verifier.xml',
    ])
      assert.ok(context.files.has(asset), asset);
    const dependency = `file:${join(fixture, pack.filename)}`;
    const original = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const consumerPackage = {
      name: 'local-exports-consumer',
      version: '1.0.0',
      private: true,
      type: 'module',
      dependencies: { gennady: dependency },
    };
    writeFileSync(join(consumer, 'package.json'), JSON.stringify(consumerPackage));
    writeFileSync(
      join(consumer, 'package-lock.json'),
      JSON.stringify({
        name: consumerPackage.name,
        version: consumerPackage.version,
        lockfileVersion: 3,
        packages: {
          '': consumerPackage,
          'node_modules/gennady': {
            version: original.version,
            resolved: dependency,
            dependencies: original.dependencies,
          },
          ...runtimePackages,
        },
      })
    );
    const installStart = performance.now();
    // Native dependency peer/build readiness is not this export-layout contract. Preserve the
    // installed lock closure without re-solving its existing tree-sitter optional peer mismatch.
    run(
      'npm',
      [
        'install',
        '--offline',
        '--ignore-scripts',
        '--legacy-peer-deps',
        '--install-links',
        '--no-audit',
        '--no-fund',
      ],
      consumer
    );
    timing('npm-install', installStart);
    const installed = (context.installed = join(consumer, 'node_modules/gennady'));
    context.manifest = JSON.parse(
      readFileSync(join(installed, 'package.json'), 'utf8')
    ) as PackageShape;
    assert.deepEqual(
      context.manifest,
      JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')),
      'installed manifest must be exact, never a dependency-stripped test package'
    );
    writeFileSync(
      join(consumer, 'cold-import-guard.mjs'),
      `
      import processes from 'node:child_process';
      import http from 'node:http'; import https from 'node:https';
      import net from 'node:net'; import tls from 'node:tls';
      import { syncBuiltinESMExports } from 'node:module';
      globalThis.runtimeEffects = [];
      for (const [owner, names] of [[processes, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']], [http, ['request', 'get', 'createServer']], [https, ['request', 'get', 'createServer']], [net, ['connect', 'createConnection', 'createServer']], [tls, ['connect', 'createServer']]]) {
        for (const name of names) owner[name] = () => { globalThis.runtimeEffects.push(name); throw new Error('cold import side effect: ' + name); };
      }
      globalThis.fetch = () => { globalThis.runtimeEffects.push('fetch'); throw new Error('cold import fetch'); };
      syncBuiltinESMExports();
    `
    );
    for (const name of ['@types/node', 'undici-types']) {
      mkdirSync(dirname(join(consumer, 'node_modules', name)), { recursive: true });
      cpSync(join(ROOT, 'node_modules', name), join(consumer, 'node_modules', name), {
        recursive: true,
        dereference: true,
      });
    }
  });
  after(() => {
    const cleanupStart = performance.now();
    if (context.fixture) rmSync(context.fixture, { recursive: true, force: true });
    timing('cleanup', cleanupStart);
  });

  it('keeps installed CLI startup independent of commands and providers', () => {
    const { installed, files } = context;
    const imports = (path: string) => {
      assert.ok(files.has(path), path);
      const js = ts.createSourceFile(
        path,
        readFileSync(join(installed, path), 'utf8'),
        ts.ScriptTarget.Latest
      );
      return js.statements.flatMap((statement) => {
        if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
        const name = statement.moduleSpecifier;
        return name && ts.isStringLiteral(name) && !isBuiltin(name.text) ? [name.text] : [];
      });
    };
    const eager = imports('dist/gennady.js');
    assert.equal(eager.length, 1, 'only the update check is needed before dispatch');
    assert.match(eager[0], /^\.\/chunks\/update-check-[\w-]+\.js$/);
    assert.deepEqual(imports(posix.join('dist', eager[0])), []);
  });

  it('installed CLI launches the shipped update worker and writes its cache without network access', async () => {
    const { installed, fixture, consumer, files } = context;
    assert.ok(files.has('dist/chunks/update-check-worker.js'));
    const preload = join(fixture, 'update-registry-preload.mjs');
    writeFileSync(
      preload,
      `globalThis.fetch = async (url) => {
        if (String(url) !== 'https://registry.npmjs.org/gennady/latest') throw new Error('unexpected URL');
        return new Response(JSON.stringify({ version: '99.0.0' }), { status: 200 });
      };\n`
    );
    run(process.execPath, [join(installed, 'dist/gennady.js'), 'verify', '--help'], consumer, {
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      GENNADY_NO_UPDATE_CHECK: '0',
      CI: 'false',
      CONTINUOUS_INTEGRATION: 'false',
      LOCALAPPDATA: join(fixture, 'local-app-data'),
    });
    const cache =
      process.platform === 'darwin'
        ? join(fixture, 'home/Library/Caches/gennady/update-check-cache.json')
        : process.platform === 'win32'
          ? join(fixture, 'local-app-data/gennady/update-check-cache.json')
          : join(fixture, 'home/.cache/gennady/update-check-cache.json');
    const deadline = Date.now() + 5000;
    while (!existsSync(cache) && Date.now() < deadline)
      await new Promise((done) => setTimeout(done, 25));
    assert.ok(existsSync(cache), 'installed background worker did not create its cache');
    assert.equal(JSON.parse(readFileSync(cache, 'utf8')).latestVersion, '99.0.0');
  });

  it('R4 copied readonly config closes the actual installed bundle path without agent launch', () => {
    const { installed, files } = context;
    const expectedPath = join(installed, 'dist/chunks/readonly.config.json');
    assert.ok(files.has('dist/chunks/readonly.config.json'));
    assert.deepEqual(
      readFileSync(expectedPath),
      readFileSync(join(ROOT, 'services/agent-run/engines/opencode/readonly.config.json'))
    );
    const require = createRequire(import.meta.url);
    const observedPaths: string[] = [];
    for (const path of files) {
      if (!path.startsWith('dist/chunks/') || !path.endsWith('.js')) continue;
      const absolute = join(installed, path);
      const source = ts.createSourceFile(
        path,
        readFileSync(absolute, 'utf8'),
        ts.ScriptTarget.Latest
      );
      const bindings: Record<string, unknown> = {};
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
          continue;
        const module = statement.moduleSpecifier.text;
        if (!['node:path', 'path', 'node:url', 'url'].includes(module)) continue;
        const names = statement.importClause?.namedBindings;
        if (names && ts.isNamedImports(names))
          for (const name of names.elements) {
            const imported = name.propertyName?.text ?? name.name.text;
            if (['resolve', 'dirname', 'fileURLToPath'].includes(imported))
              bindings[name.name.text] = require(module)[imported];
          }
      }
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          node.arguments.some(
            (arg) => ts.isStringLiteral(arg) && arg.text === 'readonly.config.json'
          )
        ) {
          assert.ok(
            ts.isIdentifier(node.expression) && bindings[node.expression.text],
            'runtime path uses imported Node resolver'
          );
          // Execute only the emitted resolver expression with its actual Node built-in bindings.
          // No module/engine/agent is launched, and the URL is the real installed chunk location.
          const expression = node.getText(source).replace(/import\.meta\.url/g, 'artifactUrl');
          observedPaths.push(
            new Function(...Object.keys(bindings), 'artifactUrl', `return (${expression})`)(
              ...Object.values(bindings),
              pathToFileURL(absolute).href
            )
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    assert.deepEqual(observedPaths, [expectedPath]);
  });

  for (const [entry, names] of Object.entries(ENTRIES)) {
    it(`${entry} ships executable JS and a closed declaration graph`, () => {
      const { installed, files } = context;
      const { js, types } = targets(entry);
      assert.match(js, /^\.\/dist\/.*\.js$/);
      assert.match(types, /^\.\/dist\/.*\.d\.ts$/);
      assert.ok(files.has(js.slice(2)), `JS target missing from tarball: ${js}`);
      assert.ok(files.has(types.slice(2)), `type target missing from tarball: ${types}`);
      assertClosure(join(installed, types));
      assertClosure(join(installed, js), false);
      const target = context.manifest!.exports[entry];
      assert.ok(typeof target !== 'string');
      assert.equal(target.default, target.import);
    });
    it(`${entry} cold-imports the unchanged public runtime identity with plain Node`, () => {
      const { consumer } = context;
      const specifier = entry === '.' ? 'gennady' : `gennady/${entry.slice(2)}`;
      const output = run(
        process.execPath,
        [
          '--import',
          join(consumer, 'cold-import-guard.mjs'),
          '--input-type=module',
          '-e',
          `
        import assert from 'node:assert/strict';
        import * as api from ${JSON.stringify(specifier)};
        assert.deepEqual(Object.keys(api).sort(), ${JSON.stringify([...names].sort())});
        ${entry === '.' ? "assert.deepEqual(api.diff([], []), { added: [], removed: [], updated: [] }); const mon = api.createMonitor(); assert.ok(mon); assert.throws(() => { mon.register('x', { key: 'x', scan: async () => [] }); mon.register('x', { key: 'x', scan: async () => [] }); }, api.DuplicateProviderError);" : ''}
        ${entry === './providers/claude' ? "assert.equal(new api.ClaudeProvider().key, 'claude'); assert.deepEqual(api.parseClaudeArgs('claude --model example'), { model: 'example' });" : ''}
        ${entry === './providers/opencode' ? "assert.equal(new api.OpenCodeProvider().key, 'opencode'); assert.equal(api.parseModelJson('{\"id\":\"example\"}'), 'example');" : ''}
        ${entry === './stack' ? "assert.equal(api.parseDuration('2s'), 2000); assert.throws(() => api.selectPhase([{ plugin: 'custom', steps: [], phases: {}, sddKinds: {}, requirements: [], rules: [] }], 'missing'), error => error instanceof api.VerifyPlanError && error.code === 'VERIFY_PLAN_UNKNOWN_PHASE');" : ''}
        assert.deepEqual(globalThis.runtimeEffects, [], 'no cold-import process/network calls, even caught');
        console.log('identity-ok');
      `,
        ],
        consumer
      );
      assert.equal(
        output.trim(),
        'identity-ok',
        'cold import must not print or start CLI/provider activity'
      );
    });
  }

  it('main/types fallback agrees with the declared monitor root, not old helper facade', () => {
    const { manifest } = context;
    assert.ok(manifest);
    const root = targets('.');
    assert.equal(`./${manifest.main.replace(/^\.\//, '')}`, root.js);
    assert.equal(`./${manifest.types.replace(/^\.\//, '')}`, root.types);
  });

  it('rejects existing but unshipped or ancestor declaration targets', () => {
    const unshipped = join(context.installed, 'dist/unshipped.d.ts');
    const ancestor = join(context.fixture, 'ancestor.d.ts');
    writeFileSync(unshipped, 'export {};');
    writeFileSync(ancestor, 'export {};');
    assert.throws(() => assertClosure(unshipped), /not shipped in tarball/);
    assert.throws(() => assertClosure(ancestor), /package closure escaped/);
  });

  it('all four APIs type-check in an installed strict NodeNext consumer without source paths', () => {
    const { consumer, fixture } = context;
    writeFileSync(
      join(consumer, 'consumer.ts'),
      `
      import { createMonitor, diff, observe, DuplicateProviderError, type AgentProvider, type AgentSession, type ObserveOpts } from 'gennady';
      import { ClaudeProvider, parseClaudeArgs, type PsInfoEntry, type SessionJsonData } from 'gennady/providers/claude';
      import { OpenCodeProvider, parseModelJson } from 'gennady/providers/opencode';
      import { selectPhase, VerifyPlanError, type VerifyPreset, type PluginId } from 'gennady/stack';
      const provider: AgentProvider = new ClaudeProvider();
      const mon = createMonitor(); mon.register(provider.key, provider); mon.register('oc', new OpenCodeProvider());
      const sessions: AgentSession[] = []; diff(sessions, sessions);
      const options: ObserveOpts = { interval: 1 }; observe(mon, options);
      const plugin: PluginId = 'foreign-plugin';
      const preset: VerifyPreset = { plugin, steps: [], phases: { arbitrary: { include: [] } }, sddKinds: {}, requirements: [], rules: [] };
      selectPhase([preset], 'arbitrary');
      const ps: PsInfoEntry | undefined = undefined; const json: SessionJsonData | undefined = undefined;
      void [ps, json, parseClaudeArgs(''), parseModelJson(null), DuplicateProviderError, VerifyPlanError];
    `
    );
    writeFileSync(
      join(consumer, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: ['node'],
        },
        include: ['consumer.ts'],
      })
    );
    run(
      process.execPath,
      [join(ROOT, 'node_modules/typescript/bin/tsc'), '-p', join(consumer, 'tsconfig.json')],
      consumer
    );
    assert.ok(!existsSync(join(consumer, 'node_modules/tsx')));
    assert.ok(!existsSync(join(fixture, 'node_modules')), 'no ancestor package resolution');
  });

  it('source CLI works from a foreign cwd without a dist prerequisite', () => {
    // This is a separate source-development contract, never the installed JS/type consumer port.
    rmSync(join(context.build, 'dist'), { recursive: true });
    assert.ok(!existsSync(join(context.build, 'dist')));
    const output = run(
      process.execPath,
      [
        '--import',
        join(ROOT, 'node_modules/tsx/dist/loader.mjs'),
        join(context.build, 'cli/gennady.ts'),
        '--help',
      ],
      context.consumer
    );
    assert.match(output, /gennady/i);
    assert.ok(!existsSync(join(context.build, 'dist')), 'source CLI cannot seed a build artifact');
  });
});
