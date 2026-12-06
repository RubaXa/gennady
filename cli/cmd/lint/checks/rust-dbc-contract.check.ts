// @file: Rust DBC contract check — translates the Rust doc-comment linter into lint-pipeline errors.
// @spec: CLI-LINT
// @consumers: rust-file-contract.check.ts

import { lintRustDocs } from '../../../../services/dbc/linter/implementations/rust/dbc-rust-doc-linter.ts';
import type { LintError } from '../lint.types.ts';

/**
 * @purpose Adapt Rust `///` contract diagnostics into the lint pipeline error shape.
 * @invariant Pure function — no I/O, no exceptions; the same rules the TypeScript DBC linter enforces apply to Rust items.
 * @param content Pre-read Rust source text.
 * @param filePath Path reported in diagnostics.
 * @returns Contract errors for exported items; empty when every exported item is documented.
 */
export function check(content: string, filePath: string): LintError[] {
  return lintRustDocs(content, filePath).map((error) => ({
    file: error.file,
    line: error.line,
    col: error.col,
    severity: 'error',
    code: error.code,
    message: error.message,
  }));
}
