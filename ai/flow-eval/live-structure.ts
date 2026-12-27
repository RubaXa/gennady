// @file: Binary structural diagnostics for live evaluations. Keep the recorded replay parser immutable.
// @spec: AI-SKILLS
// @consumers: sdd-flow-eval
import {
  checkR1Structure as inspect,
  parseSddCheckResult as parse,
  type QualityRuleResult,
} from './quality-gate.ts';

/** @purpose Reject nonzero legacy counts without changing any recorded evaluation source or result. */
export function binaryStructure<T extends { pass: boolean; detail: string }>(result: T): T {
  const detail = result.detail.replace(' (warnings allowed)', '');
  return { ...result, detail, pass: result.pass && !/\b[1-9]\d* warning\(s\)/i.test(detail) };
}

/** @purpose Interpret checker output under the current live policy. */
export function parseSddCheckResult(output: string): QualityRuleResult {
  return binaryStructure(parse(output));
}

/** @purpose Execute the installed checker once and require a clean result. */
export async function checkR1Structure(directory: string): Promise<QualityRuleResult> {
  return binaryStructure(await inspect(directory));
}
