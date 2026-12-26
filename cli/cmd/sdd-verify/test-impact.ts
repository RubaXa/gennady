// @file: Explain local file deltas and test evidence across languages. Never grants Verify credit.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify-batch
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseTestCoverage } from '../../../shared/sdd/bdd-coverage.ts';
import { extractSection } from '../../../shared/sdd/section.ts';
import { withoutAttemptJournal } from '../../../shared/sdd/verify/sdd-attempt-journal.ts';

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
type Pair = { readonly task: string; readonly phase: string };
type Stamp = { meta: string; hash: string };
type Link = { source: string; test: string; via: string; scenario?: string; ticket?: string };
function tags(head: string, key: string) {
  return head
    .split('\n')
    .slice(0, 32)
    .flatMap((line) => {
      const i = line.indexOf('@' + key + ':');
      return i < 0
        ? []
        : line
            .slice(i + key.length + 2)
            .split(',')
            .map((x) => x.trim().replace(/^\.\//, ''));
    });
}

/** @purpose Join explicit @tests, @consumers and SDD test coverage paths without inferring ownership from directory names.
 * @param files Repo paths and bounded headers or complete ticket bodies.
 * @param changed Last-success delta.
 * @returns Direct and transitive links with their provenance, never a completeness claim.
 */
export function testLinks(files: Map<string, string>, changed: string[]): Link[] {
  const coverage = new Map<string, { ticket: string; scenario: string; probe: string[] }[]>();
  const edges = new Map<string, Map<string, string>>();
  function edge(a: string, b: string, reason: string) {
    if (!files.has(a) || !files.has(b)) return;
    const m = edges.get(a) ?? new Map<string, string>();
    m.set(b, reason);
    edges.set(a, m);
  }
  for (const [file, body] of files) {
    if (file.endsWith('.md')) {
      const section = extractSection(body, 'TEST_COVERAGE');
      if (section.status !== 'ok') continue;
      for (const row of parseTestCoverage(section.content)) {
        if (row.deferred) continue;
        const test = row.testFile.replace(/^\.\//, '');
        if (!files.has(test)) continue;
        const matches = coverage.get(test) ?? [];
        matches.push({
          ticket: file,
          scenario: row.scenario,
          probe: row.probeCommand?.split(/\s+/) ?? [],
        });
        coverage.set(test, matches);
        if (row.probeCommand)
          for (const arg of row.probeCommand.split(/\s+/)) edge(arg, test, 'TEST_COVERAGE');
      }
    } else {
      for (const test of tags(body, 'consumers')) edge(file, test, '@consumers');
      for (const source of tags(body, 'tests')) edge(source, file, '@tests');
    }
  }
  // Existing projects often declare module owners but no file-level edge. Only propose
  // tests with canonical coverage; never present the shared owner as a dependency proof.
  const byOwner = new Map<string, Set<string>>();
  const owners = (file: string) =>
    tags(files.get(file) ?? '', 'spec').filter((id) => /^[A-Z][A-Z0-9_-]*$/.test(id));
  for (const file of coverage.keys())
    for (const id of owners(file)) {
      const set = byOwner.get(id) ?? new Set<string>();
      set.add(file);
      byOwner.set(id, set);
    }
  const result: Link[] = [];
  for (const source of changed) {
    const first = result.length;
    const seen = new Set([source]);
    const queue = [{ file: source, via: '' }];
    for (const { file, via } of queue) {
      const rows = coverage.get(file);
      if (rows?.length)
        for (const { ticket, scenario, probe } of rows) {
          if (via === 'TEST_COVERAGE' && !probe.includes(source)) continue;
          result.push({ source, test: file, via: via || 'TEST_COVERAGE', ticket, scenario });
        }
      else if (via.endsWith('@tests')) result.push({ source, test: file, via });
      for (const [consumer, kind] of edges.get(file) ?? []) {
        if (!seen.has(consumer)) {
          seen.add(consumer);
          queue.push({ file: consumer, via: via ? via + ' → ' + kind : kind });
        }
      }
    }
    if (result.length === first)
      for (const id of owners(source))
        for (const test of byOwner.get(id) ?? []) {
          result.push({
            source,
            test,
            via: 'candidate @spec ' + id,
            ticket: coverage.get(test)![0]!.ticket,
          });
        }
  }
  return result;
}

/** @purpose Snapshot the batch's last successful local inputs for diagnostics only. Git status alone misses subsequent edits.
 * @param root Project root.
 * @param pairs Explicit selection.
 * @returns Delta, links and one atomic checkpoint writer. Missing state never authorizes skipping.
 */
export function inspectDelta(root: string, pairs: readonly Pair[]) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const store = path.join(
    git('rev-parse', '--absolute-git-dir').trim(),
    'gennady-impact-' + sha(JSON.stringify(pairs))
  );
  let old: Map<string, Stamp> | undefined;
  try {
    old = new Map(JSON.parse(fs.readFileSync(store, 'utf8')));
  } catch {
    /* first use */
  }
  const next = new Map<string, Stamp>();
  const names = new Set(
    git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)
  );
  for (const name of names) {
    const file = path.join(root, name);
    let st;
    try {
      st = fs.lstatSync(file, { bigint: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    if (!st.isFile() && !st.isSymbolicLink()) continue;
    const meta = [st.dev, st.ino, st.size, st.mode, st.mtimeNs, st.ctimeNs].join('/');
    const prev = old?.get(name);
    if (prev?.meta === meta) {
      next.set(name, prev);
      continue;
    }
    const data = st.isSymbolicLink() ? Buffer.from(fs.readlinkSync(file)) : fs.readFileSync(file);
    const bytes =
      name.includes('.task.') && name.endsWith('.md') ? withoutAttemptJournal(data) : data;
    next.set(name, { meta, hash: String(st.mode) + ':' + sha(bytes) });
  }
  const changed = old
    ? [...new Set([...old.keys(), ...next.keys()])]
        .filter((f) => old.get(f)?.hash !== next.get(f)?.hash)
        .sort()
    : [];
  const files = new Map<string, string>();
  if (changed.length)
    for (const file of next.keys()) {
      const f = path.join(root, file);
      if (fs.lstatSync(f).isSymbolicLink()) continue;
      if (file.includes('.task.') && file.endsWith('.md'))
        files.set(file, fs.readFileSync(f, 'utf8'));
      else if (!file.endsWith('.md')) {
        const fd = fs.openSync(f, 'r');
        try {
          const b = Buffer.alloc(4096);
          const n = fs.readSync(fd, b);
          if (!b.subarray(0, n).includes(0)) files.set(file, b.toString('utf8', 0, n));
        } finally {
          fs.closeSync(fd);
        }
      }
    }
  const links = testLinks(files, changed);
  return {
    baseline: !!old,
    changed,
    links,
    save() {
      const tmp = store + '-' + randomUUID();
      fs.writeFileSync(tmp, JSON.stringify([...next]), { flag: 'wx', mode: 0o600 });
      try {
        fs.renameSync(tmp, store);
      } catch (e) {
        fs.unlinkSync(tmp);
        throw e;
      }
    },
  };
}

/** @purpose Plan targeted tests before Verify without executing commands, amending tickets or accepting a phase.
 * @param root Repository root.
 * @param pairs Explicit selection matching the last batch.
 * @returns Machine-readable evidence and targets.
 */
export function testImpactPlan(root: string, pairs: readonly Pair[]) {
  const delta = inspectDelta(root, pairs);
  const tests = [...new Set(delta.links.map((l) => l.test))].sort();
  const unlinked = delta.changed.filter(
    (f) => !delta.links.some((l) => l.source === f && !l.via.startsWith('candidate '))
  );
  const reason = !delta.baseline
    ? 'Нет успешной базы для этого пакета. Нужна проверка.'
    : !delta.changed.length
      ? 'Изменений файлов нет. Повтор предметных тестов не нужен при тех же инструментах и окружении.'
      : unlinked.length
        ? 'Есть файлы без доказанных связей. Расширьте проверку.'
        : 'Сначала запустите связанные тесты. Итоговый Verify обязателен.';
  return {
    schema: 'gennady.test-impact.v1',
    reason,
    baseline: delta.baseline,
    changed: delta.changed,
    tests,
    unlinked,
    links: delta.links,
    complete: false,
    grantsPass: false,
  };
}
