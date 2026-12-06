// @file: Compatibility projection of the shared Gennady lint source-selection policy.
// @spec: CLI-LINT
// @consumers: LintCommand, SddTaskCommand

export { isGennadyLintTarget } from '../../../shared/common/gennady-lint-source-policy.ts';
export {
  isGennadyRustTarget,
  lintLanguageOf,
  type GennadyLintLanguage,
} from '../../../shared/common/gennady-lint-source-policy.ts';
