// @file: Distinguish actual Node tests from the synthetic success of a loaded file.
// @spec: CLI-VERIFY
// @consumers: nodePlugin.filterTests
import { tap } from 'node:test/reporters';

/** @purpose Preserve TAP output and count only tests with a positive per-file summary.
 * @param events Node test runner events.
 * @returns TAP and the number of passing cases, excluding file wrappers.
 */
export default async function* selectionReporter(events) {
  let passed = 0;
  async function* counted() {
    for await (const event of events) {
      if (event.type === 'test:summary' && event.data.file) passed += event.data.counts.passed;
      yield event;
    }
  }
  yield* tap(counted());
  yield '# passed cases ' + passed + '\n';
}
