// @file: Rust target VerifyPreset and selected-slice readiness.
// @spec: CLI-VERIFY
// @consumers: rust-plugin, resolve-multistack

import type { VerifyStepWaiver } from '../../shared/verify/config/verify-config.type.ts';
import {
  BUILTIN_SDD_KIND_SELECTORS,
  type VerifyPreset,
} from '../../shared/verify/model/verify-preset.type.ts';
import type {
  CapabilityMatrix,
  VerifyReadiness,
} from '../../shared/verify/model/verify-readiness.type.ts';
import { createRemoteCiStep, REMOTE_CI_SELECTOR } from '../../shared/verify/model/remote-step.ts';
import type { VerifyPlan } from '../../shared/verify/model/verify-report.type.ts';
import type {
  Requirement,
  VerifyEnvironmentFailureRule,
  VerifyStep,
} from '../../shared/verify/model/verify-step.type.ts';
import { verifyPlanPolicyReadiness } from '../../shared/verify/test-stats.ts';
import type { StackDetection } from '../../shared/verify/verify.types.ts';
import type { RustProject, RustToolId } from './rust-detect.logic.ts';
import {
  RUST_ENV_FAIL_SIGNATURES,
  RUST_GATE_TIMEOUTS_MS,
  rustCommands,
} from './rust-plan.logic.ts';
import { resolveRustScope, type RustScope } from './rust-scope.logic.ts';

type RustTargetStepId =
  | 'clippy-fix'
  | 'format-fix'
  | 'fmt'
  | 'check'
  | 'clippy'
  | 'test'
  | 'deny'
  | 'advisories'
  | 'integration'
  | 'coverage';

const TIMEOUTS: Readonly<Record<RustTargetStepId, number>> = {
  'clippy-fix': RUST_GATE_TIMEOUTS_MS.clippy,
  'format-fix': RUST_GATE_TIMEOUTS_MS.fmt,
  fmt: RUST_GATE_TIMEOUTS_MS.fmt,
  check: RUST_GATE_TIMEOUTS_MS.check,
  clippy: RUST_GATE_TIMEOUTS_MS.clippy,
  test: RUST_GATE_TIMEOUTS_MS.test,
  deny: RUST_GATE_TIMEOUTS_MS.deny,
  advisories: RUST_GATE_TIMEOUTS_MS.deny,
  integration: RUST_GATE_TIMEOUTS_MS.test,
  coverage: RUST_GATE_TIMEOUTS_MS.test,
};

/** Tools each step needs beyond `cargo` itself. */
const STEP_TOOLS: Readonly<Record<RustTargetStepId, readonly RustToolId[]>> = {
  'clippy-fix': ['cargo', 'cargo-clippy'],
  'format-fix': ['cargo', 'rustfmt'],
  fmt: ['cargo', 'rustfmt'],
  check: ['cargo'],
  clippy: ['cargo', 'cargo-clippy'],
  test: ['cargo'],
  deny: ['cargo', 'cargo-deny'],
  advisories: ['cargo', 'cargo-deny'],
  integration: [],
  coverage: [],
};

const TOOL_FIX: Readonly<Record<RustToolId, string>> = {
  cargo: 'install the Rust toolchain with rustup (https://rustup.rs) so cargo is on PATH',
  rustfmt: 'run `rustup component add rustfmt` so rustfmt is on PATH',
  'cargo-clippy': 'run `rustup component add clippy` so cargo-clippy is on PATH',
  'cargo-nextest':
    'run `cargo install cargo-nextest --locked`, or remove .config/nextest.toml to use cargo test',
  'cargo-deny': 'run `cargo install cargo-deny --locked` so cargo-deny is on PATH',
};

const RUST_ENV_FAIL: readonly VerifyEnvironmentFailureRule[] = RUST_ENV_FAIL_SIGNATURES.map(
  (signature) => ({
    outputMatches: signature.pattern,
    hint: signature.hint,
    source: 'builtin:rust',
  })
);

const WRITE_EXCLUDES = [
  '.git/**',
  'target/**',
  '**/target/**',
  'node_modules/**',
  '.tmp/**',
  '**/.build/**',
] as const;

function factsOf(detection: StackDetection): RustProject {
  return detection.details as RustProject;
}

function toolRequirement(stepId: RustTargetStepId, tool: RustToolId): Requirement {
  return {
    id: `rust:tool:${tool}:${stepId}`,
    kind: 'command',
    description: `${tool} is available for rust:${stepId}`,
    required: true,
    fix: TOOL_FIX[tool],
  };
}

function explicitCommandRequirement(stepId: 'integration' | 'coverage'): Requirement {
  return {
    id: `rust:command:${stepId}`,
    kind: 'config',
    description: `rust:${stepId} has an explicit project-owned argv contract`,
    required: true,
    fix: `set verify.presets.rust.steps.${stepId}.command.argv and .cwd; cargo has no universal ${stepId} command`,
  };
}

function step(
  project: RustProject,
  id: RustTargetStepId,
  tags: readonly string[],
  needs: readonly RustTargetStepId[],
  effect: VerifyStep['effect'],
  argv: readonly string[] | null,
  options: Pick<VerifyStep, 'writes' | 'testStats'> & {
    readonly tools?: readonly RustToolId[];
    readonly requires?: readonly Requirement[];
  } = {}
): VerifyStep {
  const { tools, requires, ...rest } = options;
  const timeoutMs = TIMEOUTS[id];
  return {
    id,
    plugin: 'rust',
    tags,
    needs,
    executor: 'local',
    effect,
    ...(argv === null ? {} : { command: { argv, cwd: project.root, timeoutMs } }),
    requires: [
      ...(tools ?? STEP_TOOLS[id]).map((tool) => toolRequirement(id, tool)),
      ...(requires ?? []),
    ],
    envFail: RUST_ENV_FAIL,
    ...rest,
    timeoutMs,
    onFailure: 'stop-phase',
  };
}

/** Root-package source trees; a root package never owns a workspace member's directory. */
const ROOT_PACKAGE_INCLUDES = [
  '*.rs',
  'src/**/*.rs',
  'tests/**/*.rs',
  'benches/**/*.rs',
  'examples/**/*.rs',
] as const;

/**
 * @purpose Derive the repair write globs from the resolved package scope, never wider than it.
 * @invariant Globs never exceed the resolved package scope; workspace scope keeps whole-source globs.
 * @param project Detected Rust project.
 * @param scope Resolved package scope.
 * @returns Include/exclude pair the repair commands may actually change.
 */
function scopedSourceWrites(
  project: RustProject,
  scope: RustScope
): { readonly include: readonly string[]; readonly exclude: readonly string[] } {
  const whole = { include: ['**/*.rs'] as const, exclude: [...WRITE_EXCLUDES] };
  if (scope.packages === null) return whole;
  const dirs = scope.packages.map(
    (name) => project.members.find((member) => member.name === name)?.dir ?? null
  );
  if (dirs.some((dir) => dir === null)) return whole;
  const include: string[] = [];
  const exclude: string[] = [...WRITE_EXCLUDES];
  for (const dir of new Set(dirs)) {
    if (dir === '.' || dir === undefined) {
      include.push(...ROOT_PACKAGE_INCLUDES);
      exclude.push(
        ...project.members
          .filter((member) => member.dir !== '.')
          .map((member) => `${member.dir}/**`)
      );
    } else {
      include.push(`${dir}/**/*.rs`);
    }
  }
  return { include: [...new Set(include)], exclude: [...new Set(exclude)] };
}

/**
 * @purpose Build one Rust DAG; phase names select tags and dependency closure only.
 * @invariant Repair order is lint before format: `clippy-fix` → `format-fix`; only those two write.
 * @param detection Rust plugin detection with immutable project facts.
 * @param [scope] Package scope; defaults to the whole workspace.
 * @returns Complete immutable Rust target preset.
 */
export function createRustVerifyPreset(
  detection: StackDetection,
  scope: RustScope = resolveRustScope(factsOf(detection), { mode: 'all', targets: [] })
): VerifyPreset {
  const project = factsOf(detection);
  const commands = rustCommands(project, scope);
  const scopedWrites = scopedSourceWrites(project, scope);
  const sourceWrites = (extra: readonly string[]) => ({
    root: project.root,
    include: [...scopedWrites.include, ...extra],
    exclude: [...scopedWrites.exclude],
  });

  return {
    plugin: 'rust',
    steps: [
      step(project, 'clippy-fix', ['code'], [], 'repair', commands?.clippyFix ?? null, {
        writes: sourceWrites(['Cargo.lock']),
      }),
      step(project, 'format-fix', ['code'], ['clippy-fix'], 'repair', commands?.fmtFix ?? null, {
        writes: sourceWrites([]),
      }),
      step(project, 'fmt', ['code'], ['format-fix'], 'observe', commands?.fmt ?? null),
      step(project, 'check', ['code'], ['fmt'], 'observe', commands?.check ?? null),
      step(project, 'clippy', ['code'], ['check'], 'observe', commands?.clippy ?? null),
      step(project, 'test', ['unit'], ['clippy'], 'observe', commands?.test ?? null, {
        tools: project.nextestConfig ? ['cargo', 'cargo-nextest'] : ['cargo'],
        testStats: {
          policy: 'optional',
          protocol: 'cargo-test-summary-v1',
          runner: 'cargo-test',
          source: 'builtin:rust.steps.test.testStats',
        },
      }),
      step(
        project,
        'deny',
        ['supply-chain'],
        ['test'],
        'observe',
        project.denyConfig ? (commands?.deny ?? null) : null,
        project.denyConfig ? {} : { tools: [] }
      ),
      // Advisories are the only rust observation that needs the network (the advisory database).
      // They are deliberately NOT part of `full`: the blocking SDD gate must stay offline-safe,
      // and this step is selected explicitly by its own `network` slice.
      step(
        project,
        'advisories',
        ['network'],
        ['deny'],
        'observe',
        project.denyConfig ? (commands?.advisories ?? null) : null,
        project.denyConfig ? {} : { tools: [] }
      ),
      step(project, 'integration', ['integration'], ['test'], 'observe', null, {
        requires: [explicitCommandRequirement('integration')],
      }),
      step(project, 'coverage', ['coverage'], ['test'], 'observe', null, {
        requires: [explicitCommandRequirement('coverage')],
      }),
      createRemoteCiStep('rust'),
    ],
    phases: {
      code: { include: ['code'] },
      unit: { include: ['code', 'unit'] },
      integration: { include: ['code', 'unit', 'integration'] },
      coverage: { include: ['code', 'unit', 'coverage'] },
      // `full` is exactly the seven zero-config steps: the two repairs followed by the five
      // observations. Cargo has no universal integration/coverage command, so those two stay out
      // of `full`; a project that declares them selects them by their own phase.
      full: { include: ['code', 'unit', 'supply-chain'] },
      // Opt-in network slice: the vulnerability database only. Never part of `full`/SDD gates.
      network: { include: ['network'] },
      ci: REMOTE_CI_SELECTOR,
    },
    sddKinds: BUILTIN_SDD_KIND_SELECTORS,
    requirements: [
      {
        id: 'rust:cargo-toml',
        kind: 'file',
        description: 'root Cargo.toml is present and detected',
        required: true,
        fix: 'add a root Cargo.toml or select another detected stack plugin',
      },
    ],
    rules: [],
  };
}

function readinessEntry(
  phase: string,
  requirement: Requirement,
  ready: boolean,
  stepId?: `${string}:${string}`
): VerifyReadiness {
  return {
    plugin: 'rust',
    phase,
    requirementId: requirement.id,
    ...(stepId === undefined ? {} : { stepId }),
    status: ready ? 'READY' : requirement.required ? 'BLOCKED' : 'DEGRADED',
    message: ready ? `${requirement.description}: ready` : requirement.description,
    ...(ready ? {} : { fix: requirement.fix }),
  };
}

/**
 * @purpose Evaluate only capabilities belonging to the selected non-waived Rust slice.
 * @invariant PATH facts only — readiness never spawns cargo. A project-authored command override
 *   keeps the step's own tool requirements, so a replaced runner must drop them explicitly.
 * @param detection Rust project/tool facts.
 * @param preset Fully composed Rust target preset.
 * @param plan Exact selected dependency-closed phase slice.
 * @param waivers Explicit disabled-step facts retained by the composer.
 * @returns Selected-slice readiness matrix.
 */
export function evaluateRustReadiness(
  detection: StackDetection,
  preset: VerifyPreset,
  plan: VerifyPlan,
  waivers: readonly VerifyStepWaiver[]
): CapabilityMatrix {
  const project = factsOf(detection);
  const entries: VerifyReadiness[] = preset.requirements.map((requirement) =>
    readinessEntry(plan.phase, requirement, true)
  );
  const waiverByStep = new Map(waivers.map((waiver) => [waiver.stepId, waiver]));
  const stepById = new Map(preset.steps.map((candidate) => [`rust:${candidate.id}`, candidate]));
  for (const planned of plan.steps.filter((candidate) => candidate.plugin === 'rust')) {
    const waiver = waiverByStep.get(planned.id);
    if (waiver !== undefined) {
      entries.push({
        plugin: 'rust',
        phase: plan.phase,
        requirementId: `rust:waiver:${planned.id}`,
        stepId: planned.id,
        disposition: 'waived',
        status: 'WAIVED',
        message: `${planned.id} disabled by ${waiver.source}: ${waiver.reason}`,
        blocking: false,
        policyReason: waiver.reason,
        policySource: waiver.source,
      });
      continue;
    }
    const authored = stepById.get(planned.id);
    // Both supply-chain observations are config-gated: without `deny.toml` they carry no argv and no
    // requirements. Declare them not-applicable instead of letting the executor block on a missing
    // command (VERIFY_LOCAL_COMMAND_MISSING).
    const configGated = planned.id === 'rust:deny' || planned.id === 'rust:advisories';
    if (
      configGated &&
      authored !== undefined &&
      authored.command === undefined &&
      authored.requires.length === 0
    ) {
      entries.push({
        plugin: 'rust',
        phase: plan.phase,
        requirementId: `${planned.id}:not-applicable`,
        stepId: planned.id,
        disposition: 'not-applicable',
        status: 'READY',
        message: `${planned.id} is not applicable: no deny.toml at the repository root`,
      });
    }
    for (const requirement of authored?.requires ?? []) {
      const parts = requirement.id.split(':');
      const tool = parts[1] === 'tool' ? (parts[2] as RustToolId) : null;
      const ready =
        tool !== null
          ? (project.tools[tool]?.bin ?? null) !== null
          : authored?.command !== undefined;
      entries.push(readinessEntry(plan.phase, requirement, ready, planned.id));
    }
  }
  entries.push(...verifyPlanPolicyReadiness(plan).filter((entry) => entry.plugin === 'rust'));

  const status = entries.some((entry) => entry.status === 'BLOCKED')
    ? 'BLOCKED'
    : entries.some((entry) => entry.status === 'DEGRADED' || entry.status === 'WAIVED')
      ? 'DEGRADED'
      : 'READY';
  return { status, entries };
}
