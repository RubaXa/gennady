// @file: LintCommand — CLI entry point for gennady lint: parseArgs (strict), git scan, single read, checks incl. optional --spec/--inventory-reverse inventory sync, ESLint output.
// @spec: CLI-LINT
// @consumers: gennady.ts

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { logger, setLogLevel } from '#logger';
import { parseArgs } from '../../../shared/common/parse-args.ts';
import { isTestFile, isUnderTestDirectory } from '../../../shared/common/files.ts';
import { inspectRepoPath } from '../../../shared/common/repo-path.ts';
import { check as checkFileHeader } from './checks/file-header.check.ts';
import { check as checkAnchors } from './checks/anchor.check.ts';
import { check as checkDbcContracts } from './checks/dbc-contract.check.ts';
import { check as checkDisables } from './checks/disables.check.ts';
import { check as checkLanguage } from './checks/language.check.ts';
import {
  loadLintConfig,
  lintConfigRoot,
  lintLanguageGuidance,
  lintScopeGuidance,
} from './lint-config.ts';
import { findFileLintDisable, authorizeFileLintDisable } from './checks/utils/file-lint-disable.ts';
import { proveRepoFile, readProvenRepoFile } from '../../../shared/common/repo-file-identity.ts';
import { readSddCoverage } from '../../../shared/sdd/coverage-repository.ts';
import { parseSourceOwnershipHeader } from '../../../shared/sdd/source-ownership-header.ts';
import { selectOwnedLintFiles } from './lint-scope.ts';
import { check as checkInvariantCount } from './checks/invariant-count.check.ts';
import { check as checkAnchorClassBody } from './checks/anchor-class-body.check.ts';
import { check as checkAnchorThin } from './checks/anchor-thin.check.ts';
import {
  check as checkWordCount,
  DEFAULT_CONTRACT_WORDS,
  DEFAULT_HEADER_WORDS,
} from './checks/word-count.check.ts';
import { check as checkRegionComment } from './checks/region-comment.check.ts';
import {
  check as checkInventorySync,
  collectExports,
  reverseUnimplemented,
  parseDeferredEntities,
  parseDefaultExportEntities,
  checkDeferral,
  type DeferralCheck,
  type ReverseSweepResult,
} from './checks/inventory-sync.check.ts';
import { collectTicketCorpus } from '../../../shared/sdd/ticket-resolve.ts';
import { ticketOwnsEntity } from '../../../shared/sdd/audit-group.ts';
import { parseEntityInventory } from '../../../shared/sdd/inventory.ts';
import { LintReport } from './lint.types.ts';
import {
  ERR_CLI_LINT_UNAUTHORIZED_DISABLE,
  ERR_CLI_LINT_STAGED_CONFLICT,
  ERR_CLI_LINT_RESOLVE_FAILED,
  ERR_CLI_LINT_READ_FAILED,
  ERR_CLI_LINT_UNSUPPORTED_TARGET,
  ERR_CLI_LINT_TAG_TOO_MANY_WORDS,
  ERR_CLI_LINT_BAD_WORD_LIMIT,
  ERR_CLI_LINT_BAD_CONFIG,
  ERR_CLI_LINT_BAD_INVOCATION,
  ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS,
  ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG,
  ERR_CLI_LINT_UNKNOWN_FLAG,
  ERR_CLI_LINT_SPEC_NOT_FOUND,
  ERR_CLI_LINT_INVENTORY_REVERSE_NEEDS_SPEC,
  ERR_CLI_LINT_INVENTORY_INCOMPLETE,
} from './lint.types.ts';
import type { LintError } from './lint.types.ts';
import { extractHeader } from '../orient/core/extract-header.ts';
import {
  prepareOrientFileRelationsContext,
  resolveOrientFileRelations,
} from '../orient/core/resolve-file-relations.ts';
import { globToRegex } from './checks/utils/glob-match.ts';
import { gennadyLintSourcePolicy } from '../../../shared/common/gennady-lint-source-policy.ts';
import { isGennadyLintTarget, isGennadyRustTarget } from './lint-source-policy.ts';
import { lintRustFiles } from './rust-lint.ts';
import { check as checkRustFileContract } from './checks/rust-file-contract.check.ts';

const LINT_USAGE =
  'usage: gennady lint [paths...] [--staged] [--scope=all] [--autofix] [--include-all] [--include-tests] [--verbose] [--max-invariants=N] [--exclude=GLOB] [--max-words=N] [--max-header-words=N] [--max-contract-words=N] [--max-region-comments=N] [--spec=PATH] [--inventory-reverse=DIR]';

/** @purpose Sources lint accepts only as reverse-inventory export providers, never for contract checks. */
const INVENTORY_ONLY_SOURCE_RE = /\.(?:[cm]?js|jsx)$/i;

/** @purpose Reject malformed argv before target resolution or lint execution. */
function badInvocation(message: string, code: string = ERR_CLI_LINT_BAD_INVOCATION): LintReport {
  return new LintReport(
    [{ file: '', line: 0, col: 0, severity: 'error', code, message: `${message}\n${LINT_USAGE}` }],
    0,
    [],
    [],
    undefined,
    4
  );
}

/** @purpose Parse one canonical decimal integer while rejecting signs, fractions, and overflow. */
function parseIntegerOption(value: unknown, minimum: number): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : null;
}

/**
 * @purpose Derive a spec's owning scope from its path — the segment right after `specs/`.
 * @param specPath Spec file path (relative or absolute).
 * @returns The scope name, or '' when the path has no `specs/<scope>` segment.
 */
function specScopeFromPath(specPath: string): string {
  const parts = specPath.split('/');
  const i = parts.lastIndexOf('specs');
  return i >= 0 && i + 1 < parts.length ? (parts[i + 1] ?? '') : '';
}

/**
 * @purpose Execute the gennady lint command — collect files, run configured checks, output ESLint-format report.
 * @implements {LintCommand} in specs/cli/lint/lint.spec.md
 * @param rawArgs Raw command-line arguments (process.argv).
 * @returns LintReport with aggregated errors and exit code.
 */
export async function run(rawArgs: string[]): Promise<LintReport> {
  let args: Record<string, unknown> & { _: string[] };
  try {
    args = parseArgs(
      rawArgs,
      {
        autofix: ['autofix'],
        staged: ['staged'],
        includeAll: ['include-all'],
        includeTests: ['include-tests'],
        verbose: ['verbose', 'v'],
        scope: { aliases: ['scope'], takesValue: true },
        maxInvariants: { aliases: ['max-invariants'], takesValue: true },
        exclude: { aliases: ['exclude'], takesValue: true },
        maxWords: { aliases: ['max-words'], takesValue: true },
        maxHeaderWords: { aliases: ['max-header-words'], takesValue: true },
        maxContractWords: { aliases: ['max-contract-words'], takesValue: true },
        maxRegionComments: { aliases: ['max-region-comments'], takesValue: true },
        spec: { aliases: ['spec'], takesValue: true },
        inventoryReverse: { aliases: ['inventory-reverse'], takesValue: true },
      },
      { strict: true }
    );
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    logger.warn(`[LintCommand#run] [idle → failed] ${message}`);
    return badInvocation(message, ERR_CLI_LINT_UNKNOWN_FLAG);
  }

  const booleanOptions: Array<[string, unknown]> = [
    ['--autofix', args.autofix],
    ['--staged', args.staged],
    ['--include-all', args.includeAll],
    ['--include-tests', args.includeTests],
    ['--verbose/-v', args.verbose],
  ];
  const malformedBoolean = booleanOptions.find(
    ([, value]) => value !== undefined && value !== true
  );
  if (malformedBoolean) {
    return badInvocation(`${malformedBoolean[0]} is a boolean flag specified at most once`);
  }

  const scalarOptions: Array<[string, unknown]> = [
    ['--max-invariants', args.maxInvariants],
    ['--max-words', args.maxWords],
    ['--max-header-words', args.maxHeaderWords],
    ['--max-contract-words', args.maxContractWords],
    ['--max-region-comments', args.maxRegionComments],
    ['--spec', args.spec],
    ['--inventory-reverse', args.inventoryReverse],
    ['--scope', args.scope],
  ];
  const malformedScalar = scalarOptions.find(
    ([, value]) => value !== undefined && (typeof value !== 'string' || value.length === 0)
  );
  if (malformedScalar) {
    return badInvocation(`${malformedScalar[0]} requires exactly one non-empty value`);
  }
  if (args.scope !== undefined && args.scope !== 'all') {
    return badInvocation(
      '--scope accepts only all to strengthen this run; owned is a consent-bound project lint.scope setting, not a CLI override'
    );
  }

  const rawExclude = args.exclude;
  const excludeValues = Array.isArray(rawExclude) ? rawExclude : [rawExclude];
  if (
    rawExclude !== undefined &&
    excludeValues.some((value) => typeof value !== 'string' || value.length === 0)
  ) {
    return badInvocation('--exclude requires a non-empty value for every occurrence');
  }

  const positional = (args._ as string[]).filter(
    (f: string) => typeof f === 'string' && f !== 'lint'
  );

  const autofix = args.autofix === true;
  const staged = args.staged === true;
  const includeAll = args.includeAll === true;
  const includeTests = args.includeTests === true;
  const verbose = args.verbose === true;
  const maxInvariants =
    args.maxInvariants === undefined ? 3 : parseIntegerOption(args.maxInvariants, 1);
  if (maxInvariants === null) {
    return badInvocation(
      `--max-invariants requires a safe integer >= 1; received ${String(args.maxInvariants)}`
    );
  }
  const globalWordLimit = args.maxWords === undefined ? null : parseIntegerOption(args.maxWords, 1);
  const headerWordLimit =
    args.maxHeaderWords === undefined ? null : parseIntegerOption(args.maxHeaderWords, 1);
  const contractWordLimit =
    args.maxContractWords === undefined ? null : parseIntegerOption(args.maxContractWords, 1);
  const invalidWordFlag = [
    ['--max-words', args.maxWords, globalWordLimit],
    ['--max-header-words', args.maxHeaderWords, headerWordLimit],
    ['--max-contract-words', args.maxContractWords, contractWordLimit],
  ].find(([, raw, parsed]) => raw !== undefined && parsed === null);
  if (invalidWordFlag) {
    return badInvocation(
      `${invalidWordFlag[0]} requires a safe integer >= 1; received ${String(invalidWordFlag[1])}.`,
      ERR_CLI_LINT_BAD_WORD_LIMIT
    );
  }
  const wordLimits = {
    header: headerWordLimit ?? globalWordLimit ?? DEFAULT_HEADER_WORDS,
    contract: contractWordLimit ?? globalWordLimit ?? DEFAULT_CONTRACT_WORDS,
  };
  const maxRegionComments =
    args.maxRegionComments === undefined ? 3 : parseIntegerOption(args.maxRegionComments, 0);
  if (maxRegionComments === null) {
    return badInvocation(
      `--max-region-comments requires a safe integer >= 0; received ${String(args.maxRegionComments)}`
    );
  }
  const configRoot = lintConfigRoot(process.cwd());
  const lintConfig = loadLintConfig(configRoot);
  if (lintConfig.errors.length > 0) {
    return new LintReport(
      lintConfig.errors.map((error) => ({
        file: error.source,
        line: 0,
        col: 0,
        severity: 'error' as const,
        code: ERR_CLI_LINT_BAD_CONFIG,
        message: `${error.path}: ${error.message}`,
      })),
      0,
      [],
      [],
      undefined,
      4
    );
  }
  const scopeOverride = args.scope === 'all';
  const configuredScopeSource = lintConfig.provenance.get('scope') ?? 'default';
  let effectiveScope = scopeOverride ? 'all' : lintConfig.scope;
  let effectiveScopeSource = scopeOverride ? 'CLI --scope all' : configuredScopeSource;
  const specPath = typeof args.spec === 'string' ? args.spec : null;
  const inventoryReverseDir =
    typeof args.inventoryReverse === 'string' ? args.inventoryReverse : null;

  if (staged && positional.length > 0) {
    logger.warn('[LintCommand#run] --staged and positional targets are mutually exclusive');
    return badInvocation(
      '--staged and positional targets are mutually exclusive. Use either --staged or provide file/directory paths, not both.',
      ERR_CLI_LINT_STAGED_CONFLICT
    );
  }

  if (inventoryReverseDir && !specPath) {
    logger.warn('[LintCommand#run] --inventory-reverse given without --spec');
    return badInvocation(
      '--inventory-reverse requires --spec=<module-spec> — the reverse sweep checks that spec’s Entity Inventory against the code.',
      ERR_CLI_LINT_INVENTORY_REVERSE_NEEDS_SPEC
    );
  }

  // #region START_INVENTORY_SPEC — invariant: --spec loads the declared inventory once; unreadable spec → error, checks skipped
  let declaredInventory: string[] | null = null;
  let specRawContent: string | null = null;
  const specLoadErrors: LintError[] = [];
  if (specPath) {
    try {
      specRawContent = readFileSync(resolve(specPath), 'utf-8');
      declaredInventory = parseEntityInventory(specRawContent);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      specLoadErrors.push({
        file: specPath,
        line: 0,
        col: 0,
        severity: 'error',
        code: ERR_CLI_LINT_SPEC_NOT_FOUND,
        message: `Cannot read --spec target: ${message}`,
      });
      logger.warn(`[LintCommand#run] --spec unreadable: ${specPath}`);
    }
  }
  // Vacuous truth: no Entity Inventory section (or an empty table) means there is nothing
  // declared to reconcile against — checking every export against an empty set would flag
  // all of them as undeclared, which is not the intent. Skip both directions and say so once.
  const inventoryVacuous = declaredInventory !== null && declaredInventory.length === 0;
  if (inventoryVacuous) {
    console.log(
      `ℹ️  [LintCommand#run] ${specPath} has no Entity Inventory section — nothing to verify`
    );
  }
  // #endregion END_INVENTORY_SPEC

  // --inventory-reverse with no explicit targets sweeps the module dir itself
  if (inventoryReverseDir && positional.length === 0 && !staged) {
    positional.push(inventoryReverseDir);
  }

  // Collect --exclude values (parseArgs packs multiples into array)
  const userExcludes: string[] = Array.isArray(rawExclude)
    ? rawExclude
    : typeof rawExclude === 'string'
      ? [rawExclude]
      : [];
  const sourcePolicy = gennadyLintSourcePolicy({ includeAll, includeTests, exclude: userExcludes });
  const excludePatterns = sourcePolicy.excludePatterns;
  const excludeRegexes = excludePatterns.map(globToRegex);

  if (verbose) setLogLevel('debug');

  // #region START_COLLECT_FILES — invariant: --staged → git diff + ls-files; otherwise resolveTargets
  let files: string[];
  let rustFiles: string[] = [];
  const resolutionErrors: LintError[] = [];
  const inventoryOnlyFiles: string[] = [];

  if (staged) {
    logger.debug('[LintCommand#run] [idle → collecting] staged mode');
    try {
      const gitPaths = (args: string[]): string[] =>
        execFileSync('git', args, { encoding: 'buffer' })
          .toString('utf8')
          .split('\0')
          .filter(Boolean);
      const stagedPaths = gitPaths([
        'diff',
        '--cached',
        '--name-only',
        '--diff-filter=ACMR',
        '-z',
        '--',
      ]);
      const untrackedPaths = gitPaths(['ls-files', '--others', '--exclude-standard', '-z', '--']);
      const candidates = [...new Set([...stagedPaths, ...untrackedPaths])].filter((file) =>
        existsSync(file)
      );
      files = candidates.filter((file) => isGennadyLintTarget(file));
      rustFiles = candidates.filter((file) => isGennadyRustTarget(file));
    } catch (cause) {
      const error = new Error('[LintCommand#run] Git scan failed — not a git repository?', {
        cause,
      });
      logger.error('[LintCommand#run] [collecting → failed]', { error });
      throw error;
    }
  } else if (positional.length > 0) {
    logger.debug(`[LintCommand#run] [idle → resolving] ${positional.length} target(s)`);
    const result = resolveTargets(positional, {
      includeTests: includeAll || includeTests,
      inventorySources: inventoryReverseDir !== null,
      languages: ['ts', 'rust'],
    });
    files = result.files;
    rustFiles = result.rustFiles;
    inventoryOnlyFiles.push(...(result.inventoryOnly ?? []));
    resolutionErrors.push(...result.errors);
    for (const re of result.errors) {
      logger.warn(`[LintCommand#run] [resolving → failed] ${re.file}: ${re.message}`);
    }
  } else {
    files = [];
  }
  // #endregion END_COLLECT_FILES

  // #region START_EXCLUDE_FILTER — invariant: apply glob excludes to collected files
  if (files.length > 0 && excludeRegexes.length > 0) {
    const before = files.length;
    const cwd = resolve('.');
    files = files.filter((f) => {
      const rel = f.startsWith('/') ? relative(cwd, f) : f;
      return !excludeRegexes.some((re) => re.test(rel));
    });
    logger.debug(`[LintCommand#run] [filtering → filtered] ${before} → ${files.length} file(s)`);
  }
  if (rustFiles.length > 0 && excludeRegexes.length > 0) {
    const cwd = resolve('.');
    const before = rustFiles.length;
    rustFiles = rustFiles.filter((file) => {
      const rel = file.startsWith('/') ? relative(cwd, file) : file;
      return !excludeRegexes.some((re) => re.test(rel));
    });
    logger.debug(
      `[LintCommand#run] [filtering → filtered] Rust ${before} → ${rustFiles.length} file(s)`
    );
  }
  // #endregion END_EXCLUDE_FILTER

  // `lint.scope: owned` — legacy files no SDD spec or ticket owns are skipped, not reported.
  if (effectiveScope === 'owned' && (files.length > 0 || rustFiles.length > 0)) {
    const owned = selectOwnedLintFiles(
      configRoot,
      [...files, ...rustFiles].map((file) => resolve(file))
    );
    files = owned.files.filter((file) => isGennadyLintTarget(file));
    rustFiles = owned.files.filter((file) => isGennadyRustTarget(file));
    if (owned.degraded) {
      effectiveScope = 'all';
      effectiveScopeSource = 'SDD declaration fallback';
      console.log(
        `⚠️  [LintCommand#run] lint.scope=owned disabled for this run: ${owned.degraded}; every selected file is checked. Fix the declarations (npx gennady sdd-check --all .) to re-enable skipping.`
      );
    }
    if (owned.skipped > 0) {
      console.log(
        `ℹ️  [LintCommand#run] lint.scope=owned: skipped ${owned.skipped} file(s) not owned by any SDD spec or ticket`
      );
    }
  }

  // Rust-only runs with `lint.scope=owned` must apply the same ownership filter; the block above
  // only runs when TypeScript files were collected, and `files.length` must not gate Rust.
  if (effectiveScope === 'owned' && rustFiles.length > 0) {
    const ownedRust = selectOwnedLintFiles(
      configRoot,
      rustFiles.map((file) => resolve(file))
    );
    rustFiles = ownedRust.files;
  }

  // Preserve the existing default CLI response; report policy provenance when it changes the run.
  if (scopeOverride || configuredScopeSource !== 'default' || lintConfig.scope !== 'all')
    console.log(
      `Effective lint.scope=${effectiveScope} (source=${effectiveScopeSource}).` +
        (scopeOverride || effectiveScopeSource !== configuredScopeSource
          ? ` Project lint.scope=${lintConfig.scope} (source=${configuredScopeSource}); configuration unchanged.`
          : '')
    );

  if (files.length === 0 && inventoryOnlyFiles.length === 0 && rustFiles.length === 0) {
    logger.debug('[LintCommand#run] [collecting → done] no files to lint');
    return new LintReport([...resolutionErrors, ...specLoadErrors]);
  }

  logger.debug(`[LintCommand#run] [collecting → linting] ${files.length} file(s)`);

  const allErrors: LintError[] = [...resolutionErrors, ...specLoadErrors];
  let totalAutoFixed = 0;
  if (rustFiles.length > 0) {
    const rustResult = lintRustFiles(rustFiles, { autofix, cwd: configRoot, staged });
    allErrors.push(...rustResult.errors);
    totalAutoFixed += rustResult.autoFixed;
    for (const note of rustResult.notes) console.log(`ℹ️  [LintCommand#run] ${note}`);
  }
  const implementedUnion = new Set<string>();

  // #region START_RESOLVE_REFERENCES — invariant: resolve current semantic owner and active ticket relations, never legacy header ownership
  const projectRoot = configRoot;
  let ownershipContext: ReturnType<typeof prepareOrientFileRelationsContext> | undefined;
  let safeReferenceRoot: boolean | undefined;
  let exceptionCoverage: ReturnType<typeof readSddCoverage> | undefined;
  const foundTaskPaths = new Set<string>();
  const foundSpecPaths = new Set<string>();
  // #endregion END_RESOLVE_REFERENCES

  // #region START_RESOLVE_PERMISSIONS — invariant: a canonical file-level exemption is resolved once
  // per file and reused by every check it covers (TS and Rust alike)
  const resolveFilePermissions = (
    absPath: string,
    content: string,
    displayPath: string
  ): ReadonlySet<'dbc' | 'inventory'> => {
    let permissions: ReadonlySet<'dbc' | 'inventory'> = new Set();
    const disable = findFileLintDisable(content);
    if (!disable) return permissions;
    {
      exceptionCoverage ??= readSddCoverage(projectRoot, { kind: 'project' }, 'audit', {
        observeSources: false,
      });
      const relativeFile = relative(projectRoot, absPath).split(sep).join('/');
      const row = exceptionCoverage.coverage.rows.find((entry) => entry.path === relativeFile);
      const headers = parseSourceOwnershipHeader(content).blocks.filter(
        (block) => block.tag === 'spec'
      );
      const uncertain = exceptionCoverage.coverage.findings.some(
        (finding) => finding.severity === 'error' && finding.code !== 'OBSERVATION_MISSING'
      );
      const owners = row?.owners ?? [];
      const candidates = exceptionCoverage.specifications.filter((spec) => spec.id === owners[0]);
      const valid =
        !uncertain &&
        owners.length === 1 &&
        headers.length === 1 &&
        headers[0]!.value.trim() === owners[0] &&
        candidates.length === 1;
      const proof = valid
        ? proveRepoFile(projectRoot, candidates[0]!.path, 'literal-brackets')
        : null;
      const document = proof?.ok ? readProvenRepoFile(proof.identity) : null;
      const permission = document?.ok
        ? authorizeFileLintDisable(content, relativeFile, document.content)
        : {
            ok: false as const,
            detail:
              'Cannot prove one declaration owner agreeing with the header; repair File Mapping/targets before resolving the module Decision Log',
          };
      if (permission.ok) {
        permissions = permission.checks;
        console.log(
          `EXEMPTED ${relativeFile} checks=${[...permission.checks].join(',')} decision=${permission.ref}; ownership, syntax and project tests remain required`
        );
      } else
        allErrors.push({
          file: displayPath,
          line: disable.line,
          col: 1,
          severity: 'error',
          code: ERR_CLI_LINT_UNAUTHORIZED_DISABLE,
          message:
            permission.detail +
            '. Propose a scoped canonical decision for operator approval; do not self-approve or disable other gates.' +
            (valid
              ? ` Proposal through the orchestrator: npx gennady sdd-log ${candidates[0]!.path} decision --payload-file .claude/tmp/lint-exemption.json (no --phase). JSON: id, what, why, where, evidence, alternative, verify, lintExemption: {file, checks}; where=file=${relativeFile}, checks only dbc/inventory. Pending keeps checks active; only an explicit operator decision permits deviation-verdict.`
              : ''),
        });
    }
    return permissions;
  };
  // #endregion END_RESOLVE_PERMISSIONS

  // #region START_RUST_CONTRACT_LOOP — invariant: .rs files get the same source contracts as .ts;
  // cargo fmt/clippy observation ran earlier and never replaces these findings
  for (const filePath of rustFiles) {
    const absPath = resolve(filePath);
    let content: string;
    try {
      logger.debug(`[LintCommand#run] [linting → reading-rust] ${filePath}`);
      content = readFileSync(absPath, 'utf-8');
    } catch (cause) {
      const error = lintReadError(filePath, cause);
      allErrors.push(error);
      logger.error(`[LintCommand#run] [reading-rust → failed] ${filePath}: ${error.message}`);
      continue;
    }
    const rustPermissions = resolveFilePermissions(absPath, content, filePath);
    allErrors.push(
      ...checkRustFileContract(content, filePath, {
        maxRegionComments,
        commentLanguage: lintConfig.commentLanguage,
        dbcEnabled: !rustPermissions.has('dbc'),
      })
    );
  }
  // #endregion END_RUST_CONTRACT_LOOP

  // #region START_LINT_LOOP — invariant: autofix is followed by a complete read-only pass over
  // freshly re-read bytes; no pre-fix content reaches the final report or inventory checks
  for (const filePath of files) {
    const absPath = resolve(filePath);

    let content: string;
    try {
      logger.debug(`[LintCommand#run] [linting → reading] ${filePath}`);
      content = readFileSync(absPath, 'utf-8');
    } catch (cause) {
      const error = lintReadError(filePath, cause);
      allErrors.push(error);
      logger.error(`[LintCommand#run] [reading → failed] ${filePath}: ${error.message}`);
      continue;
    }

    const errorCountBefore = allErrors.length;
    const filePermissions = resolveFilePermissions(absPath, content, filePath);

    if (autofix) {
      const fixResult = await checkDbcContracts(
        content,
        filePath,
        true,
        filePermissions.has('dbc')
      );
      totalAutoFixed += fixResult.autoFixed;
      try {
        content = readFileSync(absPath, 'utf-8');
      } catch (cause) {
        const error = lintReadError(filePath, cause, 're-read after autofix');
        allErrors.push(error);
        logger.error(
          `[LintCommand#run] [fixing → re-reading-failed] ${filePath}: ${error.message}`
        );
        continue;
      }
    }

    allErrors.push(...checkFileHeader(content, filePath));
    allErrors.push(...checkAnchors(content, filePath));
    allErrors.push(...checkLanguage(content, filePath, lintConfig.commentLanguage));
    allErrors.push(...checkDisables(content, filePath));
    allErrors.push(...checkAnchorClassBody(content, filePath));
    allErrors.push(...checkAnchorThin(content, filePath));
    allErrors.push(...checkInvariantCount(content, filePath, maxInvariants));
    allErrors.push(...checkWordCount(content, filePath, wordLimits));
    allErrors.push(...checkRegionComment(content, filePath, maxRegionComments));

    const dbcResult = await checkDbcContracts(content, filePath, false, filePermissions.has('dbc'));
    allErrors.push(...dbcResult.errors);

    const inventoryApplicable = !isTestFile(filePath) && !isUnderTestDirectory(filePath);
    if (declaredInventory !== null && !inventoryVacuous && inventoryApplicable) {
      allErrors.push(
        ...(await checkInventorySync(
          content,
          filePath,
          declaredInventory,
          filePermissions.has('inventory')
        ))
      );
      if (inventoryReverseDir) {
        for (const name of await collectExports(content, filePath)) implementedUnion.add(name);
      }
    }

    if (allErrors.length > errorCountBefore) {
      // References are advisory; never traverse an unsafe declaration root to embellish an error.
      if (safeReferenceRoot === undefined) {
        const specsRoot = inspectRepoPath(projectRoot, 'specs', 'potential', 'literal-brackets');
        safeReferenceRoot =
          specsRoot.ok &&
          existsSync(specsRoot.absolute) &&
          lstatSync(specsRoot.absolute).isDirectory();
      }
      if (!safeReferenceRoot) continue;
      ownershipContext ??= prepareOrientFileRelationsContext(projectRoot);
      const relations = resolveOrientFileRelations(
        projectRoot,
        resolve(filePath),
        extractHeader(content),
        {},
        ownershipContext
      );
      if (relations.flow === 'v2' && relations.semanticOwner.spec.status === 'resolved') {
        foundSpecPaths.add(relations.semanticOwner.spec.path);
        for (const relation of relations.active) foundTaskPaths.add(relation.ticketFile);
      }
    }
  }
  // #endregion END_LINT_LOOP

  // Rust sources participate in forward inventory as well: without this sweep a Rust module could
  // declare an Entity Inventory that no code export is ever reconciled against.
  if (declaredInventory !== null && !inventoryVacuous) {
    for (const rustFile of rustFiles) {
      try {
        const content = readFileSync(rustFile, 'utf-8');
        const inventoryApplicable = !isTestFile(rustFile) && !isUnderTestDirectory(rustFile);
        if (inventoryApplicable) {
          let authorized = false;
          if (findFileLintDisable(content) !== null) {
            const permission = resolveInventoryDisablePermission(
              projectRoot,
              resolve(rustFile),
              content
            );
            if (permission.error !== null) allErrors.push(permission.error);
            else authorized = permission.checks.has('inventory');
          }
          allErrors.push(
            ...(await checkInventorySync(content, rustFile, declaredInventory, authorized))
          );
        }
        if (inventoryReverseDir) {
          for (const name of await collectExports(content, rustFile)) implementedUnion.add(name);
        }
      } catch (cause) {
        allErrors.push(lintReadError(rustFile, cause));
      }
    }
  }

  // File Mapping sources contribute only their exports to the reverse sweep.
  if (inventoryReverseDir && declaredInventory !== null && !inventoryVacuous) {
    for (const filePath of inventoryOnlyFiles) {
      try {
        const content = readFileSync(filePath, 'utf-8');
        for (const name of await collectExports(content, filePath)) implementedUnion.add(name);
      } catch (cause) {
        allErrors.push(lintReadError(filePath, cause));
      }
    }
  }

  // #region START_INVENTORY_REVERSE — invariant: declared-but-unimplemented sweep over the whole scanned dir; vacuous inventory skips the sweep
  if (inventoryReverseDir && declaredInventory !== null && specPath && !inventoryVacuous) {
    // Resolve each `Deferred Implementation` marker against the v2 ticket graph (real, active, same-scope, owning ticket — else drift).
    const rawDeferred = specRawContent
      ? parseDeferredEntities(specRawContent)
      : new Map<string, string>();
    const deferredEntities = new Map<string, DeferralCheck>();
    if (rawDeferred.size > 0) {
      const corpus = collectTicketCorpus(projectRoot);
      if (!corpus.ok) {
        allErrors.push({
          file: specPath,
          line: 1,
          col: 1,
          severity: 'error',
          code: ERR_CLI_LINT_READ_FAILED,
          message: `Cannot validate Deferred Implementation against a complete ticket corpus: ${corpus.detail}. Fix the named path and rerun; no partial deferral graph was accepted.`,
        });
      }
      const tickets = corpus.ok ? corpus.refs : [];
      const specScope = specScopeFromPath(specPath);
      for (const [name, taskId] of rawDeferred) {
        // STRUCTURAL ownership via ticketOwnsEntity (parsed Target Files + Implements/Provides/Entity
        // fields), not a prose scan. Unreadable ticket → false (fail-closed).
        const ref = tickets.find((t) => t.taskId === taskId);
        let ticketOwns = false;
        if (ref?.file) {
          try {
            ticketOwns = ticketOwnsEntity(readFileSync(ref.file, 'utf-8'), name);
          } catch {
            ticketOwns = false;
          }
        }
        deferredEntities.set(name, checkDeferral(taskId, tickets, specScope, name, ticketOwns));
      }
    }
    const incompleteFiles = [...implementedUnion].filter((name) =>
      name.startsWith('unverifiable@')
    );
    for (const opaque of incompleteFiles)
      allErrors.push({
        file: specPath,
        line: 1,
        col: 1,
        severity: 'error',
        code: ERR_CLI_LINT_INVENTORY_INCOMPLETE,
        message: `Cannot prove complete reverse inventory: unresolved exports or parse failure in ${opaque.slice('unverifiable@'.length)}. Restore the source or supply a statically supported declared export; other matching entities do not make this sweep complete.`,
      });
    const reverseResult: ReverseSweepResult = reverseUnimplemented(
      declaredInventory,
      implementedUnion,
      specPath,
      deferredEntities,
      specRawContent ? parseDefaultExportEntities(specRawContent) : new Map()
    );
    allErrors.push(...reverseResult.errors);
    for (const { name, taskId } of reverseResult.deferred) {
      console.log(
        `ℹ️  [LintCommand#run] Inventory entity \`${name}\` — deferred to ${taskId}, not counted as drift`
      );
    }
    for (const { name, files } of reverseResult.unverifiable) {
      allErrors.push({
        file: specPath,
        line: 1,
        col: 1,
        severity: 'error',
        code: ERR_CLI_LINT_INVENTORY_INCOMPLETE,
        message: `Cannot prove complete reverse inventory for ${name}: unresolved exports in ${files.join(', ')}. Resolve the declared source/export mapping; do not delete the inventory row or treat this as full PASS.`,
      });
      console.log(
        `⚠️  [LintCommand#run] ERR_CLI_LINT_INVENTORY_UNVERIFIABLE: inventory entity \`${name}\` was not found, but ${files.join(', ')} export names the sweep cannot list (\`export *\` or a parse failure) — not counted as drift; do not remove the row on this evidence alone`
      );
    }
  }
  // #endregion END_INVENTORY_REVERSE

  // #region START_RESOLVE_REFS_OUTPUT — invariant: project only canonical owner and current active relations
  const taskPaths = [...foundTaskPaths].sort();
  const specPaths = [...foundSpecPaths].sort();
  const guidance =
    [
      buildGuidance(allErrors),
      ...(!scopeOverride &&
      lintConfig.scope === 'all' &&
      allErrors.some((error) => error.code === 'ERR_CLI_LINT_MISSING_FILE')
        ? [lintScopeGuidance(lintConfig)]
        : []),
      ...(allErrors.some((error) => error.code === 'ERR_CLI_LINT_NON_ENGLISH')
        ? [lintLanguageGuidance(lintConfig)]
        : []),
    ]
      .filter(Boolean)
      .join('\n\n') || undefined;
  const report = new LintReport(allErrors, totalAutoFixed, taskPaths, specPaths, guidance);
  // #endregion END_RESOLVE_REFS_OUTPUT

  // #region START_OUTPUT — invariant: ESLint format when errors present
  if (report.exitCode === 1) {
    console.log(`❌ [LintCommand#run] [linting → failed] ${allErrors.length} error(s)`);
  } else {
    console.log('✅ [LintCommand#run] [linting → clean] no errors');
  }
  // #endregion END_OUTPUT

  return report;
}

// #region START_RESOLVE_TARGETS — invariant: recursive dir walk, shared lint policy, dedup, sort, exclude system dirs, skip symlinks
/** @purpose Build one typed, teaching error when selected lint evidence cannot be read. */
/**
 * @purpose Resolve whether this file's `gennady-lint-disable` marker authorizes the inventory check.
 * @invariant Mirrors the per-file permission proof of the TS lint loop: one proven declaration owner
 *   agreeing with the `@spec` header, and an explicit operator decision that lists `inventory`.
 * @param projectRoot Canonical project root.
 * @param absPath Absolute Rust source path.
 * @param content File content carrying the disable marker.
 * @returns The authorized checks and, when the proof fails, the unauthorized-disable error to report.
 */
function resolveInventoryDisablePermission(
  projectRoot: string,
  absPath: string,
  content: string
): { readonly checks: ReadonlySet<'dbc' | 'inventory'>; readonly error: LintError | null } {
  const disable = findFileLintDisable(content);
  const relativeFile = relative(projectRoot, absPath).split(sep).join('/');
  const coverage = readSddCoverage(projectRoot, { kind: 'project' }, 'audit', {
    observeSources: false,
  });
  const row = coverage.coverage.rows.find((entry) => entry.path === relativeFile);
  const headers = parseSourceOwnershipHeader(content).blocks.filter(
    (block) => block.tag === 'spec'
  );
  const uncertain = coverage.coverage.findings.some(
    (finding) => finding.severity === 'error' && finding.code !== 'OBSERVATION_MISSING'
  );
  const owners = row?.owners ?? [];
  const candidates = coverage.specifications.filter((spec) => spec.id === owners[0]);
  const valid =
    !uncertain &&
    owners.length === 1 &&
    headers.length === 1 &&
    headers[0]!.value.trim() === owners[0] &&
    candidates.length === 1;
  const proof = valid ? proveRepoFile(projectRoot, candidates[0]!.path, 'literal-brackets') : null;
  const document = proof?.ok ? readProvenRepoFile(proof.identity) : null;
  const permission = document?.ok
    ? authorizeFileLintDisable(content, relativeFile, document.content)
    : {
        ok: false as const,
        detail:
          'Cannot prove one declaration owner agreeing with the header; repair File Mapping/targets before resolving the module Decision Log',
      };
  if (permission.ok) return { checks: permission.checks, error: null };
  return {
    checks: new Set<'dbc' | 'inventory'>(),
    error: {
      file: relativeFile,
      line: disable?.line ?? 1,
      col: 1,
      severity: 'error',
      code: ERR_CLI_LINT_UNAUTHORIZED_DISABLE,
      message:
        permission.detail +
        '. Propose a scoped canonical decision for operator approval; do not self-approve or disable other gates.',
    },
  };
}

function lintReadError(path: string, cause: unknown, action = 'read'): LintError {
  const err = cause as NodeJS.ErrnoException;
  const reason = `${err.code ?? 'UNKNOWN'}: ${err.message ?? String(cause)}`;
  return {
    file: path,
    line: 0,
    col: 0,
    severity: 'error',
    code: ERR_CLI_LINT_READ_FAILED,
    message: `Cannot ${action} lint target \`${path}\`: ${reason}. Restore read permission or remove this path from the requested lint scope; the run cannot claim clean without reading it.`,
  };
}

/** @purpose Build a typed rejection for a path whose symlink boundary prevents trustworthy lint evidence. */
function lintUnsafePathError(path: string, detail: string): LintError {
  return {
    file: path,
    line: 0,
    col: 0,
    severity: 'error',
    code: ERR_CLI_LINT_READ_FAILED,
    message: `Cannot select lint target \`${path}\`: ${detail}. Pass a regular non-symlink .ts/.tsx file or directory; a skipped alias cannot produce a clean verdict.`,
  };
}

/** @purpose Apply the shared repo-path symlink policy to an explicit absolute or relative lint target. */
function inspectLintTarget(target: string): { ok: true } | { ok: false; detail: string } {
  const absolute = resolve(target);
  const cwd = resolve('.');
  const fromCwd = relative(cwd, absolute);
  const insideCwd = fromCwd !== '..' && !fromCwd.startsWith(`..${sep}`) && !isAbsolute(fromCwd);
  const root = insideCwd && fromCwd ? cwd : dirname(absolute);
  const raw = insideCwd && fromCwd ? fromCwd : basename(absolute);
  const inspected = inspectRepoPath(root, raw, 'potential');
  return inspected.ok ? { ok: true } : inspected;
}

/**
 * @purpose Resolve user-provided target paths to a flat list of .ts/.tsx files.
 * @param targets Paths or glob patterns from CLI arguments.
 * @param [options] Traversal policy. `includeTests` opens only `__tests__`; system directories stay
 *   excluded and the caller's content filters still exclude fixtures, mocks, and configs.
 * @returns Resolved file list and any resolution errors.
 */
export function resolveTargets(
  targets: string[],
  options: {
    includeTests?: boolean;
    inventorySources?: boolean;
    languages?: readonly ('ts' | 'rust')[];
  } = {}
): { files: string[]; rustFiles: string[]; errors: LintError[]; inventoryOnly?: string[] } {
  logger.debug(`[resolveTargets] [idle → resolving] ${targets.length} target(s)`);
  const languages = new Set<'ts' | 'rust'>(options.languages ?? ['ts']);
  const fileSet = new Set<string>();
  const rustSet = new Set<string>();
  const inventoryOnly = new Set<string>();
  const errors: LintError[] = [];

  for (const target of targets) {
    let stat;
    try {
      stat = lstatSync(target);
    } catch (cause: unknown) {
      const err = cause as NodeJS.ErrnoException;
      errors.push({
        file: target,
        line: 0,
        col: 0,
        severity: 'error',
        code: ERR_CLI_LINT_RESOLVE_FAILED,
        message: `${target}: ${err.code ?? 'UNKNOWN'}: ${err.message}`,
      });
      continue;
    }

    const inspected = inspectLintTarget(target);
    if (!inspected.ok) {
      errors.push(lintUnsafePathError(target, inspected.detail));
      continue;
    }

    const absTarget = resolve(target);

    if (stat.isDirectory()) {
      walkDir(absTarget, absTarget, fileSet, rustSet, errors, options, languages);
    } else if (stat.isFile()) {
      if (options.inventorySources && INVENTORY_ONLY_SOURCE_RE.test(target)) {
        // JavaScript in a module's File Mapping: its exports implement inventory entities, but
        // contract lint does not apply to it.
        inventoryOnly.add(absTarget);
      } else if (isGennadyLintTarget(target) && languages.has('ts')) fileSet.add(absTarget);
      else if (isGennadyRustTarget(target) && languages.has('rust')) rustSet.add(absTarget);
      else {
        const supported = languages.has('rust')
          ? 'the JS/TS source family (.js/.jsx/.mjs/.cjs/.ts/.tsx/.mts/.cts) or Rust (.rs)'
          : 'the JS/TS source family (.js/.jsx/.mjs/.cjs/.ts/.tsx/.mts/.cts)';
        errors.push({
          file: target,
          line: 0,
          col: 0,
          severity: 'error',
          code: ERR_CLI_LINT_UNSUPPORTED_TARGET,
          message: `Explicit target \`${target}\` is unsupported: gennady lint inspects ${supported}. Pass a supported file or its containing directory; directory traversal ignores other extensions.`,
        });
      }
    }
  }

  const files = [...fileSet].sort();
  const rustFiles = [...rustSet].sort();
  logger.debug(
    `[resolveTargets] [resolving → resolved] ${files.length} JS/TS file(s), ${rustFiles.length} Rust file(s), ${errors.length} error(s)`
  );
  return options.inventorySources
    ? { files, rustFiles, errors, inventoryOnly: [...inventoryOnly].sort() }
    : { files, rustFiles, errors };
}

// #region START_WALK_DIR — invariant: recursive, lstat, skip hidden/system dirs, filter by SUPPORTED_EXTENSIONS
function walkDir(
  selectedRoot: string,
  dir: string,
  fileSet: Set<string>,
  rustSet: Set<string>,
  errors: LintError[],
  options: { includeTests?: boolean },
  languages: ReadonlySet<'ts' | 'rust'>
): void {
  const sourcePolicy = gennadyLintSourcePolicy({
    includeTests: options.includeTests,
    languages: [...languages],
  });
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (cause) {
    errors.push(lintReadError(dir, cause, 'read directory'));
    return;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.name.startsWith('.')) {
      continue;
    }
    if (!sourcePolicy.traversesDirectory(entry.name)) {
      continue;
    }

    if (entry.isSymbolicLink()) {
      // A selected source symlink is an evidence error; directory aliases stay untraversed.
      if (
        (languages.has('ts') && isGennadyLintTarget(entry.name)) ||
        (languages.has('rust') && isGennadyRustTarget(entry.name))
      ) {
        const inspected = inspectRepoPath(
          selectedRoot,
          relative(selectedRoot, fullPath),
          'potential'
        );
        errors.push(
          lintUnsafePathError(
            fullPath,
            inspected.ok ? 'selected production source is a symlink' : inspected.detail
          )
        );
      }
      continue;
    }

    if (entry.isDirectory()) {
      walkDir(selectedRoot, fullPath, fileSet, rustSet, errors, options, languages);
    } else if (entry.isFile()) {
      if (languages.has('ts') && isGennadyLintTarget(entry.name)) {
        fileSet.add(fullPath);
      } else if (languages.has('rust') && isGennadyRustTarget(entry.name)) {
        rustSet.add(fullPath);
      }
    }
  }
}
// #endregion END_WALK_DIR
// #endregion END_RESOLVE_TARGETS

// #region START_BUILD_GUIDANCE — invariant: emits holistic agent hints based on error code families present
const GUIDANCE_WORD_COUNT =
  'WORD_COUNT errors found — consider reviewing each affected contract as a whole. Tag-by-tag truncation risks breaking cross-tag consistency. Technique: (1) remove filler words, (2) compress overlapping @purpose/@param/@returns, (3) keep entity names and spec refs.';

const GUIDANCE_REGION_COMMENTS =
  'REGION_COMMENT errors found — reduce comment density inside #region blocks. Merge adjacent comment lines, move descriptive text outside the region, or split the region. Verify the region still has ≥2 meaningful code lines after cleanup (see AnchorThinCheck).';

/**
 * @purpose Builds a consolidated guidance hint based on which error code families are present in the report.
 * @param errors Collected lint errors.
 * @returns Guidance string, or undefined when no guidance-relevant errors found.
 */
function buildGuidance(errors: LintError[]): string | undefined {
  const codes = new Set(errors.map((e) => e.code));

  const parts: string[] = [];

  if (
    codes.has(ERR_CLI_LINT_TAG_TOO_MANY_WORDS) ||
    codes.has(ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG)
  ) {
    parts.push(GUIDANCE_WORD_COUNT);
  }

  if (codes.has(ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS)) {
    parts.push(GUIDANCE_REGION_COMMENTS);
  }

  if (parts.length === 0) return undefined;

  return parts.join('\n\n');
}
// #endregion END_BUILD_GUIDANCE
