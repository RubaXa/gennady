// @file: Local read-only validation of exported source directories without Git metadata.
// @spec: CLI-VERIFY
// @consumers: verify/incremental
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { resolveMultistackVerifyPlan } from '../../../shared/verify/planning/resolve-multistack.ts';
import { runLocalVerifyPlan } from '../../../shared/verify/execution/repair-loop.ts';
import type { WorkspaceGuard } from '../../../shared/verify/execution/workspace-guard.ts';

/** @purpose Run a local observation plan in a disposable copy, never invent Git evidence.
 * @param root Original source root.
 * @param phase Local selection.
 * @param signal Cancellation token.
 * @param files Snapshot paths.
 * @returns Developer result without a Git receipt.
 */
export async function checkDirectory(
  root: string,
  phase: string,
  signal: AbortSignal,
  files: string[]
) {
  const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gennady-directory-')));
  try {
    for (const file of files) {
      const dest = path.join(copy, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const source = path.join(root, file);
      if (fs.lstatSync(source).isSymbolicLink()) {
        const link = fs.realpathSync(source);
        if (!link.startsWith(root + path.sep))
          throw Error('External link in exported project: ' + file);
        fs.symlinkSync(
          path.relative(path.dirname(dest), path.join(copy, path.relative(root, link))),
          dest
        );
      } else fs.copyFileSync(source, dest);
    }
    const planning = resolveMultistackVerifyPlan(copy, phase, {
      scope: { mode: 'all', files: [] },
    });
    const fingerprint = () => {
      const digest = createHash('sha256');
      for (const file of files) {
        const filename = path.join(copy, file);
        const bytes = fs.readFileSync(filename);
        digest
          .update(JSON.stringify([file, fs.lstatSync(filename).mode, bytes.length]))
          .update(bytes);
      }
      return digest.digest('hex');
    };
    const before = fingerprint();
    const guard: WorkspaceGuard = {
      toplevel: copy,
      preflightStep: (step) =>
        step.effect === 'observe'
          ? { kind: 'ready' }
          : {
              kind: 'error',
              error: {
                code: 'VERIFY_WRITE_BOUNDARY_UNSAFE',
                message: 'Only local read-only steps allowed',
              },
            },
      beginStep(step) {
        return this.preflightStep(step);
      },
      finishStep: () =>
        fingerprint() === before
          ? { kind: 'accepted', mutations: [] }
          : {
              kind: 'error',
              mutations: [],
              restored: false,
              error: {
                code: 'VERIFY_WORKSPACE_WRITE_VIOLATION',
                message: 'Input changed inside isolated verification',
              },
            },
      cancel: (sig) => ({ kind: 'cancelled', exitCode: sig === 'SIGINT' ? 130 : 143 }),
      release: () => ({ kind: 'released' }),
    };
    const result = await runLocalVerifyPlan(copy, planning.plan, planning.readiness, {
      signal,
      signalHandlers: false,
      failFast: true,
      stagedCandidate: true,
      isolated: guard,
    });
    return {
      exitCode: result.verdict === 'pass' ? 0 : 1,
      stdout: result.results.map((r) => r.stepId + ' ' + r.status).join('\n') + '\n',
      stderr:
        result.problem?.message ??
        result.results
          .filter((r) => r.status !== 'skipped' && r.status !== 'pass')
          .map((r) => r.output)
          .join('\n'),
    };
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}
