// @file: Resolve test links for a developer without reading or reopening historical phase lists.
// @spec: CLI-VERIFY
// @consumers: verify/index
import fs from 'node:fs';
import path from 'node:path';
import { testLinks } from '../sdd-verify/test-impact.ts';
import { directoryInputs } from './incremental.ts';
/** @purpose Find recorded tests and distinguish suggestions from declared links.
 * @param root Project directory.
 * @param paths Exact source or test paths.
 * @returns A suggestion report, never a verification pass.
 */
export function related(root: string, paths: string[]) {
  if (!paths.length) throw Error('Provide one or more source paths');
  const files = new Map<string, string>();
  for (const file of directoryInputs(root, true)) {
    if (!file.match(/\.(?:swift|rs|[cm]?[jt]sx?|go|py|java|kt|md|sh|zsh|bash)$/)) continue;
    const full = path.join(root, file);
    if (!fs.lstatSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    files.set(file, file.includes('.task.') ? text : text.slice(0, 8192));
  }
  const names = new Map<string, string[]>();
  for (const name of files.keys()) {
    if (!/(^|\/)(Tests|tests)\//.test(name)) continue;
    const stem = path.basename(name, path.extname(name));
    names.set(stem, [...(names.get(stem) ?? []), name]);
  }
  const specIndex = new Map<string, string[]>();
  const owner = (text: string) =>
    text.match(/^(?:\s*\/\/|#)\s*@spec:\s*([\w.-]+)/m)?.[1] ??
    text.match(/<!--SECTION:SPEC_ID-->\s*([\w.-]+)/)?.[1];
  for (const [file, body] of files) {
    const id = owner(body);
    if (id) specIndex.set(id, [...(specIndex.get(id) ?? []), file]);
  }
  const links = testLinks(files, paths);
  return paths.map((file) => {
    const tests = new Map<string, string>();
    if (
      files.has(file) &&
      (/(^|\/)(Tests|tests)\//.test(file) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file))
    )
      tests.set(file, 'test file');
    const consumers = files.get(file)?.match(/^\s*(?:\/\/|#)\s*@consumers:\s*(.*)$/m)?.[1] ?? '';
    for (const consumer of consumers.split(',').map((s) => s.trim())) {
      const match = names.get(consumer);
      if (match?.length === 1) tests.set(match[0]!, 'unique @consumers name');
    }
    for (const link of links)
      if (link.source === file && !tests.has(link.test) && !link.via.startsWith('candidate '))
        tests.set(link.test, link.via);
    const id = owner(files.get(file) ?? '');
    const moduleFiles = id ? (specIndex.get(id) ?? []) : [];
    const scenarios = testLinks(files, [...tests.keys()])
      .filter((link) => link.source === link.test && link.ticket)
      .map(({ test, ticket, scenario }) => ({ test, ticket, scenario }));
    return {
      file,
      owner: id ?? null,
      specifications: moduleFiles.filter((f) => f.endsWith('.spec.md')),
      moduleCandidates: file.endsWith('.spec.md')
        ? moduleFiles.filter((f) => !f.endsWith('.md'))
        : undefined,
      scenarios,
      tests: [...tests].map(([test, via]) => ({ test, via })),
      next: tests.size
        ? 'Check scenario coverage; add only missing behaviour.'
        : 'No declared test found. Check the owning module and add a scenario if missing.',
    };
  });
}
