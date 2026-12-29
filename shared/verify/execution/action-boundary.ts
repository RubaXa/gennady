// @file: Capability checks for local observations and non-executable external requests.
// @spec: CLI-VERIFY
// @consumers: verify --actions, verify --action
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { VerifyPlan } from '../model/verify-report.type.ts';

const kinds = ['preview', 'inspect', 'diagnostics', 'publish'] as const;
type HostAction = { kind: (typeof kinds)[number]; tools: string[]; artifact?: string };

function contained(root: string, file: string) {
  const actual = fs.realpathSync(file);
  const relative = path.relative(root, actual);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw Error('outside workspace');
  return actual;
}

function executable(file: string) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function available(tool: string, search: string) {
  return search
    .split(path.delimiter)
    .some((dir) => path.isAbsolute(dir) && executable(path.join(dir, tool)));
}

/** @purpose Read only typed project hints, never host commands, privileges or credentials.
 * @param root Canonical workspace.
 * @returns External operation descriptors indexed by stable local name.
 */
export function hostActions(root: string) {
  const result = new Map<string, HostAction>();
  const file = path.join(root, 'gennady.yaml');
  if (!fs.existsSync(file)) return result;
  if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 1048576)
    throw Error('Invalid manifest');
  const defs = parse(fs.readFileSync(file, 'utf8'), { maxAliasCount: 10 })?.delivery?.hostActions;
  if (defs === undefined) return result;
  if (!defs || typeof defs !== 'object' || Array.isArray(defs)) throw Error('Invalid actions');
  for (const [id, raw] of Object.entries(defs)) {
    const a = raw as HostAction;
    if (
      !/^[a-z][a-z0-9-]{0,63}$/.test(id) ||
      !a ||
      typeof a !== 'object' ||
      !kinds.includes(a.kind) ||
      Object.keys(a).some((k) => !['kind', 'tools', 'artifact'].includes(k)) ||
      !Array.isArray(a.tools) ||
      a.tools.length > 24 ||
      a.tools.some((x) => typeof x !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/.test(x)) ||
      (a.kind === 'preview' && !a.artifact) ||
      (a.artifact !== undefined &&
        (typeof a.artifact !== 'string' ||
          !a.artifact ||
          a.artifact.includes('\0') ||
          path.isAbsolute(a.artifact) ||
          a.artifact.split(/[/\\]/).some((x) => x === '..' || x === '.' || !x)))
    )
      throw Error('Invalid host action');
    result.set(id, a);
  }
  return result;
}

/** @purpose Distinguish a correctable prerequisite from an actual host boundary. Never grants access.
 * @param root Canonical workspace.
 * @param action Validated project hint.
 * @param search Actual tool search path.
 * @returns Safe, non-authorizing status without command text or private paths.
 */
export function hostBoundary(root: string, action: HostAction, search: string) {
  const missing = action.tools.filter((x) => !available(x, search));
  if (missing.length)
    return { status: 'RECOVERABLE_TECHNICAL', reason: 'missing-tool', missing } as const;
  if (action.artifact) {
    try {
      const expected = path.join(root, action.artifact);
      const file = contained(root, expected);
      const info = fs.statSync(file);
      if (file !== expected || (!info.isFile() && !info.isDirectory()))
        throw Error('unsafe artifact');
    } catch {
      return { status: 'RECOVERABLE_TECHNICAL', reason: 'missing-or-unsafe-artifact' } as const;
    }
  }
  return {
    status: 'EXTERNAL_AUTHORITY_REQUIRED',
    kind: action.kind,
    automaticRetry: false,
  } as const;
}

/** @purpose Exclude remote, repair, shell and missing-capability plans before executing a step.
 * @param root Canonical project path.
 * @param plan Fully resolved Verify DAG.
 * @returns Diagnostic reason or undefined for an ordinary sandbox run.
 */
export function localBoundary(root: string, plan: VerifyPlan) {
  if (plan.trust.level !== 'local-runner' || !plan.steps.length) return 'not-local';
  for (const step of plan.steps) {
    const cmd = step.command;
    const tool = cmd?.argv[0];
    if (step.executor !== 'local' || step.effect !== 'observe' || step.writes || !cmd || !tool)
      return 'not-observation';
    if (
      /^(?:bash|zsh|sh|fish|dash|ksh|cmd|powershell|pwsh|env)(?:\.exe)?$/i.test(
        path.basename(tool)
      ) ||
      cmd.argv.some((x) => ['-c', '-e', '--eval', '-Command'].includes(x)) ||
      cmd.env?.PATH !== undefined
    )
      return 'indirect-command';
    try {
      const cwd = contained(root, path.resolve(root, cmd.cwd));
      if (!fs.statSync(cwd).isDirectory()) return 'invalid-working-directory';
      const ok =
        path.basename(tool) === tool
          ? available(tool, process.env.PATH ?? '')
          : executable(contained(root, path.resolve(cwd, tool)));
      if (!ok) return 'missing-tool';
    } catch {
      return 'missing-or-unsafe-path';
    }
  }
  return undefined;
}
