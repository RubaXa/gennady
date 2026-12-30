// @file: Run one test selector using the registered adapter for a configured command.
// @spec: CLI-VERIFY
// @consumers: verify --filter
import { spawn } from 'node:child_process';
import { buildEnvironment, withinBudget, localSDK } from './resource-policy.ts';
import { resolveMultistackVerifyPlan } from '../planning/resolve-multistack.ts';
import type { LocalCommand } from '../model/verify-step.type.ts';
import type { StackPlugin } from '../verify.types.ts';
import { BUILTIN_STACK_PLUGINS } from '../stack-registry.ts';

/** @purpose Resolve one unambiguous test command, retaining project environment and cache settings.
 * @param commands Local observations from the selected phase.
 * @param filter Test name or pattern as accepted by the runner.
 * @param [registry] Available runner adapters including those used through anystack.
 * @returns A scoped test command and a positive execution check.
 */
export function testSelection(
  commands: readonly LocalCommand[],
  filter: string,
  registry: readonly Pick<StackPlugin, 'id' | 'filterTests'>[] = BUILTIN_STACK_PLUGINS
) {
  if (!filter.trim() || filter.startsWith('-') || /[\r\n\0]/.test(filter))
    throw Error('Expected one test filter');
  const choices = commands.flatMap((command) =>
    registry.flatMap((plugin) => {
      const selected = plugin.filterTests?.(command.argv, filter);
      return selected ? [{ ...command, ...selected, adapter: plugin.id }] : [];
    })
  );
  if (choices.length !== 1)
    throw Error(
      'Expected one supported test command in the phase, found ' +
        choices.length +
        '. Choose a narrower configured phase using verify --plan --json.'
    );
  return choices[0]!;
}

/** @purpose Run targeted feedback without issuing integrated verification evidence.
 * @param root Project directory.
 * @param phase Configured step selection.
 * @param filter Name or pattern handled by the registered runner.
 * @returns Process status, nonzero on missing tests.
 */
export async function runTestSelection(root: string, phase: string, filter: string) {
  const { plan } = resolveMultistackVerifyPlan(root, phase, { scope: { mode: 'all', files: [] } });
  if (plan.trust.level !== 'local-runner')
    throw Error('Development tests require a local selector.');
  const command = testSelection(
    plan.steps.flatMap((s) =>
      s.executor === 'local' && s.command && s.effect === 'observe' ? [s.command] : []
    ),
    filter
  );
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    return await withinBudget(
      root,
      () =>
        new Promise<number>((resolve, reject) => {
          const child = spawn(command.argv[0]!, command.argv.slice(1), {
            cwd: command.cwd,
            env: { ...process.env, ...localSDK(), ...command.env, ...buildEnvironment() },
            signal: controller.signal,
            timeout: command.timeoutMs,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let matched = false;
          for (const [stream, output] of [
            [child.stdout, process.stdout],
            [child.stderr, process.stderr],
          ] as const) {
            let tail = '';
            stream.setEncoding('utf8');
            stream.on('data', (text: string) => {
              output.write(text);
              matched ||= command.executed(tail + text);
              tail = text.slice(-256);
            });
          }
          child.once('error', reject);
          child.once('close', (code) => {
            if (code === 0 && !matched)
              reject(Error('No executed test confirmed. Check the filter and test names.'));
            else resolve(code ?? 1);
          });
        }),
      controller.signal,
      undefined,
      [plan.phase]
    );
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
