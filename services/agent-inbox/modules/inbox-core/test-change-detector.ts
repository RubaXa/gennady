// @file: Deterministic detector for deleted/significantly modified tests in an MR diff.
// @consumers: inbox-core/context-builder (DYN-TEST-* requirements), test-interrogation track

/** @purpose Kind of removed or significantly changed test signal detected mechanically. */
export type TestChangeFlagKind =
  | 'deleted-test-file'
  | 'removed-test-case'
  | 'changed-assertion'
  | 'removed-test-code';

/** @purpose One mechanical red flag on a test file changed by the MR. */
export type TestChangeFlag = {
  /** @purpose Signal category. */
  kind: TestChangeFlagKind;
  /** @purpose Repo-relative changed file path. */
  file: string;
  /** @purpose Old-side line number, or 0 when file-level. */
  line: number;
  /** @purpose Extracted test case name when available. */
  name?: string;
  /** @purpose Short removed-line evidence (<=160 chars). */
  snippet: string;
  /** @purpose Removed assertion count for assertion-change signals. */
  removedAssertions?: number;
  /** @purpose Added assertion count for assertion-change signals. */
  addedAssertions?: number;
  /** @purpose Count of removed non-empty test lines for aggregate signals. */
  removedLines?: number;
};

type FileStat = {
  path: string;
  status: string;
  plus: number;
  minus: number;
};

type RemovedLine = { line: number; text: string };

const TEST_PATH_PATTERNS: RegExp[] = [
  /(?:^|\/)(?:__tests__|tests?|specs?|e2e|integration)\//i,
  /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/i,
  /[._-](?:test|spec)\.[cm]?[jt]sx?$/i,
  /_test\.(?:go|py|rb|rs)$/i,
  /(?:Test|Tests)\.(?:java|kt|cs)$/i,
  /(?:^|\/)test_[^/]+\.py$/i,
];

const TEST_CASE_PATTERNS: { re: RegExp; nameGroup?: number }[] = [
  { re: /\b(?:it|test|specify)(?:\.[A-Za-z]+)*\s*\(\s*(['"`])(.*?)\1/, nameGroup: 2 },
  { re: /^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/, nameGroup: 1 },
  { re: /^\s*func\s+(Test[A-Za-z0-9_]+)\s*\(/, nameGroup: 1 },
  { re: /^\s*@Test\b/ },
];

const ASSERTION_RE =
  /\b(?:expect|assert\w*|pytest\.raises|self\.assert\w+)\s*[(!]|\.to(?:Be|Equal|Throw|Match|Contain|Have|Called|Return)[A-Za-z]*\s*\(|\.should\b|assert(?:_eq|_ne)?!/;

/**
 * @purpose True for paths that look like a test file in common repository layouts.
 * @param path Repo-relative path.
 * @returns Whether the path is test code.
 */
export function isTestFilePath(path: string): boolean {
  return TEST_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

function extractTestCaseName(text: string): string | undefined {
  for (const { re, nameGroup } of TEST_CASE_PATTERNS) {
    const match = re.exec(text);
    if (!match) continue;
    if (nameGroup && match[nameGroup]) return match[nameGroup]!.trim();
    return text.trim().slice(0, 80);
  }
  return undefined;
}

function isAssertionLine(text: string): boolean {
  return ASSERTION_RE.test(text);
}

function parseFileRemovedLines(diffText: string): Map<string, RemovedLine[]> {
  const byFile = new Map<string, RemovedLine[]>();
  let currentPath: string | null = null;
  let inHunk = false;
  let oldLine = 0;

  for (const line of diffText.split('\n')) {
    const fileHeader = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fileHeader) {
      currentPath = fileHeader[1]!;
      inHunk = false;
      if (!byFile.has(currentPath)) byFile.set(currentPath, []);
      continue;
    }
    if (line.startsWith('+++ /dev/null')) {
      currentPath = null;
      inHunk = false;
      continue;
    }
    if (!currentPath) continue;

    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+++')) continue;
    if (line.startsWith('---')) continue;
    if (line.startsWith('diff --git')) {
      inHunk = false;
      continue;
    }
    if (line.startsWith('-')) {
      byFile.get(currentPath)!.push({ line: oldLine, text: line.slice(1) });
      oldLine += 1;
    } else if (line.startsWith('+')) {
      // Added lines do not advance the old-side counter.
    } else if (line.startsWith(' ')) {
      oldLine += 1;
    }
  }
  return byFile;
}

function parseFileAddedLines(diffText: string): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  let currentPath: string | null = null;
  for (const line of diffText.split('\n')) {
    const fileHeader = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fileHeader) {
      currentPath = fileHeader[1]!;
      if (!byFile.has(currentPath)) byFile.set(currentPath, []);
      continue;
    }
    if (line.startsWith('+++ /dev/null')) {
      currentPath = null;
      continue;
    }
    if (!currentPath) continue;
    if (line.startsWith('diff --git')) {
      currentPath = null;
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      byFile.get(currentPath)!.push(line.slice(1));
    }
  }
  return byFile;
}

/**
 * @purpose Detect deleted test files, removed test cases, changed assertions and removed test code.
 * @param changeset Changed files with status/line stats.
 * @param diffText Unified diff for the same changeset.
 * @returns Deterministic red-flag signals, ordered by file and line.
 */
export function detectTestChangeFlags(
  changeset: { files: FileStat[] },
  diffText: string
): TestChangeFlag[] {
  const flags: TestChangeFlag[] = [];
  const removedByFile = parseFileRemovedLines(diffText);
  const addedByFile = parseFileAddedLines(diffText);

  for (const file of changeset.files) {
    if (!isTestFilePath(file.path)) continue;

    if (file.status.toUpperCase().startsWith('D')) {
      flags.push({
        kind: 'deleted-test-file',
        file: file.path,
        line: 0,
        snippet: `${file.path} (удалено строк: ${file.minus})`,
        removedLines: file.minus,
      });
      continue;
    }

    const removed = removedByFile.get(file.path) ?? [];
    const added = addedByFile.get(file.path) ?? [];
    if (removed.length === 0) continue;

    const addedCaseNames = new Set<string>();
    for (const text of added) {
      const name = extractTestCaseName(text);
      if (name) addedCaseNames.add(name);
    }

    const removedCases: { line: number; name: string; text: string }[] = [];
    for (const entry of removed) {
      const name = extractTestCaseName(entry.text);
      if (name && !addedCaseNames.has(name)) {
        removedCases.push({ line: entry.line, name, text: entry.text });
      }
    }
    for (const item of removedCases) {
      flags.push({
        kind: 'removed-test-case',
        file: file.path,
        line: item.line,
        name: item.name,
        snippet: item.text.trim().slice(0, 160),
      });
    }

    const removedAssertions = removed.filter((entry) => isAssertionLine(entry.text));
    const addedAssertions = added.filter((text) => isAssertionLine(text));
    if (removedAssertions.length > 0) {
      const first = removedAssertions[0]!;
      flags.push({
        kind: 'changed-assertion',
        file: file.path,
        line: first.line,
        snippet: first.text.trim().slice(0, 160),
        removedAssertions: removedAssertions.length,
        addedAssertions: addedAssertions.length,
      });
    }

    const nonEmptyRemoved = removed.filter((entry) => entry.text.trim().length > 0);
    if (
      removedCases.length === 0 &&
      removedAssertions.length === 0 &&
      nonEmptyRemoved.length >= 3
    ) {
      const first = nonEmptyRemoved[0]!;
      flags.push({
        kind: 'removed-test-code',
        file: file.path,
        line: first.line,
        snippet: first.text.trim().slice(0, 160),
        removedLines: nonEmptyRemoved.length,
      });
    }
  }

  return flags.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
