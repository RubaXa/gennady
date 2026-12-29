// @file: Preserve native TAP and report real file timings on the console.
// @spec: INFRA-BASE
// @consumers: test-topology
import { relative, resolve } from 'node:path';
import { tap } from 'node:test/reporters';

/** @purpose Observe per-file summaries in the existing stream without summing nested suites. */
export default async function* durations(events) {
  const files = [];
  async function* observed() {
    for await (const event of events) {
      const { type, data } = event;
      // A child may exit successfully without reporting a test:summary. The
      // parent still closes its file and includes startup and teardown time.
      if (
        type === 'test:complete' &&
        data.nesting === 0 &&
        data.file &&
        resolve(data.name) === data.file &&
        Number.isFinite(data.details?.duration_ms)
      ) {
        files.push({
          file: relative(process.cwd(), data.file),
          durationMs: Math.round(data.details.duration_ms),
        });
      }
      yield event;
    }
  }
  yield* tap(observed());
  files.sort((a, b) => b.durationMs - a.durationMs || a.file.localeCompare(b.file));
  if (files.length) {
    yield '# file-durations ' + JSON.stringify(files) + '\n';
    process.stdout.write(`[test-durations] ${JSON.stringify(files.slice(0, 10))}\n`);
  }
}
