// @file: Normalize the npm launcher before both planning and executing local checks.
// @spec: CLI-VERIFY
// @consumers: verify/incremental
import path from 'node:path';

/** @purpose Restore direct CLI semantics for npm exec without discarding user PATH entries.
 * @param env Environment used by the incremental CLI and its children.
 */
export function normalizeLauncher(env: NodeJS.ProcessEnv) {
  if (env.npm_command !== 'exec' || !env.npm_execpath || !env.PATH) return;
  // npm exec adds local and ancestor bin directories up to its own node-gyp helper.
  // Only drop this generated prefix. An inherited bin after the helper remains significant.
  const dirs = env.PATH.split(path.delimiter);
  const helper = path.resolve(
    path.dirname(env.npm_execpath),
    '../node_modules/@npmcli/run-script/lib/node-gyp-bin'
  );
  const end = dirs.indexOf(helper);
  if (end < 1 || !dirs.slice(0, end).every((d) => d.endsWith('/node_modules/.bin'))) return;
  env.PATH = dirs.slice(end + 1).join(path.delimiter);
  for (const key of ['INIT_CWD', 'NODE', 'EDITOR', 'COLOR']) delete env[key];
}
