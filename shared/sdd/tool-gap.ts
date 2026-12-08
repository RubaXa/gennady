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
  | { kind: 'resolved'; gapId: string }
  | { kind: 'malformed'; detail: string }
  | { kind: 'invalid-context'; detail: string }
  | { kind: 'residual-risk'; gapId: string; detail: string };

/** @purpose Audited verdict prefixes a known tool-gap may legitimately explain as a gate risk. */
export const TOOL_GAP_VERDICT_PREFIXES = ['PASS_RISK', 'ENVIRONMENT_GATE_UNAVAILABLE'] as const;
const TOOL_GAP_ID_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;
const TOOL_GAP_TOKEN_RE = /tool[\s_-]*gap\s*:/i;

/**
 * @purpose Whether a verdict contains a marker-shaped token that may be a (possibly misspelled) tool-gap marker.
 * @invariant Tolerates spacing/underscore typo variants so a malformed marker is REJECTED by the
 *   classifier; it can never slip through as "absent" and be persisted verbatim.
 * @param verdict Candidate audit verdict.
 * @returns True for `tool-gap:`, `tool_gap:`, `tool gap :`, `toolgap:` and similar shapes.
 */
export function hasToolGapMarkerToken(verdict: string): boolean {
  return TOOL_GAP_TOKEN_RE.test(verdict);
}

/** @purpose Where a parsed `tool-gap:` marker occurs and what id it carries. */
type ParsedToolGapMarker =
  | { status: 'absent' }
  | { status: 'malformed'; detail: string }
  | { status: 'ok'; id: string; start: number; end: number };

/**
 * @purpose Parse the explicit tool-gap marker out of an audit verdict without trusting it.
 * @invariant A marker-shaped token that does not yield one canonical id is `malformed`, never absent:
 *   fail-open on a broken marker would let an unknown risk masquerade as a known gap.
 * @param text Trimmed audit verdict.
 * @returns Absent, malformed, or the exact id span for residual-risk accounting.
 */
function parseToolGapMarker(text: string): ParsedToolGapMarker {
  const bracket = /\[tool-gap:\s*([^\]\r\n]*)\]/i.exec(text);
  if (bracket) {
    const id = (bracket[1] ?? '').trim();
    if (!TOOL_GAP_ID_RE.test(id))
      return {
        status: 'malformed',
        detail: `tool-gap marker must be [tool-gap: <id>] with one canonical gap id, got "${id}"`,
      };
    return { status: 'ok', id, start: bracket.index, end: bracket.index + bracket[0].length };
  }
  const bare = /(?:^|[\s(])(tool-gap:\s*([A-Za-z0-9._-]+))(?=$|[\s,;:.()\]])/i.exec(text);
  if (bare) {
    const id = bare[2] ?? '';
    if (!TOOL_GAP_ID_RE.test(id))
      return {
        status: 'malformed',
        detail: `tool-gap marker needs one canonical gap id, got "${id}"`,
      };
    const markerText = bare[1] ?? '';
    const start = text.indexOf(markerText, bare.index);
    return { status: 'ok', id, start, end: start + markerText.length };
  }
  if (hasToolGapMarkerToken(text))
    return {
      status: 'malformed',
      detail: 'tool-gap marker must be [tool-gap: <id>] with one canonical gap id',
    };
  return { status: 'absent' };
}

/**
 * @purpose Whether a verdict is one of the gate-risk outcomes a known tool-gap can explain.
 * @param verdict Candidate audit verdict.
 * @returns True for an exact `PASS_RISK`/`ENVIRONMENT_GATE_UNAVAILABLE` prefix (never clean PASS/FAIL).
 */
export function isGateRiskVerdict(verdict: string): boolean {
  const trimmed = verdict.trim();
  return TOOL_GAP_VERDICT_PREFIXES.some((prefix) =>
    new RegExp(`^${prefix}(?:$|[\\s:\\[_])`, 'i').test(trimmed)
  );
}

/**
 * @purpose Remove the marker and the verdict prefix from a verdict to find any residual risk text.
 * @invariant Residual means "something the operator might need to acknowledge beyond the known gap";
 *   it must never be silently dropped by normalisation.
 * @param verdict Trimmed verdict.
 * @param marker Parsed marker span.
 * @returns Remaining text, or '' when the verdict is exactly `<prefix> [tool-gap: <id>]`.
 */
function residualRiskText(
  verdict: string,
  marker: Extract<ParsedToolGapMarker, { status: 'ok' }>
): string {
  const withoutMarker = `${verdict.slice(0, marker.start)} ${verdict.slice(marker.end)}`;
  return withoutMarker
    .replace(/^(?:PASS_RISK|ENVIRONMENT_GATE_UNAVAILABLE|PASS)\b/i, '')
    .replace(/^[\s:;,.]+/, '')
    .trim();
}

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
 * @purpose Decide how one audit verdict relates to the project-registered known tool-gaps.
 * @invariant Every marker is validated in ANY verdict (including PASS); unknown/resolved/malformed/
 *   residual never becomes a silent tool-gap PASS, and prose is never classified.
 * @param verdict Verdict text the audit worker returned.
 * @param gaps Gaps declared by the project registry (ignored when the verdict has no marker).
 * @returns Classification plus the exact normalized verdict for a known gap.
 */
export function classifyToolGapAuditVerdict(
  verdict: string,
  gaps: readonly KnownToolGap[]
): ToolGapAuditClassification {
  const trimmed = verdict.trim();
  const marker = parseToolGapMarker(trimmed);
  if (marker.status === 'absent') return { kind: 'not-tool-gap' };
  if (marker.status === 'malformed') return { kind: 'malformed', detail: marker.detail };
  const gateRisk = isGateRiskVerdict(trimmed);
  const cleanPass = /^PASS(?:$|[\s:])/i.test(trimmed);
  if (!gateRisk && !cleanPass)
    return {
      kind: 'invalid-context',
      detail:
        'a [tool-gap: <id>] marker is only valid on PASS, PASS_RISK or ENVIRONMENT_GATE_UNAVAILABLE',
    };
  const residual = residualRiskText(trimmed, marker);
  if (residual !== '')
    return {
      kind: 'residual-risk',
      gapId: marker.id,
      detail: `verdict carries residual risk "${residual}" beyond known tool-gap "${marker.id}"; record it without a tool-gap marker so the operator can acknowledge it`,
    };
  const gap = gaps.find((candidate) => candidate.id === marker.id);
  if (!gap) return { kind: 'unknown', gapId: marker.id };
  if (gap.status === 'resolved') return { kind: 'resolved', gapId: marker.id };
  return { kind: 'known', gap, normalizedVerdict: `PASS [tool-gap: ${gap.id}]` };
}
