// @file: One repo-wide stack detection — the single fact `sdd-state`/`sdd-task`/`sdd-verify` share
//   instead of each re-guessing "what stack is this?" on its own.
// @spec: SHARED
// @consumers: sdd-state.cmd, sdd-task.cmd, sdd-verify/phase-context

import { detectStacks, BUILTIN_STACK_PLUGINS, type ActiveStack } from './stack-registry.ts';
import type { StackConfig, StackDetection, StackId } from './verify.types.ts';

/**
 * @purpose One repository's resolved stack detection — the fact every caller on the same root must
 *   see identically (30-TRACK-VERIFY.md §4.4: sdd-state/sdd-task/sdd-verify share one StackDetection).
 */
export type RepoStackDetection = {
  /** @purpose Detected stack ids, in D-64 primary order (config intersection or default priority). */
  readonly stacks: readonly StackId[];
  /** @purpose Full detection payloads backing `stacks`, same order. */
  readonly detections: readonly StackDetection[];
  /** @purpose Rendered `STACK_SOURCE=` value: comma-joined `marker:<file>` entries, or `config:stack.use` when `use` narrowed the candidates. */
  readonly source: string;
};

/** D-64's stable default primary/tail order, including Swift before its detector arrives. */
export const DEFAULT_STACK_PRIORITY: readonly StackId[] = [
  'swift',
  'golang',
  'rust',
  'node',
  'anystack',
];

/**
 * @purpose Order an already detected set without ever adding a stack.
 * @invariant `stack.use` is an ordering/filtering instruction over the detected intersection, not
 *   an assignment mechanism; ids absent from `detected` never appear in the result (D-64).
 * @param detected Stack ids already recognized from repository evidence.
 * @param [use] Optional operator ordering and filter.
 * @returns Detected intersection in config or D-64 default order.
 */
export function orderDetectedStacks(
  detected: readonly StackId[],
  use?: readonly string[]
): StackId[] {
  const detectedSet = new Set(detected);
  const priority = use ?? DEFAULT_STACK_PRIORITY;
  return priority.filter((stack) => detectedSet.has(stack));
}

/**
 * @purpose Select actual target-capable detections without the legacy bootstrap-node assignment.
 * @invariant With no stack.use, anystack is used only when no concrete plugin detects. With
 *   stack.use, ordering is exactly the detected intersection and absent ids are never created.
 * @param root Absolute repository root.
 * @param config Validated stack config controlling the candidate intersection.
 * @returns Target-capable active stacks in stable project/default order.
 */
export function detectTargetStacks(root: string, config: StackConfig | null): ActiveStack[] {
  const active = detectStacks(root, config, BUILTIN_STACK_PLUGINS).filter(
    (entry) => entry.plugin.target !== undefined
  );
  const concrete = active.filter((entry) => entry.plugin.id !== 'anystack');
  const anystack = active.find((entry) => entry.plugin.id === 'anystack');
  const chosen =
    config?.use === undefined
      ? concrete.length > 0
        ? concrete
        : anystack === undefined
          ? []
          : [anystack]
      : active;
  const byPlugin = new Map(chosen.map((entry) => [entry.plugin.id, entry]));
  return orderDetectedStacks([...byPlugin.keys()], config?.use).map(
    (plugin) => byPlugin.get(plugin)!
  );
}

/**
 * @purpose Detect which stack(s) govern a repository — one function, no per-caller re-guessing.
 * @invariant `stack.use` only narrows. Without it, no concrete marker selects node bootstrap;
 *   marker-less `anystack` requires explicit opt-in (V-05b/L-24).
 * @param root Absolute repository root.
 * @param config Merged `stack` config section, or null for pure auto-detection (gennady.yaml
 *   wiring is V-07's job — this function accepts config so its narrowing behavior is testable today).
 * @returns The repo's resolved stack detection.
 */
export function detectRepoStack(root: string, config: StackConfig | null): RepoStackDetection {
  const active = detectStacks(root, config, BUILTIN_STACK_PLUGINS);
  const nonAnystack = active.filter((entry) => entry.plugin.id !== 'anystack');
  const anystack = active.find((entry) => entry.plugin.id === 'anystack');

  const matched: { detection: StackDetection; marker: string }[] = [
    ...nonAnystack.map((entry) => ({ detection: entry.detection, marker: entry.plugin.marker })),
  ];
  const bootstrapNode =
    matched.length === 0 && !config?.use
      ? {
          detection: {
            stack: 'node' as const,
            root,
            summary: ['fallback:   node bootstrap (no concrete stack marker)'],
            diagnostics: [],
            details: null,
          },
          marker: '',
        }
      : null;
  const chosen =
    matched.length > 0
      ? [
          ...matched,
          // Anystack is the default last-resort, but an explicit stack.use makes its always-match
          // detection participate at the operator-chosen position (D-64).
          ...(config?.use?.includes('anystack') && anystack
            ? [{ detection: anystack.detection, marker: anystack.plugin.marker }]
            : []),
        ]
      : bootstrapNode
        ? [bootstrapNode]
        : anystack
          ? [{ detection: anystack.detection, marker: anystack.plugin.marker }]
          : [];

  const byStack = new Map(chosen.map((entry) => [entry.detection.stack, entry]));
  const sorted = orderDetectedStacks([...byStack.keys()], config?.use).map(
    (stack) => byStack.get(stack)!
  );

  return {
    stacks: sorted.map((entry) => entry.detection.stack),
    detections: sorted.map((entry) => entry.detection),
    source: config?.use
      ? 'config:stack.use'
      : bootstrapNode
        ? 'fallback:node'
        : sorted.map((entry) => `marker:${entry.marker}`).join(','),
  };
}

/** @purpose Stable error code every CLI boundary maps to a typed, actionable failure. */
export const NO_STACK_DETECTED = 'SDD_VERIFY_NO_STACK_DETECTED' as const;

/**
 * @purpose Name the declared `stack.use` entries and the root marker file each one expects.
 * @invariant Read-only and pure: reads the built-in registry, never the file system.
 * @param config Validated stack config whose `use` produced the empty intersection.
 * @returns Actionable detail naming the declared stacks and their expected marker files.
 */
export function describeUndetectedStackUse(config: StackConfig | null): string {
  const declared = config?.use ?? [];
  if (declared.length === 0) return 'stack.use matched no detected repository stack';
  const expected = declared.map((id) => {
    const marker = BUILTIN_STACK_PLUGINS.find((plugin) => plugin.id === id)?.marker;
    return marker === undefined
      ? `'${id}' (no built-in marker file)`
      : `'${id}' (expected marker file: '${marker}')`;
  });
  return `stack.use: [${declared.join(', ')}] matched no detected repository stack; ${expected.join(', ')} not found at the repository root`;
}

/**
 * @purpose Recover the actionable detail from a `SDD_VERIFY_NO_STACK_DETECTED` failure.
 * @param error Any caught value; unrelated errors return null so the caller rethrows them.
 * @returns The declared-stack/marker detail, or null when this is not a no-stack failure.
 */
export function undetectedStackDetail(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const prefix = `${NO_STACK_DETECTED}: `;
  return error.message.startsWith(prefix) ? error.message.slice(prefix.length) : null;
}

/**
 * @purpose Select the shared primary stack without throwing at a CLI boundary.
 * @param detection Repo-wide stack detection (V-05).
 * @param [config] Validated stack config, when the caller has one, so the failure names the markers.
 * @returns The stack every phase/readiness/gate-plan consumer must share, or the failure detail.
 */
export function selectPrimaryStack(
  detection: RepoStackDetection,
  config: StackConfig | null = null
): { ok: true; stack: StackId } | { ok: false; detail: string } {
  const primary = detection.stacks[0];
  return primary === undefined
    ? { ok: false, detail: describeUndetectedStackUse(config) }
    : { ok: true, stack: primary };
}

/**
 * @purpose Select the shared primary stack from an ordered D-64 repository detection.
 * @invariant An empty configured intersection fails closed instead of assigning Node.
 * @param detection Repo-wide stack detection (V-05).
 * @param [config] Validated stack config, so the thrown detail names declared stacks and markers.
 * @throws Error `SDD_VERIFY_NO_STACK_DETECTED: <detail>` when the intersection is empty.
 * @returns The stack id every phase/readiness/gate-plan consumer on this root must share.
 */
export function primaryStackOf(
  detection: RepoStackDetection,
  config: StackConfig | null = null
): StackId {
  const selection = selectPrimaryStack(detection, config);
  if (!selection.ok) throw new Error(`${NO_STACK_DETECTED}: ${selection.detail}`);
  return selection.stack;
}
