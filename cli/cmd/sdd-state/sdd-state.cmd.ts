// @file: SddStateCommand — CLI entry for gennady sdd-state: deterministic project-state preflight for the router.
// @spec: CLI-SDD-STATE
// @consumers: gennady.ts

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '#logger';
import { parseArgs } from '../../../shared/common/parse-args.ts';
import { formatDelegationState } from '../../../shared/sdd/delegation.ts';
import { nodeReadinessAdapter, resolveReadinessAdapter } from '../../../shared/sdd/readiness.ts';
import {
  parseScopes,
  parseScopeGraphEdges,
  type GraphEdge,
  type Scope,
} from '../../../shared/sdd/portal.ts';
import { probeRepo } from '../../../shared/sdd/probe.ts';
import { detectRepoStack, selectPrimaryStack } from '../../../shared/verify/stack-detection.ts';
import { loadStackConfig } from '../../../shared/verify/stack-config.ts';
import { BUILTIN_GATE_IDS } from '../../../shared/verify/stack-registry.ts';
import { detectFlowVersion } from '../../../shared/sdd/flow.ts';
import { countModuleSpecs } from '../../../shared/sdd/module-specs.ts';
import { sumRollupProgress } from '../../../shared/sdd/tracker.ts';
import { renderLadder } from '../../../shared/sdd/ladder.ts';
import { collectTicketCorpus } from '../../../shared/sdd/ticket-resolve.ts';
import { appendSddSessionBoundary } from '../../../shared/sdd/session-boundary.ts';
import {
  checkAuthoringReadiness,
  queuedInfraGateTicketIds,
} from '../../../shared/sdd/gate-queue.ts';
import {
  diagnoseProjectSpecSchemas,
  SPEC_SCHEMA_VERSION,
} from '../../../shared/sdd/spec-schema.ts';
import {
  badInvocation,
  badRoot,
  directivesMissing,
  ticketCorpusError,
  formatSnapshot,
  KEY_DIRECTIVE_FILES,
  SDD_V2_SUBDIR,
  stackUndetected,
  type DirectivesLocationStatus,
  type FlowVersion,
  type StateOutcome,
  type StateSnapshot,
} from './sdd-state.types.ts';

/**
 * @purpose Check one candidate directory for the sdd-v2 directive install — key files present.
 * @param dir Absolute candidate directory (e.g. `<root>/ai/directives/sdd-v2`).
 * @returns Whether the directory exists and which key files (if any) it is missing.
 */
function checkDirectivesLocation(dir: string): DirectivesLocationStatus {
  const dirExists = existsSync(dir);
  if (!dirExists) return { dirExists: false, missing: KEY_DIRECTIVE_FILES };
  return { dirExists: true, missing: KEY_DIRECTIVE_FILES.filter((f) => !existsSync(join(dir, f))) };
}

/**
 * @purpose Version of the running gennady package — walk up from this module to the nearest package.json named "gennady".
 * @returns The version string, or `0.0.0` when the manifest cannot be found or parsed.
 */
function ownVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    try {
      const raw = readFileSync(join(dir, 'package.json'), 'utf-8');
      const pkg = JSON.parse(raw) as { name?: string; version?: string };
      if (pkg.name === 'gennady' && pkg.version) return pkg.version;
    } catch {
      /* keep climbing */
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '0.0.0';
}

/**
 * @purpose Parse the project name from the portal's first `# ` heading.
 * @param portalContent Full markdown of specs/README.md.
 * @returns The heading text, or null when the portal has no top-level heading.
 */
function parseProjectName(portalContent: string): string | null {
  const m = portalContent.match(/^#\s+(.+)$/m);
  return m?.[1]?.trim() || null;
}

/**
 * @purpose Execute gennady sdd-state — report flow version, readiness, and portal scopes.
 * @param rawArgs Raw command-line arguments (process.argv).
 * @returns StateOutcome — the formatted snapshot on success, else an actionable failure.
 */
export async function run(rawArgs: string[]): Promise<StateOutcome> {
  let args: Record<string, unknown> & { _: string[] };
  try {
    args = parseArgs(rawArgs, { probe: ['probe'] }, { strict: true });
  } catch (cause) {
    return badInvocation(cause instanceof Error ? cause.message : String(cause));
  }
  if (args.probe !== undefined && args.probe !== true) {
    return badInvocation('--probe does not take a value');
  }
  const parsedPositionals = args._ as string[];
  const positional =
    parsedPositionals[0] === 'sdd-state' ? parsedPositionals.slice(1) : parsedPositionals;

  if (positional.length > 1) return badInvocation(positional.join(' '));

  const root = resolve(positional[0] ?? '.');
  try {
    if (!statSync(root).isDirectory()) return badRoot(root);
  } catch {
    return badRoot(root);
  }

  // #region START_DIRECTIVES_GATE — invariant: sdd-state is the ONLY command that checks the install is
  // intact. The project-root copy is the one skills actually read, so a complete package under
  // node_modules must never mask a stale or absent materialized flow. Install, then `sync`.
  const nodeModulesPkgDir = join(root, 'node_modules', 'gennady');
  const rootDirectivesStatus = checkDirectivesLocation(join(root, SDD_V2_SUBDIR));
  if (rootDirectivesStatus.missing.length > 0) {
    const nodeModulesDirectivesStatus = checkDirectivesLocation(
      join(nodeModulesPkgDir, SDD_V2_SUBDIR)
    );
    return directivesMissing(
      existsSync(nodeModulesPkgDir),
      rootDirectivesStatus,
      nodeModulesDirectivesStatus
    );
  }
  // #endregion END_DIRECTIVES_GATE

  const flowVersion: FlowVersion = detectFlowVersion(root);

  // #region START_PORTAL — portal absent is data (project-setup), not an error
  const portalPath = 'specs/README.md';
  let portalPresent = false;
  let scopes: Scope[] = [];
  let graphEdges: GraphEdge[] = [];
  let projectName: string | null = null;
  try {
    const content = readFileSync(join(root, 'specs', 'README.md'), 'utf-8');
    portalPresent = true;
    scopes = parseScopes(content);
    graphEdges = parseScopeGraphEdges(content);
    projectName = parseProjectName(content);
  } catch {
    portalPresent = false;
  }
  // #endregion END_PORTAL

  // One shared detection fact (V-05/V-05b): config narrows auto-detection, while the detector owns
  // the marker-less node bootstrap fallback every command must apply identically.
  const stackConfigLoad = loadStackConfig(root, BUILTIN_GATE_IDS);
  const stackConfig = stackConfigLoad.errors.length === 0 ? stackConfigLoad.config : null;
  const stack = detectRepoStack(root, stackConfig);

  // #region START_READINESS — engine + adapter (V-06); node path is gatherReadinessInput/checkReadiness
  // verbatim (byte-identical, И-1/И-2) — an unimplemented stack (golang: V-09) falls back to the
  // node adapter too, so today's behavior for every repo this wave doesn't cover is unchanged.
  // `selectPrimaryStack` (V-06b) fails as a typed outcome, never an uncaught throw from the CLI entry.
  const selectedStack = selectPrimaryStack(stack, stackConfig);
  if (!selectedStack.ok) return stackUndetected(root, selectedStack.detail);
  const readinessAdapter = resolveReadinessAdapter(selectedStack.stack) ?? nodeReadinessAdapter;
  const readinessInput = readinessAdapter.gather(root);
  const { packageJsonPresent } = readinessInput;
  const readiness = readinessAdapter.evaluate(readinessInput);
  // #endregion END_READINESS

  logger.debug(
    `[SddStateCommand#run] flow=${flowVersion} portal=${portalPresent} ready=${readiness.ready} scopes=${scopes.length}`
  );
  // Probe is always on: one sdd-state call must carry everything any router branch may need —
  // an extra CLI round-trip costs the agent a full model turn, the directory walk costs milliseconds.
  // `--probe` is still accepted as a no-op for older synced directives.
  const probe = probeRepo(root);

  const ticketCorpus = collectTicketCorpus(root);
  if (!ticketCorpus.ok) return ticketCorpusError(root, ticketCorpus.detail);
  const gateQueue = queuedInfraGateTicketIds(ticketCorpus.refs, scopes, readiness, root);
  // Legacy layout owns its separate v1→v2 migration. Applying v2 structural rules before that
  // migration would misclassify valid v1 specs and obscure the actual router halt.
  const specSchema =
    flowVersion === 'v2'
      ? diagnoseProjectSpecSchemas(root)
      : { version: SPEC_SCHEMA_VERSION, status: 'current' as const, findings: [] };
  const authoringReadiness =
    flowVersion === 'v2'
      ? checkAuthoringReadiness(scopes, readiness, specSchema, root, graphEdges)
      : {
          ready: false,
          diagnostics: ['FLOW_VERSION=v1; migrate before v2 scaffold'],
          scopes: [],
        };
  const snapshot: StateSnapshot = {
    root,
    flowVersion,
    portalPresent,
    portalPath,
    scopes,
    graphEdges,
    readiness,
    authoringReadiness,
    queuedGateTicketIds: gateQueue.ticketIds,
    gateQueueDiagnostics: gateQueue.diagnostics,
    specSchema,
    probe,
    stack,
  };

  // #region START_LADDER — the readiness-ladder card the router shows verbatim; appended, never replaces [SUMMARY]
  const moduleSpecCount = countModuleSpecs(join(root, 'specs'));

  let tasksTotal: number | null = null;
  let tasksDone: number | null = null;
  try {
    const rollup = sumRollupProgress(readFileSync(join(root, 'specs', '3-tasks.md'), 'utf-8'));
    if (rollup) {
      tasksTotal = rollup.totalTasks;
      tasksDone = rollup.totalDone;
    }
  } catch {
    tasksTotal = null;
    tasksDone = null;
  }

  // Reuse checkReadiness's own presence verdict (accepts both `type-check`/`typecheck` spellings)
  // instead of a second, narrower exact-name read here — one source of truth for "is it declared".
  const requiredPresence = new Map(readiness.required.map((r) => [r.name, r.present]));
  const ladder = renderLadder({
    version: ownVersion(),
    projectName,
    portalPresent,
    scopesTotal: scopes.length,
    scopesApproved: scopes.filter((s) => s.status === 'done').length,
    moduleSpecCount,
    modulesRequired: scopes.some(
      (scope) => scope.status === 'done' && (scope.type === 'product' || scope.type === 'library')
    ),
    authoringReady: authoringReadiness.ready,
    packageJsonPresent,
    gates: {
      typecheck: requiredPresence.get('type-check') ?? false,
      test: requiredPresence.get('test') ?? false,
      lint: requiredPresence.get('lint') ?? false,
    },
    ...(readinessAdapter.stack !== 'node' ? { otherStackReady: readiness.executionReady } : {}),
    tasksTotal,
    tasksDone,
  });
  // #endregion END_LADDER

  // Autonomous-mode visibility: delegation records and effective approval-marker state. Absent in
  // legacy/unmarked projects, so the base snapshot stays byte-compatible there.
  const delegationBlock = formatDelegationState(root);
  const stateText = delegationBlock
    ? `${formatSnapshot(snapshot)}\n\n${ladder}\n\n${delegationBlock}`
    : `${formatSnapshot(snapshot)}\n\n${ladder}`;
  return {
    ok: true,
    text: appendSddSessionBoundary(stateText, root),
  };
}

// Self-executing for CLI: gennady sdd-state [project-root]
const outcome = await run(process.argv);
console.log(outcome.ok ? outcome.text : outcome.message);
process.exit(outcome.ok ? 0 : outcome.exitCode);
