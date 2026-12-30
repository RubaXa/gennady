// @file: Phase-tag seed selection over a validated verify DAG.
// @consumers: verify planner and future preset adapters
// @spec: CLI-VERIFY

import type { VerifyPreset } from '../model/verify-preset.type.ts';
import type { PluginId } from '../model/plugin-id.type.ts';
import type { VerifyPlan } from '../model/verify-report.type.ts';
import type { QualifiedStepId } from '../model/verify-step.type.ts';
import { resolveDependencies } from './resolve-dependencies.ts';
import { validatePlan } from './validate-plan.ts';
import { VerifyPlanError } from './verify-plan.error.ts';

/**
 * @purpose Select phase-tagged seeds plus their transitive dependencies in deterministic order.
 * @param presets Authored plugin presets to validate and slice.
 * @param phase Exact phase name every composed preset must declare.
 * @param [seedPlugins] Optional scope-affected plugins allowed to contribute phase seeds; the full
 *   composed DAG remains available to dependency closure.
 * @param [additional] Include additional selectors on one provider in the same dependency closure.
 * @returns Qualified phase plan containing seeds and their dependency closure.
 */
export function selectPhase(
  presets: readonly VerifyPreset[],
  phase: string,
  seedPlugins?: readonly PluginId[],
  additional?: { plugin: PluginId; phase: string; also?: readonly string[] }
): VerifyPlan {
  const plan = validatePlan(presets);
  const selectedIds: QualifiedStepId[] = [];
  const allowedPlugins = seedPlugins === undefined ? null : new Set(seedPlugins);
  const selectorTrust = new Map<string, string[]>();

  for (const preset of plan.presets) {
    if (allowedPlugins !== null && !allowedPlugins.has(preset.plugin)) continue;
    for (const name of additional?.plugin === preset.plugin
      ? [...new Set([phase, additional.phase, ...(additional.also ?? [])])]
      : [phase]) {
      const selector = preset.phases[name];
      if (selector === undefined) {
        throw new VerifyPlanError(
          'VERIFY_PLAN_UNKNOWN_PHASE',
          `plugin "${preset.plugin}" does not declare phase "${name}"; known phases: ${
            Object.keys(preset.phases).sort().join(', ') || 'none'
          }`,
          { plugin: preset.plugin, phase, knownPhases: Object.keys(preset.phases).sort() }
        );
      }
      const trust = selector.trust ?? 'local-runner';
      const sources = selectorTrust.get(trust) ?? [];
      sources.push(selector.trustSource ?? `builtin:${preset.plugin}.phases.${name}`);
      selectorTrust.set(trust, sources);

      const excluded = new Set(selector.exclude ?? []);
      for (const step of preset.steps) {
        const included = step.tags.some((tag) => selector.include.includes(tag));
        const excludedSeed = step.tags.some((tag) => excluded.has(tag));
        if (included && !excludedSeed) selectedIds.push(step.id);
      }
    }
  }

  if (selectorTrust.size > 1) {
    throw new VerifyPlanError(
      'VERIFY_PLAN_TRUST_CONFLICT',
      `phase "${phase}" mixes incompatible selector trust: ${[...selectorTrust.keys()].sort().join(', ')}`,
      { phase, trust: [...selectorTrust.keys()].sort() }
    );
  }
  const [trust = 'local-runner', sources = ['compatibility:local-runner']] =
    selectorTrust.entries().next().value ?? [];
  return {
    phase,
    trust: {
      level: trust as 'local-runner' | 'remote-provider',
      source: sources.sort().join('+'),
    },
    steps: resolveDependencies(
      plan.steps,
      [...new Set(selectedIds)],
      phase === 'ready' || phase.startsWith('ready-')
    ),
  };
}
