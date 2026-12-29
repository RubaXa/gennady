// @file: Dispatch presentation and interaction checks to the matching platform adapter.
// @spec: CLI-SDD-STATE
// @consumers: gennady preview
import { BUILTIN_STACK_PLUGINS } from '../../../shared/verify/stack-registry.ts';
import { previewOptions } from '../../../shared/verify/preview.ts';
export { presentPreview } from '../../../shared/verify/preview.ts';

/** @purpose Execute one explicit operation on one supported preview artifact.
 * @param root Project root.
 * @param id Application identity.
 * @param artifact Relative preview location.
 * @param args Remaining CLI arguments.
 * @returns The adapter result for this operation only.
 */
export async function preview(root: string, id: string, artifact: string, args: string[]) {
  const options = previewOptions(args);
  const adapters = BUILTIN_STACK_PLUGINS.flatMap((p) =>
    p.preview?.supports(artifact) ? [p.preview] : []
  );
  if (adapters.length !== 1)
    throw Error('Expected exactly one compatible preview adapter for this platform and artifact.');
  return adapters[0]!.run(root, id, artifact, options);
}
