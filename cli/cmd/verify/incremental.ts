// @file: Local, opt-in reuse of successful development checks. No SDD evidence is issued.
// @spec: CLI-VERIFY
// @consumers: verify/index
import { isPlainObject, loadConfigSection } from '../../../services/config/config-loader.ts';
import fs from 'node:fs';
import { minimatch } from 'minimatch';
import { parse as parseYaml } from 'yaml';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveMultistackVerifyPlan } from '../../../shared/verify/planning/resolve-multistack.ts';
import { runVerifyCommand } from './verify.cmd.ts';
import type { VerifyScope } from '../../../shared/verify/model/verify-context.type.ts';
import type { VerifyInvocation } from './verify.types.ts';
import { BUILTIN_STACK_PLUGINS } from '../../../shared/verify/stack-registry.ts';
import { normalizeLauncher } from './launch-context.ts';
import { localSDK } from '../../../shared/verify/execution/resource-policy.ts';
import { checkDirectory } from './directory.ts';

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const git = (root: string, args: string[]) =>
  execFileSync('git', ['-C', root, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
const outputs = new Set(['.git', 'target', '.build', 'build', '.tmp']);
/** @purpose Enumerate ordinary files of an unpacked project, excluding generated outputs.
 * @param root Source directory.
 * @param [projectOnly] Exclude installed tools from link discovery.
 * @returns Relative paths in stable order.
 */
export function directoryInputs(root: string, projectOnly = false) {
  const files: string[] = [];
  function walk(dir: string) {
    for (const name of fs.readdirSync(path.join(root, dir)).sort()) {
      if (outputs.has(name) || (projectOnly && name === 'node_modules')) continue;
      const rel = path.join(dir, name);
      const stat = fs.lstatSync(path.join(root, rel));
      if (stat.isDirectory()) walk(rel);
      else if (stat.isFile() || stat.isSymbolicLink()) files.push(rel);
      else throw Error('Unsupported input: ' + rel);
    }
  }
  walk('');
  return files;
}

function repository(root: string) {
  let dir = root;
  while (!fs.existsSync(path.join(dir, '.git'))) {
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  if (dir !== root) throw Error('Run incremental verification from the project root.');
  return true;
}

function inputs(root: string, repo: boolean, staged: boolean) {
  if (repo && staged) git(root, ['diff', '--exit-code', '--quiet', '--no-ext-diff', '--']);
  if (repo && staged && git(root, ['ls-files', '--others', '--exclude-standard', '-z']))
    throw Error('Untracked input is outside the commit. Stage it or move it outside the project.');
  const files = repo
    ? git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
        .split('\0')
        .filter(Boolean)
    : directoryInputs(root);
  const data: Record<string, string> = Object.create(null);
  for (const file of files.sort()) {
    const absolute = path.join(root, file);
    if (!fs.existsSync(absolute)) {
      if (fs.lstatSync(absolute, { throwIfNoEntry: false })?.isSymbolicLink())
        throw Error('Unresolved link: ' + file);
      data[file] = 'absent';
      continue;
    }
    const st = fs.lstatSync(absolute);
    if (!st.isFile() && !st.isSymbolicLink()) throw Error('Unsupported input ' + file);
    data[file] =
      st.mode +
      ':' +
      (st.isSymbolicLink() ? fs.realpathSync(absolute) + ':' : '') +
      hash(fs.readFileSync(absolute));
  }
  return data;
}

function runtime(root: string, argv: string[]) {
  const paths = (process.env.PATH ?? '').split(path.delimiter);
  return [...new Set([process.execPath, process.argv[1]!, ...argv])].map((name) => {
    const bin = name.includes('/')
      ? path.resolve(root, name)
      : paths.map((p) => path.resolve(p, name)).find((p) => fs.existsSync(p));
    if (!bin) throw Error('Command not found: ' + name);
    const s = fs.statSync(bin, { bigint: true });
    return [fs.realpathSync(bin), String(s.ino), String(s.ctimeNs), String(s.size)];
  });
}
// Only a project with a dedicated specification gate can opt in. An absent
// file, a symlink or any other change keeps the project's ordinary ready plan.
function configured(root: string, phase: string) {
  const config = loadConfigSection(root, 'verify', { personalPriority: 'highest' });
  const presets = config.section?.['presets'];
  return (
    !config.errors.length &&
    isPlainObject(presets) &&
    Object.values(presets).some(
      (preset) =>
        isPlainObject(preset) &&
        isPlainObject(preset['phases']) &&
        Object.hasOwn(preset['phases'], phase)
    )
  );
}

// A project can add selectors for shared inputs. A glob may add checks, never subtract them.
function focusedPhase(root: string, files: string[], phase: string) {
  if (!files.length) return;
  const regular = files.every((file) =>
    fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()
  );
  const sources = files.filter((file) => !/^specs\/.+\.md$/.test(file));
  if (!sources.length && regular && phase === 'ready' && configured(root, 'ready-specs'))
    return { phase: 'ready-specs' };
  const config = path.join(root, 'gennady.yaml');
  if (!sources.length || !fs.existsSync(config)) return;
  const project = parseYaml(fs.readFileSync(config, 'utf8'), { maxAliasCount: 10 });
  const extra = new Set<string>();
  const provider = project?.verify?.presets?.anystack?.phases;
  const mappings = project?.delivery?.readyInputs;
  if (phase === 'ready' && mappings !== undefined) {
    if (!isPlainObject(mappings)) throw Error('Expected delivery.readyInputs selectors');
    for (const [name, patterns] of Object.entries(mappings)) {
      if (
        !Object.hasOwn(provider ?? {}, name) ||
        !Array.isArray(patterns) ||
        !patterns.length ||
        !patterns.every((p) => typeof p === 'string' && p.trim() && !p.startsWith('!'))
      )
        throw Error('Invalid delivery.readyInputs selector: ' + name);
      if (sources.some((file) => patterns.some((p) => minimatch(file, p, { dot: true }))))
        extra.add(name);
    }
  }
  let primary = phase;
  for (const plugin of BUILTIN_STACK_PLUGINS) {
    if (!plugin.developmentScope) continue;
    const owned = (file: string) => plugin.developmentScope!(project?.delivery ?? {}, file);
    const focused = phase + '-' + plugin.id;
    if (!sources.some(owned) || !configured(root, focused)) continue;
    const rest = sources.filter((file) => !owned(file));
    if (regular && !rest.length) {
      primary = focused;
      break;
    }
    if (phase !== 'ready' || !provider?.[focused]) continue;
    const scope = project?.stack?.anystack?.scope;
    const packaging =
      regular &&
      rest.every(
        (f) =>
          /^(?:docs\/.+|(?:.*\/)?README)\.md$/.test(f) ||
          (f.endsWith('.sh') && Array.isArray(scope) && scope.includes(f))
      );
    if (packaging) {
      primary = focused;
      extra.add(phase);
    } else extra.add(focused);
  }
  extra.delete(primary);
  const [additional, ...also] = extra;
  if (primary !== phase || additional) return { phase: primary, additional, also };
  return undefined;
}

/** @purpose Reuse a local text result only for an unchanged successful candidate and plan.
 * @param request Developer invocation.
 * @param staged Require index equality when invoked from a hook.
 * @param signal Cancellation token.
 * @returns Exit code, not a Verify receipt.
 */
export async function incremental(request: VerifyInvocation, staged: boolean, signal: AbortSignal) {
  const root = fs.realpathSync(process.cwd());
  // Git prepends its helpers for the hook. Preserve a caller's own later entry
  // (for example when verifying inside another Git-driven test runner).
  const prefix = process.env.GIT_EXEC_PATH + path.delimiter;
  if (staged && process.env.GIT_EXEC_PATH && process.env.PATH?.startsWith(prefix))
    process.env.PATH = process.env.PATH.slice(prefix.length);
  normalizeLauncher(process.env);
  Object.assign(process.env, localSDK());
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) {
    process.env.RUSTUP_AUTO_INSTALL = '0';
    const bin = path.join(os.homedir(), '.cargo', 'bin');
    const search = (process.env.PATH ?? '').split(path.delimiter);
    if (
      !search.some((dir) => fs.existsSync(path.join(dir, 'cargo'))) &&
      fs.existsSync(path.join(bin, 'cargo'))
    )
      process.env.PATH = [bin, ...search].join(path.delimiter);
  }
  const repo = repository(root);
  if (staged && !repo) throw Error('A staged check needs a repository.');
  const directory = repo
    ? path.join(git(root, ['rev-parse', '--absolute-git-dir']).trimEnd(), 'gennady', 'development')
    : path.join(os.homedir(), '.cache', 'gennady', 'development');
  const keyFor = (phase: string) => path.join(directory, hash(JSON.stringify([root, phase])));
  const readCache = (file: string) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  };
  let additional: { plugin: 'anystack'; phase: string; also?: readonly string[] } | undefined;
  const range = process.env.GENNADY_INTERNAL_HANDOFF_RANGE;
  delete process.env.GENNADY_INTERNAL_HANDOFF_RANGE;
  if (range !== undefined && (!repo || staged || request.phase !== 'ready'))
    throw Error('Unexpected handoff range.');
  const head = repo ? git(root, ['rev-parse', 'HEAD']).trim() : null;
  let committed: { parent: string; tree: string } | undefined;
  let rangeBase: string | undefined;
  let scope: VerifyScope = { mode: 'all', files: [] };
  if (repo && ['code', 'unit', 'ready'].includes(request.phase)) {
    let files = [
      ...new Set(
        [
          ...git(root, ['diff', 'HEAD', '--no-renames', '--name-only', '-z', '--']).split('\0'),
          ...git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0'),
        ].filter(Boolean)
      ),
    ].sort();
    if (request.phase === 'ready' && head) {
      if (range !== undefined) {
        const [base, tip] = range.split('..');
        if (
          !base ||
          !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base) ||
          tip !== head ||
          range !== base + '..' + head ||
          base === head ||
          files.length ||
          git(root, ['merge-base', '--all', base, head]).trim() !== base
        )
          throw Error('Cannot verify handoff range.');
        rangeBase = base;
      }
      if (!files.length) {
        // Plan from repository evidence, including a metadata-only amend. A cache
        // miss (or a failed earlier attempt) cannot subtract a required phase.
        const [parents, tree] = git(root, ['show', '-s', '--format=%P%n%T', head])
          .trimEnd()
          .split('\n');
        const [parent, topic, third] = parents?.split(' ') ?? [];
        const direct =
          parent &&
          tree &&
          !third &&
          (!topic ||
            git(root, ['show', '-s', '--format=%P%n%T', topic]).trim() === parent + '\n' + tree);
        if (direct && (!rangeBase || rangeBase === parent)) {
          committed = { parent, tree };
          rangeBase = undefined;
        }
        const from = rangeBase ?? committed?.parent;
        if (from)
          files = git(root, ['diff', '--no-renames', '--name-only', '-z', from, head, '--'])
            .split('\0')
            .filter(Boolean)
            .sort();
      }
    }
    const selected = focusedPhase(root, files, request.phase);
    if (selected) {
      if (selected.additional)
        additional = { plugin: 'anystack', phase: selected.additional, also: selected.also };
      if (!request.planOnly)
        console.log(
          '[verify] Using ' +
            selected.phase +
            (additional
              ? ' + ' +
                additional.plugin +
                ':' +
                [additional.phase, ...(additional.also ?? [])].join('+')
              : ''),
          JSON.stringify(files.slice(0, 12))
        );
      request = { ...request, phase: selected.phase };
    } else if (
      request.phase !== 'ready' &&
      files.length &&
      files.every(
        (file) =>
          /\.(?:swift|rs|[cm]?[jt]sx?|go)$/.test(file) &&
          !/(?:^|\/)(?:Package\.swift|build\.rs)$/.test(file) &&
          fs.existsSync(path.join(root, file))
      )
    )
      scope = { mode: 'files', files };
  }
  const context = { scope, ...(additional ? { additional } : {}) };
  const planning = resolveMultistackVerifyPlan(root, request.phase, context);
  if (planning.plan.steps.some((s) => s.executor !== 'local') || !planning.plan.steps.length)
    throw Error('Incremental requires a nonempty local plan.');
  const earlyPhase = request.phase + '-preflight';
  const early =
    repo &&
    (request.phase === 'ready' ||
      (request.phase.startsWith('ready-') && !request.phase.endsWith('-preflight'))) &&
    configured(root, earlyPhase)
      ? resolveMultistackVerifyPlan(root, earlyPhase, { scope })
      : undefined;
  if (
    early &&
    (!early.plan.steps.length ||
      early.plan.steps.some((s) => s.executor !== 'local' || s.effect !== 'observe'))
  )
    throw Error('Preflight requires a nonempty local observe-only plan.');
  const key = keyFor(request.phase);
  const entry = () => {
    const paths = inputs(root, repo, staged);
    const env = Object.entries(process.env)
      .filter(
        ([k]) =>
          !/^(?:GIT_AUTHOR_|CODEX_TOOL_CALL_ID$|npm_|DSH_(?:JOB|CALL)_ID$)/.test(k) &&
          ![
            'PATH',
            'SHLVL',
            '_',
            'OLDPWD',
            'PWD',
            'GIT_PREFIX',
            'GIT_INDEX_FILE',
            'GIT_EDITOR',
            'GIT_EXEC_PATH',
            'GIT_DIR',
            'GIT_WORK_TREE',
            'GIT_INTERNAL_SUPER_PREFIX',
          ].includes(k)
      )
      .sort();
    const tools = runtime(root, [
      ...[...planning.plan.steps, ...(early?.plan.steps ?? [])].flatMap((s) =>
        s.command?.argv[0] ? [s.command.argv[0]] : []
      ),
      ...[
        'git',
        'node',
        'cargo',
        'rustc',
        'swift',
        'swiftlint',
        'swiftformat',
        'npm',
        'cargo-nextest',
      ].filter((name) =>
        (process.env.PATH ?? '')
          .split(path.delimiter)
          .some((d) => fs.existsSync(path.join(d, name)))
      ),
    ]);
    const toolPaths = [...new Set((process.env.PATH ?? '').split(path.delimiter))];
    const fingerprint = (head: string | null) =>
      hash(
        JSON.stringify([
          root,
          head,
          rangeBase,
          scope,
          ...(early ? [early.plan, early.readiness] : []),
          planning.plan,
          planning.readiness,
          env,
          tools,
          toolPaths,
          process.version,
          paths,
        ])
      );
    const parts = {
      plan: hash(
        JSON.stringify([
          scope,
          ...(early ? [early.plan, early.readiness] : []),
          planning.plan,
          planning.readiness,
        ])
      ),
      environment: hash(JSON.stringify(env)),
      tools: hash(JSON.stringify([tools, toolPaths, process.version])),
    };
    const revision = repo ? git(root, ['rev-parse', 'HEAD']).trim() : null;
    if (revision !== head) throw Error('Revision changed during verification.');
    const identity = fingerprint(revision);
    const previous = committed && fingerprint(committed.parent);
    return { identity, paths, previous, parts };
  };
  const before = entry();
  // The hook checks the index against its parent. The new HEAD has a different id
  // even though it contains that exact tree. Retain the association on cache hits too.
  const stagedRef = () =>
    committed ??
    (staged && (request.phase === 'ready' || request.phase.startsWith('ready-'))
      ? { parent: head, tree: git(root, ['write-tree']).trim() }
      : undefined);
  const last = readCache(key);
  // Keep at most two other successful environments, without their path maps.
  // A failed B must invalidate B only. Never reuse a result by environment alone.
  const records = [last, ...(Array.isArray(last?.others) ? last.others : [])].filter(
    (r) => r?.parts?.environment
  );
  const prior = records.find((r) => r.parts.environment === before.parts.environment);
  const others = records
    .filter((r) => r.parts.environment !== before.parts.environment)
    .slice(0, 2)
    .map(({ identity, previous, parts, stagedRef }) => ({ identity, previous, parts, stagedRef }));
  const save = (record: object) => {
    const tmp = key + '.' + randomUUID();
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, JSON.stringify(record), {
        mode: 0o600,
        flag: 'wx',
      });
      fs.renameSync(tmp, key);
    } catch (error) {
      console.error('[verify] Reuse unavailable:', (error as NodeJS.ErrnoException).code);
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* Cache directory is not writable. */
      }
    }
  };
  const remember = () => save({ ...before, stagedRef: stagedRef(), others });
  const revisionSensitive = [...planning.plan.steps, ...(early?.plan.steps ?? [])].some(
    (step) =>
      step.tags.includes('revision-sensitive') ||
      path.basename(step.command?.argv[0] ?? '') === 'git'
  );
  const justCommitted =
    !revisionSensitive &&
    committed &&
    prior?.stagedRef?.parent === committed.parent &&
    prior.stagedRef.tree === committed.tree &&
    (prior.identity === before.previous || prior.previous === before.previous);
  const reusable = Boolean(
    (prior?.identity === before.identity || justCommitted) && !signal.aborted
  );
  if (request.planOnly) {
    const result = await runVerifyCommand(root, request, {
      request: context,
      expectedPlan: planning.plan,
      stagedCandidate: staged,
      signal,
    });
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.stdout) {
      const report = JSON.parse(result.stdout);
      console.log(
        JSON.stringify(
          {
            ...report,
            ...(early ? { preflight: early.plan } : {}),
            incremental: {
              reusable,
              checksToRun: reusable
                ? 0
                : planning.plan.steps.length + (early?.plan.steps.length ?? 0),
            },
          },
          null,
          2
        )
      );
    }
    return result.exitCode;
  }
  if (reusable) {
    if (staged) remember();
    console.log('[verify] No changes. Reused successful local verification. 0 checks started.');
    return 0;
  }
  if (prior) {
    fs.rmSync(key, { force: true });
    if (others.length) save({ ...others[0], others: others.slice(1) });
  }
  const comparison = prior ?? last;
  const changed = comparison?.paths
    ? Object.keys({ ...comparison.paths, ...before.paths }).filter(
        (p) => before.paths[p] !== comparison.paths[p]
      )
    : [];
  console.log(
    '[verify] ' +
      (!comparison
        ? 'Initial verification'
        : changed.length
          ? JSON.stringify(changed.slice(0, 12))
          : 'Changed: ' +
            (Object.entries(before.parts)
              .filter(([k, value]) => comparison.parts?.[k] !== value)
              .map(([k]) => k)
              .join(', ') || 'revision or integration base'))
  );
  if (early) {
    const result = await runVerifyCommand(
      root,
      { ...request, phase: earlyPhase },
      {
        stagedCandidate: staged,
        signal,
        failFast: true,
        expectedPlan: early.plan,
        request: { scope },
      }
    );
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.exitCode !== 0 || signal.aborted) return result.exitCode || 1;
    if (before.identity !== entry().identity) throw Error('Inputs changed during preflight.');
  }
  const result = repo
    ? await runVerifyCommand(root, request, {
        stagedCandidate: staged,
        signal,
        failFast: true,
        expectedPlan: planning.plan,
        request: context,
      })
    : await checkDirectory(root, request.phase, signal, Object.keys(before.paths));
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.exitCode !== 0 || signal.aborted) return result.exitCode || 1;
  if (before.identity !== entry().identity) {
    console.error('[verify] Inputs changed during verification. Verify the new inputs.');
    return 1;
  }
  remember();
  return 0;
}
