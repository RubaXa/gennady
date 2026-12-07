// @file: Project-owned registry of known gennady tool-gaps + deterministic audit-verdict classification.
// @spec: SHARED
// @consumers: sdd-log audit-receipt, sdd-audit directive

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** @purpose Tracked repository file declaring the project's known gennady capability gaps. */
export const TOOL_GAP_REGISTRY_FILE = 'gennady.tool-gaps.json';

/**
 * @purpose One known gennady capability gap declared by the project.
 * @invariant `tracking` is the durable task/issue reference on the tool; a known gap without it is
 *   not linked and must not silently absorb an audit risk.
 */
export type KnownToolGap = {
  /** @purpose Stable marker id cited by an audit verdict as `[tool-gap: <id>]`. */
  id: string;
  /** @purpose Short human description of the missing capability. */
  title: string;
  /** @purpose Whether the gap still blocks the gate or is already resolved. */
  status: 'open' | 'tracked' | 'resolved';
  /** @purpose Durable task/issue reference on the tool that owns closing the gap. */
  tracking: string;
};

/** @purpose Deterministic classification of one audit verdict against the declared registry. */
type ToolGapAuditClassification =
  | { kind: 'not-tool-gap' }
  | { kind: 'known'; gap: KnownToolGap; normalizedVerdict: string }
  | { kind: 'unknown'; gapId: string }
  | { kind: 'resolved'; gapId: string };

/** @purpose Audited verdict prefixes that a known tool-gap may legitimately explain. */
const TOOL_GAP_VERDICT_PREFIXES = ['PASS_RISK', 'ENVIRONMENT_GATE_UNAVAILABLE'] as const;
/** @purpose Bracketed marker an audit verdict carries when a registered gap caused the risk. */
const TOOL_GAP_BRACKET_RE = /\[tool-gap:\s*([A-Za-z][A-Za-z0-9._-]*)\]/i;
/** @purpose Bare marker form (`tool-gap: N6`) with an exact token boundary. */
const TOOL_GAP_BARE_RE = /(?:^|[\s(])tool-gap:\s*([A-Za-z][A-Za-z0-9._-]*)(?=$|[\s,;:.()\]])/i;
const TOOL_GAP_ID_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;

/**
 * @purpose Validate one parsed registry entry without trusting the file.
 * @param value Untrusted JSON value.
 * @returns A complete entry, or null when any required field is missing/unsupported.
 */
function knownToolGap(value: unknown): KnownToolGap | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'string' ||
    !TOOL_GAP_ID_RE.test(record.id) ||
    typeof record.title !== 'string' ||
    record.title.trim() === '' ||
    record.title.trim() !== record.title ||
    (record.status !== 'open' && record.status !== 'tracked' && record.status !== 'resolved') ||
    typeof record.tracking !== 'string' ||
    record.tracking.trim() === '' ||
    record.tracking.trim() !== record.tracking
  )
    return null;
  return {
    id: record.id,
    title: record.title,
    status: record.status,
    tracking: record.tracking,
  };
}

/**
 * @purpose Read and validate the project-owned known tool-gap registry.
 * @invariant Fail closed on malformed JSON/shape: an unreadable registry never grants a known-gap PASS.
 *   An absent registry is a valid empty declaration, not an error.
 * @param root Resolved project root.
 * @returns The declared gaps (possibly none) or an actionable malformed-registry diagnostic.
 */
export function readToolGapRegistry(
  root: string
): { ok: true; gaps: readonly KnownToolGap[]; present: boolean } | { ok: false; detail: string } {
  const file = join(root, TOOL_GAP_REGISTRY_FILE);
  if (!existsSync(file)) return { ok: true, gaps: [], present: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ok: false, detail: `${TOOL_GAP_REGISTRY_FILE} is not valid JSON` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return { ok: false, detail: `${TOOL_GAP_REGISTRY_FILE} must be one JSON object` };
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1)
    return { ok: false, detail: `${TOOL_GAP_REGISTRY_FILE} needs "version": 1` };
  if (!Array.isArray(record.gaps))
    return { ok: false, detail: `${TOOL_GAP_REGISTRY_FILE} needs a "gaps" array` };
  const gaps: KnownToolGap[] = [];
  for (const [index, entry] of record.gaps.entries()) {
    const gap = knownToolGap(entry);
    if (!gap)
      return {
        ok: false,
        detail: `${TOOL_GAP_REGISTRY_FILE} gaps[${index}] needs id, title, status (open|tracked|resolved) and tracking`,
      };
    if (gaps.some((existing) => existing.id === gap.id))
      return {
        ok: false,
        detail: `${TOOL_GAP_REGISTRY_FILE} declares duplicate gap id "${gap.id}"`,
      };
    gaps.push(gap);
  }
  return { ok: true, gaps, present: true };
}

/**
 * @purpose Decide whether a `PASS_RISK`/`ENVIRONMENT_GATE_UNAVAILABLE` verdict is explained by a
 *   project-registered known tool-gap, without asking the operator to sign the tool's limitation.
 * @invariant Requires BOTH a gate-risk verdict prefix and an explicit `[tool-gap: <id>]` marker; prose
 *   is never guessed. A registered open gap with a tracking reference yields a deterministic PASS.
 * @param verdict Verdict text the audit worker returned.
 * @param gaps Gaps declared by the project registry.
 * @returns Classification plus the exact normalized verdict for a known gap.
 */
export function classifyToolGapAuditVerdict(
  verdict: string,
  gaps: readonly KnownToolGap[]
): ToolGapAuditClassification {
  const trimmed = verdict.trim();
  const prefixMatches = TOOL_GAP_VERDICT_PREFIXES.some((prefix) =>
    new RegExp(`^${prefix}(?:$|[\\s:\\[_])`, 'i').test(trimmed)
  );
  if (!prefixMatches) return { kind: 'not-tool-gap' };
  // A bracketed marker must be well formed as a whole; only when no bracket is present is the bare
  // form accepted, so `[tool-gap: not a valid id]` can never be truncated into a bogus id.
  const gapId = /\[tool-gap:/i.test(trimmed)
    ? TOOL_GAP_BRACKET_RE.exec(trimmed)?.[1]
    : TOOL_GAP_BARE_RE.exec(trimmed)?.[1];
  if (!gapId) return { kind: 'not-tool-gap' };
  const gap = gaps.find((candidate) => candidate.id === gapId);
  if (!gap) return { kind: 'unknown', gapId };
  if (gap.status === 'resolved') return { kind: 'resolved', gapId };
  const normalized = `PASS [tool-gap: ${gap.id}]`;
  return { kind: 'known', gap, normalizedVerdict: normalized };
}
