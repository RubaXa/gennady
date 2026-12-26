// @file: Explicit synchronous disposable subprocess adapter and read-only resource status.
// @spec: CLI-SDD-VERIFY
// @consumers: CLI
import { spawn } from 'node:child_process';
import { basename, join, resolve } from 'node:path';
import { inspectSddRegistry } from '../../../shared/sdd/artifacts/sdd-artifact-registry.ts';
import {
  observeSddArtifacts,
  type SddArtifactObservation,
} from '../../../shared/sdd/artifacts/sdd-artifact-observation.ts';
import {
  markSddScratchSpawnPending,
  registerSddScratchChild,
  SDD_SCRATCH_ENV,
} from '../../../shared/sdd/artifacts/sdd-artifact-scratch.ts';

const args = process.argv.slice(3);
if (
  args.length === 0 ||
  (args[0] === 'status' && (args.length === 1 || (args.length === 2 && args[1] === '--json')))
) {
  try {
    process.stdout.write(`${JSON.stringify(inspectSddRegistry())}\n`);
  } catch (cause) {
    process.stderr.write(
      `[sdd-artifacts] ${cause instanceof Error ? cause.message : String(cause)}\n`
    );
    process.exitCode = 1;
  }
} else {
  const separator = args.indexOf('--');
  const options = args.slice(1, separator);
  const command = args.slice(separator + 1);
  const disposable = options.includes('--disposable-cargo');
  if (
    args[0] !== 'run' ||
    separator < 0 ||
    command.length === 0 ||
    options.some((x) => x !== '--disposable-cargo') ||
    options.length > 1 ||
    (disposable && basename(command[0]!) !== 'cargo')
  ) {
    process.stderr.write(
      '[sdd-artifacts] expected run [--disposable-cargo] -- <program> [args...]\n'
    );
    process.exitCode = 4;
  } else if (process.platform !== 'darwin') {
    process.stderr.write('[sdd-artifacts] managed scratch is not supported on this platform\n');
    process.exitCode = 1;
  } else {
    let report: SddArtifactObservation | undefined;
    const inheritedTarget = process.env.CARGO_TARGET_DIR !== undefined;
    try {
      const outcome = await observeSddArtifacts(
        resolve('.'),
        async () => {
          const scratch = process.env[SDD_SCRATCH_ENV];
          if (scratch === undefined) throw new Error('SDD_SCRATCH_UNSAFE: no allocated scratch');
          const env = { ...process.env };
          if (disposable && !inheritedTarget) env.CARGO_TARGET_DIR = join(scratch, 'cargo-target');
          process.stderr.write(
            `[sdd-artifacts] cargoTarget=${disposable ? (inheritedTarget ? 'external-inherited' : 'disposable') : 'unchanged'}\n`
          );
          markSddScratchSpawnPending();
          const child = spawn(command[0]!, command.slice(1), {
            env,
            stdio: 'inherit',
            shell: false,
            detached: true,
          });
          try {
            registerSddScratchChild(child.pid);
          } catch (cause) {
            try {
              if (child.pid) process.kill(-child.pid, 'SIGKILL');
            } catch {}
            throw cause;
          }
          let signal: 'SIGINT' | 'SIGTERM' | undefined;
          const handlers = new Map<'SIGINT' | 'SIGTERM', () => void>();
          for (const name of ['SIGINT', 'SIGTERM'] as const) {
            const handler = () => {
              signal ??= name;
              try {
                if (child.pid) process.kill(-child.pid, name);
              } catch {}
            };
            handlers.set(name, handler);
            process.once(name, handler);
          }
          let spawnError: Error | undefined;
          child.once('error', (error) => {
            spawnError = error;
          });
          const status = await new Promise<number | null>((done) => child.once('close', done));
          for (const [name, handler] of handlers) process.off(name, handler);
          if (spawnError) {
            process.stderr.write(`[sdd-artifacts] ${spawnError.message}\n`);
            return { exitCode: 1 };
          }
          return {
            exitCode: signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : (status ?? 1),
          };
        },
        (value) => {
          report = value;
        },
        { manageScratch: true }
      );
      process.exitCode =
        outcome.exitCode === 0 && report?.cleanup === 'retained' ? 1 : outcome.exitCode;
    } catch (cause) {
      process.stderr.write(
        `[sdd-artifacts] ${cause instanceof Error ? cause.message : String(cause)}\n`
      );
      process.exitCode = 1;
    } finally {
      if (report) process.stderr.write(`[sdd-artifacts] ${JSON.stringify(report)}\n`);
    }
  }
}
