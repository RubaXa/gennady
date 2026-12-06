// @file: File header validation — checks for @file: and @consumers: directives before first import.
// @spec: CLI-LINT
// @consumers: LintCommand

import type { LintError } from '../lint.types.ts';
import { ERR_CLI_LINT_MISSING_CONSUMERS, ERR_CLI_LINT_MISSING_FILE } from '../lint.types.ts';

/**
 * @purpose Validate presence of // @file: and // @consumers: directives at file top before first import.
 * @implements {FileHeaderCheck} in specs/cli/lint/lint.spec.md
 * @invariant Scans only lines before the first import statement; tags after import are ignored.
 * @param content Raw file content as string.
 * @param filePath Path to the file for error reporting.
 * @param [family] Source family; `rust` stops the header scan at the first `use`/`mod` line.
 * @returns Empty array when both directives are present.
 */
export function check(
  content: string,
  filePath: string,
  family: 'ts' | 'rust' = 'ts'
): LintError[] {
  const errors: LintError[] = [];

  if (content.length === 0) {
    errors.push({
      file: filePath,
      line: 1,
      col: 1,
      severity: 'error',
      code: ERR_CLI_LINT_MISSING_FILE,
      message:
        '[FileHeaderCheck#check] Missing // @file: directive. Fix: add `// @file: <one-line purpose>` as the first line, before any import.',
    });
    errors.push({
      file: filePath,
      line: 1,
      col: 1,
      severity: 'error',
      code: ERR_CLI_LINT_MISSING_CONSUMERS,
      message:
        '[FileHeaderCheck#check] Missing // @consumers: directive. Fix: add `// @consumers: <caller1>, <caller2>` (or `N/A`) before any import.',
    });
    return errors;
  }

  const lines = content.split('\n');
  let hasFileTag = false;
  let hasConsumersTag = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // The header must precede the first dependency declaration of either family. Rust dependencies
    // include restricted-visibility re-exports (`pub(crate) use …`, `pub(super) use …`) and modules.
    if (
      family === 'ts'
        ? trimmed.startsWith('import ')
        : /^(?:pub(?:\s*\([^)]*\))?\s+)?(?:use|mod)\s/.test(trimmed)
    ) {
      break;
    }

    if (trimmed.startsWith('// @file:')) {
      hasFileTag = true;
    }
    if (trimmed.startsWith('// @consumers:')) {
      hasConsumersTag = true;
    }

    if (hasFileTag && hasConsumersTag) {
      break;
    }
  }

  if (!hasFileTag) {
    errors.push({
      file: filePath,
      line: 1,
      col: 1,
      severity: 'error',
      code: ERR_CLI_LINT_MISSING_FILE,
      message:
        '[FileHeaderCheck#check] Missing // @file: directive. Fix: add `// @file: <one-line purpose>` as the first line, before any import.',
    });
  }

  if (!hasConsumersTag) {
    errors.push({
      file: filePath,
      line: 1,
      col: 1,
      severity: 'error',
      code: ERR_CLI_LINT_MISSING_CONSUMERS,
      message:
        '[FileHeaderCheck#check] Missing // @consumers: directive. Fix: add `// @consumers: <caller1>, <caller2>` (or `N/A`) before any import.',
    });
  }

  return errors;
}
