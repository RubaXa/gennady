// @file: Black-box contracts for exhaustive v2-gate topology and hermetic runner boundaries.
// @spec: SHARED
// @consumers: test:coverage, test-topology runner

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { availableParallelism, tmpdir } from 'node:os';
import { integrationGitPath } from '../../../scripts/test-cli-bundle.ts';
import { testWorkerBudget } from '../../../scripts/test-topology.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
// Preserve process isolation. Use Node's native TypeScript loader for repeated probes
// when available. Keep a real tsx entry-point exercise on every supported runtime.
const probeLoader =
  'typescript' in process.features && process.features.typescript ? [] : ['--import', 'tsx'];
const RUNNER = join(ROOT, 'scripts/test-topology.ts');
const BUNDLE_ENV = 'GENNADY_TEST_CLI_BUNDLE_MANIFEST';
const bundleMock = `
let bundleBuilds = 0;
mock.module(${JSON.stringify(pathToFileURL(join(ROOT, 'scripts/test-cli-bundle.ts')).href)}, {
  namedExports: {
    TEST_CLI_BUNDLE_ENV: ${JSON.stringify(BUNDLE_ENV)},
    prepareTestCliBundle: (_root, options) => {
      if (options.env[${JSON.stringify(BUNDLE_ENV)}] !== undefined) throw new Error('ambient bundle authority leaked');
      bundleBuilds++;
      return { manifestPath: '__fresh-owned-cli__', sourceDigest: 'proof' };
    },
    verifyTestCliBundle: () => {},
    releaseTestCliBundle: () => {},
  },
});
`;

const TEST_LAYERS = ['unit', 'contract', 'local', 'external', 'experimental'] as const;
const SDD_COMMAND_NAVIGATION_TEST = 'cli/__tests__/sdd-command-navigation.test.ts';
const YAGNI_SOURCE_POLICY_TEST = 'shared/common/__tests__/yagni-source-policy.test.ts';
const TOPOLOGY_RUNNER_TEST = 'shared/common/__tests__/test-topology.test.ts';
// D-60: agent-inbox/agent-mon test surface — independent mirror of the runner's own
// `EXPERIMENTAL_ROOTS`. Kept as a separate constant (not imported) so this black-box contract can
// catch drift between the runner and this test, same as EXCLUDED_NAMES/OPT_IN_KEYS below.
// GAP-2: `test/agent-inbox/` joined this list alongside the runner's own change — same product
// (services/agent-inbox), just staged under a top-level `test/` tree instead of a co-located
// `__tests__/`.
const EXPERIMENTAL_ROOTS = [
  'services/agent-inbox/',
  'services/agent-mon/',
  'cli/cmd/inbox/',
  'cli/cmd/inbox-context/',
  'cli/cmd/inbox-eval/',
  'cli/cmd/inbox-review-plan/',
  'cli/cmd/agent-mon/',
  'test/agent-inbox/',
] as const;
// GAP-2: independent mirror of the runner's `EXPLICITLY_EXCLUDED_TEST_FILES` — every test-shaped file
// that stays outside every classified layer on purpose, with its owner and reason. Kept separate (not
// imported) for the same drift-catching reason as EXPERIMENTAL_ROOTS above.
const EXPLICITLY_EXCLUDED_TEST_FILES = [
  'ai/flow-eval/scripts/require-developer-repo.test.sh',
  'ai/flow-eval/__tests__/harness.test.ts',
  'services/mr-stats/__tests__/mr-stats.integration.test.ts',
  'e2e/inbox-serve/helpers/__tests__/aria-snapshot.helper.test.ts',
  'e2e/inbox-serve/helpers/__tests__/layout.helper.test.ts',
] as const;
// GAP-2: repo-wide scan mirroring the runner's `discoverAllRepoTestFiles()` — deliberately NOT
// anchored to TEST_ROOTS, so it can catch a test file landing in a root the runner doesn't scan yet
// (the exact bug this task fixes for `test/` and `utils/`).
const REPO_SCAN_EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'coverage']);
const REPO_TEST_FILE = /\.test\.(?:ts|js|mjs|cjs|sh)$/;

function discoverAllRepoTestFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (REPO_SCAN_EXCLUDED_DIRS.has(entry.name)) continue;
        walk(path);
      } else if (REPO_TEST_FILE.test(entry.name)) {
        files.push(relative(root, path).split(sep).join('/'));
      }
    }
  };
  walk(root);
  return files.sort();
}
const INCIDENT_TEST_LAYERS = {
  unit: [
    'shared/sdd/__tests__/spec-schema.test.ts',
    'shared/sdd/__tests__/task-authoring-literals.test.ts',
  ],
  contract: [
    'ai/kit/__tests__/audit-halt-activation.test.ts',
    'ai/kit/__tests__/stateless-sdd-flow-contract.test.ts',
  ],
  local: [
    'ai/skills/session-context-recover/scripts/session-recover.test.mjs',
    'cli/__tests__/tool-behavior/clean-repo-composition.test.ts',
    'cli/__tests__/tool-behavior/sdd-verify-repair-adapters.test.ts',
    // GAP-2: real child_process (git-fixture) / setupMockAgent (mock-http) boundary signals put
    // both previously-unowned utils/test/__tests__ files in `local`, same heuristic as everything
    // else in this layer.
    'utils/test/__tests__/git-fixture.test.ts',
    'utils/test/__tests__/mock-http.test.ts',
  ],
  experimental: [
    'cli/cmd/inbox-review-plan/inbox-review-plan.test.ts',
    'services/agent-inbox/modules/inbox-core/__tests__/state-store.test.ts',
    'services/agent-mon/monitor/__tests__/agent-monitor.test.ts',
    // GAP-2: test/agent-inbox/ folds into the D-60 carve-out (see EXPERIMENTAL_ROOTS above).
    'test/agent-inbox/inbox-queue/review-automation-policy.test.ts',
    'test/agent-inbox/inbox-pipeline/review-types.contract.test.ts',
  ],
} as const;
const EXCLUDED_NAMES = new Set([
  'http-server.test.ts',
  'eval-driver.test.ts',
  'reviewer.e2e.test.ts',
  'full-flow.blackbox.test.ts',
  'run-mode.test.ts',
  'harness.test.ts',
]);
const OPT_IN_KEYS = ['GENNADY_E2E', 'GENNADY_OPENCODE_INTEGRATION'] as const;
const CREDENTIAL_KEYS = [
  'GITLAB_PERSONAL_TOKEN',
  'GITHUB_TOKEN',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AZURE_CLIENT_SECRET',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
] as const;
const NETWORK_MARKER = 'ERR_TEST_UNEXPECTED_NETWORK';
const COVERAGE_CHILD_ENV_GUARD_MARKER = "process.env.NODE_V8_COVERAGE%20%3D%20''";
const BOUNDED_OUTER_CONCURRENCY = `--test-concurrency=${Math.max(1, Math.min(4, availableParallelism()))}`;
const HEAVY_CONCURRENCY = `--test-concurrency=${Math.max(1, Math.min(2, Math.floor(availableParallelism() / 2)))}`;
const LOCAL_PARTITION_CONCURRENCY =
  availableParallelism() >= 8 ? '--test-concurrency=4' : HEAVY_CONCURRENCY;
it('fits both pools to small CI runners and caps nested CLI fan-out', () => {
  assert.deepEqual(testWorkerBudget(1), { outer: 1, local: 1 });
  assert.deepEqual(testWorkerBudget(2), { outer: 2, local: 1 });
  assert.deepEqual(testWorkerBudget(4), { outer: 4, local: 2 });
  assert.deepEqual(testWorkerBudget(7), { outer: 4, local: 2 });
  assert.deepEqual(testWorkerBudget(8), { outer: 4, local: 4 });
  assert.deepEqual(testWorkerBudget(64), { outer: 4, local: 4 });
});
const PAIRED_LOCAL_FILES = new Set([
  'cli/__tests__/tool-behavior/clean-repo-composition.test.ts',
  'ai/flow-eval/__tests__/pilot-verify-probe.test.ts',
  'cli/__tests__/tool-behavior/bootstrap-path.test.ts',
]);
const SERIAL_LOCAL_FILES = [
  'cli/__tests__/tool-behavior/verify.test.ts',
  'cli/cmd/sdd-verify/__tests__/sdd-verify.facade.test.ts',
  'cli/__tests__/tool-behavior/sdd-verify-repair-adapters.test.ts',
] as const;
const SERIAL_LOCAL_FILE_SET = new Set<string>(SERIAL_LOCAL_FILES);
const needsExclusiveSlot = (file: string) =>
  SERIAL_LOCAL_FILE_SET.has(file) || file === 'scripts/__tests__/declared-exports.test.ts';
const OWNED_FILE_TIMEOUTS: Readonly<Record<string, string>> = {
  'ai/flow-eval/__tests__/execution-autonomy-audit.test.ts': '--test-timeout=120000',
  'ai/flow-eval/__tests__/execution-autonomy-fixture.test.ts': '--test-timeout=120000',
  'scripts/__tests__/declared-exports.test.ts': '--test-timeout=360000',
  'scripts/__tests__/release-boundary.test.ts': '--test-timeout=120000',
  'scripts/__tests__/main-carry-disposition.test.ts': '--test-timeout=120000',
  'ai/flow-eval/scripts/__tests__/release-migration-scopes.test.ts': '--test-timeout=120000',
  'plugins/swift/__tests__/swift-hardening.test.ts': '--test-timeout=120000',
  'shared/verify/execution/__tests__/workspace-guard.test.ts': '--test-timeout=120000',
};

function expectedLocalPool(args: string[]) {
  if (args.some(needsExclusiveSlot)) return '--test-concurrency=1';
  return args.some((file) => OWNED_FILE_TIMEOUTS[file] || PAIRED_LOCAL_FILES.has(file))
    ? HEAVY_CONCURRENCY
    : LOCAL_PARTITION_CONCURRENCY;
}

type Layer = (typeof TEST_LAYERS)[number];
type RunnerProbe = { args: string[]; env: NodeJS.ProcessEnv };
// Reuse identical read-only observations; causal mutation/failure probes below always run fresh.
let topologySnapshot: Record<Layer, string[]> | undefined;
const spawnProbeSnapshots = new Map<string, RunnerProbe[]>();

function discoverUnder(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...discoverUnder(path));
    else if (/\.test\.(?:ts|mjs)$/.test(entry.name))
      files.push(relative(ROOT, path).split(sep).join('/'));
  }
  return files;
}

function isExperimental(file: string): boolean {
  return EXPERIMENTAL_ROOTS.some((root) => file.startsWith(root));
}

// The full topology SSOT: every test file the runner is expected to discover and classify,
// including the D-60 `experimental` layer (which used to be silently dropped by
// `/agent-inbox/`/name-based exclusions — now it must land in `experimental` instead).
function legacyGateCorpus(): string[] {
  // GAP-2: 'test' and 'utils' joined this list alongside the runner's own TEST_ROOTS — see that
  // const's comment for the 25 previously-unowned files (test/agent-inbox/ + utils/test/__tests__/)
  // this makes visible.
  return ['ai', 'cli', 'plugins', 'scripts', 'shared', 'services', 'test', 'utils']
    .flatMap((root) => discoverUnder(join(ROOT, root)))
    .filter((file) => {
      if (isExperimental(file)) return true;
      return (
        !file.includes('/serve/__tests__/') &&
        !file.includes('.integration.test.') &&
        !file.includes('.real-integration.test.') &&
        !EXCLUDED_NAMES.has(basename(file))
      );
    })
    .sort();
}

// The subset that `deterministic`/`coverage` actually process — the full corpus minus the D-60
// experimental layer, which those two modes must never touch (see requirement (б) in the brief).
function deterministicGateCorpus(): string[] {
  return legacyGateCorpus().filter((file) => !isExperimental(file));
}

function runRunner(command: string) {
  return spawnSync(process.execPath, ['--import', 'tsx', RUNNER, command], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 5_000,
  });
}

function listedTopology(): Record<Layer, string[]> {
  if (topologySnapshot) return structuredClone(topologySnapshot);
  const result = runRunner('list');
  assert.strictEqual(result.status, 0, result.stderr);
  const topology: Record<Layer, string[]> = {
    unit: [],
    contract: [],
    local: [],
    external: [],
    experimental: [],
  };
  for (const line of result.stdout.trim().split('\n')) {
    const [layer, file, extra] = line.split('\t');
    assert.ok(TEST_LAYERS.includes(layer as Layer), line);
    assert.ok(file && !extra, line);
    topology[layer as Layer].push(file);
  }
  topologySnapshot = topology;
  return structuredClone(topology);
}

function probeSpawns(
  mode: 'unit' | 'deterministic' | 'coverage' | 'experimental',
  timeoutFloor?: string
): RunnerProbe[] {
  const snapshot = timeoutFloor === undefined ? spawnProbeSnapshots.get(mode) : undefined;
  if (snapshot) return structuredClone(snapshot);
  const probeMarker = '__TEST_TOPOLOGY_PROBE__';
  const source = `
import { mock } from 'node:test';
import { writeFileSync } from 'node:fs';
${bundleMock}
const calls = [];
mock.module('node:child_process', {
  namedExports: {
    spawnSync: (...args) => {
      calls.push(args);
      const reporter = args[1].find((value) => value.startsWith('--test-reporter-destination=') && value !== '--test-reporter-destination=stdout');
      if (reporter) writeFileSync(reporter.slice('--test-reporter-destination='.length), '# tests 1\\n# pass 1\\n# fail 0\\n# skipped 0\\n# todo 0\\n# cancelled 0\\n');
      return { status: 0 };
    },
  },
});
process.argv = [process.execPath, ${JSON.stringify(RUNNER)}, ${JSON.stringify(mode)}];
await import(${JSON.stringify(`${pathToFileURL(RUNNER).href}?boundary-probe-${mode}`)});
if (bundleBuilds !== ${mode === 'deterministic' || mode === 'coverage' ? 1 : 0}) throw new Error('fresh build must occur once only for black-box mode');
process.stdout.write(${JSON.stringify(probeMarker)} + JSON.stringify(calls.map(([, args, options]) => ({ args, env: options.env }))) + '\\n');
`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SAFE_TEST_SETTING: 'preserved',
    [BUNDLE_ENV]: 'untrusted-ambient-bundle',
    UNLISTED_PROVIDER_API_KEY: 'secret-dynamic-provider',
    NPM_CONFIG_REGISTRY_AUTHTOKEN: 'secret-npm',
  };
  delete env.GENNADY_TEST_FILE_TIMEOUT_MS;
  if (timeoutFloor !== undefined) env.GENNADY_TEST_FILE_TIMEOUT_MS = timeoutFloor;
  for (const key of OPT_IN_KEYS) env[key] = '1';
  for (const key of CREDENTIAL_KEYS) env[key] = `secret-${key}`;
  const result = spawnSync(
    process.execPath,
    [...probeLoader, '--experimental-test-module-mocks', '--input-type=module', '--eval', source],
    { cwd: ROOT, encoding: 'utf8', env, timeout: 5_000 }
  );
  assert.strictEqual(result.status, 0, result.stderr);
  const encoded = result.stdout.split('\n').find((line) => line.startsWith(probeMarker));
  assert.ok(encoded, result.stdout);
  const probes = JSON.parse(encoded.slice(probeMarker.length)) as RunnerProbe[];
  if (timeoutFloor === undefined) spawnProbeSnapshots.set(mode, probes);
  return structuredClone(probes);
}

// Only simulated reporter failures share a process. Each mode discovers the real
// checkout once. Each report runs the same command and must set its own exit status. Real exits and timeouts
// are exercised in dedicated child processes below.
type ProbeOutput = { status: number | null; stdout: string; stderr: string };
const failureOutputs = new Map<string, ProbeOutput>();
function probeFailingCommand(
  mode: 'unit' | 'deterministic' | 'coverage' | 'experimental',
  failure: 'assertion' | 'cancelled' | 'missing' | 'incoherent' | 'unaccounted-exit' = 'assertion',
  contradictoryExit = false
): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const key = JSON.stringify([mode, failure, contradictoryExit]);
  const cached = failureOutputs.get(key);
  if (cached) return cached;
  const source = `
import { mock } from 'node:test';
import { writeFileSync } from 'node:fs';
${bundleMock}
let call,kind,contradiction;
mock.module('node:child_process', {
  namedExports: {
    spawnSync: (_command, args) => {
      call += 1;
      const reporter = args.find((value) => value.startsWith('--test-reporter-destination=') && value !== '--test-reporter-destination=stdout');
      const failing = ${JSON.stringify(mode === 'deterministic' || mode === 'coverage')} ? call === 2 : true;

      const reports = {
        assertion: '# tests 3\\n# pass 2\\n# fail 1\\n# skipped 0\\n# todo 0\\n# cancelled 0\\n',
        cancelled: 'not ok 3 - timed out\\n  ---\\n  failureType: testTimeoutFailure\\n  ...\\n# tests 3\\n# pass 2\\n# fail 0\\n# skipped 0\\n# todo 0\\n# cancelled 1\\n',
        incoherent: '# tests 3\\n# pass 2\\n# fail 0\\n# skipped 0\\n# todo 0\\n# cancelled 0\\n',
        'unaccounted-exit': '# tests 3\\n# pass 3\\n# fail 0\\n# skipped 0\\n# todo 0\\n# cancelled 0\\n',
      };
      if (reporter && !(failing && kind === 'missing'))
        writeFileSync(reporter.slice('--test-reporter-destination='.length), failing
          ? reports[kind]
          : '# tests 2\\n# pass 2\\n# fail 0\\n# skipped 0\\n# todo 0\\n# cancelled 0\\n');
      return { status: failing && !contradiction ? 1 : 0 };
    },
  },
});
const stdout=process.stdout.write.bind(process.stdout),stderr=process.stderr.write.bind(process.stderr);
const mode=${JSON.stringify(mode)};
const cases=['assertion','cancelled','missing','incoherent','unaccounted-exit'].map(v=>[v,false]);
if(mode==='unit')cases.push(['assertion',true],['cancelled',true]);
const results=[];
const {prepareTestCommand}=await import(${JSON.stringify(pathToFileURL(RUNNER).href)});
const run=prepareTestCommand([mode]);
for([kind,contradiction] of cases){
  call=0;
  process.exitCode=0;
  process.argv = [process.execPath, ${JSON.stringify(RUNNER)}, mode];
  let out='',err='';
  process.stdout.write=value=>{out+=value;return true};
  process.stderr.write=value=>{err+=value;return true};
  try{
    run();
    results.push([JSON.stringify([mode,kind,contradiction]),{status:process.exitCode,stdout:out,stderr:err}]);
  }finally{
    process.stdout.write=stdout;
    process.stderr.write=stderr;
  }
}
stdout(JSON.stringify(results));
`;
  const result = spawnSync(
    process.execPath,
    [...probeLoader, '--experimental-test-module-mocks', '--input-type=module', '--eval', source],
    { cwd: ROOT, encoding: 'utf8', timeout: 5_000 }
  );
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stdout, result.stderr);
  const cases = JSON.parse(result.stdout) as [string, ProbeOutput][];
  for (const [id, item] of cases) failureOutputs.set(id, item);
  const out = failureOutputs.get(key);
  assert.ok(out, key);
  return out;
}

describe('test topology contract', () => {
  it('only local black-box batches receive a fresh runner-owned CLI; observed/rest/unit keep source', () => {
    const local = new Set(listedTopology().local);
    for (const mode of ['unit', 'deterministic', 'coverage', 'experimental'] as const) {
      for (const { args, env } of probeSpawns(mode)) {
        const files = args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg));
        const blackBox =
          (mode === 'deterministic' || mode === 'coverage') &&
          files.some((file) => local.has(file));
        assert.equal(env[BUNDLE_ENV], blackBox ? '__fresh-owned-cli__' : undefined, mode);
      }
    }
  });

  it('temporary env deadline floor preserves exactly-once, owned budgets, concurrency and child isolation', () => {
    for (const mode of ['deterministic', 'coverage'] as const) {
      const ordinary = probeSpawns(mode);
      const raised = probeSpawns(mode, '120000');
      const files = (calls: RunnerProbe[]) =>
        calls.flatMap(({ args }) => args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg))).sort();
      assert.deepEqual(files(raised), files(ordinary));
      assert.equal(new Set(files(raised)).size, files(raised).length);
      for (const { args, env } of raised) {
        assert.equal(
          env.GENNADY_TEST_FILE_TIMEOUT_MS,
          undefined,
          'parent override must not leak into nested fixtures'
        );
        const deadline = args.find((arg) => arg.startsWith('--test-timeout='));
        for (const file of args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg))) {
          const owned = Number((OWNED_FILE_TIMEOUTS[file] ?? '--test-timeout=30000').split('=')[1]);
          assert.equal(deadline, `--test-timeout=${Math.max(120000, owned)}`, file);
          const previous = ordinary.find((call) => call.args.includes(file))!;
          assert.equal(
            args.find((arg) => arg.startsWith('--test-concurrency=')),
            previous.args.find((arg) => arg.startsWith('--test-concurrency='))
          );
        }
      }
    }
  });

  it('rejects invalid temporary deadlines before launching tests', () => {
    for (const value of [
      '',
      '0',
      '29999',
      '-1',
      '120000ms',
      'NaN',
      '600001',
      '999999999999999999999',
    ]) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', RUNNER, 'deterministic'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 5000,
        env: { ...process.env, GENNADY_TEST_FILE_TIMEOUT_MS: value },
      });
      assert.equal(result.status, 2, value + result.stderr);
      assert.match(result.stderr, /GENNADY_TEST_FILE_TIMEOUT_MS.*30000.*600000/);
      assert.doesNotMatch(result.stdout, /deterministic:|TAP version/);
    }
  });

  it('isolates serial and paired CLI suites without changing their 30s deadlines or the ordinary pool', () => {
    for (const mode of ['deterministic', 'coverage'] as const) {
      const spawns = probeSpawns(mode);
      const serial = spawns.filter(({ args }) =>
        SERIAL_LOCAL_FILES.some((file) => args.includes(file))
      );
      assert.equal(serial.length, 1, `${mode}: one serial full-flow group`);
      const args = serial[0].args;
      assert.ok(args.includes('--test-concurrency=1'), `${mode}: full-flow suites are serial`);
      assert.ok(args.includes('--test-timeout=30000'), `${mode}: no wider deadline`);
      assert.deepEqual(
        args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg)).sort(),
        [...SERIAL_LOCAL_FILES].sort(),
        `${mode}: serial isolation must not change the ordinary local pool`
      );
      const paired = spawns.filter(({ args }) => args.some((file) => PAIRED_LOCAL_FILES.has(file)));
      assert.equal(paired.length, 1, mode);
      assert.ok(paired[0].args.includes(HEAVY_CONCURRENCY));
      assert.ok(paired[0].args.includes('--test-timeout=30000'));
      assert.deepEqual(
        paired[0].args.filter((file) => /\.test\.(?:ts|mjs)$/.test(file)),
        [...PAIRED_LOCAL_FILES],
        `${mode}: start clean-repo-composition first in the paired pool`
      );
      const heavy = spawns.filter(({ args }) => args.includes('--test-timeout=120000'));
      assert.equal(heavy.length, 1, mode);
      const heavyFiles = heavy[0].args.filter((file) => /\.test\.(?:ts|mjs)$/.test(file));
      assert.equal(heavyFiles.length, 7);
      assert.equal(heavyFiles[0], 'plugins/swift/__tests__/swift-hardening.test.ts');
      assert.ok(heavy[0].args.includes(HEAVY_CONCURRENCY));
      const ordinary = spawns.find(({ args }) => args.includes(TOPOLOGY_RUNNER_TEST));
      assert.ok(ordinary?.args.includes(LOCAL_PARTITION_CONCURRENCY));
      assert.ok(ordinary, `${mode}: ordinary local pool respects CPU allocation`);
      assert.ok(ordinary.args.includes('--test-timeout=30000'));
    }
  });

  it('keeps default deadlines at 30s and scopes every larger budget to its exact owned file', () => {
    for (const mode of ['unit', 'deterministic', 'coverage', 'experimental'] as const) {
      for (const { args } of probeSpawns(mode)) {
        const deadlines = args.filter((arg) => arg.startsWith('--test-timeout='));
        assert.equal(deadlines.length, 1, mode);
        for (const file of args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg)))
          assert.equal(deadlines[0], OWNED_FILE_TIMEOUTS[file] ?? '--test-timeout=30000', file);
      }
    }
  });

  it('enforces a real whole-file timeout while allowing the same work under its owned budget', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gennady-topology-budget-'));
    try {
      const slow = join(directory, 'slow.test.mjs');
      writeFileSync(
        slow,
        "import test from 'node:test'; test('bounded work', async () => { await new Promise(done => setTimeout(done, 600)); });\n"
      );
      const marker = '__REAL_BUDGET_STATS__';
      const source = `
import { mock } from 'node:test';
import { spawnSync as invoke } from 'node:child_process';
const observed = [];
mock.module('node:child_process', { namedExports: { spawnSync: (command, args, options) => {
  observed.push(args.find(arg => arg.startsWith('--test-timeout=')));
  // Scale only the wall-clock for this causal probe; execute the real node:test process/reporters.
  return invoke(command, args.map(arg => arg === '--test-timeout=30000' ? '--test-timeout=300'
    : arg === '--test-timeout=120000' ? '--test-timeout=2000'
    : arg === 'plugins/swift/__tests__/swift-hardening.test.ts' ? ${JSON.stringify(slow)} : arg), options);
} } });
const { runNodeTests } = await import(${JSON.stringify(pathToFileURL(RUNNER).href)});
const options = { coverage: false, networkGuard: false, concurrency: 1 };
const start = Date.now();
const ordinary = runNodeTests([${JSON.stringify(slow)}], options);
const owned = runNodeTests(['plugins/swift/__tests__/swift-hardening.test.ts'], options);
process.stdout.write(${JSON.stringify(marker)} + JSON.stringify({ ordinary, owned, observed, elapsed: Date.now() - start }) + '\\n');
`;
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const helper = spawnSync(
        process.execPath,
        [
          ...probeLoader,
          '--experimental-test-module-mocks',
          '--input-type=module',
          '--eval',
          source,
        ],
        {
          cwd: ROOT,
          encoding: 'utf8',
          env,
          timeout: 6_000,
        }
      );
      assert.equal(helper.status, 0, helper.stderr);
      const encoded = helper.stdout.split('\n').find((line) => line.startsWith(marker));
      assert.ok(encoded, helper.stdout);
      const result = JSON.parse(encoded.slice(marker.length));
      assert.equal(result.ordinary.status, 1);
      assert.ok(result.ordinary.stats === undefined || result.ordinary.stats.failed > 0);
      assert.equal(result.owned.status, 0);
      assert.deepEqual(result.owned.stats, { executed: 1, passed: 1, failed: 0, skipped: 0 });
      assert.deepEqual(result.observed, ['--test-timeout=30000', '--test-timeout=120000']);
      assert.ok(result.elapsed >= 600 && result.elapsed < 5_000, JSON.stringify(result));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('records the exact batch even when a child exits without a suite summary', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gennady-topology-timing-'));
    try {
      const files = ['normal.test.mjs', 'exit.test.mjs'].map((name) => join(directory, name));
      writeFileSync(
        files[0],
        "import test from 'node:test'; test('first', () => {}); test('second', () => {});"
      );
      writeFileSync(files[1], 'process.exit(0);');
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const helper = spawnSync(
        process.execPath,
        [
          ...probeLoader,
          '--input-type=module',
          '--eval',
          `import { runNodeTests } from ${JSON.stringify(pathToFileURL(RUNNER).href)};
         const timings = [];
         const result = runNodeTests(${JSON.stringify(files)}, {timings,coverage:false,networkGuard:false,concurrency:1});
         console.log('__BATCH__'+JSON.stringify(timings));
         process.exitCode = result.status;`,
        ],
        { cwd: ROOT, encoding: 'utf8', env, timeout: 5000 }
      );
      assert.equal(helper.status, 0, helper.stderr);
      const batches = JSON.parse(helper.stdout.split('__BATCH__')[1]) as {
        files: { file: string; durationMs: number }[];
      }[];
      assert.equal(batches.length, 1);
      assert.deepEqual(batches[0].files.map((f) => basename(f.file)).sort(), [
        'exit.test.mjs',
        'normal.test.mjs',
      ]);
      assert.ok(batches[0].files.every((f) => f.durationMs > 0));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('retains normalized statistics from a real nonzero node:test run', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gennady-topology-failure-'));
    try {
      const failingTest = join(directory, 'failure.test.mjs');
      writeFileSync(
        failingTest,
        `import test from 'node:test'; import assert from 'node:assert/strict'; test('fails', () => assert.fail('expected probe failure --token=diagnostic-private-value ' + 'Ошибка '.repeat(3000)));\n`
      );
      const marker = '__REAL_FAILURE_STATS__';
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const helper = spawnSync(
        process.execPath,
        [
          ...probeLoader,
          '--input-type=module',
          '--eval',
          `import { runNodeTests } from ${JSON.stringify(pathToFileURL(RUNNER).href)}; const result = runNodeTests([${JSON.stringify(failingTest)}], { coverage: false, networkGuard: false, concurrency: 1 }); process.stdout.write(${JSON.stringify(marker)} + JSON.stringify(result) + '\\n');`,
        ],
        { cwd: ROOT, encoding: 'utf8', env, timeout: 5_000 }
      );
      assert.match(helper.stdout, /\[test-durations\].+failure\.test\.mjs.+durationMs/);
      assert.equal(helper.status, 0, helper.stderr);
      assert.match(helper.stderr, /not ok.*fails/);
      assert.match(helper.stderr, /expected probe failure/);
      assert.doesNotMatch(helper.stderr, /diagnostic-private-value/);
      assert.ok(
        Buffer.byteLength(helper.stderr) <= 8192,
        `diagnostic bytes=${Buffer.byteLength(helper.stderr)}`
      );
      const encoded = helper.stdout.split('\n').find((line) => line.startsWith(marker));
      assert.ok(encoded, helper.stdout);
      assert.deepEqual(JSON.parse(encoded.slice(marker.length)), {
        status: 1,
        stats: { executed: 1, passed: 0, failed: 1, skipped: 0 },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('emits completed and failing partition statistics before every nonzero command return', () => {
    for (const mode of ['unit', 'deterministic', 'coverage', 'experimental'] as const) {
      const result = probeFailingCommand(mode);
      assert.equal(result.status, 1, `${mode}: ${result.stderr}`);
      const expected = mode === 'deterministic' || mode === 'coverage' ? 5 : 3;
      assert.match(
        result.stdout,
        new RegExp(
          `\\[gennady-test-topology-stats\\] \\{"executed":${expected},"passed":${expected - 1},"failed":1,"skipped":0\\}`
        ),
        mode
      );
    }
  });

  it('counts cancelled/time-limited tests as unsuccessful, never as intentional skips', () => {
    for (const mode of ['unit', 'deterministic', 'coverage', 'experimental'] as const) {
      const result = probeFailingCommand(mode, 'cancelled');
      assert.equal(result.status, 1, `${mode}: ${result.stderr}`);
      const expected = mode === 'deterministic' || mode === 'coverage' ? 5 : 3;
      assert.match(
        result.stdout,
        new RegExp(`"executed":${expected},"passed":${expected - 1},"failed":1,"skipped":0`)
      );
      assert.match(result.stderr, /testTimeoutFailure/);
    }
  });

  it('never emits earlier passing-group totals as complete stats when the failing reporter is unusable', () => {
    for (const mode of ['unit', 'deterministic', 'coverage', 'experimental'] as const) {
      for (const failure of ['missing', 'incoherent', 'unaccounted-exit'] as const) {
        const result = probeFailingCommand(mode, failure);
        assert.equal(result.status, 1, `${mode}/${failure}: ${result.stderr}`);
        assert.doesNotMatch(result.stdout, /\[gennady-test-topology-stats\]/, `${mode}/${failure}`);
        assert.match(result.stderr, /reporter|statistics|unaccounted/, `${mode}/${failure}`);
      }
    }
  });

  it('a zero process exit cannot turn failed/cancelled TAP facts into a passing command', () => {
    for (const failure of ['assertion', 'cancelled'] as const) {
      const result = probeFailingCommand('unit', failure, true);
      assert.equal(result.status, 1, failure);
      assert.match(result.stdout, /"failed":1/);
    }
  });

  it('list is disjoint, exhaustive, and exactly matches the legacy v2 gate corpus', () => {
    const topology = listedTopology();
    const classified = TEST_LAYERS.flatMap((layer) => topology[layer]);
    const expected = legacyGateCorpus();

    assert.strictEqual(
      expected.length,
      classified.length,
      'independent corpus discovery must match the executable topology SSOT count'
    );
    assert.strictEqual(new Set(classified).size, classified.length);
    assert.deepStrictEqual([...classified].sort(), expected);
    assert.ok(
      topology.unit.includes(SDD_COMMAND_NAVIGATION_TEST),
      'navigation-source consistency is a hermetic unit contract'
    );
    assert.ok(
      topology.unit.includes(YAGNI_SOURCE_POLICY_TEST),
      'the pure YAGNI source-selection policy belongs to the hermetic unit layer'
    );
    assert.ok(
      topology.local.includes(TOPOLOGY_RUNNER_TEST),
      'real runner subprocess probes must use the bounded local pool, with the default deadline'
    );
    assert.ok(!topology.contract.includes(TOPOLOGY_RUNNER_TEST));
    for (const [layer, files] of Object.entries(INCIDENT_TEST_LAYERS) as [
      keyof typeof INCIDENT_TEST_LAYERS,
      readonly string[],
    ][]) {
      for (const file of files) {
        assert.ok(topology[layer].includes(file), `${file} belongs to the ${layer} layer`);
      }
    }
  });

  it('check reports the exact list counts', () => {
    const topology = listedTopology();
    const result = runRunner('check');
    assert.strictEqual(result.status, 0, result.stderr);
    const lines = result.stdout.trim().split('\n');
    assert.strictEqual(
      lines[0],
      TEST_LAYERS.map((layer) => `${layer}=${topology[layer].length}`).join(' ')
    );
    assert.strictEqual(
      lines[1],
      `coverage observed=${topology.unit.length + topology.contract.length}[unit+contract] ` +
        `black-box=${topology.local.length + topology.external.length}[local+external]`
    );
    // GAP-2: check also reports the explicit-exclusion count — never silent about what's left out.
    assert.strictEqual(
      lines[2],
      `excluded=${EXPLICITLY_EXCLUDED_TEST_FILES.length} (external/non-node, outside npm test; ` +
        'see EXPLICITLY_EXCLUDED_TEST_FILES / `excluded` command)'
    );
  });

  it('GAP-2: excluded prints every explicit exclusion with an owner and a reason', () => {
    const result = runRunner('excluded');
    assert.strictEqual(result.status, 0, result.stderr);
    const lines = result.stdout.trim().split('\n');
    assert.strictEqual(lines.length, EXPLICITLY_EXCLUDED_TEST_FILES.length);
    const files = lines.map((line) => line.split('\t')[0]);
    assert.deepStrictEqual([...files].sort(), [...EXPLICITLY_EXCLUDED_TEST_FILES].sort());
    for (const line of lines) {
      const [file, owner, reason] = line.split('\t');
      assert.ok(file && owner && reason, line);
    }
    // None of these ever leak into a classified layer — that's the whole point of the list.
    const topology = listedTopology();
    const classified = new Set(TEST_LAYERS.flatMap((layer) => topology[layer]));
    for (const file of EXPLICITLY_EXCLUDED_TEST_FILES) assert.ok(!classified.has(file), file);
  });

  it('GAP-2 lock: every test-shaped file in the repo is classified or explicitly excluded, and an unlisted one turns check red', () => {
    // Non-mutated: today's real repo already satisfies the invariant.
    const topology = listedTopology();
    const classified = new Set(TEST_LAYERS.flatMap((layer) => topology[layer]));
    const excluded = new Set(EXPLICITLY_EXCLUDED_TEST_FILES);
    const scanned = discoverAllRepoTestFiles(ROOT);
    const orphans = scanned.filter((file) => !classified.has(file) && !excluded.has(file));
    assert.deepStrictEqual(orphans, []);
    assert.strictEqual(runRunner('check').status, 0);

    // Mutation: drop a new test file in a directory TEST_ROOTS has never heard of — the exact shape
    // of bug this task fixes for `test/`/`utils/`. The independent scan above must catch it too, and
    // the runner's own `check` must turn red rather than silently ignoring it.
    const fixtureDir = join(ROOT, '__gap2_lock_fixture__');
    const fixtureFile = join(fixtureDir, 'x.test.ts');
    mkdirSync(fixtureDir, { recursive: true });
    writeFileSync(
      fixtureFile,
      "import { it } from 'node:test';\nit('gap2 lock fixture noop', () => {});\n"
    );
    try {
      const mutatedScan = discoverAllRepoTestFiles(ROOT);
      assert.ok(mutatedScan.includes('__gap2_lock_fixture__/x.test.ts'));
      const mutatedResult = runRunner('check');
      assert.notStrictEqual(
        mutatedResult.status,
        0,
        'an unclassified, unexcluded test file must turn check red'
      );
      assert.match(mutatedResult.stderr, /__gap2_lock_fixture__\/x\.test\.ts/);
      assert.match(mutatedResult.stderr, /orphaned test file/);
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }
    // Cleaned up: back to green.
    assert.strictEqual(runRunner('check').status, 0);
  });

  it('deterministic and partitioned coverage each own the complete corpus exactly once (minus D-60 experimental)', () => {
    const expected = deterministicGateCorpus();
    const topology = listedTopology();
    const deterministicSpawns = probeSpawns('deterministic');
    const deterministic = deterministicSpawns.flatMap(({ args }) =>
      args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg))
    );
    const coverageSpawns = probeSpawns('coverage');
    const coverage = coverageSpawns.flatMap(({ args }) =>
      args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg))
    );
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    // Order-insensitive on purpose: the runner dispatches heaviest-layer-first for makespan.
    // Set identity + exactly-once are still asserted below and by the sorted comparison here.
    assert.deepStrictEqual([...deterministic].sort(), expected);
    assert.strictEqual(new Set(deterministic).size, deterministic.length);
    // Local scheduling separates ordinary, paired, serial-default and the two owned deadline groups.
    assert.strictEqual(deterministicSpawns.length, 6, 'five local groups + rest partition');
    assert.deepStrictEqual(
      deterministicSpawns[0].args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg)),
      topology.local.filter(
        (file) =>
          !OWNED_FILE_TIMEOUTS[file] &&
          !SERIAL_LOCAL_FILE_SET.has(file) &&
          !PAIRED_LOCAL_FILES.has(file)
      )
    );
    assert.ok(deterministicSpawns[0].args.includes(LOCAL_PARTITION_CONCURRENCY));
    assert.deepStrictEqual(
      deterministicSpawns[5].args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg)),
      [...topology.contract, ...topology.external, ...topology.unit]
    );
    assert.ok(deterministicSpawns[5].args.includes(BOUNDED_OUTER_CONCURRENCY));
    assert.deepStrictEqual([...coverage].sort(), expected);
    assert.strictEqual(new Set(coverage).size, coverage.length);
    // D-60: neither mode may ever touch the experimental layer.
    assert.ok(topology.experimental.length > 0);
    assert.ok(!deterministic.some((file) => topology.experimental.includes(file)));
    assert.ok(!coverage.some((file) => topology.experimental.includes(file)));
    assert.strictEqual(coverageSpawns.length, 6);
    assert.strictEqual(
      coverageSpawns.filter(({ args }) => args.some((arg) => arg.endsWith('/c8/bin/c8.js'))).length,
      1,
      'observed coverage must never be overwritten by a second c8 invocation'
    );
    assert.ok(coverageSpawns[0].args.some((arg) => arg.endsWith('/c8/bin/c8.js')));
    assert.ok(
      coverageSpawns[0].args.some(
        (arg) =>
          arg.startsWith('data:text/javascript,') && arg.includes(COVERAGE_CHILD_ENV_GUARD_MARKER)
      )
    );
    assert.ok(coverageSpawns[0].args.includes(topology.unit[0]));
    assert.ok(coverageSpawns[0].args.includes(topology.contract[0]));
    assert.ok(!coverageSpawns[0].args.some((arg) => topology.local.includes(arg)));
    assert.ok(!coverageSpawns[0].args.some((arg) => topology.external.includes(arg)));
    for (const spawn of coverageSpawns.slice(1)) {
      assert.ok(!spawn.args.some((arg) => arg.endsWith('/c8/bin/c8.js')));
      assert.ok(
        !spawn.args.some(
          (arg) => arg.startsWith('data:text/javascript,') && arg.includes('NODE_V8_COVERAGE')
        )
      );
      assert.ok(spawn.args.includes(expectedLocalPool(spawn.args)));
    }
    assert.deepStrictEqual(
      coverageSpawns[1].args.filter((arg) => /\.test\.(?:ts|mjs)$/.test(arg)),
      [...topology.local, ...topology.external]
        .sort()
        .filter(
          (file) =>
            !OWNED_FILE_TIMEOUTS[file] &&
            !SERIAL_LOCAL_FILE_SET.has(file) &&
            !PAIRED_LOCAL_FILES.has(file)
        )
    );
    assert.ok(coverageSpawns[0].args.includes(BOUNDED_OUTER_CONCURRENCY));
    for (const mode of [deterministicSpawns, coverageSpawns]) {
      for (const [file, timeout] of Object.entries(OWNED_FILE_TIMEOUTS)) {
        assert.ok(topology.local.includes(file), `owned heavy test stays mandatory local: ${file}`);
        const [spawn] = mode.filter(({ args }) => args.includes(file));
        assert.ok(spawn.args.includes(timeout), `${file}: ${timeout}`);
        assert.ok(
          spawn.args.includes(
            needsExclusiveSlot(file) ? '--test-concurrency=1' : HEAVY_CONCURRENCY
          ),
          `${file}: preserve exclusive install and CPU-bounded fixture pool`
        );
      }
    }
    assert.strictEqual(
      pkg.scripts.test,
      'node --import tsx scripts/test-topology.ts deterministic'
    );
    assert.strictEqual(
      pkg.scripts['test:coverage'],
      'node --import tsx scripts/test-topology.ts coverage'
    );
    assert.strictEqual(
      pkg.scripts['test:topology'],
      'node --import tsx scripts/test-topology.ts check'
    );
    assert.strictEqual(
      pkg.scripts['test:experimental'],
      'node --import tsx scripts/test-topology.ts experimental'
    );
  });

  it('experimental owns exactly the D-60 layer, run in isolation with no coverage/network guard', () => {
    const topology = listedTopology();
    const [{ args }] = probeSpawns('experimental');
    const files = args.filter((arg) => /\.test\.ts$/.test(arg));

    assert.deepStrictEqual([...files].sort(), [...topology.experimental].sort());
    assert.strictEqual(new Set(files).size, files.length);
    assert.ok(!args.some((arg) => arg.endsWith('/c8/bin/c8.js')));
    assert.ok(
      !args.some(
        (arg) => arg.startsWith('data:text/javascript,') && arg.includes('NODE_V8_COVERAGE')
      )
    );
  });

  it('pins one bounded outer concurrency for every unpartitioned runner mode', () => {
    // REL-7: `deterministic` and `coverage` are deliberately excluded here — their partitions run
    // at different concurrencies, locked by the exact partition assertions above and below.
    for (const mode of ['unit', 'experimental'] as const) {
      for (const { args } of probeSpawns(mode)) {
        assert.strictEqual(
          args.filter((arg) => arg.startsWith('--test-concurrency=')).length,
          1,
          mode
        );
        assert.ok(args.includes(BOUNDED_OUTER_CONCURRENCY), `${mode}: ${JSON.stringify(args)}`);
      }
    }
  });

  it('deterministic bounds each local group by CPU and workload and serializes exclusive suites', () => {
    const spawns = probeSpawns('deterministic');
    assert.strictEqual(spawns.length, 6, 'five local groups + rest partition');
    for (const { args } of spawns) {
      assert.strictEqual(
        args.filter((arg) => arg.startsWith('--test-concurrency=')).length,
        1,
        JSON.stringify(args)
      );
    }
    for (const { args } of spawns.slice(0, 5)) {
      const expected = expectedLocalPool(args);
      assert.ok(args.includes(expected), `local partition: ${JSON.stringify(args)}`);
      assert.ok(
        expected === BOUNDED_OUTER_CONCURRENCY || !args.includes(BOUNDED_OUTER_CONCURRENCY),
        'a smaller local pool must not inherit the outer concurrency'
      );
    }
    assert.ok(
      spawns[5].args.includes(BOUNDED_OUTER_CONCURRENCY),
      `rest partition: ${JSON.stringify(spawns[5].args)}`
    );
  });

  it('unit is a strict hermetic subset with no declared local boundary', () => {
    const topology = listedTopology();
    const all = TEST_LAYERS.flatMap((layer) => topology[layer]);
    const boundary =
      /(?:^|\n)\s*(?:import|export)\s+(?:[^;]*?\bfrom\s*)?['"](?:node:)?(?:child_process|http|https|net|tls|dgram|undici)['"]|\b(?:import|require)\s*\(\s*['"](?:node:)?(?:child_process|http|https|net|tls|dgram|undici)['"]\s*\)|\bcreateServer\s*\(|\.listen\s*\(|\bsetupMockAgent\b|https?:\/\/(?:127\.0\.0\.1|localhost)(?=[:/'"])|\bcreateGitFixture\b|@file:\s+Integration tests?\b/im;
    const violations = topology.unit.filter((file) =>
      boundary.test(readFileSync(join(ROOT, file), 'utf8'))
    );

    assert.ok(topology.unit.length > 0 && topology.unit.length < all.length);
    assert.deepStrictEqual(violations, []);
    assert.ok(topology.unit.every((file) => !file.startsWith('ai/kit/')));
    assert.ok(topology.unit.every((file) => !file.includes('/tool-behavior/')));
  });

  it('preserves intentional external exclusions outside the D-60 experimental contour', () => {
    // The D-60 experimental roots (agent-inbox, agent-mon) are excluded from `EXCLUDED_NAMES`/
    // serve-tests/integration-name filtering everywhere: their files are meant to surface, just in
    // the `experimental` layer (checked separately below). Everything else keeps the old behavior —
    // these test files never appear in ANY layer, D-60 or not.
    const files = TEST_LAYERS.flatMap((layer) => listedTopology()[layer]);
    const nonExperimental = files.filter((file) => !isExperimental(file));
    assert.ok(nonExperimental.every((file) => !file.includes('/agent-inbox/')));
    assert.ok(nonExperimental.every((file) => !file.includes('/serve/__tests__/')));
    assert.ok(nonExperimental.every((file) => !file.includes('.integration.test.')));
    assert.ok(nonExperimental.every((file) => !file.includes('.real-integration.test.')));
    for (const name of EXCLUDED_NAMES)
      assert.ok(nonExperimental.every((file) => !file.endsWith(`/${name}`)));
    // Genuinely unrelated exclusions (not D-60) must still vanish from every layer, experimental
    // included — the flow-eval harness and the mr-stats integration probe are not agent-inbox/mon.
    assert.ok(files.every((file) => file !== 'ai/flow-eval/__tests__/harness.test.ts'));
    assert.ok(
      files.every((file) => file !== 'services/mr-stats/__tests__/mr-stats.integration.test.ts')
    );
  });

  it('D-60: experimental captures the agent-inbox/agent-mon contour instead of dropping it', () => {
    const topology = listedTopology();
    const experimental = topology.experimental;

    assert.ok(experimental.length > 0);
    assert.ok(experimental.every((file) => isExperimental(file)));
    for (const layer of ['unit', 'contract', 'local', 'external'] as const) {
      assert.ok(topology[layer].every((file) => !isExperimental(file)));
    }
    // Spot-check the files that used to be silently dropped entirely (agent-inbox path filter, or
    // the name-based/serve/integration exclusions) — they must now surface here, unmodified.
    for (const file of [
      'services/agent-inbox/modules/inbox-api/__tests__/http-server.test.ts',
      'services/agent-inbox/modules/inbox-eval/__tests__/eval-driver.test.ts',
      'services/agent-inbox/modules/inbox-eval/__tests__/harness.test.ts',
      'services/agent-inbox/modules/inbox-roles/__tests__/reviewer.e2e.test.ts',
      'services/agent-inbox/serve/__tests__/full-flow.blackbox.test.ts',
      'services/agent-inbox/serve/__tests__/run-mode.test.ts',
      'services/agent-inbox/modules/inbox-vcs/__tests__/vcs-effects.integration.test.ts',
      'services/agent-inbox/modules/inbox-vcs/__tests__/vcs-effects.real-integration.test.ts',
    ]) {
      assert.ok(experimental.includes(file), file);
    }
  });

  it('help and unknown command keep a compact public interface', () => {
    const help = runRunner('--help');
    assert.strictEqual(help.status, 0);
    assert.match(help.stdout, /unit[\s\S]*deterministic[\s\S]*coverage[\s\S]*check[\s\S]*list/);
    assert.match(help.stdout, /npm test=deterministic/);
    assert.match(help.stdout, /bounded outer concurrency=\d+/);
    assert.match(help.stdout, /experimental/);
    assert.match(help.stdout, /D-60/);
    const unknown = runRunner('not-a-command');
    assert.strictEqual(unknown.status, 2);
    assert.match(unknown.stderr, /unknown command: not-a-command/);
  });

  it('every child mode drops opt-ins and credentials while preserving runtime env', () => {
    for (const mode of ['unit', 'deterministic', 'coverage', 'experimental'] as const) {
      for (const { env } of probeSpawns(mode)) {
        for (const key of OPT_IN_KEYS) assert.strictEqual(env[key], undefined, `${mode}:${key}`);
        for (const key of CREDENTIAL_KEYS)
          assert.strictEqual(env[key], undefined, `${mode}:${key}`);
        assert.strictEqual(env.UNLISTED_PROVIDER_API_KEY, undefined);
        assert.strictEqual(env.NPM_CONFIG_REGISTRY_AUTHTOKEN, undefined);
        assert.strictEqual(env.SAFE_TEST_SETTING, 'preserved');
        assert.strictEqual(env.NODE_ENV, 'test');
        assert.strictEqual(env.GENNADY_NO_UPDATE_CHECK, '1');
      }
    }
  });

  it('unit child preload blocks outbound before DNS or connect', () => {
    const [{ args, env }] = probeSpawns('unit');
    const guard = args.find((arg) => arg.startsWith('data:text/javascript,'));
    assert.ok(guard, JSON.stringify(args));
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        guard,
        '--input-type=module',
        '--eval',
        "await fetch('https://must-not-resolve.invalid/unit-boundary')",
      ],
      { encoding: 'utf8', env, timeout: 5_000 }
    );

    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(NETWORK_MARKER));
    assert.doesNotMatch(result.stderr, /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT/);
  });
});

describe('fresh black-box CLI provenance', () => {
  it('issues authority only after one build, verifies all output chunks, and removes only its manifest', async () => {
    const {
      prepareTestCliBundle,
      readTestCliBundleEntry,
      verifyTestCliBundle,
      releaseTestCliBundle,
    } = await import('../../../scripts/test-cli-bundle.ts');
    const root = mkdtempSync(join(tmpdir(), 'test-cli-build-input-'));
    let builds = 0;
    try {
      mkdirSync(join(root, 'cli'));
      writeFileSync(join(root, 'cli/gennady.ts'), 'source input');
      const bundle = prepareTestCliBundle(root, {
        env: {},
        build: () => {
          builds++;
          mkdirSync(join(root, 'dist'));
          writeFileSync(join(root, 'dist/gennady.js'), 'entry bytes');
          writeFileSync(join(root, 'dist/chunk.js'), 'chunk bytes');
        },
      });
      assert.equal(builds, 1);
      assert.equal(readTestCliBundleEntry(root, {}), undefined, 'standalone remains source');
      const environment = { [BUNDLE_ENV]: bundle.manifestPath };
      writeFileSync(join(root, 'dist/chunk.js'), 'changed bytes');
      assert.throws(() => readTestCliBundleEntry(root, environment), /OUTPUT_DRIFT/);
      writeFileSync(join(root, 'dist/chunk.js'), 'chunk bytes');
      assert.equal(readTestCliBundleEntry(root, environment), join(bundle.root, 'dist/gennady.js'));
      const original = readFileSync(bundle.manifestPath, 'utf8');
      writeFileSync(
        bundle.manifestPath,
        JSON.stringify({ ...JSON.parse(original), nodeAbi: 'foreign' })
      );
      assert.throws(() => readTestCliBundleEntry(root, environment), /BUNDLE_INVALID/);
      writeFileSync(bundle.manifestPath, original);
      verifyTestCliBundle(bundle);
      assert.throws(() => releaseTestCliBundle({ ...bundle }), /foreign capability/);
      releaseTestCliBundle(bundle);
      assert.ok(readdirSync(join(root, 'dist')).includes('gennady.js'));
      assert.throws(() => readFileSync(bundle.manifestPath), /ENOENT/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('builds production CLI bytes independently of inherited test NODE_ENV', async () => {
    const { prepareTestCliBundle, verifyTestCliBundle, releaseTestCliBundle } =
      await import('../../../scripts/test-cli-bundle.ts');
    const root = mkdtempSync(join(tmpdir(), 'test-cli-build-production-'));
    const inherited = { ...process.env, NODE_ENV: 'test' };
    try {
      mkdirSync(join(root, 'node_modules/vite/bin'), { recursive: true });
      writeFileSync(join(root, 'index.ts'), 'production source');
      writeFileSync(
        join(root, 'node_modules/vite/bin/vite.js'),
        [
          "const fs = require('node:fs');",
          "fs.mkdirSync('dist', { recursive: true });",
          "fs.writeFileSync('dist/gennady.js', process.env.NODE_ENV);",
        ].join('\n')
      );
      const testBundle = prepareTestCliBundle(root, { env: inherited });
      let productionDigest: string;
      try {
        assert.equal(readFileSync(join(root, 'dist/gennady.js'), 'utf8'), 'production');
        assert.equal(inherited.NODE_ENV, 'test', 'the caller/source test environment is unchanged');
        verifyTestCliBundle(testBundle);
        productionDigest = testBundle.outputDigest;
      } finally {
        releaseTestCliBundle(testBundle);
      }
      const normalBundle = prepareTestCliBundle(root, {
        env: { ...inherited, NODE_ENV: 'production' },
      });
      try {
        assert.equal(
          normalBundle.outputDigest,
          productionDigest,
          'test inheritance cannot alter compiled bytes'
        );
        verifyTestCliBundle(normalBundle);
      } finally {
        releaseTestCliBundle(normalBundle);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('never accepts stale dist after a failed build or source changes during build', async () => {
    const { prepareTestCliBundle } = await import('../../../scripts/test-cli-bundle.ts');
    const root = mkdtempSync(join(tmpdir(), 'test-cli-build-refusal-'));
    try {
      mkdirSync(join(root, 'cli'));
      mkdirSync(join(root, 'dist'));
      writeFileSync(join(root, 'cli/gennady.ts'), 'before');
      writeFileSync(join(root, 'dist/gennady.js'), 'stale old output');
      assert.throws(
        () =>
          prepareTestCliBundle(root, {
            env: {},
            build: () => {
              throw new Error('compiler failed');
            },
          }),
        /compiler failed/
      );
      assert.throws(
        () =>
          prepareTestCliBundle(root, {
            env: {},
            build: () => {
              writeFileSync(join(root, 'cli/gennady.ts'), 'after');
            },
          }),
        /SOURCE_DRIFT/
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('binds root entrypoint bytes during build and across black-box tests', async () => {
    const { prepareTestCliBundle, verifyTestCliBundle, releaseTestCliBundle } =
      await import('../../../scripts/test-cli-bundle.ts');
    const root = mkdtempSync(join(tmpdir(), 'test-cli-root-entry-drift-'));
    try {
      mkdirSync(join(root, 'dist'));
      writeFileSync(join(root, 'index.ts'), 'export const value = 1;');
      writeFileSync(join(root, 'dist/gennady.js'), 'compiled');
      assert.throws(
        () =>
          prepareTestCliBundle(root, {
            env: {},
            build: () => {
              writeFileSync(join(root, 'index.ts'), 'export const value = 2;');
            },
          }),
        /SOURCE_DRIFT/
      );
      const bundle = prepareTestCliBundle(root, { env: {}, build: () => {} });
      try {
        writeFileSync(join(root, 'index.ts'), 'export const value = 3;');
        assert.throws(() => verifyTestCliBundle(bundle), /SOURCE_DRIFT/);
      } finally {
        releaseTestCliBundle(bundle);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects same-length source edits and changed output after tests, without relying on timestamps', async () => {
    const { prepareTestCliBundle, verifyTestCliBundle, releaseTestCliBundle } =
      await import('../../../scripts/test-cli-bundle.ts');
    const root = mkdtempSync(join(tmpdir(), 'test-cli-build-drift-'));
    try {
      mkdirSync(join(root, 'cli'));
      writeFileSync(join(root, 'cli/gennady.ts'), 'same-length-A');
      const bundle = prepareTestCliBundle(root, {
        env: {},
        build: () => {
          mkdirSync(join(root, 'dist'));
          writeFileSync(join(root, 'dist/gennady.js'), 'compiled');
        },
      });
      try {
        writeFileSync(join(root, 'cli/gennady.ts'), 'same-length-B');
        assert.throws(() => verifyTestCliBundle(bundle), /SOURCE_DRIFT/);
        writeFileSync(join(root, 'cli/gennady.ts'), 'same-length-A');
        writeFileSync(join(root, 'dist/gennady.js'), 'modified');
        assert.throws(() => verifyTestCliBundle(bundle), /OUTPUT_DRIFT/);
      } finally {
        releaseTestCliBundle(bundle);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

it('keeps custom Git selections and preserves the system Git identity for integration workers', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'git-selection-'));
  try {
    writeFileSync(join(fixture, 'git'), 'custom');
    for (const env of [
      { PATH: fixture + ':/usr/bin' },
      { PATH: 'bin:/usr/bin' },
      { PATH: '/bin' },
      { PATH: '/usr/bin', DEVELOPER_DIR: fixture },
      { PATH: '/usr/bin', GIT_EXEC_PATH: fixture },
    ])
      assert.equal(integrationGitPath(env), env.PATH);
    if (process.platform !== 'darwin') return;
    const env = { ...process.env, PATH: '/usr/bin:/bin' };
    const selected = { ...env, PATH: integrationGitPath(env) };
    const core = spawnSync('git', ['--exec-path'], { env, encoding: 'utf8' }).stdout.trim();
    assert.equal(integrationGitPath({ ...env, GIT_EXEC_PATH: core }), selected.PATH);
    for (const arg of ['--version', '--exec-path']) {
      const old = spawnSync('git', [arg], { env, encoding: 'utf8' });
      const current = spawnSync('git', [arg], { env: selected, encoding: 'utf8' });
      assert.equal(current.status, 0);
      assert.equal(current.stdout, old.stdout);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
