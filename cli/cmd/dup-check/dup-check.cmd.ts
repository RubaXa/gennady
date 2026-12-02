// @file: dup-check command — jscpd copy/paste scan + SLOC-growth heuristic for an MR's changed files.
// @consumers: agent-inbox logic track (code-interrogation.directive.xml)

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// #region START_HEURISTIC_CONSTANTS — operator-agreed thresholds (volume justification v1)
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|svelte|vue)$/;
const CONTROL_FLOW =
  /\b(?:if|else|switch|case|for|while|try|catch)\b|&&|\|\||\?\?|\?\.|\?\s*[^:]+:/;
const RATIO_THRESHOLD = 0.1;
const NET_SLOC_THRESHOLD = 30;
const NEW_FILE_SLOC_THRESHOLD = 30;
const JSCPD_MIN_TOKENS = 40;
const JSCPD_MIN_LINES = 5;
// #endregion END_HEURISTIC_CONSTANTS

/** @purpose One duplicated fragment reported by jscpd, reduced to line/token size. */
type FileDup = {
  /** @purpose Duplicated lines in this fragment. */
  lines: number;
  /** @purpose Duplicated tokens in this fragment. */
  tokens: number;
  /** @purpose The other side of the clone (path + line range). */
  other: { path: string; start: number; end: number };
};

/** @purpose Per-file duplication + SLOC-growth metrics consumed by the logic track. */
export type FileMetrics = {
  /** @purpose Path relative to the worktree root. */
  path: string;
  /** @purpose git status letter: A/M/D/R. */
  status: string;
  /** @purpose SLOC at the base commit (non-blank, non-comment). */
  preSloc: number;
  /** @purpose SLOC at HEAD (non-blank, non-comment). */
  postSloc: number;
  /** @purpose Net SLOC growth (postSloc - preSloc). */
  netSloc: number;
  /** @purpose Net growth relative to preSloc (0 when preSloc is 0). */
  ratio: number;
  /** @purpose New control-flow constructs added in the diff. */
  controlFlowAdded: number;
  /** @purpose Whether this file must carry a graph-linked volume justification. */
  volumeJustificationRequired: boolean;
  /** @purpose Clones overlapping added lines — introduced by this MR. */
  newDuplicates: FileDup[];
  /** @purpose Clones that predate the MR — reported as tech debt, never a blocker. */
  existingDuplicates: FileDup[];
};

/** @purpose Result envelope of the dup-check command. */
export type DupCheckResult =
  | {
      ok: true;
      base: string;
      head: string;
      files: FileMetrics[];
      summary: {
        files: number;
        volumeJustificationRequired: boolean;
        newDuplicates: number;
        existingDuplicates: number;
      };
    }
  | { ok: false; error: string; detail?: string };

/** @purpose Minimal line range [start, end] (1-based, inclusive) in the HEAD file. */
type LineRange = { start: number; end: number };

/**
 * @purpose Count source lines of code: non-blank lines outside `//` and block comments.
 * @param text File content (may be empty).
 * @returns SLOC count.
 */
function countSloc(text: string): number {
  let inBlock = false;
  let count = 0;
  for (const raw of text.split('\n')) {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) continue;
      line = line.slice(end + 2);
      inBlock = false;
    }
    let open = line.indexOf('/*');
    while (open !== -1) {
      const close = line.indexOf('*/', open + 2);
      if (close === -1) {
        line = line.slice(0, open);
        inBlock = true;
        break;
      }
      line = line.slice(0, open) + line.slice(close + 2);
      open = line.indexOf('/*');
    }
    const code = line.replace(/\/\/.*$/, '').trim();
    if (code.length > 0) count++;
  }
  return count;
}

/**
 * @purpose Run git and return trimmed stdout; throws on non-zero exit.
 * @param cwd Worktree directory.
 * @param args git arguments.
 * @returns Trimmed stdout.
 */
function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

/**
 * @purpose List changed files (A/M/D/R) between base and HEAD.
 * @param cwd Worktree directory.
 * @param base Base commit SHA.
 * @returns Path/status pairs.
 */
function changedFiles(cwd: string, base: string): { path: string; status: string }[] {
  const out = git(cwd, ['diff', '--name-status', '--diff-filter=ACMRD', `${base}..HEAD`]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split('\t');
      return { path: rest[rest.length - 1] ?? '', status: status[0] ?? 'M' };
    })
    .filter((f) => f.path.length > 0);
}

/**
 * @purpose Extract added-line ranges from a zero-context diff of one file.
 * @param cwd Worktree directory.
 * @param base Base commit SHA.
 * @param file Path relative to the worktree root.
 * @returns Added ranges in the HEAD file.
 */
function addedRanges(cwd: string, base: string, file: string): LineRange[] {
  const diff = git(cwd, ['diff', '-U0', `${base}..HEAD`, '--', file]);
  const ranges: LineRange[] = [];
  for (const line of diff.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count > 0) ranges.push({ start, end: start + count - 1 });
  }
  return ranges;
}

/**
 * @purpose Count new control-flow constructs in a file's added lines.
 * @param cwd Worktree directory.
 * @param base Base commit SHA.
 * @param file Path relative to the worktree root.
 * @returns Number of added lines that introduce control flow.
 */
function addedControlFlow(cwd: string, base: string, file: string): number {
  const diff = git(cwd, ['diff', '-U0', `${base}..HEAD`, '--', file]);
  let count = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++') && CONTROL_FLOW.test(line.slice(1)))
      count++;
  }
  return count;
}

/**
 * @purpose Read a file's content at the base commit.
 * @param cwd Worktree directory.
 * @param base Base commit SHA.
 * @param file Path relative to the worktree root.
 * @returns File content, or null when the file did not exist at base.
 */
function contentAtBase(cwd: string, base: string, file: string): string | null {
  try {
    return execFileSync('git', ['-C', cwd, 'show', `${base}:${file}`], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch {
    return null;
  }
}

/** @purpose One raw jscpd duplicate, reduced to what the wrapper reads. */
type RawClone = {
  lines: number;
  tokens: number;
  firstFile: { name: string; start: number; end: number };
  secondFile: { name: string; start: number; end: number };
};

/**
 * @purpose Locate the bundled jscpd binary relative to this command's package root.
 * @returns Absolute binary path, or null when jscpd is not installed.
 */
function jscpdBinary(): string | null {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const bin = join(root, 'node_modules', '.bin', 'jscpd');
  return existsSync(bin) ? bin : null;
}

/**
 * @purpose Run jscpd over the worktree and return its raw clones.
 * @param cwd Worktree directory.
 * @returns Raw clones (empty when jscpd found nothing).
 */
function runJscpd(cwd: string): RawClone[] {
  const bin = jscpdBinary();
  if (!bin) throw new Error('JSCPD_MISSING');
  const outDir = mkdtempSync(join(tmpdir(), 'gennady-jscpd-'));
  try {
    execFileSync(
      bin,
      [
        '--pattern',
        '**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts,svelte,vue}',
        '--reporters',
        'json',
        '--output',
        outDir,
        '--silent',
        '--min-tokens',
        String(JSCPD_MIN_TOKENS),
        '--min-lines',
        String(JSCPD_MIN_LINES),
        '--ignore',
        '**/node_modules/**,**/dist/**,**/build/**,**/coverage/**,**/.git/**',
        '--threshold',
        '100',
        cwd,
      ],
      { cwd, encoding: 'utf8', stdio: 'pipe' }
    );
    const reportPath = join(outDir, 'jscpd-report.json');
    if (!existsSync(reportPath)) return [];
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { duplicates?: RawClone[] };
    return Array.isArray(report.duplicates) ? report.duplicates : [];
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

/**
 * @purpose Normalize a jscpd path to worktree-relative with forward slashes.
 * @param name Path as reported by jscpd.
 * @returns Normalized path.
 */
function normalizePath(name: string): string {
  return name.replaceAll('\\', '/').replace(/^\.\//, '');
}

/**
 * @purpose Test whether a line range overlaps any added range.
 * @param range Clone range in the HEAD file.
 * @param added Added ranges in the HEAD file.
 * @returns true when the clone touches at least one added line.
 */
function overlapsAdded(range: LineRange, added: LineRange[]): boolean {
  return added.some((r) => range.start <= r.end && r.start <= range.end);
}

/**
 * @purpose Compute duplicates + SLOC-growth metrics for an MR's changed files.
 * @param worktree Worktree directory checked out at HEAD.
 * @param base Base commit SHA the MR is diffed against.
 * @param [onlyFiles] Restrict to these paths; default is every changed code file.
 * @returns Per-file metrics, with duplicates split into new vs existing.
 */
export function checkDuplicates(
  worktree: string,
  base: string,
  onlyFiles?: string[]
): DupCheckResult {
  let head: string;
  let changes: { path: string; status: string }[];
  let clones: RawClone[];
  try {
    head = git(worktree, ['rev-parse', 'HEAD']);
    changes = changedFiles(worktree, base).filter((f) => CODE_EXT.test(f.path));
    if (onlyFiles && onlyFiles.length > 0) {
      const keep = new Set(onlyFiles);
      changes = changes.filter((f) => keep.has(f.path));
    }
    clones = runJscpd(worktree);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return {
      ok: false,
      error: message === 'JSCPD_MISSING' ? 'JSCPD_MISSING' : 'DUP_CHECK',
      detail: message,
    };
  }

  const changedSet = new Set(changes.map((c) => c.path));
  const files: FileMetrics[] = [];

  for (const change of changes) {
    const pre = contentAtBase(worktree, base, change.path) ?? '';
    const postPath = join(worktree, change.path);
    const post = existsSync(postPath) ? readFileSync(postPath, 'utf8') : '';
    const preSloc = countSloc(pre);
    const postSloc = countSloc(post);
    const netSloc = postSloc - preSloc;
    const ratio = preSloc > 0 ? netSloc / preSloc : postSloc > 0 ? 1 : 0;
    const controlFlowAdded =
      change.status === 'D' ? 0 : addedControlFlow(worktree, base, change.path);
    const added = change.status === 'D' ? [] : addedRanges(worktree, base, change.path);

    const newDuplicates: FileDup[] = [];
    const existingDuplicates: FileDup[] = [];
    for (const clone of clones) {
      const first = normalizePath(clone.firstFile.name);
      const second = normalizePath(clone.secondFile.name);
      const selfIsFirst = first === change.path;
      const selfIsSecond = second === change.path;
      if (!selfIsFirst && !selfIsSecond) continue;
      const selfLoc = selfIsFirst ? clone.firstFile : clone.secondFile;
      const otherRaw = selfIsFirst ? clone.secondFile : clone.firstFile;
      const other = {
        path: normalizePath(otherRaw.name),
        start: otherRaw.start,
        end: otherRaw.end,
      };
      if (!changedSet.has(other.path) && !CODE_EXT.test(other.path)) continue;
      const entry: FileDup = { lines: clone.lines, tokens: clone.tokens, other };
      if (overlapsAdded({ start: selfLoc.start, end: selfLoc.end }, added))
        newDuplicates.push(entry);
      else existingDuplicates.push(entry);
    }

    const growthMaterial =
      change.status === 'M' &&
      netSloc > 0 &&
      (ratio >= RATIO_THRESHOLD || netSloc >= NET_SLOC_THRESHOLD);
    const branchingInExisting = change.status === 'M' && controlFlowAdded > 0;
    const newFileGrowth = change.status === 'A' && postSloc >= NEW_FILE_SLOC_THRESHOLD;

    files.push({
      path: change.path,
      status: change.status,
      preSloc,
      postSloc,
      netSloc,
      ratio,
      controlFlowAdded,
      volumeJustificationRequired: growthMaterial || branchingInExisting || newFileGrowth,
      newDuplicates,
      existingDuplicates,
    });
  }

  return {
    ok: true,
    base,
    head,
    files,
    summary: {
      files: files.length,
      volumeJustificationRequired: files.some((f) => f.volumeJustificationRequired),
      newDuplicates: files.reduce((n, f) => n + f.newDuplicates.length, 0),
      existingDuplicates: files.reduce((n, f) => n + f.existingDuplicates.length, 0),
    },
  };
}

/** @purpose Read a `--flag value` pair from argv. */
function flagValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

/**
 * @purpose CLI entry for `dup-check`: scans changed files for duplicates and SLOC growth.
 * @returns Process exit code (0 on success, 1 on bad args or failure).
 */
export async function run(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help')) {
    console.info('gennady dup-check — дубли (jscpd) и прирост SLOC в изменённых файлах MR');
    console.info('');
    console.info('  Использование:');
    console.info(
      '    npx tsx ~/Developer/gennady/cli/gennady.ts dup-check --path <worktree> --base <sha>'
    );
    console.info('');
    console.info('  Флаги:');
    console.info('    --path <worktree>   git worktree, выкаченный на HEAD');
    console.info('    --base <sha>        база диффа (из inbox-context)');
    console.info('    --files <a,b,c>     ограничить набор файлов');
    console.info('    --help              этот текст');
    console.info('');
    console.info('  Вывод: JSON { files[], summary } — дубли (new/existing) + прирост SLOC');
    console.info(
      '  Эвристика обоснования объёма: прирост SLOC ≥ 10% или ≥ 30 строк, либо новое ветвление в существующем коде'
    );
    return 0;
  }

  const worktree = flagValue(argv, '--path');
  const base = flagValue(argv, '--base');
  if (!worktree || !base) {
    console.error(
      JSON.stringify({ ok: false, error: 'INVALID_ARGS', detail: '--path and --base are required' })
    );
    return 1;
  }
  const filesArg = flagValue(argv, '--files');
  const onlyFiles = filesArg ? filesArg.split(',').map((f) => f.trim()) : undefined;
  const result = checkDuplicates(worktree, base, onlyFiles);
  console.info(JSON.stringify(result));
  return result.ok ? 0 : 1;
}

// #region START_SELF_EXECUTING — runs only on direct invocation, never on import
if (process.argv[1]) {
  const selfPath = fileURLToPath(import.meta.url);
  if (selfPath === process.argv[1] || selfPath.endsWith(process.argv[1])) {
    process.exit(await run());
  }
}
// #endregion END_SELF_EXECUTING
