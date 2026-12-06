// @file: Shared source-selection policy for Gennady contract lint observation and repair.
// @spec: SHARED
// @consumers: LintCommand, Node target Verify adapter

import { extname } from 'node:path';
import { matchesAnyGlob } from './glob-match.ts';

const EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

/** @purpose Source languages the lint/verify pipeline can observe. */
export type GennadyLintLanguage = 'ts' | 'rust';

/** @purpose Rust source extensions observed by language-specific tooling (rustfmt, clippy). */
const RUST_EXTENSIONS = new Set(['.rs']);
const SYSTEM_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage', 'build', 'out', 'target']);
const SYSTEM_EXCLUDES = [
  '**/node_modules/**',
  '**/dist/**',
  '**/coverage/**',
  '**/build/**',
  '**/out/**',
  '**/target/**',
] as const;
const TEST_EXCLUDES = ['**/__tests__/**'] as const;
const NON_CONTRACT_EXCLUDES = [
  '**/fixtures/**',
  '**/__fixtures__/**',
  '**/*.fixture.*',
  '**/*.mock.*',
  '**/*.config.*',
] as const;

/**
 * @purpose Materialize the one source-selection policy shared by lint observation and Verify repair.
 * @param options Test/data inclusion switches plus project-authored exclusion globs.
 * @returns Deterministic excludes and predicates over normalized repository paths and directory names.
 */
export function gennadyLintSourcePolicy(options: {
  readonly includeAll?: boolean;
  readonly includeTests?: boolean;
  readonly exclude?: readonly string[];
  readonly languages?: readonly GennadyLintLanguage[];
}): {
  readonly excludePatterns: readonly string[];
  readonly includes: (filePath: string) => boolean;
  readonly traversesDirectory: (name: string) => boolean;
} {
  const includeAll = options.includeAll === true;
  const includeTests = includeAll || options.includeTests === true;
  const languages = new Set<GennadyLintLanguage>(options.languages ?? ['ts']);
  const excludePatterns = [
    ...SYSTEM_EXCLUDES,
    ...(includeAll ? [] : [...(includeTests ? [] : TEST_EXCLUDES), ...NON_CONTRACT_EXCLUDES]),
    ...(options.exclude ?? []),
  ];
  return {
    excludePatterns,
    includes(filePath: string): boolean {
      const language = lintLanguageOf(filePath);
      return (
        language !== null && languages.has(language) && !matchesAnyGlob(filePath, excludePatterns)
      );
    },
    traversesDirectory(name: string): boolean {
      return !SYSTEM_DIRECTORIES.has(name) && (includeTests || name !== '__tests__');
    },
  } as const;
}

/**
 * @purpose Decide whether the contract lint pipeline implements one source extension.
 * @param filePath Candidate source path.
 * @returns Whether the extension is supported.
 */
export function isGennadyLintTarget(filePath: string): boolean {
  return EXTENSIONS.has(extname(filePath).toLowerCase());
}

/**
 * @purpose Decide whether the observation pipeline supports one Rust source file.
 * @param filePath Candidate source path.
 * @returns Whether the extension belongs to the Rust source family.
 */
export function isGennadyRustTarget(filePath: string): boolean {
  return RUST_EXTENSIONS.has(extname(filePath).toLowerCase());
}

/**
 * @purpose Classify a source path by the language toolchain that must observe it.
 * @param filePath Candidate source path.
 * @returns `ts` for the JS/TS family, `rust` for `.rs`, or null outside both families.
 */
export function lintLanguageOf(filePath: string): GennadyLintLanguage | null {
  if (isGennadyLintTarget(filePath)) return 'ts';
  if (isGennadyRustTarget(filePath)) return 'rust';
  return null;
}
