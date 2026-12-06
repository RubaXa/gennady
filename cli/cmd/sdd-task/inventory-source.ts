// @file: Reverse-inventory source capability — which source families have a language adapter.
// @spec: CLI-SDD-TASK
// @consumers: sdd-task.cmd.ts

import { isSddSourceFile } from '../../../shared/sdd/source-extensions.ts';
import { isGennadyLintTarget, isGennadyRustTarget } from '../lint/lint-source-policy.ts';

/**
 * @purpose Decide whether the reverse-inventory sweep can prove entity coverage for one source file.
 * @invariant Supported languages are exactly the ones with a symbol adapter: the JS/TS family and Rust.
 *   Other SDD source extensions (Go, Swift, Python, …) stay unavailable instead of silently degrading.
 * @param filePath Repository-relative or absolute source path.
 * @returns True when a symbol adapter can enumerate the file's exported entities.
 */
export function isInventoryCapableSource(filePath: string): boolean {
  if (!isSddSourceFile(filePath)) return false;
  return isGennadyLintTarget(filePath) || isGennadyRustTarget(filePath);
}
