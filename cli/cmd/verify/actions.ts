// @file: Discover and run named project checks with no privilege transition.
// @spec: CLI-VERIFY
// @consumers: verify CLI
import { realpathSync } from 'node:fs';
import {
  hostActions,
  hostBoundary,
  localBoundary,
} from '../../../shared/verify/execution/action-boundary.ts';
import {
  listVerifyActions,
  resolveMultistackVerifyPlan,
} from '../../../shared/verify/planning/resolve-multistack.ts';
import { runVerifyCommand } from './verify.cmd.ts';

function response(exitCode: number, data: object) {
  return {
    exitCode,
    stdout: JSON.stringify({ ...data, executed: false, grantsAccess: false }) + '\n',
    stderr: '',
  };
}

/** @purpose Use Verify's own resolver, process runner and verdict. Never execute external host requests.
 * @param root Current project directory.
 * @param args Exact action arguments.
 * @returns CLI output or a bounded preflight diagnostic.
 */
export async function dispatchAction(root: string, args: readonly string[]) {
  try {
    root = realpathSync(root);
    const [flag, name, option] = args;
    const valid = /^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$/;
    if (flag === '--actions' && args.length === 1) {
      const phases = listVerifyActions(root).filter((id) => valid.test(id));
      const external = [...hostActions(root).keys()].map((id) => 'host:' + id);
      return response(0, { phases, external, builtin: ['local:workspace'] });
    }
    if (
      flag === '--action' &&
      name?.startsWith('host:') &&
      args.length === 4 &&
      option === '--after'
    ) {
      const prior = args[3];
      if (
        !hostActions(root).has(name.slice(5)) ||
        !prior ||
        ![
          'denied',
          'unchanged',
          'unconfirmed',
          'missing-tool',
          'missing-artifact',
          'nonzero',
        ].includes(prior)
      )
        return response(4, { reason: 'invalid-outcome' });
      const technical = ['missing-tool', 'missing-artifact', 'nonzero'].includes(prior);
      return response(technical ? 4 : 3, {
        status: technical ? 'RECOVERABLE_TECHNICAL' : 'STOP',
        reason: prior,
        automaticRetry: false,
      });
    }
    if (
      flag !== '--action' ||
      !name ||
      args.length > 3 ||
      (option !== undefined && option !== '--plan')
    )
      return response(4, { reason: 'invalid-arguments' });
    if (name === 'local:workspace') {
      if (option) return response(0, { status: 'LOCAL', steps: 1 });
      const { workspaceObservation } = await import('./workspace.ts');
      return {
        exitCode: 0,
        stdout:
          JSON.stringify({ ...workspaceObservation(root), executed: true, grantsAccess: false }) +
          '\n',
        stderr: '',
      };
    }
    if (name.startsWith('host:')) {
      const action = hostActions(root).get(name.slice(5));
      if (!action) return response(4, { reason: 'unknown-host-action' });
      const boundary = hostBoundary(root, action, process.env.PATH ?? '');
      return response(boundary.status === 'EXTERNAL_AUTHORITY_REQUIRED' ? 3 : 4, boundary);
    }
    if (!valid.test(name) || Object.hasOwn(Object.prototype, name))
      return response(4, { reason: 'unknown-phase' });
    const { plan, readiness } = resolveMultistackVerifyPlan(root, name, {
      scope: { mode: 'all', files: [] },
    });
    const problem = localBoundary(root, plan);
    if (problem === 'not-local' || problem === 'not-observation' || problem === 'indirect-command')
      return response(4, { status: 'REQUIRES_STANDARD_WORKFLOW', reason: problem });
    if (problem || readiness.status === 'BLOCKED')
      return response(4, {
        status: 'RECOVERABLE_TECHNICAL',
        reason: problem ?? 'blocked-readiness',
      });
    const { guardBoundary } = await import('./workspace.ts');
    const { resourcePolicy } = await import('../../../shared/verify/execution/resource-policy.ts');
    const reason = guardBoundary(root, resourcePolicy(root) !== undefined);
    if (reason)
      return response(3, { status: 'EXTERNAL_AUTHORITY_REQUIRED', reason, automaticRetry: false });
    if (option === '--plan')
      return response(0, { phase: name, status: 'LOCAL', steps: plan.steps.length });
    return await runVerifyCommand(
      root,
      { phase: name, format: 'json', planOnly: false },
      { expectedPlan: plan, failFast: true }
    );
  } catch {
    return response(4, { status: 'RECOVERABLE_TECHNICAL', reason: 'invalid-configuration' });
  }
}
