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
import {
  isolatedAction,
  supportsIsolatedActions,
} from '../../../shared/verify/execution/action-isolation.ts';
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
    // Compare a caller-supplied checkout, never follow it or change the working directory.
    const at = args.indexOf('--at');
    let observed: ReturnType<typeof import('./workspace.ts').workspaceObservation> | undefined;
    if (at !== -1) {
      if (
        at < 1 ||
        args.length !== at + 3 ||
        args[at + 1] !== root ||
        (args[0] !== '--action' && args[0] !== '--actions')
      )
        return response(4, { reason: 'workspace-mismatch', automaticRetry: false });
      const { workspaceObservation } = await import('./workspace.ts');
      observed = workspaceObservation(root);
      if (observed.head !== args[at + 2])
        return response(4, { reason: 'revision-mismatch', automaticRetry: false });
      args = args.slice(0, at);
    }
    const isolated = args[2] === '--isolated';
    if (isolated) {
      if (
        !observed ||
        args[0] !== '--action' ||
        args[1]?.includes(':') ||
        args.length > 4 ||
        (args.length === 4 && args[3] !== '--plan')
      )
        return response(4, { reason: 'isolation-requires-bound-phase' });
      args = [...args.slice(0, 2), ...args.slice(3)];
    }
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
          JSON.stringify({
            ...(observed ?? workspaceObservation(root)),
            executed: true,
            grantsAccess: false,
          }) + '\n',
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
    if (isolated && plan.steps.some((step) => Object.keys(step.command?.env ?? {}).length))
      return response(4, { reason: 'isolated-environment-override' });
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
    if (isolated && !supportsIsolatedActions())
      return response(4, { reason: 'isolation-unavailable', automaticRetry: false });
    if (option === '--plan')
      return response(0, { phase: name, status: 'LOCAL', steps: plan.steps.length });
    const execute = () =>
      runVerifyCommand(
        root,
        { phase: name, format: 'json', planOnly: false },
        { expectedPlan: plan, failFast: true, ...(observed ? { expectedHead: observed.head } : {}) }
      );
    return await (isolated ? isolatedAction(root, execute) : execute());
  } catch {
    return response(4, { status: 'RECOVERABLE_TECHNICAL', reason: 'invalid-configuration' });
  }
}
