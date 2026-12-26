// @file: Input identity for a bounded pair of cache-disabled Swift observations in one Verify wave.
// @spec: CLI-VERIFY
// @consumers: local.executor, sdd-verify-wave

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlannedVerifyStep } from '../model/verify-step.type.ts';

function swiftScope(
  step: PlannedVerifyStep
): { tool: string; directory: string; config: string } | null {
  if (
    step.plugin !== 'anystack' ||
    step.executor !== 'local' ||
    step.effect !== 'observe' ||
    step.command === undefined ||
    step.command.env !== undefined ||
    step.writes !== undefined ||
    step.testStats?.protocol !== undefined ||
    step.needs.length ||
    step.invalidates?.length
  )
    return null;
  const argv = step.command.argv;
  const tool = argv[0];
  const config = argv.at(-2);
  if (!config || !tool) return null;
  const directory = path.posix.dirname(config);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(directory)) return null;
  const expected =
    tool === 'swiftformat'
      ? [
          'swiftformat',
          '--lint',
          '--cache',
          'ignore',
          '--config',
          directory + '/.swiftformat',
          directory,
        ]
      : [
          'swiftlint',
          'lint',
          '--no-cache',
          '--strict',
          '--quiet',
          '--config',
          directory + '/.swiftlint.yml',
          directory + '/Sources',
        ];
  if (JSON.stringify(expected) !== JSON.stringify(argv)) return null;
  return { tool, directory, config };
}

/**
 * @purpose Recognise direct Swift checks with explicit configuration and disabled caches.
 * @param step Planned local observation.
 * @returns Whether the command qualifies for further input validation.
 */
export function isSwiftObservation(step: PlannedVerifyStep): boolean {
  return swiftScope(step) !== null;
}

function installedSwiftTool(tool: string): string | null {
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(entry)) return null;
    const executable = path.join(entry, tool);
    try {
      fs.accessSync(executable, fs.constants.X_OK);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return null;
    }
    const actual = fs.realpathSync(executable);
    const prefix = actual.startsWith('/opt/homebrew/') ? '/opt/homebrew' : '/usr/local';
    const version = path.basename(path.dirname(path.dirname(actual)));
    if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
    return actual === path.join(prefix, 'Cellar', tool, version, 'bin', tool) ? actual : null;
  }
  return null;
}

/**
 * @purpose Bind a complete, bounded Swift tree, including ignored files, command and native tool.
 * @invariant Unknown tools, links, external config, oversized or unreadable inputs force normal execution.
 * @param root Canonical checkout.
 * @param step Exact planned local observation.
 * @returns Process-local input digest or null on any ambiguity.
 */
export function swiftObservationKey(root: string, step: PlannedVerifyStep): string | null {
  const profile = swiftScope(step);
  if (profile === null || step.command?.cwd !== root) return null;
  if (Object.keys(process.env).some((name) => name.startsWith('DYLD_') || name === 'LD_PRELOAD'))
    return null;
  try {
    const executable = installedSwiftTool(profile.tool);
    if (executable === null || fs.realpathSync(root) !== root) return null;
    for (const config of [
      '.swift-version',
      '.swiftformat',
      '.swiftlint.yml',
      '.swiftlint.yaml',
      '.swiftversion',
    ]) {
      if (fs.existsSync(path.join(root, config))) return null;
    }
    const hash = createHash('sha256');
    const add = (value: string | Buffer) =>
      hash.update(String(Buffer.byteLength(value)) + ':').update(value);
    add(
      JSON.stringify([
        root,
        step,
        executable,
        process.env.PATH,
        process.env.DEVELOPER_DIR,
        process.env.SDKROOT,
        process.env.TOOLCHAINS,
      ])
    );
    let count = 0;
    let bytes = 0;
    const visit = (name: string): void => {
      const file = path.resolve(root, name);
      const info = fs.lstatSync(file);
      if (++count > 12000 || info.isSymbolicLink()) throw new Error('Unbounded Swift input');
      add(JSON.stringify([name, info.mode, info.ino, info.ctimeMs, info.size]));
      if (info.isDirectory()) {
        for (const child of fs.readdirSync(file).sort()) visit(path.join(name, child));
        return;
      }
      bytes += info.size;
      if (!info.isFile() || bytes > 128 * 1024 * 1024) throw new Error('Unsupported Swift input');
      const content = fs.readFileSync(file);
      if (/\.(swiftformat|swiftlint\.ya?ml)$/.test(name)) {
        if (name !== profile.config && path.dirname(name) !== profile.directory)
          throw new Error('Nested Swift configuration');
        const lines = content
          .toString('utf8')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#'));
        for (const line of lines) {
          if (name.endsWith('.swiftformat')) {
            if (
              !/^--(?:swiftversion|indent|maxwidth|wraparguments|wrapparameters|wrapconditions|closingparen|commas|stripunusedargs|disable|exclude) [a-zA-Z0-9_.,/-]+$/.test(
                line
              ) ||
              /(?:^|[ ,])(?:\/|\.\.)/.test(line)
            )
              throw new Error('Unsupported SwiftFormat input');
          } else if (
            !/^(?:(?:disabled_rules|line_length|identifier_name|type_name):|(?:warning|error|min_length|max_length): [0-9]+|ignores_(?:comments|urls): (?:true|false)|- [a-z_]+|cache_path: [a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+)$/.test(
              line
            )
          )
            throw new Error('Unsupported SwiftLint input');
        }
      }
      add(content);
    };
    visit(executable);
    visit('gennady.yaml');
    visit(profile.directory);
    if (!fs.lstatSync(path.join(root, profile.config)).isFile()) return null;
    return hash.digest('hex');
  } catch {
    return null;
  }
}
