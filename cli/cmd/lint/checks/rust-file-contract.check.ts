// @file: Rust contract check bundle — runs the language-neutral source contracts over one .rs file.
// @spec: CLI-LINT
// @consumers: LintCommand

import type { LintError } from '../lint.types.ts';
import type { CommentLanguage } from '../lint-config.ts';
import { check as checkFileHeader } from './file-header.check.ts';
import { check as checkAnchors } from './anchor.check.ts';
import { check as checkAnchorThin } from './anchor-thin.check.ts';
import { check as checkDisables } from './disables.check.ts';
import { check as checkLanguage } from './language.check.ts';
import { check as checkRegionComment } from './region-comment.check.ts';
import { check as checkRustDbc } from './rust-dbc-contract.check.ts';

/** @purpose Resolved project settings the Rust contract bundle needs from the lint command. */
export interface RustFileContractOptions {
  /** @purpose Maximum comments allowed inside one `// #region` block. */
  readonly maxRegionComments: number;
  /** @purpose Project comment language; `en` flags Cyrillic in headers and contracts. */
  readonly commentLanguage: CommentLanguage;
  /** @purpose False when a canonical file-level exemption covers the `dbc` check. */
  readonly dbcEnabled?: boolean;
}

/**
 * @purpose Run the same source contracts TypeScript files get, adapted to Rust comment syntax.
 * @invariant Header, anchors, disables, anchor thinness, region comments, comment language and the
 *   `///` DBC contracts are enforced; class-body anchors stay TypeScript-only (Rust has no classes).
 * @param content Pre-read Rust source text.
 * @param filePath Path reported in diagnostics.
 * @param options Resolved project lint settings.
 * @returns Contract errors in check order; empty when the file satisfies every contract.
 */
export function check(
  content: string,
  filePath: string,
  options: RustFileContractOptions
): LintError[] {
  return [
    ...checkFileHeader(content, filePath, 'rust'),
    ...checkAnchors(content, filePath),
    ...checkLanguage(content, filePath, options.commentLanguage, 'rust'),
    ...checkDisables(content, filePath),
    ...checkAnchorThin(content, filePath),
    ...checkRegionComment(content, filePath, options.maxRegionComments),
    ...(options.dbcEnabled === false ? [] : checkRustDbc(content, filePath)),
  ];
}
