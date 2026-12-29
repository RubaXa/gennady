// @file: Process adapter for the unified gennady verify command.
// @spec: CLI-VERIFY
// @consumers: gennady.ts

import { runVerifyCommand } from './verify.cmd.ts';
import { parseVerifyInvocation } from './verify.types.ts';

// One-process-only hook capability. Consume it before any child is spawned so nested Verify calls
// cannot inherit permission to use the staged index as their repository candidate.
const stagedCandidate = process.env.GENNADY_INTERNAL_PRECOMMIT_INDEX === '1';
delete process.env.GENNADY_INTERNAL_PRECOMMIT_INDEX;

if (['--actions', '--action'].includes(process.argv[3] ?? '')) {
  const { dispatchAction } = await import('./actions.ts');
  const result = await dispatchAction(process.cwd(), process.argv.slice(3));
  const writes: Promise<void>[] = [];
  if (result.stdout)
    writes.push(new Promise((done) => process.stdout.write(result.stdout, () => done())));
  if (result.stderr)
    writes.push(new Promise((done) => process.stderr.write(result.stderr, () => done())));
  await Promise.all(writes);
  process.exit(result.exitCode);
}
if (process.argv[3] === '--related') {
  try {
    const { related } = await import('./related.ts');
    console.log(JSON.stringify(related(process.cwd(), process.argv.slice(4)), null, 2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Invalid source path');
    process.exitCode = 4;
  }
  process.exit(process.exitCode ?? 0);
}
const reuse = process.argv.includes('--incremental');
const args = [...process.argv];
if (reuse) args.splice(args.indexOf('--incremental'), 1);
const parsed = parseVerifyInvocation(args);
if (!parsed.ok) {
  console.error(parsed.message);
  process.exit(4);
}

if (parsed.invocation.filter !== undefined) {
  try {
    if (reuse || stagedCandidate)
      throw Error(
        'A filtered test is development feedback only. Use the complete configured phase for verification.'
      );
    const { runTestSelection } = await import('../../../shared/verify/execution/selected-tests.ts');
    process.exitCode = await runTestSelection(
      process.cwd(),
      parsed.invocation.phase,
      parsed.invocation.filter
    );
  } catch (error) {
    console.error('[verify]', error instanceof Error ? error.message : 'Test selection failed');
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 1);
}
const abort = new AbortController();
let cancellationSignal: 'SIGINT' | 'SIGTERM' | undefined;
const handlers = new Map<'SIGINT' | 'SIGTERM', () => void>();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  const handler = () => {
    cancellationSignal ??= signal;
    abort.abort(signal);
  };
  handlers.set(signal, handler);
  process.once(signal, handler);
}

if (reuse) {
  if (!parsed.invocation.planOnly && parsed.invocation.format !== 'text') {
    console.error('Use --incremental for local text verification only.');
    process.exit(4);
  }
  try {
    const { incremental } = await import('./incremental.ts');
    process.exitCode = await incremental(parsed.invocation, stagedCandidate, abort.signal);
  } catch (error) {
    console.error('[verify]', error instanceof Error ? error.message : 'verification failed');
    process.exitCode = 1;
  }
  process.exit(process.exitCode);
}
const result = await runVerifyCommand(process.cwd(), parsed.invocation, {
  signal: abort.signal,
  stagedCandidate,
  ...(cancellationSignal === undefined ? {} : { cancellationSignal }),
});
for (const [signal, handler] of handlers) process.off(signal, handler);
if (result.stdout !== '') process.stdout.write(result.stdout);
if (result.stderr !== '') process.stderr.write(result.stderr);
process.exit(result.exitCode);
