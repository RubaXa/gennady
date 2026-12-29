// @file: Compatibility types of the legacy stack plugin system — plugin interface, gates, config, report.
// @spec: SHARED
// @consumers: stack-registry, stack-config, gate-runner, node-plugin, golang-plugin, verify.cmd

import type { previewOptions } from './preview.ts';
import type { PluginId } from './model/plugin-id.type.ts';
import type { VerifyPreset } from './model/verify-preset.type.ts';
import type { CapabilityMatrix } from './model/verify-readiness.type.ts';
import type { VerifyPlan } from './model/verify-report.type.ts';
import type { VerifyScope } from './model/verify-context.type.ts';
import type { VerifyStepWaiver } from './config/verify-config.type.ts';

export type { PluginId } from './model/plugin-id.type.ts';

/** @purpose Preserve the legacy name while accepting every runtime plugin identifier. | @deprecated Use PluginId. */
export type StackId = PluginId;

/**
 * @purpose An environment problem surfaced before any gate runs — actionable, never silent.
 * @consumer gate-runner, verify.cmd
 */
export type StackDiagnostic = {
  /** @purpose Stable machine-readable identifier of the problem. */
  readonly code: string;
  /** @purpose What is wrong. */
  readonly message: string;
  /** @purpose Concrete action that resolves it. */
  readonly fix: string;
  /**
   * @purpose True when the problem invalidates the run: unplanned gates leave nothing to fail,
   *   so the report must not read as a pass.
   */
  readonly blocking?: boolean;
};

/**
 * @purpose Detection result — carries the facts gathered along the way so later facets
 *   do not re-read the disk (spec §4.1).
 * @consumer stack-registry, verify.cmd
 */
export type StackDetection = {
  /** @purpose Which plugin produced this detection. */
  readonly stack: PluginId;
  /** @purpose Absolute repository root the detection applies to. */
  readonly root: string;
  /** @purpose Human-readable `key: value` lines shown by `verify --plan`. */
  readonly summary: readonly string[];
  /** @purpose Environment problems found during detection. */
  readonly diagnostics: readonly StackDiagnostic[];
  /** @purpose Plugin-owned payload threaded back into resolveScope/planGates. */
  readonly details: unknown;
};

/**
 * @purpose How the operator asked to narrow the run.
 * @consumer verify.cmd, plugins
 */
export type ScopeRequest = {
  /** @purpose Scoping strategy: explicit targets, changed-vs-base, or whole repo. */
  readonly mode: 'files' | 'changed' | 'all';
  /** @purpose Explicit file or directory targets; only meaningful in `files` mode. */
  readonly targets: readonly string[];
};

/**
 * @purpose A plugin's resolved scope for one run.
 * @consumer verify.cmd, plugins
 */
export type StackScope = {
  /** @purpose Scoping strategy that was actually applied. */
  readonly mode: ScopeRequest['mode'];
  /** @purpose Human-readable note explaining how the scope was derived. */
  readonly note: string;
  /** @purpose Plugin-owned payload threaded into planGates. */
  readonly details: unknown;
};

/**
 * @purpose Stream an ENV_FAIL rule matches against; `output` is stdout followed by stderr.
 * @consumer env-fail combinators, stack-config
 */
export type EnvFailStream = 'stdout' | 'stderr' | 'output';

/**
 * @purpose Everything a predicate may inspect about one finished gate execution.
 * @consumer env-fail combinators, gate-runner
 */
export type GateOutcome = {
  /** @purpose Process exit code, or null when killed or never spawned. */
  readonly exitCode: number | null;
  /** @purpose True when the gate exceeded its own timeoutMs. */
  readonly timedOut: boolean;
  /** @purpose Standard output captured from the real-tree gate process. */
  readonly stdout: string;
  /** @purpose Standard error captured from the real-tree gate process. */
  readonly stderr: string;
  /** @purpose stdout followed by stderr — the stream-agnostic form. */
  readonly output: string;
};

/**
 * @purpose Failure-classification predicate: true = ENV_FAIL (environment), false = the code.
 *   The runner appends the matched predicate's `hint` to the gate output.
 * @consumer gate-runner, env-fail combinators, plugins
 */
export type EnvFailPredicate = ((outcome: GateOutcome) => boolean) & {
  readonly hint?: string;
  /**
   * @purpose What the predicate inspects: an `exit` predicate describes one binary's
   *   exit-code convention, so an argv override replacing that binary drops it.
   */
  readonly kind?: 'exit' | 'output';
  /** @purpose Rendered form for `--plan --json`, e.g. `exit > 1` or `stderr ~ /panic/m`. */
  readonly describe: string;
  /**
   * @purpose Config file the rule came from. Reported at match time so a machine-global
   *   `$HOME/.gennadyrc` rule is identifiable as personal, not project policy.
   */
  readonly source?: string;
};

/**
 * @purpose One executable command — the shared shape of a gate command, a `requires`
 *   precondition and a fixer (spec §4.5). Executed without a shell.
 * @consumer gate-runner, stack-config, plugins
 */
export type Cmd = {
  /** @purpose Command and arguments; no shell, so no interpolation or pipes. */
  readonly argv: readonly string[];
  /** @purpose Absolute working directory. */
  readonly cwd: string;
  /** @purpose Environment variables merged over process.env. */
  readonly env?: Readonly<Record<string, string>>;
  /** @purpose Timeout in milliseconds; exceeding it is a TIMEOUT verdict. */
  readonly timeoutMs: number;
  /** @purpose For a precondition: what to do when it does not hold. */
  readonly hint?: string;
};

/**
 * @purpose A planned verification gate — pure data, executed without a shell by the runner.
 * @consumer gate-runner, stack-config, verify.cmd
 */
export type Gate = {
  /** @purpose Gate identifier, unique within its stack (e.g. `build`, `lint`). */
  readonly id: string;
  /** @purpose Stack the gate belongs to; qualified name in reports and CLI: `stack:id`. */
  readonly stack: PluginId;
  /** @purpose Short human label shown in reports. */
  readonly label: string;
  /** @purpose argv, executed without a shell. Empty when skipped. */
  readonly argv: readonly string[];
  /** @purpose Working directory for the gate. */
  readonly cwd: string;
  /** @purpose Environment variables merged over process.env; config-supplied wins. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * @purpose MANDATORY per-gate timeout in ms; exceeding it → TIMEOUT. No global timeout
   *   exists — the run's bound is the plan's sum (D-STACK-007).
   */
  readonly timeoutMs: number;
  /** @purpose When true, any stdout on exit 0 means failure (gofmt -l contract). */
  readonly outputMeansFailure: boolean;
  /** @purpose Treat non-ignored clean-tree drift as FAIL (spec §2, D-STACK-011/017). */
  readonly driftMeansFailure?: boolean;
  /** @purpose ENV_FAIL predicates; absent/empty means every failure implicates the code. */
  readonly envFail?: readonly EnvFailPredicate[];
  /**
   * @purpose Environment preconditions run BEFORE the gate command; the first failing one
   *   is ENV_FAIL with its hint and the gate command never runs (spec §4.7).
   */
  readonly requires?: readonly Cmd[];
  /**
   * @purpose Mutating remedy for THIS gate (spec §4.4): the same work, real tree.
   *   Run only by `gennady fix <stack>:<id>`, never in a verify plan.
   */
  readonly fixer?: Cmd;
  /** @purpose Populated when the gate cannot run; it is then reported, not executed. */
  readonly skipped: string | null;
};

/**
 * @purpose Outcome of one gate: `fail` implicates the code; `env-fail` the environment —
 *   never a reason to edit sources.
 * @consumer gate-runner, verify.cmd
 */
export type GateResult = {
  /** @purpose The gate that produced this result. */
  readonly gate: Gate;
  /** @purpose Verdict; `violation` = an observing gate mutated the guarded real tree (§2). */
  readonly status: 'pass' | 'fail' | 'env-fail' | 'skipped' | 'timeout' | 'violation';
  /** @purpose Process exit code, or null when skipped or killed. */
  readonly exitCode: number | null;
  /** @purpose Wall-clock duration in milliseconds. */
  readonly durationMs: number;
  /** @purpose Combined stdout+stderr, retained only for non-passing gates. */
  readonly output: string;
};

/**
 * @purpose One stack's contribution to a verify run: detection, scope and gate plan.
 * @consumer gate-runner, verify.cmd
 */
export type StackRun = {
  /** @purpose Detection the plan was derived from. */
  readonly detection: StackDetection;
  /** @purpose Scope the gates apply to. */
  readonly scope: StackScope;
  /** @purpose Ordered gate plan after config application. */
  readonly gates: readonly Gate[];
};

/**
 * @purpose Aggregate result of a full verify run across all active stacks.
 * @consumer verify.cmd
 */
export type VerifyReport = {
  /** @purpose Per-stack runs in detection order. */
  readonly runs: readonly StackRun[];
  /** @purpose Detection-level diagnostics carried into the report. */
  readonly diagnostics: readonly StackDiagnostic[];
  /** @purpose Per-gate results in plan order. */
  readonly results: readonly GateResult[];
  /** @purpose Number of executed gates that passed. */
  readonly passed: number;
  /** @purpose Number of gates actually executed; skipped gates are excluded. */
  readonly total: number;
  /** @purpose True only when every executed gate passed. */
  readonly ok: boolean;
};

/**
 * @purpose Options a plugin receives when planning gates.
 * @consumer plugins, verify.cmd
 */
export type GatePlanOptions = {
  /** @purpose Plugin's slice of the merged config, or null — golang reads it to render `go test -timeout`. */
  readonly pluginConfig: StackPluginConfig | null;
};

/**
 * @purpose Gate override/extension from config; one schema per config.spec §3.4 —
 *   overrides inherit unset fields, extraGates require id+argv.
 * @consumer stack-config
 */
export type GateSpec = {
  /** @purpose Gate id (required in extraGates/fixers; the map key in overrideGates). */
  readonly id?: string;
  /** @purpose argv, executed without a shell. */
  readonly argv?: readonly string[];
  /** @purpose Working directory relative to the repo root. */
  readonly cwd?: string;
  /** @purpose Environment variables merged over process.env. */
  readonly env?: Readonly<Record<string, string>>;
  /** @purpose Duration string (`"90s"`, `"5m"`, `"1h"`); extraGates default: `"10m"`. */
  readonly timeout?: string;
  /** @purpose Stdout contract; extraGates default: false. */
  readonly outputMeansFailure?: boolean;
  /** @purpose Drift gate (spec §2): mutation expected, guarded-tree drift is FAIL. Rejected in fixers. */
  readonly driftMeansFailure?: boolean;
  /** @purpose ENV_FAIL rules (config.spec §3.4): conditions AND within a rule, rules OR. */
  readonly envFail?: readonly Readonly<Record<string, unknown>>[];
  /** @purpose Environment preconditions as CmdSpec entries (spec §4.7); `hint` is required. */
  readonly requires?: readonly Readonly<Record<string, unknown>>[];
  /** @purpose Mutating remedy for this gate as a CmdSpec (spec §4.4). */
  readonly fixer?: Readonly<Record<string, unknown>>;
  /**
   * @purpose File-scope globs (V-12, #9-bonus): the gate applies only once a phase Target File
   *   matches. Absent/empty means "always in scope" — today's default (D-17). Applies to
   *   extraGates and overrideGates.
   */
  readonly when?: readonly string[];
};

/**
 * @purpose Per-plugin section of the stack config (config.spec §3.3).
 * @consumer stack-config, plugins
 */
export type StackPluginConfig = {
  /** @purpose Optional target-file scope globs (anystack): the plugin participates only when
   *   a scope file matches one of them; unset keeps the legacy always-affects behaviour. */
  readonly scope?: readonly string[];
  /** @purpose Gate ids excluded from the plan — visibly, as skip entries. */
  readonly skipGates?: readonly string[];
  /** @purpose Overrides of built-in gates, keyed by gate id. */
  readonly overrideGates?: Readonly<Record<string, GateSpec>>;
  /** @purpose Repo-specific gates appended after the built-ins. */
  readonly extraGates?: readonly GateSpec[];
  /**
   * @purpose Project-owned Xcode identity used by the Swift target preset without copying argv.
   * @invariant Exactly one of workspace/project is present; scheme and destination are required.
   */
  readonly xcode?: {
    readonly workspace?: string;
    readonly project?: string;
    readonly scheme: string;
    readonly destination: string;
    readonly testPlan?: string;
  };
};

/**
 * @purpose The merged `stack` section of the config files (config.spec §1.2).
 * @consumer stack-config, stack-registry
 */
export type StackConfig = {
  /** @purpose Restrict the plugin registry to these ids; default is full auto-detection. */
  readonly use?: readonly string[];
  /** @purpose Per-plugin configuration, keyed by plugin id. */
  readonly [pluginId: string]: unknown;
};

/**
 * @purpose The mandatory verify facet: scope resolution and gate planning (spec §4.2).
 * @consumer verify.cmd, plugins
 */
export type StackVerifyCapability = {
  /**
   * @purpose Narrow a run to the packages/files the request covers.
   * @param detection Detection previously produced by this plugin.
   * @param request Operator's scoping request.
   * @returns Resolved scope.
   */
  resolveScope(detection: StackDetection, request: ScopeRequest): StackScope;
  /**
   * @purpose Plan the ordered, non-mutating gate list for a scope.
   * @param detection Detection previously produced by this plugin.
   * @param scope Scope previously resolved by this plugin.
   * @param options Planning options including the plugin's config slice.
   * @returns Gates in deterministic order; unrunnable gates carry a skip reason.
   */
  planGates(detection: StackDetection, scope: StackScope, options: GatePlanOptions): Gate[];
};

/**
 * @purpose Target Verify facet contributed by a stack plugin during the U2 migration.
 * @invariant It only builds immutable plan/readiness data; execution remains owned by U3.
 */
export type StackTargetVerifyCapability = {
  /** @purpose Decide whether the resolved file scope affects this detected plugin. | @param detection Plugin detection with immutable project facts. | @param scope Normalized repository scope. | @returns True when this plugin may contribute phase seeds. */
  affectsScope(detection: StackDetection, scope: VerifyScope): boolean;
  /** @purpose Build one plugin-owned target DAG from facts gathered by detect(). | @param detection Plugin detection with immutable project facts. | @returns Complete plugin-owned target preset. */
  createPreset(detection: StackDetection): VerifyPreset;
  /** @purpose Evaluate capabilities for one already-selected slice without executing its steps. | @param detection Plugin detection with immutable project facts. | @param preset Composed plugin preset. | @param plan Selected phase slice. | @param waivers Explicit disabled-step facts. | @returns Selected-slice capability matrix. */
  evaluateReadiness(
    detection: StackDetection,
    preset: VerifyPreset,
    plan: VerifyPlan,
    waivers: readonly VerifyStepWaiver[]
  ): CapabilityMatrix;
};

/**
 * @purpose The fix facet: mutating operations executed in the REAL tree by `gennady fix` (§4.4).
 * @consumer fix.cmd, plugins
 */
/**
 * @purpose Common interface every stack implements; `verify` is the only mandatory facet,
 *   optional facets arrive as optional fields (spec §4.3).
 * @invariant No operation mutates the working tree; detect may only run short probe commands.
 * @consumer stack-registry, verify.cmd
 */
export type StackPlugin = {
  /** @purpose Offer platform-specific presentation without exposing native commands to the CLI. */
  readonly preview?: {
    supports: (artifact: string) => boolean;
    run: (
      root: string,
      id: string,
      artifact: string,
      request: ReturnType<typeof previewOptions>,
      onReplaced?: (previous: string) => void
    ) => Promise<{ status: string }>;
  };
  /** @purpose Describe a safe filter for a recognised test runner. Only the host executes it.
   * @param argv Configured local command.
   * @param filter Requested test name or pattern.
   * @returns Filtered arguments with a test counter, or undefined for unsupported runners.
   */
  readonly filterTests?: (
    argv: readonly string[],
    filter: string
  ) => { argv: readonly string[]; executed: (output: string) => boolean } | undefined;
  /** @purpose Supply project-defined phase aliases and file ownership for incremental checks.
   * @param delivery Project delivery settings.
   * @param file Relative source path.
   * @returns True for files covered by the stack's configured phase.
   */
  readonly developmentScope?: (
    delivery: Readonly<Record<string, unknown>>,
    file: string
  ) => boolean;
  /** @purpose Unique plugin identifier. */
  readonly id: PluginId;
  /** @purpose Root marker file the detection checks (e.g. `go.mod`) — rendered in rosters. */
  readonly marker: string;
  /** @purpose One-line human description rendered in help and error rosters. */
  readonly description: string;
  /**
   * @purpose Recognize a repository by its root marker file (spec §3); null when not this stack.
   * @param root Absolute repository root.
   * @returns Detection payload, or null.
   */
  detect(root: string): StackDetection | null;
  /**
   * @purpose Every gate id this plugin can emit — the vocabulary strict config validation
   *   checks against, readable without detection (plugins.spec §5).
   */
  readonly gateIds: readonly string[];
  /** @purpose The mandatory verify facet. */
  readonly verify: StackVerifyCapability;
  /** @purpose Declarative target DAG/readiness facet; optional until each U2 plugin converts. */
  readonly target?: StackTargetVerifyCapability;
};
