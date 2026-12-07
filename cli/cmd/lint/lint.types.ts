// @file: Types and error codes for the lint command module.
// @spec: CLI-LINT
// @consumers: LintCommand, FileHeaderCheck, AnchorCheck, DbcContractCheck, LanguageCheck, DisablesCheck

/** @purpose Single lint error in ESLint-compatible format. */
export type LintError = {
  /** @purpose Path to the file containing the error */
  file: string;
  /** @purpose 1-based line number */
  line: number;
  /** @purpose 1-based column number */
  col: number;
  /** @purpose Always 'error' for lint violations */
  severity: 'error';
  /** @purpose Error code from ERR_CLI_LINT_* or ERR_DBC_LINT_* set */
  code: string;
  /** @purpose Human-readable description with corrective action */
  message: string;
};

/** @purpose Configuration for a single lint run. */
export type LintOptions = {
  /** @purpose List of .ts file paths to lint */
  files: string[];
  /** @purpose Enable autofix for dbc contract checks */
  autofix: boolean;
  /** @purpose Git scan mode — collect files from git index */
  gitMode?: 'staged';
};

/** @purpose Aggregated lint result with ESLint-compatible formatting. | @invariant exitCode 4 is reserved for bad invocation; otherwise 0 when clean and 1 for findings. */
export class LintReport {
  /** @purpose Collected lint errors — empty array when clean. */
  readonly errors: LintError[];
  /** @purpose Count of errors auto-fixed by DbcContractCheck. */
  readonly autoFixed: number;
  /** @purpose Deduplicated active ticket paths from canonical file-relations evidence. */
  readonly taskPaths: string[];
  /** @purpose Deduplicated resolved canonical semantic-owner spec paths. */
  readonly specPaths: string[];
  /** @purpose Agent guidance hint shown at the end of the report when relevant error families are present. */
  readonly guidance?: string;
  /** @purpose Explicit CLI-level exit for an invocation rejected before linting. */
  readonly exitCodeOverride?: 4;

  /**
   * @purpose Creates a LintReport with collected errors, autoFixed count, resolved references, and optional guidance.
   * @param errors Collected lint errors.
   * @param [autoFixed] Count of auto-fixed errors, defaults to 0.
   * @param [taskPaths] Resolved task file paths (deduplicated).
   * @param [specPaths] Resolved spec file paths (deduplicated).
   * @param [guidance] Agent guidance hint, defaults to undefined.
   * @param [exitCodeOverride] Exit 4 for a rejected command line.
   */
  constructor(
    errors: LintError[],
    autoFixed = 0,
    taskPaths: string[] = [],
    specPaths: string[] = [],
    guidance?: string,
    exitCodeOverride?: 4
  ) {
    this.errors = errors;
    this.autoFixed = autoFixed;
    this.taskPaths = taskPaths;
    this.specPaths = specPaths;
    this.guidance = guidance;
    this.exitCodeOverride = exitCodeOverride;
  }

  /** @purpose Returns 4 for bad argv, otherwise ESLint-style 0/1. | @returns 0 clean, 1 findings, or 4 bad invocation. */
  get exitCode(): 0 | 1 | 4 {
    return this.exitCodeOverride ?? (this.errors.length > 0 ? 1 : 0);
  }

  /**
   * @purpose Formats errors in ESLint-compatible output with resolved task/spec references.
   * @returns ESLint-compatible formatted string with References block.
   */
  format(): string {
    const lines: string[] = [];
    if (this.autoFixed > 0) {
      lines.push(`Auto-fixed: ${this.autoFixed} error(s)`);
    }
    if (this.errors.length > 0) {
      lines.push(
        ...this.errors.map(
          (e) => `${e.file}:${e.line}:${e.col}: ${e.severity}: ${e.code}: ${e.message}`
        )
      );
    }
    // Append references block only when there are errors — specs first, then tasks
    if (this.errors.length > 0 && (this.specPaths.length > 0 || this.taskPaths.length > 0)) {
      lines.push('');
      lines.push('---');
      lines.push('Relevant specs & tasks for errors above:');
      for (const sp of this.specPaths) {
        lines.push(`  ${sp}`);
      }
      for (const tp of this.taskPaths) {
        lines.push(`  ${tp}`);
      }
    }
    // Append guidance block when present
    if (this.guidance) {
      lines.push('');
      lines.push('---');
      lines.push(this.guidance);
    }
    return lines.join('\n');
  }
}

/** @purpose File is missing the mandatory // @file: directive before the first import. */
export const ERR_CLI_LINT_MISSING_FILE = 'ERR_CLI_LINT_MISSING_FILE' as const;
/** @purpose File is missing the mandatory // @consumers: directive before the first import. */
export const ERR_CLI_LINT_MISSING_CONSUMERS = 'ERR_CLI_LINT_MISSING_CONSUMERS' as const;
/** @purpose A START anchor has no matching END anchor — opening block never closed. */
export const ERR_CLI_LINT_ANCHOR_UNPAIRED_START = 'ERR_CLI_LINT_ANCHOR_UNPAIRED_START' as const;
/** @purpose An END anchor has no matching START anchor — closing block never opened. */
export const ERR_CLI_LINT_ANCHOR_UNPAIRED_END = 'ERR_CLI_LINT_ANCHOR_UNPAIRED_END' as const;
/** @purpose Anchors violate nesting — parent closed before child. */
export const ERR_CLI_LINT_ANCHOR_NESTING = 'ERR_CLI_LINT_ANCHOR_NESTING' as const;
/** @purpose Bare #region/#endregion without START_/END_ prefix — malformed anchor. */
export const ERR_CLI_LINT_ANCHOR_MALFORMED = 'ERR_CLI_LINT_ANCHOR_MALFORMED' as const;
/** @purpose Cyrillic characters found in JSDoc contracts or file headers while `lint.commentLanguage` is `en`. */
export const ERR_CLI_LINT_NON_ENGLISH = 'ERR_CLI_LINT_NON_ENGLISH' as const;

/** @purpose Target resolution failed — path does not exist (ENOENT) or permission denied (EACCES). | @invariant Used by resolveTargets for graceful degradation. */
export const ERR_CLI_LINT_RESOLVE_FAILED = 'ERR_CLI_LINT_RESOLVE_FAILED' as const;

/** @purpose A selected lint file or directory exists but cannot be read; the run must fail instead of treating missing evidence as clean. */
export const ERR_CLI_LINT_READ_FAILED = 'ERR_CLI_LINT_READ_FAILED' as const;

/** @purpose An explicit file target uses an extension the current lint pipeline does not inspect. */
export const ERR_CLI_LINT_UNSUPPORTED_TARGET = 'ERR_CLI_LINT_UNSUPPORTED_TARGET' as const;

/** @purpose Mutually exclusive flags: --staged and positional targets cannot be used together. */
export const ERR_CLI_LINT_STAGED_CONFLICT = 'ERR_CLI_LINT_STAGED_CONFLICT' as const;

/** @purpose TypeScript / linter disable comment without a Decision Log reference in the same line. | @invariant Implements policy D-007: every disable must cite `<ACR>-DL-N` (legacy `D-N` remains readable). */
export const ERR_CLI_LINT_UNAUTHORIZED_DISABLE = 'ERR_CLI_LINT_UNAUTHORIZED_DISABLE' as const;

/** @purpose TypeScript / linter disable comment has a Decision Log reference but lacks a purpose explanation. | @invariant Implements D-007 tightening (LIN-purpose): >= 8 non-whitespace chars of purpose remain after stripping opener, marker, and id. */
export const ERR_CLI_LINT_DISABLE_MISSING_PURPOSE = 'ERR_CLI_LINT_DISABLE_MISSING_PURPOSE' as const;

/** @purpose Entity has more invariants than the configured threshold — contract may be overloaded. | @invariant Counts both @invariant JSDoc tags and invariant: in region comments. */
export const ERR_CLI_LINT_TOO_MANY_INVARIANTS = 'ERR_CLI_LINT_TOO_MANY_INVARIANTS' as const;

/** @purpose #region START / #endregion END found at class body level — regions must not separate class members. */
export const ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY = 'ERR_CLI_LINT_ANCHOR_AT_CLASS_BODY' as const;

/** @purpose Two #region START at the same brace depth without an intervening #endregion END — merge or close the first region. */
export const ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START =
  'ERR_CLI_LINT_ANCHOR_CONSECUTIVE_START' as const;

/** @purpose Region contains fewer than 2 meaningful lines — region is too thin. Keep any comment and remove the region wrapper. */
export const ERR_CLI_LINT_ANCHOR_TOO_THIN = 'ERR_CLI_LINT_ANCHOR_TOO_THIN' as const;

/** @purpose A JSDoc contract or file-header description exceeds its semantic prose-word category limit. */
export const ERR_CLI_LINT_TAG_TOO_MANY_WORDS = 'ERR_CLI_LINT_TAG_TOO_MANY_WORDS' as const;

/** @purpose A word-budget override is not an integer greater than or equal to one. */
export const ERR_CLI_LINT_BAD_WORD_LIMIT = 'ERR_CLI_LINT_BAD_WORD_LIMIT' as const;
/** @purpose Command-line shape is invalid and linting did not start. */
export const ERR_CLI_LINT_BAD_INVOCATION = 'ERR_CLI_LINT_BAD_INVOCATION' as const;
/** @purpose The `lint` section of `gennady.yaml` / `.gennadyrc` is invalid and linting did not start. */
export const ERR_CLI_LINT_BAD_CONFIG = 'ERR_CLI_LINT_BAD_CONFIG' as const;

/** @purpose Region body contains more comments (// or /*) than the configured limit. */
export const ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS =
  'ERR_CLI_LINT_REGION_TOO_MANY_COMMENTS' as const;

/** @purpose #region START annotation text exceeds the maximum word count. */
export const ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG =
  'ERR_CLI_LINT_REGION_START_ANNOTATION_TOO_LONG' as const;

/** @purpose A TypeScript `as` assertion bypasses type inference — silent escape hatch (AX_NO_SILENT_ESCAPE_HATCH). */
export const ERR_CLI_LINT_UNSAFE_CAST = 'ERR_CLI_LINT_UNSAFE_CAST' as const;

/** @purpose An exported entity in code is not declared in the module's closed-world Entity Inventory. */
export const ERR_CLI_LINT_INVENTORY_UNDECLARED = 'ERR_CLI_LINT_INVENTORY_UNDECLARED' as const;

/** @purpose An inventory entity declared in the spec is exported by no scanned file — planned-but-unbuilt. */
export const ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED = 'ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED' as const;

/** @purpose An implemented inventory entity still carries a `Deferred Implementation` marker — the deferral is stale. */
export const ERR_CLI_LINT_INVENTORY_STALE_DEFERRAL =
  'ERR_CLI_LINT_INVENTORY_STALE_DEFERRAL' as const;

/** @purpose A `-`-prefixed CLI arg matches no registered flag — typo or unsupported option. */
export const ERR_CLI_LINT_UNKNOWN_FLAG = 'ERR_CLI_LINT_UNKNOWN_FLAG' as const;

/** @purpose `--spec` points at a module spec file that cannot be read. */
export const ERR_CLI_LINT_SPEC_NOT_FOUND = 'ERR_CLI_LINT_SPEC_NOT_FOUND' as const;

/** @purpose `--inventory-reverse` was given without the required `--spec`. */
export const ERR_CLI_LINT_INVENTORY_REVERSE_NEEDS_SPEC =
  'ERR_CLI_LINT_INVENTORY_REVERSE_NEEDS_SPEC' as const;

/** @purpose Complete reverse inventory cannot be proved for an unresolved export source. */
export const ERR_CLI_LINT_INVENTORY_INCOMPLETE = 'ERR_CLI_LINT_INVENTORY_INCOMPLETE' as const;

/** @purpose `cargo fmt --check` reports a formatting diff in a selected Rust source. */
export const ERR_CLI_LINT_RUSTFMT = 'ERR_CLI_LINT_RUSTFMT' as const;

/** @purpose `cargo clippy ... -D warnings` reports a diagnostic in the selected Rust workspace. */
export const ERR_CLI_LINT_RUST_CLIPPY = 'ERR_CLI_LINT_RUST_CLIPPY' as const;

/** @purpose Rust observation cannot start: cargo/rustfmt is not on PATH (BLOCKED, never clean). */
export const ERR_CLI_LINT_RUST_TOOLCHAIN = 'ERR_CLI_LINT_RUST_TOOLCHAIN' as const;

/** @purpose A selected `.rs` file belongs to no Cargo package/workspace, so it cannot be observed. */
export const ERR_CLI_LINT_RUST_MANIFEST = 'ERR_CLI_LINT_RUST_MANIFEST' as const;

/** @purpose A selected `.rs` file exists but no crate module graph reaches it, so clippy never compiles it. */
export const ERR_CLI_LINT_RUST_MODULE_GRAPH = 'ERR_CLI_LINT_RUST_MODULE_GRAPH' as const;
