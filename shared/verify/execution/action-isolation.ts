// @file: Additional process restrictions for explicitly isolated local observations.
// @spec: CLI-VERIFY
// @consumers: verify actions, local executor
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { sandboxExecCapability } from '../../common/sandbox-exec-capability.ts';

const scope = new AsyncLocalStorage<{ root: string; scratch: string }>();

/** @purpose Check the actual host capability. A missing nested sandbox never falls back.
 * @returns Whether the existing sandbox can be narrowed for a project step.
 */
export function supportsIsolatedActions() {
  return process.platform === 'darwin' && sandboxExecCapability().available;
}

/** @purpose Give a single verify action an empty home and disposable writable directory.
 * @param root Bound checkout.
 * @param run Normal verify pipeline.
 * @returns Unmodified verification outcome.
 */
export async function isolatedAction<T>(root: string, run: () => Promise<T>) {
  if (!supportsIsolatedActions()) throw Error('Nested sandbox unavailable');
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'gennady-observe-'));
  try {
    return await scope.run({ root, scratch }, run);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** @purpose Keep project processes offline with no inherited credentials, even for a child of a child.
 * @param argv Verified local command.
 * @param jobs Numeric build limits.
 * @returns Direct spawn arguments, or undefined outside an isolated action.
 */
export function isolatedCommand(argv: readonly string[], jobs: NodeJS.ProcessEnv) {
  const active = scope.getStore();
  if (!active) return;
  const { root, scratch } = active;
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter((s) => path.isAbsolute(s));
  const env: NodeJS.ProcessEnv = {
    PATH: dirs.join(path.delimiter),
    HOME: scratch,
    TMPDIR: scratch,
    LANG: 'en_US.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    CARGO_NET_OFFLINE: 'true',
    RUSTUP_AUTO_INSTALL: '0',
    npm_config_offline: 'true',
  };
  for (const name of [
    'CARGO_BUILD_JOBS',
    'NEXTEST_TEST_THREADS',
    'RAYON_NUM_THREADS',
    'SWIFTPM_MAXIMUM_PARALLELISM',
  ]) {
    const value = jobs[name];
    if (value && /^[1-9][0-9]*$/.test(value)) env[name] = value;
  }
  // Only the actual installed runtimes. Never expose tool configuration,
  // credential files, a supplied home override or a package-manager cache.
  const home = userInfo().homedir;
  const toolchains = path.join(home, '.rustup/toolchains');
  const npm = path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm');
  const allowed: string[] = [];
  if (
    dirs.includes(path.join(home, '.cargo/bin')) &&
    fs.existsSync(toolchains) &&
    fs.realpathSync(toolchains) === toolchains
  ) {
    const scratchHome = path.join(scratch, 'rustup');
    if (!fs.existsSync(scratchHome)) {
      fs.mkdirSync(scratchHome);
      fs.symlinkSync(toolchains, path.join(scratchHome, 'toolchains'));
    }
    env.RUSTUP_HOME = scratchHome;
    allowed.push('(subpath (param "TOOLCHAINS"))');
  }
  if (fs.existsSync(npm) && fs.realpathSync(npm) === npm) allowed.push('(subpath (param "NPM"))');
  const profile = `(version 1)
(allow default)
(deny network*)
(deny process-info*)
(allow process-info* (target self))
(deny file-write*)
(allow file-write* (subpath (param "SCRATCH")) (literal "/dev/null"))
(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/var") (subpath "/private/tmp"))
(allow file-read* (subpath (param "ROOT")) (subpath (param "SCRATCH")) (literal (param "NODE")) ${allowed.join(' ')})
(allow file-read-metadata)`;
  return {
    argv: [
      '/usr/bin/sandbox-exec',
      '-D',
      'ROOT=' + root,
      '-D',
      'SCRATCH=' + scratch,
      '-D',
      'NODE=' + process.execPath,
      '-D',
      'TOOLCHAINS=' + toolchains,
      '-D',
      'NPM=' + npm,
      '-p',
      profile,
      ...argv,
    ],
    env,
  };
}
