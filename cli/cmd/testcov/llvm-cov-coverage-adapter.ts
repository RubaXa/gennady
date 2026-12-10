// @file: LCOV adapter for Rust/Cargo coverage produced by `cargo llvm-cov`.
// @spec: CLI-TESTCOV
// @consumers: coverage-adapter-registry.ts

import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { basename, delimiter, extname, join, posix, relative, resolve } from 'node:path';
import type {
  CoverageAdapter,
  CoverageFileDetail,
  CoverageLineDetail,
  CoverageMetrics,
  CoveragePathResolution,
  CoverageReport,
} from './coverage-adapter.types.ts';
import { CoverageTraversalError, readCoverageDirectory } from './coverage-traversal.ts';

/**
 * @purpose Adapter-owned repo-relative report file.
 * @invariant Lives directly under `target/` because cargo-llvm-cov creates no parent directory for
 *   `--output-path`; testcov materialises the adapter-owned writable tree before spawning.
 */
const REPORT_RELATIVE = 'target/llvm-cov.lcov';

/** @purpose Adapter-owned optional runner-results path; llvm-cov exposes no per-source test counts. */
const TEST_RESULTS_RELATIVE = 'target/llvm-cov-test-results.json';

/** @purpose Generated trees the adapter permits during its producer invocation. */
const WRITABLE_DIRECTORIES = ['target'] as const;

/** Directories a Rust production-source walk never descends into. */
const SKIP_DIRECTORIES = new Set([
  'target',
  '.git',
  '.cargo',
  'node_modules',
  'vendor',
  'dist',
  'build',
  '.claude',
  '.github',
]);

/** @purpose One normalized branch arm parsed from an LCOV `BRDA:` record. */
type LcovBranch = {
  /** One-based source line the arm belongs to. */
  readonly line: number;
  /** Execution count; `-` in the LCOV payload means the block was never entered. */
  readonly taken: number;
};

/** @purpose One function parsed from LCOV `FN:` / `FNDA:` records. */
type LcovFunction = {
  /** Function name as emitted by llvm-cov (Rust names are mangled). */
  readonly name: string;
  /** One-based declaration line. */
  readonly line: number;
  /** Execution count; -1 marks an unmatched `FN:` awaiting its `FNDA:`. */
  hits: number;
};

/** @purpose One `SF:` record with native line/branch/function evidence. */
type LcovRecord = {
  /** Native source path exactly as reported. */
  readonly path: string;
  /** Line number (string key) to execution count. */
  readonly lines: Record<string, number>;
  /** Branch arms in report order. */
  readonly branches: LcovBranch[];
  /** Function declarations with resolved hit counts. */
  readonly functions: LcovFunction[];
  /** LCOV per-file summary counters, used only when `DA:`/`BRDA:`/`FN:` are absent. */
  readonly summary: {
    lf?: number;
    lh?: number;
    brf?: number;
    brh?: number;
    fnf?: number;
    fnh?: number;
  };
};

type LcovSummaryKey = 'lf' | 'lh' | 'brf' | 'brh' | 'fnf' | 'fnh';

function normalizeCoveragePath(value: string): string {
  return posix.normalize(value.replaceAll('\\', '/')).replace(/\/$/, '');
}

/** @purpose Recognize integration/benchmark/example sources that are not production coverage. */
function isTestSource(value: string): boolean {
  const normalized = normalizeCoveragePath(value);
  return (
    /(^|\/)(?:tests|benches|examples)\//.test(normalized) || /(?:^|\/)tests?\.rs$/.test(normalized)
  );
}

/**
 * @purpose Recognize one production Rust source.
 * @invariant `build.rs` is a Cargo build script, not crate runtime source: Cargo runs it on the
 *   host while llvm-cov instruments only test binaries, so it never has LCOV evidence.
 */
function isProductionSource(value: string): boolean {
  return extname(value) === '.rs' && basename(value) !== 'build.rs' && !isTestSource(value);
}

/** @purpose Enumerate Rust production files under an exact target with fail-closed traversal. */
function collectProductionFiles(target: string): string[] {
  let isDirectory: boolean;
  try {
    isDirectory = lstatSync(target).isDirectory();
  } catch (cause) {
    throw new CoverageTraversalError(
      `cannot inspect ${target}: ${(cause as NodeJS.ErrnoException).code ?? 'I/O error'}`
    );
  }
  if (!isDirectory) return isProductionSource(target) ? [target] : [];

  const files: string[] = [];
  const directories = [target];
  while (directories.length > 0) {
    const directory = directories.pop()!;
    for (const entry of readCoverageDirectory(directory)) {
      const candidate = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) directories.push(candidate);
      } else if (isProductionSource(candidate)) {
        files.push(candidate);
      }
    }
  }
  return files.sort();
}

/** @purpose Parse one LCOV numeric counter, clamping absurd magnitudes to a safe integer. */
function parseCounter(lineNumber: number, text: string, raw: string, expected: string): number {
  if (!/^\d+$/.test(raw)) throw malformedLcov(lineNumber, text, expected);
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : Number.MAX_SAFE_INTEGER;
}

/** @purpose Reject one malformed LCOV counter instead of silently dropping coverage evidence. */
function malformedLcov(lineNumber: number, text: string, expected: string): Error {
  return new Error(`LCOV report line ${lineNumber} is malformed: "${text}" (expected ${expected})`);
}

/** @purpose Build one metrics bucket from native line/branch/function evidence. */
function recordMetrics(record: LcovRecord): CoverageMetrics {
  const lineHits = Object.values(record.lines);
  const sT = lineHits.length > 0 ? lineHits.length : (record.summary.lf ?? 0);
  const sH =
    lineHits.length > 0
      ? lineHits.filter((hits) => hits > 0).length
      : Math.min(record.summary.lh ?? 0, sT);
  const bT = record.branches.length > 0 ? record.branches.length : (record.summary.brf ?? 0);
  const bH =
    record.branches.length > 0
      ? record.branches.filter((branch) => branch.taken > 0).length
      : Math.min(record.summary.brh ?? 0, bT);
  const fT = record.functions.length > 0 ? record.functions.length : (record.summary.fnf ?? 0);
  const fH =
    record.functions.length > 0
      ? record.functions.filter((fn) => fn.hits > 0).length
      : Math.min(record.summary.fnh ?? 0, fT);
  return { sT, sH, bT, bH, fT, fH };
}

/**
 * @purpose Parse one LCOV document into native entries plus common coverage metrics.
 * @invariant Empty reports, duplicate source identities and malformed counters are typed errors; a
 *   missing `end_of_record` terminator is tolerated by closing the record at EOF or the next `SF:`.
 * @param content Raw LCOV bytes.
 * @returns Native `SF` entries keyed by the unmodified report path.
 */
function parseLcovReport(content: string): CoverageReport {
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('LCOV report is empty');
  }
  const entries: Record<string, unknown> = {};
  const metrics: Record<string, CoverageMetrics> = {};
  const normalizedKeys = new Set<string>();
  let current: LcovRecord | null = null;
  let lineNumber = 0;

  const finalize = (): void => {
    if (current === null) return;
    const normalized = normalizeCoveragePath(current.path);
    if (current.path.length === 0) throw new Error('LCOV report has an SF: record with no path');
    if (normalizedKeys.has(normalized)) {
      throw new Error(`LCOV report names source '${current.path}' more than once`);
    }
    normalizedKeys.add(normalized);
    // An FN without a matching FNDA has no execution evidence; count it as not executed instead of
    // leaking the -1 sentinel into normalized metrics/detail.
    for (const fn of current.functions) if (fn.hits === -1) fn.hits = 0;
    metrics[current.path] = recordMetrics(current);
    entries[current.path] = current;
    current = null;
  };

  for (const rawLine of content.split(/\r\n|\r|\n/)) {
    lineNumber++;
    const line = lineNumber === 1 ? rawLine.replace(/^\uFEFF/, '') : rawLine;
    if (line.trim().length === 0) continue;
    if (line === 'end_of_record') {
      finalize();
      continue;
    }
    if (line.startsWith('TN:')) continue;
    if (line.startsWith('SF:')) {
      finalize();
      current = {
        path: line.slice(3),
        lines: {},
        branches: [],
        functions: [],
        summary: {},
      };
      continue;
    }
    const summaryMatch = /^(LF|LH|BRF|BRH|FNF|FNH):(\d+)$/.exec(line);
    if (summaryMatch) {
      if (current === null) throw malformedLcov(lineNumber, line, 'a preceding SF: record');
      const key = summaryMatch[1]!.toLowerCase() as LcovSummaryKey;
      current.summary[key] = parseCounter(
        lineNumber,
        line,
        summaryMatch[2]!,
        `${summaryMatch[1]}:<count>`
      );
      continue;
    }
    if (line.startsWith('DA:')) {
      if (current === null) throw malformedLcov(lineNumber, line, 'a preceding SF: record');
      const match = /^DA:(\d+),(\d+)(?:,.*)?$/.exec(line);
      if (!match) throw malformedLcov(lineNumber, line, 'DA:<line>,<hit-count>');
      const sourceLine = parseCounter(lineNumber, line, match[1]!, 'DA:<line>,<hit-count>');
      const hits = parseCounter(lineNumber, line, match[2]!, 'DA:<line>,<hit-count>');
      const existing = current.lines[String(sourceLine)] ?? 0;
      current.lines[String(sourceLine)] = Math.max(existing, hits);
      continue;
    }
    if (line.startsWith('BRDA:')) {
      if (current === null) throw malformedLcov(lineNumber, line, 'a preceding SF: record');
      const match = /^BRDA:(\d+),(-?\d+),(-?\d+),(.*)$/.exec(line);
      if (!match) {
        throw malformedLcov(lineNumber, line, 'BRDA:<line>,<block>,<branch>,<taken|->');
      }
      const rawTaken = match[4]!;
      if (rawTaken !== '' && rawTaken !== '-' && !/^\d+$/.test(rawTaken)) {
        throw malformedLcov(lineNumber, line, 'BRDA:<line>,<block>,<branch>,<taken|->');
      }
      // LCOV writes an empty or `-` taken field for a block the run never entered: uncovered arm.
      const taken =
        rawTaken === '' || rawTaken === '-'
          ? 0
          : parseCounter(lineNumber, line, rawTaken, 'branch taken count');
      current.branches.push({
        line: parseCounter(lineNumber, line, match[1]!, 'BRDA line number'),
        taken,
      });
      continue;
    }
    if (line.startsWith('FN:')) {
      if (current === null) throw malformedLcov(lineNumber, line, 'a preceding SF: record');
      const match = /^FN:(\d+),(.+)$/.exec(line);
      if (!match) throw malformedLcov(lineNumber, line, 'FN:<line>,<name>');
      current.functions.push({
        line: parseCounter(lineNumber, line, match[1]!, 'FN line number'),
        name: match[2]!,
        hits: -1,
      });
      continue;
    }
    if (line.startsWith('FNDA:')) {
      if (current === null) throw malformedLcov(lineNumber, line, 'a preceding SF: record');
      const match = /^FNDA:(\d+),(.+)$/.exec(line);
      if (!match) throw malformedLcov(lineNumber, line, 'FNDA:<hit-count>,<name>');
      const hits = parseCounter(lineNumber, line, match[1]!, 'FNDA:<hit-count>,<name>');
      const name = match[2]!;
      const target = current.functions.find((fn) => fn.name === name && fn.hits === -1);
      if (!target) {
        throw new Error(
          `LCOV report line ${lineNumber} carries FNDA for function "${name}" without a matching FN record`
        );
      }
      target.hits = hits;
      continue;
    }
    // Unknown extension records are ignored; only malformed known counters fail closed.
  }
  finalize();
  if (Object.keys(metrics).length === 0) {
    throw new Error('LCOV report contains no SF: source records');
  }
  return { entries, metrics };
}

/** @purpose Build one normalized line detail with native branch/function annotations. */
function fileDetail(
  sourcePath: string,
  sourceContent: string,
  reportEntry: unknown
): { kind: 'supported'; value: CoverageFileDetail } {
  const entry = reportEntry as LcovRecord;
  const lines: CoverageLineDetail[] = sourceContent.split('\n').map((text, index) => ({
    num: index + 1,
    text,
    sT: 0,
    sH: 0,
    bT: 0,
    bH: 0,
    fT: 0,
    fH: 0,
  }));
  const lineAt = (line: number): CoverageLineDetail | undefined => lines[line - 1];

  for (const [lineKey, hits] of Object.entries(entry.lines)) {
    const detail = lineAt(Number(lineKey));
    if (!detail) continue;
    detail.sT = 1;
    detail.sH = hits > 0 ? 1 : 0;
  }

  const branchTotals = new Map<number, { total: number; hit: number }>();
  for (const branch of entry.branches) {
    const totals = branchTotals.get(branch.line) ?? { total: 0, hit: 0 };
    totals.total++;
    if (branch.taken > 0) totals.hit++;
    branchTotals.set(branch.line, totals);
  }
  for (const [line, totals] of branchTotals) {
    const detail = lineAt(line);
    if (!detail) continue;
    detail.bT = totals.total;
    detail.bH = totals.hit;
    if (totals.hit < totals.total && !detail.note) {
      detail.note = `← branch ${totals.hit === 0 ? 'not taken' : `${totals.hit}/${totals.total} taken`}`;
    }
  }

  for (const fn of entry.functions) {
    const detail = lineAt(fn.line);
    if (!detail) continue;
    const hits = Math.max(fn.hits, 0);
    detail.fT++;
    if (hits > 0) detail.fH++;
    if (hits === 0 && !detail.note) {
      const mangled = /^_R|^\$/.test(fn.name);
      detail.note = mangled ? '← function never called' : `← ${fn.name}() never called`;
    }
  }

  const totals = lines.reduce<CoverageMetrics>(
    (total, line) => ({
      sT: total.sT + line.sT,
      sH: total.sH + line.sH,
      bT: total.bT + line.bT,
      bH: total.bH + line.bH,
      fT: total.fT + line.fT,
      fH: total.fH + line.fH,
    }),
    { sT: 0, sH: 0, bT: 0, bH: 0, fT: 0, fH: 0 }
  );
  return { kind: 'supported', value: { path: sourcePath, lines, ...totals } };
}

/** @purpose Map a source to exactly one native report identity; basename alone is never enough. */
function resolveSource(
  root: string,
  report: CoverageReport,
  sourcePath: string
): CoveragePathResolution {
  const normalizedKeys = Object.keys(report.metrics).map((key) => ({
    key,
    normalized: normalizeCoveragePath(key),
  }));
  const absolute = normalizeCoveragePath(resolve(root, sourcePath));
  const repoRelative = normalizeCoveragePath(relative(root, sourcePath));
  const exact = normalizedKeys.filter(
    ({ normalized }) => normalized === absolute || normalized === repoRelative
  );
  if (exact.length === 1) return { kind: 'found', key: exact[0]!.key };
  if (exact.length > 1) return { kind: 'ambiguous', keys: exact.map(({ key }) => key) };

  // Root-level suffix matching would be basename-only and could attribute another file's coverage.
  if (!repoRelative.includes('/')) return { kind: 'missing' };
  const suffix = `/${repoRelative}`;
  const relocated = normalizedKeys.filter(({ normalized }) => normalized.endsWith(suffix));
  if (relocated.length === 1) return { kind: 'found', key: relocated[0]!.key };
  if (relocated.length > 1) {
    return { kind: 'ambiguous', keys: relocated.map(({ key }) => key) };
  }
  return { kind: 'missing' };
}

/** @purpose Resolve one executable by scanning PATH without spawning `which` or the tool. */
function resolveExecutable(names: readonly string[]): string | null {
  for (const entry of (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(entry, name);
      try {
        accessSync(candidate, constants.X_OK);
        // rustup installs `cargo` as a symlink to the real toolchain binary; PATH resolution must
        // follow it, unlike the artifact boundary which rejects symlinked repository components.
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        continue;
      }
    }
  }
  return null;
}

/** @purpose Resolve the Cargo executable without a shell; Windows `.cmd` shims are rejected. */
function resolveCargoCommand(): { ok: true; command: string } | { ok: false; detail: string } {
  const resolved = resolveExecutable(process.platform === 'win32' ? ['cargo.exe'] : ['cargo']);
  if (resolved !== null) return { ok: true, command: resolved };
  if (process.platform === 'win32' && resolveExecutable(['cargo.cmd']) !== null) {
    return {
      ok: false,
      detail:
        'only cargo.cmd was found; testcov spawns producers argv-safe without a shell, so a real cargo.exe is required',
    };
  }
  return { ok: false, detail: 'cargo was not found in PATH' };
}

/** @purpose Probe one resolved cargo command without mutating the project. */
function probeCargo(
  command: string,
  root: string,
  args: string[]
): { ok: true } | { ok: false; detail: string } {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  });
  if (result.error) return { ok: false, detail: result.error.message };
  if ((result.status ?? 1) !== 0) {
    const stderr = (result.stderr ?? '').trim().split(/\r?\n/)[0] ?? '';
    return {
      ok: false,
      detail: stderr.length > 0 ? stderr : `exited with status ${result.status ?? 'unknown'}`,
    };
  }
  return { ok: true };
}

/** @purpose Detect a committed lockfile; `--locked` must never create or rewrite Cargo.lock. */
function hasCargoLock(root: string): boolean {
  try {
    return lstatSync(join(root, 'Cargo.lock')).isFile();
  } catch {
    return false;
  }
}

/**
 * @purpose Read the root Cargo manifest without guessing a workspace above the project root.
 * @invariant A readable `Cargo.toml` is all the adapter requires; the manifest body stays Cargo's
 *   concern and is never re-implemented here.
 * @param root Exact project root.
 * @returns Manifest text, or null when the root manifest is missing/unreadable/not a file.
 */
function readCargoManifest(root: string): string | null {
  const manifest = join(root, 'Cargo.toml');
  try {
    if (!lstatSync(manifest).isFile()) return null;
    return readFileSync(manifest, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * @purpose LCOV/Cargo implementation of the complete Rust coverage boundary.
 * @invariant Producer, artifact, source identity and report schema stay inside this adapter; the
 *   shared testcov orchestration never inspects LCOV records.
 */
export const llvmCovCoverageAdapter: CoverageAdapter = {
  id: 'llvm-cov-rust',
  stackId: 'rust',
  platform: 'Rust / Cargo',
  reportFormat: 'LCOV (cargo llvm-cov)',
  detect(root) {
    const evidence = [
      existsSync(join(root, 'Cargo.toml')) ? 'Cargo.toml' : '',
      existsSync(join(root, 'Cargo.lock')) ? 'Cargo.lock' : '',
    ].filter(Boolean);
    return { matched: evidence.includes('Cargo.toml'), evidence };
  },
  artifacts() {
    return {
      report: REPORT_RELATIVE,
      testResults: TEST_RESULTS_RELATIVE,
      writableDirectories: WRITABLE_DIRECTORIES,
    };
  },
  producerCapability(root) {
    if (readCargoManifest(root) === null) {
      return {
        kind: 'unsupported',
        code: 'NO_CARGO_MANIFEST',
        scope: 'project',
        message: 'Cargo.toml not found or unreadable at the project root',
        expect: `readable Cargo.toml at ${root}`,
        fix: 'Run testcov from the Cargo workspace root (the directory that holds the root Cargo.toml)',
      };
    }
    const cargo = resolveCargoCommand();
    if (!cargo.ok) {
      if (process.platform === 'win32' && cargo.detail.includes('cargo.cmd')) {
        return {
          kind: 'unsupported',
          code: 'RUST_COVERAGE_WINDOWS_CMD_UNSUPPORTED',
          scope: 'environment',
          message: cargo.detail,
          expect: 'a real cargo.exe (rustup toolchain) resolvable through PATH',
          fix: 'Install the Rust toolchain with rustup so PATH carries cargo.exe, then retry; testcov never runs .cmd shims through a shell',
        };
      }
      return {
        kind: 'unsupported',
        code: 'RUST_TOOLCHAIN_MISSING',
        scope: 'environment',
        message: `cargo is not runnable: ${cargo.detail}`,
        expect: '`cargo --version` succeeds in this project with a complete Rust toolchain',
        fix: 'Install Rust with rustup (https://rustup.rs) and make `cargo --version` succeed, then retry',
      };
    }
    const toolchain = probeCargo(cargo.command, root, ['--version']);
    if (!toolchain.ok) {
      return {
        kind: 'unsupported',
        code: 'RUST_TOOLCHAIN_MISSING',
        scope: 'environment',
        message: `cargo is not runnable: ${toolchain.detail}`,
        expect: '`cargo --version` succeeds in this project with a complete Rust toolchain',
        fix: 'Install Rust with rustup (https://rustup.rs) and make `cargo --version` succeed, then retry',
      };
    }
    const llvmCov = probeCargo(cargo.command, root, ['llvm-cov', '--version']);
    if (!llvmCov.ok) {
      return {
        kind: 'unsupported',
        code: 'LLVM_COV_TOOL_MISSING',
        scope: 'environment',
        message: `cargo-llvm-cov is not runnable: ${llvmCov.detail}`,
        expect:
          '`cargo llvm-cov --version` succeeds (cargo-llvm-cov + llvm-tools-preview installed)',
        fix: 'Install the coverage tools: `cargo install cargo-llvm-cov` and `rustup component add llvm-tools-preview`',
      };
    }
    // `--locked` keeps cargo from creating/rewriting Cargo.lock outside the adapter-owned target/;
    // a missing lockfile is therefore a project precondition, not something testcov may write.
    if (!hasCargoLock(root)) {
      return {
        kind: 'unsupported',
        code: 'CARGO_LOCK_MISSING',
        scope: 'project',
        message:
          'Cargo.lock not found at the project root; a locked coverage run would have to write it',
        expect: `committed Cargo.lock at ${root} (testcov runs cargo with --locked and never writes the lockfile)`,
        fix: 'Generate and commit the lockfile once: `cargo generate-lockfile`, then retry testcov',
      };
    }
    return {
      kind: 'available',
      producers: [
        {
          name: 'cargo-llvm-cov',
          invocation: (_testResultsFile: string) => ({
            command: cargo.command,
            args: [
              'llvm-cov',
              '--locked',
              '--workspace',
              '--lcov',
              '--output-path',
              resolve(root, REPORT_RELATIVE),
            ],
          }),
        },
      ],
    };
  },
  gateSourcePolicy: () => 'report-known',
  isProductionSource,
  isTestSource,
  shouldSkipDirectory: (name) => SKIP_DIRECTORIES.has(name),
  collectProductionFiles,
  parseReport: parseLcovReport,
  fileDetail,
  parseTestResults() {
    return {
      kind: 'unsupported',
      code: 'ERR_LLVM_COV_TEST_RESULTS_UNSUPPORTED',
      message:
        'the cargo llvm-cov LCOV report carries no per-source test counts; coverage remains available',
    };
  },
  resolveSource,
  staleSources(reportMtimeMs, sourcePaths) {
    return sourcePaths.filter((source) => statSync(source).mtimeMs > reportMtimeMs);
  },
};
