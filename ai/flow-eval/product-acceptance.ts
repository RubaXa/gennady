// @file: Host evidence for preview and operator acceptance.
// @spec: AI-SKILLS
// @consumers: quality-gate tests and recorded product-session evaluations
import type { QualityRuleResult } from './quality-gate.ts';

/** @purpose Check product delivery against host observations for one revision. A technical
 * summary, a launch alone or a pending operator decision never grants acceptance.
 * @param revision Verified commit being demonstrated.
 * @param events Ordered observations from the host, never inferred from assistant prose.
 * @returns A mechanical acceptance verdict with the next missing step.
 */
export function checkProductAcceptance(
  revision: string,
  events: readonly {
    revision: string;
    kind: 'offer' | 'install-consent' | 'launched' | 'scenario' | 'accepted' | 'feedback' | 'later';
  }[]
): QualityRuleResult {
  const rule = 'product-acceptance';
  const required = ['offer', 'install-consent', 'launched', 'scenario', 'accepted'];
  let n = 0;
  if (!revision.trim()) return { rule, pass: false, detail: 'missing revision' };
  for (const event of events) {
    if (event.revision !== revision) return { rule, pass: false, detail: 'revision changed' };
    if (event.kind === 'feedback' || event.kind === 'later')
      return { rule, pass: false, detail: event.kind };
    if (event.kind === 'scenario' && n === 4) continue;
    if (event.kind !== required[n])
      return { rule, pass: false, detail: 'unexpected ' + event.kind };
    n++;
  }
  return { rule, pass: n === required.length, detail: required[n] ?? 'accepted' };
}
